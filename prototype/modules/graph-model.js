import {
  inferValueType, makeArrayType, makeKeyType, makeObjectType, makeValueType,
  isDataTypeAssignable
} from "./graph-types.js";

const port = (name, type, cardinality = "one", channel = "data") => ({
  name, type, cardinality, channel
});
const execPort = (name, cardinality = "many") => port(name, "ExecutionSignal", cardinality, "execution");

const node = (id, label, kind, x, y, inputs = [], outputs = [], extra = {}) => ({
  id, label, kind, x, y, inputs, outputs, i18nKey: "nodes." + id, systemManaged: true, ...extra
});

export function withExecutionPorts(definition) {
  const result = structuredClone(definition);
  result.inputs ||= [];
  result.outputs ||= [];
  if (result.executionMode === "none" || result.kind === "constant") {
    result.inputs = result.inputs.filter(item => item.channel !== "execution");
    result.outputs = result.outputs.filter(item => item.channel !== "execution");
    return result;
  }
  const inputEndpoint = ["source", "constant", "container-input"].includes(result.kind);
  const outputEndpoint = [
    "sink", "container-output", "value-output", "object-output", "array-output"
  ].includes(result.kind);
  // Source endpoints start execution; sink endpoints terminate it. Intermediate
  // nodes carry both activation input and output on the dedicated signal channel.
  if (!inputEndpoint && !result.inputs.some(item => item.channel === "execution")) {
    result.inputs.push(execPort("▶"));
  }
  if (!outputEndpoint && !result.outputs.some(item => item.channel === "execution")) {
    result.outputs.push(execPort("▶"));
  }
  return result;
}

function appendExecutionEdges(nodes, edges, chain) {
  const byId = new Map(nodes.map(item => [item.id, item]));
  for (const [fromId, toId, branch = null] of chain) {
    const from = byId.get(fromId);
    const to = byId.get(toId);
    if (!from || !to) continue;
    const output = branch
      ? from.outputs.findIndex(item => item.channel === "execution" && item.name === branch)
      : from.outputs.findIndex(item => item.channel === "execution");
    const input = to.inputs.findIndex(item => item.channel === "execution");
    if (output >= 0 && input >= 0) {
      edges.push({ from: fromId, to: toId, output, input, channel: "execution", branch });
    }
  }
}

export function createSetContainerGraph() {
  const rawNodes = [
    node("container-object-input", "Входящий объект", "container-input", 40, 150, [], [
      port("object", makeObjectType("Any", "Any"))
    ]),
    node("container-key", "Передатчик key", "value-transmitter", 330, 45, [
      port("object", makeObjectType("Any", "Any"))
    ], [port("key", makeKeyType("Any"))], { valueField: "key" }),
    node("container-value", "Передатчик value", "value-transmitter", 330, 255, [
      port("object", makeObjectType("Any", "Any"))
    ], [port("value", makeValueType("Any"))], { valueField: "value" }),
    node("container-result", "Формирование результата", "result-node", 640, 130, [
      port("key", makeKeyType("Any")), port("value", makeValueType("Any"))
    ], [port("object", makeObjectType("Any", "Any"))]),
    node("container-object-output", "Результат(ы) · выход", "container-output", 950, 130, [
      port("objects", makeObjectType("Any", "Any"), "many")
    ], [port("object", makeObjectType("Any", "Any"))])
  ];
  const nodes = rawNodes.map(withExecutionPorts);
  const edges = [
    { from: "container-object-input", to: "container-key", output: 0, input: 0, channel: "data" },
    { from: "container-object-input", to: "container-value", output: 0, input: 0, channel: "data" },
    { from: "container-key", to: "container-result", output: 0, input: 0, channel: "data" },
    { from: "container-value", to: "container-result", output: 0, input: 1, channel: "data" },
    { from: "container-result", to: "container-object-output", output: 0, input: 0, channel: "data" }
  ];
  appendExecutionEdges(nodes, edges, [
    ["container-object-input", "container-key"],
    ["container-key", "container-value"],
    ["container-value", "container-result"],
    ["container-result", "container-object-output"]
  ]);
  return {
    id: "set-container-inner",
    schemaVersion: 4,
    inputs: [{ name: "object", type: makeObjectType("Any", "Any") }],
    outputs: [{ name: "object", type: makeObjectType("Any", "Any") }],
    outputNodeId: "container-object-output",
    nodes, edges
  };
}

export function createSetContainer(id, x = 420, y = 420) {
  return withExecutionPorts(node(id, "Контейнер множества", "set-container", x, y,
    [port("object", makeObjectType("Any", "Any"))],
    [port("object", makeObjectType("Any", "Any"))],
    {
      i18nKey: "setContainer",
      systemManaged: false,
      userCreated: true,
      field: {
        kind: "nested-graph",
        title: "Поле множества",
        inputType: "KeyValueObject",
        outputType: "KeyValueObject"
      },
      childrenGraph: createSetContainerGraph()
    }
  ));
}

function addExecutionPorts(definitions) {
  return definitions.map(withExecutionPorts);
}

export function createMultiExecutionFieldGraph() {
  const input = withExecutionPorts(node(
    "multi-field-input", "Элемент массива", "container-input", 60, 170,
    [], [port("item", makeObjectType("Any", "Any"))]
  ));
  const output = withExecutionPorts(node(
    "multi-field-output", "Одиночный вывод", "value-output", 640, 170,
    [port("value", makeValueType("Any"))], []
  ));
  return {
    id: "multi-execution-field",
    schemaVersion: 7,
    inputs: [{ name: "item", type: makeObjectType("Any", "Any") }],
    outputs: [{ name: "result", type: makeValueType("Any") }],
    outputNodeId: output.id,
    nodes: [input, output],
    edges: [
      { from: input.id, to: output.id, output: 0, input: 0, channel: "data" },
      { from: input.id, to: output.id, output: 1, input: 1, channel: "execution" }
    ]
  };
}

export function createMultiExecutionContainer(id, x = 420, y = 420, options = {}) {
  const mode = ["each", "ordered", "keyed"].includes(options.multiplicity)
    ? options.multiplicity : "each";
  return withExecutionPorts(node(
    id, "Мультивыполнение", "multi-execution", x, y,
    [port("items", makeArrayType(makeObjectType("Any", "Any")))],
    [port("results", makeArrayType(makeObjectType("String", "Any")))],
    {
      i18nKey: "multiExecution",
      systemManaged: false,
      userCreated: true,
      multiplicity: mode,
      iterate: makeArrayType(makeObjectType("Any", "Any")),
      key: options.key || "id",
      childrenGraph: options.childrenGraph || createMultiExecutionFieldGraph(),
      field: {
        kind: "nested-graph",
        title: "Поле мультивыполнения",
        inputType: "KeyValueObject",
        outputType: "KeyValueObject"
      }
    }
  ));
}

export function createGlobalVariable(id, x = 420, y = 420, name = "globalObject") {
  return withExecutionPorts(node(
    id, "Глобальная переменная", "global-variable", x, y,
    [port("value", makeObjectType("Any", "Any"))], [port("value", makeObjectType("Any", "Any"))],
    {
      variableName: name,
      systemManaged: false,
      userCreated: true,
      operation: "read",
      scope: "global",
      i18nKey: "globalVariable"
    }
  ));
}

export function createLocalVariable(id, x = 420, y = 420, name = "localObject") {
  return withExecutionPorts(node(
    id, "Локальная переменная", "local-variable", x, y,
    [port("value", makeObjectType("Any", "Any"))], [port("value", makeObjectType("Any", "Any"))],
    {
      variableName: name,
      systemManaged: false,
      userCreated: true,
      operation: "read",
      scope: "local",
      i18nKey: "localVariable"
    }
  ));
}

export function createConstant(id, x = 420, y = 420, value = {}) {
  const type = inferValueType(value);
  return withExecutionPorts(node(
    id, "Константа", "constant", x, y, [],
    [port("value", type)],
    {
      constantValue: value,
      systemManaged: false,
      userCreated: true,
      valueType: type,
      executionMode: "none",
      i18nKey: "constant"
    }
  ));
}

export function createValueOutput(id, x = 760, y = 180, valueType = "Value<Any>") {
  return withExecutionPorts(node(
    id, "Одиночный вывод", "value-output", x, y,
    [port("value", valueType)], [],
    { userCreated: true, systemManaged: false, outputShape: "single-value", i18nKey: "valueOutput" }
  ));
}

export function createObjectOutput(id, x = 760, y = 180, objectType = makeObjectType("Any", "Any")) {
  return withExecutionPorts(node(
    id, "Вывод объекта", "object-output", x, y,
    [port("object", objectType)], [],
    { userCreated: true, systemManaged: false, outputShape: "key-value-object", i18nKey: "objectOutput" }
  ));
}

export function createArrayOutput(id, x = 760, y = 180, itemType = "Value<Any>") {
  return withExecutionPorts(node(
    id, "Вывод массива", "array-output", x, y,
    [port("items", makeArrayType(itemType))], [],
    { userCreated: true, systemManaged: false, outputShape: "array", i18nKey: "arrayOutput" }
  ));
}

export function createHandler(id, x = 420, y = 420, handlerId = "system.identity") {
  return withExecutionPorts(node(
    id, "Обработчик", "handler", x, y,
    [port("input", "Any")], [port("output", "Any")],
    {
      handlerId,
      systemManaged: false,
      userCreated: true,
      i18nKey: "handler",
      operation: "process"
    }
  ));
}

export function createVisualGraph(routerPaths = [], routerStatus = null) {
  const nodes = [];
  const edges = [];
  const add = value => {
    const normalized = withExecutionPorts(value);
    nodes.push(normalized);
    return normalized.id;
  };
  const edge = (from, to, output = 0, input = 0) =>
    edges.push({ from, to, output, input, channel: "data" });

  // ui.design is an executable graph from semantic input to screen output.
  // Rendering and composition finish before the system Display Effects stage;
  // that stage produces the final frame contract consumed by the screen sink.
  add(node("ui-render-input", "Semantic VDOM вход", "source", 60, 80, [], [
    port("tree", "SemanticVDOM")
  ], { routePath: "ui.design" }));
  add(node("ui-renderer", "Renderer", "system", 340, 80,
    [port("tree", "SemanticVDOM")], [port("content", "RenderObject")], {
      routePath: "ui.design", stage: "renderer", operation: "renderer"
    }));
  add(node("ui-render-base", "Основа RenderObject", "constant", 620, 330, [], [
    port("base", "RenderObject")
  ], {
    routePath: "ui.design",
    constantValue: { kind: "RenderObject", children: [], effectLayers: [] }
  }));
  add(node("ui-compositor", "Compositor Add", "compositor-add", 640, 80,
    [port("base", "RenderObject"), port("addition", "RenderObject")],
    [port("surface", "RenderObject")], {
      routePath: "ui.design", stage: "compositor", operation: "compositor-add"
    }));
  add(node("ui-effects", "System Display Effects", "system", 950, 80,
    [port("composed frame", "RenderObject")], [port("display frame", "DisplayFrame")], {
      routePath: "ui.design", stage: "display-effects", operation: "display.effects",
      optional: false, handler: "effects.grayscale"
    }));
  add(node("ui-render-output", "Screen Output", "sink", 1260, 80,
    [port("frame", "DisplayFrame")], [], { routePath: "ui.design", stage: "screen-output" }));

  edge("ui-render-input", "ui-renderer");
  edge("ui-renderer", "ui-compositor", 0, 1);
  edge("ui-render-base", "ui-compositor", 0, 0);
  edge("ui-compositor", "ui-effects");
  edge("ui-effects", "ui-render-output");
  appendExecutionEdges(nodes, edges, [
    ["ui-render-input", "ui-renderer"],
    ["ui-renderer", "ui-compositor"],
    ["ui-compositor", "ui-effects"],
    ["ui-effects", "ui-render-output"]
  ]);

  // Network egress is an explicit permission-gated request/response pipeline.
  add(node("network-api", "Network Request API", "source", 60, 1180, [], [
    port("request", "NetworkRequest"),
    port("permission context", "PermissionContext")
  ], { routePath: "network.egress" }));
  add(node("network-permission-check", "Проверка network.egress", "kernel", 340, 1180,
    [port("context", "PermissionContext")], [port("allowed", "Boolean")], {
      routePath: "network.egress", operation: "policy.check(network.egress)"
    }));
  add(node("network-splitter", "Условный разделитель", "conditional-splitter", 640, 1180,
    [port("data", "Any"), port("condition", "Boolean")],
    [
      port("true", "Any"),
      port("false", "Any"),
      execPort("true"),
      execPort("false")
    ], {
      routePath: "network.egress",
      branches: { output_1: "true", output_2: "false" }
    }));
  add(node("network-cache-lookup", "Checksum Cache · lookup", "system", 900, 1180,
    [port("request", "Any")], [port("request", "Any")], {
      routePath: "network.egress", stage: "cache-lookup", operation: "cache.lookup"
    }));
  add(node("network-middleware", "Network Middleware", "system", 1160, 1180,
    [port("request", "Any")], [port("request", "Any")], {
      routePath: "network.egress", stage: "middleware", operation: "middleware",
      optional: true
    }));
  add(node("network-driver", "Kernel Network Driver", "system", 1420, 1180,
    [port("request", "Any")], [port("response", "NetworkResponse")], {
      routePath: "network.egress", stage: "transport", operation: "transport"
    }));
  add(node("network-cache-commit", "Checksum Cache · commit", "system", 1680, 1180,
    [port("response", "NetworkResponse")], [port("response", "NetworkResponse")], {
      routePath: "network.egress", stage: "cache-commit", operation: "cache.commit"
    }));
  add(node("network-response", "Ответ приложению", "sink", 1940, 1180,
    [port("response", "NetworkResponse")], [], { routePath: "network.egress" }));
  add(node("network-denied", "Доступ запрещён", "sink", 900, 1440,
    [port("request", "Any")], [], { routePath: "network.egress" }));

  edge("network-api", "network-splitter", 0, 0);
  edge("network-api", "network-permission-check", 1, 0);
  edge("network-permission-check", "network-splitter", 0, 1);
  edge("network-splitter", "network-cache-lookup", 0, 0);
  edge("network-cache-lookup", "network-middleware");
  edge("network-middleware", "network-driver");
  edge("network-driver", "network-cache-commit");
  edge("network-cache-commit", "network-response");
  edge("network-splitter", "network-denied", 1, 0);
  appendExecutionEdges(nodes, edges, [
    ["network-api", "network-permission-check"],
    ["network-permission-check", "network-splitter"],
    ["network-splitter", "network-cache-lookup", "true"],
    ["network-cache-lookup", "network-middleware"],
    ["network-middleware", "network-driver"],
    ["network-driver", "network-cache-commit"],
    ["network-cache-commit", "network-response"],
    ["network-splitter", "network-denied", "false"]
  ]);

  // Router dispatch is owned by the Kernel supervisor and is deliberately
  // outside VisualGraph. A route endpoint invokes the supervisor hook directly;
  // the graph describes only the API boundary and its editable service stages.
  const alreadyRepresented = new Set(nodes.map(item => item.routePath).filter(Boolean));
  let serviceRow = 0;
  for (const route of routerPaths) {
    if (alreadyRepresented.has(route.id)) continue;
    const token = route.id.replace(/[^a-z0-9._-]/gi, "-");
    const yService = 2380 + serviceRow++ * 230;
    const inputType = route.frame || route.input || "RouterRequest";
    const sourceId = "service-api-" + token;
    const resultId = "service-result-" + token;
    add(node(sourceId, route.id + " API", "source", 60, yService, [],
      [port("request", route.id === "audio.out.speaker" ? "AudioBuffer" : "Any")], {
        routePath: route.id,
        routerRoute: route.id,
        routerEndpoint: true,
        routeContract: {
          kind: route.kind || "line",
          mode: route.mode || null,
          frame: route.frame || route.input || inputType
        }
      }));
    if (route.id === "audio.out.speaker") {
      const bufferId = "audio-speaker-buffer";
      add(node(bufferId, "PCM buffer", "passthrough", 620, yService, [
        port("samples", "AudioBuffer")
      ], [port("samples", "AudioBuffer")], {
        routePath: route.id,
        routerRoute: route.id,
        systemManaged: true,
        audioStage: "buffer"
      }));
      add(node(resultId, "Speaker output", "sink", 1160, yService,
        [port("response", "AudioBuffer")], [port("result", "AudioOutput")], {
          routePath: route.id,
          routerRoute: route.id,
          routerResult: true
        }));
      edges.push(
        { from: sourceId, to: bufferId, output: 0, input: 0, channel: "data" },
        { from: bufferId, to: resultId, output: 0, input: 0, channel: "data" }
      );
      appendExecutionEdges(nodes, edges, [
        [sourceId, bufferId], [bufferId, resultId]
      ]);
    } else {
      add(node(resultId, "API response", "sink", 1160, yService,
        [port("response", "Any")], [port("result", "Any")], {
          routePath: route.id,
          routerRoute: route.id,
          routerResult: true
        }));
      edges.push({ from: sourceId, to: resultId, output: 0, input: 0, channel: "data" });
      appendExecutionEdges(nodes, edges, [[sourceId, resultId]]);
    }
  }

  applyRuntimeRoutes(nodes, routerStatus);
  return { id: "visual", schemaVersion: 16, generation: 0, nodes, edges };
}

function migrateGraph(existingGraph, currentGraph) {
  const oldNodes = new Map((existingGraph.nodes || []).map(item => [item.id, item]));
  const nextNodes = currentGraph.nodes.map(item => {
    const old = oldNodes.get(item.id);
    if (!old) return structuredClone(item);
    const next = structuredClone(item);
    next.x = Number.isFinite(old.x) ? old.x : next.x;
    next.y = Number.isFinite(old.y) ? old.y : next.y;
    if (old.labelCustomized === true) {
      next.label = old.label;
      next.labelCustomized = true;
    }
    return next;
  });
  const nextIds = new Set(nextNodes.map(item => item.id));
  const preservedCustom = (existingGraph.nodes || []).filter(item =>
    !item.systemManaged && !nextIds.has(item.id) &&
    (item.userCreated || [
      "set-container", "repeat-container", "multi-execution", "array-input",
      "global-variable", "local-variable", "constant", "handler"
    ].includes(item.kind))
  ).map(withExecutionPorts);
  nextNodes.push(...preservedCustom);
  const allIds = new Set(nextNodes.map(item => item.id));
  const customIds = new Set(preservedCustom.map(item => item.id));
  const preservedEdges = (existingGraph.edges || []).filter(edge =>
    allIds.has(edge.from) && allIds.has(edge.to) &&
    (customIds.has(edge.from) || customIds.has(edge.to))
  );
  const edgeKeys = new Set(currentGraph.edges.map(edge =>
    [edge.from, edge.to, edge.output, edge.input, edge.channel || "data"].join(":")
  ));
  for (const edge of preservedEdges) {
    const key = [edge.from, edge.to, edge.output, edge.input, edge.channel || "data"].join(":");
    if (!edgeKeys.has(key)) {
      currentGraph.edges.push(structuredClone(edge));
      edgeKeys.add(key);
    }
  }
  return {
    ...currentGraph,
    nodes: nextNodes,
    edges: currentGraph.edges,
    generation: existingGraph.generation || 0
  };
}

export function mergeMissingRoutes(existingGraph, currentGraph) {
  if (!existingGraph || (existingGraph.schemaVersion || 0) < currentGraph.schemaVersion) {
    const graph = migrateGraph(existingGraph || {}, structuredClone(currentGraph));
    const existingPaths = new Set((existingGraph?.nodes || []).map(item => item.routePath).filter(Boolean));
    const currentPaths = new Set(currentGraph.nodes.map(item => item.routePath).filter(Boolean));
    return {
      graph,
      addedRoutes: [...currentPaths].filter(path => !existingPaths.has(path)),
      addedNodes: graph.nodes.length - (existingGraph?.nodes?.length || 0),
      migrated: true
    };
  }
  // Once a schema version has been migrated, absence is meaningful: a user
  // may have intentionally deleted a system node or route. Never silently
  // recreate it on editor launch; restore-default is the explicit reset path.
  const graph = structuredClone(existingGraph);
  graph.schemaVersion = Math.max(graph.schemaVersion || 0, currentGraph.schemaVersion || 0);
  return { graph, addedRoutes: [], addedNodes: 0, migrated: false };
}

export function applyRuntimeRoutes(nodes, routerStatus = null) {
  const targets = {
    "audio.out.speaker": "service-api-audio.out.speaker",
    "audio.fx.process": "service-api-audio.fx.process",
    "fs.io.transform": "service-api-fs.io.transform",
    "ui.design": "ui-renderer",
    "network.egress": "network-middleware"
  };
  for (const item of nodes) {
    if (item.routePath) item.routeChildren = [];
  }
  for (const record of routerStatus?.routes || []) {
    const targetId = targets[record.pathId] ||
      nodes.find(item => item.routePath === record.pathId && item.kind === "system")?.id ||
      nodes.find(item => item.routerEndpoint === true && item.routerRoute === record.pathId)?.id;
    const target = nodes.find(item => item.id === targetId);
    if (!target) continue;
    target.routeChildren ||= [];
    target.routeChildren.push({
      id: "runtime-" + record.handlerId,
      label: record.handlerId,
      kind: record.role,
      branch: record.branch || null,
      order: record.order ?? null,
      owner: record.appId
    });
  }
  return nodes;
}

export const graphSchema = createVisualGraph([
  { id: "audio.out.speaker", kind: "line", mode: "stream", frame: "Float32Array", systemProviders: ["kernel"] },
  { id: "audio.fx.process", kind: "line", mode: "stream-transform", frame: "AudioEffectFrame", systemProviders: ["kernel"] },
  { id: "system.audio-mixer", kind: "line", mode: "system-service", frame: "AudioMixerRequest", systemProviders: ["kernel"] },
  { id: "fs.io.transform", kind: "map", mode: "transform", frame: "payload+request_token" },
  { id: "system.filesystem", kind: "line", mode: "kernel-filesystem-api", frame: "FilesystemRequest", systemProviders: ["kernel"] },
  { id: "ui.design", kind: "line", mode: "ordered-render-pipeline", frame: "SemanticVDOM -> RenderedVDOM" },
  { id: "network.egress", kind: "pipeline", mode: "request-response", frame: "NetworkRequest -> NetworkResponse" },
  { id: "system.localization", kind: "line", mode: "system-service", frame: "LocalizationRequest", systemProviders: ["com.system.localization"] },
  { id: "system.ui-design", kind: "line", mode: "system-service", frame: "DesignConfiguration", systemProviders: ["com.system.design"] },
  { id: "system.ux", kind: "line", mode: "system-service", frame: "UxLayoutRequest", systemProviders: ["com.system.ux"] },
  { id: "system.default-apps", kind: "line", mode: "system-service", frame: "DefaultApplicationRequest", systemProviders: ["com.system.defaults"] },
  { id: "system.window-manager", kind: "line", mode: "system-service", frame: "WindowRequest", systemProviders: ["com.system.window-manager"] },
  { id: "system.app-manager", kind: "line", mode: "system-service", frame: "AppManagerRequest", systemProviders: ["com.system.app-manager"] },
  { id: "system.app-inventory", kind: "line", mode: "system-service", frame: "AppInventoryRequest", systemProviders: ["com.system.app-manager"] },
  { id: "system.permissions", kind: "line", mode: "system-service", frame: "PermissionUiRequest", systemProviders: ["com.system.permissions"] },
  { id: "device.location", kind: "line", mode: "system-service", frame: "MockLocationRequest", systemProviders: ["com.system.permissions"] },
  { id: "device.camera", kind: "line", mode: "system-service", frame: "MockCameraRequest", systemProviders: ["com.system.permissions"] },
  { id: "system.network", kind: "line", mode: "system-service", frame: "NetworkServiceRequest", systemProviders: ["com.system.network"] },
  { id: "system.cache", kind: "line", mode: "system-service", frame: "CacheServiceRequest", systemProviders: ["com.system.cache"] },
  { id: "system.processes", kind: "line", mode: "system-service", frame: "ProcessMonitorRequest", systemProviders: ["com.system.process-monitor"] }
]);

export function validatePortConnection(source, target, outputIndex, inputIndex, existingInputConnections = 0) {
  const output = source?.outputs?.[outputIndex];
  const input = target?.inputs?.[inputIndex];
  if (!output || !input) return { valid: false, reason: "port_not_found" };
  const outputChannel = output.channel || "data";
  const inputChannel = input.channel || "data";
  if (outputChannel !== inputChannel) return { valid: false, reason: "channel_mismatch" };
  if (outputChannel === "execution" &&
      (output.type !== "ExecutionSignal" || input.type !== "ExecutionSignal")) {
    return { valid: false, reason: "invalid_execution_signal" };
  }
  if (!isDataTypeAssignable(output.type, input.type)) {
    return { valid: false, reason: "type_mismatch", outputType: output.type, inputType: input.type };
  }
  const cardinality = input.cardinality || (inputChannel === "execution" ? "many" : "one");
  if (cardinality !== "many" && existingInputConnections > 0) {
    return { valid: false, reason: "input_already_connected" };
  }
  return { valid: true, type: output.type, cardinality, channel: outputChannel };
}

export function expandRepeatContainer(container, values, render) {
  if (container?.kind !== "repeat-container" || !["each", "ordered", "keyed"].includes(container.multiplicity)) {
    throw new TypeError("Expected an each, ordered or keyed repeat-container");
  }
  if (!Array.isArray(values)) throw new TypeError("Repeat-container input must be an array");
  const results = [];
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    const rawKey = container.key && container.key !== "index"
      ? String(container.key).split(".").reduce((current, key) => current?.[key], value)
      : (value?.id ?? index);
    const key = String(rawKey ?? index);
    const output = render(container.children, value, index);
    if (!output || typeof output !== "object" || Array.isArray(output)) {
      throw new TypeError("Repeated node must return a key-value object");
    }
    results.push({ key, value: output });
  }
  if (container.multiplicity === "keyed") {
    return Object.fromEntries(results.map(item => [item.key, item.value]));
  }
  if (container.multiplicity === "ordered") {
    return results.sort((a, b) => a.key.localeCompare(b.key));
  }
  return results;
}

export function collectObjectArray(...arrays) {
  return arrays.flat().map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError("Array input accepts key-value objects only");
    }
    return item;
  });
}
