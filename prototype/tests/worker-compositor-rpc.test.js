import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorkerCompositorRpc,
  WORKER_COMPOSITOR_PROTOCOL
} from "../modules/dom/worker-compositor-rpc.js";

function fixture(options = {}) {
  const sent = [];
  const events = [];
  const timers = new Map();
  let nextTimer = 0;
  let active = true;
  const client = createWorkerCompositorRpc({
    send(message) {
      if (options.sendFails) return false;
      sent.push(structuredClone(message));
      return true;
    },
    isActive: () => active,
    onEvent: event => events.push(event),
    ackTimeoutMs: options.ackTimeoutMs ?? 5000,
    maxMessageBytes: options.maxMessageBytes ?? 512 * 1024,
    setTimeoutFn(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeoutFn(id) { timers.delete(id); }
  });
  return {
    client, sent, events, timers,
    deactivate() { active = false; }
  };
}

function ack(request, revision, stats = { nodes: 3 }) {
  return {
    type: "CHILD_MESSAGE",
    processId: "parent-pid",
    value: {
      protocol: WORKER_COMPOSITOR_PROTOCOL,
      type: "COMPOSITOR_ACK",
      requestId: request.value.requestId,
      revision,
      stats
    }
  };
}

function reject(request, code, message) {
  return {
    type: "CHILD_MESSAGE",
    processId: "parent-pid",
    value: {
      protocol: WORKER_COMPOSITOR_PROTOCOL,
      type: "COMPOSITOR_REJECT",
      requestId: request.value.requestId,
      error: { code, message }
    }
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

test("Worker Compositor RPC serializes commits and advances only after the matching Host ACK", async () => {
  const f = fixture();
  const first = f.client.commit({ tag: "main", children: ["one"] });
  await flush();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].type, "MESSAGE");
  assert.equal(f.sent[0].value.type, "COMPOSITOR_COMMIT");
  assert.equal(f.sent[0].value.revision, 1);
  assert.equal(f.sent[0].value.baseRevision, 0);

  const second = f.client.commit({ tag: "main", children: ["two"] });
  await flush();
  assert.equal(f.sent.length, 1, "the second transaction must wait for the first ACK");

  assert.equal(f.client.handleControlMessage(ack(f.sent[0], 1)), true);
  assert.deepEqual(await first, { nodes: 3 });
  await flush();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].value.revision, 2);
  assert.equal(f.sent[1].value.baseRevision, 1);

  assert.equal(f.client.handleControlMessage(ack(f.sent[1], 2, { nodes: 7 })), true);
  assert.deepEqual(await second, { nodes: 7 });
  assert.equal(f.client.revision, 2);
  assert.equal(f.client.pendingCount, 0);
});

test("Worker Compositor RPC fails closed on a mismatched ACK and forwards Host rejection codes", async () => {
  const f = fixture();
  const first = f.client.commit({ tag: "main", children: [] });
  await flush();
  f.client.handleControlMessage(ack(f.sent[0], 9));
  await assert.rejects(first, error => error.code === "EPROTO");
  assert.equal(f.client.revision, 0);

  const second = f.client.commit({ tag: "main", children: ["denied"] });
  await flush();
  f.client.handleControlMessage(reject(f.sent[1], "EACCES", "VDOM action is not authorized"));
  await assert.rejects(second, error =>
    error.code === "EACCES" && /not authorized/.test(error.message));
  assert.equal(f.client.revision, 0);
});

test("Worker Compositor RPC bounds serialized data, rejects cycles and reports closed transport", async () => {
  const f = fixture({ maxMessageBytes: 1024 });
  const cyclic = {};
  cyclic.self = cyclic;
  await assert.rejects(f.client.commit(cyclic), error => error.code === "EINVAL");
  await assert.rejects(f.client.commit({ text: "x".repeat(2048) }), error => error.code === "EFBIG");
  assert.equal(f.sent.length, 0);

  const failed = fixture({ sendFails: true });
  await assert.rejects(failed.client.commit({ tag: "main" }), error => error.code === "EPIPE");
  assert.equal(failed.client.pendingCount, 0);
});

test("Worker Compositor RPC timeout ignores late ACKs and allows a later revision attempt", async () => {
  const f = fixture({ ackTimeoutMs: 750 });
  const first = f.client.commit({ tag: "main" });
  await flush();
  const firstRequest = f.sent[0];
  const timeout = [...f.timers.values()][0];
  assert.equal(timeout.delay, 750);
  timeout.callback();
  await assert.rejects(first, error => error.code === "ETIMEDOUT");
  assert.equal(f.client.handleControlMessage(ack(firstRequest, 1)), true);
  assert.equal(f.client.revision, 0);
  assert.equal(f.client.pendingCount, 0);

  const second = f.client.commit({ tag: "main", children: ["retry"] });
  await flush();
  assert.equal(f.sent[1].value.revision, 1);
  f.client.handleControlMessage(ack(f.sent[1], 1));
  await second;
  assert.equal(f.client.revision, 1);
});

test("Worker Compositor RPC delivers events as data and close rejects outstanding commits", async () => {
  const f = fixture();
  const event = {
    type: "COMPOSITOR_EVENT",
    protocol: WORKER_COMPOSITOR_PROTOCOL,
    revision: 1,
    action: "select-process",
    payload: { value: "pid-4" }
  };
  assert.equal(f.client.handleControlMessage({
    type: "CHILD_MESSAGE", processId: "parent-pid", value: event
  }), true);
  assert.deepEqual(f.events, [event]);

  const pending = f.client.commit({ tag: "main" });
  await flush();
  assert.equal(f.client.pendingCount, 1);
  assert.equal(f.client.close(Object.assign(new Error("worker exited"), { code: "ESTALE" })), true);
  await assert.rejects(pending, error => error.code === "ESTALE");
  assert.equal(f.client.closed, true);
  assert.equal(f.client.close(), false);
  await assert.rejects(f.client.commit({ tag: "main" }), error => error.code === "ESTALE");
});
