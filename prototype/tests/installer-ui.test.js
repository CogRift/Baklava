import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { mountInstaller } from "../priv-app/com.system.installer/entry.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { startDesignService } from "../priv-app/com.system.design/service.js";
import { startLocalizationService } from "../priv-app/com.system.localization/service.js";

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
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = env.kernel.createSession({
      appId, uid: "system", sandboxMode: "strict"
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

    const installerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.installer");
    const installerSession = env.kernel.createSession({
      appId: installerManifest.id, uid: "system", sandboxMode: "strict"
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
      const baseImageMoveButtons = (root.textContent.match(/Переместить в \/apps/g) || []).length;
      assert.equal(baseImageMoveButtons, mutableBaseImageCount + 1,
        "only non-critical base-image UI packages expose move actions");
      assert.match(root.textContent, /Переместить в \/priv-app/,
        "ordinary packages expose the move-to-priv-app action");
      assert.match(root.textContent, /Переместить в \/apps/,
        "root-profile packages also expose the move-to-apps action");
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
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.app-manager");
  const session = env.kernel.createSession({ appId: manifest.id, uid: "system", sandboxMode: "strict" });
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

async function createInstallerHarness({ beforeMount } = {}) {
  const documentRef = new FakeDocument();
  const env = createPrototypeEnvironment({ documentRef });
  await env.ready;
  const disposers = [];
  async function startSystemApp(appId, start) {
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = env.kernel.createSession({
      appId, uid: "system", sandboxMode: "strict"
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
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.installer");
  const session = env.kernel.createSession({ appId: manifest.id, uid: "system", sandboxMode: "strict" });
  for (const capability of manifest.bootstrapCapabilities) env.systemServices.grantCritical(session, capability);
  await beforeMount?.({ env, session });
  const root = new FakeElement("div", documentRef);
  const dispose = await mountInstaller(root, { core: env.core, session });
  return {
    documentRef, env, root, installerSession: session, installerServiceSession: installerSession,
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
      id: "ui.app-manager.update-test", name: "App Manager update test", version: "2.0.0", requested: []
    });
    const catalogue = {
      schema: "baklava-bap-repository-v1",
      packages: [{
        id: "ui.app-manager.update-test", version: "2.0.0",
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
