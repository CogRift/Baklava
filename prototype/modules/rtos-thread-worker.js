import { encodeRtosEnvelope, decodeRtosEnvelope } from "./rtos-wire-format.js?v=0.9.11";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let post;
let attachListener;
if (typeof self !== "undefined") {
  post = (message, transfer = []) => self.postMessage(message, transfer);
  attachListener = handler => self.addEventListener("message", event => handler(event.data));
} else {
  const { parentPort } = await import("node:worker_threads");
  post = (message, transfer = []) => parentPort.postMessage(message, transfer);
  attachListener = handler => parentPort.on("message", handler);
}

let moduleInstance = null;
let routeMetadata = null;
let stagedModuleInstance = null;
let stagedRouteMetadata = null;
let generationPreparationToken = 0;
let closed = false;
const pending = new Map();

function sendError(id, error) {
  post({
    type: "RESULT",
    callId: id,
    ok: false,
    error: {
      code: typeof error?.code === "string" ? error.code : "EWORKER",
      message: String(error?.message || error || "Router Worker failed").slice(0, 2000)
    }
  });
}

async function createRouterModule(message) {
  const bytes = message.wasm instanceof Uint8Array
    ? message.wasm
    : new Uint8Array(message.wasm);
  const module = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(module);
  const custom = WebAssembly.Module.customSections(module, "baklava.route");
  if (imports.length !== 1 || imports[0].module !== "kernel" ||
      imports[0].name !== "ipc" || imports[0].kind !== "function" || custom.length !== 1) {
    throw Object.assign(new Error("WASM RTOS ABI is not allowlisted"), { code: "EABI" });
  }

  const metadata = JSON.parse(decoder.decode(custom[0]));
  if (metadata.routePath !== message.routePath ||
      metadata.generation !== message.generation ||
      metadata.capability !== message.capability) {
    throw Object.assign(new Error("WASM route metadata does not match the boot envelope"), { code: "EINTEGRITY" });
  }

  let instance;
  const importsObject = {
    kernel: {
      ipc(pointer, length) {
        if (!instance) throw new Error("WASM instance is not initialized");
        if (!Number.isInteger(pointer) || !Number.isInteger(length) ||
            pointer < 0 || length < 1 || length > metadata.maxPayloadBytes ||
            pointer + length > instance.exports.memory.buffer.byteLength) {
          throw Object.assign(new Error("WASM IPC memory range is invalid"), { code: "EINVAL" });
        }
        const envelope = decodeRtosEnvelope(decoder.decode(
          new Uint8Array(instance.exports.memory.buffer, pointer, length)
        ));
        if (envelope.routePath !== metadata.routePath ||
            envelope.generation !== metadata.generation ||
            envelope.capability !== metadata.capability ||
            !Number.isSafeInteger(envelope.callId)) {
          throw Object.assign(new Error("WASM IPC envelope does not match route metadata"), { code: "EACCES" });
        }
        post({ type: "KERNEL_IPC", ...envelope });
        return 0;
      }
    }
  };
  instance = await WebAssembly.instantiate(module, importsObject);
  return { instance, metadata };
}

async function boot(message) {
  try {
    const prepared = await createRouterModule(message);
    moduleInstance = prepared.instance;
    routeMetadata = prepared.metadata;
    post({
      type: "READY",
      routePath: routeMetadata.routePath,
      generation: routeMetadata.generation,
      abi: 1
    });
  } catch (error) {
    post({
      type: "BOOT_FAILED",
      error: {
        code: error?.code || "EWORKER",
        message: String(error?.message || error).slice(0, 2000)
      }
    });
  }
}

async function prepareGeneration(message) {
  const token = ++generationPreparationToken;
  try {
    if (!moduleInstance || !routeMetadata || closed) {
      throw Object.assign(new Error("Router thread is not ready for generation staging"), { code: "ESTALE" });
    }
    if (stagedModuleInstance || stagedRouteMetadata) {
      throw Object.assign(new Error("A Router generation is already staged"), { code: "EBUSY" });
    }
    const prepared = await createRouterModule(message);
    if (token !== generationPreparationToken || closed) return;
    if (prepared.metadata.routePath !== routeMetadata.routePath ||
        prepared.metadata.capability !== routeMetadata.capability ||
        prepared.metadata.generation <= routeMetadata.generation) {
      throw Object.assign(new Error("Staged Router generation does not match the active thread"), { code: "ESTALE" });
    }
    stagedModuleInstance = prepared.instance;
    stagedRouteMetadata = prepared.metadata;
    post({
      type: "GENERATION_READY",
      routePath: stagedRouteMetadata.routePath,
      generation: stagedRouteMetadata.generation,
      abi: 1
    });
  } catch (error) {
    if (token !== generationPreparationToken || closed) return;
    post({
      type: "GENERATION_FAILED",
      routePath: routeMetadata?.routePath || message.routePath,
      generation: message.generation,
      error: {
        code: error?.code || "EWORKER",
        message: String(error?.message || error).slice(0, 2000)
      }
    });
  }
}

async function dispatch(message) {
  const callId = message.callId;
  try {
    if (!moduleInstance || closed) throw Object.assign(new Error("Router thread is not ready"), { code: "ESTALE" });
    if (!Number.isSafeInteger(callId) || callId < 1 || pending.has(callId)) {
      throw Object.assign(new Error("Invalid or duplicate Router call id"), { code: "EINVAL" });
    }
    const envelope = {
      callId,
      routePath: routeMetadata.routePath,
      generation: routeMetadata.generation,
      capability: routeMetadata.capability,
      payload: message.payload
    };
    let encoded;
    try {
      encoded = encoder.encode(encodeRtosEnvelope(envelope, routeMetadata.maxPayloadBytes));
    } catch (error) {
      throw Object.assign(new Error(
        `Router worker request "${routeMetadata.routePath}": ${error?.message || "IPC encoding failed"}`
      ), { code: error?.code || "E2BIG" });
    }
    if (encoded.byteLength > routeMetadata.maxPayloadBytes ||
        DATA_OFFSET + encoded.byteLength > moduleInstance.exports.memory.buffer.byteLength) {
      throw Object.assign(new Error("Router thread payload exceeds its WASM memory budget"), { code: "E2BIG" });
    }
    new Uint8Array(moduleInstance.exports.memory.buffer, DATA_OFFSET, encoded.byteLength).set(encoded);

    const result = await new Promise((resolve, reject) => {
      pending.set(callId, { resolve, reject });
      try {
        moduleInstance.exports.run(DATA_OFFSET, encoded.byteLength);
      } catch (error) {
        pending.delete(callId);
        reject(error);
      }
    });
    post({ type: "RESULT", callId, ok: true, value: result });
  } catch (error) {
    sendError(callId, error);
  }
}

const DATA_OFFSET = 1024;

function receive(message) {
  if (!message || typeof message !== "object") return;
  if (message.type === "BOOT") {
    if (moduleInstance || routeMetadata) {
      post({ type: "BOOT_FAILED", error: { code: "EALREADY", message: "Router thread is already booted" } });
      return;
    }
    void boot(message);
  } else if (message.type === "PREPARE_GENERATION") {
    void prepareGeneration(message);
  } else if (message.type === "COMMIT_GENERATION") {
    if (!stagedModuleInstance || !stagedRouteMetadata ||
        stagedRouteMetadata.generation !== message.generation ||
        stagedRouteMetadata.routePath !== routeMetadata?.routePath) {
      post({
        type: "GENERATION_COMMIT_FAILED",
        generation: message.generation,
        error: { code: "ESTALE", message: "No matching Router generation is staged" }
      });
      return;
    }
    generationPreparationToken += 1;
    moduleInstance = stagedModuleInstance;
    routeMetadata = stagedRouteMetadata;
    stagedModuleInstance = null;
    stagedRouteMetadata = null;
    post({ type: "GENERATION_COMMITTED", routePath: routeMetadata.routePath, generation: routeMetadata.generation });
  } else if (message.type === "ROLLBACK_GENERATION") {
    generationPreparationToken += 1;
    if (stagedRouteMetadata?.generation === message.generation) {
      stagedModuleInstance = null;
      stagedRouteMetadata = null;
    }
  } else if (message.type === "DISPATCH") {
    void dispatch(message);
  } else if (message.type === "CANCEL") {
    const call = pending.get(message.callId);
    if (call) {
      pending.delete(message.callId);
      call.reject(Object.assign(new Error(message.error?.message || "Router call was cancelled"), {
        name: "AbortError",
        code: message.error?.code || "ECANCELED"
      }));
    }
  } else if (message.type === "IPC_RESULT") {
    const call = pending.get(message.callId);
    if (!call) return;
    pending.delete(message.callId);
    if (message.ok) call.resolve(message.value);
    else call.reject(Object.assign(new Error(message.error?.message || "Kernel IPC failed"), {
      code: message.error?.code || "EIO"
    }));
  } else if (message.type === "CLOSE") {
    closed = true;
    generationPreparationToken += 1;
    stagedModuleInstance = null;
    stagedRouteMetadata = null;
    for (const call of pending.values()) {
      call.reject(Object.assign(new Error("Router thread stopped"), { code: "ESTALE" }));
    }
    pending.clear();
    post({ type: "CLOSED", routePath: routeMetadata?.routePath });
  }
}

attachListener(receive);
