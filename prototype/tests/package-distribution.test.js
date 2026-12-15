import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { installSignedSystemPackage } from "./helpers/system-packages.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";

async function installUserPackage(env, id, ownerUid, privilegeLevel = "normal") {
  const file = await createDemoBap(env.systemServices, {
    id,
    name: "Scoped " + id,
    requested: []
  });
  return env.core.installer.install(file, true, {
    mode: "isolation",
    distribution: "user",
    ownerUid,
    privilegeLevel
  });
}

test("same appId may coexist in Alice, Bob and the global system distribution", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  const appId = "com.system.app-manager";
  await installSignedSystemPackage(env, appId);

  const alicePackage = await installUserPackage(env, appId, "alice");
  const bobPackage = await installUserPackage(env, appId, "bob");
  assert.equal(alicePackage.distribution, "user");
  assert.equal(bobPackage.distribution, "user");
  assert.equal(alicePackage.ownerUid, "alice");
  assert.equal(bobPackage.ownerUid, "bob");

  const aliceList = env.core.installer.listPackages("alice").filter(item => item.id === appId);
  const bobList = env.core.installer.listPackages("bob").filter(item => item.id === appId);
  assert.deepEqual(aliceList.map(item => [item.distribution, item.ownerUid]).sort(), [
    ["system", "system"], ["user", "alice"]
  ]);
  assert.deepEqual(bobList.map(item => [item.distribution, item.ownerUid]).sort(), [
    ["system", "system"], ["user", "bob"]
  ]);

  const aliceSession = env.kernel.createSession({ appId, uid: "alice", packageDistribution: "user" });
  const bobSession = env.kernel.createSession({ appId, uid: "bob", packageDistribution: "user" });
  const systemSession = env.kernel.createSession({ appId, uid: "alice", packageDistribution: "system" });
  assert.equal(aliceSession.packageOwnerUid, "alice");
  assert.equal(bobSession.packageOwnerUid, "bob");
  assert.equal(systemSession.packageOwnerUid, "system");
  assert.equal(systemSession.packageDistribution, "system");

  await env.core.fs.writeFile(aliceSession, "state.txt", "alice-only");
  await env.core.fs.writeFile(bobSession, "state.txt", "bob-only");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(aliceSession, "state.txt")), "alice-only");
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(bobSession, "state.txt")), "bob-only");

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await recovered.ready;
  const restoredAlice = recovered.kernel.createSession({ appId, uid: "alice", packageDistribution: "user" });
  const restoredBob = recovered.kernel.createSession({ appId, uid: "bob", packageDistribution: "user" });
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(restoredAlice, "state.txt")), "alice-only");
  assert.equal(new TextDecoder().decode(await recovered.core.fs.readFile(restoredBob, "state.txt")), "bob-only");
  assert.throws(() => recovered.kernel.createSession({ appId, uid: "charlie", packageDistribution: "user" }),
    error => error.code === "ENOENT");
});

test("distribution moves preserve appId and privilege but never transfer grants or private data", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  const audioFile = await createDemoBap(env.systemServices, {
    id: "identity.privileged-user", name: "Scoped privileged package",
    requested: ["audio.out.speaker"]
  });
  const app = await env.core.installer.install(audioFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "alice", privilegeLevel: "privileged",
    privilegeConfirmed: true
  });
  const before = env.kernel.createSession({ appId: app.id, uid: "alice", packageDistribution: "user" });
  assert.equal(app.distribution, "user");
  assert.equal(app.ownerUid, "alice");
  assert.equal(app.privilegeLevel, "privileged");
  assert.equal(Object.hasOwn(app, "namespace"), false, "the retired namespace must not leak into package identity");
  assert.equal(before.userUid, "alice");
  assert.equal(before.packagePrivilegeLevel, "privileged");
  assert.equal(env.core.installer.listPackages("bob").some(item => item.id === app.id), false);

  await env.systemServices.setAppPermission(app.id, "audio.out.speaker", true,
    { path: "audio.out.speaker" }, "alice", "user");
  assert.equal(env.kernel.hasGrant(before, "audio.out.speaker", { path: "audio.out.speaker" }), true);
  await env.core.fs.writeFile(before, "state.txt", "alice-private-state");
  const oldDataPath = `/users/alice/scoped/user/alice/${app.id}/data/state.txt`;

  const moved = await env.core.installer.move(app.id, "system", true, "alice", "system", "user");
  assert.equal(moved.id, app.id, "appId is immutable across distribution relocation");
  assert.equal(moved.distribution, "system");
  assert.equal(moved.ownerUid, "system");
  assert.equal(moved.privilegeLevel, "privileged");
  assert.equal(moved.installMode, "isolation", "identity relocation revokes elevated install profiles");
  assert.deepEqual(moved.autoGrantedCapabilities, ["input.events"]);
  const movedSession = env.kernel.createSession({ appId: app.id, uid: "bob", packageDistribution: "system" });
  assert.equal(env.kernel.hasGrant(movedSession, "input.events"), true,
    "moving a package creates only the baseline input grant for its new isolated window");
  assert.ok(env.core.installer.listPackages("bob").some(item =>
    item.id === app.id && item.distribution === "system" && item.ownerUid === "system"));
  assert.equal(await store.get("packages-v2/users/alice/apps/" + app.id + "/meta"), null);
  assert.ok(await store.get("packages-v2/system/apps/" + app.id + "/meta"));
  const oldDataRows = await store.list("fs/users/alice/user/alice/" + app.id + "/");
  assert.ok(oldDataRows.length > 0, "source private data remains in its old owner scope and is not copied");

  const systemSession = env.kernel.createSession({
    appId: app.id, uid: "system", userUid: "alice",
    packageDistribution: "system", packageOwnerUid: "system"
  });
  assert.equal(systemSession.packagePrivilegeLevel, "privileged");
  assert.equal(env.kernel.hasGrant(systemSession, "audio.out.speaker", { path: "audio.out.speaker" }), false,
    "the source distribution's user grant must not follow the package");
  await assert.rejects(env.core.fs.readFile(systemSession, "state.txt"), error => error.code === "ENOENT");
  await assert.rejects(env.core.fs.readFile(systemSession, oldDataPath), error => error.code === "ENOENT");
});


test("Root package overlays survive User/System distribution moves", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;

  const packageBlob = await createDemoBap(env.systemServices, {
    id: "identity.root-overlay-move",
    name: "Root overlay move",
    requested: ["files.system.read", "files.system.write"]
  });
  const app = await env.core.installer.install(packageBlob, true, {
    mode: "root", distribution: "user", ownerUid: "alice",
    privilegeLevel: "root", privilegeConfirmed: true
  });
  const rootSession = env.kernel.createSession({
    appId: app.id, uid: "alice", packageDistribution: "user"
  });
  const userRoot = "/users/alice/apps/" + app.id;
  const editedModule = "export const rootMovePreserved = true;";
  const createdModule = "export const rootCreatedDuringMove = true;";
  await env.core.fs.writeFile(rootSession, userRoot + "/code/main.js", editedModule);
  await env.core.fs.writeFile(rootSession, userRoot + "/code/root-created.js", createdModule);
  assert.equal(env.core.installer.listPackages("alice")
    .find(item => item.id === app.id && item.distribution === "user")?.localOverrideCount, 2);

  const moved = await env.core.installer.move(
    app.id, "system", true, "alice", "system", "user"
  );
  assert.equal(moved.id, app.id);
  assert.equal(moved.distribution, "system");
  assert.equal(moved.installMode, "isolation",
    "a distribution move still revokes the previous Root execution profile");
  const inventory = env.core.installer.listPackages("alice")
    .find(item => item.id === app.id && item.distribution === "system");
  assert.equal(inventory?.locallyModified, true);
  assert.equal(inventory?.localOverrideCount, 2);
  assert.equal(await env.systemServices.readInstalledModule(app.id, "code/main.js"), editedModule);
  const auditorBlob = await createDemoBap(env.systemServices, {
    id: "identity.root-overlay-auditor", name: "Root overlay auditor",
    requested: ["files.system.read", "files.system.write"]
  });
  const auditor = await env.core.installer.install(auditorBlob, true, {
    mode: "root", distribution: "system", privilegeLevel: "root", privilegeConfirmed: true
  });
  const auditorSession = env.kernel.createSession({
    appId: auditor.id, uid: "system", packageDistribution: "system"
  });
  assert.equal(new TextDecoder().decode(await env.core.fs.readFile(
    auditorSession, "/system/apps/" + app.id + "/code/root-created.js"
  )), createdModule, "new Root-created files remain visible after the package changes distribution");

  const sourceRows = await store.list("systemfs/overrides/");
  assert.equal(sourceRows.some(row => row.value?.path?.startsWith(userRoot + "/")), false,
    "distribution move removes old-path overlay records in the same transaction");
  assert.equal(sourceRows.some(row =>
    row.value?.path?.startsWith("/system/apps/" + app.id + "/")), true,
  "distribution move rebases and re-seals overlay records under the target canonical path");
});

test("normal user-area installs suppress privileged filesystem requests but retain app inventory permission", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "distribution.normal-with-privileged-requests",
    name: "Normal package with privileged requests",
    requested: ["audio.out.speaker", "files.system.read", "files.system.write", "system.app-inventory.read"]
  });
  const installed = await env.core.installer.install(file, true, {
    mode: "isolation",
    distribution: "user",
    ownerUid: "alice",
    privilegeLevel: "normal"
  });

  assert.equal(installed.distribution, "user");
  assert.equal(installed.ownerUid, "alice");
  assert.equal(installed.privilegeLevel, "normal");
  assert.deepEqual(installed.requested, ["audio.out.speaker", "system.app-inventory.read", "input.events"]);

  const session = env.kernel.createSession({ appId: installed.id, uid: "alice", packageDistribution: "user" });
  assert.throws(() => env.core.policy.request(session, "files.system.read"), error => error.code === "EACCES");
  assert.equal(env.core.policy.request(session, "system.app-inventory.read").status, "pending",
    "the read-only inventory permission is requestable at Normal privilege level");
  const pending = env.systemServices.pendingPermissionRequests().filter(item => item.appId === installed.id);
  assert.deepEqual(pending.map(item => item.capability), ["system.app-inventory.read"]);
  assert.equal(env.systemServices.permissionsSnapshot("alice").apps.find(item => item.id === installed.id)
    .requested.includes("files.system.read"), false);
});

test("Root user-area packages retain privileged requests under the independent Root profile", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "distribution.root-user-files",
    name: "Root user Files",
    requested: ["files.system.read", "files.system.write", "system.app-inventory.read"]
  });
  const installed = await env.core.installer.install(file, true, {
    mode: "root",
    distribution: "user",
    ownerUid: "alice",
    privilegeLevel: "root",
    privilegeConfirmed: true
  });

  assert.equal(installed.distribution, "user");
  assert.equal(installed.privilegeLevel, "root");
  assert.deepEqual(installed.requested.sort(), [
    "files.system.read", "input.events", "system.app-inventory.read"
  ].sort());
  const session = env.kernel.createSession({ appId: installed.id, uid: "alice", packageDistribution: "user" });
  assert.equal(session.installMode, "root");
  assert.equal(session.sandboxMode, "root");
  assert.equal(env.kernel.hasGrant(session, "files.system.read"), true);
  assert.equal(env.kernel.hasGrant(session, "files.system.write"), true);
  assert.equal(env.kernel.hasGrant(session, "system.app-inventory.read"), true);
});


test("Permission Center can activate Root for a user-distributed Root-level package", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "distribution.permissions-root-profile",
    name: "Permissions Root Profile",
    requested: ["files.system.read", "files.system.write"]
  });
  const installed = await env.core.installer.install(file, true, {
    mode: "isolation",
    distribution: "user",
    ownerUid: "local",
    privilegeLevel: "root",
    privilegeConfirmed: true
  });
  await installSignedSystemPackage(env, "com.system.permissions");
  const managerSession = env.kernel.createSession({
    appId: "com.system.permissions", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantCritical(managerSession, "system.permissions");
  const dispose = await startPermissionsService({ core: env.core, session: managerSession, systemServices: env.systemServices });
  try {
    const result = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "security-mode",
      appId: installed.id,
      ownerUid: "local",
      distribution: "user",
      installMode: "root",
      privilegeConfirmed: true
    });
    assert.equal(result.installMode, "root");
    const rootSession = env.kernel.createSession({ appId: installed.id, uid: "local", packageDistribution: "user" });
    assert.equal(rootSession.installMode, "root");
    assert.equal(env.kernel.hasGrant(rootSession, "files.system.write"), true);
  } finally {
    await dispose();
  }
});

test("system packages are shared with every user but user package records are not", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const alice = env.core.installer.listPackages("alice");
  const bob = env.core.installer.listPackages("bob");
  const systemPackageId = "com.system.app-manager";
  await installSignedSystemPackage(env, systemPackageId);
  const aliceAfterInstall = env.core.installer.listPackages("alice");
  const bobAfterInstall = env.core.installer.listPackages("bob");

  assert.ok(aliceAfterInstall.some(item => item.id === systemPackageId && item.distribution === "system"));
  assert.ok(bobAfterInstall.some(item => item.id === systemPackageId && item.distribution === "system"));

  await installUserPackage(env, "visibility.user-only", "alice");
  assert.ok(env.core.installer.listPackages("alice").some(item =>
    item.id === "visibility.user-only" && item.ownerUid === "alice"));
  assert.equal(env.core.installer.listPackages("bob").some(item => item.id === "visibility.user-only"), false);
});
