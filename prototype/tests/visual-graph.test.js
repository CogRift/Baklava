import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createVisualGraph } from "../modules/graph-model.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

function systemSession(env) {
  const session = env.kernel.createSession({ appId: "com.system.dynarouter.ui", uid: "system" });
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.read");
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.edit");
  return session;
}

test("VisualGraph read requires the system read capability", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = env.kernel.createSession({ appId: "untrusted.graph", uid: "alice" });
  await assert.rejects(env.core.router.visualGraphRead(session), error => error.code === "EACCES");
});

test("VisualGraph commits are atomic, persistent in Kernel state, and generation-checked", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = systemSession(env);
  const initial = await env.core.router.visualGraphRead(session);
  assert.deepEqual(initial, { generation: 0, graph: null });
  const graph = createVisualGraph(env.core.router.list());
  const first = await env.core.router.visualGraphCommit(session, graph, initial.generation);
  assert.equal(first.generation, 1);
  const loaded = await env.core.router.visualGraphRead(session);
  assert.equal(loaded.generation, 1);
  assert.equal(loaded.graph.nodes.length, graph.nodes.length);
  assert.ok(loaded.graph.nodes.some(node => node.routePath === "network.egress"));
  await assert.rejects(env.core.router.visualGraphCommit(session, graph, 0), error => error.code === "ESTALE");
});

test("VisualGraph survives Kernel reconstruction in the durable store without localStorage", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: storage
  });
  await first.ready;
  const firstSession = systemSession(first);
  const graph = createVisualGraph(first.core.router.list());
  const committed = await first.core.router.visualGraphCommit(firstSession, graph, 0);
  assert.equal(committed.generation, 1);
  const durable = await storage.get("state/visual-graph");
  assert.equal(durable.schema, "visual-graph-v1");
  assert.match(durable.seal, /^[a-f0-9]{64}$/);

  const second = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: storage
  });
  await second.ready;
  const restored = await second.core.router.visualGraphRead(systemSession(second));
  assert.equal(restored.generation, 1);
  assert.equal(restored.graph.nodes.length, graph.nodes.length);
  assert.ok(restored.graph.nodes.some(node => node.routePath === "network.egress"));
  // Loading durable state must also reactivate the compiled Router generation.
  const runtime = second.core.router.status();
  assert.equal(runtime.visualGraphGeneration, 1);
  assert.ok(runtime.generation >= 1);
});

test("VisualGraph serializes concurrent Kernel commits with fencing and generation checks", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await Promise.all([first.ready, second.ready]);
  const firstSession = systemSession(first);
  const secondSession = systemSession(second);
  const initial = await Promise.all([
    first.core.router.visualGraphRead(firstSession),
    second.core.router.visualGraphRead(secondSession)
  ]);
  assert.equal(initial[0].generation, 0);
  assert.equal(initial[1].generation, 0);
  const graphs = [
    { ...createVisualGraph(first.core.router.list()), marker: "first" },
    { ...createVisualGraph(second.core.router.list()), marker: "second" }
  ];
  const results = await Promise.allSettled([
    first.core.router.visualGraphCommit(firstSession, graphs[0], 0),
    second.core.router.visualGraphCommit(secondSession, graphs[1], 0)
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const rejected = results.find(result => result.status === "rejected");
  assert.equal(rejected.reason.code, "ESTALE");
  const latest = await first.core.router.visualGraphRead(firstSession);
  assert.equal(latest.generation, 1);
  assert.ok(["first", "second"].includes(latest.graph.marker));
});

test("VisualGraph refuses to read a durable record with a modified graph or seal", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  const session = systemSession(first);
  const graph = createVisualGraph(first.core.router.list());
  await first.core.router.visualGraphCommit(session, graph, 0);
  const stored = await storage.get("state/visual-graph");
  await storage.commit([{
    type: "put",
    key: "state/visual-graph",
    value: { ...stored, graph: { ...stored.graph, marker: "tampered" } }
  }]);
  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  await assert.rejects(
    recovered.core.router.visualGraphRead(systemSession(recovered)),
    error => error.code === "E_INTEGRITY"
  );
});

test("VisualGraph commit does not validate graph topology; it only checks the graph envelope", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = systemSession(env);
  const graph = createVisualGraph(env.core.router.list());
  graph.edges.push({ from: "window-manager", to: "surface-collector", output: 0, input: 0 });
  const result = await env.core.router.visualGraphCommit(session, graph, 0);
  assert.equal(result.generation, 1);
  await assert.rejects(
    env.core.router.visualGraphCommit(session, { id: "visual", nodes: null, edges: [] }, 1),
    error => error.code === "EINVAL"
  );
});

test("VisualGraph edit capability is required even with read access", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = env.kernel.createSession({ appId: "com.system.dynarouter.ui", uid: "system" });
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.read");
  const graph = createVisualGraph(env.core.router.list());
  await assert.rejects(env.core.router.visualGraphCommit(session, graph, 0), error => error.code === "EACCES");
});
