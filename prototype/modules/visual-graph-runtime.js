const enabled = node => node && node.enabled !== false && node.disabled !== true;

function dataEdges(graph) {
  return (graph?.edges || []).filter(edge => (edge.channel || "data") === "data");
}

function findDataPath(graph, startId, endId, { includeDisabled = false } = {}) {
  const sourceNodes = graph?.nodes || [];
  const nodes = new Map(sourceNodes
    .filter(node => includeDisabled || enabled(node))
    .map(node => [node.id, node]));
  if (!nodes.has(startId) || !nodes.has(endId)) return null;
  if (!includeDisabled && (!enabled(nodes.get(startId)) || !enabled(nodes.get(endId)))) return null;
  const adjacency = new Map();
  for (const edge of dataEdges(graph)) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge.to);
  }
  const queue = [startId];
  const parent = new Map([[startId, null]]);
  while (queue.length) {
    const current = queue.shift();
    if (current === endId) {
      const path = [];
      let cursor = endId;
      while (cursor !== null) {
        path.push(cursor);
        cursor = parent.get(cursor);
      }
      return path.reverse();
    }
    for (const next of adjacency.get(current) || []) {
      if (parent.has(next)) continue;
      parent.set(next, current);
      queue.push(next);
    }
  }
  return null;
}

function routeConnected(graph, routeId) {
  const nodes = (graph?.nodes || []).filter(node =>
    node.routePath === routeId && enabled(node)
  );
  if (!nodes.length) return false;
  const source = nodes.find(node => node.kind === "source");
  const sink = nodes.find(node => node.kind === "sink");
  return Boolean(source && sink && findDataPath(graph, source.id, sink.id));
}

function compileUiDesign(graph) {
  const container = graph?.nodes?.find(node =>
    node.id === "window-render-group" && enabled(node) &&
    node.kind === "repeat-container"
  );
  const field = container?.childrenGraph;
  const path = field
    ? findDataPath(field, "window-ui-api", "window-object-output", { includeDisabled: true })
    : null;
  if (!path || !enabled(container) ||
      !enabled(field.nodes.find(node => node.id === "window-ui-api")) ||
      !enabled(field.nodes.find(node => node.id === "window-object-output"))) {
    return Object.freeze({
      enabled: false,
      reason: "render_path_disconnected",
      nodeIds: Object.freeze([]),
      stages: Object.freeze([])
    });
  }
  const nodes = new Map(field.nodes.map(node => [node.id, node]));
  const stages = path.slice(1, -1).map(id => nodes.get(id)).filter(Boolean);
  return Object.freeze({
    enabled: true,
    reason: null,
    nodeIds: Object.freeze(path),
    stages: Object.freeze(stages.map(node => Object.freeze({
      id: node.id,
      kind: node.kind,
      enabled: enabled(node),
      operation: node.stage === "renderer" ? "renderer" :
        node.stage === "handler" ? "effects" :
        node.kind === "compositor-add" ? "compositor-add" :
        node.id === "window-renderer" ? "renderer" :
        node.id === "window-effects" ? "effects" : "passthrough",
      inputs: Object.freeze((field.edges || [])
        .filter(edge => edge.to === node.id && (edge.channel || "data") === "data")
        .map(edge => Object.freeze({
          nodeId: edge.from,
          inputIndex: edge.input,
          sourcePortIndex: edge.output
        }))),
      optional: node.optional === true
    })))
  });
}

function compileNetwork(graph) {
  const requiredIds = [
    "network-api", "network-permission-check", "network-splitter",
    "net-core", "network-response", "network-denied"
  ];
  const byId = new Map((graph?.nodes || []).map(node => [node.id, node]));
  const required = requiredIds.map(id => byId.get(id));
  const links = [
    ["network-api", "network-splitter", 0, 0],
    ["network-api", "network-permission-check", 1, 0],
    ["network-permission-check", "network-splitter", 0, 1],
    ["network-splitter", "net-core", 0, 0],
    ["network-splitter", "network-denied", 1, 0],
    ["net-core", "network-response", 0, 0]
  ];
  const connected = links.every(([from, to, output, input]) =>
    dataEdges(graph).some(edge =>
      edge.from === from && edge.to === to &&
      edge.output === output && edge.input === input
    )
  );
  const splitter = byId.get("network-splitter");
  const dataInputs = splitter?.inputs?.filter(port => (port.channel || "data") === "data") || [];
  const dataOutputs = splitter?.outputs?.filter(port => (port.channel || "data") === "data") || [];
  const typesMatch = dataInputs[0]?.type === "Any" &&
    dataInputs[1]?.type === "Boolean" &&
    dataOutputs[0]?.name === "true" && dataOutputs[1]?.name === "false";
  return Object.freeze({
    enabled: required.every(enabled) && connected && typesMatch,
    reason: required.every(enabled) && connected && typesMatch ? null : "network_graph_incomplete"
  });
}

/**
 * Compiles the single editable VisualGraph into a read-only runtime plan.
 * This is intentionally tolerant: incomplete routes are marked unavailable
 * and fail closed at the affected service boundary; they do not crash the OS.
 */
export function compileVisualGraph(graph, generation = graph?.generation || 0) {
  if (!graph || graph.id !== "visual" || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError("VisualGraph envelope is invalid");
  }
  const routes = Object.create(null);
  routes["ui.design"] = compileUiDesign(graph);
  routes["network.egress"] = compileNetwork(graph);
  routes["audio.out.speaker"] = Object.freeze({
    enabled: routeConnected(graph, "audio.out.speaker"),
    reason: routeConnected(graph, "audio.out.speaker") ? null : "audio_route_disconnected"
  });
  routes["fs.io.transform"] = Object.freeze({
    enabled: routeConnected(graph, "fs.io.transform"),
    reason: routeConnected(graph, "fs.io.transform") ? null : "filesystem_route_disconnected"
  });

  for (const routePath of new Set(graph.nodes.map(node => node.routePath).filter(Boolean))) {
    if (Object.hasOwn(routes, routePath)) continue;
    routes[routePath] = Object.freeze({
      enabled: routeConnected(graph, routePath),
      reason: routeConnected(graph, routePath) ? null : "system_route_disconnected"
    });
  }

  return Object.freeze({
    source: "VisualGraph",
    generation,
    schemaVersion: graph.schemaVersion || 1,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    routes: Object.freeze(routes),
    uiDesign: routes["ui.design"],
    network: routes["network.egress"]
  });
}

export async function executeUiDesignPlan(plan, input, operations) {
  const ui = plan?.uiDesign;
  if (!ui?.enabled) {
    return operations.raw(input, { reason: ui?.reason || "no_active_visual_graph" });
  }
  let value = input;
  let rendered = false;
  for (const stage of ui.stages) {
    if (!stage.enabled) continue;
    switch (stage.operation) {
      case "renderer":
        value = await operations.render(value, stage);
        rendered = true;
        break;
      case "effects":
        if (rendered) value = await operations.effects(value, stage);
        break;
      case "compositor-add":
        if (rendered) {
          const base = await operations.compositorBase(stage);
          value = await operations.compositorAdd(base, value, stage);
        }
        break;
      default:
        // Unknown/optional graph nodes are no-op pass-through until their
        // owning priv-app registers an implementation.
        break;
    }
  }
  return rendered ? value : operations.raw(input, { reason: "renderer_disabled" });
}
