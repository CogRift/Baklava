import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { mountPermissions, permissionCatalogText } from "../priv-app/com.system.permissions/entry.js";
import { APP_PERMISSION_CATALOG } from "../modules/permissions-catalog.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { startDesignService } from "../priv-app/com.system.design/service.js";
import { startLocalizationService } from "../priv-app/com.system.localization/service.js";
import { createApplicationApi, APPLICATION_API_SURFACE_BINDER } from "../modules/application-api.js";
import { ensureSystemPermissions } from "../modules/system-permissions.js";
import { startSignedSystemProcess } from "./helpers/system-packages.js";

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
    this._text = "";
  }
  set textContent(value) { this._text = String(value ?? ""); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent || "").join(""); }
  append(...items) { for (const item of items) this.appendChild(item); }
  appendChild(item) { this.children.push(item); item.parentElement = this; return item; }
  replaceChildren(...items) { for (const child of this.children) child.parentElement = null; this.children = []; this._text = ""; this.append(...items); }
  remove() { const parent = this.parentElement; if (parent) { parent.children = parent.children.filter(item => item !== this); this.parentElement = null; } }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, callback) {
    const items = this.listeners.get(name) || [];
    items.push(callback); this.listeners.set(name, items);
  }
  removeEventListener(name, callback) {
    this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== callback));
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(item) { return item === this || this.children.some(child => child.contains?.(item)); }
  closest(selector) {
    if (selector === "[data-permission-toggle]" && this.dataset.permissionToggle) return this;
    if (selector === "button[data-component='Button'][data-action]" &&
        this.dataset.component === "Button" && this.dataset.action) return this;
    return this.parentElement?.closest?.(selector) || null;
  }
  dispatchClick(target) {
    const click = { target, isTrusted: true, preventDefault() {} };
    for (const listener of this.listeners.get("click") || []) listener(click);
    if (target?.dataset?.component === "Button" && target.dataset.action) {
      const event = { type: "baklava:design-action", detail: {
        action: target.dataset.action, appId: target.dataset.appId || "", originalEvent: click
      } };
      for (const listener of this.listeners.get("baklava:design-action") || []) listener(event);
    }
    if (target?.dataset?.nswitchOption === "true") {
      const event = { type: "baklava:design-nswitch", detail: {
        fieldKey: target.dataset.nswitchField, appId: target.dataset.appId,
        value: target.dataset.nswitchValue, originalEvent: click
      } };
      for (const listener of this.listeners.get("baklava:design-nswitch") || []) listener(event);
    }
  }
  findAll(predicate, result = []) {
    if (predicate(this)) result.push(this);
    for (const child of this.children) child.findAll?.(predicate, result);
    return result;
  }
}
class FakeDocument {
  constructor() { this.documentElement = { lang: "ru" }; this.defaultView = {}; }
  createElement(tagName) { return new FakeElement(tagName, this); }
  querySelector() { return null; }
}

test("Permissions catalog text accepts both locale maps and plain system strings", () => {
  for (const permission of APP_PERMISSION_CATALOG) {
    assert.equal(typeof permissionCatalogText(permission.label, "ru"), "string",
      permission.id + " label must always be render-safe");
    assert.equal(typeof permissionCatalogText(permission.label, "en"), "string",
      permission.id + " English label must always be render-safe");
    assert.equal(typeof permissionCatalogText(permission.description, "ru"), "string",
      permission.id + " description must always be render-safe");
    assert.equal(typeof permissionCatalogText(permission.description, "en"), "string",
      permission.id + " English description must always be render-safe");
  }
  assert.equal(permissionCatalogText("Install Kernel modules", "ru"), "Install Kernel modules");
  assert.equal(permissionCatalogText({ ru: "Камера", en: "Camera" }, "en"), "Camera");
});

test("Permission Center reads and revokes global system-package grants under the system UID", async () => {
  const documentRef = new FakeDocument();
  const env = createPrototypeEnvironment({ documentRef });
  await env.ready;

  async function startSystemApp(appId, start) {
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = await startSignedSystemProcess(env, appId, { processName: manifest.name });
    const dispose = await start({ core: env.core, session, systemServices: env.systemServices });
    return { session, dispose };
  }

  const disposers = [];
  try {
    const locale = await startSystemApp("com.system.localization", startLocalizationService);
    disposers.push(locale.dispose);
    const design = await startSystemApp("com.system.design", startDesignService);
    disposers.push(design.dispose);
    const permissions = await startSystemApp("com.system.permissions", startPermissionsService);
    disposers.push(permissions.dispose);

    const graphManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.dynarouter.ui");
    const graphSession = await startSignedSystemProcess(env, graphManifest.id, { processName: graphManifest.name });
    const ensureRequest = ensureSystemPermissions(
      env.core, graphSession, ["system-api.dynarouter.edit"],
      { timeoutMs: 1000, pollMs: 50 }
    );
    await new Promise(resolve => setTimeout(resolve, 25));
    const pending = await env.core.kernel.router.process(
      permissions.session, "system.permissions", { action: "pending" }
    );
    const editRequest = pending.find(item =>
      item.appId === graphManifest.id &&
      item.capability === "system-api.dynarouter.edit"
    );
    assert.ok(editRequest, "a base-image priv-app can enqueue its declared privileged permission");
    await env.core.kernel.router.process(permissions.session, "system.permissions", {
      action: "decide",
      requestId: editRequest.requestId,
      capability: editRequest.capability,
      approved: true
    });
    await ensureRequest;
    assert.equal(env.core.policy.check(graphSession, "system-api.dynarouter.edit"), true);

    const root = new FakeElement("div", documentRef);
    const dispose = await mountPermissions(root, {
      core: env.core,
      session: permissions.session
    });
    const pause = () => new Promise(resolve => setTimeout(resolve, 25));
    try {
      const inventory = await env.core.kernel.router.process(
        permissions.session, "system.permissions", { action: "snapshot" }
      );
      const editorRecord = inventory.apps.find(app => app.id === graphManifest.id);
      assert.equal(editorRecord.ownerUid, "system");
      assert.ok(inventory.grants.some(grant =>
        grant.appId === graphManifest.id &&
        grant.uid === "system" &&
        grant.capability === "system-api.dynarouter.edit"
      ));

      const select = root.findAll(element =>
        element.dataset.action === "select-app" && element.dataset.appId === graphManifest.id
      )[0];
      assert.ok(select, "base-image privileged app is listed in Permission Center");
      root.dispatchClick(select);
      await pause();

      let editSwitch = root.findAll(element =>
        element.dataset.permissionToggle === "true" &&
        element.dataset.permission === "system-api.dynarouter.edit"
      )[0];
      assert.ok(editSwitch, "privileged-only capability is rendered for an eligible package");
      assert.equal(editSwitch.dataset.uid, "system");
      assert.equal(editSwitch.disabled, false);
      assert.equal(editSwitch.getAttribute("aria-checked"), "true");

      root.dispatchClick(editSwitch);
      await pause();
      assert.equal(env.core.policy.check(graphSession, "system-api.dynarouter.edit"), false,
        "Permission Center revoke must target the system UID that owns the app session");

      editSwitch = root.findAll(element =>
        element.dataset.permissionToggle === "true" &&
        element.dataset.permission === "system-api.dynarouter.edit"
      )[0];
      root.dispatchClick(editSwitch);
      await pause();
      assert.equal(env.core.policy.check(graphSession, "system-api.dynarouter.edit"), true,
        "Permission Center grant must target the system UID that owns the app session");
    } finally {
      dispose();
    }
  } finally {
    for (const dispose of disposers.reverse()) await dispose?.();
  }
});

test("Permission Center boots and renders its application list without waiting for extra UI permissions", async () => {
  const documentRef = new FakeDocument();
  const env = createPrototypeEnvironment({ documentRef });
  await env.ready;

  async function startSystemApp(appId, start) {
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = await startSignedSystemProcess(env, appId, { processName: manifest.name });
    const dispose = await start({ core: env.core, session, systemServices: env.systemServices });
    return { session, dispose };
  }

  const disposers = [];
  try {
    const locale = await startSystemApp("com.system.localization", startLocalizationService);
    disposers.push(locale.dispose);
    const design = await startSystemApp("com.system.design", startDesignService);
    disposers.push(design.dispose);
    const permissions = await startSystemApp("com.system.permissions", startPermissionsService);
    disposers.push(permissions.dispose);

    const root = new FakeElement("div", documentRef);
    const dispose = await mountPermissions(root, {
      core: env.core,
      session: permissions.session
    });
    try {
      assert.equal(root.children.length, 1);
      assert.equal(root.dataset.designPlugin, "com.system.md3");
      assert.match(root.textContent, /Приложения/);
      assert.equal(env.kernel.hasGrant(permissions.session, "system.permissions"), true);
      assert.equal(env.kernel.hasGrant(permissions.session, "ui.design"), true);
      assert.equal(env.kernel.hasGrant(permissions.session, "system.localization"), true);
    } finally {
      dispose();
    }
  } finally {
    for (const dispose of disposers.reverse()) await dispose?.();
  }
});


test("Permissions UI exposes the five-level security switch and confirms elevated profiles through UX Service", async () => {
  const documentRef = new FakeDocument();
  const env = createPrototypeEnvironment({ documentRef });
  await env.ready;
  const disposers = [];
  async function startSystemApp(appId, start) {
    const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === appId);
    assert.ok(manifest, appId);
    const session = await startSignedSystemProcess(env, appId, { processName: manifest.name });
    const dispose = await start({ core: env.core, session, systemServices: env.systemServices });
    disposers.push(dispose);
    return session;
  }
  try {
    await startSystemApp("com.system.localization", startLocalizationService);
    await startSystemApp("com.system.design", startDesignService);
    const permissionsSession = await startSystemApp("com.system.permissions", startPermissionsService);
    const packageFile = await createDemoBap(env.systemServices, {
      id: "ui.security-switch.demo", name: "Security Switch Demo", requested: ["audio.out.speaker"]
    });
    const app = await env.core.installer.install(packageFile, true, {
      mode: "quarantine", distribution: "user", ownerUid: "local", privilegeLevel: "privileged",
      privilegeConfirmed: true
    });
    const oldSession = env.kernel.createSession({ appId: app.id, uid: "local" });

    const root = new FakeElement("div", documentRef);
    const applicationApi = createApplicationApi(env.core, {
      appId: "com.system.permissions", requestedCapabilities: ["ui.design"]
    });
    const uxSurface = applicationApi[APPLICATION_API_SURFACE_BINDER]({ root, session: permissionsSession });
    const ux = Object.freeze({
      openPopup: (tree, options) => uxSurface.openPopup(permissionsSession, tree, options),
      openDialog: (tree, options) => uxSurface.openDialog(permissionsSession, tree, options),
      updatePopup: (handle, tree) => uxSurface.updatePopup(permissionsSession, handle.id, tree),
      closePopup: handle => uxSurface.closePopup(permissionsSession, handle.id)
    });
    const dispose = await mountPermissions(root, { core: { ...env.core, ux }, session: permissionsSession });
    const pause = () => new Promise(resolve => setTimeout(resolve, 30));
    try {
      const select = root.findAll(element =>
        element.dataset.action === "select-app" && element.dataset.appId === app.id
      )[0];
      assert.ok(select);
      root.dispatchClick(select);
      await pause();

      const options = root.findAll(element => element.dataset.nswitchOption === "true");
      assert.equal(options.length, 5, "Quarantine, Isolation, Elevated, Root and System share one Design N-switch");
      assert.deepEqual(options.map(item => item.dataset.nswitchValue), ["quarantine", "isolation", "elevated", "root", "system"]);
      assert.equal(options.find(item => item.dataset.nswitchValue === "root").disabled, true,
        "Root requires the separate Root privilege level");
      assert.equal(options.find(item => item.dataset.nswitchValue === "system").disabled, true,
        "System requires a Root-level system-distributed package");

      root.dispatchClick(options.find(item => item.dataset.nswitchValue === "elevated"));
      await pause();
      const confirmation = root.findAll(element =>
        element.dataset.component === "Button" && element.dataset.action === "confirm-security-mode"
      )[0];
      if (!confirmation) console.log("DEBUG SECURITY POPUP", root.textContent, root.findAll(element => element.dataset?.action).map(item => ({action:item.dataset.action,tag:item.tagName})), root.findAll(element => element.className === "system-error").map(item => item.textContent));
      assert.ok(confirmation, "elevated mode opens a UX-owned modal flow with live action buttons");
      const dialog = root.findAll(element => element.className === "md3-dialog-surface")[0];
      assert.ok(dialog);
      assert.match(dialog.textContent, /автоматически выдаст приложению все запрошенные разрешения/i);

      root.dispatchClick(confirmation);
      await pause();
      assert.equal(env.core.installer.listPackages().find(item => item.id === app.id)?.installMode, "elevated");
      assert.throws(() => env.core.policy.check(oldSession, "audio.out.speaker"),
        error => error.code === "ESTALE", "old sessions are terminated when the profile changes");
      const nextSession = env.kernel.createSession({ appId: app.id, uid: "local" });
      assert.equal(nextSession.sandboxMode, "standard");
      assert.equal(env.core.policy.check(nextSession, "audio.out.speaker"), true);
      assert.equal(root.findAll(element => element.className === "md3-popup-host").length, 0,
        "the UX popup is closed before the refreshed app permissions view is rendered");
    } finally {
      dispose();
    }
  } finally {
    for (const dispose of disposers.reverse()) await dispose?.();
  }
});
