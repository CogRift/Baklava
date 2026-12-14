import { applyDisplayEffects } from "./display-effects.js";
import { captureSharedElement, transitionSharedElement } from "./animation.js?v=0.2.1";
import { createEditorFieldElement, EditorFieldCamera, getEditorFieldParts } from "./editor-field.js?v=0.1.1";
import { KernelError } from "./contracts.js";
import { optimizeSemanticRenderPayload } from "./render-payload-optimizer.js";
import { rasterizeOversizedRenderSurface, disposeRasterizedRenderSurfaces } from "./render-surface-rasterizer.js";

/**
 * Apply only Animation Service evaluated numeric variables to the rendered
 * host element. No app-provided CSS/style strings cross this compositor pass.
 */
export function applyAnimationValues(element, values, animationId = "") {
  if (!element?.style || !values || typeof values !== "object" || Array.isArray(values)) return false;
  const number = (key, min, max) => {
    const value = values[key];
    return typeof value === "number" && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value)) : null;
  };
  const x = number("x", -100_000, 100_000);
  const y = number("y", -100_000, 100_000);
  const width = number("width", 1, 4096);
  const height = number("height", 1, 4096);
  const opacity = number("opacity", 0, 1);
  const scale = number("scale", 0.1, 10);
  const transforms = [];
  if (x !== null || y !== null) transforms.push(`translate3d(${x ?? 0}px,${y ?? 0}px,0)`);
  if (scale !== null) transforms.push(`scale(${scale})`);
  if (transforms.length) {
    element.style.transformOrigin = "top left";
    element.style.transform = transforms.join(" ");
  }
  if (width !== null) element.style.width = width + "px";
  if (height !== null) element.style.height = height + "px";
  if (opacity !== null) element.style.opacity = String(opacity);
  if (transforms.length || width !== null || height !== null || opacity !== null) {
    element.style.willChange = [
      ...(transforms.length ? ["transform"] : []),
      ...(width !== null ? ["width"] : []),
      ...(height !== null ? ["height"] : []),
      ...(opacity !== null ? ["opacity"] : [])
    ].join(", ");
    if (typeof animationId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(animationId)) {
      element.dataset.animationId = animationId;
    }
    return true;
  }
  return false;
}

function renderNode(node, documentRef, raw = false, nodePath = "0") {
  if (!node || node.kind !== "component") throw new KernelError("EINVAL", "Expected a semantic component node");
  const props = node.props || {};
  const children = node.children || [];
  let element;
  let childHost = null;
  switch (node.component) {
    case "Column":
      element = documentRef.createElement("div");
      element.className = "design-column";
      if (typeof props.className === "string" && /^[a-zA-Z0-9 _-]{1,80}$/.test(props.className)) {
        element.classList.add(...props.className.split(/\s+/).filter(Boolean));
      }
      break;
    case "Row":
      element = documentRef.createElement("div");
      element.className = "design-row";
      if (typeof props.className === "string" && /^[a-zA-Z0-9 _-]{1,80}$/.test(props.className)) {
        element.classList.add(...props.className.split(/\s+/).filter(Boolean));
      }
      break;
    case "Text": {
      element = documentRef.createElement("p");
      element.className = "md3-text md3-text--" + String(props.tone || "normal") +
        " md3-text--" + String(props.size || "body");
      element.textContent = props.value || "";
      break;
    }
    case "CodeBlock": {
      element = documentRef.createElement("pre");
      element.className = "md3-code-block md3-code-block--" + String(props.tone || "normal");
      element.setAttribute("aria-label", String(props.label || "Output"));
      element.textContent = props.value || "";
      break;
    }
    case "Divider":
      element = documentRef.createElement("hr");
      element.className = "md3-divider";
      break;
    case "Menu": {
      element = documentRef.createElement("div");
      element.className = "md3-menu";
      element.dataset.designMenu = "true";
      element.setAttribute("role", "menu");
      element.setAttribute("aria-label", String(props.label || "Actions"));
      element.tabIndex = -1;
      element.style.minWidth = Math.max(160, Math.min(360, Number(props.minWidth) || 220)) + "px";
      element.addEventListener("keydown", event => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const items = [...element.querySelectorAll("[role=menuitem]:not(:disabled)")];
        if (!items.length) return;
        const index = items.indexOf(documentRef.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
          event.key === "ArrowDown" ? (index + 1 + items.length) % items.length :
          (index - 1 + items.length) % items.length;
        event.preventDefault();
        items[next]?.focus();
      });
      childHost = element;
      break;
    }
    case "MenuItem": {
      element = documentRef.createElement("button");
      element.type = "button";
      element.className = "md3-menu-item" + (props.destructive === true ? " is-destructive" : "");
      element.disabled = props.disabled === true;
      element.setAttribute("role", "menuitem");
      element.dataset.component = "Button";
      element.dataset.action = String(props.action || "");
      if (typeof props.appId === "string" && props.appId) element.dataset.appId = props.appId;
      element.textContent = String(props.label || "");
      if (props.shortcut) {
        const shortcut = documentRef.createElement("kbd");
        shortcut.className = "md3-menu-shortcut";
        shortcut.textContent = String(props.shortcut);
        element.append(shortcut);
      }
      break;
    }
    case "MenuDivider":
      element = documentRef.createElement("div");
      element.className = "md3-menu-divider";
      element.setAttribute("role", "separator");
      break;
    case "TopAppBar":
      element = documentRef.createElement("header");
      element.className = raw ? "design-top-app-bar-raw" : "md3-top-app-bar";
      element.textContent = props.title || "";
      break;
    case "Card": {
      element = documentRef.createElement("article");
      element.className = raw ? "design-card-raw" : "md3-card";
      element.dataset.component = "Card";
      element.dataset.sharedElement = "card-to-dialog";
      const title = documentRef.createElement("h3"); title.textContent = props.title || "";
      const subtitle = documentRef.createElement("small"); subtitle.textContent = props.subtitle || "";
      const body = documentRef.createElement("p"); body.textContent = props.body || "";
      element.append(title, subtitle, body);
      // Cards are content containers: render their semantic children (for
      // example per-package actions) after the title and description.
      childHost = element;
      break;
    }
    case "Button":
      element = documentRef.createElement("button");
      element.type = "button";
      element.className = raw ? "design-button-raw" : "md3-button md3-button--" + String(props.variant || "filled");
      element.textContent = props.label || "";
      element.disabled = props.disabled === true;
      element.dataset.component = "Button";
      if (typeof props.action === "string") element.dataset.action = props.action;
      if (typeof props.appId === "string" && props.appId) element.dataset.appId = props.appId;
      if (typeof props.anchorId === "string" && props.anchorId) {
        element.dataset.designAnchor = props.anchorId;
        element.dataset.sharedElement = "design-anchor";
      }
      break;
    case "Switch": {
      element = documentRef.createElement("button");
      element.type = "button";
      element.className = "md3-switch";
      element.dataset.permissionToggle = "true";
      element.dataset.permission = String(props.permission || "");
      element.dataset.appId = String(props.appId || "");
      element.dataset.uid = props.uid === "system" ? "system" : "local";
      element.disabled = props.disabled === true;
      element.setAttribute("role", "switch");
      element.setAttribute("aria-label", String(props.label || "Permission"));
      element.setAttribute("aria-checked", String(props.checked === true));
      const track = documentRef.createElement("span");
      track.className = "md3-switch-track";
      const thumb = documentRef.createElement("span");
      thumb.className = "md3-switch-thumb";
      track.append(thumb);
      const label = documentRef.createElement("span");
      label.className = "md3-switch-label";
      label.textContent = props.label || "";
      element.append(track, label);
      break;
    }
    case "TextField": {
      element = documentRef.createElement("label");
      element.className = raw ? "design-text-field-raw" : "md3-text-field";
      const caption = documentRef.createElement("span"); caption.textContent = props.label || "";
      const input = props.inputType === "textarea"
        ? documentRef.createElement("textarea")
        : documentRef.createElement("input");
      if (input.tagName === "INPUT") input.type = props.inputType || "text";
      input.value = props.value ?? "";
      input.dataset.seedInput = "true";
      if (props.fieldKey) input.dataset.graphField = props.fieldKey;
      element.append(caption, input);
      break;
    }
    case "VerticalSlider": {
      const min = Number(props.min ?? 0), max = Number(props.max ?? 1);
      const value = Number(props.value ?? max), step = Number(props.step ?? 0.01);
      if (![min, max, value, step].every(Number.isFinite) || max <= min || step <= 0 ||
          value < min || value > max || typeof props.fieldKey !== "string") {
        throw new KernelError("EINVAL", "VerticalSlider range is invalid");
      }
      const percent = (value - min) / (max - min) * 100;
      const label = String(props.label || "Volume");
      element = documentRef.createElement("label");
      element.className = "md3-vertical-slider-field";
      element.style.setProperty("--slider-progress", percent + "%");
      const control = documentRef.createElement("span");
      control.className = "md3-vertical-slider-control";
      control.setAttribute("aria-hidden", "true");
      const track = documentRef.createElement("span");
      track.className = "md3-vertical-slider-track";
      const fill = documentRef.createElement("span");
      fill.className = "md3-vertical-slider-fill";
      const thumb = documentRef.createElement("span");
      thumb.className = "md3-vertical-slider-thumb";
      track.append(fill, thumb);
      control.append(track);
      const input = documentRef.createElement("input");
      input.type = "range"; input.className = "md3-vertical-slider";
      input.min = String(min); input.max = String(max); input.step = String(step);
      input.value = String(value); input.disabled = props.disabled === true;
      input.dataset.graphField = props.fieldKey;
      input.setAttribute("aria-label", label);
      input.setAttribute("aria-valuetext", Math.round(percent) + "%");
      input.style.writingMode = "vertical-lr";
      input.style.direction = "rtl";
      input.addEventListener("input", () => {
        const next = (Number(input.value) - min) / (max - min) * 100;
        element.style.setProperty("--slider-progress", next + "%");
        input.setAttribute("aria-valuetext", Math.round(next) + "%");
      });
      control.append(input);
      if (props.showLabel !== false) {
        const caption = documentRef.createElement("span");
        caption.className = "md3-vertical-slider-label";
        caption.textContent = label;
        element.append(control, caption);
      } else {
        element.append(control);
      }
      break;
    }
    case "Select": {
      element = documentRef.createElement("label");
      element.className = "md3-select-field";
      const caption = documentRef.createElement("span");
      caption.textContent = props.label || "";
      const select = documentRef.createElement("select");
      select.className = "md3-select";
      if (props.fieldKey) select.dataset.graphField = props.fieldKey;
      if (typeof props.anchorId === "string" && props.anchorId) {
        select.dataset.designAnchor = props.anchorId;
        select.dataset.sharedElement = "design-anchor";
      }
      select.disabled = props.disabled === true;
      for (const item of props.options || []) {
        const option = documentRef.createElement("option");
        option.value = String(item.value ?? "");
        option.textContent = String(item.label ?? item.value ?? "");
        option.selected = option.value === String(props.value ?? "");
        select.append(option);
      }
      element.append(caption, select);
      break;
    }
    case "SegmentedControl": {
      element = documentRef.createElement("fieldset");
      element.className = "md3-segmented-field";
      const caption = documentRef.createElement("legend");
      caption.textContent = props.label || "";
      const group = documentRef.createElement("div");
      group.className = "md3-segmented-control";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", String(props.label || "Select mode"));
      if (props.fieldKey) group.dataset.segmentField = props.fieldKey;
      for (const item of props.options || []) {
        const value = String(item.value ?? "");
        const button = documentRef.createElement("button");
        button.type = "button";
        button.className = "md3-segment";
        button.textContent = String(item.label ?? value);
        button.disabled = props.disabled === true;
        button.dataset.segmentValue = value;
        button.setAttribute("aria-pressed", String(value === String(props.value ?? "")));
        if (value === String(props.value ?? "")) button.classList.add("is-selected");
        group.append(button);
      }
      element.append(caption, group);
      break;
    }
    case "NSwitch": {
      const options = Array.isArray(props.options) ? props.options : [];
      if (options.length < 2 || options.length > 12) {
        throw new KernelError("EINVAL", "NSwitch requires 2–12 options");
      }
      const value = String(props.value ?? "");
      const selectedIndex = options.findIndex(item => String(item.value ?? "") === value);
      if (selectedIndex < 0) throw new KernelError("EINVAL", "NSwitch selected value is not present in its options");
      element = documentRef.createElement("fieldset");
      element.className = "md3-nswitch-field";
      const caption = documentRef.createElement("legend");
      caption.textContent = String(props.label || "Select value");
      const group = documentRef.createElement("div");
      group.className = "md3-nswitch";
      group.dataset.nswitchField = String(props.fieldKey || "");
      group.dataset.appId = String(props.appId || "");
      group.dataset.nswitchCount = String(options.length);
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-label", String(props.label || "Select value"));
      group.style.setProperty("--md3-nswitch-count", String(options.length));
      group.style.setProperty("--md3-nswitch-index", String(selectedIndex));
      for (const item of options) {
        const optionValue = String(item.value ?? "");
        if (!optionValue || optionValue.length > 64) throw new KernelError("EINVAL", "NSwitch option value is invalid");
        const button = documentRef.createElement("button");
        button.type = "button";
        button.className = "md3-nswitch-option";
        button.textContent = String(item.label ?? optionValue);
        button.dataset.nswitchOption = "true";
        button.dataset.nswitchField = String(props.fieldKey || "");
        button.dataset.appId = String(props.appId || "");
        button.dataset.nswitchValue = optionValue;
        const selected = optionValue === value;
        button.disabled = props.disabled === true || item.disabled === true;
        button.tabIndex = selected && !button.disabled ? 0 : -1;
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", String(selected));
        if (selected) button.classList.add("is-selected");
        group.append(button);
      }
      element.append(caption, group);
      break;
    }
    case "EditorField": {
      const nested = props.variant === "nested";
      const parts = createEditorFieldElement(documentRef, {
        label: String(props.label || (nested ? "Вложенный граф" : "Рабочая область графа")),
        fieldClassName: nested ? "graph-node-inner-field" : "graph-editor-field",
        viewportClassName: nested ? "graph-node-inner-canvas" : "",
        sceneClassName: nested ? "graph-node-inner-surface" : ""
      });
      element = parts.element;
      element.dataset.editorFieldMinZoom = String(props.minZoom ?? 0.1);
      element.dataset.editorFieldMaxZoom = String(props.maxZoom ?? 4);
      element.dataset.editorFieldInitialZoom = String(props.initialZoom ?? 1);
      element.dataset.editorFieldGridSize = String(props.gridSize ?? (nested ? 18 : 22));
      childHost = parts.nodeLayer;
      break;
    }
    case "Popup": {
      element = documentRef.createElement("div");
      element.className = "md3-popup-root";
      element.dataset.designPopupRoot = "true";
      element.dataset.popupModal = String(props.modal !== false);
      element.dataset.popupPlacement = ["center", "top", "bottom"].includes(props.placement)
        ? props.placement : "center";
      element.setAttribute("role", "presentation");
      childHost = element;
      break;
    }
    case "AnchoredDialog": {
      element = documentRef.createElement("div");
      element.className = "md3-anchored-dialog-backdrop";
      element.dataset.designAnchoredDialog = "true";
      element.dataset.designAnchorId = String(props.anchorId || "");
      element.dataset.dismissOnOutside = String(props.dismissOnOutside !== false);
      element.dataset.placement = ["auto", "above", "below"].includes(props.placement) ? props.placement : "auto";
      element.setAttribute("role", "presentation");
      const surface = documentRef.createElement("section");
      surface.className = "md3-anchored-dialog-surface";
      surface.dataset.sharedElement = "anchored-dialog";
      surface.setAttribute("role", "alertdialog");
      surface.setAttribute("aria-modal", "true");
      surface.setAttribute("aria-label", String(props.title || "Confirm action"));
      const heading = documentRef.createElement("h2");
      heading.className = "md3-anchored-dialog-title";
      heading.textContent = props.title || "";
      surface.append(heading);
      if (props.body) {
        const body = documentRef.createElement("p");
        body.className = "md3-anchored-dialog-body";
        body.textContent = props.body;
        surface.append(body);
      }
      element.append(surface);
      childHost = surface;
      break;
    }
    case "Dialog": {
      element = documentRef.createElement("div");
      element.className = "md3-dialog-backdrop";
      element.dataset.designDialog = "true";
      element.dataset.dismissOnOutside = String(props.dismissOnOutside === true);
      element.dataset.dismissOnEscape = String(props.dismissOnEscape !== false);
      element.setAttribute("role", "presentation");
      const surface = documentRef.createElement("section");
      surface.className = "md3-dialog-surface";
      surface.setAttribute("role", props.alert === true ? "alertdialog" : "dialog");
      surface.setAttribute("aria-modal", "true");
      surface.setAttribute("aria-label", String(props.title || "Dialog"));
      const heading = documentRef.createElement("h2");
      heading.className = "md3-dialog-title";
      heading.textContent = props.title || "";
      surface.append(heading);
      if (props.body) {
        const body = documentRef.createElement("p");
        body.className = "md3-dialog-body";
        body.textContent = props.body;
        surface.append(body);
      }
      element.append(surface);
      childHost = surface;
      break;
    }
    default:
      throw new KernelError("EINVAL", "Unsupported semantic component: " + node.component);
  }
  element.dataset.designComponent = node.component;
  element.dataset.renderNodePath = nodePath;
  if (props.animationValues) applyAnimationValues(element, props.animationValues, props.animationId);
  // Color tokens are applied once through the root CSS theme, not repeated on every DOM node.
  const destination = childHost || element;
  for (let index = 0; index < children.length; index++) {
    destination.appendChild(renderNode(children[index], documentRef, raw, nodePath + "." + index));
  }
  return element;
}

function applyTheme(target, theme) {
  for (const [name, value] of Object.entries(theme || {})) {
    if (name.startsWith("--md-sys-")) target.style.setProperty(name, value);
  }
}

/**
 * Allow the browser to skip painting/layout work for distant items in very
 * large semantic lists without removing them from the DOM or accessibility
 * tree. We measure each item's current block size first and pin that intrinsic
 * placeholder, so the scroll geometry is unchanged while the item is skipped.
 */
export function applyViewportRenderOptimization(mount, documentRef = mount?.ownerDocument) {
  const view = documentRef?.defaultView;
  const css = view?.CSS || globalThis.CSS;
  if (typeof css?.supports !== "function" ||
      !css.supports("content-visibility", "auto") ||
      !css.supports("contain-intrinsic-size", "auto 1px")) return 0;
  const parents = [
    ...(mount?.matches?.(".design-column,.design-row") ? [mount] : []),
    ...Array.from(mount?.querySelectorAll?.(".design-column,.design-row") || [])
  ];
  let optimized = 0;
  for (const parent of parents) {
    const children = Array.from(parent.children || []);
    if (children.length < 24) continue;
    for (const child of children) {
      if (!child?.style || child.dataset?.designViewportOptimized === "true" ||
          child.querySelector?.('[data-system-ui-component="EditorField"], [data-design-anchored-dialog], canvas, video')) {
        continue;
      }
      const rect = child.getBoundingClientRect?.();
      if (!rect || !Number.isFinite(rect.height) || rect.height <= 0) continue;
      const height = Math.max(1, Math.ceil(rect.height));
      child.style.contentVisibility = "auto";
      if (typeof child.style.setProperty === "function") {
        child.style.setProperty("contain-intrinsic-size", `auto ${height}px`);
      } else {
        child.style.containIntrinsicSize = `auto ${height}px`;
      }
      if (child.dataset) child.dataset.designViewportOptimized = "true";
      optimized++;
    }
  }
  return optimized;
}
function normalizeTarget(target, documentRef) {
  if (typeof target === "string") {
    const element = documentRef.querySelector(target);
    if (!element) throw new KernelError("ENOENT", "Design render target not found");
    return element;
  }
  if (!target || typeof target.replaceChildren !== "function") throw new TypeError("Render target must be an Element");
  return target;
}

/**
 * Client of the ui.design router path. All mutator/splitter implementations are
 * owned by the com.system.design priv-app service and registered through Dynarouter.
 */
export class UiDesignPipeline {
  #router;
  #session;
  #document;
  #authorize;
  #authorizeFullscreen;
  #editorFields = new Map();
  #lastTree = null;
  #lastTarget = null;
  #themeHandler = "com.system.md3";
  #effects = { "effects.grayscale": false };
  #seed = "#6750a4";
  #unsubscribeGraph = null;
  #renderSequence = 0;
  #renderSequences = new WeakMap();
  #lastOptimization = null;
  #surfaces = new Map();
  #animationRefreshes = new Map();
  #popups = new Map();
  #popupHandles = new WeakMap();
  #popupByHost = new WeakMap();
  #popupSequence = 0;
  #documentClickListener;
  #documentChangeListener;
  #documentKeyDownListener;
  #backStateListener = null;

  constructor({ router, session, documentRef = globalThis.document, authorize = null, authorizeFullscreen = null }) {
    if (!router || typeof router.process !== "function" || !session) {
      throw new TypeError("UiDesignPipeline requires Router API and a client session");
    }
    this.#router = router;
    this.#session = session;
    this.#document = documentRef;
    this.#authorize = typeof authorize === "function" ? authorize : null;
    this.#authorizeFullscreen = typeof authorizeFullscreen === "function" ? authorizeFullscreen : null;
    this.#documentClickListener = event => this.#forwardDesignClick(event);
    this.#documentChangeListener = event => this.#forwardDesignChange(event);
    this.#documentKeyDownListener = event => this.#forwardDesignKeyDown(event);
    this.#document?.addEventListener?.("click", this.#documentClickListener, true);
    this.#document?.addEventListener?.("change", this.#documentChangeListener, true);
    this.#document?.addEventListener?.("input", this.#documentChangeListener, true);
    this.#document?.addEventListener?.("keydown", this.#documentKeyDownListener, true);
    this.#unsubscribeGraph = this.#router.subscribeVisualGraph?.(() => {
      Promise.resolve().then(() => this.#rerenderSurfaces())
        .catch(error => console.error("UI design graph refresh failed", error));
    }) || null;
  }

  setBackStateChangeListener(listener = null) {
    if (listener !== null && typeof listener !== "function") {
      throw new TypeError("Back state listener must be a function");
    }
    this.#backStateListener = listener;
    return true;
  }

  #notifyBackStateChange() {
    try { this.#backStateListener?.(); }
    catch (error) { console.warn("System Back availability update failed", error); }
  }

  async refreshAnimationFrames(processIds = []) {
    const selected = new Set((Array.isArray(processIds) ? processIds : [processIds])
      .filter(value => typeof value === "string" && value.length > 0));
    const jobs = [];
    for (const processId of selected) {
      if (this.#animationRefreshes.has(processId)) continue;
      const surfaces = [...this.#surfaces.values()].filter(item => item.session?.processId === processId);
      if (!surfaces.length) continue;
      const refresh = Promise.all(surfaces.map(surface =>
        this.render(surface.tree, surface.target, surface.session).catch(error => {
          if (error?.code !== "ESTALE") console.warn("Animation frame render failed", error);
          return null;
        })
      )).finally(() => {
        if (this.#animationRefreshes.get(processId) === refresh) this.#animationRefreshes.delete(processId);
      });
      this.#animationRefreshes.set(processId, refresh);
      jobs.push(refresh);
    }
    await Promise.all(jobs);
    return jobs.length;
  }

  async #rerenderSurfaces() {
    const surfaces = [...this.#surfaces.values()];
    await Promise.all(surfaces.map(surface =>
      this.render(surface.tree, surface.target, surface.session).catch(error => {
        // A window can be terminated by Kernel before every asynchronous UI
        // callback settles. Retire that exact stale surface instead of retrying
        // its invalid session on every subsequent VisualGraph notification.
        if (error?.code === "ESTALE") {
          const current = this.#surfaces.get(surface.target);
          if (current?.session === surface.session) {
            this.#surfaces.delete(surface.target);
          }
          if (this.#lastTarget === surface.target) {
            this.#lastTarget = null;
            this.#lastTree = null;
          }
          return null;
        }
        console.error("UI design surface refresh failed", error);
        return null;
      })
    ));
  }

  #surfaceForElement(element) {
    let selected = null;
    let selectedDistance = Infinity;
    for (const [mount] of this.#surfaces) {
      let distance = 0;
      let cursor = element;
      while (cursor && cursor !== mount) {
        cursor = cursor.parentElement;
        distance++;
      }
      if (cursor === mount && distance < selectedDistance) {
        selected = mount;
        selectedDistance = distance;
      }
    }
    return selected;
  }

  #dispatchDesignEvent(ownerTarget, type, detail) {
    if (!ownerTarget?.dispatchEvent) return false;
    const EventCtor = this.#document?.defaultView?.CustomEvent || globalThis.CustomEvent;
    if (typeof EventCtor !== "function") return false;
    return ownerTarget.dispatchEvent(new EventCtor(type, {
      bubbles: false,
      cancelable: false,
      detail
    }));
  }

  #ownerForElement(element) {
    const surface = this.#surfaceForElement(element);
    if (!surface) return null;
    const popup = this.#popupByHost.get(surface);
    return {
      surface,
      target: popup?.ownerTarget || surface,
      session: this.#surfaces.get(surface)?.session || popup?.session || null
    };
  }

  #forwardDesignClick(event) {
    const target = event.target;
    const nswitch = target?.closest?.("[data-nswitch-option='true']");
    const button = nswitch || target?.closest?.("button[data-component='Button'][data-action]");
    if (!button) return;
    const owner = this.#ownerForElement(button);
    if (!owner?.target) return;
    if (nswitch) {
      this.#dispatchDesignEvent(owner.target, "baklava:design-nswitch", {
        fieldKey: nswitch.dataset.nswitchField || "",
        appId: nswitch.dataset.appId || "",
        value: nswitch.dataset.nswitchValue || "",
        originalEvent: event
      });
      return;
    }
    this.#dispatchDesignEvent(owner.target, "baklava:design-action", {
      action: button.dataset.action || "",
      appId: button.dataset.appId || "",
      originalEvent: event
    });
    const menu = button.closest?.("[data-design-menu='true']");
    if (menu) {
      const popup = this.#popupByHost.get(owner.surface);
      if (popup) this.closePopup(popup.handle, owner.session);
    }
  }

  #forwardDesignKeyDown(event) {
    const option = event.target?.closest?.("[data-nswitch-option='true']");
    if (!option) return;
    const key = event.key;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return;
    const group = option.parentElement;
    const options = [...(group?.querySelectorAll?.("[data-nswitch-option='true']") || [])]
      .filter(item => !item.disabled);
    if (!options.length) return;
    const index = options.indexOf(option);
    if (index < 0) return;
    let next = index;
    if (key === "ArrowRight" || key === "ArrowDown") next = (index + 1) % options.length;
    else if (key === "ArrowLeft" || key === "ArrowUp") next = (index - 1 + options.length) % options.length;
    else if (key === "Home") next = 0;
    else if (key === "End") next = options.length - 1;
    event.preventDefault?.();
    const selected = options[next];
    selected?.focus?.();
    const owner = this.#ownerForElement(selected);
    if (!owner?.target) return;
    this.#dispatchDesignEvent(owner.target, "baklava:design-nswitch", {
      fieldKey: selected.dataset.nswitchField || "",
      appId: selected.dataset.appId || "",
      value: selected.dataset.nswitchValue || "",
      originalEvent: event
    });
  }

  #forwardDesignChange(event) {
    const control = event.target;
    if (!control?.matches?.("[data-graph-field]")) return;
    const owner = this.#ownerForElement(control);
    if (!owner?.target) return;
    this.#dispatchDesignEvent(owner.target, "baklava:design-change", {
      fieldKey: control.dataset.graphField || "",
      value: control.value,
      originalEvent: event
    });
  }

  #popupTree(tree, options = {}) {
    if (!tree || tree.kind !== "component") {
      throw new TypeError("Design popup content must be a semantic component tree");
    }
    if (tree.component === "Popup") return tree;
    return {
      kind: "component",
      component: "Popup",
      props: {
        modal: options.modal !== false,
        placement: options.placement || "center"
      },
      children: [tree]
    };
  }

  async openPopup(tree, target, session = this.#session, options = {}) {
    if (!session) throw new TypeError("Design popup requires an owning application session");
    const parentId = target && typeof target === "object" ? this.#popupHandles.get(target) : null;
    const parent = parentId ? this.#popups.get(parentId) : null;
    if (options.fullscreen === true && parent) {
      throw new KernelError("EINVAL", "Fullscreen dialogs cannot be nested inside another popup");
    }
    if (parentId && (!parent || parent.closed)) {
      throw new KernelError("ESTALE", "Parent Design popup is no longer active");
    }
    if (parent && parent.session !== session) {
      throw new KernelError("EACCES", "Nested Design popup must use its parent popup's session");
    }
    const ownerTarget = parent ? parent.ownerTarget : normalizeTarget(target, this.#document);
    const fullscreen = options.fullscreen === true;
    if (fullscreen) {
      let allowed = false;
      try { allowed = this.#authorizeFullscreen?.(session, options) === true; } catch {}
      if (!allowed) throw new KernelError("EACCES",
        "Fullscreen dialogs require the ui.dialog.fullscreen system permission");
    }
    // A trusted system portal can render in a different visible Activity while
    // retaining ownerTarget as its event endpoint. Application RPC cannot pass
    // DOM nodes here because its public designOptions schema excludes portalTarget.
    const portalTarget = !parent && !fullscreen ? options.portalTarget || null : null;
    if (portalTarget && (
        typeof portalTarget.appendChild !== "function" ||
        portalTarget.ownerDocument !== this.#document ||
        portalTarget === this.#document?.body ||
        portalTarget === this.#document?.documentElement
    )) {
      throw new KernelError("EINVAL", "Popup portal target must be an element in the current document");
    }
    const portalParent = parent
      ? parent.host
      : (fullscreen ? this.#document?.body : (portalTarget || ownerTarget));
    if (typeof portalParent?.appendChild !== "function") {
      throw new TypeError("Design popup requires a DOM portal target");
    }
    const modal = options.modal ?? (tree?.component === "Popup" ? tree.props?.modal !== false : true);
    const host = this.#document.createElement("div");
    const id = "design-popup-" + (++this.#popupSequence).toString(36);
    host.className = "md3-popup-host";
    host.dataset.designPopupHost = "true";
    host.dataset.popupId = id;
    host.dataset.parentPopupId = parent?.id || "";
    host.dataset.popupModal = String(modal !== false);
    if (fullscreen) host.dataset.popupFullscreen = "true";
    if (portalTarget) host.dataset.popupWindow = "true";
    if (options.permissionPrompt === true) host.dataset.popupPermission = "true";
    portalParent.appendChild(host);

    const anchorId = typeof options.anchorId === "string" && options.anchorId.length <= 160
      ? options.anchorId : "";
    if (options.anchorId !== undefined && (!anchorId || !/^[a-zA-Z0-9._:-]+$/.test(anchorId))) {
      host.remove();
      throw new KernelError("EINVAL", "Popup anchorId is invalid");
    }
    const state = {
      id,
      host,
      session,
      anchorId,
      disposeAnchorPosition: null,
      disposeOutsideDismiss: null,
      ownerTarget,
      parentId: parent?.id || null,
      dismissOnEscape: options.dismissOnEscape !== false,
      dismissOnOutside: options.dismissOnOutside === true,
      previousFocus: this.#document?.activeElement || null,
      closeReason: "closed",
      closed: false,
      handle: null
    };
    const handle = Object.freeze({
      id,
      update: nextTree => this.updatePopup(handle, nextTree, session),
      close: () => this.closePopup(handle, session)
    });
    state.handle = handle;
    this.#popups.set(id, state);
    this.#popupHandles.set(handle, id);
    this.#notifyBackStateChange();
    this.#popupByHost.set(host, state);

    const dismiss = (reason, originalEvent) => {
      if (state.closed) return;
      state.closeReason = reason;
      state.closeEvent = originalEvent || null;
      this.closePopup(handle, session);
    };
    host.addEventListener?.("keydown", event => {
      if (event.key === "Escape" && state.dismissOnEscape) {
        event.preventDefault?.();
        dismiss("escape", event);
      } else if (event.key === "Tab") {
        const focusable = [...(host.querySelectorAll?.(
          "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])"
        ) || [])].filter(item => item.getClientRects?.().length !== 0);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && this.#document.activeElement === first) {
          event.preventDefault?.(); last.focus?.();
        } else if (!event.shiftKey && this.#document.activeElement === last) {
          event.preventDefault?.(); first.focus?.();
        }
      }
    });
    host.addEventListener?.("click", event => {
      if (!state.dismissOnOutside) return;
      const backdrop = event.target?.closest?.(".md3-dialog-backdrop");
      const popupRoot = event.target?.closest?.(".md3-popup-root");
      const outsideDialog = backdrop &&
        !event.target?.closest?.(".md3-dialog-surface");
      if (event.target === host || event.target === popupRoot || outsideDialog) {
        dismiss("outside", event);
      }
    });
    if (state.dismissOnOutside) {
      const outsidePointer = event => {
        if (state.closed || host.contains?.(event.target)) return;
        dismiss("outside", event);
      };
      this.#document?.addEventListener?.("pointerdown", outsidePointer, true);
      state.disposeOutsideDismiss = () =>
        this.#document?.removeEventListener?.("pointerdown", outsidePointer, true);
    }

    try {
      await this.render(this.#popupTree(tree, options), host, session);
      if (state.closed) throw new KernelError("ESTALE", "Design popup was closed while rendering");
      const menu = host.querySelector?.("[data-design-menu='true']");
      if (menu && anchorId) {
        const view = this.#document?.defaultView;
        const reposition = () => {
          if (state.closed) return;
          const anchor = this.#findAnchor(ownerTarget, anchorId);
          if (!anchor || ("isConnected" in anchor && !anchor.isConnected)) {
            this.closePopup(handle, session);
            return;
          }
          const anchorRect = anchor.getBoundingClientRect?.();
          const menuRect = menu.getBoundingClientRect?.();
          if (!anchorRect || !menuRect) return;
          const viewportWidth = view?.innerWidth || this.#document.documentElement?.clientWidth || 1024;
          const viewportHeight = view?.innerHeight || this.#document.documentElement?.clientHeight || 768;
          const margin = 8;
          let left = Math.max(margin, Math.min(anchorRect.left, viewportWidth - menuRect.width - margin));
          let top = anchorRect.bottom + 6;
          if (top + menuRect.height > viewportHeight - margin) {
            top = Math.max(margin, anchorRect.top - menuRect.height - 6);
          }
          menu.style.position = "fixed";
          menu.style.left = Math.round(left) + "px";
          menu.style.top = Math.round(top) + "px";
          menu.style.maxHeight = Math.max(120, viewportHeight - top - margin) + "px";
        };
        const anchor = this.#findAnchor(ownerTarget, anchorId);
        if (!anchor) throw new KernelError("ENOENT", "Anchored Menu target is no longer available");
        host.dataset.popupAnchored = "true";
        host.style.background = "transparent";
        host.style.display = "block";
        host.style.padding = "0";
        host.style.pointerEvents = "none";
        reposition();
        if (state.closed) throw new KernelError("ESTALE", "Menu anchor was removed while opening");
        view?.addEventListener?.("resize", reposition);
        view?.addEventListener?.("scroll", reposition, true);
        const MutationObserverCtor = view?.MutationObserver;
        const mutationObserver = MutationObserverCtor ? new MutationObserverCtor(reposition) : null;
        mutationObserver?.observe(ownerTarget, { childList: true, subtree: true });
        const ResizeObserverCtor = view?.ResizeObserver;
        const resizeObserver = ResizeObserverCtor ? new ResizeObserverCtor(reposition) : null;
        resizeObserver?.observe(anchor);
        resizeObserver?.observe(menu);
        state.disposeAnchorPosition = () => {
          view?.removeEventListener?.("resize", reposition);
          view?.removeEventListener?.("scroll", reposition, true);
          mutationObserver?.disconnect();
          resizeObserver?.disconnect();
        };
      }
      queueMicrotask(() => (menu?.querySelector?.("[role=menuitem]:not(:disabled)") || host.querySelector?.(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])"
      ))?.focus?.());
      return handle;
    } catch (error) {
      this.closePopup(handle, session);
      throw error;
    }
  }

  async openDialog(dialogTree, target, session = this.#session, options = {}) {
    if (dialogTree?.kind !== "component" || dialogTree.component !== "Dialog") {
      throw new TypeError("openDialog requires a semantic Dialog component");
    }
    return this.openPopup(dialogTree, target, session, {
      ...options,
      modal: true,
      dismissOnEscape: options.dismissOnEscape ?? (dialogTree.props?.dismissOnEscape !== false),
      dismissOnOutside: options.dismissOnOutside ?? (dialogTree.props?.dismissOnOutside !== false)
    });
  }

  async updatePopup(handle, tree, session = this.#session) {
    const id = typeof handle === "string" ? handle : this.#popupHandles.get(handle);
    const state = id ? this.#popups.get(id) : null;
    if (!state || state.closed) throw new KernelError("ESTALE", "Design popup is no longer active");
    if (state.session !== session) throw new KernelError("EACCES", "Design popup belongs to another application session");
    await this.render(this.#popupTree(tree), state.host, session);
    return true;
  }

  canGoBack(session = this.#session) {
    if (!session) return false;
    return [...this.#popups.values()].some(popup => popup.session === session && !popup.closed);
  }

  back(session = this.#session) {
    if (!session) return false;
    const popup = [...this.#popups.values()].reverse().find(item =>
      item.session === session && !item.closed
    );
    if (!popup) return false;
    return this.closePopup(popup.handle, session);
  }

  closePopup(handle, session = this.#session) {
    const id = typeof handle === "string" ? handle : this.#popupHandles.get(handle);
    const state = id ? this.#popups.get(id) : null;
    if (!state || state.closed) return false;
    if (state.session !== session) throw new KernelError("EACCES", "Design popup belongs to another application session");
    // Nested popups must close before their parent host disappears.
    for (const child of [...this.#popups.values()]) {
      if (child.parentId === state.id) this.closePopup(child.handle, session);
    }
    state.closed = true;
    this.#dispatchDesignEvent(state.ownerTarget, "baklava:design-dismiss", {
      popupId: state.id, reason: state.closeReason || "closed", originalEvent: state.closeEvent || null
    });
    try { state.disposeAnchorPosition?.(); } catch {}
    try { state.disposeOutsideDismiss?.(); } catch {}
    this.#disposeEditorFields(state.host, session);
    this.#popups.delete(state.id);
    this.#surfaces.delete(state.host);
    this.#notifyBackStateChange();
    this.#renderSequences.set(state.host, ++this.#renderSequence);
    state.host.remove?.();
    queueMicrotask(() => {
      if (state.previousFocus?.isConnected !== false) state.previousFocus?.focus?.();
    });
    return true;
  }

  #captureScrollState(mount) {
    if (!mount || typeof mount.querySelectorAll !== "function") return [];
    const view = this.#document?.defaultView;
    if (typeof view?.getComputedStyle !== "function") return [];
    const elements = [mount, ...mount.querySelectorAll("*")];
    const state = [];
    for (const element of elements) {
      let style;
      try { style = view.getComputedStyle(element); } catch { continue; }
      if (!/(?:auto|scroll)/.test(String(style.overflowY) + " " + String(style.overflowX))) continue;
      // EditorField owns an independent camera; its viewport is restored by the
      // component itself, never by the generic screen-level scroll preservation.
      if (element.dataset?.systemUiComponent === "EditorField" ||
          /(?:^|\s)(?:graph-editor-field|graph-node-inner-canvas)(?:\s|$)/.test(String(element.className || ""))) continue;
      if (!(element.scrollTop || element.scrollLeft)) continue;
      const path = [];
      for (let cursor = element; cursor && cursor !== mount; cursor = cursor.parentElement) {
        const parent = cursor.parentElement;
        if (!parent) { path.length = 0; break; }
        path.unshift(Array.prototype.indexOf.call(parent.children, cursor));
      }
      if (!path.length && element !== mount) continue;
      state.push(Object.freeze({
        path: Object.freeze(path),
        tagName: element.tagName,
        className: String(element.className || ""),
        scrollTop: element.scrollTop || 0,
        scrollLeft: element.scrollLeft || 0
      }));
    }
    return state;
  }

  #restoreScrollState(mount, snapshots) {
    for (const snapshot of snapshots || []) {
      let element = mount;
      for (const index of snapshot.path) {
        element = element?.children?.[index] || null;
        if (!element) break;
      }
      if (!element || element.tagName !== snapshot.tagName ||
          String(element.className || "") !== snapshot.className) continue;
      element.scrollTop = snapshot.scrollTop;
      element.scrollLeft = snapshot.scrollLeft;
    }
  }

  #findAnchor(root, anchorId) {
    if (!root || !anchorId || typeof root.querySelectorAll !== "function") return null;
    return [...root.querySelectorAll("[data-design-anchor]")]
      .find(element => element.dataset?.designAnchor === anchorId) || null;
  }

  #positionAnchoredDialog(overlay, anchor, mount) {
    const panel = overlay?.querySelector?.("[data-shared-element]");
    if (!panel || !anchor?.getBoundingClientRect || !mount?.getBoundingClientRect) return;
    const anchorRect = anchor.getBoundingClientRect();
    const mountRect = mount.getBoundingClientRect();
    const width = Math.max(220, Math.min(440, mount.clientWidth - 24));
    panel.style.position = "absolute";
    panel.style.width = width + "px";
    const panelHeight = panel.getBoundingClientRect?.().height || 220;
    const mountHeight = mount.clientHeight || mountRect.height;
    const scrollTop = mount.scrollTop || 0;
    const scrollLeft = mount.scrollLeft || 0;
    let top = anchorRect.bottom - mountRect.top + scrollTop + 10;
    if (overlay.dataset.placement === "above" ||
        (overlay.dataset.placement !== "below" && top + panelHeight > mountHeight - 12)) {
      top = anchorRect.top - mountRect.top + scrollTop - panelHeight - 10;
    }
    top = Math.max(12 + scrollTop, Math.min(top, Math.max(12 + scrollTop, mountHeight + scrollTop - panelHeight - 12)));
    let left = anchorRect.left - mountRect.left + scrollLeft;
    left = Math.max(12 + scrollLeft, Math.min(left, Math.max(12 + scrollLeft, mount.clientWidth + scrollLeft - width - 12)));
    panel.style.left = left + "px";
    panel.style.top = top + "px";
  }

  #assertEditorFieldAccess(session) {
    let allowed = session === this.#session;
    if (this.#authorize) {
      try { allowed = this.#authorize(session) === true; }
      catch { allowed = false; }
    }
    if (!session || !allowed) {
      throw new KernelError("EACCES", "EditorField requires the caller's ui.design capability");
    }
  }

  #registerEditorField(parts, cameraOptions, session) {
    const existing = this.#editorFields.get(parts.element);
    if (existing) {
      if (existing.session !== session) {
        throw new KernelError("EACCES", "EditorField belongs to another application session");
      }
      return existing.handle;
    }
    const camera = new EditorFieldCamera(parts.element, {
      minZoom: 0.1,
      maxZoom: 4,
      initialZoom: 1,
      gridSize: 22,
      ...cameraOptions
    });
    const handle = Object.freeze({
      ...parts,
      camera,
      destroy: () => this.releaseEditorField(parts.element, session)
    });
    this.#editorFields.set(parts.element, { handle, session });
    return handle;
  }

  createEditorField(options = {}, session = this.#session) {
    this.#assertEditorFieldAccess(session);
    if (!this.#document?.createElement || !this.#document?.createElementNS) {
      throw new KernelError("ENOSYS", "EditorField requires a host document");
    }
    const parts = createEditorFieldElement(this.#document, options);
    return this.#registerEditorField(parts, options.camera || options, session);
  }

  attachEditorField(field, options = {}, session = this.#session) {
    this.#assertEditorFieldAccess(session);
    const parts = getEditorFieldParts(field);
    return this.#registerEditorField(parts, options.camera || options, session);
  }

  releaseEditorField(fieldOrHandle, session = this.#session) {
    const field = fieldOrHandle?.element || fieldOrHandle;
    const record = this.#editorFields.get(field);
    if (!record) return false;
    if (record.session !== session) {
      throw new KernelError("EACCES", "EditorField belongs to another application session");
    }
    record.handle.camera.destroy();
    this.#editorFields.delete(field);
    return true;
  }

  #disposeEditorFields(target, session = null) {
    for (const [field, record] of this.#editorFields) {
      if (session && record.session !== session) continue;
      if (target && field !== target && !target.contains?.(field)) continue;
      record.handle.camera.destroy();
      this.#editorFields.delete(field);
    }
  }

  #recordViewportOptimization(mount) {
    const viewportCullingNodes = applyViewportRenderOptimization(mount, this.#document);
    this.#lastOptimization = {
      ...(this.#lastOptimization || {}),
      viewportCullingNodes
    };
  }

  #activateEditorFields(root, session) {
    const fields = [
      ...(root?.dataset?.systemUiComponent === "EditorField" ? [root] : []),
      ...Array.from(root?.querySelectorAll?.("*") || []).filter(field =>
        field.dataset?.systemUiComponent === "EditorField")
    ];
    for (const field of fields) {
      const gridSize = Number(field.dataset?.editorFieldGridSize);
      const minZoom = Number(field.dataset?.editorFieldMinZoom);
      const maxZoom = Number(field.dataset?.editorFieldMaxZoom);
      const initialZoom = Number(field.dataset?.editorFieldInitialZoom);
      this.attachEditorField(field, {
        gridSize: Number.isFinite(gridSize) && gridSize > 0 ? gridSize : 22,
        minZoom: Number.isFinite(minZoom) && minZoom > 0 ? minZoom : 0.1,
        maxZoom: Number.isFinite(maxZoom) && maxZoom > 0 ? maxZoom : 4,
        initialZoom: Number.isFinite(initialZoom) && initialZoom > 0 ? initialZoom : 1
      }, session);
    }
  }

  async render(tree, target, session = this.#session) {
    const renderSequence = ++this.#renderSequence;
    const mount = normalizeTarget(target, this.#document);
    const attachedPopupHosts = () => [...this.#popups.values()]
      .filter(popup => !popup.closed && popup.host?.parentElement === mount)
      .map(popup => popup.host);
    const attachedDialogActivities = () => [...(mount.querySelectorAll?.("[data-baklava-dialog-id]") || [])]
      .filter(dialog => dialog.parentElement === mount);
    const preserveOverlays = () => [...attachedPopupHosts(), ...attachedDialogActivities()];
    this.#renderSequences.set(mount, renderSequence);
    // Keep the desired surface even when the current graph is broken. A later
    // Apply may repair the route and should restore this surface automatically.
    this.#surfaces.set(mount, { tree, target: mount, session });
    this.#lastTree = tree;
    this.#lastTarget = mount;
    // ui.design is one isolated route thread. A broken route is an empty
    // render result, never a fallback to stale content or a global error view.
    let graphResult;
    try {
      // Compress duplicate semantic subtrees and shared component props before
      // the request reaches the isolated Router Worker. The app-owned source
      // tree remains untouched for diffing, events, scroll and future rerenders.
      const optimized = optimizeSemanticRenderPayload(tree);
      this.#lastOptimization = optimized.stats;
      graphResult = await this.#router.process(session, "ui.design", optimized.payload);
    } catch (error) {
      if (error?.code !== "ENOTCONN") throw error;
      if (this.#renderSequences.get(mount) !== renderSequence) return null;
      this.#disposeEditorFields(mount, session);
      disposeRasterizedRenderSurfaces(mount);
      mount.replaceChildren(...preserveOverlays());
      mount.dataset.designPlugin = "";
      mount.classList.toggle("design-raw", false);
      mount.dataset.displayEffects = "";
      return null;
    }
    if (this.#renderSequences.get(mount) !== renderSequence) return null;
    if (graphResult === null || graphResult === undefined) {
      this.#disposeEditorFields(mount, session);
      disposeRasterizedRenderSurfaces(mount);
      mount.replaceChildren(...preserveOverlays());
      mount.dataset.designPlugin = "";
      mount.classList.toggle("design-raw", false);
      mount.dataset.displayEffects = "";
      return null;
    }
    const themeResult = graphResult;
    const effects = Array.isArray(graphResult.effects) ? graphResult.effects : [];
    if (!themeResult?.tree || themeResult.kind !== "DisplayFrame") {
      throw new KernelError("EIO", "ui.design did not return a post-effect DisplayFrame");
    }
    const scrollState = this.#captureScrollState(mount);
    const surface = renderNode(themeResult.tree, this.#document, themeResult.raw === true);
    const previousOverlay = mount.querySelector?.("[data-design-anchored-dialog]") || null;
    const nextOverlay = surface.querySelector?.("[data-design-anchored-dialog]") || null;
    const previousAnchorId = previousOverlay?.dataset?.designAnchorId || "";
    const nextAnchorId = nextOverlay?.dataset?.designAnchorId || "";
    let openingSnapshot = null;
    let closingSnapshot = null;
    if (nextOverlay && !previousOverlay) {
      openingSnapshot = captureSharedElement(this.#findAnchor(mount, nextAnchorId), this.#document);
    } else if (previousOverlay && !nextOverlay) {
      closingSnapshot = captureSharedElement(
        previousOverlay.querySelector?.("[data-shared-element]") || previousOverlay,
        this.#document
      );
    }

    const effectResult = applyDisplayEffects(surface, effects);
    // Attach only after Renderer, Compositor Add and the system Display Effects
    // handler have completed. The browser cannot paint an intermediate frame.
    if (previousOverlay && !nextOverlay) {
      // Keep the old surface above the newly-rendered button until the reverse
      // shared-element animation has returned to its original anchor.
      this.#disposeEditorFields(mount, session);
      disposeRasterizedRenderSurfaces(mount);
      mount.replaceChildren(surface, previousOverlay, ...preserveOverlays());
      this.#restoreScrollState(mount, scrollState);
      this.#activateEditorFields(surface, session);
      const targetAnchor = this.#findAnchor(surface, previousAnchorId);
      if (closingSnapshot && targetAnchor) {
        void transitionSharedElement(closingSnapshot, targetAnchor, {
          documentRef: this.#document, container: previousOverlay,
          containerFrom: 1, containerTo: 0, duration: 300
        }).finally(() => previousOverlay.remove());
      } else previousOverlay.remove();
    } else {
      this.#disposeEditorFields(mount, session);
      disposeRasterizedRenderSurfaces(mount);
      mount.replaceChildren(surface, ...preserveOverlays());
      this.#restoreScrollState(mount, scrollState);
      this.#activateEditorFields(surface, session);
      if (nextOverlay) {
        const anchor = this.#findAnchor(surface, nextAnchorId);
        this.#positionAnchoredDialog(nextOverlay, anchor, mount);
        if (openingSnapshot) {
          const panel = nextOverlay.querySelector?.("[data-shared-element]");
          if (panel) void transitionSharedElement(openingSnapshot, panel, {
            documentRef: this.#document, container: nextOverlay, duration: 340
          });
        }
        if (previousOverlay && previousAnchorId === nextAnchorId) {
          // Re-rendering a live confirmation updates its content without replaying
          // the opening animation or losing the anchor position.
          this.#positionAnchoredDialog(nextOverlay, anchor, mount);
        }
        queueMicrotask(() => nextOverlay.querySelector?.("button:not(:disabled)")?.focus?.());
        nextOverlay.addEventListener?.("keydown", event => {
          if (event.key === "Escape") {
            event.preventDefault?.();
            this.#document.dispatchEvent?.(new CustomEvent("baklava:design-dismiss", {
              detail: { anchorId: nextAnchorId }
            }));
          } else if (event.key === "Tab") {
            const focusable = [...(nextOverlay.querySelectorAll?.("button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])") || [])]
              .filter(item => item.getClientRects?.().length !== 0);
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && this.#document.activeElement === first) {
              event.preventDefault(); last.focus();
            } else if (!event.shiftKey && this.#document.activeElement === last) {
              event.preventDefault(); first.focus();
            }
          }
        });
        nextOverlay.addEventListener?.("click", event => {
          if (event.target !== nextOverlay || nextOverlay.dataset.dismissOnOutside !== "true") return;
          this.#document.dispatchEvent?.(new CustomEvent("baklava:design-dismiss", {
            detail: { anchorId: nextAnchorId }
          }));
        });
      }
    }
    mount.dataset.designPlugin = themeResult.plugin || this.#themeHandler;
    mount.dataset.displayEffects = effectResult.effects.join(" ");
    mount.classList.toggle("design-raw", themeResult.raw === true);
    applyTheme(mount, themeResult.theme);
    const rasterStats = await rasterizeOversizedRenderSurface(surface, themeResult.tree, { documentRef: this.#document });
    if (this.#renderSequences.get(mount) !== renderSequence) {
      disposeRasterizedRenderSurfaces(surface);
      return null;
    }
    this.#lastOptimization = { ...(this.#lastOptimization || {}), ...rasterStats };
    this.#recordViewportOptimization(mount);
    return {
      generation: graphResult.generation,
      plugin: themeResult.plugin,
      effects: effectResult.effects,
      pipeline: [...(graphResult.pipeline || []), "display.present"],
      rendered: true
    };
  }

  async #control(request, session = this.#session) {
    const result = await this.#router.process(session, "system.ui-design", request);
    if (result.themeHandler) this.#themeHandler = result.themeHandler;
    if (result.effects) this.#effects = result.effects;
    if (result.seed) this.#seed = result.seed;
    await this.#rerenderSurfaces();
    return result;
  }

  setThemeHandler(pluginId, session = this.#session) {
    if (!["com.system.md3", "com.system.bare"].includes(pluginId)) {
      throw new KernelError("EINVAL", "Unknown system design handler");
    }
    return this.#control({ action: "theme", pluginId }, session);
  }
  setMD3Enabled(enabled, session = this.#session) {
    return this.setThemeHandler(enabled ? "com.system.md3" : "com.system.bare", session);
  }
  async setEffect(effectId, enabled, session = this.#session) {
    if (effectId !== "effects.grayscale") throw new KernelError("ENOENT", "Unknown effect handler");
    return this.#control({ action: "effect", effectId, enabled: Boolean(enabled) }, session);
  }
  setSeed(seed, session = this.#session) {
    if (!/^#?[0-9a-f]{6}$/i.test(String(seed))) throw new TypeError("Seed color must be a 6-digit hex value");
    return this.#control({ action: "seed", seed }, session);
  }
  release(target, session = this.#session) {
    const mount = normalizeTarget(target, this.#document);
    const surface = this.#surfaces.get(mount);
    if (!surface) return false;
    if (surface.session !== session) {
      throw new KernelError("EACCES", "UI design surface belongs to another application session");
    }
    for (const popup of [...this.#popups.values()]) {
      if (popup.ownerTarget === mount) this.closePopup(popup.handle, session);
    }
    this.#disposeEditorFields(mount, session);
    disposeRasterizedRenderSurfaces(mount);
    this.#surfaces.delete(mount);
    mount.querySelector?.("[data-design-anchored-dialog]")?.remove?.();
    this.#renderSequences.set(mount, ++this.#renderSequence);
    if (this.#lastTarget === mount) {
      this.#lastTarget = null;
      this.#lastTree = null;
    }
    return true;
  }

  releaseSession(session) {
    if (!session) throw new TypeError("UI design release requires an application session");
    for (const popup of [...this.#popups.values()]) {
      if (popup.session === session) this.closePopup(popup.handle, session);
    }
    this.#disposeEditorFields(null, session);
    let released = 0;
    for (const [mount, surface] of this.#surfaces) {
      if (surface.session !== session) continue;
      disposeRasterizedRenderSurfaces(mount);
      this.#surfaces.delete(mount);
      this.#renderSequences.set(mount, ++this.#renderSequence);
      if (this.#lastTarget === mount) {
        this.#lastTarget = null;
        this.#lastTree = null;
      }
      released++;
    }
    return released;
  }

  dispose() {
    this.#renderSequence++;
    for (const popup of [...this.#popups.values()]) this.closePopup(popup.handle, popup.session);
    this.#disposeEditorFields(null);
    this.#document?.removeEventListener?.("click", this.#documentClickListener, true);
    this.#document?.removeEventListener?.("change", this.#documentChangeListener, true);
    this.#document?.removeEventListener?.("input", this.#documentChangeListener, true);
    this.#document?.removeEventListener?.("keydown", this.#documentKeyDownListener, true);
    this.#unsubscribeGraph?.();
    this.#unsubscribeGraph = null;
    for (const [mount] of this.#surfaces) {
      mount.querySelector?.("[data-design-anchored-dialog]")?.remove?.();
    }
    this.#renderSequences = new WeakMap();
    this.#surfaces.clear();
    this.#lastTree = null;
    this.#lastTarget = null;
  }

  status() {
    return {
      path: "ui.design",
      themeHandler: this.#themeHandler,
      effects: { ...this.#effects },
      seed: this.#seed,
      generation: this.#router.status().generation,
      renderOptimization: this.#lastOptimization ? { ...this.#lastOptimization } : null
    };
  }
}
