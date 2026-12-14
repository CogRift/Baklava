import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { Worker } from "node:worker_threads";
import { KernelProcessManager } from "../modules/process-manager.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";

const limits = overrides => ({
  memoryBytes: 1024 * 1024,
  renderMemoryBytes: 256 * 1024,
  cpuBudgetMsPerSecond: 10,
  maxDepth: 4,
  ...overrides
});

test("process manager enforces inherited memory limits across a parent container", () => {
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto });
  const parent = manager.create({
    appId: "test.parent", uid: "alice", sessionId: "parent-session-0001",
    limits: limits({ memoryBytes: 1024 * 1024, cpuBudgetMsPerSecond: 100 })
  });
  const child = manager.create({
    appId: "test.child", uid: "alice", sessionId: "child-session-0001",
    parentProcessId: parent,
    limits: limits({ memoryBytes: 8 * 1024 * 1024, cpuBudgetMsPerSecond: 25 })
  });

  assert.equal(manager.status(child).resources.memoryBytes, 1024 * 1024);
  const parentAllocation = manager.reserveMemory(parent, 700 * 1024, { label: "parent" });
  const childAllocation = manager.reserveMemory(child, 300 * 1024, { label: "child" });
  assert.equal(manager.status(parent).memory.treeUsedBytes, 1000 * 1024);
  assert.throws(
    () => manager.reserveMemory(child, 40 * 1024),
    error => error.code === "EDQUOT"
  );

  manager.releaseMemory(parent, parentAllocation.allocationId);
  manager.releaseMemory(child, childAllocation.allocationId);
  assert.equal(manager.status(parent).memory.treeUsedBytes, 0);
});

test("render memory is isolated from ordinary memory and objects cannot cross process boundaries", () => {
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto });
  const first = manager.create({
    appId: "test.render", uid: "alice", sessionId: "render-session-0001",
    limits: limits()
  });
  const second = manager.create({
    appId: "test.render", uid: "alice", sessionId: "render-session-0002",
    limits: limits()
  });
  const tree = { kind: "RenderObject", text: "x".repeat(140 * 1024) };
  const handle = manager.storeRenderObject(first, tree);

  assert.ok(handle.bytes > 140 * 1024);
  assert.deepEqual(manager.readRenderObject(first, handle.objectId), tree);
  assert.throws(
    () => manager.readRenderObject(second, handle.objectId),
    error => error.code === "ENOENT"
  );
  assert.throws(
    () => manager.storeRenderObject(first, tree),
    error => error.code === "EDQUOT"
  );

  const status = manager.status(first);
  assert.equal(status.memory.usedBytes, 0);
  assert.equal(status.renderMemory.usedBytes, handle.bytes);
  manager.releaseRenderObject(first, handle.objectId);
  assert.equal(manager.status(first).renderMemory.usedBytes, 0);
});

test("CPU allocations are carved from parent containers and usage stays process-local", () => {
  let now = 1000;
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto, clock: () => now });
  const parent = manager.create({
    appId: "test.cpu", uid: "alice", sessionId: "cpu-parent-000001",
    role: "root", limits: limits({ cpuBudgetMsPerSecond: 100 })
  });
  const child = manager.create({
    appId: "test.cpu", uid: "alice", sessionId: "cpu-child-000001",
    parentProcessId: parent, role: "root",
    limits: limits({ cpuBudgetMsPerSecond: 30 })
  });
  const grandchild = manager.create({
    appId: "test.cpu", uid: "alice", sessionId: "cpu-grandchild-0001",
    parentProcessId: child, role: "root",
    limits: limits({ cpuBudgetMsPerSecond: 10 })
  });

  assert.equal(manager.status(parent).cpu.allocatedBudgetMs, 100);
  assert.equal(manager.status(parent).cpu.reservedForChildrenMs, 30);
  assert.equal(manager.availableCpuBudget(parent), 70);
  assert.equal(manager.availableCpuBudget(child), 20);
  assert.equal(manager.availableCpuBudget(grandchild), 10);

  now += 12;
  manager.accountExecution(grandchild, 12);
  assert.equal(manager.isRunning(grandchild), true, "CPU overrun must not terminate the child PID");
  assert.equal(manager.availableCpuBudget(grandchild), 0);
  assert.equal(manager.cpuThrottleDelayMs(grandchild), 988);
  assert.equal(manager.availableCpuBudget(child), 20, "grandchild usage is not charged to its parent");
  assert.equal(manager.availableCpuBudget(parent), 70, "descendant usage is not charged twice to the root container");
  assert.equal(manager.status(parent).cpu.windowUsedMs, 0);

  now += 1000;
  assert.equal(manager.availableCpuBudget(grandchild), 10);
  manager.terminate(grandchild, "test_complete");
  assert.equal(manager.status(child).cpu.reservedForChildrenMs, 0,
    "exiting a child returns its reserved budget to its parent");
  assert.equal(manager.availableCpuBudget(child), 30);
});

test("process termination recursively releases child process allocations", () => {
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto });
  const parent = manager.create({
    appId: "test.lifecycle", uid: "alice", sessionId: "lifecycle-parent-001"
  });
  const child = manager.create({
    appId: "test.lifecycle", uid: "alice", sessionId: "lifecycle-child-001",
    parentProcessId: parent
  });
  const allocation = manager.reserveMemory(child, 4096);
  assert.equal(manager.status(parent).memory.treeUsedBytes, 4096);
  manager.terminate(parent, "test_exit");
  assert.equal(manager.isRunning(parent), false);
  assert.equal(manager.isRunning(child), false);
  assert.throws(() => manager.releaseMemory(child, allocation.allocationId),
    error => error.code === "ESRCH");
});

test("Kernel sessions receive managed resource descriptors and own their allocations", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: null });
  await env.ready;
  const session = env.kernel.createSession({
    appId: "test.resource.app", uid: "alice", sandboxMode: "strict"
  });
  const otherSession = env.kernel.createSession({
    appId: "test.resource.app", uid: "alice", sandboxMode: "strict"
  });

  const status = await env.core.process.status(session);
  assert.equal(status.processId, session.processId);
  assert.equal(status.appId, session.appId);
  assert.ok(status.resources.memoryBytes > 0);
  assert.ok(status.resources.renderMemoryBytes > 0);

  const memory = await env.core.process.reserveMemory(session, 8192, "unit-test");
  assert.equal((await env.core.process.status(session)).memory.usedBytes, 8192);
  await assert.rejects(
    env.core.process.releaseMemory(otherSession, memory.allocationId),
    error => error.code === "ENOENT"
  );
  await env.core.process.releaseMemory(session, memory.allocationId);

  const render = await env.core.process.storeRenderObject(session, {
    kind: "RenderObject", children: [{ kind: "Text", text: "isolated" }]
  });
  assert.deepEqual(await env.core.process.readRenderObject(session, render.objectId), {
    kind: "RenderObject", children: [{ kind: "Text", text: "isolated" }]
  });
  await assert.rejects(
    env.core.process.readRenderObject(otherSession, render.objectId),
    error => error.code === "ENOENT"
  );
  await env.core.process.releaseRenderObject(session, render.objectId);

  const childSession = env.kernel.createSession({
    appId: "test.resource.child", uid: "alice",
    parentProcessId: session.processId
  });
  assert.equal((await env.core.process.status(childSession)).parentProcessId, session.processId);
  assert.equal((await env.core.process.status(session)).childProcessCount, 1);
});


test("process inventory reports active Worker work, limits, and isolated process failures", () => {
  let now = 100;
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto, clock: () => now });
  const first = manager.create({
    appId: "monitor.worker", uid: "alice", sessionId: "monitor-worker-0001",
    limits: limits({ cpuBudgetMsPerSecond: 100 })
  });
  const second = manager.create({
    appId: "monitor.other", uid: "bob", sessionId: "monitor-other-00001"
  });
  const ticket = manager.beginCpu(first);
  now += 40;
  manager.recordFault(first, Object.assign(new Error("worker was terminated"), { code: "ETIMEDOUT" }));
  const active = manager.list();
  assert.equal(active.length, 2);
  const snapshot = active.find(item => item.processId === first);
  assert.equal(snapshot.cpu.activeCalls, 1);
  assert.equal(snapshot.cpu.inFlightMs, 40);
  assert.equal(snapshot.cpu.usagePercent, 0,
    "an in-flight asynchronous task must not be shown as CPU usage");
  assert.equal(snapshot.cpu.inFlightMs, 40);
  assert.equal(snapshot.cpu.budgetPercent, 0,
    "asynchronous work tickets must not consume CPU budget");
  assert.equal(snapshot.failureCount, 1);
  assert.equal(snapshot.lastError.code, "ETIMEDOUT");
  assert.equal(snapshot.lastError.message, "worker was terminated");
  manager.finishCpu(ticket);
  const finished = manager.status(first);
  assert.equal(finished.cpu.activeCalls, 0);
  assert.equal(finished.cpu.windowUsedMs, 0);
  assert.equal(finished.cpu.workElapsedMs, 40);
  assert.equal(manager.list({ limit: 1 }).length, 1);
  assert.equal(manager.status(second).failureCount, 0);
});


test("managed JavaScript heap owns real ArrayBuffer arenas and enforces process-tree quotas", () => {
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto });
  const parent = manager.create({
    appId: "test.heap", uid: "alice", sessionId: "heap-parent-000001",
    limits: limits({ memoryBytes: 1024 * 1024, cpuBudgetMsPerSecond: 100 })
  });
  const child = manager.create({
    appId: "test.heap", uid: "alice", sessionId: "heap-child-000001",
    parentProcessId: parent,
    limits: limits({ memoryBytes: 1024 * 1024, cpuBudgetMsPerSecond: 25 })
  });
  const second = manager.create({
    appId: "test.heap", uid: "alice", sessionId: "heap-other-000001"
  });

  const arena = manager.heapAllocate(child, 700 * 1024, { kind: "array-buffer" });
  assert.equal(arena.byteLength, 700 * 1024);
  assert.equal(manager.status(child).heap.usedBytes, 700 * 1024);
  assert.equal(manager.status(child).memory.usedBytes, 700 * 1024);
  assert.equal(manager.status(parent).memory.treeUsedBytes, 700 * 1024);

  const payload = new Uint8Array([0, 1, 2, 253, 254, 255]);
  manager.heapWrite(child, arena.heapId, 17, payload);
  assert.deepEqual([...manager.heapRead(child, arena.heapId, 17, payload.length)], [...payload]);
  assert.throws(() => manager.heapRead(second, arena.heapId), error => error.code === "ENOENT");
  assert.throws(
    () => manager.heapWrite(child, arena.heapId, arena.byteLength - 1, payload),
    error => error.code === "EINVAL"
  );

  const object = manager.heapStoreObject(child, { title: "Baklava", values: [1, true, null] });
  assert.deepEqual(manager.heapLoadObject(child, object.heapId), {
    title: "Baklava", values: [1, true, null]
  });
  assert.ok(manager.status(child).heap.peakBytes >= 700 * 1024);
  assert.equal(manager.status(child).heap.allocationCount, 2);

  assert.throws(() => manager.heapAllocate(parent, 400 * 1024), error => error.code === "EDQUOT");
  manager.heapRelease(child, object.heapId);
  manager.heapRelease(child, arena.heapId);
  assert.equal(manager.status(parent).memory.treeUsedBytes, 0);
  assert.equal(manager.status(child).heap.usedBytes, 0);
});

test("process inventory distinguishes preemptible Workers from shared-renderer windows", () => {
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto });
  const worker = manager.create({
    appId: "test.isolation", uid: "alice", sessionId: "isolation-worker-0001",
    kind: "worker"
  });
  const window = manager.create({
    appId: "test.isolation", uid: "alice", sessionId: "isolation-window-0001",
    kind: "application-window"
  });
  assert.deepEqual(manager.status(worker).execution, {
    context: "dedicated-worker", preemptible: true, enforcement: "kernel-scheduled-slices"
  });
  assert.deepEqual(manager.status(window).execution, {
    context: "sandboxed-iframe", preemptible: false, enforcement: "post-callback-only"
  });
});

test("CPU budget is reserved per child and independent of parent/sibling consumption", () => {
  let now = 1000;
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto, clock: () => now });
  const parent = manager.create({
    appId: "test.cpu-tree", uid: "alice", sessionId: "cpu-tree-parent-0001",
    limits: limits({ cpuBudgetMsPerSecond: 100 })
  });
  const first = manager.create({
    appId: "test.cpu-tree", uid: "alice", sessionId: "cpu-tree-child-0001",
    parentProcessId: parent, limits: limits({ cpuBudgetMsPerSecond: 25 })
  });
  const second = manager.create({
    appId: "test.cpu-tree", uid: "alice", sessionId: "cpu-tree-child-0002",
    parentProcessId: parent, limits: limits({ cpuBudgetMsPerSecond: 20 })
  });

  assert.equal(manager.availableCpuBudget(parent), 55);
  assert.equal(manager.availableCpuBudget(first), 25);
  assert.equal(manager.availableCpuBudget(second), 20);
  now += 50;
  manager.accountExecution(parent, 50);
  assert.equal(manager.availableCpuBudget(parent), 5);
  assert.equal(manager.availableCpuBudget(first), 25);
  now += 30;
  manager.accountExecution(first, 30);
  assert.equal(manager.isRunning(first), true);
  assert.equal(manager.availableCpuBudget(first), 0);
  assert.equal(manager.availableCpuBudget(second), 20,
    "one child's overrun must not consume its sibling's reservation");
  now += 920;
  assert.equal(manager.availableCpuBudget(parent), 55);
  assert.equal(manager.availableCpuBudget(first), 25);
});

test("measured JavaScript execution is charged to its real process window", () => {
  let now = 1000;
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto, clock: () => now });
  const processId = manager.create({
    appId: "test.cpu.measure", uid: "alice", sessionId: "measured-cpu-000001",
    limits: limits({ cpuBudgetMsPerSecond: 100 })
  });
  now += 80;
  const status = manager.accountExecution(processId, 23.5);
  assert.equal(status.cpu.windowUsedMs, 23.5);
  assert.equal(status.cpu.usagePercent, 2.35);
  assert.equal(status.cpu.totalAccountedMs, 23.5);
});

async function waitForProcessTest(predicate, timeoutMs = 1000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  return false;
}

class FakeProcessWorker {
  static instances = [];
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
  removeEventListener(type, callback) {
    this.listeners.get(type)?.delete(callback);
  }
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
  emit(type, data) {
    if (this.terminated) throw new Error("Worker is terminated");
    for (const listener of this.listeners.get(type) || []) {
      listener({ type, data, message: data?.message, preventDefault() {} });
    }
  }
  emitControl(data) {
    if (this.terminated) throw new Error("Worker is terminated");
    if (!this.controlPort) throw new Error("Worker has no private control port");
    this.controlPort.postMessage(data);
  }
  terminate() {
    this.terminated = true;
    try { this.controlPort?.close(); } catch {}
  }
}

test("Kernel process API creates isolated child Workers, delivers signals and enforces PID ownership", async () => {
  FakeProcessWorker.instances = [];
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: null,
    processWorkerCtor: FakeProcessWorker
  });
  await env.ready;
  const parent = env.kernel.createSession({
    appId: "test.process-tree", uid: "alice", sandboxMode: "strict"
  });
  const other = env.kernel.createSession({
    appId: "test.process-sibling", uid: "alice", sandboxMode: "strict"
  });
  const sessionArgs = { action: "restore", source: "user", options: { safeMode: true } };
  const parameterizedSession = env.kernel.createSession({
    appId: "test.parameterized", uid: "alice", sandboxMode: "strict", args: sessionArgs
  });
  assert.deepEqual(parameterizedSession.args, sessionArgs);
  assert.notEqual(parameterizedSession.args, sessionArgs);

  const circularArgs = {};
  circularArgs.self = circularArgs;
  await assert.rejects(
    env.core.process.spawn(parent, {
      name: "invalid-args", entryUrl: "https://example.test/invalid.js", args: circularArgs
    }),
    error => error.code === "EINVAL"
  );

  const launchArgs = {
    mode: "scan",
    filters: ["images", "documents"],
    options: { recursive: true, maxDepth: 4 },
    bytes: new Uint8Array([0, 7, 127, 255]),
    words: new Uint16Array([1, 257, 4095]),
    buffer: new Uint8Array([9, 8, 7]).buffer
  };
  const child = await env.core.process.spawn(parent, {
    name: "indexer",
    entryUrl: "https://example.test/worker.js",
    args: launchArgs
  });
  const worker = FakeProcessWorker.instances.at(-1);
  assert.ok(worker);
  assert.equal(worker.messages[0].type, "START");
  assert.ok(worker.messages[0].controlPort, "Kernel transfers a dedicated control MessagePort");
  assert.equal(worker.messages[0].processId, child.processId);
  assert.deepEqual(worker.messages[0].args, launchArgs);
  assert.notEqual(worker.messages[0].args, launchArgs, "process args are cloned before crossing the process boundary");
  assert.deepEqual([...worker.messages[0].args.bytes], [0, 7, 127, 255]);
  assert.deepEqual([...worker.messages[0].args.words], [1, 257, 4095]);
  assert.deepEqual([...new Uint8Array(worker.messages[0].args.buffer)], [9, 8, 7]);
  assert.equal((await env.core.process.status(parent)).childProcessCount, 1);

  const workerMessages = [];
  const removeWorkerMessage = env.core.process.on(parent, "message", event => {
    workerMessages.push(event.detail);
  });
  const parentMessage = { type: "ping", nested: { sequence: 7 }, bytes: new Uint8Array([3, 5, 8]) };
  const sent = await env.core.process.send(parent, child.processId, parentMessage);
  assert.deepEqual(sent, { processId: child.processId, delivered: true });
  assert.equal(await waitForProcessTest(() =>
    worker.receivedControl.some(message => message.type === "CHILD_MESSAGE")
  ), true, "parent messages must use the private child control channel");
  const deliveredToWorker = worker.receivedControl.find(message => message.type === "CHILD_MESSAGE");
  assert.deepEqual(deliveredToWorker.value, parentMessage);
  assert.notEqual(deliveredToWorker.value, parentMessage,
    "message payloads must be cloned before crossing the process boundary");
  await assert.rejects(
    env.core.process.send(other, child.processId, { type: "forbidden" }),
    error => error.code === "EACCES"
  );
  worker.emitControl({
    type: "MESSAGE", processId: child.processId,
    value: { type: "pong", requestSequence: 7 }
  });
  assert.equal(await waitForProcessTest(() => workerMessages.length === 1), true,
    "Worker messages must be delivered to the owning parent session");
  assert.deepEqual(workerMessages[0].value, { type: "pong", requestSequence: 7 });
  // Kernel removes signal listeners when the owning process exits.

  await assert.rejects(
    env.core.process.signal(other, child.processId, "SIGKILL"),
    error => error.code === "EACCES"
  );
  worker.emit("message", { type: "EXIT", processId: child.processId, code: 99 });
  assert.equal((await env.core.process.status(parent)).childProcessCount, 1,
    "public Worker.message events cannot terminate a Kernel process");
  worker.emitControl({ type: "READY", processId: child.processId });
  const term = await env.core.process.signal(parent, child.processId, "SIGTERM");
  assert.deepEqual(term, {
    processId: child.processId, signal: "SIGTERM", delivered: true, terminated: false
  });
  assert.equal(await waitForProcessTest(() =>
    worker.receivedControl.some(message => message.type === "SIGNAL" && message.signal === "SIGTERM")
  ), true, "signals must be delivered over the private control port");
  assert.equal(worker.messages.some(message => message.type === "SIGNAL"),
    false, "Kernel must not send signals over the public Worker message channel");
  worker.emitControl({ type: "EXIT", processId: child.processId, code: 143 });
  assert.equal(await waitForProcessTest(() => worker.terminated), true,
    "Kernel must process the private EXIT frame and terminate the Worker");
  assert.equal((await env.core.process.status(parent)).childProcessCount, 0);

  const second = await env.core.process.spawn(parent, {
    name: "thumbnail-worker",
    entryUrl: "https://example.test/thumbnail.js",
    args: { imageId: "image-42", quality: "balanced", crop: { x: 10, y: 12, width: 40, height: 30 } }
  });
  const secondWorker = FakeProcessWorker.instances.at(-1);
  const killed = await env.core.process.signal(parent, second.processId, "SIGKILL");
  assert.deepEqual(killed, {
    processId: second.processId, signal: "SIGKILL", delivered: true, terminated: true
  });
  assert.equal(secondWorker.terminated, true);
  assert.equal((await env.core.process.status(parent)).childProcessCount, 0);

  const manyChildrenParent = env.kernel.createSession({
    appId: "test.process-limits", uid: "alice", sandboxMode: "strict",
    resourceLimits: { maxDepth: 3 }
  });
  const manyChildren = [];
  for (let index = 0; index < 30; index += 1) {
    manyChildren.push(await env.core.process.spawn(manyChildrenParent, {
      name: "worker-" + index,
      entryUrl: "https://example.test/worker-" + index + ".js",
      resourceLimits: { cpuBudgetMsPerSecond: 5 }
    }));
  }
  assert.equal((await env.core.process.status(manyChildrenParent)).childProcessCount, 30,
    "the parent can reserve its entire 150 ms/s allocation in 30 child slices without an arbitrary child-count cap");
  await assert.rejects(
    env.core.process.spawn(manyChildrenParent, {
      name: "worker-over-budget",
      entryUrl: "https://example.test/worker-over-budget.js",
      resourceLimits: { cpuBudgetMsPerSecond: 5 }
    }),
    error => error.code === "EDQUOT"
  );
  await env.systemServices.processTerminate(manyChildrenParent, "test_complete");

  const directChild = env.kernel.createSession({
    appId: parent.appId, uid: parent.uid, parentSession: parent
  });
  await assert.rejects(
    env.core.process.signal(directChild, parent.processId, "SIGTERM"),
    error => error.code === "EACCES"
  );

  const received = [];
  env.core.process.on(parent, "SIGCHLD", event => received.push(event.detail.exitCode));
  env.core.process.on(directChild, "SIGTERM", () =>
    env.core.process.exit(directChild, 0)
  );
  const handled = await env.core.process.signal(parent, directChild.processId, "SIGTERM");
  assert.equal(handled.terminated, true);
  assert.deepEqual(received, [0]);
  assert.equal((await env.core.process.status(parent)).childProcessCount, 0);

  await env.systemServices.processTerminate(parent, "test_complete");
  await env.systemServices.processTerminate(other, "test_complete");
});


test("Kernel throttles a Worker after its reserved CPU slice without terminating the PID", async () => {
  FakeProcessWorker.instances = [];
  let now = 1000;
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: null,
    processWorkerCtor: FakeProcessWorker,
    permissionClock: () => now
  });
  await env.ready;
  const parent = env.kernel.createSession({
    appId: "test.cpu-scheduler", uid: "alice", sandboxMode: "strict"
  });
  const child = await env.core.process.spawn(parent, {
    name: "scheduled-worker",
    entryUrl: "https://example.test/scheduled.js",
    resourceLimits: { cpuBudgetMsPerSecond: 5 }
  });
  const worker = FakeProcessWorker.instances.at(-1);
  assert.ok(worker);

  worker.emitControl({ type: "EXECUTION_START", executionId: 1 });
  assert.equal(await waitForProcessTest(() => worker.receivedControl.some(message =>
    message.type === "EXECUTION_GRANT" && message.executionId === 1
  )), true, "Kernel grants the first callback from the child's reserved slice");
  now += 6;
  worker.emitControl({ type: "EXECUTION_END", executionId: 1, durationMs: 6 });
  await new Promise(resolve => setTimeout(resolve, 20));

  worker.emitControl({ type: "EXECUTION_START", executionId: 2 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(worker.terminated, false, "CPU pressure must not terminate the Worker");
  assert.equal((await env.core.process.status(parent)).childProcessCount, 1,
    "the throttled PID remains in its parent container");
  assert.equal(worker.receivedControl.some(message =>
    message.type === "EXECUTION_GRANT" && message.executionId === 2
  ), false, "the next callback waits for the child's CPU window");
  now += 1000;

  assert.equal(await waitForProcessTest(() => worker.receivedControl.some(message =>
    message.type === "EXECUTION_GRANT" && message.executionId === 2
  ), 1200), true, "the same Worker resumes when its reserved window renews");
  assert.equal(worker.terminated, false);
  worker.emitControl({ type: "EXECUTION_END", executionId: 2, durationMs: 1 });
  await env.systemServices.processTerminate(parent, "test_complete");
});

test("trusted Kernel processStart creates application roots and inherited child sessions", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: null });
  await env.ready;
  const rootArgs = {
    action: "open-document",
    documentId: "doc-88",
    options: { readOnly: true },
    payload: new Uint8Array([5, 6, 7])
  };
  const root = env.systemServices.processStart({
    appId: "test.system-launch",
    uid: "alice",
    sandboxMode: "strict",
    processName: "Document Viewer",
    processKind: "application-root",
    processRole: "app-container",
    args: rootArgs
  });
  assert.equal(root.appId, "test.system-launch");
  assert.match(root.processId, /^proc-[a-f0-9]{32}$/);
  assert.deepEqual(root.args, rootArgs);
  assert.notEqual(root.args, rootArgs);

  const childArgs = { page: 4, render: { scale: 1.5, dark: true } };
  const child = env.systemServices.processStart({
    appId: root.appId,
    uid: root.uid,
    parentSession: root,
    processName: "Document Viewer · window",
    processKind: "application-window",
    processRole: "app-instance",
    args: childArgs
  });
  const status = await env.core.process.status(root);
  assert.equal(status.childProcessCount, 1);
  assert.equal(child.processId !== root.processId, true);
  assert.equal(child.sandboxMode, "strict");
  assert.deepEqual(child.args, childArgs);

  const inheritedChild = env.systemServices.processStart({
    appId: root.appId,
    uid: root.uid,
    userUid: root.userUid,
    packageDistribution: root.packageDistribution,
    packageOwnerUid: root.packageOwnerUid,
    privilegeLevel: root.packagePrivilegeLevel,
    sandboxMode: "standard", // stale hint must not weaken the strict parent
    parentSession: root,
    processName: "Document Viewer · stale sandbox hint",
    processKind: "application-window",
    processRole: "app-instance"
  });
  assert.equal(inheritedChild.sandboxMode, "strict",
    "Kernel always derives child isolation from the authenticated parent session");
  assert.equal((await env.core.process.status(inheritedChild)).parentProcessId, root.processId);
  assert.throws(() => env.systemServices.processStart({
    appId: root.appId, uid: root.uid, userUid: root.userUid,
    packageDistribution: "system", packageOwnerUid: "system",
    parentSession: root
  }), error => error.code === "EACCES",
  "child process cannot switch package distribution or owner while keeping the same appId");
  assert.equal((await env.core.process.status(child)).parentProcessId, root.processId);

  assert.throws(() => env.systemServices.processStart({
    appId: "kernel", uid: "system", processName: "Fake Kernel"
  }), error => error.code === "EINVAL");
  assert.throws(() => env.systemServices.processStart({
    appId: "test.other-app", uid: "alice", parentSession: root
  }), error => error.code === "EACCES");

  await env.systemServices.processTerminate(root, "test_complete");
  assert.equal((await env.core.process.status(child).catch(() => null)), null);
  await env.dispose?.();
});

test("system process inventory is restricted to the built-in Resource Monitor capability", async () => {
  const { startProcessMonitorService } = await import(
    "../priv-app/com.system.process-monitor/service.js"
  );
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: Worker });
  await env.ready;
  const packageBytes = await readFile(new URL("../packages/system/com.system.process-monitor.bap", import.meta.url));
  await env.core.installer.installSystemPackage(new Blob([packageBytes]));
  const monitor = env.kernel.createSession({
    appId: "com.system.process-monitor", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantCritical(monitor, "system.processes");
  const dispose = await startProcessMonitorService({
    core: env.core, session: monitor, systemServices: env.systemServices
  });
  for (let index = 0; index < 48; index += 1) {
    env.kernel.createSession({
      appId: "monitor.stress-" + index,
      uid: "stress-user-" + index,
      sandboxMode: "strict"
    });
  }
  try {
    const inventory = await env.core.kernel.router.process(monitor, "system.processes", {
      action: "snapshot"
    });
    assert.ok(Array.isArray(inventory.processes));
    assert.ok(inventory.processes.some(item => item.processId === monitor.processId));
    assert.equal(inventory.total >= inventory.processes.length, true);
    assert.equal(inventory.truncated, true);
    assert.equal(inventory.processes.length, 32);
    assert.equal(inventory.offset, 0);
    assert.equal(inventory.nextOffset, 32);
    assert.equal("sessionId" in inventory.processes[0], false);
    const secondPage = await env.core.kernel.router.process(monitor, "system.processes", {
      action: "snapshot", offset: inventory.nextOffset, limit: 32
    });
    assert.equal(secondPage.offset, 32);
    assert.ok(secondPage.processes.length > 0);
    assert.ok(inventory.processes.every(record =>
      typeof record.execution?.context === "string" &&
      typeof record.execution?.preemptible === "boolean" &&
      typeof record.execution?.enforcement === "string"
    ), "the privileged inventory must preserve each process execution boundary");
    assert.notEqual(secondPage.processes[0].processId, inventory.processes[0].processId);
    assert.ok(new TextEncoder().encode(JSON.stringify(inventory)).byteLength < 32 * 1024,
      "bounded inventory must remain under the fixed RTOS IPC payload budget");

    const ordinary = env.kernel.createSession({
      appId: "ordinary.monitor-client", uid: "alice", sandboxMode: "strict"
    });
    await assert.rejects(
      env.core.kernel.router.process(ordinary, "system.processes", { action: "snapshot" }),
      error => error.code === "EACCES"
    );
    await assert.rejects(
      env.systemServices.processList(ordinary),
      error => error.code === "EACCES"
    );
  } finally {
    await dispose();
  }
});


test("measured JavaScript CPU overrun is accounted without failing the process", () => {
  let now = 1000;
  const manager = new KernelProcessManager({ cryptoProvider: webcrypto, clock: () => now });
  const parent = manager.create({
    appId: "test.cpu.parent", uid: "alice", sessionId: "cpu-parent-budget-01",
    limits: limits({ cpuBudgetMsPerSecond: 100 })
  });
  const child = manager.create({
    appId: "test.cpu.child", uid: "alice", sessionId: "cpu-child-budget-01",
    parentProcessId: parent, limits: limits({ cpuBudgetMsPerSecond: 20 })
  });

  now += 6;
  assert.equal(manager.accountExecution(child, 25).cpu.windowUsedMs, 6,
    "only the portion inside the current one-second window is charged");
  assert.equal(manager.isRunning(child), true);
  assert.equal(manager.availableCpuBudget(child), 14);
  assert.equal(manager.availableCpuBudget(parent), 80);
  now += 1002;
  assert.equal(manager.accountExecution(child, 2).cpu.windowUsedMs, 2);
});


test("Kernel keeps an app-window PID alive after a measured CPU overrun", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: null });
  await env.ready;
  const session = env.systemServices.processStart({
    appId: "test.cpu.window", uid: "alice",
    processName: "CPU budget fixture",
    processKind: "application-window",
    resourceLimits: { cpuBudgetMsPerSecond: 5 }
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  const result = await env.systemServices.processAccountExecution(session, 6);
  assert.equal(result.cpu.windowUsedMs, 6);
  assert.equal((await env.core.process.status(session)).state, "running");
  await env.systemServices.processTerminate(session, "test_complete");
});
