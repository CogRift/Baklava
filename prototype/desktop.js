import { createPrototypeEnvironment } from "./bootstrap.js?v=0.8.7";
import { mountGraphEditor } from "./priv-app/com.system.dynarouter.ui/entry.js";
import { mountPermissions } from "./priv-app/com.system.permissions/entry.js";
import { mountSettings } from "./priv-app/com.system.settings/entry.js";
import { mountWindows } from "./priv-app/com.system.windows/entry.js";
import { mountInstaller } from "./priv-app/com.system.installer/entry.js";

import { startLocalizationService } from "./priv-app/com.system.localization/service.js";
import { startDesignService } from "./priv-app/com.system.design/service.js";
import { startWindowManagerService } from "./priv-app/com.system.window-manager/service.js";
import { startAppManagerService } from "./priv-app/com.system.app-manager/service.js";
import { startPermissionsService } from "./priv-app/com.system.permissions/service.js";
import { startNetworkService } from "./priv-app/com.system.network/service.js";
import { startCacheService } from "./priv-app/com.system.cache/service.js";
import { createApplicationApi } from "./modules/application-api.js?v=0.8.4";
import { mountPermissionPrompts } from "./modules/permission-prompts.js?v=0.8.4";
import { provisionPreinstalledApps } from "./modules/preinstalled-apps.js?v=0.8.4";
import { SYSTEM_IMAGE_PACKAGES } from "./modules/system-image-packages.js?v=0.8.4";
import { PRIV_APP_MANIFESTS } from "./modules/priv-app-manifests.js?v=0.9.5";
import {
  createApplicationApiShape, mountSandboxedApplication
} from "./modules/application-sandbox.js?v=0.9.0";

const env = createPrototypeEnvironment({
  preinstalledAppIds: SYSTEM_IMAGE_PACKAGES.map(item => item.id)
});
await env.ready;
const { core, kernel, systemServices } = env;
const { windows, apps: appRegistry } = env.modules;

// §40: make the volatile HTTP fallback explicit instead of silently appearing durable.
if (!env.durableStore.persistent) {
  const notice = document.createElement("div");
  notice.className = "storage-mode-notice";
  notice.setAttribute("role", "status");
  const label = document.createElement("span");
  label.textContent = "Временное хранилище: приложения не сохранятся после перезапуска. Для постоянной установки откройте HTTPS.";
  const link = document.createElement("a");
  link.href = "https://" + location.hostname + ":8766/";
  link.textContent = "Открыть HTTPS";
  notice.append(label, link);
  document.querySelector(".system-status-bar")?.append(notice);
}

// Signed third-party apps receive only the ordinary application API. Privileged
// system registries, installer controls, Window Manager and boot services stay
// in the desktop/supervisor realm and are exposed through capability-checked routes.

const serviceDefinitions = [
  ["com.system.localization", ["system.localization"], startLocalizationService],
  ["com.system.design", ["ui.design", "system.ui-design"], startDesignService],
  ["com.system.window-manager", ["system.window-manager"], startWindowManagerService],
  ["com.system.app-manager", ["system.app-manager"], startAppManagerService],
  ["com.system.permissions", ["system.permissions"], startPermissionsService],
  ["com.system.network", ["system.network"], startNetworkService],
  ["com.system.cache", ["system.cache"], startCacheService]
];

const serviceDisposers = [];
for (const [appId, capabilities, start] of serviceDefinitions) {
  const session = kernel.createSession({
    appId,
    uid: "system",
    sandboxMode: "strict"
  });
  for (const capability of capabilities) systemServices.grantCritical(session, capability);
  const dispose = await start({
    core, session,
    windows: appId === "com.system.window-manager" ? windows : undefined,
    systemServices: ["com.system.app-manager", "com.system.permissions"].includes(appId)
      ? systemServices : undefined
  });
  if (typeof dispose === "function") serviceDisposers.push(dispose);
}

const applicationDefinitions = [
  {
    manifest: {
      id: "com.system.dynarouter.ui",
      name: "Редактор графов",
      version: "0.3.0",
      requested: ["system-api.dynarouter.read", "system-api.dynarouter.edit", "ui.design", "system.localization"]
    },
    mount: mountGraphEditor
  },
  {
    manifest: {
      id: "com.system.windows",
      name: "Окна",
      version: "0.2.0",
      requested: ["system.window-manager", "ui.design", "system.localization"]
    },
    mount: mountWindows
  },
  {
    manifest: {
      id: "com.system.permissions",
      name: "Разрешения",
      version: "0.2.0",
      requested: ["system.permissions", "ui.design", "system.localization"]
    },
    mount: mountPermissions
  },
  {
    manifest: {
      id: "com.system.settings",
      name: "Параметры системы",
      version: "0.2.0",
      requested: ["system.window-manager", "system.ui-design", "ui.design", "system.localization"]
    },
    mount: mountSettings
  },
  {
    manifest: {
      id: "com.system.installer",
      name: "Установщик",
      version: "0.2.0",
      requested: ["system.app-manager", "ui.design", "system.localization"]
    },
    mount: mountInstaller
  }
];

const appSessions = new Map();
for (const app of applicationDefinitions) {
  const session = kernel.createSession({
    appId: app.manifest.id,
    uid: "system",
    sandboxMode: "strict"
  });
  const trustedManifest = PRIV_APP_MANIFESTS.find(item => item.id === app.manifest.id);
  for (const capability of trustedManifest?.bootstrapCapabilities || []) {
    systemServices.grantCritical(session, capability);
  }
  appSessions.set(app.manifest.id, session);
  windows.registerApp(app.manifest, (root, context) =>
    app.mount(root, { ...context, core, session })
  );
}

const permissionPromptSession = appSessions.get("com.system.permissions");

// TEMPORARY DEBUG API — remove after the permission/RTOS watchdog issue is fixed.
// Both operations use the ordinary Kernel Router permission service. The "allow"
// helper can decide only an existing pending request; it cannot manufacture grants.
async function debugDecidePermission(requestId, approved) {
  if (typeof requestId !== "string" || !requestId) {
    throw new TypeError("A pending permission requestId is required");
  }
  const pending = await core.kernel.router.process(
    permissionPromptSession, "system.permissions", { action: "pending" }
  );
  const request = pending.find(item => item.requestId === requestId);
  if (!request) throw new Error("Pending permission request not found: " + requestId);
  const result = await core.kernel.router.process(
    permissionPromptSession,
    "system.permissions",
    {
      action: "decide",
      requestId: request.requestId,
      capability: request.capability,
      approved: approved === true
    }
  );
  const expected = approved === true ? "granted" : "denied";
  if (result?.status !== expected) {
    throw new Error("Kernel did not confirm the permission decision");
  }
  return { ...result, requestId: request.requestId, appId: request.appId };
}

const permissionDebugApi = Object.freeze({
  async request(appId, capability, scope = {}) {
    if (typeof appId !== "string" || !appId) {
      throw new TypeError("Application ID is required");
    }
    if (typeof capability !== "string" || !capability) {
      throw new TypeError("Permission capability is required");
    }
    const session = appSessions.get(appId);
    if (!session) throw new Error("Application session not found: " + appId);
    // This is the same unprivileged Policy API exposed to applications.
    return core.policy.request(session, capability, scope);
  },
  pending() {
    return core.kernel.router.process(
      permissionPromptSession, "system.permissions", { action: "pending" }
    );
  },
  allow(requestId) {
    return debugDecidePermission(requestId, true);
  },
  deny(requestId) {
    return debugDecidePermission(requestId, false);
  }
});
if (new URLSearchParams(location.search).get("debugPermissions") === "1") {
  window.BaklavaPermissionDebug = permissionDebugApi;
  window.baklavaRequestPermission = (...args) => permissionDebugApi.request(...args);
  window.baklavaAllowPermission = requestId => permissionDebugApi.allow(requestId);
  window.baklavaDenyPermission = requestId => permissionDebugApi.deny(requestId);
  console.warn(
    "[Baklava TEMP DEBUG] Permission helpers enabled:",
    "baklavaRequestPermission(appId, capability, scope),",
    "BaklavaPermissionDebug.pending(), baklavaAllowPermission(requestId), baklavaDenyPermission(requestId)"
  );
}
const disposePermissionPrompts = mountPermissionPrompts(
  document.querySelector("#system-permission-overlay"),
  { core, session: permissionPromptSession }
);

document.querySelectorAll("[data-launch]").forEach(button => {
  button.addEventListener("click", () => {
    const appId = button.dataset.launch;
    const session = appSessions.get(appId);
    if (session) windows.launch(appId, { core, session });
  });
});

// Installed .bap applications join the desktop launcher only after Kernel has
// committed their package. Their entry source is fetched through the trusted
// system.app-manager Router endpoint, never from a host filesystem path.
const installedLauncher = document.querySelector("#installed-app-launcher");
const installedAppInstances = new Map();
const registeringInstalledApps = new Set();

async function registerInstalledApp(record) {
  if (installedAppInstances.has(record.id) || registeringInstalledApps.has(record.id)) return;
  registeringInstalledApps.add(record.id);
  try {
  const session = kernel.createSession({
    appId: record.id,
    uid: "local",
    sandboxMode: "standard",
    isPrivApp: record.namespace === "priv-app"
  });
  appSessions.set(record.id, session);
  const applicationApi = createApplicationApi(core, { appId: session.appId });
  const applicationApiShape = createApplicationApiShape(applicationApi);
  const manifest = { id: record.id, name: record.name, version: record.version };
  windows.registerApp(manifest, async (root, context) => {
    const installerSession = appSessions.get("com.system.installer");
    const modulePaths = await core.kernel.router.process(
      installerSession,
      "system.app-manager",
      { action: "list-modules", appId: record.id }
    );
    const modules = {};
    for (const path of modulePaths) {
      modules[path] = await core.kernel.router.process(
        installerSession,
        "system.app-manager",
        { action: "read-module", appId: record.id, path }
      );
    }
    let styles = "";
    try {
      styles = await core.kernel.router.process(
        installerSession,
        "system.app-manager",
        { action: "read-asset", appId: record.id, path: "assets/style.css" }
      );
    }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    return mountSandboxedApplication({
      root, api: applicationApi, session, modules, entry: record.entry, styles,
      apiShape: applicationApiShape,
      windowId: context.windowId, onError: context.onError
    });
  });

  let tile = null;
  if (record.desktop !== false) {
    tile = document.createElement("button");
    tile.className = "launcher-tile launcher-tile--installed";
    tile.type = "button";
    tile.dataset.installedApp = record.id;
    tile.title = record.id;
    const icon = document.createElement("span");
    icon.className = "launcher-icon";
    icon.textContent = record.id.includes("redteam") ? "⚔" :
      record.id.includes("permission-center") ? "✓" :
      record.id.includes("permission") ? "◇" :
      record.id.includes("probe") ? "⌕" : "▣";
    const label = document.createElement("span");
    label.className = "launcher-label";
    label.textContent = record.name;
    tile.append(icon, label);
    tile.addEventListener("click", () => {
      windows.launch(record.id);
    });
    installedLauncher?.append(tile);
  }
  installedAppInstances.set(record.id, { session, tile });
  } finally {
    registeringInstalledApps.delete(record.id);
  }
}

function unregisterInstalledApp(record) {
  windows.unregisterApp(record.id);
  installedAppInstances.get(record.id)?.tile?.remove();
  installedAppInstances.delete(record.id);
  appSessions.delete(record.id);
}

const handleInstalledAppEvent = event => {
  if (event.type === "installed") {
    registerInstalledApp(event.app).catch(error =>
      console.error("Could not register installed app on desktop", event.app.id, error)
    );
  } else if (event.type === "moved" || event.type === "updated") {
    unregisterInstalledApp(event.app);
    registerInstalledApp(event.app).catch(error =>
      console.error("Could not re-register changed app on desktop", event.app.id, error)
    );
  } else if (event.type === "uninstalled") {
    unregisterInstalledApp(event.app);
  }
};
const unsubscribeInstalledApps = appRegistry.subscribe(handleInstalledAppEvent);

let installedSyncBusy = false;
async function syncInstalledApps() {
  if (installedSyncBusy) return;
  installedSyncBusy = true;
  try {
    const records = appRegistry.list();
    const currentIds = new Set(records.map(record => record.id));
    for (const record of records) {
      try { await registerInstalledApp(record); }
      catch (error) {
        console.error("Installed application could not be attached to the desktop; continuing:", record.id, error);
      }
    }
    for (const [appId] of installedAppInstances) {
      if (!currentIds.has(appId)) {
        try { unregisterInstalledApp({ id: appId }); }
        catch (error) { console.error("Could not detach removed application:", appId, error); }
      }
    }
  } catch (error) {
    console.error("Installed-app registry synchronization failed", error);
  } finally {
    installedSyncBusy = false;
  }
}
// Provisioning is deliberately detached from desktop boot. A bad package must
// not delay or abort the shell; each package has its own failure boundary.
void provisionPreinstalledApps({
  packages: SYSTEM_IMAGE_PACKAGES,
  appRegistry,
  installer: core.installer,
  isSuppressed: systemServices.isPreinstallSuppressed,
  onPackageError: ({ item, error }) => console.error(
    "Preinstalled application was skipped; desktop remains available:", item?.id, error
  )
}).then(results => {
  console.info("System image BAP provisioning report", results.map(item => ({
    id: item.id, version: item.version, skipped: item.skipped === true,
    failed: item.failed === true, unchanged: item.unchanged === true
  })));
  return syncInstalledApps();
}).catch(error => {
  // Catalogue/service wiring errors are also non-fatal to the desktop runtime.
  console.error("Preinstalled app manager unavailable; continuing without provisioning", error);
});
await syncInstalledApps();
// Listing is authoritative; polling also covers installs made by another trusted
// system component when optional AppManager event subscriptions are unavailable.
const installedAppsSyncTimer = setInterval(syncInstalledApps, 1000);

document.querySelector("[data-home]")?.addEventListener("click", () => {
  document.querySelectorAll("[data-window-id]").forEach(element => { element.hidden = true; });
});
document.querySelector("[data-clock]").textContent =
  new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" }).format(new Date());

const graphSession = appSessions.get("com.system.dynarouter.ui");
windows.launch("com.system.dynarouter.ui", { core, session: graphSession });

window.addEventListener("beforeunload", () => {
  disposePermissionPrompts?.();
  clearInterval(installedAppsSyncTimer);
  unsubscribeInstalledApps();
  for (const dispose of serviceDisposers.reverse()) {
    try {
      const result = dispose();
      if (result && typeof result.then === "function") {
        result.catch(error => console.error("System service shutdown failed", error));
      }
    } catch (error) {
      console.error("System service shutdown failed", error);
    }
  }
});
