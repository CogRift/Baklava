import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { GraphExecutionEngine } from "../modules/graph-runtime.js";
import { GraphHandlerWorkerRuntime } from "../modules/graph-handler-worker-runtime.js";
import {
  createMultiExecutionContainer, createConstant, createGlobalVariable,
  createLocalVariable, createHandler, withExecutionPorts
} from "../modules/graph-model.js";

const source = (id, name, type) => withExecutionPorts({
  id, label: id, kind: "source", x: 0, y: 0,
  inputs: [], outputs: [{ name, type }]
});
const sink = (id, name, type) => withExecutionPorts({
  id, label: id, kind: "sink", x: 400, y: 0,
  inputs: [{ name, type }], outputs: []
});
const execEdge = (from, to, output, input) => ({
  from, to, output, input, channel: "execution"
});
const dataEdge = (from, to, output = 0, input = 0) => ({
  from, to, output, input, channel: "data"
});

function createEngine({ handlers = {}, objectMap = new Map() } = {}) {
  return new GraphExecutionEngine({
    objects: {
      async get(session, scope, name, scopeId) {
        const key = [session?.uid, session?.appId, scope, scopeId, name].join(":");
        if (!objectMap.has(key)) {
          const error = new Error("Missing " + name);
          error.code = "ENOENT";
          throw error;
        }
        return structuredClone(objectMap.get(key));
      },
      async set(session, scope, name, value, scopeId) {
        const key = [session?.uid, session?.appId, scope, scopeId, name].join(":");
        objectMap.set(key, structuredClone(value));
        return structuredClone(value);
      }
    },
    resolveHandler: (_session, id) => handlers[id] || null,
    handlerExecutor: {
      execute(handler, payload, context) {
        return handler.process(payload, context);
      }
    }
  });
}

test("multi-execution creates one key-value result per item and isolates item scopes", async () => {
  const block = createMultiExecutionContainer("multi", 0, 0, { multiplicity: "each", key: "id" });
  const input = source("items-source", "items", "KeyValueObject[]");
  const output = sink("results-sink", "results", "KeyValueObject[]");
  const graph = {
    id: "multi-test", schemaVersion: 7,
    inputs: [{ name: "items", type: "KeyValueObject[]" }],
    outputNodeId: output.id,
    nodes: [input, block, output],
    edges: [
      dataEdge(input.id, block.id, 0, 0),
      execEdge(input.id, block.id, 1, 1),
      dataEdge(block.id, output.id, 0, 0),
      execEdge(block.id, output.id, 1, 1)
    ]
  };
  const engine = createEngine();
  const result = await engine.execute(graph, {
    items: [{ id: "a", amount: 10 }, { id: "b", amount: 20 }]
  }, { session: { uid: "u", appId: "app" }, scopeId: "run-1" });

  assert.deepEqual(result.value, [
    { key: "a", value: { id: "a", amount: 10 } },
    { key: "b", value: { id: "b", amount: 20 } }
  ]);
  assert.ok(result.executed.includes("multi"));
});

test("keyed multi-execution rejects duplicate stable keys before any iteration", async () => {
  const block = createMultiExecutionContainer("multi-keyed", 0, 0, { multiplicity: "keyed", key: "id" });
  const input = source("source", "items", "KeyValueObject[]");
  const output = sink("sink", "results", "KeyValueObject[]");
  const graph = {
    id: "duplicate-key-test", schemaVersion: 7, outputNodeId: output.id,
    nodes: [input, block, output],
    edges: [
      dataEdge("source", "multi-keyed"), execEdge("source", "multi-keyed", 1, 1),
      dataEdge("multi-keyed", "sink"), execEdge("multi-keyed", "sink", 1, 1)
    ]
  };
  await assert.rejects(
    () => createEngine().execute(graph, { items: [{ id: "same" }, { id: "same" }] }),
    error => error.code === "EEXIST"
  );
});

test("unconnected graph inputs receive deterministic empty values based on their declared type", async () => {
  const trigger = withExecutionPorts({
    id: "trigger",
    label: "Trigger",
    kind: "source",
    x: 0,
    y: 0,
    inputs: [],
    outputs: [{ name: "value", type: "Boolean" }]
  });
  const receiver = withExecutionPorts({
    id: "receiver",
    label: "Receiver",
    kind: "registered",
    x: 240,
    y: 0,
    inputs: [
      { name: "number", type: "Number" },
      { name: "text", type: "String" },
      { name: "object", type: "KeyValueObject<Key<String>,Value<Any>>" },
      { name: "array", type: "Array<Value<Number>>" },
      { name: "samples", type: "Float32Array" },
      { name: "enabled", type: "Boolean" },
      { name: "unknown", type: "Any" },
      { name: "manyNumbers", type: "Number", cardinality: "many" },
      { name: "explicit", type: "String" },
      { name: "wrappedNumber", type: "Value<Number>" },
      { name: "audio", type: "AudioBuffer" }
    ],
    outputs: [{ name: "result", type: "Any" }],
    systemApi: { service: "test", method: "capture" }
  });
  const graph = {
    id: "typed-empty-inputs",
    schemaVersion: 1,
    nodes: [trigger, receiver],
    edges: [
      { from: "trigger", to: "receiver", output: 1, input: 11, channel: "execution" }
    ]
  };
  let received = null;
  const result = await createEngine().execute(graph, {
    explicit: "kept"
  }, {
    apiDispatch: async (_api, inputs) => {
      received = inputs;
      return inputs;
    }
  });

  assert.ok(result.executed.includes("receiver"));
  assert.equal(received.number, 0);
  assert.equal(received.text, "");
  assert.deepEqual(received.object, {});
  assert.deepEqual(received.array, []);
  assert.ok(received.samples instanceof Float32Array);
  assert.equal(received.samples.length, 0);
  assert.equal(received.enabled, false);
  assert.deepEqual(received.unknown, {});
  assert.deepEqual(received.manyNumbers, []);
  assert.equal(received.explicit, "kept");
  assert.equal(received.wrappedNumber, 0);
  assert.deepEqual(received.audio, {
    samples: new Float32Array(0),
    sampleRate: 48000
  });
});

test("constants emit immutable typed values without an execution channel", async () => {
  const constant = createConstant("constant", 0, 0, { answer: 42 });
  const output = sink("output", "value", "KeyValueObject");
  const graph = {
    id: "constant-test", schemaVersion: 7, outputNodeId: output.id,
    nodes: [constant, output],
    edges: [dataEdge("constant", "output", 0, 0)]
  };
  assert.equal(constant.inputs.some(port => port.channel === "execution"), false);
  assert.equal(constant.outputs.some(port => port.channel === "execution"), false);
  const result = await createEngine().execute(graph);
  assert.deepEqual(result.value, { answer: 42 });
});

test("local variables are scoped by application, user and graph invocation", async () => {
  const sourceNode = source("object-source", "object", "KeyValueObject");
  const writeNode = createLocalVariable("write-variable", 0, 0, "counter");
  writeNode.operation = "write";
  const readNode = createLocalVariable("read-variable", 0, 0, "counter");
  readNode.operation = "read";
  const output = sink("result", "value", "KeyValueObject");
  const graph = {
    id: "local-variable-test", schemaVersion: 7, outputNodeId: output.id,
    nodes: [sourceNode, writeNode, readNode, output],
    edges: [
      dataEdge("object-source", "write-variable"),
      execEdge("object-source", "write-variable", 1, 1),
      dataEdge("read-variable", "result"),
      execEdge("write-variable", "read-variable", 1, 1),
      execEdge("read-variable", "result", 1, 1)
    ]
  };
  const engine = createEngine();
  const session = { uid: "user-1", appId: "app-1" };
  const first = await engine.execute(graph, { object: { count: 7 } }, {
    session, scopeId: "window-1"
  });
  const second = await engine.execute(graph, { object: { count: 99 } }, {
    session, scopeId: "window-2"
  });
  assert.deepEqual(first.value, { count: 7 });
  assert.deepEqual(second.value, { count: 99 });
});

test("handlers run only through registered IDs and missing handlers fail locally", async () => {
  const handler = createHandler("handler-node", 0, 0, "test.double");
  const input = source("input", "value", "Number");
  const output = sink("output", "value", "Number");
  const graph = {
    id: "handler-test", schemaVersion: 7, outputNodeId: output.id,
    nodes: [input, handler, output],
    edges: [
      dataEdge("input", "handler-node"),
      execEdge("input", "handler-node", 1, 1),
      dataEdge("handler-node", "output"),
      execEdge("handler-node", "output", 1, 1)
    ]
  };
  const engine = createEngine({
    handlers: { "test.double": { async process(value) { return value * 2; } } }
  });
  const result = await engine.execute(graph, { value: 21 });
  assert.equal(result.value, 42);

  await assert.rejects(
    () => createEngine().execute(graph, { value: 21 }),
    error => error.code === "ENOENT"
  );
});

test("nested multi-execution has a bounded item count", async () => {
  const block = createMultiExecutionContainer("large", 0, 0);
  const input = source("source", "items", "KeyValueObject[]");
  const graph = {
    id: "budget-test", schemaVersion: 7,
    nodes: [input, block],
    edges: [dataEdge("source", "large"), execEdge("source", "large", 1, 1)]
  };
  await assert.rejects(
    () => createEngine().execute(graph, { items: Array.from({ length: 1001 }, (_, id) => ({ id })) }),
    error => error.code === "E2BIG"
  );
});


test("CPU-bound graph handler is isolated in a disposable Worker and watchdog preserves the main event loop", async () => {
  const runtime = new GraphHandlerWorkerRuntime({
    workerFactory: source => new Worker(source, { eval: true }),
    timeoutMs: 1200,
    maxConcurrent: 2
  });
  let heartbeats = 0;
  const heartbeat = setInterval(() => { heartbeats += 1; }, 10);
  try {
    await assert.rejects(
      runtime.execute({ process() { while (true) {} } }, null, {
        session: { appId: "test.cpu-bound", uid: "alice" }
      }),
      error => error.code === "ETIMEDOUT"
    );
  } finally {
    clearInterval(heartbeat);
  }
  assert.ok(heartbeats > 10, "the main event loop must remain responsive while the Worker is stuck");
  const result = await runtime.execute({
    async process(value) { return value * 2; }
  }, 21, { session: { appId: "test.cpu-bound", uid: "alice" } });
  assert.equal(result, 42, "a timed-out Worker must not poison later executions");
  assert.equal(runtime.status.active, 0);
  assert.equal(runtime.status.failures, 1);
});
