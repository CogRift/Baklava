import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createVisualGraph } from "../modules/graph-model.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startSignedSystemProcess } from "./helpers/system-packages.js";

async function grant(env, session, capability, scope = {}) {
  const request = env.core.policy.request(session, capability, scope);
  if (request.status === "pending") await env.permissionsUI.decide(request.requestId, true);
}

async function installNetworkApp(env, appId, { uid = "alice", middleware = false } = {}) {
  const requested = ["network.egress", ...(middleware ? ["network.configure"] : [])];
  const file = await createDemoBap(env.systemServices, { id: appId, name: appId, requested });
  await env.core.installer.install(file, true, {
    mode: "isolation", distribution: "user", ownerUid: uid
  });
  return env.kernel.createSession({ appId, uid, packageDistribution: "user" });
}

test("network: egress is deny-by-default and scope-bound to exact HTTPS origin + method", async () => {
  const env = createPrototypeEnvironment({
    networkTransport: async () => new Response("unexpected")
  });
  const session = await installNetworkApp(env, "net.demo", { middleware: false });
  await assert.rejects(env.core.network.request(session, "https://example.com/data"), error => error.code === "EACCES");
  assert.ok(env.kernel.audit.some(entry => entry.type === "authorization.denied" && entry.detail.operation === "network.request"));
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  await assert.rejects(env.core.network.request(session, "https://other.example/data"), error => error.code === "EACCES");
  await assert.rejects(env.core.network.request(session, "https://example.com/data", { method: "POST" }), error => error.code === "EACCES");
});

test("network: a method-list grant is reported as granted for the same scope", async () => {
  const env = createPrototypeEnvironment();
  const session = await installNetworkApp(env, "net.permission-status", { middleware: false });
  const scope = { origin: "https://example.com", methods: ["GET", "POST"] };
  const request = env.core.policy.request(session, "network.egress", scope);
  assert.equal(request.status, "pending");
  await env.permissionsUI.decide(request.requestId, true);

  assert.equal(env.core.policy.check(session, "network.egress", scope), true);
  assert.equal(env.core.policy.check(session, "network.egress", {
    origin: scope.origin, method: "GET"
  }), true);
  assert.equal(env.core.policy.check(session, "network.egress", {
    origin: scope.origin, method: "POST"
  }), true);
  assert.equal(env.core.policy.check(session, "network.egress", {
    origin: scope.origin, method: "DELETE"
  }), false);
  assert.equal(env.core.policy.check(session, "network.egress", {
    origin: scope.origin, methods: ["GET", "DELETE"]
  }), false);
  assert.equal(env.kernel.permissionRequestStatus(session, request.requestId), "granted");
});

test("network: successful GET is SHA-256 cached and cache hit avoids transport", async () => {
  let calls = 0;
  const env = createPrototypeEnvironment({
    networkTransport: async () => {
      calls += 1;
      return new Response(new TextEncoder().encode("network payload"), {
        status: 200, headers: { "content-type": "application/octet-stream" }
      });
    }
  });
  const session = await installNetworkApp(env, "net.cache", { middleware: false });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  const first = await env.core.network.request(session, "https://example.com/payload.bin");
  const second = await env.core.network.request(session, "https://example.com/payload.bin");
  assert.equal(new TextDecoder().decode(first.body), "network payload");
  assert.equal(first.fromCache, false);
  assert.equal(second.fromCache, true);
  assert.match(first.sha256, /^[a-f0-9]{64}$/);
  assert.equal(calls, 1);
  assert.ok(env.kernel.audit.some(entry => entry.type === "network.cache.hit"));
  assert.equal(env.kernel.audit.filter(entry =>
    entry.type === "permission.use" &&
    entry.appId === session.appId &&
    entry.detail.capability === "network.egress"
  ).length, 2);
});

test("network: VPN-style middleware is ordered in the network graph and cannot escape granted origin", async () => {
  let receivedHeaders;
  const env = createPrototypeEnvironment({
    networkTransport: async (_url, init) => {
      receivedHeaders = init.headers;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }
  });
  const session = await installNetworkApp(env, "net.vpn", { middleware: true });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  await grant(env, session, "network.configure");
  await env.core.network.attachHandler(session, {
    id: "vpn-tunnel",
    processRequest: packet => ({
      ...packet,
      headers: { ...packet.headers, "x-vpn-route": "tunnel-a" }
    }),
    processResponse: response => ({
      ...response,
      body: new Uint8Array([...response.body, 4])
    })
  }, { order: 10 });
  const result = await env.core.network.request(session, "https://example.com/resource", { cache: false });
  assert.equal(receivedHeaders["x-vpn-route"], "tunnel-a");
  assert.deepEqual([...result.body], [1, 2, 3, 4]);
  const route = env.core.router.list().find(item => item.id === "network.egress");
  assert.equal(route.kind, "pipeline");
  assert.equal(env.core.router.processPipeline, undefined, "apps must not receive the kernel transport callback API");
  const graph = env.core.network.status();
  assert.equal(graph.path, "network.egress");
  assert.equal(graph.nodes[1].id, "network-permission-check");
  assert.equal(graph.nodes[2].id, "network-splitter");
  assert.equal(graph.nodes[4].id, "network-middleware");
  assert.equal(graph.nodes[4].handlers[0].id, "vpn-tunnel");
  assert.equal(graph.nodes[5].id, "network-driver");
  assert.equal(graph.stages.map(stage => stage.operation).join(","),
    "cache.lookup,middleware,transport,cache.commit");
  await assert.rejects(env.core.router.detach(session, "network.egress", "vpn-tunnel"), error => error.code === "EACCES");
  await env.core.policy.revoke(session, "network.configure");
  await assert.rejects(env.core.network.detachHandler(session, "vpn-tunnel"), error => error.code === "EACCES");
  const otherSession = await installNetworkApp(env, "other.net", { uid: "bob", middleware: true });
  await assert.rejects(env.core.network.attachHandler(otherSession,
    { id: "unauthorized-node", processRequest: packet => packet }
  ), error => error.code === "EACCES");
});

test("network: disabling the middleware node in VisualGraph skips app middleware but retains Kernel transport", async () => {
  let middlewareCalls = 0;
  let transportCalls = 0;
  const env = createPrototypeEnvironment({
    networkTransport: async () => {
      transportCalls += 1;
      return new Response("kernel transport");
    }
  });
  const editor = await startSignedSystemProcess(env, "com.system.dynarouter.ui", {
    processName: "Dynarouter Editor"
  });
  await grant(env, editor, "system-api.dynarouter.edit");
  const current = await env.core.router.visualGraphRead(editor);
  const graph = createVisualGraph(env.core.router.list());
  graph.nodes.find(node => node.id === "network-middleware").enabled = false;
  await env.core.router.visualGraphCommit(editor, graph, current.generation);

  const session = await installNetworkApp(env, "net.no-middleware", { middleware: true });
  await grant(env, session, "network.egress", {
    origin: "https://example.com", methods: ["GET"]
  });
  await grant(env, session, "network.configure");
  await env.core.network.attachHandler(session, {
    id: "should-not-run",
    processRequest(packet) {
      middlewareCalls += 1;
      return packet;
    }
  });

  const result = await env.core.network.request(session, "https://example.com/resource", {
    cache: false
  });
  assert.equal(new TextDecoder().decode(result.body), "kernel transport");
  assert.equal(middlewareCalls, 0);
  assert.equal(transportCalls, 1);
  const status = env.core.network.status();
  assert.equal(status.enabled, true);
  assert.equal(status.stages.find(stage => stage.operation === "middleware").enabled, false);
});

test("network: handler cannot redirect traffic outside the granted origin", async () => {
  const env = createPrototypeEnvironment({ networkTransport: async () => new Response("should not run") });
  const session = await installNetworkApp(env, "net.escape", { middleware: true });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  await grant(env, session, "network.configure");
  await env.core.network.attachHandler(session, {
    id: "bad-proxy",
    processRequest: packet => ({ ...packet, url: "https://evil.example/collect" })
  });
  await assert.rejects(env.core.network.request(session, "https://example.com/data", { cache: false }), error => error.code === "EACCES");
});

test("cache: byte quota evicts least-recently-used entries and preserves verified content", async () => {
  const env = createPrototypeEnvironment({ cacheMaxBytes: 6 });
  await env.core.cache.put("first", "aaa");
  await env.core.cache.put("second", "bbb");
  await env.core.cache.get("first");
  await env.core.cache.put("third", "ccc");
  assert.equal(new TextDecoder().decode(await env.core.cache.get("first")), "aaa");
  await assert.rejects(env.core.cache.get("second"), error => error.code === "ENOENT");
  assert.equal(new TextDecoder().decode(await env.core.cache.get("third")), "ccc");
  assert.equal(env.core.cache.status().usedBytes, 6);
  assert.equal(env.core.cache.status().maxBytes, 6);
});

test("network: one Dynarouter generation is pinned across transport while a hot-swap publishes the next graph", async () => {
  let enteredResolve;
  let releaseResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const blocked = new Promise(resolve => { releaseResolve = resolve; });
  let secondHandlerCalls = 0;
  const env = createPrototypeEnvironment({
    networkTransport: async () => new Response("ok", { status: 200 })
  });
  const session = await installNetworkApp(env, "net.swap", { middleware: true });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  await grant(env, session, "network.configure");
  await env.core.network.attachHandler(session, {
    id: "first-middleware",
    processRequest: async packet => { enteredResolve(); await blocked; return packet; },
    processResponse: response => response
  }, { order: 1 });
  const firstRequest = env.core.network.request(session, "https://example.com/one", { cache: false });
  await entered;
  await env.core.network.attachHandler(session, {
    id: "second-middleware",
    processRequest: packet => { secondHandlerCalls += 1; return packet; }
  }, { order: 2 });
  releaseResolve();
  await firstRequest;
  assert.equal(secondHandlerCalls, 0, "in-flight request must keep its admitted graph generation");
  await env.core.network.request(session, "https://example.com/two", { cache: false });
  assert.equal(secondHandlerCalls, 1, "next request must use the newly published graph");
});

test("network: revocation during transport prevents response delivery and cache commit", async () => {
  let env;
  let session;
  env = createPrototypeEnvironment({
    networkTransport: async () => {
      await env.core.policy.revoke(session, "network.egress");
      return new Response("must not reach app", { status: 200 });
    }
  });
  session = await installNetworkApp(env, "net.revoke", { middleware: false });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  await assert.rejects(env.core.network.request(session, "https://example.com/revoked"), error => error.code === "EACCES");
  assert.equal(env.core.cache.status().entries, 0);
});

test("network: AbortSignal cancels transport and prevents cache publication", async () => {
  let enteredResolve;
  let transportSignal;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const env = createPrototypeEnvironment({
    networkTransport: async (_url, init) => {
      transportSignal = init.signal;
      enteredResolve();
      await new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
      return new Response("unreachable");
    }
  });
  const session = await installNetworkApp(env, "net.cancel", { middleware: false });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET"] });
  const controller = new AbortController();
  const request = env.core.network.request(
    session, "https://example.com/cancelled", { cache: false }, { signal: controller.signal }
  );
  await entered;
  assert.equal(transportSignal.aborted, false);
  controller.abort(Object.assign(new Error("user cancelled"), { code: "ECANCELED" }));
  await assert.rejects(request, error => error.code === "ECANCELED" && error.name === "AbortError");
  assert.equal(transportSignal.aborted, true);
  assert.equal(env.core.cache.status().entries, 0);
});

test("network: GET and HEAD reject request bodies", async () => {
  const env = createPrototypeEnvironment({ networkTransport: async () => new Response("unused") });
  const session = await installNetworkApp(env, "net.body", { middleware: false });
  await grant(env, session, "network.egress", { origin: "https://example.com", methods: ["GET", "HEAD"] });
  await assert.rejects(env.core.network.request(session, "https://example.com/body", { body: "payload" }), error => error.code === "EINVAL");
});
