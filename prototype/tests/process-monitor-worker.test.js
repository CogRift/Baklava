import test from "node:test";
import assert from "node:assert/strict";
import { createResourceMonitorWorkerModel } from "../priv-app/com.system.process-monitor/worker.js";

function fixture(args = {}) {
  const handlers = new Map();
  const uiHandlers = new Set();
  const messages = [];
  const commits = [];
  const intervals = new Map();
  const timeouts = new Map();
  let intervalId = 0;
  let timeoutId = 0;
  let revision = 0;
  const process = {
    on(signal, handler) {
      handlers.set(signal, handler);
      return () => handlers.delete(signal);
    },
    send(value) {
      messages.push(structuredClone(value));
      return true;
    },
    ui: {
      commit(tree) {
        const transaction = {
          revision: revision + 1,
          baseRevision: revision,
          tree: structuredClone(tree)
        };
        revision = transaction.revision;
        commits.push(transaction);
        return Promise.resolve({ revision, nodes: 1, textBytes: 0 });
      },
      onEvent(handler) {
        uiHandlers.add(handler);
        return () => uiHandlers.delete(handler);
      },
      get revision() { return revision; }
    }
  };
  const model = createResourceMonitorWorkerModel({
    process,
    args,
    now: () => 1700000000000,
    setIntervalFn(callback, delay) {
      const id = ++intervalId;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearIntervalFn(id) { intervals.delete(id); },
    setTimeoutFn(callback, delay) {
      const id = ++timeoutId;
      timeouts.set(id, { callback, delay });
      return id;
    },
    clearTimeoutFn(id) { timeouts.delete(id); }
  });
  return { handlers, uiHandlers, messages, commits, intervals, timeouts, model, process };
}

function processRecord(processId, cpu, memory) {
  return {
    processId,
    name: processId,
    appId: "test." + processId,
    uid: "system",
    cpu: { usagePercent: cpu, windowUsedMs: cpu, windowLimitMs: 1000 },
    heap: { usedBytes: memory, limitBytes: 1024 * 1024 },
    memory: { usedBytes: memory, limitBytes: 2 * 1024 * 1024 },
    renderMemory: { usedBytes: 0, limitBytes: 512 * 1024 },
    execution: { context: "dedicated-worker" },
    parentProcessId: null,
    ageMs: 1000,
    childProcessCount: 0
  };
}

function respond(f, request, page) {
  f.handlers.get("message")({
    detail: { value: { type: "inventory-response", requestId: request.requestId, page } }
  });
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
}

function visibleText(value) {
  if (!value || typeof value !== "object") return String(value ?? "");
  return (typeof value.text === "string" ? value.text : "") +
    (Array.isArray(value.children) ? value.children.map(visibleText).join(" ") : "");
}

function latestTree(f) {
  return f.commits.at(-1)?.tree;
}

test("Resource Monitor Worker requests paged inventory and keeps model/history/VDOM commits off the renderer", async () => {
  const f = fixture({ pollIntervalMs: 750, pageSize: 2, historySamples: 3 });
  const firstRequest = f.messages[0];
  assert.deepEqual(firstRequest, {
    type: "inventory-request", requestId: "resource-monitor-1", offset: 0, limit: 2
  });
  assert.equal(f.commits[0].revision, 1, "Worker renders its initial empty state through Host Compositor RPC");

  respond(f, firstRequest, {
    offset: 0, total: 2, nextOffset: 1, truncated: false,
    processes: [processRecord("proc-a", 2.5, 1024)]
  });
  await flush();
  const secondRequest = f.messages.filter(item => item.type === "inventory-request").at(-1);
  assert.equal(secondRequest.offset, 1);
  assert.equal(f.model.inFlight, true);
  assert.equal(f.model.trackedProcessCount, 1);

  respond(f, secondRequest, {
    offset: 1, total: 2, nextOffset: null, truncated: false,
    processes: [processRecord("proc-b", 5, 2048)]
  });
  await flush();
  const firstRendered = visibleText(latestTree(f));
  assert.match(firstRendered, /proc-a/);
  assert.match(firstRendered, /proc-b/);
  assert.match(firstRendered, /Dedicated Worker/);
  assert.equal(f.model.inFlight, false);
  assert.equal(f.intervals.size, 1);
  assert.equal([...f.intervals.values()][0].delay, 750);
  assert.equal(f.process.ui.revision, f.commits.length);

  [...f.intervals.values()][0].callback();
  const nextSnapshot = f.messages.filter(item => item.type === "inventory-request").at(-1);
  respond(f, nextSnapshot, {
    offset: 0, total: 1, nextOffset: null, truncated: false,
    processes: [processRecord("proc-a", 7.5, 4096)]
  });
  await flush();
  assert.match(visibleText(latestTree(f)), /proc-a/);
  assert.doesNotMatch(visibleText(latestTree(f)), /proc-b/);
  assert.equal(f.model.trackedProcessCount, 1);
  f.model.stop();
  assert.equal(f.intervals.size, 0);
});

test("Worker handles Host Compositor input/change/click events and commits the resulting VDOM", async () => {
  const f = fixture();
  const request = f.messages[0];
  respond(f, request, {
    offset: 0, total: 2, nextOffset: null, truncated: false,
    processes: [
      processRecord("process-a", 20, 1024),
      processRecord("process-b", 10, 2048)
    ]
  });
  await flush();
  const initialCommitCount = f.commits.length;
  const emit = event => {
    for (const handler of f.uiHandlers) handler(event);
  };

  emit({
    type: "COMPOSITOR_EVENT",
    protocol: "baklava.compositor.v1",
    action: "filter-processes",
    payload: { value: "process-b" }
  });
  await flush();
  const filtered = visibleText(latestTree(f));
  assert.match(filtered, /process-b/);
  assert.doesNotMatch(filtered, /process-a/);
  assert.ok(f.commits.length > initialCommitCount);

  emit({
    type: "COMPOSITOR_EVENT",
    protocol: "baklava.compositor.v1",
    action: "select-process",
    payload: { value: "process-b" }
  });
  await flush();
  assert.match(visibleText(latestTree(f)), /process-b/);
  assert.equal(f.commits.at(-1).revision, f.commits.at(-2).revision + 1);
  f.model.stop();
});

test("Resource Monitor Worker enforces the process cap and renders a truncated inventory", async () => {
  const f = fixture({ maxProcesses: 32, pageSize: 32 });
  const request = f.messages[0];
  const processes = Array.from({ length: 32 }, (_, index) =>
    processRecord("proc-" + index, index / 10, index * 1024));
  respond(f, request, {
    offset: 0, total: 33, nextOffset: 32, truncated: false, processes
  });
  await flush();
  const rendered = visibleText(latestTree(f));
  assert.match(rendered, /32\+/);
  assert.match(rendered, /proc-31/);
  assert.doesNotMatch(rendered, /proc-32/);
  assert.equal(f.messages.filter(item => item.type === "inventory-request").length, 1);
  f.model.stop();
});

test("Resource Monitor Worker rejects malformed pages and renders a fail-closed error", async () => {
  const f = fixture();
  const request = f.messages[0];
  respond(f, request, {
    offset: 5, total: 1, nextOffset: null, processes: []
  });
  await flush();
  const rendered = JSON.stringify(latestTree(f));
  assert.match(rendered, /EPROTO/);
  assert.match(rendered, /rm-alert/);
  assert.equal(f.model.inFlight, false);
  f.model.stop();
});

test("Resource Monitor Worker handles timeouts, ignores late replies and retries on a later interval", async () => {
  const f = fixture();
  const request = f.messages[0];
  const timeout = [...f.timeouts.values()][0];
  assert.equal(timeout.delay, 5000);
  timeout.callback();
  await flush();
  assert.match(JSON.stringify(latestTree(f)), /ETIMEDOUT/);
  respond(f, request, {
    offset: 0, total: 0, nextOffset: null, processes: []
  });
  await flush();
  assert.equal(f.model.inFlight, false);
  [...f.intervals.values()][0].callback();
  assert.equal(f.messages.filter(item => item.type === "inventory-request").length, 2);
  f.model.stop();
});
