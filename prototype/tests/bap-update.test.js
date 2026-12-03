import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

async function installV1(env, appId = "update.demo") {
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: appId, name: "Update Demo", version: "1.0.0"
  }), true);
}

async function grantFiles(env, appId, uid) {
  await env.systemServices.setAppPermission(appId, "files.user.read", true,
    { path: "app-data", mode: "read" }, uid);
  await env.systemServices.setAppPermission(appId, "files.user.write", true,
    { path: "app-data", mode: "write" }, uid);
}

async function grantAudio(env, appId, uid) {
  await env.systemServices.setAppPermission(appId, "audio.out.speaker", true,
    { path: "audio.out.speaker" }, uid);
}

async function updateV2(env, appId = "update.demo", options = {}) {
  const blob = await createDemoBap(env.systemServices, {
    id: appId,
    name: "Update Demo v2",
    version: options.version || "2.0.0",
    requested: options.requested || ["files.user.read", "files.user.write", "ui.design"],
    dataMigration: Object.hasOwn(options, "dataMigration") ? options.dataMigration : {
      fromVersion: "1.0.0",
      toVersion: "2.0.0",
      operations: [
        { op: "rename", from: "settings/v1.json", to: "settings.json" },
        { op: "delete", path: "cache/old-index.json" }
      ]
    }
  });
  return env.core.installer.update(blob, true);
}

test("Kernel update atomically replaces package, migrates every user's data and reconciles grants", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env);
  for (const uid of ["alice", "bob"]) {
    await grantFiles(env, "update.demo", uid);
    await grantAudio(env, "update.demo", uid);
    const session = env.kernel.createSession({ appId: "update.demo", uid });
    await env.core.fs.writeFile(session, "settings/v1.json", JSON.stringify({ owner: uid, value: 42 }));
    await env.core.fs.writeFile(session, "cache/old-index.json", "old-cache");
  }

  const updated = await updateV2(env);
  assert.equal(updated.version, "2.0.0");
  assert.deepEqual(updated.requested, ["files.user.read", "files.user.write", "ui.design"]);
  assert.equal((await store.get("apps/update.demo/meta")).schema, "bap-installed-v1");
  assert.equal((await store.get("apps/update.demo/meta")).namespace, "apps");
  assert.equal((await store.list("apps/update.demo/files/")).filter(row => row.key.endsWith("/manifest.json")).length, 1);
  assert.equal((await store.list("apps/staging/update.demo/")).length, 0);

  const grantRows = await store.list("security/grants/");
  assert.ok(grantRows.some(row => row.value.uid === "alice" && row.value.capability === "files.user.read"));
  assert.ok(grantRows.some(row => row.value.uid === "bob" && row.value.capability === "files.user.write"));
  assert.equal(grantRows.some(row => row.value.appId === "update.demo" && row.value.capability === "audio.out.speaker"), false);

  for (const uid of ["alice", "bob"]) {
    const session = env.kernel.createSession({ appId: "update.demo", uid });
    assert.equal(env.kernel.hasGrant(session, "files.user.read", { path: "app-data", mode: "read" }), true);
    assert.equal(env.kernel.hasGrant(session, "audio.out.speaker", { path: "audio.out.speaker" }), false);
    assert.equal(env.kernel.hasGrant(session, "ui.design"), false,
      "newly requested capabilities are never granted automatically");
    const migrated = JSON.parse(new TextDecoder().decode(await env.core.fs.readFile(session, "settings.json")));
    assert.deepEqual(migrated, { owner: uid, value: 42 });
    await assert.rejects(env.core.fs.readFile(session, "settings/v1.json"), error => error.code === "ENOENT");
    await assert.rejects(env.core.fs.readFile(session, "cache/old-index.json"), error => error.code === "ENOENT");
  }
  assert.ok(env.kernel.audit.some(event =>
    event.type === "app.update.commit" && event.detail?.appId === "update.demo"
  ));
});

test("Kernel update preserves user data and existing grants when the signed manifest omits dataMigration", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env);
  await grantFiles(env, "update.demo", "alice");
  const session = env.kernel.createSession({ appId: "update.demo", uid: "alice" });
  await env.core.fs.writeFile(session, "profile/current.json", '{"theme":"dark"}');

  const updated = await updateV2(env, "update.demo", {
    dataMigration: undefined,
    requested: ["files.user.read", "files.user.write"]
  });
  assert.equal(updated.version, "2.0.0");
  const next = env.kernel.createSession({ appId: "update.demo", uid: "alice" });
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(next, "profile/current.json")), '{"theme":"dark"}');
  const grants = await store.list("security/grants/");
  assert.equal(grants.some(row => row.value.appId === "update.demo" && row.value.capability === "files.user.read"), true);
});

test("Kernel update enforces anti-downgrade, exact migration versions and explicit confirmation", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env);
  const updated = await updateV2(env);
  assert.equal(updated.version, "2.0.0");

  const downgrade = await createDemoBap(env.systemServices, {
    id: "update.demo", name: "Update Demo downgrade", version: "1.9.9"
  });
  await assert.rejects(env.core.installer.update(downgrade, true), error => error.code === "EPERM");
  const mismatch = await createDemoBap(env.systemServices, {
    id: "update.demo",
    name: "Mismatched Migration",
    version: "3.0.0",
    dataMigration: { fromVersion: "1.0.0", toVersion: "3.0.0", operations: [] }
  });
  await assert.rejects(env.core.installer.update(mismatch, true), error => error.code === "EINVAL");
  const unconfirmed = await createDemoBap(env.systemServices, {
    id: "update.demo", name: "Unconfirmed", version: "3.0.0"
  });
  await assert.rejects(env.core.installer.update(unconfirmed, false), error => error.code === "EACCES");
  assert.equal((await store.get("apps/update.demo/meta")).schema, "bap-installed-v1");
  assert.equal(env.core.installer.list().find(app => app.id === "update.demo").version, "2.0.0");
});

test("failed final multi-lease update commit leaves old package and all user data intact", async () => {
  const base = new MemoryDurableStateStore();
  let failFinal = false;
  const store = {
    persistent: false,
    get: key => base.get(key),
    list: prefix => base.list(prefix),
    commit: operations => base.commit(operations),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto),
    acquireLease: (key, options) => base.acquireLease(key, options),
    commitWithLeases: (leases, operations) => {
      if (failFinal && operations.some(item => item.key === "apps/update.atomic/meta")) {
        failFinal = false;
        throw Object.assign(new Error("simulated atomic publish failure"), { code: "EIO" });
      }
      return base.commitWithLeases(leases, operations);
    }
  };
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.atomic");
  await grantFiles(env, "update.atomic", "alice");
  const session = env.kernel.createSession({ appId: "update.atomic", uid: "alice" });
  await env.core.fs.writeFile(session, "settings/v1.json", "stable");

  const beforeMeta = await base.get("apps/update.atomic/meta");
  const beforeFile = await base.get("apps/update.atomic/files/code/main.js");
  const beforeData = await base.list("fs/users/alice/update.atomic/");
  failFinal = true;
  await assert.rejects(updateV2(env, "update.atomic"), error => error.code === "EIO");

  assert.deepEqual(await base.get("apps/update.atomic/meta"), beforeMeta);
  assert.deepEqual(await base.get("apps/update.atomic/files/code/main.js"), beforeFile);
  assert.deepEqual(await base.list("fs/users/alice/update.atomic/"), beforeData);
  assert.ok((await base.list("apps/staging/update.atomic/")).length > 0,
    "only inactive staging remains after a failed final transaction");

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await recovered.ready;
  assert.equal(recovered.core.installer.list().find(app => app.id === "update.atomic").version, "1.0.0");
  assert.equal((await base.list("apps/staging/update.atomic/")).length, 0,
    "boot recovery removes incomplete update staging");
  const next = recovered.kernel.createSession({ appId: "update.atomic", uid: "alice" });
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(next, "settings/v1.json")), "stable");
});

test("update migration rejects missing sources or existing destinations before publishing the new package", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env);
  await grantFiles(env, "update.demo", "alice");
  const session = env.kernel.createSession({ appId: "update.demo", uid: "alice" });
  await env.core.fs.writeFile(session, "settings/v1.json", "stable");
  await env.core.fs.writeFile(session, "settings.json", "already-there");

  const invalid = await createDemoBap(env.systemServices, {
    id: "update.demo", name: "Invalid Migration", version: "2.0.0",
    dataMigration: {
      fromVersion: "1.0.0", toVersion: "2.0.0",
      operations: [{ op: "rename", from: "settings/v1.json", to: "settings.json" }]
    }
  });
  await assert.rejects(env.core.installer.update(invalid, true), error => error.code === "EEXIST");
  assert.equal(env.core.installer.list().find(app => app.id === "update.demo").version, "1.0.0");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "settings/v1.json")), "stable");
});
