import { applyApplicationWorkerCapabilityLockdown } from "./application-capability-lockdown.js";
import { createWorkerCompositorRpc } from "./worker-compositor-rpc.js";

let active = true;
let controlPort = null;
let controlPostMessage = null;
let processId = null;
let appId = null;
let args = null;
let exitCode = 0;
let rpcSequence = 0;
let executionSequence = 0;
let executionDepth = 0;
let activeExecutionId = 0;
const rpcPending = new Map();
const listeners = new Map();


function send(message) {
  if (!controlPostMessage) return false;
  try {
    controlPostMessage(message);
    return true;
  } catch {
    return false;
  }
}

function measureSync(callback, thisArg, values) {
  const outermost = executionDepth === 0;
  const executionId = outermost ? ++executionSequence : activeExecutionId;
  const started = outermost ? performance.now() : 0;
  if (outermost) {
    activeExecutionId = executionId;
    send({ type: "EXECUTION_START", executionId });
  }
  executionDepth += 1;
  try {
    return callback.apply(thisArg, values);
  } finally {
    executionDepth = Math.max(0, executionDepth - 1);
    if (outermost) {
      send({
        type: "EXECUTION_END",
        executionId,
        durationMs: Math.max(0, performance.now() - started)
      });
      activeExecutionId = 0;
    }
  }
}

function rpc(operation, values = []) {
  if (!active) return Promise.reject(Object.assign(new Error("Process is exiting"), { code: "ESTALE" }));
  const id = ++rpcSequence;
  return new Promise((resolve, reject) => {
    rpcPending.set(id, { resolve, reject });
    if (!send({ type: "RPC", id, operation, args: values })) {
      rpcPending.delete(id);
      reject(Object.assign(new Error("Kernel control channel is closed"), { code: "EPIPE" }));
    }
  });
}

function subscribe(signal, handler) {
  if (typeof signal !== "string" || typeof handler !== "function") {
    throw new TypeError("process.on(signal, handler) requires a signal and function");
  }
  const set = listeners.get(signal) || new Set();
  set.add(handler);
  listeners.set(signal, set);
  return () => set.delete(handler);
}

function deliverCompositorEvent(event) {
  if (!active) return;
  for (const handler of [...(listeners.get("compositor:event") || [])]) {
    try {
      const result = measureSync(handler, undefined, [event]);
      if (result && typeof result.then === "function") {
        result.catch(error => {
          send({ type: "FAULT", processId, error: {
            code: String(error?.code || "ECOMPOSITOR").slice(0, 64),
            message: String(error?.message || error).slice(0, 500)
          }});
          process.exit(1);
        });
      }
    } catch (error) {
      send({ type: "FAULT", processId, error: {
        code: String(error?.code || "ECOMPOSITOR").slice(0, 64),
        message: String(error?.message || error).slice(0, 500)
      }});
      process.exit(1);
      return;
    }
  }
}

const compositorRpc = createWorkerCompositorRpc({
  send: message => send({
    type: "MESSAGE",
    processId,
    value: message.value
  }),
  isActive: () => active,
  onEvent: deliverCompositorEvent
});

const heap = Object.freeze({
  allocate: (byteLength, options) => rpc("heap.allocate", [byteLength, options || {}]),
  write: (heapId, offset, bytes) => rpc("heap.write", [heapId, offset, bytes]),
  read: (heapId, offset = 0, byteLength = null) => rpc("heap.read", [heapId, offset, byteLength]),
  store: (value, options) => rpc("heap.storeObject", [value, options || {}]),
  load: heapId => rpc("heap.loadObject", [heapId]),
  release: heapId => rpc("heap.release", [heapId])
});

const process = Object.freeze({
  get pid() { return processId; },
  get appId() { return appId; },
  get args() { return args; },
  heap,
  on: subscribe,
  ui: Object.freeze({
    commit: compositorRpc.commit,
    onEvent: handler => subscribe("compositor:event", handler),
    get revision() { return compositorRpc.revision; }
  }),
  measure(callback) {
    if (typeof callback !== "function") throw new TypeError("process.measure expects a function");
    return function measuredProcessCallback(...values) {
      return measureSync(callback, this, values);
    };
  },
  spawn: descriptor => rpc("process.spawn", [descriptor]),
  startIndependent: descriptor => rpc("process.startIndependent", [descriptor]),
  signal: (pid, signal = "SIGTERM") => rpc("process.signal", [pid, signal]),
  kill: (pid, signal = "SIGTERM") => rpc("process.signal", [pid, signal]),
  send(value) {
    if (!active) return false;
    send({ type: "MESSAGE", processId, value });
    return true;
  },
  exit(code = 0) {
    if (!active) return;
    exitCode = Number.isInteger(code) ? code : 1;
    active = false;
    for (const pending of rpcPending.values()) {
      pending.reject(Object.assign(new Error("Process exited"), { code: "ESTALE" }));
    }
    rpcPending.clear();
    compositorRpc.close(Object.assign(
      new Error("Process exited before Compositor acknowledgement"), { code: "ESTALE" }
    ));
    send({ type: "EXIT", processId, code: exitCode });
    self.close();
  }
});

async function deliverSignal(signal, detail) {
  if (!active || signal === "SIGKILL") return;
  if (signal === "SIGCHLD" && !listeners.has(signal)) return;
  const handlers = [...(listeners.get(signal) || [])];
  if (!handlers.length) {
    const defaults = {
      SIGTERM: 143, SIGINT: 130, SIGHUP: 129, SIGUSR1: 138, SIGUSR2: 140
    };
    if (Object.hasOwn(defaults, signal)) process.exit(defaults[signal]);
    return;
  }
  for (const handler of handlers) {
    try { await measureSync(handler, undefined, [{ signal, detail }]); }
    catch (error) {
      send({ type: "FAULT", processId, error: {
        code: error?.code || "ESIGNAL",
        message: String(error?.message || error).slice(0, 500)
      }});
      process.exit(1);
      return;
    }
  }
}

function installWorkerCloseLifecycle() {
  const nativeClose = self.close.bind(self);
  const closeFromApplication = () => {
    if (active) {
      active = false;
      exitCode = 0;
      const reason = Object.assign(new Error("Worker closed itself"), { code: "ESTALE" });
      for (const pending of rpcPending.values()) pending.reject(reason);
      rpcPending.clear();
      compositorRpc.close(reason);
      send({ type: "EXIT", processId, code: exitCode, reason: "worker_close" });
    }
    nativeClose();
  };
  try {
    Object.defineProperty(self, "close", {
      configurable: false,
      enumerable: false,
      writable: false,
      value: closeFromApplication
    });
  } catch {
    try { self.close = closeFromApplication; } catch {}
  }
  if (self.close !== closeFromApplication) {
    throw Object.assign(new Error("Kernel must own the Worker close lifecycle"), { code: "EACCES" });
  }
}

function handleControlMessage(event) {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  if (message.type === "SIGNAL") void deliverSignal(message.signal, message.detail);
  if (message.type === "STOP") process.exit(message.code ?? 0);
  if (message.type === "RPC_RESULT") {
    const pending = rpcPending.get(message.id);
    if (!pending) return;
    rpcPending.delete(message.id);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(Object.assign(new Error(message.error?.message || "Process RPC failed"), {
      code: message.error?.code || "EIO"
    }));
  }
  if (message.type === "CHILD_MESSAGE") {
    const value = message.value;
    if (compositorRpc.handleControlMessage(message)) return;
    void deliverSignal("message", { processId: message.processId, value });
  }
}

self.addEventListener("message", async function boot(event) {
  const message = event.data;
  if (message?.type !== "START" || processId) return;
  self.removeEventListener("message", boot);
  processId = message.processId;
  appId = message.appId;
  args = message.args;
  controlPort = message.controlPort || null;
  try {
    if (!controlPort || typeof controlPort.postMessage !== "function" ||
        typeof controlPort.addEventListener !== "function") {
      throw Object.assign(new Error("Kernel private process channel is required"), { code: "ENOTCONN" });
    }
    controlPostMessage = controlPort.postMessage.bind(controlPort);
    const addControlListener = controlPort.addEventListener.bind(controlPort);
    addControlListener("message", handleControlMessage);
    controlPort.start?.();
    installWorkerCloseLifecycle();
    applyApplicationWorkerCapabilityLockdown(globalThis);
    const module = await import(message.entryUrl);
    const run = typeof module.default === "function" ? module.default : module.run;
    if (typeof run !== "function") {
      throw Object.assign(new Error("Worker entry must export default or run()"), { code: "ENOEXEC" });
    }
    send({ type: "READY", processId });
    const result = measureSync(run, undefined, [{ process, args, appId, pid: processId }]);
    if (result && typeof result.then === "function") await result;
    if (active) process.exit(0);
  } catch (error) {
    send({ type: "FAULT", processId, error: {
      code: String(error?.code || "EWORKER").slice(0, 64),
      message: String(error?.message || error).slice(0, 500)
    }});
    if (active) process.exit(1);
  }
}, { once: true });

function installExecutionAccounting() {
  const prototype = globalThis.EventTarget?.prototype;
  if (prototype && !prototype.__baklavaProcessAccounting) {
    const nativeAdd = prototype.addEventListener;
    const nativeRemove = prototype.removeEventListener;
    const registrations = new WeakMap();
    Object.defineProperty(prototype, "__baklavaProcessAccounting", { value: true });
    prototype.addEventListener = function(type, listener, options) {
      if (!listener || (typeof listener !== "function" && typeof listener.handleEvent !== "function")) {
        return nativeAdd.call(this, type, listener, options);
      }
      let targetListeners = registrations.get(this);
      if (!targetListeners) {
        targetListeners = new WeakMap();
        registrations.set(this, targetListeners);
      }
      let wrapped = targetListeners.get(listener);
      if (!wrapped) {
        wrapped = function(...values) {
          if (typeof listener === "function") return measureSync(listener, this, values);
          return measureSync(listener.handleEvent, listener, values);
        };
        targetListeners.set(listener, wrapped);
      }
      return nativeAdd.call(this, type, wrapped, options);
    };
    prototype.removeEventListener = function(type, listener, options) {
      return nativeRemove.call(this, type, registrations.get(this)?.get(listener) || listener, options);
    };
  }

  for (const timerName of ["setTimeout", "setInterval"]) {
    const nativeTimer = globalThis[timerName];
    if (typeof nativeTimer !== "function" || nativeTimer.__baklavaProcessAccounting) continue;
    const wrappedTimer = function(callback, ...values) {
      if (typeof callback !== "function") return nativeTimer.call(this, callback, ...values);
      return nativeTimer.call(this, function(...callbackArgs) {
        return measureSync(callback, this, callbackArgs);
      }, ...values);
    };
    Object.defineProperty(wrappedTimer, "__baklavaProcessAccounting", { value: true });
    globalThis[timerName] = wrappedTimer;
  }
}

installExecutionAccounting();
