import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createApplicationApiShape } from "../modules/application-sandbox.js";
import { createDemoBap } from "../modules/system-installer.js";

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
const packageDescriptor = index => ({
  name: "independent-" + index,
  entryPath: "code/worker.js",
  args: { index }
});

async function createInstalledLauncher(env, appId, uid = "alice") {
  const file = await createDemoBap(env.systemServices, {
    id: appId,
    name: "Independent Process Test",
    requested: [],
    workerEntry: "export async function run() { return null; }\n"
  });
  await env.core.installer.install(file, true, { ownerUid: uid });
  return env.kernel.createSession({ appId, uid, sandboxMode: "strict" });
}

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
      item.capability === capability
    );
    if (request) return request;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Kernel did not publish the independent-process permission request");
}

async function stopIndependentProcesses(env, appId, uid, processes) {
  const controller = env.kernel.createSession({ appId, uid, sandboxMode: "strict" });
  for (const process of processes) {
    try { await env.systemServices.processSignal(controller, process.processId, "SIGKILL"); }
    catch (error) { if (!['ESRCH', 'ESTALE'].includes(error?.code)) throw error; }
  }
  await env.systemServices.processTerminate(controller, "test_cleanup");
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
  const launcher = await createInstalledLauncher(env, "test.detached.lifecycle");
  const appApi = createApplicationApi(env.core, {
    appId: launcher.appId,
    resolveProcessEntry: async (session, entryPath) => {
      assert.equal(session, launcher);
      assert.equal(entryPath, "code/worker.js");
      return "blob:https://baklava.test/independent-test-entry";
    }
  });
  const apiShape = createApplicationApiShape(appApi);
  assert.ok(apiShape.process.includes("startIndependent"),
    "the signed application facade exposes the dedicated independent-process method");
  const started = await appApi.process.startIndependent(launcher, packageDescriptor(1));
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
  const signalled = await env.systemServices.processSignal(replacementSession, started.processId, "SIGTERM");
  assert.equal(signalled.delivered, true,
    "another live process of the same app/user can still control its independent process");
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(detachedWorker.receivedControl.some(message =>
    message?.type === "SIGNAL" && message.signal === "SIGTERM"
  ), "the Kernel delivers signals over the independent worker's private control port");
  await env.systemServices.processSignal(replacementSession, started.processId, "SIGKILL");
  await env.systemServices.processTerminate(replacementSession, "test_complete");
});

test("the first independent process is free and the next one waits for a system permission decision", async () => {
  const env = await createEnv();
  const launcher = await createInstalledLauncher(env, "test.detached.permission");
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
  await stopIndependentProcesses(env, launcher.appId, launcher.uid, [first, second]);
  await env.systemServices.processTerminate(launcher, "test_complete").catch(() => {});
});

test("concurrent independent starts are reserved before the shared permission prompt resolves", async () => {
  const env = await createEnv();
  const launcher = await createInstalledLauncher(env, "test.detached.race");
  const first = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  const secondPromise = env.systemServices.processStartIndependent(launcher, descriptor(2));
  const thirdPromise = env.systemServices.processStartIndependent(launcher, descriptor(3));
  const request = await waitForPermission(env);
  assert.equal(env.systemServices.pendingPermissionRequests().filter(item =>
    item.capability === "process.detached.multiple"
  ).length, 1, "concurrent calls share one permission prompt");
  await env.systemServices.decidePermission(request.requestId, true);
  const [second, third] = await Promise.all([secondPromise, thirdPromise]);
  assert.equal(new Set([first.processId, second.processId, third.processId]).size, 3);
  assert.equal(second.parentProcessId, null);
  assert.equal(third.parentProcessId, null);
  await stopIndependentProcesses(env, launcher.appId, launcher.uid, [first, second, third]);
  await env.systemServices.processTerminate(launcher, "test_complete").catch(() => {});
});

test("independent process admission caps active and pending roots at eight per app/user", async () => {
  const env = await createEnv();
  const launcher = await createInstalledLauncher(env, "test.detached.capacity");
  const roots = [await env.systemServices.processStartIndependent(launcher, descriptor(1))];
  const pending = [];
  for (let index = 2; index <= 8; index += 1) {
    pending.push(env.systemServices.processStartIndependent(launcher, descriptor(index)));
  }
  const request = await waitForPermission(env);
  await assert.rejects(
    env.systemServices.processStartIndependent(launcher, descriptor(9)),
    error => error.code === "EAGAIN" && /limit of 8/.test(error.message)
  );
  await env.systemServices.decidePermission(request.requestId, true);
  roots.push(...await Promise.all(pending));
  assert.equal(roots.length, 8);
  assert.ok(roots.every(item => item.independent && item.parentProcessId === null));
  await assert.rejects(
    env.systemServices.processStartIndependent(launcher, descriptor(10)),
    error => error.code === "EAGAIN" && /limit of 8/.test(error.message)
  );
  await stopIndependentProcesses(env, launcher.appId, launcher.uid, roots);
  await env.systemServices.processTerminate(launcher, "test_complete").catch(() => {});
});

test("independent launch depth follows ordinary descendant Workers and stops at eight", async () => {
  const env = await createEnv();
  const launcher = await createInstalledLauncher(env, "test.detached.recursion");
  const roots = [await env.systemServices.processStartIndependent(launcher, descriptor(1))];
  // Closing the original launcher must not break the independent chain.
  await env.systemServices.processTerminate(launcher, "launcher_closed");

  let parent = roots[0];
  for (let depth = 2; depth <= 8; depth += 1) {
    const parentWorker = findWorker(parent.processId);
    // Insert a normal descendant between independent roots. It remains a true
    // child of its parent, but must inherit that parent's detached launch lineage.
    const ordinaryChild = await parentWorker.request("process.spawn", [packageDescriptor("descendant-" + depth)]);
    const ordinaryChildWorker = findWorker(ordinaryChild.processId);
    const startPromise = ordinaryChildWorker.request("process.startIndependent", [packageDescriptor(depth)]);
    if (depth === 2) await approveIndependentStarts(env);
    const next = await startPromise;
    assert.equal(next.parentProcessId, null);
    roots.push(next);
    parent = next;
  }

  const deepestWorker = findWorker(parent.processId);
  const finalDescendant = await deepestWorker.request("process.spawn", [packageDescriptor("deepest-descendant")]);
  const finalDescendantWorker = findWorker(finalDescendant.processId);
  await assert.rejects(
    finalDescendantWorker.request("process.startIndependent", [packageDescriptor(9)]),
    error => error.code === "ELOOP"
  );
  await stopIndependentProcesses(env, "test.detached.recursion", "alice", roots);
});

test("Worker child launches reject external URLs and entries outside the installed BAP", async () => {
  const env = await createEnv();
  const launcher = await createInstalledLauncher(env, "test.detached.entry-boundary");
  const root = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  const worker = findWorker(root.processId);

  await assert.rejects(
    worker.request("process.spawn", [{
      name: "external-entry",
      entryUrl: "https://baklava.test/kernel-mock.js"
    }]),
    error => error.code === "EINVAL"
  );
  await assert.rejects(
    worker.request("process.spawn", [{
      name: "missing-entry",
      entryPath: "code/not-installed.js"
    }]),
    error => error.code === "ENOENT"
  );
  assert.equal(FakeProcessWorker.instances.length, 1,
    "rejected entrypoints must not create additional Worker processes");
  await stopIndependentProcesses(env, launcher.appId, launcher.uid, [root]);
  await env.systemServices.processTerminate(launcher, "test_complete").catch(() => {});
});

test("independent starts have a rolling rate ceiling even when each process exits immediately", async () => {
  let now = 1000;
  const env = await createEnv(() => now);
  const launcher = await createInstalledLauncher(env, "test.detached.rate");

  const first = await env.systemServices.processStartIndependent(launcher, descriptor(1));
  const secondPromise = env.systemServices.processStartIndependent(launcher, descriptor(2));
  await approveIndependentStarts(env);
  const second = await secondPromise;
  await env.systemServices.processSignal(launcher, first.processId, "SIGKILL");
  await env.systemServices.processSignal(launcher, second.processId, "SIGKILL");

  for (let index = 3; index <= 8; index += 1) {
    const started = await env.systemServices.processStartIndependent(launcher, descriptor(index));
    await env.systemServices.processSignal(launcher, started.processId, "SIGKILL");
  }

  await assert.rejects(
    env.systemServices.processStartIndependent(launcher, descriptor(9)),
    error => error.code === "EAGAIN" && /rate limit/.test(error.message)
  );
  now += 60 * 1000;
  const afterWindow = await env.systemServices.processStartIndependent(launcher, descriptor(10));
  assert.equal(afterWindow.independent, true);
  await env.systemServices.processSignal(launcher, afterWindow.processId, "SIGKILL");
  await env.systemServices.processTerminate(launcher, "test_complete");
});
