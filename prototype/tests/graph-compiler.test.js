import test from "node:test";
import assert from "node:assert/strict";
import {
  compileExecutionGraph, compileVisualRouterExecutionGraph, isCompiledExecutionGraph
} from "../modules/graph-compiler.js";
import { createVisualGraph } from "../modules/graph-model.js";

function graph(nodes, edges, extra = {}) {
  return { id: "test", schemaVersion: 1, nodes, edges, ...extra };
}
const port = (name, type, channel = "data", cardinality = "one") =>
  ({ name, type, channel, cardinality });

test("VisualGraph compilation creates a plan for every registered route without checking topology", () => {
  const source = createVisualGraph([
    { id: "audio.out.speaker", kind: "line", frame: "AudioFrame" },
    { id: "system.localization", kind: "line", frame: "LocalizationRequest" }
  ]);
  const broken = structuredClone(source);
  broken.edges = broken.edges.filter(edge =>
    !(edge.from === "service-api-audio.out.speaker" &&
      edge.to === "service-result-audio.out.speaker" &&
      edge.channel === "execution")
  );
  const plan = compileVisualRouterExecutionGraph(broken, {
    generation: 8, knownRoutes: ["audio.out.speaker", "system.localization", "device.camera"]
  });
  assert.ok(isCompiledExecutionGraph(plan.routerRoutes["audio.out.speaker"]));
  assert.ok(isCompiledExecutionGraph(plan.routerRoutes["system.localization"]));
  assert.ok(isCompiledExecutionGraph(plan.routerRoutes["device.camera"]),
    "even a registered path whose endpoints are absent receives a plan");
  assert.equal(Object.keys(plan.routeErrors).length, 0);
});

test("compiler creates immutable typed data and execution plans", () => {
  const source = {
    id: "source", kind: "source", inputs: [],
    outputs: [port("value", "Number"), port("next", "ExecutionSignal", "execution")]
  };
  const sink = {
    id: "sink", kind: "sink",
    inputs: [port("value", "Number"), port("activate", "ExecutionSignal", "execution")],
    outputs: []
  };
  const compiled = compileExecutionGraph(graph([
    source, sink
  ], [
    { from: "source", to: "sink", output: 0, input: 0, channel: "data" },
    { from: "source", to: "sink", output: 1, input: 1, channel: "execution" }
  ]), { generation: 7 });
  assert.equal(isCompiledExecutionGraph(compiled), true);
  assert.equal(compiled.generation, 7);
  assert.deepEqual(compiled.dataOrder, ["source", "sink"]);
  assert.deepEqual(compiled.executionOrder, ["source", "sink"]);
  assert.equal(compiled.metrics.dataEdgeCount, 1);
  assert.equal(compiled.metrics.executionEdgeCount, 1);
  assert.equal(Object.isFrozen(compiled), true);
  assert.equal(Object.isFrozen(compiled.graph.nodes[0]), true);
});

test("compiler preserves type mismatches, bad endpoints and duplicate cardinality edges", () => {
  const source = { id: "source", kind: "source", inputs: [], outputs: [port("value", "String")] };
  const sink = { id: "sink", kind: "sink", inputs: [port("value", "Number")], outputs: [] };
  const mismatch = compileExecutionGraph(graph([source, sink], [
    { from: "source", to: "sink", output: 0, input: 0 }
  ]));
  assert.equal(mismatch.metrics.dataEdgeCount, 1);
  assert.equal(mismatch.graph.edges[0].from, "source");

  const missing = compileExecutionGraph(graph([source, sink], [
    { from: "missing", to: "sink", output: 0, input: 0 }
  ]));
  assert.equal(missing.metrics.dataEdgeCount, 0,
    "malformed edge remains in source snapshot but is omitted from safe runtime indexes");
  assert.equal(missing.graph.edges.length, 1);

  const manySink = { id: "many", kind: "sink", inputs: [port("values", "Number", "data", "one")], outputs: [] };
  const duplicate = compileExecutionGraph(graph([
    { ...source, id: "a" }, { ...source, id: "b" }, manySink
  ], [
    { from: "a", to: "many", output: 0, input: 0 },
    { from: "b", to: "many", output: 0, input: 0 }
  ]));
  assert.equal(duplicate.metrics.dataEdgeCount, 2);
});

test("cycles and malformed descriptors remain compiled and are deferred to execution", () => {
  const cycle = compileExecutionGraph(graph([
    { id: "a", kind: "transform-node", inputs: [port("in", "Number")], outputs: [port("out", "Number")] },
    { id: "b", kind: "transform-node", inputs: [port("in", "Number")], outputs: [port("out", "Number")] }
  ], [
    { from: "a", to: "b", output: 0, input: 0 },
    { from: "b", to: "a", output: 0, input: 0 }
  ]));
  assert.ok(isCompiledExecutionGraph(cycle));
  const malformed = compileExecutionGraph(graph([
    { id: "bad id", inputs: "not-an-array", outputs: null }
  ], []));
  assert.ok(isCompiledExecutionGraph(malformed));
  assert.equal(malformed.graph.nodes[0].id, "bad id");
  const badGeneration = compileExecutionGraph(graph([], []), { generation: -1 });
  assert.equal(badGeneration.generation, -1,
    "graph compilation does not impose topology or descriptor validation on metadata");
});

test("compiler creates bounded nested plan indexes without rejecting empty containers", () => {
  const nested = graph([
    { id: "in", kind: "container-input", inputs: [], outputs: [port("value", "Any")] },
    { id: "out", kind: "container-output", inputs: [port("value", "Any")], outputs: [] }
  ], [{ from: "in", to: "out", output: 0, input: 0 }]);
  const parent = graph([
    { id: "container", kind: "set-container", inputs: [port("value", "Any")],
      outputs: [port("value", "Any")], childrenGraph: nested },
    { id: "empty", kind: "multi-execution", inputs: [], outputs: [] }
  ], []);
  const compiled = compileExecutionGraph(parent);
  assert.ok(isCompiledExecutionGraph(compiled));
  assert.equal(compiled.metrics.nestedGraphCount, 1);
  assert.equal(compiled.nestedPlans.container.graphId, "test");
  assert.equal(compiled.nestedPlans.container.metrics.nodeCount, 2);
  const shallow = compileExecutionGraph(parent, { maxDepth: 0 });
  assert.ok(isCompiledExecutionGraph(shallow));
  assert.equal(shallow.metrics.nestedGraphCount, 0);
});

test("incomplete disconnected graphs compile as drafts without inventing edges", () => {
  const draft = graph([
    { id: "source", kind: "source", inputs: [], outputs: [port("value", "Any")] },
    { id: "orphan", kind: "sink", inputs: [port("value", "Any")], outputs: [] }
  ], []);
  const compiled = compileExecutionGraph(draft);
  assert.equal(compiled.metrics.nodeCount, 2);
  assert.equal(compiled.metrics.dataEdgeCount, 0);
});

test("Execution wires support fan-out and fan-in on many-cardinality ports", () => {
  const source = id => ({ id, kind: "source", inputs: [],
    outputs: [port("next", "ExecutionSignal", "execution", "many")] });
  const sink = id => ({ id, kind: "sink",
    inputs: [port("activate", "ExecutionSignal", "execution", "many")], outputs: [] });
  const edges = [
    { from: "source", to: "left", output: 0, input: 0, channel: "execution" },
    { from: "source", to: "right", output: 0, input: 0, channel: "execution" },
    { from: "other", to: "left", output: 0, input: 0, channel: "execution" }
  ];
  const compiled = compileExecutionGraph(graph([
    source("source"), source("other"), sink("left"), sink("right")
  ], edges));
  assert.equal(compiled.metrics.executionEdgeCount, 3);
  assert.deepEqual(compiled.graph.edges.filter(edge => edge.from === "source").map(edge => edge.to).sort(),
    ["left", "right"]);
  assert.deepEqual(compiled.graph.edges.filter(edge => edge.to === "left").map(edge => edge.from).sort(),
    ["other", "source"]);
});

test("execution fan-in and fan-out with one-cardinality ports remain compiled", () => {
  const source = id => ({ id, kind: "source", inputs: [],
    outputs: [port("next", "ExecutionSignal", "execution", "many")] });
  const sink = id => ({ id, kind: "sink",
    inputs: [port("activate", "ExecutionSignal", "execution", "one")], outputs: [] });
  const compiled = compileExecutionGraph(graph([
    source("a"), source("b"), sink("sink")
  ], [
    { from: "a", to: "sink", output: 0, input: 0, channel: "execution" },
    { from: "b", to: "sink", output: 0, input: 0, channel: "execution" }
  ]));
  assert.equal(compiled.metrics.executionEdgeCount, 2);
});

test("cycles and malformed descriptors compile without topology validation", () => {
  const node = id => ({
    id, kind: "transform-node",
    inputs: [port("in", "Number")], outputs: [port("out", "Number")]
  });
  const cycle = compileExecutionGraph(graph([node("a"), node("b")], [
    { from: "a", to: "b", output: 0, input: 0 },
    { from: "b", to: "a", output: 0, input: 0 }
  ]));
  assert.equal(cycle.metrics.dataEdgeCount, 2);
  const malformed = compileExecutionGraph(graph([
    { id: "bad id", inputs: [], outputs: [] }
  ], []));
  assert.equal(malformed.metrics.nodeCount, 1);
  const badGeneration = compileExecutionGraph(graph([], []), { generation: -1 });
  assert.equal(badGeneration.generation, -1);
});

test("nested container indexes are compiled without requiring a valid child graph", () => {
  const nested = graph([
    { id: "in", kind: "container-input", inputs: [], outputs: [port("value", "Any")] },
    { id: "out", kind: "container-output", inputs: [port("value", "Any")], outputs: [] }
  ], [{ from: "in", to: "out", output: 0, input: 0 }]);
  const parent = graph([
    { id: "container", kind: "set-container", inputs: [port("value", "Any")],
      outputs: [port("value", "Any")], childrenGraph: nested }
  ], []);
  const compiled = compileExecutionGraph(parent);
  assert.equal(compiled.metrics.nestedGraphCount, 1);
  assert.equal(compiled.nestedPlans.container.graphId, "test");
  const shallow = compileExecutionGraph(parent, { maxDepth: 0 });
  assert.equal(shallow.metrics.nestedGraphCount, 0);
});

test("incomplete disconnected graphs compile as drafts without inventing edges", () => {
  const draft = graph([
    { id: "source", kind: "source", inputs: [], outputs: [port("value", "Any")] },
    { id: "orphan", kind: "sink", inputs: [port("value", "Any")], outputs: [] }
  ], []);
  const compiled = compileExecutionGraph(draft);
  assert.equal(compiled.metrics.nodeCount, 2);
  assert.equal(compiled.metrics.dataEdgeCount, 0);
});

test("compiler handles graphs larger than the former 4096-node and 8192-edge limits", () => {
  const nodes = Array.from({ length: 5000 }, (_, index) => ({
    id: "large-" + index, kind: "transform", inputs: [], outputs: []
  }));
  const compiled = compileExecutionGraph(graph(nodes, []));
  assert.equal(compiled.metrics.nodeCount, 5000);
  assert.equal(compiled.nodes.length, 5000);
});


test("large VisualGraph route partitioning builds endpoint indexes once", () => {
  const count = 20_000;
  const nodes = Array.from({ length: count }, (_, index) => ({
    id: "route-node-" + index,
    routerRoute: "service.large",
    routerEndpoint: index === 0,
    routerResult: index === count - 1,
    inputs: [], outputs: []
  }));
  const edges = Array.from({ length: count - 1 }, (_, index) => ({
    from: "route-node-" + index,
    to: "route-node-" + (index + 1),
    output: 0, input: 0, channel: "data"
  }));
  const compiled = compileVisualRouterExecutionGraph({
    id: "visual", generation: 9, nodes, edges
  }, { generation: 9, knownRoutes: ["service.large", "service.empty"] });
  assert.equal(compiled.metrics.routerRouteCount, 2);
  assert.equal(compiled.routerRoutes["service.large"].metrics.nodeCount, count);
  assert.equal(compiled.routerRoutes["service.large"].metrics.dataEdgeCount, count - 1);
  assert.equal(compiled.routerRoutes["service.empty"].metrics.nodeCount, 0);
});
