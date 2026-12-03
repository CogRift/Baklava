import { KernelError } from "./contracts.js";
import { sha256Hex } from "./checksum-cache.js";

const ROOT = /^[a-z][a-z0-9._-]{1,63}$/;
const SCRIPT_ID = /^[a-z][a-z0-9._-]{1,95}$/;
const DATA_KEY = /^[a-z0-9][a-z0-9._/-]{0,191}$/i;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_STEPS = 256;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const SIGNING_KEY_ID = "security/migration-snapshot-hmac-v1";

function canonical(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new KernelError("EINVAL", "Migration values must contain finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (!value || typeof value !== "object") {
    throw new KernelError("EINVAL", "Migration values must be JSON-compatible");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new KernelError("EINVAL", "Migration values must use plain objects");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return "{" + Object.keys(value).sort().map(key => {
    if (["__proto__", "constructor", "prototype"].includes(key)) {
      throw new KernelError("EINVAL", "Migration value contains an unsafe property name");
    }
    const descriptor = descriptors[key];
    if (!("value" in descriptor)) throw new KernelError("EINVAL", "Migration values cannot contain accessors");
    return JSON.stringify(key) + ":" + canonical(descriptor.value);
  }).join(",") + "}";
}

function cloneJson(value) {
  const serialized = canonical(value);
  return JSON.parse(serialized);
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function asHex(bytes) {
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return encoder.encode(String(value));
}

export class KernelMigrationRunner {
  #storage;
  #crypto;
  #verifyScript;
  #authorize;
  #scripts = new Map();
  #roots = new Map();
  #timeoutMs;
  #setTimeout;
  #clearTimeout;
  #signingKeyPromise = null;
  #rootLocks = new Map();

  constructor({
    storage,
    cryptoProvider = globalThis.baklavaCrypto || globalThis.crypto,
    verifyScript = async () => false,
    authorize = async () => false,
    timeoutMs = 10000,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout
  } = {}) {
    if (!storage || typeof storage.get !== "function" ||
        typeof storage.list !== "function" || typeof storage.commit !== "function" ||
        typeof storage.getOrCreateCryptoKey !== "function") {
      throw new TypeError("Kernel Migration Runner requires a durable store with protected key support");
    }
    if (!cryptoProvider?.subtle?.sign || !cryptoProvider?.subtle?.verify) {
      throw new KernelError("ENOSYS", "WebCrypto HMAC is required for migration snapshots");
    }
    if (typeof verifyScript !== "function" || typeof authorize !== "function") {
      throw new TypeError("Migration trust and authorization callbacks are required");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 120000) {
      throw new RangeError("Invalid migration watchdog timeout");
    }
    this.#storage = storage;
    this.#crypto = cryptoProvider;
    this.#verifyScript = verifyScript;
    this.#authorize = authorize;
    this.#timeoutMs = timeoutMs;
    this.#setTimeout = setTimeoutFn === globalThis.setTimeout
      ? setTimeoutFn.bind(globalThis)
      : setTimeoutFn;
    this.#clearTimeout = clearTimeoutFn === globalThis.clearTimeout
      ? clearTimeoutFn.bind(globalThis)
      : clearTimeoutFn;
  }

  async registerRoot(actor, root, { schemaVersion = 0, initialState = {} } = {}) {
    await this.#authorize(actor, "system-api.migrations.manage");
    this.#validateRoot(root);
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
      throw new KernelError("EINVAL", "Root schema_version must be a non-negative integer");
    }
    const existing = await this.#storage.get(this.#schemaKey(root));
    if (existing !== null) {
      if (!Number.isSafeInteger(existing) || existing < 0) {
        throw new KernelError("E_INTEGRITY", "Persisted root schema_version is invalid");
      }
      this.#roots.set(root, existing);
      return Object.freeze({ root, schemaVersion: existing, created: false });
    }
    const state = cloneJson(initialState);
    if (!state || typeof state !== "object" || Array.isArray(state)) {
      throw new KernelError("EINVAL", "Root initialState must be a plain object");
    }
    const entries = Object.entries(state);
    if (entries.some(([key]) =>
      !DATA_KEY.test(key) || key.includes("..") || key.startsWith("/") || key === "schema_version"
    )) {
      throw new KernelError("EINVAL", "Root initialState contains an invalid or reserved key");
    }
    const operations = [
      { type: "put", key: this.#schemaKey(root), value: schemaVersion },
      ...entries.map(([key, value]) => ({
        type: "put", key: this.#dataKey(root, key), value: cloneJson(value)
      }))
    ];
    await this.#storage.commit(operations);
    this.#roots.set(root, schemaVersion);
    return Object.freeze({ root, schemaVersion, created: true });
  }

  async registerMigration(actor, script) {
    await this.#authorize(actor, "system-api.migrations.manage");
    if (!script || typeof script !== "object" || Array.isArray(script)) {
      throw new KernelError("EINVAL", "Migration script descriptor is required");
    }
    const { id, root, from, to, path, source, sha256, signature, steps } = script;
    this.#validateRoot(root);
    if (typeof id !== "string" || !SCRIPT_ID.test(id) ||
        !Number.isSafeInteger(from) || from < 0 ||
        !Number.isSafeInteger(to) || to !== from + 1 ||
        (path !== "/sys/migrations/" + from + "_to_" + to + ".js" &&
          path !== "/sys/migrations/" + from + "_to_" + to + ".wasm") ||
        typeof source !== "string" || !source.length || encoder.encode(source).byteLength > 2 * 1024 * 1024 ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256) ||
        typeof signature !== "string" || !signature ||
        !Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS) {
      throw new KernelError("EINVAL", "Migration descriptor, version range or steps are invalid");
    }
    if (steps.some((step, index) =>
      !step || typeof step !== "object" ||
      typeof step.id !== "string" || !SCRIPT_ID.test(step.id) ||
      typeof step.run !== "function" ||
      steps.findIndex(candidate => candidate?.id === step.id) !== index
    )) {
      throw new KernelError("EINVAL", "Every migration step requires a unique id and trusted run function");
    }
    const computedDigest = await sha256Hex(encoder.encode(source), this.#crypto);
    if (computedDigest !== sha256.toLowerCase()) {
      throw new KernelError("E_INTEGRITY", "Migration script SHA-256 does not match its source");
    }
    const key = this.#scriptKey(root, from);
    if (this.#scripts.has(key)) throw new KernelError("EEXIST", "Migration already registered for this root/version");
    const verified = await this.#withTimeout(
      this.#verifyScript(script),
      "Migration signature verification watchdog expired"
    );
    if (verified !== true) throw new KernelError("E_INTEGRITY", "Migration script signature is invalid or untrusted");
    const record = Object.freeze({
      id, root, from, to, path, source, sha256: sha256.toLowerCase(), signature,
      steps: Object.freeze(steps.map(step => Object.freeze({ id: step.id, run: step.run })))
    });
    this.#scripts.set(key, record);
    return Object.freeze({ id, root, from, to, steps: steps.length, registered: true });
  }

  async migrate(actor, root, targetVersion) {
    this.#validateRoot(root);
    return this.#withRootLock(root, lease => this.#migrateUnlocked(actor, root, targetVersion, lease));
  }

  async #migrateUnlocked(actor, root, targetVersion, lease = null) {
    await this.#authorize(actor, "system-api.migrations.manage");
    this.#validateRoot(root);
    if (!Number.isSafeInteger(targetVersion) || targetVersion < 0) {
      throw new KernelError("EINVAL", "Target schema_version must be a non-negative integer");
    }
    let currentVersion = await this.#storage.get(this.#schemaKey(root));
    if (!Number.isSafeInteger(currentVersion) || currentVersion < 0) {
      throw new KernelError("ENOENT", "Root schema_version has not been registered");
    }
    const initialVersion = currentVersion;
    let journal = await this.#storage.get(this.#journalKey(root));
    if (journal && journal.to !== targetVersion) {
      throw new KernelError("EBUSY", "An interrupted migration to another target must be resumed or rolled back first");
    }
    if (targetVersion < currentVersion) {
      throw new KernelError("EINVAL", "Downgrades require an explicit signed snapshot rollback");
    }
    if (targetVersion === currentVersion && !journal) {
      return Object.freeze({ root, from: currentVersion, to: currentVersion, changed: false });
    }

    while (currentVersion < targetVersion || journal) {
      if (!journal) {
        const script = this.#scripts.get(this.#scriptKey(root, currentVersion));
        if (!script) throw new KernelError("ENOENT", "No signed migration is registered for " + currentVersion + " → " + (currentVersion + 1));
        journal = await this.#beginMigration(script, lease);
      }
      const script = this.#scripts.get(this.#scriptKey(root, journal.from));
      if (!script || script.to !== journal.to || script.id !== journal.scriptId ||
          script.sha256 !== journal.sha256) {
        throw new KernelError("E_INTEGRITY", "Interrupted migration journal does not match the registered signed script");
      }
      journal = await this.#runMigration(script, journal, lease);
      currentVersion = journal.to;
      journal = null;
    }
    return Object.freeze({ root, from: initialVersion, to: currentVersion, changed: true });
  }

  async resume(actor, root) {
    this.#validateRoot(root);
    return this.#withRootLock(root, async lease => {
      await this.#authorize(actor, "system-api.migrations.manage");
      const journal = await this.#storage.get(this.#journalKey(root));
      if (!journal) return Object.freeze({ root, resumed: false });
      const result = await this.#migrateUnlocked(actor, root, journal.to, lease);
      return Object.freeze({ ...result, resumed: true });
    });
  }

  async rollback(actor, root, fromVersion, toVersion) {
    this.#validateRoot(root);
    return this.#withRootLock(root, async lease => {
      await this.#authorize(actor, "system-api.migrations.manage");
      await lease?.renew();
      if (!Number.isSafeInteger(fromVersion) || fromVersion < 0 ||
          !Number.isSafeInteger(toVersion) || toVersion !== fromVersion + 1) {
        throw new KernelError("EINVAL", "Rollback requires one adjacent schema version pair");
      }
      const currentVersion = await this.#storage.get(this.#schemaKey(root));
      const journal = await this.#storage.get(this.#journalKey(root));
      const interruptedTarget = currentVersion === fromVersion && journal &&
        journal.root === root && journal.from === fromVersion && journal.to === toVersion;
      if (currentVersion !== toVersion && !interruptedTarget) {
        throw new KernelError("ESTALE", "Rollback snapshot does not match the current schema generation");
      }
      const key = this.#snapshotKey(root, fromVersion, toVersion);
    const snapshotRecord = await this.#storage.get(key);
    if (!snapshotRecord || snapshotRecord.schema !== "kernel-migration-snapshot-v1" ||
        !snapshotRecord.payload || !Array.isArray(snapshotRecord.payload.records) ||
        snapshotRecord.payload.root !== root ||
        snapshotRecord.payload.from !== fromVersion ||
        snapshotRecord.payload.to !== toVersion) {
      throw new KernelError("ENOENT", "Pre-migration snapshot does not exist or does not match the requested rollback");
    }
    if (await this.#verifySnapshot(snapshotRecord) !== true) {
      throw new KernelError("E_INTEGRITY", "Pre-migration snapshot HMAC is invalid");
    }
      const rootPrefix = this.#rootPrefix(root);
    const existing = await this.#storage.list(rootPrefix);
      const restoredKeys = new Set(snapshotRecord.payload.records.map(item => item.key));
      if (restoredKeys.size !== snapshotRecord.payload.records.length ||
          [...restoredKeys].some(item => typeof item !== "string" || !item.startsWith(rootPrefix))) {
        throw new KernelError("E_INTEGRITY", "Pre-migration snapshot contains duplicate or out-of-root records");
      }
      const operations = existing
        .filter(item => !restoredKeys.has(item.key))
        .map(item => ({ type: "delete", key: item.key }));
      for (const item of snapshotRecord.payload.records) {
        operations.push({ type: "put", key: item.key, value: cloneJson(item.value) });
      }
      operations.push({ type: "delete", key: this.#journalKey(root) });
      operations.push({ type: "put", key: this.#schemaKey(root), value: fromVersion });
      await lease?.renew();
      await this.#storage.commit(operations);
      this.#roots.set(root, fromVersion);
      return Object.freeze({ root, from: toVersion, to: fromVersion, rolledBack: true, snapshotKey: key });
    });
  }

  listRoots() {
    return Object.freeze([...this.#roots.entries()]
      .map(([root, schemaVersion]) => Object.freeze({ root, schemaVersion }))
      .sort((a, b) => a.root.localeCompare(b.root)));
  }

  async status(root) {
    this.#validateRoot(root);
    const schemaVersion = await this.#storage.get(this.#schemaKey(root));
    const journal = await this.#storage.get(this.#journalKey(root));
    const snapshots = await this.#storage.list(this.#snapshotPrefix(root));
    return Object.freeze({
      root,
      schemaVersion,
      inProgress: journal ? Object.freeze({ ...journal }) : null,
      snapshots: Object.freeze(snapshots.map(item => item.key))
    });
  }

  async #beginMigration(script, lease = null) {
    const records = await this.#storage.list(this.#rootPrefix(script.root));
    const payload = {
      schema: "kernel-migration-snapshot-payload-v1",
      root: script.root,
      from: script.from,
      to: script.to,
      records: records.map(item => ({ key: item.key, value: cloneJson(item.value) }))
    };
    const serialized = encoder.encode(canonical(payload));
    if (serialized.byteLength > MAX_SNAPSHOT_BYTES) {
      throw new KernelError("E2BIG", "Pre-migration snapshot exceeds 16 MiB");
    }
    const key = await this.#getSigningKey();
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, serialized));
    const snapshot = {
      schema: "kernel-migration-snapshot-v1",
      payload,
      signature: [...signature]
    };
    const journal = {
      schema: "kernel-migration-journal-v1",
      root: script.root,
      from: script.from,
      to: script.to,
      step: 0,
      scriptId: script.id,
      sha256: script.sha256
    };
    await lease?.renew();
    await this.#storage.commit([
      { type: "put", key: this.#snapshotKey(script.root, script.from, script.to), value: snapshot },
      { type: "put", key: this.#journalKey(script.root), value: journal }
    ]);
    return journal;
  }

  async #runMigration(script, initialJournal, lease = null) {
    let journal = initialJournal;
    while (journal.step < script.steps.length) {
      const step = script.steps[journal.step];
      await lease?.renew();
      const prefix = this.#dataPrefix(script.root);
      const rows = await this.#storage.list(prefix);
      const state = Object.create(null);
      for (const row of rows) {
        const relative = row.key.slice(prefix.length);
        Object.defineProperty(state, relative, {
          value: cloneJson(row.value), enumerable: true, configurable: true, writable: true
        });
      }
      const input = deepFreeze(state);
      const context = Object.freeze({
        root: script.root,
        from: script.from,
        to: script.to,
        step: journal.step,
        stepId: step.id
      });
      const first = await this.#withTimeout(
        Promise.resolve().then(() => step.run(input, context)),
        "Migration step watchdog expired: " + step.id
      );
      const second = await this.#withTimeout(
        Promise.resolve().then(() => step.run(input, context)),
        "Migration deterministic replay watchdog expired: " + step.id
      );
      if (canonical(first) !== canonical(second)) {
        throw new KernelError("E_NONDETERMINISTIC", "Migration step produced different operations on replay: " + step.id);
      }
      const dataOperations = this.#normalizeStepOperations(script.root, first);
      const nextJournal = { ...journal, step: journal.step + 1, lastStepId: step.id };
      await lease?.renew();
      await this.#storage.commit([
        ...dataOperations,
        { type: "put", key: this.#journalKey(script.root), value: nextJournal }
      ]);
      journal = nextJournal;
    }
    await lease?.renew();
    const finalOperations = [
      { type: "put", key: this.#schemaKey(script.root), value: script.to },
      { type: "delete", key: this.#journalKey(script.root) }
    ];
    await this.#storage.commit(finalOperations);
    this.#roots.set(script.root, script.to);
    return { ...journal, completed: true };
  }

  #normalizeStepOperations(root, value) {
    if (!Array.isArray(value) || value.length > 10000) {
      throw new KernelError("EINVAL", "Migration step must return an array of bounded operations");
    }
    return value.map(operation => {
      if (!operation || typeof operation !== "object" ||
          !["put", "delete"].includes(operation.type) ||
          typeof operation.key !== "string" || !DATA_KEY.test(operation.key) ||
          operation.key.includes("..") || operation.key.startsWith("/") ||
          operation.key === "schema_version") {
        throw new KernelError("EINVAL", "Migration step contains an invalid or reserved operation");
      }
      const key = this.#dataKey(root, operation.key);
      return operation.type === "delete"
        ? { type: "delete", key }
        : { type: "put", key, value: cloneJson(operation.value) };
    });
  }

  async #getSigningKey() {
    if (!this.#signingKeyPromise) {
      this.#signingKeyPromise = this.#storage.getOrCreateCryptoKey(SIGNING_KEY_ID, this.#crypto);
    }
    return this.#signingKeyPromise;
  }

  async #verifySnapshot(snapshotRecord) {
    const payload = snapshotRecord.payload;
    if (!payload || payload.schema !== "kernel-migration-snapshot-payload-v1" ||
        !Array.isArray(payload.records)) return false;
    const serialized = encoder.encode(canonical(payload));
    const key = await this.#getSigningKey();
    return this.#crypto.subtle.verify(
      "HMAC",
      key,
      toBytes(snapshotRecord.signature),
      serialized
    );
  }

  async #withRootLock(root, operation) {
    const previous = this.#rootLocks.get(root) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    this.#rootLocks.set(root, current);
    await previous.catch(() => {});
    let lease = null;
    try {
      if (typeof this.#storage.acquireLease === "function") {
        lease = await this.#storage.acquireLease("migrations/locks/" + root, {
          ttlMs: 300000,
          cryptoProvider: this.#crypto
        });
      }
      return await operation(lease);
    } finally {
      try { await lease?.release(); } catch {}
      release();
      if (this.#rootLocks.get(root) === current) this.#rootLocks.delete(root);
    }
  }

  #rootPrefix(root) { return "roots/" + root + "/"; }
  #dataPrefix(root) { return this.#rootPrefix(root) + "data/"; }
  #dataKey(root, key) { return this.#dataPrefix(root) + key; }
  #schemaKey(root) { return this.#rootPrefix(root) + "schema_version"; }
  #journalKey(root) { return "migrations/in_progress/" + root; }
  #snapshotPrefix(root) { return "migrations/snapshots/" + root + "/"; }
  #snapshotKey(root, from, to) { return this.#snapshotPrefix(root) + from + "_to_" + to; }
  #scriptKey(root, from) { return root + "@" + from; }

  #validateRoot(root) {
    if (typeof root !== "string" || !ROOT.test(root)) {
      throw new KernelError("EINVAL", "Invalid migration root ID");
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
}
