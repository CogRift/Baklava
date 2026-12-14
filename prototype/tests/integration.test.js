import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createAudioProviderSession } from "./helpers/audio-provider.js";
import { ChecksumCache } from "../modules/checksum-cache.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

async function grantAppFilesystem(env, appId, uid) {
  const installed = env.core.installer.listPackages(uid).some(item =>
    item.id === appId && item.distribution === "user" && item.ownerUid === uid);
  if (installed) return;
  const file = await createDemoBap(env.systemServices, { id: appId, name: appId, requested: [] });
  await env.core.installer.install(file, true, {
    mode: "isolation", distribution: "user", ownerUid: uid
  });
}

test("integration: in-memory FS, rename, fsync and FD ownership", async () => {
  const env = createPrototypeEnvironment();
  const alice = env.kernel.createSession({ appId: "files.demo", uid: "alice" });
  const bob = env.kernel.createSession({ appId: "files.demo", uid: "bob" });
  await env.kernel.writeFile(alice, "/tmp/scoped/alice/user/alice/files.demo/value.txt", "hello");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(alice, "/tmp/scoped/alice/user/alice/files.demo/value.txt")), "hello");
  await env.kernel.rename(alice,
    "/tmp/scoped/alice/user/alice/files.demo/value.txt",
    "/tmp/scoped/alice/user/alice/files.demo/renamed.txt"
  );
  assert.equal((await env.kernel.fsync(alice, "/tmp/scoped/alice/user/alice/files.demo/renamed.txt")).durable, false,
    "temporary storage is not a durable filesystem mount");
  await assert.rejects(
    env.kernel.readFile(bob, "/tmp/scoped/alice/user/alice/files.demo/renamed.txt"),
    error => error.code === "ENOENT"
  );
  const fd = env.kernel.openFile(alice, "/tmp/scoped/alice/user/alice/files.demo/renamed.txt");
  await assert.rejects(env.kernel.readFd(bob, fd), error => error.code === "ESTALE");
});


test("integration: user-scoped files survive Kernel reconstruction and fsync reports real durability", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, { id: "files.persist", name: "Persistent Files" }), true);
  await grantAppFilesystem(first, "files.persist", "alice");
  const session = first.kernel.createSession({ appId: "files.persist", uid: "alice" });
  const path = "/users/alice/scoped/user/alice/files.persist/data/settings/profile.json";
  const content = '{"theme":"dark","scale":1.25}';
  const written = await first.kernel.writeFile(session, path, content);
  assert.deepEqual(written, { bytesWritten: new TextEncoder().encode(content).byteLength, durable: false });
  assert.equal((await first.kernel.fsync(session, path)).durable, false, "memory adapter never claims crash durability");

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const recoveredSession = second.kernel.createSession({ appId: "files.persist", uid: "alice", packageDistribution: "user" });
  assert.equal(new TextDecoder().decode(await second.kernel.readFile(recoveredSession, path)), content);
  assert.equal((await second.kernel.fsync(recoveredSession, path)).persistent, false);
  await second.kernel.rename(recoveredSession, path, "/users/alice/scoped/user/alice/files.persist/data/settings/account.json");
  assert.equal((await storage.list("fs/users/alice/user/alice/files.persist/")).filter(item => item.value.schema === "user-file-v2").length, 1,
    "one regular file remains after rename; its parent directory has an explicit durable node record");
  await assert.rejects(second.kernel.readFile(recoveredSession, path), error => error.code === "ENOENT");

  const third = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await third.ready;
  const thirdSession = third.kernel.createSession({ appId: "files.persist", uid: "alice", packageDistribution: "user" });
  assert.equal(new TextDecoder().decode(await third.kernel.readFile(thirdSession, "/users/alice/scoped/user/alice/files.persist/data/settings/account.json")), content);
  await third.kernel.unlink(thirdSession, "/users/alice/scoped/user/alice/files.persist/data/settings/account.json");
  const remaining = await storage.list("fs/users/alice/user/alice/files.persist/");
  assert.equal(remaining.filter(item => item.value.schema === "user-file-v2").length, 0);
  assert.ok(remaining.every(item => item.value.kind === "directory"), "empty parent directories remain after unlink");
});

test("integration: app-private files are implicit, personal home uses independent read/write capabilities", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: new MemoryDurableStateStore() });
  await env.ready;
  const denyPackage = await createDemoBap(env.systemServices, {
    id: "fs.deny", name: "FS deny", requested: ["files.home.read", "files.home.write"]
  });
  await env.core.installer.install(denyPackage, true, {
    mode: "isolation", distribution: "user", ownerUid: "alice"
  });
  const session = env.kernel.createSession({ appId: "fs.deny", uid: "alice", packageDistribution: "user" });
  const ownPath = "/users/alice/scoped/user/alice/fs.deny/data/private.txt";
  await env.kernel.writeFile(session, ownPath, "app-private");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, ownPath)), "app-private");

  const homePath = "/users/alice/home/private.txt";
  await assert.rejects(env.kernel.writeFile(session, homePath, "denied"), error => error.code === "EACCES");
  await assert.rejects(env.kernel.readFile(session, homePath), error => error.code === "EACCES");

  await env.systemServices.setAppPermission("fs.deny", "files.home.write", true,
    { path: "home", mode: "write" }, "alice", "user");
  await env.kernel.writeFile(session, homePath, "home-write-only");
  await assert.rejects(env.kernel.readFile(session, homePath), error => error.code === "EACCES");
  await env.systemServices.setAppPermission("fs.deny", "files.home.read", true,
    { path: "home", mode: "read" }, "alice", "user");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, homePath)), "home-write-only");
  await env.systemServices.setAppPermission("fs.deny", "files.home.read", false, {}, "alice", "user");
  await assert.rejects(env.kernel.readFile(session, homePath), error => error.code === "EACCES");
  await env.kernel.writeFile(session, homePath, "still-writable");
  await env.systemServices.setAppPermission("fs.deny", "files.home.write", false, {}, "alice", "user");
  await assert.rejects(env.kernel.writeFile(session, homePath, "write-revoked"), error => error.code === "EACCES");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, ownPath)), "app-private",
    "revoking home permission never affects the app's own private tree");
});

test("integration: corrupted user file is quarantined and never restored", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, { id: "files.tamper", name: "Tamper Test" }), true);
  await grantAppFilesystem(first, "files.tamper", "alice");
  const session = first.kernel.createSession({ appId: "files.tamper", uid: "alice" });
  const path = "/users/alice/scoped/user/alice/files.tamper/data/private.txt";
  await first.kernel.writeFile(session, path, "trusted");
  const records = await storage.list("fs/users/alice/user/alice/files.tamper/");
  const fileRecord = records.find(item => item.value.schema === "user-file-v2");
  assert.ok(fileRecord, "the user-file record is indexed in the owner-specific namespace");
  await storage.commit([{
    type: "put", key: fileRecord.value.blobKey,
    value: new TextEncoder().encode("tampered")
  }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "files.tamper", uid: "alice", packageDistribution: "user" });
  await assert.rejects(recovered.kernel.readFile(next, path), error => error.code === "E_INTEGRITY");
  assert.equal((await storage.list("fs/users/alice/user/alice/files.tamper/")).filter(item => item.value.schema === "user-file-v2").length, 0);
  assert.equal((await storage.list("security/quarantine/files/")).length, 1);
});

test("integration: rename of durable user data is one atomic durable transaction", async () => {
  const base = new MemoryDurableStateStore();
  let failNext = false;
  const storage = {
    persistent: true,
    get: key => base.get(key), list: prefix => base.list(prefix),
    listKeys: prefix => base.listKeys(prefix), count: prefix => base.count(prefix),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto),
    acquireLease: (key, options) => base.acquireLease(key, options),
    commit: operations => {
      if (failNext && operations.some(item => item.key.startsWith("fs/users/"))) {
        failNext = false;
        throw Object.assign(new Error("simulated fs transaction failure"), { code: "EIO" });
      }
      return base.commit(operations);
    },
    commitWithLeases: (leases, operations) => {
      if (failNext && operations.some(item => item.key.startsWith("fs/users/"))) {
        failNext = false;
        throw Object.assign(new Error("simulated fs transaction failure"), { code: "EIO" });
      }
      return base.commitWithLeases(leases, operations);
    }
  };
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, { id: "files.atomic", name: "Atomic Files" }), true);
  await grantAppFilesystem(env, "files.atomic", "alice");
  const session = env.kernel.createSession({ appId: "files.atomic", uid: "alice", packageDistribution: "user" });
  const from = "/users/alice/scoped/user/alice/files.atomic/data/a.txt";
  const to = "/users/alice/scoped/user/alice/files.atomic/data/b.txt";
  await env.kernel.writeFile(session, from, "stable");
  const before = await base.list("fs/users/alice/files.atomic/");
  failNext = true;
  await assert.rejects(env.kernel.rename(session, from, to), error => error.code === "EIO");
  assert.deepEqual(await base.list("fs/users/alice/files.atomic/"), before);
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, from)), "stable");
  await assert.rejects(env.kernel.readFile(session, to), error => error.code === "ENOENT");
});



test("integration: durable user filesystem provides explicit directories, mkdir/rmdir and directory rename", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, { id: "fs.dirs", name: "FS directories" }), true);
  await grantAppFilesystem(env, "fs.dirs", "alice");
  const session = env.kernel.createSession({ appId: "fs.dirs", uid: "alice", packageDistribution: "user" });
  const base = "/users/alice/scoped/user/alice/fs.dirs/data";
  await env.kernel.mkdir(session, base + "/empty/nested", { recursive: true });
  assert.equal((await env.kernel.stat(session, base + "/empty")).type, "directory");
  assert.deepEqual((await env.kernel.list(session, base)).map(x => [x.name, x.type]), [["empty", "directory"]]);
  await assert.rejects(env.kernel.rmdir(session, base + "/empty"), error => error.code === "ENOTEMPTY");
  await env.kernel.writeFile(session, base + "/empty/nested/file.txt", "payload");
  await env.kernel.rename(session, base + "/empty", base + "/moved");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, base + "/moved/nested/file.txt")), "payload");

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "fs.dirs", uid: "alice" });
  assert.equal((await recovered.kernel.stat(next, base + "/moved/nested")).type, "directory");
  await recovered.kernel.unlink(next, base + "/moved/nested/file.txt");
  await recovered.kernel.rmdir(next, base + "/moved/nested");
  await recovered.kernel.rmdir(next, base + "/moved");
  await assert.rejects(recovered.kernel.stat(next, base + "/moved"), error => error.code === "ENOENT");
});

test("integration: symbolic links are durable, scoped, cycle-bounded and unlink does not remove their target", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, { id: "fs.links", name: "FS links" }), true);
  await grantAppFilesystem(env, "fs.links", "alice");
  const session = env.kernel.createSession({ appId: "fs.links", uid: "alice", packageDistribution: "user" });
  const root = "/users/alice/scoped/user/alice/fs.links/data";
  await env.kernel.writeFile(session, root + "/real.txt", "before");
  await env.kernel.symlink(session, "real.txt", root + "/relative-link");
  assert.equal((await env.kernel.lstat(session, root + "/relative-link")).type, "symlink");
  assert.equal(await env.kernel.readlink(session, root + "/relative-link"), "real.txt");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, root + "/relative-link")), "before");
  await env.kernel.writeFile(session, root + "/relative-link", "after");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, root + "/real.txt")), "after");
  await assert.rejects(env.kernel.symlink(session, "../../../outside", root + "/escape"), error => error.code === "EACCES");

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "fs.links", uid: "alice" });
  assert.equal(new TextDecoder().decode(await recovered.kernel.readFile(next, root + "/relative-link")), "after");
  await recovered.kernel.unlink(next, root + "/relative-link");
  assert.equal(new TextDecoder().decode(await recovered.kernel.readFile(next, root + "/real.txt")), "after");
});

test("integration: FIFO has bounded runtime buffer, session-owned descriptors and durable node metadata", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, { id: "fs.fifo", name: "FS FIFO" }), true);
  await grantAppFilesystem(env, "fs.fifo", "alice");
  const bobPackage = await createDemoBap(env.systemServices, {
    id: "fs.fifo", name: "FS FIFO", requested: []
  });
  await env.core.installer.install(bobPackage, true, {
    mode: "isolation", distribution: "user", ownerUid: "bob"
  });
  const session = env.kernel.createSession({ appId: "fs.fifo", uid: "alice", packageDistribution: "user" });
  const other = env.kernel.createSession({ appId: "fs.fifo", uid: "bob", packageDistribution: "user" });
  const path = "/users/alice/scoped/user/alice/fs.fifo/data/pipe";
  await env.kernel.mkfifo(session, path);
  assert.equal((await env.kernel.lstat(session, path)).type, "fifo");
  const reader = env.kernel.openFile(session, path, "read");
  const writer = env.kernel.openFile(session, path, "write");
  await assert.rejects(env.kernel.readFd(session, reader), error => error.code === "EAGAIN");
  await assert.rejects(env.kernel.writeFd(other, writer, "unauthorized"), error => error.code === "ESTALE");
  assert.deepEqual(await env.kernel.writeFd(session, writer, "hello"), { bytesWritten: 5, durable: false, fifo: true });
  assert.equal(new TextDecoder().decode(await env.kernel.readFd(session, reader)), "hello");
  await assert.rejects(env.kernel.writeFd(session, writer, new Uint8Array(65537)), error => error.code === "EAGAIN");
  env.kernel.closeFd(session, writer);
  env.kernel.closeFd(session, reader);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "fs.fifo", uid: "alice" });
  assert.equal((await recovered.kernel.lstat(next, path)).type, "fifo");
  const nextWriter = recovered.kernel.openFile(next, path, "write");
  const bob = recovered.kernel.createSession({ appId: "fs.fifo", uid: "bob" });
  await assert.rejects(recovered.kernel.readFile(bob, path), error => error.code === "ENOENT");
  recovered.kernel.closeFd(next, nextWriter);
});


test("integration: source DOM and every VDOM mutation persist by full package identity and recover offline", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: durableStore });
  await env.ready;
  const session = env.kernel.createSession({ appId: "vdom.demo", uid: "alice" });
  const source = {
    tag: "section",
    key: "root",
    attrs: { role: "region" },
    on: { click: "root.activate" },
    children: [
      { text: "hello DOM" },
      {
        tag: "button", key: "run", attrs: { type: "button" },
        on: { click: "button.run" }, children: [{ text: "Run" }]
      }
    ]
  };
  const committed = await env.core.vdom.publish(session, "node-a", source);
  assert.equal(committed.path, "/vdom/nodes/alice/user/alice/vdom.demo/node-a.json");
  assert.equal(committed.sourcePath, "/dom/alice/user/alice/vdom.demo/node-a.json");
  assert.equal(committed.livePath, "/tmp/vdom/alice/user/alice/vdom.demo/node-a.json");
  assert.equal(committed.revision, 1);
  assert.deepEqual(await env.core.vdom.readSource(session, "node-a"), {
    tag: "section", key: "root", attrs: { role: "region" },
    on: { click: "root.activate" },
    children: [
      { text: "hello DOM" },
      {
        tag: "button", key: "run", attrs: { type: "button" },
        on: { click: "button.run" }, children: [{ text: "Run" }]
      }
    ]
  });

  const patched = await env.core.vdom.patch(session, "node-a", [
    { type: "setText", path: [0], value: "updated text" },
    { type: "setAttribute", path: [1], name: "title", value: "Updated" },
    { type: "setEvent", path: [1], event: "change", action: "button.changed" },
    { type: "setKey", path: [1], key: "run-updated" },
    {
      type: "insert", parentPath: [], index: 2,
      node: { tag: "span", key: "extra", attrs: {}, on: {}, children: [{ text: "Extra" }] }
    },
    { type: "move", path: [2], parentPath: [], index: 0 },
    { type: "replace", path: [1], node: { text: "replaced child" } },
    { type: "remove", path: [2] }
  ], 1);
  assert.equal(patched.revision, 2);
  assert.equal((await env.core.vdom.readState(session, "node-a")).revision, 2);
  const live = await env.core.vdom.read(session, "node-a");
  assert.equal(live.children[0].key, "extra");
  assert.equal(live.children[0].children[0].text, "Extra");
  assert.equal(live.children[1].text, "replaced child");
  assert.deepEqual(await env.core.vdom.readSource(session, "node-a"), {
    tag: "section", key: "root", attrs: { role: "region" },
    on: { click: "root.activate" },
    children: [
      { text: "hello DOM" },
      {
        tag: "button", key: "run", attrs: { type: "button" },
        on: { click: "button.run" }, children: [{ text: "Run" }]
      }
    ]
  }, "the source DOM is immutable across live VDOM patches");
  await assert.rejects(
    env.core.vdom.patch(session, "node-a", [{ type: "setText", path: [0], value: "stale" }], 1),
    error => error.code === "ESTALE"
  );

  const restored = createPrototypeEnvironment({ documentRef: null, durableStateStore: durableStore });
  await restored.ready;
  const nextSession = restored.kernel.createSession({ appId: "vdom.demo", uid: "alice" });
  assert.deepEqual(await restored.core.vdom.read(nextSession, "node-a"), live);
  assert.deepEqual(await restored.core.vdom.readSource(nextSession, "node-a"), await env.core.vdom.readSource(session, "node-a"));
  assert.equal((await restored.core.vdom.readState(nextSession, "node-a")).revision, 2);
});

test("integration: content-addressed cache hit and checksum mismatch refusal", async () => {
  const env = createPrototypeEnvironment();
  const cache = new ChecksumCache(env.systemServices);
  const inserted = await cache.put("module/welcome", "payload-v1");
  assert.match(inserted.path, /^\/cache\/raw\/[a-f0-9]{64}$/);
  assert.equal(new TextDecoder().decode(await cache.get("module/welcome")), "payload-v1");
  env.testHooks.tamperCache(inserted.sha256, "tampered payload");
  await assert.rejects(cache.get("module/welcome"), error => error.code === "E_INTEGRITY");
});

test("integration: .bap install leaves permissions deny-by-default before route attach", async () => {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices, { id: "speaker.demo", name: "Speaker Demo" });
  const preview = await env.core.installer.preview(file);
  const app = await env.core.apps.install(file, preview.signature);
  assert.equal(app.id, "speaker.demo");
  const session = env.kernel.createSession({ appId: app.id, uid: "local", sandboxMode: "standard" });

  const providerSession = await createAudioProviderSession(env);
  await env.core.router.attach(providerSession, "audio.out.speaker", {
    stateless: true,
    process: async frame => ({ accepted: frame.samples.length })
  });
  const pending = env.core.policy.request(session, "audio.out.speaker", { path: "audio.out.speaker" });
  assert.equal(pending.status, "pending");
  await assert.rejects(
    env.core.router.process(session, "audio.out.speaker", {
      samples: new Float32Array(128), sampleRate: 48000
    }),
    error => error.code === "EACCES"
  );
  await env.permissionsUI.decide(pending.requestId, true);
  const result = await env.core.router.process(session, "audio.out.speaker", {
    samples: new Float32Array(128), sampleRate: 48000
  });
  assert.equal(result.accepted, 128);
});

test("integration: multi-user temp and cache scopes are disjoint", async () => {
  const env = createPrototypeEnvironment();
  const alice = env.kernel.createSession({ appId: "scope.demo", uid: "alice" });
  const bob = env.kernel.createSession({ appId: "scope.demo", uid: "bob" });
  await env.core.scopedStore.writeTemp(alice, "memo.txt", "private to alice");
  await env.core.scopedStore.writeCache(alice, "index.bin", "alice cache");
  assert.equal(new TextDecoder().decode(await env.core.scopedStore.readTemp(alice, "memo.txt")), "private to alice");
  await assert.rejects(env.core.scopedStore.readTemp(bob, "memo.txt"), error => error.code === "ENOENT");
  await assert.rejects(env.core.scopedStore.readCache(bob, "index.bin"), error => error.code === "ENOENT");
});

test("integration: threadgen HMAC failure rebuilds instead of launching cached artifact", async () => {
  const env = createPrototypeEnvironment();
  let builds = 0;
  const input = {
    appId: "thread.demo",
    slot: "A",
    manifest: { id: "thread.demo", version: 1 },
    sources: { "main.js": "export const answer = 42;" },
    compile: async () => ({ code: "compiled-" + (++builds) })
  };
  const first = await env.threadgen.loadOrRebuild(input);
  assert.equal(first.cache, "built-on-miss");
  assert.equal(first.artifact.code, "compiled-1");
  env.testHooks.tamperCompiledArtifact("A:thread.demo", { code: "tampered-but-same-input-digest" });
  const second = await env.threadgen.loadOrRebuild(input);
  assert.equal(second.cache, "rebuilt-after-integrity-failure");
  assert.equal(second.artifact.code, "compiled-2");
  assert.ok(env.kernel.audit.some(entry => entry.type === "threadgen.integrity_failure"));
});

test("integration: transform token is one-shot and tied to handler instance", async () => {
  const env = createPrototypeEnvironment();
  const transformPackage = await createDemoBap(env.systemServices, {
    id: "transform.demo", name: "Transform Demo", requested: ["fs.io.transform"]
  });
  await env.core.installer.install(transformPackage, true, {
    mode: "isolation", distribution: "user", ownerUid: "u1"
  });
  const session = env.kernel.createSession({ appId: "transform.demo", uid: "u1", packageDistribution: "user" });
  const request = env.core.policy.request(session, "fs.io.transform");
  await env.permissionsUI.decide(request.requestId, true);
  let heldToken;
  const handler = {
    instanceId: "transform-worker-a",
    transform: async ({ requestToken, payload }) => {
      heldToken = requestToken;
      return { requestToken, payload: payload + "-ok" };
    }
  };
  const result = await env.modules.router.transform(session, handler, "input");
  assert.equal(result, "input-ok");
  await assert.rejects(
    env.systemServices.consumeTransform(session, handler.instanceId, heldToken),
    error => error.code === "EACCES"
  );
  assert.ok(env.kernel.audit.some(entry => entry.type === "transform.reject"));
  assert.ok(env.kernel.audit.some(entry =>
    entry.type === "permission.use" &&
    entry.appId === session.appId &&
    entry.detail.capability === "fs.io.transform"
  ));
});


test("app filesystem facade dispatches through Kernel Router system.filesystem path", async () => {
  // A deliberately short global default proves that the filesystem route uses
  // its own bounded I/O budget rather than silently raising every RTOS watchdog.
  const env = createPrototypeEnvironment({ documentRef: null, rtosCallTimeoutMs: 30 });
  await env.ready;
  const packageFile = await createDemoBap(env.systemServices, {
    id: "filesystem.router.integration",
    name: "Filesystem Router Integration",
    requested: ["files.home.read", "files.home.write"]
  });
  const app = await env.core.installer.install(packageFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "router-user"
  });
  const session = env.kernel.createSession({ appId: app.id, uid: "router-user", packageDistribution: "user" });
  await env.systemServices.setAppPermission(app.id, "files.home.read", true,
    { path: "home", mode: "read" }, "router-user", "user");
  await env.systemServices.setAppPermission(app.id, "files.home.write", true,
    { path: "home", mode: "write" }, "router-user", "user");
  assert.ok(env.router.list().some(path => path.id === "system.filesystem"));
  await env.core.fs.writeFile(session, "router-api.txt", new TextEncoder().encode("through-kernel-router"));
  const nativeReadFile = env.kernel.readFile.bind(env.kernel);
  let delayFirstRead = true;
  env.kernel.readFile = async (...args) => {
    if (delayFirstRead) {
      delayFirstRead = false;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    return nativeReadFile(...args);
  };
  const stored = await env.core.fs.readFile(session, "router-api.txt");
  assert.equal(new TextDecoder().decode(stored), "through-kernel-router");

  // Payloads larger than the fixed 32 KiB IPC envelope are transferred by
  // session-bound opaque handles and 12 KiB chunks, not one IPC message.
  const large = new Uint8Array(512 * 1024);
  for (let index = 0; index < large.length; index += 1) large[index] = index % 251;
  await env.core.fs.writeFile(session, "large-router-file.bin", large);
  const largeRead = await env.core.fs.readFile(session, "large-router-file.bin");
  assert.equal(largeRead.byteLength, large.byteLength);
  assert.deepEqual(largeRead, large);
  const manualRead = await env.core.fs.beginRead(session, "large-router-file.bin");
  const firstChunk = await env.core.fs.readChunk(session, manualRead.handle, 0, 12 * 1024);
  assert.equal(firstChunk.data.byteLength, 12 * 1024);
  assert.equal(firstChunk.nextOffset, 12 * 1024);
  await env.core.fs.closeRead(session, manualRead.handle);

  // An incomplete staged write cannot replace the existing file.
  const transfer = await env.router.process(session, "system.filesystem", {
    action: "beginWrite", args: ["large-router-file.bin", 24]
  });
  const foreignPackage = await createDemoBap(env.systemServices, {
    id: app.id, name: "Filesystem Router Integration", requested: ["files.home.read", "files.home.write"]
  });
  await env.core.installer.install(foreignPackage, true, {
    mode: "isolation", distribution: "user", ownerUid: "other-router-user"
  });
  const foreignSession = env.kernel.createSession({
    appId: app.id, uid: "other-router-user", packageDistribution: "user"
  });
  await assert.rejects(env.router.process(foreignSession, "system.filesystem", {
    action: "writeChunk", args: [transfer.handle, 0, new Uint8Array([9])]
  }), error => error.code === "ESTALE");
  await env.router.process(session, "system.filesystem", {
    action: "writeChunk", args: [transfer.handle, 0, new Uint8Array([1, 2, 3])]
  });
  await assert.rejects(env.router.process(session, "system.filesystem", {
    action: "commitWrite", args: [transfer.handle]
  }), error => error.code === "ENODATA");
  await env.router.process(session, "system.filesystem", {
    action: "abortWrite", args: [transfer.handle]
  });
  assert.deepEqual(await env.core.fs.readFile(session, "large-router-file.bin"), large);

  await env.core.fs.writeFile(session, "home/router-private.txt", "home-data");
  await env.systemServices.setAppPermission(app.id, "files.home.read", false, {}, "router-user", "user");
  await assert.rejects(env.core.fs.readFile(session, "home/router-private.txt"), error => error.code === "EACCES");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "router-api.txt")),
    "through-kernel-router", "revoking home permission does not revoke the app's own tree");
});
