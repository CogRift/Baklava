import { applyApplicationCapabilityLockdown, applyApplicationWorkerCapabilityLockdown } from "./application-capability-lockdown.js";
import { KernelError } from "./contracts.js";

const MAX_HANDLER_SOURCE_BYTES = 64 * 1024;

function fail(code, message) {
  throw new KernelError(code, message);
}

function handlerExpression(handler) {
  if (!handler || typeof handler.process !== "function") {
    fail("EINVAL", "Graph handler must implement process(payload)");
  }
  const source = Function.prototype.toString.call(handler.process).trim();
  if (!source || source.includes("[native code]") ||
      new TextEncoder().encode(source).byteLength > MAX_HANDLER_SOURCE_BYTES) {
    fail("E2BIG", "Graph handler source is unavailable or exceeds 64 KiB");
  }
  const method = source.match(/^(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/);
  if (method && source.includes("{") && !source.includes("=>")) {
    return "({" + source + "})." + method[1];
  }
  return "(" + source + ")";
}

function safeContext(context = {}) {
  const session = context.session && typeof context.session === "object"
    ? { appId: String(context.session.appId || ""), uid: String(context.session.uid || "") }
    : null;
  const value = {
    session,
    scopeId: typeof context.scopeId === "string" ? context.scopeId : "",
    node: context.node || null,
    graphId: typeof context.graphId === "string" ? context.graphId : "",
    generation: Number.isSafeInteger(context.generation) ? context.generation : 0
  };
  try { return structuredClone(value); }
  catch { fail("EINVAL", "Graph handler context is not structured-clone-safe"); }
}

function createWorkerSource(expression) {
  const lockdownSource = "(" + applyApplicationWorkerCapabilityLockdown.toString() + ")";
  const baseLockdownSource = "(" + applyApplicationCapabilityLockdown.toString() + ")";
  return `
const isNodeWorker = typeof process === "object" && Boolean(process.versions && process.versions.node);
let receive;
let send;
if (isNodeWorker) {
  const { parentPort } = require("node:worker_threads");
  receive = handler => parentPort.once("message", handler);
  send = message => parentPort.postMessage(message);
} else {
  receive = handler => self.addEventListener("message", event => handler(event.data), { once: true });
  send = message => self.postMessage(message);
  for (const key of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "indexedDB",
    "caches", "Worker", "SharedWorker", "BroadcastChannel", "WebTransport"]) {
    try { Object.defineProperty(globalThis, key, { value: undefined, configurable: false, writable: false }); }
    catch {}
  }
}
${lockdownSource}(globalThis, ${baseLockdownSource});
const run = ${expression};
receive(async message => {
  try {
    const result = await run(message.payload, message.context);
    send({ ok: true, result });
  } catch (error) {
    try {
      send({ ok: false, error: {
        code: typeof error?.code === "string" ? error.code : "ESCRIPT",
        name: String(error?.name || "Error").slice(0, 80),
        message: String(error?.message || error || "Graph handler failed").slice(0, 2000)
      } });
    } catch {}
  }
});
`;
}

/**
 * Executes each custom graph handler in a disposable Dedicated Worker.
 * A synchronous infinite loop therefore blocks only its own Worker; the
 * supervisor watchdog can terminate it without waiting for its event loop.
 */
export class GraphHandlerWorkerRuntime {
  #WorkerCtor;
  #workerFactory;
  #timeoutMs;
  #maxConcurrent;
  #active = 0;
  #totalRuns = 0;
  #failures = 0;
  #setTimeout;
  #clearTimeout;

  constructor({
    WorkerCtor = globalThis.Worker,
    workerFactory = null,
    timeoutMs = 1200,
    maxConcurrent = 8,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout
  } = {}) {
    if (typeof workerFactory !== "function" && typeof WorkerCtor !== "function") {
      this.#WorkerCtor = null;
    } else {
      this.#WorkerCtor = WorkerCtor;
    }
    if (workerFactory !== null && typeof workerFactory !== "function") {
      throw new TypeError("Graph handler worker factory must be callable");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30000 ||
        !Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 32 ||
        typeof setTimeoutFn !== "function" || typeof clearTimeoutFn !== "function") {
      throw new TypeError("Invalid graph handler worker limits");
    }
    this.#workerFactory = workerFactory;
    this.#timeoutMs = timeoutMs;
    this.#maxConcurrent = maxConcurrent;
    this.#setTimeout = setTimeoutFn;
    this.#clearTimeout = clearTimeoutFn;
  }

  get status() {
    return Object.freeze({
      active: this.#active,
      maxConcurrent: this.#maxConcurrent,
      totalRuns: this.#totalRuns,
      failures: this.#failures,
      timeoutMs: this.#timeoutMs
    });
  }

  async execute(handler, payload, context = {}) {
    if (this.#active >= this.#maxConcurrent) {
      fail("EBUSY", "Graph handler Worker concurrency limit reached");
    }
    const expression = handlerExpression(handler);
    const workerSource = createWorkerSource(expression);
    const safePayload = structuredClone(payload);
    const safeMetadata = safeContext(context);
    this.#active += 1;
    this.#totalRuns += 1;

    let worker = null;
    let objectUrl = null;
    let settled = false;
    let timer = null;

    try {
      if (this.#workerFactory) {
        worker = this.#workerFactory(workerSource);
      } else {
        if (typeof Blob !== "function" || typeof URL !== "function" || typeof URL.createObjectURL !== "function" ||
            typeof URL.revokeObjectURL !== "function" || typeof this.#WorkerCtor !== "function") {
          fail("ENOSYS", "Dedicated Worker execution is unavailable; inline execution is disabled");
        }
        objectUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
        worker = new this.#WorkerCtor(objectUrl, { type: "module", name: "Baklava Graph Handler" });
      }
      if (!worker || typeof worker.postMessage !== "function" ||
          typeof worker.terminate !== "function") {
        fail("EWORKER", "Graph handler Worker factory returned an invalid Worker");
      }

      return await new Promise((resolve, reject) => {
        const finish = (callback, value, failed = false) => {
          if (settled) return;
          settled = true;
          if (timer !== null) this.#clearTimeout(timer);
          if (failed) this.#failures += 1;
          try { worker.terminate(); } catch {}
          if (objectUrl) {
            try { URL.revokeObjectURL(objectUrl); } catch {}
            objectUrl = null;
          }
          callback(value);
        };
        const onMessage = message => {
          if (!message || typeof message !== "object") {
            finish(reject, new KernelError("EPROTO", "Graph handler Worker returned an invalid response"), true);
          } else if (message.ok === true) {
            finish(resolve, message.result);
          } else {
            const error = new KernelError(
              typeof message.error?.code === "string" ? message.error.code : "ESCRIPT",
              message.error?.message || "Graph handler execution failed"
            );
            error.name = message.error?.name || "Error";
            finish(reject, error, true);
          }
        };
        const onError = event => finish(reject, new KernelError(
          "EWORKER", event?.message || event?.error?.message || "Graph handler Worker crashed"
        ), true);
        timer = this.#setTimeout(() => finish(
          reject,
          new KernelError("ETIMEDOUT", "Graph handler exceeded its 1200 ms execution watchdog"),
          true
        ), this.#timeoutMs);

        if (typeof worker.addEventListener === "function") {
          worker.addEventListener("message", event => onMessage(event.data), { once: true });
          worker.addEventListener("error", onError, { once: true });
          worker.addEventListener("messageerror", () => finish(
            reject, new KernelError("EWORKER", "Graph handler Worker message could not be cloned"), true
          ), { once: true });
        } else if (typeof worker.on === "function") {
          worker.on("message", onMessage);
          worker.on("error", onError);
          worker.on("exit", code => {
            if (!settled) onError({ message: "Graph handler Worker exited before returning a result (code " + code + ")" });
          });
        } else {
          finish(reject, new KernelError("EWORKER", "Graph handler Worker has no event interface"), true);
          return;
        }

        try { worker.postMessage({ payload: safePayload, context: safeMetadata }); }
        catch (error) {
          finish(reject, new KernelError("ECLONE", error?.message || "Graph handler input cannot be cloned"), true);
        }
      });
    } catch (error) {
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch {}
      }
      throw error;
    } finally {
      if (timer !== null) this.#clearTimeout(timer);
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch {}
      }
      try { worker?.terminate(); } catch {}
      this.#active = Math.max(0, this.#active - 1);
    }
  }
}
