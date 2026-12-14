import { KernelError } from "./contracts.js";

const KEY = /^[a-z0-9][a-z0-9._:/-]{0,255}$/i;
const MAX_DEPTH = 48;
const MAX_ENTRIES = 100000;
const MAX_VALUE_BYTES = 64 * 1024 * 1024;
const LEASE_HANDLE_STATE = new WeakMap();

function cloneAndMeasure(value) {
  let entries = 0;
  let bytes = 0;
  const seen = new WeakSet();

  const visit = (item, depth = 0) => {
    entries += 1;
    if (entries > MAX_ENTRIES || depth > MAX_DEPTH) {
      throw new KernelError("E2BIG", "Durable state value exceeds structural limits");
    }
    if (item === null || item === undefined || typeof item === "boolean") {
      bytes += 4;
      return;
    }
    if (typeof item === "string") {
      bytes += new TextEncoder().encode(item).byteLength;
      return;
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new KernelError("EINVAL", "Durable state numbers must be finite");
      bytes += 8;
      return;
    }
    if (typeof item === "bigint") {
      bytes += item.toString().length;
      return;
    }
    if (typeof item !== "object") {
      throw new KernelError("EINVAL", "Durable state cannot persist functions, symbols or accessors");
    }
    if (seen.has(item)) throw new KernelError("EINVAL", "Durable state cannot contain cycles");
    seen.add(item);
    if (item instanceof ArrayBuffer) {
      bytes += item.byteLength;
    } else if (ArrayBuffer.isView(item)) {
      bytes += item.byteLength;
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child, depth + 1);
    } else {
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new KernelError("EINVAL", "Durable state accepts only structured-clone data");
      }
      const descriptors = Object.getOwnPropertyDescriptors(item);
      for (const [name, descriptor] of Object.entries(descriptors)) {
        if (!("value" in descriptor)) throw new KernelError("EINVAL", "Durable state does not persist accessors");
        if (["__proto__", "constructor", "prototype"].includes(name)) {
          throw new KernelError("EINVAL", "Durable state contains an unsafe property name");
        }
        bytes += new TextEncoder().encode(name).byteLength;
        visit(descriptor.value, depth + 1);
      }
    }
    seen.delete(item);
  };

  visit(value);
  if (bytes > MAX_VALUE_BYTES) throw new KernelError("E2BIG", "Durable state record exceeds 64 MiB");
  try {
    return structuredClone(value);
  } catch {
    throw new KernelError("EINVAL", "Durable state value cannot be structured-cloned");
  }
}

function normalizeOperations(operations) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 10000) {
    throw new KernelError("EINVAL", "Durable commit requires 1..10000 operations");
  }
  return operations.map(operation => {
    if (!operation || typeof operation !== "object" ||
        !["put", "delete"].includes(operation.type) ||
        typeof operation.key !== "string" || !KEY.test(operation.key)) {
      throw new KernelError("EINVAL", "Invalid durable state operation");
    }
    if (operation.type === "delete") return Object.freeze({ type: "delete", key: operation.key });
    return Object.freeze({
      type: "put",
      key: operation.key,
      value: cloneAndMeasure(operation.value)
    });
  });
}

export class MemoryDurableStateStore {
  #records = new Map();
  #cryptoKeys = new Map();
  #cryptoKeyPromises = new Map();
  #leases = new Map();
  #generation = 0;
  persistent = false;

  constructor(seed = []) {
    for (const [key, value] of seed) {
      if (typeof key !== "string" || !KEY.test(key)) throw new KernelError("EINVAL", "Invalid durable seed key");
      this.#records.set(key, cloneAndMeasure(value));
    }
  }

  get generation() { return this.#generation; }

  async get(key) {
    if (typeof key !== "string" || !KEY.test(key)) throw new KernelError("EINVAL", "Invalid durable key");
    return this.#records.has(key) ? cloneAndMeasure(this.#records.get(key)) : null;
  }

  async list(prefix = "") {
    if (typeof prefix !== "string" || prefix.length > 256) throw new KernelError("EINVAL", "Invalid durable prefix");
    return Object.freeze([...this.#records.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => Object.freeze({ key, value: cloneAndMeasure(value) })));
  }

  async count(prefix = "") {
    if (typeof prefix !== "string" || prefix.length > 256) throw new KernelError("EINVAL", "Invalid durable prefix");
    let total = 0;
    for (const key of this.#records.keys()) if (key.startsWith(prefix)) total += 1;
    return total;
  }

  async listKeys(prefix = "") {
    if (typeof prefix !== "string" || prefix.length > 256) throw new KernelError("EINVAL", "Invalid durable prefix");
    return Object.freeze([...this.#records.keys()].filter(key => key.startsWith(prefix)).sort());
  }

  async commit(operations) {
    const normalized = normalizeOperations(operations);
    const next = new Map(this.#records);
    for (const operation of normalized) {
      if (operation.type === "delete") next.delete(operation.key);
      else next.set(operation.key, operation.value);
    }
    this.#records = next;
    this.#generation += 1;
    return Object.freeze({ committed: true, generation: this.#generation, operations: normalized.length });
  }

  async commitWithLeases(leases, operations) {
    const normalized = normalizeOperations(operations);
    if (!Array.isArray(leases) || leases.length < 1 || leases.length > 256) {
      throw new KernelError("EINVAL", "A fenced commit requires 1..256 leases");
    }
    const states = leases.map(handle => LEASE_HANDLE_STATE.get(handle));
    if (states.some(state => !state || state.owner !== this) ||
        new Set(states.map(state => state.key)).size !== states.length) {
      throw new KernelError("EACCES", "Fenced commit contains an unknown, foreign or duplicate lease");
    }
    for (const state of states) {
      const current = this.#leases.get(state.key);
      if (!current || current.token !== state.token || current.expiresAt <= state.now()) {
        throw new KernelError("ELEASELOST", "At least one durable lease was lost before commit");
      }
    }
    const next = new Map(this.#records);
    for (const operation of normalized) {
      if (operation.type === "delete") next.delete(operation.key);
      else next.set(operation.key, operation.value);
    }
    this.#records = next;
    this.#generation += 1;
    return Object.freeze({
      committed: true,
      generation: this.#generation,
      operations: normalized.length,
      fenced: true,
      leaseCount: states.length
    });
  }

  async getOrCreateCryptoKey(key, cryptoProvider = globalThis.crypto) {
    if (typeof key !== "string" || !KEY.test(key)) throw new KernelError("EINVAL", "Invalid protected key name");
    if (!cryptoProvider?.subtle?.generateKey) throw new KernelError("ENOSYS", "WebCrypto key generation is unavailable");
    if (this.#cryptoKeys.has(key)) return this.#cryptoKeys.get(key);
    if (this.#cryptoKeyPromises.has(key)) return this.#cryptoKeyPromises.get(key);
    const pending = cryptoProvider.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign", "verify"]
    ).then(generated => {
      const existing = this.#cryptoKeys.get(key);
      if (existing) return existing;
      this.#cryptoKeys.set(key, generated);
      return generated;
    });
    this.#cryptoKeyPromises.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.#cryptoKeyPromises.get(key) === pending) this.#cryptoKeyPromises.delete(key);
    }
  }

  async acquireLease(key, { ttlMs = 30000, now = () => Date.now(), cryptoProvider = globalThis.crypto } = {}) {
    if (typeof key !== "string" || !KEY.test(key) || !Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 300000 ||
        typeof now !== "function" || typeof cryptoProvider?.getRandomValues !== "function") {
      throw new KernelError("EINVAL", "Invalid durable lease configuration");
    }
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(24));
    const token = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
    const current = this.#leases.get(key);
    if (current && current.expiresAt > now()) throw new KernelError("EBUSY", "Durable lease is already held");
    const lease = { key, token, expiresAt: now() + ttlMs };
    this.#leases.set(key, lease);
    return this.#memoryLeaseHandle(key, token, ttlMs, now);
  }

  #memoryLeaseHandle(key, token, ttlMs, now) {
    const handle = Object.freeze({
      renew: async () => {
        const current = this.#leases.get(key);
        if (!current || current.token !== token || current.expiresAt <= now()) {
          throw new KernelError("ELEASELOST", "Durable lease ownership was lost");
        }
        current.expiresAt = now() + ttlMs;
        return Object.freeze({ expiresAt: current.expiresAt });
      },
      commit: operations => this.commitWithLeases([handle], operations),
      release: async () => {
        const current = this.#leases.get(key);
        if (current?.token === token) this.#leases.delete(key);
        return true;
      }
    });
    LEASE_HANDLE_STATE.set(handle, { owner: this, key, token, now });
    return handle;
  }

  async clear(prefix = "") {
    const keys = [...this.#records.keys()].filter(key => key.startsWith(prefix));
    if (!keys.length) return Object.freeze({ committed: true, generation: this.#generation, operations: 0 });
    return this.commit(keys.map(key => ({ type: "delete", key })));
  }

  async clearAll() {
    const records = this.#records.size;
    const cryptoKeys = this.#cryptoKeys.size;
    const leases = this.#leases.size;
    this.#records.clear();
    this.#cryptoKeys.clear();
    this.#cryptoKeyPromises.clear();
    this.#leases.clear();
    this.#generation++;
    return Object.freeze({
      committed: true, generation: this.#generation,
      records, cryptoKeys, leases, durability: "memory"
    });
  }
}

export class IndexedDbDurableStateStore {
  #indexedDB;
  #dbName;
  #storeName;
  #keyStoreName;
  #leaseStoreName;
  #version;
  #dbPromise = null;
  persistent = true;

  constructor({
    indexedDB = globalThis.indexedDB,
    dbName = "baklava-kernel-state-v1",
    storeName = "records",
    keyStoreName = "cryptoKeys",
    leaseStoreName = "leases",
    version = 3
  } = {}) {
    if (!indexedDB || typeof indexedDB.open !== "function") {
      throw new KernelError("ENOSYS", "IndexedDB is unavailable");
    }
    if (typeof dbName !== "string" || !/^[a-z0-9._-]{1,80}$/i.test(dbName) ||
        typeof storeName !== "string" || !/^[a-z0-9._-]{1,80}$/i.test(storeName) ||
        typeof keyStoreName !== "string" || !/^[a-z0-9._-]{1,80}$/i.test(keyStoreName) ||
        typeof leaseStoreName !== "string" || !/^[a-z0-9._-]{1,80}$/i.test(leaseStoreName) ||
        !Number.isInteger(version) || version < 1) {
      throw new KernelError("EINVAL", "Invalid durable IndexedDB configuration");
    }
    this.#indexedDB = indexedDB;
    this.#dbName = dbName;
    this.#storeName = storeName;
    this.#keyStoreName = keyStoreName;
    this.#leaseStoreName = leaseStoreName;
    this.#version = version;
  }

  async get(key) {
    if (typeof key !== "string" || !KEY.test(key)) throw new KernelError("EINVAL", "Invalid durable key");
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#storeName, "readonly");
      const request = transaction.objectStore(this.#storeName).get(key);
      request.onsuccess = () => resolve(request.result ? cloneAndMeasure(request.result.value) : null);
      request.onerror = () => reject(new KernelError("EIO", "IndexedDB read failed: " + request.error?.message));
      transaction.onabort = () => reject(new KernelError("EIO", "IndexedDB read transaction aborted"));
    });
  }

  async list(prefix = "") {
    if (typeof prefix !== "string" || prefix.length > 256) throw new KernelError("EINVAL", "Invalid durable prefix");
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#storeName, "readonly");
      const store = transaction.objectStore(this.#storeName);
      // Records are keyed by their full durable key. Use the primary-key range
      // so recovery reads only the requested namespace instead of cloning every
      // package, audit entry and user file on every boot.
      const range = prefix && typeof globalThis.IDBKeyRange?.bound === "function"
        ? globalThis.IDBKeyRange.bound(prefix, prefix + "\uffff", false, false)
        : undefined;
      const request = range ? store.getAll(range) : store.getAll();
      request.onsuccess = () => {
        const rows = request.result
          .filter(row => typeof row?.key === "string" && row.key.startsWith(prefix))
          .sort((a, b) => a.key.localeCompare(b.key))
          .map(row => Object.freeze({ key: row.key, value: cloneAndMeasure(row.value) }));
        resolve(Object.freeze(rows));
      };
      request.onerror = () => reject(new KernelError("EIO", "IndexedDB list failed: " + request.error?.message));
      transaction.onabort = () => reject(new KernelError("EIO", "IndexedDB list transaction aborted"));
    });
  }

  async count(prefix = "") {
    if (typeof prefix !== "string" || prefix.length > 256) throw new KernelError("EINVAL", "Invalid durable prefix");
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#storeName, "readonly");
      const store = transaction.objectStore(this.#storeName);
      const range = prefix && typeof globalThis.IDBKeyRange?.bound === "function"
        ? globalThis.IDBKeyRange.bound(prefix, prefix + String.fromCharCode(0xFFFF), false, false)
        : undefined;
      if (range && typeof store.count === "function") {
        const request = store.count(range);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new KernelError("EIO", "IndexedDB count failed: " + request.error?.message));
      } else {
        const request = store.getAllKeys();
        request.onsuccess = () => resolve(request.result.filter(key =>
          typeof key === "string" && key.startsWith(prefix)
        ).length);
        request.onerror = () => reject(new KernelError("EIO", "IndexedDB count fallback failed: " + request.error?.message));
      }
      transaction.onabort = () => reject(new KernelError("EIO", "IndexedDB count transaction aborted"));
    });
  }

  async listKeys(prefix = "") {
    if (typeof prefix !== "string" || prefix.length > 256) throw new KernelError("EINVAL", "Invalid durable prefix");
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#storeName, "readonly");
      const store = transaction.objectStore(this.#storeName);
      const range = prefix && typeof globalThis.IDBKeyRange?.bound === "function"
        ? globalThis.IDBKeyRange.bound(prefix, prefix + "\uffff", false, false)
        : undefined;
      const request = range ? store.getAllKeys(range) : store.getAllKeys();
      request.onsuccess = () => resolve(Object.freeze(request.result
        .filter(key => typeof key === "string" && key.startsWith(prefix))
        .sort()));
      request.onerror = () => reject(new KernelError("EIO", "IndexedDB key listing failed: " + request.error?.message));
      transaction.onabort = () => reject(new KernelError("EIO", "IndexedDB key listing transaction aborted"));
    });
  }

  async commit(operations) {
    const normalized = normalizeOperations(operations);
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#storeName, "readwrite", { durability: "strict" });
      const store = transaction.objectStore(this.#storeName);
      for (const operation of normalized) {
        if (operation.type === "delete") store.delete(operation.key);
        else store.put({ key: operation.key, value: operation.value });
      }
      transaction.oncomplete = () => resolve(Object.freeze({
        committed: true,
        operations: normalized.length,
        durability: "strict"
      }));
      transaction.onerror = () => reject(new KernelError("EIO", "IndexedDB commit failed: " + transaction.error?.message));
      transaction.onabort = () => reject(new KernelError("EIO", "IndexedDB transaction aborted: " + transaction.error?.message));
    });
  }

  async getOrCreateCryptoKey(key, cryptoProvider = globalThis.crypto) {
    if (typeof key !== "string" || !KEY.test(key)) throw new KernelError("EINVAL", "Invalid protected key name");
    if (!cryptoProvider?.subtle?.generateKey) throw new KernelError("ENOSYS", "WebCrypto key generation is unavailable");
    const generated = await cryptoProvider.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign", "verify"]
    );
    const validateKey = value => {
      if (!value || value.type !== "secret" || value.extractable !== false ||
          value.algorithm?.name !== "HMAC" ||
          !Array.isArray(value.usages) ||
          !value.usages.includes("sign") || !value.usages.includes("verify")) {
        throw new KernelError("EKEYREJECTED", "Persistent HMAC snapshots require a non-extractable native CryptoKey");
      }
      return value;
    };
    validateKey(generated);
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#keyStoreName, "readwrite");
      const store = transaction.objectStore(this.#keyStoreName);
      let result = generated;
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result?.key) result = validateKey(request.result.key);
        else store.put({ id: key, key: generated });
      };
      request.onerror = () => reject(new KernelError("EIO", "IndexedDB protected key read failed"));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(new KernelError("EIO", "IndexedDB protected key transaction failed"));
      transaction.onabort = () => reject(new KernelError("EIO", "IndexedDB protected key transaction aborted"));
    });
  }

  async acquireLease(key, { ttlMs = 30000, now = () => Date.now(), cryptoProvider = globalThis.crypto } = {}) {
    if (typeof key !== "string" || !KEY.test(key) || !Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 300000 ||
        typeof now !== "function" || typeof cryptoProvider?.getRandomValues !== "function") {
      throw new KernelError("EINVAL", "Invalid durable lease configuration");
    }
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(24));
    const token = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
    const db = await this.#open();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#leaseStoreName, "readwrite");
      const store = transaction.objectStore(this.#leaseStoreName);
      let conflict = false;
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result && request.result.expiresAt > now()) {
          conflict = true;
          transaction.abort();
          return;
        }
        store.put({ key, token, expiresAt: now() + ttlMs });
      };
      request.onerror = () => reject(new KernelError("EIO", "Durable lease lookup failed"));
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(new KernelError("EIO", "Durable lease transaction failed"));
      transaction.onabort = () => reject(new KernelError(conflict ? "EBUSY" : "EIO", conflict ? "Durable lease is already held" : "Durable lease transaction aborted"));
    });
    const handle = Object.freeze({
      renew: () => this.#updateLease(key, token, ttlMs, now, false),
      commit: operations => this.commitWithLeases([handle], operations),
      release: () => this.#updateLease(key, token, ttlMs, now, true)
    });
    LEASE_HANDLE_STATE.set(handle, { owner: this, key, token, now });
    return handle;
  }

  async commitWithLeases(leases, operations) {
    const normalized = normalizeOperations(operations);
    if (!Array.isArray(leases) || leases.length < 1 || leases.length > 256) {
      throw new KernelError("EINVAL", "A fenced commit requires 1..256 leases");
    }
    const states = leases.map(handle => LEASE_HANDLE_STATE.get(handle));
    if (states.some(state => !state || state.owner !== this) ||
        new Set(states.map(state => state.key)).size !== states.length) {
      throw new KernelError("EACCES", "Fenced commit contains an unknown, foreign or duplicate lease");
    }
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(
        [this.#storeName, this.#leaseStoreName], "readwrite", { durability: "strict" }
      );
      const leaseStore = transaction.objectStore(this.#leaseStoreName);
      let remaining = states.length;
      let lost = false;
      let failed = false;
      const verified = new Set();
      const apply = () => {
        if (failed || lost || remaining !== 0) return;
        const records = transaction.objectStore(this.#storeName);
        for (const operation of normalized) {
          if (operation.type === "delete") records.delete(operation.key);
          else records.put({ key: operation.key, value: operation.value });
        }
      };
      for (const state of states) {
        const request = leaseStore.get(state.key);
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.token !== state.token || current.expiresAt <= state.now()) {
            lost = true;
            failed = true;
            transaction.abort();
            return;
          }
          verified.add(state.key);
          remaining -= 1;
          apply();
        };
        request.onerror = () => {
          failed = true;
          transaction.abort();
        };
      }
      transaction.oncomplete = () => resolve(Object.freeze({
        committed: true,
        operations: normalized.length,
        durability: "strict",
        fenced: true,
        leaseCount: states.length
      }));
      transaction.onerror = () => reject(new KernelError("EIO", "Fenced durable commit failed"));
      transaction.onabort = () => reject(new KernelError(
        lost ? "ELEASELOST" : "EIO",
        lost ? "At least one durable lease was lost before commit" : "Fenced durable transaction aborted"
      ));
    });
  }

  async #updateLease(key, token, ttlMs, now, release) {
    const db = await this.#open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.#leaseStoreName, "readwrite");
      const store = transaction.objectStore(this.#leaseStoreName);
      let lost = false;
      const request = store.get(key);
      request.onsuccess = () => {
        const current = request.result;
        if (!current || current.token !== token || current.expiresAt <= now()) {
          lost = true;
          transaction.abort();
          return;
        }
        if (release) store.delete(key);
        else store.put({ key, token, expiresAt: now() + ttlMs });
      };
      request.onerror = () => reject(new KernelError("EIO", "Durable lease update lookup failed"));
      transaction.oncomplete = () => resolve(release ? true : Object.freeze({ expiresAt: now() + ttlMs }));
      transaction.onerror = () => reject(new KernelError("EIO", "Durable lease update failed"));
      transaction.onabort = () => reject(new KernelError(lost ? "ELEASELOST" : "EIO", lost ? "Durable lease ownership was lost" : "Durable lease update aborted"));
    });
  }

  async clear(prefix = "") {
    const rows = await this.list(prefix);
    if (!rows.length) return Object.freeze({ committed: true, operations: 0, durability: "strict" });
    return this.commit(rows.map(row => ({ type: "delete", key: row.key })));
  }

  async clearAll() {
    const db = await this.#open();
    const names = [this.#storeName, this.#keyStoreName, this.#leaseStoreName]
      .filter(name => db.objectStoreNames.contains(name));
    if (!names.length) {
      db.close();
      this.#dbPromise = null;
      return Object.freeze({ committed: true, stores: 0, durability: "strict" });
    }
    return await new Promise((resolve, reject) => {
      let transaction;
      try {
        transaction = db.transaction(names, "readwrite");
        for (const name of names) transaction.objectStore(name).clear();
      } catch (error) {
        reject(new KernelError("EIO", "Durable full reset could not clear every store: " + error?.message));
        return;
      }
      transaction.oncomplete = () => {
        db.close();
        this.#dbPromise = null;
        resolve(Object.freeze({ committed: true, stores: names.length, durability: "strict" }));
      };
      transaction.onerror = () => reject(new KernelError("EIO", "Durable full reset transaction failed"));
      transaction.onabort = () => reject(new KernelError("EIO", "Durable full reset transaction aborted"));
    });
  }

  async close() {
    if (!this.#dbPromise) return;
    const db = await this.#dbPromise.catch(() => null);
    db?.close();
    this.#dbPromise = null;
  }

  #open() {
    if (this.#dbPromise) return this.#dbPromise;
    this.#dbPromise = new Promise((resolve, reject) => {
      const request = this.#indexedDB.open(this.#dbName, this.#version);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.#storeName)) {
          db.createObjectStore(this.#storeName, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(this.#keyStoreName)) {
          db.createObjectStore(this.#keyStoreName, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(this.#leaseStoreName)) {
          db.createObjectStore(this.#leaseStoreName, { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.#dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        this.#dbPromise = null;
        reject(new KernelError("EIO", "IndexedDB open failed: " + request.error?.message));
      };
      request.onblocked = () => reject(new KernelError("EBUSY", "IndexedDB upgrade is blocked by another runtime"));
    });
    return this.#dbPromise;
  }
}

export function createDurableStateStore(options = {}) {
  const indexedDB = options.indexedDB ?? globalThis.indexedDB;
  if (indexedDB && typeof indexedDB.open === "function") {
    return new IndexedDbDurableStateStore({ ...options, indexedDB });
  }
  return new MemoryDurableStateStore();
}
