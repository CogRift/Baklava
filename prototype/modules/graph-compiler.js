import { KernelError } from "./contracts.js";

const COMPILER_VERSION = "baklava.execution-graph/2";

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

/**
 * Build immutable runtime indexes without validating graph semantics.
 * Disconnected wires, wrong types/channels, cardinality conflicts, cycles,
 * missing endpoints and disabled nodes are retained in the source snapshot.
 * Unsafe references are excluded only from indexes and fail at execution.
 */
export function compileExecutionGraph(sourceGraph, {
  generation = sourceGraph?.generation || 0,
  maxNodes = 65_536,
  maxEdges = 131_072,
  maxDepth = 32,
  depth = 0
} = {}) {
  const snapshot = sourceGraph && typeof sourceGraph === "object" && !Array.isArray(sourceGraph)
    ? structuredClone(sourceGraph) : {};
  const sourceNodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
  const sourceEdges = Array.isArray(snapshot.edges) ? snapshot.edges : [];
  if (sourceNodes.length > maxNodes || sourceEdges.length > maxEdges) {
    throw new KernelError("E2BIG", "ExecutionGraph exceeds the runtime resource budget");
  }
  const nodes = [];
  const usedIds = new Set();
  for (let index = 0; index < sourceNodes.length; index++) {
    const source = sourceNodes[index];
    const node = source && typeof source === "object" && !Array.isArray(source)
      ? { ...source } : { kind: "invalid", label: "Unrecognized graph node" };
    let id = typeof node.id === "string" && node.id ? node.id : "__node_" + index;
    if (usedIds.has(id)) id = id + "__duplicate_" + index;
    usedIds.add(id);
    node.id = id;
    node.kind = typeof node.kind === "string" && node.kind ? node.kind : "unknown";
    node.inputs = Array.isArray(node.inputs) ? node.inputs : [];
    node.outputs = Array.isArray(node.outputs) ? node.outputs : [];
    nodes.push(node);
  }
  const graph = {
    ...snapshot,
    id: typeof snapshot.id === "string" ? snapshot.id : "anonymous",
    generation,
    nodes,
    edges: sourceEdges
  };
  const byId = new Map(nodes.map(node => [node.id, node]));
  const dataEdges = [];
  const executionEdges = [];
  const incoming = Object.create(null);
  const outgoing = Object.create(null);
  const execOutgoing = Object.create(null);
  for (const node of nodes) {
    incoming[node.id] = node.inputs.map(() => []);
    outgoing[node.id] = [];
    execOutgoing[node.id] = [];
  }
  for (const edge of sourceEdges) {
    if (!edge || typeof edge !== "object" || Array.isArray(edge) ||
        typeof edge.from !== "string" || typeof edge.to !== "string" ||
        !byId.has(edge.from) || !byId.has(edge.to)) continue;
    if (edge.channel === "execution") {
      executionEdges.push(edge);
      execOutgoing[edge.from].push(edge);
    } else {
      dataEdges.push(edge);
      outgoing[edge.from].push(edge);
      if (Number.isInteger(edge.input) && edge.input >= 0 && incoming[edge.to][edge.input]) {
        incoming[edge.to][edge.input].push(edge);
      }
    }
  }
  const nodePlans = nodes.map(node => Object.freeze({
    id: node.id,
    kind: node.kind,
    enabled: node.enabled !== false && node.disabled !== true,
    inputCount: node.inputs.length,
    outputCount: node.outputs.length,
    dataInputs: Object.freeze(incoming[node.id].map(list => Object.freeze([...list]))),
    dataOutputs: Object.freeze([...outgoing[node.id]]),
    executionOutputs: Object.freeze([...execOutgoing[node.id]]),
    nested: null
  }));
  const nestedPlans = Object.create(null);
  for (const node of nodes) {
    if (node.childrenGraph && typeof node.childrenGraph === "object" && depth + 1 <= maxDepth) {
      try {
        nestedPlans[node.id] = compileExecutionGraph(node.childrenGraph, {
          generation, maxNodes, maxEdges,
          maxDepth, depth: depth + 1
        });
      } catch {
        // A nested plan is optional at compile time. The owning node reports
        // ENOTCONN/ENOSYS only when it is actually executed.
        nestedPlans[node.id] = null;
      }
    } else if (node.childrenGraph && typeof node.childrenGraph === "object") {
      nestedPlans[node.id] = null;
    }
  }
  const fingerprint = JSON.stringify({
    id: graph.id,
    generation,
    nodes: nodes.map(node => node.id),
    edges: sourceEdges.map((edge, index) => edge && typeof edge === "object" ? {
      from: typeof edge.from === "string" ? edge.from : null,
      to: typeof edge.to === "string" ? edge.to : null,
      output: Number.isInteger(edge.output) ? edge.output : null,
      input: Number.isInteger(edge.input) ? edge.input : null,
      channel: typeof edge.channel === "string" ? edge.channel : "data",
      index
    } : { index, malformed: true })
  });
  return Object.freeze({
    format: "baklava.execution-graph",
    compilerVersion: COMPILER_VERSION,
    graphId: graph.id,
    generation,
    schemaVersion: Number(graph.schemaVersion) || 1,
    fingerprint,
    graph: deepFreeze(graph),
    nodes: Object.freeze(nodePlans),
    dataOrder: Object.freeze(nodes.map(node => node.id)),
    executionOrder: Object.freeze(nodes.map(node => node.id)),
    dataEdges: Object.freeze(dataEdges.map(edge => Object.freeze(edge))),
    executionEdges: Object.freeze(executionEdges.map(edge => Object.freeze(edge))),
    dataIncoming: deepFreeze(incoming),
    dataOutgoing: deepFreeze(outgoing),
    executionOutgoing: deepFreeze(execOutgoing),
    nestedPlans: deepFreeze(nestedPlans),
    routerRoutes: Object.freeze(Object.create(null)),
    metrics: Object.freeze({
      nodeCount: nodes.length,
      dataEdgeCount: dataEdges.length,
      executionEdgeCount: executionEdges.length,
      nestedGraphCount: Object.keys(nestedPlans).filter(id => nestedPlans[id]).length,
      routerRouteCount: 0,
      maxDepth: depth
    })
  });
}

export function compileExecutionGraphUnchecked(sourceGraph, options = {}) {
  return compileExecutionGraph(sourceGraph, options);
}

export function isCompiledExecutionGraph(value) {
  return value?.format === "baklava.execution-graph" &&
    value?.compilerVersion === COMPILER_VERSION && value.graph &&
    Array.isArray(value.nodes) && Array.isArray(value.dataOrder);
}

/** Build a plan for every registered route, regardless of topology. */
export function compileVisualRouterExecutionGraph(sourceGraph, {
  generation = sourceGraph?.generation || 0,
  knownRoutes = []
} = {}) {
  if (!sourceGraph || sourceGraph.id !== "visual" ||
      !Array.isArray(sourceGraph.nodes) || !Array.isArray(sourceGraph.edges)) {
    throw new KernelError("EINVAL", "VisualGraph envelope must contain node and edge arrays");
  }
  const routePaths = new Set(knownRoutes.filter(path =>
    typeof path === "string" && path && path !== "ui.design" && path !== "network.egress"
  ));
  for (const node of sourceGraph.nodes) {
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    if (typeof node.routerRoute === "string" && node.routerRoute &&
        node.routerRoute !== "ui.design" && node.routerRoute !== "network.egress") {
      routePaths.add(node.routerRoute);
    }
  }
  // Build route membership and edge buckets once. The previous implementation
  // filtered the complete edge array for every route and then linearly searched
  // the route's node array twice for every candidate edge (O(V*E)).
  const nodesByRoute = new Map();
  const routesByNodeId = new Map();
  for (const node of sourceGraph.nodes) {
    if (!node || typeof node !== "object" || Array.isArray(node) ||
        typeof node.routerRoute !== "string" || !node.routerRoute ||
        node.routerRoute === "ui.design" || node.routerRoute === "network.egress") continue;
    const routePath = node.routerRoute;
    routePaths.add(routePath);
    let included = nodesByRoute.get(routePath);
    if (!included) nodesByRoute.set(routePath, included = []);
    included.push(node);
    if (typeof node.id === "string") {
      let memberships = routesByNodeId.get(node.id);
      if (!memberships) routesByNodeId.set(node.id, memberships = new Set());
      memberships.add(routePath);
    }
  }
  const edgesByRoute = new Map();
  for (const routePath of routePaths) edgesByRoute.set(routePath, []);
  for (const edge of sourceGraph.edges) {
    if (!edge || typeof edge !== "object" || Array.isArray(edge) ||
        typeof edge.from !== "string" || typeof edge.to !== "string") continue;
    const fromRoutes = routesByNodeId.get(edge.from);
    const toRoutes = routesByNodeId.get(edge.to);
    if (!fromRoutes || !toRoutes) continue;
    const [smaller, larger] = fromRoutes.size <= toRoutes.size
      ? [fromRoutes, toRoutes] : [toRoutes, fromRoutes];
    for (const routePath of smaller) {
      if (larger.has(routePath)) edgesByRoute.get(routePath)?.push(edge);
    }
  }

  const routerRoutes = Object.create(null);
  for (const routePath of routePaths) {
    const included = nodesByRoute.get(routePath) || [];
    const source = included.find(node => node.routerEndpoint === true);
    const sink = included.find(node => node.routerResult === true);
    routerRoutes[routePath] = compileExecutionGraph({
      id: "router-route:" + routePath,
      schemaVersion: sourceGraph.schemaVersion || 1,
      generation,
      routePath,
      sourceNodeId: source?.id || null,
      outputNodeId: sink?.id || null,
      nodes: included,
      edges: edgesByRoute.get(routePath) || []
    }, { generation });
  }
  return deepFreeze({
    format: "baklava.visual-router-execution-graph",
    compilerVersion: COMPILER_VERSION,
    generation,
    fingerprint: JSON.stringify({
      generation,
      routes: Object.fromEntries(Object.entries(routerRoutes)
        .map(([path, plan]) => [path, plan.fingerprint]))
    }),
    routerRoutes,
    routeErrors: Object.create(null),
    metrics: Object.freeze({
      routerRouteCount: Object.keys(routerRoutes).length,
      failedRouteCount: 0
    })
  });
}
