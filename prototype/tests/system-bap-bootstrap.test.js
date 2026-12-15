import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { provisionSystemPackages } from "../modules/system-package-boot.js";
import { createStoredZip, readBapArchive } from "../modules/bap-archive.js";
import { buildDesktopAppInventory } from "../modules/desktop-launcher.js";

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
    const pathname = decodeURIComponent(url.pathname);
    const prototypeIndex = pathname.indexOf("/prototype/");
    const localPath = prototypeIndex >= 0 ? pathname.slice(prototypeIndex + "/prototype".length) : pathname;
    const path = resolve(prototypeRoot, "." + localPath);
    try {
      const bytes = await readFile(path);
      return new Response(bytes, { status: 200 });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  };
}

test("production Kernel starts without phantom preinstalled system-package records", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  assert.deepEqual(env.core.installer.listPackages().filter(item => item.baseImage), [],
    "trusted package manifests define authorization policy, not preinstalled package records");
});

test("first boot downloads signed system BAPs, installs them into the shared system distribution, then boots only from durable packages", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: durableStore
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
  assert.ok(progressEvents.some(event => event.packageStage === "verifying" && event.packageId));
  assert.ok(progressEvents.some(event => event.packageStage === "installing" && event.packageId));
  assert.ok(progressEvents.some(event => event.percent >= 84));
  assert.ok(progressEvents.every((event, index) => index === 0 || event.percent >= progressEvents[index - 1].percent),
    "boot progress is monotonic across package install stages");
  assert.equal(firstFetch.calls, 21,
    "one repository request plus one download for each of the 20 system packages");

  const packages = env.core.installer.listPackages().filter(item => item.systemPackage === true);
  assert.equal(packages.length, 20);
  assert.ok(packages.every(item => item.baseImage === true && item.distribution === "system" &&
    item.ownerUid === "system" && item.distribution === "system"));
  for (const item of packages) {
    assert.equal(item.bootstrapCapabilities?.includes("input.events") ?? false, false,
      item.id + " must not bootstrap global input access");
    assert.equal(item.autoGrantedCapabilities?.includes("input.events") ?? false, true,
      item.id + " receives the app-local input baseline through its install profile");
  }
  assert.ok(packages.some(item => item.id === "com.system.process-monitor" &&
    item.system.role === "service-ui" &&
    item.system.serviceExport === "startProcessMonitorService" &&
    item.system.uiExport === "mountResourceMonitor" &&
    item.system.workerEntry === "code/worker.js" &&
    item.system.uiMode === "worker-vdom"));
  const expectedSystemShortcuts = [
    "com.system.dynarouter.ui",
    "com.system.installer",
    "com.system.permissions",
    "com.system.process-monitor",
    "com.system.root",
    "com.system.root-console",
    "com.system.settings",
    "com.system.volume",
    "com.system.windows"
  ];
  const systemDesktopApps = buildDesktopAppInventory({
    installedApps: [],
    trustedSystemApps: packages.filter(item => typeof item.system?.uiExport === "string"),
    userUid: "local"
  });
  assert.deepEqual(systemDesktopApps.map(item => item.id).sort(), [...expectedSystemShortcuts].sort(),
    "every screen-bearing system UI package is a shortcut, while both desktop providers and service-only packages are excluded");
  for (const appId of expectedSystemShortcuts) {
    const record = packages.find(item => item.id === appId);
    assert.equal(record?.activities?.find(activity => activity.id === "main")?.screen, true,
      appId + " must have a real screen-bearing main Activity");
    assert.equal(record?.desktop, true,
      appId + " must explicitly enable its desktop shortcut in the signed BAP manifest");
    assert.equal(record?.icon, null,
      "an icon asset is optional; the desktop provider renders its fallback icon");
  }
  for (const appId of ["com.system.desktop.grid", "com.system.desktop.compact"]) {
    const provider = packages.find(item => item.id === appId);
    assert.equal(provider?.desktop, false,
      appId + " must explicitly disable an ordinary desktop shortcut");
    assert.equal(provider?.activities?.find(activity => activity.id === "main")?.screen, true,
      "a desktop provider is a screen even though it has no ordinary shortcut");
    assert.equal(provider?.defaultRoles?.includes("desktop"), true,
      "only declared desktop providers may claim the desktop default role");
  }
  for (const appId of ["com.system.app-manager", "com.system.cache", "com.system.design",
    "com.system.defaults", "com.system.localization", "com.system.network", "com.system.window-manager"]) {
    const service = packages.find(item => item.id === appId);
    assert.equal(service?.desktop, false,
      appId + " has no UI entry point and therefore must not advertise a desktop icon");
    assert.equal(service?.activities?.length, 0,
      "service-only system packages must not receive synthetic screen Activities");
  }
  assert.equal(systemDesktopApps.some(item => item.id === "com.system.desktop.grid" ||
    item.id === "com.system.desktop.compact"), false,
  "desktop providers must never become ordinary app shortcuts");

  const graphEditorPackage = packages.find(item => item.id === "com.system.dynarouter.ui");
  assert.equal(graphEditorPackage?.version, "0.3.20");
  const processMonitorPackage = packages.find(item => item.id === "com.system.process-monitor");
  assert.equal(processMonitorPackage?.version, "0.2.6");
  const rootConsolePackage = packages.find(item => item.id === "com.system.root-console");
  assert.equal(rootConsolePackage?.version, "0.2.6");
  assert.equal(rootConsolePackage?.system?.workerEntry, "code/worker.js",
    "Root Console command source must be shipped as a signed system Worker entry");
  const resetPackage = packages.find(item => item.id === "com.system.root");
  assert.equal(resetPackage?.name, "Reset");
  assert.equal(resetPackage?.version, "0.1.1");
  assert.equal(resetPackage?.desktop, true);
  const volumePackage = packages.find(item => item.id === "com.system.volume");
  assert.equal(volumePackage?.version, "0.1.8");
  assert.equal(volumePackage?.system?.uiExport, "mountVolumePanel");
  assert.ok(volumePackage?.activities?.some(activity => activity.id === "main"));
  assert.equal(volumePackage?.desktop, true,
    "desktop shortcut eligibility is normalized from the manifest default, not an implicit provider namespace");
  assert.equal(volumePackage?.activities?.[0]?.screen, true);
  assert.equal(volumePackage?.defaultRoles?.includes("desktop") ?? false, false,
    "desktop:true advertises a shortcut; it must not claim the system desktop-provider role");
  assert.equal(volumePackage?.system?.role, "ui");
  assert.equal(volumePackage?.activities?.[0]?.id, "main");
  const settingsPackage = packages.find(item => item.id === "com.system.settings");
  assert.equal(settingsPackage?.version, "0.1.7");
  assert.equal(settingsPackage?.activities?.find(activity => activity.id === "main")?.screen, true,
    "Settings must expose its UI entry as a desktop-launchable screen");
  for (const capability of ["system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"]) {
    assert.ok(settingsPackage.bootstrapCapabilities.includes(capability),
      "signed Settings BAP must bootstrap " + capability);
  }
  const windowsPackage = packages.find(item => item.id === "com.system.windows");
  assert.equal(windowsPackage?.version, "0.1.5");
  assert.equal(windowsPackage?.activities?.find(activity => activity.id === "main")?.screen, true,
    "Window Manager UI must expose its UI entry as a desktop-launchable screen");
  for (const capability of ["system.window-manager", "ui.design", "system.localization"]) {
    assert.ok(windowsPackage.bootstrapCapabilities.includes(capability),
      "signed Window Manager UI BAP must bootstrap " + capability);
  }

  const appManagerRecord = packages.find(item => item.id === "com.system.app-manager");
  assert.equal(appManagerRecord?.version, "0.2.10",
    "App Manager must be rebuilt whenever its trusted service API changes");
  const appManagerService = await env.systemServices.readInstalledModule(
    "com.system.app-manager", "code/priv-app/com.system.app-manager/service.js"
  );
  assert.match(appManagerService, /case "security-profile"/,
    "the installed App Manager service must expose the explicit security-profile action");

  const installerRecord = packages.find(item => item.id === "com.system.installer");
  assert.equal(installerRecord?.version, "0.2.17");
  assert.equal(installerRecord?.desktop, true,
    "System Installer must remain discoverable as a desktop-launched application");
  assert.equal(installerRecord?.activities?.find(activity => activity.id === "main")?.screen, true,
    "System Installer's main activity must stay a visible screen after packaging");
  const installerSession = env.systemServices.processStart({
    appId: installerRecord.id, uid: "system", sandboxMode: "strict"
  });
  for (const capability of installerRecord.bootstrapCapabilities) {
    assert.equal(env.systemServices.grantCritical(installerSession, capability), true);
  }
  assert.equal(env.kernel.hasGrant(installerSession, "system.app-manager"), true);
  assert.equal(installerRecord.requested.includes("input.events"), true,
    "an app may request the input capability when it needs it");
  assert.throws(() => env.systemServices.grantCritical(installerSession, "input.events"),
    error => error?.code === "EACCES",
    "even a signed system app cannot receive input access through the bootstrap authority");
  assert.equal(env.kernel.hasGrant(installerSession, "input.events"), true,
    "the app-local baseline exists independently of bootstrap authority");

  const permissionPackage = packages.find(item => item.id === "com.system.permissions");
  assert.equal(permissionPackage?.version, "0.2.11",
    "the permissions BAP revision must advance when its packaged source or locale inventory changes");
  assert.equal(permissionPackage?.activities?.find(activity => activity.id === "main")?.screen, true,
    "Permissions UI must expose its main screen independently from its background service");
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
  assert.match(await env.systemServices.readInstalledModule(
    "com.system.installer", "code/main.js"
  ), /mountInstaller/);

  const marker = await durableStore.get("system/packages/bootstrap-v9");
  assert.equal(marker.schema, "baklava-system-package-bootstrap-v9");
  assert.equal(marker.packages.length, 20);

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



  await restored.core.installer.uninstall("com.system.localization", "system", "system", true);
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
  assert.equal(volatileEnv.core.installer.listPackages().filter(item => item.systemPackage).length, 20);

  const restoredManager = restored.core.installer.listPackages()
    .find(item => item.id === "com.system.app-manager");
  assert.equal(restoredManager.distribution, "system");
  assert.equal(restoredManager.distribution, "system");
  assert.equal(restoredManager.ownerUid, "system");
  assert.equal(restoredManager.systemPackage, true);
  assert.equal(restoredManager.baseImage, true);
  assert.ok(restored.systemServices.listInstalledCodeFiles("com.system.app-manager")
    .includes("code/main.js"), "system package remains loadable after Kernel reconstruction");
  const session = restored.systemServices.processStart({
    appId: restoredManager.id, uid: "system", sandboxMode: "strict"
  });
  assert.equal(session.isPrivApp, true);
  assert.equal(session.packagePrivilegeLevel, "privileged");
  assert.equal(restored.systemServices.grantCritical(session, "system.app-manager"), true,
    "trusted system identity, independent privilege level and declared bootstrap capability survive recovery");
});


test("boot rejects a cached BAP whose manifest does not match its repository cache key", async () => {
  const cache = memoryArchiveCache();
  const files = await Promise.all([
    readFile(resolve(prototypeRoot, "packages/system/com.system.installer.bap")),
    readFile(resolve(prototypeRoot, "packages/system/com.system.localization.bap"))
  ]);
  await cache.put("catalogue", JSON.parse(await readFile(resolve(prototypeRoot, "packages/system/index.json"), "utf8")));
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
  assert.equal(result.packages.find(item => item.id === "com.system.installer")?.version, "0.2.17");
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
  const bytes = await readFile(resolve(prototypeRoot, "packages/system/com.system.localization.bap"));
  const file = new File([bytes], "com.system.localization.bap");
  await assert.rejects(
    env.core.installer.install(file, true, { mode: "isolation", distribution: "system" }),
    error => error.code === "EACCES"
  );
  const installed = await env.core.installer.installSystemPackage(file);
  assert.equal(installed.systemPackage, true);
  assert.equal(installed.distribution, "system");
  assert.equal(installed.distribution, "system");
  assert.equal(installed.ownerUid, "system");
});


test("base-image revision migrates an existing v3 install by fetching only the new signed Volume package", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({
    documentRef: null, durableStateStore: durableStore, privilegedAppManifests: []
  });
  await env.ready;
  const catalogue = JSON.parse(await readFile(resolve(prototypeRoot, "packages/system/index.json"), "utf8"));
  const legacyPackages = catalogue.packages.filter(item => item.id !== "com.system.volume");
  for (const descriptor of legacyPackages) {
    const bytes = await readFile(resolve(prototypeRoot, "packages/system", descriptor.filename));
    await env.core.installer.installSystemPackage(new File([bytes], descriptor.filename));
  }
  await durableStore.commit([{
    type: "put", key: "system/packages/bootstrap-v3", value: {
      schema: "baklava-system-package-bootstrap-v3",
      packages: legacyPackages.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);

  const requests = [];
  const fetcher = async input => {
    const url = new URL(input);
    requests.push(url.pathname);
    const path = url.pathname === "/prototype/packages/repository/index.json"
      ? resolve(prototypeRoot, "packages/repository/index.json")
      : resolve(prototypeRoot, "." + url.pathname.replace(/^\/prototype/, ""));
    try { return new Response(await readFile(path), { status: 200 }); }
    catch { return new Response("Not found", { status: 404 }); }
  };
  const result = await provisionSystemPackages({
    durableStore,
    installer: env.core.installer,
    appRegistry: env.modules.apps,
    systemServices: env.systemServices,
    archiveCache: memoryArchiveCache(),
    fetcher,
    baseUrl: "http://localhost/"
  });
  assert.equal(result.packages.length, 20);
  assert.ok(result.packages.some(item => item.id === "com.system.volume" && item.version === "0.1.8"));
  assert.deepEqual(requests, [
    "/prototype/packages/repository/index.json",
    "/prototype/packages/system/com.system.volume.bap"
  ], "existing signed packages are reused; only the new system package is downloaded");
  const marker = await durableStore.get("system/packages/bootstrap-v9");
  assert.equal(marker.schema, "baklava-system-package-bootstrap-v9");
  assert.equal(marker.packages.length, 20);
});

test("an existing signed system image is incrementally migrated when a new UX service is added", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({
    documentRef: null, durableStateStore: durableStore, privilegedAppManifests: []
  });
  await env.ready;
  const catalogue = JSON.parse(await readFile(resolve(prototypeRoot, "packages/system/index.json"), "utf8"));
  const previousPackages = catalogue.packages.filter(item => item.id !== "com.system.ux");
  for (const descriptor of previousPackages) {
    const bytes = await readFile(resolve(prototypeRoot, "packages/system", descriptor.filename));
    await env.core.installer.installSystemPackage(new File([bytes], descriptor.filename));
  }
  await durableStore.commit([{
    type: "put", key: "system/packages/bootstrap-v9", value: {
      schema: "baklava-system-package-bootstrap-v9",
      packages: previousPackages.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);
  const requests = [];
  const fetcher = async input => {
    const url = new URL(input);
    requests.push(url.pathname);
    const path = url.pathname === "/prototype/packages/repository/index.json"
      ? resolve(prototypeRoot, "packages/repository/index.json")
      : resolve(prototypeRoot, "." + url.pathname.replace(/^\/prototype/, ""));
    try { return new Response(await readFile(path), { status: 200 }); }
    catch { return new Response("Not found", { status: 404 }); }
  };
  const result = await provisionSystemPackages({
    durableStore, installer: env.core.installer, appRegistry: env.modules.apps,
    systemServices: env.systemServices, archiveCache: memoryArchiveCache(), fetcher,
    baseUrl: "http://localhost/"
  });
  assert.equal(result.packages.length, 20);
  assert.ok(result.packages.some(item => item.id === "com.system.ux" && item.version === "0.1.9"));
  assert.deepEqual(requests, ["/prototype/packages/repository/index.json", "/prototype/packages/system/com.system.ux.bap"],
    "an old image downloads only the missing UX service and reuses every existing signed package");
});

test("completed system images boot offline and never download packages implicitly", async () => {
  const systemCatalogue = JSON.parse(await readFile(resolve(prototypeRoot, "packages/system/index.json"), "utf8"));
  const repositoryCatalogue = JSON.parse(await readFile(resolve(prototypeRoot, "packages/repository/index.json"), "utf8"));
  const archiveCache = memoryArchiveCache();
  await archiveCache.put("catalogue", systemCatalogue);

  const packageBytes = new Map();
  const records = [];
  for (const descriptor of systemCatalogue.packages) {
    const bytes = new Uint8Array(await readFile(resolve(prototypeRoot, "packages/system", descriptor.filename)));
    packageBytes.set(descriptor.id, bytes);
    await archiveCache.put("package:" + descriptor.id, {
      version: descriptor.version, filename: descriptor.filename, bytes
    });
    const { entries } = await readBapArchive(new Blob([bytes]));
    const manifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    records.push({
      id: descriptor.id, name: manifest.name, version: descriptor.version,
      systemPackage: true, baseImage: true, distribution: "system", distribution: "system", ownerUid: "system", state: "installed"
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
        systemPackage: true, baseImage: true, distribution: "system", distribution: "system", ownerUid: "system", state: "installed" };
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
    type: "put", key: "system/packages/bootstrap-v9", value: {
      schema: "baklava-system-package-bootstrap-v9",
      packages: records.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);

  // The installed image and its cache match the current signed base image.
  // Only the user-facing repository catalogue is advanced below.
  await durableStore.commit([{
    type: "put", key: "system/packages/bootstrap-v9", value: {
      schema: "baklava-system-package-bootstrap-v9",
      packages: records.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);

  const installerDescriptor = repositoryCatalogue.packages.find(item => item.id === "com.system.installer");
  installerDescriptor.version = "0.2.18";
  installerDescriptor.filename = "com.system.installer-0.2.18.bap";
  installerDescriptor.url = "../system/com.system.installer-0.2.18.bap";
  const sourceBytes = packageBytes.get("com.system.installer");
  const { entries: sourceEntries } = await readBapArchive(new Blob([sourceBytes]));
  const updatedEntries = new Map(sourceEntries);
  const updatedManifest = JSON.parse(new TextDecoder().decode(updatedEntries.get("manifest.json")));
  updatedManifest.version = "0.2.18";
  updatedEntries.set("manifest.json", JSON.stringify(updatedManifest, null, 2) + "\n");
  updatedEntries.set("signature.sig", JSON.stringify({
    algorithm: "Ed25519", publisher: "com.baklava.dev", key_id: "baklava-dev-local", signature: "fixture"
  }));
  const updatedArchive = createStoredZip(updatedEntries);

  const requests = [];
  const fetcher = async input => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.pathname === "/prototype/packages/repository/index.json") {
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
  assert.equal(records.find(item => item.id === "com.system.installer")?.version, "0.2.17",
    "a newer repository version is not applied during normal boot");
  assert.deepEqual(requests, [], "a completed image makes zero network requests during boot");
  assert.equal((await archiveCache.get("package:com.system.installer"))?.version, "0.2.17",
    "the locally installed package remains unchanged until an explicit update");
});

test("signed system package bootstrap resolves every BAP below a GitHub Pages project-site path", async () => {
  const durableStore = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({
    documentRef: null, durableStateStore: durableStore, privilegedAppManifests: []
  });
  await env.ready;

  const requests = [];
  const fetcher = async input => {
    requests.push(new URL(input).pathname);
    return repositoryFetcher()(input);
  };
  const result = await provisionSystemPackages({
    durableStore,
    installer: env.core.installer,
    appRegistry: env.modules.apps,
    systemServices: env.systemServices,
    archiveCache: memoryArchiveCache(),
    fetcher,
    baseUrl: "https://pages.example/Baklava/"
  });

  assert.equal(result.packages.length, 20);
  assert.equal(requests.length, 21);
  assert.equal(requests[0], "/Baklava/prototype/packages/repository/index.json");
  assert.ok(requests.slice(1).every(path => path.startsWith("/Baklava/prototype/packages/system/")));
  assert.ok(result.packages.every(record => record.systemPackage === true && record.baseImage === true));
});
