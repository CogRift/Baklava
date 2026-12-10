import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { ensureSystemPermissions } from "../modules/system-permissions.js";
import { installSignedSystemPackage, installSignedSystemPackages, startSignedSystemProcess } from "./helpers/system-packages.js";

test("trusted base-image system services and UI receive only their explicit safe bootstrap capabilities", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await installSignedSystemPackages(env, SYSTEM_PACKAGE_MANIFESTS.map(item => item.id));

  for (const manifest of SYSTEM_PACKAGE_MANIFESTS) {
    const session = await startSignedSystemProcess(env, manifest.id, { processName: manifest.name });
    assert.equal(session.isPrivApp, true, manifest.id);
    for (const capability of manifest.bootstrapCapabilities) {
      assert.equal(env.kernel.hasGrant(session, capability), true,
        manifest.id + " " + capability);
    }
    assert.equal(manifest.bootstrapCapabilities.includes("system-api.root.console"), false);
    assert.equal(manifest.bootstrapCapabilities.includes("system-api.execution.unsandboxed"), false);
    if (manifest.id === "com.system.dynarouter.ui") {
      assert.equal(manifest.requested.includes("system-api.dynarouter.nodes.bulk-register"), true);
      assert.equal(manifest.bootstrapCapabilities.includes("system-api.dynarouter.nodes.bulk-register"), false);
      assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register"), false);
    }
    if (manifest.id === "com.system.settings") {
      for (const capability of ["system.window-manager", "system.ui-design", "ui.design", "system.localization"]) {
        assert.equal(manifest.bootstrapCapabilities.includes(capability), true,
          "Settings needs its declared system bootstrap capability " + capability);
        assert.equal(env.kernel.hasGrant(session, capability), true,
          "Settings must not block on a permission prompt for " + capability);
      }
    }
    if (manifest.id === "com.system.windows") {
      for (const capability of ["system.window-manager", "ui.design", "system.localization"]) {
        assert.equal(manifest.bootstrapCapabilities.includes(capability), true,
          "Window Manager UI needs its declared system bootstrap capability " + capability);
        assert.equal(env.kernel.hasGrant(session, capability), true,
          "Window Manager UI must not block on a permission prompt for " + capability);
      }
    }
  }
});

test("bootstrap grants reject non-system identities, undeclared capabilities and arbitrary User packages", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await installSignedSystemPackage(env, "com.system.dynarouter.ui");

  const impostor = env.kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "local", packageDistribution: "system", sandboxMode: "strict"
  });
  assert.equal(impostor.isPrivApp, true);
  assert.throws(
    () => env.systemServices.grantCritical(impostor, "system-api.dynarouter.edit"),
    error => error.code === "EACCES"
  );

  const invalid = env.kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "system", packageDistribution: "system", sandboxMode: "strict"
  });
  assert.equal(env.kernel.hasGrant(invalid, "system-api.dynarouter.read"), false);
  assert.equal(env.kernel.hasGrant(invalid, "system-api.dynarouter.edit"), false);
  assert.throws(
    () => env.systemServices.grantCritical(invalid, "system-api.dynarouter.edit"),
    error => error.code === "EACCES"
  );
  assert.throws(
    () => env.systemServices.grantCritical(invalid, "system-api.root.console"),
    error => error.code === "EACCES"
  );
  for (const capability of [
    "system-api.dynarouter.read", "system-api.dynarouter.node.register",
    "ui.design", "system.localization"
  ]) {
    assert.equal(env.systemServices.grantCritical(invalid, capability), true, capability);
    assert.equal(env.kernel.hasGrant(invalid, capability), true, capability);
  }
  assert.equal(env.kernel.hasGrant(invalid, "system-api.dynarouter.edit"), false,
    "editing the system graph still requires explicit user approval");

  const packageFile = await createDemoBap(env.systemServices, {
    id: "user.privileged-looking",
    name: "Ordinary User-distributed privileged package",
    requested: []
  });
  const installed = await env.core.installer.install(packageFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "alice", privilegeLevel: "privileged",
    privilegeConfirmed: true
  });
  const userSession = env.kernel.createSession({
    appId: installed.id, uid: "alice", packageDistribution: "user", sandboxMode: "standard"
  });
  assert.equal(userSession.packageDistribution, "user");
  assert.equal(userSession.packagePrivilegeLevel, "privileged");
  assert.throws(
    () => env.systemServices.grantCritical(userSession, "system-api.dynarouter.edit"),
    error => error.code === "EACCES"
  );
});

test("desktop icon eligibility combines the signed desktop flag with the Main screen Activity", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await installSignedSystemPackages(env, SYSTEM_PACKAGE_MANIFESTS.map(item => item.id));

  const initialBaps = env.core.installer.list();
  assert.equal(initialBaps.length, 0, "base-image services are not .bap provisioning entries");

  const initialPackages = env.core.installer.listPackages();
  const builtins = initialPackages.filter(record => record.baseImage === true);
  assert.equal(builtins.length, SYSTEM_PACKAGE_MANIFESTS.length);
  assert.ok(builtins.every(record => record.distribution === "system" && record.ownerUid === "system"));
  assert.ok(builtins.every(record => typeof record.desktop === "boolean"),
    "the signed desktop preference remains independent package metadata");
  assert.ok(builtins.some(record => record.desktop === true &&
    record.activities?.some(activity => activity.id === "main" && activity.screen === true)));
  assert.ok(builtins.some(record => record.desktop === false),
    "system services can explicitly hide their launcher entry");

  const noMainFile = await createDemoBap(env.systemServices, {
    id: "package.no-main",
    name: "Package without Main",
    requested: [],
    activities: [{ id: "worker", entry: "code/main.js", exported: false }]
  });
  const noMain = await env.core.installer.install(noMainFile, true);

  const mainFile = await createDemoBap(env.systemServices, {
    id: "package.with-main",
    name: "Package with Main",
    requested: [],
    activities: [{ id: "main", entry: "code/main.js", exported: true, screen: true }]
  });
  const withMain = await env.core.installer.install(mainFile, true);

  const packages = env.core.installer.listPackages("local");
  const hidden = packages.find(record => record.id === noMain.id);
  const visible = packages.find(record => record.id === withMain.id);
  assert.equal(hidden.distribution, "user");
  assert.equal(hidden.ownerUid, "local");
  assert.equal(hidden.activities.some(activity => activity.id === "main"), false);
  assert.equal(visible.distribution, "user");
  assert.equal(visible.ownerUid, "local");
  assert.equal(visible.activities.some(activity => activity.id === "main"), true);
  assert.equal(hidden.desktop, true, "the package's explicit desktop preference is independent of its activity list");
  assert.equal(visible.desktop, true);
  assert.ok(packages.some(record => record.baseImage === true && record.distribution === "system"));
  await assert.rejects(env.systemServices.writeDesktopState("local", {
    iconPositions: [{ appId: noMain.id, position: 0 }]
  }), error => error.code === "ENOENT");
  await env.systemServices.writeDesktopState("local", {
    iconPositions: [{ appId: withMain.id, position: 0 }]
  });
  assert.equal(env.core.installer.list().length, 2);

  // A fresh Kernel runtime recovers the separate System and User package records.
  const restored = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: env.durableStore
  });
  await restored.ready;
  const restoredPackages = restored.core.installer.listPackages();
  assert.equal(restoredPackages.find(record => record.id === noMain.id)?.distribution, "user");
  assert.equal(restoredPackages.find(record => record.id === noMain.id)?.activities.some(activity => activity.id === "main"), false);
  assert.equal(restoredPackages.find(record => record.id === withMain.id)?.activities.some(activity => activity.id === "main"), true);
  assert.deepEqual((await restored.systemServices.readDesktopState("local")).iconPositions,
    [{ appId: withMain.id, position: 0 }]);
  assert.equal(restoredPackages.filter(record => record.baseImage === true).length, SYSTEM_PACKAGE_MANIFESTS.length);

  // The trusted route returns the UI inventory projection, not Kernel-private installation snapshots.
  const appManagerSession = await startSignedSystemProcess(restored, "com.system.app-manager", {
    processName: "App Manager"
  });
  const dispose = await startAppManagerService({
    core: restored.core,
    session: appManagerSession,
    systemServices: restored.systemServices
  });
  try {
    const routePackages = [];
    let offset = 0;
    do {
      const page = await restored.router.process(appManagerSession, "system.app-manager", {
        action: "list", offset, limit: 12
      });
      assert.ok(new TextEncoder().encode(JSON.stringify(page)).byteLength < 32 * 1024);
      routePackages.push(...page.items);
      offset = page.nextOffset;
    } while (offset < restoredPackages.length);
    assert.deepEqual(
      routePackages.map(record => record.id).sort(),
      restoredPackages.map(record => record.id).sort()
    );
    for (const summary of routePackages) {
      const fullRecord = restoredPackages.find(record => record.id === summary.id);
      for (const key of [
        "id", "name", "version", "state", "distribution", "ownerUid", "privilegeLevel",
        "fileCount", "totalUncompressedBytes", "requested"
      ]) {
        assert.deepEqual(summary[key], fullRecord[key], "inventory field " + key);
      }
      assert.equal(summary.baseImage, fullRecord.baseImage === true);
      assert.equal(Object.hasOwn(summary, "desktop"), false,
        "bounded App Manager summaries omit launcher implementation metadata");
      assert.equal(Object.hasOwn(summary, "namespace"), false);
      assert.equal(Object.hasOwn(summary, "installTarget"), false);
      assert.equal(summary.installMode, fullRecord.installMode || "isolation");
      assert.equal(Object.hasOwn(summary, "installMode"), true);
      assert.equal(Object.hasOwn(summary, "quarantineProfile"), false);
      assert.equal(Object.hasOwn(summary, "provides"), false);
      assert.equal(Object.hasOwn(summary, "locales"), false);
    }
    assert.ok(restoredPackages.some(record => record.quarantineProfile),
      "the full Kernel quarantine profiles remain available in the private registry");
  } finally {
    await dispose();
  }
});


test("System Installer receives app-manager before its first render and can list packages immediately", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const installerSession = await startSignedSystemProcess(env, "com.system.installer", {
    processName: "System Installer"
  });
  const managerSession = await startSignedSystemProcess(env, "com.system.app-manager", {
    processName: "App Manager"
  });
  assert.equal(env.kernel.hasGrant(installerSession, "system.app-manager"), true);

  const dispose = await startAppManagerService({
    core: env.core,
    session: managerSession,
    systemServices: env.systemServices
  });
  try {
    const ensured = await ensureSystemPermissions(env.core, installerSession, [
      "system.app-manager", "ui.design", "system.localization"
    ], { timeoutMs: 1000, pollMs: 50 });
    assert.equal(ensured.length, 3);
    const packages = await env.core.kernel.router.process(installerSession, "system.app-manager", {
      action: "list", offset: 0, limit: 12
    });
    assert.ok(Array.isArray(packages.items));
    assert.ok(packages.total >= packages.items.length,
      "the first bounded page is returned with total inventory metadata");
  } finally {
    await dispose();
  }
});
