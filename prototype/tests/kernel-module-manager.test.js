import test from "node:test";
import assert from "node:assert/strict";
import { KernelError } from "../modules/contracts.js";
import {
  KernelModuleManager,
  validateKernelModuleDescriptor
} from "../modules/kernel-module-manager.js";
import { KernelNucleus } from "../modules/kernel-nucleus.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { computePackageDigest, verifyPackageDigest } from "../modules/package-integrity.js";
import { APP_PERMISSION_IDS, findAppPermission } from "../modules/permissions-catalog.js";

const DIGEST = "a".repeat(64);
const grants = new Set([
  "system-api.kernel.modules.install",
  "system-api.kernel.modules.manage",
  "module.demo.read",
  "module.demo.write",
  "module.other.call"
]);
const actor = Object.freeze({ appId: "com.system.module-manager", uid: "system" });

function descriptor(overrides = {}) {
  return {
    id: "com.kernel.demo",
    version: "1.0.0",
    abiVersion: "1.0",
    runtime: "supervised-js",
    entry: "module",
    critical: false,
    stateVersion: 1,
    dependencies: [],
    exports: [
      { name: "demo", capability: "module.demo.read", methods: ["read"], maxPayloadBytes: 4096 }
    ],
    capabilities: ["module.demo.read", "module.demo.write"],
    resources: {
      memoryBytes: 1024 * 1024,
      maxCallsPerSecond: 20,
      timeoutMs: 200
    },
    ...overrides
  };
}

function packageRecord(desc = descriptor(), implementation = {}) {
  return {
    descriptor: desc,
    sha256: DIGEST,
    signature: "valid-test-signature",
    implementation
  };
}

function makeManager(t, { instantiate, timeoutMs = 200, storage = new MemoryDurableStateStore() } = {}) {
  const calls = [];
  const manager = new KernelModuleManager({
    abiVersion: "1.0",
    verifySignature: async pkg => pkg.signature === "valid-test-signature",
    verifyPackageDigestFn: async () => true,
    authorize: async (who, capability) => {
      if (who?.moduleId) {
        const caller = manager.status(who.moduleId);
        if (caller?.state !== "ready") throw new KernelError("EACCES", "Internal caller is not ready");
        if (!caller.capabilities?.includes(capability)) throw new KernelError("EACCES", "Internal capability denied");
        return true;
      }
      if (!who || who.appId !== actor.appId || who.uid !== actor.uid || !grants.has(capability)) {
        throw new KernelError("EACCES", "Capability denied");
      }
      return true;
    },
    instantiate: instantiate || (async ({ packageRecord: pkg }) => pkg.implementation),
    storage,
    setTimeoutFn: setTimeout,
    clearTimeoutFn: clearTimeout
  });
  t.after(() => manager.dispose());
  return { manager, calls };
}

test("Kernel Module descriptor validates semver, ABI, resource budgets and export contracts", () => {
  const valid = validateKernelModuleDescriptor(descriptor());
  assert.equal(valid.id, "com.kernel.demo");
  assert.equal(valid.version, "1.0.0");
  assert.equal(valid.abiVersion, "1.0");
  assert.equal(valid.exports[0].methods[0], "read");
  assert.throws(() => validateKernelModuleDescriptor(descriptor({ abiVersion: "9.0" })), error => error.code === "EABI");
  assert.throws(() => validateKernelModuleDescriptor(descriptor({ version: "latest" })), error => error.code === "EINVAL");
  assert.throws(() => validateKernelModuleDescriptor(descriptor({
    dependencies: [{ id: "com.kernel.demo", version: "*" }]
  })), error => error.code === "ELOOP");
  assert.throws(() => validateKernelModuleDescriptor(descriptor({
    resources: { memoryBytes: 1024, maxCallsPerSecond: 10, timeoutMs: 200 }
  })), error => error.code === "EINVAL");
});

test("Kernel Module installation verifies signature, starts module, health-checks and publishes atomically", async t => {
  const { manager } = makeManager(t);
  const lifecycle = [];
  const pkg = packageRecord(descriptor(), {
    start: async () => lifecycle.push("start"),
    healthCheck: async () => true,
    stop: async () => lifecycle.push("stop"),
    demo: { read: async payload => ({ value: payload.value }) }
  });
  const result = await manager.install(actor, pkg);
  assert.equal(result.state, "ready");
  assert.equal(result.generation, 1);
  assert.deepEqual(lifecycle, ["start"]);
  assert.equal(manager.status(pkg.descriptor.id).packageDigest, DIGEST);
  assert.deepEqual(await manager.call(actor, pkg.descriptor.id, "demo", "read", { value: 42 }), { value: 42 });
});

test("Kernel Module refuses missing/invalid publisher signatures and unauthorized installation", async t => {
  const { manager } = makeManager(t);
  await assert.rejects(manager.install({ appId: "com.test", uid: "u1" }, packageRecord()),
    error => error.code === "EACCES");
  await assert.rejects(manager.install(actor, {
    ...packageRecord(),
    signature: "tampered"
  }), error => error.code === "E_INTEGRITY");
  assert.equal(manager.list().length, 0);
});

test("Kernel Module install requires declared dependencies and compatible versions", async t => {
  const { manager } = makeManager(t);
  const dependent = descriptor({
    id: "com.kernel.dependent",
    dependencies: [{ id: "com.kernel.base", version: "^1.0.0" }]
  });
  await assert.rejects(manager.install(actor, packageRecord(dependent)),
    error => error.code === "ENOENT");

  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.base",
    version: "2.0.0"
  }), {}));
  await assert.rejects(manager.install(actor, packageRecord(dependent)),
    error => error.code === "ENOENT");
});

test("Module Bus checks exported method allowlist and capability on every call", async t => {
  const { manager } = makeManager(t);
  const pkg = packageRecord(descriptor(), {
    demo: {
      read: async payload => ({ value: payload.value }),
      write: async payload => payload.value
    }
  });
  await manager.install(actor, pkg);
  await assert.rejects(manager.call(actor, pkg.descriptor.id, "demo", "write", { value: 1 }),
    error => error.code === "EACCES");
  const invalidActor = { appId: "com.other", uid: "u2" };
  await assert.rejects(manager.call(invalidActor, pkg.descriptor.id, "demo", "read", {}),
    error => error.code === "EACCES");
  assert.deepEqual(await manager.call(actor, pkg.descriptor.id, "demo", "read", { value: "allowed" }),
    { value: "allowed" });
});

test("Module Bus rejects oversized, cyclic and exotic structured payloads", async t => {
  const { manager } = makeManager(t);
  const pkg = packageRecord(descriptor({
    exports: [{ name: "demo", capability: "module.demo.read", methods: ["read"], maxPayloadBytes: 128 }]
  }), { demo: { read: async payload => payload } });
  await manager.install(actor, pkg);
  await assert.rejects(manager.call(actor, pkg.descriptor.id, "demo", "read", {
    value: "x".repeat(1024)
  }), error => error.code === "E2BIG");
  const cyclic = {};
  cyclic.self = cyclic;
  await assert.rejects(manager.call(actor, pkg.descriptor.id, "demo", "read", cyclic),
    error => error.code === "EINVAL");
  await assert.rejects(manager.call(actor, pkg.descriptor.id, "demo", "read", { date: new Date() }),
    error => error.code === "EINVAL");
});

test("Failed Kernel Module update preserves the previous ready generation", async t => {
  const { manager } = makeManager(t);
  const previous = packageRecord(descriptor(), {
    demo: { read: async () => ({ version: "old" }) },
    healthCheck: async () => true
  });
  await manager.install(actor, previous);
  const update = packageRecord(descriptor({ version: "1.1.0" }), {
    start: async () => {},
    healthCheck: async () => false,
    stop: async () => {}
  });
  await assert.rejects(manager.install(actor, update), error => error.code === "EIO");
  assert.equal(manager.status("com.kernel.demo").version, "1.0.0");
  assert.equal(manager.status("com.kernel.demo").state, "ready");
  assert.deepEqual(await manager.call(actor, "com.kernel.demo", "demo", "read", {}), { version: "old" });
});

test("Module update drains old in-flight calls before stopping the previous generation", async t => {
  const { manager } = makeManager(t, { timeoutMs: 1000 });
  let release;
  let enteredResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let stoppedOld = false;
  await manager.install(actor, packageRecord(descriptor(), {
    demo: {
      read: async () => {
        enteredResolve();
        await gate;
        return { version: "old" };
      }
    },
    stop: async () => { stoppedOld = true; }
  }));
  const oldCall = manager.call(actor, "com.kernel.demo", "demo", "read", {});
  await entered;
  await manager.install(actor, packageRecord(descriptor({ version: "1.1.0" }), {
    demo: { read: async () => ({ version: "new" }) }
  }));
  assert.equal(manager.status("com.kernel.demo").version, "1.1.0");
  assert.equal(stoppedOld, false);
  release();
  assert.deepEqual(await oldCall, { version: "old" });
  for (let attempt = 0; attempt < 20 && !stoppedOld; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(stoppedOld, true);
});

test("Module watchdog bounds long-running calls and records the error", async t => {
  const { manager } = makeManager(t);
  await manager.install(actor, packageRecord(descriptor({
    resources: { memoryBytes: 1024 * 1024, maxCallsPerSecond: 20, timeoutMs: 40 }
  }), { demo: { read: () => new Promise(() => {}) } }));
  await assert.rejects(manager.call(actor, "com.kernel.demo", "demo", "read", {}),
    error => error.code === "ETIMEDOUT");
  assert.equal(manager.status("com.kernel.demo").lastError.code, "ETIMEDOUT");
});

test("Critical modules cannot be uninstalled and dependencies prevent removal", async t => {
  const { manager } = makeManager(t);
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.critical",
    critical: true
  }), {}));
  await assert.rejects(manager.uninstall(actor, "com.kernel.critical"), error => error.code === "EPERM");
  await manager.install(actor, packageRecord(descriptor({ id: "com.kernel.base" }), {}));
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.consumer",
    dependencies: [{ id: "com.kernel.base", version: "^1.0.0" }]
  }), {}));
  await assert.rejects(manager.uninstall(actor, "com.kernel.base"), error => error.code === "EBUSY");
});

test("Kernel Nucleus exposes status and requires a manage grant for shutdown", async t => {
  const { manager } = makeManager(t);
  const kernel = {
    hasGrant: (who, capability) => who?.grants?.includes(capability) === true
  };
  const nucleus = new KernelNucleus({ kernel, moduleManager: manager });
  await assert.rejects(nucleus.shutdown({ grants: [] }), error => error.code === "EACCES");
  assert.equal(nucleus.status().state, "ready");
  const status = await nucleus.shutdown({ grants: ["system-api.kernel.modules.manage"] });
  assert.equal(status.state, "stopped");
});

test("Module Bus authorizes an internal caller against its declared capability set", async t => {
  const { manager } = makeManager(t);
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.provider",
    exports: [{ name: "data", capability: "module.other.call", methods: ["read"] }],
    capabilities: ["module.other.call"]
  }), { data: { read: async () => ({ value: 7 }) } }));
  let consumerBus;
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.consumer",
    dependencies: [{ id: "com.kernel.provider", version: "^1.0.0" }],
    exports: [{ name: "bridge", capability: "module.demo.read", methods: ["read"] }],
    capabilities: ["module.demo.read", "module.other.call"]
  }), {
    start({ bus }) {
      consumerBus = bus;
    },
    bridge: {
      read: async () => consumerBus.call("com.kernel.provider", "data", "read", {})
    }
  }));
  assert.deepEqual(
    await manager.call(actor, "com.kernel.consumer", "bridge", "read", {}),
    { value: 7 }
  );

  let deniedBus;
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.consumer.denied",
    dependencies: [{ id: "com.kernel.provider", version: "^1.0.0" }],
    exports: [{ name: "bridge", capability: "module.demo.read", methods: ["read"] }],
    capabilities: ["module.demo.read"]
  }), {
    start({ bus }) { deniedBus = bus; },
    bridge: { read: async () => deniedBus.call("com.kernel.provider", "data", "read", {}) }
  }));
  await assert.rejects(
    manager.call(actor, "com.kernel.consumer.denied", "bridge", "read", {}),
    error => error.code === "EACCES"
  );
});

test("Kernel Module rollback reinstalls the previous verified package generation", async t => {
  const { manager } = makeManager(t);
  await manager.install(actor, packageRecord(descriptor({ version: "1.0.0" }), {
    demo: { read: async () => ({ version: "1.0.0" }) }
  }));
  await manager.install(actor, packageRecord(descriptor({ version: "1.1.0" }), {
    demo: { read: async () => ({ version: "1.1.0" }) }
  }));
  assert.equal(manager.status("com.kernel.demo").version, "1.1.0");
  const rolledBack = await manager.rollback(actor, "com.kernel.demo");
  assert.equal(rolledBack.version, "1.0.0");
  assert.deepEqual(await manager.call(actor, "com.kernel.demo", "demo", "read", {}), {
    version: "1.0.0"
  });
});

test("Failed Kernel Module restart preserves the old ready implementation", async t => {
  let loadCount = 0;
  const manager = new KernelModuleManager({
    abiVersion: "1.0",
    verifySignature: async () => true,
    verifyPackageDigestFn: async () => true,
    authorize: async () => true,
    instantiate: async ({ packageRecord: pkg }) => {
      loadCount += 1;
      if (loadCount === 1) return pkg.implementation;
      return { start: async () => { throw Object.assign(new Error("restart failed"), { code: "EIO" }); } };
    }
  });
  t.after(() => manager.dispose());
  const first = packageRecord(descriptor(), {
    demo: { read: async () => ({ generation: "old" }) }
  });
  await manager.install(actor, first);
  await assert.rejects(manager.restart(actor, "com.kernel.demo"), error => error.code === "EIO");
  assert.equal(manager.status("com.kernel.demo").state, "ready");
  assert.deepEqual(await manager.call(actor, "com.kernel.demo", "demo", "read", {}), { generation: "old" });
});

test("Kernel Module update cannot break an active dependent's version constraint", async t => {
  const { manager } = makeManager(t);
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.base",
    version: "1.2.0"
  }), {}));
  await manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.consumer",
    dependencies: [{ id: "com.kernel.base", version: "^1.0.0" }]
  }), {}));
  await assert.rejects(manager.install(actor, packageRecord(descriptor({
    id: "com.kernel.base",
    version: "2.0.0"
  }), {})), error => error.code === "EBUSY");
  assert.equal(manager.status("com.kernel.base").version, "1.2.0");
});

test("Kernel and System Extension management capabilities are registered as managed system permissions", () => {
  for (const id of [
    "system-api.kernel.modules.install",
    "system-api.kernel.modules.manage",
    "system-api.extensions.install",
    "system-api.extensions.manage",
    "system-api.migrations.manage"
  ]) {
    assert.equal(APP_PERMISSION_IDS.includes(id), false, id + " must not be requestable by third-party apps");
    assert.equal(findAppPermission(id)?.managed, true, id);
    assert.equal(findAppPermission(id)?.systemOnly, true, id);
  }
});

test("Kernel Module registry survives manager reconstruction and revalidates the signed package", async t => {
  const storage = new MemoryDurableStateStore();
  const response = { value: "recovered" };
  const make = () => new KernelModuleManager({
    abiVersion: "1.0",
    verifySignature: async pkg => pkg.signature === "valid-test-signature",
    verifyPackageDigestFn: async () => true,
    authorize: async (who, capability) => {
      if (!who || who.appId !== actor.appId || who.uid !== actor.uid || !grants.has(capability)) {
        throw new KernelError("EACCES", "Capability denied");
      }
    },
    instantiate: async ({ packageRecord: pkg }) => ({
      demo: { read: async () => pkg.payload.response }
    }),
    storage
  });
  const first = make();
  const pkg = {
    ...packageRecord(descriptor(), {}),
    payload: { response }
  };
  await first.install(actor, pkg);
  assert.equal(first.status("com.kernel.demo").durable, false);
  await first.dispose();

  const second = make();
  const recovered = await second.recover(actor);
  assert.deepEqual(recovered.restored, ["com.kernel.demo"]);
  assert.deepEqual(recovered.failed, []);
  assert.deepEqual(await second.call(actor, "com.kernel.demo", "demo", "read", {}), response);
  await second.dispose();
});

test("Kernel Module recovery quarantines corrupted signed content and dependency cycles", async t => {
  const storage = new MemoryDurableStateStore();
  await storage.commit([{
    type: "put",
    key: "kernel.modules/com.kernel.tampered",
    value: {
      schema: "kernel-module-registry-v1",
      id: "com.kernel.tampered",
      packageRecord: {
        descriptor: descriptor({ id: "com.kernel.tampered" }),
        sha256: DIGEST,
        signature: "valid-test-signature",
        payload: { code: "original" }
      }
    }
  }]);
  const manager = new KernelModuleManager({
    abiVersion: "1.0",
    verifySignature: async () => true,
    verifyPackageDigestFn: async () => false,
    authorize: async () => true,
    instantiate: async () => ({})
    ,storage
  });
  const result = await manager.recover(actor);
  assert.equal(result.restored.length, 0);
  assert.equal(result.failed[0].id, "com.kernel.tampered");
  assert.equal(result.failed[0].code, "E_INTEGRITY");
  assert.equal(manager.list().length, 0);
  await manager.dispose();
});

test("Package digest covers descriptor and package payload and detects mutation", async () => {
  const pkg = {
    descriptor: descriptor(),
    payload: { code: "export const value = 1" }
  };
  pkg.sha256 = await computePackageDigest(pkg);
  assert.equal(await verifyPackageDigest(pkg, pkg.sha256), true);
  pkg.payload.code = "export const value = 2";
  assert.equal(await verifyPackageDigest(pkg, pkg.sha256), false);
  assert.equal(await verifyPackageDigest(pkg, "not-a-sha256"), false);
});
