const DEFAULTS = Object.freeze({ width: 900, height: 560, minWidth: 360, minHeight: 240 });

export function computeWindowGeometry({
  viewportWidth = DEFAULTS.width,
  viewportHeight = DEFAULTS.height,
  requestedWidth = DEFAULTS.width,
  requestedHeight = DEFAULTS.height,
  cascadeIndex = 0
} = {}) {
  const availableWidth = Math.max(240, Number(viewportWidth) || DEFAULTS.width);
  const availableHeight = Math.max(180, Number(viewportHeight) || DEFAULTS.height);
  const maxWidth = Math.max(240, availableWidth - 24);
  const maxHeight = Math.max(180, availableHeight - 24);
  const minWidth = Math.min(DEFAULTS.minWidth, maxWidth);
  const minHeight = Math.min(DEFAULTS.minHeight, maxHeight);
  const width = Math.max(minWidth, Math.min(Number(requestedWidth) || DEFAULTS.width, maxWidth));
  const height = Math.max(minHeight, Math.min(Number(requestedHeight) || DEFAULTS.height, maxHeight));
  const left = Math.max(12, Math.min(260 + Math.max(0, cascadeIndex) * 28, availableWidth - width - 12));
  const top = Math.max(12, Math.min(36 + Math.max(0, cascadeIndex) * 24, availableHeight - height - 12));
  return { left, top, width, height };
}

export class WindowManager {
  #root; #taskbar; #template; #apps = new Map(); #windows = new Map();
  #z = 20; #active = null; #counter = 0; #windowRef; #onError; #onRejection; #onResize;

  constructor({ root, taskbar, template, documentRef = globalThis.document }) {
    if (!root || !taskbar || !template || !documentRef) throw new TypeError("Window Layer, Taskbar, template and document are required");
    this.#root = root; this.#taskbar = taskbar; this.#template = template; this.document = documentRef;
    this.#windowRef = documentRef.defaultView || globalThis.window;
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
    if (existing?.failed) this.close(existing.id);

    const id = "window-" + (++this.#counter);
    const element = this.#template.content.cloneNode(true).querySelector("[data-window]");
    if (!element) throw new Error("App window template has no [data-window] element");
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
    element.querySelector("[data-window-subtitle]").textContent = appId;
    this.#root.append(element);

    const content = element.querySelector("[data-window-content]");
    const record = {
      id, appId, element, content, dispose: null,
      options: { ...options }, singleton: options.singleton !== false, failed: false
    };
    this.#windows.set(id, record);
    this.#taskItem(id, app.manifest);
    this.focus(id);

    try {
      const result = app.mount(content, {
        core: options.core, session: options.session, windowId: id, windowManager: this,
        onError: error => this.#failWindow(id, error)
      });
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
    const record = this.#windows.get(id); if (!record) return false;
    try { await record.dispose?.(); }
    catch (error) { console.error("App dispose failed", record.appId, error); }
    record.dispose = null;
    record.element.remove();
    this.#taskbar.querySelector('[data-window-ref="' + id + '"]')?.remove();
    this.#windows.delete(id);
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
    // Some browsers omit the original module URL from event errors. In that case
    // isolate the currently active app rather than allowing an event exception to
    // take down desktop.js and every other window.
    return this.#active ? this.#windows.get(this.#active) : null;
  }

  #failWindow(id, error) {
    const record = this.#windows.get(id);
    if (!record || record.failed) return;
    record.failed = true;
    const cleanup = record.dispose;
    record.dispose = null;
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
    restart.addEventListener("click", () => {
      const { appId, options } = record;
      this.close(id);
      this.launch(appId, options);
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
        const maxWidth = Math.max(Math.min(DEFAULTS.minWidth, viewport.width), viewport.width - start.left - 12);
        const maxHeight = Math.max(Math.min(DEFAULTS.minHeight, viewport.height), viewport.height - start.top - 12);
        el.style.width = Math.min(maxWidth, Math.max(Math.min(DEFAULTS.minWidth, maxWidth), start.width + dx)) + "px";
        el.style.height = Math.min(maxHeight, Math.max(Math.min(DEFAULTS.minHeight, maxHeight), start.height + dy)) + "px";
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
