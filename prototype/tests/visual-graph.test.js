import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createVisualGraph } from "../modules/graph-model.js";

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
