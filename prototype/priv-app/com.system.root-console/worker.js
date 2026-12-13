const MAX_RPC_PENDING = 128;

function cloneResult(value) {
  try {
    return structuredClone(value);
  } catch {
    return String(value);
  }
}

function createRemoteModule(namespace, methods, call) {
  return Object.freeze(Object.fromEntries(methods.map(method => [
    method,
    (...args) => call(namespace, method, args)
  ])));
}

function createRemoteCore(api, call) {
  const core = {
    version: "0.8.2",
    fs: createRemoteModule("fs", api.fs || [], call),
    layout: createRemoteModule("layout", api.layout || [], call),
    animation: createRemoteModule("animation", api.animation || [], call),
    vdom: createRemoteModule("vdom", api.vdom || [], call),
    cache: createRemoteModule("cache", api.cache || [], call),
    apps: createRemoteModule("apps", api.apps || [], call),
    router: createRemoteModule("router", api.router || [], call),
    policy: createRemoteModule("policy", api.policy || [], call),
    network: createRemoteModule("network", api.network || [], call),
    scopedStore: createRemoteModule("scopedStore", api.scopedStore || [], call),
    design: createRemoteModule("design", api.design || [], call),
    i18n: createRemoteModule("i18n", api.i18n || [], call),
    installer: createRemoteModule("installer", api.installer || [], call),
    kernel: Object.freeze({
      router: createRemoteModule("kernel.router", api["kernel.router"] || [], call),
      objects: createRemoteModule("kernel.objects", api["kernel.objects"] || [], call)
    })
  };
  return Object.freeze(core);
}

function makeError(payload) {
  const error = new Error(String(payload?.message || "Root Console Core RPC failed"));
  error.name = String(payload?.name || "Error").slice(0, 80);
  error.code = String(payload?.code || "EIO").slice(0, 64);
  return error;
}

export async function runRootConsoleWorker({ process, args }) {
  if (!process || typeof process.send !== "function" ||
      typeof process.on !== "function" || typeof args?.source !== "string" ||
      !args.session || args.session.__baklavaRootConsoleSession !== true ||
      !args.api || typeof args.api !== "object") {
    throw Object.assign(new Error("Root Console Worker received an invalid start descriptor"), {
      code: "EPROTO"
    });
  }

  let sequence = 0;
  let closed = false;
  const pending = new Map();

  const unsubscribe = process.on("message", event => {
    const packet = event?.detail?.value;
    if (!packet || typeof packet !== "object" ||
        packet.type !== "ROOT_CONSOLE_RPC_RESULT" ||
        !Number.isSafeInteger(packet.id)) return;
    const request = pending.get(packet.id);
    if (!request) return;
    pending.delete(packet.id);
    if (packet.ok) request.resolve(packet.value);
    else request.reject(makeError(packet.error));
  });

  const call = (namespace, method, values) => {
    if (closed) return Promise.reject(Object.assign(
      new Error("Root Console Worker is exiting"), { code: "ESTALE" }
    ));
    if (pending.size >= MAX_RPC_PENDING) return Promise.reject(Object.assign(
      new Error("Root Console RPC queue is full"), { code: "EAGAIN" }
    ));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (!process.send({
        type: "ROOT_CONSOLE_RPC",
        id,
        namespace,
        method,
        args: values
      })) {
        pending.delete(id);
        reject(Object.assign(new Error("Root Console RPC channel is closed"), {
          code: "EPIPE"
        }));
      }
    });
  };

  const remoteCore = createRemoteCore(args.api, call);
  try {
    // All child execution must remain in this Kernel-owned PID. Prevent a
    // Root command from creating unmanaged browser Workers outside the budget tree.
    for (const name of ["Worker", "SharedWorker", "importScripts"]) {
      try {
        Object.defineProperty(globalThis, name, {
          configurable: false,
          enumerable: false,
          writable: false,
          value: undefined
        });
      } catch {
        try { globalThis[name] = undefined; } catch {}
      }
    }
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const execute = new AsyncFunction("core", "session", '"use strict";\n' + args.source);
    const value = await execute(remoteCore, Object.freeze({ ...args.session }));
    closed = true;
    try { unsubscribe?.(); } catch {}
    for (const request of pending.values()) {
      request.reject(Object.assign(new Error("Root Console command completed"), {
        code: "ESTALE"
      }));
    }
    pending.clear();
    process.send({ type: "ROOT_CONSOLE_RESULT", ok: true, value: cloneResult(value) });
  } catch (error) {
    closed = true;
    try { unsubscribe?.(); } catch {}
    for (const request of pending.values()) {
      request.reject(Object.assign(new Error("Root Console command failed"), {
        code: "ESTALE"
      }));
    }
    pending.clear();
    process.send({
      type: "ROOT_CONSOLE_RESULT",
      ok: false,
      error: {
        name: String(error?.name || "Error").slice(0, 80),
        code: String(error?.code || error?.name || "ERROR").slice(0, 64),
        message: String(error?.message || error).slice(0, 2000),
        stack: String(error?.stack || "").slice(0, 8000)
      }
    });
  }
}
