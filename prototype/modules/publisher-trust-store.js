import { KernelError } from "./contracts.js";

const ID = /^[a-z][a-z0-9._-]{1,63}$/;
const USAGES = new Set(["bap", "system-extension", "kernel-module", "migration"]);
const PREFIX = "security/publishers/";
const LOCK_PREFIX = "security/publishers/locks/";

function decodeBase64(value) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new KernelError("EINVAL", "Publisher public key must be canonical base64 SPKI");
  }
  const bytes = typeof atob === "function"
    ? Uint8Array.from(atob(value), char => char.charCodeAt(0))
    : new Uint8Array(Buffer.from(value, "base64"));
  if (typeof btoa === "function") {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    if (btoa(binary) !== value) throw new KernelError("EINVAL", "Publisher public key base64 is not canonical");
  } else if (Buffer.from(bytes).toString("base64") !== value) {
    throw new KernelError("EINVAL", "Publisher public key base64 is not canonical");
  }
  return bytes;
}

function decodeHex(value) {
  if (typeof value !== "string" || !/^(?:[a-f0-9]{2}){64}$/i.test(value)) {
    throw new KernelError("E_INTEGRITY", "Publisher signature must be 64-byte hexadecimal Ed25519 data");
  }
  return Uint8Array.from(value.match(/.{2}/g), pair => parseInt(pair, 16));
}

function validateIdentity(publisher, keyId) {
  if (typeof publisher !== "string" || !ID.test(publisher) ||
      typeof keyId !== "string" || !ID.test(keyId)) {
    throw new KernelError("EINVAL", "Publisher and key ID must be stable lowercase ASCII identifiers");
  }
}

function normalizeUsages(usages) {
  if (!Array.isArray(usages) || usages.length < 1 || usages.length > USAGES.size ||
      usages.some(usage => typeof usage !== "string" || !USAGES.has(usage))) {
    throw new KernelError("EINVAL", "Publisher key usages are missing or unsupported");
  }
  return Object.freeze([...new Set(usages)].sort());
}

function snapshot(record) {
  return Object.freeze({
    publisher: record.publisher,
    keyId: record.keyId,
    fingerprint: record.fingerprint,
    usages: Object.freeze([...record.usages]),
    status: record.status,
    enrolledAt: record.enrolledAt,
    revokedAt: record.revokedAt ?? null,
    revocationReason: record.revocationReason ?? null
  });
}

/**
 * Durable, deny-by-default publisher trust registry.
 *
 * The registry stores public Ed25519 SPKI keys only. Publisher IDs and key IDs are
 * immutable identifiers: a revoked key ID can never be re-enrolled. Rotation
 * creates a new key record and revokes the previous key in one fenced commit.
 */
export class PublisherTrustStore {
  #storage;
  #authorize;
  #audit;
  #crypto;
  #prefix;

  constructor({
    storage,
    authorize,
    audit = async () => {},
    cryptoProvider = globalThis.baklavaCrypto || globalThis.crypto,
    prefix = PREFIX
  } = {}) {
    if (!storage || typeof storage.get !== "function" ||
        typeof storage.list !== "function" || typeof storage.acquireLease !== "function" ||
        typeof storage.getOrCreateCryptoKey !== "function" ||
        typeof authorize !== "function" || typeof audit !== "function" ||
        typeof cryptoProvider?.subtle?.importKey !== "function" ||
        typeof cryptoProvider?.subtle?.verify !== "function" ||
        typeof cryptoProvider?.subtle?.digest !== "function") {
      throw new TypeError("PublisherTrustStore requires durable storage, authorization, audit and Ed25519 crypto");
    }
    if (typeof prefix !== "string" || !/^[a-z0-9._/-]{1,80}$/i.test(prefix)) {
      throw new TypeError("Invalid publisher trust namespace");
    }
    this.#storage = storage;
    this.#authorize = authorize;
    this.#audit = audit;
    this.#crypto = cryptoProvider;
    this.#prefix = prefix.endsWith("/") ? prefix : prefix + "/";
  }

  #key(publisher, keyId) {
    return this.#prefix + publisher + "/" + keyId;
  }

  async #authorized(actor, operation) {
    await this.#authorize(actor, "system-api.publishers.manage", { operation });
  }

  async #withPublisherLease(publisher, callback) {
    const lease = await this.#storage.acquireLease(LOCK_PREFIX + publisher, {
      ttlMs: 15000,
      cryptoProvider: this.#crypto
    });
    try {
      return await callback(lease);
    } finally {
      await lease.release().catch(() => {});
    }
  }

  async #sealRecord(record) {
    const { seal: _previousSeal, ...body } = record;
    const key = await this.#storage.getOrCreateCryptoKey("security/publisher-trust-hmac-v1", this.#crypto);
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, bytes));
    const seal = [...signature].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return { ...body, seal };
  }

  async #verifyRecord(record) {
    if (!record || typeof record !== "object" || typeof record.seal !== "string" ||
        !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const { seal, ...body } = record;
    const key = await this.#storage.getOrCreateCryptoKey("security/publisher-trust-hmac-v1", this.#crypto);
    const signature = Uint8Array.from(seal.match(/.{2}/g), pair => parseInt(pair, 16));
    return this.#crypto.subtle.verify(
      "HMAC", key, signature, new TextEncoder().encode(JSON.stringify(body))
    );
  }

  async #buildRecord({ publisher, keyId, publicKeySpki, usages }) {
    validateIdentity(publisher, keyId);
    const normalizedUsages = normalizeUsages(usages);
    const encodedKey = decodeBase64(publicKeySpki);
    try {
      await this.#crypto.subtle.importKey("spki", encodedKey, { name: "Ed25519" }, false, ["verify"]);
    } catch {
      throw new KernelError("EINVAL", "Publisher key is not a valid Ed25519 SPKI public key");
    }
    const fingerprintBytes = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", encodedKey));
    const fingerprint = [...fingerprintBytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return Object.freeze({
      schema: "publisher-key-v1",
      publisher,
      keyId,
      publicKeySpki,
      fingerprint,
      usages: normalizedUsages,
      status: "active",
      enrolledAt: new Date().toISOString(),
      revokedAt: null,
      revocationReason: null
    });
  }

  async enroll(actor, input) {
    await this.#authorized(actor, "publisher.enroll");
    const record = await this.#sealRecord(await this.#buildRecord(input));
    return this.#withPublisherLease(record.publisher, async lease => {
      const key = this.#key(record.publisher, record.keyId);
      const existing = await this.#storage.get(key);
      if (existing) throw new KernelError("EEXIST", "Publisher key ID is already enrolled and cannot be reused");
      await lease.commit([{ type: "put", key, value: record }]);
      let auditRecorded = true;
      try {
        await this.#audit(actor, "publisher.key.enroll", snapshot(record));
      } catch {
        auditRecorded = false;
      }
      return Object.freeze({ ...snapshot(record), auditRecorded });
    });
  }

  async revoke(actor, publisher, keyId, reason = "revoked_by_authorized_operator") {
    await this.#authorized(actor, "publisher.revoke");
    validateIdentity(publisher, keyId);
    if (typeof reason !== "string" || !reason.trim() || reason.length > 240) {
      throw new KernelError("EINVAL", "Publisher revocation reason must be 1..240 characters");
    }
    return this.#withPublisherLease(publisher, async lease => {
      const key = this.#key(publisher, keyId);
      const current = await this.#storage.get(key);
      if (!current) throw new KernelError("ENOENT", "Publisher key is not enrolled");
      if (!await this.#verifyRecord(current)) {
        throw new KernelError("E_INTEGRITY", "Publisher trust record HMAC verification failed");
      }
      if (current.status === "revoked") return snapshot(current);
      const next = await this.#sealRecord({
        ...current,
        status: "revoked",
        revokedAt: new Date().toISOString(),
        revocationReason: reason.trim()
      });
      await lease.commit([{ type: "put", key, value: next }]);
      let auditRecorded = true;
      try {
        await this.#audit(actor, "publisher.key.revoke", snapshot(next));
      } catch {
        auditRecorded = false;
      }
      return Object.freeze({ ...snapshot(next), auditRecorded });
    });
  }

  async rotate(actor, { publisher, oldKeyId, newKeyId, publicKeySpki, usages, reason = "key_rotation" } = {}) {
    await this.#authorized(actor, "publisher.rotate");
    validateIdentity(publisher, oldKeyId);
    validateIdentity(publisher, newKeyId);
    if (oldKeyId === newKeyId) throw new KernelError("EINVAL", "Key rotation requires a new key ID");
    if (typeof reason !== "string" || !reason.trim() || reason.length > 240) {
      throw new KernelError("EINVAL", "Publisher rotation reason must be 1..240 characters");
    }
    const nextRecord = await this.#sealRecord(
      await this.#buildRecord({ publisher, keyId: newKeyId, publicKeySpki, usages })
    );
    return this.#withPublisherLease(publisher, async lease => {
      const oldKey = this.#key(publisher, oldKeyId);
      const newKey = this.#key(publisher, newKeyId);
      const previous = await this.#storage.get(oldKey);
      if (!previous || previous.status !== "active") {
        throw new KernelError("ESTALE", "Previous publisher key is missing or already revoked");
      }
      if (!await this.#verifyRecord(previous)) {
        throw new KernelError("E_INTEGRITY", "Previous publisher trust record HMAC verification failed");
      }
      if (await this.#storage.get(newKey)) {
        throw new KernelError("EEXIST", "New publisher key ID is already used");
      }
      const revoked = await this.#sealRecord({
        ...previous,
        status: "revoked",
        revokedAt: new Date().toISOString(),
        revocationReason: reason.trim()
      });
      await lease.commit([
        { type: "put", key: oldKey, value: revoked },
        { type: "put", key: newKey, value: nextRecord }
      ]);
      let auditRecorded = true;
      try {
        await this.#audit(actor, "publisher.key.rotate", {
          previous: snapshot(revoked),
          current: snapshot(nextRecord)
        });
      } catch {
        auditRecorded = false;
      }
      return Object.freeze({
        previous: snapshot(revoked),
        current: snapshot(nextRecord),
        auditRecorded
      });
    });
  }

  async list(actor, { publisher = null, status = null } = {}) {
    await this.#authorized(actor, "publisher.list");
    if (publisher !== null && (typeof publisher !== "string" || !ID.test(publisher))) {
      throw new KernelError("EINVAL", "Invalid publisher filter");
    }
    if (status !== null && !["active", "revoked"].includes(status)) {
      throw new KernelError("EINVAL", "Invalid publisher status filter");
    }
    const prefix = publisher ? this.#key(publisher, "") : this.#prefix;
    const rows = await this.#storage.list(prefix);
    const records = rows.map(row => row.value);
    const results = [];
    for (const record of records) {
      if (record?.schema !== "publisher-key-v1") continue;
      if (!await this.#verifyRecord(record)) {
        throw new KernelError("E_INTEGRITY", "Publisher trust registry contains a modified record");
      }
      if (status === null || record.status === status) results.push(snapshot(record));
    }
    return Object.freeze(results);
  }

  async resolvePublicKey(publisher, keyId, usage) {
    validateIdentity(publisher, keyId);
    if (!USAGES.has(usage)) return null;
    const record = await this.#storage.get(this.#key(publisher, keyId));
    if (!record) return null;
    if (!await this.#verifyRecord(record)) {
      throw new KernelError("E_INTEGRITY", "Publisher trust record HMAC verification failed");
    }
    if (record.schema !== "publisher-key-v1" ||
        record.publisher !== publisher || record.keyId !== keyId ||
        record.status !== "active" || !Array.isArray(record.usages) ||
        !record.usages.includes(usage)) return null;
    return record.publicKeySpki;
  }

  async verifySystemExtension(packageRecord) {
    let envelope;
    try {
      envelope = JSON.parse(String(packageRecord?.signature || ""));
      if (envelope?.schema !== "baklava-system-extension-signature-v1" ||
          envelope.algorithm !== "Ed25519" ||
          envelope.digest !== packageRecord?.sha256 ||
          typeof envelope.publisher !== "string" || typeof envelope.key_id !== "string") return false;
      const encodedKey = await this.resolvePublicKey(
        envelope.publisher, envelope.key_id, "system-extension"
      );
      if (!encodedKey) return false;
      const keyBytes = decodeBase64(encodedKey);
      const publicKey = await this.#crypto.subtle.importKey(
        "spki", keyBytes, { name: "Ed25519" }, false, ["verify"]
      );
      const signature = decodeHex(envelope.signature);
      const message = new TextEncoder().encode([
        "baklava-system-extension-v1",
        envelope.publisher,
        envelope.key_id,
        envelope.digest
      ].join("\n"));
      return await this.#crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, message);
    } catch {
      return false;
    }
  }
}
