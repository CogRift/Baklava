import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

class BlobReadTrackingStore extends MemoryDurableStateStore {
  blobReads = [];
  async get(key) {
    if (typeof key === "string" && key.startsWith("fs/users/") && key.includes("/blobs/")) this.blobReads.push(key);
    return super.get(key);
  }
}

async function installV1(env, appId = "update.demo", ownerUid = "local") {
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: appId, name: "Update Demo", version: "1.0.0"
  }), true, { mode: "isolation", distribution: "user", ownerUid });
}

async function grantFiles() {}

async function grantAudio(env, appId, uid) {
  await env.systemServices.setAppPermission(appId, "audio.out.speaker", true,
    { path: "audio.out.speaker" }, uid, "user");
}

async function updateV2(env, appId = "update.demo", options = {}, uid = "local", distribution = "user") {
  const blob = await createDemoBap(env.systemServices, {
    id: appId,
    name: "Update Demo v2",
    version: options.version || "2.0.0",
    requested: options.requested || ["ui.design"],
    dataMigration: Object.hasOwn(options, "dataMigration") ? options.dataMigration : {
      fromVersion: "1.0.0",
      toVersion: "2.0.0",
      operations: [
        { op: "rename", from: "settings/v1.json", to: "settings.json" },
        { op: "delete", path: "cache/old-index.json" }
      ]
    }
  });
  return env.core.installer.update(blob, true, uid, distribution);
}

test("Kernel update migrates only the selected User package identity and leaves same-ID users isolated", async () => {
  const store = new BlobReadTrackingStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.demo", "alice");
  await installV1(env, "update.demo", "bob");
  for (const uid of ["alice", "bob"]) {
    await grantFiles(env, "update.demo", uid);
    await grantAudio(env, "update.demo", uid);
    const session = env.kernel.createSession({ appId: "update.demo", uid, packageDistribution: "user" });
    await env.core.fs.writeFile(session, "settings/v1.json", JSON.stringify({ owner: uid, value: 42 }));
    await env.core.fs.writeFile(session, "cache/old-index.json", "old-cache");
  }

  const updatedAlice = await updateV2(env, "update.demo", {}, "alice", "user");
  assert.equal(updatedAlice.version, "2.0.0");
  assert.deepEqual(store.blobReads, [],
    "rename/delete migrations must operate on descriptors without reading document blobs");
  assert.equal(updatedAlice.distribution, "user");
  assert.equal(updatedAlice.ownerUid, "alice");
  assert.deepEqual(updatedAlice.requested, ["ui.design"]);
  assert.equal((await store.get("packages-v2/users/alice/apps/update.demo/meta")).schema, "bap-installed-v2");
  assert.equal((await store.get("packages-v2/users/bob/apps/update.demo/meta")).schema, "bap-installed-v2");
  assert.equal((await store.get("packages-v2/users/alice/apps/update.demo/meta")).ownerUid, "alice");
  assert.equal((await store.get("packages-v2/users/bob/apps/update.demo/meta")).ownerUid, "bob");
  const alicePackageMeta = await store.get("packages-v2/users/alice/apps/update.demo/meta");
  assert.equal(alicePackageMeta.fileStorage, "sha256-blobs-v1");
  const manifestDigest = alicePackageMeta.fileDigests.find(item => item.path === "manifest.json")?.sha256;
  assert.ok(manifestDigest, "the signed manifest digest is in the package index");
  assert.ok(await store.get("packages-v2/blobs/" + manifestDigest) instanceof Uint8Array,
    "package content is stored by digest rather than copied into a per-path metadata row");
  assert.equal((await store.list("packages-v2/staging/")).length, 0);

  const bobBeforeUpdate = env.kernel.createSession({ appId: "update.demo", uid: "bob", packageDistribution: "user" });
  assert.equal(env.core.installer.listPackages("bob").find(app => app.id === "update.demo")?.version, "1.0.0");
  assert.equal(JSON.parse(new TextDecoder().decode(await env.core.fs.readFile(bobBeforeUpdate, "settings/v1.json"))).owner, "bob");
  const aliceAfterUpdate = env.kernel.createSession({ appId: "update.demo", uid: "alice", packageDistribution: "user" });

  assert.equal(env.kernel.hasGrant(aliceAfterUpdate, "audio.out.speaker", { path: "audio.out.speaker" }), false);
  assert.equal(env.kernel.hasGrant(aliceAfterUpdate, "ui.design"), false,
    "newly requested capabilities are never granted automatically");
  const migratedAlice = JSON.parse(new TextDecoder().decode(await env.core.fs.readFile(aliceAfterUpdate, "settings.json")));
  assert.deepEqual(migratedAlice, { owner: "alice", value: 42 });
  await assert.rejects(env.core.fs.readFile(aliceAfterUpdate, "settings/v1.json"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.readFile(aliceAfterUpdate, "cache/old-index.json"), error => error.code === "ENOENT");

  await updateV2(env, "update.demo", {}, "bob", "user");
  const aliceMeta = await store.get("packages-v2/users/alice/apps/update.demo/meta");
  const bobMeta = await store.get("packages-v2/users/bob/apps/update.demo/meta");
  assert.equal(aliceMeta.appId, bobMeta.appId, "stable appId is the same in independent owner scopes");
  assert.equal(env.core.installer.listPackages("bob").find(app => app.id === "update.demo")?.version, "2.0.0");
  const bobAfterUpdate = env.kernel.createSession({ appId: "update.demo", uid: "bob", packageDistribution: "user" });
  const migratedBob = JSON.parse(new TextDecoder().decode(await env.core.fs.readFile(bobAfterUpdate, "settings.json")));
  assert.deepEqual(migratedBob, { owner: "bob", value: 42 });
  assert.ok(env.kernel.audit.some(event =>
    event.type === "app.update.commit" && event.detail?.appId === "update.demo"
  ));
});

test("Kernel update preserves user data and existing grants when the signed manifest omits dataMigration", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.demo", "alice");
  await grantFiles(env, "update.demo", "alice");
  const session = env.kernel.createSession({ appId: "update.demo", uid: "alice", packageDistribution: "user" });
  await env.core.fs.writeFile(session, "profile/current.json", '{"theme":"dark"}');

  const updated = await updateV2(env, "update.demo", {
    dataMigration: undefined,
    requested: []
  }, "alice", "user");
  assert.equal(updated.version, "2.0.0");
  const next = env.kernel.createSession({ appId: "update.demo", uid: "alice", packageDistribution: "user" });
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(next, "profile/current.json")), '{"theme":"dark"}');
  const grants = await store.list("security/package-grants-v3/user/alice/alice/update.demo/");
  assert.equal(grants.some(row => row.value.appId === "update.demo" && String(row.value.capability).startsWith("files.user.")), false);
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
  assert.equal((await store.get("packages-v2/users/local/apps/update.demo/meta")).schema, "bap-installed-v2");
  assert.equal(env.core.installer.listPackages("local").find(app => app.id === "update.demo")?.version, "2.0.0");
});

test("failed final multi-lease update commit leaves old package and all user data intact", async () => {
  const base = new MemoryDurableStateStore();
  let failFinal = false;
  const store = {
    persistent: false,
    get: key => base.get(key),
    list: prefix => base.list(prefix),
    listKeys: prefix => base.listKeys(prefix),
    commit: operations => base.commit(operations),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto),
    acquireLease: (key, options) => base.acquireLease(key, options),
    commitWithLeases: (leases, operations) => {
      if (failFinal && operations.some(item => item.key === "packages-v2/users/alice/apps/update.atomic/meta")) {
        failFinal = false;
        throw Object.assign(new Error("simulated atomic publish failure"), { code: "EIO" });
      }
      return base.commitWithLeases(leases, operations);
    }
  };
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.atomic", "alice");
  await grantFiles(env, "update.atomic", "alice");
  const session = env.kernel.createSession({ appId: "update.atomic", uid: "alice", packageDistribution: "user" });
  await env.core.fs.writeFile(session, "settings/v1.json", "stable");

  const beforeMeta = await base.get("packages-v2/users/alice/apps/update.atomic/meta");
  const beforeFileDigest = beforeMeta.fileDigests.find(item => item.path === "code/main.js")?.sha256;
  const beforeFile = await base.get("packages-v2/blobs/" + beforeFileDigest);
  const beforeData = await base.list("fs/users/alice/user/alice/update.atomic/");
  const beforeBlobs = await base.listKeys("fs/users/alice/user/alice/update.atomic/blobs/");
  failFinal = true;
  await assert.rejects(updateV2(env, "update.atomic", {
    dataMigration: {
      fromVersion: "1.0.0", toVersion: "2.0.0",
      operations: [{ op: "copy", from: "settings/v1.json", to: "settings/copy.json" }]
    }
  }, "alice", "user"), error => error.code === "EIO");

  assert.deepEqual(await base.get("packages-v2/users/alice/apps/update.atomic/meta"), beforeMeta);
  assert.deepEqual(await base.get("packages-v2/blobs/" + beforeFileDigest), beforeFile);
  assert.deepEqual(await base.list("fs/users/alice/user/alice/update.atomic/"), beforeData);
  assert.deepEqual(await base.listKeys("fs/users/alice/user/alice/update.atomic/blobs/"), beforeBlobs,
    "a failed multi-lease commit must not publish copied file blobs");
  assert.equal((await base.list("packages-v2/staging/")).length, 0,
    "failed update staging is cleaned immediately");

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await recovered.ready;
  assert.equal(recovered.core.installer.listPackages("alice").find(app => app.id === "update.atomic")?.version, "1.0.0");
  assert.equal((await base.list("packages-v2/staging/")).length, 0,
    "boot recovery removes incomplete update staging");
  const next = recovered.kernel.createSession({ appId: "update.atomic", uid: "alice", packageDistribution: "user" });
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(next, "settings/v1.json")), "stable");
});


test("BAP data migration copy preserves its source and creates an independently sealed destination", async () => {
  const store = new BlobReadTrackingStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.copy-preserves", "alice");
  await grantFiles(env, "update.copy-preserves", "alice");
  const session = env.kernel.createSession({
    appId: "update.copy-preserves", uid: "alice", packageDistribution: "user"
  });
  await env.core.fs.mkdir(session, "profiles");
  await env.core.fs.writeFile(session, "profiles/source.json", '{"kept":true}');
  const sourceBefore = (await store.list("fs/users/alice/user/alice/update.copy-preserves/"))
    .find(row => row.value?.path?.endsWith("/profiles/source.json"))?.value;
  assert.ok(sourceBefore?.blobKey);

  const candidate = await createDemoBap(env.systemServices, {
    id: "update.copy-preserves", name: "Copy Preserves Source", version: "2.0.0",
    dataMigration: {
      fromVersion: "1.0.0", toVersion: "2.0.0",
      operations: [{ op: "copy", from: "profiles/source.json", to: "profiles/destination.json" }]
    }
  });
  await env.core.installer.update(candidate, true, "alice", "user");

  const next = env.kernel.createSession({
    appId: "update.copy-preserves", uid: "alice", packageDistribution: "user"
  });
  const source = new TextDecoder().decode(await env.core.fs.readFile(next, "profiles/source.json"));
  const destination = new TextDecoder().decode(await env.core.fs.readFile(next, "profiles/destination.json"));
  assert.equal(source, '{"kept":true}');
  assert.equal(destination, source);
  const descriptors = await store.list("fs/users/alice/user/alice/update.copy-preserves/");
  const sourceAfter = descriptors.find(row => row.value?.path?.endsWith("/profiles/source.json"))?.value;
  const destinationAfter = descriptors.find(row => row.value?.path?.endsWith("/profiles/destination.json"))?.value;
  assert.ok(sourceAfter?.blobKey);
  assert.ok(destinationAfter?.blobKey);
  assert.notEqual(sourceAfter.blobKey, destinationAfter.blobKey,
    "copy owns a separate content-addressed blob, not a shared mutable source");
});

test("update migration rejects missing sources or existing destinations before publishing the new package", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.demo", "alice");
  await grantFiles(env, "update.demo", "alice");
  const session = env.kernel.createSession({ appId: "update.demo", uid: "alice", packageDistribution: "user" });
  await env.core.fs.writeFile(session, "settings/v1.json", "stable");
  await env.core.fs.writeFile(session, "settings.json", "already-there");

  const invalid = await createDemoBap(env.systemServices, {
    id: "update.demo", name: "Invalid Migration", version: "2.0.0",
    dataMigration: {
      fromVersion: "1.0.0", toVersion: "2.0.0",
      operations: [{ op: "rename", from: "settings/v1.json", to: "settings.json" }]
    }
  });
  await assert.rejects(env.core.installer.update(invalid, true, "alice", "user"), error => error.code === "EEXIST");
  assert.equal(env.core.installer.listPackages("alice").find(app => app.id === "update.demo")?.version, "1.0.0");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "settings/v1.json")), "stable");
});


test("BAP data migration copies only requested content and deletes blobs no longer referenced", async () => {
  const store = new BlobReadTrackingStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  await installV1(env, "update.copy", "alice");
  await grantFiles(env, "update.copy", "alice");
  const session = env.kernel.createSession({ appId: "update.copy", uid: "alice", packageDistribution: "user" });
  await env.core.fs.writeFile(session, "docs/source.txt", "copy-on-update");
  const beforeDescriptor = (await store.list("fs/users/alice/user/alice/update.copy/"))
    .find(row => row.value?.path?.endsWith("/docs/source.txt"))?.value;
  assert.ok(beforeDescriptor?.blobKey);

  const candidate = await createDemoBap(env.systemServices, {
    id: "update.copy", name: "Update Copy", version: "2.0.0",
    dataMigration: {
      fromVersion: "1.0.0", toVersion: "2.0.0",
      operations: [
        { op: "copy", from: "docs/source.txt", to: "docs/copy.txt" },
        { op: "delete", path: "docs/source.txt" }
      ]
    }
  });
  await env.core.installer.update(candidate, true, "alice", "user");
  assert.equal(store.blobReads.length, 1,
    "copy reads only its explicitly selected source blob during the migration");

  const next = env.kernel.createSession({ appId: "update.copy", uid: "alice", packageDistribution: "user" });
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(next, "docs/copy.txt")), "copy-on-update");
  assert.equal(store.blobReads.length, 2,
    "reading the migrated copy loads only that file after the migration");
  await assert.rejects(env.core.fs.readFile(next, "docs/source.txt"), error => error.code === "ENOENT");
  assert.equal(await store.get(beforeDescriptor.blobKey), null,
    "the source blob is removed once its final descriptor is deleted");
  const copyDescriptor = (await store.list("fs/users/alice/user/alice/update.copy/"))
    .find(row => row.value?.path?.endsWith("/docs/copy.txt"))?.value;
  assert.ok(copyDescriptor?.blobKey);
  assert.notEqual(copyDescriptor.blobKey, beforeDescriptor.blobKey,
    "copy receives its own independently sealed blob descriptor");
});

test("BAP update preserves the app-window input baseline when the new manifest still requests it", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  const appId = "update.legacy-input";
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: appId, name: "Legacy Input", version: "1.0.0", requested: ["input.events"]
  }), true, { mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal" });

  const metaKey = "packages-v2/users/local/apps/" + appId + "/meta";
  const meta = await store.get(metaKey);
  meta.autoGrantedCapabilities = ["input.events"];
  const registryKey = await store.getOrCreateCryptoKey("security/app-registry-hmac-v2", globalThis.crypto);
  const registryPayload = {
    schema: meta.schema,
    appId,
    distribution: meta.distribution,
    ownerUid: meta.ownerUid,
    privilegeLevel: meta.privilegeLevel,
    systemPackage: meta.systemPackage === true,
    signature: meta.signature,
    signatureBytesLength: meta.signatureBytesLength,
    entryPaths: meta.entryPaths,
    installMode: meta.installMode,
    requestedCapabilities: meta.requestedCapabilities || [],
    autoGrantedCapabilities: meta.autoGrantedCapabilities || [],
    quarantineProfile: meta.quarantineProfile || null,
    ...(Array.isArray(meta.fileDigests) ? {
      manifestBytes: meta.manifestBytes,
      fileDigests: meta.fileDigests,
      fileSizes: meta.fileSizes,
      fileStorage: meta.fileStorage || "legacy-package-files-v1"
    } : {})
  };
  meta.seal = Array.from(new Uint8Array(await globalThis.crypto.subtle.sign(
    "HMAC", registryKey, new TextEncoder().encode(JSON.stringify(registryPayload))
  )), byte => byte.toString(16).padStart(2, "0")).join("");

  const grant = {
    schema: "permission-grant-v3",
    uid: "local",
    appId,
    distribution: "user",
    ownerUid: "local",
    capability: "input.events",
    scope: {},
    source: "install-profile",
    grantedAt: Date.now()
  };
  const grantKey = await store.getOrCreateCryptoKey("security/permission-grant-hmac-v2", globalThis.crypto);
  const grantPayload = new TextEncoder().encode(JSON.stringify({
    schema: grant.schema,
    uid: grant.uid,
    appId: grant.appId,
    distribution: grant.distribution,
    ownerUid: grant.ownerUid,
    capability: grant.capability,
    scope: grant.scope,
    source: grant.source,
    grantedAt: grant.grantedAt
  }));
  grant.seal = Array.from(new Uint8Array(await globalThis.crypto.subtle.sign(
    "HMAC", grantKey, grantPayload
  )), byte => byte.toString(16).padStart(2, "0")).join("");
  await store.commit([
    { type: "put", key: metaKey, value: meta },
    { type: "put", key: "security/package-grants-v3/user/local/local/" + appId + "/input.events", value: grant }
  ]);

  const updated = await createDemoBap(env.systemServices, {
    id: appId, name: "Legacy Input Updated", version: "2.0.0", requested: ["input.events"]
  });
  const result = await env.core.installer.update(updated, true);
  assert.equal(result.version, "2.0.0");
  assert.deepEqual(result.autoGrantedCapabilities, ["input.events"]);
  assert.equal((await store.get(metaKey)).autoGrantedCapabilities.includes("input.events"), true);
  assert.ok(await store.get("security/package-grants-v3/user/local/local/" + appId + "/input.events"));
  const session = env.kernel.createSession({ appId, uid: "local", packageDistribution: "user" });
  assert.equal(env.kernel.hasGrant(session, "input.events"), true);
});
