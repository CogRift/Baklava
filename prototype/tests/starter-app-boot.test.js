import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { createDemoBap } from "../modules/system-installer.js";
import { provisionStarterUserApps, STARTER_USER_APPS } from "../modules/starter-app-boot.js";
import { buildDesktopAppInventory } from "../modules/desktop-launcher.js";

function releaseFetcher() {
  return async url => {
    const filename = new URL(url).pathname.split("/").at(-1);
    const bytes = await readFile(new URL("../packages/releases/" + filename, import.meta.url));
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
    };
  };
}

test("first-run starter applications are ordinary per-user Normal packages and appear on that user's desktop", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [], durableStateStore: store });
  await env.ready;
  const result = await provisionStarterUserApps({
    durableStore: store,
    installer: env.core.installer,
    uid: "alice",
    fetcher: releaseFetcher(),
    baseUrl: "http://127.0.0.1:8765/"
  });

  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.installed.map(item => item.id).sort(), STARTER_USER_APPS.map(item => item.id).sort());
  for (const descriptor of STARTER_USER_APPS) {
    const app = env.core.installer.listPackages("alice").find(item =>
      item.id === descriptor.id && item.distribution === "user" && item.ownerUid === "alice");
    assert.ok(app, descriptor.id + " is installed for Alice");
    assert.equal(app.distribution, "user");
    assert.equal(app.ownerUid, "alice");
    assert.equal(app.privilegeLevel, "normal");
    assert.equal(app.installMode, "isolation");
    assert.equal(app.systemPackage, undefined);
    assert.equal(app.baseImage, undefined);
  }
  const files = env.core.installer.listPackages("alice").find(item =>
    item.id === "com.baklava.files" && item.distribution === "user" && item.ownerUid === "alice");
  assert.equal(files.requested.includes("files.system.read"), false,
    "Normal privilege suppresses privileged system-browse requests");
  assert.equal(files.requested.includes("files.system.write"), false);
  assert.equal(env.core.installer.listPackages("bob").some(item =>
    item.id === "com.baklava.files" && item.distribution === "user"), false,
    "starter apps are not visible to a different user's package scope");
  assert.ok(await store.get("system/starter-apps/alice"));

  const desktopApps = buildDesktopAppInventory({
    installedApps: env.systemServices.listInstalledApps("alice"),
    trustedSystemApps: [],
    userUid: "alice"
  });
  assert.deepEqual(desktopApps.map(item => item.id).sort(), STARTER_USER_APPS.map(item => item.id).sort());
});

test("starter provisioning is one-time and does not reinstall an app that its user removed", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [], durableStateStore: store });
  await env.ready;
  const dependencies = {
    durableStore: store,
    installer: env.core.installer,
    uid: "local",
    fetcher: releaseFetcher(),
    baseUrl: "http://127.0.0.1:8765/"
  };
  const first = await provisionStarterUserApps(dependencies);
  assert.equal(first.installed.length, STARTER_USER_APPS.length);
  const removed = await env.core.installer.uninstall("com.baklava.files", "local", "user");
  assert.equal(removed, true);

  const second = await provisionStarterUserApps(dependencies);
  assert.equal(second.installed.length, 0);
  assert.equal(env.core.installer.listPackages("local").some(item =>
    item.id === "com.baklava.files" && item.distribution === "user"), false,
    "an explicit uninstall is respected on subsequent boots");
  assert.ok(env.core.installer.listPackages("local").some(item =>
    item.id === "com.baklava.tone-player" && item.distribution === "user"));
});


test("a completed starter marker does not prevent updating an installed stale app", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [], durableStateStore: store });
  await env.ready;

  const outdatedFiles = await createDemoBap(env.systemServices, {
    id: "com.baklava.files",
    name: "Baklava Files",
    version: "1.0.6",
    requested: [],
    activities: [{
      id: "main", entry: "code/main.js", exported: true, screen: false, launchMode: "singleTask"
    }]
  });
  await env.core.installer.install(outdatedFiles, true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal"
  });

  await store.commit([{
    type: "put",
    key: "system/starter-apps/local",
    value: {
      schema: "baklava-starter-user-apps-v1",
      uid: "local",
      completedApps: STARTER_USER_APPS.map(item => item.id),
      updatedAt: Date.now()
    }
  }]);

  const result = await provisionStarterUserApps({
    durableStore: store,
    installer: env.core.installer,
    uid: "local",
    fetcher: releaseFetcher(),
    baseUrl: "http://127.0.0.1:8765/"
  });

  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.updated.map(item => item.id), ["com.baklava.files"]);
  assert.ok(result.skipped.some(item =>
    item.id === "com.baklava.tone-player" && item.reason === "already-provisioned"),
  "a completed marker still prevents reinstalling an app that is no longer installed");

  const files = env.core.installer.listPackages("local").find(item =>
    item.id === "com.baklava.files" && item.distribution === "user" && item.ownerUid === "local");
  assert.equal(files.version, "1.0.18");
  assert.equal(files.activities.find(item => item.id === "main")?.screen, true);

  const desktopApps = buildDesktopAppInventory({
    installedApps: env.systemServices.listInstalledApps("local"),
    trustedSystemApps: [],
    userUid: "local"
  });
  assert.ok(desktopApps.some(item => item.id === "com.baklava.files"),
    "the updated screen-bearing Files main Activity is included in the desktop inventory");
});

test("starter package URLs resolve inside a GitHub Pages project-site path", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [], durableStateStore: store });
  await env.ready;

  const baseUrl = "https://pages.example/Baklava/";
  const requested = [];
  const fetchRelease = releaseFetcher();
  const result = await provisionStarterUserApps({
    durableStore: store,
    installer: env.core.installer,
    uid: "local",
    fetcher: async url => {
      requested.push(new URL(url).pathname);
      return fetchRelease(url);
    },
    baseUrl
  });

  assert.deepEqual(result.failed, []);
  assert.deepEqual(requested.sort(), STARTER_USER_APPS
    .map(item => new URL(item.url, baseUrl).pathname)
    .sort());
  assert.ok(requested.every(path => path.startsWith("/Baklava/prototype/packages/releases/")));
});
