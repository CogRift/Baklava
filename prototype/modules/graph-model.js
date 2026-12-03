import {
  inferValueType, makeArrayType, makeKeyType, makeObjectType, makeValueType,
  isDataTypeAssignable
} from "./graph-types.js";

const port = (name, type, cardinality = "one", channel = "data") => ({
  name, type, cardinality, channel
});
const execPort = (name, cardinality = "one") => port(name, "ExecutionSignal", cardinality, "execution");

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

export function createKernelCoreNode(x = 1560, y = 2500) {
  const inputs = [
    port("routerRequests", "Any", "many"),
    port("filesystemRequests", "Any", "many"),
    port("capabilityChecks", "Any", "many"),
    port("cryptoRequests", "Any", "many"),
    port("applicationRequests", "Any", "many"),
    port("networkRequests", "Any", "many"),
    port("graphRequests", "Any", "many")
  ];
  const outputs = [
    port("routerResponses", "Any", "many"),
    port("filesystemResults", "Any", "many"),
    port("capabilityResults", "Any", "many"),
    port("cryptoResults", "Any", "many"),
    port("applicationResults", "Any", "many"),
    port("networkResponses", "Any", "many"),
    port("graphResults", "Any", "many")
  ];
  return withExecutionPorts(node(
    "kernel-core", "Ядро · встроенный Router", "kernel-core", x, y,
    [...inputs, execPort("activate", "many")],
    [...outputs, execPort("complete", "many")],
    {
      kernelBoundary: true,
      routerEmbedded: true,
      subsystems: [
        "policy", "crypto", "fs", "dynarouter", "app-manager", "watchdog"
      ],
      routeOwnership: "kernel",
      i18nKey: "kernelCore"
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

  // Application windows are an each-container. Its nested graph produces one
  // { key: window.id, value: WindowSurface } object for every active window.
  add(node("app-state", "Состояние приложений", "source", 60, 80, [], [
    port("state", "AppState")
  ]));
  add(node("window-manager", "Менеджер окон", "system", 340, 80,
    [port("state", "AppState")], [port("windows", "Window[]")]));

  const windowChildren = addExecutionPorts([
    node("window-item-input", "Текущее окно", "container-input", 30, 130, [], [
      port("window", "Window")
    ]),
    node("window-ui-api", "UI API приложения", "system", 300, 130,
      [port("window", "Window")], [port("tree", "SemanticVDOM")], {
        routePath: "ui.design", stage: "application-ui-api"
      }),
    node("window-renderer", "Renderer", "system", 580, 130,
      [port("tree", "SemanticVDOM")], [port("content", "RenderObject")], {
        routePath: "ui.design", stage: "renderer"
      }),
    node("window-effects", "Обработчик эффектов", "system", 860, 130,
      [port("content", "RenderObject")], [port("content", "RenderObject")], {
        routePath: "ui.design", stage: "handler", optional: true,
        handler: "effects.grayscale"
      }),
    node("window-surface-base", "Основа поверхности окна", "source", 860, 360, [],
      [port("base", "RenderObject")]),
    node("window-compositor-add", "Compositor Add", "compositor-add", 1160, 130,
      [port("base", "RenderObject"), port("addition", "RenderObject")],
      [port("surface", "RenderObject")]),
    node("window-object-output", "Window surface → key/value", "container-output", 1460, 130,
      [port("surface", "RenderObject")], [port("windowSurface", makeObjectType("String", "RenderObject"))], {
        outputShape: { key: "window.id", value: "surface" }
      })
  ]);

  const windowEdges = [
    { from: "window-item-input", to: "window-ui-api", output: 0, input: 0, channel: "data" },
    { from: "window-ui-api", to: "window-renderer", output: 0, input: 0, channel: "data" },
    { from: "window-renderer", to: "window-effects", output: 0, input: 0, channel: "data" },
    { from: "window-surface-base", to: "window-compositor-add", output: 0, input: 0, channel: "data" },
    { from: "window-effects", to: "window-compositor-add", output: 0, input: 1, channel: "data" },
    { from: "window-compositor-add", to: "window-object-output", output: 0, input: 0, channel: "data" }
  ];
  appendExecutionEdges(windowChildren, windowEdges, [
    ["window-item-input", "window-ui-api"],
    ["window-ui-api", "window-renderer"],
    ["window-renderer", "window-effects"],
    ["window-effects", "window-compositor-add"],
    ["window-compositor-add", "window-object-output"]
  ]);

  add(node("window-render-group", "Рендер содержимого окон", "repeat-container", 650, 80,
    [port("windows", "Window[]")], [port("surfaces", makeArrayType(makeObjectType("String", "RenderObject")))], {
      routePath: "ui.design",
      multiplicity: "each", iterate: "Window[]", key: "window.id",
      children: windowChildren,
      childrenGraph: {
        id: "window-render-field",
        schemaVersion: 7,
        inputs: [{ name: "window", type: "Window" }],
        outputs: [{ name: "surface", type: "KeyValueObject" }],
        nodes: windowChildren,
        edges: windowEdges
      },
      outputShape: { key: "window.id", value: "surface" }
    }));

  add(node("surface-collector", "Массив поверхностей окон", "array-input", 960, 80,
    [port("surfaces", makeArrayType(makeObjectType("String", "RenderObject")), "many")], [port("windows", makeArrayType("RenderObject"))]));

  // The one universal Compositor Add block is reused for every layer:
  // current RenderObject + what is to be rendered -> updated RenderObject.
  add(node("desktop-frame", "Базовый кадр рабочего стола", "source", 960, 390, [],
    [port("frame", "RenderObject")]));
  add(node("compositor-add-windows", "Compositor Add", "compositor-add", 1260, 80,
    [port("frame", "RenderObject"), port("addition", makeArrayType("RenderObject"))],
    [port("frame", "RenderObject")]));

  const layers = [
    { id: "taskbar", label: "Taskbar UI API", y: 390, x: 1260 },
    { id: "statusbar", label: "StatusBar UI API", y: 680, x: 1560 },
    { id: "notification", label: "Notification UI API", y: 970, x: 1860 },
    { id: "popup", label: "Popup UI API", y: 1260, x: 2160 }
  ];
  let previousAdd = "compositor-add-windows";
  let compositorX = 1560;
  for (const layer of layers) {
    const apiId = layer.id + "-ui-api";
    const rendererId = layer.id + "-renderer";
    const handlerId = layer.id + "-handler";
    const addId = "compositor-add-" + layer.id;
    add(node(apiId, layer.label, "source", layer.x, layer.y, [],
      [port("tree", "SemanticVDOM")]));
    add(node(rendererId, "Renderer", "system", layer.x + 250, layer.y,
      [port("tree", "SemanticVDOM")], [port("renderObject", "RenderObject")], {
        routePath: "ui.design", stage: "renderer"
      }));
    add(node(handlerId, "Обработчик эффектов (опционально)", "system", layer.x + 500, layer.y,
      [port("renderObject", "RenderObject")], [port("renderObject", "RenderObject")], {
        routePath: "ui.design", stage: "handler", optional: true
      }));
    add(node(addId, "Compositor Add", "compositor-add", compositorX, 80,
      [port("frame", "RenderObject"), port("addition", "RenderObject")],
      [port("frame", "RenderObject")]));
    edge(previousAdd, addId, 0, 0);
    edge(apiId, rendererId, 0, 0);
    edge(rendererId, handlerId, 0, 0);
    edge(handlerId, addId, 0, 1);
    appendExecutionEdges(nodes, edges, [
      [apiId, rendererId],
      [rendererId, handlerId],
      [handlerId, addId],
      [previousAdd, addId]
    ]);
    previousAdd = addId;
    compositorX += 300;
  }
  add(node("display", "Экран", "sink", compositorX + 30, 80,
    [port("frame", "RenderObject")], []));
  edge(previousAdd, "display");
  appendExecutionEdges(nodes, edges, [[previousAdd, "display"]]);

  // First Compositor Add consumes the desktop frame and all rendered window surfaces.
  edge("surface-collector", "compositor-add-windows", 0, 1);
  edge("desktop-frame", "compositor-add-windows", 0, 0);
  appendExecutionEdges(nodes, edges, [
    ["app-state", "window-manager"],
    ["window-manager", "window-render-group"],
    ["window-render-group", "surface-collector"],
    ["surface-collector", "compositor-add-windows"]
  ]);

  // audio.out.speaker: line route.
  add(node("audio-source", "Источник аудиопотока", "source", 60, 1320, [],
    [port("frame", "Float32Array")], { routePath: "audio.out.speaker" }));
  add(node("audio-speaker", "audio.out.speaker", "line-route", 360, 1320,
    [port("frame", "Float32Array")], [port("written", "AudioReceipt")],
    { routePath: "audio.out.speaker", routeMode: "stream", sampleRate: 48000 }));
  add(node("audio-device", "Аудиоустройство", "sink", 660, 1320,
    [port("written", "AudioReceipt")], [], { routePath: "audio.out.speaker" }));
  edge("audio-source", "audio-speaker");
  edge("audio-speaker", "audio-device");
  appendExecutionEdges(nodes, edges, [
    ["audio-source", "audio-speaker"], ["audio-speaker", "audio-device"]
  ]);

  // fs.io.transform: payload and separately checked transform capability.
  add(node("fs-client", "Filesystem API", "source", 60, 1580, [],
    [port("request", "TransformRequest")], { routePath: "fs.io.transform" }));
  add(node("fs-transform-gate", "Проверка разрешения FS", "kernel", 340, 1580,
    [port("request", "TransformRequest")], [port("authorized", "AuthorizedTransform")],
    { routePath: "fs.io.transform" }));
  add(node("fs-transform-handler", "fs.io.transform", "line-route", 640, 1580,
    [port("request", "AuthorizedTransform")], [port("result", "TransformResult")],
    { routePath: "fs.io.transform", routeMode: "transform" }));
  add(node("fs-commit", "Результат файловой операции", "sink", 940, 1580,
    [port("result", "TransformResult")], [], { routePath: "fs.io.transform" }));
  edge("fs-client", "fs-transform-gate");
  edge("fs-transform-gate", "fs-transform-handler");
  edge("fs-transform-handler", "fs-commit");
  appendExecutionEdges(nodes, edges, [
    ["fs-client", "fs-transform-gate"],
    ["fs-transform-gate", "fs-transform-handler"],
    ["fs-transform-handler", "fs-commit"]
  ]);

  // Network: request data + a separate Boolean permission result feed the splitter.
  const networkNode = node("network-api", "Network Request API", "source", 60, 1840, [], [
    port("request", "NetworkRequest"),
    port("permission context", "PermissionContext")
  ], { routePath: "network.egress" });
  add(networkNode);
  add(node("network-permission-check", "Проверка network.egress", "kernel", 360, 1840,
    [port("context", "PermissionContext")], [port("allowed", "Boolean")], {
      routePath: "network.egress", operation: "perms.check(network.egress)"
    }));
  add(node("network-splitter", "Условный разделитель", "conditional-splitter", 680, 1840,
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
  add(node("net-core", "Net Core", "kernel", 1020, 1840,
    [port("request", "Any")], [port("response", "NetworkResponse")], {
      routePath: "network.egress",
      children: [
        { id: "network-middleware", label: "Ordered middleware", kind: "pipeline-stage" },
        { id: "network-driver", label: "Kernel network driver", kind: "transport" },
        { id: "network-cache", label: "Checksum cache", kind: "cache" }
      ]
    }));
  add(node("network-response", "Ответ приложению", "sink", 1360, 1840,
    [port("response", "NetworkResponse")], [], { routePath: "network.egress" }));
  add(node("network-denied", "Доступ запрещён", "sink", 1020, 2110,
    [port("request", "Any")], [], { routePath: "network.egress" }));

  edge("network-api", "network-splitter", 0, 0);
  edge("network-api", "network-permission-check", 1, 0);
  edge("network-permission-check", "network-splitter", 0, 1);
  edge("network-splitter", "net-core", 0, 0);
  edge("network-splitter", "network-denied", 1, 0);
  edge("net-core", "network-response");
  appendExecutionEdges(nodes, edges, [
    ["network-api", "network-permission-check"],
    ["network-permission-check", "network-splitter"],
    ["network-splitter", "net-core", "true"],
    ["network-splitter", "network-denied", "false"],
    ["net-core", "network-response"]
  ]);

  // Kernel is a single multi-I/O boundary. Dynarouter is an internal Kernel
  // subsystem, not an external app/service node. All generic system API messages
  // enter its Router port and return through the matching multi-valued response.
  add(createKernelCoreNode(520, 2380));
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
      [port("request", inputType)], { routePath: route.id }));
    add(node(resultId, "API response", "sink", 1160, yService,
      [port("response", "Any")], [], { routePath: route.id }));
    edges.push({ from: sourceId, to: "kernel-core", output: 0, input: 0, channel: "data" });
    edges.push({ from: "kernel-core", to: resultId, output: 0, input: 0, channel: "data" });
    appendExecutionEdges(nodes, edges, [
      [sourceId, "kernel-core"],
      ["kernel-core", resultId]
    ]);
  }

  applyRuntimeRoutes(nodes, routerStatus);
  return { id: "visual", schemaVersion: 8, generation: 0, nodes, edges };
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
    "audio.out.speaker": "audio-speaker",
    "fs.io.transform": "fs-transform-handler",
    "ui.design": "window-renderer",
    "network.egress": "net-core"
  };
  for (const item of nodes) {
    if (item.routePath) item.routeChildren = [];
  }
  for (const record of routerStatus?.routes || []) {
    const targetId = targets[record.pathId] ||
      nodes.find(item => item.routePath === record.pathId && item.kind === "system")?.id ||
      "kernel-core";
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
  { id: "audio.out.speaker", kind: "line", mode: "stream", frame: "Float32Array" },
  { id: "fs.io.transform", kind: "map", mode: "transform", frame: "payload+request_token" },
  { id: "ui.design", kind: "line", mode: "ordered-render-pipeline", frame: "SemanticVDOM -> RenderedVDOM" },
  { id: "network.egress", kind: "pipeline", mode: "request-response", frame: "NetworkRequest -> NetworkResponse" },
  { id: "system.localization", kind: "line", mode: "system-service", frame: "LocalizationRequest", systemProviders: ["com.system.localization"] },
  { id: "system.ui-design", kind: "line", mode: "system-service", frame: "DesignConfiguration", systemProviders: ["com.system.design"] },
  { id: "system.window-manager", kind: "line", mode: "system-service", frame: "WindowRequest", systemProviders: ["com.system.window-manager"] },
  { id: "system.app-manager", kind: "line", mode: "system-service", frame: "AppManagerRequest", systemProviders: ["com.system.app-manager"] },
  { id: "system.permissions", kind: "line", mode: "system-service", frame: "PermissionUiRequest", systemProviders: ["com.system.permissions"] },
  { id: "device.location", kind: "line", mode: "system-service", frame: "MockLocationRequest", systemProviders: ["com.system.permissions"] },
  { id: "device.camera", kind: "line", mode: "system-service", frame: "MockCameraRequest", systemProviders: ["com.system.permissions"] },
  { id: "system.network", kind: "line", mode: "system-service", frame: "NetworkServiceRequest", systemProviders: ["com.system.network"] },
  { id: "system.cache", kind: "line", mode: "system-service", frame: "CacheServiceRequest", systemProviders: ["com.system.cache"] }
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
  if (input.cardinality !== "many" && existingInputConnections > 0) {
    return { valid: false, reason: "input_already_connected" };
  }
  return { valid: true, type: output.type, cardinality: input.cardinality, channel: outputChannel };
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
