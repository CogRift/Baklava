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

export function computeUxSplitMode({ template, width, height, breakpoint = 640 }) {
  if (template === "split.horizontal" && Number(width) < breakpoint) return "vertical";
  if (template === "split.vertical" && Number(height) < 360) return "horizontal";
  return template === "split.vertical" ? "vertical" : "horizontal";
}

export function createUxLayoutSurface({ root, remoteUx, activities, session }) {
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
  const create = async input => {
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
              return activities.unembedActivity(session, result.surfaceId);
            }
          });
          surfaces.add(surface);
          return surface;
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
    root.append(handle.element);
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
      resize: () => handle.resize(),
      async dispose() {
        if (!owned.delete(handle)) return false;
        await handle.dispose();
        return true;
      }
    });
  };
  const api = Object.freeze({
    getTemplates: () => remoteUx.getTemplates(),
    createLayout: create,
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const layout of [...owned]) await layout.dispose();
    }
  });
  return api;
}
