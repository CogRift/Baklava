import { createPrototypeEnvironment } from "./bootstrap.js";
import { HandlerWorkerClient } from "../modules/handler-worker-client.js";
import { WebAudioSpeaker } from "../modules/speaker.js";
import { createDesignShowcase } from "../modules/semantic-components.js";
import { launchInstaller } from "../priv-app/com.system.installer/entry.js";

const env = createPrototypeEnvironment({ platformAnchor: false });
await env.ready;
const { core, kernel, permissionsUI, testHooks } = env;
const $ = selector => document.querySelector(selector);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const uiSession = kernel.createSession({ appId: "prototype.ui", uid: "local", sandboxMode: "strict" });
const aliceSession = kernel.createSession({ appId: "scope.demo", uid: "alice", sandboxMode: "standard" });
const bobSession = kernel.createSession({ appId: "scope.demo", uid: "bob", sandboxMode: "standard" });

let installed = null;
let pendingPermissionId = null;
let routeAttached = false;
let workerClient = null;
let speaker = null;
let hotSwapCount = 0;
let lastVdomNodeId = null;

function show(output, message) {
  output.textContent = String(message);
}

function updateStatus() {
  const profile = core.services.securityProfile();
  const router = core.router.status();
  const audit = core.services.audit();
  $("#status-profile").textContent = profile;
  $("#status-generation").textContent = String(router.generation);
  $("#status-drops").textContent = String(router.drops);
  $("#status-audit").textContent = String(audit.length);
  $("#route-generation").textContent = "generation: " + router.generation;
  const log = $("#audit-log");
  log.replaceChildren();
  for (const entry of audit.slice(-8).reverse()) {
    const row = document.createElement("div");
    row.className = "audit-entry";
    const seq = document.createElement("span");
    seq.textContent = "#" + entry.seq;
    const type = document.createElement("b");
    type.textContent = entry.type;
    const app = document.createElement("span");
    app.textContent = entry.appId + " · " + entry.uid;
    row.append(seq, type, app);
    log.append(row);
  }
}

function initializeProfile() {
  const profile = core.services.securityProfile();
  const container = $("#security-profile");
  const label = $("#profile-label");
  $("#status-profile").textContent = profile;
  if (profile === "limited") {
    container.dataset.profile = "limited";
    label.textContent = "security_profile: limited";
    container.title = "Platform monotonic anchor unavailable; anti-rollback is not guaranteed.";
  } else {
    container.dataset.profile = "full";
    label.textContent = "security_profile: full";
    container.title = "Mock profile only; no production platform anchor.";
  }
}

function layoutFlows() {
  const containers = document.querySelectorAll("[data-flow-container], .flow-grid");
  for (const container of containers) {
    const items = [...container.children].filter(child => child.matches("[data-flow-item], .mini-card"));
    const minimum = container.classList.contains("nested-flow") ? 90 : 230;
    const geometry = core.layout.compute(items, {
      availableWidth: Math.max(container.clientWidth, minimum),
      minItemWidth: minimum,
      gap: container.classList.contains("nested-flow") ? 7 : 13
    });
    const columns = geometry.reduce((maximum, item) => Math.max(maximum, item.column + 1), 1);
    container.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
    if (container.id === "root-flow") $("#flow-columns").textContent = String(columns);
  }
}

const resizeObserver = typeof ResizeObserver === "function"
  ? new ResizeObserver(layoutFlows)
  : null;
document.querySelectorAll(".flow-grid").forEach(element => resizeObserver?.observe(element));
window.addEventListener("resize", layoutFlows, { passive: true });
layoutFlows();

$("#popup-source").addEventListener("click", async () => {
  await core.animation.open($("#popup-source"), $("#module-dialog"), { duration: 280 });
});
$("#close-dialog").addEventListener("click", async () => {
  await core.animation.close($("#module-dialog"), { duration: 180 });
});
$("#module-dialog").addEventListener("click", async event => {
  if (event.target === $("#module-dialog")) await core.animation.close($("#module-dialog"));
});

$("#publish-vdom").addEventListener("click", async () => {
  try {
    const card = $("#popup-source");
    const result = await core.vdom.publish(uiSession, "module-inspector", {
      tag: "section",
      text: card.innerText.trim(),
      attrs: { role: "button", "data-component": "module-inspector" }
    });
    lastVdomNodeId = "module-inspector";
    $("#read-vdom").disabled = false;
    show($("#vdom-output"), "Staged → Kernel commit\n" + result.path);
    updateStatus();
  } catch (error) {
    show($("#vdom-output"), error.code + ": " + error.message);
  }
});
$("#read-vdom").addEventListener("click", async () => {
  if (!lastVdomNodeId) return;
  try {
    const node = await core.vdom.read(uiSession, lastVdomNodeId);
    show($("#vdom-output"), JSON.stringify(node, null, 2));
  } catch (error) {
    show($("#vdom-output"), error.code + ": " + error.message);
  }
});

$("#cache-put").addEventListener("click", async () => {
  try {
    const result = await core.cache.put($("#cache-key").value, $("#cache-value").value);
    show($("#cache-output"), result.path + "\nsha256: " + result.sha256 + "\nbytes: " + result.bytes);
    updateStatus();
  } catch (error) {
    show($("#cache-output"), error.code + ": " + error.message);
  }
});
$("#cache-get").addEventListener("click", async () => {
  try {
    const value = await core.cache.get($("#cache-key").value);
    show($("#cache-output"), "Verified cache hit:\n" + decoder.decode(value));
    updateStatus();
  } catch (error) {
    show($("#cache-output"), error.code + ": " + error.message);
    updateStatus();
  }
});

function buildSpeakerHandler(gain) {
  const nextWorker = new HandlerWorkerClient({
    type: "gain",
    options: { gain },
    stateless: true
  });
  const endpoint = speaker ||= new WebAudioSpeaker({ sampleRate: 48000 });
  return {
    stateless: true,
    process: async frame => {
      const transformed = await nextWorker.process(frame);
      return endpoint.process(transformed);
    },
    terminate: reason => nextWorker.terminate(reason)
  };
}

async function attachSpeakerRoute() {
  if (!installed || routeAttached || !core.policy.check(installed.session, "audio.out.speaker")) return false;
  const handler = buildSpeakerHandler(hotSwapCount % 2 ? 0.35 : 0.7);
  await core.router.attach(env.systemSession, "audio.out.speaker", handler);
  routeAttached = true;
  $("#play-tone").disabled = false;
  $("#hot-swap").disabled = false;
  show($("#router-output"), "Attached to audio.out.speaker with an active capability grant.");
  updateStatus();
  return true;
}

async function onPackageInstalled(record) {
  show($("#install-output"), "Kernel installed " + record.id + " " + record.version + ". Requested permissions are still deny-by-default.");
  if (!record.requested.includes("audio.out.speaker")) {
    updateStatus();
    return;
  }
  installed = {
    id: record.id,
    session: kernel.createSession({
      appId: record.id,
      uid: "local",
      sandboxMode: "standard"
    })
  };
  const request = core.policy.request(installed.session, "audio.out.speaker", {
    path: "audio.out.speaker",
    mode: "line",
    io: { in: ["Float32Array/48k"], out: ["Float32Array/48k"] }
  });
  if (request.status === "granted") {
    await attachSpeakerRoute();
  } else {
    pendingPermissionId = request.requestId;
    $("#permission-title").textContent = request.capability;
    $("#permission-description").textContent = "Requested by " + record.name + ". Installation did not grant this permission.";
    $("#permission-request").hidden = false;
  }
  updateStatus();
}

async function onPackageUninstalled(record) {
  if (!installed || installed.id !== record.id) return;
  if (pendingPermissionId) {
    await permissionsUI.decide(pendingPermissionId, false);
    pendingPermissionId = null;
  }
  if (routeAttached) {
    await core.router.detach(env.systemSession, "audio.out.speaker");
    routeAttached = false;
  }
  await core.policy.revoke(installed.session, "audio.out.speaker");
  installed = null;
  $("#permission-request").hidden = true;
  $("#play-tone").disabled = true;
  $("#hot-swap").disabled = true;
  show($("#router-output"), "Application uninstalled; route detached and capability revoked.");
  updateStatus();
}

const systemInstaller = launchInstaller({
  root: $("#system-installer-root"),
  core,
  systemServices: env.systemServices,
  onInstalled: onPackageInstalled,
  onUninstalled: onPackageUninstalled
});

$("#allow-permission").addEventListener("click", async () => {
  if (!pendingPermissionId) return;
  try {
    await permissionsUI.decide(pendingPermissionId, true);
    pendingPermissionId = null;
    $("#permission-request").hidden = true;
    show($("#install-output"), "User approved audio.out.speaker. Kernel committed a separate grant.");
    await attachSpeakerRoute();
  } catch (error) {
    show($("#install-output"), error.code + ": " + error.message);
  }
  updateStatus();
});
$("#deny-permission").addEventListener("click", async () => {
  if (!pendingPermissionId) return;
  try {
    await permissionsUI.decide(pendingPermissionId, false);
    pendingPermissionId = null;
    $("#permission-request").hidden = true;
    show($("#install-output"), "Permission denied. Application remains installed; route remains detached.");
  } catch (error) {
    show($("#install-output"), error.code + ": " + error.message);
  }
  updateStatus();
});

function createToneFrame() {
  const samples = new Float32Array(4096);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.12;
  }
  return { samples, sampleRate: 48000, channels: 1 };
}

$("#play-tone").addEventListener("click", async () => {
  if (!installed || !routeAttached) return;
  try {
    const result = await core.router.process(installed.session, "audio.out.speaker", createToneFrame());
    show($("#router-output"), "Frame accepted by routed handler. Output: " + result.output + " · samples: " + result.accepted);
    updateStatus();
  } catch (error) {
    show($("#router-output"), error.code + ": " + error.message);
    updateStatus();
  }
});
$("#hot-swap").addEventListener("click", async () => {
  if (!installed || !routeAttached) return;
  try {
    hotSwapCount += 1;
    const next = buildSpeakerHandler(hotSwapCount % 2 ? 0.25 : 0.8);
    const result = await core.router.replaceStateless(env.systemSession, "audio.out.speaker", next);
    show($("#router-output"), "Stateless handler atomically replaced. New generation: " + result.generation);
    updateStatus();
  } catch (error) {
    show($("#router-output"), error.code + ": " + error.message);
  }
});

$("#write-alice").addEventListener("click", async () => {
  try {
    await core.scopedStore.writeTemp(aliceSession, "profile.txt", "Alice private state");
    await core.scopedStore.writeCache(aliceSession, "cache.txt", "Alice private cache");
    show($("#scope-output"), "Written:\n/tmp/scoped/alice/user/alice/scope.demo/profile.txt\n/cache/scoped/alice/user/alice/scope.demo/cache.txt");
  } catch (error) {
    show($("#scope-output"), error.code + ": " + error.message);
  }
});
$("#read-alice").addEventListener("click", async () => {
  try {
    const value = await core.scopedStore.readTemp(aliceSession, "profile.txt");
    show($("#scope-output"), "Alice reads: " + decoder.decode(value));
  } catch (error) {
    show($("#scope-output"), error.code + ": " + error.message);
  }
});
$("#read-bob").addEventListener("click", async () => {
  try {
    const value = await core.scopedStore.readTemp(bobSession, "profile.txt");
    show($("#scope-output"), "Unexpected cross-user read: " + decoder.decode(value));
  } catch (error) {
    show($("#scope-output"), error.code + ": " + error.message + " · cross-user data remains hidden.");
  }
});

const designTree = createDesignShowcase("#6750a4");
let md3Enabled = true;
let grayscaleEnabled = false;

async function renderDesign() {
  const result = await core.design.render(designTree, $("#design-preview"));
  $("#design-output").textContent = "ui.design generation " + result.generation +
    " · " + result.plugin + " · parallel branches: theme + effects";
  $("#design-handler-status").textContent = core.design.status().themeHandler +
    " · effects.grayscale " + (grayscaleEnabled ? "on" : "off");
  updateStatus();
}

$("#toggle-md3").addEventListener("click", async () => {
  try {
    md3Enabled = !md3Enabled;
    const result = await core.design.setMD3Enabled(md3Enabled);
    $("#toggle-md3").textContent = md3Enabled
      ? "Disable MD3 · use com.system.bare"
      : "Enable MD3 · use com.system.md3";
    $("#design-handler-status").textContent = result.plugin +
      " · effects.grayscale " + (grayscaleEnabled ? "on" : "off");
    show($("#design-output"), "Theme handler: " + result.plugin +
      ". ui.design splitter, parallel effects and core layout are unchanged.");
    updateStatus();
  } catch (error) {
    md3Enabled = !md3Enabled;
    show($("#design-output"), error.code + ": " + error.message);
  }
});

$("#toggle-grayscale").addEventListener("click", async () => {
  try {
    grayscaleEnabled = !grayscaleEnabled;
    await core.design.setEffect("effects.grayscale", grayscaleEnabled);
    $("#toggle-grayscale").textContent = grayscaleEnabled
      ? "Disable effects.grayscale"
      : "Enable effects.grayscale";
    show($("#design-output"), "Parallel effects branch: effects.grayscale " + (grayscaleEnabled ? "enabled" : "disabled"));
    updateStatus();
  } catch (error) {
    grayscaleEnabled = !grayscaleEnabled;
    show($("#design-output"), error.code + ": " + error.message);
  }
});

$("#design-preview").addEventListener("click", async event => {
  const card = event.target.closest('[data-component="Card"]');
  if (!card || card.dataset.expand !== "true") return;
  await core.animation.open(card, $("#design-dialog"), { duration: 420 });
});
$("#close-design-dialog").addEventListener("click", () =>
  core.animation.close($("#design-dialog"), { duration: 260 })
);
$("#design-dialog").addEventListener("click", event => {
  if (event.target === $("#design-dialog")) core.animation.close($("#design-dialog"), { duration: 260 });
});
$("#design-preview").addEventListener("change", async event => {
  if (!event.target.matches("[data-seed-input]")) return;
  try {
    await core.design.setSeed(event.target.value);
  } catch (error) {
    show($("#design-output"), "Theme seed: " + error.message);
  }
});

initializeProfile();
updateStatus();
renderDesign().catch(error => show($("#design-output"), error.message));
setInterval(updateStatus, 1500);

window.addEventListener("beforeunload", () => {
  workerClient?.terminate("Page unload");
  speaker?.close?.();
});
