function localProcess(kind, options, frame) {
  if (kind === "identity") return frame;
  if (kind !== "gain") throw new Error("Unsupported handler type: " + kind);
  const gain = Number(options?.gain ?? 1);
  if (!Number.isFinite(gain) || gain < 0 || gain > 2) throw new Error("Invalid gain");
  if (!(frame?.samples instanceof Float32Array)) throw new Error("Expected Float32Array samples");
  const samples = new Float32Array(frame.samples.length);
  for (let i = 0; i < samples.length; i++) samples[i] = frame.samples[i] * gain;
  return { ...frame, samples };
}

export class HandlerWorkerClient {
  #worker = null;
  #pending = new Map();
  #nextId = 1;
  #kind;
  #options;
  #localHandler;

  constructor(descriptor, { WorkerCtor = globalThis.Worker, workerFactory } = {}) {
    if (!descriptor || !["gain", "identity"].includes(descriptor.type)) {
      throw new TypeError("Unsupported handler descriptor");
    }
    this.#kind = descriptor.type;
    this.#options = Object.freeze({ ...(descriptor.options || {}) });
    this.stateless = descriptor.stateless === true;
    if (workerFactory) this.#worker = workerFactory();
    else if (typeof WorkerCtor === "function") {
      this.#worker = new WorkerCtor(new URL("./handler-worker.js", import.meta.url), { type: "module" });
    }
    if (this.#worker) {
      this.#worker.onmessage = event => {
        const pending = this.#pending.get(event.data?.id);
        if (!pending) return;
        this.#pending.delete(event.data.id);
        if (event.data.ok) pending.resolve(event.data.result);
        else pending.reject(new Error(event.data.error || "Handler worker failed"));
      };
      this.#worker.onerror = event => {
        for (const pending of this.#pending.values()) pending.reject(new Error(event.message || "Handler worker crashed"));
        this.#pending.clear();
      };
    } else {
      this.#localHandler = frame => localProcess(this.#kind, this.#options, frame);
    }
  }

  process(frame) {
    if (this.#localHandler) return Promise.resolve().then(() => this.#localHandler(frame));
    const id = this.#nextId++;
    const safeFrame = frame?.samples instanceof Float32Array
      ? { ...frame, samples: new Float32Array(frame.samples) }
      : structuredClone(frame);
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      const transfer = safeFrame?.samples instanceof Float32Array ? [safeFrame.samples.buffer] : [];
      this.#worker.postMessage({ id, kind: this.#kind, options: this.#options, frame: safeFrame }, transfer);
    });
  }

  terminate(reason = "Handler worker terminated") {
    this.#worker?.terminate();
    this.#worker = null;
    for (const pending of this.#pending.values()) pending.reject(new Error(reason));
    this.#pending.clear();
  }
}
