import test from "node:test";
import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createAudioProviderSession } from "./helpers/audio-provider.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { encodeRtosEnvelope } from "../modules/rtos-wire-format.js";

async function installDemo(env, options = {}) {
  const file = await createDemoBap(env.systemServices, options);
  return env.core.installer.install(file, true);
}

test("app installer moves a package between /apps and /priv-app without changing its code", async () => {
  const env = createPrototypeEnvironment();
  const app = await installDemo(env, {
    id: "move.demo",
    name: "Move Demo",
    requested: ["audio.out.speaker"]
  });

  assert.equal(app.distribution, "apps");
  const oldSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard", isPrivApp: false
  });
  assert.equal(oldSession.isPrivApp, false);
  assert.match(env.modules.apps.readEntry(app.id, app.entry), /Hello from a \.bap application/);
  await assert.rejects(
    env.core.installer.move(app.id, "system"),
    error => error.code === "EACCES"
  );

  const privilegedNamespace = await env.core.installer.move(app.id, "system", true);
  assert.equal(privilegedNamespace.distribution, "system");
  assert.throws(
    () => env.core.policy.check(oldSession, "audio.out.speaker"),
    error => error.code === "ESTALE"
  );
  const privilegedSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard", isPrivApp: true
  });
  assert.equal(privilegedSession.isPrivApp, true);
  assert.equal(privilegedSession.installMode, "quarantine");
  assert.equal(privilegedSession.sandboxMode, "strict",
    "moving a quarantined app into /priv-app must not weaken its isolation mode");
  assert.equal(env.core.policy.check(privilegedSession, "audio.out.speaker"), false);
  assert.throws(() => env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "off", isPrivApp: true
  }), error => error.code === "EACCES");
  assert.match(env.modules.apps.readEntry(app.id, app.entry), /Hello from a \.bap application/);
  assert.match(env.systemServices.readInstalledAsset(app.id, "assets/icon.svg"), /<svg/);

  const ordinaryNamespace = await env.core.installer.move(app.id, "apps", true);
  assert.equal(ordinaryNamespace.distribution, "apps");
  assert.equal(env.core.apps.get(app.id).distribution, "apps");
  assert.ok(env.kernel.audit.some(event => event.type === "app.distribution.move" &&
    event.detail.from === "apps" && event.detail.to === "system"));
});

test("moving elevated, root and system packages into /apps downgrades and revokes installation grants", async () => {
  const env = createPrototypeEnvironment({
    durableStateStore: new MemoryDurableStateStore()
  });

  for (const mode of ["elevated", "root", "system"]) {
    const appId = "move.profile." + mode;
    const file = await createDemoBap(env.systemServices, {
      id: appId,
      name: "Move profile " + mode,
      requested: ["audio.out.speaker"]
    });
    const installed = await env.core.installer.install(file, true, {
      mode,
      distribution: "system",
      privilegeConfirmed: true
    });
    assert.equal(installed.distribution, "system");
    assert.equal(installed.installMode, mode);
    assert.ok(installed.autoGrantedCapabilities.includes("audio.out.speaker"));

    let activeSession;
    if (mode === "system") {
      const authorizer = env.kernel.createSession({
        appId, uid: "local", sandboxMode: "standard", asAuthorizer: true
      });
      activeSession = env.kernel.createSession({
        appId, uid: "local", sandboxMode: "off",
        authorizer, rootConfirmed: true
      });
      assert.equal(activeSession.sandboxMode, "off");
      assert.equal(env.kernel.hasGrant(activeSession, "system-api.execution.unsandboxed"), true);
    } else {
      activeSession = env.kernel.createSession({
        appId, uid: "local", sandboxMode: "standard"
      });
      assert.equal(activeSession.installMode, mode);
    }
    assert.equal(env.kernel.hasGrant(activeSession, "audio.out.speaker"), true);
    assert.equal(
      env.kernel.hasGrant(activeSession, "system-api.root.console"),
      mode !== "elevated",
      "only the Root and System installation profiles grant the Root Console capability"
    );

    const moved = await env.core.installer.move(appId, "apps", true);
    assert.equal(moved.distribution, "apps");
    assert.equal(moved.distribution, "apps");
    assert.equal(moved.installMode, "isolation");
    assert.deepEqual(moved.autoGrantedCapabilities, []);
    assert.equal(moved.requested.includes("system-api.root.console"), false);
    assert.equal(moved.requested.includes("system-api.execution.unsandboxed"), false);
    assert.throws(
      () => env.kernel.hasGrant(activeSession, "audio.out.speaker"),
      error => error.code === "ESTALE"
    );

    const ordinarySession = env.kernel.createSession({
      appId, uid: "local", sandboxMode: "standard"
    });
    assert.equal(ordinarySession.isPrivApp, false);
    assert.equal(ordinarySession.installMode, "isolation");
    assert.equal(env.kernel.hasGrant(ordinarySession, "audio.out.speaker"), false);
    assert.equal(env.kernel.hasGrant(ordinarySession, "system-api.root.console"), false);
    assert.equal(env.kernel.hasGrant(ordinarySession, "system-api.execution.unsandboxed"), false);

    const meta = await env.durableStore.get("apps/" + appId + "/meta");
    assert.equal(meta.distribution, "apps");
    assert.equal(meta.installMode, "isolation");
    assert.deepEqual(meta.autoGrantedCapabilities, []);
    assert.equal(await env.durableStore.get(
      "security/grants/local/" + appId + "/audio.out.speaker"
    ), null);
    assert.equal(await env.durableStore.get(
      "security/grants/local/" + appId + "/system-api.root.console"
    ), null);
  }
});

test("session-scoped applications can move between distributions without becoming persistent", async () => {
  const env = createPrototypeEnvironment({
    durableStateStore: new MemoryDurableStateStore()
  });
  const file = await createDemoBap(env.systemServices, {
    id: "move.session",
    name: "Session Move",
    requested: ["audio.out.speaker"]
  });
  const installed = await env.core.installer.install(file, true, {
    mode: "isolation",
    target: "session"
  });
  assert.equal(installed.distribution, "session");
  assert.equal(installed.distribution, "apps");

  const privileged = await env.core.installer.move(installed.id, "system", true);
  assert.equal(privileged.distribution, "system");
  assert.equal(privileged.distribution, "session");
  assert.equal(privileged.installMode, "isolation");
  assert.equal(await env.durableStore.get("apps/" + installed.id + "/meta"), null);

  const ordinary = await env.core.installer.move(installed.id, "apps", true);
  assert.equal(ordinary.distribution, "apps");
  assert.equal(ordinary.distribution, "session");
  assert.equal(await env.durableStore.get("apps/" + installed.id + "/meta"), null);
  assert.match(env.systemServices.readInstalledEntry(installed.id, "code/main.js"),
    /Hello from a \.bap application/);
});

test("each base-image package can move independently and retains trusted service identity across reboot", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ durableStateStore: storage });
  const appId = "com.system.process-monitor";
  const serviceSession = env.systemServices.processStart({
    appId,
    uid: "system",
    sandboxMode: "strict",
    processName: "Resource Monitor",
    processKind: "system-service"
  });
  env.systemServices.grantCritical(serviceSession, "system.processes");
  assert.equal(serviceSession.isPrivApp, true);

  const moved = await env.core.installer.move(appId, "apps", true);
  assert.equal(moved.baseImage, true);
  assert.equal(moved.distribution, "apps");
  assert.equal(moved.distribution, "apps");
  assert.equal(serviceSession.isPrivApp, false,
    "existing sessions observe distribution changes immediately");
  const liveInventory = await env.systemServices.processList(serviceSession);
  assert.ok(Array.isArray(liveInventory.processes),
    "trusted Resource Monitor still receives paginated inventory after moving to /apps");

  const locationRecord = await storage.get("system/base-image-distributions/" + appId);
  assert.equal(locationRecord.distribution, "apps");
  assert.equal(locationRecord.schema, "base-image-distribution-v1");
  assert.equal(typeof locationRecord.seal, "string");

  const restored = createPrototypeEnvironment({ durableStateStore: storage });
  await restored.ready;
  const restoredRecord = restored.core.installer.listPackages().find(item => item.id === appId);
  assert.equal(restoredRecord.baseImage, true);
  assert.equal(restoredRecord.distribution, "apps");

  const restoredSession = restored.systemServices.processStart({
    appId,
    uid: "system",
    sandboxMode: "strict",
    processName: "Resource Monitor",
    processKind: "system-service"
  });
  assert.equal(restoredSession.isPrivApp, false);
  assert.equal(restored.systemServices.grantCritical(restoredSession, "system.processes"), true,
    "immutable base-image trust remains valid independently of distribution");
  const restoredInventory = await restored.systemServices.processList(restoredSession);
  assert.ok(Array.isArray(restoredInventory.processes));

  const movedBack = await restored.core.installer.move(appId, "system", true);
  assert.equal(movedBack.distribution, "system");
  assert.equal(restoredSession.isPrivApp, true);
  assert.equal((await storage.get("system/base-image-distributions/" + appId)).distribution, "system");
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
    env.systemServices.setAppSecurityMode(app.id, "elevated", false),
    error => error.code === "EACCES",
    "Elevated mode must require explicit confirmation even when called through the trusted service facade"
  );
  const elevated = await env.systemServices.setAppSecurityMode(app.id, "elevated", true);
  assert.equal(elevated.changed, true);
  assert.equal(elevated.previousInstallMode, "quarantine");
  assert.equal(elevated.installMode, "elevated");
  assert.deepEqual(elevated.autoGrantedCapabilities, ["audio.out.speaker"]);
  assert.throws(() => env.core.policy.check(quarantinedSession, "audio.out.speaker"),
    error => error.code === "ESTALE", "profile changes must terminate processes created under the old sandbox");

  const elevatedSession = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(elevatedSession.installMode, "elevated");
  assert.equal(elevatedSession.sandboxMode, "standard");
  assert.equal(env.core.policy.check(elevatedSession, "audio.out.speaker"), true);
  const meta = await durableStore.get("apps/" + app.id + "/meta");
  assert.equal(meta.installMode, "elevated");
  assert.equal(meta.requestedCapabilities.includes("audio.out.speaker"), true);
  assert.equal(typeof meta.seal, "string");

  const isolation = await env.systemServices.setAppSecurityMode(app.id, "isolation", false);
  assert.equal(isolation.installMode, "isolation");
  assert.deepEqual(isolation.autoGrantedCapabilities, []);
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

test("Root and System profiles require /priv-app, confirmation and revoke their implicit grants on downgrade", async () => {
  const env = createPrototypeEnvironment();
  const app = await installDemo(env, {
    id: "security.root.demo",
    name: "Security Root Demo",
    requested: ["audio.out.speaker"]
  });
  await assert.rejects(
    env.systemServices.setAppSecurityMode(app.id, "root", true),
    error => error.code === "EACCES",
    "Root must not be enabled while an app is in /apps"
  );
  await env.core.installer.move(app.id, "system", true);
  await assert.rejects(
    env.systemServices.setAppSecurityMode(app.id, "root", false),
    error => error.code === "EACCES"
  );

  const root = await env.systemServices.setAppSecurityMode(app.id, "root", true);
  assert.equal(root.installMode, "root");
  assert.ok(root.autoGrantedCapabilities.includes("system-api.root.console"));
  const rootSession = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(rootSession.installMode, "root");
  assert.equal(rootSession.sandboxMode, "root");
  assert.equal(env.core.policy.check(rootSession, "system-api.root.console"), true);

  const system = await env.systemServices.setAppSecurityMode(app.id, "system", true);
  assert.equal(system.installMode, "system");
  assert.ok(system.autoGrantedCapabilities.includes("system-api.execution.unsandboxed"));
  const systemSession = env.kernel.createSession({ appId: app.id, uid: "local", asAuthorizer: true });
  assert.equal(systemSession.installMode, "system");
  assert.equal(env.core.policy.check(systemSession, "system-api.execution.unsandboxed"), true);

  await env.systemServices.setAppSecurityMode(app.id, "isolation", false);
  assert.throws(() => env.core.policy.check(systemSession, "system-api.execution.unsandboxed"),
    error => error.code === "ESTALE");
  const downgraded = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(downgraded.installMode, "isolation");
  assert.equal(env.core.policy.check(downgraded, "system-api.root.console"), false);
  assert.equal(env.core.policy.check(downgraded, "system-api.execution.unsandboxed"), false);
});

test("permissions Router management actions are limited to the trusted system Permissions app", async () => {
  const env = createPrototypeEnvironment();
  await installDemo(env, {
    id: "managed.demo",
    name: "Managed Demo",
    requested: ["audio.out.speaker"]
  });

  const managerSession = env.kernel.createSession({
    appId: "com.system.permissions",
    uid: "system",
    sandboxMode: "strict"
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
    const managedApp = snapshot.apps.find(app => app.id === "managed.demo");
    assert.ok(managedApp);
    assert.equal(managedApp.uid, "local");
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
      action: "set", appId: managedApp.id, uid: managedApp.uid,
      capability: "audio.out.speaker", enabled: true,
      scope: { path: "audio.out.speaker" }
    });
    assert.equal(env.core.policy.check(managedSession, "audio.out.speaker"), true);

    const changedProfile = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "security-mode", appId: managedApp.id, installMode: "elevated", privilegeConfirmed: true
    });
    assert.equal(changedProfile.installMode, "elevated");
    assert.equal(env.core.installer.listPackages().find(item => item.id === managedApp.id)?.installMode, "elevated");

    const attacker = env.kernel.createSession({
      appId: "attacker.demo",
      uid: "local",
      sandboxMode: "standard"
    });
    env.systemServices.grantBuiltin(attacker, "system.permissions");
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


test("preinstalled applications remain removable; Kernel records suppression and manual reinstall clears it", async () => {
  const env = createPrototypeEnvironment({ preinstalledAppIds: ["com.baklava.redteam-lab"] });
  const redTeam = await installDemo(env, {
    id: "com.baklava.redteam-lab",
    name: "Red-Team Lab",
    requested: []
  });
  const managerSession = env.kernel.createSession({
    appId: "com.system.app-manager", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(managerSession, "system.app-manager");
  const dispose = await startAppManagerService({ core: env.core, session: managerSession, systemServices: env.systemServices });
  try {
    assert.equal(await env.core.kernel.router.process(managerSession, "system.app-manager", {
      action: "uninstall", appId: redTeam.id
    }), true);
    assert.equal(env.core.apps.get(redTeam.id), null);
    assert.equal(await env.systemServices.isPreinstallSuppressed(redTeam.id), true);
    await installDemo(env, { id: redTeam.id, name: "Red-Team Lab", requested: [] });
    assert.equal(await env.systemServices.isPreinstallSuppressed(redTeam.id), false);
    assert.ok(env.core.apps.get(redTeam.id));
  } finally { await dispose(); }
});


test("preinstall suppression survives Kernel reconstruction and manual reinstall clears the tombstone", async () => {
  const durableStateStore = new MemoryDurableStateStore();
  const options = { durableStateStore, preinstalledAppIds: ["com.baklava.redteam-lab"] };
  const first = createPrototypeEnvironment(options);
  const app = await installDemo(first, { id: "com.baklava.redteam-lab", name: "Red-Team Lab", requested: [] });
  assert.ok(app);
  await first.core.installer.uninstall(app.id);
  assert.equal(await first.systemServices.isPreinstallSuppressed(app.id), true);

  const second = createPrototypeEnvironment(options);
  await second.ready;
  assert.equal(await second.systemServices.isPreinstallSuppressed(app.id), true);
  await installDemo(second, { id: app.id, name: "Red-Team Lab", requested: [] });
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

  const fullPackages = env.core.installer.listPackages();
  assert.ok(fullPackages.filter(record => record.quarantineProfile?.systemModuleCopies?.length).length >= 12,
    "full private quarantine snapshots should remain stored in Kernel records");

  const managerSession = env.kernel.createSession({
    appId: "com.system.app-manager", uid: "system", sandboxMode: "strict"
  });
  const installerSession = env.kernel.createSession({
    appId: "com.system.installer", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(managerSession, "system.app-manager");
  env.systemServices.grantBuiltin(installerSession, "system.app-manager");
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
      assert.equal(page.total, fullPackages.length);
      assert.ok(page.items.every(record => !Object.hasOwn(record, "quarantineProfile")));
      assert.ok(page.items.every(record => typeof record.id === "string" &&
        typeof record.name === "string" && typeof record.distribution === "string"));
      inventory.push(...page.items);
      offset = page.nextOffset;
      pageCount += 1;
    } while (offset < fullPackages.length);
    assert.ok(pageCount >= 2, "large package inventories must use multiple bounded RTOS responses");
    assert.equal(inventory.length, fullPackages.length);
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

  const installerSession = env.kernel.createSession({
    appId: "com.system.installer", uid: "system", sandboxMode: "strict"
  });
  const managerSession = env.kernel.createSession({
    appId: "com.system.app-manager", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(installerSession, "system.app-manager");
  env.systemServices.grantBuiltin(managerSession, "system.app-manager");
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
    assert.equal(installed.distribution, "apps");
    assert.equal(Object.hasOwn(installed, "quarantineProfile"), false,
      "install must return the compact metadata DTO, not the private Kernel registry record");

    const moved = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "move", appId: "rtos.package-upload", distribution: "system", confirmed: true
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
  const managerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.app-manager");
  const managerSession = env.systemServices.processStart({
    appId: managerManifest.id, uid: "system", sandboxMode: "strict", processName: "App Manager"
  });
  for (const capability of managerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(managerSession, capability);
  }
  const dispose = await startAppManagerService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });
  const installerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.installer");
  const installerSession = env.systemServices.processStart({
    appId: installerManifest.id, uid: "system", sandboxMode: "strict", processName: "Installer"
  });
  for (const capability of installerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(installerSession, capability);
  }
  try {
    const moved = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "move", appId: app.id, distribution: "system", confirmed: true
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

  const managerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.app-manager");
  const managerSession = env.systemServices.processStart({
    appId: managerManifest.id, uid: "system", sandboxMode: "strict", processName: "App Manager"
  });
  for (const capability of managerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(managerSession, capability);
  }
  const installerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.installer");
  const installerSession = env.systemServices.processStart({
    appId: installerManifest.id, uid: "system", sandboxMode: "strict", processName: "Installer"
  });
  for (const capability of installerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(installerSession, capability);
  }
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
    assert.deepEqual(installed.requested, ["files.system.read", "system.app-inventory.read"]);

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
    assert.deepEqual(explicit.requested, ["system-api.dynarouter.edit"]);

    const normalFile = await createDemoBap(env.systemServices, {
      id: "route.normal.install", name: "Normal compatibility install",
      requested: ["files.system.read", "system.app-inventory.read"]
    });
    const normal = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "install", file: normalFile, confirmed: true, mode: "isolation", target: "apps"
    });
    assert.equal(normal.privilegeLevel, "normal");
    assert.deepEqual(normal.requested, ["system.app-inventory.read"],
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
