import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { provisionSystemPackages } from "../modules/system-package-boot.js";
import { createStoredZip, readBapArchive } from "../modules/bap-archive.js";

const prototypeRoot = fileURLToPath(new URL("../", import.meta.url));

function memoryArchiveCache() {
  const values = new Map();
  return {
    values,
    async get(key) { return values.get(key) ?? null; },
    async put(key, value) { values.set(key, structuredClone(value)); }
  };
}

function repositoryFetcher(counter = { calls: 0 }) {
  return async input => {
    counter.calls += 1;
    const url = new URL(input);
    const path = resolve(prototypeRoot, "." + decodeURIComponent(url.pathname));
    try {
      const bytes = await readFile(path);
      return new Response(bytes, { status: 200 });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  };
}

test("first boot downloads signed system BAPs, installs them into /priv-app, then boots only from durable packages", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: durableStore,
    privilegedAppManifests: []
  });
  await env.ready;
  assert.equal(env.core.installer.listPackages().filter(item => item.baseImage).length, 0,
    "system applications do not exist as hard-coded Kernel constructor records");

  const archiveCache = memoryArchiveCache();
  const firstFetch = { calls: 0 };
  const progressEvents = [];
  const firstBoot = await provisionSystemPackages({
    durableStore,
    installer: env.core.installer,
    appRegistry: env.modules.apps,
    systemServices: env.systemServices,
    archiveCache,
    fetcher: repositoryFetcher(firstFetch),
    baseUrl: "http://localhost/",
    onProgress: event => progressEvents.push(event)
  });
  assert.equal(firstBoot.skippedDownload, false);
  assert.equal(firstBoot.cachedArchives, false);
  assert.ok(progressEvents.some(event => event.phase === "packages" && event.percent >= 10));
  assert.ok(progressEvents.some(event => event.detail?.includes("Проверка манифеста и подписи")));
  assert.ok(progressEvents.some(event => event.detail?.includes("Установка и развёртывание пакета")));
  assert.ok(progressEvents.some(event => event.percent >= 84));
  assert.ok(progressEvents.every((event, index) => index === 0 || event.percent >= progressEvents[index - 1].percent),
    "boot progress is monotonic across package install stages");
  assert.equal(firstFetch.calls, 17,
    "one repository request plus one download for each of the 16 system packages");

  const packages = env.core.installer.listPackages().filter(item => item.systemPackage === true);
  assert.equal(packages.length, 16);
  assert.ok(packages.every(item => item.baseImage === true && item.namespace === "priv-app"));
  assert.ok(packages.some(item => item.id === "com.system.process-monitor" &&
    item.system.role === "service-ui" &&
    item.system.serviceExport === "startProcessMonitorService" &&
    item.system.uiExport === "mountResourceMonitor" &&
    item.system.workerEntry === "code/worker.js" &&
    item.system.uiMode === "worker-vdom"));

  const settingsPackage = packages.find(item => item.id === "com.system.settings");
  assert.equal(settingsPackage?.version, "0.1.2");
  for (const capability of ["system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"]) {
    assert.ok(settingsPackage.bootstrapCapabilities.includes(capability),
      "signed Settings BAP must bootstrap " + capability);
  }
  const windowsPackage = packages.find(item => item.id === "com.system.windows");
  assert.equal(windowsPackage?.version, "0.1.1");
  for (const capability of ["system.window-manager", "ui.design", "system.localization"]) {
    assert.ok(windowsPackage.bootstrapCapabilities.includes(capability),
      "signed Window Manager UI BAP must bootstrap " + capability);
  }

  const installerRecord = packages.find(item => item.id === "com.system.installer");
  const installerSession = env.systemServices.processStart({
    appId: installerRecord.id, uid: "system", sandboxMode: "strict"
  });
  for (const capability of installerRecord.bootstrapCapabilities) {
    assert.equal(env.systemServices.grantCritical(installerSession, capability), true);
  }
  assert.equal(env.kernel.hasGrant(installerSession, "system.app-manager"), true);

  const permissionPackage = packages.find(item => item.id === "com.system.permissions");
  assert.equal(permissionPackage?.version, "0.2.3",
    "the permissions BAP revision must advance when its packaged source or locale inventory changes");
  const permissionCodeFiles = env.systemServices.listInstalledCodeFiles("com.system.permissions");
  assert.ok(permissionCodeFiles.includes("code/priv-app/com.system.permissions/locales/ru.json"),
    "system package runtime inventory must include JSON modules used by static imports");
  assert.ok(permissionCodeFiles.includes("code/priv-app/com.system.permissions/locales/en.json"));
  const permissionJavaScriptModules = env.systemServices.listInstalledModules("com.system.permissions");
  assert.ok(permissionJavaScriptModules.includes("code/priv-app/com.system.permissions/entry.js"));
  assert.equal(permissionJavaScriptModules.some(path => /\.(?:css|json)$/.test(path)), false,
    "ordinary app registration receives only executable JavaScript modules");

  const modules = env.systemServices.listInstalledCodeFiles("com.system.installer");
  assert.ok(modules.includes("code/main.js"));
  assert.ok(modules.includes("code/priv-app/com.system.installer/entry.js"));
  assert.ok(modules.includes("code/modules/system-permissions.js"));
  assert.match(env.systemServices.readInstalledModule(
    "com.system.installer", "code/main.js"
  ), /mountInstaller/);

  // The trusted system package is still a normal, durable, per-app namespace
  // record. Moving it changes its location but not its publisher identity.
  const moved = await env.core.installer.move("com.system.app-manager", "apps", true);
  assert.equal(moved.namespace, "apps");
  assert.equal(moved.systemPackage, true);
  assert.ok(env.systemServices.listInstalledCodeFiles("com.system.app-manager")
    .includes("code/main.js"), "namespace move relocates the installed BAP code tree");
  const marker = await durableStore.get("system/packages/bootstrap");
  assert.equal(marker.schema, "baklava-system-package-bootstrap-v2");
  assert.equal(marker.packages.length, 16);

  const restored = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: durableStore,
    privilegedAppManifests: []
  });
  await restored.ready;
  const secondFetch = { calls: 0 };
  const secondBoot = await provisionSystemPackages({
    durableStore,
    installer: restored.core.installer,
    appRegistry: restored.modules.apps,
    systemServices: restored.systemServices,
    archiveCache,
    fetcher: repositoryFetcher(secondFetch),
    baseUrl: "http://localhost/"
  });
  assert.equal(secondBoot.skippedDownload, true);
  assert.equal(secondFetch.calls, 0,
    "subsequent boots do not contact the repository or download any package data");

  await restored.core.installer.uninstall("com.system.localization");
  assert.equal(await restored.systemServices.isPreinstallSuppressed("com.system.localization"), true);
  const afterRemoval = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: durableStore,
    privilegedAppManifests: []
  });
  await afterRemoval.ready;
  assert.equal(afterRemoval.core.installer.listPackages()
    .some(item => item.id === "com.system.localization"), false);
  const thirdFetch = { calls: 0 };
  const thirdBoot = await provisionSystemPackages({
    durableStore,
    installer: afterRemoval.core.installer,
    appRegistry: afterRemoval.modules.apps,
    systemServices: afterRemoval.systemServices,
    archiveCache,
    fetcher: repositoryFetcher(thirdFetch),
    baseUrl: "http://localhost/"
  });
  assert.equal(thirdBoot.skippedDownload, true);
  assert.equal(thirdFetch.calls, 0, "a suppressed package remains suppressed without contacting the repository");
  assert.equal(afterRemoval.core.installer.listPackages()
    .some(item => item.id === "com.system.localization"), false,
    "a removed system package is not provisioned again on reboot");

  const volatileStore = new MemoryDurableStateStore();
  const volatileEnv = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: volatileStore,
    privilegedAppManifests: []
  });
  await volatileEnv.ready;
  const volatileFetch = { calls: 0 };
  const volatileBoot = await provisionSystemPackages({
    durableStore: volatileStore,
    installer: volatileEnv.core.installer,
    appRegistry: volatileEnv.modules.apps,
    systemServices: volatileEnv.systemServices,
    archiveCache,
    fetcher: repositoryFetcher(volatileFetch),
    baseUrl: "http://localhost/"
  });
  assert.equal(volatileBoot.skippedDownload, false,
    "volatile Kernel registries are rebuilt from the package cache");
  assert.equal(volatileBoot.cachedArchives, true);
  assert.equal(volatileFetch.calls, 1,
    "a volatile store has no committed bootstrap marker and therefore performs initial provisioning");
  assert.equal(volatileEnv.core.installer.listPackages().filter(item => item.systemPackage).length, 16);

  const restoredManager = restored.core.installer.listPackages()
    .find(item => item.id === "com.system.app-manager");
  assert.equal(restoredManager.namespace, "apps");
  assert.equal(restoredManager.systemPackage, true);
  assert.equal(restoredManager.baseImage, true);
  assert.ok(restored.systemServices.listInstalledCodeFiles("com.system.app-manager")
    .includes("code/main.js"), "moved system package remains loadable after Kernel reconstruction");
  const session = restored.systemServices.processStart({
    appId: restoredManager.id, uid: "system", sandboxMode: "strict"
  });
  assert.equal(session.isPrivApp, false);
  assert.equal(restored.systemServices.grantCritical(session, "system.app-manager"), true,
    "trusted system identity and declared bootstrap capability survive namespace relocation and recovery");
});


test("boot rejects a cached BAP whose manifest does not match its repository cache key", async () => {
  const cache = memoryArchiveCache();
  const files = await Promise.all([
    readFile(resolve(prototypeRoot, "system-packages/com.system.installer.bap")),
    readFile(resolve(prototypeRoot, "system-packages/com.system.localization.bap"))
  ]);
  await cache.put("catalogue", JSON.parse(await readFile(resolve(prototypeRoot, "system-packages/index.json"), "utf8")));
  await cache.put("package:com.system.installer", {
    version: "0.2.3", filename: "com.system.installer.bap", bytes: new Uint8Array(files[1])
  });
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [] });
  await env.ready;
  const fetches = { calls: 0 };
  const result = await provisionSystemPackages({
    durableStore: new MemoryDurableStateStore(),
    installer: env.core.installer,
    appRegistry: env.modules.apps,
    systemServices: env.systemServices,
    archiveCache: cache,
    fetcher: repositoryFetcher(fetches),
    baseUrl: "http://localhost/"
  });
  assert.equal(result.packages.find(item => item.id === "com.system.installer")?.version, "0.2.5");
  assert.ok(fetches.calls >= 1, "mismatched cached installer must be downloaded again");
  const repaired = await cache.get("package:com.system.installer");
  assert.deepEqual(Array.from(repaired.bytes), Array.from(files[0]));
});

test("ordinary package installation cannot claim a signed system package role", async () => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    privilegedAppManifests: []
  });
  await env.ready;
  const bytes = await readFile(resolve(prototypeRoot, "system-packages/com.system.localization.bap"));
  const file = new File([bytes], "com.system.localization.bap");
  await assert.rejects(
    env.core.installer.install(file, true, { mode: "isolation", target: "priv-app" }),
    error => error.code === "EACCES"
  );
  const installed = await env.core.installer.installSystemPackage(file);
  assert.equal(installed.systemPackage, true);
  assert.equal(installed.namespace, "priv-app");
});


test("completed system images boot offline and never download packages implicitly", async () => {
  const systemCatalogue = JSON.parse(await readFile(resolve(prototypeRoot, "system-packages/index.json"), "utf8"));
  const repositoryCatalogue = JSON.parse(await readFile(resolve(prototypeRoot, "repository/index.json"), "utf8"));
  const archiveCache = memoryArchiveCache();
  await archiveCache.put("catalogue", systemCatalogue);

  const packageBytes = new Map();
  const records = [];
  for (const descriptor of systemCatalogue.packages) {
    const bytes = new Uint8Array(await readFile(resolve(prototypeRoot, "system-packages", descriptor.filename)));
    packageBytes.set(descriptor.id, bytes);
    await archiveCache.put("package:" + descriptor.id, {
      version: descriptor.version, filename: descriptor.filename, bytes
    });
    const { entries } = await readBapArchive(new Blob([bytes]));
    const manifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    records.push({
      id: descriptor.id, name: manifest.name, version: descriptor.version,
      systemPackage: true, baseImage: true, namespace: "priv-app", state: "installed"
    });
  }

  // Model the boot coordinator's package-store boundary. Kernel cryptographic
  // verification is covered by the signed-BAP installer tests; this fake only
  // records which archive revision the provisioner asks the installer to commit.
  const installer = {
    listPackages: () => records.map(record => ({ ...record })),
    async preview(file) {
      const { entries } = await readBapArchive(file);
      const manifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
      return { ...manifest, signaturePresent: entries.has("signature.sig"), signature: "test-envelope" };
    },
    async install() { throw new Error("Unexpected ordinary package install in system update fixture"); },
    async update(file) {
      const preview = await this.preview(file);
      const record = records.find(item => item.id === preview.id);
      if (!record) throw new Error("Unknown package in update fixture");
      record.version = preview.version;
      return { ...record };
    },
    async installSystemPackage(file) {
      const preview = await this.preview(file);
      const record = { id: preview.id, name: preview.name, version: preview.version,
        systemPackage: true, baseImage: true, namespace: "priv-app", state: "installed" };
      records.push(record);
      return { ...record };
    }
  };
  const appRegistry = {
    list: () => records.map(record => ({ ...record })),
    get: id => records.find(record => record.id === id) || null
  };
  const durableStore = new MemoryDurableStateStore();
  await durableStore.commit([{
    type: "put", key: "system/packages/bootstrap", value: {
      schema: "baklava-system-package-bootstrap-v2",
      packages: records.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);

  const installedInstaller = records.find(item => item.id === "com.system.installer");
  installedInstaller.version = "0.2.4";
  await archiveCache.put("package:com.system.installer", {
    version: "0.2.4", filename: "com.system.installer.bap",
    bytes: packageBytes.get("com.system.installer")
  });
  await durableStore.commit([{
    type: "put", key: "system/packages/bootstrap", value: {
      schema: "baklava-system-package-bootstrap-v2",
      packages: records.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);

  const installerDescriptor = repositoryCatalogue.packages.find(item => item.id === "com.system.installer");
  installerDescriptor.version = "0.2.5";
  installerDescriptor.filename = "com.system.installer-0.2.5.bap";
  installerDescriptor.url = "/system-packages/com.system.installer-0.2.5.bap";
  const sourceBytes = packageBytes.get("com.system.installer");
  const { entries: sourceEntries } = await readBapArchive(new Blob([sourceBytes]));
  const updatedEntries = new Map(sourceEntries);
  const updatedManifest = JSON.parse(new TextDecoder().decode(updatedEntries.get("manifest.json")));
  updatedManifest.version = "0.2.5";
  updatedEntries.set("manifest.json", JSON.stringify(updatedManifest, null, 2) + "\n");
  updatedEntries.set("signature.sig", JSON.stringify({
    algorithm: "Ed25519", publisher: "com.baklava.dev", key_id: "baklava-dev-local", signature: "fixture"
  }));
  const updatedArchive = createStoredZip(updatedEntries);

  const requests = [];
  const fetcher = async input => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.pathname === "/repository/index.json") {
      return new Response(JSON.stringify(repositoryCatalogue), { status: 200 });
    }
    if (url.pathname === installerDescriptor.url) {
      return new Response(new Uint8Array(await updatedArchive.arrayBuffer()), { status: 200 });
    }
    return new Response("Unexpected download: " + url.pathname, { status: 404 });
  };
  const result = await provisionSystemPackages({
    durableStore,
    installer,
    appRegistry,
    systemServices: { isPreinstallSuppressed: async () => false },
    archiveCache,
    fetcher,
    baseUrl: "http://localhost/"
  });

  assert.equal(result.offline, true);
  assert.equal(records.find(item => item.id === "com.system.installer")?.version, "0.2.4",
    "a newer repository version is not applied during normal boot");
  assert.deepEqual(requests, [], "a completed image makes zero network requests during boot");
  assert.equal((await archiveCache.get("package:com.system.installer"))?.version, "0.2.4",
    "the locally installed package remains unchanged until an explicit update");
});
