import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createApplicationApi } from "../modules/application-api.js";

test("installed .bap apps publish desktop lifecycle events and expose only their registered entry to the trusted service", async () => {
  const env = createPrototypeEnvironment();
  const events = [];
  const unsubscribe = env.modules.apps.subscribe(event => events.push(event));
  const file = await createDemoBap(env.systemServices, {
    id: "desktop.launcher.demo",
    name: "Desktop Launcher Demo"
  });
  const app = await env.core.installer.install(file, true);

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "installed");
  assert.equal(events[0].app.id, app.id);
  assert.equal(app.entry, "code/main.js");

  const source = await env.modules.apps.readEntry(app.id, app.entry);
  assert.match(source, /Hello from a \.bap application/);
  await assert.rejects(env.modules.apps.readEntry(app.id, "manifest.json"),
    error => error.code === "EACCES");
  assert.deepEqual(env.systemServices.listInstalledModules(app.id), ["code/main.js"]);
  assert.match(await env.systemServices.readInstalledModule(app.id, "code/main.js"), /export/);
  await assert.rejects(env.systemServices.readInstalledModule(app.id, "code/../manifest.json"),
    error => error.code === "EINVAL");
  assert.match(await env.systemServices.readInstalledAsset(app.id, "assets/style.css"), /demo-app/);
  await assert.rejects(env.systemServices.readInstalledAsset(app.id, "code/main.js"),
    error => error.code === "EINVAL");
  await assert.rejects(env.systemServices.readInstalledAsset(app.id, "assets/../manifest.json"),
    error => error.code === "EINVAL");

  await env.modules.apps.uninstall(app.id);
  assert.equal(events.length, 2);
  assert.equal(events[1].type, "uninstalled");
  unsubscribe();
});

test("third-party application Core facade does not expose privileged desktop registries or controls", () => {
  const env = createPrototypeEnvironment();
  const api = createApplicationApi(env.core, { appId: "com.test.launcher" });
  for (const name of ["layout","animation","vdom","cache","router","policy","network","scopedStore"]) {
    assert.ok(api[name], name + " should be available to ordinary apps");
  }
  for (const name of ["windows","apps","installer","services","design","i18n"]) {
    assert.equal(name in api, false, name + " must remain privileged");
  }
  assert.equal(Object.isFrozen(api), true);
  assert.equal("attach" in api.router, false, "callback-bearing Router attach is not RPC-safe");
  assert.equal("registerGraphHandler" in api.router, false, "handler callbacks stay in supervisor/Worker realm");
  assert.equal("transitionPopup" in api.animation, false, "DOM animation helpers cannot cross the RPC boundary");
  assert.equal("attachHandler" in api.network, false, "network handler callbacks stay in supervisor/Worker realm");
  assert.equal("windows" in env.core, false);
  assert.equal("readEntry" in env.core.apps, false);
  assert.equal("subscribe" in env.core.apps, false);
});

test("third-party cache facade is app-namespaced and enforces a private quota", async () => {
  const env = createPrototypeEnvironment();
  const appA = createApplicationApi(env.core, { appId: "com.test.cache-a" });
  const appB = createApplicationApi(env.core, { appId: "com.test.cache-b" });
  await appA.cache.put("profile", "private A data");
  assert.equal(new TextDecoder().decode(await appA.cache.get("profile")), "private A data");
  await assert.rejects(appB.cache.get("profile"), error => error.code === "ENOENT");
  assert.equal(appA.cache.status().entries, 1);
  assert.equal(appB.cache.status().entries, 0);
  assert.equal(appA.cache.status().maxBytes, 4 * 1024 * 1024);
  await assert.rejects(
    appA.cache.put("too-large", new Uint8Array(4 * 1024 * 1024 + 1)),
    error => error.code === "EDQUOT"
  );
});
