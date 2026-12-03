import test from "node:test";
import assert from "node:assert/strict";
import { validateDrawflowConnection } from "../modules/graph-validation.js";

const source = { data: { outputs: [
  { type: "RenderTree", channel: "data", cardinality: "one" },
  { type: "OverlayLayer", channel: "data", cardinality: "one" },
  { type: "ExecutionSignal", channel: "execution", cardinality: "one" }
] } };
const target = { data: { inputs: [
  { type: "RenderTree", channel: "data", cardinality: "one" },
  { type: "OverlayLayer", channel: "data", cardinality: "one" },
  { type: "ExecutionSignal", channel: "execution", cardinality: "one" }
] }, inputs: {
  input_1: { connections: [] }, input_2: { connections: [] }, input_3: { connections: [] }
} };

test("graph ports accept only compatible data payloads", () => {
  assert.equal(validateDrawflowConnection(source, target, "output_1", "input_1").valid, true);
  assert.equal(validateDrawflowConnection(source, target, "output_2", "input_1").reason, "type_mismatch");
});

test("graph ports keep ExecutionSignal separate from ordinary data", () => {
  assert.equal(validateDrawflowConnection(source, target, "output_3", "input_3").channel, "execution");
  assert.equal(validateDrawflowConnection(source, target, "output_3", "input_1").reason, "channel_mismatch");
  assert.equal(validateDrawflowConnection(source, target, "output_1", "input_3").reason, "channel_mismatch");
});

test("Any is a data wildcard and does not erase the execution channel", () => {
  const wildcard = { data: { inputs: [{ type: "Any", channel: "data" }] }, inputs: {
    input_1: { connections: [] }
  } };
  assert.equal(validateDrawflowConnection(source, wildcard, "output_1", "input_1").valid, true);
  assert.equal(validateDrawflowConnection(source, wildcard, "output_3", "input_1").reason, "channel_mismatch");
});

test("single inputs allow one connection; many inputs accept arrays of connections", () => {
  const occupied = {
    ...target,
    data: { inputs: target.data.inputs.map((port, index) =>
      index === 0 ? { ...port, cardinality: "one" } : port) },
    inputs: { ...target.inputs, input_1: { connections: [{ node: "another-source" }, { node: "new-source" }] } }
  };
  assert.equal(validateDrawflowConnection(source, occupied, "output_1", "input_1").reason, "input_already_connected");
  const many = {
    data: { inputs: [{ type: "RenderTree", channel: "data", cardinality: "many" }] },
    inputs: { input_1: { connections: [{ node: "one" }, { node: "two" }] } }
  };
  assert.equal(validateDrawflowConnection(source, many, "output_1", "input_1").valid, true);
});
