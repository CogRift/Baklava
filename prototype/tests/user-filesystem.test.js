import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createApplicationApiShape, createApplicationRpcBroker } from "../modules/application-sandbox.js";

async function grantAppFilesystem() {}

async function installForUid(env, file, confirmed = true, options = {}) {
  return env.core.installer.install(file, confirmed, {
    distribution: "user", ownerUid: "alice", ...options
  });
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
  await installForUid(env, await createDemoBap(env.systemServices, {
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
  assert.equal(absolute.error.code, "EACCES", "ordinary apps cannot submit absolute VFS paths");
  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: env.durableStore });
  await recovered.ready;
  const next = recovered.kernel.createSession({ appId: "filesystem.rpc", uid: "alice" });
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(next, "profile/settings.json")), "dark");
});

test("app filesystem facade rejects cross-distribution, encoded separator and symlink escape paths", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await installForUid(env, await createDemoBap(env.systemServices, {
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
  await installForUid(env, await createDemoBap(env.systemServices, {
    id: "filesystem.private", name: "Filesystem Private"
  }), true);
  const session = env.kernel.createSession({ appId: "filesystem.private", uid: "alice" });
  await env.core.fs.writeFile(session, "private.txt", "app-owned");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "private.txt")), "app-owned");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(session, "private.txt")), "app-owned");
  await env.core.fs.writeFile(session, "private.txt", "still-app-owned");
  await assert.rejects(env.core.fs.readFile(session, "home/private.txt"), error => error.code === "EACCES");
  await assert.rejects(env.core.fs.readFile(session, "app/other.application/private.txt"),
    error => error.code === "ENOENT" || error.code === "EACCES");
});

test("app filesystem API is explicitly exposed and contains no physical distribution escape methods", async () => {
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
  await installForUid(first, await createDemoBap(first.systemServices, {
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
  await installForUid(first, await createDemoBap(first.systemServices, {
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
  const durableRows = await storage.list("fs/users/alice/user/alice/filesystem.multi/");
  assert.equal(durableRows.length, 6,
    "two directories and two file descriptors plus their two blobs are durable; no partial or duplicate keys appear");
});

test("personal home is separate from application data and requires independent read/write grants", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = [
    "files.home.read", "files.home.write",
    "files.app.read", "files.app.write"
  ];
  await installForUid(env, await createDemoBap(env.systemServices, {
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
    await installForUid(env, await createDemoBap(env.systemServices, { id, name, requested }), true);
  }
  const viewer = env.kernel.createSession({ appId: "filesystem.viewer", uid: "alice" });
  const ownerOne = env.kernel.createSession({ appId: "filesystem.owner.one", uid: "alice" });
  const ownerTwo = env.kernel.createSession({ appId: "filesystem.owner.two", uid: "alice" });
  await env.core.fs.writeFile(ownerOne, "secret.txt", "one");
  await env.core.fs.writeFile(ownerTwo, "secret.txt", "two");

  await assert.rejects(env.core.fs.readFile(viewer, "app/filesystem.owner.one/secret.txt"),
    error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.viewer", "files.app.read", true,
    { targetAppId: "filesystem.owner.one", targetDistribution: "user", targetOwnerUid: "alice", mode: "read" }, "alice");
  await assert.rejects(env.core.fs.writeFile(viewer, "app/filesystem.owner.one/secret.txt", "must-not-write"),
    error => error.code === "EACCES");
  assert.equal(new TextDecoder().decode(
    await env.core.fs.readFile(viewer, "app/filesystem.owner.one/secret.txt")
  ), "one");
  await assert.rejects(env.core.fs.readFile(viewer, "app/filesystem.owner.two/secret.txt"),
    error => error.code === "EACCES");
  await env.systemServices.setAppPermission("filesystem.viewer", "files.app.read", false,
    { targetAppId: "filesystem.owner.one", targetDistribution: "user", targetOwnerUid: "alice", mode: "read" }, "alice");
  await assert.rejects(env.core.fs.readFile(viewer, "app/filesystem.owner.one/secret.txt"),
    error => error.code === "EACCES");

  await env.systemServices.setAppPermission("filesystem.viewer", "files.app.write", true,
    { targetAppId: "filesystem.owner.one", targetDistribution: "user", targetOwnerUid: "alice", mode: "write" }, "alice");
  await env.core.fs.writeFile(viewer, "app/filesystem.owner.one/secret.txt", "changed");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(ownerOne, "secret.txt")), "changed");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(ownerTwo, "secret.txt")), "two");
});

test("home and app path aliases reject traversal, wrong UID and root distribution access", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = ["files.home.read", "files.home.write", "files.app.read", "files.app.write"];
  await installForUid(env, await createDemoBap(env.systemServices, {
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
  await installForUid(env, await createDemoBap(env.systemServices, {
    id: "filesystem.home.seed", name: "Home Seed", requested: ["files.home.write"]
  }), true);
  const writer = env.kernel.createSession({ appId: "filesystem.home.seed", uid: "alice" });
  await env.systemServices.setAppPermission("filesystem.home.seed", "files.home.write", true,
    { path: "home", mode: "write" }, "alice");
  await env.core.fs.writeFile(writer, "home/keep.txt", "personal data");
  await env.core.apps.uninstall("filesystem.home.seed", "alice", "user");

  await installForUid(env, await createDemoBap(env.systemServices, {
    id: "filesystem.home.reader", name: "Home Reader", requested: ["files.home.read"]
  }), true);
  const reader = env.kernel.createSession({ appId: "filesystem.home.reader", uid: "alice" });
  await env.systemServices.setAppPermission("filesystem.home.reader", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(reader, "home/keep.txt")), "personal data");
  const homeRows = await storage.list("fs/home/alice/");
  assert.equal(homeRows.length, 2, "the retained home file has one descriptor and one content blob");
});

test("privileged user packages do not bypass home, cross-app or VFS-root filesystem boundaries", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await installForUid(env, await createDemoBap(env.systemServices, {
    id: "priv.files.owner", name: "Private Data Owner", requested: []
  }), true);
  await installForUid(env, await createDemoBap(env.systemServices, {
    id: "priv.files.viewer", name: "Privileged Files Viewer",
    requested: ["system-api.dynarouter.edit", "files.home.read", "files.app.read", "files.system.read"]
  }), true, { mode: "isolation", distribution: "user", privilegeLevel: "privileged", ownerUid: "alice", privilegeConfirmed: true });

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

  await env.systemServices.setAppPermission("priv.files.viewer", "files.system.read", true, {}, "alice");
  const appApi = createApplicationApi(env.core, { appId: viewer.appId });
  const { port1, port2 } = new MessageChannel();
  const closeBroker = createApplicationRpcBroker({
    api: appApi, session: viewer, apiShape: createApplicationApiShape(appApi), port: port1
  });
  try {
    const rootOverRpc = await rpc(port2, {
      type: "RPC_REQUEST", id: 501, module: "fs", method: "list", args: ["/"]
    });
    assert.equal(rootOverRpc.ok, true, "priv-app absolute paths must survive RPC schema validation and reach Kernel");
    assert.ok(Array.isArray(rootOverRpc.value));
  } finally {
    closeBroker();
    port2.close();
  }
  const systemRoot = await env.core.fs.list(viewer, "/");
  assert.ok(Array.isArray(systemRoot));
  assert.equal(systemRoot.some(item => ["users", "security", "dom", "vdom"].includes(item.name)), false,
    "system root must not enumerate personal, secret or VDOM mounts");
  assert.equal((await env.core.fs.stat(viewer, "/")).type, "directory");
  assert.deepEqual((await env.core.fs.list(viewer, "/tmp")).map(item => item.name)
    .filter(name => ["scoped", "dom", "vdom"].includes(name)), [],
    "process-scoped temporary mounts remain hidden from non-Root privileged sessions");
  await assert.rejects(env.core.fs.list(viewer, "/dom"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.list(viewer, "/tmp/vdom"), error => error.code === "ENOENT");
  assert.deepEqual((await env.core.fs.list(viewer, "/cache")).map(item => item.name)
    .filter(name => ["scoped", "raw"].includes(name)), [],
    "process-scoped cache mounts remain hidden from non-Root privileged sessions");
  await assert.rejects(env.core.fs.list(viewer, "/security"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.list(viewer, "/users/bob/home"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.writeFile(viewer, "/users/local/apps/priv.files.owner/manifest.json", "tamper"),
    error => ["ENOENT", "EROFS", "EACCES"].includes(error.code));
  await assert.rejects(env.core.fs.readFile(viewer, "app/priv.files.owner/secret.txt"),
    error => error.code === "EACCES", "system tree access must not imply consent to another app's data");
});

test("confirmed Root profile can browse and mutate the complete VFS across user, app, system and VDOM paths", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const targetInstalled = await installForUid(env, await createDemoBap(env.systemServices, {
    id: "filesystem.root-target", name: "Root Target", requested: ["files.home.write", "files.home.read"]
  }), true);
  const target = env.kernel.createSession({ appId: targetInstalled.id, uid: "alice" });
  await env.systemServices.setAppPermission(targetInstalled.id, "files.home.write", true,
    { path: "home", mode: "write" }, "alice");
  await env.systemServices.setAppPermission(targetInstalled.id, "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  await env.core.fs.writeFile(target, "home/root-home.txt", "home-before-root");
  await env.core.fs.writeFile(target, "private.txt", "app-before-root");

  const requested = ["files.system.read", "files.system.write"];
  const file = await createDemoBap(env.systemServices, {
    id: "priv.files.root-writer", name: "Root Files Writer", requested
  });
  const installed = await installForUid(env, file, true, {
    mode: "root", distribution: "user", privilegeLevel: "root", ownerUid: "local", privilegeConfirmed: true
  });
  const root = env.kernel.createSession({ appId: installed.id, uid: "local" });
  assert.equal(root.installMode, "root");
  assert.equal(root.sandboxMode, "root");
  assert.equal(root.isPrivApp, true);
  assert.equal(env.kernel.hasGrant(root, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(root, "files.system.read"), true);
  assert.equal(env.kernel.hasGrant(root, "files.system.write"), true);

  const systemPackageBap = await createDemoBap(env.systemServices, {
    id: "filesystem.root-system-package", name: "Root System Package"
  });
  const systemPackage = await env.core.installer.install(
    systemPackageBap, true, { mode: "isolation", distribution: "system" }
  );
  const pristineSystemInventory = env.core.installer.listPackages("local")
    .find(item => item.id === systemPackage.id && item.distribution === "system");
  assert.equal(pristineSystemInventory?.locallyModified, false);
  assert.equal(pristineSystemInventory?.localOverrideCount, 0);

  // Root sees a lazy package VFS projection; package blobs are loaded only
  // when a specific file is read, and edits are persisted as local overrides.
  const systemApps = await env.core.fs.list(root, "/system/apps");
  assert.ok(systemApps.some(item => item.name === systemPackage.id && item.type === "directory"));
  const systemPackageRoot = "/system/apps/" + systemPackage.id;
  const systemPackageEntries = await env.core.fs.list(root, systemPackageRoot);
  for (const name of ["manifest.json", "code", "assets", "locales"]) {
    assert.ok(systemPackageEntries.some(item => item.name === name),
      "Root must enumerate signed package entry " + name);
  }
  assert.ok((await env.core.fs.list(root, systemPackageRoot + "/code"))
    .some(item => item.name === "main.js" && item.type === "file"));
  const systemManifest = JSON.parse(new TextDecoder().decode(
    await env.core.fs.readFile(root, systemPackageRoot + "/manifest.json")
  ));
  assert.equal(systemManifest.id, systemPackage.id);
  assert.match(new TextDecoder().decode(
    await env.core.fs.readFile(root, systemPackageRoot + "/code/main.js")
  ), /Hello from a \.bap application/);
  assert.equal((await env.core.fs.stat(root, systemPackageRoot + "/manifest.json")).type, "file");
  assert.equal((await env.core.fs.lstat(root, systemPackageRoot + "/code")).type, "directory");
  assert.equal((await env.kernel.resolve(root, systemPackageRoot + "/assets/icon.svg")).type, "file");
  // Root edits an installed package through the writable VFS overlay. The
  // signed content-addressed base remains intact, while VFS and runtime reads
  // resolve to the Root override.
  const editedModule = "export const rootEdited = true;";
  await env.core.fs.writeFile(root, systemPackageRoot + "/code/main.js", editedModule);
  assert.equal(new TextDecoder().decode(
    await env.core.fs.readFile(root, systemPackageRoot + "/code/main.js")
  ), editedModule);
  assert.equal(await env.systemServices.readInstalledModule(systemPackage.id, "code/main.js"), editedModule);
  const editedSystemInventory = env.core.installer.listPackages("local")
    .find(item => item.id === systemPackage.id && item.distribution === "system");
  assert.equal(editedSystemInventory?.locallyModified, true);
  assert.ok(editedSystemInventory.localOverrideCount > 0);

  const addedPath = systemPackageRoot + "/code/root-patched.js";
  const renamedPath = systemPackageRoot + "/code/root-patched-renamed.js";
  await env.core.fs.writeFile(root, addedPath, "export const addedByRoot = true;");
  assert.ok((await env.core.fs.list(root, systemPackageRoot + "/code"))
    .some(item => item.name === "root-patched.js" && item.type === "file"));
  await env.core.fs.rename(root, addedPath, renamedPath);
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, renamedPath)),
    "export const addedByRoot = true;");
  await env.core.fs.unlink(root, renamedPath);
  await assert.rejects(env.core.fs.readFile(root, renamedPath), error => error.code === "ENOENT");
  assert.ok(!(await env.core.fs.list(root, systemPackageRoot + "/code"))
    .some(item => item.name === "root-patched-renamed.js"));

  const userPackage = await env.core.installer.install(
    await createDemoBap(env.systemServices, {
      id: "filesystem.root-user-package", name: "Root User Package"
    }), true
  );
  const userPackageModule = "/users/local/apps/" + userPackage.id + "/code/main.js";
  await env.core.fs.writeFile(root, userPackageModule, "export const userRootEdited = true;");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, userPackageModule)),
    "export const userRootEdited = true;");
  assert.equal(env.core.installer.listPackages("local")
    .find(item => item.id === userPackage.id && item.distribution === "user")?.locallyModified, true);

  // Empty, declared VFS mounts remain browsable before any file is stored.
  // The legacy global /apps package namespace is intentionally not mounted.
  const rootMounts = await env.core.fs.list(root, "/");
  assert.equal(rootMounts.some(item => item.name === "apps"), false);
  await assert.rejects(env.core.fs.stat(root, "/apps"), error => error.code === "ENOENT");
  for (const name of ["boot", "cache", "dom", "state", "sys", "system", "tmp", "users", "vdom"]) {
    assert.ok(rootMounts.some(item => item.name === name && item.type === "directory"),
      "Root must enumerate the empty or populated /" + name + " mount");
    assert.equal((await env.core.fs.stat(root, "/" + name)).type, "directory");
  }
  for (const path of ["/system/apps", "/dom", "/vdom/nodes", "/tmp/scoped", "/tmp/dom", "/tmp/vdom", "/cache/scoped", "/cache/raw"]) {
    assert.equal((await env.core.fs.stat(root, path)).type, "directory",
      "Root must recognize the mounted directory " + path);
    assert.equal((await env.core.fs.lstat(root, path)).type, "directory");
    assert.equal((await env.kernel.resolve(root, path)).type, "directory");
  }
  assert.ok((await env.core.fs.list(root, "/system")).some(item => item.name === "apps"));
  assert.ok((await env.core.fs.list(root, "/vdom")).some(item => item.name === "nodes"));
  for (const [path, names] of [["/tmp", ["dom", "scoped", "vdom"]], ["/cache", ["raw", "scoped"]]]) {
    const children = await env.core.fs.list(root, path);
    for (const name of names) {
      assert.ok(children.some(item => item.name === name && item.type === "directory"),
        "Root must enumerate " + path + "/" + name);
    }
  }

  // System mounts remain mutable.
  for (const directory of ["/boot", "/modules", "/patches"]) {
    try { await env.core.fs.mkdir(root, directory); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  await env.core.fs.mkdir(root, "/patches/__root-test-empty");
  await env.core.fs.writeFile(root, "/boot/__root-test-os.conf", "boot-config");
  for (const directory of ["/priv-app", "/priv-app/priv.files.root-writer"]) {
    try { await env.core.fs.mkdir(root, directory); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  await env.core.fs.writeFile(root, "/priv-app/priv.files.root-writer/root-note.txt", "priv-app-edit");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, "/boot/__root-test-os.conf")), "boot-config");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, "/priv-app/priv.files.root-writer/root-note.txt")), "priv-app-edit");
  const moved = await env.core.fs.rename(root, "/boot/__root-test-os.conf", "/modules/__root-test-os.conf");
  assert.equal(moved.moved, 1);
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, "/modules/__root-test-os.conf")), "boot-config");
  await env.core.fs.unlink(root, "/modules/__root-test-os.conf");
  await env.core.fs.unlink(root, "/priv-app/priv.files.root-writer/root-note.txt");
  assert.equal(await env.core.fs.stat(root, "/modules").then(value => value.type), "directory");
  await env.core.fs.rmdir(root, "/patches/__root-test-empty");

  // Root sees the global user mount and does not need files.home.* grants.
  const rootEntries = await env.core.fs.list(root, "/");
  assert.ok(rootEntries.some(item => item.name === "users"));
  const userEntries = await env.core.fs.list(root, "/users");
  assert.ok(userEntries.some(item => item.name === "alice"));
  const userApps = await env.core.fs.list(root, "/users/alice/apps");
  assert.ok(userApps.some(item => item.name === targetInstalled.id && item.type === "directory"));
  const userPackageRoot = "/users/alice/apps/" + targetInstalled.id;
  assert.ok((await env.core.fs.list(root, userPackageRoot + "/code"))
    .some(item => item.name === "main.js" && item.type === "file"));
  assert.match(new TextDecoder().decode(
    await env.core.fs.readFile(root, userPackageRoot + "/code/main.js")
  ), /Hello from a \.bap application/);
  const homeEntries = await env.core.fs.list(root, "/users/alice/home");
  assert.ok(homeEntries.some(item => item.name === "root-home.txt"));
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, "/users/alice/home/root-home.txt")),
    "home-before-root");
  await env.core.fs.writeFile(root, "/users/alice/home/root-home.txt", "home-after-root");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(target, "home/root-home.txt")),
    "home-after-root", "Root writes are visible to the home owner without a Files home grant");

  // The exact package-data identity is resolved by Kernel, but Root bypasses
  // the app's per-target consent prompt and can update another app's data.
  const otherAppPath = "app/user/alice/filesystem.root-target/private.txt";
  const otherAppDataPath = "/users/alice/scoped/user/alice/filesystem.root-target/data";
  assert.ok((await env.core.fs.list(root, otherAppDataPath))
    .some(item => item.name === "private.txt" && item.type === "file"),
  "Root directory enumeration must include sealed per-app data files");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, otherAppPath)), "app-before-root");
  await env.core.fs.writeFile(root, otherAppPath, "app-after-root");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(target, "private.txt")), "app-after-root");

  // Root projection must keep legacy inline user-file-v1 descriptors visible
  // before the owning data directory is opened and migrates them to v2.
  const legacySystemDataPath = "/users/alice/scoped/system/system/" + systemPackage.id + "/data/legacy.txt";
  const legacySystemAppRoot = legacySystemDataPath.slice(0, legacySystemDataPath.lastIndexOf("/data/"));
  const legacyBytes = new TextEncoder().encode("legacy system package data");
  const hex = value => Array.from(value, byte => byte.toString(16).padStart(2, "0")).join("");
  const legacyDigest = hex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", legacyBytes)));
  const legacyDescriptor = {
    schema: "user-file-v1", uid: "alice", appId: systemPackage.id,
    distribution: "system", ownerUid: "system", path: legacySystemDataPath,
    byteLength: legacyBytes.byteLength, sha256: legacyDigest, modifiedAt: Date.now()
  };
  const userFsKey = await env.durableStore.getOrCreateCryptoKey("security/user-fs-hmac-v1", globalThis.crypto);
  const legacySeal = hex(new Uint8Array(await globalThis.crypto.subtle.sign(
    "HMAC", userFsKey, new TextEncoder().encode(JSON.stringify(legacyDescriptor))
  )));
  const legacyPathHash = hex(new Uint8Array(await globalThis.crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(legacySystemDataPath)
  )));
  const legacyStorageKey = "fs/users/alice/system/system/" + systemPackage.id + "/" + legacyPathHash;
  await env.durableStore.commit([{
    type: "put", key: legacyStorageKey,
    value: { ...legacyDescriptor, content: legacyBytes, seal: legacySeal }
  }]);
  assert.ok((await env.core.fs.list(root, legacySystemAppRoot))
    .some(item => item.name === "data" && item.type === "directory"),
  "Root must project the data directory from a valid legacy user-file-v1 descriptor");
  const legacySystemDataRoot = legacySystemDataPath.slice(0, legacySystemDataPath.lastIndexOf("/"));
  const legacyDataEntries = await env.core.fs.list(root, legacySystemDataRoot);
  assert.ok(legacyDataEntries.some(item => item.name === "legacy.txt" && item.type === "file"));
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, legacySystemDataPath)),
    "legacy system package data");
  assert.equal((await env.durableStore.get(legacyStorageKey)).schema, "user-file-v2",
    "opening the data root performs the normal fenced v1-to-v2 migration");

  // Root can also inspect and mutate VDOM paths through the same VFS facade.
  const vdomPath = "/vdom/nodes/local/priv.files.root-writer/root-state.json";
  await env.core.fs.mkdir(root, "/vdom/nodes/local/priv.files.root-writer", { recursive: true });
  await env.core.fs.writeFile(root, vdomPath, "{\"root\":true}");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(root, vdomPath)), "{\"root\":true}");
  assert.ok((await env.core.fs.list(root, "/vdom/nodes/local/priv.files.root-writer"))
    .some(item => item.name === "root-state.json"));

  // Root sees and changes other processes' volatile temporary/cache namespaces.
  const processScratch = "/tmp/scoped/alice/user/alice/filesystem.root-target";
  await env.core.fs.mkdir(root, processScratch, { recursive:true });
  await env.core.fs.writeFile(root, processScratch + "/scratch.bin", new Uint8Array([0, 1, 255]));
  assert.deepEqual([...await env.core.fs.readFile(root, processScratch + "/scratch.bin")], [0, 1, 255]);
  await env.core.fs.rename(root, processScratch + "/scratch.bin", processScratch + "/renamed.bin");
  await env.core.fs.unlink(root, processScratch + "/renamed.bin");
  await env.core.fs.rmdir(root, processScratch);

  // Rename/delete permissions are equally covered by the same Root authority.
  await env.core.fs.rename(root, vdomPath, "/vdom/nodes/local/priv.files.root-writer/renamed.json");
  await env.core.fs.unlink(root, "/vdom/nodes/local/priv.files.root-writer/renamed.json");
  await assert.rejects(env.core.fs.stat(root, "/vdom/nodes/local/priv.files.root-writer/renamed.json"),
    error => error.code === "ENOENT");

  // User files are lazy-loaded after boot. Root directory enumeration must
  // discover verified descriptors without loading document blobs into memory.
  const recovered = createPrototypeEnvironment({ documentRef:null, durableStateStore:env.durableStore });
  await recovered.ready;
  const recoveredRoot = recovered.kernel.createSession({ appId:installed.id, uid:"local" });
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(
    recoveredRoot, systemPackageRoot + "/code/main.js"
  )), editedModule, "Root package overrides survive Kernel reconstruction");
  assert.equal(await recovered.systemServices.readInstalledModule(systemPackage.id, "code/main.js"),
    editedModule, "runtime module loading keeps resolving the Root override after recovery");
  assert.equal(recovered.core.installer.listPackages("local")
    .find(item => item.id === systemPackage.id && item.distribution === "system")?.locallyModified, true,
  "App Manager inventory marks the recovered System package as locally modified");
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(
    recoveredRoot, userPackageModule
  )), "export const userRootEdited = true;", "User-distribution package overrides survive recovery");
  await assert.rejects(recovered.core.fs.readFile(recoveredRoot, renamedPath),
    error => error.code === "ENOENT", "package tombstones survive Kernel reconstruction");
  const recoveredUsers = await recovered.core.fs.list(recoveredRoot, "/");
  assert.ok(recoveredUsers.some(item => item.name === "users" && item.type === "directory"));
  const recoveredSystemApps = await recovered.core.fs.list(recoveredRoot, "/system/apps");
  assert.ok(recoveredSystemApps.some(item => item.name === systemPackage.id && item.type === "directory"));
  assert.equal(JSON.parse(new TextDecoder().decode(await recovered.core.fs.readFile(
    recoveredRoot, systemPackageRoot + "/manifest.json"
  ))).id, systemPackage.id, "Root can read a signed system package after cold recovery");
  const recoveredUserIds = await recovered.core.fs.list(recoveredRoot, "/users");
  assert.ok(recoveredUserIds.some(item => item.name === "alice" && item.type === "directory"));
  const recoveredUserApps = await recovered.core.fs.list(recoveredRoot, "/users/alice/apps");
  assert.ok(recoveredUserApps.some(item => item.name === targetInstalled.id && item.type === "directory"));
  assert.match(new TextDecoder().decode(await recovered.core.fs.readFile(
    recoveredRoot, userPackageRoot + "/code/main.js"
  )), /Hello from a \.bap application/);
  const recoveredUserMounts = await recovered.core.fs.list(recoveredRoot, "/users/alice");
  assert.ok(recoveredUserMounts.some(item => item.name === "home"));
  assert.ok(recoveredUserMounts.some(item => item.name === "scoped"));
  const recoveredScoped = await recovered.core.fs.list(recoveredRoot, "/users/alice/scoped");
  assert.ok(recoveredScoped.some(item => item.name === "user"));
  const recoveredOwner = await recovered.core.fs.list(recoveredRoot,
    "/users/alice/scoped/user/alice/filesystem.root-target");
  assert.ok(recoveredOwner.some(item => item.name === "data"));
  const recoveredData = await recovered.core.fs.list(recoveredRoot,
    "/users/alice/scoped/user/alice/filesystem.root-target/data");
  assert.ok(recoveredData.some(item => item.name === "private.txt"));
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(recoveredRoot,
    "/users/alice/home/root-home.txt")), "home-after-root");
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(recoveredRoot,
    "/users/alice/scoped/user/alice/filesystem.root-target/data/private.txt")), "app-after-root");

  await recovered.core.installer.uninstall(systemPackage.id, "system", "system");
  const cleanReinstall = await recovered.core.installer.install(systemPackageBap, true, {
    mode: "isolation", distribution: "system"
  });
  assert.equal(cleanReinstall.id, systemPackage.id);
  assert.equal(recovered.core.installer.listPackages("local")
    .find(item => item.id === systemPackage.id && item.distribution === "system")?.locallyModified, false,
  "uninstall must remove Root overrides so a clean reinstall starts from the signed BAP payload");
  assert.notEqual(await recovered.systemServices.readInstalledModule(systemPackage.id, "code/main.js"),
    editedModule, "a same-ID reinstall must not inherit the previous installation's Root override");
});

test("files.system.write cannot be used outside a confirmed Root-profile package", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "priv.files.no-root", name: "Non-root Files", requested: ["files.system.read", "files.system.write"]
  });
  const installed = await installForUid(env, file, true, {
    mode: "isolation", distribution: "user", privilegeLevel: "root", ownerUid: "alice", privilegeConfirmed: true
  });
  const session = env.kernel.createSession({ appId: installed.id, uid: "alice" });
  assert.equal(session.isPrivApp, true);
  assert.equal(env.kernel.hasGrant(session, "files.system.write"), false);
  assert.throws(() => env.core.policy.request(session, "files.system.write"), error => error.code === "EACCES");
  await assert.rejects(env.systemServices.setAppPermission(
    installed.id, "files.system.write", true, {}, "alice"
  ), error => error.code === "EACCES");
  await assert.rejects(env.core.fs.mkdir(session, "/boot"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.writeFile(session, "/boot/os.conf", "blocked"), error => error.code === "ENOENT");
});

test("Root system filesystem overlay survives Kernel reconstruction, including cross-mount rename and tombstones", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const requested = ["files.system.read", "files.system.write"];
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  const packageFile = await createDemoBap(first.systemServices, {
    id: "priv.files.persist", name: "Persistent Root Files", requested
  });
  const installed = await installForUid(first, packageFile, true, {
    mode: "root", distribution: "user", privilegeLevel: "root", ownerUid: "local", privilegeConfirmed: true
  });
  const rootA = first.kernel.createSession({ appId: installed.id, uid: "local" });
  assert.equal(first.kernel.hasGrant(rootA, "files.system.write"), true);

  for (const directory of ["/boot", "/modules"]) {
    try { await first.core.fs.mkdir(rootA, directory); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  await first.core.fs.mkdir(rootA, "/boot/__root-persist-test");
  await first.core.fs.mkdir(rootA, "/boot/__root-persist-test/sub");
  await first.core.fs.writeFile(rootA, "/boot/__root-persist-test/settings.ini", "mode=root\nrevision=4");
  await first.core.fs.writeFile(rootA, "/boot/__root-persist-test/sub/nested.ini", "nested=preserved");
  await first.core.fs.writeFile(rootA, "/boot/__root-persist-test/remove.ini", "remove-me");
  await first.core.fs.unlink(rootA, "/boot/__root-persist-test/remove.ini");
  await first.core.fs.mkdir(rootA, "/boot/__root-empty-test");
  await first.core.fs.rmdir(rootA, "/boot/__root-empty-test");
  const rename = await first.core.fs.rename(
    rootA, "/boot/__root-persist-test", "/modules/__root-persist-test"
  );
  assert.ok(rename.moved >= 4);
  assert.equal(await first.core.fs.fsync(rootA, "/modules/__root-persist-test/settings.ini").then(x => x.adapter), "memory");
  const overlays = await storage.list("systemfs/overrides/");
  assert.ok(overlays.length >= 10);
  assert.ok(overlays.some(row => row.value?.path === "/boot/__root-persist-test" && row.value.kind === "deleted"));
  assert.ok(overlays.some(row => row.value?.path === "/modules/__root-persist-test/settings.ini" && row.value.kind === "file"));
  assert.ok(overlays.some(row => row.value?.path === "/boot/__root-empty-test" && row.value.kind === "deleted"));

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const rootB = second.kernel.createSession({ appId: installed.id, uid: "local" });
  assert.equal(second.kernel.hasGrant(rootB, "files.system.write"), true,
    "Root-profile write grant must recover for the same UID");
  assert.equal(new TextDecoder().decode(await second.core.fs.readFile(
    rootB, "/modules/__root-persist-test/settings.ini"
  )), "mode=root\nrevision=4");
  assert.equal(new TextDecoder().decode(await second.core.fs.readFile(
    rootB, "/modules/__root-persist-test/sub/nested.ini"
  )), "nested=preserved");
  assert.equal((await second.core.fs.list(rootB, "/modules/__root-persist-test")).some(x => x.name === "remove.ini"), false);
  assert.equal((await second.core.fs.list(rootB, "/boot")).some(x => x.name === "__root-persist-test"), false,
    "renamed source paths must remain hidden after restart");
  assert.equal((await second.core.fs.list(rootB, "/boot")).some(x => x.name === "__root-empty-test"), false,
    "removed empty directories must remain deleted after restart");
});

test("Root system filesystem recovery quarantines an overlay with modified content or HMAC", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const installed = await installForUid(env, await createDemoBap(env.systemServices, {
    id: "priv.files.integrity", name: "Root Overlay Integrity",
    requested: ["files.system.read", "files.system.write"]
  }), true, { mode: "root", distribution: "user", privilegeLevel: "root", ownerUid: "local", privilegeConfirmed: true });
  const root = env.kernel.createSession({ appId: installed.id, uid: "local" });
  try { await env.core.fs.mkdir(root, "/boot"); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  await env.core.fs.writeFile(root, "/boot/__root-integrity-test.txt", "trusted-content");
  const rows = await storage.list("systemfs/overrides/");
  const target = rows.find(row => row.value?.path === "/boot/__root-integrity-test.txt");
  assert.ok(target, "system write must create a durable overlay record");
  const corrupted = { ...target.value, content: new TextEncoder().encode("tampered-content") };
  await storage.commit([{ type: "put", key: target.key, value: corrupted }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const recoveredRoot = recovered.kernel.createSession({ appId: installed.id, uid: "local" });
  await assert.rejects(recovered.core.fs.readFile(recoveredRoot, "/boot/__root-integrity-test.txt"),
    error => error.code === "ENOENT");
  const quarantine = await storage.list("security/quarantine/system-files/");
  assert.ok(quarantine.some(row => row.value?.sourceKey === target.key &&
    row.value?.path === "/boot/__root-integrity-test.txt"));
  assert.equal((await storage.list("systemfs/overrides/")).some(row => row.key === target.key), false);
});

test("user home documents stay in durable storage and load only when the requested file is read", async () => {
  const { MemoryDurableStateStore } = await import("../modules/durable-state-store.js");
  class BlobReadTrackingStore extends MemoryDurableStateStore {
    blobReads = [];
    async get(key) {
      if (typeof key === "string" && key.startsWith("fs/home/alice/blobs/")) this.blobReads.push(key);
      return super.get(key);
    }
  }
  const storage = new BlobReadTrackingStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await installForUid(first, await createDemoBap(first.systemServices, {
    id: "filesystem.home-lazy", name: "Home Lazy", requested: ["files.home.read", "files.home.write"]
  }), true);
  await first.systemServices.setAppPermission("filesystem.home-lazy", "files.home.read", true,
    { path: "home", mode: "read" }, "alice");
  await first.systemServices.setAppPermission("filesystem.home-lazy", "files.home.write", true,
    { path: "home", mode: "write" }, "alice");
  const session = first.kernel.createSession({ appId: "filesystem.home-lazy", uid: "alice" });
  const document = new Uint8Array(512 * 1024);
  document.fill(0x5a);
  await first.core.fs.writeFile(session, "home/Documents/manual.bin", document);
  assert.ok((await storage.listKeys("fs/home/alice/blobs/")).length > 0);

  storage.blobReads.length = 0;
  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  assert.deepEqual(storage.blobReads, [], "boot must not load user document blobs into Kernel memory");
  const recoveredSession = recovered.kernel.createSession({ appId: "filesystem.home-lazy", uid: "alice" });
  const restored = await recovered.core.fs.readFile(recoveredSession, "home/Documents/manual.bin");
  assert.equal(restored.byteLength, document.byteLength);
  assert.equal(restored[0], 0x5a);
  assert.equal(storage.blobReads.length, 1, "only the requested document blob is loaded and verified");
});


test("conditional filesystem commits atomically reject stale document snapshots", async () => {
  const { createHash } = await import("node:crypto");
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const installed = await installForUid(env, await createDemoBap(env.systemServices, {
    id: "filesystem.document-cas", name: "Filesystem Document CAS"
  }), true);
  const session = env.kernel.createSession({ appId: installed.id, uid: "alice" });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const digest = value => createHash("sha256").update(value).digest("hex");
  const writeConditional = async (path, expectedHash, expectedVersionId, value) => {
    const bytes = encoder.encode(value);
    const transfer = await env.core.fs.beginWrite(session, path, bytes.byteLength, expectedHash, expectedVersionId);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const end = Math.min(bytes.byteLength, offset + transfer.chunkBytes);
      const result = await env.core.fs.writeChunk(session, transfer.handle, offset, bytes.slice(offset, end));
      assert.equal(result.nextOffset, end);
      offset = end;
    }
    return env.core.fs.commitWrite(session, transfer.handle);
  };

  await env.core.fs.writeFile(session, "document.txt", "baseline");
  const baseline = await env.core.fs.readFile(session, "document.txt");
  const baselineStat = await env.core.fs.stat(session, "document.txt");
  assert.match(baselineStat.versionId, /^v1:[a-f0-9]{64}$/);
  const saved = await writeConditional("document.txt", digest(baseline), baselineStat.versionId, "committed");
  assert.equal(saved.bytesWritten, 9);
  assert.equal(decoder.decode(await env.core.fs.readFile(session, "document.txt")), "committed");

  const snapshot = await env.core.fs.readFile(session, "document.txt");
  const snapshotStat = await env.core.fs.stat(session, "document.txt");
  const transfer = await env.core.fs.beginWrite(session, "document.txt", 6, digest(snapshot), snapshotStat.versionId);
  await env.core.fs.writeChunk(session, transfer.handle, 0, encoder.encode("losing"));
  await env.core.fs.writeFile(session, "document.txt", "external");
  await assert.rejects(env.core.fs.commitWrite(session, transfer.handle), error => error.code === "ESTALE");
  assert.equal(decoder.decode(await env.core.fs.readFile(session, "document.txt")), "external",
    "a concurrent write wins and a stale document commit cannot overwrite it");
  await env.core.fs.abortWrite(session, transfer.handle);

  const external = await env.core.fs.readFile(session, "document.txt");
  const externalStat = await env.core.fs.stat(session, "document.txt");
  const identicalTransfer = await env.core.fs.beginWrite(session, "document.txt", external.byteLength,
    digest(external), externalStat.versionId);
  await env.core.fs.writeChunk(session, identicalTransfer.handle, 0, external);
  await env.core.fs.writeFile(session, "document.txt", "external");
  await assert.rejects(env.core.fs.commitWrite(session, identicalTransfer.handle), error => error.code === "ESTALE");
  await env.core.fs.abortWrite(session, identicalTransfer.handle);
  await assert.rejects(writeConditional("document.txt", "0".repeat(64), externalStat.versionId, "bad"), error => error.code === "ESTALE");
  assert.equal(decoder.decode(await env.core.fs.readFile(session, "document.txt")), "external");
});
