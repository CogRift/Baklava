import { createApplicationWorkerEntry } from "./application-worker-entry.js";
const MAX_EMBEDDED_SURFACES_PER_PROCESS = 4;
const MIN_SURFACE_UPDATE_INTERVAL_MS = 40;

function appError(code, message) {
  return Object.assign(new Error(message), { code });
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function validateActivityData(activity, data) {
  const value = data === undefined || data === null ? {} : data;
  if (!isPlainObject(value)) throw appError("EINVAL", "Activity data must be a plain object");
  const schema = activity.inputSchema;
  if (!schema) return structuredClone(value);
  for (const key of schema.required) {
    if (!Object.hasOwn(value, key)) throw appError("EINVAL", "Missing activity input: " + key);
  }
  for (const [key, item] of Object.entries(value)) {
    const descriptor = schema.properties[key];
    if (!descriptor || typeof item === "function" || typeof item === "symbol") {
      throw appError("EINVAL", "Unknown activity input: " + key);
    }
    const type = descriptor.type;
    const valid = type === "integer" ? Number.isSafeInteger(item) :
      type === "number" ? typeof item === "number" && Number.isFinite(item) :
      type === "boolean" ? typeof item === "boolean" :
      type === "string" ? typeof item === "string" : false;
    if (!valid) throw appError("EINVAL", "Invalid type for activity input: " + key);
    if (type === "string" && (item.length < descriptor.minLength || item.length > descriptor.maxLength)) {
      throw appError("EINVAL", "Activity input is outside string bounds: " + key);
    }
    if (type === "string" && descriptor.pattern && !new RegExp(descriptor.pattern).test(item)) {
      throw appError("EINVAL", "Activity input does not match its declared pattern: " + key);
    }
    if ((type === "number" || type === "integer") &&
        (item < descriptor.minimum || item > descriptor.maximum)) {
      throw appError("EINVAL", "Activity input is outside numeric bounds: " + key);
    }
  }
  return structuredClone(value);
}

function normalizeIntent(intent) {
  if (!isPlainObject(intent)) throw appError("EINVAL", "Activity intent must be an object");
  const allowed = new Set(["appId", "activityId", "action", "mimeType", "data", "distribution", "ownerUid"]);
  if (Object.keys(intent).some(key => !allowed.has(key))) {
    throw appError("EINVAL", "Activity intent contains an unsupported field");
  }
  for (const key of ["appId", "activityId", "action", "mimeType", "ownerUid"]) {
    if (intent[key] !== undefined && (typeof intent[key] !== "string" || intent[key].length > 256)) {
      throw appError("EINVAL", "Invalid activity intent field: " + key);
    }
  }
  if (intent.distribution !== undefined && !["system", "user"].includes(intent.distribution)) {
    throw appError("EINVAL", "Invalid package distribution in activity intent");
  }
  return {
    appId: intent.appId || null,
    activityId: intent.activityId || null,
    action: intent.action || null,
    mimeType: intent.mimeType || null,
    distribution: intent.distribution || null,
    ownerUid: intent.ownerUid || null,
    data: intent.data === undefined ? {} : intent.data
  };
}

function packageRuntimeKey(record, session) {
  const appId = record?.id || session?.appId;
  const distribution = session?.packageDistribution || record?.distribution || "user";
  const ownerUid = distribution === "system" ? "system" :
    (session?.packageOwnerUid || record?.ownerUid || session?.userUid || session?.uid || "local");
  return distribution + "|" + ownerUid + "|" + appId + "|" + (session?.userUid || session?.uid || "local");
}

function activityWindowId(appId, activityId, packageKey) {
  const base = activityId === "main" ? appId : appId + "::activity::" + activityId;
  return packageKey === appId ? base : packageKey.replaceAll("|", "::") + "::" + base;
}

export class ActivityManager {
  #core;
  #windows;
  #systemServices;
  #mountSandboxedApplication;
  #createApplicationApi;
  #createApplicationApiShape;
  #resolvePackage = null;
  #packages = new Map();
  #surfaces = new Map();
  #screenMounts = new Map();
  #nextSurface = 0;
  #nextScreenMount = 0;
  #localeRevision = 0;
  #currentLocale = null;
  #now;

  constructor({
    core, windows, systemServices, mountSandboxedApplication,
    createApplicationApi, createApplicationApiShape, resolvePackage = null, now = () => Date.now()
  }) {
    if (!core || !windows || !systemServices || typeof mountSandboxedApplication !== "function" ||
        typeof createApplicationApi !== "function" || typeof createApplicationApiShape !== "function") {
      throw new TypeError("ActivityManager dependencies are required");
    }
    this.#core = core;
    this.#windows = windows;
    this.#systemServices = systemServices;
    this.#mountSandboxedApplication = mountSandboxedApplication;
    this.#createApplicationApi = createApplicationApi;
    this.#createApplicationApiShape = createApplicationApiShape;
    this.#resolvePackage = typeof resolvePackage === "function" ? resolvePackage : null;
    this.#now = now;
  }

  #sessionPackageKey(session) {
    return packageRuntimeKey({ id: session?.appId }, session);
  }

  #findRuntime(appId, userUid = "local", distribution = null, ownerUid = null) {
    const candidates = [...this.#packages.values()].filter(runtime => runtime.record.id === appId);
    if (distribution === "system" || ownerUid === "system") {
      return candidates.find(runtime => runtime.session.packageDistribution === "system" &&
        runtime.session.packageOwnerUid === "system" &&
        (runtime.session.userUid || runtime.session.uid) === userUid) || null;
    }
    if (distribution === "user") {
      const targetOwner = ownerUid || userUid;
      if (targetOwner !== userUid) throw appError("EACCES", "An activity intent cannot target another user's package");
      return candidates.find(runtime => runtime.session.packageDistribution === "user" &&
        runtime.session.packageOwnerUid === targetOwner) || null;
    }
    const userRuntime = candidates.find(runtime => runtime.session.packageDistribution === "user" &&
      runtime.session.packageOwnerUid === userUid);
    return userRuntime || candidates.find(runtime => runtime.session.packageDistribution === "system" &&
      runtime.session.packageOwnerUid === "system" && runtime.session.userUid === userUid) || null;
  }

  setPackageResolver(resolvePackage) {
    if (resolvePackage !== null && typeof resolvePackage !== "function") {
      throw new TypeError("Activity package resolver must be a function or null");
    }
    this.#resolvePackage = resolvePackage;
  }

  registerPackage({
    record, session, modules = null, styles = "", loadModules = null,
    loadActivity = null, mountActivity = null, mountScreen = null,
    getLocalization, windowProcessOptions, onLastWindowClosed = null
  }) {
    const trustedMount = typeof mountActivity === "function" || typeof mountScreen === "function";
    if (!record?.id || !session || !Array.isArray(record.activities) ||
        (!modules && typeof loadModules !== "function" &&
          !(trustedMount && typeof loadActivity === "function")) ||
        (trustedMount && typeof loadActivity !== "function") ||
        typeof getLocalization !== "function" || typeof windowProcessOptions !== "function") {
      throw new TypeError("Activity package registration is incomplete");
    }
    const key = packageRuntimeKey(record, session);
    this.unregisterPackage({ appId: record.id, distribution: session.packageDistribution,
      ownerUid: session.packageOwnerUid, userUid: session.userUid || session.uid });
    const workerEntryBundles = new Map();
    const resolveProcessEntry = async (callerSession, entryPath) => {
      if (callerSession !== session) {
        throw appError("EACCES", "A different process cannot borrow this package's Worker entrypoint");
      }
      const cached = workerEntryBundles.get(entryPath);
      if (cached) return cached.entryUrl;
      const loaded = modules && modules[entryPath] !== undefined
        ? { modules }
        : typeof loadModules === "function" ? await loadModules(entryPath) : null;
      if (!loaded?.modules) {
        throw appError("ENOENT", "Application Worker entry is not present in the installed package");
      }
      const workerBundle = createApplicationWorkerEntry(loaded.modules, entryPath);
      workerEntryBundles.set(entryPath, workerBundle);
      return workerBundle.entryUrl;
    };
    const cleanupWorkerEntries = () => {
      for (const bundle of workerEntryBundles.values()) {
        try { bundle.release(); } catch {}
      }
      workerEntryBundles.clear();
    };
    const api = this.#createApplicationApi(this.#core, {
      appId: record.id, activities: this,
      requestedCapabilities: Array.isArray(record.requested) ? record.requested : [],
      resolveProcessEntry
    });
    const apiShape = this.#createApplicationApiShape(api);
    const runtime = {
      key, record, session, modules, styles, loadModules, loadActivity,
      mountActivity, mountScreen,
      moduleLoads: new Map(), api, apiShape, getLocalization, onLastWindowClosed,
      localeTargets: new Set(), windowIds: new Map(),
      cleanupWorkerEntries
    };
    this.#packages.set(key, runtime);

    for (const activity of record.activities) {
      const legacyLocalUserPackage = session.packageDistribution === "user" &&
        session.packageOwnerUid === "local" && (session.userUid || session.uid) === "local";
      const windowId = activityWindowId(record.id, activity.id,
        legacyLocalUserPackage ? record.id : key);
      runtime.windowIds.set(activity.id, windowId);
      this.#windows.registerApp({
        id: windowId,
        packageId: record.id,
        packageKey: key,
        packageName: record.name,
        name: activity.id === "main" ? record.name : record.name + " · " + activity.id,
        version: record.version
      }, async (root, context) => {
        if (runtime.mountActivity) {
          const lease = await runtime.loadActivity(activity.entry);
          let dispose = null;
          try {
            if (this.#packages.get(key) !== runtime) {
              throw appError("ESTALE", "Application package changed during activity loading");
            }
            const mounted = await runtime.mountActivity({
              root, activity, args: context.args || null, context,
              core: this.#core, session: context.session || session,
              windowId: context.windowId, module: lease.module,
              getModuleUrl: lease.getModuleUrl?.bind(lease),
              registerProcessRuntime: context.registerProcessRuntime,
              accountExecution: context.accountExecution,
              windowManager: context.windowManager
            });
            dispose = typeof mounted === "function" ? mounted :
              typeof mounted?.dispose === "function" ? () => mounted.dispose() : null;
          } catch (error) {
            try { await lease.release?.(); } catch {}
            throw error;
          }
          return async () => {
            try { await dispose?.(); }
            finally { await lease.release?.(); }
          };
        }

        const localization = await runtime.getLocalization(this.#currentLocale);
        let bundle = runtime.modules ? { modules: runtime.modules, styles: runtime.styles } : null;
        if (!bundle) {
          let pending = runtime.moduleLoads.get(activity.entry);
          if (!pending) {
            pending = runtime.loadModules(activity.entry).finally(() =>
              runtime.moduleLoads.delete(activity.entry)
            );
            runtime.moduleLoads.set(activity.entry, pending);
          }
          bundle = await pending;
          if (this.#packages.get(key) !== runtime) {
            throw appError("ESTALE", "Application package changed during lazy module loading");
          }
        }
        const dispose = await this.#mountSandboxedApplication({
          root, api, session: context.session || session, modules: bundle.modules,
          entry: activity.entry, styles: bundle.styles ?? styles, apiShape, localization,
          windowId: context.windowId, onError: context.onError,
          registerProcessRuntime: context.registerProcessRuntime,
          accountExecution: context.accountExecution
        });
        if (typeof dispose.setLocale === "function") {
          runtime.localeTargets.add(dispose.setLocale);
          const revision = this.#localeRevision;
          const latest = await runtime.getLocalization(this.#currentLocale);
          if (revision === this.#localeRevision) dispose.setLocale(latest);
        }
        return () => {
          runtime.localeTargets.delete(dispose.setLocale);
          return dispose();
        };
      });
    }
    runtime.windowProcessOptions = windowProcessOptions;
    return Object.freeze({ appId: record.id, packageKey: key, activities: record.activities.length });
  }

  hasMountedScreen(appId, identity = null) {
    const matches = item => {
      if (item.appId !== appId) return false;
      if (!identity) return true;
      return (identity.distribution === undefined || item.distribution === identity.distribution) &&
        (identity.ownerUid === undefined || item.ownerUid === identity.ownerUid) &&
        (identity.userUid === undefined || item.userUid === identity.userUid);
    };
    return [...this.#screenMounts.values()].some(item => matches(item) && !item.closing) ||
      [...this.#surfaces.values()].some(item => matches(item) && !item.closing);
  }

  unregisterPackage(identity) {
    const descriptor = typeof identity === "string" ? { appId: identity } : identity || {};
    const appId = descriptor.appId || descriptor.id;
    if (typeof appId !== "string") return false;
    const entries = [...this.#packages.entries()].filter(([, runtime]) =>
      runtime.record.id === appId &&
      (descriptor.distribution === undefined || runtime.session.packageDistribution === descriptor.distribution) &&
      (descriptor.ownerUid === undefined || runtime.session.packageOwnerUid === descriptor.ownerUid) &&
      (descriptor.userUid === undefined || runtime.session.userUid === descriptor.userUid));
    for (const [key, runtime] of entries) {
      runtime.cleanupWorkerEntries?.();
      for (const windowId of runtime.windowIds.values()) this.#windows.unregisterApp(windowId);
      this.#packages.delete(key);
      for (const [mountId, mount] of [...this.#screenMounts]) {
        if (mount.packageKey === key) void this.#closeScreenMount(mountId, "package_unregistered");
      }
      for (const [surfaceId, surface] of [...this.#surfaces]) {
        if (surface.targetPackageKey === key) void this.#closeSurface(surfaceId, "target_unregistered");
      }
    }
    return entries.length > 0;
  }

  async setSystemLocale(locale) {
    if (typeof locale !== "string") return;
    this.#currentLocale = locale;
    const revision = ++this.#localeRevision;
    for (const runtime of this.#packages.values()) {
      if (!runtime.localeTargets.size) continue;
      let localization;
      try { localization = await runtime.getLocalization(locale); }
      catch (error) {
        console.error("Could not load application locale", runtime.record.id, error);
        continue;
      }
      if (revision !== this.#localeRevision) return;
      for (const setter of [...runtime.localeTargets]) {
        try {
          if (!setter(localization)) runtime.localeTargets.delete(setter);
        } catch { runtime.localeTargets.delete(setter); }
      }
    }
  }

  async startActivity(callerSession, rawIntent) {
    await this.#assertActive(callerSession);
    const intent = normalizeIntent(rawIntent);
    const { runtime, activity } = await this.#resolve(callerSession, intent);
    await this.#assertActive(runtime.session);
    const crossApp = this.#sessionPackageKey(callerSession) !== runtime.key;
    if (crossApp && !activity.exported) throw appError("EACCES", "Activity is not exported");
    const data = validateActivityData(activity, intent.data);
    const args = {
      activityId: activity.id,
      intent: { action: intent.action, mimeType: intent.mimeType, data },
      origin: { appId: callerSession.appId, uid: callerSession.uid }
    };
    const parentHost = this.#getActivityHost(callerSession.processId);
    const parentWindowId = parentHost?.windowId || null;
    let openedWindowId = null;
    const createWindowOptions = (targetRuntime = runtime) => ({
      ...targetRuntime.windowProcessOptions(targetRuntime.session, args),
      onActivityClosed: ({ result = null } = {}) => {
        const resultTarget = parentHost?.dialogLayer || parentHost?.activityLayer;
        const EventCtor = resultTarget?.ownerDocument?.defaultView?.CustomEvent || globalThis.CustomEvent;
        if (resultTarget && typeof EventCtor === "function") {
          resultTarget.dispatchEvent(new EventCtor("baklava:activity-result", {
            detail: { appId: targetRuntime.record.id, activityId: activity.id, result }
          }));
        }
        const hasOtherActivityInstances = this.#windows.hasActivityInstances?.(targetRuntime.record.id) === true ||
          (this.#windows.list?.() || []).some(item => item.activities?.includes(targetRuntime.record.id));
        if (!hasOtherActivityInstances && !this.hasMountedScreen(targetRuntime.record.id, {
          distribution: targetRuntime.session.packageDistribution,
          ownerUid: targetRuntime.session.packageOwnerUid,
          userUid: targetRuntime.session.userUid
        })) return targetRuntime.onLastWindowClosed?.();
      },
      onBack: parentWindowId ? async () => {
        if (openedWindowId) await this.#windows.close(openedWindowId);
        this.#windows.focus(parentWindowId);
      } : null,
      onRestart: async () => {
        // Closing a crashed window may release an otherwise-idle package and
        // unregister its WindowManager entry. Resolve the package again before
        // WindowManager.launch() attempts to reuse that entry.
        const resolved = await this.#resolve(callerSession, intent);
        if (resolved.activity.id !== activity.id) {
          throw appError("ESTALE", "The Activity changed while its crashed window was restarting");
        }
        // Package re-resolution may create a new app-container Kernel session.
        // Build every process option and lifecycle callback from that fresh
        // runtime rather than the stale runtime captured by the failed window.
        return createWindowOptions(resolved.runtime);
      },
      onLastWindowClosed: () => {
        const activityWindowIds = new Set(targetRuntime.windowIds.values());
        const hasOtherActivityWindows = (this.#windows.list?.() || [])
          .some(item => activityWindowIds.has(item.appId));
        if (!hasOtherActivityWindows && !this.hasMountedScreen(targetRuntime.record.id, {
          distribution: targetRuntime.session.packageDistribution,
          ownerUid: targetRuntime.session.packageOwnerUid,
          userUid: targetRuntime.session.userUid
        })) {
          return targetRuntime.onLastWindowClosed?.();
        }
      },
      singleton: activity.launchMode === "singleTask"
    });
    const windowOptions = createWindowOptions();
    if (activity.presentation === "dialog" || activity.presentation === "fullscreen-dialog") {
      const dialogLayer = parentHost?.dialogLayer || parentHost?.activityLayer;
      if (!dialogLayer) {
        throw appError("ESTALE", "A dialog Activity requires an active parent window or screen");
      }
      const fullscreen = activity.presentation === "fullscreen-dialog";
      if (fullscreen && !this.#core.policy.check(runtime.session, "ui.dialog.fullscreen")) {
        throw appError("EACCES", "The fullscreen dialog Activity owner requires ui.dialog.fullscreen");
      }
      if (typeof this.#windows.launchDialog !== "function") {
        throw appError("ENOSYS", "Window Manager dialog Activity host is unavailable");
      }
      const dialogId = this.#windows.launchDialog(
        runtime.windowIds.get(activity.id),
        dialogLayer,
        { ...windowOptions, fullscreen, parentWindowId }
      );
      return { windowId: parentWindowId, dialogId, appId: runtime.record.id, activityId: activity.id };
    }
    let windowId;
    if (parentWindowId && typeof this.#windows.pushActivity === "function") {
      await this.#windows.pushActivity(parentWindowId, runtime.windowIds.get(activity.id), windowOptions);
      windowId = parentWindowId;
    } else {
      windowId = this.#windows.launch(runtime.windowIds.get(activity.id), windowOptions);
    }
    openedWindowId = windowId;
    return { windowId, appId: runtime.record.id, activityId: activity.id };
  }

  async finishActivity(session, result = null) {
    await this.#assertActive(session);
    const surface = [...this.#surfaces.values()].find(item =>
      item.processId === session?.processId
    );
    if (surface) return this.#closeSurface(surface.id, "activity_finished", result);
    const screenMount = [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === session?.processId
    );
    if (screenMount) return this.#closeScreenMount(screenMount.id, "activity_finished");
    if (typeof this.#windows.closeProcess === "function") {
      return this.#windows.closeProcess(session?.processId, result === undefined ? null : result);
    }
    throw appError("ENOSYS", "Activity window lifecycle is unavailable");
  }

  canBackScreen(processId) {
    const mount = [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === processId && !item.closing
    );
    return mount ? this.canBackSystemTask(mount.childSession) : false;
  }

  async backScreen(processId) {
    const mount = [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === processId && !item.closing
    );
    if (!mount) return false;
    return this.backSystemTask(mount.childSession);
  }

  canBackSystemTask(session) {
    const processId = session?.processId;
    if (!processId) return false;
    if (this.#core.design?.canGoBack?.(session) === true) return true;
    return [...this.#surfaces.values()].some(item => item.parentProcessId === processId && !item.closing) ||
      [...this.#screenMounts.values()].some(item => item.parentProcessId === processId && !item.closing);
  }

  async backSystemTask(session) {
    await this.#assertActive(session);
    if (this.#core.design?.back?.(session) === true) return true;
    const processId = session?.processId;
    const childSurface = [...this.#surfaces.values()].reverse().find(item =>
      item.parentProcessId === processId && !item.closing
    );
    if (childSurface) return this.#closeSurface(childSurface.id, "back");
    const childScreen = [...this.#screenMounts.values()].reverse().find(item =>
      item.parentProcessId === processId && !item.closing
    );
    if (childScreen) return this.#closeScreenMount(childScreen.id, "back");
    return false;
  }

  async backActivity(session) {
    await this.#assertActive(session);
    if (this.#core.design?.back?.(session) === true) return true;
    const processId = session?.processId;
    // Back unwinds the most recently embedded child before leaving its parent
    // Activity. Map insertion order is the supervisor-owned navigation order;
    // app code cannot nominate or close another process by supplying an ID.
    const childSurface = [...this.#surfaces.values()].reverse().find(item =>
      item.parentProcessId === processId && !item.closing
    );
    if (childSurface) return this.#closeSurface(childSurface.id, "back");
    const childScreen = [...this.#screenMounts.values()].reverse().find(item =>
      item.parentProcessId === processId && !item.closing
    );
    if (childScreen) return this.#closeScreenMount(childScreen.id, "back");
    const surface = [...this.#surfaces.values()].find(item =>
      item.processId === processId && !item.closing
    );
    if (surface) return this.#closeSurface(surface.id, "back");
    // A desktop-provider screen is the root task surface, not a dismissible
    // child Activity. Only its embedded descendants are unwound by Back.
    if (typeof this.#windows.backProcess === "function") {
      return this.#windows.backProcess(processId);
    }
    return false;
  }

  async embedActivity(callerSession, rawIntent, slotId, bounds) {
    await this.#assertActive(callerSession);
    const intent = normalizeIntent(rawIntent);
    if (typeof slotId !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(slotId)) {
      throw appError("EINVAL", "Invalid embedded screen slot ID");
    }
    const { runtime, activity } = await this.#resolve(callerSession, intent);
    await this.#assertActive(runtime.session);
    const crossApp = this.#sessionPackageKey(callerSession) !== runtime.key;
    if ((crossApp && !activity.exported) || !activity.embeddable ||
        !(activity.embeddableTo.includes("*") || activity.embeddableTo.includes(callerSession.appId))) {
      throw appError("EACCES", "Target activity has not authorized this embedding relationship");
    }
    if (crossApp) {
      const scope = { targetAppId: runtime.record.id,
        targetDistribution: runtime.session.packageDistribution,
        targetOwnerUid: runtime.session.packageOwnerUid,
        activityId: activity.id };
      if (!this.#core.policy.check(callerSession, "application.screen.embed", scope)) {
        throw appError("EACCES", "Cross-app embedding requires the exact application.screen.embed grant");
      }
    }
    const data = validateActivityData(activity, intent.data);
    // Embedded screens use the same lazy package source loader as ordinary
    // windows. `runtime.modules` is intentionally null for installed BAPs;
    // their module graph is fetched on demand and deduplicated per entry.
    let bundle = runtime.modules ? { modules: runtime.modules, styles: runtime.styles } : null;
    if (!bundle) {
      let pending = runtime.moduleLoads.get(activity.entry);
      if (!pending) {
        pending = Promise.resolve(runtime.loadModules(activity.entry)).finally(() =>
          runtime.moduleLoads.delete(activity.entry)
        );
        runtime.moduleLoads.set(activity.entry, pending);
      }
      bundle = await pending;
      if (this.#packages.get(runtime.key) !== runtime) {
        throw appError("ESTALE", "Application package changed during embedded Activity loading");
      }
    }
    if (!bundle?.modules || typeof bundle.modules !== "object") {
      throw appError("ENOENT", "Embedded Activity package modules are unavailable: " + activity.entry);
    }
    const parentProcessId = callerSession.processId;
    const host = this.#getActivityHost(parentProcessId);
    if (!host?.activityLayer) throw appError("ESTALE", "Destination activity surface is no longer available");
    const siblings = [...this.#surfaces.values()].filter(item => item.parentProcessId === parentProcessId);
    if (siblings.length >= MAX_EMBEDDED_SURFACES_PER_PROCESS) {
      throw appError("EDQUOT", "An application process may embed at most four screens");
    }
    const surfaceId = "surface-" + (++this.#nextSurface);
    const args = {
      activityId: activity.id,
      intent: { action: intent.action, mimeType: intent.mimeType, data },
      origin: { appId: callerSession.appId, uid: callerSession.uid, processId: callerSession.processId },
      embedded: true
    };
    // Same-package screens remain children of the hosting activity, preserving
    // nested-screen lifetime. A cross-app embed is instead a child of the
    // target application's root session. It must never inherit the caller's
    // unrelated app identity or sandbox mode.
    const samePackage = this.#sessionPackageKey(callerSession) === runtime.key;
    const processParent = samePackage ? callerSession : runtime.session;
    const childSession = this.#systemServices.processStart({
      appId: processParent.appId,
      uid: processParent.uid,
      userUid: processParent.userUid,
      packageDistribution: processParent.packageDistribution,
      sandboxMode: processParent.sandboxMode,
      parentSession: processParent,
      processName: runtime.record.name + " · " + activity.id + " (embedded)",
      processKind: "application-activity",
      processRole: "embedded-activity",
      args
    });
    const ownerDocument = host.activityLayer.ownerDocument;
    const surfaceElement = ownerDocument.createElement("div");
    surfaceElement.className = "baklava-activity-surface";
    surfaceElement.dataset.activitySurface = surfaceId;
    surfaceElement.style.position = "absolute";
    surfaceElement.style.overflow = "hidden";
    surfaceElement.style.pointerEvents = "auto";
    surfaceElement.style.background = "var(--md-sys-color-surface, #121318)";
    surfaceElement.style.borderRadius = "12px";
    surfaceElement.style.boxShadow = "0 8px 28px rgba(0,0,0,.24)";
    const contentElement = ownerDocument.createElement("div");
    contentElement.className = "baklava-activity-content";
    Object.assign(contentElement.style, { position: "absolute", inset: "0", overflow: "hidden" });
    const activityLayer = ownerDocument.createElement("div");
    activityLayer.className = "baklava-activity-layer";
    activityLayer.dataset.baklavaActivityLayer = "true";
    Object.assign(activityLayer.style, {
      position: "absolute", inset: "0", overflow: "hidden",
      pointerEvents: "none", zIndex: "10"
    });
    surfaceElement.append(contentElement, activityLayer);
    host.activityLayer.append(surfaceElement);
    const surface = {
      id: surfaceId,
      targetAppId: runtime.record.id,
      targetPackageKey: runtime.key,
      distribution: runtime.session.packageDistribution,
      ownerUid: runtime.session.packageOwnerUid,
      userUid: runtime.session.userUid,
      activityId: activity.id,
      parentProcessId,
      processId: childSession.processId,
      ownerProcessId: childSession.processId,
      element: surfaceElement,
      contentElement,
      activityLayer,
      disposeMount: null,
      detachParent: null,
      lastUpdateAt: 0,
      childSession,
      childCleanups: new Set(),
      closing: false
    };
    this.#surfaces.set(surfaceId, surface);
    this.#windows.refreshBackState?.();
    surface.detachParent = this.#registerParentCleanup(parentProcessId,
      () => this.#closeSurface(surfaceId, "parent_closed"));
    try {
      this.#positionSurface(surface, bounds);
      const localization = await runtime.getLocalization(this.#currentLocale);
      const mounted = await this.#mountSandboxedApplication({
        root: contentElement,
        api: runtime.api,
        session: childSession,
        modules: bundle.modules,
        entry: activity.entry,
        styles: bundle.styles ?? runtime.styles,
        apiShape: runtime.apiShape,
        localization,
        windowId: surfaceId,
        registerProcessRuntime: executor => this.#systemServices.processAttachRuntime(
          childSession,
          {
            signal: executor?.signal,
            terminate: reason => this.#closeSurface(surfaceId, reason || "kernel_terminated", null, true)
          }
        ),
        accountExecution: durationMs => this.#systemServices.processAccountExecution(childSession, durationMs)
      });
      surface.disposeMount = mounted;
      if (typeof mounted.setLocale === "function") {
        runtime.localeTargets.add(mounted.setLocale);
        const revision = this.#localeRevision;
        const latest = await runtime.getLocalization(this.#currentLocale);
        if (revision === this.#localeRevision) mounted.setLocale(latest);
      }
      return { surfaceId, appId: runtime.record.id, activityId: activity.id };
    } catch (error) {
      await this.#closeSurface(surfaceId, "mount_failed");
      throw error;
    }
  }

  async mountScreen(appId, activityId, root, {
    uid = "local", userUid = uid, distribution = null, ownerUid = null
  } = {}) {
    if (typeof appId !== "string" || typeof activityId !== "string" ||
        typeof uid !== "string" || typeof userUid !== "string" ||
        (distribution !== null && !["system", "user"].includes(distribution)) ||
        (ownerUid !== null && typeof ownerUid !== "string") || !root?.ownerDocument) {
      throw appError("EINVAL", "A screen activity, package identity, user UID and mount element are required");
    }
    const runtime = this.#findRuntime(appId, userUid, distribution, ownerUid);
    if (!runtime) throw appError("ENOENT", "Desktop application is not registered with Activity Manager");
    await this.#assertActive(runtime.session);
    const activity = runtime.record.activities.find(item => item.id === activityId);
    if (!activity || activity.screen !== true) {
      throw appError("EACCES", "The selected activity is not declared as a screen activity");
    }

    const mountId = "screen-" + (++this.#nextScreenMount);
    // A screen is a child of the package container, so its immutable process
    // identity comes from the registered runtime, never from the UI caller's
    // optional UID argument (system services often have uid=system while the
    // active desktop user is a regular user).
    const childSession = this.#systemServices.processStart({
      appId: runtime.session.appId,
      uid: runtime.session.uid,
      userUid: runtime.session.userUid,
      packageDistribution: runtime.session.packageDistribution,
      sandboxMode: runtime.session.sandboxMode,
      parentSession: runtime.session,
      processName: runtime.record.name + " · " + activity.id + " (screen)",
      processKind: "application-screen",
      processRole: "desktop-screen",
      args: {
        activityId: activity.id,
        intent: { action: null, mimeType: null, data: {} },
        origin: { appId: "com.system.defaults", uid: runtime.session.userUid || uid }
      }
    });
    const mountRecord = {
      id: mountId,
      appId,
      packageKey: runtime.key,
      distribution: runtime.session.packageDistribution,
      ownerUid: runtime.session.packageOwnerUid,
      userUid: runtime.session.userUid || runtime.session.uid,
      activityId,
      root,
      parentProcessId: runtime.session.processId,
      childSession,
      disposeMount: null,
      releaseModule: null,
      childCleanups: new Set(),
      closing: false
    };
    this.#screenMounts.set(mountId, mountRecord);
    this.#windows.refreshBackState?.();

    try {
      let bundle = null;
      if (!runtime.mountScreen) {
        bundle = runtime.modules ? { modules: runtime.modules, styles: runtime.styles } : null;
        if (!bundle) {
          let pending = runtime.moduleLoads.get(activity.entry);
          if (!pending) {
            pending = runtime.loadModules(activity.entry).finally(() =>
              runtime.moduleLoads.delete(activity.entry)
            );
            runtime.moduleLoads.set(activity.entry, pending);
          }
          bundle = await pending;
          if (this.#packages.get(runtime.key) !== runtime || this.#screenMounts.get(mountId) !== mountRecord) {
            throw appError("ESTALE", "The desktop package changed during screen activity loading");
          }
        }
      }
      let mounted;
      if (runtime.mountScreen) {
        const lease = await runtime.loadActivity(activity.entry);
        mountRecord.releaseModule = () => lease.release?.();
        if (this.#packages.get(runtime.key) !== runtime || this.#screenMounts.get(mountId) !== mountRecord) {
          throw appError("ESTALE", "The desktop package changed during screen activity loading");
        }
        const registerProcessRuntime = executor => this.#systemServices.processAttachRuntime(
          childSession,
          {
            signal: executor?.signal,
            terminate: reason => this.#closeScreenMount(mountId, reason || "kernel_terminated", true)
          }
        );
        mounted = await runtime.mountScreen({
          root, activity, args: childSession.args, core: this.#core,
          session: childSession, windowId: mountId, module: lease.module,
          getModuleUrl: lease.getModuleUrl?.bind(lease),
          registerProcessRuntime, accountExecution: durationMs =>
            this.#systemServices.processAccountExecution(childSession, durationMs),
          close: reason => this.#closeScreenMount(mountId, reason || "activity_finished"),
          windowManager: null
        });
        mountRecord.disposeMount = typeof mounted === "function" ? mounted :
          typeof mounted?.dispose === "function" ? () => mounted.dispose() : null;
      } else {
        const localization = await runtime.getLocalization(this.#currentLocale);
        mounted = await this.#mountSandboxedApplication({
          root,
          api: runtime.api,
          session: childSession,
          modules: bundle.modules,
          entry: activity.entry,
          styles: bundle.styles ?? runtime.styles,
          apiShape: runtime.apiShape,
          localization,
          windowId: mountId,
          registerProcessRuntime: executor => this.#systemServices.processAttachRuntime(
            childSession,
            {
              signal: executor?.signal,
              terminate: reason => this.#closeScreenMount(mountId, reason || "kernel_terminated", true)
            }
          ),
          accountExecution: durationMs => this.#systemServices.processAccountExecution(childSession, durationMs)
        });
        mountRecord.disposeMount = mounted;
        if (typeof mounted.setLocale === "function") {
          runtime.localeTargets.add(mounted.setLocale);
          const revision = this.#localeRevision;
          const latest = await runtime.getLocalization(this.#currentLocale);
          if (revision === this.#localeRevision) mounted.setLocale(latest);
        }
      }
      return Object.freeze({
        id: mountId,
        appId,
        activityId,
        processId: childSession.processId,
        dispose: () => this.#closeScreenMount(mountId, "desktop_changed")
      });
    } catch (error) {
      await this.#closeScreenMount(mountId, "screen_mount_failed");
      throw error;
    }
  }

  async #closeScreenMount(mountId, reason, fromKernel = false) {
    const mount = this.#screenMounts.get(mountId);
    if (!mount || mount.closing) return false;
    mount.closing = true;
    for (const cleanup of [...mount.childCleanups]) {
      try { await cleanup(); }
      catch (error) { console.error("Embedded screen cleanup failed", mountId, error); }
    }
    mount.childCleanups.clear();
    this.#screenMounts.delete(mountId);
    this.#windows.refreshBackState?.();
    const runtime = this.#packages.get(mount.packageKey);
    if (runtime && typeof mount.disposeMount?.setLocale === "function") {
      runtime.localeTargets.delete(mount.disposeMount.setLocale);
    }
    try { await mount.disposeMount?.(); }
    catch (error) { console.error("Desktop screen activity cleanup failed", mount.appId, error); }
    mount.disposeMount = null;
    try { await mount.releaseModule?.(); }
    catch (error) { console.error("Desktop screen module release failed", mount.appId, error); }
    mount.releaseModule = null;
    try { this.#core.design?.releaseSession?.(mount.childSession); }
    catch (error) { console.error("Desktop screen design cleanup failed", mount.appId, error); }
    if (!fromKernel) {
      try { await this.#systemServices.processTerminate(mount.childSession, reason); }
      catch (error) {
        if (error?.code !== "ESTALE" && error?.code !== "ESRCH") console.error(error);
      }
    }
    return { id: mountId, closed: true, reason };
  }

  async updateEmbeddedSurface(callerSession, surfaceId, bounds) {
    await this.#assertActive(callerSession);
    const surface = this.#surfaces.get(surfaceId);
    if (!surface || surface.parentProcessId !== callerSession?.processId) {
      throw appError("ESTALE", "Embedded screen does not belong to this caller");
    }
    const now = this.#now();
    if (now - surface.lastUpdateAt < MIN_SURFACE_UPDATE_INTERVAL_MS) {
      throw appError("EBUSY", "Embedded screen geometry update is throttled");
    }
    this.#positionSurface(surface, bounds);
    surface.lastUpdateAt = now;
    return { surfaceId, updated: true };
  }

  async unembedActivity(callerSession, surfaceId) {
    await this.#assertActive(callerSession);
    const surface = this.#surfaces.get(surfaceId);
    if (!surface || surface.parentProcessId !== callerSession?.processId) {
      throw appError("ESTALE", "Embedded screen does not belong to this caller");
    }
    return this.#closeSurface(surfaceId, "unembedded");
  }

  async #assertActive(session) {
    if (!session?.processId) throw appError("ESTALE", "Activity caller has no live Kernel process identity");
    try { await this.#systemServices.processStatus(session); }
    catch (error) {
      throw appError(error?.code || "ESTALE", "Activity caller or target process is no longer active");
    }
  }

  async #resolve(callerSession, intent) {
    let matches = [];
    const userUid = callerSession?.userUid || callerSession?.uid || "local";
    if (intent.appId || intent.activityId) {
      if (!intent.appId) throw appError("EINVAL", "activityId requires an appId");
      if (intent.distribution === "user" && intent.ownerUid && intent.ownerUid !== userUid) {
        throw appError("EACCES", "An activity intent cannot target another user's package");
      }
      let runtime = this.#findRuntime(intent.appId, userUid, intent.distribution, intent.ownerUid);
      const userRuntimeExists = [...this.#packages.values()].some(item => item.record.id === intent.appId &&
        item.session.packageDistribution === "user" && item.session.packageOwnerUid === userUid);
      if ((!runtime || !userRuntimeExists && !intent.distribution) && this.#resolvePackage) {
        await this.#resolvePackage(intent.appId, userUid, intent.distribution, intent.ownerUid);
        runtime = this.#findRuntime(intent.appId, userUid, intent.distribution, intent.ownerUid);
      }
      if (!runtime) throw appError("ENOENT", "Target application is not installed or running");
      const activity = runtime.record.activities.find(item =>
        item.id === (intent.activityId || "main"));
      if (!activity) throw appError("ENOENT", "Target activity is not declared");
      matches = [{ runtime, activity }];
    } else if (intent.action || intent.mimeType) {
      const resolvedByApp = new Map();
      for (const runtime of this.#packages.values()) {
        const current = resolvedByApp.get(runtime.record.id);
        const preferred = runtime.session.packageDistribution === "user" &&
          runtime.session.packageOwnerUid === userUid;
        if (!current || preferred) resolvedByApp.set(runtime.record.id, runtime);
      }
      for (const runtime of resolvedByApp.values()) {
        for (const activity of runtime.record.activities) {
          const actionMatch = !intent.action || activity.actions.includes(intent.action);
          const mimeMatch = !intent.mimeType || activity.mimeTypes.some(pattern =>
            pattern === intent.mimeType ||
            pattern.endsWith("/*") && intent.mimeType.startsWith(pattern.slice(0, -1))
          );
          if (actionMatch && mimeMatch) matches.push({ runtime, activity });
        }
      }
      if (!matches.length) throw appError("ENOENT", "No activity matches this action or MIME type");
      if (matches.length > 1) throw appError("EAMBIGUOUS", "Multiple activities match this intent");
    } else {
      throw appError("EINVAL", "Activity intent must specify an appId/activityId or action/MIME type");
    }
    const resolved = matches[0];
    if (resolved.runtime.key !== this.#sessionPackageKey(callerSession) && !resolved.activity.exported) {
      throw appError("EACCES", "Target activity is not exported");
    }
    return resolved;
  }

  #getActivityHost(processId) {
    const windowHost = this.#windows.getActivityHost?.(processId);
    if (windowHost) return windowHost;
    const parentScreen = [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === processId && !item.closing
    );
    if (parentScreen?.root) {
      return { appId: parentScreen.appId, activityLayer: parentScreen.root, dialogLayer: parentScreen.root };
    }
    const parentSurface = [...this.#surfaces.values()].find(item =>
      item.processId === processId && !item.closing
    );
    if (!parentSurface) return null;
    const activityLayer = parentSurface.activityLayer ||
      parentSurface.element.querySelector("[data-baklava-activity-layer]");
    return activityLayer ? {
      appId: parentSurface.targetAppId, activityLayer,
      dialogLayer: parentSurface.activityLayer || activityLayer || parentSurface.element
    } : null;
  }

  #registerParentCleanup(processId, cleanup) {
    const detachWindow = this.#windows.registerChildCleanup?.(processId, cleanup);
    if (detachWindow) return detachWindow;
    const parent = [...this.#surfaces.values()].find(item =>
      item.processId === processId && !item.closing
    ) || [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === processId && !item.closing
    );
    if (!parent) return null;
    parent.childCleanups.add(cleanup);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      parent.childCleanups.delete(cleanup);
    };
  }

  #positionSurface(surface, bounds) {
    if (!isPlainObject(bounds) ||
        ["x", "y", "width", "height", "viewportWidth", "viewportHeight"].some(key =>
          !Number.isFinite(bounds[key])) ||
        bounds.width < 24 || bounds.height < 24 ||
        bounds.viewportWidth < 1 || bounds.viewportHeight < 1 ||
        bounds.width > 4096 || bounds.height > 4096 ||
        bounds.viewportWidth > 16384 || bounds.viewportHeight > 16384) {
      throw appError("EINVAL", "Embedded screen bounds are invalid or exceed limits");
    }
    const layer = surface.element.parentElement;
    const width = Math.max(1, layer.clientWidth);
    const height = Math.max(1, layer.clientHeight);
    const sx = width / bounds.viewportWidth;
    const sy = height / bounds.viewportHeight;
    const left = Math.max(0, Math.min(width - 1, bounds.x * sx));
    const top = Math.max(0, Math.min(height - 1, bounds.y * sy));
    const actualWidth = Math.max(24, Math.min(width - left, bounds.width * sx));
    const actualHeight = Math.max(24, Math.min(height - top, bounds.height * sy));
    Object.assign(surface.element.style, {
      left: left + "px", top: top + "px",
      width: actualWidth + "px", height: actualHeight + "px"
    });
  }

  async #closeSurface(surfaceId, reason, result = null, fromKernel = false) {
    const surface = this.#surfaces.get(surfaceId);
    if (!surface || surface.closing) return false;
    surface.closing = true;
    for (const cleanup of [...surface.childCleanups]) {
      try { await cleanup(); } catch (error) {
        console.error("Nested embedded activity cleanup failed", surfaceId, error);
      }
    }
    surface.childCleanups.clear();
    this.#surfaces.delete(surfaceId);
    this.#windows.refreshBackState?.();
    surface.detachParent?.();
    surface.detachParent = null;
    const runtime = this.#packages.get(surface.targetPackageKey);
    if (runtime && typeof surface.disposeMount?.setLocale === "function") {
      runtime.localeTargets.delete(surface.disposeMount.setLocale);
    }
    try { await surface.disposeMount?.(); } catch (error) {
      console.error("Embedded activity cleanup failed", surfaceId, error);
    }
    surface.disposeMount = null;
    surface.element.remove();
    if (!fromKernel) {
      try { await this.#systemServices.processTerminate(surface.childSession, reason); }
      catch (error) {
        if (error?.code !== "ESTALE" && error?.code !== "ESRCH") console.error(error);
      }
    }
    return { surfaceId, closed: true, reason, result };
  }
}