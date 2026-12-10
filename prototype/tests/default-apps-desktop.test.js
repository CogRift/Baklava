import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startDefaultAppsService } from "../priv-app/com.system.defaults/service.js";

async function installSystemPackage(env, id) {
  const bytes = await readFile(new URL("../packages/system/" + id + ".bap", import.meta.url));
  const blob = new Blob([bytes]);
  const installed = await env.core.installer.installSystemPackage(blob);
  assert.equal(installed.id, id);
  assert.equal(installed.systemPackage, true);
  assert.equal(installed.baseImage, true);
  return installed;
}

async function prepareDesktopEnvironment(durableStateStore = new MemoryDurableStateStore()) {
  const env = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore,
    privilegedAppManifests: []
  });
  await env.ready;
  const defaults = await installSystemPackage(env, "com.system.defaults");
  const grid = await installSystemPackage(env, "com.system.desktop.grid");
  const compact = await installSystemPackage(env, "com.system.desktop.compact");
  const settings = await installSystemPackage(env, "com.system.settings");
  return { env, durableStateStore, defaults, grid, compact, settings };
}

test("signed desktop providers are selectable default-app roles, not ordinary desktop shortcuts", async () => {
  const { env, grid, compact } = await prepareDesktopEnvironment();
  const packages = env.core.installer.listPackages();
  assert.ok(grid.activities.some(activity => activity.id === "main"));
  assert.ok(compact.activities.some(activity => activity.id === "main"));
  assert.equal(grid.system.desktopProvider, true);
  assert.equal(compact.system.desktopProvider, true);
  assert.equal(grid.system.defaultAppRoles.includes("desktop"), true);

  const state = await env.systemServices.readDefaultApps("local");
  const role = state.roles.find(item => item.role === "desktop");
  assert.equal(state.selectedApps.desktop, grid.id);
  assert.equal(role.selectedAppId, grid.id);
  assert.deepEqual(role.choices.map(item => item.id).sort(), [grid.id, compact.id].sort());
  assert.equal(role.choices.find(item => item.id === grid.id).isDefault, true);
  assert.equal(packages.find(item => item.id === grid.id).desktop, false,
    "desktop providers explicitly disable ordinary shortcuts independently from their default-app role");
  const { buildDesktopAppInventory } = await import("../modules/desktop-launcher.js");
  assert.equal(buildDesktopAppInventory({
    installedApps: packages,
    trustedSystemApps: packages,
    userUid: "local"
  }).some(item => item.id === grid.id), false,
  "a desktop provider is not rendered as an ordinary icon on its own desktop");
});

test("ordinary signed applications register as desktop candidates only with an explicit screen activity", async () => {
  const { env, grid } = await prepareDesktopEnvironment();
  const desktopApp = await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "thirdparty.desktop", name: "Third-party Desktop", requested: [],
    defaultRoles: ["desktop"],
    activities: [
      { id: "desktop", entry: "code/main.js", exported: true, screen: true, defaultRoles: ["desktop"], launchMode: "singleTask" },
      { id: "panel", entry: "code/main.js", exported: true, screen: true, embeddable: true,
        embeddableTo: ["thirdparty.desktop"], launchMode: "standard" }
    ]
  }), true, { mode: "quarantine" });
  const state = await env.systemServices.readDefaultApps("local");
  const desktopRole = state.roles.find(item => item.role === "desktop");
  const candidate = desktopRole.choices.find(item => item.id === desktopApp.id);
  assert.ok(candidate);
  assert.equal(candidate.activityId, "desktop", "Kernel resolves the explicitly assigned screen activity");
  assert.equal(desktopRole.selectedAppId, grid.id, "the explicitly marked base-image desktop remains the default");

  const invalid = await createDemoBap(env.systemServices, {
    id: "thirdparty.no-screen", name: "Invalid Desktop Candidate", requested: [],
    defaultRoles: ["desktop"],
    activities: [{ id: "desktop", entry: "code/main.js", screen: true }]
  });
  await assert.rejects(env.core.installer.install(invalid, true, { mode: "quarantine" }),
    error => error.code === "EINVAL");
});

test("default-app service changes the active desktop first and persists the selected signed provider", async () => {
  const { env, durableStateStore, defaults, grid, compact, settings } = await prepareDesktopEnvironment();
  const serviceSession = env.systemServices.processStart({
    appId: defaults.id, uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantCritical(serviceSession, "system.default-apps");
  const activations = [];
  const dispose = await startDefaultAppsService({
    core: env.core,
    session: serviceSession,
    systemServices: env.systemServices,
    desktopHost: {
      async activate(appId) {
        activations.push(appId);
        return { id: appId, changed: true };
      }
    }
  });
  const settingsSession = env.systemServices.processStart({
    appId: settings.id, uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantCritical(settingsSession, "system.default-apps");
  const snapshot = await env.core.kernel.router.process(settingsSession, "system.default-apps", { action: "snapshot" });
  assert.equal(snapshot.selectedApps.desktop, grid.id);

  const selected = await env.core.kernel.router.process(settingsSession, "system.default-apps", {
    action: "set", role: "desktop", appId: compact.id
  });
  assert.deepEqual(activations, [compact.id]);
  assert.equal(selected.selectedApps.desktop, compact.id);
  assert.equal((await durableStateStore.get("defaults/apps/local")).selectedApps.desktop, compact.id);

  await assert.rejects(env.core.kernel.router.process(settingsSession, "system.default-apps", {
    action: "set", role: "desktop", appId: "ordinary.application"
  }), error => error.code === "EACCES");
  const ordinarySession = env.kernel.createSession({ appId: "com.test.settings-impostor", uid: "local" });
  await assert.rejects(env.core.kernel.router.process(ordinarySession, "system.default-apps", {
    action: "snapshot"
  }), error => error.code === "EACCES");
  await dispose();

  const restored = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore,
    privilegedAppManifests: []
  });
  await restored.ready;
  assert.equal((await restored.systemServices.readDefaultApps("local")).selectedApps.desktop, compact.id);
});

test("desktop icon positions persist independently, reject invalid layouts and drop uninstalled icons", async () => {
  const { env, durableStateStore } = await prepareDesktopEnvironment();
  const app = await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "desktop.layout.sample", name: "Desktop Layout Sample", requested: []
  }), true, { mode: "isolation" });
  const volume = await installSystemPackage(env, "com.system.volume");
  const hidden = await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "desktop.layout.hidden", name: "Hidden Shortcut Sample", requested: [], desktop: false
  }), true, { mode: "isolation" });
  assert.equal(hidden.desktop, false);
  await assert.rejects(env.systemServices.writeDesktopState("local", {
    iconPositions: [{ appId: hidden.id, position: 19 }]
  }), error => error.code === "ENOENT");
  const positions = [
    { appId: app.id, position: 17 },
    { appId: volume.id, position: 18 }
  ];
  await env.systemServices.writeDesktopState("local", { iconPositions: positions });
  assert.deepEqual((await env.systemServices.readDesktopState("local")).iconPositions, positions);
  await assert.rejects(env.systemServices.writeDesktopState("local", {
    iconPositions: [
      { appId: app.id, position: 2 },
      { appId: app.id, position: 3 }
    ]
  }), error => error.code === "EINVAL");
  await assert.rejects(env.systemServices.writeDesktopState("local", {
    iconPositions: [
      { appId: app.id, position: 2 },
      { appId: app.id, position: 2 }
    ]
  }), error => error.code === "EINVAL");
  await assert.rejects(env.systemServices.writeDesktopState("local", {
    iconPositions: [{ appId: "not.installed", position: 1 }]
  }), error => error.code === "ENOENT");
  await env.core.installer.uninstall(app.id);
  const remaining = [{ appId: volume.id, position: 18 }];
  assert.deepEqual((await env.systemServices.readDesktopState("local")).iconPositions, remaining);

  const restored = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore,
    privilegedAppManifests: []
  });
  await restored.ready;
  assert.deepEqual((await restored.systemServices.readDesktopState("local")).iconPositions, remaining);
  const restoredHidden = restored.core.installer.listPackages("local").find(item => item.id === hidden.id);
  assert.equal(restoredHidden?.desktop, false,
    "desktop:false is re-derived from the signed manifest after Kernel recovery");
});

test("a User package moved to System distribution remains in the current user's desktop-launcher inventory", async () => {
  const { env } = await prepareDesktopEnvironment();
  const app = await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: "com.baklava.files", name: "Baklava Files", requested: []
  }), true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal"
  });
  assert.ok(env.core.apps.list("local").some(item => item.id === app.id && item.distribution === "user"));

  const moved = await env.core.installer.move(app.id, "system", true, "local", "system", "user");
  assert.equal(moved.id, app.id, "moving the package must not change its appId");
  assert.equal(moved.distribution, "system");
  assert.equal(moved.ownerUid, "system");
  assert.equal(moved.privilegeLevel, "normal", "System placement must not raise privilege");
  assert.equal(Boolean(moved.systemPackage), false, "ordinary package provenance must remain ordinary");
  assert.equal(moved.baseImage, undefined, "ordinary package must not become a base-image component");

  for (const uid of ["local", "alice", "bob"]) {
    const launchable = env.core.apps.list(uid).find(item => item.id === app.id);
    assert.ok(launchable, "shared System package must be present in launch inventory for " + uid);
    assert.equal(launchable.distribution, "system");
    assert.equal(launchable.ownerUid, "system");
  }
  assert.ok(env.core.installer.listPackages("bob").some(item =>
    item.id === app.id && item.distribution === "system" && item.ownerUid === "system"));
});
