import {
  createVisualGraph, createSetContainer, createSetContainerGraph,
  createMultiExecutionContainer, createGlobalVariable, createLocalVariable,
  createConstant, createHandler, createValueOutput, createObjectOutput, createArrayOutput,
  applyRuntimeRoutes, mergeMissingRoutes, withExecutionPorts
} from "../../modules/graph-model.js";
import { validateDrawflowConnection } from "../../modules/graph-validation.js";
import { createGraphCamera } from "../../modules/graph-camera.js";
import { GraphHistory } from "../../modules/graph-history.js";
import {
  inferValueType, isArrayDataType, makeArrayType, makeKeyType, makeObjectType, makeValueType
} from "../../modules/graph-types.js";

import ruCatalog from "./locales/ru.json" with { type: "json" };
import enCatalog from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";
import { measureNestedGraphBounds, placeNestedField } from "../../modules/nested-field-layout.js";

export async function mountGraphEditor(root, { core, session }) {
  for (const capability of ["system-api.dynarouter.read", "system-api.dynarouter.edit", "ui.design", "system.localization"]) {
    const permission = await core.policy.ensure(session, capability);
    if (permission.status !== "granted") throw Object.assign(new Error("Permission denied: " + capability), { code: "EACCES" });
  }
  const i18n = await resolveLocalizer(core, session, { ru: ruCatalog, en: enCatalog });
  const t = (key, variables) => i18n.t(key, variables);
  if (!globalThis.Drawflow) throw new Error("Drawflow vendor bundle did not load");

  const shell = document.createElement("section");
  shell.className = "graph-app";
  shell.innerHTML = `
    <header class="md-top-app-bar graph-top-bar">
      <div class="graph-heading">
        <h2>${t("title")}</h2>
        <p>${t("subtitle")}</p>
      </div>
      <div class="graph-actions" data-system-toolbar></div>
    </header>
    <div class="graph-workspace" data-main-workspace>
      <aside class="graph-node-palette">
        <div data-system-palette></div>
        <h3>${t("properties")}</h3>
        <div class="graph-inspector" aria-live="polite">—</div>
      </aside>
      <div class="graph-canvas"><div id="graph-drawflow"></div></div>
    </div>
    <footer class="graph-footer">
      <span data-graph-status>…</span>
      <span data-graph-count></span>
    </footer>`;
  root.replaceChildren(shell);

  const $ = selector => shell.querySelector(selector);
  const canvas = $("#graph-drawflow");
  const status = $("[data-graph-status]");
  const inspector = $(".graph-inspector");
  const toolbarHost = $("[data-system-toolbar]");
  const paletteHost = $("[data-system-palette]");

  const editor = createDrawflow(canvas);
  const camera = createGraphCamera(editor, canvas);
  const saveState = { generation: 0, revision: 0, dirty: false, applying: false, disposed: false };
  const routeDescriptors = core.kernel.router.list();
  let applyButton = null;
  let restoreButton = null;
  let hydrating = false;
  let selectedDrawflowId = null;
  let mainHistory = null;
  let appliedFingerprint = null;

  function createDrawflow(element) {
    const instance = new Drawflow(element);
    instance.reroute = true;
    instance.start();
    instance.zoom_min = 0.08;
    instance.zoom_max = 1.8;
    instance.zoom_value = 0.08;
    instance.editor_mode = "edit";
    // Drawflow's native pointer pinch competes with GraphCamera and zooms
    // around the origin. All viewport navigation is owned by GraphCamera.
    instance.container.onpointerdown = null;
    instance.container.onpointermove = null;
    instance.container.onpointerup = null;
    instance.container.onpointercancel = null;
    instance.container.onpointerout = null;
    instance.container.onpointerleave = null;
    return instance;
  }

  function component(name, props = {}, children = []) {
    return { kind: "component", component: name, props, children };
  }
  function button(label, variant = "tonal") {
    return component("Button", { label, variant });
  }
  function escape(value) {
    return String(value ?? "").replace(/[&<>"]/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
    }[char]));
  }

  function portTypeClass(type, channel = "data") {
    if (channel === "execution" || type === "ExecutionSignal") return "execution";
    let value = String(type || "");
    // Array<T>, Key<T> and Value<T> are distinct data shapes. Their colour
    // follows the contained value type while the hollow/filled marker signals array shape.
    value = value.replace(/^Array</, "").replace(/^Key</, "").replace(/^Value</, "");
    if (value.endsWith(">")) value = value.slice(0, -1);
    if (/Network|HTTP|AuthorizedRequest|VerifiedObject|PermissionContext/i.test(value)) return "network";
    if (/Transform|File|Filesystem|Path|Payload/i.test(value)) return "storage";
    if (/Audio|Float|Number|Int|Byte|Duration|Time/i.test(value)) return "numeric";
    if (/Bool|Boolean|Flag|Enabled/i.test(value)) return "boolean";
    if (/String|Text|URL|Name/i.test(value)) return "text";
    if (/Render|VDOM|FrameBuffer|Surface|Overlay|Display/i.test(value)) return "render";
    if (/KeyValueObject|Object/i.test(value)) return "object";
    return "other";
  }

  function isArrayPort(item) {
    return isArrayDataType(item.type);
  }

  function portMarkup(list) {
    return (list || []).map(item => {
      const channel = item.channel || "data";
      const category = portTypeClass(item.type, channel);
      const array = isArrayPort(item);
      return '<div class="bk-node-port type-' + category + ' channel-' + channel + (array ? " is-array" : " is-scalar") + '">' +
        '<span class="bk-port-marker" aria-hidden="true"></span>' +
        '<span class="bk-port-name">' + escape(item.name) + '</span>' +
        '<small>' + escape(item.type) + (item.cardinality === "many" ? " · many" : "") + "</small></div>";
    }).join("");
  }

  function localizedLabel(def) {
    if (def.labelCustomized) return def.label;
    return def.i18nKey && i18n.has(def.i18nKey) ? t(def.i18nKey) : def.label;
  }

  function nodeMarkup(def) {
    const route = def.routePath
      ? '<small class="bk-route-label">' + escape(def.routePath) + "</small>" : "";
    const hasNestedField = ["set-container", "repeat-container", "multi-execution"].includes(def.kind);
    // Nested containers render their live child graph only in the popup preview/editor.
    // The old children[] fallback duplicated the same graph as a second list below it.
    const children = hasNestedField ? "" : [...(def.children || []), ...(def.routeChildren || [])]
      .map(child => {
        const label = child.labelCustomized ? child.label :
          child.i18nKey && i18n.has(child.i18nKey) ? t(child.i18nKey) : child.label;
        return '<div class="bk-node-child"><b>' + escape(label) + "</b><small>" +
          escape(child.kind) + (child.branch ? " · " + escape(child.branch) : "") +
          (child.order != null ? " · #" + escape(child.order) : "") +
          (child.owner ? " · " + escape(child.owner) : "") + "</small></div>";
      }).join("");
    const repeat = ["repeat-container", "multi-execution"].includes(def.kind)
      ? '<div class="bk-node-summary">×N · ' + escape(def.multiplicity || "each") + " · " +
        escape(def.outputs?.find(port => (port.channel || "data") !== "execution")?.type || "Array<KeyValueObject<Key<Any>,Value<Any>>>") + "</div>" : "";
    const nestedTitle = def.kind === "set-container" ? t("setField") :
      def.kind === "multi-execution" ? t("multiField") : t("repeatField");
    const nestedSummary = hasNestedField
      ? '<div class="bk-inline-field" data-inline-field="' + escape(def.id) + '">' +
        '<div class="bk-inline-summary"><div class="bk-inline-summary-title"><b>' + escape(nestedTitle) +
        '</b><small data-inline-count="' + escape(def.id) + '">' +
        escape(def.childrenGraph?.nodes?.length ?? 0) + '</small></div>' +
        '<div class="bk-inline-preview" data-inline-preview="' + escape(def.id) + '"></div>' +
        '<button type="button" class="bk-inline-toggle" data-inline-toggle="' + escape(def.id) +
        '" aria-expanded="false"><span aria-hidden="true">↗</span>' + escape(t("openField")) + '</button></div>'
      : "";
    const nested = children ? '<div class="bk-node-children">' + children + "</div>" : "";
    return '<div class="bk-node"><div class="bk-node-header"><b>' + escape(localizedLabel(def)) +
      "</b><small>" + escape(def.kind) + "</small>" + route + "</div>" +
      '<div class="bk-node-port-grid"><div>' + portMarkup(def.inputs) +
      "</div><div>" + portMarkup(def.outputs) + "</div></div>" +
      repeat + nestedSummary + nested + "</div>";
  }

  function annotateDrawflowPorts(instance, element, drawflowId, def) {
    const nodeElement = element.querySelector("#node-" + CSS.escape(String(drawflowId)));
    if (!nodeElement) return;
    nodeElement.classList.toggle(
      "is-disabled",
      def.enabled === false || def.disabled === true
    );
    const groups = [
      { selector: ".inputs .input", ports: def.inputs || [] },
      { selector: ".outputs .output", ports: def.outputs || [] }
    ];
    for (const group of groups) {
      const circles = nodeElement.querySelectorAll(group.selector);
      group.ports.forEach((item, index) => {
        const circle = circles[index];
        if (!circle) return;
        const channel = item.channel || "data";
        const category = portTypeClass(item.type, channel);
        const array = isArrayPort(item);
        circle.classList.add("port-type-" + category, "port-channel-" + channel, array ? "is-array" : "is-scalar");
        circle.style.setProperty("--graph-port-color", "var(--graph-type-" + category + ")");
        circle.dataset.valueType = item.type;
        circle.dataset.channel = channel;
        circle.dataset.array = String(array);
        circle.title = item.name + ": " + item.type + (channel === "execution" ? " · выполнение" : array ? " · массив" : " · одиночное значение");
        circle.setAttribute("aria-label", circle.title);
      });
    }
  }

  function colorizeConnections(instance, element) {
    const raw = instance.export().drawflow.Home.data;
    for (const [fromId, item] of Object.entries(raw)) {
      for (const [outputName, output] of Object.entries(item.outputs || {})) {
        const index = Number(outputName.replace("output_", "")) - 1;
        const port = item.data?.outputs?.[index];
        const category = portTypeClass(port?.type || "", port?.channel || "data");
        for (const connection of output.connections || []) {
          const selector = ".connection.node_out_node-" + CSS.escape(fromId) +
            ".node_in_node-" + CSS.escape(String(connection.node)) + "." +
            outputName + "." + connection.output;
          element.querySelector(selector)?.classList.add("edge-type-" + category);
        }
      }
    }
  }

  function acceptConnection(instance, element, connection) {
    if (hydrating) return true;
    const outputId = String(connection?.output_id ?? connection?.id_output ?? "");
    const inputId = String(connection?.input_id ?? connection?.id_input ?? "");
    const outputClass = connection?.output_class;
    const inputClass = connection?.input_class;
    const raw = instance.export().drawflow.Home.data;
    const validation = validateDrawflowConnection(
      raw[outputId], raw[inputId], outputClass, inputClass
    );
    if (!validation.valid) {
      hydrating = true;
      try {
        instance.removeSingleConnection(outputId, inputId, outputClass, inputClass);
      } finally {
        hydrating = false;
      }
      const reason = validation.reason === "type_mismatch"
        ? (validation.outputType + " ≠ " + validation.inputType)
        : validation.reason;
      status.textContent = t("rejectConnection", { reason });
      return false;
    }
    colorizeConnections(instance, element);
    return true;
  }

  const inlineEditors = new Map();
  const inlineDelegatedRoots = new WeakSet();
  let inlinePositionFrame = 0;
  function refreshOpenInlinePopovers() {
    if (inlinePositionFrame) return;
    inlinePositionFrame = requestAnimationFrame(() => {
      inlinePositionFrame = 0;
      for (const record of inlineEditors.values()) {
        if (record.open) positionInlinePopover(record);
      }
    });
  }
  canvas.addEventListener("wheel", refreshOpenInlinePopovers, { passive: true });
  canvas.addEventListener("pointermove", refreshOpenInlinePopovers, { passive: true });
  window.addEventListener("resize", refreshOpenInlinePopovers);

  function nestedGraphFor(def) {
    if (def.childrenGraph) return def.childrenGraph;
    if (def.kind === "set-container") return createSetContainerGraph();
    if (def.kind === "multi-execution") return createMultiExecutionContainer(def.id).childrenGraph;
    return {
      id: "repeat-field-" + def.id, schemaVersion: 1,
      inputs: [{ name: "item", type: "Any" }],
      outputs: [{ name: "result", type: "Any" }],
      nodes: [], edges: []
    };
  }

  function previewInlineGraph(preview, graph) {
    preview.replaceChildren();
    const nodes = graph.nodes || [];
    if (!nodes.length) {
      const empty = document.createElement("span");
      empty.className = "bk-inline-preview-empty";
      empty.textContent = t("previewEmpty");
      preview.append(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const def of nodes.slice(0, 3)) {
      const block = document.createElement("article");
      block.className = "bk-inline-preview-node";
      block.title = (localizedLabel(def) || def.kind) + " · " + (def.kind || "");
      const heading = document.createElement("header");
      heading.className = "bk-inline-preview-heading";
      const name = document.createElement("b");
      name.textContent = localizedLabel(def) || def.kind;
      const kind = document.createElement("small");
      kind.textContent = def.kind || "";
      heading.append(name, kind);
      const ports = document.createElement("div");
      ports.className = "bk-inline-preview-ports";
      const inputs = (def.inputs || []).filter(port => (port.channel || "data") !== "execution");
      const outputs = (def.outputs || []).filter(port => (port.channel || "data") !== "execution");
      for (const [side, list] of [["in", inputs], ["out", outputs]]) {
        const column = document.createElement("div");
        column.className = "bk-inline-preview-port-column is-" + side;
        for (const port of list.slice(0, 3)) {
          const item = document.createElement("span");
          item.className = "bk-inline-preview-port type-" + portTypeClass(port.type, port.channel || "data") +
            (isArrayPort(port) ? " is-array" : " is-scalar");
          item.textContent = port.name || port.type || "•";
          item.title = (port.name || "") + " · " + (port.type || "");
          column.append(item);
        }
        if (list.length > 3) {
          const more = document.createElement("small");
          more.textContent = "+" + (list.length - 3);
          column.append(more);
        }
        ports.append(column);
      }
      block.append(heading, ports);
      fragment.append(block);
    }
    if (nodes.length > 3) {
      const rest = document.createElement("span");
      rest.className = "bk-inline-preview-more";
      rest.textContent = "+" + (nodes.length - 3);
      rest.title = t("nodeCountShort", { count: nodes.length - 3 });
      fragment.append(rest);
    }
    preview.append(fragment);
  }

  function inlineBounds(graph, host = null) {
    return measureNestedGraphBounds(graph.nodes || [], node => {
      const element = host?.querySelector("#node-" + CSS.escape(String(node.id)));
      return { width: element?.offsetWidth || 280, height: element?.offsetHeight || 180 };
    });
  }

  function positionInlinePopover(record) {
    if (!record.open || !record.trigger?.isConnected || !record.ownerNode?.isConnected) return;
    const triggerRect = record.trigger.getBoundingClientRect();
    const ownerRect = record.ownerNode.getBoundingClientRect();
    const bounds = inlineBounds(record.graph, record.host);
    const nestedViewport = record.parentElement.closest(".bk-inline-viewport");
    const boundaryElement = nestedViewport || shell.querySelector(".graph-canvas") || shell;
    const boundary = boundaryElement.getBoundingClientRect();
    const zoom = record.parentInstance === editor ? camera.getState().zoom : 1;
    const placement = placeNestedField({
      anchorRect: ownerRect,
      triggerRect,
      boundaryRect: boundary,
      contentBounds: bounds,
      zoom
    });
    record.popover.style.width = placement.width + "px";
    record.popover.style.height = placement.height + "px";
    record.popover.style.left = placement.left + "px";
    record.popover.style.top = placement.top + "px";
    record.popover.style.setProperty("--nested-inverse-zoom", String(placement.inverseZoom));
    record.viewport.style.height = Math.max(100, placement.height - 104) + "px";
    record.viewport.style.width = "100%";
    record.host.style.width = bounds.width + "px";
    record.host.style.height = bounds.height + "px";
    const graphPlane = record.host.querySelector(":scope > .drawflow");
    if (graphPlane) {
      graphPlane.style.transform = "translate3d(" + (24 - bounds.left) + "px," +
        (24 - bounds.top) + "px,0)";
      graphPlane.style.transformOrigin = "0 0";
    }
  }

  function closeInlinePopover(record, restoreFocus = false) {
    if (!record?.open) return;
    for (const child of inlineEditors.values()) {
      if (child !== record && record.popover.contains(child.trigger)) {
        closeInlinePopover(child);
      }
    }
    record.open = false;
    record.popover.classList.remove("is-open");
    record.popover.setAttribute("aria-hidden", "true");
    record.trigger?.setAttribute("aria-expanded", "false");
    record.field?.classList.remove("is-expanded");
    record.ownerNode?.classList.remove("has-expanded-nested-field");
    if (restoreFocus && record.trigger?.isConnected) record.trigger.focus();
  }

  function openInlinePopover(record) {
    for (const other of inlineEditors.values()) {
      if (other === record) continue;
      const ancestor = other.popover.contains(record.trigger);
      const descendant = record.popover.contains(other.trigger);
      if (!ancestor && !descendant) closeInlinePopover(other);
    }
    record.open = true;
    positionInlinePopover(record);
    record.popover.classList.add("is-open");
    record.popover.setAttribute("aria-hidden", "false");
    record.trigger?.setAttribute("aria-expanded", "true");
    record.field?.classList.add("is-expanded");
    record.ownerNode?.classList.add("has-expanded-nested-field");
    positionInlinePopover(record);
  }

  function updateInlineParent(parentInstance, parentElement, parentDrawId, childGraph) {
    const parentNode = parentInstance.getNodeFromId(parentDrawId);
    if (!parentNode?.data) return;
    const updated = { ...parentNode.data, childrenGraph: childGraph };
    parentInstance.updateNodeDataFromId(parentDrawId, updated);
    const count = parentElement.querySelector('[data-inline-count="' + CSS.escape(updated.id) + '"]');
    if (count) count.textContent = String(childGraph.nodes.length);
    const preview = parentElement.querySelector('[data-inline-preview="' + CSS.escape(updated.id) + '"]');
    if (preview) previewInlineGraph(preview, childGraph);
    const canvasId = "inline-graph-" + String(updated.id).replace(/[^a-zA-Z0-9_-]/g, "-");
    const record = inlineEditors.get(canvasId);
    if (record) {
      record.graph = childGraph;
      positionInlinePopover(record);
    }
    if (parentInstance !== editor) {
      const owner = [...inlineEditors.values()].find(item => item.editor === parentInstance);
      if (owner?.sync && !owner.syncing) owner.sync();
    }
    const nodeElement = parentElement.querySelector("#node-" + CSS.escape(String(parentDrawId)));
    if (nodeElement) {
      const box = nodeElement.querySelector(".bk-node");
      if (box) {
        box.style.width = "max-content";
        box.style.maxWidth = "none";
      }
    }
  }

  function makeInlinePopover(def, parentInstance, parentElement, parentDrawId, canvasId, graph) {
    const popover = document.createElement("section");
    popover.className = "bk-inline-popover";
    popover.dataset.inlinePopover = def.id;
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", localizedLabel(def) || t("openField"));
    popover.setAttribute("aria-hidden", "true");

    const header = document.createElement("header");
    header.className = "bk-inline-popover-header";
    const title = document.createElement("div");
    title.className = "bk-inline-popover-heading";
    const strong = document.createElement("b");
    strong.textContent = localizedLabel(def) || def.kind;
    const sub = document.createElement("small");
    sub.textContent = t("nestedGraphEditor");
    title.append(strong, sub);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "bk-inline-close";
    close.textContent = "×";
    close.setAttribute("aria-label", t("closeField"));
    header.append(title, close);

    const toolbar = document.createElement("div");
    toolbar.className = "bk-inline-toolbar";
    const addMenu = document.createElement("details");
    addMenu.className = "bk-inline-add-menu";
    const addSummary = document.createElement("summary");
    addSummary.textContent = "+ " + t("addBlock");
    const addItems = document.createElement("div");
    addItems.className = "bk-inline-add-items";
    const choices = [
      ["constant", t("constant")], ["handler", t("handler")],
      ["global-variable", t("globalVariable")], ["local-variable", t("localVariable")],
      ["value-output", t("singleOutput")], ["object-output", t("objectOutput")],
      ["array-output", t("arrayOutput")], ["multi-execution", t("multiExecution")],
      ["set-container", t("setContainer")]
    ];
    for (const [kind, label] of choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.inlineAdd = kind;
      button.dataset.parent = def.id;
      button.textContent = label;
      addItems.append(button);
    }
    addMenu.append(addSummary, addItems);
    const count = document.createElement("span");
    count.className = "bk-inline-popover-count";
    count.textContent = t("nodeCountShort", { count: graph.nodes.length });
    toolbar.append(addMenu, count);

    const viewport = document.createElement("div");
    viewport.className = "bk-inline-viewport";
    const host = document.createElement("div");
    host.className = "bk-inline-canvas";
    host.id = canvasId;
    viewport.append(host);
    popover.append(header, toolbar, viewport);
    const ownerNode = parentElement.querySelector("#node-" + CSS.escape(String(parentDrawId)));
    if (!ownerNode) throw new Error("Nested graph owner node is missing: " + parentDrawId);
    ownerNode.append(popover);

    return { popover, header, close, toolbar, addMenu, viewport, host, graph, ownerNode };
  }

  function disposeInlinePopovers() {
    for (const record of inlineEditors.values()) {
      closeInlinePopover(record);
      record.editor.clear();
      record.popover.remove();
    }
    inlineEditors.clear();
  }

  function mountInlineNestedEditors(parentInstance, parentElement) {
    const raw = parentInstance.export().drawflow.Home.data;
    const nestedRecords = [];
    for (const [drawId, rawNode] of Object.entries(raw)) {
      const def = rawNode.data || {};
      if (!["set-container", "repeat-container", "multi-execution"].includes(def.kind)) continue;
      const canvasId = "inline-graph-" + String(def.id).replace(/[^a-zA-Z0-9_-]/g, "-");
      const field = parentElement.querySelector('[data-inline-field="' + CSS.escape(def.id) + '"]');
      const trigger = field?.querySelector('[data-inline-toggle]');
      const preview = field?.querySelector('[data-inline-preview]');
      if (!field || !trigger || !preview || inlineEditors.has(canvasId)) continue;
      const graph = nestedGraphFor(def);
      previewInlineGraph(preview, graph);
      const shellParts = makeInlinePopover(def, parentInstance, parentElement, drawId, canvasId, graph);
      const childEditor = createDrawflow(shellParts.host);
      childEditor.editor_mode = "edit";
      const record = {
        ...shellParts, editor: childEditor, parentInstance, parentElement,
        parentDrawId: drawId, field, trigger, open: false, def
      };
      inlineEditors.set(canvasId, record);
      loadGraph(childEditor, shellParts.host, graph);

      const sync = () => {
        const exported = exportGraph(childEditor, graph.id || ("nested-" + def.id));
        record.graph = exported;
        updateInlineParent(parentInstance, parentElement, drawId, exported);
        record.popover.classList.add("has-changes");
        markDirty();
        recordHistory(parentInstance, parentInstance === editor ? mainHistory : null);
      };
      record.sync = () => {
        if (record.syncing) return;
        record.syncing = true;
        try { sync(); } finally { record.syncing = false; }
      };
      for (const event of ["nodeCreated", "nodeRemoved", "nodeMoved", "connectionRemoved"]) {
        childEditor.on(event, record.sync);
      }
      childEditor.on("connectionCreated", connection => {
        if (acceptConnection(childEditor, shellParts.host, connection)) record.sync();
      });

      shellParts.close.addEventListener("click", () => closeInlinePopover(record, true));
      shellParts.popover.addEventListener("click", event => {
        const button = event.target.closest("[data-inline-add]");
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        const kind = button.dataset.inlineAdd;
        const childId = "child-" + globalThis.baklavaCrypto.randomUUID().slice(0, 8);
        let factory;
        if (kind === "constant") factory = createConstant(childId);
        else if (kind === "handler") factory = createHandler(childId);
        else if (kind === "global-variable") factory = createGlobalVariable(childId);
        else if (kind === "local-variable") factory = createLocalVariable(childId);
        else if (kind === "value-output") factory = createValueOutput(childId);
        else if (kind === "object-output") factory = createObjectOutput(childId);
        else if (kind === "array-output") factory = createArrayOutput(childId);
        else if (kind === "multi-execution") factory = createMultiExecutionContainer(childId);
        else if (kind === "set-container") factory = createSetContainer(childId);
        else throw new Error("Unsupported inline node kind: " + kind);
        factory = withExecutionPorts(factory);
        const returned = childEditor.addNode(
          factory.id, factory.inputs.length, factory.outputs.length,
          36 + record.graph.nodes.length * 22, 36 + record.graph.nodes.length * 34,
          "bk-drawflow-node " + factory.kind, factory, nodeMarkup(factory)
        );
        const childRaw = childEditor.export().drawflow.Home.data;
        annotateDrawflowPorts(childEditor, shellParts.host,
          String(returned ?? Object.keys(childRaw).at(-1)), factory);
        if (["set-container", "repeat-container", "multi-execution"].includes(factory.kind)) {
          mountInlineNestedEditors(childEditor, shellParts.host);
        }
        shellParts.addMenu.open = false;
        sync();
        positionInlinePopover(record);
      });

      for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "wheel"]) {
        shellParts.popover.addEventListener(type, event => event.stopPropagation(), { passive: type === "wheel" });
      }
      let panState = null;
      shellParts.viewport.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.target.closest(".drawflow-node, .connection, button, summary, input, select")) return;
        panState = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left: shellParts.viewport.scrollLeft,
          top: shellParts.viewport.scrollTop
        };
        shellParts.viewport.classList.add("is-panning");
        shellParts.viewport.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
      });
      shellParts.viewport.addEventListener("pointermove", event => {
        if (!panState || event.pointerId !== panState.pointerId) return;
        shellParts.viewport.scrollLeft = panState.left - (event.clientX - panState.x);
        shellParts.viewport.scrollTop = panState.top - (event.clientY - panState.y);
        event.stopPropagation();
      });
      const stopPanning = event => {
        if (!panState || event.pointerId !== panState.pointerId) return;
        panState = null;
        shellParts.viewport.classList.remove("is-panning");
        event.stopPropagation();
      };
      shellParts.viewport.addEventListener("pointerup", stopPanning);
      shellParts.viewport.addEventListener("pointercancel", stopPanning);
      shellParts.viewport.addEventListener("wheel", event => {
        if (event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          shellParts.viewport.scrollLeft += event.deltaY;
          event.preventDefault();
        }
        event.stopPropagation();
      }, { passive: false });
      shellParts.popover.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeInlinePopover(record, true);
        }
      });
      trigger.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (record.open) closeInlinePopover(record);
        else openInlinePopover(record);
      });
      const stopFromPreview = event => {
        if (event.target.closest("[data-inline-toggle]")) event.stopPropagation();
      };
      field.addEventListener("pointerdown", stopFromPreview);
      field.addEventListener("click", stopFromPreview);
      nestedRecords.push(record);
      const bounds = inlineBounds(graph, shellParts.host);
      shellParts.host.style.width = bounds.width + "px";
      shellParts.host.style.height = bounds.height + "px";
      const graphPlane = shellParts.host.querySelector(":scope > .drawflow");
      if (graphPlane) {
        graphPlane.style.transform = "translate3d(" + (24 - bounds.left) + "px," +
          (24 - bounds.top) + "px,0)";
        graphPlane.style.transformOrigin = "0 0";
      }
      updateInlineParent(parentInstance, parentElement, drawId, graph);
    }

    if (!inlineDelegatedRoots.has(parentElement)) {
      inlineDelegatedRoots.add(parentElement);
      parentElement.addEventListener("click", event => {
        if (event.target.closest(".bk-inline-field")) event.stopPropagation();
      });
    }
  }

  function loadGraph(instance, element, graph) {
    const wasHydrating = hydrating;
    hydrating = true;
    if (instance === editor) disposeInlinePopovers();
    try {
      instance.clear();
      for (const def of graph.nodes || []) {
        const inputs = Array.isArray(def.inputs) ? def.inputs : [];
        const outputs = Array.isArray(def.outputs) ? def.outputs : [];
        const returned = instance.addNode(
          def.id, inputs.length, outputs.length,
          Number(def.x) || 40, Number(def.y) || 40,
          "bk-drawflow-node " + (def.kind || "system"),
          structuredClone({ ...def, inputs, outputs }),
          nodeMarkup({ ...def, inputs, outputs })
        );
        const raw = instance.export().drawflow.Home.data;
        const drawflowId = String(returned ?? Object.keys(raw).at(-1));
        annotateDrawflowPorts(instance, element, drawflowId, { inputs, outputs });
      }
      for (const connection of graph.edges || []) {
        const raw = instance.export().drawflow.Home.data;
        const from = String(Object.entries(raw).find(([, item]) =>
          item.data?.id === connection.from)?.[0] || "");
        const to = String(Object.entries(raw).find(([, item]) =>
          item.data?.id === connection.to)?.[0] || "");
        if (!from || !to) continue;
        instance.addConnection(from, to, "output_" + (connection.output + 1), "input_" + (connection.input + 1));
      }
      colorizeConnections(instance, element);
      mountInlineNestedEditors(instance, element);
    } finally {
      hydrating = wasHydrating;
    }
  }

  function exportGraph(instance, graphId = "visual") {
    const raw = instance.export().drawflow.Home.data;
    const ids = new Map(Object.entries(raw).map(([id, item]) =>
      [id, String(item.data?.id || ("node-" + id))]
    ));
    const nodes = Object.entries(raw).map(([drawId, item]) => {
      const data = structuredClone(item.data || {});
      return {
        ...data,
        id: ids.get(drawId),
        x: Number(item.pos_x) || 0,
        y: Number(item.pos_y) || 0,
        inputs: Array.isArray(data.inputs) ? data.inputs : [],
        outputs: Array.isArray(data.outputs) ? data.outputs : []
      };
    });
    const edges = [];
    for (const [drawId, item] of Object.entries(raw)) {
      for (const [outputName, output] of Object.entries(item.outputs || {})) {
        const outputIndex = Number(outputName.replace("output_", "")) - 1;
        for (const connection of output.connections || []) {
          const to = ids.get(String(connection.node));
          const inputIndex = Number(String(connection.output).replace("input_", "")) - 1;
          if (to) edges.push({
            from: ids.get(drawId), to, output: outputIndex, input: inputIndex,
            channel: item.data?.outputs?.[outputIndex]?.channel || "data"
          });
        }
      }
    }
    return {
      id: graphId,
      schemaVersion: 7,
      generation: saveState.generation,
      nodes,
      edges
    };
  }

  function graphFingerprint(graph) {
    return JSON.stringify({
      schemaVersion: graph.schemaVersion,
      nodes: graph.nodes,
      edges: graph.edges
    });
  }

  function recordHistory(instance, history, graphId = "visual", options = {}) {
    if (hydrating || !history || !instance) return;
    history.record(exportGraph(instance, graphId), options);
  }

  function updateDirtyState() {
    const dirty = appliedFingerprint !== graphFingerprint(exportGraph(editor));
    saveState.dirty = dirty;
    if (applyButton) {
      applyButton.hidden = !dirty;
      applyButton.disabled = saveState.applying;
      applyButton.textContent = t("apply");
    }
    return dirty;
  }

  function updateCount() {
    const raw = editor.export().drawflow.Home.data;
    const edges = Object.values(raw).reduce((sum, item) =>
      sum + Object.values(item.outputs || {}).reduce((count, output) =>
        count + (output.connections || []).length, 0), 0);
    shell.querySelector("[data-graph-count]").textContent =
      t("nodeCount", { nodes: Object.keys(raw).length, edges });
  }

  function markDirty() {
    if (hydrating || saveState.disposed) return;
    saveState.revision++;
    const dirty = updateDirtyState();
    updateCount();
    status.textContent = dirty ? t("notApplied") : t("fitStatus");
  }

  async function applyChanges() {
    if (saveState.applying || !saveState.dirty || saveState.disposed) return;
    saveState.applying = true;
    const revision = saveState.revision;
    applyButton.disabled = true;
    applyButton.textContent = t("applying");
    status.textContent = t("applying");
    try {
      const committedGraph = exportGraph(editor);
      const committedFingerprint = graphFingerprint(committedGraph);
      const result = await core.kernel.router.visualGraphCommit(
        session, committedGraph, saveState.generation
      );
      saveState.generation = result.generation;
      appliedFingerprint = committedFingerprint;
      delete shell.dataset.saveError;
      if (saveState.revision === revision) {
        saveState.dirty = false;
        applyButton.hidden = true;
        status.textContent = t("appliedRuntime", {
          generation: result.generation,
          routerGeneration: result.routerGeneration,
          executionGeneration: result.executionGraphGeneration
        });
      } else {
        updateDirtyState();
        status.textContent = t("previousApplied");
      }
      applyButton.textContent = t("apply");
    } catch (error) {
      applyButton.hidden = false;
      applyButton.textContent = t("apply");
      status.textContent = error.code === "ESTALE"
        ? t("stale")
        : t("applyError", { error: error.message || error.code || error });
      shell.dataset.saveError = error.code || "ERROR";
    } finally {
      saveState.applying = false;
      applyButton.disabled = false;
    }
  }

  function restoreDefaultGraph() {
    const runtimeStatus = core.kernel.router.status();
    const graph = createVisualGraph(routeDescriptors, runtimeStatus);
    applyRuntimeRoutes(graph.nodes, runtimeStatus);
    recordHistory(editor, mainHistory);
    loadGraph(editor, canvas, graph);
    recordHistory(editor, mainHistory);
    camera.fit();
    appliedFingerprint ??= graphFingerprint(exportGraph(editor));
    markDirty();
    recordHistory(editor, mainHistory);
    status.textContent = t("restoreDraft");
  }

  function addNode(kind) {
    const id = kind + "-" + globalThis.baklavaCrypto.randomUUID().slice(0, 8);
    let def;
    if (kind === "set-container") {
      def = createSetContainer(id);
    } else if (kind === "multi-execution") {
      def = createMultiExecutionContainer(id);
    } else if (kind === "array-input") {
      def = {
        id, label: t("arrayInput"), i18nKey: "arrayInput", kind,
        userCreated: true, systemManaged: false,
        inputs: [{ name: "items", type: "Any", cardinality: "many" }],
        outputs: [{ name: "items", type: makeArrayType("Any") }]
      };
    } else if (kind === "global-variable") {
      def = createGlobalVariable(id);
    } else if (kind === "local-variable") {
      def = createLocalVariable(id);
    } else if (kind === "constant") {
      def = createConstant(id);
    } else if (kind === "handler") {
      def = createHandler(id);
    } else if (kind === "value-output") {
      def = createValueOutput(id);
    } else if (kind === "object-output") {
      def = createObjectOutput(id);
    } else if (kind === "array-output") {
      def = createArrayOutput(id);
    } else {
      throw new Error("Unsupported graph node kind: " + kind);
    }
    const center = camera.screenToWorld(canvas.clientWidth / 2, canvas.clientHeight / 2);
    const x = center.x;
    const y = center.y;
    def = withExecutionPorts(def);
    const returned = editor.addNode(
      def.id, def.inputs.length, def.outputs.length, x, y,
      "bk-drawflow-node " + kind, def, nodeMarkup(def)
    );
    const drawflowId = returned ?? Object.keys(editor.export().drawflow.Home.data).at(-1);
    annotateDrawflowPorts(editor, canvas, drawflowId, def);
    mountInlineNestedEditors(editor, canvas);
    markDirty();
    recordHistory(editor, mainHistory);
  }

  function showInspector(drawflowId) {
    inspector.replaceChildren();
    if (drawflowId == null) {
      inspector.textContent = t("chooseNode");
      selectedDrawflowId = null;
      return;
    }
    selectedDrawflowId = String(drawflowId);
    const item = editor.getNodeFromId(selectedDrawflowId)?.data;
    if (!item) {
      inspector.textContent = "—";
      selectedDrawflowId = null;
      return;
    }
    const details = [item.id, item.kind, item.routePath || "", item.multiplicity || ""].filter(Boolean).join(" · ");
    const children = [
      component("Card", {
        title: t("nodeType"),
        subtitle: details,
        body: item.routePath || (item.kind === "set-container" ? t("setField") : "Custom node")
      })
    ];
    const hasNestedField = ["set-container", "repeat-container", "multi-execution"].includes(item.kind);
    const isEnabled = item.enabled !== false && item.disabled !== true;
    children.push(button(isEnabled ? t("disableNode") : t("enableNode"), "tonal"));

    children.push(button(t("deleteNode"), "tonal"));
    const fields = [{ key: "label", label: t("name"), value: item.label || "", inputType: "text" }];
    if (["global-variable", "local-variable"].includes(item.kind)) {
      fields.push(
        { key: "variableName", label: t("variableName"), value: item.variableName || item.id },
        { key: "operation", label: t("operation"), value: item.operation || "read" }
      );
    }
    if (item.kind === "constant") {
      fields.push({
        key: "constantValue", label: t("constantValue"),
        value: JSON.stringify(item.constantValue ?? null, null, 2), inputType: "textarea"
      });
    }
    if (item.kind === "handler") {
      fields.push({ key: "handlerId", label: t("handlerId"), value: item.handlerId || "" });
    }
    if (item.kind === "multi-execution") {
      fields.push(
        { key: "multiplicity", label: t("multiplicity"), value: item.multiplicity || "each" },
        { key: "key", label: t("keyField"), value: item.key || "id" }
      );
    }
    for (const field of fields) {
      children.push(component("TextField", {
        label: field.label, value: field.value, inputType: field.inputType || "text",
        fieldKey: field.key
      }));
    }
    // Text fields are rendered by the same MD3 Expressive system component as
    // every other priv-app setting; only their change handler belongs here.
    core.design.render(component("Column", {}, children), inspector, session).then(() => {
      if (selectedDrawflowId !== String(drawflowId)) return;
      for (const input of inspector.querySelectorAll("[data-graph-field]")) {
        const fieldKey = input.dataset.graphField;
        const update = () => {
          const currentNode = editor.getNodeFromId(selectedDrawflowId);
          if (!currentNode?.data) return;
          const current = { ...currentNode.data };
          if (fieldKey === "constantValue") {
            try {
              current.constantValue = JSON.parse(input.value);
              current.valueType = inferValueType(current.constantValue);
              const output = current.outputs?.find(port => (port.channel || "data") !== "execution");
              if (output) output.type = current.valueType;
              current.inputs = (current.inputs || []).filter(port => port.channel !== "execution");
              current.outputs = (current.outputs || []).filter(port => port.channel !== "execution");
              input.setCustomValidity("");
              annotateDrawflowPorts(editor, canvas, selectedDrawflowId, current);
            } catch {
              input.setCustomValidity(t("invalidConstant"));
              return;
            }
          } else {
            current[fieldKey] = input.value;
            if (fieldKey === "label") current.labelCustomized = true;
          }
          editor.updateNodeDataFromId(selectedDrawflowId, current);
          const title = canvas.querySelector("#node-" + CSS.escape(selectedDrawflowId) + " .bk-node-header b");
          if (title && fieldKey === "label") title.textContent = input.value;
          markDirty();
          recordHistory(editor, mainHistory, "visual", { coalesce: true });
        };
        input.addEventListener("input", update);
        input.addEventListener("change", update);
      }
      const buttons = [...inspector.querySelectorAll('button[data-component="Button"]')];
      const enableButton = buttons[0];
      enableButton?.addEventListener("click", () => {
        const node = editor.getNodeFromId(drawflowId);
        if (!node?.data) return;
        const nextData = {
          ...node.data,
          enabled: !(node.data.enabled !== false && node.data.disabled !== true)
        };
        editor.updateNodeDataFromId(drawflowId, nextData);
        canvas.querySelector("#node-" + CSS.escape(String(drawflowId)))
          ?.classList.toggle("is-disabled", nextData.enabled === false);
        markDirty();
        recordHistory(editor, mainHistory);
        showInspector(drawflowId);
      });
      buttons[1]?.addEventListener("click", () => {
        if (editor.getNodeFromId(drawflowId)) editor.removeNodeId("node-" + drawflowId);
      });
    }).catch(error => {
      status.textContent = t("loadError", { error: error.message || error });
    });
  }

  function onMainCanvasClick(event) {
    // Embedded child Drawflow owns its own block gestures; do not activate the outer canvas.
    if (event.target.closest?.(".bk-inline-field")) event.stopPropagation();
  }

  async function renderSystemChrome() {
    const toolbarTree = component("Column", {}, [
      button(t("apply"), "filled"),
      button(t("restore"), "tonal"),
      button(t("zoomOut"), "text"),
      button(t("zoomReset"), "text"),
      button(t("zoomIn"), "text"),
      button(t("fit"), "text"),
      button(t("paletteToggle"), "tonal")
    ]);
    await core.design.render(toolbarTree, toolbarHost, session);
    const toolbarButtons = [...toolbarHost.querySelectorAll('button[data-component="Button"]')];
    if (toolbarButtons.length !== 7) throw new Error("System design API did not render graph toolbar");
    [applyButton, restoreButton] = toolbarButtons;
    const [zoomOut, zoomReset, zoomIn, fit, paletteToggle] = toolbarButtons.slice(2);
    applyButton.hidden = !saveState.dirty;
    applyButton.disabled = saveState.applying;
    applyButton.classList.add("graph-apply-button");
    restoreButton.classList.add("graph-restore-button");
    applyButton.addEventListener("click", applyChanges);
    restoreButton.addEventListener("click", restoreDefaultGraph);
    zoomOut.addEventListener("click", () => camera.zoomOut());
    zoomReset.addEventListener("click", () => camera.reset());
    zoomIn.addEventListener("click", () => camera.zoomIn());
    fit.addEventListener("click", () => camera.fit());
    paletteToggle.classList.add("graph-palette-toggle");
    paletteToggle.setAttribute("aria-expanded", "false");
    paletteToggle.addEventListener("click", () => {
      const open = shell.classList.toggle("palette-open");
      paletteToggle.setAttribute("aria-expanded", String(open));
    });
    const mainWorkspace = shell.querySelector("[data-main-workspace]");
    mainWorkspace.addEventListener("click", event => {
      if (event.target !== mainWorkspace || !shell.classList.contains("palette-open")) return;
      shell.classList.remove("palette-open");
      paletteToggle.setAttribute("aria-expanded", "false");
    });
    paletteHost.addEventListener("click", event => {
      if (!event.target.closest("button")) return;
      shell.classList.remove("palette-open");
      paletteToggle.setAttribute("aria-expanded", "false");
    });

    const paletteTree = component("Column", {}, [
      component("Card", {
        title: t("paletteTitle"),
        subtitle: t("addToGraph")
      }, [
        button(t("multiExecution")),
        button(t("setContainer")),
        button(t("arrayInput")),
        button(t("globalVariable")),
        button(t("localVariable")),
        button(t("constant")),
        button(t("handler")),
        button(t("singleOutput")),
        button(t("objectOutput")),
        button(t("arrayOutput"))
      ])
    ]);
    await core.design.render(paletteTree, paletteHost, session);
    const paletteButtons = [...paletteHost.querySelectorAll('button[data-component="Button"]')];
    const kinds = [
      "multi-execution", "set-container", "array-input",
      "global-variable", "local-variable", "constant", "handler",
      "value-output", "object-output", "array-output"
    ];
    paletteButtons.forEach((item, index) => {
      item.addEventListener("click", () => addNode(kinds[index]));
    });
  }

  editor.on("nodeSelected", id => showInspector(id));
  editor.on("nodeUnselected", () => showInspector(null));
  editor.on("nodeMoved", () => {
    if (hydrating) return;
    markDirty();
    recordHistory(editor, mainHistory, "visual", { coalesce: true });
  });
  editor.on("nodeRemoved", () => {
    if (hydrating) return;
    showInspector(null);
    markDirty();
    recordHistory(editor, mainHistory);
  });
  editor.on("connectionRemoved", () => {
    if (hydrating) return;
    markDirty();
    recordHistory(editor, mainHistory);
  });
  editor.on("connectionCreated", connection => {
    if (hydrating || !acceptConnection(editor, canvas, connection)) return;
    markDirty();
    recordHistory(editor, mainHistory);
  });
  canvas.addEventListener("click", onMainCanvasClick);

  function restoreHistorySnapshot(instance, element, graph) {
    if (!instance || !graph) return false;
    loadGraph(instance, element, graph);
    colorizeConnections(instance, element);
    refreshCanvasLabels(instance, element);
    showInspector(null);
    markDirty();
    camera.getState();
    updateCount();
    return true;
  }

  function handleHistoryShortcut(event) {
    const target = event.target;
    const editingText = target?.matches?.(
      "input,textarea,select,[contenteditable=true]"
    );
    if (editingText) return false;
    const modifier = event.ctrlKey || event.metaKey;
    if (!modifier) return false;

    const key = String(event.key || "").toLowerCase();
    const undo = key === "z" && !event.shiftKey;
    const redo = key === "y" || (key === "z" && event.shiftKey);
    if (!undo && !redo) return false;

    event.preventDefault();
    event.stopPropagation();
    if (!mainHistory) return true;
    const current = exportGraph(editor);
    const snapshot = undo
      ? mainHistory.undo(current)
      : mainHistory.redo();
    if (snapshot) restoreHistorySnapshot(editor, canvas, snapshot);
    return true;
  }

  const onKeyDown = event => {
    if (event.key === "Escape" && shell.classList.contains("palette-open")) {
      shell.classList.remove("palette-open");
      shell.querySelector(".graph-palette-toggle")?.setAttribute("aria-expanded", "false");
      return;
    }
    if (handleHistoryShortcut(event)) return;
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    if (event.target.matches("input,textarea,[contenteditable=true]")) return;
    const activeEditor = editor;
    const activeCanvas = canvas;
    const selected = activeCanvas.querySelector(".drawflow-node.selected");
    if (selected) {
      event.preventDefault();
      activeEditor.removeNodeId(selected.id);
    }
  };
  document.addEventListener("keydown", onKeyDown);

  function refreshCanvasLabels(instance, element) {
    const raw = instance.export().drawflow.Home.data;
    for (const [drawflowId, record] of Object.entries(raw)) {
      const nodeElement = element.querySelector("#node-" + CSS.escape(drawflowId));
      const content = nodeElement?.querySelector(".drawflow_content_node");
      if (content) content.innerHTML = nodeMarkup(record.data || {});
      annotateDrawflowPorts(instance, element, drawflowId, record.data || {});
    }
    colorizeConnections(instance, element);
    if (instance === editor) {
      inlineEditors.clear();
      mountInlineNestedEditors(instance, element);
    }
  }

  async function refreshLocalizedInterface() {
    await renderSystemChrome();
    shell.querySelector(".graph-heading h2").textContent = t("title");
    shell.querySelector(".graph-heading p").textContent = t("subtitle");
    shell.querySelector(".graph-node-palette > h3").textContent = t("properties");
    refreshCanvasLabels(editor, canvas);
    if (selectedDrawflowId) showInspector(selectedDrawflowId);
    status.textContent = saveState.dirty ? t("notApplied") : t("fitStatus");
  }

  const unsubscribeLocale = i18n.subscribe(() => {
    refreshLocalizedInterface().catch(error => {
      status.textContent = t("loadError", { error: error.message || error });
    });
  });

  async function initialize() {
    try {
      await renderSystemChrome();
      const stored = await core.kernel.router.visualGraphRead(session);
      saveState.generation = stored.generation;
      const runtimeStatus = core.kernel.router.status();
      const currentGraph = createVisualGraph(routeDescriptors, runtimeStatus);
      let graph;
      let migrated = false;
      if (stored.graph) {
        const result = mergeMissingRoutes(stored.graph, currentGraph);
        graph = result.graph;
        migrated = result.migrated === true;
      } else {
        graph = currentGraph;
      }
      applyRuntimeRoutes(graph.nodes, runtimeStatus);
      loadGraph(editor, canvas, graph);
      mainHistory = new GraphHistory(exportGraph(editor));
      camera.fit();
      if (stored.graph && !migrated) {
        appliedFingerprint = graphFingerprint(exportGraph(editor));
      } else if (stored.graph) {
        appliedFingerprint = graphFingerprint(stored.graph);
      }
      if (!stored.graph) {
        const result = await core.kernel.router.visualGraphCommit(
          session, exportGraph(editor), saveState.generation
        );
        saveState.generation = result.generation;
        appliedFingerprint = graphFingerprint(exportGraph(editor));
        status.textContent = t("appliedRuntime", {
          generation: result.generation,
          routerGeneration: result.routerGeneration,
          executionGeneration: result.executionGraphGeneration
        });
      } else if (migrated) {
        markDirty();
        status.textContent = t("migration");
      } else {
        status.textContent = t("applied", { generation: saveState.generation });
      }
    } catch (error) {
      status.textContent = t("loadError", { error: error.message || error });
    }
  }

  initialize();
  return () => {
    saveState.disposed = true;
    mainHistory?.dispose();
    document.removeEventListener("keydown", onKeyDown);
    canvas.removeEventListener("click", onMainCanvasClick);
    camera.dispose();
    canvas.removeEventListener("wheel", refreshOpenInlinePopovers);
    canvas.removeEventListener("pointermove", refreshOpenInlinePopovers);
    window.removeEventListener("resize", refreshOpenInlinePopovers);
    if (inlinePositionFrame) cancelAnimationFrame(inlinePositionFrame);
    unsubscribeLocale();
    editor.clear();
  };
}
