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

function validateActivityData(activity, data) {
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
    if ((type === "number" || type === "integer") &&
        (item < descriptor.minimum || item > descriptor.maximum)) {
      throw appError("EINVAL", "Activity input is outside numeric bounds: " + key);
    }
  }
  return structuredClone(value);
}

function normalizeIntent(intent) {
  if (!isPlainObject(intent)) throw appError("EINVAL", "Activity intent must be an object");
  const allowed = new Set(["appId", "activityId", "action", "mimeType", "data"]);
  if (Object.keys(intent).some(key => !allowed.has(key))) {
    throw appError("EINVAL", "Activity intent contains an unsupported field");
  }
  for (const key of ["appId", "activityId", "action", "mimeType"]) {
    if (intent[key] !== undefined && (typeof intent[key] !== "string" || intent[key].length > 256)) {
      throw appError("EINVAL", "Invalid activity intent field: " + key);
    }
  }
  return {
    appId: intent.appId || null,
    activityId: intent.activityId || null,
    action: intent.action || null,
    mimeType: intent.mimeType || null,
    data: intent.data === undefined ? {} : intent.data
  };
}

function activityWindowId(appId, activityId) {
  return activityId === "main" ? appId : appId + "::activity::" + activityId;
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
    this.unregisterPackage(record.id);
    const api = this.#createApplicationApi(this.#core, {
      appId: record.id, activities: this,
      requestedCapabilities: Array.isArray(record.requested) ? record.requested : []
    });
    const apiShape = this.#createApplicationApiShape(api);
    const runtime = {
      record, session, modules, styles, loadModules, loadActivity,
      mountActivity, mountScreen,
      moduleLoads: new Map(), api, apiShape, getLocalization, onLastWindowClosed,
      localeTargets: new Set(), windowIds: new Map()
    };
    this.#packages.set(record.id, runtime);

    for (const activity of record.activities) {
      const windowId = activityWindowId(record.id, activity.id);
      runtime.windowIds.set(activity.id, windowId);
      this.#windows.registerApp({
        id: windowId,
        name: activity.id === "main" ? record.name : record.name + " · " + activity.id,
        version: record.version
      }, async (root, context) => {
        if (runtime.mountActivity) {
          const lease = await runtime.loadActivity(activity.entry);
          let dispose = null;
          try {
            if (this.#packages.get(record.id) !== runtime) {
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
          if (this.#packages.get(record.id) !== runtime) {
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
    return Object.freeze({ appId: record.id, activities: record.activities.length });
  }

  hasMountedScreen(appId) {
    return [...this.#screenMounts.values()].some(item => item.appId === appId && !item.closing) ||
      [...this.#surfaces.values()].some(item => item.targetAppId === appId && !item.closing);
  }

  unregisterPackage(appId) {
    const runtime = this.#packages.get(appId);
    if (!runtime) return false;
    for (const [activityId, windowId] of runtime.windowIds) {
      this.#windows.unregisterApp(windowId);
    }
    this.#packages.delete(appId);
    for (const [mountId, mount] of [...this.#screenMounts]) {
      if (mount.appId === appId) void this.#closeScreenMount(mountId, "package_unregistered");
    }
    for (const [surfaceId, surface] of [...this.#surfaces]) {
      if (surface.targetAppId === appId) void this.#closeSurface(surfaceId, "target_unregistered");
    }
    return true;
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
    this.#assertActive(callerSession);
    const intent = normalizeIntent(rawIntent);
    const { runtime, activity } = await this.#resolve(callerSession, intent);
    this.#assertActive(runtime.session);
    const crossApp = callerSession.appId !== runtime.record.id;
    if (crossApp && !activity.exported) throw appError("EACCES", "Activity is not exported");
    const data = validateActivityData(activity, intent.data);
    const args = {
      activityId: activity.id,
      intent: { action: intent.action, mimeType: intent.mimeType, data },
      origin: { appId: callerSession.appId, uid: callerSession.uid }
    };
    const createWindowOptions = () => ({
      ...runtime.windowProcessOptions(runtime.session, args),
      onRestart: createWindowOptions,
      onLastWindowClosed: () => {
        const activityWindowIds = new Set(runtime.windowIds.values());
        const hasOtherActivityWindows = this.#windows.list().some(item => activityWindowIds.has(item.appId));
        if (!hasOtherActivityWindows) return runtime.onLastWindowClosed?.();
      },
      singleton: activity.launchMode === "singleTask"
    });
    const windowId = this.#windows.launch(
      runtime.windowIds.get(activity.id),
      createWindowOptions()
    );
    return { windowId, appId: runtime.record.id, activityId: activity.id };
  }

  async finishActivity(session, result = null) {
    this.#assertActive(session);
    const surface = [...this.#surfaces.values()].find(item =>
      item.processId === session?.processId
    );
    if (surface) return this.#closeSurface(surface.id, "activity_finished", result);
    const screenMount = [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === session?.processId
    );
    if (screenMount) return this.#closeScreenMount(screenMount.id, "activity_finished");
    if (typeof this.#windows.closeProcess === "function") {
      return this.#windows.closeProcess(session?.processId);
    }
    throw appError("ENOSYS", "Activity window lifecycle is unavailable");
  }

  async embedActivity(callerSession, rawIntent, slotId, bounds) {
    this.#assertActive(callerSession);
    const intent = normalizeIntent(rawIntent);
    if (typeof slotId !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(slotId)) {
      throw appError("EINVAL", "Invalid embedded screen slot ID");
    }
    const { runtime, activity } = await this.#resolve(callerSession, intent);
    this.#assertActive(runtime.session);
    const crossApp = callerSession.appId !== runtime.record.id;
    if ((crossApp && !activity.exported) || !activity.embeddable ||
        !(activity.embeddableTo.includes("*") || activity.embeddableTo.includes(callerSession.appId))) {
      throw appError("EACCES", "Target activity has not authorized this embedding relationship");
    }
    if (crossApp) {
      const scope = { targetAppId: runtime.record.id, activityId: activity.id };
      if (!this.#core.policy.check(callerSession, "application.screen.embed", scope)) {
        throw appError("EACCES", "Cross-app embedding requires the exact application.screen.embed grant");
      }
    }
    const data = validateActivityData(activity, intent.data);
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
      origin: { appId: callerSession.appId, uid: callerSession.uid },
      embedded: true
    };
    const childSession = this.#systemServices.processStart({
      appId: runtime.record.id,
      uid: callerSession.uid,
      parentSession: callerSession,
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
    surface.detachParent = this.#registerParentCleanup(parentProcessId,
      () => this.#closeSurface(surfaceId, "parent_closed"));
    try {
      this.#positionSurface(surface, bounds);
      const localization = await runtime.getLocalization(this.#currentLocale);
      const mounted = await this.#mountSandboxedApplication({
        root: contentElement,
        api: runtime.api,
        session: childSession,
        modules: runtime.modules,
        entry: activity.entry,
        styles: runtime.styles,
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

  async mountScreen(appId, activityId, root, { uid = "local" } = {}) {
    if (typeof appId !== "string" || typeof activityId !== "string" ||
        typeof uid !== "string" || !root?.ownerDocument) {
      throw appError("EINVAL", "A screen activity, owner UID and mount element are required");
    }
    const runtime = this.#packages.get(appId);
    if (!runtime) throw appError("ENOENT", "Desktop application is not registered with Activity Manager");
    this.#assertActive(runtime.session);
    const activity = runtime.record.activities.find(item => item.id === activityId);
    if (!activity || activity.screen !== true) {
      throw appError("EACCES", "The selected activity is not declared as a screen activity");
    }

    const mountId = "screen-" + (++this.#nextScreenMount);
    const childSession = this.#systemServices.processStart({
      appId,
      uid,
      parentSession: runtime.session,
      processName: runtime.record.name + " · " + activity.id + " (screen)",
      processKind: "application-screen",
      processRole: "desktop-screen",
      args: {
        activityId: activity.id,
        intent: { action: null, mimeType: null, data: {} },
        origin: { appId: "com.system.defaults", uid }
      }
    });
    const mountRecord = {
      id: mountId,
      appId,
      activityId,
      root,
      childSession,
      disposeMount: null,
      releaseModule: null,
      childCleanups: new Set(),
      closing: false
    };
    this.#screenMounts.set(mountId, mountRecord);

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
          if (this.#packages.get(appId) !== runtime || this.#screenMounts.get(mountId) !== mountRecord) {
            throw appError("ESTALE", "The desktop package changed during screen activity loading");
          }
        }
      }
      let mounted;
      if (runtime.mountScreen) {
        const lease = await runtime.loadActivity(activity.entry);
        mountRecord.releaseModule = () => lease.release?.();
        if (this.#packages.get(appId) !== runtime || this.#screenMounts.get(mountId) !== mountRecord) {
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
    const runtime = this.#packages.get(mount.appId);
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
      try { this.#systemServices.processTerminate(mount.childSession, reason); }
      catch (error) {
        if (error?.code !== "ESTALE" && error?.code !== "ESRCH") console.error(error);
      }
    }
    return { id: mountId, closed: true, reason };
  }

  updateEmbeddedSurface(callerSession, surfaceId, bounds) {
    this.#assertActive(callerSession);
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
    this.#assertActive(callerSession);
    const surface = this.#surfaces.get(surfaceId);
    if (!surface || surface.parentProcessId !== callerSession?.processId) {
      throw appError("ESTALE", "Embedded screen does not belong to this caller");
    }
    return this.#closeSurface(surfaceId, "unembedded");
  }

  #assertActive(session) {
    if (!session?.processId) throw appError("ESTALE", "Activity caller has no live Kernel process identity");
    try { this.#systemServices.processStatus(session); }
    catch (error) {
      throw appError(error?.code || "ESTALE", "Activity caller or target process is no longer active");
    }
  }

  async #resolve(callerSession, intent) {
    let matches = [];
    if (intent.appId && !this.#packages.has(intent.appId) && this.#resolvePackage) {
      await this.#resolvePackage(intent.appId);
    }
    if (intent.appId || intent.activityId) {
      if (!intent.appId) throw appError("EINVAL", "activityId requires an appId");
      const runtime = this.#packages.get(intent.appId);
      if (!runtime) throw appError("ENOENT", "Target application is not installed or running");
      const activity = runtime.record.activities.find(item =>
        item.id === (intent.activityId || "main"));
      if (!activity) throw appError("ENOENT", "Target activity is not declared");
      matches = [{ runtime, activity }];
    } else if (intent.action || intent.mimeType) {
      for (const runtime of this.#packages.values()) {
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
    if (resolved.runtime.record.id !== callerSession?.appId && !resolved.activity.exported) {
      throw appError("EACCES", "Target activity is not exported");
    }
    return resolved;
  }

  #getActivityHost(processId) {
    const windowHost = this.#windows.getActivityHost?.(processId);
    if (windowHost?.activityLayer) return windowHost;
    const parentScreen = [...this.#screenMounts.values()].find(item =>
      item.childSession.processId === processId && !item.closing
    );
    if (parentScreen?.root) {
      return { appId: parentScreen.appId, activityLayer: parentScreen.root };
    }
    const parentSurface = [...this.#surfaces.values()].find(item =>
      item.processId === processId && !item.closing
    );
    if (!parentSurface) return null;
    const activityLayer = parentSurface.activityLayer ||
      parentSurface.element.querySelector("[data-baklava-activity-layer]");
    return activityLayer ? { appId: parentSurface.targetAppId, activityLayer } : null;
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
    surface.detachParent?.();
    surface.detachParent = null;
    const runtime = this.#packages.get(surface.targetAppId);
    if (runtime && typeof surface.disposeMount?.setLocale === "function") {
      runtime.localeTargets.delete(surface.disposeMount.setLocale);
    }
    try { await surface.disposeMount?.(); } catch (error) {
      console.error("Embedded activity cleanup failed", surfaceId, error);
    }
    surface.disposeMount = null;
    surface.element.remove();
    if (!fromKernel) {
      try { this.#systemServices.processTerminate(surface.childSession, reason); }
      catch (error) {
        if (error?.code !== "ESTALE" && error?.code !== "ESRCH") console.error(error);
      }
    }
    return { surfaceId, closed: true, reason, result };
  }
}