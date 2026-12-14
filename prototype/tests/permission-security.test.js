import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createAudioProviderSession } from "./helpers/audio-provider.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { mountPermissionPrompts } from "../modules/permission-prompts.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function installApp(env, {
  id = "redteam.permission.target",
  requested = ["audio.out.speaker"]
} = {}) {
  const file = await createDemoBap(env.systemServices, {
    id,
    name: "Permission Security Target",
    requested
  });
  const app = await env.core.installer.install(file, true);
  const session = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard"
  });
  return { app, session };
}

async function startManager(env) {
  const session = env.kernel.createSession({
    appId: "com.system.permissions", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(session, "system.permissions");
  const dispose = await startPermissionsService({
    core: env.core, session, systemServices: env.systemServices
  });
  return { session, dispose };
}

function createPromptHarness(core) {
  class TestButton {
    constructor(action, owner) {
      this.dataset = { action };
      this.disabled = false;
      this.owner = owner;
    }
    click(event = { isTrusted: true }) {
      if (this.disabled) return;
      this.owner.listeners.get("baklava:design-action")?.({
        type: "baklava:design-action",
        detail: { action: this.dataset.action, appId: "", originalEvent: event }
      });
    }
  }

  const root = {
    ownerDocument: { documentElement: { lang: "ru" } },
    dataset: {},
    hidden: true,
    buttons: [],
    listeners: new Map(),
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    removeEventListener(type) { this.listeners.delete(type); },
    replaceChildren() { this.buttons = []; }
  };

  const renderButtons = (tree, target) => {
    target.buttons = [];
    const visit = node => {
      if (node?.component === "Button" && node.props?.action) {
        target.buttons.push(new TestButton(node.props.action, target));
      }
      for (const child of node?.children || []) visit(child);
    };
    visit(tree);
  };
  const design = {
    async openPopup(tree, target) {
      renderButtons(tree, target);
      return {
        id: "test-system-permission-popup",
        update: async nextTree => renderButtons(nextTree, target),
        close: () => { target.buttons = []; }
      };
    }
  };

  return { root, core: { kernel: core.kernel, design } };
}

async function waitFor(predicate, message, timeoutMs = 2500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(message);
}

test("an installed app cannot create a request for a capability absent from its signed manifest", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  try {
    const { session } = await installApp(env, {
      id: "redteam.permission.undeclared",
    });

    assert.throws(
      () => env.core.policy.request(session, "device.camera"),
      error => error.code === "EACCES"
    );
    assert.equal(env.systemServices.pendingPermissionRequests().length, 0);
    assert.ok(env.kernel.audit.some(entry =>
      entry.type === "permission.reject" &&
      entry.detail.reason === "capability_not_declared_by_installed_app"
    ));
  } finally {
    await env.ready;
  }
});

test("permission queue deduplicates identical requests, caps per app, and expires stale requests", async () => {
  let now = 1000;
  const env = createPrototypeEnvironment({
    documentRef: null,
    permissionClock: () => now
  });
  try {
    const { session } = await installApp(env, {
      id: "redteam.permission.queue",
      requested: ["audio.out.speaker"]
    });
    const requests = [];
    for (let index = 0; index < 8; index += 1) {
      requests.push(env.core.policy.request(session, "audio.out.speaker", {
        path: "redteam.scope." + index
      }));
    }
    assert.ok(requests.every(item => item.status === "pending"));
    const duplicate = env.core.policy.request(session, "audio.out.speaker", {
      path: "redteam.scope.0"
    });
    assert.equal(duplicate.requestId, requests[0].requestId);
    assert.throws(
      () => env.core.policy.request(session, "audio.out.speaker", { path: "redteam.scope.overflow" }),
      error => error.code === "EBUSY"
    );
    assert.equal(env.systemServices.pendingPermissionRequests().length, 8);

    now += 5 * 60 * 1000 + 1;
    assert.equal(env.kernel.permissionRequestStatus(session, requests[0].requestId), "expired");
    assert.equal(env.systemServices.pendingPermissionRequests().length, 0);
    const next = env.core.policy.request(session, "audio.out.speaker", {
      path: "redteam.scope.after-expiry"
    });
    assert.equal(next.status, "pending");
    assert.notEqual(next.requestId, requests[0].requestId);
    assert.ok(env.kernel.audit.some(entry =>
      entry.type === "permission.reject" && entry.detail.reason === "per_app_pending_limit"
    ));
    assert.ok(env.kernel.audit.some(entry =>
      entry.type === "permission.expire" && entry.detail.requestId === requests[0].requestId
    ));
  } finally {
    await env.ready;
  }
});

test("Router dispatch revalidates the client's exact scoped grant after provider registration", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  try {
    const { session } = await installApp(env, {
      id: "redteam.permission.scope",
      requested: ["audio.out.speaker"]
    });
    const providerSession = await createAudioProviderSession(env);
    await env.core.router.attach(providerSession, "audio.out.speaker", {
      stateless: true,
      process: async frame => ({ samples: frame.samples.length })
    });
    const first = env.core.policy.request(session, "audio.out.speaker", {
      path: "audio.out.speaker"
    });
    await env.permissionsUI.decide(first.requestId, true);
    assert.deepEqual(await env.core.router.process(session, "audio.out.speaker", {
      samples: new Float32Array(64), sampleRate: 48000
    }), { samples: 64 });

    await env.core.policy.revoke(session, "audio.out.speaker");
    const narrower = env.core.policy.request(session, "audio.out.speaker", {
      path: "redteam.other.audio.route"
    });
    await env.permissionsUI.decide(narrower.requestId, true);

    await assert.rejects(
      env.core.router.process(session, "audio.out.speaker", {
        samples: new Float32Array(64), sampleRate: 48000
      }),
      error => error.code === "EACCES"
    );
    assert.ok(env.kernel.audit.some(entry =>
      entry.type === "authorization.denied" &&
      entry.detail.operation === "router.process" &&
      entry.detail.reason === "capability_missing"
    ));
  } finally {
    await env.ready;
  }
});

test("Permissions service rejects app callers even when request payload spoofs a manager identity", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  let manager;
  try {
    const { app, session } = await installApp(env, {
      id: "redteam.permission.manager-gate",
      requested: ["audio.out.speaker"]
    });
    manager = await startManager(env);
    // Give the attacker the route capability in this test so the service's own
    // manager-session check, not the Router's outer gate, is what rejects it.
    env.systemServices.grantBuiltin(session, "system.permissions");

    const requests = [
      { action: "snapshot" },
      { action: "pending" },
      { action: "decide", requestId: "forged-request-id", approved: true },
      {
        action: "set",
        appId: app.id,
        capability: "audio.out.speaker",
        enabled: true,
        scope: { path: "audio.out.speaker" }
      }
    ];
    for (const request of requests) {
      await assert.rejects(
        env.core.kernel.router.process(session, "system.permissions", {
          ...request,
          session: { appId: "com.system.permissions", uid: "system" }
        }),
        error => error.code === "EACCES"
      );
    }
    assert.equal(env.core.policy.check(session, "audio.out.speaker", {
      path: "audio.out.speaker"
    }), false);
  } finally {
    manager?.dispose();
    await env.ready;
  }
});

test("real Router/Kernel permission prompt accepts a trusted Allow click exactly once", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  let manager;
  let disposePrompt;
  try {
    const { session } = await installApp(env, {
      id: "redteam.permission.allow-click",
      requested: ["audio.out.speaker"]
    });
    manager = await startManager(env);
    const scope = { path: "redteam.consent.allow-click" };
    const request = env.core.policy.request(session, "audio.out.speaker", scope);
    assert.equal(request.status, "pending");

    const harness = createPromptHarness(env.core);
    disposePrompt = mountPermissionPrompts(harness.root, {
      core: harness.core, session: manager.session, pollInterval: 60000,
      windowManager: { getActivityHost: () => ({ activityLayer: harness.root }) }
    });
    await waitFor(
      () => harness.root.buttons.some(button => button.dataset.action === "permission-allow"),
      "System Allow button was not rendered from the real pending queue"
    );

    harness.root.buttons.find(button => button.dataset.action === "permission-allow")
      .click({ isTrusted: false });
    await delay(20);
    assert.equal(env.kernel.permissionRequestStatus(session, request.requestId), "pending");
    assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), false);

    await waitFor(
      () => harness.root.buttons.some(button => button.dataset.action === "permission-allow"),
      "Allow button was not rendered after rejecting the synthetic event"
    );
    const allow = harness.root.buttons.find(button => button.dataset.action === "permission-allow");
    allow.click({ isTrusted: true });
    allow.click({ isTrusted: true });

    await waitFor(
      () => env.kernel.permissionRequestStatus(session, request.requestId) !== "pending",
      "Kernel did not commit the trusted Allow decision"
    );
    assert.equal(env.kernel.permissionRequestStatus(session, request.requestId), "granted");
    assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), true);
    assert.equal(env.core.policy.check(session, "audio.out.speaker", {
      path: "redteam.consent.different-scope"
    }), false);
    assert.equal(env.kernel.audit.filter(entry =>
      entry.type === "permission.grant" && entry.detail.requestId === request.requestId
    ).length, 1);
    assert.equal(harness.root.hidden, true);
  } finally {
    disposePrompt?.();
    manager?.dispose();
    await env.ready;
  }
});

test("trusted permission decisions reuse the HMAC-verified package snapshot while its descriptor is unchanged", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef:null, durableStateStore:durableStore });
  let manager;
  try {
    const { app, session } = await installApp(env, {
      id: "redteam.permission.cached-package",
      requested: ["audio.out.speaker"]
    });
    manager = await startManager(env);

    const packageFilesPrefix = "packages-v2/users/local/apps/" + app.id + "/files/";
    const originalListKeys = durableStore.listKeys.bind(durableStore);
    let packageFileIndexReads = 0;
    durableStore.listKeys = async prefix => {
      if (prefix === packageFilesPrefix) packageFileIndexReads += 1;
      return originalListKeys(prefix);
    };

    const scope = { path:"audio.out.speaker" };
    const request = env.core.policy.request(session, "audio.out.speaker", scope);
    assert.equal(request.status, "pending");
    const startedAt = Date.now();
    const decision = await env.core.kernel.router.process(manager.session, "system.permissions", {
      action:"decide", requestId:request.requestId, capability:request.capability, approved:true
    });
    assert.equal(decision.status, "granted");
    assert.equal(env.kernel.permissionRequestStatus(session, request.requestId), "granted");
    assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), true);
    assert.equal(packageFileIndexReads, 0,
      "an unchanged publisher-verified descriptor must not trigger full BAP file-index reconstruction");
    assert.ok(Date.now() - startedAt < 5000,
      "the persistent permission decision must finish without waiting for a full package reload");
  } finally {
    manager?.dispose();
    await env.ready;
  }
});

test("trusted Deny click completes the same Kernel request without creating a grant", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  let manager;
  let disposePrompt;
  try {
    const { session } = await installApp(env, {
      id: "redteam.permission.deny-click",
      requested: ["audio.out.speaker"]
    });
    manager = await startManager(env);
    const scope = { path: "redteam.consent.deny-click" };
    const request = env.core.policy.request(session, "audio.out.speaker", scope);

    const harness = createPromptHarness(env.core);
    disposePrompt = mountPermissionPrompts(harness.root, {
      core: harness.core, session: manager.session, pollInterval: 60000,
      windowManager: { getActivityHost: () => ({ activityLayer: harness.root }) }
    });
    await waitFor(
      () => harness.root.buttons.some(button => button.dataset.action === "permission-deny"),
      "System Deny button was not rendered"
    );
    harness.root.buttons.find(button => button.dataset.action === "permission-deny")
      .click({ isTrusted: true });

    await waitFor(
      () => env.kernel.permissionRequestStatus(session, request.requestId) !== "pending",
      "Kernel did not commit the trusted Deny decision"
    );
    assert.equal(env.kernel.permissionRequestStatus(session, request.requestId), "denied");
    assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), false);
    assert.equal(env.kernel.audit.filter(entry =>
      entry.type === "permission.deny" && entry.detail.requestId === request.requestId
    ).length, 1);
  } finally {
    disposePrompt?.();
    manager?.dispose();
    await env.ready;
  }
});

test("uninstall cancels pending consent and reinstall cannot resurrect its grant", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  try {
    const { app, session } = await installApp(env, {
      id: "redteam.permission.uninstall-race",
      requested: ["audio.out.speaker"]
    });
    const scope = { path: "redteam.uninstall.pending" };
    const request = env.core.policy.request(session, "audio.out.speaker", scope);
    await env.core.installer.uninstall(app.id);

    await assert.rejects(
      env.permissionsUI.decide(request.requestId, true),
      error => error.code === "ENOENT"
    );
    const next = await installApp(env, {
      id: app.id,
      requested: ["audio.out.speaker"]
    });
    assert.equal(env.core.policy.check(next.session, "audio.out.speaker", scope), false);
    assert.equal(env.kernel.audit.some(entry =>
      entry.type === "permission.grant" && entry.detail.requestId === request.requestId
    ), false);
  } finally {
    await env.ready;
  }
});
