import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { PRIV_APP_MANIFESTS } from "../modules/priv-app-manifests.js";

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
  assert.throws(
    () => env.systemServices.grantCritical(invalid, "system-api.root.console"),
    error => error.code === "EACCES"
  );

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
});
