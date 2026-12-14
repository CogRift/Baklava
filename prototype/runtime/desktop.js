import { createPrototypeEnvironment } from "./bootstrap.js?v=0.9.51";
import { createApplicationApi } from "../modules/application-api.js?v=0.8.18";
import { mountPermissionPrompts } from "../modules/permission-prompts.js?v=0.8.7";
import {
  createApplicationApiShape, mountSandboxedApplication
} from "../modules/application-sandbox.js?v=0.9.29";
import { provisionSystemPackages } from "../modules/system-package-boot.js?v=0.1.20";
import { provisionStarterUserApps } from "../modules/starter-app-boot.js?v=0.1.2";
import { createSystemPackageRuntime, estimatePackageMemoryBudget } from "../modules/system-package-runtime.js?v=0.2.1";
import { createRegistrationCoordinator } from "../modules/registration-coordinator.js?v=0.1.1";
import { createSystemAppProcessRegistry } from "../modules/system-app-processes.js?v=0.1.0";
import { ActivityManager } from "../modules/activity-manager.js?v=0.1.10";
import { createBackgroundActivityManager } from "../modules/background-activities.js?v=0.1.0";
import { loadPackageLocalization } from "../modules/localization.js?v=0.1.1";
import { checkBootDependencies, runBootTasks } from "../modules/boot-orchestrator.js?v=0.1.1";
import { createInstalledPackageSourceCache } from "../modules/installed-package-cache.js?v=0.1.0";
import { getSystemAppIcon } from "../modules/system-app-icons.js";
import { buildDesktopAppInventory, findDesktopApp } from "../modules/desktop-launcher.js?v=0.1.2";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { WebAudioSpeaker } from "../modules/speaker.js?v=0.1.1";
import { AudioProcessor } from "../modules/audio-dsp.js?v=0.1.1";
import { AudioMixer } from "../modules/audio-mixer.js?v=0.1.1";

const reportBoot = progress => window.BaklavaBoot?.update(progress);
reportBoot({ phase: "kernel", percent: 3, title: "Запуск ядра", detail: "Создание системного окружения" });

// Production system applications are provisioned exclusively from pinned, signed BAPs.
// Do not seed legacy manifest-only placeholders into the installed-app registry:
// they collide with the signed packages that replace those placeholders at boot.
let env;
try {
  env = createPrototypeEnvironment({ privilegedAppManifests: [] });
  await env.ready;
} catch (initialKernelError) {
  console.error("Persistent Kernel initialization failed; attempting volatile recovery", initialKernelError);
  window.BaklavaBoot?.warn?.([{
    id: "kernel-persistent-state",
    message: "Не удалось инициализировать постоянное хранилище. Выполняется повторный запуск с временным хранилищем: " + String(initialKernelError?.message || initialKernelError)
  }]);
  try {
    env = createPrototypeEnvironment({
      privilegedAppManifests: [],
      durableStateStore: new MemoryDurableStateStore()
    });
    await env.ready;
    window.BaklavaBoot?.warn?.([{
      id: "kernel-volatile-state",
      message: "Ядро запущено с временным хранилищем. Изменения и данные приложений не переживут перезагрузку."
    }]);
  } catch (recoveryError) {
    window.BaklavaBoot?.degrade?.(recoveryError, "kernel", "Не удалось инициализировать ядро даже в восстановительном режиме");
    throw recoveryError;
  }
}
reportBoot({ phase: "kernel", percent: 7, title: "Ядро готово", detail: "Системное окружение запущено" });
const { core, kernel, systemServices, systemSession } = env;

// Native audio devices are owned by the Kernel, never by an application realm.
// Every frame still traverses the applied Router ExecutionGraph and the caller's
// exact audio.out.speaker grant before reaching the system mixer and speaker.
const systemSpeaker = new WebAudioSpeaker({ sampleRate: 48000 });
const systemAudioProcessor = new AudioProcessor();
const AUDIO_SETTINGS_KEY = "baklava.system.audio-mixer.v1";
let savedAudioSettings = null;
try { savedAudioSettings = JSON.parse(localStorage.getItem(AUDIO_SETTINGS_KEY) || "null"); } catch {}
const systemAudioMixer = new AudioMixer({
  speaker: systemSpeaker,
  initialState: savedAudioSettings,
  onChange: settings => {
    try { localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(settings)); } catch {}
  }
});
await core.router.attach(systemSession, "audio.fx.process", {
  stateless: true, process: frame => systemAudioProcessor.process(frame)
});
await core.router.attach(systemSession, "audio.out.speaker", {
  stateless: true,
  process: (frame, context) => systemAudioMixer.process(frame, {
    ...context,
    authorize: category =>
      kernel.hasGrant(context.session, "audio.out.speaker", { path: "audio.out.speaker" }) &&
      (category === "media" ||
        kernel.hasGrant(context.session, category === "notification" ? "audio.out.notification" : "audio.out.alarm",
          { path: category === "notification" ? "audio.out.notification" : "audio.out.alarm" }))
  }),
  onRouteDisabled: () => systemSpeaker.stop(),
  terminate: reason => { if (reason === "desktop_shutdown") void systemSpeaker.close(); }
});
await core.router.attach(systemSession, "system.audio-mixer", {
  stateless: false,
  process: (request, context) => {
    if (context.session?.appId !== "com.system.volume") {
      throw Object.assign(new Error("Only the system Volume activity may control the audio mixer"), { code: "EACCES" });
    }
    if (request?.action === "snapshot") return systemAudioMixer.snapshot();
    if (request?.action === "set-app-volume") return systemAudioMixer.setAppVolume(request.appId, request.volume);
    if (request?.action === "set-channel-volume") return systemAudioMixer.setChannelVolume(request.category, request.volume);
    throw Object.assign(new Error("Unknown audio mixer operation"), { code: "EINVAL" });
  }
});
window.addEventListener("pagehide", () => { void systemSpeaker.close(); }, { once: true });
const { windows, apps: appRegistry } = env.modules;

if (!env.durableStore.persistent) {
  const notice = document.createElement("div");
  notice.className = "storage-mode-notice";
  notice.setAttribute("role", "status");
  const label = document.createElement("span");
  label.textContent = "Временное хранилище · данные приложений не сохраняются после перезапуска.";
  const link = document.createElement("a");
  link.href = "https://" + location.hostname + ":8766/";
  link.textContent = "Открыть HTTPS";
  notice.append(label, link);
  document.querySelector(".system-status-bar")?.append(notice);
}

// Install/verify signed system BAPs before starting any system service or UI.
let systemBoot;
try {
  systemBoot = await provisionSystemPackages({
    durableStore: env.durableStore,
    installer: core.installer,
    appRegistry,
    systemServices,
    baseUrl: document.baseURI,
    fetcher: globalThis.fetch.bind(globalThis),
    onProgress: reportBoot
  });
} catch (error) {
  // A damaged or incomplete image must not prevent every surviving component
  // from starting. Keep the error visible in the boot report and use committed BAPs.
  console.error("System package provisioning degraded; continuing with installed packages", error);
  reportBoot({ phase: "packages", percent: 82, title: "Частичный запуск", detail: "Не все пакеты удалось подготовить: " + String(error?.message || error) });
  let installedPackages = [];
  try { installedPackages = core.installer.listPackages(); }
  catch (registryError) {
    console.error("Installed system package registry is unavailable", registryError);
    window.BaklavaBoot?.warn?.([{ id: "system-package-registry", message: String(registryError?.message || registryError) }]);
  }
  systemBoot = { degraded: true, packages: installedPackages.filter(record => record.systemPackage === true) };
}
const systemRecords = (Array.isArray(systemBoot.packages) ? systemBoot.packages : [])
  .filter(record => record.systemPackage === true && record.baseImage === true && record.system)
  .sort((a, b) => a.system.bootOrder - b.system.bootOrder || a.id.localeCompare(b.id));
if (!systemRecords.length) {
  window.BaklavaBoot?.warn?.([{
    id: "system-package-image",
    message: "Нет доступных подписанных системных пакетов. Продолжается запуск пустой системной оболочки."
  }]);
}
if (systemBoot.degraded) {
  reportBoot({ phase: "services", percent: 83, title: "Восстановительный запуск", detail: "Используются доступные подписанные системные пакеты" });
  window.BaklavaBoot?.warn?.([{ id: "system-packages", message: "Не все системные пакеты удалось подготовить; запуск продолжается на доступном наборе." }]);
}
else reportBoot({ phase: "services", percent: 85, title: "Развёртывание системных служб", detail: "Подготовка подписанных компонентов ядра" });

const packageMemoryBudget = () => estimatePackageMemoryBudget();
let systemPackageRuntime;
try {
  systemPackageRuntime = createSystemPackageRuntime({
    systemServices, documentRef: document, memoryBudget: packageMemoryBudget
  });
} catch (error) {
  window.BaklavaBoot?.warn?.([{ id: "system-package-runtime", message: "Не удалось инициализировать загрузчик системных пакетов: " + String(error?.message || error) }]);
  systemPackageRuntime = Object.freeze({
    async load() { throw Object.assign(new Error("System package runtime is unavailable"), { code: "ENOTCONN" }); },
    async prepare() { return { prepared: false, reason: "runtime_unavailable" }; },
    trim() { return { entries: 0, bytes: 0, budgetBytes: 0 }; },
    purge() { return { entries: 0, bytes: 0, budgetBytes: 0 }; },
    status() { return { entries: 0, bytes: 0, budgetBytes: 0 }; }
  });
}
let installedPackageCache;
try {
  installedPackageCache = createInstalledPackageSourceCache({
    systemServices, memoryBudget: packageMemoryBudget
  });
} catch (error) {
  window.BaklavaBoot?.warn?.([{ id: "installed-package-cache", message: "Кэш модулей приложений отключён: " + String(error?.message || error) }]);
  installedPackageCache = Object.freeze({
    async load() { throw Object.assign(new Error("Installed package loader is unavailable"), { code: "ENOTCONN" }); },
    async prepare() { return { prepared: false, reason: "runtime_unavailable" }; },
    invalidate() {}, trim() {}, purge() {}
  });
}
async function loadSystemPackage(appId, entryPath) {
  return systemPackageRuntime.load(appId, entryPath);
}

let activateDesktopHandler = async appId => {
  throw Object.assign(new Error("Desktop host is not ready to activate " + String(appId)), { code: "EAGAIN" });
};
const desktopHost = Object.freeze({ activate: appId => activateDesktopHandler(appId) });

const serviceDisposers = [];
const serviceSessions = new Map();
const serviceHandles = new Map();
const serviceStartPromises = new Map();
const serviceFailures = new Map();
const appSessions = new Map();
const systemAppProcesses = createSystemAppProcessRegistry({
  systemServices,
  getParentSession: appId => serviceSessions.get(appId)
});

// Package service entry points are independent of their UI entry points. Only
// the two boot-critical services start now; every other service is loaded when
// the first feature that needs it is actually opened.
const serviceRecords = systemRecords.filter(item => typeof item.system.serviceExport === "string");
const serviceById = new Map(serviceRecords.map(record => [record.id, record]));
const serviceDependencies = {
  "com.system.design": ["com.system.animation"],
  "com.system.ux": ["com.system.design"],
  "com.system.permissions": ["com.system.localization"]
};
const uiServiceDependencies = {
  "com.system.installer": ["com.system.app-manager", "com.system.design", "com.system.localization"],
  "com.system.dynarouter.ui": ["com.system.design", "com.system.network", "com.system.localization"],
  "com.system.settings": ["com.system.design", "com.system.window-manager", "com.system.localization"],
  "com.system.windows": ["com.system.window-manager", "com.system.design", "com.system.localization"],
  "com.system.root-console": ["com.system.design", "com.system.localization"],
  "com.system.permissions": ["com.system.permissions", "com.system.design", "com.system.localization"],
  "com.system.process-monitor": ["com.system.process-monitor"]
};

let serviceBootProgress = 0;
let serviceTasks = serviceRecords.map(record => ({
  id: record.id,
  dependsOn: (serviceDependencies[record.id] || []).filter(dependency => serviceRecords.some(item => item.id === dependency)),
  recover: async () => {
    try { systemPackageRuntime.purge(); } catch {}
    try { installedPackageCache.invalidate(record.id); } catch {}
  },
  run: async () => {
    const session = systemServices.processStart({
      appId: record.id,
      uid: "system",
      userUid: "local",
      sandboxMode: "strict",
      processName: record.name + " · service",
      processKind: "system-service",
      processRole: "system-service",
      args: { packageVersion: record.version, systemPackage: true }
    });
    let loadedPackage = null;
    try {
      loadedPackage = await loadSystemPackage(record.id, "code/priv-app/" + record.id + "/service.js");
      const start = loadedPackage.module[record.system.serviceExport];
      if (typeof start !== "function") {
        throw new Error("System service export is missing: " + record.id + "#" + record.system.serviceExport);
      }
      for (const capability of record.bootstrapCapabilities || []) {
        systemServices.grantCritical(session, capability);
      }
      const serviceContext = { core, session, windows, systemServices, desktopHost };
      if (record.id === "com.system.animation") {
        const view = document.defaultView;
        serviceContext.animationHost = {
          requestRender: processIds => core.design.refreshAnimationFrames(processIds),
          requestAnimationFrame: view?.requestAnimationFrame?.bind(view),
          cancelAnimationFrame: view?.cancelAnimationFrame?.bind(view),
          prefersReducedMotion: () => view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true
        };
      }
      const serviceHandle = await start(serviceContext);
      const dispose = typeof serviceHandle === "function" ? serviceHandle : serviceHandle?.dispose;
      if (typeof dispose !== "function") throw new Error("System service did not return a disposer: " + record.id);
      serviceHandles.set(record.id, serviceHandle);
      serviceSessions.set(record.id, session);
      serviceDisposers.push(async () => {
        serviceHandles.delete(record.id);
        try { await dispose(); }
        finally { await loadedPackage.release(); }
      });
      return { session, started: true };
    } catch (error) {
      try { await loadedPackage?.release?.(); } catch {}
      try { systemServices.processTerminate(session, "service_boot_failed"); } catch {}
      throw error;
    }
  }
}));

// Validate dependencies before startup. A malformed dependency graph is itself
// degraded metadata, not a reason to block every unrelated system component.
try {
  checkBootDependencies(serviceTasks);
} catch (error) {
  window.BaklavaBoot?.warn?.([{ id: "system-service-dependency-graph", message: "Повреждён граф зависимостей служб; компоненты будут запускаться независимо: " + String(error?.message || error) }]);
  serviceTasks = serviceTasks.map(task => ({ ...task, dependsOn: [] }));
}

async function ensureSystemService(appId) {
  const record = serviceById.get(appId);
  if (!record) throw new Error("Required system service package is unavailable: " + appId);
  if (serviceSessions.has(appId)) return serviceSessions.get(appId);
  let pending = serviceStartPromises.get(appId);
  if (!pending) {
    pending = (async () => {
      const dependencies = await Promise.allSettled((serviceDependencies[appId] || []).map(ensureSystemService));
      for (const result of dependencies) {
        if (result.status === "rejected") {
          window.BaklavaBoot?.warn?.([{ id: "dependency:" + appId, message: "Не удалось инициализировать зависимую службу; выполняется изолированный запуск " + appId + ": " + String(result.reason?.message || result.reason) }]);
        }
      }
      const task = serviceTasks.find(item => item.id === appId);
      const result = await runBootTasks([{ ...task, dependsOn: [] }], {
        retries: 2,
        continueOnDependencyFailure: true,
        onState: state => reportBoot({
          phase: "desktop",
          percent: 99,
          title: "Запуск компонента",
          progressLabel: record.name,
          detail: state.state === "retrying" ? "Повторная инициализация" : "Загрузка службы"
        })
      });
      const failure = result.errors[0];
      if (failure) throw failure.error;
      serviceFailures.delete(appId);
      return serviceSessions.get(appId) || null;
    })();
    serviceStartPromises.set(appId, pending);
    pending.catch(error => {
      serviceFailures.set(appId, error);
      serviceStartPromises.delete(appId);
    });
  }
  return pending;
}

const criticalServiceIds = ["com.system.localization", "com.system.animation", "com.system.design", "com.system.permissions", "com.system.defaults"]
  .filter(id => serviceById.has(id));
const criticalTasks = serviceTasks.filter(task => criticalServiceIds.includes(task.id));
let criticalBoot;
try {
  criticalBoot = await runBootTasks(criticalTasks, {
  retries: 2,
  continueOnDependencyFailure: true,
  onState: state => {
    reportBoot({
      phase: "services",
      percent: 85 + (serviceBootProgress++ / Math.max(1, criticalTasks.length * 2)) * 7,
      title: state.state === "ready" ? "Системная среда готова" : "Запуск системной среды",
      progressLabel: serviceById.get(state.id)?.name || state.id,
      detail: state.state === "retrying" || state.state === "recovering"
        ? "Повторная инициализация" : state.state === "failed" ? "Не удалось инициализировать" : ""
    });
  }
  });
} catch (orchestrationError) {
  console.error("Critical service scheduler failed; starting components independently", orchestrationError);
  window.BaklavaBoot?.warn?.([{ id: "critical-service-scheduler", message: "Планировщик служб завершился ошибкой; выполняется независимый запуск каждого компонента: " + String(orchestrationError?.message || orchestrationError) }]);
  const results = [];
  for (const task of criticalTasks) {
    try { results.push({ id: task.id, ok: true, value: await task.run({ attempt: 0, dependencyResults: new Map() }) }); }
    catch (error) { results.push({ id: task.id, ok: false, error }); }
  }
  criticalBoot = { errors: results.filter(item => !item.ok) };
}
if (criticalBoot.errors.length) {
  for (const failure of criticalBoot.errors) {
    serviceFailures.set(failure.id, failure.error);
  }
  window.BaklavaBoot?.warn?.(criticalBoot.errors.map(item => ({
    id: item.id, message: String(item.error?.message || item.error)
  })));
}
for (const task of criticalTasks) {
  if (!serviceSessions.has(task.id) && !serviceStartPromises.has(task.id) && !serviceFailures.has(task.id)) {
    serviceFailures.set(task.id, new Error("Required startup service did not initialize"));
  }
}
for (const [id, error] of serviceFailures) {
  console.error("System service is not initialized", id, error);
}

reportBoot({ phase: "desktop", percent: 93, title: "Подготовка рабочего стола", detail: "Системные службы запущены; регистрация приложений" });

// Window processes are children of the persistent app-container process.
function windowProcessOptions(session, args = null) {
  return {
    core,
    session,
    args,
    createProcess: (parentSession, descriptor) => systemServices.processStart({
      appId: parentSession.appId,
      uid: parentSession.uid,
      userUid: parentSession.userUid,
      packageDistribution: parentSession.packageDistribution,
      sandboxMode: parentSession.sandboxMode,
      parentSession,
      processName: descriptor.name,
      processKind: "application-window",
      processRole: "app-instance",
      args: descriptor.args ?? null
    }),
    terminateProcess: (processSession, reason) =>
      systemServices.processTerminate(processSession, reason),
    registerProcessRuntime: (processSession, executor) =>
      systemServices.processAttachRuntime(processSession, executor),
    accountExecution: (processSession, durationMs) =>
      systemServices.processAccountExecution(processSession, durationMs)
  };
}

let systemLocale = "ru";
try { systemLocale = await core.i18n.getLocale(serviceSessions.get("com.system.localization")); }
catch (error) { console.warn("Localization service unavailable; using Russian fallback", error); }
async function loadInstalledLocalization(record, preferredLocale = systemLocale) {
  const metadata = record.locales || {};
  if (!Array.isArray(metadata.available) || metadata.available.length === 0) {
    return {
      locale: preferredLocale || metadata.default || "en",
      defaultLocale: metadata.default || preferredLocale || "en",
      available: [], catalogs: {}
    };
  }
  return loadPackageLocalization({
    metadata,
    preferredLocale,
    readLocale: locale => systemServices.readInstalledLocale(record.id, locale)
  });
}

const activityManager = new ActivityManager({
  core, windows, systemServices,
  mountSandboxedApplication,
  createApplicationApi: (applicationCore, options) => createApplicationApi(applicationCore, {
    ...options,
    ensureSystemService,
    subscribeAnimationFrames: async (owner, callback) => {
      await ensureSystemService("com.system.animation");
      const service = serviceHandles.get("com.system.animation");
      if (typeof service?.subscribe !== "function") {
        throw Object.assign(new Error("Animation frame subscription is unavailable"), { code: "ENOTCONN" });
      }
      return service.subscribe(owner, callback);
    }
  }),
  createApplicationApiShape
});
try { await activityManager.setSystemLocale(systemLocale); }
catch (error) {
  window.BaklavaBoot?.warn?.([{ id: "activity-localization", message: "Не удалось инициализировать локализацию экранов приложений: " + String(error?.message || error) }]);
}
let unsubscribeSystemLocale = null;
try {
  unsubscribeSystemLocale = core.i18n.subscribe(locale => {
    if (typeof locale !== "string" || locale === systemLocale) return;
    systemLocale = locale;
    void activityManager.setSystemLocale(locale).catch(error =>
      window.BaklavaBoot?.warn?.([{ id: "activity-localization-update", message: String(error?.message || error) }])
    );
  });
} catch (error) {
  window.BaklavaBoot?.warn?.([{ id: "locale-observer", message: "Наблюдатель локализации отключён: " + String(error?.message || error) }]);
}

const systemUiRecords = systemRecords.filter(item => typeof item.system.uiExport === "string");
const systemUiById = new Map(systemUiRecords.map(record => [record.id, record]));
const registeredSystemUiRecords = [];

const systemActivityRegistrations = new Map();

async function resolveDesktopLauncherSession(preferredSession = null) {
  if (preferredSession?.processId) {
    try {
      await systemServices.processStatus(preferredSession);
      return preferredSession;
    } catch {}
  }
  for (const appId of [
    "com.system.defaults", "com.system.permissions",
    "com.system.app-manager", "com.system.design"
  ]) {
    const session = serviceSessions.get(appId);
    if (!session) continue;
    try {
      await systemServices.processStatus(session);
      return session;
    } catch {}
  }
  throw Object.assign(
    new Error("Системный диспетчер активностей пока не запущен"),
    { code: "ENOTCONN" }
  );
}

function makeSystemActivityCore(session) {
  const activities = Object.freeze({
    startActivity: intent => activityManager.startActivity(session, intent),
    finishActivity: result => activityManager.finishActivity(session, result),
    back: () => activityManager.backActivity(session),
    embedActivity: (intent, slotId, bounds) => activityManager.embedActivity(session, intent, slotId, bounds),
    updateEmbeddedSurface: (surfaceId, bounds) => activityManager.updateEmbeddedSurface(session, surfaceId, bounds),
    unembedActivity: surfaceId => activityManager.unembedActivity(session, surfaceId)
  });
  return new Proxy(core, {
    get(target, key) {
      if (key === "activities") return activities;
      return Reflect.get(target, key, target);
    }
  });
}

async function registerSystemActivityPackage(record) {
  const current = systemActivityRegistrations.get(record.id);
  if (current && !current.then) {
    try { await systemServices.processStatus(current); return current; }
    catch { systemActivityRegistrations.delete(record.id); }
  }
  if (current?.then) return current;

  const pending = (async () => {
    const dependencies = await Promise.allSettled(
      (uiServiceDependencies[record.id] || []).map(ensureSystemService)
    );
    for (const result of dependencies) {
      if (result.status === "rejected") {
        window.BaklavaBoot?.warn?.([{
          id: "ui-dependency:" + record.id,
          message: "Не удалось запустить одну из служб интерфейса «" + record.name +
            "»; активность запускается в ограниченном режиме: " +
            String(result.reason?.message || result.reason)
        }]);
      }
    }

    const session = systemAppProcesses.get(record);
    try {
      activityManager.registerPackage({
        record,
        session,
        loadActivity: entry => loadSystemPackage(record.id, entry),
        mountActivity: async context => {
          // Older completed system images expose the UI's declared uiExport
          // directly; newer generated BAPs additionally alias it as `mount`.
          // Keep both forms boot-compatible without silently replacing packages.
          const mount = context.module?.mount || context.module?.[record.system.uiExport];
          if (typeof mount !== "function") {
            throw new Error("System main activity does not export mount() or " + record.system.uiExport + ": " + record.id);
          }
          const workerEntryUrl = typeof record.system.workerEntry === "string"
            ? await context.getModuleUrl(record.system.workerEntry) : null;
          await context.registerProcessRuntime?.({
            signal: (signal, detail) => {
              if (signal === "SIGTERM" || signal === "SIGKILL") {
                return context.windowManager?.close(context.windowId);
              }
              const EventCtor = window.CustomEvent;
              context.root.dispatchEvent(new EventCtor("baklava-process-signal", {
                detail: { signal, ...detail }, cancelable: true, bubbles: true
              }));
            },
            terminate: reason => context.windowManager?.close(context.windowId)
          });
          return mount(context.root, {
            core: makeSystemActivityCore(context.session),
            session: context.session,
            windowId: context.windowId,
            windowManager: context.windowManager,
            systemServices,
            workerEntryUrl,
            getInventory: page => systemServices.processList(context.session, page),
            registerProcessRuntime: context.registerProcessRuntime,
            accountExecution: context.accountExecution,
            activity: context.activity,
            intent: context.args?.intent || { data: {} }
          });
        },
        mountScreen: async context => {
          // See mountActivity: previous signed desktop BAPs export uiExport by
          // name and may not yet contain the compatibility `mount` alias.
          const mount = context.module?.mount || context.module?.[record.system.uiExport];
          if (typeof mount !== "function") {
            throw new Error("Desktop screen activity does not export mount() or " + record.system.uiExport + ": " + record.id);
          }
          const workerEntryUrl = typeof record.system.workerEntry === "string"
            ? await context.getModuleUrl(record.system.workerEntry) : null;
          await context.registerProcessRuntime?.({
            signal: (signal, detail) => {
              if (signal === "SIGTERM" || signal === "SIGKILL") return context.close(signal);
              const EventCtor = window.CustomEvent;
              context.root.dispatchEvent(new EventCtor("baklava-process-signal", {
                detail: { signal, ...detail }, cancelable: true, bubbles: true
              }));
            },
            terminate: reason => context.close(reason || "kernel_terminated")
          });
          return mount(context.root, {
            core: makeSystemActivityCore(context.session),
            session: context.session,
            windowId: context.windowId,
            systemServices,
            workerEntryUrl,
            getInventory: page => systemServices.processList(context.session, page),
            registerProcessRuntime: context.registerProcessRuntime,
            accountExecution: context.accountExecution,
            desktop: createDesktopApi(context.session),
            activity: context.activity,
            intent: context.args?.intent || { data: {} }
          });
        },
        getLocalization: async preferredLocale => ({
          locale: preferredLocale || systemLocale,
          defaultLocale: systemLocale,
          available: [], catalogs: {}
        }),
        windowProcessOptions,
        onLastWindowClosed: async () => {
          if (activityManager.hasMountedScreen(record.id, {
            distribution: "system", ownerUid: "system", userUid: session.userUid || session.uid
          })) return;
          if (systemActivityRegistrations.get(record.id) === session) {
            systemActivityRegistrations.delete(record.id);
          }
          activityManager.unregisterPackage({ appId: record.id, distribution: "system", ownerUid: "system",
            userUid: session.userUid || session.uid });
          systemAppProcesses.terminate(record.id, "last_activity_closed");
        }
      });
      return session;
    } catch (error) {
      activityManager.unregisterPackage({ appId: record.id, distribution: "system", ownerUid: "system",
        userUid: session?.userUid || session?.uid || "local" });
      systemActivityRegistrations.delete(record.id);
      try { systemAppProcesses.terminate(record.id, "activity_registration_failed"); } catch {}
      throw error;
    }
  })();
  systemActivityRegistrations.set(record.id, pending);
  try {
    const session = await pending;
    systemActivityRegistrations.set(record.id, session);
    return session;
  } catch (error) {
    if (systemActivityRegistrations.get(record.id) === pending) systemActivityRegistrations.delete(record.id);
    throw error;
  }
}

async function launchSystemApp(record, callerSession = null) {
  await registerSystemActivityPackage(record);
  return activityManager.startActivity(await resolveDesktopLauncherSession(callerSession), {
    appId: record.id,
    activityId: "main"
  });
}

for (const record of systemUiRecords) {
  if (!Array.isArray(record.activities) ||
      !record.activities.some(activity => activity.id === "main" && activity.entry === "code/main.js")) {
    systemUiById.delete(record.id);
    window.BaklavaBoot?.warn?.([{
      id: "system-ui-activity:" + record.id,
      message: "Системный интерфейс «" + record.name + "» не содержит main-активность и не будет доступен для запуска."
    }]);
    continue;
  }
  registeredSystemUiRecords.push(record);
}

// Warm code-only package branches during idle time. No UI module is imported or
// executed until the corresponding application is opened by the user.
function scheduleSystemPackageWarmup() {
  const queue = registeredSystemUiRecords.map(record => ({
    id: record.id,
    entries: [
      "code/priv-app/" + record.id + "/entry.js",
      ...(typeof record.system.workerEntry === "string" ? [record.system.workerEntry] : [])
    ]
  }));
  const warmNext = async deadline => {
    if (!queue.length || (!deadline?.didTimeout && (deadline?.timeRemaining?.() ?? 8) <= 1)) {
      if (!queue.length) return;
    } else {
      const item = queue.shift();
      try {
        await systemPackageRuntime.prepare(item.id, item.entries);
      } catch (error) {
        console.debug("Package warmup skipped", item.id, error);
      }
    }
    if (!queue.length) return;
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(warmNext, { timeout: 8000 });
    } else {
      window.requestAnimationFrame(() => warmNext({ timeRemaining: () => 8, didTimeout: false }));
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warmNext, { timeout: 8000 });
  } else {
    window.requestAnimationFrame(() => warmNext({ timeRemaining: () => 8, didTimeout: false }));
  }
}

window.addEventListener("memorypressure", () => systemPackageRuntime.trim(0));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    const budget = systemPackageRuntime.status().budgetBytes;
    systemPackageRuntime.trim(Math.floor(budget * 0.35));
  } else {
    systemPackageRuntime.trim();
  }
});

// The permission portal is part of the trusted Permissions service surface.
// It does not need a permanently running, duplicate UI app-container PID.
const permissionPromptSession = serviceSessions.get("com.system.permissions");
let disposePermissionPrompts = null;
if (permissionPromptSession) {
  try {
    disposePermissionPrompts = mountPermissionPrompts(document.querySelector("#system-permission-overlay"), {
      core, session: permissionPromptSession, windowManager: windows
    });
  } catch (error) {
    window.BaklavaBoot?.warn?.([{ id: "permission-prompt-overlay", message: "Не удалось инициализировать системные запросы разрешений: " + String(error?.message || error) }]);
  }
}

// Signed third-party BAPs are mounted in opaque-origin sandboxes. Registration is
// revision-pinned because package updates revoke every session belonging to that app.
const installedAppInstances = new Map();
const installedAppLoads = new Map();
let installedAppRecords = [];
const registration = createRegistrationCoordinator();
const desktopSurface = document.querySelector("#desktop-surface");
const desktopSubscribers = new Set();

function notifyDesktopAppsChanged() {
  for (const listener of [...desktopSubscribers]) {
    try { listener(); } catch (error) { console.error("Desktop app subscriber failed", error); }
  }
}

function showLaunchError(record, error) {
  let output = document.getElementById("desktop-launch-feedback");
  if (!output) {
    output = document.createElement("div");
    output.id = "desktop-launch-feedback";
    output.className = "desktop-launch-feedback";
    output.setAttribute("role", "status");
    desktopSurface?.append(output);
  }
  output.textContent = "Не удалось открыть «" + (record?.name || record?.id || "приложение") + "»: " + String(error?.message || error);
}

async function registerInstalledAppAttempt(record) {
  if (record.systemPackage === true || record.baseImage === true) return null;
  const existing = installedAppInstances.get(record.id);
  if (existing) return existing.session;
  const revision = registration.begin(record.id);
  if (revision === null) return installedAppInstances.get(record.id)?.session || null;
  let session = null;
  let packageRegistered = false;
  let published = false;
  try {
    const packageUid = record.distribution === "system" ? "system" : record.ownerUid;
    const packageSessionIdentity = {
      appId: record.id,
      uid: packageUid,
      packageDistribution: record.distribution,
      userUid: record.distribution === "system" ? "local" : record.ownerUid
    };
    if (record.installMode === "system") {
      const authorizer = systemServices.processStart({
        ...packageSessionIdentity,
        sandboxMode: "standard",
        isPrivApp: record.privilegeLevel !== "normal",
        asAuthorizer: true,
        processName: record.name + " · authorization",
        processKind: "authorization",
        processRole: "app-authorizer"
      });
      try {
        session = systemServices.processStart({
          ...packageSessionIdentity,
          sandboxMode: record.privilegeLevel === "root" ? "root" : "standard",
          isPrivApp: record.privilegeLevel !== "normal",
          authorizer,
          rootConfirmed: true,
          processName: record.name,
          processKind: "application-root",
          processRole: "app-container"
        });
      } finally {
        try { systemServices.processTerminate(authorizer, "authorization_complete"); } catch {}
      }
    } else {
      session = systemServices.processStart({
        ...packageSessionIdentity,
        sandboxMode: record.installMode === "quarantine" ? "strict" :
          record.installMode === "root" ? "root" : "standard",
        isPrivApp: record.privilegeLevel !== "normal",
        processName: record.name,
        processKind: "application-root",
        processRole: "app-container"
      });
    }
    if (!registration.isCurrent(record.id, revision)) return null;

    // Mark before invocation so cleanup also covers a partial Window Manager publish.
    packageRegistered = true;
    activityManager.registerPackage({
      record, session,
      loadModules: entry => installedPackageCache.load(record.id, entry),
      onLastWindowClosed: () => releaseInstalledAppIfIdle(record),
      getLocalization: preferredLocale => loadInstalledLocalization(record, preferredLocale ?? systemLocale),
      windowProcessOptions
    });
    installedAppInstances.set(record.id, { session });
    appSessions.set(record.id, session);
    published = true;
    return session;
  } catch (error) {
    registration.fail(record.id, revision);
    throw error;
  } finally {
    if (!published) {
      if (packageRegistered) {
        try { activityManager.unregisterPackage({ appId: record.id,
          distribution: record.distribution || "user", ownerUid: record.distribution === "system" ? "system" : (record.ownerUid || "local") }); } catch {}
      }
      if (session) {
        try { systemServices.processTerminate(session, "app_registration_failed_or_superseded"); } catch {}
      }
      if (appSessions.get(record.id) === session) appSessions.delete(record.id);
      if (installedAppInstances.get(record.id)?.session === session) installedAppInstances.delete(record.id);
    }
    const pending = registration.finish(record.id);
    if (pending.hasPending && pending.value) {
      queueMicrotask(() => registerInstalledApp(pending.value).catch(error =>
        console.error("Could not register newest installed package", pending.value.id, error)
      ));
    }
  }
}

async function registerInstalledApp(record) {
  const existing = installedAppInstances.get(record.id);
  if (existing) return existing.session;
  let pending = installedAppLoads.get(record.id);
  if (pending) return pending;
  pending = (async () => {
    try {
      return await registerInstalledAppAttempt(record);
    } catch (firstError) {
      // Retry one failed demand-load; never retry continuously in the background.
      registration.invalidate(record.id, record);
      try { return await registerInstalledAppAttempt(record); }
      catch (error) {
        console.error("Installed package failed to load after recovery", record.id, error || firstError);
        throw error;
      }
    }
  })().finally(() => installedAppLoads.delete(record.id));
  installedAppLoads.set(record.id, pending);
  return pending;
}

const backgroundActivityManager = createBackgroundActivityManager({
  activityManager,
  registerApp: registerInstalledApp,
  documentRef: document,
  hostParent: document.body
});

async function releaseInstalledApp(record, nextRecord = undefined, { keepSourceCache = false } = {}) {
  registration.invalidate(record.id, nextRecord === undefined ? null : nextRecord);
  await backgroundActivityManager.stop(record.id);
  const instance = installedAppInstances.get(record.id);
  activityManager.unregisterPackage({ appId: record.id,
    distribution: instance?.session?.packageDistribution || record.distribution || "user",
    ownerUid: instance?.session?.packageOwnerUid || (record.distribution === "system" ? "system" : (record.ownerUid || "local")) });
  if (instance?.session) {
    try { await systemServices.processTerminate(instance.session, "app_package_changed"); } catch {}
  }
  installedAppInstances.delete(record.id);
  appSessions.delete(record.id);
  if (!keepSourceCache) installedPackageCache.invalidate(record.id);
}

function releaseInstalledAppIfIdle(record) {
  const distribution = record.distribution || "user";
  const ownerUid = distribution === "system" ? "system" : (record.ownerUid || "local");
  const windowPrefix = distribution + "::" + ownerUid + "::" + record.id + "::";
  const stillOpen = activityManager.hasMountedScreen(record.id, { distribution, ownerUid }) ||
    windows.list().some(item => typeof item.appId === "string" && item.appId.startsWith(windowPrefix));
  if (!stillOpen) return releaseInstalledApp(record, null, { keepSourceCache: true })
    .catch(error => {
      console.warn("Idle application release failed", record.id, error);
      throw error;
    });
  return Promise.resolve(false);
}

const handleInstalledAppEvent = event => {
  if (!event?.app) return;
  const apply = async () => {
    if (event.type === "installed") {
      registration.invalidate(event.app.id, event.app);
      installedAppRecords = [...installedAppRecords.filter(item => item.id !== event.app.id), event.app];
      notifyDesktopAppsChanged();
      await backgroundActivityManager.start(event.app);
    } else if (event.type === "updated" || event.type === "moved") {
      await releaseInstalledApp(event.app, event.app);
      installedAppRecords = [...installedAppRecords.filter(item => item.id !== event.app.id), event.app];
      notifyDesktopAppsChanged();
      await backgroundActivityManager.start(event.app);
    } else if (event.type === "uninstalled") {
      await releaseInstalledApp(event.app, null);
      installedAppRecords = installedAppRecords.filter(item => item.id !== event.app.id);
      notifyDesktopAppsChanged();
    }
  };
  void apply().catch(error =>
    console.error("Installed app background lifecycle failed", event.app.id, error)
  );
};

let unsubscribeInstalledApps = () => {};
try {
  const unsubscribe = appRegistry.subscribe(handleInstalledAppEvent);
  if (typeof unsubscribe === "function") unsubscribeInstalledApps = unsubscribe;
} catch (error) {
  window.BaklavaBoot?.warn?.([{ id: "installed-app-events", message: "События установки приложений отключены до следующего запуска: " + String(error?.message || error) }]);
}

async function syncInstalledApps() {
  const records = appRegistry.list().filter(record =>
    record.systemPackage !== true && record.baseImage !== true
  );
  const current = new Set(records.map(record => record.id));
  installedAppRecords = records;
  for (const [appId] of [...installedAppInstances]) {
    if (!current.has(appId)) await releaseInstalledApp({ id: appId }, null);
  }
  for (const record of records) {
    if (!record.activities?.some(activity => activity.background === true)) continue;
    try { await backgroundActivityManager.start(record); }
    catch (error) {
      console.error("Background application activity failed to start", record.id, error);
      window.BaklavaBoot?.warn?.([{
        id: "background-app:" + record.id,
        message: "Не удалось запустить фоновую активность «" + record.name + "»: " + String(error?.message || error)
      }]);
    }
  }
}
try {
  await syncInstalledApps();
} catch (error) {
  installedAppRecords = [];
  window.BaklavaBoot?.warn?.([{ id: "installed-app-registry", message: "Не удалось прочитать список установленных приложений. Рабочий стол пока будет пуст: " + String(error?.message || error) }]);
}
notifyDesktopAppsChanged();

// A fresh user profile starts with two ordinary, removable User apps so the
// first desktop is useful. These packages never enter the shared system image.
try {
  reportBoot({ phase: "applications", percent: 94, title: "Регистрация пользовательских приложений", detail: "Установка Files и Tone Player в личную область" });
  const starterResult = await provisionStarterUserApps({
    durableStore: env.durableStore,
    installer: core.installer,
    uid: "local",
    fetcher: globalThis.fetch.bind(globalThis),
    baseUrl: document.baseURI
  });
  if (starterResult.failed.length) {
    window.BaklavaBoot?.warn?.(starterResult.failed.map(item => ({
      id: "starter-app:" + item.id,
      message: "Не удалось подготовить приложение «" + item.id + "»: " + item.message
    })));
  }
  if (starterResult.installed.length || starterResult.updated.length) {
    await syncInstalledApps();
    notifyDesktopAppsChanged();
  }
} catch (error) {
  console.error("Starter user applications provisioning failed", error);
  window.BaklavaBoot?.warn?.([{
    id: "starter-apps",
    message: "Не удалось подготовить начальные пользовательские приложения; системный запуск продолжается: " + String(error?.message || error)
  }]);
}

activityManager.setPackageResolver(async (appId, userUid = "local", distribution = null, ownerUid = null) => {
  if (distribution === "system" || ownerUid === "system") {
    const systemRecord = systemUiById.get(appId) || installedAppRecords.find(item =>
      item.id === appId && item.distribution === "system" && item.ownerUid === "system");
    return systemRecord?.systemPackage ? registerSystemActivityPackage(systemRecord) :
      systemRecord ? registerInstalledApp(systemRecord) : null;
  }
  const userRecord = installedAppRecords.find(item => item.id === appId &&
    item.distribution === "user" && item.ownerUid === (ownerUid || userUid));
  if (userRecord) return registerInstalledApp(userRecord);
  const systemRecord = systemUiById.get(appId);
  if (systemRecord) return registerSystemActivityPackage(systemRecord);
  const sharedRecord = installedAppRecords.find(item => item.id === appId &&
    item.distribution === "system" && item.ownerUid === "system");
  if (sharedRecord) return registerInstalledApp(sharedRecord);
  return null;
});

async function readDefaultAppsState() {
  const serviceSession = serviceSessions.get("com.system.defaults");
  if (serviceSession) {
    try { return await core.kernel.router.process(serviceSession, "system.default-apps", { action: "snapshot" }); }
    catch (error) {
      console.warn("Default-app service snapshot failed; using trusted Kernel recovery API", error);
      window.BaklavaBoot?.warn?.([{ id: "default-app-service", message: "Служба приложений по умолчанию недоступна; используется резервный Kernel API: " + String(error?.message || error) }]);
    }
  }
  return systemServices.readDefaultApps("local");
}

async function persistDefaultApplication(role, appId) {
  const serviceSession = serviceSessions.get("com.system.defaults");
  if (serviceSession) {
    return core.kernel.router.process(serviceSession, "system.default-apps", { action: "set", role, appId });
  }
  const current = await systemServices.readDefaultApps("local");
  if (role === "desktop") await activateDesktop(appId);
  return systemServices.writeDefaultApps("local", { ...current.selectedApps, [role]: appId });
}

function createDesktopApi(callerSession) {
  const activeUserUid = callerSession?.userUid || callerSession?.uid || "local";
  const launchRecordForId = appId => findDesktopApp(buildDesktopAppInventory({
    installedApps: installedAppRecords,
    trustedSystemApps: registeredSystemUiRecords,
    userUid: activeUserUid
  }), appId);

  return Object.freeze({
    async listApps() {
      const inventory = buildDesktopAppInventory({
        installedApps: installedAppRecords,
        trustedSystemApps: registeredSystemUiRecords,
        userUid: activeUserUid
      });
      return inventory;
    },
    async launch(appId) {
      if (typeof appId !== "string") throw new TypeError("Application ID is required");
      const record = launchRecordForId(appId);
      if (!record) throw Object.assign(new Error("Приложение не содержит активность main и не может быть запущено с рабочего стола"), { code: "ENOENT" });
      if (record.systemPackage === true) {
        const trustedRecord = systemUiById.get(appId);
        if (trustedRecord) return launchSystemApp(trustedRecord, callerSession);
      }
      try {
        return await activityManager.startActivity(await resolveDesktopLauncherSession(callerSession), {
          appId: record.id,
          activityId: "main",
          distribution: record.distribution,
          ownerUid: record.ownerUid
        });
      } catch (error) {
        showLaunchError(record, error);
        throw error;
      }
    },
    async getLayout() { return systemServices.readDesktopState(activeUserUid); },
    async saveLayout(iconPositions) { return systemServices.writeDesktopState(activeUserUid, { iconPositions }); },
    async readIcon(app) {
      if (!app || typeof app.id !== "string" || typeof app.icon !== "string") return null;
      const record = app.distribution === "system"
        ? systemUiById.get(app.id) || installedAppRecords.find(item => item.id === app.id && item.distribution === "system")
        : installedAppRecords.find(item => item.id === app.id && item.distribution === "user" && item.ownerUid === app.ownerUid);
      if (!record?.icon) return null;
      const uid = record.distribution === "system" ? "system" : record.ownerUid;
      return systemServices.readInstalledAsset(record.id, record.icon, uid, record.distribution);
    },
    getSystemIcon: appId => getSystemAppIcon(appId),
    subscribeApps(listener) {
      if (typeof listener !== "function") throw new TypeError("Desktop app listener must be a function");
      desktopSubscribers.add(listener);
      return () => desktopSubscribers.delete(listener);
    },
    reportError: error => showLaunchError(null, error),
    t(key) {
      const english = String(systemLocale || "ru").toLowerCase().startsWith("en");
      return key === "open" ? (english ? "Open" : "Открыть") : String(key);
    }
  });
}

let activeDesktop = null;
windows.setSystemBackHandler({
  canGoBack: () => Boolean(activeDesktop?.screen?.processId &&
    activityManager.canBackScreen(activeDesktop.screen.processId)),
  back: () => activeDesktop?.screen?.processId
    ? activityManager.backScreen(activeDesktop.screen.processId) : false
});
let desktopSwitchSequence = 0;
async function activateDesktop(appId) {
  if (typeof appId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(appId)) {
    throw Object.assign(new Error("Invalid desktop provider ID"), { code: "EINVAL" });
  }
  if (activeDesktop?.id === appId) return { id: appId, unchanged: true };
  const systemRecord = systemUiById.get(appId);
  const userRecord = installedAppRecords.find(item => item.id === appId) || appRegistry.get(appId);
  const isSystemProvider = systemRecord?.system?.desktopProvider === true && typeof systemRecord.system.uiExport === "string";
  const desktopActivity = (systemRecord || userRecord)?.activities?.find(activity =>
    activity.screen === true && Array.isArray(activity.defaultRoles) && activity.defaultRoles.includes("desktop")
  );
  const isUserProvider = !systemRecord && userRecord &&
    Array.isArray(userRecord.defaultRoles) && userRecord.defaultRoles.includes("desktop") &&
    Boolean(desktopActivity);
  if (!isSystemProvider && !isUserProvider) {
    throw Object.assign(new Error("Приложение не зарегистрировало роль desktop и screen activity"), { code: "EACCES" });
  }

  const sequence = ++desktopSwitchSequence;
  const mount = document.createElement("div");
  mount.className = "desktop-provider-root";
  mount.dataset.desktopApp = appId;
  mount.style.visibility = "hidden";
  desktopSurface?.append(mount);
  let session = null;
  let dispose = null;
  let ordinaryRecord = null;
  try {
    if (isSystemProvider) {
      session = await registerSystemActivityPackage(systemRecord);
    } else {
      ordinaryRecord = userRecord;
      session = await registerInstalledApp(ordinaryRecord);
      if (!session) throw Object.assign(new Error("Пакет обновляется; повторите выбор рабочего стола"), { code: "ESTALE" });
    }
    const screen = await activityManager.mountScreen(appId, desktopActivity.id, mount, {
      uid: session.uid,
      userUid: session.userUid || session.uid,
      distribution: session.packageDistribution,
      ownerUid: session.packageOwnerUid
    });
    dispose = () => screen.dispose();

    if (sequence !== desktopSwitchSequence) throw Object.assign(new Error("Desktop selection was superseded"), { code: "ESTALE" });
    const previous = activeDesktop;
    activeDesktop = { id: appId, session, screen, mount, dispose, ordinaryRecord };
    mount.style.visibility = "visible";
    windows.refreshBackState?.();
    if (previous) {
      try { await previous.dispose?.(); } catch (error) { console.warn("Previous desktop cleanup failed", error); }
      previous.mount.remove();
      if (!previous.ordinaryRecord) {
        activityManager.unregisterPackage({ appId: previous.id,
          distribution: previous.session?.packageDistribution || "system",
          ownerUid: previous.session?.packageOwnerUid || "system",
          userUid: previous.session?.userUid || previous.session?.uid || "local" });
        systemActivityRegistrations.delete(previous.id);
        try { systemAppProcesses.terminate(previous.id, "desktop_provider_replaced"); }
        catch (error) { console.warn("Previous desktop process cleanup failed", error); }
      } else {
        releaseInstalledAppIfIdle(previous.ordinaryRecord);
      }
    }
    document.getElementById("desktop-launch-feedback")?.remove();
    return { id: appId, changed: true };
  } catch (error) {
    try { await dispose?.(); } catch {}
    mount.remove();
    if (isSystemProvider && (!activeDesktop || activeDesktop.id !== appId)) {
      activityManager.unregisterPackage({ appId, distribution: "system", ownerUid: "system",
        userUid: session?.userUid || session?.uid || "local" });
      systemActivityRegistrations.delete(appId);
      try { systemAppProcesses.terminate(appId, "desktop_provider_mount_failed"); } catch {}
    }
    throw error;
  }
}
activateDesktopHandler = activateDesktop;

let desktopChooser = null;
function makeDesktopChooserButton(label, primary = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = primary ? "desktop-chooser-button is-primary" : "desktop-chooser-button";
  button.textContent = label;
  return button;
}

async function openDefaultDesktopChooser({ message = "", force = false } = {}) {
  let state;
  try { state = await readDefaultAppsState(); }
  catch (error) {
    window.BaklavaBoot?.warn?.([{ id: "default-app-selection", message: "Не удалось прочитать список приложений по умолчанию: " + String(error?.message || error) }]);
    state = { selectedApps: {}, roles: [] };
  }
  const role = state.roles?.find(item => item.role === "desktop");
  const choices = role?.choices || [];
  const selected = role?.selectedAppId || "";
  if (!force && activeDesktop && selected === activeDesktop.id) return;
  if (desktopChooser?.isConnected) desktopChooser.remove();

  const dialog = document.createElement("dialog");
  dialog.className = "desktop-chooser-dialog";
  const card = document.createElement("form"); card.method = "dialog";
  const eyebrow = document.createElement("p"); eyebrow.className = "desktop-chooser-eyebrow";
  eyebrow.textContent = "BAKLAVA · DEFAULT APPLICATIONS";
  const heading = document.createElement("h2");
  heading.textContent = choices.length ? "Выберите рабочий стол" : "Рабочий стол не инициализирован";
  const description = document.createElement("p"); description.className = "desktop-chooser-description";
  description.textContent = message || (choices.length
    ? "Выберите приложение, которое будет запускаться как рабочий стол. Подходят только приложения с ролью desktop и объявленной screen activity."
    : "Система продолжает работу с пустой областью рабочего стола. Установите приложение с defaultRoles: [desktop] и activity с screen: true.");
  card.append(eyebrow, heading, description);

  let select = null;
  if (choices.length) {
    const label = document.createElement("label"); label.className = "desktop-chooser-label"; label.textContent = "Приложение";
    select = document.createElement("select"); select.className = "desktop-chooser-select";
    select.setAttribute("aria-label", "Приложение рабочего стола");
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Выберите приложение";
    placeholder.disabled = true;
    placeholder.selected = !selected || !choices.some(item => item.id === selected);
    select.append(placeholder);
    for (const app of choices) {
      const option = document.createElement("option"); option.value = app.id;
      option.textContent = app.name + " · " + app.id; select.append(option);
    }
    if (selected && choices.some(item => item.id === selected)) select.value = selected;
    label.append(select); card.append(label);
  }

  const actions = document.createElement("div"); actions.className = "desktop-chooser-actions";
  const apply = makeDesktopChooserButton(choices.length ? "Применить" : "Закрыть", true);
  if (choices.length) {
    apply.disabled = !select?.value;
    select?.addEventListener("change", () => { apply.disabled = !select.value; });
    apply.addEventListener("click", async event => {
      event.preventDefault();
      if (!select?.value) return;
      apply.disabled = true; apply.textContent = "Запуск…";
      try {
        await persistDefaultApplication("desktop", select.value);
        dialog.close("selected"); dialog.remove(); desktopChooser = null;
      } catch (error) {
        apply.disabled = false; apply.textContent = "Повторить";
        description.textContent = "Не удалось запустить выбранный рабочий стол: " + String(error?.message || error);
        window.BaklavaBoot?.warn?.([{ id: "desktop-activation", message: String(error?.message || error) }]);
      }
    });
  } else {
    apply.addEventListener("click", () => { dialog.close("dismissed"); dialog.remove(); desktopChooser = null; });
  }
  const installer = makeDesktopChooserButton("Открыть установщик");
  installer.addEventListener("click", async () => {
    dialog.close("installer"); dialog.remove(); desktopChooser = null;
    try {
      const callerSession = activeDesktop?.session || serviceSessions.get("com.system.defaults");
      if (!callerSession) throw Object.assign(new Error("Служба запуска приложений сейчас недоступна"), { code: "EHOSTDOWN" });
      await createDesktopApi(callerSession).launch("com.system.installer");
    } catch (error) { showLaunchError(null, error); }
  });
  actions.append(apply, installer); card.append(actions); dialog.append(card);
  desktopSurface?.append(dialog); desktopChooser = dialog;
  try { dialog.showModal(); }
  catch (error) {
    dialog.setAttribute("open", "");
    window.BaklavaBoot?.warn?.([{ id: "desktop-chooser", message: "Диалог выбора рабочего стола не удалось открыть штатным способом: " + String(error?.message || error) }]);
  }
}

function deferOpenDefaultDesktopChooser() {
  const open = () => {
    const notice = document.getElementById("runtime-notice");
    if (notice && !notice.hidden) {
      const onDismiss = () => {
        window.removeEventListener("baklava:runtime-notice-dismissed", onDismiss);
        void openDefaultDesktopChooser({ force: true }).catch(error =>
          window.BaklavaBoot?.warn?.([{ id: "desktop-chooser", message: String(error?.message || error) }])
        );
      };
      window.addEventListener("baklava:runtime-notice-dismissed", onDismiss);
    } else {
      void openDefaultDesktopChooser({ force: true }).catch(error =>
        window.BaklavaBoot?.warn?.([{ id: "desktop-chooser", message: String(error?.message || error) }])
      );
    }
  };
  if (window.BaklavaBoot?.isActive?.()) {
    window.addEventListener("baklava:boot-complete", open, { once: true });
  } else {
    open();
  }
}

async function initializeDesktopSelection() {
  let state;
  try { state = await readDefaultAppsState(); }
  catch (error) {
    window.BaklavaBoot?.warn?.([{ id: "default-app-selection", message: "Не удалось прочитать выбранные приложения: " + String(error?.message || error) }]);
    state = { selectedApps: {}, roles: [] };
  }
  const role = state.roles?.find(item => item.role === "desktop");
  const choices = role?.choices || [];
  const selected = state.selectedApps?.desktop || role?.selectedAppId || null;
  if (!selected) {
    deferOpenDefaultDesktopChooser();
    return;
  }
  if (selected) {
    try { await activateDesktop(selected); return; }
    catch (selectedError) {
      console.error("Selected desktop failed to initialize; trying other declared providers", selectedError);
      window.BaklavaBoot?.warn?.([{ id: "desktop-provider:" + selected, message: "Не удалось инициализировать выбранное приложение рабочего стола «" + selected + "»: " + String(selectedError?.message || selectedError) }]);
    }
  }
  for (const candidate of choices.filter(item => item.id !== selected)) {
    try {
      await activateDesktop(candidate.id);
      await systemServices.writeDefaultApps("local", { ...state.selectedApps, desktop: candidate.id });
      window.BaklavaBoot?.warn?.([{ id: "desktop-provider-recovered", message: "Рабочий стол восстановлен через резервное приложение «" + candidate.name + "». Выбор сохранён." }]);
      return;
    } catch (error) {
      console.error("Alternative desktop provider failed", candidate.id, error);
      window.BaklavaBoot?.warn?.([{ id: "desktop-provider:" + candidate.id, message: "Резервный рабочий стол «" + candidate.name + "» также не удалось инициализировать: " + String(error?.message || error) }]);
    }
  }
  if (!choices.length) {
    window.BaklavaBoot?.warn?.([{ id: "desktop-not-initialized", message: "Рабочий стол не установлен. Система продолжает загрузку с пустой областью; откройте установщик и выберите приложение с ролью desktop и screen activity." }]);
  }
  deferOpenDefaultDesktopChooser();
}

try { await initializeDesktopSelection(); }
catch (error) {
  console.error("Desktop selection initialization failed; keeping an empty wallpaper surface", error);
  window.BaklavaBoot?.warn?.([{ id: "desktop-selection", message: "Не удалось инициализировать выбор рабочего стола. Рабочая область оставлена пустой: " + String(error?.message || error) }]);
  deferOpenDefaultDesktopChooser();
}

// Warm one package at a time during idle periods. No app process is created and
// no package JavaScript is executed by prewarming.
function scheduleInstalledPackageWarmup() {
  const queue = installedAppRecords.slice();
  const warmNext = async deadline => {
    if (!queue.length) return;
    if (!deadline?.didTimeout && (deadline?.timeRemaining?.() ?? 8) <= 1) {
      scheduleNext();
      return;
    }
    const record = queue.shift();
    try {
      await installedPackageCache.prepare(record.id, record.entry || "code/main.js");
    } catch (error) {
      console.debug("Installed package warmup skipped", record.id, error);
    }
    scheduleNext();
  };
  const scheduleNext = () => {
    if (!queue.length) return;
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(warmNext, { timeout: 8000 });
    } else {
      window.requestAnimationFrame(() => warmNext({ timeRemaining: () => 8, didTimeout: false }));
    }
  };
  scheduleNext();
}

function unloadIdleInstalledApps() {
  const openAppIds = new Set(windows.list().map(item => item.appId));
  for (const [appId, instance] of [...installedAppInstances]) {
    const distribution = instance.session.packageDistribution;
    const ownerUid = instance.session.packageOwnerUid;
    const windowPrefix = distribution + "::" + ownerUid + "::" + appId + "::";
    const hasOpenWindow = [...openAppIds].some(id => typeof id === "string" && id.startsWith(windowPrefix));
    if (hasOpenWindow || activityManager.hasMountedScreen?.(appId, { distribution, ownerUid })) continue;
    activityManager.unregisterPackage({ appId, distribution, ownerUid });
    try { systemServices.processTerminate(instance.session, "memory_pressure"); } catch {}
    installedAppInstances.delete(appId);
    appSessions.delete(appId);
  }
}

window.addEventListener("memorypressure", () => {
  unloadIdleInstalledApps();
  installedPackageCache.purge();
  systemPackageRuntime.purge();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    const budget = packageMemoryBudget();
    installedPackageCache.trim(Math.floor(budget * 0.35));
    systemPackageRuntime.trim(Math.floor(budget * 0.35));
  } else {
    installedPackageCache.trim();
    systemPackageRuntime.trim();
  }
});

document.querySelector("[data-home]")?.addEventListener("click", () => {
  document.querySelectorAll("[data-window-id]").forEach(element => { element.hidden = true; });
});
const clock = document.querySelector("[data-clock]");
if (clock) {
  const updateClock = () => {
    clock.textContent = new Intl.DateTimeFormat("ru", {
      hour: "2-digit", minute: "2-digit"
    }).format(new Date());
  };
  updateClock();
  setInterval(updateClock, 30000);
}

window.addEventListener("beforeunload", () => {
  disposePermissionPrompts?.();
  try { systemAppProcesses.terminateAll("desktop_shutdown"); }
  catch (error) { console.error("System app shutdown was incomplete", error); }
  for (const [appId, session] of appSessions) {
    try { systemServices.processTerminate(session, "desktop_shutdown"); } catch {}
    appSessions.delete(appId);
  }
  try { unsubscribeInstalledApps(); } catch {}
  try { unsubscribeSystemLocale?.(); } catch {}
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
  systemPackageRuntime.trim(0);
});

scheduleSystemPackageWarmup();
scheduleInstalledPackageWarmup();
window.BaklavaBoot?.complete();
