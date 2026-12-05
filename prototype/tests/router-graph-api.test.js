import test from "node:test";
import assert from "node:assert/strict";
import { GraphThreadPool } from "../modules/graph-thread-pool.js";
import { GraphExecutionEngine } from "../modules/graph-runtime.js";
import { compileExecutionGraph } from "../modules/graph-compiler.js";
import { createRouterGraphAPI } from "../modules/router-graph-api.js";
import definitions from "../modules/router-graph-nodes.json" with { type: "json" };

test("RouterGraphAPI registers and unregisters declarative nodes", async () => {
  const calls = [];
  const router = {
    async registerToolboxNodes(session, nodes) { calls.push(["register", session, nodes[0]]); return { status: "registered" }; },
    async unregisterToolboxNode(session, id) { calls.push(["unregister", session, id]); return true; }
  };
  const session = { schemaLevel: "system" };
  const api = createRouterGraphAPI(router, session);
  const nodeDef = definitions.nodes.find(node => node.id === "Compositor");
  assert.equal((await api.registerNode(nodeDef)).status, "registered");
  assert.equal(calls[0][2].schemaLevel, "system");
  assert.equal(await api.unregisterNode("Compositor"), true);
  assert.equal(calls[1][2], "Compositor");
});

test("RouterGraphAPI blocks nodes above the caller profile", async () => {
  const api = createRouterGraphAPI({ registerToolboxNodes() { throw new Error("must not register"); } }, { schemaLevel: "quarantine" });
  await assert.rejects(api.registerNode(definitions.nodes.find(node => node.id === "Compositor")), error => error.code === "EACCES");
});

test("Network.Request requires checkPermission before forwarding request data", () => {
  const node = definitions.nodes.find(item => item.id === "Network.Request");
  assert.deepEqual(node.requiresCapabilities, ["internet"]);
  assert.equal(node.capabilityCheck.method, "checkPermission");
  assert.equal(node.capabilityCheck.beforeExecution, true);
  assert.equal(node.capabilityCheck.forwardData, false);
});

test("Multi-Execution uses a bounded pool and never creates an instance per item", async () => {
  const pool = new GraphThreadPool({ maxConcurrency: definitions.nodes.find(item => item.id === "Multi-Execution").execution.maxConcurrency });
  let active = 0;
  let peak = 0;
  const values = await pool.map(Array.from({ length: 1000 }, (_, index) => index), async value => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return value * 2;
  });
  assert.equal(values.length, 1000);
  assert.equal(values[999], 1998);
  assert.equal(peak, 4);
  assert.deepEqual(pool.status, { active: 0, queued: 0, maxConcurrency: 4 });
  assert.equal(definitions.nodes.find(item => item.id === "Multi-Execution").execution.wasmInstancePerItem, false);
});

test("toolbox contains only graph operations and declares valid dataflow channels", () => {
  assert.deepEqual(definitions.nodes.map(node => node.id), [
    "Network.Request", "Multi-Execution", "Switch", "Compositor"
  ]);
  for (const node of definitions.nodes) {
    assert.ok(["quarantine", "isolation", "elevated", "root", "system"].includes(node.schemaLevel));
    assert.ok(Array.isArray(node.inputs) && Array.isArray(node.outputs));
  }
  const compositor = definitions.nodes.find(node => node.id === "Compositor");
  assert.equal(compositor.inputs.filter(port => (port.channel || "data") === "data").length, 2);
  assert.equal(compositor.outputs.filter(port => (port.channel || "data") === "data").length, 1);
});


test("Kernel registers camera, location and filesystem nodes in Router API Toolbox", async () => {
  const { createPrototypeEnvironment } = await import("../bootstrap.js");
  const { SYSTEM_PACKAGE_MANIFESTS } = await import("../modules/system-package-manifests.js");
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.dynarouter.ui");
  const session = env.kernel.createSession({ appId: manifest.id, uid: "system", sandboxMode: "strict" });
  for (const capability of manifest.bootstrapCapabilities) env.systemServices.grantCritical(session, capability);
  const nodes = env.core.router.toolboxNodes(session);
  const byId = new Map(nodes.map(node => [node.localId, node]));
  for (const id of [
    "system.device.camera.capture", "system.device.location.read",
    "system.filesystem.read", "system.filesystem.write", "system.filesystem.list"
  ]) assert.ok(byId.has(id), id + " must be registered by Kernel Router");
  assert.deepEqual(byId.get("system.device.camera.capture").systemApi, {
    service: "kernel.router", method: "process", path: "device.camera", action: "capture"
  });
  assert.equal(env.core.router.list().some(path => path.id === "system.filesystem"), true);
});


test("registered Kernel API graph nodes dispatch through the trusted Router callback", async () => {
  const graph = {
    id: "registered-api-test",
    generation: 4,
    nodes: [
      {
        id: "source", kind: "source", inputs: [],
        outputs: [
          { name: "path", type: "String" },
          { name: "activate", type: "ExecutionSignal", channel: "execution", cardinality: "many" }
        ]
      },
      {
        id: "camera", kind: "registered",
        inputs: [
          { name: "mockId", type: "String" },
          { name: "activate", type: "ExecutionSignal", channel: "execution", cardinality: "many" }
        ],
        outputs: [
          { name: "image", type: "ImageFrame" },
          { name: "completed", type: "ExecutionSignal", channel: "execution", cardinality: "many" }
        ],
        systemApi: {
          service: "kernel.router", method: "process", path: "device.camera", action: "capture"
        }
      },
      {
        id: "sink", kind: "sink",
        inputs: [
          { name: "image", type: "ImageFrame" },
          { name: "activate", type: "ExecutionSignal", channel: "execution", cardinality: "many" }
        ],
        outputs: [{ name: "frame", type: "ImageFrame" }]
      }
    ],
    edges: [
      { from: "source", to: "camera", output: 0, input: 0, channel: "data" },
      { from: "camera", to: "sink", output: 0, input: 0, channel: "data" },
      { from: "source", to: "camera", output: 1, input: 1, channel: "execution" },
      { from: "camera", to: "sink", output: 1, input: 1, channel: "execution" }
    ],
    outputNodeId: "sink"
  };
  const engine = new GraphExecutionEngine({ objects: new Map() });
  const calls = [];
  const frame = Object.freeze({ kind: "video-frame", source: "fixture", width: 640, height: 480 });
  const result = await engine.execute(compileExecutionGraph(graph), {
    source: "camera.color-bars"
  }, {
    session: { appId: "camera.test", uid: "test" },
    apiDispatch: async (api, input) => {
      calls.push({ api, input });
      return frame;
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].api.path, "device.camera");
  assert.equal(calls[0].api.action, "capture");
  assert.equal(calls[0].input.mockId, "camera.color-bars");
  assert.deepEqual(result.value, frame);
});
