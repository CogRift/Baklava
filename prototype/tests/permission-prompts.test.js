import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { permissionScopeDescription, mountPermissionPrompts } from "../modules/permission-prompts.js";
import { startSignedSystemProcess } from "./helpers/system-packages.js";


test("system permission prompt shows exact origin and methods for scoped grants", () => {
  assert.equal(
    permissionScopeDescription("network.egress", {
      origin: "https://api.example.test",
      methods: ["GET", "POST"]
    }, "ru"),
    "Адрес: https://api.example.test · Методы: GET, POST"
  );
  assert.equal(
    permissionScopeDescription("audio.out.speaker", {
      path: "audio.out.speaker"
    }, "en"),
    "Audio route: audio.out.speaker"
  );
});

async function setup(requested = ["device.location"]) {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices, {
    id: "mock.permission.demo",
    name: "Mock Permission Demo",
    requested
  });
  const app = await env.core.installer.install(file, true);
  const appSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard"
  });
  const managerSession = await startSignedSystemProcess(env, "com.system.permissions", {
    processName: "Permissions Manager"
  });
  const dispose = await startPermissionsService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });
  return { env, app, appSession, managerSession, dispose };
}

test("normal User installs silently suppress privileged-only declarations; Privileged User installs may prompt", async () => {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices, {
    id: "priv.permission.demo",
    name: "Privileged Permission Demo",
    requested: ["system-api.dynarouter.edit"]
  });

  const ordinary = await env.core.installer.install(file, true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal"
  });
  assert.equal(ordinary.distribution, "user");
  assert.equal(ordinary.privilegeLevel, "normal");
  assert.deepEqual(ordinary.requested, ["input.events"], "the effective request set omits privileged-only declarations");
  const ordinarySession = env.kernel.createSession({ appId: ordinary.id, uid: "local", packageDistribution: "user" });
  assert.throws(() => env.core.policy.request(ordinarySession, "system-api.dynarouter.edit"),
    error => error.code === "EACCES");
  assert.equal(env.systemServices.pendingPermissionRequests().length, 0,
    "normal-profile applications must not enqueue privileged prompts");

  await env.core.installer.uninstall(ordinary.id);
  const privileged = await env.core.installer.install(file, true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "privileged",
    privilegeConfirmed: true
  });
  const appSession = env.kernel.createSession({ appId: privileged.id, uid: "local", packageDistribution: "user" });
  assert.equal(appSession.packageDistribution, "user");
  assert.equal(appSession.packagePrivilegeLevel, "privileged");

  const managerSession = await startSignedSystemProcess(env, "com.system.permissions", {
    processName: "Permissions Manager"
  });
  const dispose = await startPermissionsService({ core: env.core, session: managerSession, systemServices: env.systemServices });
  try {
    const request = env.core.policy.request(appSession, "system-api.dynarouter.edit");
    assert.equal(request.status, "pending");
    const pending = await env.core.kernel.router.process(managerSession, "system.permissions", { action: "pending" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].appId, privileged.id);
    const decision = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "decide", requestId: request.requestId, capability: request.capability, approved: true
    });
    assert.equal(decision.status, "granted");
    assert.equal(env.core.policy.check(appSession, "system-api.dynarouter.edit"), true);
  } finally {
    await dispose();
  }
});

test("privileged-only APIs cannot be used by Normal packages regardless of User distribution", async () => {
  const env = createPrototypeEnvironment();
  const ordinaryFile = await createDemoBap(env.systemServices, {
    id: "apps.privilege.denied", name: "Ordinary app", requested: ["audio.out.speaker"]
  });
  const ordinary = await env.core.installer.install(ordinaryFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal"
  });
  const ordinarySession = env.kernel.createSession({ appId: ordinary.id, uid: "local", packageDistribution: "user" });
  assert.throws(() => env.core.policy.request(ordinarySession, "system-api.dynarouter.edit"),
    error => error.code === "EACCES");

  const privilegedFile = await createDemoBap(env.systemServices, {
    id: "privilege.request.allowed", name: "Privileged app", requested: ["system-api.dynarouter.edit"]
  });
  const privileged = await env.core.installer.install(privilegedFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "privileged",
    privilegeConfirmed: true
  });
  const privilegedSession = env.kernel.createSession({
    appId: privileged.id, uid: "local", packageDistribution: "user"
  });
  const request = env.core.policy.request(privilegedSession, "system-api.dynarouter.edit");
  assert.equal(request.status, "pending");
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(privilegedSession, "system-api.dynarouter.edit"), true);
});

test("permission prompt queue is visible only to the trusted Permissions app", async () => {
  const { env, appSession, managerSession, dispose } = await setup();
  try {
    const request = env.core.policy.request(appSession, "device.location");
    assert.equal(request.status, "pending");
    const queue = await env.core.kernel.router.process(managerSession, "system.permissions", { action: "pending" });
    assert.equal(queue.length, 1);
    assert.equal(queue[0].requestId, request.requestId);
    assert.equal(queue[0].appId, "mock.permission.demo");
    const attackerFile = await createDemoBap(env.systemServices, {
      id: "permission.attacker", name: "Permission Attacker", requested: []
    });
    await env.core.installer.install(attackerFile, true, { mode: "isolation", distribution: "user" });
    const attacker = env.kernel.createSession({
      appId: "permission.attacker", uid: "local", packageDistribution: "user", sandboxMode: "standard"
    });
    await assert.rejects(
      env.core.kernel.router.process(attacker, "system.permissions", { action: "pending" }),
      error => error.code === "EACCES"
    );
  } finally { dispose(); }
});

test("fullscreen prompt uses the trusted desktop portal only for a Kernel-authorized queue item", async () => {
  let pending = true;
  let decision = null;
  const request = {
    requestId: "request-fullscreen",
    appId: "mock.permission.demo",
    appName: "Mock Permission Demo",
    capability: "device.location",
    scope: {},
    processId: "fullscreen-request-process",
    presentation: "fullscreen"
  };
  const portal = {};
  const router = {
    async process(_session, path, payload) {
      assert.equal(path, "system.permissions");
      if (payload.action === "pending") return pending ? [request] : [];
      if (payload.action === "decide") {
        decision = payload.approved;
        pending = false;
        return { status: payload.approved ? "granted" : "denied", capability: request.capability };
      }
      throw new Error("Unexpected permission prompt action: " + payload.action);
    }
  };
  class TestButton {
    constructor(action, owner) { this.dataset = { action }; this.disabled = false; this.owner = owner; }
    click() {
      this.owner.listeners.get("baklava:design-action")?.({
        detail: { action: this.dataset.action, originalEvent: { isTrusted: true } }
      });
    }
  }
  const root = {
    ownerDocument: { documentElement: { lang: "ru" } },
    dataset: {}, hidden: true, buttons: [], listeners: new Map(),
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    removeEventListener(type) { this.listeners.delete(type); },
    replaceChildren() { this.buttons = []; },
    querySelectorAll() { return this.buttons; },
    querySelector() { return null; }
  };
  const core = {
    kernel: { router },
    design: {
      async openPopup(tree, target, _session, options) {
        assert.equal(options.fullscreen, true);
        assert.equal(options.systemPermissionPrompt, true);
        assert.equal(options.permissionPrompt, true);
        assert.equal(options.portalTarget, undefined);
        const render = nextTree => {
          target.buttons = [];
          const visit = node => {
            if (node?.component === "Button" && node.props?.action) {
              target.buttons.push(new TestButton(node.props.action, target));
            }
            for (const child of node?.children || []) visit(child);
          };
          visit(nextTree);
        };
        render(tree);
        return {
          update: async nextTree => render(nextTree),
          close: () => { target.buttons = []; }
        };
      }
    }
  };
  const dispose = mountPermissionPrompts(root, {
    core, session: {}, pollInterval: 60000,
    windowManager: { getActivityHost() { assert.fail("Fullscreen prompts must not resolve an app window"); } }
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    const button = root.buttons.find(item => item.dataset.action === "permission-allow");
    assert.ok(button, "fullscreen permission prompt should be rendered");
    button.click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(decision, true);
    assert.equal(pending, false);
  } finally { dispose(); }
});

test("fullscreen permission presentation requires its own existing grant and preserves the caller process", async () => {
  const { env, appSession, managerSession, dispose } = await setup([
    "device.location", "ui.dialog.fullscreen"
  ]);
  try {
    assert.throws(
      () => env.core.policy.request(appSession, "device.location", {}, { presentation: "fullscreen" }),
      error => error.code === "EACCES"
    );
    let queue = await env.core.kernel.router.process(
      managerSession, "system.permissions", { action: "pending" }
    );
    assert.equal(queue.length, 0,
      "Kernel must reject a fullscreen prompt before it reaches the trusted queue");

    const fullscreenGrant = env.core.policy.request(
      appSession, "ui.dialog.fullscreen", {}, { presentation: "window" }
    );
    assert.equal(fullscreenGrant.status, "pending");
    assert.equal(fullscreenGrant.presentation, "window");
    queue = await env.core.kernel.router.process(
      managerSession, "system.permissions", { action: "pending" }
    );
    assert.equal(queue.length, 1);
    assert.equal(queue[0].presentation, "window");
    await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "decide",
      requestId: fullscreenGrant.requestId,
      capability: fullscreenGrant.capability,
      approved: true
    });
    assert.equal(env.core.policy.check(appSession, "ui.dialog.fullscreen"), true);

    const request = env.core.policy.request(
      appSession, "device.location", {}, { presentation: "fullscreen" }
    );
    assert.equal(request.status, "pending");
    assert.equal(request.presentation, "fullscreen");
    queue = await env.core.kernel.router.process(
      managerSession, "system.permissions", { action: "pending" }
    );
    assert.equal(queue.length, 1);
    assert.equal(queue[0].requestId, request.requestId);
    assert.equal(queue[0].presentation, "fullscreen");
    assert.equal(queue[0].processId, appSession.processId,
      "queue metadata must retain the exact requesting process for window routing");
  } finally { dispose(); }
});

test("read-only permission queue polling does not append per-poll audit noise", async () => {
  const { env, managerSession, dispose } = await setup();
  try {
    const before = env.kernel.audit.length;
    for (let index = 0; index < 40; index += 1) {
      const queue = await env.core.kernel.router.process(
        managerSession, "system.permissions", { action: "pending" }
      );
      assert.deepEqual(queue, []);
    }
    assert.equal(env.kernel.audit.length, before,
      "permission requests and decisions are audited at their Kernel mutation points; background polling is not");
  } finally { dispose(); }
});

test("fake location selection grants only the selected fixture and returns it through Router", async () => {
  const { env, appSession, managerSession, dispose } = await setup();
  try {
    const request = env.core.policy.request(appSession, "device.location");
    const decision = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "decide",
      requestId: request.requestId,
      capability: "device.location",
      approved: true,
      mock: true,
      mockId: "location.city-center"
    });
    assert.equal(decision.status, "granted");
    assert.equal(env.core.policy.check(appSession, "device.location", {
      mode: "mock", mockId: "location.city-center"
    }), true);
    assert.deepEqual(
      env.core.policy.request(appSession, "device.location", {
        mode: "mock", mockId: "location.city-center"
      }),
      { status: "granted", capability: "device.location" },
      "the exact mock scope must resolve to its existing grant"
    );
    assert.equal(env.core.policy.check(appSession, "device.location", {
      mode: "mock", mockId: "location.coast"
    }), false);
    const data = await env.core.kernel.router.process(appSession, "device.location", {
      mockId: "location.city-center"
    });
    assert.equal(data.source, "mock");
    assert.equal(data.latitude, 59.437);
    assert.equal(data.longitude, 24.7536);
    await assert.rejects(
      env.core.kernel.router.process(appSession, "device.location", {
        mockId: "location.coast"
      }),
      error => error.code === "EACCES"
    );
  } finally { dispose(); }
});

test("fake camera fixtures are explicit and unknown fixture IDs are rejected", async () => {
  const { env, appSession, managerSession, dispose } = await setup(["device.camera"]);
  try {
    const request = env.core.policy.request(appSession, "device.camera");
    await assert.rejects(
      env.core.kernel.router.process(managerSession, "system.permissions", {
        action: "decide",
        requestId: request.requestId,
        capability: "device.camera",
        approved: true,
        mock: true,
        mockId: "camera.unknown"
      }),
      error => error.code === "EINVAL"
    );
    const decision = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "decide",
      requestId: request.requestId,
      capability: "device.camera",
      approved: true,
      mock: true,
      mockId: "camera.color-bars"
    });
    assert.equal(decision.status, "granted");
    const data = await env.core.kernel.router.process(appSession, "device.camera", {
      mockId: "camera.color-bars"
    });
    assert.equal(data.kind, "video-frame");
    assert.equal(data.pattern, "smpte-color-bars");
  } finally { dispose(); }
});


test("MD3 permission prompt buttons directly commit Allow and Deny decisions", async () => {
  for (const approved of [true, false]) {
    let pending = true;
    let decision = null;
    const request = {
      requestId: approved ? "request-allow" : "request-deny",
      appId: "mock.permission.demo",
      appName: "Mock Permission Demo",
      capability: "device.location",
      scope: {},
      processId: "permission-request-process",
      presentation: "window"
    };
    const portalTarget = {};
    const router = {
      async process(_session, path, payload) {
        assert.equal(path, "system.permissions");
        if (payload.action === "pending") return pending ? [request] : [];
        if (payload.action === "decide") {
          decision = payload.approved;
          pending = false;
          return { status: approved ? "granted" : "denied", capability: request.capability };
        }
        throw new Error("Unexpected permission prompt action: " + payload.action);
      }
    };
    class TestButton {
      constructor(action, owner) { this.dataset = { action }; this.disabled = false; this.owner = owner; }
      click(event = { isTrusted: true }) {
        this.owner.listeners.get("baklava:design-action")?.({
          detail: { action: this.dataset.action, originalEvent: event }
        });
      }
    }
    const root = {
      ownerDocument: { documentElement: { lang: "ru" } },
      dataset: {}, hidden: true, buttons: [], listeners: new Map(),
      addEventListener(type, listener) { this.listeners.set(type, listener); },
      removeEventListener(type) { this.listeners.delete(type); },
      replaceChildren() { this.buttons = []; },
      querySelectorAll(selector) {
        assert.equal(selector, "button[data-component='Button'][data-action]");
        return this.buttons;
      },
      querySelector() { return null; }
    };
    const core = {
      kernel: { router },
      design: {
        async openPopup(tree, target, _session, options) {
          assert.equal(options.fullscreen, false);
          assert.equal(options.portalTarget, portalTarget);
          assert.equal(options.permissionPrompt, true);
          const render = nextTree => {
            target.buttons = [];
            const visit = node => {
              if (node?.component === "Button" && node.props?.action) {
                target.buttons.push(new TestButton(node.props.action, target));
              }
              for (const child of node?.children || []) visit(child);
            };
            visit(nextTree);
          };
          render(tree);
          return {
            id: "test-permission-popup",
            update: async nextTree => render(nextTree),
            close: () => { target.buttons = []; }
          };
        }
      }
    };
    const dispose = mountPermissionPrompts(root, {
      core, session: {}, pollInterval: 60000,
      windowManager: {
        getActivityHost(processId) {
          assert.equal(processId, request.processId);
          return { activityLayer: portalTarget };
        }
      }
    });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const action = approved ? "permission-allow" : "permission-deny";
      const button = root.buttons.find(item => item.dataset.action === action);
      assert.ok(button, action + " button should be rendered");
      button.click();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(decision, approved);
      assert.equal(pending, false);
      assert.equal(root.hidden, true);
    } finally { dispose(); }
  }
});
