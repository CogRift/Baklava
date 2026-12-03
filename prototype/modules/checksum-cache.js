import { KernelError, toBytes } from "./contracts.js";

export async function sha256Hex(value, cryptoProvider = globalThis.crypto) {
  const digest = await cryptoProvider.subtle.digest("SHA-256", toBytes(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export class ChecksumCache {
  #services;
  #crypto;
  #entries = new Map();
  #maxBytes;
  #clock = 0;

  constructor(systemServices, cryptoProvider = globalThis.crypto, { maxBytes = 32 * 1024 * 1024 } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("maxBytes must be a positive safe integer");
    this.#services = systemServices;
    this.#crypto = cryptoProvider;
    this.#maxBytes = maxBytes;
  }

  get maxBytes() { return this.#maxBytes; }

  async digest(value) { return sha256Hex(value, this.#crypto); }

  status({ prefix = null } = {}) {
    const entries = [...this.#entries.values()].filter(entry =>
      prefix === null || entry.logicalKey.startsWith(prefix)
    );
    const unique = new Map();
    for (const entry of entries) unique.set(entry.sha256, entry.bytes);
    return {
      entries: entries.length,
      objects: unique.size,
      usedBytes: [...unique.values()].reduce((sum, size) => sum + size, 0),
      maxBytes: this.#maxBytes
    };
  }

  async put(logicalKey, value) {
    if (typeof logicalKey !== "string" || !logicalKey) throw new TypeError("logicalKey required");
    const content = toBytes(value);
    if (content.byteLength > this.#maxBytes) throw new KernelError("EFBIG", "Object exceeds cache quota");
    const sha = await this.digest(content);
    const keyHash = await this.digest(logicalKey);
    const previous = this.#entries.get(keyHash);
    await this.#services.cachePut(sha, content);
    await this.#services.cacheIndexSet(keyHash, sha);
    this.#entries.set(keyHash, { logicalKey, sha256: sha, bytes: content.byteLength, lastUsed: ++this.#clock });
    if (previous && previous.sha256 !== sha && ![...this.#entries.values()].some(entry => entry.sha256 === previous.sha256)) {
      await this.#services.cacheDelete(previous.sha256);
    }
    await this.#enforceQuota();
    return { path: "/cache/raw/" + sha, sha256: sha, bytes: content.byteLength };
  }

  async get(logicalKey) {
    const keyHash = await this.digest(logicalKey);
    const sha = await this.#services.cacheIndexGet(keyHash);
    if (!sha) throw new KernelError("ENOENT", "Cache miss: " + logicalKey);
    const content = await this.#services.cacheRead(sha);
    const actual = await this.digest(content);
    if (actual !== sha) {
      await this.#services.cacheIntegrityFailure(logicalKey, sha, actual);
      throw new KernelError("E_INTEGRITY", "Cached blob checksum mismatch");
    }
    const previous = this.#entries.get(keyHash);
    this.#entries.set(keyHash, {
      logicalKey, sha256: sha, bytes: content.byteLength, lastUsed: ++this.#clock
    });
    if (!previous) await this.#enforceQuota();
    return content;
  }

  async #enforceQuota() {
    const used = () => {
      const unique = new Map();
      for (const item of this.#entries.values()) unique.set(item.sha256, item.bytes);
      return [...unique.values()].reduce((sum, size) => sum + size, 0);
    };
    while (used() > this.#maxBytes && this.#entries.size) {
      const [keyHash, oldest] = [...this.#entries.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      this.#entries.delete(keyHash);
      await this.#services.cacheIndexDelete(keyHash);
      if (![...this.#entries.values()].some(entry => entry.sha256 === oldest.sha256)) {
        await this.#services.cacheDelete(oldest.sha256);
      }
    }
  }

  async gc() {
    const [all, referenced] = await Promise.all([
      this.#services.cacheList(), this.#services.cacheListReferenced()
    ]);
    const live = new Set(referenced);
    const removed = [];
    for (const path of all) {
      const sha = path.slice("/cache/raw/".length);
      if (!live.has(sha)) {
        await this.#services.cacheDelete(sha);
        removed.push(sha);
      }
    }
    return removed;
  }
}
