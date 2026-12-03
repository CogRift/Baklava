import test from "node:test";
import assert from "node:assert/strict";
import { KernelError } from "../modules/contracts.js";
import {
  SystemExtensionManager,
  validateSystemExtensionDescriptor
} from "../modules/system-extension-manager.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { computePackageDigest, verifyPackageDigest } from "../modules/package-integrity.js";

const DIGEST = "b".repeat(64);
const actor = { appId: "com.system.extension-manager", uid: "system" };
const allowed = new Set([
  "system-api.extensions.install",
  "system-api.extensions.manage",
  "system-api.test-module.call"
]);

const digest = async value => {
  const data = new TextEncoder().encode(JSON.stringify(value));
  const result = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(result)].map(value => value.toString(16).padStart(2, "0")).join("");
};

function makeManager(t, { signature = true, loader, timeoutMs = 5000, storage = new MemoryDurableStateStore() } = {}) {
  const manager = new SystemExtensionManager({
    verifySignature: async pkg => signature && pkg.signature === "valid",
    verifyPackageDigestFn: async () => true,
    authorize: async (who, capability) => {
      if (!who || who.appId !== actor.appId || who.uid !== actor.uid || !allowed.has(capability)) {
        throw new KernelError("EACCES", "Denied");
      }
    },
    loadSystemModule: loader || (async () => ({ start() {}, healthCheck() { return true; }, stop() {} })),
    digest,
    timeoutMs,
    storage
  });
  t.after(() => {});
  return manager;
}

function descriptor(overrides = {}) {
  return {
    id: "com.system.theme-overlay",
    version: "1.0.0",
    type: "overlay",
    targets: [],
    dependencies: [],
    conflicts: [],
    capabilities: [],
    priority: 10,
    extensionPoints: [],
    ...overrides
  };
}

function pkg(desc, payload = null) {
  const resolvedPayload = payload || (desc.type === "overlay" ? { resources: {} } : {});
  return {
    descriptor: desc,
    payload: resolvedPayload,
    sha256: DIGEST,
    signature: "valid"
  };
}

test("System extension descriptor validates identity/type/version/targets and priority", () => {
  assert.equal(validateSystemExtensionDescriptor(descriptor()).type, "overlay");
  assert.throws(() => validateSystemExtensionDescriptor(descriptor({ id: "../bad" })), error => error.code === "EINVAL");
  assert.throws(() => validateSystemExtensionDescriptor(descriptor({ type: "bap" })), error => error.code === "EINVAL");
  assert.throws(() => validateSystemExtensionDescriptor(descriptor({ version: "latest" })), error => error.code === "EINVAL");
  assert.throws(() => validateSystemExtensionDescriptor(descriptor({ priority: 9999 })), error => error.code === "EINVAL");
});

test("System extension install verifies publisher signature and refuses unsigned packages", async t => {
  const manager = makeManager(t);
  await assert.rejects(manager.install({ appId: "com.test", uid: "u1" }, pkg(descriptor())),
    error => error.code === "EACCES");
  await assert.rejects(manager.install(actor, { ...pkg(descriptor()), signature: "bad" }),
    error => error.code === "E_INTEGRITY");
  assert.equal(manager.list().length, 0);
});

test("System Module runs through trusted loader, health checks and explicit lifecycle", async t => {
  const manager = makeManager(t);
  const lifecycle = [];
  const result = await manager.install(actor, pkg(descriptor({
    id: "com.system.metrics",
    type: "system-module",
    capabilities: ["system-api.test-module.call"]
  }), {}));
  assert.equal(result.state, "ready");
  await manager.disable(actor, "com.system.metrics");
  assert.equal(manager.status("com.system.metrics").state, "disabled");
  await manager.enable(actor, "com.system.metrics");
  assert.equal(manager.status("com.system.metrics").state, "ready");
  await manager.uninstall(actor, "com.system.metrics");
  assert.equal(manager.status("com.system.metrics"), null);
});

test("Declarative patch checks target/extension point/precondition and is reversible", async t => {
  const manager = makeManager(t);
  manager.registerTarget("com.system.settings", "1.0.0", { accent: "blue", density: "compact" },
    ["settings.theme"]);
  const base = { accent: "blue", density: "compact" };
  const expected = await digest("blue");
  const desc = descriptor({
    id: "com.system.patch.accent",
    type: "patch",
    targets: [{ id: "com.system.settings", version: "^1.0.0" }],
    extensionPoints: ["settings.theme"]
  });
  await manager.install(actor, pkg(desc, {
    operations: [{
      target: "com.system.settings",
      extensionPoint: "settings.theme",
      key: "accent",
      action: "set",
      expectedSha256: expected,
      value: "violet"
    }]
  }));
  assert.equal(manager.target("com.system.settings").value.accent, "violet");
  await manager.disable(actor, desc.id);
  assert.deepEqual(manager.target("com.system.settings").value, base);
  await manager.enable(actor, desc.id);
  assert.equal(manager.target("com.system.settings").value.accent, "violet");
  await manager.uninstall(actor, desc.id);
  assert.deepEqual(manager.target("com.system.settings").value, base);
});

test("Patch precondition mismatch and undeclared target are rejected without partial mutation", async t => {
  const manager = makeManager(t);
  manager.registerTarget("com.system.settings", "1.0.0", { accent: "blue", spacing: 4 },
    ["settings.theme"]);
  const desc = descriptor({
    id: "com.system.patch.bad",
    type: "patch",
    targets: [{ id: "com.system.settings", version: "*" }],
    extensionPoints: ["settings.theme"]
  });
  await assert.rejects(manager.install(actor, pkg(desc, {
    operations: [
      {
        target: "com.system.settings", extensionPoint: "settings.theme", key: "accent",
        action: "set", expectedSha256: "0".repeat(64), value: "red"
      },
      {
        target: "com.system.settings", extensionPoint: "settings.theme", key: "spacing",
        action: "set", expectedSha256: "0".repeat(64), value: 8
      }
    ]
  })), error => error.code === "ESTALE");
  assert.deepEqual(manager.target("com.system.settings").value, { accent: "blue", spacing: 4 });
});

test("Overlays merge deterministically by priority and reject equal-priority conflicts", async t => {
  const manager = makeManager(t, { signature: true });
  await manager.install(actor, pkg(descriptor({
    id: "com.system.overlay.low", priority: 1
  }), { resources: { "theme.accent": "blue", "icon.home": "home-blue" } }));
  await manager.install(actor, pkg(descriptor({
    id: "com.system.overlay.high", priority: 20
  }), { resources: { "theme.accent": "violet" } }));
  assert.deepEqual(manager.resources(), { "theme.accent": "violet", "icon.home": "home-blue" });
  await assert.rejects(manager.install(actor, pkg(descriptor({
    id: "com.system.overlay.conflict", priority: 20
  }), { resources: { "theme.accent": "red" } })), error => error.code === "EEXIST");
  await manager.uninstall(actor, "com.system.overlay.high");
  assert.equal(manager.resources()["theme.accent"], "blue");
});

test("System extension dependencies and explicit conflicts are enforced", async t => {
  const manager = makeManager(t);
  await manager.install(actor, pkg(descriptor({ id: "com.system.base" })));
  await manager.install(actor, pkg(descriptor({
    id: "com.system.child",
    dependencies: [{ id: "com.system.base", version: "^1.0.0" }]
  })));
  await assert.rejects(manager.install(actor, pkg(descriptor({
    id: "com.system.conflict",
    conflicts: ["com.system.base"]
  }))), error => error.code === "EEXIST");
  await assert.rejects(manager.uninstall(actor, "com.system.base"), error => error.code === "EBUSY");
});

test("Safe Mode disables modules and overlays and blocks new activations", async t => {
  const manager = makeManager(t);
  await manager.install(actor, pkg(descriptor({
    id: "com.system.overlay.safe",
    priority: 1
  }), { resources: { "theme.accent": "red" } }));
  assert.equal(manager.resources()["theme.accent"], "red");
  const status = await manager.enterSafeMode(actor);
  assert.equal(status.safeMode, true);
  assert.deepEqual(manager.resources(), {});
  await assert.rejects(manager.enable(actor, "com.system.overlay.safe"), error => error.code === "ESHUTDOWN");
  await assert.rejects(manager.install(actor, pkg(descriptor({ id: "com.system.overlay.blocked" }))), error => error.code === "ESHUTDOWN");
  await manager.leaveSafeMode(actor);
  await manager.enable(actor, "com.system.overlay.safe");
  assert.equal(manager.resources()["theme.accent"], "red");
});

test("Overlay package update can roll back to the previous verified version", async t => {
  const manager = makeManager(t);
  const oldPackage = pkg(descriptor({
    id: "com.system.overlay.rollback",
    priority: 2,
    version: "1.0.0"
  }), { resources: { "theme.accent": "blue" } });
  await manager.install(actor, oldPackage);
  await manager.install(actor, pkg(descriptor({
    id: "com.system.overlay.rollback",
    priority: 2,
    version: "1.1.0"
  }), { resources: { "theme.accent": "violet" } }));
  assert.equal(manager.resources()["theme.accent"], "violet");
  const restored = await manager.rollback(actor, "com.system.overlay.rollback");
  assert.equal(restored.version, "1.0.0");
  assert.equal(manager.resources()["theme.accent"], "blue");
});

test("System Module health failure never publishes the candidate generation", async t => {
  const manager = makeManager(t, {
    loader: async () => ({
      start: async () => {},
      healthCheck: async () => false,
      stop: async () => {}
    })
  });
  const before = manager.status().generation;
  await assert.rejects(manager.install(actor, pkg(descriptor({
    id: "com.system.bad-module",
    type: "system-module"
  }))), error => error.code === "EIO");
  assert.equal(manager.status().generation, before);
  assert.equal(manager.status("com.system.bad-module"), null);
  assert.equal(manager.status().staging, 0);
});

test("Patch cannot target an undeclared extension point or replace arbitrary target files", async t => {
  const manager = makeManager(t);
  manager.registerTarget("com.system.settings", "1.0.0", { accent: "blue" }, ["settings.theme"]);
  const desc = descriptor({
    id: "com.system.patch.unregistered",
    type: "patch",
    targets: [{ id: "com.system.settings", version: "*" }],
    extensionPoints: ["settings.theme"]
  });
  await assert.rejects(manager.install(actor, pkg(desc, {
    operations: [{
      target: "com.system.settings",
      extensionPoint: "settings.security",
      key: "accent",
      action: "set",
      expectedSha256: await digest("blue"),
      value: "red"
    }]
  })), error => error.code === "EACCES");
  assert.deepEqual(manager.target("com.system.settings").value, { accent: "blue" });
});

test("System Module start and loader watchdog fail closed without publishing a staged module", async t => {
  const manager = makeManager(t, {
    timeoutMs: 30,
    loader: async () => ({
      start: () => new Promise(() => {}),
      stop: async () => {}
    })
  });
  const before = manager.status().generation;
  await assert.rejects(manager.install(actor, pkg(descriptor({
    id: "com.system.hung",
    type: "system-module"
  }))), error => error.code === "ETIMEDOUT");
  assert.equal(manager.status().generation, before);
  assert.equal(manager.status().staging, 0);
  assert.equal(manager.status().extensions.length, 0);
});

test("System Extension registry restores overlays and Safe Mode across manager reconstruction", async t => {
  const storage = new MemoryDurableStateStore();
  const manager1 = makeManager(t, { storage });
  const overlay = pkg(descriptor({
    id: "com.system.overlay.persistent",
    priority: 4
  }), { resources: { "theme.accent": "persisted-violet" } });
  await manager1.install(actor, overlay);
  assert.equal(manager1.resources()["theme.accent"], "persisted-violet");

  const manager2 = makeManager(t, { storage });
  const recovery = await manager2.recover(actor);
  assert.deepEqual(recovery.restored, ["com.system.overlay.persistent"]);
  assert.deepEqual(recovery.failed, []);
  assert.equal(manager2.resources()["theme.accent"], "persisted-violet");

  await manager2.enterSafeMode(actor);
  const manager3 = makeManager(t, { storage });
  const safeRecovery = await manager3.recover(actor);
  assert.equal(safeRecovery.safeMode, true);
  assert.equal(manager3.resources()["theme.accent"], undefined);
  assert.equal(manager3.status("com.system.overlay.persistent").state, "disabled");
});

test("System Extension manager rejects a persisted package if its content digest changed", async t => {
  const storage = new MemoryDurableStateStore();
  const packageRecord = pkg(descriptor({
    id: "com.system.overlay.tampered",
    priority: 2
  }), { resources: { "theme.accent": "blue" } });
  await storage.commit([{
    type: "put",
    key: "system.extensions/com.system.overlay.tampered",
    value: {
      schema: "system-extension-registry-v1",
      id: "com.system.overlay.tampered",
      descriptor: packageRecord.descriptor,
      digest: DIGEST,
      packageRecord
    }
  }]);
  const manager = new SystemExtensionManager({
    verifySignature: async () => true,
    verifyPackageDigestFn: async () => false,
    authorize: async () => {},
    storage
  });
  const result = await manager.recover(actor);
  assert.equal(result.restored.length, 0);
  assert.equal(result.failed[0].code, "E_INTEGRITY");
  assert.equal(manager.list().length, 0);
});

test("System Extension package digest covers descriptor/resources and detects mutation", async () => {
  const packageRecord = pkg(descriptor({
    id: "com.system.overlay.digest"
  }), { resources: { "theme.accent": "blue" } });
  packageRecord.sha256 = await computePackageDigest(packageRecord);
  assert.equal(await verifyPackageDigest(packageRecord, packageRecord.sha256), true);
  packageRecord.payload.resources["theme.accent"] = "red";
  assert.equal(await verifyPackageDigest(packageRecord, packageRecord.sha256), false);
});
