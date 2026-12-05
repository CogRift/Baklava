import { GraphHistory } from "../../modules/graph-history.js";

const EXECUTION = "execution";
const clone = value => structuredClone(value);
const portChannel = port => port?.channel || "data";
const portId = port => port?.id || port?.name;
const svgNS = "http://www.w3.org/2000/svg";
const LEVEL_ORDER = ["quarantine", "isolation", "elevated", "root", "system"];
const PROFILE_ACCESS = {
  quarantine: ["quarantine", "isolation"],
  isolation: ["quarantine", "isolation"],
  elevated: ["quarantine", "isolation", "elevated"],
  root: ["quarantine", "isolation", "elevated", "root"],
  system: LEVEL_ORDER
};
const ICONS = {
  "Network.Request": "⇄",
  "Multi-Execution": "▦",
  Switch: "⑂",
  Compositor: "▧"
};

export const TOOLBOX_CATEGORIES = Object.freeze([
  Object.freeze({ id: "flow", label: "Управление потоком", icon: "⑂", accent: "#e5ad61" }),
  Object.freeze({ id: "data", label: "Данные и значения", icon: "◇", accent: "#78a9e8" }),
  Object.freeze({ id: "containers", label: "Циклы и контейнеры", icon: "▦", accent: "#ad91e8" }),
  Object.freeze({ id: "network", label: "Сеть", icon: "⇄", accent: "#63b9cf" }),
  Object.freeze({ id: "devices", label: "Устройства", icon: "⌕", accent: "#80bd98" }),
  Object.freeze({ id: "storage", label: "Файловая система", icon: "▤", accent: "#d0a36d" }),
  Object.freeze({ id: "interface", label: "Интерфейс", icon: "▣", accent: "#d98ca5" }),
  Object.freeze({ id: "audio", label: "Звук и обработка", icon: "♫", accent: "#75b8bd" }),
  Object.freeze({ id: "custom", label: "Пользовательские", icon: "⌘", accent: "#91a0b4" })
]);

const CATEGORY_BY_ID = new Map(TOOLBOX_CATEGORIES.map(category => [category.id, category]));

export function resolveToolboxCategory(definition = {}) {
  const explicit = String(definition.toolboxCategory || definition.toolboxGroup || "").trim().toLowerCase();
  if (CATEGORY_BY_ID.has(explicit)) return explicit;

  const id = String(definition.id || definition.typeId || "").toLowerCase();
  const kind = String(definition.kind || "").toLowerCase();
  const service = String(definition.systemApi?.service || "").toLowerCase();
  const method = String(definition.systemApi?.method || "").toLowerCase();
  const legacy = String(definition.category || "").toLowerCase();
  const title = String(definition.title || definition.label || "").toLowerCase();
  const signature = [id, kind, service, method, legacy, title].join(" ");

  if (/multi[-_. ]execution|codespace|repeat[-_. ]container|container/.test(signature)) return "containers";
  if (/filesystem|file-system|\.file\b|\bfile\b|directory|storage/.test(signature)) return "storage";
  if (/audio|sound|speaker|tremolo|distortion|filter/.test(signature)) return "audio";
  if (/device\.|camera|location|sensor|hardware|bluetooth|usb/.test(signature)) return "devices";
  if (/network|http|internet|socket|request/.test(signature)) return "network";
  if (/compositor|renderobject|ui\.design|interface|window|surface|rendering/.test(signature)) return "interface";
  if (/switch|branch|flow.?control|execution|condition|sequence|trigger|loop|delay/.test(signature)) return "flow";
  if (/constant|variable|keyvalue|array|object|value|transform|data/.test(signature) ||
      /^(constant|variable|value|array|object|transform)$/.test(kind)) return "data";

  if (/containers|codespaces/.test(legacy)) return "containers";
  if (/flow control|control flow/.test(legacy)) return "flow";
  if (/system api\s*\/\s*network|\bnetwork\b/.test(legacy)) return "network";
  if (/system\s*\/\s*rendering|\brendering\b/.test(legacy)) return "interface";
  return "custom";
}

function isMultiExecution(node) {
  return node?.typeId === "Multi-Execution" || node?.kind === "multi-execution" ||
    node?.kind === "Multi-Execution";
}

function normalizePort(port) {
  const channel = portChannel(port);
  const id = portId(port);
  return {
    ...clone(port),
    id,
    name: port?.name || id,
    channel,
    cardinality: port?.cardinality || (channel === EXECUTION ? "many" : "one")
  };
}

function emptyCodeSpace(id) {
  return {
    id,
    schemaVersion: 1,
    nodes: [
      {
        id: id + ".input",
        typeId: "CodeSpace.Input",
        kind: "codespace-input",
        label: "Input",
        schemaLevel: "system",
        x: 40,
        y: 150,
        inputs: [],
        outputs: [
          { id: "item", name: "item", type: "Any", channel: "data", cardinality: "many" },
          { id: "execute", name: "execute", type: "ExecutionSignal", channel: EXECUTION, cardinality: "many" }
        ],
        boundary: true
      },
      {
        id: id + ".output",
        typeId: "CodeSpace.Output",
        kind: "codespace-output",
        label: "Output",
        schemaLevel: "system",
        x: 920,
        y: 150,
        inputs: [
          { id: "result", name: "result", type: "Any", channel: "data", cardinality: "many" },
          { id: "complete", name: "complete", type: "ExecutionSignal", channel: EXECUTION, cardinality: "many" }
        ],
        outputs: [],
        boundary: true
      }
    ],
    edges: []
  };
}

function normalizeGraph(graph, fallbackId = "dataflow.root") {
  const normalized = clone(graph || { id: fallbackId, schemaVersion: 1, nodes: [], edges: [] });
  normalized.id ||= fallbackId;
  normalized.schemaVersion = Number(normalized.schemaVersion) || 1;
  normalized.nodes = (Array.isArray(normalized.nodes) ? normalized.nodes : []).map(source => {
    const node = {
      ...source,
      inputs: (Array.isArray(source.inputs) ? source.inputs : []).map(normalizePort),
      outputs: (Array.isArray(source.outputs) ? source.outputs : []).map(normalizePort)
    };
    if (isMultiExecution(node)) {
      node.kind = "multi-execution";
      node.hasInnerCanvas = true;
      if (!node.childrenGraph || !Array.isArray(node.childrenGraph.nodes) ||
          !Array.isArray(node.childrenGraph.edges)) {
        node.childrenGraph = emptyCodeSpace(node.codeSpaceId || ("codespace-" + node.id));
      } else {
        node.childrenGraph = normalizeGraph(node.childrenGraph, node.codeSpaceId || ("codespace-" + node.id));
      }
    }
    return node;
  });
  const byId = new Map(normalized.nodes.map(node => [node.id, node]));
  normalized.edges = (Array.isArray(normalized.edges) ? normalized.edges : []).map(edge => {
    const output = byId.get(edge.from)?.outputs?.[edge.output];
    const input = byId.get(edge.to)?.inputs?.[edge.input];
    return { ...edge, channel: edge.channel || output?.channel || input?.channel || "data" };
  });
  return normalized;
}

function portClass(port) {
  if (portChannel(port) === EXECUTION) return "execution";
  const type = String(port.type || "");
  if (/Network|HTTP|Permission|Boolean/i.test(type)) return "data-blue";
  if (/Render|Object|Array|String/i.test(type)) return "data-green";
  return "data-blue";
}

function compatible(output, input) {
  if (!output || !input || portChannel(output) !== portChannel(input)) return false;
  if (portChannel(output) === EXECUTION) {
    return output.type === "ExecutionSignal" && input.type === "ExecutionSignal";
  }
  return output.type === "Any" || input.type === "Any" || output.type === input.type;
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeSvgElement(tag, attrs = {}) {
  const element = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

export function graphWireEndpointInset(screenMatrix, fallbackScale = 1, screenInset = 7) {
  // Use the rendered port radius in CSS pixels, then convert it only through
  // the SVG X-axis scale. A fixed graph-space offset drifts horizontally when
  // the page/iframe is scaled independently from the graph camera.
  const matrixScale = screenMatrix
    ? Math.hypot(Number(screenMatrix.a) || 0, Number(screenMatrix.b) || 0)
    : 0;
  const scale = Number.isFinite(matrixScale) && matrixScale > 0
    ? matrixScale
    : Math.max(0.0001, Number(fallbackScale) || 1);
  return Math.max(0, Number(screenInset) || 0) / scale;
}

export class GraphEditor {
  constructor({
    fieldMount, createEditorField, toolbox, inspector, graph, definitions, profile = "system",
    onChange = () => {}, onHistoryChange = () => {}, onDeleteNode = null,
    onError = () => {}
  }) {
    if (!fieldMount || typeof createEditorField !== "function" || !toolbox || !inspector) {
      throw new TypeError("GraphEditor requires the System Design EditorField factory, mount, toolbox and inspector");
    }
    this.fieldMount = fieldMount;
    this.createEditorField = createEditorField;
    this.toolbox = toolbox;
    this.inspector = inspector;
    this.profile = PROFILE_ACCESS[profile] ? profile : "isolation";
    this.onChange = onChange;
    this.onHistoryChange = onHistoryChange;
    this.onDeleteNode = onDeleteNode;
    this.onError = onError;
    this.graph = normalizeGraph(graph);
    this.history = new GraphHistory(this.graph, { limit: 120 });
    this.definitions = definitions || [];
    this.contexts = new Set();
    this.nodeContexts = new WeakMap();
    this.viewportContexts = new WeakMap();
    this.fieldViewStates = new Map();
    this.spacePressed = false;
    this.nodes = new Map();
    this.selectedId = null;
    this.selectedGraph = this.graph;
    this.selectedEdge = null;
    this.drag = null;
    this.connection = null;
    this.frame = 0;
    this.abort = new AbortController();
    this.toolboxAbort = new AbortController();
    this.rootField = this.createEditorField({
      label: "Dataflow graph canvas",
      fieldClassName: "graph-editor-field",
      gridSize: 22,
      minZoom: 0.1,
      maxZoom: 4,
      onViewportChange: () => this.#renderWires(),
      isSpacePressed: () => this.spacePressed
    });
    this.canvas = this.rootField.element;
    this.canvas.id = "graph-canvas";
    this.fieldMount.replaceChildren(this.canvas);
    const rootCamera = this.rootField.camera;
    this.rootContext = {
      graph: this.graph,
      field: this.canvas,
      fieldHandle: this.rootField,
      camera: rootCamera,
      viewport: rootCamera.viewport,
      extent: rootCamera.extent,
      surface: rootCamera.scene,
      svg: rootCamera.svg,
      nodeLayer: rootCamera.nodeLayer,
      nodes: new Map(),
      parentNode: null,
      parentElement: null,
      get zoom() { return rootCamera.zoom; }
    };
    this.svg = this.rootContext.svg;
    this.nodeLayer = this.rootContext.nodeLayer;
    this.viewportContexts.set(this.rootContext.viewport, this.rootContext);
    this.#renderToolbox();
    this.#bindEvents();
    this.render();
    this.#notifyHistory();
  }

  #renderToolbox({ searchQuery = "", expandedCategories = null } = {}) {
    const permitted = new Set(PROFILE_ACCESS[this.profile]);
    const available = this.definitions.filter(def => permitted.has(def.schemaLevel));
    const groups = new Map(TOOLBOX_CATEGORIES.map(category => [category.id, []]));

    for (const definition of available) {
      const categoryId = resolveToolboxCategory(definition);
      groups.get(categoryId).push(definition);
    }

    const shell = makeElement("div", "graph-toolbox-shell");
    const header = makeElement("div", "graph-toolbox-heading");
    const headingCopy = makeElement("div", "graph-toolbox-heading-copy");
    headingCopy.append(
      makeElement("strong", "graph-toolbox-title", "Узлы"),
      makeElement("small", "graph-toolbox-subtitle", "Узлы графа")
    );
    header.append(headingCopy, makeElement("span", "graph-toolbox-total",
      String(available.length)));
    shell.append(header);

    const searchWrap = makeElement("label", "graph-toolbox-search");
    const searchIcon = makeElement("span", "graph-toolbox-search-icon", "⌕");
    const search = makeElement("input", "graph-toolbox-search-input");
    search.type = "search";
    search.value = searchQuery;
    search.placeholder = "Найти узел…";
    search.setAttribute("aria-label", "Найти узел");
    searchWrap.append(searchIcon, search);
    shell.append(searchWrap);

    const categoriesHost = makeElement("div", "graph-toolbox-categories");
    const sections = [];
    let visibleCategoryIndex = 0;

    for (const category of TOOLBOX_CATEGORIES) {
      const entries = groups.get(category.id).slice().sort((a, b) =>
        String(a.title || a.label || a.id).localeCompare(
          String(b.title || b.label || b.id), "ru"
        )
      );
      if (!entries.length) continue;

      const section = makeElement("section", "graph-toolbox-category");
      section.dataset.category = category.id;
      section.style.setProperty("--toolbox-accent", category.accent);

      const toggle = makeElement("button", "graph-toolbox-category-toggle");
      toggle.type = "button";
      const initiallyExpanded = expandedCategories
        ? expandedCategories.has(category.id)
        : visibleCategoryIndex < 2;
      toggle.setAttribute("aria-expanded", initiallyExpanded ? "true" : "false");
      const marker = makeElement("span", "graph-toolbox-category-marker", category.icon);
      const label = makeElement("span", "graph-toolbox-category-label", category.label);
      const count = makeElement("span", "graph-toolbox-category-count", String(entries.length));
      const chevron = makeElement("span", "graph-toolbox-category-chevron", "⌄");
      toggle.append(marker, label, count, chevron);

      const items = makeElement("div", "graph-toolbox-items");
      const renderPreviews = [];
      items.id = "graph-toolbox-" + category.id;
      toggle.setAttribute("aria-controls", items.id);
      items.hidden = toggle.getAttribute("aria-expanded") !== "true";

      for (const definition of entries) {
        const title = String(definition.title || definition.label || definition.id);
        const inputTypes = (definition.inputs || [])
          .filter(port => portChannel(port) !== EXECUTION)
          .map(port => port.type || "Any");
        const outputTypes = (definition.outputs || [])
          .filter(port => portChannel(port) !== EXECUTION)
          .map(port => port.type || "Any");
        const button = makeElement("button", "graph-toolbox-block");
        button.type = "button";
        button.draggable = true;
        button.dataset.nodeType = definition.id;
        button.dataset.category = category.id;
        button.dataset.search = [
          title, definition.id, definition.category, definition.description,
          ...inputTypes, ...outputTypes
        ].filter(Boolean).join(" ").toLocaleLowerCase();
        button.style.setProperty("--toolbox-accent", category.accent);
        button.title = "Добавить узел «" + title + "»";
        button.setAttribute("aria-label", button.title);

        // Preview DOM is expensive for a large toolbox. Build it only when its
        // category is opened; the first two visible categories are still ready
        // immediately, while the rest stay as lightweight accessible buttons.
        let previewRendered = false;
        const renderPreview = () => {
          if (previewRendered) return;
          const previewNode = {
            id: "preview-" + definition.id,
            typeId: definition.id,
            kind: definition.kind || definition.id,
            label: title,
            icon: ICONS[definition.id] || category.icon,
            schemaLevel: definition.schemaLevel,
            inputs: (definition.inputs || []).map(normalizePort),
            outputs: (definition.outputs || []).map(normalizePort),
            dynamicPorts: { enabled: false },
            x: 0,
            y: 0
          };
          if (definition.id === "Multi-Execution") {
            previewNode.childrenGraph = emptyCodeSpace("preview-codespace-" + definition.id);
          }
          button.append(this.#renderNode(previewNode, null, { preview: true }));
          previewRendered = true;
        };
        renderPreviews.push(renderPreview);
        button.addEventListener("click", () => {
          if (button.dataset.wasDragged === "true") {
            delete button.dataset.wasDragged;
            return;
          }
          this.#safelyAddNode(definition);
        }, { signal: this.toolboxAbort.signal });
        button.addEventListener("dragstart", event => {
          event.dataTransfer?.setData("application/x-baklava-graph-node", definition.id);
          event.dataTransfer?.setData("text/plain", definition.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
          button.dataset.wasDragged = "true";
          button.classList.add("is-dragging");
        }, { signal: this.toolboxAbort.signal });
        button.addEventListener("dragend", () => {
          button.classList.remove("is-dragging");
          setTimeout(() => { delete button.dataset.wasDragged; }, 0);
        }, { signal: this.toolboxAbort.signal });
        items.append(button);
      }

      const ensurePreviews = () => {
        for (const renderPreview of renderPreviews) renderPreview();
      };
      if (!items.hidden) ensurePreviews();
      toggle.addEventListener("click", () => {
        const expanded = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", String(expanded));
        items.hidden = !expanded;
        if (expanded) ensurePreviews();
      }, { signal: this.toolboxAbort.signal });

      section.append(toggle, items);
      categoriesHost.append(section);
      sections.push({ section, toggle, items, ensurePreviews });
      visibleCategoryIndex++;
    }

    const empty = makeElement("p", "graph-toolbox-empty", "Узлы не найдены");
    empty.hidden = true;
    categoriesHost.append(empty);
    shell.append(categoriesHost);
    this.toolbox.replaceChildren(shell);

    const applySearch = () => {
      const query = search.value.trim().toLocaleLowerCase();
      let totalMatches = 0;
      for (const group of sections) {
        let groupMatches = 0;
        for (const button of group.items.querySelectorAll(".graph-toolbox-block")) {
          const matches = !query || button.dataset.search.includes(query);
          button.hidden = !matches;
          if (matches) groupMatches++;
        }
        group.section.hidden = groupMatches === 0;
        totalMatches += groupMatches;
        if (query && groupMatches) {
          group.toggle.setAttribute("aria-expanded", "true");
          group.items.hidden = false;
          group.ensurePreviews();
        } else {
          group.items.hidden = group.toggle.getAttribute("aria-expanded") !== "true";
        }
      }
      empty.hidden = totalMatches > 0;
    };
    search.addEventListener("input", applySearch, { signal: this.toolboxAbort.signal });

    this.canvas.addEventListener("dragover", event => {
      const types = Array.from(event.dataTransfer?.types || []);
      if (!types.includes("application/x-baklava-graph-node") && !types.includes("text/plain")) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      this.canvas.classList.add("is-drop-target");
    }, { signal: this.toolboxAbort.signal });
    this.canvas.addEventListener("dragleave", event => {
      if (!this.canvas.contains(event.relatedTarget)) {
        this.canvas.classList.remove("is-drop-target");
      }
    }, { signal: this.toolboxAbort.signal });
    this.canvas.addEventListener("drop", event => {
      const id = event.dataTransfer?.getData("application/x-baklava-graph-node") ||
        event.dataTransfer?.getData("text/plain");
      const definition = available.find(item => item.id === id);
      this.canvas.classList.remove("is-drop-target");
      if (!definition) return;
      event.preventDefault();

      const innerViewport = event.target.closest?.(".graph-node-inner-canvas");
      const context = (innerViewport && this.viewportContexts.get(innerViewport)) || this.rootContext;
      this.selectedGraph = context.graph;
      this.selectedId = null;
      const point = this.#localPoint(context, event.clientX, event.clientY);
      this.#safelyAddNode(definition, {
        x: Math.max(0, point.x - 128),
        y: Math.max(0, point.y - 70)
      }, context.graph);
    }, { signal: this.toolboxAbort.signal });
  }

  refreshToolboxDefinitions(definitions) {
    if (!Array.isArray(definitions)) throw new TypeError("Toolbox definitions must be an array");
    const previousSearch = this.toolbox.querySelector(".graph-toolbox-search-input")?.value || "";
    const expandedCategories = new Set(
      [...this.toolbox.querySelectorAll(".graph-toolbox-category[data-category]")]
        .filter(section =>
          section.querySelector(".graph-toolbox-category-toggle")?.getAttribute("aria-expanded") === "true"
        )
        .map(section => section.dataset.category)
    );
    const fingerprint = values => values.map(item => [
      item.id, item.localId, item.label, item.title, item.toolboxCategory, item.schemaLevel
    ].join("\u001f")).sort().join("\u001e");
    if (fingerprint(this.definitions) === fingerprint(definitions)) return false;

    this.toolboxAbort.abort();
    this.toolboxAbort = new AbortController();
    this.definitions = definitions;
    this.#renderToolbox({ searchQuery: previousSearch, expandedCategories });
    if (previousSearch) {
      this.toolbox.querySelector(".graph-toolbox-search-input")
        ?.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  }

  #bindEvents() {
    const signal = this.abort.signal;
    this.canvas.addEventListener("pointerdown", event => this.#pointerDown(event), { signal });
    this.canvas.addEventListener("pointermove", event => this.#pointerMove(event), { signal });
    this.canvas.addEventListener("pointerup", event => this.#pointerUp(event), { signal });
    this.canvas.addEventListener("pointercancel", event => this.#cancelInteraction(event), { signal });
    this.canvas.addEventListener("lostpointercapture", event => this.#cancelInteraction(event), { signal });
    this.canvas.addEventListener("click", event => {
      const control = event.target.closest?.("[data-port-action]");
      if (!control) return;
      event.stopPropagation();
      const nodeElement = control.closest(".graph-node");
      const context = this.nodeContexts.get(nodeElement);
      this.#changeDynamicPort(control.dataset.nodeId, control.dataset.portAction, context);
    }, { signal });
    this.canvas.addEventListener("click", event => {
      // Selection and blank-canvas deselection happen on pointerdown. With
      // Pointer Capture, the synthesized click may target the canvas instead
      // of the node that received pointerdown, so it must never clear selection.
      const nodeElement = event.target.closest?.(".graph-node");
      if (!nodeElement) return;
      const context = this.nodeContexts.get(nodeElement);
      if (context) this.selectNode(nodeElement.dataset.nodeId, context.graph);
    }, { signal });
    window.addEventListener("resize", () => {
      for (const context of this.contexts) this.#measureContext(context);
      this.#scheduleWires();
    }, { signal });
    window.addEventListener("keydown", event => {
      if (event.code === "Space" && !event.repeat &&
          !["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName)) {
        this.spacePressed = true;
        event.preventDefault();
      }
    }, { signal });
    window.addEventListener("keyup", event => {
      if (event.code === "Space") this.spacePressed = false;
    }, { signal });
    window.addEventListener("blur", () => {
      this.spacePressed = false;
    }, { signal });
    window.addEventListener("keydown", event => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName) ||
          event.target?.isContentEditable) return;
      const key = String(event.key || "").toLowerCase();
      if ((key === "delete" || key === "backspace") && this.selectedEdge) {
        event.preventDefault();
        event.stopPropagation();
        this.removeSelectedEdge();
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) this.redo();
        else this.undo();
      } else if (key === "y") {
        event.preventDefault();
        this.redo();
      }
    }, { signal });
  }

  addNode(definition, position = null, explicitGraph = null) {
    let targetGraph = explicitGraph || this.selectedGraph || this.graph;
    const selected = !explicitGraph && targetGraph.nodes.find(item => item.id === this.selectedId);
    if (selected && isMultiExecution(selected)) targetGraph = selected.childrenGraph;
    const id = "node-" + globalThis.crypto.randomUUID();
    const context = [...this.contexts].find(item => item.graph === targetGraph) ||
      (targetGraph === this.graph ? this.rootContext : null);
    const originX = context
      ? context.camera.originX + (context.viewport.scrollLeft + 48) / context.zoom : 48;
    const originY = context
      ? context.camera.originY + (context.viewport.scrollTop + 48) / context.zoom : 48;
    const width = definition.id === "Multi-Execution" ? 860 : 300;
    const height = definition.id === "Multi-Execution" ? 660 : 190;
    let nextPosition = position || { x: originX, y: originY };
    if (!position) {
      let found = false;
      for (let row = 0; row < 100 && !found; row++) {
        for (let column = 0; column < 16 && !found; column++) {
          const candidate = {
            x: originX + column * (width + 36),
            y: originY + row * (height + 36)
          };
          const overlaps = targetGraph.nodes.some(existing => {
            const existingWidth = isMultiExecution(existing) ? 860 : 300;
            const existingHeight = isMultiExecution(existing) ? 660 : 190;
            return candidate.x < existing.x + existingWidth + 24 &&
              candidate.x + width + 24 > existing.x &&
              candidate.y < existing.y + existingHeight + 24 &&
              candidate.y + height + 24 > existing.y;
          });
          if (!overlaps) {
            nextPosition = candidate;
            found = true;
          }
        }
      }
    }
    const node = {
      id,
      typeId: definition.id,
      label: definition.title,
      kind: definition.kind || (definition.id === "Multi-Execution" ? "multi-execution" : definition.id),
      category: definition.category,
      toolboxCategory: definition.toolboxCategory || resolveToolboxCategory(definition),
      schemaLevel: definition.schemaLevel,
      icon: ICONS[definition.id] || "◇",
      x: nextPosition.x,
      y: nextPosition.y,
      inputs: (definition.inputs || []).map(normalizePort),
      outputs: (definition.outputs || []).map(normalizePort),
      hasInnerCanvas: definition.id === "Multi-Execution" || definition.hasInnerCanvas === true,
      dynamicPorts: clone(definition.dynamicPorts || { enabled: false }),
      systemApi: definition.systemApi ? clone(definition.systemApi) : null,
      requiresCapabilities: clone(definition.requiresCapabilities || []),
      capabilityCheck: definition.capabilityCheck ? clone(definition.capabilityCheck) : null
    };
    if (definition.id === "Multi-Execution") {
      node.childrenGraph = emptyCodeSpace("codespace-" + id);
    }
    targetGraph.nodes.push(node);
    this.render();
    const renderedContext = [...this.contexts].find(item => item.graph === targetGraph) ||
      (targetGraph === this.graph ? this.rootContext : null);
    if (renderedContext) {
      renderedContext.viewport.scrollLeft = Math.max(0,
        (node.x - renderedContext.camera.originX) * renderedContext.zoom -
          renderedContext.viewport.clientWidth * 0.25);
      renderedContext.viewport.scrollTop = Math.max(0,
        (node.y - renderedContext.camera.originY) * renderedContext.zoom -
          renderedContext.viewport.clientHeight * 0.2);
    }
    this.selectNode(id, targetGraph);
    this.#scheduleWires();
    this.#changed();
    return node;
  }

  #safelyAddNode(definition, position = null, explicitGraph = null) {
    const snapshot = clone(this.graph);
    try {
      return this.addNode(definition, position, explicitGraph);
    } catch (error) {
      // A malformed/custom node definition must never tear down the editor or
      // leave a half-mounted graph behind. Restore the last consistent graph.
      this.graph = normalizeGraph(snapshot);
      this.rootContext.graph = this.graph;
      this.selectedGraph = this.graph;
      this.selectedId = null;
      this.selectedEdge = null;
      try { this.render(); } catch (restoreError) {
        console.error("Graph Editor recovery failed", restoreError);
      }
      console.error("Graph Editor could not add node", definition?.id, error);
      this.onError(error);
      return null;
    }
  }

  setGraph(graph) {
    this.graph = normalizeGraph(graph);
    this.rootContext.graph = this.graph;
    this.selectedId = null;
    this.selectedEdge = null;
    this.selectedGraph = this.graph;
    this.render();
    this.#changed();
  }

  updateNode(id, patch, graph = this.selectedGraph || this.graph) {
    const node = graph.nodes.find(item => item.id === id);
    if (!node) return false;
    Object.assign(node, clone(patch));
    if (isMultiExecution(node)) {
      node.kind = "multi-execution";
      node.hasInnerCanvas = true;
      node.childrenGraph = normalizeGraph(node.childrenGraph || emptyCodeSpace("codespace-" + id));
    }
    this.render();
    this.selectNode(id, graph);
    this.#changed();
    return true;
  }

  exportGraph() {
    return normalizeGraph(this.graph);
  }

  undo() {
    this.#cancelInteraction();
    const restored = this.history.undo(this.exportGraph());
    if (!restored) {
      this.#notifyHistory();
      return false;
    }
    this.graph = normalizeGraph(restored);
    this.selectedId = null;
    this.selectedEdge = null;
    this.selectedGraph = this.graph;
    this.render();
    this.#changed(false);
    return true;
  }

  redo() {
    this.#cancelInteraction();
    const restored = this.history.redo();
    if (!restored) {
      this.#notifyHistory();
      return false;
    }
    this.graph = normalizeGraph(restored);
    this.selectedId = null;
    this.selectedEdge = null;
    this.selectedGraph = this.graph;
    this.render();
    this.#changed(false);
    return true;
  }

  render() {
    for (const context of this.contexts) {
      if (context !== this.rootContext) context.fieldHandle.destroy();
    }
    this.contexts.clear();
    this.nodeContexts = new WeakMap();
    this.rootContext.graph = this.graph;
    this.rootContext.nodes.clear();
    this.rootContext.nodeLayer.replaceChildren();
    this.contexts.add(this.rootContext);
    this.#renderGraphContext(this.rootContext);
    const ordered = [...this.contexts];
    for (let index = ordered.length - 1; index >= 0; index--) {
      this.#measureContext(ordered[index]);
    }
    this.nodes = this.rootContext.nodes;
    this.#renderInspector();
    this.#scheduleWires();
  }

  #createNestedContext(node, parentElement) {
    const viewState = this.fieldViewStates.get(node.childrenGraph.id);
    const fieldHandle = this.createEditorField({
      label: "Вложенный граф " + node.childrenGraph.id,
      fieldClassName: "graph-node-inner-field",
      viewportClassName: "graph-node-inner-canvas",
      sceneClassName: "graph-node-inner-surface",
      initialZoom: viewState?.zoom || 1,
      initialOriginX: viewState?.originX,
      initialOriginY: viewState?.originY,
      initialScrollLeft: Number.isFinite(viewState?.originX) ? viewState.scrollLeft : null,
      initialScrollTop: Number.isFinite(viewState?.originY) ? viewState.scrollTop : null,
      minZoom: 0.1,
      maxZoom: 4,
      gridSize: 18,
      onViewportChange: current => {
        this.fieldViewStates.set(node.childrenGraph.id, {
          zoom: current.zoom,
          originX: current.originX,
          originY: current.originY,
          scrollLeft: current.viewport.scrollLeft,
          scrollTop: current.viewport.scrollTop
        });
        // Camera transforms are applied in requestAnimationFrame. Rebuild
        // paths synchronously in that same frame, otherwise SVG wires trail
        // the scaled node layer by one rendered frame during zoom and pan.
        this.#renderWires();
      },
      isSpacePressed: () => this.spacePressed
    });
    const field = fieldHandle.element;
    const camera = fieldHandle.camera;
    camera.viewport.dataset.graphId = node.childrenGraph.id;
    const context = {
      graph: node.childrenGraph,
      field,
      fieldHandle,
      camera,
      viewport: camera.viewport,
      extent: camera.extent,
      surface: camera.scene,
      svg: camera.svg,
      nodeLayer: camera.nodeLayer,
      nodes: new Map(),
      parentNode: node,
      parentElement,
      get zoom() { return camera.zoom; }
    };
    this.viewportContexts.set(context.viewport, context);
    return context;
  }

  #renderGraphContext(context) {
    context.nodes.clear();
    const fragment = document.createDocumentFragment();
    for (const node of context.graph.nodes || []) {
      const element = this.#renderNode(node, context);
      context.nodes.set(node.id, element);
      this.nodeContexts.set(element, context);
      fragment.append(element);
    }
    // One live DOM insertion per graph context avoids repeated style/layout
    // invalidation while recursively mounting nested CodeSpaces.
    context.nodeLayer.replaceChildren(fragment);
  }

  #renderNode(node, context, { preview = false } = {}) {
    const element = makeElement("article", "graph-node" +
      (node.boundary === true ? " is-boundary" : "") +
      (isMultiExecution(node) ? " is-multi-execution" : ""));
    element.dataset.nodeId = node.id;
    element.dataset.nodeType = node.typeId || node.kind || "";
    if (preview) element.classList.add("is-toolbox-preview-node");
    element.style.left = (Number(node.x) || 0) + "px";
    element.style.top = (Number(node.y) || 0) + "px";
    if (!preview && context && node.id === this.selectedId && context.graph === this.selectedGraph) {
      element.classList.add("is-selected");
    }
    element.classList.toggle("is-disabled", node.enabled === false || node.disabled === true);
    const header = makeElement("header", "graph-node-header");
    header.append(
      makeElement("span", "graph-node-icon", node.icon || ICONS[node.typeId] || "◇"),
      makeElement("strong", "graph-node-title", node.label || node.typeId || node.kind),
      makeElement("small", "graph-node-level", node.schemaLevel || "")
    );
    if (!preview && node.dynamicPorts?.enabled) {
      const controls = makeElement("div", "graph-node-port-controls");
      for (const action of ["remove", "add"]) {
        const button = makeElement("button", "graph-port-control", action === "add" ? "+" : "−");
        button.type = "button";
        button.dataset.portAction = action;
        button.dataset.nodeId = node.id;
        button.title = action === "add" ? "Add port" : "Remove port";
        controls.append(button);
      }
      header.append(controls);
    }
    const body = makeElement("div", "graph-node-body");
    const inputs = makeElement("div", "graph-node-ports graph-node-inputs");
    const outputs = makeElement("div", "graph-node-ports graph-node-outputs");
    (node.inputs || []).forEach((port, index) =>
      inputs.append(this.#renderPort(node, port, "input", index)));
    (node.outputs || []).forEach((port, index) =>
      outputs.append(this.#renderPort(node, port, "output", index)));
    body.append(inputs, outputs);
    element.append(header, body);

    if (isMultiExecution(node)) {
      const inner = makeElement("section", "graph-node-inner");
      inner.append(
        makeElement("div", "graph-node-inner-heading", "CodeSpace"),
        makeElement("div", "graph-node-inner-description", "Вложенный граф · локальные координаты")
      );
      if (preview) {
        const mini = makeElement("div", "graph-node-inner-preview");
        mini.append(
          makeElement("span", "graph-node-inner-preview-node", "Вход"),
          makeElement("span", "graph-node-inner-preview-arrow", "→"),
          makeElement("span", "graph-node-inner-preview-node", "Выход")
        );
        inner.append(mini);
      } else {
        const childContext = this.#createNestedContext(node, element);
        inner.append(childContext.field);
        element.append(inner);
        this.contexts.add(childContext);
        this.#renderGraphContext(childContext);
      }
      if (preview) element.append(inner);
    }
    return element;
  }

  #renderPort(node, port, direction, index) {
    const row = makeElement("div", "graph-port-row " + direction);
    const handle = makeElement("span", "graph-port " + portClass(port) + " " +
      (direction === "input" ? "graph-port-input" : "graph-port-output"));
    handle.dataset.nodeId = node.id;
    handle.dataset.portDirection = direction;
    handle.dataset.portIndex = String(index);
    handle.dataset.portId = port.id || port.name;
    handle.dataset.cardinality = port.cardinality || (portChannel(port) === EXECUTION ? "many" : "one");
    handle.title = (port.name || port.id) + " · " + port.type + " · " + portChannel(port);
    const name = makeElement("span", "graph-port-name", port.name || port.id);
    const type = makeElement("small", "graph-port-type", port.type);
    if (direction === "input") row.append(handle, name, type);
    else row.append(type, name, handle);
    return row;
  }

  #renderInspector() {
    this.inspector.replaceChildren();
    if (this.selectedEdge) {
      const { edge, graph } = this.selectedEdge;
      const index = graph.edges.indexOf(edge);
      const heading = makeElement("h3", "graph-inspector-title", "Соединение");
      const metadata = makeElement("dl", "graph-inspector-meta");
      for (const [label, value] of [
        ["Источник", edge.from],
        ["Приёмник", edge.to],
        ["Канал", edge.channel || "data"],
        ["Позиция", String(index + 1)]
      ]) {
        metadata.append(makeElement("dt", "", label), makeElement("dd", "", value));
      }
      const remove = makeElement("button", "graph-inspector-delete", "Удалить соединение");
      remove.type = "button";
      remove.addEventListener("click", () => this.removeSelectedEdge());
      this.inspector.append(heading, metadata, remove);
      return;
    }
    const node = this.selectedGraph?.nodes?.find(item => item.id === this.selectedId);
    if (!node) {
      this.inspector.append(makeElement("p", "graph-inspector-empty", "Выбери узел"));
      return;
    }
    const heading = makeElement("h3", "graph-inspector-title", node.label || node.typeId);
    if (node.boundary === true) {
      this.inspector.append(
        heading,
        makeElement("p", "graph-inspector-empty", "Граничный узел CodeSpace. Структура фиксирована.")
      );
      return;
    }
    const metadata = makeElement("dl", "graph-inspector-meta");
    for (const [label, value] of [
      ["ID", node.id], ["Type", node.typeId || node.kind], ["Level", node.schemaLevel || "—"]
    ]) {
      metadata.append(makeElement("dt", "", label), makeElement("dd", "", value));
    }
    const label = makeElement("label", "graph-inspector-field");
    label.append(makeElement("span", "", "Название"));
    const input = makeElement("input");
    input.value = node.label || "";
    input.addEventListener("change", () => {
      node.label = input.value.trim() || node.typeId || node.kind;
      this.render();
      this.#changed();
    });
    label.append(input);
    const remove = makeElement("button", "graph-inspector-delete", "Удалить узел");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      if (typeof this.onDeleteNode === "function") {
        const accepted = await this.onDeleteNode(node);
        if (accepted === false) return;
      }
      this.removeNode(node.id, this.selectedGraph);
    });
    this.inspector.append(heading, metadata, label, remove);
  }

  selectNode(id, graph = this.graph) {
    this.selectedEdge = null;
    this.selectedId = id;
    this.canvas.dispatchEvent(new CustomEvent("graph-selection", {
      bubbles: true,
      detail: { selected: Boolean(id), nodeId: id || null, edgeSelected: false }
    }));
    this.selectedGraph = graph || this.graph;
    for (const context of this.contexts) {
      for (const [nodeId, element] of context.nodes) {
        element.classList.toggle("is-selected",
          nodeId === id && context.graph === this.selectedGraph);
      }
    }
    this.#renderInspector();
  }

  selectEdge(edge, graph = this.graph) {
    if (!edge || !graph?.edges?.includes(edge)) return false;
    this.selectNode(null, graph);
    this.selectedEdge = { edge, graph };
    this.#renderInspector();
    this.canvas.dispatchEvent(new CustomEvent("graph-selection", {
      bubbles: true,
      detail: { selected: true, edgeSelected: true, edgeIndex: graph.edges.indexOf(edge) }
    }));
    this.#scheduleWires();
    return true;
  }

  removeSelectedEdge() {
    const selection = this.selectedEdge;
    if (!selection) return false;
    const index = selection.graph.edges.indexOf(selection.edge);
    if (index < 0) {
      this.selectedEdge = null;
      this.#scheduleWires();
      return false;
    }
    selection.graph.edges.splice(index, 1);
    this.selectedEdge = null;
    this.selectNode(null, selection.graph);
    this.#changed();
    this.#scheduleWires();
    return true;
  }

  removeNode(id, graph = this.selectedGraph || this.graph) {
    const target = graph.nodes.find(node => node.id === id);
    if (!target || target.boundary === true) return false;
    graph.nodes = graph.nodes.filter(node => node.id !== id);
    graph.edges = graph.edges.filter(edge => edge.from !== id && edge.to !== id);
    if (this.selectedId === id && this.selectedGraph === graph) {
      this.selectedId = null;
      this.selectedGraph = this.graph;
    }
    this.render();
    this.#changed();
    return true;
  }

  #changeDynamicPort(nodeId, action, context) {
    const node = context?.graph.nodes.find(item => item.id === nodeId);
    if (!node?.dynamicPorts?.enabled) return;
    const direction = node.dynamicPorts.direction || "output";
    const ports = direction === "input" ? node.inputs : node.outputs;
    const minimum = Number.isInteger(node.dynamicPorts.min) ? node.dynamicPorts.min : 0;
    const maximum = Number.isInteger(node.dynamicPorts.max) ? node.dynamicPorts.max : 32;
    if (action === "add" && ports.length < maximum) {
      const channel = node.dynamicPorts.channel || "execution";
      const index = ports.length;
      const id = (node.typeId === "Switch" ? "branch-" : "port-") + index;
      ports.push({
        id, name: "Port " + (index + 1),
        type: channel === EXECUTION ? "ExecutionSignal" : "Any",
        channel, cardinality: "many"
      });
    } else if (action === "remove" && ports.length > minimum) {
      const removed = ports.length - 1;
      ports.pop();
      if (direction !== "input") {
        context.graph.edges = context.graph.edges.filter(edge =>
          !(edge.from === nodeId && edge.output === removed));
      } else {
        context.graph.edges = context.graph.edges.filter(edge =>
          !(edge.to === nodeId && edge.input === removed));
      }
    }
    this.render();
    this.selectNode(nodeId, context.graph);
    this.#changed();
  }

  #localPoint(context, clientX, clientY) {
    // Convert through the SVG's actual screen matrix. The SVG and node layer
    // share one transformed scene; camera arithmetic can drift when the page,
    // viewport or an enclosing CodeSpace is independently scaled.
    const svg = context.svg;
    const matrix = svg?.getScreenCTM?.();
    if (matrix && typeof svg.createSVGPoint === "function") {
      try {
        const point = svg.createSVGPoint();
        point.x = clientX;
        point.y = clientY;
        const local = point.matrixTransform(matrix.inverse());
        if (Number.isFinite(local.x) && Number.isFinite(local.y)) {
          return { x: local.x, y: local.y };
        }
      } catch {}
    }
    return context.camera.clientToGraph(clientX, clientY);
  }

  #pointerDown(event) {
    const nestedViewport = event.target.closest?.(".graph-node-inner-canvas");
    const nodeElement = event.target.closest?.(".graph-node");
    // Middle-button and Space+primary background gestures belong to the active
    // EditorField camera. Do not clear selection or start a node drag for them.
    if (event.button === 1 || (this.spacePressed && event.button === 0 && !nodeElement)) {
      event.preventDefault();
      return;
    }

    const pointTargets = typeof document.elementsFromPoint === "function"
      ? document.elementsFromPoint(event.clientX, event.clientY) : [event.target];
    const outputHandle = event.target.closest?.(".graph-port-output") ||
      pointTargets.map(target => target.closest?.(".graph-port-output")).find(Boolean);
    const edgeHit = event.target.closest?.("path.graph-edge-hit[data-edge-index]");
    if (edgeHit && !outputHandle) {
      const context = edgeHit.__graphContext;
      const edge = edgeHit.__graphEdge;
      if (context && edge && context.graph.edges.includes(edge)) {
        this.selectEdge(edge, context.graph);
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    if (outputHandle) {
      // The SVG wire hit plane sits above the node layer. When a wire overlaps
      // an output port, elementsFromPoint() still finds that port, but the
      // original event target is the SVG path and has no graph-node ancestor.
      // Resolve the source node from the discovered port, not event.target.
      const outputNodeElement = outputHandle.closest?.(".graph-node") || nodeElement;
      const context = this.nodeContexts.get(outputNodeElement);
      const node = context?.graph.nodes.find(item => item.id === outputHandle.dataset.nodeId);
      const index = Number(outputHandle.dataset.portIndex);
      const port = node?.outputs?.[index];
      if (!context || !node || !port) return;
      this.connection = {
        context,
        pointerId: event.pointerId,
        from: node.id,
        output: index,
        channel: portChannel(port),
        point: this.#localPoint(context, event.clientX, event.clientY)
      };
      try { this.canvas.setPointerCapture(event.pointerId); } catch {}
      this.#scheduleWires();
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (!nodeElement) {
      if (!nestedViewport) this.selectNode(null, this.graph);
      return;
    }

    // Empty space in a nested CodeSpace belongs to that viewport, not to the
    // enclosing Multi-Execution node. Real child nodes remain draggable.
    if (nestedViewport && !nestedViewport.contains(nodeElement)) return;

    const context = this.nodeContexts.get(nodeElement);
    const node = context?.graph.nodes.find(item => item.id === nodeElement.dataset.nodeId);
    if (!context || !node) return;
    this.selectNode(node.id, context.graph);

    // Ports create links; controls keep their own click action. All other
    // points of the visual node are a drag surface.
    if (event.target.closest?.(".graph-port, .graph-port-control, button, input, select, textarea")) return;
    if (node.boundary === true) return;

    this.drag = {
      context,
      id: node.id,
      pointerId: event.pointerId,
      pointer: this.#localPoint(context, event.clientX, event.clientY),
      startX: event.clientX,
      startY: event.clientY,
      x: Number(node.x) || 0,
      y: Number(node.y) || 0,
      moved: false
    };
    nodeElement.classList.add("is-dragging");
    context.nodeLayer.classList.add("has-dragging-node");
    try { this.canvas.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
    event.stopPropagation();
  }

  #pointerMove(event) {
    if (this.drag) {
      if (this.drag.pointerId !== event.pointerId) return;
      if (!this.drag.moved && Math.hypot(event.clientX - this.drag.startX,
          event.clientY - this.drag.startY) < 2) return;
      this.drag.moved = true;
      const { context } = this.drag;
      const node = context.graph.nodes.find(item => item.id === this.drag.id);
      const element = context.nodes.get(this.drag.id);
      if (node && element) {
        const point = this.#localPoint(context, event.clientX, event.clientY);
        node.x = Math.max(0, this.drag.x + point.x - this.drag.pointer.x);
        node.y = Math.max(0, this.drag.y + point.y - this.drag.pointer.y);
        element.style.left = node.x + "px";
        element.style.top = node.y + "px";
        const currentWidth = Number.parseFloat(context.surface.style.width) || context.surface.clientWidth;
        const currentHeight = Number.parseFloat(context.surface.style.height) || context.surface.clientHeight;
        if (node.x + element.offsetWidth + 120 > currentWidth ||
            node.y + element.offsetHeight + 120 > currentHeight) this.#measureContext(context);
        this.#scheduleWires();
      }
      event.preventDefault();
      return;
    }
    if (this.connection) {
      if (this.connection.pointerId !== event.pointerId) return;
      this.connection.point = this.#localPoint(this.connection.context, event.clientX, event.clientY);
      this.#scheduleWires();
      event.preventDefault();
    }
  }

  #pointerUp(event) {
    if (this.connection && this.connection.pointerId !== event.pointerId) return;
    if (this.connection) {
      const pointTargets = typeof document.elementsFromPoint === "function"
        ? document.elementsFromPoint(event.clientX, event.clientY)
        : [document.elementFromPoint(event.clientX, event.clientY)].filter(Boolean);
      const target = pointTargets.map(element => element.closest?.(".graph-port-input")).find(Boolean) || null;
      if (target) {
        const targetNode = target.closest(".graph-node");
        const context = this.nodeContexts.get(targetNode);
        const source = this.connection.context.graph.nodes.find(item => item.id === this.connection.from);
        const destination = context?.graph.nodes.find(item => item.id === target.dataset.nodeId);
        const output = source?.outputs?.[this.connection.output];
        const inputIndex = Number(target.dataset.portIndex);
        const input = destination?.inputs?.[inputIndex];
        if (context === this.connection.context && source && destination &&
            source.id !== destination.id && compatible(output, input)) {
          const edges = context.graph.edges;
          const inputCount = edges.filter(edge =>
            edge.to === destination.id && edge.input === inputIndex
          ).length;
          const outputCount = edges.filter(edge =>
            edge.from === source.id && edge.output === this.connection.output
          ).length;
          const inputCardinality = input.cardinality || (portChannel(input) === EXECUTION ? "many" : "one");
          const outputCardinality = output.cardinality || (portChannel(output) === EXECUTION ? "many" : "one");
          const duplicate = edges.some(edge =>
            edge.from === source.id && edge.to === destination.id &&
            edge.output === this.connection.output && edge.input === inputIndex &&
            (edge.channel || "data") === this.connection.channel
          );
          if (!duplicate && (inputCardinality === "many" || inputCount === 0) &&
              (outputCardinality === "many" || outputCount === 0)) {
            edges.push({
              from: source.id,
              to: destination.id,
              output: this.connection.output,
              input: inputIndex,
              channel: this.connection.channel
            });
            this.#changed();
          }
        }
      }
      this.connection = null;
      this.#scheduleWires();
    }
    if (this.drag && this.drag.pointerId === event.pointerId) {
      const { id, context, moved } = this.drag;
      context.nodes.get(id)?.classList.remove("is-dragging");
      context.nodeLayer.classList.remove("has-dragging-node");
      this.drag = null;
      if (moved) this.#changed();
      this.#scheduleWires();
    }
  }

  #cancelInteraction(event = null) {
    // Mobile browsers may cancel an unrelated secondary touch (or transfer
    // capture while a nested field is active). Never tear down the active
    // graph gesture unless the canceled pointer owns it.
    const activePointerId = this.drag?.pointerId ?? this.connection?.pointerId ?? null;
    if (event && activePointerId !== null && event.pointerId !== activePointerId) return;
    if (event && activePointerId === null) return;
    if (this.drag) {
      this.drag.context.nodes.get(this.drag.id)?.classList.remove("is-dragging");
      this.drag.context.nodeLayer.classList.remove("has-dragging-node");
      if (this.drag.moved) this.#changed();
    }
    this.drag = null;
    this.connection = null;
    this.#scheduleWires();
  }

  zoomBy(factor, context = this.rootContext) {
    if (!Number.isFinite(factor) || factor <= 0 || !context) return;
    context.camera.zoomBy(factor);
    this.#scheduleWires();
  }

  #measureContext(context) {
    // Measure graph-space bounds once after the batched node mount. Never bake
    // zoom into the scene dimensions: EditorField scales one shared scene.
    const nodeWidth = element => Math.max(element.offsetWidth, 256);
    const nodeHeight = element => Math.max(element.offsetHeight, 120);
    const padding = context.parentNode ? 48 : 100;
    const minWidth = context.parentNode ? 760 : Math.max(800, context.viewport.clientWidth || 800);
    const minHeight = context.parentNode ? 420 : Math.max(600, context.viewport.clientHeight || 600);
    const width = Math.max(minWidth, ...[...context.nodes.values()].map(element =>
      (Number.parseFloat(element.style.left) || 0) + nodeWidth(element) + padding));
    const height = Math.max(minHeight, ...[...context.nodes.values()].map(element =>
      (Number.parseFloat(element.style.top) || 0) + nodeHeight(element) + padding));
    context.camera.setContentSize(width, height);
    if (context.parentNode && !context.viewStateRestored) {
      const viewState = this.fieldViewStates.get(context.graph.id);
      if (viewState) {
        context.viewport.scrollLeft = viewState.scrollLeft || 0;
        context.viewport.scrollTop = viewState.scrollTop || 0;
      }
      context.viewStateRestored = true;
    }
    context.svg.setAttribute("width", width);
    context.svg.setAttribute("height", height);
    context.svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    context.svg.style.width = width + "px";
    context.svg.style.height = height + "px";
    context.nodeLayer.style.width = width + "px";
    context.nodeLayer.style.height = height + "px";
    context.parentElement?.style.setProperty("--graph-inner-content-height", height + "px");
  }

  #scheduleWires() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.#renderWires();
    });
  }

  #portCenter(context, edge, direction, cache) {
    const nodeId = direction === "output" ? edge.from : edge.to;
    const index = direction === "output" ? edge.output : edge.input;
    const key = nodeId + ":" + direction + ":" + index;
    if (cache.has(key)) return cache.get(key);
    const node = context.nodes.get(nodeId);
    if (!node) return null;
    const selector = '.graph-port[data-port-direction="' + direction +
      '"][data-port-index="' + index + '"]';
    const handle = node.querySelector(selector);
    if (!handle) return null;
    const rect = handle.getBoundingClientRect();
    const point = this.#localPoint(context,
      rect.left + rect.width / 2, rect.top + rect.height / 2);
    const result = { x: point.x, y: point.y, screenRadiusX: Math.max(0, rect.width / 2) };
    cache.set(key, result);
    return result;
  }

  #wirePathData(context, from, to) {
    // SVG coordinates are transformed by the complete screen matrix, which
    // may include both EditorField zoom and an enclosing CSS/page scale.
    // Derive the endpoint inset from that same matrix so it stays in lockstep
    // with the rendered port circles at every scale.
    const matrix = context.svg?.getScreenCTM?.();
    const startGap = graphWireEndpointInset(matrix, context.zoom || 1, from.screenRadiusX ?? 7);
    const endGap = graphWireEndpointInset(matrix, context.zoom || 1, to.screenRadiusX ?? 7);
    const startX = from.x + startGap;
    const endX = to.x - endGap;
    const bend = Math.max(48, Math.abs(endX - startX) * 0.45);
    return "M " + startX + " " + from.y + " C " + (startX + bend) + " " + from.y +
      ", " + (endX - bend) + " " + to.y + ", " + endX + " " + to.y;
  }

  #renderWires() {
    for (const context of this.contexts) {
      const fragment = document.createDocumentFragment();
      const anchorCache = new Map();
      context.graph.edges.forEach((edge, index) => {
        const from = this.#portCenter(context, edge, "output", anchorCache);
        const to = this.#portCenter(context, edge, "input", anchorCache);
        if (!from || !to) return;
        const selected = this.selectedEdge?.graph === context.graph &&
          this.selectedEdge.edge === edge;
        const edgeClass = (edge.channel || "data") === EXECUTION ? "is-execution" : "is-data";
        const data = this.#wirePathData(context, from, to);

        // A wide, transparent stroke is the actual pointer target. Its endpoints
        // stop outside the port circles so connecting/dragging ports remains reliable.
        const hit = makeSvgElement("path", {
          d: data,
          class: "graph-edge-hit" + (selected ? " is-selected" : ""),
          "data-edge-index": index,
          "aria-label": "Соединение " + (index + 1) + ". Нажмите для выбора, Delete для удаления",
          tabindex: "0",
          focusable: "true",
          "data-editor-field-interactive": "true"
        });
        hit.__graphContext = context;
        hit.__graphEdge = edge;

        const visible = makeSvgElement("path", {
          d: data,
          class: "graph-edge " + edgeClass + (selected ? " is-selected" : ""),
          "aria-hidden": "true"
        });
        visible.style.pointerEvents = "none";
        fragment.append(visible, hit);
      });
      if (this.connection?.context === context) {
        const from = this.#portCenter(context, this.connection, "output", anchorCache);
        const to = this.connection.point;
        if (from && to) {
          fragment.append(makeSvgElement("path", {
            d: this.#wirePathData(context, from, to),
            class: "graph-edge is-preview " +
              (this.connection.channel === EXECUTION ? "is-execution" : "is-data")
          }));
        }
      }
      context.svg.replaceChildren(fragment);
    }
  }

  #changed(recordHistory = true) {
    const graph = this.exportGraph();
    if (recordHistory) this.history.record(graph);
    this.onChange(graph);
    this.#notifyHistory();
  }

  #notifyHistory() {
    this.onHistoryChange({
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      size: this.history.size,
      position: this.history.position
    });
  }

  destroy() {
    this.abort.abort();
    this.toolboxAbort.abort();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.history.dispose();
    for (const context of this.contexts) context.fieldHandle.destroy();
    this.contexts.clear();
  }
}
