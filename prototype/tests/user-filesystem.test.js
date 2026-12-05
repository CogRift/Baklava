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

test("application can read and write only its own private tree without user consent", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.private", name: "Filesystem Private"
  }), true);
  const session = env.kernel.createSession({ appId: "filesystem.private", uid: "alice" });
  await env.core.fs.writeFile(session, "private.txt", "app-owned");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "private.txt")), "app-owned");
  await env.kernel.revokeGrant(session, "files.user.read");
  await env.kernel.revokeGrant(session, "files.user.write");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "private.txt")), "app-owned");
  await env.core.fs.writeFile(session, "private.txt", "still-app-owned");
  await assert.rejects(env.core.fs.readFile(session, "home/private.txt"), error => error.code === "EACCES");
  await assert.rejects(env.core.fs.readFile(session, "app/other.application/private.txt"),
    error => error.code === "ENOENT" || error.code === "EACCES");
});

test("app filesystem API is explicitly exposed and contains no physical namespace escape methods", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const api = createApplicationApi(env.core, { appId: "filesystem.shape" });
  const shape = createApplicationApiShape(api);
  assert.deepEqual(shape.fs, [
    "readFile", "writeFile",
    "beginRead", "readChunk", "closeRead",
    "beginWrite", "writeChunk", "commitWrite", "abortWrite",
    "unlink", "rename", "list", "stat", "lstat",
    "mkdir", "rmdir", "symlink", "readlink", "mkfifo", "fsync"
  ]);
  assert.equal(api.fs.open, undefined);
  assert.equal(api.fs.mount, undefined);
  assert.equal(api.installer, undefined);
});

test("a second Kernel runtime observes personal-home grant revocation and re-grant before each operation", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "filesystem.grants", name: "Filesystem Grants", requested: ["files.home.read", "files.home.write"]
  }), true);
  await first.systemServices.setAppPermission("filesystem.grants", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  await first.systemServices.setAppPermission("filesystem.grants", "files.home.write", true,
    { path: "home", mode: "write" }, "alice");

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const sessionA = first.kernel.createSession({ appId: "filesystem.grants", uid: "alice" });
  const sessionB = second.kernel.createSession({ appId: "filesystem.grants", uid: "alice" });
  await first.core.fs.writeFile(sessionA, "home/private.txt", "protected");

  assert.equal(second.kernel.hasGrant(sessionB, "files.home.read", {
    path: "home", mode: "read"
  }), true, "second Kernel initially restores the durable home read grant");

  await first.kernel.revokeGrant(sessionA, "files.home.read");
  await assert.rejects(
    second.core.fs.readFile(sessionB, "home/private.txt"),
    error => error.code === "EACCES"
  );
  await second.core.fs.writeFile(sessionB, "home/private.txt", "write-still-granted");

  await first.kernel.revokeGrant(sessionA, "files.home.write");
  await assert.rejects(
    second.core.fs.writeFile(sessionB, "home/private.txt", "must-not-overwrite"),
    error => error.code === "EACCES"
  );

  await first.systemServices.setAppPermission("filesystem.grants", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  assert.equal(new TextDecoder().decode(
    await second.core.fs.readFile(sessionB, "home/private.txt")
  ), "write-still-granted", "second Kernel observes a later durable re-grant");
});

test("two Kernel runtimes serialize app filesystem writes with durable fencing and refresh reads", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "filesystem.multi", name: "Filesystem Multi"
  }), true);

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

test("personal home is separate from application data and requires independent read/write grants", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = [
    "files.home.read", "files.home.write",
    "files.app.read", "files.app.write"
  ];
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.home", name: "Filesystem Home", requested
  }), true);
  const session = env.kernel.createSession({ appId: "filesystem.home", uid: "alice" });
  await assert.rejects(env.systemServices.setAppPermission("filesystem.home", "files.home.read", true,
    { all: true }, "alice"), error => error.code === "EINVAL");
  await assert.rejects(env.systemServices.setAppPermission("filesystem.home", "files.app.read", true,
    { all: true }, "alice"), error => error.code === "EINVAL");

  await assert.rejects(env.core.fs.list(session, "home"), error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.home", "files.home.write", true,
    { path: "home", mode: "write" }, "alice");
  await env.core.fs.writeFile(session, "home/notes.txt", "personal");
  await assert.rejects(env.core.fs.readFile(session, "home/notes.txt"), error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.home", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "home/notes.txt")), "personal");
  const openHomeFd = env.kernel.openFile(session, "/users/alice/home/notes.txt", "read");
  await env.kernel.revokeGrant(session, "files.home.read");
  await assert.rejects(env.kernel.readFd(session, openHomeFd), error => error.code === "EACCES",
    "an already-open descriptor must not outlive the permission grant");
  await env.systemServices.setAppPermission("filesystem.home", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");

  await env.core.fs.writeFile(session, "private.txt", "application-private");
  assert.equal(new TextDecoder().decode(
    await env.core.fs.readFile(session, "app/filesystem.home/private.txt")
  ), "application-private", "the app's own private data remains accessible without a user grant");
  await assert.rejects(env.core.fs.readFile(session, "app/other.application/secret.txt"),
    error => error.code === "ENOENT" || error.code === "EACCES");
});

test("cross-app filesystem grants are exact to one target application and revocation takes effect", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = ["files.app.read", "files.app.write"];
  for (const [id, name] of [
    ["filesystem.viewer", "Filesystem Viewer"],
    ["filesystem.owner.one", "Filesystem Owner One"],
    ["filesystem.owner.two", "Filesystem Owner Two"]
  ]) {
    await env.core.installer.install(await createDemoBap(env.systemServices, { id, name, requested }), true);
  }
  const viewer = env.kernel.createSession({ appId: "filesystem.viewer", uid: "alice" });
  const ownerOne = env.kernel.createSession({ appId: "filesystem.owner.one", uid: "alice" });
  const ownerTwo = env.kernel.createSession({ appId: "filesystem.owner.two", uid: "alice" });
  await env.core.fs.writeFile(ownerOne, "secret.txt", "one");
  await env.core.fs.writeFile(ownerTwo, "secret.txt", "two");

  await assert.rejects(env.core.fs.readFile(viewer, "app/filesystem.owner.one/secret.txt"),
    error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.viewer", "files.app.read", true,
    { targetAppId: "filesystem.owner.one", mode: "read" }, "alice");
  await assert.rejects(env.core.fs.writeFile(viewer, "app/filesystem.owner.one/secret.txt", "must-not-write"),
    error => error.code === "EACCES");
  assert.equal(new TextDecoder().decode(
    await env.core.fs.readFile(viewer, "app/filesystem.owner.one/secret.txt")
  ), "one");
  await assert.rejects(env.core.fs.readFile(viewer, "app/filesystem.owner.two/secret.txt"),
    error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.viewer", "files.app.read", false,
    { targetAppId: "filesystem.owner.one", mode: "read" }, "alice");
  await assert.rejects(env.core.fs.readFile(viewer, "app/filesystem.owner.one/secret.txt"),
    error => error.code === "EACCES");

  await env.systemServices.setAppPermission("filesystem.viewer", "files.app.write", true,
    { targetAppId: "filesystem.owner.one", mode: "write" }, "alice");
  await env.core.fs.writeFile(viewer, "app/filesystem.owner.one/secret.txt", "changed");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(ownerOne, "secret.txt")), "changed");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(ownerTwo, "secret.txt")), "two");
});

test("home and app path aliases reject traversal, wrong UID and root namespace access", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = ["files.home.read", "files.home.write", "files.app.read", "files.app.write"];
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.alias-guard", name: "Filesystem Alias Guard", requested
  }), true);
  const session = env.kernel.createSession({ appId: "filesystem.alias-guard", uid: "alice" });
  for (const path of [
    "home/../scoped/secret", "home/%2fetc/passwd", "app/../other/secret",
    "app/not-valid!/secret", "/users/alice/home/secret", "home//secret", "app"
  ]) {
    await assert.rejects(Promise.resolve().then(() => env.core.fs.list(session, path)),
      error => ["EINVAL", "EACCES"].includes(error.code));
  }
  await assert.rejects(env.kernel.list(session, "/"), error => error.code === "ENOENT");
  await assert.rejects(env.kernel.list(session, "/users/bob/home"), error => error.code === "ENOENT");
});


test("personal home records are not removed when an application is uninstalled", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.home.seed", name: "Home Seed", requested: ["files.home.write"]
  }), true);
  const writer = env.kernel.createSession({ appId: "filesystem.home.seed", uid: "alice" });
  await env.systemServices.setAppPermission("filesystem.home.seed", "files.home.write", true,
    { path: "home", mode: "write" }, "alice");
  await env.core.fs.writeFile(writer, "home/keep.txt", "personal data");
  await env.core.apps.uninstall("filesystem.home.seed");

  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "filesystem.home.reader", name: "Home Reader", requested: ["files.home.read"]
  }), true);
  const reader = env.kernel.createSession({ appId: "filesystem.home.reader", uid: "alice" });
  await env.systemServices.setAppPermission("filesystem.home.reader", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(reader, "home/keep.txt")), "personal data");
  assert.equal((await storage.list("fs/home/alice/")).length, 1);
});

test("priv-app placement does not bypass home, cross-app or VFS-root filesystem boundaries", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "priv.files.owner", name: "Private Data Owner", requested: []
  }), true);
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "priv.files.viewer", name: "Privileged Files Viewer",
    requested: ["system-api.dynarouter.edit", "files.home.read", "files.app.read"]
  }), true, { mode: "isolation", target: "priv-app" });

  const owner = env.kernel.createSession({ appId: "priv.files.owner", uid: "alice" });
  const viewer = env.kernel.createSession({ appId: "priv.files.viewer", uid: "alice" });
  assert.equal(viewer.isPrivApp, true);
  await env.core.fs.writeFile(owner, "secret.txt", "owner-private");
  await env.core.fs.writeFile(viewer, "own.txt", "priv-app-own");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(viewer, "own.txt")), "priv-app-own");
  await assert.rejects(env.kernel.list(viewer, "/"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.list(viewer, "home"), error => error.code === "EACCES");
  await assert.rejects(env.core.fs.readFile(viewer, "app/priv.files.owner/secret.txt"),
    error => error.code === "EACCES");
});
