import test from "node:test";
import assert from "node:assert/strict";
import {
  graphSchema, createVisualGraph, createSetContainer, createSetContainerGraph,
  createMultiExecutionFieldGraph, createMultiExecutionContainer, createConstant, createValueOutput,
  createObjectOutput, createArrayOutput,
  expandRepeatContainer, collectObjectArray, validatePortConnection, mergeMissingRoutes
} from "../modules/graph-model.js";

test("VisualGraph contains every registered Router path without a Kernel graph node", () => {
  const paths = [
    "audio.out.speaker", "audio.fx.process", "system.audio-mixer", "fs.io.transform", "ui.design", "network.egress",
    "system.localization", "system.ui-design", "system.default-apps", "system.window-manager",
    "system.app-manager", "system.app-inventory", "system.permissions", "system.network", "system.cache",
    "system.filesystem"
  ];
  const graph = createVisualGraph(paths.map(id => ({ id, kind: "line", frame: "Request" })));
  const represented = new Set(graph.nodes.map(item => item.routePath).filter(Boolean));
  for (const path of paths) assert.ok(represented.has(path), path + " missing from VisualGraph");
  assert.equal(graph.id, "visual");
  assert.equal(graph.schemaVersion, 16);
  assert.ok(graph.nodes.some(item => item.id === "network-driver"));
  assert.ok(graph.nodes.some(item => item.routerEndpoint === true && item.routerRoute === "audio.fx.process"));
  assert.ok(graph.nodes.some(item => item.routerResult === true && item.routerRoute === "audio.fx.process"));
  assert.equal(graph.nodes.some(item =>
    item.id === "kernel-core" || item.kind === "kernel-core" || item.kernelBoundary === true
  ), false, "Kernel must remain outside VisualGraph");

  for (const path of paths.filter(id => id !== "ui.design" && id !== "network.egress")) {
    const source = graph.nodes.find(item =>
      item.routerEndpoint === true && item.routerRoute === path
    );
    const result = graph.nodes.find(item =>
      item.routerResult === true && item.routerRoute === path
    );
    assert.ok(source, path + " API endpoint missing");
    assert.ok(result, path + " result sink missing");
    const routeNodes = graph.nodes.filter(item => item.routerRoute === path);
    const hasPath = channel => {
      const adjacency = new Map(routeNodes.map(item => [item.id, []]));
      for (const edge of graph.edges) {
        if ((edge.channel || "data") === channel && adjacency.has(edge.from) && adjacency.has(edge.to)) {
          adjacency.get(edge.from).push(edge.to);
        }
      }
      const pending = [source.id], visited = new Set();
      while (pending.length) {
        const current = pending.shift();
        if (current === result.id) return true;
        if (visited.has(current)) continue;
        visited.add(current);
        pending.push(...(adjacency.get(current) || []));
      }
      return false;
    };
    assert.equal(hasPath("data"), true, path + " compiled data route missing");
    assert.equal(hasPath("execution"), true, path + " compiled execution route missing");
    if (path === "audio.out.speaker") {
      assert.ok(routeNodes.some(item => item.id === "audio-speaker-buffer" && item.kind === "passthrough"),
        "speaker output must pass through a typed PCM buffer stage");
      assert.equal(graph.edges.some(edge => edge.from === source.id && edge.to === result.id), false,
        "speaker must not have a synthetic direct bypass edge");
    }
  }
  assert.equal(graph.nodes.some(item => item.id === "audio-speaker"), false);
  assert.equal(graph.nodes.some(item => item.id === "fs-transform-handler"), false);
});

test("VisualGraph v15 migrates the Kernel-owned system.audio-mixer endpoint", () => {
  const previous = createVisualGraph([
    { id: "audio.out.speaker", kind: "line", frame: "Float32Array" }
  ]);
  previous.schemaVersion = 15;
  previous.nodes = previous.nodes.filter(item => item.routePath !== "system.audio-mixer");
  previous.edges = previous.edges.filter(edge =>
    previous.nodes.some(item => item.id === edge.from) && previous.nodes.some(item => item.id === edge.to));
  const migrated = mergeMissingRoutes(previous, graphSchema);
  assert.equal(migrated.migrated, true);
  assert.ok(migrated.addedRoutes.includes("system.audio-mixer"));
  assert.ok(migrated.graph.nodes.some(item => item.routerEndpoint === true && item.routerRoute === "system.audio-mixer"));
  assert.ok(migrated.graph.nodes.some(item => item.routerResult === true && item.routerRoute === "system.audio-mixer"));
});

test("ui.design is a real SemanticVDOM → Renderer → Compositor → Display Effects → Screen graph", () => {
  const graph = createVisualGraph();
  const byId = new Map(graph.nodes.map(item => [item.id, item]));
  assert.deepEqual([
    "ui-render-input", "ui-renderer", "ui-render-base",
    "ui-compositor", "ui-effects", "ui-render-output"
  ].map(id => byId.get(id)?.kind), [
    "source", "system", "constant", "compositor-add", "system", "sink"
  ]);
  const dataPath = [
    ["ui-render-input", "ui-renderer"],
    ["ui-renderer", "ui-compositor"],
    ["ui-compositor", "ui-effects"],
    ["ui-effects", "ui-render-output"]
  ];
  for (const [from, to] of dataPath) {
    assert.ok(graph.edges.some(edge =>
      edge.from === from && edge.to === to && edge.channel === "data"
    ), from + " must feed " + to);
    assert.ok(graph.edges.some(edge =>
      edge.from === from && edge.to === to && edge.channel === "execution"
    ), "ExecutionSignal " + from + " → " + to + " missing");
  }
  assert.ok(graph.edges.some(edge =>
    edge.from === "ui-render-base" && edge.to === "ui-compositor" &&
    edge.output === 0 && edge.input === 0 && edge.channel === "data"
  ));
  assert.equal(byId.get("ui-renderer").stage, "renderer");
  assert.equal(byId.get("ui-compositor").stage, "compositor");
  assert.equal(byId.get("ui-effects").stage, "display-effects");
  assert.equal(byId.get("ui-effects").operation, "display.effects");
  assert.equal(byId.get("ui-effects").optional, false);
  assert.equal(byId.get("ui-effects").inputs[0].type, "RenderObject");
  assert.equal(byId.get("ui-effects").outputs[0].type, "DisplayFrame");
  assert.equal(byId.get("ui-render-output").inputs[0].type, "DisplayFrame");
});

test("system VisualGraph contains no decorative window, taskbar or desktop compositor routes", () => {
  const graph = createVisualGraph();
  const obsolete = [
    "app-state", "window-manager", "window-render-group", "surface-collector",
    "desktop-frame", "compositor-add-windows", "taskbar-ui-api",
    "statusbar-ui-api", "notification-ui-api", "popup-ui-api", "display"
  ];
  for (const id of obsolete) assert.equal(
    graph.nodes.some(item => item.id === id), false, id + " must not be a demo node"
  );
  assert.equal(graph.nodes.filter(item => item.kind === "compositor-add").length, 1);
});

test("network is a VisualGraph section with Any data, Boolean permission gate and two branches", () => {
  const graph = createVisualGraph();
  const gate = graph.nodes.find(item => item.id === "network-splitter");
  assert.deepEqual(gate.inputs.filter(port => port.channel !== "execution")
    .map(port => port.type), ["Any", "Boolean"]);
  assert.deepEqual(gate.outputs.filter(port => port.channel !== "execution")
    .map(port => port.name), ["true", "false"]);
  assert.ok(graph.edges.some(edge => edge.from === "network-permission-check" && edge.to === "network-splitter"));
  assert.ok(graph.edges.some(edge =>
    edge.from === "network-splitter" && edge.to === "network-cache-lookup"
  ));
  assert.ok(graph.edges.some(edge =>
    edge.from === "network-middleware" && edge.to === "network-driver"
  ));
  assert.ok(graph.edges.some(edge =>
    edge.from === "network-driver" && edge.to === "network-cache-commit"
  ));
  assert.ok(graph.edges.some(edge => edge.from === "network-splitter" && edge.to === "network-denied"));
  assert.equal(graph.nodes.some(item => item.id === "network-graph"), false);
  assert.equal(graph.nodes.some(item => item.id === "kernel-core"), false);
});

test("ExecutionSignal has separate ports and branches on the conditional network splitter", () => {
  const graph = createVisualGraph();
  const intermediate = graph.nodes.find(item => item.id === "network-splitter");
  assert.equal(intermediate.inputs.filter(port => port.channel === "execution").length, 1);
  assert.deepEqual(intermediate.outputs.filter(port => port.channel === "execution")
    .map(port => port.name), ["true", "false"]);
  const source = graph.nodes.find(item => item.id === "network-api");
  const sink = graph.nodes.find(item => item.id === "network-response");
  assert.equal(source.inputs.some(port => port.channel === "execution"), false);
  assert.equal(source.outputs.filter(port => port.channel === "execution").length, 1);
  assert.equal(sink.inputs.filter(port => port.channel === "execution").length, 1);
  assert.equal(sink.outputs.some(port => port.channel === "execution"), false);
});

test("every declared graph edge connects compatible data or execution ports", () => {
  const graphs = [graphSchema, createSetContainerGraph()];
  for (const graph of graphs) {
    const byId = new Map(graph.nodes.map(item => [item.id, item]));
    for (const edge of graph.edges) {
      const result = validatePortConnection(
        byId.get(edge.from), byId.get(edge.to), edge.output, edge.input,
        edge.channel === "data" ? 0 : 0
      );
      assert.equal(result.valid, true,
        graph.id + ": " + edge.from + " → " + edge.to + " (" + result.reason + ")");
      assert.equal(result.channel, edge.channel || "data");
    }
  }
});

test("multi-execution uses a scalar Value boundary and a typed array of key-value results", () => {
  const block = createMultiExecutionContainer("typed-multi");
  const field = createMultiExecutionFieldGraph();
  const output = field.nodes.find(item => item.kind === "value-output");
  assert.equal(field.outputs[0].type, "Value<Any>");
  assert.equal(output.inputs[0].type, "Value<Any>");
  assert.equal(output.outputs.length, 0);
  assert.equal(block.outputs[0].type, "Array<KeyValueObject<Key<String>,Value<Any>>>");
});

test("scalar, object and array outputs remain distinct data shapes", () => {
  const scalar = createValueOutput("scalar");
  const object = createObjectOutput("object");
  const array = createArrayOutput("array");
  assert.equal(scalar.inputs[0].type, "Value<Any>");
  assert.equal(object.inputs[0].type, "KeyValueObject<Key<Any>,Value<Any>>");
  assert.equal(array.inputs[0].type, "Array<Value<Any>>");
  for (const output of [scalar, object, array]) {
    assert.equal(output.outputs.length, 0);
    assert.equal(output.inputs.some(port => port.channel === "execution"), true);
  }
});

test("set-container has symmetric object ports and its own editable nested field", () => {
  const container = createSetContainer("set-1", 100, 200);
  assert.equal(container.kind, "set-container");
  assert.equal(container.inputs[0].type, "KeyValueObject<Key<Any>,Value<Any>>");
  assert.equal(container.outputs[0].type, "KeyValueObject<Key<Any>,Value<Any>>");
  assert.equal(container.field.kind, "nested-graph");
  assert.equal(container.childrenGraph.id, "set-container-inner");
  assert.equal(container.childrenGraph.inputs[0].type, container.inputs[0].type);
  assert.equal(container.childrenGraph.outputs[0].type, container.outputs[0].type);
});

test("set-container starts with key/value transmitters and a many-valued result port", () => {
  const inner = createSetContainerGraph();
  const kinds = inner.nodes.map(item => item.kind);
  assert.ok(kinds.includes("container-input"));
  assert.equal(kinds.filter(kind => kind === "value-transmitter").length, 2);
  assert.ok(kinds.includes("result-node"));
  assert.ok(kinds.includes("container-output"));
  const key = inner.nodes.find(item => item.id === "container-key");
  const value = inner.nodes.find(item => item.id === "container-value");
  const results = inner.nodes.find(item => item.id === "container-object-output");
  assert.equal(key.valueField, "key");
  assert.equal(value.valueField, "value");
  assert.equal(results.inputs[0].type, "KeyValueObject<Key<Any>,Value<Any>>");
  assert.equal(results.inputs[0].cardinality, "many");
  assert.equal(results.outputs[0].type, "KeyValueObject<Key<Any>,Value<Any>>");
  assert.equal(inner.edges.filter(edge => edge.channel !== "execution").length, 5);
  assert.equal(inner.edges.filter(edge => edge.channel === "execution").length, 4);
});

test("repeat container expands once per window and preserves key-value identity", () => {
  const group = {
    kind: "repeat-container",
    multiplicity: "each",
    key: "window.id",
    children: [{ id: "window-render-task", kind: "handler" }]
  };
  const result = expandRepeatContainer(group, [
    { window: { id: "w1" } }, { window: { id: "w2" } }
  ], (nodes, item) => ({ id: item.window.id, tree: item.window.id }));
  assert.deepEqual(result, [
    { key: "w1", value: { id: "w1", tree: "w1" } },
    { key: "w2", value: { id: "w2", tree: "w2" } }
  ]);
});

test("array input accepts multiple key-value object arrays", () => {
  assert.deepEqual(collectObjectArray([{ id: "a" }], [{ id: "b" }]), [{ id: "a" }, { id: "b" }]);
  assert.throws(() => collectObjectArray([null]), /key-value objects/);
});
