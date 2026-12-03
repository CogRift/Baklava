import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { ChecksumCache } from "../modules/checksum-cache.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

async function grantAppFilesystem(env, appId, uid) {
  await env.systemServices.setAppPermission(appId, "files.user.read", true,
    { path: "app-data", mode: "read" }, uid);
  await env.systemServices.setAppPermission(appId, "files.user.write", true,
    { path: "app-data", mode: "write" }, uid);
}

test("integration: in-memory FS, rename, fsync and FD ownership", async () => {
  const env = createPrototypeEnvironment();
  const alice = env.kernel.createSession({ appId: "files.demo", uid: "alice" });
  const bob = env.kernel.createSession({ appId: "files.demo", uid: "bob" });
  await env.kernel.writeFile(alice, "/tmp/scoped/alice/files.demo/value.txt", "hello");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(alice, "/tmp/scoped/alice/files.demo/value.txt")), "hello");
  await env.kernel.rename(alice,
    "/tmp/scoped/alice/files.demo/value.txt",
    "/tmp/scoped/alice/files.demo/renamed.txt"
  );
  assert.equal((await env.kernel.fsync(alice, "/tmp/scoped/alice/files.demo/renamed.txt")).durable, false,
    "temporary storage is not a durable filesystem mount");
  await assert.rejects(
    env.kernel.readFile(bob, "/tmp/scoped/alice/files.demo/renamed.txt"),
    error => error.code === "ENOENT"
  );
  const fd = env.kernel.openFile(alice, "/tmp/scoped/alice/files.demo/renamed.txt");
  await assert.rejects(env.kernel.readFd(bob, fd), error => error.code === "ESTALE");
});


test("integration: user-scoped files survive Kernel reconstruction and fsync reports real durability", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, { id: "files.persist", name: "Persistent Files" }), true);
  await grantAppFilesystem(first, "files.persist", "alice");
  const session = first.kernel.createSession({ appId: "files.persist", uid: "alice" });
  const path = "/users/alice/scoped/files.persist/data/settings/profile.json";
  const content = '{"theme":"dark","scale":1.25}';
  const written = await first.kernel.writeFile(session, path, content);
  assert.deepEqual(written, { bytesWritten: new TextEncoder().encode(content).byteLength, durable: false });
  assert.equal((await first.kernel.fsync(session, path)).durable, false, "memory adapter never claims crash durability");

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const recoveredSession = second.kernel.createSession({ appId: "files.persist", uid: "alice" });
  assert.equal(new TextDecoder().decode(await second.kernel.readFile(recoveredSession, path)), content);
  assert.equal((await second.kernel.fsync(recoveredSession, path)).persistent, false);
  await second.kernel.rename(recoveredSession, path, "/users/alice/scoped/files.persist/data/settings/account.json");
  assert.equal((await storage.list("fs/users/alice/files.persist/")).filter(item => item.value.schema === "user-file-v1").length, 1,
    "one regular file remains after rename; its parent directory has an explicit durable node record");
  await assert.rejects(second.kernel.readFile(recoveredSession, path), error => error.code === "ENOENT");

  const third = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await third.ready;
  const thirdSession = third.kernel.createSession({ appId: "files.persist", uid: "alice" });
  assert.equal(new TextDecoder().decode(await third.kernel.readFile(thirdSession, "/users/alice/scoped/files.persist/data/settings/account.json")), content);
  await third.kernel.unlink(thirdSession, "/users/alice/scoped/files.persist/data/settings/account.json");
  const remaining = await storage.list("fs/users/alice/files.persist/");
  assert.equal(remaining.filter(item => item.value.schema === "user-file-v1").length, 0);
  assert.ok(remaining.every(item => item.value.kind === "directory"), "empty parent directories remain after unlink");
});

test("integration: app data filesystem is deny-by-default and read/write capabilities are independent", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: new MemoryDurableStateStore() });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, { id: "fs.deny", name: "FS deny" }), true);
  const session = env.kernel.createSession({ appId: "fs.deny", uid: "alice" });
  const path = "/users/alice/scoped/fs.deny/data/private.txt";
  await assert.rejects(env.kernel.writeFile(session, path, "denied"), error => error.code === "EACCES");
  await assert.rejects(env.kernel.readFile(session, path), error => error.code === "EACCES");

  await env.systemServices.setAppPermission("fs.deny", "files.user.write", true,
    { path: "app-data", mode: "write" }, "alice");
  await env.kernel.writeFile(session, path, "write-only");
  await assert.rejects(env.kernel.readFile(session, path), error => error.code === "EACCES");

  await env.systemServices.setAppPermission("fs.deny", "files.user.read", true,
    { path: "app-data", mode: "read" }, "alice");
  assert.equal(new TextDecoder().decode(await env.kernel.readFile(session, path)), "write-only");
  await env.systemServices.setAppPermission("fs.deny", "files.user.read", false, {}, "alice");
  await assert.rejects(env.kernel.readFile(session, path), error => error.code === "EACCES");
  await env.kernel.writeFile(session, path, "still-writable");
  await assert.rejects(env.kernel.readFile(session, path), error => error.code === "EACCES");
  await env.systemServices.setAppPermission("fs.deny", "files.user.write", false, {}, "alice");
  await assert.rejects(env.kernel.writeFile(session, path, "write-revoked"), error => error.code === "EACCES");
});

test("integration: corrupted user file is quarantined and never restored", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, { id: "files.tamper", name: "Tamper Test" }), true);
  await grantAppFilesystem(first, "files.tamper", "alice");
  const session = first.kernel.createSession({ appId: "files.tamper", uid: "alice" });
  const path = "/users/alice/scoped/files.tamper/data/private.txt";
  await first.kernel.writeFile(session, path, "trusted");
  const [record] = await storage.list("fs/users/alice/files.tamper/");
  await storage.commit([{ type: "put", key: record.key, value: { ...record.value, content: new TextEncoder().encode("tampered") } }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "files.tamper", uid: "alice" });
  await assert.rejects(recovered.kernel.readFile(next, path), error => error.code === "ENOENT");
  assert.equal((await storage.list("fs/users/alice/files.tamper/")).length, 0);
  assert.equal((await storage.list("security/quarantine/files/")).length, 1);
});

test("integration: rename of durable user data is one atomic durable transaction", async () => {
  const base = new MemoryDurableStateStore();
  let failNext = false;
  const storage = {
    persistent: true,
    get: key => base.get(key), list: prefix => base.list(prefix),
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
  const session = env.kernel.createSession({ appId: "files.atomic", uid: "alice" });
  const from = "/users/alice/scoped/files.atomic/data/a.txt";
  const to = "/users/alice/scoped/files.atomic/data/b.txt";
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
  const session = env.kernel.createSession({ appId: "fs.dirs", uid: "alice" });
  const base = "/users/alice/scoped/fs.dirs/data";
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
  const session = env.kernel.createSession({ appId: "fs.links", uid: "alice" });
  const root = "/users/alice/scoped/fs.links/data";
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
  const session = env.kernel.createSession({ appId: "fs.fifo", uid: "alice" });
  const other = env.kernel.createSession({ appId: "fs.fifo", uid: "bob" });
  const path = "/users/alice/scoped/fs.fifo/data/pipe";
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


test("integration: /tmp/dom descriptor is committed to owner-scoped /vdom", async () => {
  const env = createPrototypeEnvironment();
  const session = env.kernel.createSession({ appId: "vdom.demo", uid: "alice" });
  const committed = await env.core.vdom.publish(session, "node-a", {
    tag: "section", text: "hello VDOM", attrs: { role: "region" }
  });
  assert.equal(committed.path, "/vdom/nodes/alice/vdom.demo/node-a.json");
  assert.deepEqual(await env.core.vdom.read(session, "node-a"), {
    tag: "section", text: "hello VDOM", attrs: { role: "region" }
  });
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

  const pending = env.core.policy.request(session, "audio.out.speaker", { path: "audio.out.speaker" });
  assert.equal(pending.status, "pending");
  await assert.rejects(
    env.core.router.attach(session, "audio.out.speaker", { stateless: true, process: async frame => frame }),
    error => error.code === "EACCES"
  );
  await env.permissionsUI.decide(pending.requestId, true);
  await env.core.router.attach(session, "audio.out.speaker", {
    stateless: true,
    process: async frame => ({ accepted: frame.samples.length })
  });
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
  const session = env.kernel.createSession({ appId: "transform.demo", uid: "u1" });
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
