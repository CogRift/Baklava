export const WORKER_COMPOSITOR_PROTOCOL = "baklava.compositor.v1";
const MAX_TRANSACTION_BYTES = 512 * 1024;
const DEFAULT_ACK_TIMEOUT_MS = 5000;

function makeError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Private Worker-side client for the Host Compositor RPC.
 * Transactions are serialized and revision-pinned; DOM and host objects never
 * cross the process boundary.
 */
export function createWorkerCompositorRpc({
  send,
  isActive = () => true,
  onEvent = () => {},
  setTimeoutFn = globalThis.setTimeout,
  clearTimeoutFn = globalThis.clearTimeout,
  ackTimeoutMs = DEFAULT_ACK_TIMEOUT_MS,
  maxMessageBytes = MAX_TRANSACTION_BYTES
} = {}) {
  if (typeof send !== "function" || typeof isActive !== "function" ||
      typeof onEvent !== "function" || typeof setTimeoutFn !== "function" ||
      typeof clearTimeoutFn !== "function" ||
      !Number.isSafeInteger(ackTimeoutMs) || ackTimeoutMs < 100 || ackTimeoutMs > 30000 ||
      !Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1024 ||
      maxMessageBytes > 1024 * 1024) {
    throw new TypeError("Worker Compositor RPC dependencies or limits are invalid");
  }

  let sequence = 0;
  let revision = 0;
  let closed = false;
  let commitQueue = Promise.resolve();
  const pending = new Map();

  function commit(tree) {
    const task = commitQueue.then(() => {
      if (closed || !isActive()) throw makeError("ESTALE", "Worker Compositor client is closed");
      let encoded;
      try { encoded = JSON.stringify(tree); }
      catch (error) {
        throw makeError("EINVAL", "Compositor tree is not serializable: " + String(error?.message || error));
      }
      if (typeof encoded !== "string" ||
          new TextEncoder().encode(encoded).byteLength > maxMessageBytes) {
        throw makeError("EFBIG", "Compositor transaction exceeds its message limit");
      }
      const requestId = "compositor-" + (++sequence);
      const transaction = {
        type: "COMPOSITOR_COMMIT",
        protocol: WORKER_COMPOSITOR_PROTOCOL,
        requestId,
        revision: revision + 1,
        baseRevision: revision,
        tree
      };
      return new Promise((resolve, reject) => {
        const timeout = setTimeoutFn(() => {
          if (!pending.delete(requestId)) return;
          reject(makeError("ETIMEDOUT", "Host Compositor did not acknowledge the transaction"));
        }, ackTimeoutMs);
        pending.set(requestId, { resolve, reject, timeout, revision: transaction.revision });
        if (!send({ type: "MESSAGE", value: transaction })) {
          clearTimeoutFn(timeout);
          pending.delete(requestId);
          reject(makeError("EPIPE", "Host Compositor channel is closed"));
        }
      }).then(result => {
        revision = transaction.revision;
        return result;
      });
    });
    commitQueue = task.catch(() => {});
    return task;
  }

  function handleControlMessage(message) {
    if (closed || message?.type !== "CHILD_MESSAGE") return false;
    const value = message.value;
    if (value?.protocol !== WORKER_COMPOSITOR_PROTOCOL) return false;

    if (value.type === "COMPOSITOR_ACK" || value.type === "COMPOSITOR_REJECT") {
      const current = pending.get(value.requestId);
      if (!current) return true;
      pending.delete(value.requestId);
      clearTimeoutFn(current.timeout);
      if (value.type === "COMPOSITOR_ACK") {
        if (value.revision !== current.revision) {
          current.reject(makeError("EPROTO", "Host Compositor acknowledged the wrong revision"));
        } else {
          current.resolve(value.stats || { revision: value.revision });
        }
      } else {
        current.reject(makeError(
          String(value.error?.code || "EINVAL").slice(0, 64),
          String(value.error?.message || "Host Compositor rejected the transaction").slice(0, 500)
        ));
      }
      return true;
    }

    if (value.type === "COMPOSITOR_EVENT") {
      try { onEvent(value); } catch {}
      return true;
    }
    return false;
  }

  function close(reason = makeError("ESTALE", "Worker exited before Compositor acknowledgement")) {
    if (closed) return false;
    closed = true;
    for (const [requestId, current] of pending) {
      clearTimeoutFn(current.timeout);
      current.reject(reason);
      pending.delete(requestId);
    }
    return true;
  }

  return Object.freeze({
    commit,
    handleControlMessage,
    close,
    get revision() { return revision; },
    get pendingCount() { return pending.size; },
    get closed() { return closed; }
  });
}
