import { KernelError } from "./contracts.js";

function renderNode(node, documentRef, raw = false) {
  if (!node || node.kind !== "component") throw new KernelError("EINVAL", "Expected a semantic component node");
  const props = node.props || {};
  const children = node.children || [];
  let element;
  let childHost = null;
  switch (node.component) {
    case "Column":
      element = documentRef.createElement("div");
      element.className = "design-column";
      break;
    case "Row":
      element = documentRef.createElement("div");
      element.className = "design-row";
      break;
    case "Text": {
      element = documentRef.createElement("p");
      element.className = "md3-text md3-text--" + String(props.tone || "normal") +
        " md3-text--" + String(props.size || "body");
      element.textContent = props.value || "";
      break;
    }
    case "Divider":
      element = documentRef.createElement("hr");
      element.className = "md3-divider";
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
      break;
    case "Switch": {
      element = documentRef.createElement("button");
      element.type = "button";
      element.className = "md3-switch";
      element.dataset.permissionToggle = "true";
      element.dataset.permission = String(props.permission || "");
      element.dataset.appId = String(props.appId || "");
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
    case "Select": {
      element = documentRef.createElement("label");
      element.className = "md3-select-field";
      const caption = documentRef.createElement("span");
      caption.textContent = props.label || "";
      const select = documentRef.createElement("select");
      select.className = "md3-select";
      if (props.fieldKey) select.dataset.graphField = props.fieldKey;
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
    case "Dialog": {
      element = documentRef.createElement("div");
      element.className = "md3-dialog-backdrop";
      const surface = documentRef.createElement("section");
      surface.className = "md3-dialog-surface";
      surface.setAttribute("role", "dialog");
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
  element.dataset.tokens = JSON.stringify(props.resolvedColorTokens || {});
  const destination = childHost || element;
  for (const child of children) destination.appendChild(renderNode(child, documentRef, raw));
  return element;
}

function applyTheme(target, theme) {
  for (const [name, value] of Object.entries(theme || {})) {
    if (name.startsWith("--md-sys-")) target.style.setProperty(name, value);
  }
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
  #lastTree = null;
  #lastTarget = null;
  #themeHandler = "com.system.md3";
  #effects = { "effects.grayscale": false };
  #seed = "#6750a4";

  constructor({ router, session, documentRef = globalThis.document }) {
    if (!router || typeof router.process !== "function" || !session) {
      throw new TypeError("UiDesignPipeline requires Router API and a client session");
    }
    this.#router = router;
    this.#session = session;
    this.#document = documentRef;
  }

  async render(tree, target, session = this.#session) {
    const mount = normalizeTarget(target, this.#document);
    // ui.design is a sequential line: semantic API → renderer → optional effect handler → output.
    const graphResult = await this.#router.process(session, "ui.design", tree);
    const themeResult = graphResult;
    const effectResult = { effects: graphResult.effects || [] };
    if (!themeResult?.tree) throw new KernelError("EIO", "Theme handler did not return a tree");
    mount.replaceChildren(renderNode(themeResult.tree, this.#document, themeResult.raw === true));
    mount.dataset.designPlugin = themeResult.plugin || this.#themeHandler;
    mount.classList.toggle("design-raw", themeResult.raw === true);
    mount.classList.toggle("effect-grayscale", effectResult?.effects?.includes("grayscale") === true);
    applyTheme(mount, themeResult.theme);
    this.#lastTree = tree;
    this.#lastTarget = mount;
    return {
      generation: graphResult.generation,
      plugin: themeResult.plugin,
      effects: effectResult?.effects || [],
      rendered: true
    };
  }

  async #control(request, session = this.#session) {
    const result = await this.#router.process(session, "system.ui-design", request);
    if (result.themeHandler) this.#themeHandler = result.themeHandler;
    if (result.effects) this.#effects = result.effects;
    if (result.seed) this.#seed = result.seed;
    if (this.#lastTree && this.#lastTarget) await this.render(this.#lastTree, this.#lastTarget, session);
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
  status() {
    return {
      path: "ui.design",
      themeHandler: this.#themeHandler,
      effects: { ...this.#effects },
      seed: this.#seed,
      generation: this.#router.status().generation
    };
  }
}
