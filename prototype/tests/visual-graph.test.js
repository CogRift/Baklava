import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createAudioProviderSession } from "./helpers/audio-provider.js";
import { createVisualGraph } from "../modules/graph-model.js";
import { createDemoBap } from "../modules/system-installer.js";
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

test("VisualGraph Apply compiles a broken ui.design route and defers failure until render", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = systemSession(env);
  const graph = createVisualGraph(env.core.router.list());
  graph.edges = graph.edges.filter(edge =>
    !(edge.from === "ui-compositor" && edge.to === "ui-effects" &&
      edge.channel === "execution")
  );

  const committed = await env.core.router.visualGraphCommit(session, graph, 0);
  assert.equal(committed.generation, 1);
  assert.equal(committed.visualGraphPlan.routes["ui.design"].enabled, true);
  assert.equal(Object.hasOwn(committed.visualGraphPlan.uiDesign, "runtimeReady"), false,
    "Apply must not calculate route validity");

  const stored = await env.core.router.visualGraphRead(session);
  assert.equal(stored.generation, 1);
  assert.deepEqual(stored.graph.edges, graph.edges);
  assert.equal(env.core.router.status().visualGraphGeneration, 1);
  assert.equal(env.core.router.status().generation >= 2, true,
    "Router publishes the saved generation despite the broken route");
});

test("VisualGraph Apply compiles routes despite connected port type mismatches", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = systemSession(env);
  const graph = createVisualGraph(env.core.router.list());
  const audioSource = graph.nodes.find(node =>
    node.routerEndpoint === true && node.routerRoute === "audio.out.speaker"
  );
  const audioSink = graph.nodes.find(node =>
    node.routerResult === true && node.routerRoute === "audio.out.speaker"
  );
  audioSource.outputs[0].type = "Number";
  audioSink.inputs[0].type = "String";

  const committed = await env.core.router.visualGraphCommit(session, graph, 0);
  assert.equal(committed.generation, 1);
  assert.equal(committed.visualGraphPlan.routes["audio.out.speaker"].enabled, true);
  assert.equal(committed.executionGraph.routeErrors["audio.out.speaker"], undefined);
  assert.ok(committed.executionGraph.routerRoutes["audio.out.speaker"],
    "type-inconsistent paths still compile to an executable plan");
  assert.equal(committed.visualGraphPlan.routes["system.localization"].enabled, true);
  assert.ok(committed.executionGraph.routerRoutes["system.localization"]);
});

test("VisualGraph edit capability is required even with read access", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = env.kernel.createSession({ appId: "com.system.dynarouter.ui", uid: "system" });
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.read");
  const graph = createVisualGraph(env.core.router.list());
  await assert.rejects(env.core.router.visualGraphCommit(session, graph, 0), error => error.code === "EACCES");
});

test("Router executes an attached service through the compiled graph and fails closed when disconnected", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const editor = systemSession(env);
  const initial = await env.core.router.visualGraphRead(editor);
  const graph = createVisualGraph(env.core.router.list());
  const committed = await env.core.router.visualGraphCommit(editor, graph, initial.generation);

  const routePlan = committed.executionGraph.routerRoutes["audio.out.speaker"];
  assert.ok(routePlan, "audio route must have a compiled ExecutionGraph");
  assert.deepEqual(routePlan.graph.nodes.map(node => node.id).sort(), [
    "audio-speaker-buffer",
    "service-api-audio.out.speaker",
    "service-result-audio.out.speaker"
  ]);
  assert.equal(routePlan.graph.nodes.some(node =>
    node.kind === "kernel-core" || node.kernelBoundary === true
  ), false);
  assert.ok(routePlan.graph.edges.some(edge =>
    edge.from === "service-api-audio.out.speaker" &&
    edge.to === "audio-speaker-buffer" &&
    edge.channel === "data"
  ));
  assert.ok(routePlan.graph.edges.some(edge =>
    edge.from === "audio-speaker-buffer" &&
    edge.to === "service-result-audio.out.speaker" &&
    edge.channel === "data"
  ));
  assert.ok(routePlan.graph.edges.some(edge =>
    edge.from === "service-api-audio.out.speaker" &&
    edge.to === "audio-speaker-buffer" &&
    edge.channel === "execution"
  ));
  assert.ok(routePlan.graph.edges.some(edge =>
    edge.from === "audio-speaker-buffer" &&
    edge.to === "service-result-audio.out.speaker" &&
    edge.channel === "execution"
  ));
  assert.equal(routePlan.graph.edges.some(edge =>
    edge.from === "service-api-audio.out.speaker" &&
    edge.to === "service-result-audio.out.speaker"
  ), false, "speaker route must execute through the PCM buffer stage");

  const packageFile = await createDemoBap(env.systemServices, {
    id: "graph.route.integration",
    name: "Graph Route Integration",
    requested: ["audio.out.speaker", "fs.io.transform"]
  });
  const app = await env.core.installer.install(packageFile, true);
  const session = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard"
  });
  await env.systemServices.setAppPermission(
    app.id, "audio.out.speaker", true, { path: "audio.out.speaker" }, "local"
  );
  await env.systemServices.setAppPermission(
    app.id, "fs.io.transform", true, {}, "local"
  );
  const transformed = await env.modules.router.transform(session, {
    instanceId: "graph-transform-handler",
    async transform({ requestToken, payload }) {
      return { requestToken, payload: payload + "-through-graph" };
    }
  }, "payload");
  assert.equal(transformed, "payload-through-graph");
  const providerSession = await createAudioProviderSession(env);
  await env.core.router.attach(providerSession, "audio.out.speaker", {
    stateless: true,
    async process(frame) {
      return { samples: frame.samples.length, dispatchedBy: "registered-service" };
    }
  });

  const result = await env.core.router.process(session, "audio.out.speaker", {
    samples: new Float32Array(128), sampleRate: 48000
  });
  assert.deepEqual(result, { samples: 128, dispatchedBy: "registered-service" });

  const disconnected = structuredClone(graph);
  disconnected.edges = disconnected.edges.filter(edge =>
    !(
      edge.to === "service-result-audio.out.speaker" &&
      edge.from === "audio-speaker-buffer"
    ) &&
    !(
      edge.to === "service-result-fs.io.transform" &&
      edge.from === "service-api-fs.io.transform"
    )
  );
  await env.core.router.visualGraphCommit(editor, disconnected, committed.generation);
  await assert.rejects(
    env.core.router.process(session, "audio.out.speaker", {
      samples: new Float32Array(8), sampleRate: 48000
    }),
    error => error.code === "ENOTCONN"
  );
  await assert.rejects(
    env.modules.router.transform(session, {
      instanceId: "graph-transform-handler",
      async transform({ requestToken, payload }) {
        return { requestToken, payload };
      }
    }, "must-not-run"),
    error => error.code === "ENOTCONN"
  );
});
