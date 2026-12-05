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
  #root; #taskbar; #template; #apps = new Map(); #windows = new Map();
  #z = 20; #active = null; #counter = 0; #windowRef; #onError; #onRejection; #onResize;
  #accountingActive = null;
  #accountingInstalled = false;

  constructor({ root, taskbar, template, documentRef = globalThis.document }) {
    if (!root || !taskbar || !template || !documentRef) throw new TypeError("Window Layer, Taskbar, template and document are required");
    this.#root = root; this.#taskbar = taskbar; this.#template = template; this.document = documentRef;
    this.#windowRef = documentRef.defaultView || globalThis.window;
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
      const item = event.target.closest?.("[data-window-ref]");
      if (item) this.focus(item.dataset.windowRef);
    });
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
    const element = node?.closest?.("[data-window-id]");
    if (!element) return this.#accountingActive;
    return this.#windows.get(element.dataset.windowId) || this.#accountingActive;
  }

  registerApp(manifest, mount) {
    if (!manifest?.id || typeof mount !== "function") throw new TypeError("App manifest and mount() are required");
    this.#apps.set(manifest.id, { manifest, mount });
  }

  unregisterApp(appId) {
    if (!this.#apps.has(appId)) return false;
    for (const record of [...this.#windows.values()]) {
      if (record.appId === appId) this.close(record.id);
    }
    return this.#apps.delete(appId);
  }

  launch(appId, options = {}) {
    const app = this.#apps.get(appId);
    if (!app) throw new Error("Application is not registered: " + appId);
    const existing = [...this.#windows.values()].find(item => item.appId === appId && item.singleton);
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
    this.#root.append(element);

    const content = element.querySelector("[data-window-content]");
    const record = {
      id, appId, element, content, dispose: null,
      processSession,
      terminateProcess: options.terminateProcess,
      closing: false,
      accountExecution: typeof options.accountExecution === "function"
        ? durationMs => options.accountExecution(processSession, durationMs) : null,
      detachProcessRuntime: null,
      terminationStarted: false,
      terminatingFromKernel: false,
      childCleanups: new Set(),
      options: { ...options }, singleton: options.singleton !== false, failed: false
    };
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
      this.#accountingActive = record.accountExecution ? record : previousAccounting;
      let result;
      try {
        result = app.mount(content, {
          core: options.core, session: processSession, windowId: id, windowManager: this,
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
          if (typeof dispose === "function" && this.#windows.has(id) && !record.failed) record.dispose = dispose;
        }).catch(error => this.#failWindow(id, error));
      } else if (typeof result === "function") {
        record.dispose = result;
      }
    } catch (error) {
      this.#failWindow(id, error);
    }
    return id;
  }

  getActivityHost(processId) {
    const record = [...this.#windows.values()].find(item =>
      item.processSession?.processId === processId && !item.closing && !item.failed
    );
    if (!record) return null;
    const activityLayer = record.content.querySelector("[data-baklava-activity-layer]");
    return activityLayer ? Object.freeze({
      windowId: record.id, appId: record.appId,
      content: record.content, activityLayer
    }) : null;
  }

  registerChildCleanup(processId, cleanup) {
    if (typeof cleanup !== "function") throw new TypeError("Child cleanup must be a function");
    const record = [...this.#windows.values()].find(item =>
      item.processSession?.processId === processId && !item.closing
    );
    if (!record) return null;
    record.childCleanups.add(cleanup);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      record.childCleanups.delete(cleanup);
    };
  }

  async closeProcess(processId) {
    const record = [...this.#windows.values()].find(item =>
      item.processSession?.processId === processId
    );
    return record ? this.close(record.id) : false;
  }

  focus(id) {
    const record = this.#windows.get(id); if (!record) return false;
    this.#active = id;
    record.element.hidden = false;
    record.element.style.zIndex = String(++this.#z);
    record.element.classList.add("is-active");
    for (const [otherId, other] of this.#windows) if (otherId !== id) other.element.classList.remove("is-active");
    this.#taskbar.querySelectorAll("[data-window-ref]").forEach(item =>
      item.setAttribute("aria-current", String(item.dataset.windowRef === id))
    );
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
    this.#taskbar.querySelector('[data-window-ref="' + id + '"]')?.remove();
    this.#windows.delete(id);
    const hasRemainingAppWindows = [...this.#windows.values()]
      .some(item => item.appId === record.appId);
    if (!hasRemainingAppWindows && typeof record.options?.onLastWindowClosed === "function") {
      try { await record.options.onLastWindowClosed(); }
      catch (error) { console.error("App container shutdown failed", record.appId, error); }
    }
    if (this.#active === id) {
      this.#active = null;
      const next = [...this.#windows.values()].filter(item => !item.element.hidden).at(-1);
      if (next) this.focus(next.id);
    }
    return true;
  }

  list() {
    return [...this.#windows.values()].map(({ id, appId, failed }) => ({ id, appId, active: id === this.#active, failed }));
  }

  async dispose() {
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
    const button = this.document.createElement("button");
    button.className = "taskbar-window-item"; button.type = "button"; button.dataset.windowRef = id;
    button.textContent = manifest.name; this.#taskbar.append(button);
  }

  #control(id, action) {
    const record = this.#windows.get(id); if (!record) return;
    if (action === "close") return this.close(id);
    if (action === "minimize") {
      record.element.hidden = true; record.element.classList.remove("is-active");
      if (this.#active === id) {
        this.#active = null;
        const next = [...this.#windows.values()].filter(item => item.id !== id && !item.element.hidden).at(-1);
        if (next) this.focus(next.id);
      }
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