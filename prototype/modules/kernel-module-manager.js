import { KernelError } from "./contracts.js";
import { MemoryDurableStateStore } from "./durable-state-store.js";
import { verifyPackageDigest } from "./package-integrity.js";

const ID = /^[a-z][a-z0-9._-]{1,95}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
const METHOD = /^[a-z][a-zA-Z0-9]{0,63}$/;
const LIFECYCLE = Object.freeze([
  "discovered", "verifying", "staging", "starting", "ready",
  "degraded", "failed", "restarting", "stopped"
]);
const MAX_DESCRIPTOR_BYTES = 64 * 1024;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_DEPTH = 32;
const MAX_ENTRIES = 20000;

function freezeDescriptor(value) {
  return Object.freeze({
    ...value,
    dependencies: Object.freeze(value.dependencies.map(item => Object.freeze({ ...item }))),
    exports: Object.freeze(value.exports.map(item => Object.freeze({ ...item }))),
    capabilities: Object.freeze([...value.capabilities]),
    resources: Object.freeze({ ...value.resources })
  });
}

function parseVersion(value) {
  const match = VERSION.exec(value || "");
  if (!match) throw new KernelError("EINVAL", "Invalid Kernel Module semver version");
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || ""
  };
}

function compareVersion(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease.localeCompare(right.prerelease);
}

function versionMatches(version, range = "*") {
  if (range === "*" || range === "") return true;
  if (range.startsWith("^")) {
    const base = parseVersion(range.slice(1));
    const actual = parseVersion(version);
    return actual.major === base.major && compareVersion(version, range.slice(1)) >= 0;
  }
  if (range.startsWith("~")) {
    const base = parseVersion(range.slice(1));
    const actual = parseVersion(version);
    return actual.major === base.major && actual.minor === base.minor &&
      compareVersion(version, range.slice(1)) >= 0;
  }
  return compareVersion(version, range) === 0;
}

function safeClone(value, state = { seen: new WeakSet(), entries: 0 }, depth = 0) {
  if (++state.entries > MAX_ENTRIES || depth > MAX_DEPTH) {
    throw new KernelError("E2BIG", "Module Bus payload exceeds structural limits");
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new KernelError("EINVAL", "Module Bus numbers must be finite");
    return value;
  }
  if (value === undefined) return undefined;
  if (ArrayBuffer.isView(value)) {
    if (value.byteLength > MAX_PAYLOAD_BYTES) throw new KernelError("E2BIG", "Module Bus typed array is too large");
    return value.slice();
  }
  if (value instanceof ArrayBuffer) {
    if (value.byteLength > MAX_PAYLOAD_BYTES) throw new KernelError("E2BIG", "Module Bus buffer is too large");
    return value.slice(0);
  }
  if (!value || typeof value !== "object") {
    throw new KernelError("EINVAL", "Module Bus payload is not structured data");
  }
  if (state.seen.has(value)) throw new KernelError("EINVAL", "Module Bus payload cannot contain cycles");
  state.seen.add(value);
  let result;
  if (Array.isArray(value)) {
    result = value.map(item => safeClone(item, state, depth + 1));
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new KernelError("EINVAL", "Module Bus accepts only plain objects");
    }
    result = {};
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) {
        throw new KernelError("EINVAL", "Module Bus payload contains an unsafe property name");
      }
      Object.defineProperty(result, key, {
        value: safeClone(item, state, depth + 1),
        enumerable: true, configurable: true, writable: true
      });
    }
  }
  state.seen.delete(value);
  return result;
}

function estimateBytes(value) {
  try {
    const json = JSON.stringify(value);
    return json ? new TextEncoder().encode(json).byteLength : 0;
  } catch {
    return MAX_PAYLOAD_BYTES + 1;
  }
}

export function validateKernelModuleDescriptor(input, kernelAbi = "1.0") {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new KernelError("EINVAL", "Kernel Module descriptor is required");
  }
  const bytes = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  if (bytes > MAX_DESCRIPTOR_BYTES) throw new KernelError("E2BIG", "Kernel Module descriptor exceeds 64 KiB");
  if (typeof input.id !== "string" || !ID.test(input.id)) {
    throw new KernelError("EINVAL", "Invalid Kernel Module id");
  }
  parseVersion(input.version);
  if (input.abiVersion !== kernelAbi) {
    throw new KernelError("EABI", "Kernel Module ABI does not match the running Nucleus");
  }
  if (!["supervised-js", "wasm-worker"].includes(input.runtime)) {
    throw new KernelError("EINVAL", "Unsupported Kernel Module runtime");
  }
  if (!Array.isArray(input.dependencies) || input.dependencies.length > 64 ||
      !Array.isArray(input.exports) || input.exports.length > 128 ||
      !Array.isArray(input.capabilities) || input.capabilities.length > 64) {
    throw new KernelError("EINVAL", "Kernel Module descriptor arrays are invalid");
  }
  const dependencyIds = new Set();
  const dependencies = input.dependencies.map(dep => {
    if (!dep || typeof dep.id !== "string" || !ID.test(dep.id) ||
        typeof (dep.version || "*") !== "string") {
      throw new KernelError("EINVAL", "Invalid Kernel Module dependency");
    }
    if (dependencyIds.has(dep.id) || dep.id === input.id) {
      throw new KernelError("ELOOP", "Duplicate or self-referencing Kernel Module dependency");
    }
    dependencyIds.add(dep.id);
    return { id: dep.id, version: dep.version || "*" };
  });
  const exportNames = new Set();
  const exports = input.exports.map(item => {
    if (!item || typeof item.name !== "string" || !METHOD.test(item.name) ||
        !item.capability || typeof item.capability !== "string" ||
        !Array.isArray(item.methods) || item.methods.length > 64) {
      throw new KernelError("EINVAL", "Invalid Kernel Module export contract");
    }
    if (exportNames.has(item.name)) throw new KernelError("EEXIST", "Duplicate Kernel Module export");
    exportNames.add(item.name);
    const methods = [...new Set(item.methods)];
    if (methods.some(method => typeof method !== "string" || !METHOD.test(method))) {
      throw new KernelError("EINVAL", "Invalid Kernel Module exported method");
    }
    return {
      name: item.name,
      capability: item.capability,
      methods,
      maxPayloadBytes: Math.min(256 * 1024, Math.max(1, Number(item.maxPayloadBytes) || MAX_PAYLOAD_BYTES))
    };
  });
  const capabilities = [...new Set(input.capabilities)];
  if (capabilities.some(cap => typeof cap !== "string" || !ID.test(cap))) {
    throw new KernelError("EINVAL", "Invalid Kernel Module capability");
  }
  const resources = input.resources || {};
  const memoryBytes = Number(resources.memoryBytes ?? 8 * 1024 * 1024);
  const maxCallsPerSecond = Number(resources.maxCallsPerSecond ?? 120);
  const timeoutMs = Number(resources.timeoutMs ?? 5000);
  if (!Number.isSafeInteger(memoryBytes) || memoryBytes < 64 * 1024 || memoryBytes > 64 * 1024 * 1024 ||
      !Number.isInteger(maxCallsPerSecond) || maxCallsPerSecond < 1 || maxCallsPerSecond > 10000 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 120000) {
    throw new KernelError("EINVAL", "Kernel Module resource limits are invalid");
  }
  return freezeDescriptor({
    id: input.id,
    version: input.version,
    abiVersion: input.abiVersion,
    runtime: input.runtime,
    entry: typeof input.entry === "string" ? input.entry : "module",
    critical: input.critical === true,
    stateVersion: Number.isSafeInteger(input.stateVersion) && input.stateVersion >= 1 ? input.stateVersion : 1,
    dependencies,
    exports,
    capabilities,
    resources: { memoryBytes, maxCallsPerSecond, timeoutMs }
  });
}

export class KernelModuleManager {
  #abiVersion;
  #verifySignature;
  #verifyPackageDigest;
  #authorize;
  #instantiate;
  #setTimeout;
  #clearTimeout;
  #modules = new Map();
  #staged = new Map();
  #retired = new Map();
  #recoveryFailures = [];
  #storage;
  #storagePrefix;
  #generation = 0;
  #now;

  constructor({
    abiVersion = "1.0",
    verifySignature,
    verifyPackageDigestFn = verifyPackageDigest,
    authorize,
    instantiate,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout,
    now = () => Date.now(),
    storage = new MemoryDurableStateStore(),
    storagePrefix = "kernel.modules/"
  } = {}) {
    if (typeof verifySignature !== "function" ||
        typeof authorize !== "function" ||
        typeof instantiate !== "function") {
      throw new TypeError("Kernel Module Manager requires signature, authorization and loader providers");
    }
    this.#abiVersion = abiVersion;
    this.#verifySignature = verifySignature;
    this.#verifyPackageDigest = verifyPackageDigestFn;
    this.#authorize = authorize;
    this.#instantiate = instantiate;
    this.#setTimeout = setTimeoutFn === globalThis.setTimeout ? setTimeoutFn.bind(globalThis) : setTimeoutFn;
    this.#clearTimeout = clearTimeoutFn === globalThis.clearTimeout ? clearTimeoutFn.bind(globalThis) : clearTimeoutFn;
    this.#now = now;
    if (!storage || typeof storage.get !== "function" ||
        typeof storage.list !== "function" || typeof storage.commit !== "function") {
      throw new TypeError("Kernel Module Manager requires a transactional durable state store");
    }
    if (typeof storagePrefix !== "string" || !/^[a-z0-9._/-]{1,80}$/i.test(storagePrefix)) {
      throw new TypeError("Invalid Kernel Module registry prefix");
    }
    this.#storage = storage;
    this.#storagePrefix = storagePrefix.endsWith("/") ? storagePrefix : storagePrefix + "/";
  }

  get generation() { return this.#generation; }
  get recoveryFailures() { return Object.freeze([...this.#recoveryFailures]); }

  list({ includeRetired = false } = {}) {
    const active = [...this.#modules.values()].map(record => this.#snapshot(record));
    if (!includeRetired) return Object.freeze(active);
    return Object.freeze([
      ...active,
      ...[...this.#retired.values()].map(record => this.#snapshot(record))
    ]);
  }

  status(id) {
    const record = this.#modules.get(id);
    return record ? this.#snapshot(record) : null;
  }

  async install(actor, packageRecord) {
    await this.#authorize(actor, "system-api.kernel.modules.install");
    const descriptor = validateKernelModuleDescriptor(packageRecord?.descriptor, this.#abiVersion);
    if (this.#staged.has(descriptor.id)) throw new KernelError("EBUSY", "Kernel Module is already being staged");
    const previous = this.#modules.get(descriptor.id) || null;
    for (const dependent of this.#modules.values()) {
      if (dependent.descriptor.id === descriptor.id) continue;
      const requirement = dependent.descriptor.dependencies.find(item => item.id === descriptor.id);
      if (requirement && !versionMatches(descriptor.version, requirement.version)) {
        throw new KernelError("EBUSY", "Kernel Module update violates an active dependent version range: " + dependent.descriptor.id);
      }
    }
    this.#assertDependencies(descriptor, previous);
    const packageDigest = String(packageRecord?.sha256 || "");
    if (!/^[a-f0-9]{64}$/i.test(packageDigest)) {
      throw new KernelError("E_INTEGRITY", "Kernel Module package SHA-256 is missing");
    }
    const digestValid = await this.#withTimeout(
      this.#verifyPackageDigest(packageRecord, packageDigest),
      descriptor.resources.timeoutMs,
      "Kernel Module package digest watchdog expired"
    );
    if (digestValid !== true) throw new KernelError("E_INTEGRITY", "Kernel Module package content digest does not match");

    let resolveDrain;
    const drainPromise = new Promise(resolve => { resolveDrain = resolve; });
    const record = {
      descriptor,
      packageDigest: packageDigest.toLowerCase(),
      state: "verifying",
      generation: this.#generation + 1,
      implementation: null,
      inFlight: 0,
      calls: 0,
      windowStart: this.#now(),
      lastError: null,
      rollback: previous,
      rollbackPackageRecord: previous?.packageRecord || null,
      packageRecord,
      disposer: null,
      drainPromise,
      drainResolve: resolveDrain,
      retireRequested: false,
      retirePromise: null,
      retiredAt: null
    };
    this.#staged.set(descriptor.id, record);

    try {
      const signatureValid = await this.#withTimeout(
        this.#verifySignature(packageRecord, descriptor),
        descriptor.resources.timeoutMs,
        "Kernel Module signature verifier watchdog expired"
      );
      if (signatureValid !== true) throw new KernelError("E_INTEGRITY", "Kernel Module publisher signature is invalid or untrusted");
      record.state = "staging";
      const dependencies = this.#resolveDependencies(descriptor);
      const bus = this.#createModuleBus(record);
      const loading = Promise.resolve().then(() => this.#instantiate({
        descriptor,
        packageRecord,
        dependencies: Object.freeze(dependencies),
        bus
      }));
      let implementation;
      try {
        implementation = await this.#withTimeout(
          loading,
          descriptor.resources.timeoutMs,
          "Kernel Module loader watchdog expired"
        );
      } catch (error) {
        loading.then(async late => { try { await late?.stop?.(); } catch {} }).catch(() => {});
        throw error;
      }
      if (!implementation || typeof implementation !== "object") {
        throw new KernelError("EINVAL", "Kernel Module loader returned an invalid implementation");
      }
      record.implementation = implementation;
      record.state = "starting";
      if (typeof implementation.start === "function") {
        await this.#withTimeout(
          implementation.start(Object.freeze({ dependencies: Object.freeze(dependencies), bus })),
          descriptor.resources.timeoutMs,
          "Kernel Module start watchdog expired"
        );
      }
      if (typeof implementation.healthCheck === "function") {
        const healthy = await this.#withTimeout(
          implementation.healthCheck(),
          descriptor.resources.timeoutMs,
          "Kernel Module health watchdog expired"
        );
        if (healthy !== true) throw new KernelError("EIO", "Kernel Module health check failed");
      }
      record.state = "ready";
      record.generation = this.#generation + 1;
      record.disposer = typeof implementation.stop === "function"
        ? () => implementation.stop()
        : null;

      await this.#persistRecord(record);
      this.#modules.set(descriptor.id, record);
      this.#staged.delete(descriptor.id);
      this.#generation = record.generation;
      if (previous) void this.#retire(previous);
      return this.#snapshot(record);
    } catch (error) {
      record.state = "failed";
      record.lastError = this.#error(error);
      this.#staged.delete(descriptor.id);
      try { await record.disposer?.(); } catch {}
      try { await record.implementation?.stop?.(); } catch {}
      throw error;
    }
  }

  async uninstall(actor, id) {
    await this.#authorize(actor, "system-api.kernel.modules.manage");
    const record = this.#modules.get(id);
    if (!record) return false;
    if (record.descriptor.critical) throw new KernelError("EPERM", "Critical Kernel Module cannot be removed while Kernel is running");
    const dependents = [...this.#modules.values()].filter(item =>
      item.descriptor.dependencies.some(dep => dep.id === id)
    );
    if (dependents.length) throw new KernelError("EBUSY", "Kernel Module has active dependents");
    await this.#storage.commit([{ type: "delete", key: this.#registryKey(id) }]);
    this.#modules.delete(id);
    this.#generation += 1;
    await this.#retire(record);
    return true;
  }

  async rollback(actor, id) {
    await this.#authorize(actor, "system-api.kernel.modules.manage");
    const active = this.#modules.get(id);
    if (!active) throw new KernelError("ENOENT", "Kernel Module is not installed");
    if (!active.rollbackPackageRecord) throw new KernelError("ENOENT", "No verified previous Kernel Module version is available");
    return this.install(actor, active.rollbackPackageRecord);
  }

  async restart(actor, id) {
    await this.#authorize(actor, "system-api.kernel.modules.manage");
    const active = this.#modules.get(id);
    if (!active) throw new KernelError("ENOENT", "Kernel Module is not installed");
    if (this.#staged.has(id)) throw new KernelError("EBUSY", "Kernel Module is already staging");
    let resolveDrain;
    const drainPromise = new Promise(resolve => { resolveDrain = resolve; });
    const candidate = {
      ...active,
      state: "staging",
      generation: this.#generation + 1,
      implementation: null,
      inFlight: 0,
      calls: 0,
      windowStart: this.#now(),
      lastError: null,
      disposer: null,
      drainPromise,
      drainResolve: resolveDrain,
      retireRequested: false,
      retirePromise: null,
      retiredAt: null
    };
    this.#staged.set(id, candidate);
    try {
      const signatureValid = await this.#withTimeout(
        this.#verifySignature(active.packageRecord, active.descriptor),
        active.descriptor.resources.timeoutMs,
        "Kernel Module restart signature watchdog expired"
      );
      if (signatureValid !== true) throw new KernelError("E_INTEGRITY", "Kernel Module signature is no longer trusted");
      const digestValid = await this.#withTimeout(
        this.#verifyPackageDigest(active.packageRecord, active.packageDigest),
        active.descriptor.resources.timeoutMs,
        "Kernel Module restart package digest watchdog expired"
      );
      if (digestValid !== true) throw new KernelError("E_INTEGRITY", "Kernel Module package content changed since installation");
      const dependencies = this.#resolveDependencies(active.descriptor);
      const bus = this.#createModuleBus(candidate);
      const loading = Promise.resolve().then(() => this.#instantiate({
        descriptor: active.descriptor,
        packageRecord: active.packageRecord,
        dependencies: Object.freeze(dependencies),
        bus
      }));
      let implementation;
      try {
        implementation = await this.#withTimeout(
          loading,
          active.descriptor.resources.timeoutMs,
          "Kernel Module restart loader watchdog expired"
        );
      } catch (error) {
        loading.then(async late => { try { await late?.stop?.(); } catch {} }).catch(() => {});
        throw error;
      }
      if (!implementation || typeof implementation !== "object") {
        throw new KernelError("EINVAL", "Kernel Module restart loader returned an invalid implementation");
      }
      candidate.implementation = implementation;
      candidate.state = "starting";
      if (typeof implementation.start === "function") {
        await this.#withTimeout(
          implementation.start(Object.freeze({ dependencies: Object.freeze(dependencies), bus })),
          active.descriptor.resources.timeoutMs,
          "Kernel Module restart start watchdog expired"
        );
      }
      if (typeof implementation.healthCheck === "function") {
        const healthy = await this.#withTimeout(
          implementation.healthCheck(),
          active.descriptor.resources.timeoutMs,
          "Kernel Module restart health timeout"
        );
        if (healthy !== true) throw new KernelError("EIO", "Kernel Module restart health check failed");
      }
      candidate.disposer = typeof implementation.stop === "function"
        ? () => implementation.stop()
        : null;
      candidate.state = "ready";
      candidate.generation = this.#generation + 1;
      await this.#persistRecord(candidate);
      this.#modules.set(id, candidate);
      this.#staged.delete(id);
      this.#generation = candidate.generation;
      void this.#retire(active);
      return this.#snapshot(candidate);
    } catch (error) {
      candidate.state = "failed";
      candidate.lastError = this.#error(error);
      this.#staged.delete(id);
      try { await candidate.disposer?.(); } catch {}
      try { await candidate.implementation?.stop?.(); } catch {}
      // The prior generation remains active and callable after failed restart.
      throw error;
    }
  }

  async call(actor, moduleId, exportName, method, payload, { signal = null } = {}) {
    const record = this.#modules.get(moduleId);
    if (!record || record.state !== "ready") throw new KernelError("ENOTCONN", "Kernel Module is not ready");
    const exported = record.descriptor.exports.find(item =>
      item.name === exportName && item.methods.includes(method)
    );
    if (!exported) throw new KernelError("EACCES", "Kernel Module method is not exported");
    if (!record.descriptor.capabilities.includes(exported.capability)) {
      throw new KernelError("EACCES", "Kernel Module export capability is not declared");
    }
    await this.#authorize(actor, exported.capability, { moduleId, exportName, method });
    const now = this.#now();
    if (now - record.windowStart >= 1000 || now < record.windowStart) {
      record.windowStart = now;
      record.calls = 0;
    }
    record.calls += 1;
    if (record.calls > record.descriptor.resources.maxCallsPerSecond) {
      throw new KernelError("EBUSY", "Kernel Module call rate limit exceeded");
    }
    const cloned = safeClone(payload);
    if (estimateBytes(cloned) > exported.maxPayloadBytes) throw new KernelError("E2BIG", "Kernel Module payload exceeds export budget");
    const handler = record.implementation?.[exportName]?.[method];
    if (typeof handler !== "function") throw new KernelError("ENOSYS", "Kernel Module export implementation is missing");

    record.inFlight += 1;
    try {
      const result = await this.#withTimeout(
        Promise.resolve().then(() => handler(cloned, Object.freeze({ actor, signal, generation: record.generation }))),
        record.descriptor.resources.timeoutMs,
        "Kernel Module call watchdog expired",
        signal
      );
      return safeClone(result);
    } catch (error) {
      record.lastError = this.#error(error);
      throw error;
    } finally {
      record.inFlight = Math.max(0, record.inFlight - 1);
      if (record.inFlight === 0 && record.retireRequested) {
        record.drainResolve?.();
        void this.#finalizeRetire(record);
      }
    }
  }

  async recover(actor) {
    await this.#authorize(actor, "system-api.kernel.modules.install");
    const rows = await this.#storage.list(this.#storagePrefix);
    const pending = new Map(rows.map(row => [row.key, row.value]));
    const restored = [];
    const failed = [];
    let progress = true;
    while (pending.size && progress) {
      progress = false;
      for (const [key, envelope] of [...pending]) {
        const id = key.slice(this.#storagePrefix.length);
        try {
          if (!envelope || envelope.schema !== "kernel-module-registry-v1" ||
              envelope.id !== id || !envelope.packageRecord ||
              !envelope.packageRecord.archive && !envelope.packageRecord.payload) {
            throw new KernelError("E_INTEGRITY", "Persisted Kernel Module has no recoverable signed package content");
          }
          if (this.#modules.has(id)) {
            pending.delete(key);
            progress = true;
            continue;
          }
          await this.install(actor, envelope.packageRecord);
          restored.push(id);
          pending.delete(key);
          progress = true;
        } catch (error) {
          if (error?.code === "ENOENT") continue;
          failed.push(Object.freeze({ id, code: error?.code || "EIO", message: String(error?.message || error) }));
          pending.delete(key);
          progress = true;
        }
      }
    }
    for (const [key, envelope] of pending) {
      failed.push(Object.freeze({
        id: envelope?.id || key.slice(this.#storagePrefix.length),
        code: "EDEPENDENCY",
        message: "Kernel Module dependency cycle or missing dependency during boot recovery"
      }));
    }
    this.#recoveryFailures = failed;
    this.#recoveryFailures = failed.map(item => Object.freeze({ ...item }));
    return Object.freeze({ restored: Object.freeze(restored), failed: Object.freeze([...this.#recoveryFailures]) });
  }

  #registryKey(id) {
    return this.#storagePrefix + id;
  }

  #persistentPackageRecord(packageRecord) {
    const stored = {
      descriptor: structuredClone(packageRecord.descriptor),
      sha256: String(packageRecord.sha256 || ""),
      signature: String(packageRecord.signature || "")
    };
    for (const key of ["archive", "payload", "publisher", "publisherKeyId", "keyId"]) {
      if (packageRecord[key] !== undefined) stored[key] = structuredClone(packageRecord[key]);
    }
    return stored;
  }

  async #persistRecord(record) {
    const packageRecord = this.#persistentPackageRecord(record.packageRecord);
    const envelope = {
      schema: "kernel-module-registry-v1",
      id: record.descriptor.id,
      version: record.descriptor.version,
      abiVersion: record.descriptor.abiVersion,
      generation: record.generation,
      critical: record.descriptor.critical,
      stateVersion: record.descriptor.stateVersion,
      packageDigest: record.packageDigest,
      installedAt: this.#now(),
      packageRecord
    };
    await this.#storage.commit([{
      type: "put",
      key: this.#registryKey(record.descriptor.id),
      value: envelope
    }]);
  }

  async dispose() {
    const active = [...new Set([...this.#modules.values(), ...this.#retired.values()])];
    this.#modules.clear();
    for (const record of [...this.#staged.values()]) {
      record.retireRequested = true;
      record.state = "failed";
      record.lastError = this.#error(new KernelError("ECANCELED", "Kernel Module Manager is shutting down"));
      try { await record.implementation?.stop?.(); } catch {}
    }
    this.#staged.clear();
    await Promise.all(active.map(record => this.#retire(record)));
  }

  async #retire(record) {
    if (record.retirePromise) return record.retirePromise;
    record.retireRequested = true;
    record.retiredAt = this.#now();
    this.#retired.set(record.descriptor.id + "@" + record.generation, record);
    record.state = "draining";
    record.retirePromise = (async () => {
      if (record.inFlight > 0) {
        try {
          await this.#withTimeout(
            record.drainPromise,
            record.descriptor.resources.timeoutMs,
            "Kernel Module drain watchdog expired"
          );
        } catch (error) {
          record.lastError = this.#error(error);
          record.state = "failed";
          // Keep the retired generation quarantined; it is no longer resolvable
          // from the active registry. A late return will finish cleanup.
          return false;
        }
      }
      await this.#finalizeRetire(record);
      return true;
    })();
    return record.retirePromise;
  }

  async #finalizeRetire(record) {
    if (record.state === "stopped") return;
    if (record.inFlight > 0) return;
    record.state = "stopped";
    try { await record.disposer?.(); }
    catch (error) { record.lastError = this.#error(error); }
    record.disposer = null;
    if (this.#modules.get(record.descriptor.id) === record) {
      this.#modules.delete(record.descriptor.id);
    }
    this.#retired.delete(record.descriptor.id + "@" + record.generation);
  }

  #assertDependencies(descriptor, previous) {
    for (const dependency of descriptor.dependencies) {
      const record = dependency.id === descriptor.id ? previous : this.#modules.get(dependency.id);
      if (!record || record.state !== "ready" ||
          !versionMatches(record.descriptor.version, dependency.version)) {
        throw new KernelError("ENOENT", "Kernel Module dependency is unavailable: " + dependency.id);
      }
    }
  }

  #resolveDependencies(descriptor) {
    const result = {};
    for (const dep of descriptor.dependencies) {
      const record = this.#modules.get(dep.id);
      if (!record || record.state !== "ready" || !versionMatches(record.descriptor.version, dep.version)) {
        throw new KernelError("ENOENT", "Kernel Module dependency changed during staging: " + dep.id);
      }
      result[dep.id] = Object.freeze({
        descriptor: record.descriptor,
        call: (exportName, method, payload, options) =>
          this.call({ moduleId: descriptor.id }, dep.id, exportName, method, payload, options)
      });
    }
    return result;
  }

  #createModuleBus(record) {
    return Object.freeze({
      call: (target, exportName, method, payload, options) =>
        this.call({ moduleId: record.descriptor.id }, target, exportName, method, payload, options),
      status: () => this.#snapshot(record)
    });
  }

  async #withTimeout(promise, timeoutMs, message, signal = null) {
    if (signal?.aborted) throw signal.reason || new KernelError("ECANCELED", "Operation was cancelled");
    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = this.#setTimeout(() => finish(reject, new KernelError("ETIMEDOUT", message)), timeoutMs);
      const onAbort = () => finish(reject, signal.reason || new KernelError("ECANCELED", "Operation was cancelled"));
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        this.#clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        fn(value);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(promise).then(
        value => finish(resolve, value),
        error => finish(reject, error)
      );
    });
  }

  #error(error) {
    return Object.freeze({
      code: typeof error?.code === "string" ? error.code : "EIO",
      message: String(error?.message || error || "Kernel Module error").slice(0, 2000)
    });
  }

  #snapshot(record) {
    return Object.freeze({
      id: record.descriptor.id,
      version: record.descriptor.version,
      abiVersion: record.descriptor.abiVersion,
      runtime: record.descriptor.runtime,
      capabilities: Object.freeze([...record.descriptor.capabilities]),
      exports: Object.freeze(record.descriptor.exports.map(item => Object.freeze({
        name: item.name, capability: item.capability, methods: Object.freeze([...item.methods])
      }))),
      dependencies: record.descriptor.dependencies,
      state: record.state,
      critical: record.descriptor.critical,
      generation: record.generation,
      inFlight: record.inFlight,
      packageDigest: record.packageDigest,
      durable: this.#storage.persistent === true,
      lastError: record.lastError
    });
  }
}
