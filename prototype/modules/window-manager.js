const DEFAULTS = Object.freeze({
  width: 1200, height: 760, minWidth: 360, minHeight: 240,
  maxWidth: 1680, maxHeight: 980
});

export function computeWindowGeometry({
  viewportWidth = DEFAULTS.width,
  viewportHeight = DEFAULTS.height,
  requestedWidth,
  requestedHeight,
  cascadeIndex = 0
} = {}) {
  const availableWidth = Math.max(240, Number(viewportWidth) || DEFAULTS.width);
  const availableHeight = Math.max(180, Number(viewportHeight) || DEFAULTS.height);
  const maxWidth = Math.max(240, availableWidth - 24);
  const maxHeight = Math.max(180, availableHeight - 24);
  const minWidth = Math.min(DEFAULTS.minWidth, maxWidth);
  const minHeight = Math.min(DEFAULTS.minHeight, maxHeight);

  // New windows use the available workspace instead of a fixed 900×560 box.
  // Explicit app sizes are retained, then constrained to the current viewport.
  const defaultWidth = Math.min(DEFAULTS.maxWidth, Math.round(availableWidth * 0.78));
  const defaultHeight = Math.min(DEFAULTS.maxHeight, Math.round(availableHeight * 0.82));
  const widthRequest = requestedWidth == null ? defaultWidth : Number(requestedWidth);
  const heightRequest = requestedHeight == null ? defaultHeight : Number(requestedHeight);
  const requestedW = Number.isFinite(widthRequest) && widthRequest > 0 ? widthRequest : defaultWidth;
  const requestedH = Number.isFinite(heightRequest) && heightRequest > 0 ? heightRequest : defaultHeight;
  const width = Math.round(Math.max(minWidth, Math.min(requestedW, maxWidth)));
  const height = Math.round(Math.max(minHeight, Math.min(requestedH, maxHeight)));

  const cascade = Math.max(0, Number(cascadeIndex) || 0);
  const left = Math.round(Math.max(12, Math.min((availableWidth - width) / 2 + cascade * 28, availableWidth - width - 12)));
  const top = Math.round(Math.max(12, Math.min((availableHeight - height) / 2 + cascade * 24, availableHeight - height - 12)));
  return { left, top, width, height };
}

export class WindowManager {
  #root; #taskbar; #template; #apps = new Map(); #windows = new Map(); #dialogs = new Map();
  #z = 20; #active = null; #counter = 0; #windowRef; #onError; #onRejection; #onResize;
  #backButton; #onBackKeyDown; #onPopState; #historyBackToken = "baklava-system-back";
  #ignoreNextPop = false; #systemBackHandler = null;
  #accountingActive = null;
  #accountingInstalled = false;

  constructor({ root, taskbar, template, documentRef = globalThis.document }) {
    if (!root || !taskbar || !template || !documentRef) throw new TypeError("Window Layer, Taskbar, template and document are required");
    this.#root = root; this.#taskbar = taskbar; this.#template = template; this.document = documentRef;
    this.#windowRef = documentRef.defaultView || globalThis.window;
    this.#backButton = documentRef.querySelector?.("[data-system-back]") || null;
    this.#installProcessAccounting();
    this.#onError = event => {
      const record = this.#findErrorOwner(event.error, event.filename, event.target);
      if (record) {
        this.#failWindow(record.id, event.error || new Error(event.message || "Application runtime error"));
        event.preventDefault?.();
      }
    };
    this.#onRejection = event => {
      const record = this.#findErrorOwner(event.reason, "", event.target);
      if (record) {
        this.#failWindow(record.id, event.reason);
        event.preventDefault?.();
      }
    };
    this.#onResize = () => {
      for (const record of this.#windows.values()) this.#clampWindow(record);
    };
    this.#onBackKeyDown = event => {
      if (!event || event.defaultPrevented || event.isComposing || event.repeat) return;
      const backKey = event.key === "Escape" || event.key === "BrowserBack" ||
        (event.altKey && event.key === "ArrowLeft");
      if (!backKey || !this.#hasBackTarget()) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      void this.backActive().catch(error => console.error("System Back dispatch failed", error));
    };
    this.#onPopState = () => {
      if (this.#ignoreNextPop) { this.#ignoreNextPop = false; return; }
      if (!this.#hasBackTarget()) return;
      this.#armHistoryBack();
      void this.backActive().then(handled => {
        if (handled || !this.#windowRef?.history?.back) return;
        // No app/activity consumed Back. Let the browser leave the shell instead
        // of trapping the user on a root Activity with a no-op history entry.
        this.#ignoreNextPop = true;
        this.#windowRef.history.back();
      }).catch(error => console.error("Browser Back dispatch failed", error));
    };
    documentRef.addEventListener?.("keydown", this.#onBackKeyDown, true);
    this.#windowRef?.addEventListener("popstate", this.#onPopState);
    this.#backButton?.addEventListener("click", () => {
      void this.backActive().catch(error => console.error("Taskbar Back failed", error));
    });
    this.#windowRef?.addEventListener("resize", this.#onResize);
    this.#windowRef?.addEventListener("error", this.#onError, true);
    this.#windowRef?.addEventListener("unhandledrejection", this.#onRejection);
    this.#root.addEventListener("pointerdown", event => {
      const win = event.target.closest?.("[data-window-id]");
      if (win) this.focus(win.dataset.windowId);
    });
    this.#root.addEventListener("click", event => {
      const control = event.target.closest?.("[data-window-action]");
      if (control) this.#control(control.closest("[data-window-id]")?.dataset.windowId, control.dataset.windowAction);
    });
    this.#root.addEventListener("pointerdown", event => this.#beginGesture(event));
    this.#taskbar.addEventListener("click", event => {
      const item = event.target.closest?.("[data-app-ref]");
      if (!item) return;
      const appWindows = [...this.#windows.values()].filter(record => record.taskbarId === item.dataset.appRef);
      const target = appWindows.find(record => record.id === this.#active && !record.element.hidden)
        || [...appWindows].reverse().find(record => !record.element.hidden)
        || appWindows.at(-1);
      if (target) this.focus(target.id);
    });
    this.#syncBackButton();
  }

  #activeRecord() {
    const active = this.#active ? this.#windows.get(this.#active) : null;
    if (active && !active.closing && !active.failed && !active.element.hidden) return active;
    return [...this.#windows.values()].reverse().find(item =>
      !item.closing && !item.failed && !item.element.hidden) || null;
  }

  #hasActiveWindow() { return Boolean(this.#activeRecord()); }

  setSystemBackHandler(handler = null) {
    if (handler !== null && (!handler || typeof handler.back !== "function" ||
        typeof handler.canGoBack !== "function")) {
      throw new TypeError("System Back handler requires canGoBack() and back() methods");
    }
    this.#systemBackHandler = handler;
    this.#syncBackButton();
    return true;
  }

  #hasBackTarget() {
    if (this.#hasActiveWindow()) return true;
    try { return this.#systemBackHandler?.canGoBack?.() === true; }
    catch (error) { console.warn("System Back availability check failed", error); return false; }
  }

  #syncBackButton() {
    if (!this.#backButton) return;
    const enabled = this.#hasBackTarget();
    this.#backButton.disabled = !enabled;
    this.#backButton.setAttribute?.("aria-disabled", String(!enabled));
    if (enabled) this.#armHistoryBack();
  }

  refreshBackState() {
    this.#syncBackButton();
    return this.#hasBackTarget();
  }

  #armHistoryBack() {
    const history = this.#windowRef?.history;
    if (!history || typeof history.pushState !== "function") return false;
    if (history.state?.__baklavaSystemBack === this.#historyBackToken) return true;
    try {
      history.pushState({ __baklavaSystemBack: this.#historyBackToken }, "",
        this.#windowRef.location?.href);
      return true;
    } catch { return false; }
  }

  async backActive(windowId = null) {
    const record = windowId ? this.#windows.get(windowId) : this.#activeRecord();
    if (!record) {
      if (!windowId && this.#systemBackHandler?.canGoBack?.() === true) {
        return Boolean(await this.#systemBackHandler.back());
      }
      return false;
    }
    if (record.closing || record.failed || record.element.hidden) return false;
    const entry = record.activityStack?.at(-1);
    const activeSession = entry?.processSession || record.processSession;
    const designBack = record.options?.core?.design?.back;
    if (typeof designBack === "function" && designBack(activeSession) === true) return true;
    const backHandler = entry?.dispose?.handleBack || entry?.options?.handleBack ||
      record.dispose?.handleBack;
    if (typeof backHandler === "function") {
      try {
        if (await backHandler() === true) return true;
      } catch (error) {
        console.error("Activity UX Back handler failed", entry?.appId || record.appId, error);
      }
    }
    const processId = entry?.processSession?.processId;
    if (processId && await this.backProcess(processId)) return true;
    if (record.activityStack?.length > 1) return this.popActivity(record.id);
    if (typeof record.options?.onBack === "function") {
      await record.options.onBack();
      return true;
    }
    return false;
  }

  #installProcessAccounting() {
    if (this.#accountingInstalled) return;
    this.#accountingInstalled = true;
    const EventTargetCtor = this.#windowRef?.EventTarget || globalThis.EventTarget;
    const prototype = EventTargetCtor?.prototype;
    if (!prototype || prototype.__baklavaExecutionAccounting) return;

    const manager = this;
    const nativeAdd = prototype.addEventListener;
    const nativeRemove = prototype.removeEventListener;
    const registrations = new WeakMap();
    const clock = () => manager.#windowRef?.performance?.now?.() ?? globalThis.performance?.now?.() ?? Date.now();

    const measure = (record, callback, thisArg, args) => {
      if (!record?.accountExecution || typeof callback !== "function") {
        return callback.apply(thisArg, args);
      }
      const previous = manager.#accountingActive;
      manager.#accountingActive = record;
      const startedAt = clock();
      try {
        return callback.apply(thisArg, args);
      } finally {
        const durationMs = Math.max(0, clock() - startedAt);
        manager.#accountingActive = previous;
        if (durationMs > 0) {
          try {
            Promise.resolve(record.accountExecution(durationMs)).catch(() => {});
          } catch {}
        }
      }
    };

    Object.defineProperty(prototype, "__baklavaExecutionAccounting", { value: true });
    prototype.addEventListener = function(type, listener, options) {
      if (!listener || (typeof listener !== "function" && typeof listener.handleEvent !== "function")) {
        return nativeAdd.call(this, type, listener, options);
      }
      const record = manager.#accountingActive || manager.#findWindowRecord(this);
      const globalTarget = this === manager.document || this === manager.#windowRef;
      if (!record?.accountExecution && !globalTarget) return nativeAdd.call(this, type, listener, options);
      let targetListeners = registrations.get(this);
      if (!targetListeners) {
        targetListeners = new WeakMap();
        registrations.set(this, targetListeners);
      }
      let wrapped = targetListeners.get(listener);
      if (!wrapped) {
        wrapped = function(...eventArgs) {
          const owner = manager.#findWindowRecord(eventArgs[0]?.target) || record || manager.#accountingActive;
          const callback = typeof listener === "function" ? listener : listener.handleEvent;
          const callbackThis = typeof listener === "function" ? this : listener;
          return owner?.accountExecution
            ? measure(owner, callback, callbackThis, eventArgs)
            : callback.apply(callbackThis, eventArgs);
        };
        targetListeners.set(listener, wrapped);
      }
      return nativeAdd.call(this, type, wrapped, options);
    };
    prototype.removeEventListener = function(type, listener, options) {
      const wrapped = registrations.get(this)?.get(listener);
      return nativeRemove.call(this, type, wrapped || listener, options);
    };

    for (const timerName of ["setTimeout", "setInterval", "requestAnimationFrame"]) {
      const nativeTimer = this.#windowRef?.[timerName];
      if (typeof nativeTimer !== "function") continue;
      this.#windowRef[timerName] = function(callback, ...args) {
        const record = manager.#accountingActive;
        if (!record?.accountExecution || typeof callback !== "function") {
          return nativeTimer.call(this, callback, ...args);
        }
        const wrapped = function(...callbackArgs) {
          return measure(record, callback, this, callbackArgs);
        };
        return nativeTimer.call(this, wrapped, ...args);
      };
    }
  }

  #findWindowRecord(target) {
    const node = target?.nodeType ? target : target?.currentTarget;
    const dialog = node?.closest?.("[data-baklava-dialog-id]");
    if (dialog) return this.#dialogs.get(dialog.dataset.baklavaDialogId) || this.#accountingActive;
    const element = node?.closest?.("[data-window-id]");
    if (!element) return this.#accountingActive;
    const record = this.#windows.get(element.dataset.windowId);
    if (!record) return this.#accountingActive;
    const entry = [...(record.activityStack || [])].reverse().find(item =>
      item.root && (item.root === node || item.root.contains?.(node))
    );
    return entry || record;
  }

  registerApp(manifest, mount) {
    if (!manifest?.id || typeof mount !== "function") throw new TypeError("App manifest and mount() are required");
    this.#apps.set(manifest.id, { manifest, mount });
  }

  unregisterApp(appId) {
    if (!this.#apps.has(appId)) return false;
    for (const record of [...this.#windows.values()]) {
      if (record.appId === appId || record.activityStack?.some(entry => entry.appId === appId)) {
        void this.close(record.id);
      }
    }
    return this.#apps.delete(appId);
  }

  launch(appId, options = {}) {
    const app = this.#apps.get(appId);
    if (!app) throw new Error("Application is not registered: " + appId);
    const existing = options.singleton === true
      ? [...this.#windows.values()].find(item => item.appId === appId && item.singleton)
      : null;
    if (existing && !existing.failed) { this.focus(existing.id); return existing.id; }
    if (existing?.failed) {
      // Do not create a replacement child under a parent that is being revoked.
      // Wait until close() has terminated the old child and its app container.
      void this.close(existing.id).then(async () => {
        const nextOptions = typeof options.onRestart === "function"
          ? await options.onRestart() : options;
        this.launch(appId, nextOptions);
      }).catch(error => console.error("Failed to restart application window", appId, error));
      return existing.id;
    }

    const id = "window-" + (++this.#counter);
    const element = this.#template.content.cloneNode(true).querySelector("[data-window]");
    if (!element) throw new Error("App window template has no [data-window] element");
    let processSession = options.session || null;
    if (typeof options.createProcess === "function" && options.session) {
      processSession = options.createProcess(options.session, {
        appId, windowId: id, name: app.manifest.name + " · " + id,
        args: options.args ?? null
      });
    }
    element.dataset.windowId = id;
    const geometry = computeWindowGeometry({
      viewportWidth: this.#root.clientWidth || this.#windowRef?.innerWidth,
      viewportHeight: this.#root.clientHeight || this.#windowRef?.innerHeight,
      requestedWidth: options.width,
      requestedHeight: options.height,
      cascadeIndex: this.#counter - 1
    });
    element.style.width = geometry.width + "px";
    element.style.height = geometry.height + "px";
    element.style.left = geometry.left + "px";
    element.style.top = geometry.top + "px";
    element.querySelector("[data-window-title]").textContent = app.manifest.name;
    const backButton = element.querySelector("[data-window-action=\"back\"]");
    if (backButton) {
      backButton.hidden = typeof options.onBack !== "function";
      backButton.disabled = typeof options.onBack !== "function";
    }
    this.#root.append(element);

    const content = element.querySelector("[data-window-content]");
    const activityRoot = this.document.createElement("div");
    activityRoot.className = "window-activity-surface";
    activityRoot.style.cssText = "position:absolute;inset:0;overflow:hidden;overscroll-behavior:contain";
    content.append(activityRoot);
    const record = {
      id, appId, taskbarId: app.manifest.packageKey || app.manifest.packageId || app.manifest.id, element, content, dispose: null,
      processSession,
      terminateProcess: options.terminateProcess,
      closing: false,
      accountExecution: typeof options.accountExecution === "function"
        ? durationMs => options.accountExecution(processSession, durationMs) : null,
      detachProcessRuntime: null,
      terminationStarted: false,
      terminatingFromKernel: false,
      childCleanups: new Set(),
      activityStack: [{ appId, activityId: options.args?.activityId || "main", root: activityRoot,
        processSession, options: { ...options }, dispose: null,
        terminateProcess: options.terminateProcess, accountExecution: null,
        registerProcessRuntime: options.registerProcessRuntime, childCleanups: null }],
      options: { ...options }, singleton: options.singleton === true, failed: false
    };
    record.activityStack[0].accountExecution = record.accountExecution;
    this.#windows.set(id, record);
    const attachRuntime = executor => {
      if (!processSession || typeof options.registerProcessRuntime !== "function") return false;
      // Kernel owns executor lifetime and removes it when the process exits.
      // Do not call back into Kernel to detach: termination may already have
      // revoked this session before the WindowManager cleanup runs.
      record.detachProcessRuntime = null;
      const runtime = {
        signal: executor?.signal || ((signal, detail) => {
          if (signal === "SIGCHLD") return;
          const EventCtor = this.#windowRef?.CustomEvent || globalThis.CustomEvent;
          const event = new EventCtor("baklava-process-signal", {
            detail: { signal, ...detail }, cancelable: true, bubbles: true
          });
          const handled = !content.dispatchEvent(event);
          if (!handled) void this.close(id);
        }),
        terminate: async reason => {
          record.terminatingFromKernel = true;
          try { await executor?.terminate?.(reason); }
          finally {
            if (reason !== "window_crashed") await this.close(id);
          }
        }
      };
      return options.registerProcessRuntime(processSession, runtime);
    };
    record.attachProcessRuntime = attachRuntime;
    // A freshly created Kernel process has no executor yet; no null attach is needed.
    this.#taskItem(id, app.manifest);
    this.focus(id);

    try {
      const previousAccounting = this.#accountingActive;
      const mountStarted = this.#windowRef?.performance?.now?.() ?? Date.now();
      this.#accountingActive = record.accountExecution ? record.activityStack[0] : previousAccounting;
      let result;
      try {
        result = app.mount(activityRoot, {
          core: options.core, session: processSession, windowId: id, windowManager: this,
          args: options.args ?? null,
          registerProcessRuntime: executor => attachRuntime(executor),
          accountExecution: record.accountExecution,
          onError: error => this.#failWindow(id, error)
        });
      } finally {
        const durationMs = Math.max(0,
          (this.#windowRef?.performance?.now?.() ?? Date.now()) - mountStarted);
        this.#accountingActive = previousAccounting;
        if (record.accountExecution && durationMs > 0) {
          Promise.resolve(record.accountExecution(durationMs)).catch(() => {});
        }
      }
      if (result && typeof result.then === "function") {
        result.then(dispose => {
          if (typeof dispose === "function" && this.#windows.has(id) && !record.failed) {
            record.dispose = dispose;
            if (record.activityStack?.[0]) record.activityStack[0].dispose = dispose;
          }
        }).catch(error => this.#failWindow(id, error));
      } else if (typeof result === "function") {
        record.dispose = result;
        if (record.activityStack?.[0]) record.activityStack[0].dispose = result;
      }
    } catch (error) {
      this.#failWindow(id, error);
    }
    return id;
  }

  launchDialog(appId, container, options = {}) {
    const app = this.#apps.get(appId);
    if (!app) throw new Error("Application is not registered: " + appId);
    const fullscreen = options.fullscreen === true;
    if (fullscreen) container = this.document.body;
    if (!container || container.ownerDocument !== this.document || !container.isConnected) {
      throw new TypeError("Dialog Activity requires a connected parent Activity surface");
    }
    if (options.singleton === true) {
      const existing = [...this.#dialogs.values()].find(item => item.appId === appId && !item.closing);
      if (existing) { existing.surface.focus?.(); return existing.id; }
    }
    const id = "dialog-activity-" + (++this.#counter);
    const overlay = this.document.createElement("div");
    overlay.className = "baklava-dialog-activity-backdrop";
    overlay.dataset.baklavaDialogId = id;
    if (fullscreen) overlay.dataset.dialogFullscreen = "true";
    overlay.setAttribute("role", "presentation");
    const surface = this.document.createElement("section");
    surface.className = "baklava-dialog-activity-surface";
    surface.setAttribute("role", "dialog");
    surface.setAttribute("aria-modal", "true");
    surface.setAttribute("aria-label", app.manifest.name || appId);
    surface.tabIndex = -1;
    const root = this.document.createElement("div");
    root.className = "baklava-dialog-activity-root window-activity-surface";
    root.dataset.activityAppId = appId;
    root.style.cssText = "position:absolute;inset:0;overflow:hidden;overscroll-behavior:contain";
    surface.append(root);
    overlay.append(surface);

    let processSession = options.session || null;
    if (typeof options.createProcess === "function" && options.session) {
      processSession = options.createProcess(options.session, {
        appId, windowId: id, name: (app.manifest.name || appId) + " · dialog",
        args: options.args ?? null
      });
    }
    const record = {
      id, appId, activityId: options.args?.activityId || "main",
      element: overlay, surface, content: surface, processSession,
      terminateProcess: options.terminateProcess, dispose: null,
      options: { ...options }, closing: false, terminatingFromKernel: false,
      terminationStarted: false, childCleanups: new Set(),
      accountExecution: typeof options.accountExecution === "function"
        ? duration => options.accountExecution(processSession, duration) : null,
      activityStack: [{ appId, activityId: options.args?.activityId || "main",
        root, processSession, options: { ...options }, dispose: null }]
    };
    const dismiss = event => {
      if (event.type === "click" && event.target !== overlay) return;
      if (event.type === "keydown" &&
          (event.key !== "Escape" || event.defaultPrevented || event.isComposing)) return;
      if (event.type === "keydown") {
        event.preventDefault?.();
        event.stopPropagation?.();
      }
      void this.closeDialog(id, null);
    };
    overlay.addEventListener("click", dismiss);
    overlay.addEventListener("keydown", dismiss);
    record.removeDialogListeners = () => {
      overlay.removeEventListener("click", dismiss);
      overlay.removeEventListener("keydown", dismiss);
    };
    container.append(overlay);
    this.#dialogs.set(id, record);

    const attachRuntime = executor => {
      if (!processSession || typeof options.registerProcessRuntime !== "function") return false;
      return options.registerProcessRuntime(processSession, {
        signal: executor?.signal || ((signal, detail) => {
          if (signal === "SIGCHLD") return;
          const EventCtor = this.#windowRef?.CustomEvent || globalThis.CustomEvent;
          if (typeof EventCtor === "function") {
            const event = new EventCtor("baklava-process-signal", {
              detail: { signal, ...detail }, cancelable: true, bubbles: true
            });
            if (surface.dispatchEvent(event)) void this.closeDialog(id, null);
          } else void this.closeDialog(id, null);
        }),
        terminate: async reason => {
          record.terminatingFromKernel = true;
          try { await executor?.terminate?.(reason); }
          finally { if (reason !== "dialog_crashed") await this.closeDialog(id, null, true); }
        }
      });
    };
    try {
      const previous = this.#accountingActive;
      const startedAt = this.#windowRef?.performance?.now?.() ?? Date.now();
      this.#accountingActive = record.accountExecution ? record : previous;
      let mounted;
      try {
        mounted = app.mount(root, {
          core: options.core, session: processSession, windowId: id,
          windowManager: this, args: options.args ?? null,
          finishActivity: result => this.closeDialog(id, result === undefined ? null : result),
          registerProcessRuntime: executor => attachRuntime(executor),
          accountExecution: record.accountExecution,
          onError: error => this.#failDialog(id, error)
        });
      } finally {
        const duration = Math.max(0,
          (this.#windowRef?.performance?.now?.() ?? Date.now()) - startedAt);
        this.#accountingActive = previous;
        if (record.accountExecution && duration > 0) {
          Promise.resolve(record.accountExecution(duration)).catch(() => {});
        }
      }
      if (mounted && typeof mounted.then === "function") {
        mounted.then(dispose => {
          if (typeof dispose !== "function") return;
          if (this.#dialogs.get(id) === record && !record.closing) {
            record.dispose = dispose;
            record.activityStack[0].dispose = dispose;
          } else {
            Promise.resolve().then(() => dispose()).catch(error =>
              console.error("Late Dialog Activity mount cleanup failed", appId, error)
            );
          }
        }).catch(error => this.#failDialog(id, error));
      } else if (typeof mounted === "function") {
        record.dispose = mounted;
        record.activityStack[0].dispose = mounted;
      }
      surface.focus?.();
    } catch (error) {
      void this.closeDialog(id, null);
      throw error;
    }
    return id;
  }

  async closeDialog(id, result = null, fromKernel = false) {
    const record = this.#dialogs.get(id);
    if (!record || record.closing) return false;
    record.closing = true;
    for (const cleanup of [...record.childCleanups]) {
      try { await cleanup(); }
      catch (error) { console.error("Dialog Activity child cleanup failed", record.appId, error); }
    }
    record.childCleanups.clear();
    try { await record.dispose?.(); }
    catch (error) { console.error("Dialog Activity dispose failed", record.appId, error); }
    record.dispose = null;
    try { record.options?.core?.design?.releaseSession?.(record.processSession); }
    catch (error) { console.error("Dialog Activity UI cleanup failed", record.appId, error); }
    if (!fromKernel && !record.terminatingFromKernel && !record.terminationStarted &&
        record.processSession && typeof record.terminateProcess === "function") {
      record.terminationStarted = true;
      try { await record.terminateProcess(record.processSession, "activity_finished"); }
      catch (error) {
        if (error?.code !== "ESTALE" && error?.code !== "ESRCH") {
          console.error("Dialog Activity process termination failed", record.appId, error);
        }
      }
    }
    record.removeDialogListeners?.();
    record.element.remove();
    this.#dialogs.delete(id);
    const normalized = result === undefined ? null : result;
    try {
      await record.options?.onActivityClosed?.({
        dialogId: id, appId: record.appId, activityId: record.activityId, result: normalized
      });
    } catch (error) { console.error("Dialog Activity close callback failed", record.appId, error); }
    return normalized;
  }

  #failDialog(id, error) {
    const record = this.#dialogs.get(id);
    if (!record || record.closing) return;
    console.error("Application crashed inside dialog Activity:", record.appId, error);
    void this.closeDialog(id, null);
  }

  hasActivityInstances(appId) {
    if (typeof appId !== "string" || !appId) return false;
    for (const dialog of this.#dialogs.values()) {
      if (!dialog.closing && dialog.processSession?.appId === appId) return true;
    }
    for (const window of this.#windows.values()) {
      if (window.closing || window.failed) continue;
      if (window.activityStack?.some(entry =>
        !entry.closing && entry.processSession?.appId === appId
      )) return true;
    }
    return false;
  }

  getActivityHost(processId) {
    const dialog = [...this.#dialogs.values()].find(item =>
      item.processSession?.processId === processId && !item.closing
    );
    if (dialog) return Object.freeze({
      windowId: dialog.options?.parentWindowId || null, dialogId: dialog.id, appId: dialog.appId,
      content: dialog.surface, root: dialog.activityStack[0]?.root || null,
      dialogLayer: dialog.activityStack[0]?.root || null,
      activityLayer: dialog.activityStack[0]?.root || null, activityId: dialog.activityId
    });
    const record = [...this.#windows.values()].find(item =>
      item.activityStack?.some(entry => entry.processSession?.processId === processId) &&
      !item.closing && !item.failed
    );
    if (!record) return null;
    const entry = [...record.activityStack].reverse().find(item => item.processSession?.processId === processId);
    const activityLayer = entry?.root?.querySelector?.("[data-baklava-activity-layer]") || null;
    return Object.freeze({ windowId: record.id, appId: entry?.appId || record.appId,
      content: record.content, root: entry?.root || null,
      dialogLayer: entry?.root || null, activityLayer, activityId: entry?.activityId || null });
  }

  async backProcess(processId) {
    if (typeof processId !== "string" || !processId) return false;
    const dialog = [...this.#dialogs.values()].find(item => item.processSession?.processId === processId);
    if (dialog) return this.closeDialog(dialog.id, null);
    const record = [...this.#windows.values()].find(item =>
      !item.closing && !item.failed &&
      item.activityStack?.at(-1)?.processSession?.processId === processId
    );
    if (!record) return false;
    if (record.activityStack.length > 1) return this.popActivity(record.id);
    if (typeof record.options?.onBack !== "function") return false;
    await record.options.onBack();
    return true;
  }

  async pushActivity(windowId, appId, options = {}) {
    const record = this.#windows.get(windowId);
    const app = this.#apps.get(appId);
    if (!record || record.closing || record.failed) throw new Error("Activity host window is unavailable");
    if (!app) throw new Error("Activity is not registered: " + appId);
    let processSession = options.session || null;
    if (typeof options.createProcess === "function" && options.session) {
      processSession = options.createProcess(options.session, {
        appId, windowId, name: app.manifest.name + " · " + windowId,
        args: options.args ?? null
      });
    }
    const root = this.document.createElement("div");
    root.className = "window-activity-surface";
    root.dataset.activityAppId = appId;
    root.style.cssText = "position:absolute;inset:0;overflow:hidden;overscroll-behavior:contain";
    const entry = { appId, activityId: options.args?.activityId || null, root, processSession,
      options: { ...options }, dispose: null, terminateProcess: options.terminateProcess,
      accountExecution: typeof options.accountExecution === "function"
        ? duration => options.accountExecution(processSession, duration) : null,
      registerProcessRuntime: options.registerProcessRuntime, childCleanups: new Set(), closing: false };
    const previous = record.activityStack.at(-1);
    if (previous?.root) previous.root.hidden = true;
    record.content.append(root);
    record.activityStack.push(entry);
    record.accountExecution = entry.accountExecution;
    const attachRuntime = executor => {
      if (!processSession || typeof options.registerProcessRuntime !== "function") return false;
      return options.registerProcessRuntime(processSession, {
        signal: executor?.signal || ((signal, detail) => {
          if (signal === "SIGCHLD") return;
          const EventCtor = this.#windowRef?.CustomEvent || globalThis.CustomEvent;
          const event = new EventCtor("baklava-process-signal", {
            detail: { signal, ...detail }, cancelable: true, bubbles: true
          });
          const handled = !root.dispatchEvent(event);
          if (!handled) void this.popActivity(windowId);
        }),
        terminate: async reason => {
          try { await executor?.terminate?.(reason); }
          finally { if (reason !== "window_crashed") await this.popActivity(windowId); }
        }
      });
    };
    try {
      const previousAccounting = this.#accountingActive;
      const started = this.#windowRef?.performance?.now?.() ?? Date.now();
      this.#accountingActive = entry.accountExecution ? entry : previousAccounting;
      let result;
      const elapsedAtMountEnd = () => Math.max(0, (this.#windowRef?.performance?.now?.() ?? Date.now()) - started);
      try {
        result = app.mount(root, { core: options.core, session: processSession, windowId,
          windowManager: this, args: options.args ?? null,
          registerProcessRuntime: attachRuntime,
          accountExecution: entry.accountExecution,
          onError: error => this.#failWindow(windowId, error) });
      } finally {
        const elapsed = elapsedAtMountEnd();
        this.#accountingActive = previousAccounting;
        if (elapsed && entry.accountExecution) await entry.accountExecution(elapsed);
      }
      const dispose = await result;
      if (typeof dispose === "function") entry.dispose = dispose;
      const title = record.element.querySelector("[data-window-title]");
      if (title) title.textContent = app.manifest.name;
      const back = record.element.querySelector('[data-window-action="back"]');
      if (back) { back.hidden = false; back.disabled = false; }
      this.focus(windowId);
      return { windowId, depth: record.activityStack.length };
    } catch (error) {
      await this.popActivity(windowId);
      throw error;
    }
  }

  async popActivity(windowId) {
    const record = this.#windows.get(windowId);
    if (!record || record.closing || record.activityStack.length <= 1) return false;
    const entry = record.activityStack.pop();
    if (entry.closing) return false;
    entry.closing = true;
    for (const cleanup of [...(entry.childCleanups || [])]) {
      try { await cleanup(); } catch (error) { console.error("Activity child cleanup failed", entry.appId, error); }
    }
    entry.childCleanups?.clear();
    try { await entry.dispose?.(); } catch (error) { console.error("Activity dispose failed", entry.appId, error); }
    try { entry.options?.core?.design?.releaseSession?.(entry.processSession); } catch {}
    try { await entry.terminateProcess?.(entry.processSession, "activity_finished"); }
    catch (error) { if (error?.code !== "ESTALE" && error?.code !== "ESRCH") console.error("Activity process termination failed", entry.appId, error); }
    entry.root?.remove();
    try { await entry.options?.onActivityClosed?.({ windowId, appId: entry.appId, activityId: entry.activityId }); }
    catch (error) { console.error("Activity close callback failed", entry.appId, error); }
    const previous = record.activityStack.at(-1);
    record.accountExecution = previous?.accountExecution || null;
    if (previous?.root) previous.root.hidden = false;
    const app = this.#apps.get(previous?.appId || record.appId);
    const title = record.element.querySelector("[data-window-title]");
    if (title) title.textContent = app?.manifest?.name || "Приложение";
    const back = record.element.querySelector('[data-window-action="back"]');
    if (back) { const canBack = record.activityStack.length > 1 || typeof record.options?.onBack === "function";
      back.hidden = !canBack; back.disabled = !canBack; }
    this.focus(windowId);
    return true;
  }

  registerChildCleanup(processId, cleanup) {
    if (typeof cleanup !== "function") throw new TypeError("Child cleanup must be a function");
    const dialog = [...this.#dialogs.values()].find(item =>
      item.processSession?.processId === processId && !item.closing
    );
    if (dialog) {
      dialog.childCleanups.add(cleanup);
      let active = true;
      return () => { if (!active) return; active = false; dialog.childCleanups.delete(cleanup); };
    }
    const record = [...this.#windows.values()].find(item =>
      item.activityStack?.some(entry => entry.processSession?.processId === processId) && !item.closing
    );
    if (!record) return null;
    const entry = record.activityStack.find(item => item.processSession?.processId === processId);
    const cleanups = entry === record.activityStack[0] ? record.childCleanups : entry.childCleanups;
    if (!cleanups) return null;
    cleanups.add(cleanup);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      cleanups.delete(cleanup);
    };
  }

  async closeProcess(processId, result = null) {
    const dialog = [...this.#dialogs.values()].find(item =>
      item.processSession?.processId === processId
    );
    if (dialog) return this.closeDialog(dialog.id, result);
    const record = [...this.#windows.values()].find(item =>
      item.activityStack?.some(entry => entry.processSession?.processId === processId)
    );
    if (!record) return false;
    const index = record.activityStack.findIndex(entry => entry.processSession?.processId === processId);
    if (index > 0 && index === record.activityStack.length - 1) return this.popActivity(record.id);
    return this.close(record.id);
  }

  focus(id) {
    const record = this.#windows.get(id); if (!record) return false;
    this.#active = id;
    record.element.hidden = false;
    record.element.style.zIndex = String(++this.#z);
    record.element.classList.add("is-active");
    for (const [otherId, other] of this.#windows) if (otherId !== id) other.element.classList.remove("is-active");
    this.#taskbar.querySelectorAll("[data-app-ref]").forEach(item =>
      item.setAttribute("aria-current", String(item.dataset.appRef === record.taskbarId))
    );
    this.#syncBackButton();
    this.#armHistoryBack();
    return true;
  }

  async close(id) {
    const record = this.#windows.get(id);
    if (!record || record.closing) return false;
    record.closing = true;
    for (const cleanup of [...record.childCleanups]) {
      try { await cleanup(); }
      catch (error) { console.error("Child activity cleanup failed", record.appId, error); }
    }
    record.childCleanups.clear();
    for (const entry of [...(record.activityStack || [])].slice(1).reverse()) {
      for (const cleanup of [...(entry.childCleanups || [])]) {
        try { await cleanup(); } catch (error) { console.error("Activity child cleanup failed", entry.appId, error); }
      }
      entry.childCleanups?.clear();
      try { await entry.dispose?.(); } catch (error) { console.error("Activity dispose failed", entry.appId, error); }
      try { entry.options?.core?.design?.releaseSession?.(entry.processSession); } catch {}
      try { await entry.terminateProcess?.(entry.processSession, "window_closed"); }
      catch (error) { if (error?.code !== "ESTALE" && error?.code !== "ESRCH") console.error("Activity process termination failed", entry.appId, error); }
      try { await entry.options?.onActivityClosed?.({ windowId: id, appId: entry.appId, activityId: entry.activityId }); }
      catch (error) { console.error("Activity close callback failed", entry.appId, error); }
      entry.root?.remove();
    }
    if (record.activityStack) record.activityStack.length = 1;
    try { await record.dispose?.(); }
    catch (error) { console.error("App dispose failed", record.appId, error); }
    record.dispose = null;
    // ui.design stores desired VDOM per mount target so graph changes can
    // refresh live windows. Release every surface owned by this process before
    // revoking its Kernel session; otherwise the next graph publish retries an
    // already-invalidated session and leaks detached DOM targets.
    try {
      record.options?.core?.design?.releaseSession?.(record.processSession);
    } catch (error) {
      console.error("UI design surface cleanup failed", record.appId, error);
    }
    try {
      // The Kernel clears the executor map atomically during process termination.
      record.detachProcessRuntime = null;
      if (!record.terminatingFromKernel && !record.terminationStarted &&
          record.processSession && typeof record.terminateProcess === "function") {
        record.terminationStarted = true;
        await record.terminateProcess(record.processSession, "window_closed");
      }
    } catch (error) {
      if (error?.code !== "ESTALE" && error?.code !== "ESRCH") {
        console.error("Process termination failed", record.appId, error);
      }
    }
    record.element.remove();
    this.#windows.delete(id);
    const hasRemainingAppWindows = [...this.#windows.values()]
      .some(item => item.taskbarId === record.taskbarId);
    if (!hasRemainingAppWindows) {
      this.#taskbar.querySelector('[data-app-ref="' + record.taskbarId + '"]')?.remove();
    }
    if (!hasRemainingAppWindows && typeof record.options?.onLastWindowClosed === "function") {
      try { await record.options.onLastWindowClosed(); }
      catch (error) { console.error("App container shutdown failed", record.appId, error); }
    }
    if (this.#active === id) {
      this.#active = null;
      const next = [...this.#windows.values()].filter(item => !item.element.hidden).at(-1);
      if (next) this.focus(next.id);
    }
    this.#syncBackButton();
    return true;
  }

  list() {
    return [...this.#windows.values()].map(({ id, appId, failed, activityStack }) => ({
      id, appId, active: id === this.#active, failed,
      activities: (activityStack || []).map(entry => entry.appId)
    }));
  }

  async dispose() {
    await Promise.all([...this.#dialogs.keys()].map(id => this.closeDialog(id, null)));
    this.document.removeEventListener?.("keydown", this.#onBackKeyDown, true);
    this.#windowRef?.removeEventListener("popstate", this.#onPopState);
    this.#windowRef?.removeEventListener("error", this.#onError, true);
    this.#windowRef?.removeEventListener("unhandledrejection", this.#onRejection);
    await Promise.all([...this.#windows.keys()].map(id => this.close(id)));
  }

  #findErrorOwner(error, filename = "", target = null) {
    const element = target?.closest?.("[data-window-id]");
    if (element) return this.#windows.get(element.dataset.windowId) || null;
    const source = String(error?.stack || "") + " " + String(filename || "");
    for (const record of this.#windows.values()) {
      if (source.includes(record.appId)) return record;
      const encodedId = record.appId.replaceAll(".", "%2E");
      if (source.includes(encodedId)) return record;
    }
    // Never attribute an unowned host/runtime error to whichever app happens
    // to be focused. That would turn a desktop failure into a false app crash.
    // Unowned failures are handled by the global runtime-error overlay instead.
    return null;
  }

  #failWindow(id, error) {
    const record = this.#windows.get(id);
    if (!record || record.failed) return;
    record.failed = true;
    for (const childCleanup of [...record.childCleanups]) {
      try {
        Promise.resolve(childCleanup()).catch(cleanupError =>
          console.error("Child activity cleanup failed", record.appId, cleanupError)
        );
      } catch (cleanupError) {
        console.error("Child activity cleanup failed", record.appId, cleanupError);
      }
    }
    record.childCleanups.clear();
    const cleanup = record.dispose;
    record.dispose = null;
    try {
      if (!record.terminatingFromKernel && !record.terminationStarted &&
          record.processSession && typeof record.terminateProcess === "function") {
        record.terminationStarted = true;
        Promise.resolve(record.terminateProcess(record.processSession, "window_crashed"))
          .catch(terminateError => {
            if (terminateError?.code !== "ESTALE" && terminateError?.code !== "ESRCH") {
              console.error("Crashed process termination failed", record.appId, terminateError);
            }
          });
      }
    } catch (terminateError) {
      if (terminateError?.code !== "ESTALE" && terminateError?.code !== "ESRCH") {
        console.error("Crashed process termination failed", record.appId, terminateError);
      }
    }
    try {
      const result = cleanup?.();
      if (result && typeof result.then === "function") {
        result.catch(disposeError => console.error("Failed app cleanup", record.appId, disposeError));
      }
    } catch (disposeError) {
      console.error("Failed app cleanup", record.appId, disposeError);
    }
    const message = error instanceof Error ? (error.stack || error.message) : String(error ?? "Unknown application error");
    console.error("Application crashed inside isolated window:", record.appId, error);

    const panel = this.document.createElement("section");
    panel.className = "app-crash-screen";
    panel.setAttribute("role", "alert");
    const symbol = this.document.createElement("span");
    symbol.className = "app-crash-symbol"; symbol.textContent = "!";
    const title = this.document.createElement("h2"); title.textContent = "Приложение остановлено";
    const appName = this.document.createElement("p"); appName.className = "app-crash-app"; appName.textContent = record.appId;
    const detail = this.document.createElement("pre"); detail.className = "app-crash-detail"; detail.textContent = message;
    const actions = this.document.createElement("div"); actions.className = "app-crash-actions";
    const restart = this.document.createElement("button");
    restart.className = "md3-button md3-button--filled"; restart.type = "button";
    restart.textContent = "Перезапустить приложение";
    restart.addEventListener("click", async () => {
      const { appId, options } = record;
      await this.close(id);
      const nextOptions = typeof options.onRestart === "function"
        ? await options.onRestart() : options;
      this.launch(appId, nextOptions);
    });
    const close = this.document.createElement("button");
    close.className = "md3-button md3-button--tonal"; close.type = "button";
    close.textContent = "Закрыть окно";
    close.addEventListener("click", () => this.close(id));
    actions.append(restart, close);
    panel.append(symbol, title, appName, detail, actions);
    record.content.replaceChildren(panel);
    this.focus(id);
  }

  #taskItem(id, manifest) {
    // The taskbar represents application tasks, not individual Activity stack
    // entries. Keep one task item for all independent windows of a package.
    const packageId = manifest.packageKey || manifest.packageId || manifest.id;
    if (this.#taskbar.querySelector('[data-app-ref="' + packageId + '"]')) return;
    const button = this.document.createElement("button");
    button.className = "taskbar-window-item"; button.type = "button";
    button.dataset.appRef = packageId;
    button.textContent = manifest.packageName || manifest.name;
    this.#taskbar.append(button);
  }

  #control(id, action) {
    const record = this.#windows.get(id); if (!record) return;
    if (action === "close") return this.close(id);
    if (action === "back") {
      return this.backActive(id).catch(error =>
        console.error("Window Back navigation failed", record.appId, error)
      );
    }
    if (action === "minimize") {
      record.element.hidden = true; record.element.classList.remove("is-active");
      if (this.#active === id) {
        this.#active = null;
        const next = [...this.#windows.values()].filter(item => item.id !== id && !item.element.hidden).at(-1);
        if (next) this.focus(next.id);
      }
      this.#syncBackButton();
    }
    if (action === "maximize") {
      const el = record.element, maximized = el.dataset.maximized === "true";
      if (maximized) { el.style.cssText = el.dataset.restoreStyle || ""; el.dataset.maximized = "false"; }
      else { el.dataset.restoreStyle = el.style.cssText; el.style.left = "0"; el.style.top = "0"; el.style.width = "100%"; el.style.height = "100%"; el.dataset.maximized = "true"; }
    }
  }

  #viewportSize() {
    return {
      width: this.#root.clientWidth || this.#windowRef?.innerWidth || DEFAULTS.width,
      height: this.#root.clientHeight || this.#windowRef?.innerHeight || DEFAULTS.height
    };
  }

  #clampWindow(record) {
    if (record.element.dataset.maximized === "true") return;
    const viewport = this.#viewportSize();
    const geometry = computeWindowGeometry({
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      requestedWidth: record.element.offsetWidth,
      requestedHeight: record.element.offsetHeight
    });
    const left = Math.max(12, Math.min(parseFloat(record.element.style.left) || 12, viewport.width - geometry.width - 12));
    const top = Math.max(12, Math.min(parseFloat(record.element.style.top) || 12, viewport.height - geometry.height - 12));
    record.element.style.width = geometry.width + "px";
    record.element.style.height = geometry.height + "px";
    record.element.style.left = left + "px";
    record.element.style.top = top + "px";
  }

  #beginGesture(event) {
    const el = event.target.closest?.("[data-window-id]");
    if (!el || el.dataset.maximized === "true") return;
    const resize = event.target.closest?.("[data-window-resize]");
    const drag = event.target.closest?.("[data-window-drag]");
    if (!resize && !drag) return;
    event.preventDefault(); this.focus(el.dataset.windowId);
    const start = { x: event.clientX, y: event.clientY, left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
    const move = next => {
      const dx = next.clientX - start.x, dy = next.clientY - start.y;
      if (resize) {
        const viewport = this.#viewportSize();
        const maxWidth = Math.max(1, viewport.width - start.left - 12);
        const maxHeight = Math.max(1, viewport.height - start.top - 12);
        const minWidth = Math.min(DEFAULTS.minWidth, maxWidth);
        const minHeight = Math.min(DEFAULTS.minHeight, maxHeight);
        el.style.width = Math.min(maxWidth, Math.max(minWidth, start.width + dx)) + "px";
        el.style.height = Math.min(maxHeight, Math.max(minHeight, start.height + dy)) + "px";
      } else {
        const viewport = this.#viewportSize();
        el.style.left = Math.max(12, Math.min(viewport.width - el.offsetWidth - 12, start.left + dx)) + "px";
        el.style.top = Math.max(12, Math.min(viewport.height - el.offsetHeight - 12, start.top + dy)) + "px";
      }
    };
    const end = () => {
      this.document.removeEventListener("pointermove", move);
      this.document.removeEventListener("pointerup", end);
      this.document.removeEventListener("pointercancel", end);
      const record = this.#windows.get(el.dataset.windowId);
      if (record) this.#clampWindow(record);
    };
    this.document.addEventListener("pointermove", move);
    this.document.addEventListener("pointerup", end, { once: true });
    this.document.addEventListener("pointercancel", end, { once: true });
  }
}