import { KernelError } from "./contracts.js";
import { MemoryDurableStateStore } from "./durable-state-store.js";
import { verifyPackageDigest } from "./package-integrity.js";
import { readSystemExtensionPackage } from "./system-extension-package.js";

const ID = /^[a-z][a-z0-9._-]{1,95}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const EXTENSION_TYPES = new Set(["system-module", "patch", "overlay"]);
const MAX_DESCRIPTOR_BYTES = 64 * 1024;
const MAX_RESOURCE_BYTES = 1024 * 1024;

function clone(value) {
  return structuredClone(value);
}

function versionMatches(version, range = "*") {
  if (range === "*" || range === "") return true;
  if (!VERSION.test(version || "") || !VERSION.test(range.replace(/^[^0-9]*/, ""))) return false;
  const prefix = range[0];
  const base = range.replace(/^[^0-9]*/, "");
  const a = version.split(".").map(Number);
  const b = base.split(".").map(Number);
  if (prefix === "^") return a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] >= b[2]));
  if (prefix === "~") return a[0] === b[0] && a[1] === b[1] && a[2] >= b[2];
  return version === base;
}

function safeJson(value) {
  const seen = new WeakSet();
  const walk = (item, depth = 0) => {
    if (depth > 32) throw new KernelError("E2BIG", "System extension value nesting limit exceeded");
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new KernelError("EINVAL", "System extension numbers must be finite");
      return item;
    }
    if (!item || typeof item !== "object" || ArrayBuffer.isView(item) || item instanceof ArrayBuffer) {
      throw new KernelError("EINVAL", "System extension resources must be JSON values");
    }
    if (seen.has(item)) throw new KernelError("EINVAL", "System extension resources cannot contain cycles");
    seen.add(item);
    let result;
    if (Array.isArray(item)) result = item.map(value => walk(value, depth + 1));
    else {
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) throw new KernelError("EINVAL", "System extension objects must be plain");
      result = {};
      for (const [key, value] of Object.entries(item)) {
        if (["__proto__", "constructor", "prototype"].includes(key)) {
          throw new KernelError("EINVAL", "System extension resource contains an unsafe key");
        }
        Object.defineProperty(result, key, {
          value: walk(value, depth + 1), enumerable: true, configurable: true, writable: true
        });
      }
    }
    seen.delete(item);
    return result;
  };
  return walk(value);
}

async function defaultDigest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return sha256Hex(bytes, globalThis.baklavaCrypto || globalThis.crypto);
}

export function validateSystemExtensionDescriptor(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new KernelError("EINVAL", "System extension descriptor is required");
  }
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > MAX_DESCRIPTOR_BYTES) {
    throw new KernelError("E2BIG", "System extension descriptor exceeds 64 KiB");
  }
  if (typeof input.id !== "string" || !ID.test(input.id) ||
      typeof input.version !== "string" || !VERSION.test(input.version) ||
      !EXTENSION_TYPES.has(input.type)) {
    throw new KernelError("EINVAL", "System extension identity, version or type is invalid");
  }
  const targets = input.targets || [];
  const dependencies = input.dependencies || [];
  const conflicts = input.conflicts || [];
  const capabilities = input.capabilities || [];
  if (!Array.isArray(targets) || targets.length > 64 ||
      !Array.isArray(dependencies) || dependencies.length > 64 ||
      !Array.isArray(conflicts) || conflicts.length > 64 ||
      !Array.isArray(capabilities) || capabilities.length > 64) {
    throw new KernelError("EINVAL", "System extension relationship arrays are invalid");
  }
  const normalizeTargets = targets.map(target => {
    if (!target || typeof target.id !== "string" || !ID.test(target.id) ||
        typeof (target.version || "*") !== "string") {
      throw new KernelError("EINVAL", "Invalid system extension target");
    }
    return Object.freeze({ id: target.id, version: target.version || "*" });
  });
  const normalizeDependencies = dependencies.map(dep => {
    if (!dep || typeof dep.id !== "string" || !ID.test(dep.id) ||
        typeof (dep.version || "*") !== "string") {
      throw new KernelError("EINVAL", "Invalid system extension dependency");
    }
    return Object.freeze({ id: dep.id, version: dep.version || "*" });
  });
  const normalizedConflicts = [...new Set(conflicts)];
  if (normalizedConflicts.some(id => typeof id !== "string" || !ID.test(id))) {
    throw new KernelError("EINVAL", "Invalid system extension conflict ID");
  }
  const normalizedCapabilities = [...new Set(capabilities)];
  if (normalizedCapabilities.some(id => typeof id !== "string" || !ID.test(id))) {
    throw new KernelError("EINVAL", "Invalid system extension capability");
  }
  const priority = Number(input.priority ?? 0);
  if (!Number.isInteger(priority) || priority < -1000 || priority > 1000) {
    throw new KernelError("EINVAL", "Overlay priority must be within -1000..1000");
  }
  return Object.freeze({
    id: input.id,
    version: input.version,
    type: input.type,
    targets: Object.freeze(normalizeTargets),
    dependencies: Object.freeze(normalizeDependencies),
    conflicts: Object.freeze(normalizedConflicts),
    capabilities: Object.freeze(normalizedCapabilities),
    priority,
    extensionPoints: Object.freeze([...(input.extensionPoints || [])])
  });
}

export class SystemExtensionManager {
  #verifySignature;
  #verifyPackageDigest;
  #authorize;
  #loadSystemModule;
  #digest;
  #extensions = new Map();
  #staged = new Map();
  #targets = new Map();
  #baseResources;
  #mergedResources;
  #generation = 0;
  #safeMode = false;
  #timeoutMs;
  #setTimeout;
  #clearTimeout;
  #storage;
  #storagePrefix;

  constructor({
    verifySignature,
    verifyPackageDigestFn = verifyPackageDigest,
    authorize,
    loadSystemModule = async () => { throw new KernelError("ENOSYS", "System Module loader is not configured"); },
    digest = defaultDigest,
    baseResources = {},
    timeoutMs = 5000,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout,
    storage = new MemoryDurableStateStore(),
    storagePrefix = "system.extensions/"
  } = {}) {
    if (typeof verifySignature !== "function" || typeof authorize !== "function" ||
        typeof loadSystemModule !== "function" || typeof digest !== "function") {
      throw new TypeError("System Extension Manager requires trust, authorization, loader and digest providers");
    }
    this.#verifySignature = verifySignature;
    this.#verifyPackageDigest = verifyPackageDigestFn;
    this.#authorize = authorize;
    this.#loadSystemModule = loadSystemModule;
    this.#digest = digest;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 120000) {
      throw new RangeError("Invalid System Extension lifecycle watchdog");
    }
    this.#timeoutMs = timeoutMs;
    this.#setTimeout = setTimeoutFn === globalThis.setTimeout ? setTimeoutFn.bind(globalThis) : setTimeoutFn;
    this.#clearTimeout = clearTimeoutFn === globalThis.clearTimeout ? clearTimeoutFn.bind(globalThis) : clearTimeoutFn;
    if (!storage || typeof storage.get !== "function" ||
        typeof storage.list !== "function" || typeof storage.commit !== "function") {
      throw new TypeError("System Extension Manager requires a transactional durable state store");
    }
    if (typeof storagePrefix !== "string" || !/^[a-z0-9._/-]{1,80}$/i.test(storagePrefix)) {
      throw new TypeError("Invalid System Extension registry prefix");
    }
    this.#storage = storage;
    this.#storagePrefix = storagePrefix.endsWith("/") ? storagePrefix : storagePrefix + "/";
    this.#baseResources = safeJson(baseResources);
    this.#mergedResources = clone(this.#baseResources);
  }

  get generation() { return this.#generation; }
  get safeMode() { return this.#safeMode; }

  registerTarget(id, version, initialValue, extensionPoints = []) {
    if (typeof id !== "string" || !ID.test(id) || typeof version !== "string" || !VERSION.test(version)) {
      throw new KernelError("EINVAL", "Invalid extension target registration");
    }
    if (this.#targets.has(id)) throw new KernelError("EEXIST", "Extension target is already registered");
    if (!Array.isArray(extensionPoints) || extensionPoints.length > 128 ||
        extensionPoints.some(point => typeof point !== "string" || !ID.test(point))) {
      throw new KernelError("EINVAL", "Invalid target extension point registry");
    }
    this.#targets.set(id, {
      id, version, value: safeJson(initialValue),
      extensionPoints: Object.freeze([...new Set(extensionPoints)]),
      generation: this.#generation
    });
    return Object.freeze({ id, version });
  }

  target(id) {
    const target = this.#targets.get(id);
    return target ? Object.freeze({ id, version: target.version, value: clone(target.value), generation: target.generation }) : null;
  }

  resources() {
    return clone(this.#mergedResources);
  }

  list() {
    return Object.freeze([...this.#extensions.values()].map(record => this.#snapshot(record)));
  }

  status(id = null) {
    if (typeof id === "string") {
      const record = this.#extensions.get(id);
      return record ? this.#snapshot(record) : null;
    }
    return Object.freeze({
      generation: this.#generation,
      safeMode: this.#safeMode,
      installed: this.#extensions.size,
      staging: this.#staged.size,
      extensions: this.list()
    });
  }

  async previewArchive(file) {
    const packageRecord = await readSystemExtensionPackage(file);
    const descriptor = validateSystemExtensionDescriptor(packageRecord.descriptor);
    const digestValid = await this.#verifyPackageDigest(
      packageRecord, packageRecord.sha256, globalThis.baklavaCrypto || globalThis.crypto
    );
    let signatureValid = false;
    let signatureError = null;
    try {
      signatureValid = await this.#verifySignature(packageRecord, descriptor) === true;
    } catch (error) {
      signatureError = this.#error(error);
    }
    return Object.freeze({
      id: descriptor.id,
      version: descriptor.version,
      type: descriptor.type,
      publisher: packageRecord.publisher,
      publisherKeyId: packageRecord.publisherKeyId,
      sha256: packageRecord.sha256,
      digestValid,
      signatureValid,
      canInstall: digestValid && signatureValid,
      signatureError,
      fileCount: packageRecord.fileCount,
      resourceCount: packageRecord.resourceCount,
      archiveBytes: packageRecord.archiveBytes,
      requestedCapabilities: descriptor.capabilities
    });
  }

  async installArchive(actor, file, { confirmed = false } = {}) {
    if (confirmed !== true) {
      throw new KernelError("ECANCELED", "System Extension installation requires explicit confirmation");
    }
    const packageRecord = await readSystemExtensionPackage(file);
    return this.install(actor, packageRecord);
  }

  async install(actor, packageRecord) {
    await this.#authorize(actor, "system-api.extensions.install");
    if (this.#safeMode) throw new KernelError("ESHUTDOWN", "System extensions cannot be installed in Safe Mode");
    const descriptor = validateSystemExtensionDescriptor(packageRecord?.descriptor);
    if (this.#staged.has(descriptor.id)) throw new KernelError("EBUSY", "System extension is already staging");
    this.#assertRelationships(descriptor);
    const digest = String(packageRecord?.sha256 || "");
    if (!/^[a-f0-9]{64}$/i.test(digest)) throw new KernelError("E_INTEGRITY", "System extension package hash is missing");

    const previous = this.#extensions.get(descriptor.id) || null;
    if (previous?.descriptor.type === "patch" && descriptor.type === "patch") {
      throw new KernelError("ENOTSUP", "Patch replacement requires explicit uninstall and reinstall in this prototype");
    }
    const candidate = {
      descriptor,
      digest: digest.toLowerCase(),
      packageRecord,
      previousPackageRecord: previous?.packageRecord || null,
      state: "verifying",
      generation: this.#generation + 1,
      implementation: null,
      inverse: null,
      lastError: null
    };
    this.#staged.set(descriptor.id, candidate);
    try {
      const digestValid = await this.#withTimeout(
        this.#verifyPackageDigest(packageRecord, digest, globalThis.baklavaCrypto || globalThis.crypto),
        "System Extension package digest watchdog expired"
      );
      if (digestValid !== true) throw new KernelError("E_INTEGRITY", "System Extension package content digest does not match");
      if (await this.#verifySignature(packageRecord, descriptor) !== true) {
        throw new KernelError("E_INTEGRITY", "System extension signature is invalid or untrusted");
      }
      candidate.state = "staging";
      if (descriptor.type === "system-module") {
        candidate.implementation = await this.#loadModuleWithTimeout(descriptor, packageRecord);
        if (!candidate.implementation || typeof candidate.implementation !== "object") {
          throw new KernelError("EINVAL", "System Module loader returned an invalid implementation");
        }
        if (candidate.implementation.start) {
          await this.#withTimeout(candidate.implementation.start(), "System Module start watchdog expired");
        }
        if (candidate.implementation.healthCheck &&
            await this.#withTimeout(candidate.implementation.healthCheck(), "System Module health watchdog expired") !== true) {
          throw new KernelError("EIO", "System Module health check failed");
        }
      } else if (descriptor.type === "patch") {
        candidate.inverse = await this.#stagePatch(descriptor, packageRecord.payload);
      } else {
        this.#stageOverlay(descriptor, packageRecord.payload);
      }
      const previous = this.#extensions.get(descriptor.id);
      candidate.generation = this.#generation + 1;
      candidate.state = "ready";
      await this.#persistRecord(candidate);
      this.#generation = candidate.generation;
      this.#extensions.set(descriptor.id, candidate);
      this.#staged.delete(descriptor.id);
      this.#rebuildResources();
      if (previous) await this.#retire(previous);
      return this.#snapshot(candidate);
    } catch (error) {
      candidate.state = "failed";
      candidate.lastError = this.#error(error);
      this.#staged.delete(descriptor.id);
      if (descriptor.type === "patch" && candidate.inverse) {
        this.#undoPatch(candidate);
      }
      try { await candidate.implementation?.stop?.(); } catch {}
      throw error;
    }
  }

  async disable(actor, id) {
    await this.#authorize(actor, "system-api.extensions.manage");
    const record = this.#extensions.get(id);
    if (!record) return false;
    const dependents = [...this.#extensions.values()].filter(item =>
      item.state === "ready" && item.descriptor.id !== id &&
      item.descriptor.dependencies.some(dep => dep.id === id)
    );
    if (dependents.length) throw new KernelError("EBUSY", "System extension has active dependents");

    let stoppedImplementation = null;
    let patchInverse = record.inverse;
    if (record.descriptor.type === "system-module" && record.implementation?.stop) {
      await this.#withTimeout(record.implementation.stop(), "System Module stop watchdog expired");
      stoppedImplementation = record.implementation;
    }
    if (record.descriptor.type === "patch") this.#undoPatch(record);

    const next = { ...record, state: "disabled", generation: this.#generation + 1 };
    try {
      await this.#persistRecord(next);
    } catch (error) {
      if (record.descriptor.type === "patch") {
        record.inverse = await this.#stagePatch(record.descriptor, record.packageRecord.payload);
      } else if (record.descriptor.type === "system-module" && stoppedImplementation) {
        try {
          const restored = await this.#loadModuleWithTimeout(record.descriptor, record.packageRecord);
          await restored?.start?.();
          record.implementation = restored;
        } catch (restoreError) {
          record.state = "failed";
          record.lastError = this.#error(restoreError);
        }
      }
      throw error;
    }

    record.state = "disabled";
    record.generation = next.generation;
    if (stoppedImplementation) record.implementation = null;
    if (record.descriptor.type === "patch") record.inverse = null;
    this.#generation = next.generation;
    this.#rebuildResources();
    return true;
  }

  async enable(actor, id) {
    await this.#authorize(actor, "system-api.extensions.manage");
    if (this.#safeMode) throw new KernelError("ESHUTDOWN", "Safe Mode blocks extension activation");
    const record = this.#extensions.get(id);
    if (!record) throw new KernelError("ENOENT", "System extension is not installed");
    if (record.state === "ready") return this.#snapshot(record);
    this.#assertRelationships(record.descriptor, id);
    if (record.descriptor.type === "system-module") {
      const implementation = await this.#loadModuleWithTimeout(record.descriptor, record.packageRecord);
      if (!implementation || typeof implementation !== "object") {
        throw new KernelError("EINVAL", "System Module loader returned an invalid implementation");
      }
      if (implementation.start) {
        await this.#withTimeout(implementation.start(), "System Module start watchdog expired");
      }
      if (implementation.healthCheck &&
          await this.#withTimeout(implementation.healthCheck(), "System Module health watchdog expired") !== true) {
        try { await implementation.stop?.(); } catch {}
        throw new KernelError("EIO", "System Module health check failed");
      }
      record.implementation = implementation;
    } else if (record.descriptor.type === "patch") {
      record.inverse = await this.#stagePatch(record.descriptor, record.packageRecord.payload);
    }
    const next = { ...record, state: "ready", generation: this.#generation + 1 };
    try {
      await this.#persistRecord(next);
    } catch (error) {
      if (record.descriptor.type === "patch") this.#undoPatch({ ...record, inverse: record.inverse });
      if (record.descriptor.type === "system-module") {
        try { await record.implementation?.stop?.(); } catch {}
        record.implementation = null;
      }
      throw error;
    }
    record.state = "ready";
    record.generation = next.generation;
    this.#generation = next.generation;
    this.#rebuildResources();
    return this.#snapshot(record);
  }

  async uninstall(actor, id) {
    await this.#authorize(actor, "system-api.extensions.manage");
    const record = this.#extensions.get(id);
    if (!record) return false;
    const dependent = [...this.#extensions.values()].some(item =>
      item.state === "ready" && item.descriptor.dependencies.some(dep => dep.id === id)
    );
    if (dependent) throw new KernelError("EBUSY", "System extension has active dependents");
    await this.#storage.commit([{ type: "delete", key: this.#registryKey(id) }]);
    this.#extensions.delete(id);
    await this.#retire(record);
    this.#generation += 1;
    this.#rebuildResources();
    return true;
  }

  async enterSafeMode(actor) {
    await this.#authorize(actor, "system-api.extensions.manage");
    if (this.#safeMode) return this.status();
    const active = [...this.#extensions.values()].filter(record => record.state === "ready");
    const nextGeneration = this.#generation + 1;
    const operations = active.map(record => ({
      type: "put",
      key: this.#registryKey(record.descriptor.id),
      value: this.#persistentEnvelope({ ...record, state: "disabled", generation: nextGeneration })
    }));
    operations.push({
      type: "put",
      key: this.#storagePrefix + "meta",
      value: { schema: "system-extension-meta-v1", safeMode: true, generation: nextGeneration }
    });
    await this.#storage.commit(operations);

    this.#safeMode = true;
    for (const record of active) {
      record.state = "disabled";
      record.generation = nextGeneration;
      if (record.descriptor.type === "system-module") {
        try {
          if (record.implementation?.stop) {
            await this.#withTimeout(record.implementation.stop(), "System Module Safe Mode stop watchdog expired");
          }
        } catch (error) {
          record.lastError = this.#error(error);
        }
        record.implementation = null;
      }
      if (record.descriptor.type === "patch") this.#undoPatch(record);
    }
    this.#generation = nextGeneration;
    this.#rebuildResources();
    return this.status();
  }

  async leaveSafeMode(actor) {
    await this.#authorize(actor, "system-api.extensions.manage");
    const nextGeneration = this.#generation + 1;
    await this.#storage.commit([{
      type: "put",
      key: this.#storagePrefix + "meta",
      value: { schema: "system-extension-meta-v1", safeMode: false, generation: nextGeneration }
    }]);
    this.#safeMode = false;
    this.#generation = nextGeneration;
    return this.status();
  }

  async rollback(actor, id) {
    await this.#authorize(actor, "system-api.extensions.manage");
    const record = this.#extensions.get(id);
    if (!record?.previousPackageRecord) throw new KernelError("ENOENT", "No previous signed extension package is available");
    return this.install(actor, record.previousPackageRecord);
  }


  async recover(actor) {
    await this.#authorize(actor, "system-api.extensions.install");
    const meta = await this.#storage.get(this.#storagePrefix + "meta");
    if (meta?.schema === "system-extension-meta-v1") {
      this.#safeMode = meta.safeMode === true;
      this.#generation = Math.max(this.#generation, Number(meta.generation) || 0);
    }
    const rows = await this.#storage.list(this.#storagePrefix);
    const pending = new Map(rows
      .filter(row => row.key !== this.#storagePrefix + "meta")
      .map(row => [row.key, row.value]));
    const restored = [];
    const failed = [];
    let progress = true;
    while (pending.size && progress) {
      progress = false;
      for (const [key, envelope] of [...pending]) {
        const id = key.slice(this.#storagePrefix.length);
        try {
          if (!envelope || envelope.schema !== "system-extension-registry-v1" ||
              envelope.id !== id || !envelope.packageRecord ||
              envelope.packageRecord.descriptor?.id !== id) {
            throw new KernelError("E_INTEGRITY", "Persisted System Extension package record is malformed");
          }
          const digestValid = await this.#verifyPackageDigest(
            envelope.packageRecord,
            envelope.digest,
            globalThis.baklavaCrypto || globalThis.crypto
          );
          if (digestValid !== true) throw new KernelError("E_INTEGRITY", "Persisted System Extension package digest changed");
          if (await this.#verifySignature(envelope.packageRecord, envelope.descriptor) !== true) {
            throw new KernelError("E_INTEGRITY", "Persisted System Extension signature is no longer trusted");
          }
          const descriptor = validateSystemExtensionDescriptor(envelope.descriptor);
          this.#assertRelationships(descriptor, id);
          const packageRecord = envelope.packageRecord;
          const previousPackageRecord = envelope.previousPackageRecord || null;
          if (envelope.state === "disabled" || this.#safeMode) {
            const record = {
              descriptor,
              digest: envelope.digest,
              packageRecord,
              previousPackageRecord,
              state: "disabled",
              generation: Number(envelope.generation) || this.#generation,
              implementation: null,
              inverse: null,
              resources: descriptor.type === "overlay" ? safeJson(packageRecord.payload?.resources || {}) : null,
              lastError: null
            };
            this.#extensions.set(id, record);
            restored.push(id);
            pending.delete(key);
            progress = true;
          } else {
            await this.install(actor, packageRecord);
            const record = this.#extensions.get(id);
            if (record) record.previousPackageRecord = previousPackageRecord;
            restored.push(id);
            pending.delete(key);
            progress = true;
          }
        } catch (error) {
          if (error?.code === "ENOENT") continue;
          failed.push(Object.freeze({
            id,
            code: error?.code || "EIO",
            message: String(error?.message || error).slice(0, 1000)
          }));
          pending.delete(key);
          progress = true;
        }
      }
    }
    for (const [key, envelope] of pending) {
      failed.push(Object.freeze({
        id: envelope?.id || key.slice(this.#storagePrefix.length),
        code: "EDEPENDENCY",
        message: "System Extension dependency cycle or missing dependency during boot recovery"
      }));
    }
    this.#rebuildResources();
    return Object.freeze({
      restored: Object.freeze(restored),
      failed: Object.freeze(failed),
      safeMode: this.#safeMode
    });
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

  #persistentEnvelope(record) {
    return {
      schema: "system-extension-registry-v1",
      id: record.descriptor.id,
      version: record.descriptor.version,
      state: record.state,
      generation: record.generation,
      digest: record.digest,
      descriptor: structuredClone(record.descriptor),
      previousPackageRecord: record.previousPackageRecord
        ? this.#persistentPackageRecord(record.previousPackageRecord)
        : null,
      packageRecord: this.#persistentPackageRecord(record.packageRecord)
    };
  }

  async #persistRecord(record) {
    await this.#storage.commit([{
      type: "put",
      key: this.#registryKey(record.descriptor.id),
      value: this.#persistentEnvelope(record)
    }]);
  }

  #assertRelationships(descriptor, selfId = null) {
    for (const dep of descriptor.dependencies) {
      const installed = this.#extensions.get(dep.id);
      if (!installed || installed.state !== "ready" || !versionMatches(installed.descriptor.version, dep.version)) {
        throw new KernelError("ENOENT", "System extension dependency is missing or incompatible: " + dep.id);
      }
    }
    for (const conflict of descriptor.conflicts) {
      if (this.#extensions.has(conflict) && conflict !== selfId) {
        throw new KernelError("EEXIST", "System extension conflict: " + conflict);
      }
    }
    for (const target of descriptor.targets) {
      const installed = this.#targets.get(target.id);
      if (!installed || !versionMatches(installed.version, target.version)) {
        throw new KernelError("EABI", "System extension target version does not match: " + target.id);
      }
    }
  }

  async #stagePatch(descriptor, payload) {
    if (!payload || !Array.isArray(payload.operations) || payload.operations.length < 1 ||
        payload.operations.length > 128) {
      throw new KernelError("EINVAL", "Patch must declare 1..128 declarative operations");
    }
    const proposed = new Map();
    const inverse = [];
    for (const operation of payload.operations) {
      const target = this.#targets.get(operation.target);
      if (!target || !descriptor.targets.some(item => item.id === operation.target)) {
        throw new KernelError("EACCES", "Patch target is not declared in the manifest");
      }
      if (!descriptor.extensionPoints.includes(operation.extensionPoint) ||
          !target.extensionPoints.includes(operation.extensionPoint)) {
        throw new KernelError("EACCES", "Patch extension point is not registered by the target");
      }
      if (typeof operation.key !== "string" || !/^[a-zA-Z0-9._/-]{1,128}$/.test(operation.key) ||
          operation.key.includes("..") || operation.key.startsWith("/") ||
          ["__proto__", "constructor", "prototype"].includes(operation.key)) {
        throw new KernelError("EINVAL", "Patch resource key is invalid");
      }
      const currentTarget = proposed.get(target.id) || clone(target.value);
      const oldValue = currentTarget[operation.key];
      const currentDigest = await this.#digest(oldValue === undefined ? null : oldValue);
      if (currentDigest !== operation.expectedSha256) {
        throw new KernelError("ESTALE", "Patch precondition hash does not match target state");
      }
      inverse.push({
        target: target.id,
        key: operation.key,
        value: oldValue,
        existed: Object.hasOwn(currentTarget, operation.key)
      });
      if (operation.action === "set") currentTarget[operation.key] = safeJson(operation.value);
      else if (operation.action === "delete") delete currentTarget[operation.key];
      else throw new KernelError("EINVAL", "Patch action must be set or delete");
      proposed.set(target.id, currentTarget);
    }
    for (const [id, value] of proposed) this.#targets.get(id).value = value;
    return inverse;
  }

  #stageOverlay(descriptor, payload) {
    if (!payload || !payload.resources || typeof payload.resources !== "object" || Array.isArray(payload.resources)) {
      throw new KernelError("EINVAL", "Overlay must contain a resource map");
    }
    const resourceBytes = new TextEncoder().encode(JSON.stringify(payload.resources)).byteLength;
    if (resourceBytes > MAX_RESOURCE_BYTES) throw new KernelError("E2BIG", "Overlay resource map exceeds 1 MiB");
    safeJson(payload.resources);
    const active = [...this.#extensions.values()].filter(item =>
      item.descriptor.id !== descriptor.id &&
      item.state === "ready" && item.descriptor.type === "overlay"
    );
    for (const other of active) {
      if (other.descriptor.priority === descriptor.priority) {
        const overlap = Object.keys(payload.resources).filter(key => Object.hasOwn(other.resources || {}, key));
        if (overlap.some(key => JSON.stringify(other.resources[key]) !== JSON.stringify(payload.resources[key]))) {
          throw new KernelError("EEXIST", "Overlays with equal priority have conflicting resource values");
        }
      }
    }
    // A candidate overlay is staged in the record and participates only after activation.
    const record = this.#staged.get(descriptor.id);
    record.resources = safeJson(payload.resources);
  }

  #rebuildResources() {
    let merged = clone(this.#baseResources);
    const overlays = [...this.#extensions.values()]
      .filter(record => record.state === "ready" && record.descriptor.type === "overlay")
      .sort((a, b) => a.descriptor.priority - b.descriptor.priority || a.descriptor.id.localeCompare(b.descriptor.id));
    for (const overlay of overlays) {
      merged = { ...merged, ...clone(overlay.resources || {}) };
    }
    this.#mergedResources = merged;
  }

  async #retire(record) {
    if (record.descriptor.type === "system-module") {
      try {
        if (record.implementation?.stop) {
          await this.#withTimeout(record.implementation.stop(), "System Module retire watchdog expired");
        }
        record.implementation = null;
      }
      catch (error) { record.lastError = this.#error(error); }
    }
    if (record.descriptor.type === "patch") this.#undoPatch(record);
    record.state = "stopped";
  }

  #undoPatch(record) {
    for (const item of [...(record.inverse || [])].reverse()) {
      const target = this.#targets.get(item.target);
      if (!target) continue;
      if (item.existed) target.value[item.key] = clone(item.value);
      else delete target.value[item.key];
    }
    record.inverse = null;
  }

  async #loadModuleWithTimeout(descriptor, packageRecord) {
    const loading = Promise.resolve().then(() => this.#loadSystemModule({
      descriptor,
      packageRecord,
      extensionPoints: Object.freeze([...descriptor.extensionPoints])
    }));
    try {
      return await this.#withTimeout(loading, "System Module loader watchdog expired");
    } catch (error) {
      loading.then(async implementation => {
        try { await implementation?.stop?.(); } catch {}
      }).catch(() => {});
      throw error;
    }
  }

  async #withTimeout(promise, message) {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = this.#setTimeout(() => finish(reject, new KernelError("ETIMEDOUT", message)), this.#timeoutMs);
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        this.#clearTimeout(timer);
        callback(value);
      };
      Promise.resolve(promise).then(
        value => finish(resolve, value),
        error => finish(reject, error)
      );
    });
  }

  #snapshot(record) {
    return Object.freeze({
      id: record.descriptor.id,
      type: record.descriptor.type,
      version: record.descriptor.version,
      state: record.state,
      generation: record.generation,
      priority: record.descriptor.priority,
      digest: record.digest,
      targets: record.descriptor.targets
    });
  }

  #error(error) {
    return Object.freeze({
      code: typeof error?.code === "string" ? error.code : "EIO",
      message: String(error?.message || error || "System extension error").slice(0, 2000)
    });
  }
}
