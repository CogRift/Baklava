const enabled = node => node && node.enabled !== false && node.disabled !== true;

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

function dataEdges(graph) {
  return (graph?.edges || []).filter(edge =>
    edge && typeof edge === "object" && (edge.channel || "data") === "data"
  );
}

function findDataPath(graph, startId, endId, { includeDisabled = false } = {}) {
  const sourceNodes = graph?.nodes || [];
  const nodes = new Map(sourceNodes
    .filter(node => node && typeof node.id === "string" &&
      (includeDisabled || enabled(node)))
    .map(node => [node.id, node]));
  if (!nodes.has(startId) || !nodes.has(endId)) return null;
  if (!includeDisabled && (!enabled(nodes.get(startId)) || !enabled(nodes.get(endId)))) return null;
  const adjacency = new Map();
  for (const edge of dataEdges(graph)) {
    if (!edge || typeof edge !== "object" ||
        !nodes.has(edge.from) || !nodes.has(edge.to)) continue;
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
    node && node.routePath === routeId && enabled(node)
  );
  if (!nodes.length) return false;
  const source = nodes.find(node => node.kind === "source");
  const sink = nodes.find(node => node.kind === "sink");
  if (!source || !sink) return false;
  const dataPath = findDataPath(graph, source.id, sink.id);
  const executionPath = findDataPath({
    nodes,
    edges: (graph?.edges || []).filter(edge => edge?.channel === "execution")
      .map(edge => ({ ...edge, channel: "data" }))
  }, source.id, sink.id);
  return Boolean(dataPath && executionPath);
}

function compileUiDesign(graph) {
  // Store the route's actual VisualGraph records without deciding whether its
  // edges work. Connectivity and stage contracts are resolved only when the
  // pinned ui.design route is invoked.
  const nodes = (graph?.nodes || [])
    .filter(node => node && node.routePath === "ui.design")
    .map(node => Object.freeze({
      id: node.id,
      kind: node.kind,
      stage: node.stage || null,
      operation: node.operation || null,
      enabled: enabled(node),
      optional: node.optional === true
    }));
  return Object.freeze({
    enabled: true,
    stages: Object.freeze(nodes),
    nodeIds: Object.freeze(nodes.map(node => node.id))
  });
}

function samePortType(left, right) {
  const a = left?.type;
  const b = right?.type;
  return typeof a === "string" && typeof b === "string" &&
    (a === b || a === "Any" || b === "Any");
}

function resolveUiDesignRuntime(graph) {
  const routeNodes = (graph?.nodes || []).filter(node =>
    node && typeof node.id === "string" && node.routePath === "ui.design"
  );
  const ids = new Set(routeNodes.map(node => node.id));
  if (ids.size !== routeNodes.length) {
    return { ready: false, reason: "duplicate_ui_design_node_id", stages: [] };
  }
  const sources = routeNodes.filter(node => node.kind === "source");
  const sinks = routeNodes.filter(node => node.kind === "sink");
  if (sources.length !== 1 || sinks.length !== 1) {
    return { ready: false, reason: "ui_design_requires_one_source_and_one_screen_sink", stages: [] };
  }
  const source = sources[0];
  const sink = sinks[0];
  const routeGraph = {
    nodes: routeNodes,
    edges: (graph?.edges || []).filter(edge => ids.has(edge?.from) && ids.has(edge?.to))
  };
  const path = findDataPath(routeGraph, source.id, sink.id, { includeDisabled: true });
  const executionPath = findDataPath({
    nodes: routeNodes,
    edges: routeGraph.edges.filter(edge => edge?.channel === "execution")
      .map(edge => ({ ...edge, channel: "data" }))
  }, source.id, sink.id, { includeDisabled: true });
  if (!path || !executionPath || path.length !== executionPath.length ||
      path.some((id, index) => id !== executionPath[index])) {
    return { ready: false, reason: "render_data_or_execution_path_disconnected", stages: [] };
  }

  const byId = new Map(routeNodes.map(node => [node.id, node]));
  const stages = path.slice(1, -1).map(id => {
    const node = byId.get(id);
    const operation = node?.stage === "renderer" ? "renderer" :
      node?.stage === "compositor" && node.kind === "compositor-add" ? "compositor-add" :
      node?.stage === "display-effects" && node.operation === "display.effects" ? "display-effects" :
      null;
    return Object.freeze({
      id,
      kind: node?.kind,
      enabled: enabled(node),
      operation,
      optional: node?.optional === true,
      handler: typeof node?.handler === "string" ? node.handler : null,
      inputs: Object.freeze(routeGraph.edges
        .filter(edge => edge?.to === id && (edge.channel || "data") === "data")
        .map(edge => Object.freeze({
          nodeId: edge.from,
          inputIndex: edge.input,
          sourcePortIndex: edge.output
        })))
    });
  });

  const renderers = stages.filter(stage => stage.operation === "renderer");
  const compositors = stages.filter(stage => stage.operation === "compositor-add");
  const effectStages = stages.filter(stage => stage.operation === "display-effects");
  const unsupported = stages.find(stage => stage.operation === null);
  const disabledRequired = stages.find(stage => !stage.enabled && !stage.optional);
  const renderer = renderers[0];
  const compositor = compositors[0];
  const effects = effectStages[0];
  let contractError = null;

  if (renderers.length !== 1 || compositors.length !== 1 || effectStages.length !== 1) {
    contractError = "ui_design_requires_renderer_compositor_and_display_effects";
  } else if (unsupported) {
    contractError = "unsupported_render_stage:" + unsupported.id;
  } else if (disabledRequired) {
    contractError = "required_render_stage_disabled:" + disabledRequired.id;
  } else if (!(path.indexOf(renderer.id) < path.indexOf(compositor.id) &&
      path.indexOf(compositor.id) < path.indexOf(effects.id))) {
    contractError = "ui_design_stage_order_invalid";
  }

  const edgeExists = (from, to, output, input, channel = "data") =>
    routeGraph.edges.some(edge => edge.from === from && edge.to === to &&
      edge.output === output && edge.input === input &&
      (edge.channel || "data") === channel);
  const port = (nodeId, direction, index) =>
    byId.get(nodeId)?.[direction]?.[index];

  if (!contractError) {
    const baseEdge = compositor.inputs.find(input => input.inputIndex === 0);
    const additionEdge = compositor.inputs.find(input => input.inputIndex === 1);
    const baseNode = baseEdge && byId.get(baseEdge.nodeId);
    const rendererOutput = port(renderer.id, "outputs", 0);
    const compositorBaseInput = port(compositor.id, "inputs", 0);
    const compositorAdditionInput = port(compositor.id, "inputs", 1);
    const compositorOutput = port(compositor.id, "outputs", 0);
    const effectsInput = port(effects.id, "inputs", 0);
    const effectsOutput = port(effects.id, "outputs", 0);
    const sinkInput = port(sink.id, "inputs", 0);
    const sourceOutput = port(source.id, "outputs", 0);

    const validBase = baseEdge && baseNode?.kind === "constant" &&
      baseNode.constantValue?.kind === "RenderObject" &&
      samePortType(port(baseNode.id, "outputs", baseEdge.sourcePortIndex), compositorBaseInput);
    const validAddition = additionEdge?.nodeId === renderer.id &&
      edgeExists(renderer.id, compositor.id, additionEdge.sourcePortIndex,
        additionEdge.inputIndex) &&
      samePortType(rendererOutput, compositorAdditionInput);
    const validEffects = effects.inputs.length === 1 &&
      effects.inputs[0].nodeId === compositor.id &&
      edgeExists(compositor.id, effects.id, effects.inputs[0].sourcePortIndex,
        effects.inputs[0].inputIndex) &&
      samePortType(compositorOutput, effectsInput) &&
      effectsOutput?.type === "DisplayFrame" && sinkInput?.type === "DisplayFrame";
    const validEntry = sourceOutput?.type === "SemanticVDOM" &&
      port(renderer.id, "inputs", 0)?.type === "SemanticVDOM" &&
      routeGraph.edges.some(edge => edge.from === source.id && edge.to === renderer.id &&
        (edge.channel || "data") === "data" &&
        samePortType(port(source.id, "outputs", edge.output), port(renderer.id, "inputs", edge.input)));
    if (!validBase || !validAddition || !validEffects || !validEntry) {
      contractError = "ui_design_port_or_compositor_input_contract_invalid";
    }
  }

  if (contractError) return { ready: false, reason: contractError, stages };
  return {
    ready: true,
    reason: null,
    sourceId: source.id,
    sinkId: sink.id,
    stages
  };
}

function resolveNetworkRuntime(graph) {
  const requiredIds = [
    "network-api", "network-permission-check", "network-splitter",
    "network-cache-lookup", "network-middleware", "network-driver",
    "network-cache-commit", "network-response", "network-denied"
  ];
  const byId = new Map((graph?.nodes || [])
    .filter(node => node && typeof node.id === "string")
    .map(node => [node.id, node]));
  const required = requiredIds.map(id => byId.get(id));
  const links = [
    ["network-api", "network-splitter", 0, 0],
    ["network-api", "network-permission-check", 1, 0],
    ["network-permission-check", "network-splitter", 0, 1],
    ["network-splitter", "network-cache-lookup", 0, 0],
    ["network-cache-lookup", "network-middleware", 0, 0],
    ["network-middleware", "network-driver", 0, 0],
    ["network-driver", "network-cache-commit", 0, 0],
    ["network-cache-commit", "network-response", 0, 0],
    ["network-splitter", "network-denied", 1, 0]
  ];
  const connected = links.every(([from, to, output, input]) =>
    dataEdges(graph).some(edge =>
      edge && edge.from === from && edge.to === to &&
      edge.output === output && edge.input === input
    )
  );
  const executionLinks = [
    ["network-api", "network-permission-check", null],
    ["network-permission-check", "network-splitter", null],
    ["network-splitter", "network-cache-lookup", "true"],
    ["network-cache-lookup", "network-middleware", null],
    ["network-middleware", "network-driver", null],
    ["network-driver", "network-cache-commit", null],
    ["network-cache-commit", "network-response", null],
    ["network-splitter", "network-denied", "false"]
  ];
  const executionConnected = executionLinks.every(([from, to, branch]) =>
    (graph?.edges || []).some(edge =>
      edge && edge.channel === "execution" && edge.from === from && edge.to === to &&
      (branch === null || edge.branch === branch)
    )
  );

  const path = findDataPath(graph, "network-splitter", "network-response", {
    includeDisabled: true
  });
  const stageNodes = path
    ? path.slice(1, -1).map(id => byId.get(id)).filter(Boolean)
    : [];
  const stages = stageNodes.map(node => Object.freeze({
    id: node.id,
    operation: node.operation || null,
    enabled: enabled(node),
    optional: node.optional === true
  }));
  const expectedOrder = ["cache.lookup", "middleware", "transport", "cache.commit"];
  const orderValid = stages.length === expectedOrder.length &&
    stages.every((stage, index) => stage.operation === expectedOrder[index]);
  const mandatoryReady = required.every(node =>
    node && (node.id === "network-middleware" || enabled(node))
  );
  const splitter = byId.get("network-splitter");
  const dataInputs = Array.isArray(splitter?.inputs)
    ? splitter.inputs.filter(port => (port?.channel || "data") === "data") : [];
  const dataOutputs = Array.isArray(splitter?.outputs)
    ? splitter.outputs.filter(port => (port?.channel || "data") === "data") : [];
  const typesMatch = dataInputs[0]?.type === "Any" &&
    dataInputs[1]?.type === "Boolean" &&
    dataOutputs[0]?.name === "true" && dataOutputs[1]?.name === "false";
  const ready = mandatoryReady && connected && executionConnected &&
    Boolean(path) && orderValid && typesMatch;

  const diagnostic = ready ? null :
    !mandatoryReady ? "network_required_node_disabled" :
    !connected ? "network_data_route_disconnected" :
    !executionConnected ? "network_execution_route_disconnected" :
    !path ? "network_true_branch_disconnected" :
    !orderValid ? "network_stage_order_invalid" :
    "network_permission_splitter_contract_invalid";
  return Object.freeze({
    enabled: true,
    runtimeReady: ready,
    diagnostic,
    reason: diagnostic,
    nodeIds: Object.freeze(path || []),
    stages: Object.freeze(stages)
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
  for (const routePath of new Set(graph.nodes
    .filter(node => node && typeof node === "object")
    .map(node => node.routePath).filter(Boolean))) {
    routes[routePath] = Object.freeze({ enabled: true });
  }
  routes["ui.design"] = compileUiDesign(graph);
  routes["network.egress"] = Object.freeze({ enabled: true, stages: Object.freeze([]) });
  routes["audio.out.speaker"] ||= Object.freeze({ enabled: true });
  routes["fs.io.transform"] ||= Object.freeze({ enabled: true });
  const snapshot = deepFreeze(structuredClone(graph));
  return Object.freeze({
    source: "VisualGraph",
    generation,
    schemaVersion: graph.schemaVersion || 1,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    graph: snapshot,
    routes: Object.freeze(routes),
    uiDesign: routes["ui.design"],
    network: routes["network.egress"]
  });
}

/** Resolve the network DAG only when network.egress is invoked or inspected. */
export function inspectNetworkRuntime(visualGraphPlan) {
  if (!visualGraphPlan?.graph) {
    return Object.freeze({ enabled: false, runtimeReady: false,
      reason: "network_graph_plan_missing", stages: Object.freeze([]) });
  }
  return resolveNetworkRuntime(visualGraphPlan.graph);
}

export async function executeUiDesignPlan(plan, input, operations) {
  const ui = resolveUiDesignRuntime(plan?.graph);
  if (!ui.ready) {
    const error = new Error("UI design route is unavailable: " + (ui.reason || "no_active_visual_graph"));
    error.code = "ENOTCONN";
    throw error;
  }
  let value = input;
  let rendered = false;
  const completed = ["ui.api"];
  for (const stage of ui.stages) {
    if (!stage.enabled) {
      if (stage.optional) continue;
      const error = new Error("Required UI design stage is disabled: " + stage.id);
      error.code = "ENOTCONN";
      throw error;
    }
    switch (stage.operation) {
      case "renderer":
        value = await operations.render(value, stage);
        rendered = true;
        completed.push("renderer");
        break;
      case "effects":
        if (rendered) {
          value = await operations.effects(value, stage);
          completed.push("effects.handler");
        }
        break;
      case "compositor-add":
        if (rendered) {
          const base = await operations.compositorBase(stage, plan.graph);
          value = await operations.compositorAdd(base, value, stage, {
            completedStages: Object.freeze([...completed])
          });
          completed.push("compositor.add");
        }
        break;
      case "display-effects":
        if (!value?.composited || value?.renderObject?.kind !== "RenderObject") {
          const error = new Error("Display Effects requires the completed Compositor RenderObject");
          error.code = "EINVAL";
          throw error;
        }
        value = await operations.effects(value, stage);
        completed.push("display.effects");
        break;
      default: {
        const error = new Error("UI design graph stage has no runtime implementation: " + stage.id);
        error.code = "ENOSYS";
        throw error;
      }
    }
  }
  if (!rendered || !completed.includes("compositor.add") ||
      !completed.includes("display.effects") || value?.kind !== "DisplayFrame") {
    const error = new Error("UI design graph did not produce a post-effect DisplayFrame");
    error.code = "ENOTCONN";
    throw error;
  }
  return value;
}
