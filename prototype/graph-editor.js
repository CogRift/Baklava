import { validateDrawflowConnection } from "./modules/graph-validation.js";
import { createPrototypeEnvironment } from "./bootstrap.js";

const env = createPrototypeEnvironment();
const session = env.kernel.createSession({
  appId: "com.system.dynarouter.ui",
  uid: "system",
  sandboxMode: "standard"
});

const host = document.querySelector("#drawflow");
const viewButtons = [...document.querySelectorAll("[data-graph-view]")];
const $ = selector => document.querySelector(selector);
let editor = null;
const initialView = location.hash.slice(1);
let activeView = ["visual", "execution", "network"].includes(initialView) ? initialView : "visual";
const graphStates = new Map();

const icons = {
  source: "icon-state",
  window: "icon-window",
  status: "icon-status",
  overlay: "icon-overlay",
  compositor: "icon-compositor",
  display: "icon-display",
  network: "icon-router",
  policy: "icon-settings",
  middleware: "icon-layer",
  driver: "icon-wifi",
  cache: "icon-folder",
  response: "icon-display"
};

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function nodeMarkup(node) {
  const inputs = node.inputs.map(port =>
    `<div class="bk-node-port"><span>${escapeHTML(port.name)}</span><small>${escapeHTML(port.type)}</small></div>`
  ).join("");
  const outputs = node.outputs.map(port =>
    `<div class="bk-node-port"><span>${escapeHTML(port.name)}</span><small>${escapeHTML(port.type)}</small></div>`
  ).join("");
  const settings = node.settingsSummary
    ? `<div class="bk-node-summary">${escapeHTML(node.settingsSummary)}</div>`
    : "";
  return `
    <div class="bk-node" data-node-kind="${escapeHTML(node.kind)}">
      <div class="bk-node-header">
        <span class="bk-node-icon"><svg><use href="#${icons[node.icon] || icons.network}"></use></svg></span>
        <span class="bk-node-title"><b>${escapeHTML(node.label)}</b><small>${escapeHTML(node.subtitle || node.role)}</small></span>
        <span class="bk-node-menu" aria-hidden="true">···</span>
      </div>
      <div class="bk-node-port-grid">
        <div class="bk-node-port-list is-input">${inputs || '<div class="bk-node-empty"></div>'}</div>
        <div class="bk-node-port-list is-output">${outputs || '<div class="bk-node-empty"></div>'}</div>
      </div>
      ${settings}
      <div class="bk-node-footer"><span>${escapeHTML(node.role)}</span><span>${escapeHTML(node.payload || "NodePayload")}</span></div>
    </div>`;
}

function node(id, label, icon, x, y, inputs, outputs, options = {}) {
  return {
    id, label, icon, x, y, inputs, outputs,
    kind: options.kind || "system",
    role: options.role || "mutator",
    subtitle: options.subtitle || "system node",
    payload: options.payload || "reference",
    settings: options.settings || {},
    settingsSummary: options.settingsSummary || ""
  };
}

const visualGraph = {
  id: "visual",
  title: "VisualGraph",
  description: "Исходная последовательная композиция",
  path: "ui.compositor",
  mode: "editable",
  nodes: [
    node("app-state", "App State", "source", 35, 310, [], [{ name: "AppState", type: "AppState" }], { role: "source", subtitle: "system state" }),
    node("window-manager", "Window Manager", "window", 330, 310, [{ name: "AppState", type: "AppState" }], [{ name: "RenderTree", type: "RenderTree" }], { subtitle: "com.system.desktop", settings: { operation: "build-base-render-tree", payload: "reference" } }),
    node("statusbar", "StatusBar", "status", 650, 35, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source", subtitle: "com.system.desktop" }),
    node("compositor-1", "Compositor 1", "compositor", 650, 310, [{ name: "RenderTree", type: "RenderTree" }, { name: "OverlayLayer", type: "OverlayLayer" }], [{ name: "FrameBuffer", type: "FrameBuffer" }], { subtitle: "mutate frame reference", settings: { stage: 1, operation: "composite-in-place", input: "NodePayload ref", output: "same NodePayload ref" } }),
    node("taskbar", "Taskbar", "overlay", 970, 35, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source", subtitle: "com.system.desktop" }),
    node("compositor-2", "Compositor 2", "compositor", 970, 310, [{ name: "FrameBuffer", type: "FrameBuffer" }, { name: "OverlayLayer", type: "OverlayLayer" }], [{ name: "FrameBuffer", type: "FrameBuffer" }], { subtitle: "mutate frame reference", settings: { stage: 2, operation: "composite-in-place", input: "same FrameBuffer reference", output: "same NodePayload ref" } }),
    node("notification-shade", "Notification Shade", "overlay", 1290, 35, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source", subtitle: "com.system.desktop" }),
    node("compositor-3", "Compositor 3", "compositor", 1290, 310, [{ name: "FrameBuffer", type: "FrameBuffer" }, { name: "OverlayLayer", type: "OverlayLayer" }], [{ name: "FrameBuffer", type: "FrameBuffer" }], { subtitle: "mutate frame reference", settings: { stage: 3, operation: "composite-in-place", input: "same FrameBuffer reference", output: "same NodePayload ref" } }),
    node("popup-layer", "Popup Layer", "overlay", 1610, 35, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source", subtitle: "com.system.desktop" }),
    node("compositor-4", "Compositor 4", "compositor", 1610, 310, [{ name: "FrameBuffer", type: "FrameBuffer" }, { name: "OverlayLayer", type: "OverlayLayer" }], [{ name: "FrameBuffer", type: "FrameBuffer" }], { subtitle: "mutate frame reference", settings: { stage: 4, operation: "composite-in-place", input: "same FrameBuffer reference", output: "same NodePayload ref" } }),
    node("display-output", "Display Output", "display", 1930, 310, [{ name: "FrameBuffer", type: "FrameBuffer" }], [], { role: "sink", subtitle: "system display" })
  ],
  edges: [
    ["app-state", "window-manager", 1, 1],
    ["window-manager", "compositor-1", 1, 1],
    ["statusbar", "compositor-1", 1, 2],
    ["compositor-1", "compositor-2", 1, 1],
    ["taskbar", "compositor-2", 1, 2],
    ["compositor-2", "compositor-3", 1, 1],
    ["notification-shade", "compositor-3", 1, 2],
    ["compositor-3", "compositor-4", 1, 1],
    ["popup-layer", "compositor-4", 1, 2],
    ["compositor-4", "display-output", 1, 1]
  ]
};

const executionGraph = {
  id: "execution",
  title: "ExecutionGraph",
  description: "Оптимизированная производная композиция",
  path: "ui.compositor",
  mode: "optimized · derived",
  nodes: [
    node("app-state", "App State", "source", 35, 320, [], [{ name: "AppState", type: "AppState" }], { role: "source" }),
    node("window-manager", "Window Manager", "window", 330, 320, [{ name: "AppState", type: "AppState" }], [{ name: "RenderTree", type: "RenderTree" }]),
    node("statusbar", "StatusBar", "status", 690, 25, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source" }),
    node("taskbar", "Taskbar", "overlay", 690, 185, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source" }),
    node("notification-shade", "Notification Shade", "overlay", 690, 345, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source" }),
    node("popup-layer", "Popup Layer", "overlay", 690, 505, [], [{ name: "OverlayLayer", type: "OverlayLayer" }], { role: "source" }),
    node("mega-compositor", "MegaCompositor", "compositor", 1110, 245,
      [{ name: "RenderTree", type: "RenderTree" }, { name: "Overlay · StatusBar", type: "OverlayLayer" }, { name: "Overlay · Taskbar", type: "OverlayLayer" }, { name: "Overlay · Notifications", type: "OverlayLayer" }, { name: "Overlay · Popup", type: "OverlayLayer" }],
      [{ name: "FrameBuffer", type: "FrameBuffer" }],
      { kind: "optimized", role: "mutator", subtitle: "fused compositor pipeline", settings: { fusedStages: 4, frameMutations: 4, output: "single FrameBuffer reference" } }),
    node("display-output", "Display Output", "display", 1570, 320, [{ name: "FrameBuffer", type: "FrameBuffer" }], [], { role: "sink" })
  ],
  edges: [
    ["app-state", "window-manager", 1, 1],
    ["window-manager", "mega-compositor", 1, 1],
    ["statusbar", "mega-compositor", 1, 2],
    ["taskbar", "mega-compositor", 1, 3],
    ["notification-shade", "mega-compositor", 1, 4],
    ["popup-layer", "mega-compositor", 1, 5],
    ["mega-compositor", "display-output", 1, 1]
  ]
};

function makeNetworkGraph() {
  const status = env.core.network.status();
  const middleware = status.nodes.find(item => item.id === "network.middleware-chain");
  const handlerCount = middleware?.handlers?.length || 0;
  const byId = {
    "network.ingress": node("network.ingress", "Network API", "network", 35, 310, [], [{ name: "NetworkRequest", type: "NetworkRequest" }], { role: "source", subtitle: "core.network.request" }),
    "network.permission-gate": node("network.permission-gate", "Permissions Gate", "policy", 360, 310, [{ name: "NetworkRequest", type: "NetworkRequest" }], [{ name: "AuthorizedRequest", type: "AuthorizedRequest" }], { role: "policy", subtitle: "network.egress · exact origin + method", settings: { denyByDefault: true, scope: ["origin", "method"] } }),
    "network.middleware-chain": node("network.middleware-chain", "Network Middleware", "middleware", 700, 310, [{ name: "AuthorizedRequest", type: "AuthorizedRequest" }], [{ name: "NetworkRequest", type: "NetworkRequest" }], { role: "ordered mutators", subtitle: "VPN · proxy · filters", settings: { handlers: middleware?.handlers || [] }, settingsSummary: handlerCount + " handlers · extension point" }),
    "kernel.network-driver": node("kernel.network-driver", "Kernel Network Driver", "driver", 1040, 310, [{ name: "NetworkRequest", type: "NetworkRequest" }], [{ name: "NetworkResponse", type: "NetworkResponse" }], { role: "transport", subtitle: "HTTPS · redirects denied", settings: { credentials: "omit", redirect: "error", protocols: ["https:"] } }),
    "network.cache": node("network.cache", "Checksum Cache", "cache", 1380, 310, [{ name: "NetworkResponse", type: "NetworkResponse" }], [{ name: "VerifiedObject", type: "VerifiedObject" }], { role: "cache", subtitle: "SHA-256 · LRU quota", settings: status.cache }),
    "network.return": node("network.return", "Application Response", "response", 1720, 310, [{ name: "VerifiedObject", type: "VerifiedObject" }], [], { role: "sink", subtitle: "verified response" })
  };
  return {
    id: "network",
    title: "NetworkGraph",
    description: "Сетевой маршрут ядра и кэш объектов",
    path: "network.egress",
    mode: "capability protected",
    nodes: status.nodes.map(item => byId[item.id]).filter(Boolean),
    edges: [
      ["network.ingress", "network.permission-gate", 1, 1],
      ["network.permission-gate", "network.middleware-chain", 1, 1],
      ["network.middleware-chain", "kernel.network-driver", 1, 1],
      ["kernel.network-driver", "network.cache", 1, 1],
      ["network.cache", "network.return", 1, 1]
    ]
  };
}

const graphDefinitions = {
  visual: visualGraph,
  execution: executionGraph,
  network: makeNetworkGraph()
};

function buildEditor(view, savedState = null) {
  host.replaceChildren();
  editor = new Drawflow(host);
  editor.reroute = true;
  editor.reroute_fix_curvature = true;
  editor.force_first_input = false;
  editor.start();
  editor.editor_mode = view === "visual" ? "edit" : "fixed";
  editor.zoom_min = 0.35;
  editor.zoom_max = 1.5;
  editor.zoom_value = 0.1;
  if (savedState) {
    editor.import(savedState);
  } else {
    const definition = graphDefinitions[view];
    const ids = new Map();
    for (const item of definition.nodes) {
      editor.addNode(
        item.id,
        item.inputs.length,
        item.outputs.length,
        item.x,
        item.y,
        "bk-drawflow-node " + item.kind,
        { ...item, graph: view },
        nodeMarkup(item),
        false
      );
      const data = editor.export().drawflow.Home.data;
      ids.set(item.id, Object.keys(data).at(-1));
    }
    for (const [from, to, outputIndex, inputIndex] of definition.edges) {
      editor.addConnection(ids.get(from), ids.get(to), "output_" + outputIndex, "input_" + inputIndex);
    }
  }
  editor.on("nodeSelected", id => updateInspector(editor.getNodeFromId(id), view));
  editor.on("connectionCreated", connection => {
    const source = editor.getNodeFromId(connection.output_id);
    const target = editor.getNodeFromId(connection.input_id);
    const validation = validateDrawflowConnection(
      source, target, connection.output_class, connection.input_class
    );
    if (!validation.valid) {
      editor.removeSingleConnection(
        connection.output_id, connection.input_id,
        connection.output_class, connection.input_class
      );
      $("#graph-status-message").textContent = validation.reason === "input_already_connected"
        ? "Входной порт принимает только одно соединение"
        : "Несовместимые типы портов";
    } else {
      $("#graph-status-message").textContent = "Соединение: " + validation.type;
    }
    updateCounts(view);
  });
  editor.on("connectionRemoved", () => updateCounts(view));
  editor.on("nodeCreated", () => updateCounts(view));
  editor.on("nodeRemoved", () => updateCounts(view));
  editor.on("nodeMoved", () => updateCounts(view));
  updateCounts(view);
  updateViewChrome(graphDefinitions[view]);
  const first = Object.values(editor.export().drawflow.Home.data)[0];
  if (first) updateInspector(first, view);
}

function updateCounts(view) {
  if (!editor) return;
  const data = editor.export().drawflow.Home.data;
  const nodes = Object.values(data);
  const edges = nodes.reduce((sum, item) => sum + Object.values(item.outputs || {})
    .reduce((count, output) => count + output.connections.length, 0), 0);
  $("#graph-node-count").textContent = nodes.length + " nodes";
  $("#graph-edge-count").textContent = edges + " edges";
  $("#graph-status-message").textContent = view === "execution"
    ? "ExecutionGraph is derived; VisualGraph is unchanged"
    : view === "network" ? "Network route · permission checked before transport" : "VisualGraph · editable source graph";
}

function updateViewChrome(definition) {
  $("#graph-caption-title").textContent = definition.title;
  $("#graph-caption-description").textContent = definition.description;
  $("#graph-path-label").textContent = definition.path;
  $("#graph-mode-label").textContent = definition.mode;
  $("#graph-caption-state").textContent = definition.id === "execution"
    ? "derived · read-only" : definition.id === "network" ? "capability protected" : "editable source graph";
  $("#graph-generation").textContent = "generation " + (viewGeneration(definition.id));
  $("#graph-cache-status").textContent = "Cache " + Math.round(env.core.cache.maxBytes / 1024 / 1024) + " MiB";
  viewButtons.forEach(button => {
    const selected = button.dataset.graphView === definition.id;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-selected", String(selected));
  });
}

function viewGeneration(view) {
  return view === "network" ? env.core.network.status().generation : 1;
}

function renderPorts(container, ports, direction) {
  container.replaceChildren();
  if (!ports.length) {
    const empty = document.createElement("div");
    empty.className = "inspector-empty";
    empty.textContent = "Нет портов";
    container.append(empty);
    return;
  }
  for (const port of ports) {
    const card = document.createElement("div");
    card.className = "inspector-port-card";
    const dot = document.createElement("span");
    dot.className = "inspector-port-dot " + (direction === "output" ? "output-dot" : "input-dot");
    const text = document.createElement("div");
    const name = document.createElement("b");
    name.textContent = port.name;
    const type = document.createElement("small");
    type.textContent = port.type;
    text.append(name, type);
    card.append(dot, text);
    container.append(card);
  }
}

function updateInspector(drawflowNode, view) {
  if (!drawflowNode) return;
  const data = drawflowNode.data || {};
  const inputs = data.inputs || [];
  const outputs = data.outputs || [];
  $("#inspector-node-title").textContent = data.label || drawflowNode.name || "Node";
  const iconUse = $("#inspector-node-icon use");
  if (iconUse) iconUse.setAttribute("href", "#" + (icons[data.icon] || icons.network));
  $("#inspector-node-subtitle").textContent = data.subtitle || data.kind || "system node";
  $("#inspector-node-id").textContent = data.id || drawflowNode.id;
  $("#inspector-node-role").textContent = data.role || "mutator";
  $("#inspector-node-graph").textContent = view;
  $("#inspector-node-execution").textContent = data.execution || "kernel graph";
  $("#inspector-input-count").textContent = String(inputs.length).padStart(2, "0");
  $("#inspector-output-count").textContent = String(outputs.length).padStart(2, "0");
  renderPorts($("#inspector-inputs"), inputs, "input");
  renderPorts($("#inspector-outputs"), outputs, "output");
  const settings = data.settings || {};
  $("#inspector-settings").textContent = typeof data.renderRouterSettings === "function"
    ? data.renderRouterSettings(settings)
    : "Параметры узла доступны в JSON.";
  $("#inspector-settings-mode").textContent = "JSON FALLBACK";
  $("#inspector-json").textContent = JSON.stringify({
    id: data.id || drawflowNode.id,
    graph: view,
    role: data.role || "mutator",
    inputs,
    outputs,
    payload: data.payload || "NodePayload reference",
    settings
  }, null, 2);
}

function switchView(nextView) {
  if (nextView === activeView || !graphDefinitions[nextView]) return;
  if (editor) graphStates.set(activeView, editor.export());
  activeView = nextView;
  history.replaceState(null, "", "#" + nextView);
  buildEditor(activeView, graphStates.get(activeView) || null);
}

viewButtons.forEach(button => button.addEventListener("click", () => switchView(button.dataset.graphView)));

document.querySelectorAll("[data-graph-action]").forEach(button => {
  button.addEventListener("click", () => {
    if (!editor) return;
    switch (button.dataset.graphAction) {
      case "zoom-in": editor.zoom_in(); break;
      case "zoom-out": editor.zoom_out(); break;
      case "fit": editor.zoom_reset(); break;
    }
  });
});

try {
  buildEditor(activeView);
} catch (error) {
  $("#graph-status-message").textContent = "Graph editor error: " + (error?.message || String(error));
  console.error(error);
}
