import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { PRIV_APP_MANIFESTS } from "../modules/priv-app-manifests.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { ensureSystemPermissions } from "../modules/system-permissions.js";

test("trusted base-image system services and UI receive only their explicit safe bootstrap capabilities", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;

  for (const manifest of PRIV_APP_MANIFESTS) {
    const session = env.kernel.createSession({
      appId: manifest.id, uid: "system", sandboxMode: "strict"
    });
    assert.equal(session.isPrivApp, true, manifest.id);
    for (const capability of manifest.bootstrapCapabilities) {
      assert.equal(env.systemServices.grantCritical(session, capability), true,
        manifest.id + " " + capability);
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

test("bootstrap grants reject non-system sessions, undeclared capabilities and arbitrary priv-app packages", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;

  const impostor = env.kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "local", sandboxMode: "strict"
  });
  assert.equal(impostor.isPrivApp, true);
  assert.throws(
    () => env.systemServices.grantCritical(impostor, "system-api.dynarouter.edit"),
    error => error.code === "EACCES"
  );

  const invalid = env.kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "system", sandboxMode: "strict"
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
    name: "Ordinary package moved to priv-app",
    requested: []
  });
  const installed = await env.core.installer.install(packageFile, true);
  await env.core.installer.move(installed.id, "priv-app", true);
  const userSession = env.kernel.createSession({
    appId: installed.id, uid: "system", sandboxMode: "standard"
  });
  assert.equal(userSession.isPrivApp, true);
  assert.throws(
    () => env.systemServices.grantCritical(userSession, "system-api.dynarouter.edit"),
    error => error.code === "EACCES"
  );
});

test("Package Manager lists apps and priv-apps independently of desktop shortcut visibility", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;

  const initialBaps = env.core.installer.list();
  assert.equal(initialBaps.length, 0, "base-image services are not .bap provisioning entries");

  const initialPackages = env.core.installer.listPackages();
  const builtins = initialPackages.filter(record => record.baseImage === true);
  assert.equal(builtins.length, PRIV_APP_MANIFESTS.length);
  assert.ok(builtins.some(record => record.namespace === "priv-app" && record.desktop === false));
  assert.ok(builtins.some(record => record.namespace === "priv-app" && record.desktop === true));

  const noShortcutFile = await createDemoBap(env.systemServices, {
    id: "package.no-desktop",
    name: "No desktop shortcut",
    requested: [],
    desktop: false
  });
  const noShortcut = await env.core.installer.install(noShortcutFile, true);
  assert.equal(noShortcut.desktop, false);

  const shortcutFile = await createDemoBap(env.systemServices, {
    id: "package.with-desktop",
    name: "With desktop shortcut",
    requested: [],
    desktop: true
  });
  const withShortcut = await env.core.installer.install(shortcutFile, true);
  assert.equal(withShortcut.desktop, true);

  await env.core.installer.move(noShortcut.id, "priv-app", true);
  const packages = env.core.installer.listPackages();
  const hidden = packages.find(record => record.id === noShortcut.id);
  const visible = packages.find(record => record.id === withShortcut.id);
  assert.equal(hidden.namespace, "priv-app");
  assert.equal(hidden.desktop, false);
  assert.equal(visible.namespace, "apps");
  assert.equal(visible.desktop, true);
  assert.ok(packages.some(record => record.baseImage === true && record.namespace === "priv-app"));
  assert.equal(env.core.installer.list().length, 2);

  // A fresh Kernel runtime recovers signed desktop metadata and the namespace move.
  const restored = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: env.durableStore
  });
  await restored.ready;
  const restoredPackages = restored.core.installer.listPackages();
  assert.equal(restoredPackages.find(record => record.id === noShortcut.id)?.desktop, false);
  assert.equal(restoredPackages.find(record => record.id === noShortcut.id)?.namespace, "priv-app");
  assert.equal(restoredPackages.find(record => record.id === withShortcut.id)?.desktop, true);
  assert.equal(restoredPackages.filter(record => record.baseImage === true).length, PRIV_APP_MANIFESTS.length);

  // The trusted route returns the UI inventory projection, not Kernel-private installation snapshots.
  const appManagerSession = restored.kernel.createSession({
    appId: "com.system.app-manager", uid: "system", sandboxMode: "strict"
  });
  restored.systemServices.grantCritical(appManagerSession, "system.app-manager");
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
        "id", "name", "version", "state", "namespace",
        "desktop", "fileCount", "totalUncompressedBytes", "requested"
      ]) {
        assert.deepEqual(summary[key], fullRecord[key], "inventory field " + key);
      }
      assert.equal(summary.baseImage, fullRecord.baseImage === true);
      assert.equal(summary.installTarget, fullRecord.installTarget || fullRecord.namespace);
      assert.equal(summary.installMode, fullRecord.installMode);
      assert.equal(Object.hasOwn(summary, "installMode"), typeof fullRecord.installMode === "string");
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
  const installerManifest = PRIV_APP_MANIFESTS.find(item => item.id === "com.system.installer");
  const managerManifest = PRIV_APP_MANIFESTS.find(item => item.id === "com.system.app-manager");
  const installerSession = env.kernel.createSession({
    appId: installerManifest.id, uid: "system", sandboxMode: "strict"
  });
  const managerSession = env.kernel.createSession({
    appId: managerManifest.id, uid: "system", sandboxMode: "strict"
  });

  for (const capability of installerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(installerSession, capability);
  }
  for (const capability of managerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(managerSession, capability);
  }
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
