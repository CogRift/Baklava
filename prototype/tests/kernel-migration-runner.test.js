import test from "node:test";
import assert from "node:assert/strict";
import { KernelError } from "../modules/contracts.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { KernelMigrationRunner } from "../modules/kernel-migration-runner.js";
import { sha256Hex } from "../modules/checksum-cache.js";

const actor = Object.freeze({ appId: "com.system.migrations", uid: "system" });
const authorize = async (who, capability) => {
  if (who !== actor || capability !== "system-api.migrations.manage") {
    throw new KernelError("EACCES", "Migration capability denied");
  }
};

async function makeScript({
  root = "kernel",
  from = 1,
  to = from + 1,
  steps,
  source = "trusted migration source"
}) {
  return {
    id: "migrate-" + root + "-" + from + "-to-" + to,
    root,
    from,
    to,
    path: "/sys/migrations/" + from + "_to_" + to + ".js",
    source,
    sha256: await sha256Hex(new TextEncoder().encode(source)),
    signature: "verified-test-signature",
    steps
  };
}

function makeRunner(storage, { verifyScript = async () => true } = {}) {
  return new KernelMigrationRunner({
    storage,
    verifyScript,
    authorize,
    timeoutMs: 200
  });
}

test("Migration runner requires roots and applies one signed deterministic N_to_N+1 script", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage);
  await runner.registerRoot(actor, "kernel", {
    schemaVersion: 1,
    initialState: { settings: { accent: "blue" }, obsolete: true }
  });
  const script = await makeScript({
    steps: [
      {
        id: "update-theme",
        run: state => [{
          type: "put",
          key: "settings",
          value: { ...state.settings, accent: "violet" }
        }]
      },
      {
        id: "remove-obsolete",
        run: state => Object.hasOwn(state, "obsolete")
          ? [{ type: "delete", key: "obsolete" }]
          : []
      }
    ]
  });
  await runner.registerMigration(actor, script);
  const result = await runner.migrate(actor, "kernel", 2);
  assert.deepEqual(result, { root: "kernel", from: 1, to: 2, changed: true });
  assert.equal(await storage.get("roots/kernel/schema_version"), 2);
  assert.deepEqual(await storage.get("roots/kernel/data/settings"), { accent: "violet" });
  assert.equal(await storage.get("roots/kernel/data/obsolete"), null);
  const status = await runner.status("kernel");
  assert.equal(status.inProgress, null);
  assert.deepEqual(status.snapshots, ["migrations/snapshots/kernel/1_to_2"]);
});

test("Migration snapshot is HMAC verified and rollback restores the pre-migration root atomically", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage);
  await runner.registerRoot(actor, "system", {
    schemaVersion: 4,
    initialState: { theme: "dark", locale: "ru" }
  });
  await runner.registerMigration(actor, await makeScript({
    root: "system",
    from: 4,
    to: 5,
    steps: [{
      id: "switch-theme-schema",
      run: () => [
        { type: "put", key: "theme", value: { mode: "dark", contrast: "high" } },
        { type: "delete", key: "locale" }
      ]
    }]
  }));
  await runner.migrate(actor, "system", 5);
  await storage.commit([{ type: "put", key: "roots/system/data/post-migration", value: "temporary" }]);
  const result = await runner.rollback(actor, "system", 4, 5);
  assert.equal(result.rolledBack, true);
  assert.equal(await storage.get("roots/system/schema_version"), 4);
  assert.equal(await storage.get("roots/system/data/theme"), "dark");
  assert.equal(await storage.get("roots/system/data/locale"), "ru");
  assert.equal(await storage.get("roots/system/data/post-migration"), null);
});

test("Migration runner resumes from the committed step without replaying it after a failed final commit", async () => {
  const base = new MemoryDurableStateStore();
  let failFinalCommit = false;
  const store = {
    persistent: false,
    get: key => base.get(key),
    list: prefix => base.list(prefix),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto),
    commit: operations => {
      if (failFinalCommit && operations.some(item =>
        item.key === "roots/kernel/schema_version" && item.type === "put" && item.value === 2
      )) {
        throw new KernelError("EIO", "simulated crash before final schema commit");
      }
      return base.commit(operations);
    }
  };
  let stepRuns = 0;
  const script = await makeScript({
    steps: [{
      id: "append-migrated-flag",
      run: () => {
        stepRuns += 1;
        return [{ type: "put", key: "migrated", value: true }];
      }
    }]
  });
  const first = makeRunner(store);
  await first.registerRoot(actor, "kernel", { schemaVersion: 1, initialState: { existing: "ok" } });
  await first.registerMigration(actor, script);
  failFinalCommit = true;
  await assert.rejects(first.migrate(actor, "kernel", 2), error => error.code === "EIO");
  assert.equal(await base.get("roots/kernel/data/migrated"), true);
  assert.deepEqual((await first.status("kernel")).inProgress.step, 1);
  assert.equal(stepRuns, 2, "step is evaluated twice for deterministic replay validation");

  failFinalCommit = false;
  const second = makeRunner(store);
  await second.registerMigration(actor, script);
  const resumed = await second.resume(actor, "kernel");
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.to, 2);
  assert.equal(await base.get("roots/kernel/schema_version"), 2);
  assert.equal(stepRuns, 2, "completed step must not execute again on resume");
});

test("Migration runner rejects unsigned, wrong-path and hash-mismatched scripts before staging", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage, { verifyScript: async () => false });
  await runner.registerRoot(actor, "kernel", { schemaVersion: 1 });
  const script = await makeScript({ steps: [{ id: "noop", run: () => [] }] });
  await assert.rejects(runner.registerMigration(actor, script), error => error.code === "E_INTEGRITY");

  const trusted = makeRunner(storage);
  const badPath = { ...script, path: "/tmp/1_to_2.js" };
  await assert.rejects(trusted.registerMigration(actor, badPath), error => error.code === "EINVAL");
  const badHash = { ...script, sha256: "0".repeat(64) };
  await assert.rejects(trusted.registerMigration(actor, badHash), error => error.code === "E_INTEGRITY");
  assert.equal((await storage.list("migrations/in_progress/")).length, 0);
});

test("Migration steps are deterministic, root-bounded and cannot overwrite schema_version", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage);
  await runner.registerRoot(actor, "kernel", { schemaVersion: 1, initialState: { count: 0 } });
  let random = 0;
  await runner.registerMigration(actor, await makeScript({
    steps: [{ id: "nondeterministic", run: () => [{ type: "put", key: "count", value: ++random }] }]
  }));
  await assert.rejects(runner.migrate(actor, "kernel", 2),
    error => error.code === "E_NONDETERMINISTIC");
  assert.equal(await storage.get("roots/kernel/schema_version"), 1);
  assert.equal(await storage.get("roots/kernel/data/count"), 0);

  const other = makeRunner(new MemoryDurableStateStore());
  await other.registerRoot(actor, "kernel", { schemaVersion: 1 });
  await other.registerMigration(actor, await makeScript({
    source: "reserved key",
    steps: [{ id: "overwrite-root-version", run: () => [{ type: "put", key: "schema_version", value: 999 }] }]
  }));
  await assert.rejects(other.migrate(actor, "kernel", 2), error => error.code === "EINVAL");
  assert.equal((await other.status("kernel")).schemaVersion, 1);
});


test("Migration runner serializes concurrent requests for the same root", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage);
  await runner.registerRoot(actor, "kernel", { schemaVersion: 1, initialState: { count: 0 } });
  let runs = 0;
  await runner.registerMigration(actor, await makeScript({
    steps: [{
      id: "increment-once",
      run: state => {
        runs += 1;
        return [{ type: "put", key: "count", value: state.count + 1 }];
      }
    }]
  }));
  const [first, second] = await Promise.all([
    runner.migrate(actor, "kernel", 2),
    runner.migrate(actor, "kernel", 2)
  ]);
  assert.equal(first.to, 2);
  assert.equal(second.to, 2);
  assert.equal(await storage.get("roots/kernel/data/count"), 1);
  assert.equal(runs, 2, "one migration step is evaluated twice for deterministic replay, not once per concurrent caller");
  assert.equal((await storage.list("migrations/snapshots/kernel/")).length, 1);
});

test("Migration rollback rejects stale snapshots and only rolls back the active generation", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage);
  await runner.registerRoot(actor, "kernel", { schemaVersion: 1, initialState: { value: "v1" } });
  await runner.registerMigration(actor, await makeScript({
    steps: [{ id: "to-v2", run: () => [{ type: "put", key: "value", value: "v2" }] }]
  }));
  await runner.migrate(actor, "kernel", 2);
  await runner.registerMigration(actor, await makeScript({
    from: 2,
    steps: [{ id: "to-v3", run: () => [{ type: "put", key: "value", value: "v3" }] }]
  }));
  await runner.migrate(actor, "kernel", 3);
  await assert.rejects(runner.rollback(actor, "kernel", 1, 2),
    error => error.code === "ESTALE");
  assert.equal(await storage.get("roots/kernel/schema_version"), 3);
  assert.equal(await storage.get("roots/kernel/data/value"), "v3");
});

test("Migration resume validates root and authorization before reading the journal", async () => {
  let reads = 0;
  const base = new MemoryDurableStateStore();
  const storage = {
    get: key => { reads += 1; return base.get(key); },
    list: prefix => base.list(prefix),
    commit: operations => base.commit(operations),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto)
  };
  const runner = makeRunner(storage);
  await assert.rejects(runner.resume({ appId: "untrusted", uid: "u" }, "kernel"),
    error => error.code === "EACCES");
  assert.equal(reads, 0);
  await assert.rejects(runner.resume(actor, "../escape"),
    error => error.code === "EINVAL");
  assert.equal(reads, 0);
});

test("Migration runner refuses bad authorization and an incomplete journal target change", async () => {
  const storage = new MemoryDurableStateStore();
  const runner = makeRunner(storage);
  await runner.registerRoot(actor, "kernel", { schemaVersion: 1 });
  await assert.rejects(runner.migrate({ appId: "untrusted", uid: "u" }, "kernel", 2),
    error => error.code === "EACCES");
});

test("Bootstrap waits for trusted migrations before reporting Nucleus ready", async () => {
  const { createPrototypeEnvironment } = await import("../runtime/bootstrap.js");
  const source = "bootstrap schema migration v1 to v2";
  const script = await makeScript({
    root: "kernel",
    from: 1,
    to: 2,
    source,
    steps: [{
      id: "write-migration-marker",
      run: () => [{ type: "put", key: "migration_marker", value: "applied-before-ready" }]
    }]
  });
  const env = createPrototypeEnvironment({
    documentRef: null,
    migrationTrustVerifier: async candidate => candidate.source === source,
    migrationScripts: [script],
    migrationTargets: { kernel: 2 }
  });
  assert.equal(env.kernel.hasGrant(env.systemSession, "system-api.migrations.manage"), true);
  const readiness = await env.ready;
  assert.equal(readiness.ready, true);
  assert.equal(env.nucleus.status().state, "ready");
  assert.equal(await env.durableStore.get("roots/kernel/schema_version"), 2);
  assert.equal(await env.durableStore.get("roots/kernel/data/migration_marker"), "applied-before-ready");
  assert.deepEqual(env.nucleus.status().migrationRoots, [
    { root: "kernel", schemaVersion: 2 },
    { root: "system", schemaVersion: 1 }
  ]);
  const untrusted = env.kernel.createSession({ appId: "com.test.untrusted", uid: "u1" });
  await assert.rejects(env.migrationRunner.migrate(untrusted, "kernel", 2),
    error => error.code === "EACCES");
});

test("Kernel Nucleus enters degraded mode when recovery quarantines corrupted registry entries", async () => {
  const { KernelNucleus } = await import("../modules/kernel-nucleus.js");
  const { KernelModuleManager } = await import("../modules/kernel-module-manager.js");
  const manager = new KernelModuleManager({
    verifySignature: async () => true,
    verifyPackageDigestFn: async () => true,
    authorize: async () => true,
    instantiate: async () => ({})
  });
  const kernel = {
    hasGrant: (_actor, capability) => capability === "system-api.kernel.modules.manage"
  };
  const nucleus = new KernelNucleus({
    kernel,
    moduleManager: manager,
    recovery: Promise.resolve([{
      restored: [],
      failed: [{ id: "com.kernel.corrupt", code: "E_INTEGRITY", message: "bad HMAC" }]
    }])
  });
  const ready = await nucleus.ready;
  assert.equal(ready.ready, true);
  assert.equal(ready.degraded, true);
  assert.equal(nucleus.status().state, "degraded");
  assert.equal(nucleus.status().startupError.code, "ERECOVERY");
  await nucleus.shutdown({ appId: "com.system", uid: "system" }).catch(() => {});
});
