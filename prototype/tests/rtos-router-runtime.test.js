import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { EventEmitter } from "node:events";
import { compileRouterThread, inspectRouterThreadModule } from "../modules/wasm-router-compiler.js";
import { RtosRouterRuntime } from "../modules/rtos-router-runtime.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createDemoUserSession, installDemoUserPackage, startSignedSystemProcess } from "./helpers/system-packages.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { createVisualGraph } from "../modules/graph-model.js";

const route = {
  routePath: "ui.design",
  capability: "ui.design",
  generation: 1
};

test("RTOS compiler emits a valid WASM module with one Kernel IPC import and bounded memory", async () => {
  const wasm = compileRouterThread(route);
  const inspected = await inspectRouterThreadModule(wasm);
  assert.deepEqual(inspected.imports, [
    { module: "kernel", name: "ipc", kind: "function" }
  ]);
  assert.deepEqual(inspected.exports.map(item => [item.name, item.kind]), [
    ["memory", "memory"], ["run", "function"]
  ]);
  assert.equal(inspected.metadata.routePath, "ui.design");
  assert.equal(inspected.metadata.generation, 1);
  assert.equal(inspected.metadata.executionChannel, "ExecutionSignal");
  assert.equal(inspected.metadata.failurePolicy, "fail-closed");
  assert.equal(inspected.metadata.schedulingClass, "normal");
  assert.equal(inspected.metadata.maxPayloadBytes, 128 * 1024);
  assert.equal(inspected.metadata.memoryPages, 3);
  const instance = await WebAssembly.instantiate(inspected.module, { kernel: { ipc: () => 0 } });
  assert.equal(instance.exports.memory.buffer.byteLength, 3 * 64 * 1024,
    "the WASM memory is sized for the expanded RTOS budget");
  assert.equal(inspected.module instanceof WebAssembly.Module, true);
});

test("WASM run enters the capability-gated Kernel IPC import", async () => {
  const wasm = compileRouterThread(route);
  const { module } = await inspectRouterThreadModule(wasm);
  let instance;
  let received = null;
  instance = await WebAssembly.instantiate(module, {
    kernel: {
      ipc(pointer, length) {
        received = JSON.parse(new TextDecoder().decode(
          new Uint8Array(instance.exports.memory.buffer, pointer, length)
        ));
        return 0;
      }
    }
  });
  const envelope = {
    callId: 7, routePath: "ui.design", capability: "ui.design",
    generation: 1, payload: { component: "Card" }
  };
  const bytes = new TextEncoder().encode(JSON.stringify(envelope));
  new Uint8Array(instance.exports.memory.buffer, 128, bytes.length).set(bytes);
  assert.equal(instance.exports.run(128, bytes.length), 0);
  assert.deepEqual(received, envelope);
});

test("RTOS compiler rejects malformed routes, capabilities, generations and memory budgets", () => {
  assert.throws(() => compileRouterThread({ ...route, routePath: "../escape" }), /routePath/);
  assert.throws(() => compileRouterThread({ ...route, capability: "bad capability" }), /capability/);
  assert.throws(() => compileRouterThread({ ...route, generation: 0 }), /generation/);
  assert.throws(() => compileRouterThread({ ...route, memoryPages: 2 }), /enough 64 KiB pages/);
  assert.throws(() => compileRouterThread({ ...route, maxPayloadBytes: 300 * 1024 }), /payload limit/);
  assert.throws(() => compileRouterThread({ ...route, failurePolicy: "bypass" }), /not implemented/);
  assert.throws(() => compileRouterThread({ ...route, statePolicy: "state-transfer" }), /not implemented/);
});

function makeRuntime(t, { dispatcher, callTimeoutMs = 1000, workerFactory = null } = {}) {
  const env = createPrototypeEnvironment({ documentRef: null });
  const runtime = new RtosRouterRuntime({
    threadgen: env.threadgen,
    WorkerCtor: Worker,
    workerFactory: workerFactory || null,
    dispatcher: dispatcher || (async (_session, path, payload, context) => ({
      path, generation: context.generation, payload
    })),
    watchdogMs: 2000,
    callTimeoutMs
  });
  t.after(async () => {
    await runtime.dispose();
    env.kernel.disposeSessions?.();
  });
  return { env, runtime };
}

test("browser Worker errors retain the RTOS route and source location", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const failures = [];
  class BrokenBrowserWorker {
    #listeners = new Map();
    addEventListener(type, listener) {
      const listeners = this.#listeners.get(type) || [];
      listeners.push(listener);
      this.#listeners.set(type, listeners);
    }
    postMessage(message) {
      if (message?.type !== "BOOT") return;
      queueMicrotask(() => {
        for (const listener of this.#listeners.get("error") || []) {
          listener({
            message: "",
            filename: "http://127.0.0.1:8765/modules/rtos-thread-worker.js",
            lineno: 91,
            colno: 6
          });
        }
      });
    }
    terminate() {}
  }
  const runtime = new RtosRouterRuntime({
    threadgen: env.threadgen,
    workerFactory: () => new BrokenBrowserWorker(),
    dispatcher: async () => ({ ok: true }),
    onFailure: (error, snapshot) => failures.push({ error, snapshot })
  });
  t.after(async () => {
    await runtime.dispose();
    env.kernel.disposeSessions?.();
  });
  const session = env.kernel.createSession({ appId: "com.test.rtos.worker-error", uid: "u1" });
  await assert.rejects(runtime.startPath(session, route), error => {
    assert.equal(error.code, "EWORKER");
    assert.match(error.message, /Router Worker "ui\.design" failed/);
    assert.match(error.message, /rtos-thread-worker\.js:91:6/);
    return true;
  });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].snapshot.routePath, "ui.design");
  assert.match(failures[0].error.message, /rtos-thread-worker\.js:91:6/);
});

test("RTOS runtime boots a dedicated WASM Worker and routes payload through Kernel IPC", async t => {
  const { env, runtime } = makeRuntime(t);
  const session = env.kernel.createSession({ appId: "com.test.rtos", uid: "u1" });
  const started = await runtime.startPath(session, route);
  assert.equal(started.state, "ready");
  assert.equal(started.cache, "built-on-miss");

  const result = await runtime.dispatch(session, "ui.design", { component: "Card", value: 42 });
  assert.deepEqual(result, {
    path: "ui.design",
    generation: 1,
    payload: { component: "Card", value: 42 }
  });
  assert.equal(runtime.status(session).threads[0].inFlight, 0);
});

test("RTOS runtime resolves a large supervisor-owned response through an opaque reference", async t => {
  const expected = {
    packages: Array.from({ length: 900 }, (_, index) => ({
      id: "package." + index,
      name: "Package " + index,
      detail: "metadata-" + String(index).padStart(3, "0") + "-".repeat(220)
    }))
  };
  const { env, runtime } = makeRuntime(t, { dispatcher: async () => expected });
  const session = env.kernel.createSession({ appId: "com.test.rtos.large-response", uid: "u1" });
  await runtime.startPath(session, route);
  const result = await runtime.dispatch(session, "ui.design", { request: "large-response" });
  assert.deepEqual(result, expected);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength > 128 * 1024);
  assert.equal(runtime.status(session).threads[0].state, "ready",
    "a large response must not terminate the RTOS route Worker");
  assert.equal(runtime.status(session).threads[0].inFlight, 0);
});

test("large ui.design request is retained by the supervisor and only a call-scoped reference crosses WASM", async t => {
  let receivedPayload = null;
  let workerDispatchPayload = null;
  const { env, runtime } = makeRuntime(t, {
    workerFactory: () => {
      const worker = new Worker(new URL("../modules/rtos-thread-worker.js", import.meta.url), { type: "module" });
      const postMessage = worker.postMessage.bind(worker);
      worker.postMessage = message => {
        if (message?.type === "DISPATCH") workerDispatchPayload = structuredClone(message.payload);
        return postMessage(message);
      };
      return worker;
    },
    dispatcher: async (_session, path, payload, context) => {
      receivedPayload = { path, payload, threadId: context.threadId };
      return { accepted: true, childCount: payload.children.length };
    }
  });
  const session = env.kernel.createSession({ appId: "com.test.rtos.large-ui-request", uid: "u1" });
  await runtime.startPath(session, route);
  const payload = {
    kind: "component", component: "Column", props: {},
    children: Array.from({ length: 850 }, (_, index) => ({
      kind: "component", component: "Text",
      props: { value: "application-row-" + index + "-" + "detail ".repeat(14) },
      children: []
    }))
  };
  const expectedBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  assert.ok(expectedBytes > 128 * 1024, "fixture must exceed the expanded WASM envelope");

  const result = await runtime.dispatch(session, "ui.design", payload);
  assert.deepEqual(result, { accepted: true, childCount: 850 });
  assert.equal(Object.keys(workerDispatchPayload).length, 1,
    "only the opaque reference is transferred to the WASM worker");
  assert.match(workerDispatchPayload.__baklavaSupervisorRequestRef, /^rtos-\d+:1:\d+:request$/);
  assert.equal(receivedPayload.path, "ui.design");
  assert.deepEqual(receivedPayload.payload, payload,
    "the supervisor resolves the opaque reference to the exact original payload");
  assert.equal(runtime.status(session).threads[0].state, "ready");
  assert.equal(runtime.status(session).deferredRequestBytes, 0,
    "the request reference is released as soon as the worker acknowledges completion");
});

test("an application cannot spoof a supervisor-owned ui.design request reference", async t => {
  const { env, runtime } = makeRuntime(t);
  const session = env.kernel.createSession({ appId: "com.test.rtos.spoof-reference", uid: "u1" });
  await runtime.startPath(session, route);
  await assert.rejects(runtime.dispatch(session, "ui.design", {
    __baklavaSupervisorRequestRef: "another-thread:1:1:request"
  }), error => error.code === "EACCES");
  assert.equal(runtime.status(session).threads[0].state, "ready");
  assert.equal(runtime.status(session).deferredRequestBytes, 0);
});

test("large requests on routes other than ui.design remain fail-closed", async t => {
  const { env, runtime } = makeRuntime(t);
  const session = env.kernel.createSession({ appId: "com.test.rtos.no-large-network", uid: "u1" });
  const networkRoute = { ...route, routePath: "network.egress", capability: "network.egress" };
  await runtime.startPath(session, networkRoute);
  const payload = { data: "x".repeat(160 * 1024) };
  await assert.rejects(runtime.dispatch(session, "network.egress", payload), error => error.code === "E2BIG");
  assert.equal(runtime.status(session).threads[0].state, "ready");
});

test("RTOS runtime cancels one in-flight dispatch without terminating the route thread", async t => {
  let enteredResolve;
  let abortedResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const aborted = new Promise(resolve => { abortedResolve = resolve; });
  const { env, runtime } = makeRuntime(t, {
    dispatcher: async (_session, _path, _payload, context) => {
      enteredResolve();
      await new Promise((resolve, reject) => {
        context.signal.addEventListener("abort", () => {
          abortedResolve();
          reject(context.signal.reason);
        }, { once: true });
      });
    }
  });
  const session = env.kernel.createSession({ appId: "com.test.rtos.cancel", uid: "u1" });
  await runtime.startPath(session, route);
  const controller = new AbortController();
  const largePayload = {
    kind: "component", component: "Column", props: {},
    children: Array.from({ length: 850 }, (_, index) => ({
      kind: "component", component: "Text", props: { value: "cancel-" + index + "-" + "x".repeat(140) }, children: []
    }))
  };
  const call = runtime.dispatch(session, "ui.design", largePayload, { signal: controller.signal });
  await entered;
  controller.abort(Object.assign(new Error("caller cancelled"), { code: "ECANCELED" }));
  await assert.rejects(call, error => error.code === "ECANCELED");
  await aborted;
  const state = runtime.status(session);
  assert.equal(state.active, 1);
  assert.equal(state.threads[0].state, "ready");
  assert.equal(state.threads[0].inFlight, 0);
  assert.equal(state.deferredRequestBytes, 0,
    "aborting an in-flight call releases its supervisor-owned source tree");
});

test("RTOS worker keeps the Kernel owner separate from the caller session and rejects stale generations", async t => {
  let dispatchedSession = null;
  const env = createPrototypeEnvironment({ documentRef: null });
  const runtime = new RtosRouterRuntime({
    threadgen: env.threadgen,
    WorkerCtor: Worker,
    dispatcher: async (session, path, payload, context) => {
      dispatchedSession = session;
      return { path, generation: context.generation, payload, caller: session.appId };
    }
  });
  t.after(() => runtime.dispose());
  const owner = env.kernel.createSession({ appId: "com.test.rtos-owner", uid: "system" });
  const caller = env.kernel.createSession({ appId: "com.test.rtos-caller", uid: "u1" });
  await runtime.startPath(owner, route);
  const result = await runtime.dispatch(caller, "ui.design", { value: 7 });
  assert.equal(dispatchedSession, caller);
  assert.equal(result.caller, caller.appId);
  await runtime.startPath(owner, { ...route, generation: 2 });
  await assert.rejects(runtime.startPath(owner, route), error => error.code === "ESTALE");
});

test("RTOS generation replacement keeps the old Worker draining while new calls use the new Worker", async t => {
  let releaseOld;
  let oldStartedResolve;
  const oldStarted = new Promise(resolve => { oldStartedResolve = resolve; });
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  const { env, runtime } = makeRuntime(t, {
    dispatcher: async (_session, path, payload, context) => {
      if (context.generation === 1) {
        oldStartedResolve();
        await oldGate;
      }
      return { path, generation: context.generation, payload };
    }
  });
  const session = env.kernel.createSession({ appId: "com.test.rtos-drain", uid: "u1" });
  await runtime.startPath(session, route);
  const oldCall = runtime.dispatch(session, "ui.design", { name: "old" });
  await oldStarted;
  const replaced = await runtime.startPath(session, { ...route, generation: 2 });
  assert.equal(replaced.generation, 2);
  assert.equal(runtime.status(session).retired, 1);

  const newResult = await runtime.dispatch(session, "ui.design", { name: "new" });
  assert.equal(newResult.generation, 2);
  releaseOld();
  const oldResult = await oldCall;
  assert.equal(oldResult.generation, 1);
  assert.equal(runtime.status(session).retired, 0);
  assert.deepEqual(runtime.status(session).threads.map(thread => thread.generation), [2]);
});

test("RTOS watchdog terminates a Worker whose Kernel IPC does not finish", async t => {
  let aborted = false;
  const { env, runtime } = makeRuntime(t, {
    callTimeoutMs: 60,
    dispatcher: async (_session, _path, _payload, { signal }) => {
      await new Promise(resolve => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        }, { once: true });
      });
      throw Object.assign(new Error("aborted"), { code: "ECANCELED" });
    }
  });
  const session = env.kernel.createSession({ appId: "com.test.rtos-watchdog", uid: "u1" });
  await runtime.startPath(session, route);
  await assert.rejects(runtime.dispatch(session, "ui.design", {}), error => error.code === "ETIMEDOUT");
  assert.equal(aborted, true);
  assert.equal(runtime.status(session).active, 0);
});

test("delegated system routes can be attached by their trusted provider without a user path grant", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  t.after(() => env.rtosRuntime?.dispose());
  await env.ready;

  const provider = env.kernel.createSession({
    appId: "com.system.ux", uid: "system", sandboxMode: "strict"
  });
  const ordinary = env.kernel.createSession({
    appId: "com.example.untrusted", uid: "local", sandboxMode: "strict"
  });
  assert.equal(env.kernel.hasGrant(provider, "system.ux"), false,
    "delegated provider registration must not depend on a fake user-facing permission");

  await env.router.attach(provider, "system.ux", {
    process: async payload => ({ accepted: true, payload })
  });
  assert.ok(env.router.status().routes.some(route => route.pathId === "system.ux"),
    "the trusted UX provider must be able to publish its delegated route");

  await assert.rejects(env.router.attach(ordinary, "system.ux", {
    process: async () => ({ compromised: true })
  }), error => error.code === "EACCES");
});

test("concurrent system-provider registrations retain every Router handler", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  t.after(() => env.rtosRuntime?.dispose());
  await env.ready;

  const providers = [
    ["com.system.localization", "system.localization"],
    ["com.system.window-manager", "system.window-manager"],
    ["com.system.app-manager", "system.app-manager"],
    ["com.system.defaults", "system.default-apps"]
  ];
  const sessions = await Promise.all(providers.map(async ([appId, pathId]) => ({
    appId, pathId,
    session: await startSignedSystemProcess(env, appId, { processName: appId })
  })));

  await Promise.all(sessions.map(({ appId, pathId, session }) =>
    env.router.attach(session, pathId, {
      process: async request => ({ provider: appId, action: request.action })
    })
  ));

  const attached = new Set(env.router.status().routes.map(item => item.pathId));
  for (const { pathId } of sessions) {
    assert.equal(attached.has(pathId), true, pathId + " handler must survive concurrent publication");
  }

  const results = await Promise.all(sessions.map(({ pathId, session }) =>
    env.router.process(session, pathId, { action: "probe" })
  ));
  assert.deepEqual(results.map(item => item.provider), providers.map(([appId]) => appId));
});

test("system.permissions has a bounded durable-decision watchdog override without changing other routes", async t => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: Worker,
    rtosCallTimeoutMs: 30
  });
  t.after(() => env.rtosRuntime?.dispose());

  const permissionSession = env.kernel.createSession({
    appId: "com.system.permissions", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(permissionSession, "system.permissions");
  await env.router.attach(permissionSession, "system.permissions", {
    async process(payload) {
      await new Promise(resolve => setTimeout(resolve, 90));
      return { action: payload.action, status: "committed" };
    }
  });

  const startedAt = Date.now();
  const decision = await env.router.process(permissionSession, "system.permissions", {
    action: "decide"
  });
  assert.deepEqual(decision, { action: "decide", status: "committed" });
  assert.ok(Date.now() - startedAt >= 70,
    "permission decision should be allowed to finish beyond the default 30ms watchdog");

  const designSession = env.kernel.createSession({
    appId: "com.system.design", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(designSession, "ui.design");
  await env.router.attach(designSession, "ui.design", {
    async process() {
      await new Promise(resolve => setTimeout(resolve, 90));
      return { status: "too-late" };
    }
  });
  await assert.rejects(
    env.router.process(designSession, "ui.design", {}),
    error => error.code === "ETIMEDOUT"
  );
});

test("late READY from an older Router generation cannot replace the newer active Worker", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  class DelayedWorker extends EventEmitter {
    #timer = null;
    postMessage(message) {
      if (message.type !== "BOOT") return;
      const delay = message.generation === 1 ? 60 : 5;
      this.#timer = setTimeout(() => this.emit("message", {
        type: "READY", routePath: message.routePath,
        generation: message.generation, abi: 1
      }), delay);
    }
    terminate() { if (this.#timer) clearTimeout(this.#timer); }
  }
  const runtime = new RtosRouterRuntime({
    threadgen: env.threadgen,
    workerFactory: () => new DelayedWorker(),
    dispatcher: async (_session, path, payload, context) => ({
      path, generation: context.generation, payload
    })
  });
  t.after(() => runtime.dispose());
  const session = env.kernel.createSession({ appId: "com.test.rtos-cache-race", uid: "u1" });
  const results = await Promise.allSettled([
    runtime.startPath(session, { ...route, generation: 1 }),
    runtime.startPath(session, { ...route, generation: 2 })
  ]);
  assert.equal(results[1].status, "fulfilled");
  assert.equal(results[1].value.generation, 2);
  assert.equal(results[0].status, "rejected");
  assert.equal(results[0].reason.code, "ESTALE");
  assert.equal(runtime.status(session).threads[0].generation, 2);
});

test("stale multi-route generation commit is rejected before any route is partially activated", async t => {
  // This test verifies supervisor-side atomic publication, not Worker execution.
  // Keep the worker lifecycle deterministic instead of consuming OS threads.
  const { env, runtime } = makeRuntime(t, {
    workerFactory: () => {
      const worker = new EventEmitter();
      worker.postMessage = message => {
        if (message?.type === "BOOT") {
          queueMicrotask(() => worker.emit("message", {
            type: "READY",
            routePath: message.routePath,
            generation: message.generation,
            abi: 1
          }));
        } else if (message?.type === "PREPARE_GENERATION") {
          queueMicrotask(() => worker.emit("message", {
            type: "GENERATION_READY",
            routePath: message.routePath,
            generation: message.generation,
            abi: 1
          }));
        }
      };
      worker.terminate = () => {};
      return worker;
    }
  });
  const session = env.kernel.createSession({ appId: "com.test.rtos-atomic-publish", uid: "u1" });
  const firstPath = { routePath: "atomic.first", capability: "atomic.first", generation: 1 };
  const secondPath = { routePath: "atomic.second", capability: "atomic.second", generation: 1 };
  await runtime.startPath(session, firstPath);
  await runtime.startPath(session, secondPath);
  const transaction = await runtime.prepareGeneration(2, {
    activePaths: [firstPath.routePath, secondPath.routePath]
  });
  await runtime.startPath(session, { ...secondPath, generation: 3 });
  assert.throws(() => transaction.commit(), error => error.code === "ESTALE");
  transaction.rollback();
  const active = new Map(runtime.status(session).threads.map(thread => [thread.routePath, thread.generation]));
  assert.equal(active.get(firstPath.routePath), 1,
    "first route must remain on generation 1 when another route made the candidate stale");
  assert.equal(active.get(secondPath.routePath), 3);
  assert.equal(runtime.status(session).staged, 0);
});

test("Router generation publication reuses active route Workers and stages bounded WASM modules", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  let created = 0;
  let staging = 0;
  let maxStaging = 0;
  class MockWorker extends EventEmitter {
    constructor() {
      super();
      created += 1;
    }
    postMessage(message) {
      if (message.type === "BOOT") {
        queueMicrotask(() => this.emit("message", {
          type: "READY", routePath: message.routePath,
          generation: message.generation, abi: 1
        }));
      } else if (message.type === "PREPARE_GENERATION") {
        staging += 1;
        maxStaging = Math.max(maxStaging, staging);
        setTimeout(() => {
          staging -= 1;
          this.emit("message", {
            type: "GENERATION_READY", routePath: message.routePath,
            generation: message.generation, abi: 1
          });
        }, 5);
      }
    }
    terminate() {}
  }
  const runtime = new RtosRouterRuntime({
    threadgen: env.threadgen,
    workerFactory: () => new MockWorker(),
    dispatcher: async () => ({ ok: true }),
    watchdogMs: 3000,
    maxConcurrentBoots: 2
  });
  t.after(() => runtime.dispose());
  const session = env.kernel.createSession({ appId: "com.test.rtos-worker-reuse", uid: "u1" });
  const paths = Array.from({ length: 10 }, (_, index) => ({
    routePath: "test.route" + index,
    capability: "test.route" + index,
    generation: 1
  }));
  await Promise.all(paths.map(options => runtime.startPath(session, options)));
  const workerCountBefore = created;
  const threadIdsBefore = runtime.status(session).threads.map(thread => thread.id);

  const transaction = await runtime.prepareGeneration(2, {
    activePaths: paths.map(item => item.routePath)
  });
  assert.equal(created, workerCountBefore,
    "publishing a new graph generation must not create another Worker for an unchanged route");
  assert.equal(maxStaging <= 2, true,
    "WASM generation staging must respect the bounded staging window");
  transaction.commit();

  const active = runtime.status(session).threads;
  assert.equal(active.length, 10);
  assert.equal(active.every(thread => thread.generation === 2 && thread.state === "ready"), true);
  assert.deepEqual(active.map(thread => thread.id), threadIdsBefore,
    "the same route Worker instances must survive graph publication");
});

test("RTOS generation cache is signed and a rebuilt artifact reports its cache state", async t => {
  const { env, runtime } = makeRuntime(t);
  const session = env.kernel.createSession({ appId: "com.test.rtos-cache", uid: "u1" });
  const first = await runtime.startPath(session, route);
  const second = await runtime.startPath(session, { ...route, generation: 2 });
  assert.equal(first.cache, "built-on-miss");
  assert.equal(second.cache, "rebuilt-after-integrity-failure");
  const third = await runtime.startPath(session, { ...route, generation: 2 });
  assert.equal(third.cache, "rebuilt-after-integrity-failure");
});

test("repeated VisualGraph commits keep the RTOS Worker ready across consecutive generations", async t => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  t.after(() => env.rtosRuntime?.dispose());
  const session = env.kernel.createSession({ appId: "com.system.design", uid: "system" });
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.read");
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.edit");
  env.systemServices.grantBuiltin(session, "ui.design");
  await env.router.attach(session, "ui.design", {
    stateless: true,
    process: async payload => ({ ok: true, payload })
  });
  await env.router.startRtosPath(session, "ui.design");
  const graph = createVisualGraph(env.core.router.list());
  let generation = (await env.core.router.visualGraphRead(session)).generation;
  for (let index = 0; index < 4; index++) {
    const committed = await env.core.router.visualGraphCommit(session, graph, generation);
    generation = committed.generation;
    const active = env.rtosRuntime.status().threads.find(thread => thread.routePath === "ui.design");
    assert.equal(active?.state, "ready");
    assert.equal(active?.generation, committed.routerGeneration);
  }
  const result = await env.router.dispatchRtosPath(session, "ui.design", { pass: 4 });
  assert.deepEqual(result.payload, { pass: 4 });
});

test("Kernel-owned Router starts a granted RTOS path and dispatches through the pinned Router generation", async t => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  t.after(() => env.rtosRuntime?.dispose());
  const session = env.kernel.createSession({ appId: "com.system.design", uid: "system", sandboxMode: "strict" });
  env.systemServices.grantBuiltin(session, "ui.design");
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.edit");
  let calls = 0;
  await env.router.attach(session, "ui.design", {
    stateless: true,
    process: async (payload, context) => ({ accepted: ++calls, generation: context.generation, payload })
  });

  const started = await env.router.startRtosPath(session, "ui.design");
  assert.equal(started.state, "ready");
  const result = await env.router.process(session, "ui.design", { component: "Card" });
  assert.equal(result.generation, started.generation);
  assert.deepEqual(result.payload, { component: "Card" });
  assert.equal(result.accepted, 1);
  assert.equal(env.router.status().rtos.threads[0].generation, started.generation);
});

test("Kernel-owned Router refuses RTOS startup without system authority or a path grant", async t => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  t.after(() => env.rtosRuntime?.dispose());
  const unprivileged = env.kernel.createSession({ appId: "com.test.rtos-unprivileged", uid: "u1" });
  await assert.rejects(env.router.startRtosPath(unprivileged, "ui.design"), error => error.code === "EACCES");

  const system = env.kernel.createSession({ appId: "com.system.design", uid: "system" });
  env.systemServices.grantBuiltin(system, "system-api.dynarouter.edit");
  await assert.rejects(env.router.startRtosPath(system, "ui.design"), error => error.code === "EACCES");
});

test("Kernel Router reuses the active Worker while the old graph generation drains", async t => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  t.after(() => env.rtosRuntime?.dispose());
  const session = env.kernel.createSession({ appId: "com.system.design", uid: "system" });
  env.systemServices.grantBuiltin(session, "ui.design");
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.edit");
  let releaseOld;
  let enteredResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  await env.router.attach(session, "ui.design", {
    stateless: true,
    process: async (payload, context) => {
      if (payload.phase === "old") {
        enteredResolve();
        await oldGate;
      }
      return { generation: context.generation, phase: payload.phase };
    }
  });
  const oldThread = await env.router.startRtosPath(session, "ui.design");
  const oldCall = env.router.dispatchRtosPath(session, "ui.design", { phase: "old" });
  await entered;

  await env.router.replaceStateless(session, "ui.design", {
    stateless: true,
    process: async (payload, context) => ({ generation: context.generation, phase: payload.phase })
  });

  let next = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    next = env.router.status().rtos.threads.find(thread => thread.routePath === "ui.design");
    if (next?.generation > oldThread.generation) break;
  }
  assert.ok(next && next.generation > oldThread.generation);
  assert.equal(next.id, oldThread.id,
    "publishing a replacement handler while the route is busy must reuse its Worker rather than fetching its entrypoint again");
  assert.ok(env.router.status().retiredGraphs >= 1);

  const newResult = await env.router.dispatchRtosPath(session, "ui.design", { phase: "new" });
  assert.equal(newResult.generation, next.generation);
  releaseOld();
  const oldResult = await oldCall;
  assert.equal(oldResult.generation, oldThread.generation);

  for (let attempt = 0; attempt < 30 && env.router.status().retiredGraphs > 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(env.router.status().retiredGraphs, 0);
});

test("Kernel-owned Router runs an RTOS map path through its pinned generation", async t => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  t.after(() => env.rtosRuntime?.dispose());
  const session = await startSignedSystemProcess(env, "com.system.dynarouter.ui", { processName: "Graph Editor" });
  const editGrant = env.core.policy.request(session, "system-api.dynarouter.edit");
  await env.permissionsUI.decide(editGrant.requestId, true);
  const grant = env.core.policy.request(session, "fs.io.transform");
  await env.permissionsUI.decide(grant.requestId, true);
  await env.router.attachMapBranch(session, "fs.io.transform", {
    id: "splitter",
    role: "splitter",
    stateless: true,
    split: async frame => ({ branches: { data: frame } })
  });
  await env.router.attachMapBranch(session, "fs.io.transform", {
    id: "transform",
    role: "mutator",
    branch: "data",
    stateless: true,
    process: async frame => ({ ...frame, transformed: true })
  });

  await env.router.startRtosPath(session, "fs.io.transform");
  const result = await env.router.processMap(session, "fs.io.transform", {
    name: "payload.bin", bytes: new Uint8Array([1, 2, 3])
  });
  assert.equal(result.branches.data.transformed, true);
  assert.deepEqual(result.branches.data.bytes, new Uint8Array([1, 2, 3]));
});

test("Kernel-owned Router dispatches an RTOS network path through the pinned Network pipeline", async t => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: Worker,
    networkTransport: async url => new Response("worker-network-ok", {
      status: 200,
      headers: { "content-type": "text/plain", "x-url": url }
    })
  });
  t.after(() => env.rtosRuntime?.dispose());
  const session = await createDemoUserSession(env, {
    appId: "com.test.rtos-network", uid: "u1", requested: ["network.egress"]
  });
  const permission = env.core.policy.request(session, "network.egress", {
    origin: "https://rtos.example",
    methods: ["GET"]
  });
  await env.permissionsUI.decide(permission.requestId, true);
  const result = await env.core.network.request(session, "https://rtos.example/data", {
    method: "GET", cache: false
  });
  assert.equal(result.status, 200);
  assert.equal(new TextDecoder().decode(result.body), "worker-network-ok");
  assert.equal(result.url, "https://rtos.example/data");
});

test("Router graph and Worker generation roll back together when a staged Worker fails to boot", async t => {
  let failGeneration = 3;
  class MockWorker extends EventEmitter {
    constructor(descriptor) {
      super();
      this.descriptor = descriptor;
      this.terminated = false;
    }
    postMessage(message) {
      if (message.type === "PREPARE_GENERATION") {
        queueMicrotask(() => {
          if (message.generation === failGeneration) {
            this.emit("message", {
              type: "GENERATION_FAILED",
              routePath: message.routePath,
              generation: message.generation,
              error: { code: "E_COMPILE", message: "simulated WASM generation staging failure" }
            });
          } else {
            this.emit("message", {
              type: "GENERATION_READY",
              routePath: message.routePath,
              generation: message.generation,
              abi: 1
            });
          }
        });
      } else if (message.type === "BOOT") {
        queueMicrotask(() => {
          if (this.descriptor.generation === failGeneration) {
            this.emit("message", {
              type: "BOOT_FAILED",
              error: { code: "E_COMPILE", message: "simulated WASM boot failure" }
            });
          } else {
            this.emit("message", {
              type: "READY",
              routePath: this.descriptor.routePath,
              generation: this.descriptor.generation,
              abi: 1
            });
          }
        });
      } else if (message.type === "DISPATCH") {
        queueMicrotask(() => this.emit("message", {
          type: "KERNEL_IPC",
          callId: message.callId,
          routePath: this.descriptor.routePath,
          generation: this.descriptor.generation,
          capability: this.descriptor.capability,
          payload: message.payload
        }));
      } else if (message.type === "IPC_RESULT") {
        queueMicrotask(() => this.emit("message", {
          type: "RESULT",
          callId: message.callId,
          ok: message.ok,
          value: message.value,
          error: message.error
        }));
      }
    }
    terminate() {
      this.terminated = true;
      queueMicrotask(() => this.emit("exit", 0));
    }
  }

  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerFactory: descriptor => new MockWorker(descriptor)
  });
  t.after(() => env.rtosRuntime?.dispose());
  const session = env.kernel.createSession({ appId: "com.system.design", uid: "system" });
  env.systemServices.grantBuiltin(session, "ui.design");
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.edit");
  let oldCalls = 0;
  let newCalls = 0;
  await env.router.attach(session, "ui.design", {
    stateless: true,
    process: async payload => {
      oldCalls += 1;
      return { handler: "old", payload };
    }
  });
  await env.router.startRtosPath(session, "ui.design");
  const oldGeneration = env.router.status().generation;
  assert.equal(oldGeneration, 2);
  assert.equal(env.router.status().rtos.threads[0].generation, oldGeneration);

  await assert.rejects(
    env.router.replaceStateless(session, "ui.design", {
      stateless: true,
      process: async payload => {
        newCalls += 1;
        return { handler: "new", payload };
      }
    }),
    error => error.code === "E_COMPILE"
  );

  assert.equal(env.router.status().generation, oldGeneration);
  assert.deepEqual(env.router.status().rtos.threads.map(thread => thread.generation), [oldGeneration]);
  const result = await env.router.process(session, "ui.design", { component: "Card" });
  assert.deepEqual(result, { handler: "old", payload: { component: "Card" } });
  assert.equal(oldCalls, 1);
  assert.equal(newCalls, 0);
  assert.equal(env.router.status().rtos.staged, 0);
});

test("RTOS runtime uses injected browser-style timer functions with explicit receiver binding", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const calls = { set: 0, clear: 0 };
  const host = {
    setTimeout(callback, delay) {
      calls.set += 1;
      return setTimeout(callback, delay);
    },
    clearTimeout(handle) {
      calls.clear += 1;
      return clearTimeout(handle);
    }
  };
  const runtime = new RtosRouterRuntime({
    threadgen: env.threadgen,
    WorkerCtor: Worker,
    dispatcher: async (_session, _path, payload) => payload,
    setTimeoutFn: host.setTimeout.bind(host),
    clearTimeoutFn: host.clearTimeout.bind(host)
  });
  t.after(() => runtime.dispose());
  const owner = env.kernel.createSession({ appId: "com.test.rtos.timer", uid: "system" });
  const caller = env.kernel.createSession({ appId: "com.test.rtos.timer.client", uid: "u1" });
  await runtime.startPath(owner, route);
  assert.deepEqual(await runtime.dispatch(caller, "ui.design", { ok: true }), { ok: true });
  assert.ok(calls.set > 0);
  assert.ok(calls.clear > 0);
});

test("RTOS generation commit retires a Worker when its route disappears from the candidate graph", async t => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: Worker
  });
  t.after(() => env.rtosRuntime.dispose());
  const session = env.kernel.createSession({ appId: "com.system.design", uid: "system" });
  env.systemServices.grantBuiltin(session, "ui.design");
  env.systemServices.grantBuiltin(session, "system-api.dynarouter.edit");
  const attached = await env.router.attach(session, "ui.design", {
    stateless: true,
    process: async payload => ({ value: payload.value })
  });
  await env.router.startRtosPath(session, "ui.design");
  assert.equal(env.router.rtosStatus(env.systemSession).active, 1);
  assert.deepEqual(await env.router.process(session, "ui.design", { value: 9 }), { value: 9 });

  await env.router.detach(session, "ui.design");
  for (let attempt = 0; attempt < 30 && env.router.rtosStatus(env.systemSession).active; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(env.router.rtosStatus(env.systemSession).active, 0);
  assert.equal(env.router.rtosStatus(env.systemSession).staged, 0);
});


test("trusted permission decisions use the sealed installed-app snapshot and complete through RTOS IPC", async t => {
  class CountingStore extends MemoryDurableStateStore {
    packageTreeReads = 0;
    async list(prefix = "") {
      if (prefix === "apps/permission.rtos.demo/files/") this.packageTreeReads++;
      return super.list(prefix);
    }
  }
  const storage = new CountingStore();
  const env = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: storage,
    rtosWorkerCtor: Worker,
    rtosCallTimeoutMs: 15000
  });
  t.after(() => env.rtosRuntime?.dispose());
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "permission.rtos.demo",
    name: "RTOS Permission Demo",
    requested: ["device.camera"]
  });
  const app = await env.core.installer.install(file, true);
  const appSession = env.kernel.createSession({ appId: app.id, uid: "local", sandboxMode: "standard" });
  const pending = env.core.policy.request(appSession, "device.camera");
  assert.equal(pending.status, "pending");

  const managerSession = env.kernel.createSession({
    appId: "com.system.permissions", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(managerSession, "system.permissions");
  const dispose = await startPermissionsService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });
  try {
    const packageTreeReadsBeforeDecision = storage.packageTreeReads;
    const permissionUseAuditsBeforePoll = env.kernel.audit.filter(event =>
      event.type === "permission.use" &&
      event.appId === managerSession.appId &&
      event.detail?.operation === "router.process"
    ).length;
    // Reproduce the dialog's repeated background refreshes through the actual
    // Kernel-owned Router/RTOS Worker before an Allow decision.
    for (let index = 0; index < 64; index += 1) {
      const queue = await env.core.kernel.router.process(
        managerSession, "system.permissions", { action: "pending" }
      );
      assert.equal(queue[0]?.requestId, pending.requestId);
    }
    const permissionUseAuditsAfterPoll = env.kernel.audit.filter(event =>
      event.type === "permission.use" &&
      event.appId === managerSession.appId &&
      event.detail?.operation === "router.process"
    ).length;
    assert.equal(permissionUseAuditsAfterPoll, permissionUseAuditsBeforePoll,
      "read-only polling must not append one permission-use audit event per refresh");

    const result = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "decide",
      requestId: pending.requestId,
      capability: "device.camera",
      approved: true
    });
    assert.deepEqual(result, { status: "granted", capability: "device.camera" });
    assert.equal(env.core.policy.check(appSession, "device.camera"), true);
    assert.deepEqual(
      env.core.policy.request(appSession, "device.camera"),
      { status: "granted", capability: "device.camera" },
      "a subsequent request for the already granted scope must return granted instead of creating another pending prompt"
    );
    assert.equal(storage.packageTreeReads, packageTreeReadsBeforeDecision,
      "an unchanged, boot-verified BAP must not be re-read file-by-file during a permission decision");
    assert.equal(env.router.rtosStatus(env.systemSession).threads.some(thread =>
      thread.routePath === "system.permissions" && thread.state === "ready"), true);
  } finally {
    await dispose();
  }
});

test("trusted permission decisions fully revalidate a package changed by another Kernel runtime", async t => {
  class CountingStore extends MemoryDurableStateStore {
    packageTreeReads = 0;
    async listKeys(prefix = "") {
      if (prefix === "packages-v2/users/local/apps/permission.cross-tab.demo/files/") this.packageTreeReads++;
      return super.listKeys(prefix);
    }
  }
  const storage = new CountingStore();
  const options = {
    documentRef: null,
    durableStateStore: storage,
    rtosWorkerCtor: Worker,
    rtosCallTimeoutMs: 60000
  };
  const first = createPrototypeEnvironment(options);
  t.after(() => first.rtosRuntime?.dispose());
  await first.ready;
  const initialFile = await createDemoBap(first.systemServices, {
    id: "permission.cross-tab.demo",
    name: "Cross Tab Permission Demo",
    version: "1.0.0",
    requested: ["device.camera"]
  });
  await first.core.installer.install(initialFile, true, {
    mode: "isolation", distribution: "user", ownerUid: "local"
  });
  const appSession = first.kernel.createSession({
    appId: "permission.cross-tab.demo", uid: "local", packageDistribution: "user", sandboxMode: "standard"
  });
  const pending = first.core.policy.request(appSession, "device.camera");
  assert.equal(pending.status, "pending");
  const managerSession = await startSignedSystemProcess(first, "com.system.permissions", { processName: "Permissions" });
  const dispose = await startPermissionsService({
    core: first.core, session: managerSession, systemServices: first.systemServices
  });

  const second = createPrototypeEnvironment(options);
  t.after(() => second.rtosRuntime?.dispose());
  await second.ready;
  const updatedFile = await createDemoBap(second.systemServices, {
    id: "permission.cross-tab.demo",
    name: "Cross Tab Permission Demo",
    version: "2.0.0",
    requested: []
  });
  await second.core.installer.update(updatedFile, true, "local", "user");

  try {
    const readsBeforeDecision = storage.packageTreeReads;
    await assert.rejects(first.systemServices.decidePermission(pending.requestId, true),
      error => error.code === "EACCES");
    assert.equal(storage.packageTreeReads, readsBeforeDecision + 1,
      "a changed sealed descriptor must trigger full BAP signature and manifest validation");
  } finally {
    await dispose();
  }
});
