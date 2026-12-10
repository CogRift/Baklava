import test from "node:test";
import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createAudioProviderSession } from "./helpers/audio-provider.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { encodeRtosEnvelope } from "../modules/rtos-wire-format.js";
import { installSignedSystemPackage, startSignedSystemProcess } from "./helpers/system-packages.js";

async function installDemo(env, options = {}) {
  const file = await createDemoBap(env.systemServices, options);
  return env.core.installer.install(file, true);
}

test("package relocation changes User/System distribution without creating a privilege namespace", async () => {
  const env = createPrototypeEnvironment({ durableStateStore: new MemoryDurableStateStore() });
  const app = await installDemo(env, {
    id: "move.demo", name: "Move Demo", requested: ["audio.out.speaker"]
  });
  assert.equal(app.distribution, "user");
  assert.equal(app.ownerUid, "local");
  assert.equal(app.privilegeLevel, "normal");
  const sourceSession = env.kernel.createSession({
    appId: app.id, uid: "local", packageDistribution: "user", sandboxMode: "strict"
  });
  await assert.rejects(env.core.installer.move(app.id, "system"), error => error.code === "EACCES");

  const systemPackage = await env.core.installer.move(app.id, "system", true, "local", "system", "user");
  assert.equal(systemPackage.distribution, "system");
  assert.equal(systemPackage.ownerUid, "system");
  assert.equal(systemPackage.privilegeLevel, "normal");
  assert.equal(systemPackage.installMode, "quarantine");
  assert.throws(() => env.core.policy.check(sourceSession, "audio.out.speaker"), error => error.code === "ESTALE");
  const systemSession = env.kernel.createSession({
    appId: app.id, uid: "local", packageDistribution: "system"
  });
  assert.equal(systemSession.packageDistribution, "system");
  assert.equal(systemSession.isPrivApp, false,
    "global package distribution is not an authorization or privilege signal");
  assert.equal(systemSession.installMode, "quarantine");
  assert.equal(env.core.policy.check(systemSession, "audio.out.speaker"), false,
    "source grants do not follow the relocated package");
  assert.match(await env.modules.apps.readEntry(app.id, app.entry, "local", "system"), /Hello from a \.bap application/);
  assert.match(await env.systemServices.readInstalledAsset(app.id, "assets/icon.svg", "local", "system"), /<svg/);

  const userPackage = await env.core.installer.move(app.id, "user", true, "local", "local", "system");
  assert.equal(userPackage.distribution, "user");
  assert.equal(userPackage.ownerUid, "local");
  assert.equal(env.core.installer.listPackages("local").find(item => item.id === app.id && item.distribution === "user").distribution, "user");
});

test("relocating Elevated, Root and System packages reduces profiles and re-evaluates grants", async () => {
  const env = createPrototypeEnvironment({ durableStateStore: new MemoryDurableStateStore() });
  const cases = [
    { mode: "elevated", privilegeLevel: "privileged" },
    { mode: "root", privilegeLevel: "root" },
    { mode: "system", privilegeLevel: "root" }
  ];
  for (const profile of cases) {
    const appId = "move.profile." + profile.mode;
    const file = await createDemoBap(env.systemServices, {
      id: appId, name: "Move profile " + profile.mode,
      requested: ["audio.out.speaker"]
    });
    const installed = await env.core.installer.install(file, true, {
      mode: profile.mode, distribution: "system", privilegeLevel: profile.privilegeLevel,
      privilegeConfirmed: true
    });
    assert.equal(installed.installMode, profile.mode);
    assert.ok(installed.autoGrantedCapabilities.includes("audio.out.speaker"));
    let sourceSession;
    if (profile.mode === "system") {
      const authorizer = env.kernel.createSession({
        appId, uid: "system", packageDistribution: "system", sandboxMode: "standard", asAuthorizer: true
      });
      sourceSession = env.kernel.createSession({
        appId, uid: "system", packageDistribution: "system", sandboxMode: "off",
        authorizer, rootConfirmed: true
      });
    } else {
      sourceSession = env.kernel.createSession({
        appId, uid: "system", packageDistribution: "system",
        sandboxMode: profile.mode === "root" ? "root" : "standard"
      });
    }
    assert.equal(env.kernel.hasGrant(sourceSession, "audio.out.speaker"), true);

    const moved = await env.core.installer.move(appId, "user", true, "local", "local", "system");
    assert.equal(moved.distribution, "user");
    assert.equal(moved.ownerUid, "local");
    assert.equal(moved.privilegeLevel, profile.privilegeLevel);
    assert.equal(moved.installMode, "isolation");
    assert.deepEqual(moved.autoGrantedCapabilities, ["input.events"]);
    assert.equal(moved.requested.includes("system-api.root.console"), false);
    assert.equal(moved.requested.includes("system-api.execution.unsandboxed"), false);
    assert.throws(() => env.kernel.hasGrant(sourceSession, "audio.out.speaker"), error => error.code === "ESTALE");

    const nextSession = env.kernel.createSession({ appId, uid: "local", packageDistribution: "user" });
    assert.equal(nextSession.installMode, "isolation");
    assert.equal(env.kernel.hasGrant(nextSession, "audio.out.speaker"), false);
    assert.equal(env.kernel.hasGrant(nextSession, "input.events"), true);
    const meta = await env.durableStore.get("packages-v2/users/local/apps/" + appId + "/meta");
    assert.equal(meta.installMode, "isolation");
    assert.deepEqual(meta.autoGrantedCapabilities, ["input.events"]);
  }
});

test("session is not a package distribution and is rejected by the installer", async () => {
  const env = createPrototypeEnvironment({ durableStateStore: new MemoryDurableStateStore() });
  const file = await createDemoBap(env.systemServices, {
    id: "move.session", name: "No Session Distribution", requested: []
  });
  await assert.rejects(env.core.installer.install(file, true, {
    mode: "isolation", target: "session"
  }), error => error.code === "EINVAL");
  assert.equal(env.core.installer.listPackages().some(item => item.id === "move.session"), false);
});

test("moving a signed base-image package invalidates the old system process and cannot grant user bootstrap rights", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ durableStateStore: storage });
  await env.ready;
  const appId = "com.system.process-monitor";
  const installed = await installSignedSystemPackage(env, appId);
  const serviceSession = env.systemServices.processStart({
    appId, uid: "system", sandboxMode: "strict", processName: "Resource Monitor", processKind: "system-service"
  });
  assert.equal(env.systemServices.grantCritical(serviceSession, "system.processes"), true);

  const moved = await env.core.installer.move(appId, "user", true, "local", "local", "system");
  assert.equal(moved.baseImage, true);
  assert.equal(moved.systemPackage, true);
  assert.equal(moved.distribution, "user");
  assert.equal(moved.ownerUid, "local");
  await assert.rejects(env.systemServices.processList(serviceSession), error => error.code === "ESTALE");
  const userSession = env.systemServices.processStart({
    appId, uid: "local", packageDistribution: "user", sandboxMode: "strict", processName: "Untrusted Resource Monitor"
  });
  assert.throws(() => env.systemServices.grantCritical(userSession, "system.processes"), error => error.code === "EACCES");
  const restored = createPrototypeEnvironment({ durableStateStore: storage });
  await restored.ready;
  const record = restored.core.installer.listPackages("local").find(item => item.id === appId);
  assert.equal(record.distribution, "user");
  assert.equal(record.ownerUid, "local");
  await assert.rejects(Promise.resolve().then(() => restored.systemServices.processStart({
    appId, uid: "system", sandboxMode: "strict", processName: "Missing System Package"
  })), error => error.code === "ENOENT");
  assert.equal(installed.baseImage, true);
});

test("permissions manager grants only requested permissions and revocation blocks the route", async () => {
  const env = createPrototypeEnvironment();
  const app = await installDemo(env, {
    id: "permission.demo",
    name: "Permission Demo",
    requested: ["audio.out.speaker"]
  });
  const session = env.kernel.createSession({
    appId: app.id,
    uid: "local",
    sandboxMode: "standard"
  });

  await assert.rejects(
    env.systemServices.setAppPermission(app.id, "fs.io.transform", true, {}, "local"),
    error => error.code === "EACCES"
  );

  const granted = await env.systemServices.setAppPermission(
    app.id, "audio.out.speaker", true, { path: "audio.out.speaker" }, "local"
  );
  assert.equal(granted.enabled, true);
  assert.equal(env.core.policy.check(session, "audio.out.speaker"), true);

  const providerSession = await createAudioProviderSession(env);
  await env.core.router.attach(providerSession, "audio.out.speaker", {
    stateless: true,
    process: async frame => ({ frames: frame.samples.length })
  });
  const processed = await env.core.router.process(session, "audio.out.speaker", {
    samples: new Float32Array(64),
    sampleRate: 48000
  });
  assert.equal(processed.frames, 64);

  const snapshot = env.systemServices.permissionsSnapshot("local");
  assert.ok(snapshot.grants.some(grant =>
    grant.appId === app.id && grant.capability === "audio.out.speaker"
  ));
  assert.ok(snapshot.activity.some(event =>
    event.appId === app.id && event.type === "permission.use" &&
    event.detail.capability === "audio.out.speaker"
  ));

  await env.systemServices.setAppPermission(
    app.id, "audio.out.speaker", false, {}, "local"
  );
  assert.equal(env.core.policy.check(session, "audio.out.speaker"), false);
  await assert.rejects(
    env.core.router.process(session, "audio.out.speaker", {
      samples: new Float32Array(64),
      sampleRate: 48000
    }),
    error => error.code === "EACCES"
  );
});

test("security profile changes recompute automatic grants, invalidate sessions and persist the selected mode", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ durableStateStore: durableStore });
  const packageFile = await createDemoBap(env.systemServices, {
    id: "security.profile.demo",
    name: "Security Profile Demo",
    requested: ["audio.out.speaker"]
  });
  const app = await env.core.installer.install(packageFile, true, {
    mode: "quarantine", distribution: "user"
  });
  assert.equal(app.installMode, "quarantine");

  const quarantinedSession = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(quarantinedSession.installMode, "quarantine");
  assert.equal(quarantinedSession.sandboxMode, "strict");
  assert.equal(env.core.policy.check(quarantinedSession, "audio.out.speaker"), false);

  await assert.rejects(
    env.systemServices.setAppSecurityMode(app.id, "elevated", "normal", true),
    error => error.code === "EACCES",
    "Elevated mode must require at least the Privileged package level"
  );
  await assert.rejects(
    env.systemServices.setAppSecurityMode(app.id, "elevated", "privileged", false),
    error => error.code === "EACCES",
    "Elevated mode must require explicit confirmation even through the trusted service facade"
  );
  const elevated = await env.systemServices.setAppSecurityMode(app.id, "elevated", "privileged", true);
  assert.equal(elevated.changed, true);
  assert.equal(elevated.previousInstallMode, "quarantine");
  assert.equal(elevated.installMode, "elevated");
  assert.deepEqual(elevated.autoGrantedCapabilities, ["audio.out.speaker", "input.events"]);
  assert.throws(() => env.core.policy.check(quarantinedSession, "audio.out.speaker"),
    error => error.code === "ESTALE", "profile changes must terminate processes created under the old sandbox");

  const elevatedSession = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(elevatedSession.installMode, "elevated");
  assert.equal(elevatedSession.sandboxMode, "standard");
  assert.equal(env.core.policy.check(elevatedSession, "audio.out.speaker"), true);
  assert.equal(env.kernel.hasGrant(elevatedSession, "input.events"), true);
  const meta = await durableStore.get("packages-v2/users/local/apps/" + app.id + "/meta");
  assert.equal(meta.installMode, "elevated");
  assert.equal(meta.requestedCapabilities.includes("audio.out.speaker"), true);
  assert.equal(typeof meta.seal, "string");

  const isolation = await env.systemServices.setAppSecurityMode(app.id, "isolation", "privileged", false);
  assert.equal(isolation.installMode, "isolation");
  assert.deepEqual(isolation.autoGrantedCapabilities, ["input.events"]);
  assert.throws(() => env.core.policy.check(elevatedSession, "audio.out.speaker"),
    error => error.code === "ESTALE");
  const isolatedSession = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(isolatedSession.installMode, "isolation");
  assert.equal(isolatedSession.sandboxMode, "standard");
  assert.equal(env.core.policy.check(isolatedSession, "audio.out.speaker"), false,
    "downgrading from an auto-granting profile revokes that profile's automatic grant");

  const restored = createPrototypeEnvironment({ durableStateStore: durableStore });
  await restored.ready;
  assert.equal(restored.core.installer.listPackages().find(item => item.id === app.id)?.installMode, "isolation",
    "security profile survives Kernel reconstruction");
});

test("Root is independent of distribution; System execution requires shared System distribution", async () => {
  const env = createPrototypeEnvironment();
  const rootFile = await createDemoBap(env.systemServices, {
    id: "security.root.user.demo", name: "User Root Demo", requested: ["audio.out.speaker"]
  });
  const rootApp = await env.core.installer.install(rootFile, true, {
    mode: "root", distribution: "user", ownerUid: "local",
    privilegeLevel: "root", privilegeConfirmed: true
  });
  assert.equal(rootApp.distribution, "user");
  assert.equal(rootApp.privilegeLevel, "root");
  const rootSession = env.kernel.createSession({ appId: rootApp.id, uid: "local", packageDistribution: "user" });
  assert.equal(rootSession.installMode, "root");
  assert.equal(rootSession.sandboxMode, "root");
  assert.equal(env.core.policy.check(rootSession, "system-api.root.console"), true);

  const systemFile = await createDemoBap(env.systemServices, {
    id: "security.system.profile.demo", name: "System Profile Demo", requested: ["audio.out.speaker"]
  });
  const systemApp = await env.core.installer.install(systemFile, true, {
    mode: "system", distribution: "system", privilegeLevel: "root", privilegeConfirmed: true
  });
  const authorizer = env.kernel.createSession({
    appId: systemApp.id, uid: "system", packageDistribution: "system",
    sandboxMode: "standard", asAuthorizer: true
  });
  assert.equal(env.core.policy.check(authorizer, "system-api.root.console"), true);
  assert.equal(env.core.policy.check(authorizer, "system-api.execution.unsandboxed"), true);
  const unsandboxed = env.kernel.createSession({
    appId: systemApp.id, uid: "system", packageDistribution: "system",
    sandboxMode: "off", authorizer, rootConfirmed: true
  });
  assert.equal(unsandboxed.sandboxMode, "off");
  assert.throws(() => env.kernel.createSession({
    appId: systemApp.id, uid: "system", packageDistribution: "system", sandboxMode: "off"
  }), error => error.code === "EACCES");
});

test("permissions Router management actions are limited to the trusted system Permissions app", async () => {
  const env = createPrototypeEnvironment();
  const managedFile = await createDemoBap(env.systemServices, {
    id: "managed.demo", name: "Managed Demo", requested: ["audio.out.speaker"]
  });
  await env.core.installer.install(managedFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "local",
    privilegeLevel: "privileged", privilegeConfirmed: true
  });

  const managerSession = await startSignedSystemProcess(env, "com.system.permissions", {
    processName: "Permissions Manager"
  });
  const dispose = await startPermissionsService({
    core: env.core,
    session: managerSession,
    systemServices: env.systemServices
  });

  try {
    const snapshot = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "snapshot"
    });
    const managedApp = snapshot.apps.find(app => app.id === "managed.demo");
    assert.ok(managedApp);
    assert.equal(managedApp.ownerUid, "local");
    await assert.rejects(
      env.core.kernel.router.process(managerSession, "system.permissions", {
        action: "set", appId: managedApp.id, uid: "system",
        capability: "audio.out.speaker", enabled: true,
        scope: { path: "audio.out.speaker" }
      }),
      error => error.code === "EACCES",
      "the manager cannot redirect a local application's grant to the system UID"
    );

    const managedSession = env.kernel.createSession({
      appId: managedApp.id, uid: "local", sandboxMode: "standard"
    });
    await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "set", appId: managedApp.id, uid: managedApp.ownerUid,
      capability: "audio.out.speaker", enabled: true,
      scope: { path: "audio.out.speaker" }
    });
    assert.equal(env.core.policy.check(managedSession, "audio.out.speaker"), true);

    const changedProfile = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "security-mode", appId: managedApp.id, installMode: "elevated", privilegeConfirmed: true
    });
    assert.equal(changedProfile.installMode, "elevated");
    assert.equal(env.core.installer.listPackages().find(item => item.id === managedApp.id)?.installMode, "elevated");

    const attackerFile = await createDemoBap(env.systemServices, {
      id: "attacker.demo", name: "Attacker", requested: []
    });
    await env.core.installer.install(attackerFile, true, { mode: "isolation", distribution: "user" });
    const attacker = env.kernel.createSession({
      appId: "attacker.demo", uid: "local", packageDistribution: "user", sandboxMode: "standard"
    });
    await assert.rejects(
      env.core.kernel.router.process(attacker, "system.permissions", { action: "snapshot" }),
      error => error.code === "EACCES"
    );
    await assert.rejects(
      env.core.kernel.router.process(attacker, "system.permissions", {
        action: "security-mode", appId: managedApp.id, installMode: "system", privilegeConfirmed: true
      }),
      error => error.code === "EACCES",
      "an untrusted process cannot change another application's security profile"
    );
  } finally {
    dispose();
  }
});


test("preinstalled signed applications remain removable and manual reinstall clears suppression", async () => {
  const env = createPrototypeEnvironment({ preinstalledAppIds: ["com.system.cache"] });
  const redTeam = await installSignedSystemPackage(env, "com.system.cache");
  const managerSession = await startSignedSystemProcess(env, "com.system.app-manager", {
    processName: "App Manager"
  });
  const dispose = await startAppManagerService({ core: env.core, session: managerSession, systemServices: env.systemServices });
  try {
    assert.equal(await env.core.kernel.router.process(managerSession, "system.app-manager", {
      action: "uninstall", appId: redTeam.id, maintenanceConfirmed: true
    }), true);
    assert.equal(await env.systemServices.isPreinstallSuppressed(redTeam.id), true);
    await installSignedSystemPackage(env, redTeam.id);
    assert.equal(await env.systemServices.isPreinstallSuppressed(redTeam.id), false);
    assert.ok(env.core.installer.listPackages("local").some(item => item.id === redTeam.id && item.distribution === "system"));
  } finally { await dispose(); }
});

test("preinstall suppression survives Kernel reconstruction and manual reinstall clears the tombstone", async () => {
  const durableStateStore = new MemoryDurableStateStore();
  const options = { durableStateStore, preinstalledAppIds: ["com.system.cache"] };
  const first = createPrototypeEnvironment(options);
  const app = await installSignedSystemPackage(first, "com.system.cache");
  await first.core.installer.uninstall(app.id, "system", "system", true);
  assert.equal(await first.systemServices.isPreinstallSuppressed(app.id), true);

  const second = createPrototypeEnvironment(options);
  await second.ready;
  assert.equal(await second.systemServices.isPreinstallSuppressed(app.id), true);
  await installSignedSystemPackage(second, app.id);
  assert.equal(await second.systemServices.isPreinstallSuppressed(app.id), false);
});

test("permission allow/deny and manual toggles do not wait for the global audit journal lock", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ durableStateStore: store });
  const app = await installDemo(env, {
    id: "permission.fast-decision",
    name: "Fast Permission Decision",
    requested: ["audio.out.speaker"]
  });
  const appSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard"
  });
  await env.kernel.flushAuditJournal();
  const auditLease = await store.acquireLease("security/audit/lock", { ttlMs: 30000 });
  const within = async (promise, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() =>
      reject(new Error(label + " waited behind the unrelated audit lock")), 750))
  ]);

  try {
    const deniedRequest = env.core.policy.request(appSession, "audio.out.speaker", {
      path: "audio.out.speaker"
    });
    assert.equal(deniedRequest.status, "pending");
    const denied = await within(
      env.permissionsUI.decide(deniedRequest.requestId, false),
      "Deny"
    );
    assert.equal(denied.status, "denied");

    const allowedRequest = env.core.policy.request(appSession, "audio.out.speaker", {
      path: "audio.out.speaker"
    });
    assert.equal(allowedRequest.status, "pending");
    const allowed = await within(
      env.permissionsUI.decide(allowedRequest.requestId, true),
      "Allow"
    );
    assert.equal(allowed.status, "granted");
    assert.equal(env.core.policy.check(appSession, "audio.out.speaker", {
      path: "audio.out.speaker"
    }), true);

    const manual = await within(
      env.systemServices.setAppPermission(app.id, "audio.out.speaker", false, {}, "local"),
      "Permission Center revoke"
    );
    assert.equal(manual.enabled, false);
    assert.equal(env.core.policy.check(appSession, "audio.out.speaker"), false);
    const restored = await within(
      env.systemServices.setAppPermission(app.id, "audio.out.speaker", true, {
        path: "audio.out.speaker"
      }, "local"),
      "Permission Center grant"
    );
    assert.equal(restored.enabled, true);
  } finally {
    await auditLease.release();
    await env.kernel.flushAuditJournal();
  }
});


test("Permission Center snapshot stays inside the RTOS IPC budget with a full audit journal", async () => {
  const env = createPrototypeEnvironment();
  await env.ready;
  const app = await installDemo(env, {
    id: "permission.audit-budget",
    name: "Permission Audit Budget",
    requested: ["audio.out.speaker"]
  });
  const appSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard"
  });

  // Simulate a busy machine: 500 audit records, each with a large operation
  // field and unrelated detail that the Permission Center does not display.
  for (let index = 0; index < 500; index += 1) {
    env.systemServices.auditPermissionUse(
      appSession,
      "audio.out.speaker",
      "event-" + index + "-" + "x".repeat(180)
    );
  }

  const managerSession = env.kernel.createSession({
    appId: "com.system.permissions", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(managerSession, "system.permissions");
  const dispose = await startPermissionsService({
    core: env.core,
    session: managerSession,
    systemServices: env.systemServices
  });

  try {
    const snapshot = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "snapshot"
    });
    const encoded = encodeRtosEnvelope(snapshot);
    const byteLength = new TextEncoder().encode(encoded).byteLength;

    assert.ok(byteLength <= 32 * 1024,
      `Permission Center snapshot exceeds 32 KiB RTOS budget: ${byteLength} bytes`);
    assert.equal(snapshot.activity.length, 32);
    const latestAppEvent = snapshot.activity.find(event =>
      event.appId === app.id && event.detail.operation?.startsWith("event-499-")
    );
    assert.ok(latestAppEvent, "the recent snapshot should retain the latest application audit event");
    assert.deepEqual(Object.keys(latestAppEvent).sort(), [
      "appId", "detail", "timestamp", "type"
    ]);
    assert.deepEqual(Object.keys(latestAppEvent.detail).sort(), [
      "capability", "operation"
    ]);
  } finally {
    await dispose();
    await env.kernel.flushAuditJournal();
  }
});


test("App Manager package inventory stays below the RTOS budget with many quarantine snapshots", async t => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: Worker
  });
  t.after(() => env.rtosRuntime?.dispose());
  await env.ready;

  for (let index = 0; index < 12; index += 1) {
    await installDemo(env, {
      id: "inventory.quarantine." + String(index).padStart(2, "0"),
      name: "Quarantine inventory " + index,
      requested: ["audio.out.speaker"]
    });
  }

  const fullPackages = env.core.installer.listPackages("local");
  // The trusted system fixtures are loaded through their own signed-package
  // lifecycle and are merged by App Manager beside the 12 User records.
  const expectedInventoryCount = fullPackages.length + 2;
  assert.ok(fullPackages.filter(record => record.quarantineProfile?.systemModuleCopies?.length).length >= 12,
    "full private quarantine snapshots should remain stored in Kernel records");

  const managerSession = await startSignedSystemProcess(env, "com.system.app-manager", { processName: "App Manager" });
  const installerSession = await startSignedSystemProcess(env, "com.system.installer", { processName: "Installer" });
  const dispose = await startAppManagerService({
    core: env.core,
    session: managerSession,
    systemServices: env.systemServices
  });

  try {
    const inventory = [];
    let offset = 0;
    let pageCount = 0;
    do {
      const page = await env.core.kernel.router.process(installerSession, "system.app-manager", {
        action: "list", offset, limit: 12
      });
      const byteLength = new TextEncoder().encode(encodeRtosEnvelope(page)).byteLength;
      assert.ok(byteLength < 32 * 1024,
        "each compact app-manager inventory page must fit RTOS IPC; got " + byteLength + " bytes");
      assert.equal(page.offset, offset);
      assert.ok(page.items.length <= 12);
      assert.equal(page.total, expectedInventoryCount);
      assert.ok(page.items.every(record => !Object.hasOwn(record, "quarantineProfile")));
      assert.ok(page.items.every(record => typeof record.id === "string" &&
        typeof record.name === "string" && typeof record.distribution === "string"));
      inventory.push(...page.items);
      offset = page.nextOffset;
      pageCount += 1;
    } while (offset < expectedInventoryCount);
    assert.ok(pageCount >= 2, "large package inventories must use multiple bounded RTOS responses");
    assert.equal(inventory.length, expectedInventoryCount);
  } finally {
    await dispose();
  }
});

test("System Installer transfers native .bap Blob through the trusted Router graph without RTOS serialization", async t => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: Worker
  });
  t.after(() => env.rtosRuntime?.dispose());
  await env.ready;

  const installerSession = await startSignedSystemProcess(env, "com.system.installer", { processName: "Installer" });
  const managerSession = await startSignedSystemProcess(env, "com.system.app-manager", { processName: "App Manager" });
  const dispose = await startAppManagerService({
    core: env.core,
    session: managerSession,
    systemServices: env.systemServices
  });

  try {
    // Ordinary metadata operations continue to cross the Worker/WASM route.
    const inventory = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "list", offset: 0, limit: 12
    });
    assert.ok(Array.isArray(inventory.items));
    assert.ok(env.router.rtosStatus(env.systemSession).threads.some(thread =>
      thread.routePath === "system.app-manager"
    ));

    // The package remains a native Blob in the supervisor; the compiled Router
    // graph still dispatches it to the trusted App Manager provider.
    const file = await createDemoBap(env.systemServices, {
      id: "rtos.package-upload",
      name: "RTOS Package Upload",
      requested: ["audio.out.speaker"]
    });
    assert.equal(Object.prototype.toString.call(file), "[object Blob]");
    const preview = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "preview",
      file
    });
    assert.equal(preview.id, "rtos.package-upload");
    assert.equal(preview.signaturePresent, true);
    assert.equal(preview.trust, "unverified-preview");

    const installed = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "install", file, confirmed: true, mode: "quarantine", distribution: "user"
    });
    assert.equal(installed.id, "rtos.package-upload");
    assert.equal(installed.distribution, "user");
    assert.equal(Object.hasOwn(installed, "quarantineProfile"), false,
      "install must return the compact metadata DTO, not the private Kernel registry record");

    const moved = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "move", appId: "rtos.package-upload", targetDistribution: "system", confirmed: true
    });
    assert.equal(moved.distribution, "system");
    assert.equal(Object.hasOwn(moved, "quarantineProfile"), false,
      "move must also return only compact metadata");
  } finally {
    await dispose();
  }
});


test("Installer move works through the live App Manager Router service", async () => {
  const env = createPrototypeEnvironment({ durableStateStore: new MemoryDurableStateStore() });
  const app = await installDemo(env, { id: "route.move.demo", name: "Route Move Demo", requested: [] });
  const managerSession = await startSignedSystemProcess(env, "com.system.app-manager", { processName: "App Manager" });
  const dispose = await startAppManagerService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });
  const installerSession = await startSignedSystemProcess(env, "com.system.installer", { processName: "Installer" });
  try {
    const moved = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "move", appId: app.id, targetDistribution: "system", confirmed: true
    });
    assert.equal(moved.id, app.id);
    assert.equal(moved.distribution, "system");
    const inventory = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "list", offset: 0, limit: 48
    });
    assert.equal(inventory.items.find(item => item.id === app.id)?.distribution, "system");
  } finally {
    await dispose();
  }
});


test("legacy PRIV APP install target selects a confirmed Privileged profile through App Manager Router", async t => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  t.after(() => env.rtosRuntime?.dispose());
  await env.ready;

  const managerSession = await startSignedSystemProcess(env, "com.system.app-manager", { processName: "App Manager" });
  const installerSession = await startSignedSystemProcess(env, "com.system.installer", { processName: "Installer" });
  const dispose = await startAppManagerService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });

  try {
    const file = await createDemoBap(env.systemServices, {
      id: "route.priv-app.install",
      name: "PRIV APP compatibility install",
      requested: ["files.system.read", "system.app-inventory.read"]
    });
    const installed = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "install", file, confirmed: true, mode: "isolation",
      target: "priv-app", privilegeConfirmed: true
    });

    assert.equal(installed.distribution, "user",
      "the compatibility target must not silently move a package into the shared System distribution");
    assert.equal(installed.privilegeLevel, "privileged");
    assert.deepEqual([...installed.requested].sort(), ["files.system.read", "input.events", "system.app-inventory.read"].sort());

    const appSession = env.systemServices.processStart({
      appId: installed.id, uid: "local", packageDistribution: "user",
      sandboxMode: "standard", processName: "Privileged test app"
    });
    assert.equal(appSession.isPrivApp, true);
    const pending = env.kernel.requestGrant(appSession, "files.system.read");
    assert.equal(pending.status, "pending",
      "a privileged-only manifest capability should enter the normal permission prompt flow");
    await env.permissionsUI.decide(pending.requestId, true);
    assert.equal(env.kernel.hasGrant(appSession, "files.system.read"), true);

    // Exercise the current Installer UI contract: distribution and privilege are
    // explicit fields; no legacy /priv-app target is sent by modern callers.
    const explicitFile = await createDemoBap(env.systemServices, {
      id: "route.priv-app.explicit", name: "Explicit Privileged profile install",
      requested: ["system-api.dynarouter.edit"]
    });
    const explicit = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "install", file: explicitFile, confirmed: true, mode: "isolation",
      privilegeLevel: "privileged", privilegeConfirmed: true
    });
    assert.equal(explicit.distribution, "user");
    assert.equal(explicit.privilegeLevel, "privileged");
    assert.deepEqual([...explicit.requested].sort(), ["input.events", "system-api.dynarouter.edit"].sort());

    const normalFile = await createDemoBap(env.systemServices, {
      id: "route.normal.install", name: "Normal compatibility install",
      requested: ["files.system.read", "system.app-inventory.read"]
    });
    const normal = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "install", file: normalFile, confirmed: true, mode: "isolation", target: "apps"
    });
    assert.equal(normal.privilegeLevel, "normal");
    assert.deepEqual([...normal.requested].sort(), ["input.events", "system.app-inventory.read"].sort(),
      "Normal installation keeps the ordinary app-inventory permission but suppresses system filesystem access");
    const normalSession = env.systemServices.processStart({
      appId: normal.id, uid: "local", packageDistribution: "user",
      sandboxMode: "standard", processName: "Normal test app"
    });
    const normalInventoryRequest = env.kernel.requestGrant(normalSession, "system.app-inventory.read");
    assert.equal(normalInventoryRequest.status, "pending",
      "a Normal app must be able to request application inventory without privilege elevation");
    await env.permissionsUI.decide(normalInventoryRequest.requestId, false);

    const promoted = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "security-profile", appId: normal.id, distribution: "user",
      installMode: "isolation", privilegeLevel: "privileged", privilegeConfirmed: true
    });
    assert.equal(promoted.privilegeLevel, "privileged",
      "Installer must be able to change an existing User package's privilege profile without reinstalling its data");
    assert.ok(promoted.requested.includes("system.app-inventory.read"),
      "the existing signed manifest's privileged capability must become eligible after profile elevation");
    const promotedSession = env.systemServices.processStart({
      appId: normal.id, uid: "local", packageDistribution: "user",
      sandboxMode: "standard", processName: "Promoted app"
    });
    const inventoryRequest = env.kernel.requestGrant(promotedSession, "system.app-inventory.read");
    assert.equal(inventoryRequest.status, "pending",
      "the ordinary inventory permission remains requestable after a separate profile change");
    await env.permissionsUI.decide(inventoryRequest.requestId, true);
    assert.equal(env.kernel.hasGrant(promotedSession, "system.app-inventory.read"), true);

    const noConsentFile = await createDemoBap(env.systemServices, {
      id: "route.priv-app.no-consent", name: "PRIV APP without confirmation", requested: []
    });
    await assert.rejects(env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "install", file: noConsentFile, confirmed: true, mode: "isolation", target: "priv-app"
    }), error => error.code === "EACCES" && /acknowledging the privilege warning/.test(error.message));
  } finally {
    await dispose();
  }
});
