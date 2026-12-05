import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";

class FakeProcessWorker {
  static instances = [];
  static nextRpcId = 0;

  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.messages = [];
    this.receivedControl = [];
    this.listeners = new Map();
    this.controlPort = null;
    this.terminated = false;
    FakeProcessWorker.instances.push(this);
  }
  addEventListener(type, callback) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(callback);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  postMessage(message, transfer = []) {
    if (this.terminated) throw new Error("Worker is terminated");
    const clone = structuredClone(message, { transfer });
    this.messages.push(clone);
    if (clone.type === "START") {
      this.controlPort = clone.controlPort;
      if (!this.controlPort) throw new Error("START did not transfer a private process port");
      this.controlPort.addEventListener("message", event => this.receivedControl.push(event.data));
      this.controlPort.start?.();
    }
  }
  request(operation, args = []) {
    if (this.terminated || !this.controlPort) throw new Error("Worker process is not running");
    const id = ++FakeProcessWorker.nextRpcId;
    return new Promise((resolve, reject) => {
      const listener = event => {
        const message = event.data;
        if (message?.type !== "RPC_RESULT" || message.id !== id) return;
        this.controlPort.removeEventListener("message", listener);
        if (message.ok) resolve(message.value);
        else reject(Object.assign(new Error(message.error?.message || "Kernel process RPC failed"), {
          code: message.error?.code || "EAPP"
        }));
      };
      this.controlPort.addEventListener("message", listener);
      this.controlPort.postMessage({ type: "RPC", id, operation, args });
    });
  }
  emitControl(data) {
    if (this.terminated || !this.controlPort) throw new Error("Worker process is not running");
    this.controlPort.postMessage(data);
  }
  terminate() {
    this.terminated = true;
    try { this.controlPort?.close(); } catch {}
  }
}

const descriptor = index => ({
  name: "independent-" + index,
  entryUrl: "https://baklava.test/processes/independent.js",
  args: { index }
});

async function createEnv(permissionClock = () => Date.now()) {
  FakeProcessWorker.instances = [];
  FakeProcessWorker.nextRpcId = 0;
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: null,
    processWorkerCtor: FakeProcessWorker,
    permissionClock
  });
  await env.ready;
  return env;
}

async function waitForPermission(env, capability = "process.detached.multiple") {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    const request = env.systemServices.pendingPermissionRequests().find(item =>
      item.capability === capability && item.status === "pending"
    );
    if (request) return request;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Kernel did not publish the independent-process permission request");
}

async function approveIndependentStarts(env) {
  const request = await waitForPermission(env);
  const decision = await env.systemServices.decidePermission(request.requestId, true);
  assert.equal(decision.status, "granted");
  return request;
}

function findWorker(processId) {
  const worker = FakeProcessWorker.instances.find(item =>
    item.messages.some(message => message.type === "START" && message.processId === processId)
  );
  assert.ok(worker, "Kernel must create one dedicated Worker for every independent PID");
  return worker;
}

test("independent process survives launcher exit and remains owned by the app identity", async () => {
  const env = await createEnv();
  const launcher = env.kernel.createSession({
    appId: "test.detached.lifecycle", uid: "alice", sandboxMode: "strict"
  });
  const started = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  assert.equal(started.parentProcessId, null);
  assert.equal(started.independent, true);
  assert.equal(started.kind, "independent-worker");

  const detachedWorker = findWorker(started.processId);
  await env.systemServices.processTerminate(launcher, "launcher_closed");
  assert.equal(detachedWorker.terminated, false,
    "terminating the launcher must not terminate an independent process root");

  const replacementSession = env.kernel.createSession({
    appId: "test.detached.lifecycle", uid: "alice", sandboxMode: "strict"
  });
  const signalled = env.systemServices.processSignal(replacementSession, started.processId, "SIGTERM");
  assert.equal(signalled.delivered, true,
    "another live process of the same app/user can still control its independent process");
  assert.equal(detachedWorker.receivedControl.at(-1)?.type, "SIGNAL");
  assert.equal(detachedWorker.receivedControl.at(-1)?.signal, "SIGTERM");
  await env.systemServices.processTerminate(replacementSession, "test_complete");
});

test("the first independent process is free and the next one waits for a system permission decision", async () => {
  const env = await createEnv();
  const launcher = env.kernel.createSession({
    appId: "test.detached.permission", uid: "alice", sandboxMode: "strict"
  });
  const first = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  assert.equal(first.independent, true);

  let secondSettled = false;
  const secondPromise = env.systemServices.processStartIndependent(launcher, descriptor(2))
    .then(value => { secondSettled = true; return value; });
  const request = await waitForPermission(env);
  assert.equal(request.appId, launcher.appId);
  assert.equal(request.uid, launcher.uid);
  assert.equal(secondSettled, false, "the second independent start waits for an explicit decision");

  const decision = await env.systemServices.decidePermission(request.requestId, true);
  assert.equal(decision.status, "granted");
  const second = await secondPromise;
  assert.equal(second.independent, true);
  assert.equal(second.parentProcessId, null);
  assert.notEqual(first.processId, second.processId);
});

test("concurrent independent starts are reserved before the shared permission prompt resolves", async () => {
  const env = await createEnv();
  const launcher = env.kernel.createSession({
    appId: "test.detached.race", uid: "alice", sandboxMode: "strict"
  });
  const first = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  const secondPromise = env.systemServices.processStartIndependent(launcher, descriptor(2));
  const thirdPromise = env.systemServices.processStartIndependent(launcher, descriptor(3));
  const request = await waitForPermission(env);
  assert.equal(env.systemServices.pendingPermissionRequests().filter(item =>
    item.capability === "process.detached.multiple" && item.status === "pending"
  ).length, 1, "concurrent calls share one permission prompt");
  await env.systemServices.decidePermission(request.requestId, true);
  const [second, third] = await Promise.all([secondPromise, thirdPromise]);
  assert.equal(new Set([first.processId, second.processId, third.processId]).size, 3);
  assert.equal(second.parentProcessId, null);
  assert.equal(third.parentProcessId, null);
});

test("independent launch chains stop at depth eight even after multiple-process permission is granted", async () => {
  const env = await createEnv();
  const launcher = env.kernel.createSession({
    appId: "test.detached.recursion", uid: "alice", sandboxMode: "strict"
  });
  const first = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  // Closing the original launcher must not break the independent chain.
  await env.systemServices.processTerminate(launcher, "launcher_closed");

  let parent = first;
  for (let depth = 2; depth <= 8; depth += 1) {
    const parentWorker = findWorker(parent.processId);
    const startPromise = parentWorker.request("process.startIndependent", [descriptor(depth)]);
    if (depth === 2) await approveIndependentStarts(env);
    const next = await startPromise;
    assert.equal(next.parentProcessId, null);
    parent = next;
  }

  const deepestWorker = findWorker(parent.processId);
  await assert.rejects(
    deepestWorker.request("process.startIndependent", [descriptor(9)]),
    error => error.code === "ELOOP"
  );
});

test("independent starts have a rolling rate ceiling even when each process exits immediately", async () => {
  let now = 1000;
  const env = await createEnv(() => now);
  const launcher = env.kernel.createSession({
    appId: "test.detached.rate", uid: "alice", sandboxMode: "strict"
  });

  for (let index = 1; index <= 8; index += 1) {
    const startPromise = env.systemServices.processStartIndependent(launcher, descriptor(index));
    if (index === 2) await approveIndependentStarts(env);
    const started = await startPromise;
    env.systemServices.processSignal(launcher, started.processId, "SIGKILL");
  }

  await assert.rejects(
    env.systemServices.processStartIndependent(launcher, descriptor(9)),
    error => error.code === "EAGAIN" && /rate limit/.test(error.message)
  );
  now += 60 * 1000;
  const afterWindow = await env.systemServices.processStartIndependent(launcher, descriptor(10));
  assert.equal(afterWindow.independent, true);
});
