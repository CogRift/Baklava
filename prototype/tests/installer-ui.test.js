import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { mountInstaller } from "../priv-app/com.system.installer/entry.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { startDesignService } from "../priv-app/com.system.design/service.js";
import { startLocalizationService } from "../priv-app/com.system.localization/service.js";

async function installSystemPackage(env, appId) {
  const bytes = await readFile(new URL(`../system-packages/${appId}.bap`, import.meta.url));
  return env.core.installer.installSystemPackage(new Blob([bytes], { type: "application/vnd.baklava.app+zip" }));
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = new Map();
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.hidden = false;
    this.value = "";
    this.files = [];
    this._text = "";
    this.isConnected = false;
  }
  set textContent(value) {
    this._text = String(value ?? "");
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent || "").join("");
  }
  append(...items) { for (const item of items) this.appendChild(item); }
  appendChild(item) {
    this.children.push(item);
    item.parentElement = this;
    item.isConnected = true;
    return item;
  }
  replaceChildren(...items) {
    this.children = [];
    this._text = "";
    this.append(...items);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, callback) {
    const items = this.listeners.get(name) || [];
    items.push(callback);
    this.listeners.set(name, items);
  }
  removeEventListener(name, callback) {
    this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== callback));
  }
  remove() {
    this.parentElement?.children?.splice(this.parentElement.children.indexOf(this), 1);
    this.isConnected = false;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(item) { return item === this || this.children.some(child => child.contains?.(item)); }
  closest(selector) {
    for (let item = this; item; item = item.parentElement) {
      if (selector === "button[data-component='Button'][data-action]" &&
          item.tagName === "BUTTON" && item.dataset.component === "Button" && item.dataset.action) return item;
      if (selector === "[data-segment-field='namespace-filter'] [data-segment-value]" &&
          item.dataset.segmentValue && item.parentElement?.dataset?.segmentField === "namespace-filter") return item;
    }
    return null;
  }
  click() {}
}

class FakeDocument {
  constructor() {
    this.documentElement = { lang: "ru" };
    this.activeElement = null;
    this.defaultView = {
      confirm: () => false,
      location: { href: "http://127.0.0.1:8765/" },
      fetch: globalThis.fetch,
      File: globalThis.File
    };
  }
  createElement(tagName) { return new FakeElement(tagName, this); }
  querySelector() { return null; }
}

test("System Installer renders its package picker, security profile, destination and installed package list", async () => {
  const documentRef = new FakeDocument();
  const env = createPrototypeEnvironment({ documentRef });
  await env.ready;

  async function startSystemApp(appId, start) {
    await installSystemPackage(env, appId);
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = env.kernel.createSession({
      appId, uid: "system", userUid: "local",
      packageDistribution: "system", packageOwnerUid: "system", sandboxMode: "strict"
    });
    for (const capability of manifest.bootstrapCapabilities) {
      env.systemServices.grantCritical(session, capability);
    }
    const dispose = await start({
      core: env.core,
      session,
      systemServices: env.systemServices
    });
    return { session, dispose };
  }

  const disposers = [];
  try {
    const localization = await startSystemApp("com.system.localization", startLocalizationService);
    disposers.push(localization.dispose);
    const design = await startSystemApp("com.system.design", startDesignService);
    disposers.push(design.dispose);
    const manager = await startSystemApp("com.system.app-manager", startAppManagerService);
    disposers.push(manager.dispose);

    await installSystemPackage(env, "com.system.installer");
    const installerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.installer");
    const installerSession = env.kernel.createSession({
      appId: installerManifest.id, uid: "system", userUid: "local",
      packageDistribution: "system", packageOwnerUid: "system", sandboxMode: "strict"
    });
    for (const capability of installerManifest.bootstrapCapabilities) {
      env.systemServices.grantCritical(installerSession, capability);
    }
    assert.equal(env.kernel.hasGrant(installerSession, "system.app-manager"), true);

    const ordinaryPackage = await createDemoBap(env.systemServices, {
      id: "ui.move.ordinary",
      name: "Moveable ordinary package",
      requested: []
    });
    await env.core.installer.install(ordinaryPackage, true);
    const rootPackage = await createDemoBap(env.systemServices, {
      id: "ui.move.root",
      name: "Moveable root package",
      requested: []
    });
    await env.core.installer.install(rootPackage, true, {
      mode: "root", target: "priv-app", privilegeConfirmed: true
    });

    const root = new FakeElement("div", documentRef);
    const dispose = await mountInstaller(root, { core: env.core, session: installerSession });
    try {
      assert.equal(root.children.length, 2, "rendered surface plus hidden file input");
      assert.match(root.textContent, /Пакеты/);
      assert.match(root.textContent, /Добавить пакет/);
      assert.doesNotMatch(root.textContent, /Профиль установки|Режим безопасности|Куда установить/,
        "install settings stay hidden until a package is selected");
      assert.match(root.textContent, /Критический системный компонент/,
        "live system providers are visibly marked as protected");
      assert.match(root.textContent, /Application Manager Service/,
        "built-in system packages are shown in the same inventory");
      const mutableBaseImageCount = SYSTEM_PACKAGE_MANIFESTS.filter(item =>
        item.role !== "service" && item.role !== "permissions-manager" &&
        item.id !== "com.system.installer").length;
      const baseImageMoveButtons = (root.textContent.match(/Переместить к пользователю/g) || []).length;
      assert.equal(baseImageMoveButtons, mutableBaseImageCount,
        "only non-critical base-image UI packages expose move-to-user actions");
      assert.match(root.textContent, /Переместить в систему/,
        "ordinary User packages expose the move-to-System action");
    } finally {
      dispose();
    }
  } finally {
    for (const dispose of disposers.reverse()) await dispose?.();
  }
});


test("App Manager blocks mutations of live system providers to prevent self-invalidating sessions", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  await installSystemPackage(env, "com.system.app-manager");
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.app-manager");
  const session = env.kernel.createSession({
    appId: manifest.id, uid: "system", userUid: "local",
    packageDistribution: "system", packageOwnerUid: "system", sandboxMode: "strict"
  });
  for (const capability of manifest.bootstrapCapabilities) env.systemServices.grantCritical(session, capability);
  const dispose = await startAppManagerService({ core: env.core, session, systemServices: env.systemServices });
  try {
    const inventory = await env.core.kernel.router.process(session, "system.app-manager", {
      action: "list", offset: 0, limit: 48
    });
    const design = inventory.items.find(item => item.id === "com.system.design");
    assert.equal(design?.protected, true);
    await assert.rejects(env.core.kernel.router.process(session, "system.app-manager", {
      action: "move", appId: "com.system.design", target: "apps", confirmed: true
    }), error => error.code === "EPERM");
    await assert.rejects(env.core.kernel.router.process(session, "system.app-manager", {
      action: "uninstall", appId: "com.system.app-manager"
    }), error => error.code === "EPERM");
    const updateCandidate = await createDemoBap(env.systemServices, {
      id: "com.system.design", name: "Invalid live service replacement", version: "99.0.0", requested: []
    });
    await assert.rejects(env.core.kernel.router.process(session, "system.app-manager", {
      action: "update", file: updateCandidate, confirmed: true
    }), error => error.code === "EPERM");
  } finally {
    await dispose();
  }
});


function findElement(root, predicate) {
  const queue = [...(root.children || [])];
  while (queue.length) {
    const item = queue.shift();
    if (predicate(item)) return item;
    queue.push(...(item.children || []));
  }
  return null;
}

function dispatchRoot(root, type, target) {
  for (const listener of root.listeners.get(type) || []) {
    listener({ target, preventDefault() {}, dataTransfer: null });
  }
}

async function createInstallerHarness({ beforeMount, activity = { id: "main" }, intent = null } = {}) {
  const documentRef = new FakeDocument();
  const env = createPrototypeEnvironment({ documentRef });
  await env.ready;
  const disposers = [];
  async function startSystemApp(appId, start) {
    await installSystemPackage(env, appId);
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = env.kernel.createSession({
      appId, uid: "system", userUid: "local",
      packageDistribution: "system", packageOwnerUid: "system", sandboxMode: "strict"
    });
    for (const capability of manifest.bootstrapCapabilities) {
      env.systemServices.grantCritical(session, capability);
    }
    const result = await start({
      core: env.core, session, systemServices: env.systemServices
    });
    disposers.push(result);
    return session;
  }
  await startSystemApp("com.system.localization", startLocalizationService);
  await startSystemApp("com.system.design", startDesignService);
  const installerSession = await startSystemApp("com.system.app-manager", startAppManagerService);
  await installSystemPackage(env, "com.system.installer");
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.installer");
  const session = env.kernel.createSession({
    appId: manifest.id, uid: "system", userUid: "local",
    packageDistribution: "system", packageOwnerUid: "system", sandboxMode: "strict"
  });
  for (const capability of manifest.bootstrapCapabilities) env.systemServices.grantCritical(session, capability);
  const activityCalls = [];
  const activityCore = new Proxy(env.core, {
    get(target, key) {
      if (key === "activities") return Object.freeze({
        ...target.activities,
        startActivity: async request => { activityCalls.push(structuredClone(request)); return { windowId: "test-window", ...request }; }
      });
      return Reflect.get(target, key, target);
    }
  });
  await beforeMount?.({ env, session, documentRef });
  const root = new FakeElement("div", documentRef);
  const dispose = await mountInstaller(root, { core: activityCore, session, activity, intent });
  return {
    documentRef, env, root, installerSession: session, installerServiceSession: installerSession, activityCalls,
    async dispose() {
      dispose();
      for (const cleanup of disposers.reverse()) await cleanup?.();
    }
  };
}

test("App Manager serializes rapid search renders and preserves the newest filter state", async () => {
  const harness = await createInstallerHarness();
  try {
    const { root } = harness;
    const search = findElement(root, item => item.dataset?.graphField === "package-search");
    assert.ok(search, "package search field is rendered");

    search.value = "does-not-exist";
    dispatchRoot(root, "input", search);
    search.value = "com.system.app-manager";
    dispatchRoot(root, "input", search);
    await new Promise(resolve => setTimeout(resolve, 80));

    assert.match(root.textContent, /Application Manager Service/,
      "the last typed query wins after overlapping render requests");
    assert.doesNotMatch(root.textContent, /Ничего не найдено/,
      "an older queued filter must not overwrite the latest result");
  } finally {
    await harness.dispose();
  }
});

test("App Manager checks the live repository and applies a confirmed signed update", async () => {
  const harness = await createInstallerHarness();
  try {
    const { documentRef, env, root } = harness;
    const original = await createDemoBap(env.systemServices, {
      id: "ui.app-manager.update-test", name: "App Manager update test", version: "1.0.0", requested: []
    });
    await env.core.installer.install(original, true);

    const candidate = await createDemoBap(env.systemServices, {
      id: "ui.app-manager.update-test", name: "App Manager update test", version: "2.0.0", category: "other", requested: []
    });
    const catalogue = {
      schema: "baklava-bap-repository-v1",
      packages: [{
        id: "ui.app-manager.update-test", name: "App Manager update test",
        description: "Test update descriptor", category: "other", version: "2.0.0",
        filename: "ui.app-manager.update-test-2.0.0.bap",
        url: "/releases/ui.app-manager.update-test-2.0.0.bap",
        systemPackage: false
      }]
    };
    documentRef.defaultView.fetch = async url => {
      if (String(url).endsWith("/repository/index.json")) {
        return { ok: true, status: 200, json: async () => catalogue };
      }
      if (String(url).endsWith("/releases/ui.app-manager.update-test-2.0.0.bap")) {
        return { ok: true, status: 200, blob: async () => candidate };
      }
      return { ok: false, status: 404 };
    };

    const check = findElement(root, item => item.dataset?.action === "check-updates");
    assert.ok(check);
    dispatchRoot(root, "click", check);
    await new Promise(resolve => setTimeout(resolve, 100));

    const updateButton = findElement(root, item =>
      item.dataset?.action === "update-repository" && item.dataset?.appId === "ui.app-manager.update-test");
    assert.ok(updateButton, "newer catalogue version is exposed as an update action");
    dispatchRoot(root, "click", updateButton);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.match(root.textContent, /Обновить «App Manager update test» до 2\.0\.0\?/,
      "update is confirmed inside the app instead of using a blocked browser modal");

    const confirm = findElement(root, item => item.dataset?.action === "confirm-action");
    assert.ok(confirm);
    dispatchRoot(root, "click", confirm);
    await new Promise(resolve => setTimeout(resolve, 160));

    assert.equal(env.core.installer.listPackages().find(item =>
      item.id === "ui.app-manager.update-test")?.version, "2.0.0");
    assert.match(root.textContent, /Обновлено: App Manager update test 2\.0\.0\./);
  } finally {
    await harness.dispose();
  }
});

test("Installer can promote an already installed User app from Normal to Privileged without reinstalling its data", async () => {
  let packageFile;
  let installed;
  const harness = await createInstallerHarness({ beforeMount: async ({ env }) => {
    packageFile = await createDemoBap(env.systemServices, {
      id: "ui.privilege-profile.upgrade",
      name: "Privilege profile upgrade",
      version: "1.0.0",
      requested: ["system.app-inventory.read"]
    });
    installed = await env.core.installer.install(packageFile, true, {
      mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal"
    });
  } });
  try {
    const { env, root } = harness;
    assert.equal(installed.privilegeLevel, "normal");

    const fileInput = findElement(root, item => item.tagName === "INPUT" && item.type === "file");
    assert.ok(fileInput, "the package picker input is mounted");
    fileInput.files = [packageFile];
    for (const listener of fileInput.listeners.get("change") || []) listener();
    await new Promise(resolve => setTimeout(resolve, 70));

    const privilegeSelect = findElement(root, item => item.dataset?.graphField === "privilege-level");
    assert.ok(privilegeSelect, "the installed package profile selector is rendered");
    privilegeSelect.value = "privileged";
    dispatchRoot(root, "change", privilegeSelect);

    const updateButton = findElement(root, item => item.dataset?.action === "update-local");
    assert.ok(updateButton, "the existing package is correctly recognized as owned by the active user");
    dispatchRoot(root, "click", updateButton);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.match(root.textContent, /Профиль уже установленного приложения будет изменён/,
      "privilege elevation requires a separate confirmation");

    const confirm = findElement(root, item => item.dataset?.action === "confirm-action");
    assert.ok(confirm);
    dispatchRoot(root, "click", confirm);
    await new Promise(resolve => setTimeout(resolve, 100));

    const promoted = env.core.installer.listPackages("local").find(item => item.id === installed.id);
    assert.equal(promoted?.privilegeLevel, "privileged");
    assert.deepEqual(promoted?.requested, ["system.app-inventory.read"]);
    const session = env.systemServices.processStart({
      appId: installed.id, uid: "local", packageDistribution: "user", sandboxMode: "standard"
    });
    assert.equal(env.kernel.requestGrant(session, "system.app-inventory.read").status, "pending");
  } finally {
    await harness.dispose();
  }
});

test("App Manager always releases its repository-check lock after a fetch failure", async () => {
  const harness = await createInstallerHarness();
  try {
    const { documentRef, root } = harness;
    documentRef.defaultView.fetch = async () => { throw new Error("offline-for-test"); };
    const check = findElement(root, item => item.dataset?.action === "check-updates");
    assert.ok(check);
    dispatchRoot(root, "click", check);
    await new Promise(resolve => setTimeout(resolve, 100));

    const retry = findElement(root, item => item.dataset?.action === "check-updates");
    assert.ok(retry);
    assert.equal(retry.disabled, false, "the check button is re-enabled after a failure");
    assert.equal(retry.textContent, "Проверить обновления");
    assert.match(root.textContent, /Не удалось проверить обновления: offline-for-test/);
  } finally {
    await harness.dispose();
  }
});


test("Installer Store opens the package details Activity with the selected package ID", async () => {
  const packageFile = await createDemoBap({ signDemoPackage: async () => "fixture" }, {
    id: "store.details.sample",
    name: "Store Details Sample",
    version: "1.0.0",
    category: "productivity",
    requested: []
  });
  const harness = await createInstallerHarness({
    activity: { id: "store" },
    beforeMount: async ({ documentRef }) => {
      documentRef.defaultView.fetch = async url => {
        if (String(url).endsWith("/repository/index.json")) return {
          ok: true,
          status: 200,
          json: async () => ({
            schema: "baklava-bap-repository-v1",
            packages: [{
              id: "store.details.sample", name: "Store Details Sample",
              description: "A package used to validate the details screen.",
              category: "productivity", version: "1.0.0",
              filename: "store.details.sample-1.0.0.bap",
              url: "/releases/store.details.sample-1.0.0.bap",
              systemPackage: false
            }]
          })
        };
        if (String(url).endsWith("/releases/store.details.sample-1.0.0.bap")) return {
          ok: true, status: 200, blob: async () => packageFile
        };
        return { ok: false, status: 404 };
      };
    }
  });
  try {
    const { root, activityCalls } = harness;
    assert.match(root.textContent, /Store Details Sample/);
    assert.match(root.textContent, /Магазин приложений/);
    assert.match(root.textContent, /Менеджер/);
    const details = findElement(root, item => item.dataset?.action === "view-app" &&
      item.dataset?.appId === "store.details.sample");
    assert.ok(details, "the Store entry exposes a separate Details Activity action");
    dispatchRoot(root, "click", details);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(activityCalls, [{
      appId: "com.system.installer",
      activityId: "details",
      distribution: "system",
      ownerUid: "system",
      data: { packageId: "store.details.sample" }
    }]);
  } finally {
    await harness.dispose();
  }
});


test("Installer Store downloads and installs an ordinary signed BAP into the active user's distribution", async () => {
  const harness = await createInstallerHarness({
    activity: { id: "store" },
    beforeMount: async ({ env, documentRef }) => {
      const candidate = await createDemoBap(env.systemServices, {
        id: "store.install.user-sample", name: "Store User Sample", version: "2.0.0",
        category: "productivity", requested: []
      });
      documentRef.defaultView.fetch = async url => {
        if (String(url).endsWith("/repository/index.json")) return {
          ok: true, status: 200,
          json: async () => ({ schema: "baklava-bap-repository-v1", packages: [{
            id: "store.install.user-sample", name: "Store User Sample",
            description: "A regular application from the catalogue.", category: "productivity",
            version: "2.0.0", filename: "store.install.user-sample-2.0.0.bap",
            url: "/releases/store.install.user-sample-2.0.0.bap", systemPackage: false
          }] })
        };
        if (String(url).endsWith("/releases/store.install.user-sample-2.0.0.bap")) return {
          ok: true, status: 200, blob: async () => candidate
        };
        return { ok: false, status: 404 };
      };
    }
  });
  try {
    const { env, root } = harness;
    const install = findElement(root, item => item.dataset?.action === "store-install" &&
      item.dataset?.appId === "store.install.user-sample");
    assert.ok(install);
    dispatchRoot(root, "click", install);
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.match(root.textContent, /Скачать и установить «Store User Sample» версии 2\.0\.0/);
    const confirm = findElement(root, item => item.dataset?.action === "confirm-action");
    assert.ok(confirm);
    dispatchRoot(root, "click", confirm);
    await new Promise(resolve => setTimeout(resolve, 180));

    const installed = env.core.installer.listPackages("local").find(item =>
      item.id === "store.install.user-sample");
    assert.equal(installed?.version, "2.0.0");
    assert.equal(installed?.distribution, "user");
    assert.equal(installed?.ownerUid, "local");
    assert.equal(installed?.category, "productivity",
      "the category is stored in the signed BAP manifest and recovered by Kernel");
    assert.match(root.textContent, /Установлено: Store User Sample 2\.0\.0/);
  } finally {
    await harness.dispose();
  }
});


test("Installer Store installs a signed System BAP through the dedicated Kernel system-package path", async () => {
  const harness = await createInstallerHarness({
    activity: { id: "store" },
    beforeMount: async ({ env, documentRef }) => {
      const candidate = await createDemoBap(env.systemServices, {
        id: "store.install.system-sample", name: "Store System Sample", version: "1.0.0",
        category: "system", requested: [],
        system: { role: "service", bootstrapCapabilities: [], bootOrder: 900, serviceExport: "startStoreSample" }
      });
      documentRef.defaultView.fetch = async url => {
        if (String(url).endsWith("/repository/index.json")) return {
          ok: true, status: 200,
          json: async () => ({ schema: "baklava-bap-repository-v1", packages: [{
            id: "store.install.system-sample", name: "Store System Sample",
            description: "A signed package for the shared System distribution.", category: "system",
            version: "1.0.0", filename: "store.install.system-sample-1.0.0.bap",
            url: "/system-packages/store.install.system-sample.bap", systemPackage: true
          }] })
        };
        if (String(url).endsWith("/system-packages/store.install.system-sample.bap")) return {
          ok: true, status: 200, blob: async () => candidate
        };
        return { ok: false, status: 404 };
      };
    }
  });
  try {
    const { env, root } = harness;
    const install = findElement(root, item => item.dataset?.action === "store-install" &&
      item.dataset?.appId === "store.install.system-sample");
    assert.ok(install);
    dispatchRoot(root, "click", install);
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.match(root.textContent, /область «Системные»/);
    const confirm = findElement(root, item => item.dataset?.action === "confirm-action");
    assert.ok(confirm);
    dispatchRoot(root, "click", confirm);
    await new Promise(resolve => setTimeout(resolve, 180));

    const installed = env.core.installer.listPackages("local").find(item =>
      item.id === "store.install.system-sample");
    assert.equal(installed?.version, "1.0.0");
    assert.equal(installed?.distribution, "system");
    assert.equal(installed?.ownerUid, "system");
    assert.equal(installed?.systemPackage, true);
    assert.equal(installed?.category, "system");
    assert.match(root.textContent, /будет зарегистрирован оболочкой после перезапуска системы/);
  } finally {
    await harness.dispose();
  }
});


test("Installer Details Activity renders the package information from the shared catalogue", async () => {
  const harness = await createInstallerHarness({
    activity: { id: "details" },
    intent: { data: { packageId: "store.details.direct" } },
    beforeMount: async ({ documentRef }) => {
      documentRef.defaultView.fetch = async url => String(url).endsWith("/repository/index.json")
        ? { ok: true, status: 200, json: async () => ({
            schema: "baklava-bap-repository-v1",
            packages: [{
              id: "store.details.direct", name: "Direct Details Sample",
              description: "Description visible on its own Activity screen.",
              category: "development", version: "1.4.0",
              filename: "store.details.direct-1.4.0.bap",
              url: "/releases/store.details.direct-1.4.0.bap", systemPackage: false
            }]
          }) }
        : { ok: false, status: 404 };
    }
  });
  try {
    assert.match(harness.root.textContent, /О приложении/);
    assert.match(harness.root.textContent, /Direct Details Sample/);
    assert.match(harness.root.textContent, /Description visible on its own Activity screen/);
    assert.match(harness.root.textContent, /Разработка/);
    assert.match(harness.root.textContent, /Магазин/);
    assert.match(harness.root.textContent, /Менеджер/);
  } finally {
    await harness.dispose();
  }
});
