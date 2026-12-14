const SLOT_NAMES = Object.freeze({
  "split.horizontal": ["start", "end"],
  "split.vertical": ["top", "bottom"],
  "stack.tabs": ["first", "second"],
  "single": ["content"]
});

const fail = (code, message) => Object.assign(new Error(message), { code });

export function uxLayoutTemplates() {
  return Object.freeze(Object.entries(SLOT_NAMES).map(([id, slots]) => Object.freeze({
    id,
    slots: Object.freeze([...slots]),
    resizable: id.startsWith("split."),
    adaptive: true
  })));
}

export function normalizeUxLayout(input, { depth = 0, budget = { count: 0 } } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) {
    throw fail("EINVAL", "UX layout descriptor must be a plain object");
  }
  if (depth > 6 || ++budget.count > 32) throw fail("E2BIG", "UX layout nesting exceeds the limit");
  const allowed = new Set(["template", "ratio", "slots", "minPaneSize", "gap", "breakpoint"]);
  if (Object.keys(input).some(key => !allowed.has(key))) throw fail("EINVAL", "Unknown UX layout descriptor field");
  const template = input.template;
  const names = SLOT_NAMES[template];
  if (!names) throw fail("EINVAL", "Unknown UX layout template: " + String(template));
  const ratio = input.ratio === undefined ? 0.5 : Number(input.ratio);
  const minPaneSize = input.minPaneSize === undefined ? 180 : Number(input.minPaneSize);
  const gap = input.gap === undefined ? 8 : Number(input.gap);
  const breakpoint = input.breakpoint === undefined ? 640 : Number(input.breakpoint);
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 0.9 ||
      !Number.isFinite(minPaneSize) || minPaneSize < 80 || minPaneSize > 1200 ||
      !Number.isFinite(gap) || gap < 0 || gap > 48 ||
      !Number.isFinite(breakpoint) || breakpoint < 240 || breakpoint > 2400) {
    throw fail("EINVAL", "UX layout constraints are outside supported bounds");
  }
  const supplied = input.slots ?? {};
  if (!supplied || typeof supplied !== "object" || Array.isArray(supplied) ||
      (Object.getPrototypeOf(supplied) !== Object.prototype && Object.getPrototypeOf(supplied) !== null) ||
      Object.keys(supplied).some(name => !names.includes(name))) {
    throw fail("EINVAL", "UX layout slots do not match the selected template");
  }
  const slots = {};
  for (const name of names) {
    const child = supplied[name];
    if (child === undefined || child === null || typeof child === "string") {
      if (typeof child === "string" && child.length > 128) throw fail("EINVAL", "UX slot labels are limited to 128 characters");
      slots[name] = child ?? null;
    } else {
      slots[name] = normalizeUxLayout(child, { depth: depth + 1, budget });
    }
  }
  return Object.freeze({
    template, ratio, minPaneSize, gap, breakpoint,
    slots: Object.freeze(slots)
  });
}

export function normalizeUxScreenSequence(input) {
  const invalid = (message) => { throw fail("EINVAL", message); };
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) {
    invalid("UX screen sequence must be a plain object");
  }
  const allowed = new Set(["orientation", "gap", "mode", "activeKey", "state", "screens"]);
  if (Object.keys(input).some(key => !allowed.has(key))) invalid("Unknown UX screen sequence field");
  const orientation = input.orientation ?? "horizontal";
  const gap = Number(input.gap ?? 0);
  const mode = input.mode ?? "active";
  const activeKey = input.activeKey ?? "activeScreen";
  if (!["horizontal", "vertical"].includes(orientation) || !Number.isFinite(gap) || gap < 0 || gap > 48 ||
      !["active", "all"].includes(mode) || typeof activeKey !== "string" ||
      !/^[A-Za-z][A-Za-z0-9._-]{0,47}$/.test(activeKey)) invalid("Invalid UX screen sequence options");
  if (!Array.isArray(input.screens) || input.screens.length < 1 || input.screens.length > 24) {
    invalid("UX screen sequence must contain between 1 and 24 screens");
  }
  const ids = new Set();
  const screens = input.screens.map((screen, index) => {
    if (!screen || typeof screen !== "object" || Array.isArray(screen) ||
        (Object.getPrototypeOf(screen) !== Object.prototype && Object.getPrototypeOf(screen) !== null)) {
      invalid("UX screen entry must be a plain object");
    }
    if (typeof screen.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(screen.id) || ids.has(screen.id)) {
      invalid("UX screen IDs must be unique valid identifiers");
    }
    ids.add(screen.id);
    if (screen.type === "activity") {
      const intent = screen.intent;
      if (!intent || typeof intent !== "object" || Array.isArray(intent) ||
          typeof intent.appId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(intent.appId) ||
          typeof intent.activityId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(intent.activityId)) {
        invalid("Activity screens require an exact appId and activityId");
      }
      return Object.freeze({ id: screen.id, type: "activity", intent: Object.freeze({
        appId: intent.appId, activityId: intent.activityId,
        ...(intent.distribution === "system" || intent.distribution === "user" ? { distribution: intent.distribution } : {}),
        ...(typeof intent.ownerUid === "string" ? { ownerUid: intent.ownerUid } : {}),
        ...(intent.data === undefined ? {} : { data: intent.data })
      }) });
    }
    if (screen.type === "layout") {
      return Object.freeze({ id: screen.id, type: "layout", layout: normalizeUxLayout(screen.layout) });
    }
    if (screen.type === "divider") {
      const dividerOrientation = screen.orientation ?? (orientation === "horizontal" ? "vertical" : "horizontal");
      const thickness = Number(screen.thickness ?? 1);
      if (!["horizontal", "vertical"].includes(dividerOrientation) || !Number.isFinite(thickness) ||
          thickness < 1 || thickness > 24) invalid("Invalid UX divider");
      return Object.freeze({ id: screen.id, type: "divider", orientation: dividerOrientation, thickness });
    }
    invalid("Unsupported UX screen type at index " + index);
  });
  if (mode === "all" && screens.filter(screen => screen.type === "activity").length > 4) {
    invalid("A simultaneous UX sequence may mount at most four Activity screens per process");
  }
  const state = input.state ?? {};
  if (!state || typeof state !== "object" || Array.isArray(state) ||
      (Object.getPrototypeOf(state) !== Object.prototype && Object.getPrototypeOf(state) !== null) ||
      Object.keys(state).length > 32) invalid("UX screen state must be a plain object with at most 32 fields");
  const selected = state[activeKey] ?? screens[0].id;
  if (typeof selected !== "string" || !ids.has(selected)) invalid("UX active screen state references an unknown screen ID");
  return Object.freeze({
    orientation, gap, mode, activeKey,
    state: Object.freeze({ ...state, [activeKey]: selected }),
    screens: Object.freeze(screens)
  });
}

export function computeUxSplitMode({ template, width, height, breakpoint = 640 }) {
  if (template === "split.horizontal" && Number(width) < breakpoint) return "vertical";
  if (template === "split.vertical" && Number(height) < 360) return "horizontal";
  return template === "split.vertical" ? "vertical" : "horizontal";
}

export function createUxLayoutSurface({ root, remoteUx, activities, session, animation = null }) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const adaptiveMode = ({ template, width, height, breakpoint = 640 }) => {
    if (template === "split.horizontal" && Number(width) < breakpoint) return "vertical";
    if (template === "split.vertical" && Number(height) < 360) return "horizontal";
    return template === "split.vertical" ? "vertical" : "horizontal";
  };
  if (!root?.ownerDocument || !remoteUx?.resolveLayout || !activities?.embedActivity || !session) {
    throw new TypeError("UX layout surface dependencies are required");
  }
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const styleId = "baklava-ux-layout-styles";
  if (!doc.getElementById(styleId)) {
    const style = doc.createElement("style");
    style.id = styleId;
    style.textContent = `
      .baklava-ux-layout{display:grid;position:relative;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;container-type:size;--ux-ratio:.5;--ux-gap:8px;--ux-min:180px}
      .baklava-ux-layout[data-template="split.horizontal"]{column-gap:var(--ux-gap);grid-template-columns:minmax(var(--ux-min),calc((100% - 2*var(--ux-gap) - 8px)*var(--ux-ratio))) 8px minmax(0,1fr);grid-template-rows:minmax(0,1fr);grid-template-areas:"start divider end"}
      .baklava-ux-layout[data-template="split.vertical"]{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(var(--ux-min),calc((100% - var(--ux-gap) - 8px)*var(--ux-ratio))) 8px minmax(var(--ux-min),1fr);grid-template-areas:"start" "divider" "end"}
      .baklava-ux-layout[data-template="split.horizontal"][data-adaptive-mode="vertical"]{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(var(--ux-min),calc((100% - var(--ux-gap) - 8px)*var(--ux-ratio))) 8px minmax(var(--ux-min),1fr);grid-template-areas:"start" "divider" "end"}
      .baklava-ux-layout[data-template="split.vertical"][data-adaptive-mode="horizontal"]{grid-template-columns:minmax(var(--ux-min),calc((100% - var(--ux-gap) - 8px)*var(--ux-ratio))) 8px minmax(var(--ux-min),1fr);grid-template-rows:minmax(0,1fr);grid-template-areas:"start divider end"}
      .baklava-ux-slot{position:relative;min-width:0;min-height:0;overflow:auto;grid-area:var(--ux-slot)}
      .baklava-ux-divider{grid-area:divider;z-index:2;touch-action:none;cursor:col-resize;border:0;padding:0;background:transparent;position:relative}
      .baklava-ux-divider:after{content:"";position:absolute;inset:0 3px;border-radius:4px;background:var(--md-sys-color-outline-variant,#555);opacity:.55}
      [data-adaptive-mode="vertical"]>.baklava-ux-divider{cursor:row-resize}
      [data-adaptive-mode="horizontal"]>.baklava-ux-divider{cursor:col-resize}
      .baklava-ux-layout[data-template="single"]{display:block}
      .baklava-ux-layout[data-template="single"]>.baklava-ux-slot{height:100%;min-height:0}
      .baklava-ux-layout[data-template="stack.tabs"]{display:flex;flex-direction:column}
      .baklava-ux-tabs{display:flex;gap:4px;padding:4px;border-bottom:1px solid var(--md-sys-color-outline-variant,#555);flex:0 0 auto}
      .baklava-ux-tab{border:0;border-radius:8px;padding:7px 12px;background:transparent;color:inherit;cursor:pointer}
      .baklava-ux-tab[aria-selected="true"]{background:var(--md-sys-color-secondary-container,#34384a)}
      .baklava-ux-layout[data-template="stack.tabs"]>.baklava-ux-slot{flex:1;min-height:0}
    `;
    doc.head?.append(style);
  }
  let disposed = false;
  let nextSlotId = 0;
  const owned = new Set();
  const create = async (input, mountRoot = root) => {
    const descriptor = await remoteUx.resolveLayout(input);
    const build = (spec, isRoot = false) => {
      const element = doc.createElement("div");
      element.className = "baklava-ux-layout";
      element.dataset.template = spec.template;
      if (isRoot) {
        // The application host already accounts for window chrome and safe areas.
        // Fill that host instead of using viewport units that can overflow a window.
        element.style.height = "100%";
        element.style.minHeight = "0";
      }
      element.style.setProperty("--ux-ratio", String(spec.ratio));
      element.style.setProperty("--ux-gap", spec.gap + "px");
      element.style.setProperty("--ux-min", spec.minPaneSize + "px");
      const slotElements = new Map();
      const children = new Map();
      const slotNames = Object.keys(spec.slots);
      for (const name of slotNames) {
        const slot = doc.createElement("div");
        slot.className = "baklava-ux-slot";
        slot.dataset.uxSlot = name;
        slot.style.setProperty("--ux-slot", name);
        slotElements.set(name, slot);
      }
      let divider = null;
      let applyRatio = null;
      if (spec.template.startsWith("split.")) {
        const [first, second] = slotNames;
        if (!first || !second) throw fail("EINVAL", "Split layout requires two named slots");
        element.append(slotElements.get(first));
        divider = doc.createElement("button");
        divider.type = "button";
        divider.className = "baklava-ux-divider";
        divider.dataset.uxDivider = "true";
        divider.setAttribute("role", "separator");
        divider.setAttribute("aria-orientation", spec.template === "split.horizontal" ? "vertical" : "horizontal");
        divider.setAttribute("aria-label", "Resize panes");
        divider.tabIndex = 0;
        element.append(divider, slotElements.get(second));
        let ratio = spec.ratio;
        applyRatio = value => {
          ratio = Math.max(0.1, Math.min(0.9, Number(value) || 0.5));
          element.style.setProperty("--ux-ratio", String(ratio));
          divider.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
          return ratio;
        };
        applyRatio(ratio);
        let pointer = null;
        divider.addEventListener("pointerdown", event => {
          if (event.button !== 0) return;
          pointer = event.pointerId;
          divider.setPointerCapture?.(pointer);
          event.preventDefault();
        });
        divider.addEventListener("pointermove", event => {
          if (pointer !== event.pointerId) return;
          const rect = element.getBoundingClientRect();
          const vertical = element.dataset.adaptiveMode === "vertical" ||
            (spec.template === "split.vertical" && element.dataset.adaptiveMode !== "horizontal");
          applyRatio(vertical ? (event.clientY - rect.top) / Math.max(1, rect.height) :
            (event.clientX - rect.left) / Math.max(1, rect.width));
        });
        const stop = event => { if (pointer === event.pointerId) pointer = null; };
        divider.addEventListener("pointerup", stop);
        divider.addEventListener("pointercancel", stop);
        divider.addEventListener("lostpointercapture", stop);
        divider.addEventListener("keydown", event => {
          const vertical = element.dataset.adaptiveMode === "vertical";
          const negative = vertical ? "ArrowUp" : "ArrowLeft";
          const positive = vertical ? "ArrowDown" : "ArrowRight";
          if (event.key === negative || event.key === positive) {
            event.preventDefault(); applyRatio(ratio + (event.key === positive ? 0.025 : -0.025));
          }
        });
      }
      if (spec.template === "single") {
        element.append(slotElements.get("content"));
      } else if (spec.template === "stack.tabs") {
        const tabBar = doc.createElement("div");
        tabBar.className = "baklava-ux-tabs";
        tabBar.setAttribute("role", "tablist");
        element.append(tabBar);
        let activeTab = slotNames[0];
        const selectTab = name => {
          if (!slotElements.has(name)) throw fail("ENOENT", "Unknown UX tab: " + name);
          activeTab = name;
          for (const [slotName, slot] of slotElements) {
            const selected = slotName === name;
            slot.hidden = !selected;
            slot.setAttribute("role", "tabpanel");
          }
          for (const button of tabBar.querySelectorAll("[data-ux-tab]")) {
            const selected = button.dataset.uxTab === name;
            button.setAttribute("aria-selected", String(selected));
            button.tabIndex = selected ? 0 : -1;
          }
        };
        for (const name of slotNames) {
          const button = doc.createElement("button");
          button.type = "button";
          button.className = "baklava-ux-tab";
          button.dataset.uxTab = name;
          button.setAttribute("role", "tab");
          button.textContent = typeof spec.slots[name] === "string" ? spec.slots[name] : name;
          button.addEventListener("click", () => selectTab(name));
          tabBar.append(button);
          element.append(slotElements.get(name));
        }
        selectTab(activeTab);
        element.__baklavaSelectTab = selectTab;
      }
      for (const [name, childSpec] of Object.entries(spec.slots)) {
        if (childSpec && typeof childSpec === "object") {
          const child = build(childSpec, false);
          slotElements.get(name).append(child.element);
          children.set(name, child);
        }
      }
      const surfaces = new Set();
      const embeddedBySlot = new Map();
      let resizeFrame = null;
      const resize = () => {
        if (disposed) return;
        const rect = element.getBoundingClientRect();
        const mode = adaptiveMode({
          template: spec.template, width: rect.width, height: rect.height, breakpoint: spec.breakpoint
        });
        // Avoid needless style invalidation from writing the same attribute on
        // every ResizeObserver delivery. A mode change can itself reflow grid
        // children, so the observer callback below never applies it inline.
        if (element.dataset.adaptiveMode !== mode) element.dataset.adaptiveMode = mode;
        if (divider) {
          const orientation = mode === "vertical" ? "horizontal" : "vertical";
          if (divider.getAttribute("aria-orientation") !== orientation) {
            divider.setAttribute("aria-orientation", orientation);
          }
        }
        for (const child of children.values()) child.resize();
        for (const surface of surfaces) surface.update();
      };
      const cancelScheduledResize = () => {
        if (resizeFrame === null) return;
        if (typeof win?.cancelAnimationFrame === "function") win.cancelAnimationFrame(resizeFrame);
        else win?.clearTimeout?.(resizeFrame);
        resizeFrame = null;
      };
      const scheduleResize = () => {
        if (disposed || resizeFrame !== null) return;
        const apply = () => {
          resizeFrame = null;
          if (!disposed) resize();
        };
        if (typeof win?.requestAnimationFrame === "function") {
          resizeFrame = win.requestAnimationFrame(apply);
        } else if (typeof win?.setTimeout === "function") {
          resizeFrame = win.setTimeout(apply, 0);
        } else {
          // Older/non-browser test hosts have no frame scheduler. The browser
          // path always defers ResizeObserver writes to the next frame.
          resize();
        }
      };
      const observer = typeof win?.ResizeObserver === "function" ? new win.ResizeObserver(scheduleResize) : null;
      observer?.observe(element);
      const handle = {
        element,
        slot(name) {
          const slot = slotElements.get(name);
          if (!slot) throw fail("ENOENT", "Unknown UX layout slot: " + name);
          return slot;
        },
        child(name) { return children.get(name) || null; },
        setRatio(value) {
          if (!applyRatio) throw fail("ENOTSUP", "This UX layout does not have a split ratio");
          return applyRatio(value);
        },
        async setSlot(name, content) {
          const slot = this.slot(name);
          const embedded = embeddedBySlot.get(name);
          if (embedded) await embedded.dispose();
          const previous = children.get(name);
          if (previous) { await previous.dispose(); children.delete(name); }
          if (content == null) { slot.replaceChildren(); return true; }
          const node = typeof content === "string" ? doc.createTextNode(content) :
            content?.nodeType && content.ownerDocument === doc ? content :
            content?.element?.nodeType && content.element.ownerDocument === doc ? content.element : null;
          if (!node) throw fail("EINVAL", "UX slot content must be text or a node from this application document");
          slot.replaceChildren(node);
          return true;
        },
        async update(patch = {}) {
          if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw fail("EINVAL", "UX layout update must be an object");
          if (patch.ratio !== undefined) this.setRatio(patch.ratio);
          if (patch.slots) {
            for (const [name, content] of Object.entries(patch.slots)) await this.setSlot(name, content);
          }
          this.resize();
          return true;
        },
        getMode() { return element.dataset.adaptiveMode || spec.template; },
        selectTab(name) {
          if (typeof element.__baklavaSelectTab !== "function") throw fail("ENOTSUP", "This UX layout is not a tab layout");
          element.__baklavaSelectTab(name);
        },
        async embedActivity(name, intent) {
          const slot = this.slot(name);
          const previous = embeddedBySlot.get(name);
          if (previous) await previous.dispose();
          const bounds = () => {
            const rect = slot.getBoundingClientRect();
            return { x: rect.left, y: rect.top, width: Math.max(24, rect.width), height: Math.max(24, rect.height),
              viewportWidth: Math.max(1, win.innerWidth), viewportHeight: Math.max(1, win.innerHeight) };
          };
          const slotId = "ux-slot-" + (++nextSlotId);
          const result = await activities.embedActivity(session, intent, slotId, bounds());
          let active = true;
          let timer = null;
          const update = () => {
            if (!active) return;
            if (timer !== null) win.clearTimeout(timer);
            timer = win.setTimeout(() => {
              timer = null;
              if (active) void activities.updateEmbeddedSurface(session, result.surfaceId, bounds()).catch(error => {
                if (error?.code !== "EBUSY" && error?.code !== "ESTALE") console.error("UX embedded Activity resize failed", error);
              });
            }, 50);
          };
          const observer = typeof win?.ResizeObserver === "function" ? new win.ResizeObserver(update) : null;
          observer?.observe(slot);
          win.addEventListener("resize", update, { passive: true });
          const surface = Object.freeze({
            surfaceId: result.surfaceId,
            update,
            async dispose() {
              if (!active) return false;
              active = false;
              if (timer !== null) win.clearTimeout(timer);
              observer?.disconnect();
              win.removeEventListener("resize", update);
              surfaces.delete(surface);
              if (embeddedBySlot.get(name) === surface) embeddedBySlot.delete(name);
              return activities.unembedActivity(session, result.surfaceId);
            }
          });
          surfaces.add(surface);
          embeddedBySlot.set(name, surface);
          return surface;
        },
        async embedBackgroundScreen(name, intent) {
          const descriptor = await remoteUx.resolveBackgroundScreen(intent);
          return this.embedActivity(name, descriptor);
        },
        resize,
        async dispose() {
          cancelScheduledResize();
          observer?.disconnect();
          for (const surface of [...surfaces]) await surface.dispose();
          for (const child of children.values()) await child.dispose();
          element.remove();
        }
      };
      return handle;
    };
    const handle = build(descriptor, true);
    mountRoot.append(handle.element);
    // Establish the initial breakpoint after the layout has a real DOM box.
    // Subsequent ResizeObserver deliveries are always deferred to an animation
    // frame so this first synchronous measurement cannot create a RO loop.
    handle.resize();
    owned.add(handle);
    return Object.freeze({
      element: handle.element,
      slot: name => handle.slot(name),
      child: name => handle.child(name),
      setSlot: (name, content) => handle.setSlot(name, content),
      setRatio: value => handle.setRatio(value),
      update: patch => handle.update(patch),
      getMode: () => handle.getMode(),
      selectTab: name => handle.selectTab(name),
      embedActivity: (name, intent) => handle.embedActivity(name, intent),
      embedBackgroundScreen: (name, intent) => handle.embedBackgroundScreen(name, intent),
      resize: () => handle.resize(),
      async dispose() {
        if (!owned.delete(handle)) return false;
        await handle.dispose();
        return true;
      }
    });
  };
  const screenSequences = new Set();
  let nextSequenceId = 0;
  const createScreenSequence = async input => {
    if (disposed) throw fail("ESTALE", "UX surface is disposed");
    const descriptor = await remoteUx.resolveScreenSequence(input);
    const id = "ux-sequence-" + (++nextSequenceId).toString(36);
    const element = doc.createElement("div");
    element.className = "baklava-ux-screen-sequence";
    Object.assign(element.style, {
      display: "flex", flexDirection: descriptor.orientation === "horizontal" ? "row" : "column",
      gap: descriptor.gap + "px", width: "100%", height: "100%",
      minWidth: "0", minHeight: "0", position: "relative", overflow: "hidden"
    });
    const cells = new Map(), activitiesByScreen = new Map(), layouts = new Map(), listeners = new Set();
    let state = { ...descriptor.state }, live = true, pending = Promise.resolve();
    let track = null, transition = 0;

    const bounds = cell => {
      const rect = cell.getBoundingClientRect();
      return { x: rect.left, y: rect.top, width: Math.max(24, rect.width), height: Math.max(24, rect.height),
        viewportWidth: Math.max(1, Number(win?.innerWidth) || 1),
        viewportHeight: Math.max(1, Number(win?.innerHeight) || 1) };
    };
    for (const screen of descriptor.screens) {
      const cell = doc.createElement("div");
      cell.dataset.uxScreen = screen.id;
      Object.assign(cell.style, { flex: screen.type === "divider" ? "0 0 auto" : "1 1 0",
        minWidth: "0", minHeight: "0", position: "relative", overflow: "hidden" });
      if (screen.type === "divider") {
        cell.setAttribute("role", "separator");
        cell.setAttribute("aria-orientation", screen.orientation);
        Object.assign(cell.style, screen.orientation === "vertical"
          ? { width: screen.thickness + "px", background: "var(--md-sys-color-outline-variant,#555)" }
          : { height: screen.thickness + "px", background: "var(--md-sys-color-outline-variant,#555)" });
      } else if (screen.type === "layout") {
        layouts.set(screen.id, await create(screen.layout, cell));
      }
      cells.set(screen.id, cell);
      element.append(cell);
    }
    root.append(element);

    const unmountActivity = async screenId => {
      const record = activitiesByScreen.get(screenId);
      if (!record) return false;
      activitiesByScreen.delete(screenId);
      record.observer?.disconnect();
      win?.removeEventListener?.("resize", record.update);
      return activities.unembedActivity(session, record.surfaceId);
    };
    const mountActivity = async screen => {
      if (activitiesByScreen.has(screen.id)) return;
      const cell = cells.get(screen.id);
      const stateData = state.data && typeof state.data === "object" && !Array.isArray(state.data)
        ? state.data : {};
      const intent = { ...screen.intent,
        data: screen.intent.data && typeof screen.intent.data === "object" && !Array.isArray(screen.intent.data)
          ? { ...screen.intent.data, ...stateData }
          : (Object.keys(stateData).length ? stateData : screen.intent.data ?? null) };
      const result = await activities.embedActivity(session, intent, id + "-" + screen.id, bounds(cell));
      const record = { surfaceId: result.surfaceId, observer: null, update: null };
      record.update = () => {
        if (!live || !activitiesByScreen.has(screen.id)) return;
        activities.updateEmbeddedSurface(session, result.surfaceId, bounds(cell)).catch(error => {
          if (error?.code !== "EBUSY" && error?.code !== "ESTALE") console.warn("UX screen Activity resize failed", error);
        });
      };
      record.observer = typeof win?.ResizeObserver === "function" ? new win.ResizeObserver(record.update) : null;
      record.observer?.observe(cell);
      win?.addEventListener?.("resize", record.update, { passive: true });
      record.element = doc.querySelector?.('[data-activity-surface="' + result.surfaceId + '"]') || null;
      activitiesByScreen.set(screen.id, record);
    };
    const animate = async () => {
      if (!animation?.create || descriptor.mode !== "active") return;
      if (track) {
        try { await animation.remove(session, track.id); }
        catch (error) { if (error?.code !== "EACCES" && error?.code !== "ESTALE") throw error; }
      }
      const physics = descriptor.motion?.entrance || descriptor.motion?.physics ||
        { stiffness: 280, damping: 30, mass: 1 };
      // Animation owns the timeline. Its frame notification re-runs the owner
      // process Design compositor, which consumes this track by animationId
      // and publishes current tick values in the RenderObject.
      track = await animation.create(session, {
        id: id + "-transition-" + (++transition), targetId: id,
        from: { x: descriptor.orientation === "horizontal" ? 16 : 0,
          y: descriptor.orientation === "vertical" ? 10 : 0, opacity: 0 },
        to: { x: 0, y: 0, opacity: 1 }, physics
      });
    };
    const renderState = async () => {
      if (!live) return false;
      const selectedId = state[descriptor.activeKey];
      const selected = descriptor.screens.find(screen => screen.id === selectedId);
      if (!selected) throw fail("EINVAL", "UX state references an unknown screen");
      for (const screen of descriptor.screens) {
        const visible = descriptor.mode === "all" || screen.id === selectedId;
        const cell = cells.get(screen.id);
        cell.hidden = !visible;
        cell.style.display = visible ? "flex" : "none";
      }
      if (descriptor.mode === "all") {
        const results = await Promise.allSettled(
          descriptor.screens.filter(screen => screen.type === "activity").map(mountActivity)
        );
        const failed = results.find(result => result.status === "rejected");
        if (failed) throw failed.reason;
      } else {
        for (const screenId of [...activitiesByScreen.keys()]) {
          if (screenId !== selectedId) await unmountActivity(screenId);
        }
        if (selected.type === "activity") await mountActivity(selected);
      }
      await animate();
      const snapshot = Object.freeze({ ...state });
      for (const listener of [...listeners]) {
        try { listener(snapshot); } catch (error) { console.warn("UX state listener failed", error); }
      }
      return true;
    };
    const enqueueRender = () => {
      const next = pending.catch(() => {}).then(renderState);
      pending = next;
      return next;
    };
    const handle = Object.freeze({
      element,
      slot(screenId, slotName = "content") {
        const layout = layouts.get(screenId);
        if (!layout) throw fail("ENOENT", "UX screen does not expose a layout slot: " + screenId);
        return layout.slot(slotName);
      },
      screenElement(screenId) {
        const cell = cells.get(screenId);
        if (!cell) throw fail("ENOENT", "Unknown UX screen: " + screenId);
        return cell;
      },
      animationId: () => track?.id || null,
      getState: () => Object.freeze({ ...state }),
      async setState(patch = {}) {
        if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
            (Object.getPrototypeOf(patch) !== Object.prototype && Object.getPrototypeOf(patch) !== null) ||
            Object.keys(patch).length > 32) throw fail("EINVAL", "UX state patch must be a bounded plain object");
        const next = { ...state, ...patch };
        if (typeof next[descriptor.activeKey] !== "string" || !cells.has(next[descriptor.activeKey])) {
          throw fail("EINVAL", "UX active screen state references an unknown screen ID");
        }
        state = next;
        await enqueueRender();
        return Object.freeze({ ...state });
      },
      setActiveScreen(screenId, data) {
        return handle.setState({ [descriptor.activeKey]: screenId, ...(data === undefined ? {} : { data }) });
      },
      subscribe(callback) {
        if (typeof callback !== "function") throw fail("EINVAL", "UX state subscriber must be a function");
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      async dispose() {
        if (!live) return false;
        live = false;
        listeners.clear();
        if (track) {
          try { await animation.remove(session, track.id); }
          catch (error) { if (error?.code !== "EACCES" && error?.code !== "ESTALE") throw error; }
        }
        for (const screenId of [...activitiesByScreen.keys()]) await unmountActivity(screenId);
        for (const layout of layouts.values()) await layout.dispose();
        element.remove();
        screenSequences.delete(handle);
        return true;
      }
    });
    screenSequences.add(handle);
    try {
      await renderState();
    } catch (error) {
      try { await handle.dispose(); }
      catch (cleanupError) {
        console.warn("UX screen sequence rollback failed", cleanupError);
      }
      throw error;
    }
    return handle;
  };

  const fabHandles = new Set();
  let nextFabId = 0;
  const createFab = async (config = {}) => {
    if (disposed) throw fail("ESTALE", "UX surface is disposed");
    if (!animation?.create || !animation?.update || !animation?.remove || !animation?.onFrame) {
      throw fail("ENOTCONN", "Animation Service is required for UX FAB");
    }
    const { onClick, ...remoteConfig } = config || {};
    if (onClick !== undefined && typeof onClick !== "function") throw fail("EINVAL", "FAB onClick must be a function");
    const descriptor = await remoteUx.resolveFab(remoteConfig);
    const view = doc.defaultView;
    const size = descriptor.size;
    const x = Math.max(0, (Number(view?.innerWidth) || 360) - descriptor.right - size);
    const y = Math.max(0, (Number(view?.innerHeight) || 640) - descriptor.bottom - size);
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "baklava-ux-fab";
    button.textContent = descriptor.icon || "＋";
    button.setAttribute("aria-label", descriptor.ariaLabel || descriptor.label);
    button.title = descriptor.label;
    Object.assign(button.style, {
      position: "fixed", zIndex: "2147482000", left: x + "px", top: y + "px",
      width: size + "px", height: size + "px", minWidth: size + "px", minHeight: size + "px",
      border: "0", borderRadius: "20px", padding: "0", cursor: "pointer",
      display: "grid", placeItems: "center", fontSize: "24px", fontWeight: "600",
      color: "var(--md-sys-color-on-primary-container, #172b4d)",
      background: "var(--md-sys-color-primary-container, #d7e2ff)",
      boxShadow: "0 3px 8px rgba(0,0,0,.24), 0 1px 3px rgba(0,0,0,.16)",
      transformOrigin: "center", opacity: "0", pointerEvents: "auto", touchAction: "manipulation"
    });
    root.append(button);
    const id = "ux-fab-" + (++nextFabId).toString(36);
    const from = { x, y: y + 14, width: size, height: size, opacity: 0, scale: 0.92 };
    const to = { x, y, width: size, height: size, opacity: 1, scale: 1 };
    let track;
    try {
      track = await animation.create(session, {
        id, targetId: id, from, to,
        physics: descriptor.motion?.entrance || descriptor.motion?.physics || { stiffness: 280, damping: 30, mass: 1 }
      });
    } catch (error) {
      button.remove();
      throw error;
    }
    let active = true;
    const apply = values => {
      if (!active || !values) return;
      for (const key of ["x", "y", "width", "height"]) {
        if (Number.isFinite(values[key])) button.style[key === "x" ? "left" : key === "y" ? "top" : key] = values[key] + "px";
      }
      if (Number.isFinite(values.opacity)) button.style.opacity = String(values.opacity);
      if (Number.isFinite(values.scale)) button.style.transform = "scale(" + values.scale + ")";
    };
    const unsubscribe = animation.onFrame(frame => {
      const current = frame.tracks.find(item => item.id === track.id);
      if (current) apply(current.values);
    });
    apply(track.values);
    const click = event => { if (active) onClick?.(event); };
    button.addEventListener("click", click);
    const handle = Object.freeze({
      element: button,
      async setBounds(bounds = {}) {
        if (!active) throw fail("ESTALE", "FAB is disposed");
        const next = {
          x: Number(bounds.x ?? parseFloat(button.style.left) ?? x),
          y: Number(bounds.y ?? parseFloat(button.style.top) ?? y),
          width: Number(bounds.width ?? size), height: Number(bounds.height ?? size),
          opacity: 1, scale: 1
        };
        if (Object.values(next).some(value => !Number.isFinite(value)) ||
            next.width < 24 || next.height < 24 || next.width > 512 || next.height > 512) {
          throw fail("EINVAL", "FAB bounds are invalid");
        }
        return animation.update(session, track.id, { to: next });
      },
      async dispose() {
        if (!active) return false;
        active = false;
        unsubscribe();
        button.removeEventListener("click", click);
        button.remove();
        fabHandles.delete(handle);
        try { await animation.remove(session, track.id); } catch (error) { if (error?.code !== "EACCES" && error?.code !== "ESTALE") throw error; }
        return true;
      }
    });
    fabHandles.add(handle);
    return handle;
  };
  const api = Object.freeze({
    getTemplates: () => remoteUx.getTemplates(),
    createLayout: create,
    createScreenSequence,
    createFab,
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const sequence of [...screenSequences]) await sequence.dispose();
      for (const fab of [...fabHandles]) await fab.dispose();
      for (const layout of [...owned]) await layout.dispose();
    }
  });
  return api;
}
