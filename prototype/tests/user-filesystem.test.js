import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createApplicationApiShape, createApplicationRpcBroker } from "../modules/application-sandbox.js";

async function grantAppFilesystem(env, appId, uid) {
  await env.systemServices.setAppPermission(appId, "files.user.read", true,
    { path: "app-data", mode: "read" }, uid);
  await env.systemServices.setAppPermission(appId, "files.user.write", true,
    { path: "app-data", mode: "write" }, uid);
}

function rpc(port, request) {
  return new Promise(resolve => {
    const listener = event => {
      if (event.data?.type !== "RPC_RESPONSE" || event.data.id !== request.id) return;
      port.removeEventListener("message", listener);
      resolve(event.data);
    };
    port.addEventListener("message", listener);
    port.start();
    port.postMessage(request);
  });
}

test("app-relative core.fs calls are session-bound by the RPC broker and survive reconstruction", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.rpc", name: "Filesystem RPC"
  }), true);
  await grantAppFilesystem(env, "filesystem.rpc", "alice");
  const session = env.kernel.createSession({ appId: "filesystem.rpc", uid: "alice" });
  const appApi = createApplicationApi(env.core, { appId: session.appId });
  const { port1, port2 } = new MessageChannel();
  const close = createApplicationRpcBroker({
    api: appApi, session, apiShape: createApplicationApiShape(appApi), port: port1
  });
  t.after(() => { close(); port2.close(); });
  const written = await rpc(port2, {
    type: "RPC_REQUEST", id: 1, module: "fs", method: "writeFile",
    args: ["profile/settings.json", "dark"]
  });
  assert.equal(written.ok, true);
  assert.deepEqual(written.value, { bytesWritten: 4, durable: false });
  const read = await rpc(port2, {
    type: "RPC_REQUEST", id: 2, module: "fs", method: "readFile",
    args: ["profile/settings.json"]
  });
  assert.equal(read.ok, true);
  assert.equal(new TextDecoder().decode(read.value), "dark");

  const traversal = await rpc(port2, {
    type: "RPC_REQUEST", id: 3, module: "fs", method: "readFile",
    args: ["../../other-app/secret"]
  });
  assert.equal(traversal.ok, false);
  assert.equal(traversal.error.code, "EINVAL");

  const absolute = await rpc(port2, {
    type: "RPC_REQUEST", id: 4, module: "fs", method: "readFile",
    args: ["/users/alice/scoped/filesystem.rpc/data/profile/settings.json"]
  });
  assert.equal(absolute.ok, false);
  assert.equal(absolute.error.code, "EINVAL");
  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: env.durableStore });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "filesystem.rpc", uid: "alice" });
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(next, "profile/settings.json")), "dark");
});

test("app filesystem facade rejects cross-namespace, encoded separator and symlink escape paths", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.guard", name: "Filesystem Guard"
  }), true);
  await grantAppFilesystem(env, "filesystem.guard", "alice");
  const session = env.kernel.createSession({ appId: "filesystem.guard", uid: "alice" });
  for (const path of [
    "../secret", "a/../../secret", "/users/alice/scoped/filesystem.guard/data/key",
    "a%2fb", "a%5cb", "a\\\\b", "a//b"
  ]) {
    await assert.rejects(Promise.resolve().then(() => env.core.fs.readFile(session, path)),
      error => ["EINVAL", "EACCES"].includes(error.code));
  }
  await env.core.fs.writeFile(session, "inside/file.txt", "owned");
  await assert.rejects(Promise.resolve().then(() =>
    env.core.fs.symlink(session, "../../outside", "inside/link")),
    error => error.code === "EINVAL" || error.code === "EACCES");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "inside/file.txt")), "owned");
});

test("app filesystem calls are rejected until the user grants app-data access", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.deny", name: "Filesystem Deny"
  }), true);
  const session = env.kernel.createSession({ appId: "filesystem.deny", uid: "alice" });
  await assert.rejects(Promise.resolve().then(() =>
    env.core.fs.writeFile(session, "private.txt", "no grant")),
    error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.deny", "files.user.write", true,
    { path: "app-data", mode: "write" }, "alice");
  await env.core.fs.writeFile(session, "private.txt", "written");
  await assert.rejects(env.core.fs.readFile(session, "private.txt"), error => error.code === "EACCES");
});

test("app filesystem API is explicitly exposed and contains no physical namespace escape methods", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const api = createApplicationApi(env.core, { appId: "filesystem.shape" });
  const shape = createApplicationApiShape(api);
  assert.deepEqual(shape.fs, [
    "readFile", "writeFile", "unlink", "rename", "list", "stat", "lstat",
    "mkdir", "rmdir", "symlink", "readlink", "mkfifo", "fsync"
  ]);
  assert.equal(api.fs.open, undefined);
  assert.equal(api.fs.mount, undefined);
  assert.equal(api.installer, undefined);
});

test("a second Kernel runtime observes app filesystem grant revocation and re-grant before each operation", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "filesystem.grants", name: "Filesystem Grants"
  }), true);
  await grantAppFilesystem(first, "filesystem.grants", "alice");

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const sessionA = first.kernel.createSession({ appId: "filesystem.grants", uid: "alice" });
  const sessionB = second.kernel.createSession({ appId: "filesystem.grants", uid: "alice" });
  await first.core.fs.writeFile(sessionA, "private.txt", "protected");

  assert.equal(second.kernel.hasGrant(sessionB, "files.user.read", {
    path: "app-data", mode: "read"
  }), true, "second Kernel initially restores the durable read grant");

  await first.kernel.revokeGrant(sessionA, "files.user.read");
  await assert.rejects(
    second.core.fs.readFile(sessionB, "private.txt"),
    error => error.code === "EACCES"
  );

  await first.kernel.revokeGrant(sessionA, "files.user.write");
  await assert.rejects(
    second.core.fs.writeFile(sessionB, "private.txt", "must-not-overwrite"),
    error => error.code === "EACCES"
  );

  await first.systemServices.setAppPermission("filesystem.grants", "files.user.read", true,
    { path: "app-data", mode: "read" }, "alice");
  assert.equal(new TextDecoder().decode(
    await second.core.fs.readFile(sessionB, "private.txt")
  ), "protected", "second Kernel observes a later durable re-grant");
});

test("two Kernel runtimes serialize app filesystem writes with durable fencing and refresh reads", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "filesystem.multi", name: "Filesystem Multi"
  }), true);
  await grantAppFilesystem(first, "filesystem.multi", "alice");

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const sessionA = first.kernel.createSession({ appId: "filesystem.multi", uid: "alice" });
  const sessionB = second.kernel.createSession({ appId: "filesystem.multi", uid: "alice" });
  await Promise.all([
    first.core.fs.writeFile(sessionA, "one/a.txt", "from-runtime-a"),
    second.core.fs.writeFile(sessionB, "two/b.txt", "from-runtime-b")
  ]);

  assert.equal(new TextDecoder().decode(await first.core.fs.readFile(sessionA, "two/b.txt")), "from-runtime-b");
  assert.equal(new TextDecoder().decode(await second.core.fs.readFile(sessionB, "one/a.txt")), "from-runtime-a");
  await first.core.fs.rename(sessionA, "one", "renamed");
  assert.equal(new TextDecoder().decode(await second.core.fs.readFile(sessionB, "renamed/a.txt")), "from-runtime-a");
  assert.equal((await storage.list("fs/users/alice/filesystem.multi/")).length, 4,
    "three directories and two files are durable; no partial or duplicate keys appear");
});
