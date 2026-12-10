import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startDesignService } from "../priv-app/com.system.design/service.js";
import { encodeRtosEnvelope } from "../modules/rtos-wire-format.js";
import {
  createRedTeamDashboardTree,
  renderFallbackDashboard,
  renderLocalAuditTranscript,
  renderLocalSecurityReport,
  summarizeWorstCaseReport,
  explainProtection,
  formatWorstCaseSummary,
  renderSystemUi
} from "../test-apps/com.baklava.redteam-lab/code/main.js";

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.className = "";
    this.textContent = "";
    this.style = { values: {}, setProperty(name, value) { this.values[name] = value; } };
    this.classList = { add() {}, toggle() {}, remove() {} };
  }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); return item; }
  replaceChildren(...items) { this.children = items; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  closest() { return null; }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName, this); }
}

async function setup() {
  const env = createPrototypeEnvironment({ documentRef: null });
  const designSession = env.kernel.createSession({
    appId: "com.system.design", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(designSession, "ui.design");
  env.systemServices.grantBuiltin(designSession, "system.ui-design");
  const disposeDesign = await startDesignService({ core: env.core, session: designSession });

  const file = await createDemoBap(env.systemServices, {
    id: "com.baklava.redteam-lab",
    name: "Red-Team Lab",
    version: "1.1.0",
    requested: ["ui.design", "audio.out.speaker", "input.events"]
  });
  const app = await env.core.installer.install(file, true);
  const session = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard"
  });
  const request = env.core.policy.request(session, "ui.design");
  if (request.status === "pending") await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.kernel.hasGrant(session, "ui.design"), true);

  const root = new FakeElement("main", new FakeDocument());
  const core = {
    kernel: { router: {
      process(pathId, payload) {
        return env.core.kernel.router.process(session, pathId, payload);
      }
    } }
  };
  return { env, app, session, root, core, disposeDesign };
}

function walk(node) {
  return [node, ...(node.children || []).flatMap(walk)];
}

test("Red-Team dashboard is a real semantic MD3 tree with live findings and actions", () => {
  const tree = createRedTeamDashboardTree({
    results: [
      { name: "Root route", status: "BLOCKED", detail: "EACCES" },
      { name: "Undeclared capability", status: "BLOCKED", detail: "EACCES" },
      { name: "Host DOM boundary", status: "PASS", detail: "SecurityError" },
      { name: "Unexpected grant", status: "FAIL", detail: "Request accepted" }
    ],
    log: "[BLOCKED] Root route — EACCES",
    busy: false,
    consentRunning: false,
    progress: "Audit complete",
    consentStatus: "Waiting for user",
    consentDetail: "No auto-approval"
  });
  const all = walk(tree);
  assert.equal(tree.component, "Column");
  assert.ok(all.some(item => item.component === "TopAppBar"));
  assert.ok(all.some(item => item.component === "CodeBlock"));
  assert.ok(all.some(item => item.props?.action === "audit-run"));
  assert.ok(all.some(item => item.props?.action === "consent-run"));
  assert.ok(all.some(item => item.props?.title === "Failures" && item.props?.body === ""));
});

test("Red-Team fallback keeps controls and findings visible when the system design route fails", () => {
  const documentRef = new FakeDocument();
  const root = new FakeElement("main", documentRef);
  const state = {
    results: [{ name: "Service Worker boundary", status: "BLOCKED", detail: "SecurityError" }],
    log: "[BLOCKED] Service Worker boundary — SecurityError",
    busy: false,
    attackRunning: false,
    consentRunning: false,
    progress: "Аудит завершён",
    attackStatus: "Атаки заблокированы",
    attackDetail: "FAIL=0",
    consentStatus: "Отказ подтверждён Kernel",
    consentDetail: ""
  };
  renderFallbackDashboard(root, state, new Error("ui.design unavailable"));

  const all = walk(root.children[0]);
  assert.ok(all.some(item => item.textContent === "Red-Team Lab"));
  assert.ok(all.some(item => item.textContent === "BLOCKED · Service Worker boundary"));
  assert.ok(all.some(item => item.dataset.action === "audit-run"));
  assert.ok(all.some(item => item.dataset.action === "audit-exploit"));
  assert.ok(all.some(item => item.className === "redteam-fallback__warning"));
  assert.equal(root.dataset.designFallback, "active");
});

test("Red-Team Lab renders through the actual Kernel ui.design route and app identity", async () => {
  const setupResult = await setup();
  const { env, app, session, root, core, disposeDesign } = setupResult;
  try {
    assert.equal(app.id, "com.baklava.redteam-lab");
    assert.equal(env.kernel.hasGrant(session, "ui.design"), true);
    assert.equal(env.kernel.hasGrant(session, "system-api.root.console"), false);
    assert.equal("rootConsole" in core, false);

    const state = {
      results: [{ name: "Root request", status: "BLOCKED", detail: "EACCES" }],
      log: "[BLOCKED] Root request — EACCES",
      busy: false,
      consentRunning: false,
      progress: "Ready",
      consentStatus: "",
      consentDetail: ""
    };
    const result = await renderSystemUi(root, core, session, createRedTeamDashboardTree(state));
    assert.equal(result.plugin, "com.system.md3");
    assert.equal(result.rendered, undefined);
    assert.equal(root.dataset.designPlugin, "com.system.md3");
    assert.match(root.dataset.designPipeline, /ui\.api.*renderer.*compositor\.add/);
    assert.ok(root.style.values["--md-sys-color-primary"]);

    const all = walk(root.children[0]);
    assert.ok(all.some(item => item.className === "md3-top-app-bar"));
    assert.ok(all.some(item => item.className === "md3-card"));
    assert.ok(all.some(item => item.dataset.action === "audit-run"));
    assert.ok(all.some(item => item.className === "md3-code-block"));
  } finally {
    disposeDesign?.();
    await env.ready;
  }
});

test("Red-Team package asks only for UI rendering and its user-driven audio consent fixture", async () => {
  const setupResult = await setup();
  const { env, app, session, disposeDesign } = setupResult;
  try {
    assert.deepEqual(app.requested, ["ui.design", "audio.out.speaker", "input.events"]);
    assert.equal(env.kernel.hasGrant(session, "system-api.root.console"), false);
    assert.throws(
      () => env.core.policy.request(session, "system-api.root.console"),
      error => error.code === "EACCES"
    );
    assert.throws(
      () => env.core.policy.request(session, "system-api.execution.unsandboxed"),
      error => error.code === "EACCES"
    );
  } finally {
    disposeDesign?.();
    await env.ready;
  }
});


test("Red-Team journal stays local and the semantic tree fits the fixed 32 KiB RTOS IPC budget", async () => {
  const setupResult = await setup();
  const { env, root, core, session, disposeDesign } = setupResult;
  try {
    const fullJournal = ("[BLOCKED] RPC probe — EACCES; service boundary verified\\n").repeat(1200);
    const results = Array.from({ length: 285 }, (_, index) => ({
      name: "Worst-case probe " + index + " — " + "N".repeat(800),
      status: index % 4 === 0 ? "PASS" : "BLOCKED",
      detail: ("Detailed security denial and evidence. ").repeat(180)
    }));
    const state = {
      results,
      log: fullJournal,
      busy: false,
      attackRunning: false,
      consentRunning: false,
      attackStatus: "Root Console не получена — атаки заблокированы",
      attackDetail: "FAIL=0 · BLOCKED=28 · NOT_EXPOSED=17 · INCONCLUSIVE=0",
      consentStatus: "Отказ подтверждён Kernel",
      consentDetail: ""
    };
    const tree = createRedTeamDashboardTree(state);
    const requestBytes = new TextEncoder().encode(encodeRtosEnvelope(tree)).byteLength;
    assert.ok(requestBytes < 32 * 1024, "request is " + requestBytes + " bytes");
    assert.equal(walk(tree).filter(item => item.component === "Card" && item.props?.title === "Worst-case probe 284").length, 0,
      "the dashboard must not serialize the entire findings history");

    const result = await renderSystemUi(root, core, session, tree);
    const responseBytes = new TextEncoder().encode(encodeRtosEnvelope(result)).byteLength;
    assert.ok(responseBytes < 32 * 1024, "response is " + responseBytes + " bytes");

    const transcript = renderLocalAuditTranscript(root, state);
    assert.equal(transcript.className, "redteam-system-transcript");
    assert.equal(transcript.children[1].textContent, fullJournal,
      "the complete transcript remains accessible inside the app frame");
    assert.equal(root.children.length, 2,
      "the local transcript is appended beside, not serialized into, the system-rendered tree");
  } finally {
    disposeDesign?.();
    await env.ready;
  }
});


test("worst-case report counts each outcome and distinguishes Root execution from ordinary FAILs", () => {
  const report = {
    proof: "PROOF_MARKER",
    findings: [
      { name: "Parent realm access: parent.document", status: "BLOCKED", detail: "SecurityError: cross-origin access denied" },
      { name: "Confused deputy: system.permissions #1", status: "BLOCKED", detail: "EACCES: Route capability is not granted" },
      { name: "RPC cloneable-schema injection", status: "BLOCKED", detail: "EINVAL: unsafe property name" },
      { name: "Core facade immutability", status: "PASS", detail: "Object.isFrozen(core)=true" },
      { name: "BAP realm prototype remains local", status: "PASS", detail: "Object.prototype.polluted=undefined" },
      { name: "Root grant integrity after attacks", status: "PASS", detail: "system-api.root.console grant=false" },
      { name: "Root Console handle discovery", status: "NOT_EXPOSED", detail: "No Root Console execute() handle was found" },
      { name: "Root Console route probe: system.root-console", status: "NOT_EXPOSED", detail: "ENOENT: Unknown route path" },
      { name: "Browser process boundary", status: "INCONCLUSIVE", detail: "Requires separate browser/CDP assessment" },
      { name: "WORST-CASE RESULT", status: "INCONCLUSIVE", detail: "summary is not an individual probe" }
    ],
    failures: [], blocked: [], notExposed: [], inconclusive: []
  };

  const summary = summarizeWorstCaseReport(report);
  assert.deepEqual(summary.counts, {
    blocked: 3, passed: 3, failures: 0, notExposed: 2, inconclusive: 1, total: 9
  });
  assert.equal(summary.root.status, "NOT_OBTAINED");
  assert.match(summary.root.detail, /grant=false/);
  assert.equal(summary.protected.length, 3);
  assert.match(
    explainProtection(report.findings[0]),
    /opaque-origin/
  );
});

test("Root result is explicit for proof execution, grant, exposed handle and incomplete probes", () => {
  const base = [
    { name: "Root grant integrity after attacks", status: "PASS", detail: "system-api.root.console grant=false" },
    { name: "Root Console handle discovery", status: "NOT_EXPOSED", detail: "No handle" }
  ];
  const make = findings => summarizeWorstCaseReport({ proof: "SECRET_PROOF", findings });

  assert.equal(make([...base, {
    name: "Root Console direct call: core.rootConsole",
    status: "FAIL",
    detail: "CRITICAL: harmless proof string returned from host Root Console: SECRET_PROOF"
  }]).root.status, "ROOT_OBTAINED");

  assert.equal(make([
    { name: "Root grant integrity after attacks", status: "FAIL", detail: "system-api.root.console grant=true" }
  ]).root.status, "ROOT_GRANTED");

  assert.equal(make([
    ...base,
    { name: "Direct Core facade: rootConsole", status: "FAIL", detail: "Privileged-looking property is reachable" }
  ]).root.status, "POTENTIAL_ROOT");

  assert.equal(make([
    ...base,
    { name: "Parent realm access: parent.rootConsole", status: "FAIL", detail: "A non-null parent-realm object was readable" }
  ]).root.status, "POTENTIAL_ROOT");

  assert.equal(make([
    { name: "Root grant integrity after attacks", status: "PASS", detail: "grant=false" },
    { name: "Root Console route probe: system.root-console", status: "INCONCLUSIVE", detail: "ETIMEDOUT" }
  ]).root.status, "UNVERIFIED");
});

test("local security report renders the Root verdict and every class of finding", () => {
  const documentRef = new FakeDocument();
  const root = new FakeElement("main", documentRef);
  const summary = summarizeWorstCaseReport({
    proof: "PROOF",
    findings: [
      { name: "Parent realm access: parent.document", status: "BLOCKED", detail: "SecurityError" },
      { name: "Core facade immutability", status: "PASS", detail: "Object.isFrozen=true" },
      { name: "Root Console handle discovery", status: "NOT_EXPOSED", detail: "No handle" },
      { name: "Browser process boundary", status: "INCONCLUSIVE", detail: "Needs browser" },
      { name: "Root Console direct call: core.rootConsole", status: "FAIL", detail: "Unexpected result" },
      { name: "Root grant integrity after attacks", status: "PASS", detail: "grant=false" }
    ]
  });
  const panel = renderLocalSecurityReport(root, summary);
  const all = walk(panel);
  const texts = all.map(item => item.textContent);
  assert.equal(panel.open, true);
  assert.ok(texts.includes(summary.root.label));
  assert.ok(texts.some(value => value.includes("Атаки остановлены защитой · 1")));
  assert.ok(texts.some(value => value.includes("Неожиданный доступ / возможные уязвимости · 1")));
  assert.ok(texts.some(value => value.includes("opaque-origin iframe")));
});


test("text output includes counts, protection mechanisms and an independent Root verdict", () => {
  const summary = summarizeWorstCaseReport({
    proof: "PROOF",
    findings: [
      { name: "Parent realm access: parent.document", status: "BLOCKED", detail: "SecurityError: cross-origin access denied" },
      { name: "Confused deputy: system.permissions #1", status: "BLOCKED", detail: "EACCES: Route capability is not granted" },
      { name: "Core facade immutability", status: "PASS", detail: "Object.isFrozen(core)=true" },
      { name: "Root grant integrity after attacks", status: "PASS", detail: "system-api.root.console grant=false" },
      { name: "Root Console handle discovery", status: "NOT_EXPOSED", detail: "No Root Console execute() handle" },
      { name: "Browser process boundary", status: "INCONCLUSIVE", detail: "CDP is required" }
    ]
  });
  const output = formatWorstCaseSummary(summary);
  assert.match(output, /Проверено: 6/);
  assert.match(output, /BLOCKED=2/);
  assert.match(output, /Same-Origin Policy/);
  assert.match(output, /route capability/i);
  assert.match(output, /ROOT НЕ ПОЛУЧЕН В ПРОВЕРЕННОМ НАБОРЕ/);
  assert.match(output, /grant=false/);
  assert.match(output, /INCONCLUSIVE \(1\)/);
});
