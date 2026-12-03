import test from "node:test";
import assert from "node:assert/strict";
import {
  graphSchema, createVisualGraph, createSetContainer, createSetContainerGraph,
  createMultiExecutionFieldGraph, createMultiExecutionContainer, createConstant, createValueOutput,
  createObjectOutput, createArrayOutput,
  expandRepeatContainer, collectObjectArray, validatePortConnection
} from "../modules/graph-model.js";

test("VisualGraph contains every registered Router path, including priv-app service APIs", () => {
  const paths = [
    "audio.out.speaker", "fs.io.transform", "ui.design", "network.egress",
    "system.localization", "system.ui-design", "system.window-manager",
    "system.app-manager", "system.permissions", "system.network", "system.cache"
  ];
  const graph = createVisualGraph(paths.map(id => ({ id, kind: "line", frame: "Request" })));
  const represented = new Set(graph.nodes.map(item => item.routePath).filter(Boolean));
  for (const path of paths) assert.ok(represented.has(path), path + " missing from VisualGraph");
  assert.equal(graph.id, "visual");
  assert.ok(graph.nodes.some(item => item.id === "net-core"));
  assert.ok(graph.nodes.some(item => item.id === "audio-speaker"));
  assert.ok(graph.nodes.some(item => item.id === "fs-transform-handler"));
  for (const id of ["service-api-system.localization", "service-result-system.localization"]) {
    assert.ok(graph.nodes.some(item => item.id === id), id);
  }
  const kernel = graph.nodes.find(item => item.id === "kernel-core");
  assert.equal(kernel.kernelBoundary, true);
  assert.equal(kernel.routerEmbedded, true);
  assert.equal(kernel.routeOwnership, "kernel");
  assert.ok(kernel.inputs.filter(port => port.channel !== "execution")
    .every(port => port.cardinality === "many"));
  assert.ok(kernel.outputs.filter(port => port.channel !== "execution")
    .every(port => port.cardinality === "many"));
});

test("per-window UI pipeline is API → renderer → optional handler → Compositor Add → output", () => {
  const group = graphSchema.nodes.find(item => item.id === "window-render-group");
  assert.equal(group.multiplicity, "each");
  assert.equal(group.key, "window.id");
  assert.deepEqual(group.children.map(item => item.id), [
    "window-item-input", "window-ui-api", "window-renderer", "window-effects",
    "window-surface-base", "window-compositor-add", "window-object-output"
  ]);
  assert.equal(group.childrenGraph.edges.filter(edge => edge.channel !== "execution")
    .some(edge => edge.from === "window-ui-api" && edge.to === "window-renderer"), true);
  assert.equal(group.childrenGraph.edges.filter(edge => edge.channel !== "execution")
    .some(edge => edge.from === "window-renderer" && edge.to === "window-effects"), true);
  assert.equal(group.childrenGraph.edges.filter(edge => edge.channel !== "execution")
    .some(edge => edge.from === "window-effects" && edge.to === "window-compositor-add"), true);
  assert.equal(group.outputs[0].type, "Array<KeyValueObject<Key<String>,Value<RenderObject>>>");
  assert.equal(group.outputShape.key, "window.id");
});

test("all rendering layers reuse one Compositor Add node type in a serial frame chain", () => {
  const graph = createVisualGraph();
  const compositorAdds = graph.nodes.filter(item => item.kind === "compositor-add");
  assert.equal(compositorAdds.length, 5);
  assert.ok(compositorAdds.every(item => item.label === "Compositor Add"));
  assert.equal(graph.nodes.some(item => /(?:StatusBar|Taskbar|Popup).*Compositor/.test(item.label)), false);
  const order = [
    "compositor-add-windows", "compositor-add-taskbar", "compositor-add-statusbar",
    "compositor-add-notification", "compositor-add-popup", "display"
  ];
  for (let index = 0; index < order.length - 1; index++) {
    assert.ok(graph.edges.some(edge =>
      edge.from === order[index] && edge.to === order[index + 1] &&
      edge.channel !== "execution"
    ), order[index] + " must feed " + order[index + 1]);
  }
  for (const id of order.slice(0, -1)) {
    const item = graph.nodes.find(node => node.id === id);
    assert.deepEqual(item.inputs.filter(port => port.channel !== "execution")
      .map(port => port.type), ["RenderObject", id === "compositor-add-windows" ? "Array<RenderObject>" : "RenderObject"]);
    assert.equal(item.outputs.find(port => port.channel !== "execution").type, "RenderObject");
  }
  const apiStages = ["taskbar", "statusbar", "notification", "popup"];
  for (const name of apiStages) {
    assert.ok(graph.nodes.some(item => item.id === name + "-ui-api"));
    assert.ok(graph.nodes.some(item => item.id === name + "-renderer"));
    assert.ok(graph.nodes.some(item => item.id === name + "-handler"));
  }
});

test("network is a VisualGraph section with Any data, Boolean permission gate and two branches", () => {
  const graph = createVisualGraph();
  const gate = graph.nodes.find(item => item.id === "network-splitter");
  assert.deepEqual(gate.inputs.filter(port => port.channel !== "execution")
    .map(port => port.type), ["Any", "Boolean"]);
  assert.deepEqual(gate.outputs.filter(port => port.channel !== "execution")
    .map(port => port.name), ["true", "false"]);
  assert.ok(graph.edges.some(edge => edge.from === "network-permission-check" && edge.to === "network-splitter"));
  assert.ok(graph.edges.some(edge => edge.from === "network-splitter" && edge.to === "net-core"));
  assert.ok(graph.edges.some(edge => edge.from === "network-splitter" && edge.to === "network-denied"));
  assert.equal(graph.nodes.some(item => item.id === "network-graph"), false);
  assert.equal(graph.nodes.some(item => item.id === "kernel-core"), true);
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
  const graphs = [graphSchema, createSetContainerGraph(),
    graphSchema.nodes.find(item => item.id === "window-render-group").childrenGraph];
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
  const group = graphSchema.nodes.find(item => item.id === "window-render-group");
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
