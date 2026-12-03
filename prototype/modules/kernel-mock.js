import { KernelRouter } from "./dynarouter.js";
import { validateBapManifest, compareBapVersions } from "./bap-manifest-validator.js";
import {
  APP_PERMISSION_IDS, PRIV_APP_PERMISSION_IDS, REQUESTABLE_PERMISSION_IDS, findAppPermission
} from "./permissions-catalog.js";
import { PRIV_APP_MANIFESTS } from "./priv-app-manifests.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const UI_AUTHORITY = Symbol("trusted-permissions-ui");
const SYSTEM_AUTHORITY = Symbol("mock-kernel-system-services");
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const TRUSTED_BAP_PUBLISHERS = new Map([
  ["baklava-dev-local", "MCowBQYDK2VwAyEA1Uepmnkm9SK4TC4Dwjevf80/B/JxJyuE6AJAwb2cYeo="]
]);

function decodeBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function decodeHex(value) {
  if (typeof value !== "string" || !/^(?:[a-f0-9]{2})+$/i.test(value)) {
    throw new KernelError("E_INTEGRITY", "Invalid signature encoding");
  }
  return Uint8Array.from(value.match(/.{2}/g), byte => parseInt(byte, 16));
}

import { KernelError } from "./contracts.js";
import { readBapArchive, packageSignaturePayload, normalizeBapPath } from "./bap-archive.js";
export { KernelError };

function bytes(value) {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value === "string") return encoder.encode(value);
  throw new TypeError("FS values must be strings, ArrayBuffer or Uint8Array");
}

function text(value) {
  return decoder.decode(value);
}

export function normalizeFsPath(input) {
  if (typeof input !== "string" || !input.startsWith("/") || input.includes("\\")) {
    throw new KernelError("EINVAL", "FS path must be absolute and use forward slashes");
  }
  const raw = input.split("/");
  if (raw.some(part => part === ".." || part === ".")) {
    throw new KernelError("EACCES", "Path traversal is forbidden");
  }
  const parts = raw.filter(Boolean);
  if (parts.some(part => part.includes("\0"))) throw new KernelError("EINVAL");
  return "/" + parts.join("/");
}

function scopedOwner(path, root) {
  const match = path.match(new RegExp("^/" + root + "/([^/]+)/([^/]+)(?:/|$)"));
  return match ? { uid: match[1], appId: match[2] } : null;
}

function principalKey(session) {
  return session.uid + ":" + session.appId;
}

function permissionAllowedForApp(app, capability) {
  if (APP_PERMISSION_IDS.includes(capability)) return true;
  return app?.namespace === "priv-app" && PRIV_APP_PERMISSION_IDS.includes(capability);
}

function permissionAllowedForSession(session, app, capability) {
  if (APP_PERMISSION_IDS.includes(capability)) return true;
  return Boolean(session?.isPrivApp === true && app?.namespace === "priv-app" &&
    PRIV_APP_PERMISSION_IDS.includes(capability));
}

function normalizeGrantScope(capability, scope = {}) {
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) {
    throw new KernelError("EINVAL", "Permission scope must be an object");
  }
  if (capability === "network.egress") {
    let origin;
    try { origin = new URL(scope.origin).origin; }
    catch { throw new KernelError("EINVAL", "network.egress requires an exact HTTPS origin"); }
    if (!String(scope.origin).startsWith("https://") || origin !== scope.origin) {
      throw new KernelError("EINVAL", "network.egress scope must be an exact HTTPS origin");
    }
    const methods = [...new Set(scope.methods || ["GET"])].map(method => String(method).toUpperCase());
    if (!methods.length || methods.some(method => !["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method))) {
      throw new KernelError("EINVAL", "Invalid network method scope");
    }
    return { origin, methods };
  }
  if (capability === "network.configure" && Object.keys(scope).length) {
    throw new KernelError("EINVAL", "network.configure does not accept a scope");
  }
  const descriptor = findAppPermission(capability);
  if (descriptor?.mockable) {
    if (!Object.keys(scope).length) return {};
    if (Object.keys(scope).some(key => !["mode", "mockId"].includes(key)) ||
        scope.mode !== "mock" || typeof scope.mockId !== "string" ||
        !descriptor.mockIds?.includes(scope.mockId)) {
      throw new KernelError("EINVAL", "Mock permission scope must reference a supported fixture");
    }
    return { mode: "mock", mockId: scope.mockId };
  }
  if (capability === "files.user.read" || capability === "files.user.write") {
    const expectedMode = capability === "files.user.read" ? "read" : "write";
    if (scope.path !== "app-data" || scope.mode !== expectedMode ||
        Object.keys(scope).some(key => !["path", "mode"].includes(key))) {
      throw new KernelError("EINVAL", "App filesystem permissions require the exact app-data scope and access mode");
    }
  }
  if (descriptor?.scoped) {
    const allowed = new Set(["path", "mode", "io", "position"]);
    if (Object.keys(scope).some(key => !allowed.has(key))) {
      throw new KernelError("EINVAL", "Permission scope contains an unsupported field");
    }
    if (typeof scope.path !== "string" || !scope.path.trim() ||
        scope.path.length > 256 || scope.path.includes("..") ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(scope.path)) {
      throw new KernelError("EINVAL", "Scoped permission requires a safe, exact path");
    }
    const normalized = { path: scope.path };
    if (scope.mode !== undefined) {
      if (typeof scope.mode !== "string" || !/^[a-z][a-z0-9._-]{0,47}$/i.test(scope.mode)) {
        throw new KernelError("EINVAL", "Invalid permission mode");
      }
      normalized.mode = scope.mode;
    }
    if (scope.io !== undefined) {
      if (!scope.io || typeof scope.io !== "object" || Array.isArray(scope.io) ||
          Object.keys(scope.io).some(key => !["in", "out"].includes(key))) {
        throw new KernelError("EINVAL", "Permission IO scope must declare only in/out");
      }
      const io = {};
      for (const direction of ["in", "out"]) {
        if (scope.io[direction] === undefined) continue;
        if (!Array.isArray(scope.io[direction]) || scope.io[direction].length > 32 ||
            scope.io[direction].some(item => typeof item !== "string" || !item.trim() || item.length > 128)) {
          throw new KernelError("EINVAL", "Invalid permission IO contract");
        }
        io[direction] = [...new Set(scope.io[direction])].sort();
      }
      normalized.io = io;
    }
    if (scope.position !== undefined) {
      if (!scope.position || typeof scope.position !== "object" || Array.isArray(scope.position) ||
          Object.keys(scope.position).some(key => !["x", "y"].includes(key)) ||
          Object.values(scope.position).some(value => !Number.isFinite(value))) {
        throw new KernelError("EINVAL", "Invalid permission position scope");
      }
      normalized.position = { ...scope.position };
    }
    return normalized;
  }
  if (Object.keys(scope).length) throw new KernelError("EINVAL", "This permission does not accept a scope");
  return {};
}

export class MockKernel {
  #crypto;
  #masterKeyPromise;
  #appRegistryKeyPromise;
  #grantKeyPromise;
  #userFsKeyPromise;
  #auditJournalKeyPromise;
  #auditJournalReadyPromise;
  #auditJournalQueue = Promise.resolve();
  #auditJournalPending = [];
  #auditJournalDrainScheduled = false;
  #auditJournalError = null;
  #auditJournalSequence = 0;
  #auditJournalHeadSeal = "0".repeat(64);
  #auditJournalRecovered = false;
  #earlyAuditEvents = [];
  #sessions = new WeakSet();
  #kernelSessions = new WeakSet();
  #revokedSessions = new WeakSet();
  #sessionsByApp = new Map();
  #files = new Map();
  #userFsMeta = new Map();
  #fifoStates = new Map();
  #grants = new Map();
  #pending = new Map();
  #audit = [];
  #fds = new Map();
  #compiled = new Map();
  #transformOperations = new Map();
  #installedApps = new Map();
  #appRegistrySeals = new Map();
  #durableStore;
  #publisherKeyResolver;
  #preinstalledAppIds = new Set();
  #preinstallSuppressed = new Set();
  #appRecoveryPromise;
  #grantRecoveryPromise;
  #fsRecoveryPromise;
  #router = null;
  #globalObjects = new Map();
  #localObjects = new Map();
  #gate = Promise.resolve();
  #nextSequence = 1;

  constructor({
    platformAnchor = false,
    cryptoProvider = globalThis.crypto,
    durableStore = null,
    preinstalledAppIds = [],
    privilegedAppManifests = PRIV_APP_MANIFESTS,
    publisherKeyResolver = null
  } = {}) {
    if (!cryptoProvider?.subtle) throw new Error("WebCrypto is required (use localhost or HTTPS)");
    this.#crypto = globalThis.crypto?.subtle?.sign ? globalThis.crypto : cryptoProvider;
    this.#durableStore = durableStore;
    this.#publisherKeyResolver = typeof publisherKeyResolver === "function" ? publisherKeyResolver : null;
    if (!Array.isArray(preinstalledAppIds) || preinstalledAppIds.some(id => typeof id !== "string" || !SAFE_ID.test(id))) {
      throw new KernelError("EINVAL", "Invalid trusted base-image application catalogue");
    }
    this.#preinstalledAppIds = new Set(preinstalledAppIds);
    if (!Array.isArray(privilegedAppManifests)) {
      throw new KernelError("EINVAL", "Trusted privileged-app manifest catalogue must be an array");
    }
    for (const manifest of privilegedAppManifests) {
      if (!manifest || !SAFE_ID.test(manifest.id || "") ||
          manifest.namespace !== "priv-app" || manifest.baseImage !== true ||
          typeof manifest.name !== "string" || !manifest.name.trim() ||
          typeof manifest.version !== "string" ||
          !Array.isArray(manifest.requested) ||
          manifest.requested.some(capability => !REQUESTABLE_PERMISSION_IDS.includes(capability)) ||
          new Set(manifest.requested).size !== manifest.requested.length ||
          !Array.isArray(manifest.bootstrapCapabilities || []) ||
          (manifest.bootstrapCapabilities || []).some(capability =>
            !manifest.requested.includes(capability) ||
            !(PRIV_APP_PERMISSION_IDS.includes(capability) || capability === "ui.design") ||
            findAppPermission(capability)?.dangerous === true) ||
          new Set(manifest.bootstrapCapabilities || []).size !== (manifest.bootstrapCapabilities || []).length ||
          (manifest.desktop !== undefined && typeof manifest.desktop !== "boolean") ||
          this.#installedApps.has(manifest.id)) {
        throw new KernelError("E_INTEGRITY", "Trusted privileged-app manifest is invalid or duplicated");
      }
      this.#installedApps.set(manifest.id, Object.freeze({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        requested: [...manifest.requested],
        bootstrapCapabilities: [...(manifest.bootstrapCapabilities || [])],
        desktop: manifest.desktop === true,
        provides: Object.freeze({ system_api: [] }),
        locales: null,
        entry: manifest.entry || "entry.js",
        icon: null,
        fileCount: 0,
        totalUncompressedBytes: 0,
        state: "installed",
        namespace: "priv-app",
        baseImage: true,
        trustedRole: manifest.role || "ui"
      }));
    }
    const createHmacKey = keyName => durableStore?.getOrCreateCryptoKey
      ? durableStore.getOrCreateCryptoKey(keyName, this.#crypto)
      : this.#crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    this.#masterKeyPromise = createHmacKey("security/mock-kernel-master-hmac-v1");
    this.#appRegistryKeyPromise = createHmacKey("security/app-registry-hmac-v1");
    this.#grantKeyPromise = createHmacKey("security/permission-grant-hmac-v1");
    this.#userFsKeyPromise = createHmacKey("security/user-fs-hmac-v1");
    this.#auditJournalKeyPromise = createHmacKey("security/audit-journal-hmac-v1");
    this.securityProfile = platformAnchor ? "full" : "limited";
    this.#files.set("/state/boot.json", bytes(JSON.stringify({
      security_profile: this.securityProfile,
      platform_monotonic_anchor: platformAnchor ? "mock-present" : null,
      profile_reason: platformAnchor ? "mock anchor enabled" : "platform monotonic anchor unavailable"
    }, null, 2)));
    // VisualGraph is persisted by the Kernel Durable State Store below; application code never touches browser storage.
    this.#auditJournalReadyPromise = this.#recoverAuditJournal().catch(error => {
      this.#auditJournalError = error instanceof KernelError
        ? error : new KernelError("E_AUDIT_INTEGRITY", String(error?.message || error));
      throw this.#auditJournalError;
    });
    this.#appRecoveryPromise = this.#auditJournalReadyPromise.then(() => this.#recoverInstalledApps());
    this.#grantRecoveryPromise = this.#appRecoveryPromise.then(() => this.#recoverAppGrants());
    this.#fsRecoveryPromise = this.#grantRecoveryPromise.then(() => this.#recoverUserFiles());
  }

  get ready() {
    return Promise.all([
      this.#auditJournalReadyPromise, this.#appRecoveryPromise,
      this.#grantRecoveryPromise, this.#fsRecoveryPromise
    ]);
  }

  get auditJournalStatus() {
    return Object.freeze({
      persistent: this.#durableStore?.persistent === true,
      ready: this.#auditJournalRecovered && !this.#auditJournalError,
      sequence: this.#auditJournalSequence,
      integrity: this.#auditJournalError ? "failed" : "verified",
      error: this.#auditJournalError?.code || null
    });
  }

  #auditJournalRecordKey(sequence) {
    return "security/audit/records/" + String(sequence).padStart(16, "0");
  }

  #auditJournalPayload(record) {
    return encoder.encode(JSON.stringify({
      schema: record.schema, sequence: record.sequence,
      type: record.type, appId: record.appId, uid: record.uid,
      detail: record.detail, timestamp: record.timestamp,
      previousSeal: record.previousSeal
    }));
  }

  async #auditJournalSeal(record) {
    const key = await this.#auditJournalKeyPromise;
    const signature = new Uint8Array(await this.#crypto.subtle.sign(
      "HMAC", key, this.#auditJournalPayload(record)
    ));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #recoverAuditJournal() {
    if (!this.#durableStore) {
      this.#auditJournalRecovered = true;
      this.#nextSequence = 1;
      return Object.freeze({ restored: 0, sequence: 0 });
    }
    const rows = await this.#durableStore.list("security/audit/records/");
    const head = await this.#durableStore.get("security/audit/head");
    let previousSeal = "0".repeat(64);
    let expectedSequence = 1;
    let restored = 0;
    for (const row of rows) {
      const record = row.value;
      if (!record || record.schema !== "audit-record-v1" ||
          record.sequence !== expectedSequence ||
          row.key !== this.#auditJournalRecordKey(expectedSequence) ||
          typeof record.type !== "string" || !/^[a-z0-9._-]{1,96}$/i.test(record.type) ||
          typeof record.appId !== "string" || record.appId.length > 64 ||
          typeof record.uid !== "string" || record.uid.length > 64 ||
          !Number.isFinite(record.timestamp) ||
          !record.detail || typeof record.detail !== "object" || Array.isArray(record.detail) ||
          record.previousSeal !== previousSeal ||
          typeof record.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) {
        throw new KernelError("E_INTEGRITY", "Persistent security audit journal contains a malformed, missing or reordered record");
      }
      const key = await this.#auditJournalKeyPromise;
      const verified = await this.#crypto.subtle.verify(
        "HMAC", key, decodeHex(record.seal), this.#auditJournalPayload(record)
      );
      if (!verified) throw new KernelError("E_INTEGRITY", "Persistent security audit HMAC chain verification failed");
      const event = {
        seq: record.sequence, type: record.type,
        appId: record.appId, uid: record.uid,
        detail: structuredClone(record.detail), timestamp: record.timestamp
      };
      this.#audit.push(event);
      previousSeal = record.seal;
      expectedSequence++;
      restored++;
    }
    const lastSequence = expectedSequence - 1;
    if (lastSequence === 0) {
      if (head !== null && (head.schema !== "audit-head-v1" || head.sequence !== 0 ||
          head.seal !== "0".repeat(64))) {
        throw new KernelError("E_INTEGRITY", "Persistent audit head exists without a corresponding journal");
      }
    } else if (!head || head.schema !== "audit-head-v1" ||
        head.sequence !== lastSequence || head.seal !== previousSeal) {
      throw new KernelError("E_INTEGRITY", "Persistent security audit head does not match the verified journal");
    }
    this.#auditJournalSequence = lastSequence;
    this.#auditJournalHeadSeal = previousSeal;
    this.#nextSequence = lastSequence + 1;
    // Router/bootstrap may emit events before the asynchronous journal scan finishes.
    // Assign those sequence numbers only after the durable head has been verified.
    for (const event of this.#earlyAuditEvents) event.seq = this.#nextSequence++;
    this.#earlyAuditEvents.length = 0;
    this.#auditJournalRecovered = true;
    if (this.#audit.length > 500) this.#audit.splice(0, this.#audit.length - 500);
    return Object.freeze({ restored, sequence: lastSequence });
  }

  #queueAuditJournalRecord(event) {
    if (!this.#durableStore) return;
    this.#auditJournalPending.push(event);
    this.#scheduleAuditJournalDrain();
  }

  #scheduleAuditJournalDrain() {
    if (this.#auditJournalDrainScheduled || this.#auditJournalError ||
        !this.#auditJournalPending.length) return;
    this.#auditJournalDrainScheduled = true;

    const drain = this.#auditJournalQueue.then(async () => {
      await this.#auditJournalReadyPromise;
      // Events arriving while IndexedDB commits accumulate in the pending queue
      // and are sealed into the next transaction together.
      while (this.#auditJournalPending.length) {
        if (this.#auditJournalError) throw this.#auditJournalError;
        const batch = this.#auditJournalPending.splice(0, 128);
        await this.#withDurableLease("security/audit/lock", async lease => {
          const [rows, head] = await Promise.all([
            this.#durableStore.list("security/audit/records/"),
            this.#durableStore.get("security/audit/head")
          ]);
          let sequence = 0;
          let previousSeal = "0".repeat(64);
          if (!head) {
            if (rows.length) throw new KernelError("E_INTEGRITY", "Audit records exist without a durable head");
          } else {
            if (head.schema !== "audit-head-v1" || !Number.isSafeInteger(head.sequence) ||
                head.sequence < 1 || typeof head.seal !== "string" ||
                !/^(?:[a-f0-9]{2}){32}$/i.test(head.seal) || rows.length !== head.sequence) {
              throw new KernelError("E_INTEGRITY", "Durable audit head is malformed or its record count changed");
            }
            const last = await this.#durableStore.get(this.#auditJournalRecordKey(head.sequence));
            if (!last || last.schema !== "audit-record-v1" || last.sequence !== head.sequence ||
                last.seal !== head.seal || !/^(?:[a-f0-9]{2}){32}$/i.test(last.seal) ||
                await this.#crypto.subtle.verify(
                  "HMAC", await this.#auditJournalKeyPromise,
                  decodeHex(last.seal), this.#auditJournalPayload(last)
                ) !== true) {
              throw new KernelError("E_INTEGRITY", "Durable audit tail does not match its head anchor");
            }
            sequence = head.sequence;
            previousSeal = head.seal;
          }

          const operations = [];
          const records = [];
          for (const event of batch) {
            sequence += 1;
            const record = {
              schema: "audit-record-v1",
              sequence,
              type: event.type,
              appId: event.appId,
              uid: event.uid,
              detail: structuredClone(event.detail),
              timestamp: event.timestamp,
              previousSeal
            };
            const detailBytes = encoder.encode(JSON.stringify(record.detail)).byteLength;
            if (detailBytes > 256 * 1024) {
              throw new KernelError("E2BIG", "Security audit event detail exceeds 256 KiB");
            }
            record.seal = await this.#auditJournalSeal(record);
            previousSeal = record.seal;
            records.push(record);
            operations.push({
              type: "put",
              key: this.#auditJournalRecordKey(sequence),
              value: record
            });
          }
          const finalRecord = records.at(-1);
          operations.push({
            type: "put",
            key: "security/audit/head",
            value: {
              schema: "audit-head-v1",
              sequence,
              seal: finalRecord.seal,
              updatedAt: finalRecord.timestamp
            }
          });

          // One fenced transaction appends the full HMAC-linked batch and moves
          // the head atomically; no partial batch is ever visible.
          await lease.renew();
          await lease.commit(operations);
          for (let index = 0; index < records.length; index += 1) {
            batch[index].seq = records[index].sequence;
          }
          this.#auditJournalSequence = sequence;
          this.#auditJournalHeadSeal = finalRecord.seal;
          this.#nextSequence = sequence + 1;
        });
      }
    });

    this.#auditJournalQueue = drain.catch(error => {
      this.#auditJournalError = error instanceof KernelError
        ? error
        : new KernelError(typeof error?.code === "string" ? error.code : "E_AUDIT_IO",
          String(error?.message || error));
    }).then(() => {
      this.#auditJournalDrainScheduled = false;
      // Close the race where a new record was queued just after the drain loop
      // observed an empty queue but before this completion handler ran.
      if (this.#auditJournalPending.length && !this.#auditJournalError) {
        this.#scheduleAuditJournalDrain();
      }
    });
  }

  async flushAuditJournal() {
    await this.#auditJournalReadyPromise;
    while (true) {
      const queued = this.#auditJournalQueue;
      await queued;
      if (queued === this.#auditJournalQueue &&
          !this.#auditJournalDrainScheduled &&
          this.#auditJournalPending.length === 0) break;
    }
    if (this.#auditJournalError) throw this.#auditJournalError;
    return this.auditJournalStatus;
  }

  async #appRegistrySeal(appId, meta) {
    const key = await this.#appRegistryKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: meta.schema, appId, namespace: meta.namespace,
      signature: meta.signature, signatureBytesLength: meta.signatureBytesLength, entryPaths: meta.entryPaths
    }));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyAppRegistrySeal(appId, meta) {
    if (typeof meta?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(meta.seal)) return false;
    const key = await this.#appRegistryKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: meta.schema, appId, namespace: meta.namespace,
      signature: meta.signature, signatureBytesLength: meta.signatureBytesLength, entryPaths: meta.entryPaths
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(meta.seal), payload);
  }

  async #userFileKey(uid, appId, path) {
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", encoder.encode(path)));
    const encoded = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    return "fs/users/" + uid + "/" + appId + "/" + encoded;
  }

  #isDurableUserFilePath(path, session = null) {
    if (typeof path !== "string") return false;
    const match = path.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})\/scoped\/([a-z0-9][a-z0-9._-]{0,63})\/data\/(.+)$/i);
    if (!match || (session && (match[1] !== session.uid || match[2] !== session.appId))) return false;
    try {
      const normalized = normalizeFsPath(path);
      if (normalized !== path || path.includes("\\") || path.includes("\0")) return false;
      const relative = match[3];
      return relative.length <= 512 && !relative.split("/").some(part => !part || part === "." || part === "..") &&
        !relative.split("/").some(part => part.length > 128);
    } catch { return false; }
  }

  async #userFileSeal(record) {
    const key = await this.#userFsKeyPromise;
    const data = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId, path: record.path,
      byteLength: record.byteLength, sha256: record.sha256, modifiedAt: record.modifiedAt
    }));
    return Array.from(new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, data)),
      byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyUserFileSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#userFsKeyPromise;
    const data = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId, path: record.path,
      byteLength: record.byteLength, sha256: record.sha256, modifiedAt: record.modifiedAt
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), data);
  }

  async #userFsNodeSeal(record) {
    const key = await this.#userFsKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, kind: record.kind, uid: record.uid,
      appId: record.appId, path: record.path, target: record.target ?? null,
      modifiedAt: record.modifiedAt
    }));
    return Array.from(new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload)),
      byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyUserFsNodeSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#userFsKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, kind: record.kind, uid: record.uid,
      appId: record.appId, path: record.path, target: record.target ?? null,
      modifiedAt: record.modifiedAt
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), payload);
  }

  async #makeUserFsNodeRecord(kind, uid, appId, path, target = null) {
    if (!["directory", "symlink", "fifo"].includes(kind)) {
      throw new KernelError("EINVAL", "Unsupported user filesystem node type");
    }
    const record = {
      schema: "user-fs-node-v1", kind, uid, appId, path,
      target: kind === "symlink" ? target : null,
      modifiedAt: Date.now()
    };
    record.seal = await this.#userFsNodeSeal(record);
    return record;
  }

  #userDataRoot(session) {
    return "/users/" + session.uid + "/scoped/" + session.appId + "/data";
  }

  #isUserDataPath(session, path) {
    return path === this.#userDataRoot(session) || this.#isDurableUserFilePath(path, session);
  }

  async #ensureUserDirectories(session, path, operations = [], pending = new Map()) {
    const root = this.#userDataRoot(session);
    const parent = path.slice(0, Math.max(root.length, path.lastIndexOf("/")));
    if (parent === root || parent.length < root.length) return operations;
    const relative = parent.slice(root.length).replace(/^\//, "");
    let cursor = root;
    for (const part of relative.split("/").filter(Boolean)) {
      cursor += "/" + part;
      if (this.#files.has(cursor)) throw new KernelError("ENOTDIR", "A file blocks a parent directory");
      const existing = this.#userFsMeta.get(cursor) || pending.get(cursor);
      if (existing) {
        if (existing.kind !== "directory") throw new KernelError("ENOTDIR", "A non-directory blocks a parent path");
        continue;
      }
      const record = await this.#makeUserFsNodeRecord("directory", session.uid, session.appId, cursor);
      pending.set(cursor, record);
      operations.push({ type: "put", key: await this.#userFileKey(session.uid, session.appId, cursor), value: record });
    }
    return operations;
  }

  async #resolveUserPath(session, path, { followFinal = true, maxLinks = 16 } = {}) {
    let candidate = path;
    const root = this.#userDataRoot(session);
    const seen = new Set();
    for (let depth = 0; depth <= maxLinks; depth++) {
      if (!this.#isUserDataPath(session, candidate)) {
        throw new KernelError("EACCES", "Symlink resolution escaped the current user/app data root");
      }
      const parts = candidate.slice(root.length).split("/").filter(Boolean);
      let cursor = root;
      let replaced = false;
      for (let index = 0; index < parts.length; index++) {
        cursor += "/" + parts[index];
        const node = this.#userFsMeta.get(cursor);
        if (!node || node.kind !== "symlink" || (!followFinal && index === parts.length - 1)) continue;
        if (seen.has(cursor)) throw new KernelError("ELOOP", "Symlink cycle detected");
        seen.add(cursor);
        const base = cursor.slice(0, cursor.lastIndexOf("/")) || root;
        const target = node.target.startsWith("/") ? node.target : base + "/" + node.target;
        const suffix = parts.slice(index + 1).join("/");
        candidate = suffix ? target + "/" + suffix : target;
        candidate = normalizeFsPath(candidate);
        replaced = true;
        break;
      }
      if (!replaced) return candidate;
    }
    throw new KernelError("ELOOP", "Symlink depth limit exceeded");
  }

  async #makeUserFileRecord(uid, appId, path, value) {
    const content = bytes(value);
    if (content.byteLength > 16 * 1024 * 1024) throw new KernelError("EFBIG", "User file exceeds 16 MiB");
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", content));
    const record = {
      schema: "user-file-v1", uid, appId, path, content, byteLength: content.byteLength,
      sha256: Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join(""),
      modifiedAt: Date.now()
    };
    record.seal = await this.#userFileSeal(record);
    return record;
  }

  async #recoverUserFiles() {
    if (!this.#durableStore) return Object.freeze({ restored: 0, quarantined: 0 });
    const rows = await this.#durableStore.list("fs/users/");
    let restored = 0, quarantined = 0;
    const perOwnerBytes = new Map();
    const perOwnerNodes = new Map();
    for (const row of rows) {
      const record = row.value;
      try {
        if (!record || !SAFE_ID.test(record.uid) || !SAFE_ID.test(record.appId) ||
            !this.#isDurableUserFilePath(record.path, { uid: record.uid, appId: record.appId }) ||
            row.key !== await this.#userFileKey(record.uid, record.appId, record.path) ||
            !this.#installedApps.has(record.appId)) {
          throw new KernelError("E_INTEGRITY", "Persisted user filesystem node identity is invalid");
        }
        const ownerKey = record.uid + ":" + record.appId;
        const nextNodes = (perOwnerNodes.get(ownerKey) || 0) + 1;
        if (nextNodes > 1024) throw new KernelError("EDQUOT", "Persisted user filesystem exceeds 1024 nodes");
        perOwnerNodes.set(ownerKey, nextNodes);
        if (record.schema === "user-fs-node-v1") {
          if (!["directory", "symlink", "fifo"].includes(record.kind) ||
              !Number.isFinite(record.modifiedAt) ||
              (record.kind === "symlink" && (typeof record.target !== "string" ||
                !this.#isDurableUserFilePath(record.target.startsWith("/")
                  ? record.target
                  : record.path.slice(0, record.path.lastIndexOf("/") + 1) + record.target,
                  { uid: record.uid, appId: record.appId }))) ||
              await this.#verifyUserFsNodeSeal(record) !== true) {
            throw new KernelError("E_INTEGRITY", "Persisted special filesystem node failed validation");
          }
          this.#userFsMeta.set(record.path, {
            kind: record.kind, target: record.target ?? null, modifiedAt: record.modifiedAt
          });
          if (record.kind === "fifo") this.#fifoStates.set(record.path, { queue: [], queuedBytes: 0, readers: 0, writers: 0 });
          restored++;
          continue;
        }
        if (record.schema !== "user-file-v1" ||
            !(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
            record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            !Number.isFinite(record.modifiedAt) || await this.#verifyUserFileSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Persisted user file descriptor or HMAC seal is invalid");
        }
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
        const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        if (actual !== record.sha256) throw new KernelError("E_INTEGRITY", "Persisted user file content hash mismatch");
        const nextBytes = (perOwnerBytes.get(ownerKey) || 0) + record.byteLength;
        if (nextBytes > 64 * 1024 * 1024) throw new KernelError("EDQUOT", "Persisted user data exceeds 64 MiB owner quota");
        perOwnerBytes.set(ownerKey, nextBytes);
        this.#files.set(record.path, record.content.slice());
        restored++;
      } catch (error) {
        quarantined++;
        this.#auditEvent("fs.recovery.reject", null, { path: record?.path || null, reason: error?.code || "E_INTEGRITY" });
        const stamp = Date.now() + "-" + quarantined;
        await this.#durableStore.commit([
          { type: "delete", key: row.key },
          { type: "put", key: "security/quarantine/files/" + stamp,
            value: { sourceKey: row.key, reason: error?.code || "E_INTEGRITY", quarantinedAt: Date.now() } }
        ]);
      }
    }
    return Object.freeze({ restored, quarantined });
  }

  async #persistUserFile(session, path, value, lease = null) {
    if (!this.#durableStore || !this.#isDurableUserFilePath(path, session)) return null;
    const persist = async activeLease => {
      const record = await this.#makeUserFileRecord(session.uid, session.appId, path, value);
      const prefix = "fs/users/" + session.uid + "/" + session.appId + "/";
      const rows = await this.#durableStore.list(prefix);
      const key = await this.#userFileKey(session.uid, session.appId, path);
      const currentBytes = rows.reduce((sum, item) => sum + (Number(item.value?.byteLength) || 0) -
        (item.key === key ? Number(item.value?.byteLength) || 0 : 0), 0);
      if (currentBytes + record.byteLength > 64 * 1024 * 1024) {
        throw new KernelError("EDQUOT", "User app data quota of 64 MiB exceeded");
      }
      if (!rows.some(item => item.key === key) && rows.length >= 1024) {
        throw new KernelError("EDQUOT", "User app data file-count quota of 1024 exceeded");
      }
      const operations = [];
      const pending = new Map();
      await this.#ensureUserDirectories(session, path, operations, pending);
      const newKeys = new Set(operations.map(item => item.key));
      if (rows.length + newKeys.size + (rows.some(item => item.key === key) ? 0 : 1) > 1024) {
        throw new KernelError("EDQUOT", "User app data filesystem node quota of 1024 exceeded");
      }
      if (this.#userFsMeta.get(path)?.kind === "directory") throw new KernelError("EISDIR");
      if (this.#userFsMeta.has(path)) throw new KernelError("EINVAL", "Cannot overwrite a special file with regular content");
      operations.push({ type: "put", key, value: record });
      await activeLease.renew();
      await activeLease.commit(operations);
      for (const [directory, directoryRecord] of pending) {
        this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: directoryRecord.modifiedAt
        });
      }
      return record;
    };
    return lease ? persist(lease) : this.#withUserFsLease(session, persist);
  }

  async #refreshUserFsOwner(session) {
    if (!this.#durableStore) return;
    const rootPrefix = this.#userDataRoot(session) + "/";
    const rows = await this.#durableStore.list("fs/users/" + session.uid + "/" + session.appId + "/");
    const nextFiles = new Map();
    const nextNodes = new Map();
    let totalBytes = 0;
    for (const row of rows) {
      const record = row.value;
      if (!record || record.uid !== session.uid || record.appId !== session.appId ||
          !this.#isDurableUserFilePath(record.path, session) || !record.path.startsWith(rootPrefix) ||
          row.key !== await this.#userFileKey(session.uid, session.appId, record.path)) {
        throw new KernelError("E_INTEGRITY", "User filesystem changed with an invalid owner or path");
      }
      if (record.schema === "user-file-v1") {
        if (!(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
            record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            !Number.isFinite(record.modifiedAt) || await this.#verifyUserFileSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "User file changed with an invalid HMAC seal or descriptor");
        }
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
        const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        if (actual !== record.sha256) throw new KernelError("E_INTEGRITY", "User file content hash changed");
        totalBytes += record.byteLength;
        nextFiles.set(record.path, record.content.slice());
      } else if (record.schema === "user-fs-node-v1") {
        if (!["directory", "symlink", "fifo"].includes(record.kind) || !Number.isFinite(record.modifiedAt) ||
            (record.kind === "symlink" && (typeof record.target !== "string" ||
              !this.#isDurableUserFilePath(record.target.startsWith("/")
                ? record.target
                : record.path.slice(0, record.path.lastIndexOf("/") + 1) + record.target, session))) ||
            await this.#verifyUserFsNodeSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "User filesystem node has an invalid type, target or HMAC seal");
        }
        nextNodes.set(record.path, { kind: record.kind, target: record.target ?? null, modifiedAt: record.modifiedAt });
      } else {
        throw new KernelError("E_INTEGRITY", "Unknown user filesystem record schema");
      }
    }
    if (rows.length > 1024 || totalBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "Persisted user filesystem exceeds the owner quota");
    }
    for (const path of [...this.#files.keys()]) if (path.startsWith(rootPrefix)) this.#files.delete(path);
    for (const path of [...this.#userFsMeta.keys()]) if (path.startsWith(rootPrefix)) this.#userFsMeta.delete(path);
    for (const path of [...this.#fifoStates.keys()]) {
      if (path.startsWith(rootPrefix) && nextNodes.get(path)?.kind !== "fifo") this.#fifoStates.delete(path);
    }
    for (const [path, content] of nextFiles) this.#files.set(path, content);
    for (const [path, node] of nextNodes) {
      this.#userFsMeta.set(path, node);
      if (node.kind === "fifo" && !this.#fifoStates.has(path)) {
        this.#fifoStates.set(path, { queue: [], queuedBytes: 0, readers: 0, writers: 0 });
      }
    }
  }

  async #withDurableLease(key, callback, ttlMs = 30000) {
    if (!this.#durableStore?.acquireLease) {
      return callback(Object.freeze({
        renew: async () => ({ expiresAt: Date.now() + ttlMs }),
        commit: operations => this.#durableStore?.commit(operations),
        release: async () => true
      }));
    }
    const deadline = Date.now() + Math.min(ttlMs * 2, 300000);
    let lease = null;
    while (!lease) {
      try {
        lease = await this.#durableStore.acquireLease(key, { ttlMs, cryptoProvider: this.#crypto });
      } catch (error) {
        if (error?.code !== "EBUSY" || Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 8));
      }
    }
    let primaryError = null;
    try {
      return await callback(lease);
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      try { await lease.release(); }
      catch (error) { if (!primaryError) throw error; }
    }
  }

  async #withDurableLeases(keys, callback, ttlMs = 30000) {
    const ordered = [...new Set(keys)].sort();
    if (!ordered.length || ordered.length > 256) {
      throw new KernelError("EINVAL", "A multi-lease operation requires 1..256 unique lock keys");
    }
    const acquire = async (index, held) => {
      if (index >= ordered.length) return callback(held);
      return this.#withDurableLease(ordered[index], lease =>
        acquire(index + 1, [...held, lease]), ttlMs
      );
    };
    return acquire(0, []);
  }

  #userFsLeaseKey(session) {
    return "fs/locks/" + session.uid + "/" + session.appId;
  }

  async #withUserFsLease(session, callback, operation = "write") {
    if (!["read", "write"].includes(operation)) {
      throw new KernelError("EINVAL", "Invalid user filesystem operation mode");
    }
    const lockKeys = [
      "apps/locks/" + session.appId,
      this.#userFsLeaseKey(session)
    ];
    return this.#withDurableLeases(lockKeys, async leases => {
      // The app lease is always acquired before the user-data lease. Package
      // updates, permission decisions and user filesystem operations share
      // this order, preventing stale grants and lock-order inversions.
      const currentApp = await this.#refreshInstalledApp(session.appId);
      if (!currentApp) throw new KernelError("ENOENT", "Application is not installed");
      this.#assertSession(session);
      await this.#refreshAppGrants(session.appId);
      const capability = operation === "read" ? "files.user.read" : "files.user.write";
      const scope = { path: "app-data", mode: operation };
      if (!this.hasGrant(session, capability, scope)) {
        this.#auditEvent("fs.capability_denied", session, {
          capability, operation, reason: "grant_changed_before_operation"
        });
        throw new KernelError("EACCES", "App filesystem capability is not currently granted: " + capability);
      }
      await this.#refreshUserFsOwner(session);

      const activeLease = Object.freeze({
        renew: async () => {
          await leases[0].renew();
          await leases[1].renew();
        },
        commit: operations => {
          if (!this.#durableStore) return Promise.resolve();
          if (typeof this.#durableStore.commitWithLeases !== "function") {
            throw new KernelError("ENOTSUP", "Durable store does not support fenced multi-lease commits");
          }
          return this.#durableStore.commitWithLeases(leases, operations);
        },
        release: async () => true
      });
      return callback(activeLease);
    });
  }

  #grantStorageKey(uid, appId, capability) {
    return "security/grants/" + uid + "/" + appId + "/" + capability;
  }

  async #grantSeal(record) {
    const key = await this.#grantKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId,
      capability: record.capability, scope: record.scope, grantedAt: record.grantedAt
    }));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyGrantSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#grantKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId,
      capability: record.capability, scope: record.scope, grantedAt: record.grantedAt
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), payload);
  }

  async #persistGrant(uid, appId, capability, scope, grantedAt = Date.now(), lease = null) {
    if (!this.#durableStore) return;
    const record = { schema: "permission-grant-v1", uid, appId, capability, scope: structuredClone(scope), grantedAt };
    record.seal = await this.#grantSeal(record);
    const operations = [{
      type: "put", key: this.#grantStorageKey(uid, appId, capability), value: record
    }];
    if (lease) {
      await lease.renew();
      await lease.commit(operations);
    } else {
      await this.#durableStore.commit(operations);
    }
  }

  async #refreshAppGrants(appId) {
    if (!this.#durableStore) return 0;
    const app = this.#installedApps.get(appId);
    if (!app) throw new KernelError("ENOENT", "Application is not installed");

    for (const [key, grant] of [...this.#grants.entries()]) {
      if (grant.appId === appId) this.#grants.delete(key);
    }

    const rows = await this.#durableStore.list("security/grants/");
    let restored = 0;
    for (const row of rows) {
      const record = row.value;
      if (record?.appId !== appId) continue;
      if (!record || record.schema !== "permission-grant-v1" ||
          !SAFE_ID.test(record.uid) || record.appId !== appId ||
          !permissionAllowedForApp(app, record.capability) ||
          row.key !== this.#grantStorageKey(record.uid, appId, record.capability) ||
          !Number.isFinite(record.grantedAt) ||
          !app.requested.includes(record.capability) ||
          await this.#verifyGrantSeal(record) !== true) {
        throw new KernelError("E_INTEGRITY", "Persisted app permission grant failed identity, package or HMAC validation");
      }
      const scope = normalizeGrantScope(record.capability, record.scope);
      const key = record.uid + ":" + appId + ":" + record.capability + ":" + JSON.stringify(scope);
      this.#grants.set(key, {
        appId, uid: record.uid, capability: record.capability,
        scope, session: null, grantedAt: record.grantedAt, managed: true
      });
      restored++;
    }
    return restored;
  }

  async #recoverAppGrants() {
    if (!this.#durableStore) return Object.freeze({ restored: 0, quarantined: 0 });
    const rows = await this.#durableStore.list("security/grants/");
    let restored = 0, quarantined = 0;
    for (const row of rows) {
      const record = row.value;
      try {
        if (!record || record.schema !== "permission-grant-v1" ||
            !SAFE_ID.test(record.uid) || !SAFE_ID.test(record.appId) ||
            !permissionAllowedForApp(this.#installedApps.get(record.appId), record.capability) ||
            row.key !== this.#grantStorageKey(record.uid, record.appId, record.capability) ||
            !Number.isFinite(record.grantedAt) || await this.#verifyGrantSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Persisted permission grant failed identity or HMAC validation");
        }
        const app = this.#installedApps.get(record.appId);
        if (!app || !app.requested.includes(record.capability)) {
          throw new KernelError("EACCES", "Persisted grant refers to an absent app or unrequested capability");
        }
        const scope = normalizeGrantScope(record.capability, record.scope);
        const key = record.uid + ":" + record.appId + ":" + record.capability + ":" + JSON.stringify(scope);
        this.#grants.set(key, {
          appId: record.appId, uid: record.uid, capability: record.capability,
          scope, session: null, grantedAt: record.grantedAt, managed: true
        });
        restored++;
      } catch (error) {
        quarantined++;
        this.#auditEvent("permission.recovery.reject", null, {
          appId: record?.appId || null, capability: record?.capability || null, reason: error?.code || "E_INTEGRITY"
        });
        await this.#durableStore.commit([
          { type: "delete", key: row.key },
          { type: "put", key: "security/quarantine/grants/" + Date.now() + "/" + quarantined,
            value: { sourceKey: row.key, reason: error?.code || "E_INTEGRITY", quarantinedAt: Date.now() } }
        ]);
      }
    }
    return Object.freeze({ restored, quarantined });
  }

  async #verifyBapSignature(entries, signatureEnvelope) {
    const payload = await packageSignaturePayload(entries, this.#crypto);
    if (signatureEnvelope?.algorithm === "Ed25519") {
      const builtInPublicKey = TRUSTED_BAP_PUBLISHERS.get(signatureEnvelope.key_id);
      const encodedPublicKey = builtInPublicKey || (
        typeof signatureEnvelope.publisher === "string" && this.#publisherKeyResolver
          ? await this.#publisherKeyResolver(signatureEnvelope.publisher, signatureEnvelope.key_id, "bap")
          : null
      );
      if (!encodedPublicKey) throw new KernelError("E_INTEGRITY", "BAP publisher is not trusted: " + signatureEnvelope.key_id);
      const signature = decodeHex(signatureEnvelope.signature);
      if (signature.byteLength !== 64) throw new KernelError("E_INTEGRITY", "Ed25519 signature must be 64 bytes");
      try {
        const publicKey = await this.#crypto.subtle.importKey(
          "spki", decodeBase64(encodedPublicKey), { name: "Ed25519" }, false, ["verify"]
        );
        return await this.#crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, payload);
      } catch (nativeError) {
        const nacl = globalThis.nacl;
        const spki = decodeBase64(encodedPublicKey);
        const prefix = [0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00];
        if (!nacl?.sign?.detached?.verify || spki.length !== 44 ||
            !prefix.every((byte, index) => spki[index] === byte)) {
          throw nativeError;
        }
        return nacl.sign.detached.verify(payload, signature, spki.slice(12));
      }
    }
    if (signatureEnvelope?.algorithm === "HMAC-SHA256" && signatureEnvelope.key_id === "mock-publisher-root") {
      const signature = decodeHex(signatureEnvelope.signature);
      if (signature.byteLength !== 32) throw new KernelError("E_INTEGRITY", "Invalid mock HMAC signature length");
      const key = await this.#masterKeyPromise;
      return this.#crypto.subtle.verify("HMAC", key, signature, payload);
    }
    throw new KernelError("E_INTEGRITY", "Unsupported or untrusted package signature envelope");
  }

  async #recoverInstalledApps() {
    if (!this.#durableStore) return Object.freeze({ restored: 0, quarantined: 0 });
    const interruptedStages = await this.#durableStore.list("apps/staging/");
    if (interruptedStages.length) {
      await this.#durableStore.commit(interruptedStages.map(row => ({ type: "delete", key: row.key })));
      this.#auditEvent("app.update.stage_recovered", null, { removedRecords: interruptedStages.length });
    }
    const rows = await this.#durableStore.list("apps/");
    const metadata = rows.filter(row => /^apps\/[a-z0-9][a-z0-9._-]{0,63}\/meta$/i.test(row.key));
    let restored = 0, quarantined = 0;
    for (const metaRow of metadata) {
      const match = metaRow.key.match(/^apps\/([^/]+)\/meta$/);
      const appId = match?.[1];
      const prefix = "apps/" + appId + "/";
      const packageRows = rows.filter(row => row.key.startsWith(prefix));
      try {
        const meta = metaRow.value;
        if (!SAFE_ID.test(appId) || !meta || meta.schema !== "bap-installed-v1" ||
            !Array.isArray(meta.entryPaths) || meta.entryPaths.length < 2 || meta.entryPaths.length > 1000 ||
            new Set(meta.entryPaths).size !== meta.entryPaths.length ||
            typeof meta.signature !== "string" || !Number.isSafeInteger(meta.signatureBytesLength) ||
            meta.signatureBytesLength < 1 || meta.signatureBytesLength > 4096 ||
            !["apps", "priv-app"].includes(meta.namespace) ||
            await this.#verifyAppRegistrySeal(appId, meta) !== true) {
          throw new KernelError("E_INTEGRITY", "Persisted BAP registry descriptor or HMAC seal is invalid");
        }
        const entries = new Map();
        let totalBytes = 0;
        for (const path of meta.entryPaths) {
          if (normalizeBapPath(path) !== path ||
              (path !== "manifest.json" && !path.startsWith("code/") && !path.startsWith("assets/") && !path.startsWith("locales/"))) {
            throw new KernelError("E_INTEGRITY", "Persisted BAP path is outside the package namespace");
          }
          const fileRow = packageRows.find(row => row.key === prefix + "files/" + path);
          if (!fileRow || !(fileRow.value instanceof Uint8Array)) {
            throw new KernelError("E_INTEGRITY", "Persisted BAP file is missing or malformed: " + path);
          }
          totalBytes += fileRow.value.byteLength;
          if (totalBytes > 50 * 1024 * 1024) throw new KernelError("E2BIG", "Persisted BAP exceeds the expanded-size limit");
          entries.set(path, fileRow.value.slice());
        }
        const expectedFileKeys = new Set(meta.entryPaths.map(path => prefix + "files/" + path));
        if (packageRows.some(row => row.key !== metaRow.key && !expectedFileKeys.has(row.key))) {
          throw new KernelError("E_INTEGRITY", "Persisted BAP contains unregistered records");
        }
        const envelope = JSON.parse(meta.signature);
        if (await this.#verifyBapSignature(entries, envelope) !== true) {
          throw new KernelError("E_INTEGRITY", "Persisted BAP publisher signature is invalid");
        }
        const manifest = JSON.parse(text(entries.get("manifest.json")));
        let validation;
        try {
          validation = validateBapManifest(manifest, entries, { expectedId: appId });
        } catch (error) {
          throw new KernelError("E_INTEGRITY", "Persisted BAP manifest failed strict recovery validation: " +
            String(error?.message || error));
        }
        const record = Object.freeze({
          id: validation.id,
          name: validation.name,
          version: validation.version,
          requested: [...validation.requested],
          provides: structuredClone(validation.provides),
          locales: validation.locales ? structuredClone(validation.locales) : null,
          entry: validation.entry,
          icon: validation.icon,
          desktop: validation.desktop,
          fileCount: entries.size + 1,
          totalUncompressedBytes: totalBytes + meta.signatureBytesLength,
          state: "installed",
          namespace: meta.namespace
        });
        for (const [path, content] of entries) {
          this.#files.set("/" + meta.namespace + "/" + appId + "/" + path, content.slice());
        }
        this.#installedApps.set(appId, record);
        this.#appRegistrySeals.set(appId, meta.seal);
        restored++;
      } catch (error) {
        quarantined++;
        this.#auditEvent("app.recovery.reject", null, { appId, reason: error?.code || "E_INTEGRITY" });
        const quarantineKey = "apps/quarantine/" + appId + "/" + Date.now();
        await this.#durableStore.commit([
          ...packageRows.map(row => ({ type: "delete", key: row.key })),
          { type: "put", key: quarantineKey, value: { appId, reason: error?.code || "E_INTEGRITY", quarantinedAt: Date.now() } }
        ]);
      }
    }
    return Object.freeze({ restored, quarantined });
  }

  async #loadInstalledAppFromDurable(appId) {
    if (!this.#durableStore) return null;
    const prefix = "apps/" + appId + "/";
    const meta = await this.#durableStore.get(prefix + "meta");
    if (!meta) return null;
    if (!SAFE_ID.test(appId) || meta.schema !== "bap-installed-v1" ||
        !Array.isArray(meta.entryPaths) || meta.entryPaths.length < 2 || meta.entryPaths.length > 1000 ||
        new Set(meta.entryPaths).size !== meta.entryPaths.length ||
        typeof meta.signature !== "string" ||
        !Number.isSafeInteger(meta.signatureBytesLength) || meta.signatureBytesLength < 1 ||
        meta.signatureBytesLength > 4096 ||
        !["apps", "priv-app"].includes(meta.namespace) ||
        await this.#verifyAppRegistrySeal(appId, meta) !== true) {
      throw new KernelError("E_INTEGRITY", "Durable installed app registry descriptor is invalid");
    }
    const rows = await this.#durableStore.list(prefix + "files/");
    const entries = new Map();
    let totalBytes = 0;
    for (const path of meta.entryPaths) {
      if (normalizeBapPath(path) !== path ||
          (path !== "manifest.json" && !path.startsWith("code/") &&
            !path.startsWith("assets/") && !path.startsWith("locales/"))) {
        throw new KernelError("E_INTEGRITY", "Installed BAP path is outside its package namespace");
      }
      const row = rows.find(item => item.key === prefix + "files/" + path);
      if (!row || !(row.value instanceof Uint8Array)) {
        throw new KernelError("E_INTEGRITY", "Installed BAP file is missing or malformed: " + path);
      }
      totalBytes += row.value.byteLength;
      if (totalBytes > 50 * 1024 * 1024) throw new KernelError("E2BIG", "Installed BAP exceeds expanded-size limit");
      entries.set(path, row.value.slice());
    }
    const expected = new Set(meta.entryPaths.map(path => prefix + "files/" + path));
    if (rows.length !== expected.size || rows.some(row => !expected.has(row.key))) {
      throw new KernelError("E_INTEGRITY", "Installed BAP has missing or unregistered durable file records");
    }
    let envelope, manifest;
    try {
      envelope = JSON.parse(meta.signature);
      manifest = JSON.parse(text(entries.get("manifest.json")));
    } catch {
      throw new KernelError("E_INTEGRITY", "Installed BAP signature envelope or manifest is malformed");
    }
    if (await this.#verifyBapSignature(entries, envelope) !== true) {
      throw new KernelError("E_INTEGRITY", "Installed BAP publisher signature is invalid");
    }
    let validation;
    try {
      validation = validateBapManifest(manifest, entries, { expectedId: appId });
    } catch (error) {
      throw new KernelError("E_INTEGRITY", "Installed BAP manifest failed strict validation: " +
        String(error?.message || error));
    }
    const record = Object.freeze({
      id: validation.id,
      name: validation.name,
      version: validation.version,
      requested: [...validation.requested],
      provides: structuredClone(validation.provides),
      locales: validation.locales ? structuredClone(validation.locales) : null,
      entry: validation.entry,
      icon: validation.icon,
      desktop: validation.desktop,
      fileCount: entries.size + 1,
      totalUncompressedBytes: totalBytes + meta.signatureBytesLength,
      state: "installed",
      namespace: meta.namespace
    });
    return Object.freeze({ record, entries, meta });
  }

  async #buildUserDataMigration(uid, appId, migration) {
    const prefix = "fs/users/" + uid + "/" + appId + "/";
    const rows = await this.#durableStore.list(prefix);
    const root = "/users/" + uid + "/scoped/" + appId + "/data";
    const records = new Map();
    let totalBytes = 0;
    for (const row of rows) {
      const record = row.value;
      if (!record || record.uid !== uid || record.appId !== appId ||
          !this.#isDurableUserFilePath(record.path, { uid, appId }) ||
          !record.path.startsWith(root + "/") ||
          row.key !== await this.#userFileKey(uid, appId, record.path)) {
        throw new KernelError("E_INTEGRITY", "Data migration found an invalid filesystem owner or path");
      }
      if (record.schema === "user-file-v1") {
        if (!(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
            record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            !Number.isFinite(record.modifiedAt) || await this.#verifyUserFileSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Data migration found an invalid file record seal");
        }
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
        const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        if (actual !== record.sha256) throw new KernelError("E_INTEGRITY", "Data migration found a modified file payload");
        totalBytes += record.byteLength;
      } else if (record.schema === "user-fs-node-v1") {
        if (!["directory", "symlink", "fifo"].includes(record.kind) ||
            !Number.isFinite(record.modifiedAt) ||
            await this.#verifyUserFsNodeSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Data migration found invalid filesystem node metadata");
        }
      } else {
        throw new KernelError("E_INTEGRITY", "Data migration found an unknown filesystem record schema");
      }
      records.set(record.path, structuredClone(record));
    }
    if (rows.length > 1024 || totalBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "User data exceeds quota before migration");
    }

    const absolute = relative => root + "/" + relative;
    const subTree = path => [...records.entries()].filter(([candidate]) =>
      candidate === path || candidate.startsWith(path + "/")
    );
    for (const operation of migration.operations) {
      if (operation.op === "delete") {
        const source = absolute(operation.path);
        const moving = subTree(source);
        if (!moving.length) continue;
        for (const [path] of moving) records.delete(path);
        continue;
      }

      const source = absolute(operation.from);
      const destination = absolute(operation.to);
      const moving = subTree(source);
      if (!moving.length) throw new KernelError("ENOENT", "Data migration source does not exist: " + operation.from);
      if (subTree(destination).length) throw new KernelError("EEXIST", "Data migration destination already exists: " + operation.to);
      const parent = destination.slice(0, destination.lastIndexOf("/"));
      if (parent !== root && records.get(parent)?.kind !== "directory") {
        throw new KernelError("ENOENT", "Data migration destination parent is not an existing directory: " + operation.to);
      }

      const replacements = [];
      for (const [oldPath, oldRecord] of moving) {
        const nextPath = destination + oldPath.slice(source.length);
        if (records.has(nextPath) && !(operation.op === "rename" && nextPath === oldPath)) {
          throw new KernelError("EEXIST", "Data migration destination path conflicts: " + nextPath);
        }
        let nextRecord;
        if (oldRecord.schema === "user-file-v1") {
          nextRecord = await this.#makeUserFileRecord(uid, appId, nextPath, oldRecord.content);
        } else {
          nextRecord = await this.#makeUserFsNodeRecord(
            oldRecord.kind, uid, appId, nextPath, oldRecord.target ?? null
          );
        }
        replacements.push([nextPath, nextRecord]);
      }
      if (operation.op === "rename") {
        for (const [oldPath] of moving) records.delete(oldPath);
      }
      for (const [nextPath, nextRecord] of replacements) records.set(nextPath, nextRecord);
    }

    // Reject malformed trees after all declarative operations, including file-as-parent collisions.
    for (const [path, record] of records) {
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (parent !== root && records.get(parent)?.kind !== "directory") {
        throw new KernelError("ENOTDIR", "Data migration would leave a node without a directory parent");
      }
    }
    const nextBytes = [...records.values()].reduce((sum, record) =>
      sum + (record.schema === "user-file-v1" ? record.byteLength : 0), 0);
    if (records.size > 1024 || nextBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "Migrated user data exceeds filesystem quotas");
    }

    const operations = rows.map(row => ({ type: "delete", key: row.key }));
    for (const [path, record] of records) {
      operations.push({
        type: "put",
        key: await this.#userFileKey(uid, appId, path),
        value: record
      });
    }
    if (operations.length > 10000) throw new KernelError("E2BIG", "Data migration exceeds the durable transaction operation limit");
    return { operations, records };
  }

  async #refreshInstalledApp(appId) {
    const current = this.#installedApps.get(appId) || null;
    if (current?.baseImage === true) return current;
    if (!this.#durableStore) return current;
    const loaded = await this.#loadInstalledAppFromDurable(appId);
    const previous = this.#installedApps.get(appId) || null;
    for (const namespace of ["apps", "priv-app"]) {
      const root = "/" + namespace + "/" + appId + "/";
      for (const path of [...this.#files.keys()]) if (path.startsWith(root)) this.#files.delete(path);
    }
    if (!loaded) {
      if (previous) {
        this.#invalidateAppSessions(appId);
        this.#installedApps.delete(appId);
        this.#appRegistrySeals.delete(appId);
        for (const [key, grant] of [...this.#grants.entries()]) {
          if (grant.appId === appId) this.#grants.delete(key);
        }
      }
      return null;
    }
    if (previous && (previous.version !== loaded.record.version ||
        previous.namespace !== loaded.record.namespace)) {
      this.#invalidateAppSessions(appId);
    }
    const namespaceRoot = "/" + loaded.record.namespace + "/" + appId + "/";
    for (const [path, content] of loaded.entries) this.#files.set(namespaceRoot + path, content.slice());
    this.#installedApps.set(appId, loaded.record);
    this.#appRegistrySeals.set(appId, loaded.meta.seal);
    return loaded.record;
  }

  // Permission decisions need a fresh registry check, not a second full package
  // read/signature pass. The package was publisher-verified during boot/install;
  // the sealed descriptor detects cross-tab install, update, move or uninstall.
  async #refreshInstalledAppForPermissionDecision(appId) {
    const current = this.#installedApps.get(appId) || null;
    if (current?.baseImage === true) return current;
    if (!this.#durableStore) return current;
    const previous = this.#installedApps.get(appId) || null;
    const knownSeal = this.#appRegistrySeals.get(appId);
    if (!previous || typeof knownSeal !== "string") return this.#refreshInstalledApp(appId);

    const meta = await this.#durableStore.get("apps/" + appId + "/meta");
    if (!meta) return this.#refreshInstalledApp(appId);
    if (meta.schema !== "bap-installed-v1" ||
        !Array.isArray(meta.entryPaths) || meta.entryPaths.length < 2 || meta.entryPaths.length > 1000 ||
        new Set(meta.entryPaths).size !== meta.entryPaths.length ||
        typeof meta.signature !== "string" ||
        !Number.isSafeInteger(meta.signatureBytesLength) || meta.signatureBytesLength < 1 ||
        meta.signatureBytesLength > 4096 ||
        !["apps", "priv-app"].includes(meta.namespace) ||
        await this.#verifyAppRegistrySeal(appId, meta) !== true) {
      throw new KernelError("E_INTEGRITY", "Durable installed app registry descriptor is invalid");
    }
    if (meta.seal === knownSeal && meta.namespace === previous.namespace) return previous;
    // Another trusted Kernel instance changed the package descriptor. Perform
    // the complete publisher-signature and file-tree recovery before deciding.
    return this.#refreshInstalledApp(appId);
  }

  get audit() {
    return this.#audit.map(entry => ({ ...entry }));
  }

  // Dynarouter is owned by Kernel. This system-only hook is used once during boot;
  // applications receive only the capability-checked core.kernel.router facade.
  _attachDynarouter(authority, router) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel boot authority required");
    if (this.#router) throw new KernelError("EEXIST", "Kernel Router is already initialized");
    for (const method of ["list", "attach", "detach", "process", "visualGraphRead", "visualGraphCommit", "status"]) {
      if (typeof router?.[method] !== "function") throw new KernelError("EINVAL", "Invalid Kernel Router implementation");
    }
    this.#router = router;
    this.#auditEvent("kernel.router.initialize", null, { implementation: router.constructor?.name || "KernelRouter" });
    return true;
  }

  _getDynarouter(authority) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel system authority required");
    if (!this.#router) throw new KernelError("ENODEV", "Kernel Router has not been initialized");
    return this.#router;
  }

  _createKernelSession(authority) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel boot authority required");
    const session = this.createSession({ appId: "kernel", uid: "system", sandboxMode: "strict" });
    this.#kernelSessions.add(session);
    this.#auditEvent("kernel.principal.initialize", session, { principal: "kernel" });
    return session;
  }

  _grantKernelCapability(authority, session, capability) {
    if (authority !== SYSTEM_AUTHORITY || !this.#kernelSessions.has(session)) {
      throw new KernelError("EACCES", "Kernel principal authority required");
    }
    this.#assertSession(session);
    const allowed = [
      "system-api.dynarouter.read", "system-api.dynarouter.edit",
      "system-api.kernel.modules.install", "system-api.kernel.modules.manage",
      "system-api.extensions.install", "system-api.extensions.manage",
      "system-api.publishers.manage", "system-api.migrations.manage",
      "system-api.graph.execute", "system-api.objects.global.read",
      "system-api.objects.global.write", "ui.design", "system.ui-design",
      "system.localization"
    ];
    if (!allowed.includes(capability)) throw new KernelError("EACCES", "Not a kernel bootstrap capability");
    this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
      scope: {}, capability, session, appId: "kernel", uid: "system",
      grantedAt: Date.now(), source: "kernel-bootstrap"
    });
    this.#auditEvent("permission.kernel_bootstrap_grant", session, { capability });
    return true;
  }

  createSession(options = {}) {
    const { appId, uid, sandboxMode = "standard" } = options;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid appId or uid");
    if (!["strict", "standard", "off"].includes(sandboxMode)) throw new KernelError("EINVAL", "Unknown isolation mode");
    const registeredApp = this.#installedApps.get(appId) || null;
    const isPrivApp = registeredApp?.namespace === "priv-app";
    if (options.isPrivApp === true && !isPrivApp) {
      throw new KernelError("EACCES", "Priv-app identity must match a Kernel-registered /priv-app manifest");
    }
    if (sandboxMode === "off") {
      const authorizer = options.authorizer;
      if (options.rootConfirmed !== true || !authorizer ||
          authorizer.appId !== appId || !authorizer.isPrivApp ||
          this.#revokedSessions.has(authorizer) || !this.#sessions.has(authorizer) ||
          !this.hasGrant(authorizer, "system-api.execution.unsandboxed")) {
        throw new KernelError("EACCES", "Unsandboxed execution requires an active same-app priv-app session, its explicit unsandboxed grant and confirmation");
      }
    }
    const session = Object.freeze({
      appId,
      uid,
      sandboxMode,
      isPrivApp,
      sessionId: this.#randomId(),
      sessionEpoch: 1
    });
    this.#sessions.add(session);
    if (!this.#sessionsByApp.has(appId)) this.#sessionsByApp.set(appId, new Set());
    this.#sessionsByApp.get(appId).add(session);
    return session;
  }

  #assertSession(session) {
    if (!session || !this.#sessions.has(session)) throw new KernelError("EACCES", "Untrusted session identity");
    if (this.#revokedSessions.has(session)) throw new KernelError("ESTALE", "Application session has been invalidated");
  }

  #invalidateAppSessions(appId) {
    const sessions = this.#sessionsByApp.get(appId);
    if (sessions) {
      for (const session of sessions) this.#revokedSessions.add(session);
      this.#sessionsByApp.delete(appId);
    }
    for (const [fd, entry] of [...this.#fds.entries()]) {
      if (entry.session?.appId === appId) this.#fds.delete(fd);
    }
    for (const pending of this.#pending.values()) {
      if (pending.session?.appId === appId && pending.status === "pending") pending.status = "denied";
    }
  }

  #randomId() {
    const data = new Uint8Array(16);
    this.#crypto.getRandomValues(data);
    return Array.from(data, b => b.toString(16).padStart(2, "0")).join("");
  }

  #auditPrincipalEvent(type, appId, uid, detail = {}) {
    const event = {
      seq: this.#auditJournalRecovered ? this.#nextSequence++ : 0,
      type,
      appId: appId || "kernel",
      uid: uid || "system",
      detail: structuredClone(detail),
      timestamp: Date.now()
    };
    this.#audit.push(event);
    if (!this.#auditJournalRecovered) this.#earlyAuditEvents.push(event);
    if (this.#audit.length > 500) this.#audit.splice(0, this.#audit.length - 500);
    this.#queueAuditJournalRecord(event);
  }

  #auditEvent(type, session, detail = {}) {
    this.#auditPrincipalEvent(type, session?.appId, session?.uid, detail);
  }

  async #withGate(callback) {
    let release;
    const previous = this.#gate;
    this.#gate = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      await this.flushAuditJournal();
      const result = await callback();
      await this.flushAuditJournal();
      return result;
    } finally {
      release();
    }
  }

  #authorizePath(session, path, operation) {
    this.#assertSession(session);
    try {
      return this.#authorizePathInternal(session, path, operation);
    } catch (error) {
      this.#auditEvent("fs.authorization_denied", session, {
        path: String(path),
        operation,
        code: error?.code || "ERROR"
      });
      throw error;
    }
  }

  #authorizePathInternal(session, path, operation) {
    this.#assertSession(session);
    const normalized = normalizeFsPath(path);
    const first = normalized.split("/")[1];

    if (["boot", "sys", "security", "modules", "priv-app", "state", "patches", "mnt"].includes(first)) {
      throw new KernelError("ENOENT", "Path is hidden in this namespace");
    }
    if (first === "vdom" && operation === "write") {
      throw new KernelError("EACCES", "VDOM writes require the Kernel bridge");
    }
    if (first === "cache" && normalized.startsWith("/cache/raw/")) {
      throw new KernelError("EACCES", "Raw cache is Kernel-managed");
    }

    if (normalized.startsWith("/users/")) {
      const match = normalized.match(/^\/users\/([^/]+)\/scoped\/([^/]+)\/data(?:\/|$)/);
      const dataRoot = match ? "/users/" + match[1] + "/scoped/" + match[2] + "/data" : null;
      if (!match || match[1] !== session.uid || match[2] !== session.appId ||
          !this.#installedApps.has(session.appId)) {
        throw new KernelError("ENOENT", "User-scoped path is outside this session namespace");
      }
      // Grants are checked after acquiring the app+user-FS leases. Checking the
      // local grant cache here would incorrectly accept revocations or reject
      // freshly committed grants from another Kernel runtime.
      return normalized;
    }

    for (const root of ["tmp/scoped", "cache/scoped", "tmp/dom"]) {
      if (normalized.startsWith("/" + root + "/")) {
        const owner = scopedOwner(normalized, root);
        if (!owner || owner.uid !== session.uid || owner.appId !== session.appId) {
          throw new KernelError("ENOENT", "Path is outside this session namespace");
        }
        return normalized;
      }
    }

    if (normalized.startsWith("/apps/")) {
      const segments = normalized.split("/");
      const owner = segments[2];
      if (owner !== session.appId || operation === "write" || segments[3] === "staging") {
        throw new KernelError("ENOENT", "Application path is not available");
      }
      return normalized;
    }

    if (normalized.startsWith("/vdom/")) {
      const match = normalized.match(/^\/vdom\/nodes\/([^/]+)\/([^/]+)\//);
      if (!match || match[1] !== session.uid || match[2] !== session.appId) {
        throw new KernelError("ENOENT", "VDOM node is outside this namespace");
      }
      return normalized;
    }

    throw new KernelError("ENOENT", "Path is not mounted in this namespace");
  }

  async readFile(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const read = async () => {
      const resolved = this.#isUserDataPath(session, normalized)
        ? await this.#resolveUserPath(session, normalized) : normalized;
      const special = this.#userFsMeta.get(resolved);
      if (special?.kind === "directory") throw new KernelError("EISDIR");
      if (special?.kind === "fifo") return this.readFifoInternal(session, resolved);
      if (special) throw new KernelError("EINVAL", "Path is not a regular file");
      const value = this.#files.get(resolved);
      if (!value) throw new KernelError("ENOENT");
      return value.slice();
    };
    return this.#isUserDataPath(session, normalized)
      ? this.#withUserFsLease(session, read, "read")
      : read();
  }

  async writeFile(session, path, value) {
    return this.#withGate(async () => {
      await this.ready;
      const requested = this.#authorizePath(session, path, "write");
      const userDataPath = this.#isUserDataPath(session, requested);
      if (requested.startsWith("/users/") && !userDataPath) {
        throw new KernelError("EISDIR", "The app data mount root is a directory");
      }
      const content = bytes(value);
      if (userDataPath) {
        return this.#withUserFsLease(session, async lease => {
          const normalized = await this.#resolveUserPath(session, requested);
          if (!this.#isDurableUserFilePath(normalized, session)) {
            throw new KernelError("EACCES", "User file target is outside app data");
          }
          if (this.#userFsMeta.get(normalized)?.kind === "directory") throw new KernelError("EISDIR");
          if (this.#userFsMeta.get(normalized)?.kind === "fifo") {
            return this.writeFifoInternal(session, normalized, content);
          }
          if (this.#userFsMeta.has(normalized)) {
            throw new KernelError("EINVAL", "Cannot overwrite a special file with regular content");
          }
          await this.#persistUserFile(session, normalized, content, lease);
          this.#files.set(normalized, content);
          const durable = this.#durableStore?.persistent === true;
          this.#auditEvent("fs.write", session, { path: normalized, bytes: content.byteLength, durable });
          return { bytesWritten: content.byteLength, durable };
        });
      }
      this.#files.set(requested, content);
      this.#auditEvent("fs.write", session, { path: requested, bytes: content.byteLength, durable: false });
      return { bytesWritten: content.byteLength, durable: false };
    });
  }

  async unlink(session, path) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      if (this.#isUserDataPath(session, normalized)) {
        return this.#withUserFsLease(session, async lease => {
          const special = this.#userFsMeta.get(normalized);
          if (special?.kind === "directory") throw new KernelError("EISDIR", "Use rmdir for directories");
          const key = await this.#userFileKey(session.uid, session.appId, normalized);
          const existed = this.#files.has(normalized) || this.#userFsMeta.has(normalized);
          if (existed && this.#durableStore) {
            await lease.renew();
            await lease.commit([{ type: "delete", key }]);
          }
          this.#files.delete(normalized);
          this.#userFsMeta.delete(normalized);
          this.#fifoStates.delete(normalized);
          if (existed) this.#auditEvent("fs.unlink", session, {
            path: normalized, durable: this.#durableStore?.persistent === true
          });
          return existed;
        });
      }
      if (normalized.startsWith("/users/")) throw new KernelError("EISDIR");
      const existed = this.#files.delete(normalized);
      if (existed) this.#auditEvent("fs.unlink", session, { path: normalized, durable: false });
      return existed;
    });
  }

  async resolve(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const inspect = async () => {
      const resolved = this.#isUserDataPath(session, normalized)
        ? await this.#resolveUserPath(session, normalized) : normalized;
      const type = this.#files.has(resolved) ? "file" : this.#userFsMeta.get(resolved)?.kind;
      if (!type && ![...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(resolved + "/"))) {
        throw new KernelError("ENOENT");
      }
      return Object.freeze({ path: resolved, type: type || "directory" });
    };
    return this.#isUserDataPath(session, normalized) ? this.#withUserFsLease(session, inspect, "read") : inspect();
  }

  async list(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const enumerate = async () => {
      const directory = this.#isUserDataPath(session, normalized)
        ? await this.#resolveUserPath(session, normalized) : normalized;
      const prefix = directory === "/" ? "/" : directory + "/";
      const children = new Map();
      for (const candidate of [...this.#files.keys(), ...this.#userFsMeta.keys()]) {
        if (!candidate.startsWith(prefix) || candidate === directory) continue;
        const rest = candidate.slice(prefix.length);
        const name = rest.split("/")[0];
        if (!name) continue;
        const immediate = !rest.includes("/");
        const type = immediate ? (this.#userFsMeta.get(candidate)?.kind || "file") : "directory";
        children.set(name, { name, type });
      }
      return [...children.values()].sort((a, b) => a.name.localeCompare(b.name));
    };
    return this.#isUserDataPath(session, normalized) ? this.#withUserFsLease(session, enumerate, "read") : enumerate();
  }

  async stat(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const inspect = async () => {
      const resolved = this.#isUserDataPath(session, normalized)
        ? await this.#resolveUserPath(session, normalized) : normalized;
      const special = this.#userFsMeta.get(resolved);
      if (this.#files.has(resolved)) {
        return Object.freeze({ path: resolved, type: "file", size: this.#files.get(resolved).byteLength });
      }
      if (special) {
        return Object.freeze({
          path: resolved, type: special.kind,
          size: special.kind === "symlink" ? encoder.encode(special.target).byteLength :
            special.kind === "fifo" ? this.#fifoStates.get(resolved)?.queuedBytes || 0 : 0
        });
      }
      const prefix = resolved + "/";
      if ([...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
        return Object.freeze({ path: resolved, type: "directory", size: 0 });
      }
      throw new KernelError("ENOENT");
    };
    return this.#isUserDataPath(session, normalized) ? this.#withUserFsLease(session, inspect, "read") : inspect();
  }

  async lstat(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const inspect = async () => {
      const special = this.#userFsMeta.get(normalized);
      if (special) return Object.freeze({
        path: normalized, type: special.kind,
        size: special.kind === "symlink" ? encoder.encode(special.target).byteLength : 0
      });
      if (this.#files.has(normalized)) return Object.freeze({
        path: normalized, type: "file", size: this.#files.get(normalized).byteLength
      });
      const prefix = normalized + "/";
      if ([...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
        return Object.freeze({ path: normalized, type: "directory", size: 0 });
      }
      throw new KernelError("ENOENT");
    };
    return this.#isUserDataPath(session, normalized) ? this.#withUserFsLease(session, inspect, "read") : inspect();
  }

  async mkdir(session, path, { recursive = false } = {}) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      if (!this.#isDurableUserFilePath(normalized, session)) throw new KernelError("EACCES");
      return this.#withUserFsLease(session, async lease => {
        if (this.#files.has(normalized) || this.#userFsMeta.has(normalized)) {
          if (recursive && this.#userFsMeta.get(normalized)?.kind === "directory") return false;
          throw new KernelError("EEXIST");
        }
        const root = this.#userDataRoot(session);
        const relative = normalized.slice(root.length).replace(/\//, "");
        if (!relative) throw new KernelError("EEXIST");
        const paths = [];
        let cursor = root;
        const parts = relative.split("/");
        for (let index = 0; index < parts.length; index++) {
          cursor += "/" + parts[index];
          const existing = this.#userFsMeta.get(cursor);
          if (this.#files.has(cursor) || existing && existing.kind !== "directory") throw new KernelError("ENOTDIR");
          if (existing?.kind === "directory") {
            if (!recursive && index === parts.length - 1) throw new KernelError("EEXIST");
            continue;
          }
          if (!recursive && index !== parts.length - 1) throw new KernelError("ENOENT", "Parent directory does not exist");
          paths.push(cursor);
        }
        const operations = [];
        const records = [];
        for (const item of paths) {
          const record = await this.#makeUserFsNodeRecord("directory", session.uid, session.appId, item);
          records.push([item, record]);
          operations.push({ type: "put", key: await this.#userFileKey(session.uid, session.appId, item), value: record });
        }
        const currentNodes = await this.#durableStore.list("fs/users/" + session.uid + "/" + session.appId + "/");
        if (currentNodes.length + operations.length > 1024) throw new KernelError("EDQUOT", "User app data filesystem node quota exceeded");
        await lease.renew();
        await lease.commit(operations);
        for (const [item, record] of records) this.#userFsMeta.set(item, {
          kind: "directory", target: null, modifiedAt: record.modifiedAt
        });
        this.#auditEvent("fs.mkdir", session, { path: normalized, recursive });
        return true;
      });
    });
  }

  async rmdir(session, path) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      if (!this.#isDurableUserFilePath(normalized, session)) throw new KernelError("EACCES");
      return this.#withUserFsLease(session, async lease => {
        if (this.#userFsMeta.get(normalized)?.kind !== "directory") throw new KernelError("ENOTDIR");
        const prefix = normalized + "/";
        if ([...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
          throw new KernelError("ENOTEMPTY");
        }
        await lease.renew();
        await lease.commit([{ type: "delete", key: await this.#userFileKey(session.uid, session.appId, normalized) }]);
        this.#userFsMeta.delete(normalized);
        this.#auditEvent("fs.rmdir", session, { path: normalized });
        return true;
      });
    });
  }

  async symlink(session, target, linkPath) {
    return this.#withGate(async () => {
      await this.ready;
      const link = this.#authorizePath(session, linkPath, "write");
      if (!this.#isDurableUserFilePath(link, session) || typeof target !== "string" || !target.length || target.length > 512) {
        throw new KernelError("EINVAL", "Symlink path or target is invalid");
      }
      return this.#withUserFsLease(session, async lease => {
        const base = link.slice(0, link.lastIndexOf("/")) || this.#userDataRoot(session);
        const absolute = target.startsWith("/") ? normalizeFsPath(target) : normalizeFsPath(base + "/" + target);
        if (!this.#isDurableUserFilePath(absolute, session)) {
          throw new KernelError("EACCES", "Symlink target must remain inside this app data root");
        }
        if (this.#files.has(link) || this.#userFsMeta.has(link)) throw new KernelError("EEXIST");
        const operations = [];
        const pending = new Map();
        await this.#ensureUserDirectories(session, link, operations, pending);
        const linkTarget = target.startsWith("/") ? absolute : target;
        const record = await this.#makeUserFsNodeRecord("symlink", session.uid, session.appId, link, linkTarget);
        operations.push({ type: "put", key: await this.#userFileKey(session.uid, session.appId, link), value: record });
        const currentNodes = await this.#durableStore.list("fs/users/" + session.uid + "/" + session.appId + "/");
        if (currentNodes.length + operations.filter(item => item.type === "put").length > 1024) {
          throw new KernelError("EDQUOT", "User app data filesystem node quota exceeded");
        }
        await lease.renew();
        await lease.commit(operations);
        for (const [directory, dirRecord] of pending) this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: dirRecord.modifiedAt
        });
        this.#userFsMeta.set(link, { kind: "symlink", target: linkTarget, modifiedAt: record.modifiedAt });
        this.#auditEvent("fs.symlink", session, { path: link, target: linkTarget });
        return true;
      });
    });
  }

  async readlink(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const inspect = async () => {
      const node = this.#userFsMeta.get(normalized);
      if (node?.kind !== "symlink") throw new KernelError("EINVAL", "Path is not a symbolic link");
      return node.target;
    };
    return this.#isUserDataPath(session, normalized) ? this.#withUserFsLease(session, inspect, "read") : inspect();
  }

  async mkfifo(session, path) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      if (!this.#isDurableUserFilePath(normalized, session)) throw new KernelError("EACCES");
      return this.#withUserFsLease(session, async lease => {
        if (this.#files.has(normalized) || this.#userFsMeta.has(normalized)) throw new KernelError("EEXIST");
        const operations = [];
        const pending = new Map();
        await this.#ensureUserDirectories(session, normalized, operations, pending);
        const record = await this.#makeUserFsNodeRecord("fifo", session.uid, session.appId, normalized);
        operations.push({ type: "put", key: await this.#userFileKey(session.uid, session.appId, normalized), value: record });
        const currentNodes = await this.#durableStore.list("fs/users/" + session.uid + "/" + session.appId + "/");
        if (currentNodes.length + operations.filter(item => item.type === "put").length > 1024) {
          throw new KernelError("EDQUOT", "User app data filesystem node quota exceeded");
        }
        await lease.renew();
        await lease.commit(operations);
        for (const [directory, dirRecord] of pending) this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: dirRecord.modifiedAt
        });
        this.#userFsMeta.set(normalized, { kind: "fifo", target: null, modifiedAt: record.modifiedAt });
        this.#fifoStates.set(normalized, { queue: [], queuedBytes: 0, readers: 0, writers: 0 });
        this.#auditEvent("fs.mkfifo", session, { path: normalized, durableMetadata: this.#durableStore.persistent === true });
        return true;
      });
    });
  }

  readFifoInternal(session, path) {
    const state = this.#fifoStates.get(path);
    if (!state) throw new KernelError("EIO", "FIFO runtime state is unavailable");
    if (!state.queue.length) throw new KernelError("EAGAIN", "FIFO has no buffered data");
    const value = state.queue.shift();
    state.queuedBytes -= value.byteLength;
    return value.slice();
  }

  writeFifoInternal(session, path, value) {
    const state = this.#fifoStates.get(path);
    if (!state) throw new KernelError("EIO", "FIFO runtime state is unavailable");
    if (!state.readers) throw new KernelError("EPIPE", "FIFO has no open readers");
    if (value.byteLength > 65536 - state.queuedBytes) throw new KernelError("EAGAIN", "FIFO buffer is full");
    state.queue.push(value.slice());
    state.queuedBytes += value.byteLength;
    return { bytesWritten: value.byteLength, durable: false, fifo: true };
  }

  async #renameUserFsUnderLease(session, source, destination, lease) {
    if (!this.#isDurableUserFilePath(source, session) ||
        !this.#isDurableUserFilePath(destination, session)) {
      throw new KernelError("EXDEV", "Durable rename must remain inside this app's user data tree");
    }
    if (destination.startsWith(source + "/")) {
      throw new KernelError("EINVAL", "Cannot move a directory into its own descendant");
    }
    const moving = [...this.#files.entries()].filter(([path]) =>
      path === source || path.startsWith(source + "/")
    );
    const movingMeta = [...this.#userFsMeta.entries()].filter(([path]) =>
      path === source || path.startsWith(source + "/")
    );
    if (!moving.length && !movingMeta.length) throw new KernelError("ENOENT");
    if ([...this.#files.keys(), ...this.#userFsMeta.keys()].some(path =>
        path === destination || path.startsWith(destination + "/"))) {
      throw new KernelError("EEXIST");
    }

    const replacements = moving.map(([path, value]) => [destination + path.slice(source.length), value]);
    const metaReplacements = movingMeta.map(([path, node]) => [destination + path.slice(source.length), node]);
    const allPaths = [
      ...moving.map(([path]) => path), ...movingMeta.map(([path]) => path),
      ...replacements.map(([path]) => path), ...metaReplacements.map(([path]) => path)
    ];
    if (allPaths.some(path => !this.#isDurableUserFilePath(path, session))) {
      throw new KernelError("EXDEV", "Durable rename must remain inside this app's user data tree");
    }

    const ownerPrefix = "fs/users/" + session.uid + "/" + session.appId + "/";
    const existingRecords = await this.#durableStore.list(ownerPrefix);
    if (existingRecords.length > 1024) throw new KernelError("EDQUOT");
    const movingKeys = new Set();
    const operations = [];
    for (const oldPath of [...moving.map(([path]) => path), ...movingMeta.map(([path]) => path)]) {
      const oldKey = await this.#userFileKey(session.uid, session.appId, oldPath);
      movingKeys.add(oldKey);
      operations.push({ type: "delete", key: oldKey });
    }
    const retainedBytes = existingRecords.reduce((sum, item) =>
      sum + (movingKeys.has(item.key) ? 0 : Number(item.value?.byteLength) || 0), 0);
    const movedBytes = replacements.reduce((sum, [, value]) => sum + value.byteLength, 0);
    const totalCount = existingRecords.length - movingKeys.size + replacements.length + metaReplacements.length;
    if (retainedBytes + movedBytes > 64 * 1024 * 1024 ||
        totalCount > 1024 || operations.length + replacements.length + metaReplacements.length > 10000) {
      throw new KernelError("EDQUOT", "Durable rename exceeds user data quota");
    }
    const pending = new Map();
    await this.#ensureUserDirectories(session, destination, operations, pending);
    if (totalCount + pending.size > 1024) {
      throw new KernelError("EDQUOT", "Durable rename exceeds user filesystem node quota");
    }
    for (const [newPath, value] of replacements) {
      const record = await this.#makeUserFileRecord(session.uid, session.appId, newPath, value);
      operations.push({ type: "put", key: await this.#userFileKey(session.uid, session.appId, newPath), value: record });
    }
    for (const [newPath, node] of metaReplacements) {
      const record = await this.#makeUserFsNodeRecord(node.kind, session.uid, session.appId, newPath, node.target);
      operations.push({ type: "put", key: await this.#userFileKey(session.uid, session.appId, newPath), value: record });
    }

    await lease.renew();
    await lease.commit(operations);
    for (const [directory, record] of pending) {
      this.#userFsMeta.set(directory, { kind: "directory", target: null, modifiedAt: record.modifiedAt });
    }
    for (const [path] of moving) this.#files.delete(path);
    for (const [path] of movingMeta) this.#userFsMeta.delete(path);
    for (const [path, value] of replacements) this.#files.set(path, value);
    for (const [path, node] of metaReplacements) this.#userFsMeta.set(path, node);
    for (const [oldPath] of movingMeta) {
      const newPath = destination + oldPath.slice(source.length);
      const state = this.#fifoStates.get(oldPath);
      if (state) {
        this.#fifoStates.delete(oldPath);
        this.#fifoStates.set(newPath, state);
      }
    }
    this.#auditEvent("fs.rename", session, {
      from: source, to: destination,
      entries: moving.length + movingMeta.length,
      durable: this.#durableStore.persistent === true
    });
    return { moved: moving.length + movingMeta.length };
  }

  async rename(session, from, to) {
    return this.#withGate(async () => {
      await this.ready;
      const source = this.#authorizePath(session, from, "write");
      const destination = this.#authorizePath(session, to, "write");
      if (source === destination) return { moved: 0 };
      if (source.split("/")[1] !== destination.split("/")[1]) throw new KernelError("EXDEV");
      const sourceIsUserData = this.#isUserDataPath(session, source);
      const destinationIsUserData = this.#isUserDataPath(session, destination);
      if (source.startsWith("/users/") || destination.startsWith("/users/")) {
        if (!sourceIsUserData || !destinationIsUserData) throw new KernelError("EXDEV");
        return this.#withUserFsLease(session, lease =>
          this.#renameUserFsUnderLease(session, source, destination, lease)
        );
      }
      const moving = [...this.#files.entries()].filter(([path]) =>
        path === source || path.startsWith(source + "/")
      );
      if (!moving.length) throw new KernelError("ENOENT");
      if ([...this.#files.keys()].some(path => path === destination || path.startsWith(destination + "/"))) {
        throw new KernelError("EEXIST");
      }
      const replacements = moving.map(([path, value]) => [destination + path.slice(source.length), value]);
      for (const [path] of moving) this.#files.delete(path);
      for (const [path, value] of replacements) this.#files.set(path, value);
      this.#auditEvent("fs.rename", session, { from: source, to: destination, entries: moving.length, durable: false });
      return { moved: moving.length };
    });
  }

  async fsync(session, path) {
    await this.ready;
    const normalized = this.#authorizePath(session, path, "read");
    const inspect = async () => {
      const exists = this.#files.has(normalized) || this.#userFsMeta.has(normalized) ||
        [...this.#files.keys(), ...this.#userFsMeta.keys()].some(key => key.startsWith(normalized + "/"));
      if (!exists) throw new KernelError("ENOENT");
      const durablePath = this.#isUserDataPath(session, normalized);
      return {
        durable: durablePath && this.#durableStore?.persistent === true,
        persistent: this.#durableStore?.persistent === true,
        adapter: this.#durableStore?.persistent === true ? "indexeddb" : "memory"
      };
    };
    return this.#isUserDataPath(session, normalized) ? this.#withUserFsLease(session, inspect, "read") : inspect();
  }

  openFile(session, path, mode = "read") {
    const normalized = this.#authorizePath(session, path, mode === "write" ? "write" : "read");
    if (!["read", "write"].includes(mode)) throw new KernelError("EINVAL");
    if (this.#isUserDataPath(session, normalized)) {
      const capability = mode === "read" ? "files.user.read" : "files.user.write";
      if (!this.hasGrant(session, capability, { path: "app-data", mode })) {
        throw new KernelError("EACCES", "App filesystem capability is not granted: " + capability);
      }
    }
    const fd = "fd-" + this.#randomId();
    const fifo = this.#userFsMeta.get(normalized)?.kind === "fifo";
    if (fifo) {
      const state = this.#fifoStates.get(normalized);
      if (!state) throw new KernelError("EIO", "FIFO runtime state is unavailable");
      if (mode === "read") state.readers++;
      else state.writers++;
    }
    this.#fds.set(fd, { session, path: normalized, mode, sessionEpoch: session.sessionEpoch, fifo });
    return fd;
  }

  async readFd(session, fd) {
    const entry = this.#fds.get(fd);
    if (!entry || entry.session !== session || entry.sessionEpoch !== session.sessionEpoch || entry.mode !== "read") {
      if (this.#sessions.has(session)) this.#auditEvent("fd.access_denied", session, { fd, operation: "read", code: "ESTALE" });
      throw new KernelError("ESTALE", "FD does not belong to this session");
    }
    if (entry.fifo) return this.readFifoInternal(session, entry.path);
    return this.readFile(session, entry.path);
  }

  async writeFd(session, fd, value) {
    const entry = this.#fds.get(fd);
    if (!entry || entry.session !== session || entry.sessionEpoch !== session.sessionEpoch || entry.mode !== "write") {
      if (this.#sessions.has(session)) this.#auditEvent("fd.access_denied", session, { fd, operation: "write", code: "ESTALE" });
      throw new KernelError("ESTALE", "FD does not belong to this session");
    }
    if (entry.fifo) return this.writeFifoInternal(session, entry.path, bytes(value));
    return this.writeFile(session, entry.path, value);
  }

  closeFd(session, fd) {
    const entry = this.#fds.get(fd);
    if (!entry || entry.session !== session) throw new KernelError("ESTALE");
    if (entry.fifo) {
      const state = this.#fifoStates.get(entry.path);
      if (state) {
        if (entry.mode === "read") state.readers = Math.max(0, state.readers - 1);
        else state.writers = Math.max(0, state.writers - 1);
      }
    }
    this.#fds.delete(fd);
  }

  requestGrant(session, capability, scope = {}) {
    this.#assertSession(session);
    const app = this.#installedApps.get(session.appId) || null;
    const legacySystemCapability = [
      "audio.out.speaker", "fs.io.transform", "network.configure",
      "system-api.graph.execute", "system-api.objects.global.read",
      "system-api.objects.global.write"
    ].includes(capability);
    if ((!legacySystemCapability && !REQUESTABLE_PERMISSION_IDS.includes(capability)) ||
        (PRIV_APP_PERMISSION_IDS.includes(capability) &&
          !permissionAllowedForSession(session, app, capability))) {
      this.#auditEvent("permission.reject", session, { capability, reason: "unknown_or_unsupported" });
      throw new KernelError("EACCES", "Unknown or unsupported capability");
    }
    const normalizedScope = normalizeGrantScope(capability, scope);
    const principal = principalKey(session) + ":" + capability;
    const scopeKey = JSON.stringify(normalizedScope);
    const key = principal + ":" + scopeKey;
    if (this.#grants.has(key)) return { status: "granted", capability };
    const pending = [...this.#pending.values()].find(item => item.key === key && item.status === "pending");
    if (pending) return { status: "pending", requestId: pending.id, capability };
    const id = "perm-" + this.#randomId();
    this.#pending.set(id, {
      id, key, principal, session, capability, scope: normalizedScope,
      status: "pending", requestedAt: Date.now()
    });
    this.#auditEvent("permission.request", session, { capability, scope: normalizedScope });
    return { status: "pending", requestId: id, capability };
  }

  permissionRequestStatus(session, requestId) {
    this.#assertSession(session);
    if (typeof requestId !== "string" || !requestId || requestId.length > 128) {
      throw new KernelError("EINVAL", "Invalid permission request identifier");
    }
    const item = this.#pending.get(requestId);
    if (!item) return "expired";
    if (item.session !== session) {
      throw new KernelError("EACCES", "Permission request belongs to another application session");
    }
    if (item.status === "granted" && !this.hasGrant(session, item.capability, item.scope)) return "revoked";
    return item.status;
  }

  hasGrant(session, capability, requestedScope = {}) {
    this.#assertSession(session);
    const principal = principalKey(session) + ":" + capability;
    for (const [key, grant] of this.#grants) {
      if (!key.startsWith(principal + ":")) continue;
      if (!requestedScope || !Object.keys(requestedScope).length) return true;
      if (capability === "network.egress") {
        if (grant.scope.origin !== requestedScope.origin) continue;
        if (!(grant.scope.methods || []).includes(String(requestedScope.method || "").toUpperCase())) continue;
        return true;
      }
      if (requestedScope.path !== undefined && grant.scope.path !== requestedScope.path) continue;
      if (requestedScope.mode !== undefined && grant.scope.mode !== requestedScope.mode) continue;
      if (requestedScope.mockId !== undefined && grant.scope.mockId !== requestedScope.mockId) continue;
      if (requestedScope.io !== undefined &&
          JSON.stringify(grant.scope.io || {}) !== JSON.stringify(requestedScope.io)) continue;
      if (requestedScope.position !== undefined &&
          JSON.stringify(grant.scope.position || {}) !== JSON.stringify(requestedScope.position)) continue;
      if (Object.keys(requestedScope).length) return true;
    }
    return false;
  }

  readGraphObject(session, scope, name, scopeId = session?.sessionId) {
    this.#assertSession(session);
    if (!["global", "local"].includes(scope) || typeof name !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(name)) {
      throw new KernelError("EINVAL", "Invalid graph object scope or name");
    }
    let store;
    let key;
    if (scope === "global") {
      if (!this.hasGrant(session, "system-api.objects.global.read")) {
        this.#auditEvent("graph.object.read_denied", session, { scope, name });
        throw new KernelError("EACCES", "Global object read capability is not granted");
      }
      store = this.#globalObjects;
      key = name;
    } else {
      if (typeof scopeId !== "string" || scopeId.length > 128 ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(scopeId)) {
        throw new KernelError("EINVAL", "Invalid local object scope id");
      }
      store = this.#localObjects;
      key = principalKey(session) + ":" + scopeId + ":" + name;
    }
    if (!store.has(key)) throw new KernelError("ENOENT", "Graph object does not exist: " + name);
    return structuredClone(store.get(key));
  }

  writeGraphObject(session, scope, name, value, scopeId = session?.sessionId) {
    this.#assertSession(session);
    if (!["global", "local"].includes(scope) || typeof name !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(name)) {
      throw new KernelError("EINVAL", "Invalid graph object scope or name");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new KernelError("EINVAL", "Graph variables store key-value objects only");
    }
    let store;
    let key;
    if (scope === "global") {
      if (!this.hasGrant(session, "system-api.objects.global.write")) {
        this.#auditEvent("graph.object.write_denied", session, { scope, name });
        throw new KernelError("EACCES", "Global object write capability is not granted");
      }
      store = this.#globalObjects;
      key = name;
    } else {
      if (typeof scopeId !== "string" || scopeId.length > 128 ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(scopeId)) {
        throw new KernelError("EINVAL", "Invalid local object scope id");
      }
      store = this.#localObjects;
      key = principalKey(session) + ":" + scopeId + ":" + name;
    }
    const clone = structuredClone(value);
    store.set(key, clone);
    this.#auditEvent("graph.object.write", session, { scope, name, scopeId: scope === "local" ? scopeId : null });
    return structuredClone(clone);
  }

  deleteGraphObject(session, scope, name, scopeId = session?.sessionId) {
    this.#assertSession(session);
    if (!["global", "local"].includes(scope) || typeof name !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(name)) {
      throw new KernelError("EINVAL", "Invalid graph object scope or name");
    }
    let store;
    let key;
    if (scope === "global") {
      if (!this.hasGrant(session, "system-api.objects.global.write")) {
        this.#auditEvent("graph.object.delete_denied", session, { scope, name });
        throw new KernelError("EACCES", "Global object write capability is not granted");
      }
      store = this.#globalObjects;
      key = name;
    } else {
      if (typeof scopeId !== "string" || scopeId.length > 128 ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(scopeId)) {
        throw new KernelError("EINVAL", "Invalid local object scope id");
      }
      store = this.#localObjects;
      key = principalKey(session) + ":" + scopeId + ":" + name;
    }
    const removed = store.delete(key);
    if (removed) this.#auditEvent("graph.object.delete", session, { scope, name, scopeId: scope === "local" ? scopeId : null });
    return removed;
  }

  revokeGrant(session, capability) {
    this.#assertSession(session);
    return this.#withDurableLease("apps/locks/" + session.appId, async lease =>
      this.#withGate(async () => {
        await this.#grantRecoveryPromise;
        const durableMeta = this.#durableStore
          ? await this.#durableStore.get("apps/" + session.appId + "/meta")
          : null;
        const hasManagedApp = this.#installedApps.has(session.appId) || durableMeta !== null;
        if (hasManagedApp && !await this.#refreshInstalledApp(session.appId)) {
          throw new KernelError("ENOENT", "Application is not installed");
        }
        const grantKey = this.#grantStorageKey(session.uid, session.appId, capability);
        if (this.#durableStore) {
          await lease.renew();
          await lease.commit([{ type: "delete", key: grantKey }]);
        }
        const principal = principalKey(session) + ":" + capability + ":";
        let revoked = false;
        for (const key of [...this.#grants.keys()]) {
          if (key.startsWith(principal)) revoked = this.#grants.delete(key) || revoked;
        }
        this.#auditEvent("permission.revoke", session, { capability, revoked });
        return revoked;
      })
    );
  }

  async commitWithCapability(session, capability, commit, scope = {}) {
    return this.#withGate(async () => {
      this.#assertSession(session);
      if (!this.hasGrant(session, capability, scope)) {
        this.#auditEvent("authorization.denied", session, { capability, scope, reason: "revoked_before_commit" });
        throw new KernelError("EACCES", "Capability revoked before commit");
      }
      const result = await commit();
      this.#auditEvent("operation.commit", session, { capability, scope });
      return result;
    });
  }

  async _decideFromTrustedUI(authority, requestId, approved, scopeOverride = undefined) {
    if (authority !== UI_AUTHORITY) throw new KernelError("EACCES", "Trusted UI authority required");
    const initial = this.#pending.get(requestId);
    if (!initial) throw new KernelError("ESTALE", "Permission request expired");
    const appId = initial.session?.appId;
    if (!SAFE_ID.test(appId || "")) throw new KernelError("ESTALE", "Permission request has no valid app session");
    return this.#withDurableLease("apps/locks/" + appId, async lease =>
      this.#withGate(async () => {
        const item = this.#pending.get(requestId);
        if (!item || item.status !== "pending") throw new KernelError("ESTALE", "Permission request expired");
        await this.#grantRecoveryPromise;
        const durableMeta = this.#durableStore
          ? await this.#durableStore.get("apps/" + appId + "/meta")
          : null;
        const hasManagedApp = this.#installedApps.has(appId) || durableMeta !== null;
        const app = hasManagedApp ? await this.#refreshInstalledAppForPermissionDecision(appId) : null;
        if (hasManagedApp && !app) {
          throw new KernelError("ENOENT", "Application was uninstalled before permission decision");
        }
        if (approved && app && (!app.requested.includes(item.capability) ||
            !permissionAllowedForSession(item.session, app, item.capability) &&
              !APP_PERMISSION_IDS.includes(item.capability))) {
          item.status = "denied";
          this.#auditEvent("permission.reject", item.session, {
            capability: item.capability, reason: "capability_removed_by_update"
          });
          throw new KernelError("EACCES", "Updated application no longer requests this permission");
        }
        const normalizedScope = approved && scopeOverride !== undefined
          ? normalizeGrantScope(item.capability, scopeOverride) : item.scope;
        const nextKey = item.principal + ":" + item.capability + ":" + JSON.stringify(normalizedScope);
        if (approved) {
          await this.#persistGrant(item.session.uid, appId, item.capability, normalizedScope, Date.now(), lease);
        }
        item.status = approved ? "granted" : "denied";
        item.scope = normalizedScope;
        item.key = nextKey;
        if (approved) {
          this.#grants.set(item.key, {
            scope: item.scope, capability: item.capability, session: item.session,
            appId, uid: item.session.uid, grantedAt: Date.now()
          });
        }
        this.#auditEvent(approved ? "permission.grant" : "permission.deny", item.session, {
          capability: item.capability,
          scope: item.scope,
          requestId
        });
        return { status: item.status, capability: item.capability };
      })
    );
  }

  async #readVisualGraphState() {
    const key = "state/visual-graph";
    let record = null;
    if (this.#durableStore?.get) {
      record = await this.#durableStore.get(key);
    } else {
      const value = this.#files.get("/state/visual-graph.json");
      if (value) {
        try { record = JSON.parse(text(value)); }
        catch { throw new KernelError("E_INTEGRITY", "VisualGraph memory record is malformed"); }
      }
    }
    if (!record) return { generation: 0, graph: null };
    if (record.schema !== "visual-graph-v1" ||
        !Number.isSafeInteger(record.generation) || record.generation < 1 ||
        !record.graph || typeof record.graph !== "object" || Array.isArray(record.graph) ||
        typeof record.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) {
      throw new KernelError("E_INTEGRITY", "VisualGraph durable record is malformed");
    }
    const { seal, ...payload } = record;
    const valid = await this.#crypto.subtle.verify(
      "HMAC",
      await this.#masterKeyPromise,
      decodeHex(seal),
      encoder.encode(JSON.stringify(payload))
    );
    if (!valid) throw new KernelError("E_INTEGRITY", "VisualGraph HMAC verification failed");
    return { generation: record.generation, graph: structuredClone(record.graph) };
  }

  async #sealVisualGraphRecord(payload) {
    const signature = new Uint8Array(await this.#crypto.subtle.sign(
      "HMAC",
      await this.#masterKeyPromise,
      encoder.encode(JSON.stringify(payload))
    ));
    const seal = [...signature].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return { ...payload, seal };
  }

  async _system(authority, operation, ...args) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel system service only");
    switch (operation) {
      case "grantBuiltin": {
        const [session, capability] = args;
        this.#assertSession(session);
        if (![
          "ui.design", "system.ui-design", "system.localization", "system.window-manager",
          "system.app-manager", "system.permissions", "system.network", "system.cache",
          "device.location", "device.camera",
          "system-api.dynarouter.read", "system-api.dynarouter.edit", "system-api.graph.execute",
          "system-api.objects.global.read", "system-api.objects.global.write",
          "system-api.publishers.manage", "network.configure"
        ].includes(capability)) throw new KernelError("EACCES", "Not a builtin capability");
        this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
          scope: {}, capability, session, appId: session.appId, uid: session.uid, grantedAt: Date.now()
        });
        this.#auditEvent("permission.builtin_grant", session, { capability });
        return true;
      }
      case "auditPermissionUse": {
        const [session, capability, operation] = args;
        this.#assertSession(session);
        this.#auditEvent("permission.use", session, { capability, operation: String(operation || "api") });
        return true;
      }
      case "auditDenied": {
        const [session, operation, target, reason] = args;
        this.#assertSession(session);
        this.#auditEvent("authorization.denied", session, {
          operation, target, reason: String(reason || "capability_missing")
        });
        return true;
      }
      case "graphHandlerAudit": {
        const [session, action, detail] = args;
        this.#assertSession(session);
        this.#auditEvent("graph.handler." + String(action), session, detail || {});
        return true;
      }
      case "cacheIntegrityFailure": {
        const [logicalKey, expected, actual] = args;
        this.#auditEvent("cache.integrity_failure", null, {
          logicalKey: String(logicalKey), expected, actual
        });
        return true;
      }
      case "compiledIntegrityFailure": {
        const [key, reason] = args;
        this.#auditEvent("threadgen.integrity_failure", null, { key, reason });
        return true;
      }
      case "vdomCommit": {
        const [session, nodeId, descriptor] = args;
        this.#assertSession(session);
        if (!SAFE_ID.test(nodeId) || !descriptor || typeof descriptor !== "object" || typeof descriptor.tag !== "string") {
          throw new KernelError("EINVAL", "Invalid VDOM descriptor");
        }
        const path = `/vdom/nodes/${session.uid}/${session.appId}/${nodeId}.json`;
        this.#files.set(path, bytes(JSON.stringify(descriptor)));
        this.#auditEvent("vdom.commit", session, { nodeId, path });
        return { path };
      }
      case "vdomRead": {
        const [session, nodeId] = args;
        this.#assertSession(session);
        const path = `/vdom/nodes/${session.uid}/${session.appId}/${nodeId}.json`;
        const value = this.#files.get(path);
        if (!value) throw new KernelError("ENOENT");
        return JSON.parse(text(value));
      }
      case "visualGraphRead": {
        return await this.#readVisualGraphState();
      }
      case "visualGraphCommit": {
        const [graph, expectedGeneration] = args;
        const path = "/state/visual-graph.json";
        const key = "state/visual-graph";
        const lease = this.#durableStore?.acquireLease
          ? await this.#durableStore.acquireLease("locks/state/visual-graph", {
              ttlMs: 15000,
              cryptoProvider: this.#crypto
            })
          : null;
        if (this.#durableStore && !lease) {
          throw new KernelError("ENOSYS", "Durable VisualGraph commits require fenced storage leases");
        }
        try {
          const current = await this.#readVisualGraphState();
          if (current.generation !== expectedGeneration) {
            throw new KernelError("ESTALE", "VisualGraph changed since it was read");
          }
          const generation = current.generation + 1;
          const snapshot = structuredClone(graph);
          snapshot.generation = generation;
          const payload = { schema: "visual-graph-v1", generation, graph: snapshot };
          const serialized = JSON.stringify(payload);
          if (serialized.length > 4 * 1024 * 1024) {
            throw new KernelError("EFBIG", "VisualGraph exceeds the 4 MiB kernel limit");
          }
          const record = await this.#sealVisualGraphRecord(payload);
          if (lease) {
            await lease.commit([{ type: "put", key, value: record }]);
          } else {
            this.#files.set(path, bytes(JSON.stringify(record)));
          }
          this.#auditEvent("router.visual_graph.commit", null, {
            generation, nodes: snapshot.nodes.length, edges: snapshot.edges.length
          });
          return { generation, committed: true };
        } finally {
          await lease?.release?.().catch(() => {});
        }
      }
      case "cachePut": {
        const [sha, value] = args;
        if (!/^[a-f0-9]{64}$/.test(sha)) throw new KernelError("EINVAL");
        this.#files.set("/cache/raw/" + sha, bytes(value));
        return "/cache/raw/" + sha;
      }
      case "cacheRead": {
        const [sha] = args;
        const value = this.#files.get("/cache/raw/" + sha);
        if (!value) throw new KernelError("ENOENT");
        return value.slice();
      }
      case "cacheIndexSet": {
        const [keyHash, sha] = args;
        this.#files.set("/cache/index/" + keyHash + ".json", bytes(JSON.stringify({ sha256: sha, lastAccess: Date.now() })));
        return true;
      }
      case "cacheIndexGet": {
        const [keyHash] = args;
        const path = "/cache/index/" + keyHash + ".json";
        const value = this.#files.get(path);
        if (!value) return null;
        const record = JSON.parse(text(value));
        record.lastAccess = Date.now();
        this.#files.set(path, bytes(JSON.stringify(record)));
        return record.sha256;
      }
      case "cacheIndexDelete": {
        const [keyHash] = args;
        return this.#files.delete("/cache/index/" + keyHash + ".json");
      }
      case "cacheList": return [...this.#files.keys()].filter(path => path.startsWith("/cache/raw/"));
      case "cacheListReferenced": return [...this.#files.entries()]
        .filter(([path]) => path.startsWith("/cache/index/"))
        .map(([, value]) => JSON.parse(text(value)).sha256);
      case "networkAudit": {
        const [session, type, detail] = args;
        this.#assertSession(session);
        this.#auditEvent(type, session, detail);
        return true;
      }
      case "cacheDelete": {
        const [sha] = args;
        return this.#files.delete("/cache/raw/" + sha);
      }
      case "compiledPut": {
        const [key, record] = args;
        this.#compiled.set(key, structuredClone(record));
        return true;
      }
      case "compiledGet": {
        const [key] = args;
        const value = this.#compiled.get(key);
        return value ? structuredClone(value) : null;
      }
      case "compiledDelete": {
        const [key] = args;
        return this.#compiled.delete(key);
      }
      case "startTransform": {
        const [session, handlerInstance, metadata] = args;
        this.#assertSession(session);
        if (!this.hasGrant(session, "fs.io.transform")) throw new KernelError("EACCES", "Missing fs.io.transform grant");
        const token = "xform-" + this.#randomId();
        this.#transformOperations.set(token, {
          session, handlerInstance, metadata: structuredClone(metadata), state: "pending"
        });
        return token;
      }
      case "rejectTransform": {
        const [session, handlerInstance, expectedToken, reason] = args;
        this.#assertSession(session);
        const op = this.#transformOperations.get(expectedToken);
        if (op && op.session === session && op.handlerInstance === handlerInstance) {
          this.#transformOperations.delete(expectedToken);
        }
        this.#auditEvent("transform.reject", session, { reason: String(reason || "invalid_response") });
        return false;
      }
      case "consumeTransform": {
        const [session, handlerInstance, token] = args;
        this.#assertSession(session);
        const op = this.#transformOperations.get(token);
        if (!op || op.state !== "pending" || op.session !== session || op.handlerInstance !== handlerInstance) {
          this.#auditEvent("transform.reject", session, { reason: "token_mismatch_or_replay" });
          throw new KernelError("EACCES", "Transform request token mismatch or replay");
        }
        if (!this.hasGrant(session, "fs.io.transform")) {
          this.#transformOperations.delete(token);
          this.#auditEvent("transform.reject", session, { reason: "grant_revoked_before_commit" });
          throw new KernelError("EACCES", "Transform grant revoked before commit");
        }
        op.state = "consumed";
        this.#transformOperations.delete(token);
        return { ...op.metadata };
      }
      default: throw new KernelError("ENOSYS", "Unknown mock system operation");
    }
  }

  _grantCriticalBuiltin(authority, session, capability) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel bootstrap authority required");
    this.#assertSession(session);
    const app = this.#installedApps.get(session.appId);
    if (session.uid !== "system" || !app || app.baseImage !== true || app.namespace !== "priv-app" ||
        !["service", "permissions-manager"].includes(app.trustedRole) ||
        !app.requested.includes(capability) ||
        !Array.isArray(app.bootstrapCapabilities) || !app.bootstrapCapabilities.includes(capability)) {
      this.#auditEvent("permission.bootstrap_reject", session, { capability, reason: "not_declared_critical" });
      throw new KernelError("EACCES", "Capability is not declared as a critical bootstrap permission for this base-image priv-app");
    }
    this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
      scope: {}, capability, session, appId: session.appId, uid: session.uid,
      grantedAt: Date.now(), source: "trusted-base-image"
    });
    this.#auditEvent("permission.bootstrap_grant", session, {
      capability, source: "trusted-base-image", role: app.trustedRole
    });
    return true;
  }

  _grantBuiltin(authority, session, capability) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel system authority required");
    this.#assertSession(session);
    if (![
      "ui.design", "system.ui-design", "system.localization", "system.window-manager",
      "system.app-manager", "system.permissions", "system.network", "system.cache",
      "device.location", "device.camera",
      "system-api.kernel.modules.install", "system-api.kernel.modules.manage",
      "system-api.extensions.install", "system-api.extensions.manage",
      "system-api.publishers.manage", "system-api.migrations.manage",
      "system-api.dynarouter.read", "system-api.dynarouter.edit", "system-api.graph.execute",
      "system-api.objects.global.read", "system-api.objects.global.write", "network.configure"
    ].includes(capability)) throw new KernelError("EACCES", "Not a builtin capability");
    this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
      scope: {}, capability, session, appId: session.appId, uid: session.uid, grantedAt: Date.now()
    });
    this.#auditEvent("permission.builtin_grant", session, { capability });
    return true;
  }

  async _signCompiled(authority, payload) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    const key = await this.#masterKeyPromise;
    return this.#crypto.subtle.sign("HMAC", key, bytes(payload));
  }

  async _verifyCompiled(authority, payload, signature) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    const key = await this.#masterKeyPromise;
    return this.#crypto.subtle.verify("HMAC", key, signature, bytes(payload));
  }

  async _signBap(authority, entries) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    const payload = await packageSignaturePayload(entries, this.#crypto);
    const key = await this.#masterKeyPromise;
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return JSON.stringify({
      algorithm: "HMAC-SHA256",
      key_id: "mock-publisher-root",
      signature: Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("")
    });
  }

  async #prepareBap(blob, suppliedSignature) {
    await this.ready;
    let parsed;
    try {
      parsed = await readBapArchive(blob);
    } catch (error) {
      this.#auditEvent("app.install.reject", null, {
        reason: error?.code || "zip_parse_error",
        message: String(error?.message || "ZIP parsing failed")
      });
      throw error;
    }
    const { entries, totalUncompressedBytes, fileCount } = parsed;
    const manifestBytes = entries.get("manifest.json");
    const signatureBytes = entries.get("signature.sig");
    if (!manifestBytes || !signatureBytes) throw new KernelError("EINVAL", "manifest.json and signature.sig are required");

    let manifest;
    let signatureEnvelope;
    let signatureText;
    try {
      manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
      signatureText = new TextDecoder("utf-8", { fatal: true }).decode(signatureBytes).trim();
      signatureEnvelope = JSON.parse(signatureText);
    } catch {
      throw new KernelError("EINVAL", "Invalid manifest or signature encoding");
    }
    if (suppliedSignature !== undefined && suppliedSignature !== signatureText) {
      this.#auditEvent("app.install.reject", null, { reason: "external_signature_mismatch" });
      throw new KernelError("E_INTEGRITY", "Provided signature does not match signature.sig");
    }
    if (typeof signatureEnvelope?.signature !== "string" ||
        typeof signatureEnvelope?.algorithm !== "string" ||
        typeof signatureEnvelope?.key_id !== "string") {
      throw new KernelError("E_INTEGRITY", "Unsupported or untrusted package signature envelope");
    }

    const manifestValidation = validateBapManifest(manifest, entries);
    const applicationEntry = manifestValidation.entry;
    const packageLocales = manifestValidation.locales;

    const valid = await this.#verifyBapSignature(entries, signatureEnvelope);
    if (!valid) {
      this.#auditEvent("app.install.reject", null, { appId: manifest.id, reason: "signature_invalid" });
      throw new KernelError("E_INTEGRITY", "Package signature verification failed");
    }

    return Object.freeze({
      entries,
      totalUncompressedBytes,
      fileCount,
      manifestBytes: manifestBytes.slice(),
      signatureBytes: signatureBytes.slice(),
      signatureText,
      signatureEnvelope,
      manifest,
      validation: manifestValidation
    });
  }

  async _installBap(authority, blob, suppliedSignature) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    const prepared = await this.#prepareBap(blob, suppliedSignature);
    const {
      entries, totalUncompressedBytes, fileCount,
      manifestBytes, signatureBytes, signatureText, manifest,
      validation: manifestValidation
    } = prepared;
    const applicationEntry = manifestValidation.entry;
    const packageLocales = manifestValidation.locales;

    return this.#withDurableLease("apps/locks/" + manifest.id, async lease => this.#withGate(async () => {
      if (await this.#refreshInstalledApp(manifest.id)) {
        throw new KernelError("EEXIST", "Application already installed");
      }
      const record = Object.freeze({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        requested: [...manifestValidation.requested],
        provides: structuredClone(manifestValidation.provides),
        locales: packageLocales ? structuredClone(packageLocales) : null,
        entry: applicationEntry,
        icon: manifestValidation.icon,
        desktop: manifestValidation.desktop,
        fileCount,
        totalUncompressedBytes,
        state: "installed",
        namespace: "apps"
      });
      if (this.#durableStore) {
        const durablePrefix = "apps/" + manifest.id + "/";
        const entryPaths = [...entries.keys()].filter(path => path !== "signature.sig");
        const operations = entryPaths.map(path => ({
          type: "put", key: durablePrefix + "files/" + path, value: entries.get(path).slice()
        }));
        const meta = {
          schema: "bap-installed-v1", namespace: "apps", signature: signatureText,
          signatureBytesLength: signatureBytes.byteLength, entryPaths
        };
        meta.seal = await this.#appRegistrySeal(manifest.id, meta);
        operations.push({ type: "put", key: durablePrefix + "meta", value: meta });
        if (this.#preinstalledAppIds.has(manifest.id)) {
          operations.push({ type: "delete", key: "apps/preinstall-suppressed/" + manifest.id });
        }
        await lease.renew();
        await lease.commit(operations);
        this.#appRegistrySeals.set(manifest.id, meta.seal);
      }
      // Publish into the in-memory namespace only after the durable transaction commits.
      const stagingPrefix = `/apps/${manifest.id}/staging/`;
      const staging = new Map([[stagingPrefix + "manifest.json", manifestBytes.slice()]]);
      for (const [path, content] of entries) {
        if (path === "manifest.json" || path === "signature.sig") continue;
        staging.set(stagingPrefix + path, content.slice());
      }
      for (const [path, content] of staging) this.#files.set(path, content);
      for (const [path, content] of staging) {
        this.#files.set(`/apps/${manifest.id}/` + path.slice(stagingPrefix.length), content);
        this.#files.delete(path);
      }
      this.#preinstallSuppressed.delete(manifest.id);
      this.#installedApps.set(manifest.id, record);
      this.#auditEvent("app.install.commit", null, {
        appId: manifest.id, version: manifest.version, fileCount, totalUncompressedBytes
      });
      return { ...record };
    }));
  }

  async _updateBap(authority, appId, blob, suppliedSignature) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId)) throw new KernelError("EINVAL", "Invalid application ID");
    const prepared = await this.#prepareBap(blob, suppliedSignature);
    if (prepared.manifest.id !== appId) {
      throw new KernelError("EINVAL", "Update package ID does not match the installed application");
    }
    const {
      entries, totalUncompressedBytes, fileCount,
      signatureBytes, signatureText, manifest, validation
    } = prepared;
    const migration = validation.dataMigration;

    return this.#withDurableLease("apps/locks/" + appId, async appLease =>
      this.#withGate(async () => {
        const current = await this.#refreshInstalledApp(appId);
        if (!current) throw new KernelError("ENOENT", "Application is not installed");
        const versionOrder = compareBapVersions(validation.version, current.version);
        if (versionOrder <= 0) {
          this.#auditEvent("app.update.reject", null, {
            appId, currentVersion: current.version, candidateVersion: validation.version,
            reason: versionOrder === 0 ? "same_version" : "anti_downgrade"
          });
          throw new KernelError("EPERM", "Application update must have a strictly greater semantic version");
        }
        if (migration && (migration.fromVersion !== current.version ||
            migration.toVersion !== validation.version)) {
          throw new KernelError("EINVAL", "Data migration fromVersion/toVersion must exactly match the installed and candidate versions");
        }

        const grantRows = await this.#durableStore.list("security/grants/");
        const revokedGrants = grantRows.filter(row =>
          row.value?.appId === appId && !validation.requested.includes(row.value.capability)
        );
        const userRows = migration ? await this.#durableStore.list("fs/users/") : [];
        const userIds = migration
          ? [...new Set(userRows.filter(row => row.value?.appId === appId).map(row => row.value.uid))]
              .filter(uid => SAFE_ID.test(uid))
          : [];
        if (userIds.length > 255) throw new KernelError("E2BIG", "Update touches more than 255 user data roots");

        const stageId = this.#randomId();
        const stagePrefix = "apps/staging/" + appId + "/" + stageId + "/";
        const entryPaths = [...entries.keys()].filter(path => path !== "signature.sig");
        const stageOperations = entryPaths.map(path => ({
          type: "put", key: stagePrefix + "files/" + path, value: entries.get(path).slice()
        }));
        const stageMeta = {
          schema: "bap-update-stage-v1",
          appId,
          fromVersion: current.version,
          toVersion: validation.version,
          signature: signatureText,
          entryPaths,
          stagedAt: Date.now()
        };
        stageOperations.push({ type: "put", key: stagePrefix + "meta", value: stageMeta });
        await appLease.renew();
        await appLease.commit(stageOperations);

        try {
          const uidLocks = userIds.map(uid => "fs/locks/" + uid + "/" + appId);
          const withUserLeases = async leases => {
            const migrationResults = [];
            for (const uid of [...userIds].sort()) {
              migrationResults.push({
                uid,
                result: await this.#buildUserDataMigration(uid, appId, migration)
              });
            }

            const durablePrefix = "apps/" + appId + "/";
            const existingPackageRows = await this.#durableStore.list(durablePrefix + "files/");
            const finalOperations = existingPackageRows.map(row => ({ type: "delete", key: row.key }));
            for (const path of entryPaths) {
              finalOperations.push({
                type: "put",
                key: durablePrefix + "files/" + path,
                value: entries.get(path).slice()
              });
            }
            const nextMeta = {
              schema: "bap-installed-v1",
              namespace: current.namespace,
              signature: signatureText,
              signatureBytesLength: signatureBytes.byteLength,
              entryPaths
            };
            nextMeta.seal = await this.#appRegistrySeal(appId, nextMeta);
            finalOperations.push({ type: "put", key: durablePrefix + "meta", value: nextMeta });

            for (const row of revokedGrants) finalOperations.push({ type: "delete", key: row.key });
            for (const item of migrationResults) finalOperations.push(...item.result.operations);
            const stagedRows = await this.#durableStore.list(stagePrefix);
            finalOperations.push(...stagedRows.map(row => ({ type: "delete", key: row.key })));
            if (finalOperations.length > 10000) {
              throw new KernelError("E2BIG", "Atomic update exceeds the Durable State Store batch limit");
            }

            await appLease.renew();
            for (const lease of leases) await lease.renew();
            await this.#durableStore.commitWithLeases([appLease, ...leases], finalOperations);
            this.#appRegistrySeals.set(appId, nextMeta.seal);

            const nextRecord = Object.freeze({
              id: validation.id,
              name: validation.name,
              version: validation.version,
              requested: [...validation.requested],
              provides: structuredClone(validation.provides),
              locales: validation.locales ? structuredClone(validation.locales) : null,
              dataMigration: migration ? structuredClone(migration) : null,
              entry: validation.entry,
              icon: validation.icon,
              desktop: validation.desktop,
              fileCount,
              totalUncompressedBytes,
              state: "installed",
              namespace: current.namespace
            });

            const packageRoot = "/" + current.namespace + "/" + appId + "/";
            for (const path of [...this.#files.keys()]) if (path.startsWith(packageRoot)) this.#files.delete(path);
            for (const [path, content] of entries) {
              if (path !== "signature.sig") this.#files.set(packageRoot + path, content.slice());
            }
            for (const item of migrationResults) {
              const rootPrefix = "/users/" + item.uid + "/scoped/" + appId + "/data/";
              for (const path of [...this.#files.keys()]) if (path.startsWith(rootPrefix)) this.#files.delete(path);
              for (const path of [...this.#userFsMeta.keys()]) if (path.startsWith(rootPrefix)) {
                this.#userFsMeta.delete(path);
                this.#fifoStates.delete(path);
              }
              for (const record of item.result.records.values()) {
                if (record.schema === "user-file-v1") this.#files.set(record.path, record.content.slice());
                else {
                  this.#userFsMeta.set(record.path, {
                    kind: record.kind, target: record.target ?? null, modifiedAt: record.modifiedAt
                  });
                  if (record.kind === "fifo") this.#fifoStates.set(record.path, {
                    queue: [], queuedBytes: 0, readers: 0, writers: 0
                  });
                }
              }
            }
            for (const row of revokedGrants) {
              const grant = row.value;
              for (const [key, active] of [...this.#grants.entries()]) {
                if (active.uid === grant.uid && active.appId === appId &&
                    active.capability === grant.capability) this.#grants.delete(key);
              }
            }
            for (const [key, active] of [...this.#grants.entries()]) {
              if (active.appId === appId && !validation.requested.includes(active.capability)) {
                this.#grants.delete(key);
              }
            }
            this.#invalidateAppSessions(appId);
            this.#installedApps.set(appId, nextRecord);
            this.#auditEvent("app.update.commit", null, {
              appId,
              fromVersion: current.version,
              toVersion: validation.version,
              migratedUsers: migrationResults.length,
              revokedGrants: revokedGrants.length,
              fileCount,
              totalUncompressedBytes
            });
            return { ...nextRecord };
          };

          if (uidLocks.length) {
            return await this.#withDurableLeases(uidLocks, withUserLeases);
          }
          return await withUserLeases([]);
        } catch (error) {
          this.#auditEvent("app.update.reject", null, {
            appId,
            currentVersion: current.version,
            candidateVersion: validation.version,
            reason: error?.code || "update_failed"
          });
          throw error;
        }
      })
    );
  }

  async _uninstallBap(authority, appId) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (this.#installedApps.get(appId)?.baseImage === true) {
      throw new KernelError("EACCES", "Base-image priv-apps cannot be removed through the BAP package manager");
    }
    await this.ready;
    if (!SAFE_ID.test(appId)) throw new KernelError("EINVAL", "Invalid application id");
    return this.#withDurableLease("apps/locks/" + appId, async lease => this.#withGate(async () => {
      const record = await this.#refreshInstalledApp(appId);
      if (!record) throw new KernelError("ENOENT", "Application is not installed");
      if (this.#durableStore) {
        const persisted = await this.#durableStore.list("apps/" + appId + "/");
        const grants = (await this.#durableStore.list("security/grants/"))
          .filter(item => item.value?.appId === appId);
        const userFiles = (await this.#durableStore.list("fs/users/"))
          .filter(item => item.value?.appId === appId);
        const stages = await this.#durableStore.list("apps/staging/" + appId + "/");
        const operations = [...persisted, ...grants, ...userFiles, ...stages]
          .map(item => ({ type: "delete", key: item.key }));
        if (this.#preinstalledAppIds.has(appId)) {
          operations.push({
            type: "put",
            key: "apps/preinstall-suppressed/" + appId,
            value: { schema: "preinstall-suppressed-v1", appId, uninstalledAt: Date.now() }
          });
        }
        if (operations.length) {
          await lease.renew();
          await lease.commit(operations);
        }
      }
      if (this.#preinstalledAppIds.has(appId)) this.#preinstallSuppressed.add(appId);
      const packageRoot = "/" + (record.namespace === "priv-app" ? "priv-app" : "apps") + "/" + appId + "/";
      const userRootNeedle = "/scoped/" + appId + "/";
      for (const path of [...this.#files.keys()]) {
        if (path.startsWith(packageRoot) || path.startsWith("/users/") && path.includes(userRootNeedle)) {
          this.#files.delete(path);
        }
      }
      for (const path of [...this.#userFsMeta.keys()]) {
        if (path.startsWith("/users/") && path.includes(userRootNeedle)) {
          this.#userFsMeta.delete(path);
          this.#fifoStates.delete(path);
        }
      }
      for (const [key, grant] of [...this.#grants.entries()]) {
        if ((grant.appId ?? grant.session?.appId) === appId) this.#grants.delete(key);
      }
      this.#invalidateAppSessions(appId);
      this.#installedApps.delete(appId);
      this.#appRegistrySeals.delete(appId);
      this.#auditEvent("app.uninstall.commit", null, { appId, scopedDataRemoved: true });
      return true;
    }));
  }

  async _moveInstalledBap(authority, appId, target, confirmed) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (this.#installedApps.get(appId)?.baseImage === true) {
      throw new KernelError("EACCES", "Base-image priv-app namespace is immutable");
    }
    await this.ready;
    if (!SAFE_ID.test(appId) || !["apps", "priv-app"].includes(target)) {
      throw new KernelError("EINVAL", "Invalid application move target");
    }
    if (target === "priv-app" && confirmed !== true) {
      throw new KernelError("EACCES", "Moving an application into priv-app requires explicit confirmation");
    }
    return this.#withDurableLease("apps/locks/" + appId, async lease => this.#withGate(async () => {
      const current = await this.#refreshInstalledApp(appId);
      if (!current) throw new KernelError("ENOENT", "Application is not installed");
      const source = current.namespace === "priv-app" ? "priv-app" : "apps";
      if (source === target) return { ...current };
      const fromPrefix = `/${source}/${appId}/`;
      const toPrefix = `/${target}/${appId}/`;
      const moving = [...this.#files.entries()].filter(([path]) => path.startsWith(fromPrefix));
      if (!moving.length) throw new KernelError("EIO", "Installed package files are missing");
      if ([...this.#files.keys()].some(path => path.startsWith(toPrefix))) {
        throw new KernelError("EEXIST", "Move destination already exists");
      }
      const moved = moving.map(([path, value]) => [toPrefix + path.slice(fromPrefix.length), value]);
      const updated = Object.freeze({ ...current, namespace: target });
      if (this.#durableStore) {
        const metaKey = "apps/" + appId + "/meta";
        const meta = await this.#durableStore.get(metaKey);
        if (!meta || meta.schema !== "bap-installed-v1" || await this.#verifyAppRegistrySeal(appId, meta) !== true) {
          throw new KernelError("E_INTEGRITY", "Persistent app registry record is missing or has an invalid seal");
        }
        const nextMeta = { ...meta, namespace: target };
        nextMeta.seal = await this.#appRegistrySeal(appId, nextMeta);
        await lease.renew();
        await lease.commit([{ type: "put", key: metaKey, value: nextMeta }]);
        this.#appRegistrySeals.set(appId, nextMeta.seal);
      }
      // The in-memory namespace changes only after its durable registry update.
      for (const [path, value] of moved) this.#files.set(path, value.slice());
      for (const [path] of moving) this.#files.delete(path);
      this.#installedApps.set(appId, updated);
      this.#invalidateAppSessions(appId);
      this.#auditPrincipalEvent("app.namespace.move", appId, "local", {
        from: source, to: target, explicitConfirmation: confirmed === true
      });
      return { ...updated };
    }));
  }

  _pendingPermissionRequests(authority) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel permissions manager authority required");
    return [...this.#pending.values()]
      .filter(item => item.status === "pending")
      .sort((a, b) => a.requestedAt - b.requestedAt)
      .map(item => ({
        requestId: item.id,
        appId: item.session.appId,
        appName: this.#installedApps.get(item.session.appId)?.name || item.session.appId,
        uid: item.session.uid,
        capability: item.capability,
        scope: structuredClone(item.scope),
        requestedAt: item.requestedAt
      }));
  }

  _permissionManagerSnapshot(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel permissions manager authority required");
    if (!SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid permissions owner UID");
    const apps = [...this.#installedApps.values()].map(record => ({
      id: record.id,
      name: record.name,
      version: record.version,
      namespace: record.namespace || "apps",
      requested: [...record.requested]
    })).sort((a, b) => a.name.localeCompare(b.name));
    const grants = [...this.#grants.entries()].map(([key, grant]) => ({
      appId: grant.appId ?? grant.session?.appId ?? key.split(":")[1],
      uid: grant.uid ?? grant.session?.uid ?? key.split(":")[0],
      capability: grant.capability,
      scope: structuredClone(grant.scope || {}),
      grantedAt: grant.grantedAt ?? null
    })).filter(grant => grant.uid === uid);
    const activity = this.#audit.slice(-500).filter(item => item.uid === uid || item.uid === "system")
      .map(item => ({ ...item, detail: structuredClone(item.detail) }))
      .reverse();
    return { apps, grants, activity };
  }

  async _setAppPermission(authority, appId, capability, enabled, scope = {}, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel permissions manager authority required");
    await this.#grantRecoveryPromise;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof enabled !== "boolean") {
      throw new KernelError("EINVAL", "Invalid application permission update");
    }
    if (!REQUESTABLE_PERMISSION_IDS.includes(capability)) {
      throw new KernelError("EACCES", "Permission cannot be managed for applications");
    }
    const normalizedScope = enabled ? normalizeGrantScope(capability, scope) : {};
    return this.#withDurableLease("apps/locks/" + appId, async lease =>
      this.#withGate(async () => {
        const app = await this.#refreshInstalledAppForPermissionDecision(appId);
        if (!app) throw new KernelError("ENOENT", "Application is not installed");
        if (!app.requested.includes(capability) || !permissionAllowedForApp(app, capability)) {
          throw new KernelError("EACCES", "Application did not request or is not eligible for this permission");
        }
        const prefix = uid + ":" + appId + ":" + capability + ":";
        const persistentKey = this.#grantStorageKey(uid, appId, capability);
        if (enabled) {
          await this.#persistGrant(uid, appId, capability, normalizedScope, Date.now(), lease);
        } else if (this.#durableStore) {
          await lease.renew();
          await lease.commit([{ type: "delete", key: persistentKey }]);
        }
        for (const key of [...this.#grants.keys()]) {
          if (key.startsWith(prefix)) this.#grants.delete(key);
        }
        for (const pending of this.#pending.values()) {
          if (pending.session?.uid === uid && pending.session?.appId === appId &&
              pending.capability === capability && pending.status === "pending") {
            pending.status = enabled ? "granted" : "denied";
          }
        }
        if (enabled) {
          const key = prefix + JSON.stringify(normalizedScope);
          this.#grants.set(key, {
            appId, uid, capability, scope: normalizedScope,
            session: null, grantedAt: Date.now(), managed: true
          });
        }
        this.#auditPrincipalEvent(enabled ? "permission.manager.grant" : "permission.manager.revoke",
          appId, uid, { capability, scope: normalizedScope });
        return { appId, uid, capability, enabled, scope: normalizedScope };
      })
    );
  }

  _readInstalledBapEntry(authority, appId, path) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || typeof path !== "string") throw new KernelError("EINVAL", "Invalid application entry request");
    const record = this.#installedApps.get(appId);
    if (!record) throw new KernelError("ENOENT", "Application is not installed");
    if (path !== record.entry) throw new KernelError("EACCES", "Only the registered application entry can be read");
    const namespace = record.namespace === "priv-app" ? "priv-app" : "apps";
    const stored = this.#files.get("/" + namespace + "/" + appId + "/" + record.entry);
    if (!stored) throw new KernelError("EIO", "Installed application entry is missing");
    this.#auditEvent("app.entry.read", null, { appId, path: record.entry });
    return text(stored);
  }

  _listInstalledBapModules(authority, appId) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId)) throw new KernelError("EINVAL", "Invalid application id");
    const record = this.#installedApps.get(appId);
    if (!record) throw new KernelError("ENOENT", "Application is not installed");
    const namespace = record.namespace === "priv-app" ? "priv-app" : "apps";
    const prefix = "/" + namespace + "/" + appId + "/code/";
    return [...this.#files.keys()]
      .filter(key => key.startsWith(prefix) && key.endsWith(".js"))
      .map(key => key.slice(("/" + namespace + "/" + appId + "/").length))
      .sort();
  }

  _readInstalledBapModule(authority, appId, path) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || typeof path !== "string" ||
        !/^code\/[a-zA-Z0-9._/-]+\.js$/.test(path) ||
        path.includes("..") || path.includes("//")) {
      throw new KernelError("EINVAL", "Invalid installed application module path");
    }
    const record = this.#installedApps.get(appId);
    if (!record) throw new KernelError("ENOENT", "Application is not installed");
    const namespace = record.namespace === "priv-app" ? "priv-app" : "apps";
    const stored = this.#files.get("/" + namespace + "/" + appId + "/" + path);
    if (!stored) throw new KernelError("ENOENT", "Installed application module is missing");
    if (stored.byteLength > 1024 * 1024) throw new KernelError("EFBIG", "Application module exceeds 1 MiB");
    this.#auditEvent("app.module.read", null, { appId, path });
    return text(stored);
  }

  _readInstalledBapAsset(authority, appId, path) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || typeof path !== "string" ||
        !/^assets\/[a-zA-Z0-9._/-]{1,200}$/.test(path) ||
        path.includes("..") || path.includes("//")) {
      throw new KernelError("EINVAL", "Invalid installed application asset path");
    }
    const record = this.#installedApps.get(appId);
    if (!record) throw new KernelError("ENOENT", "Application is not installed");
    const namespace = record.namespace === "priv-app" ? "priv-app" : "apps";
    const stored = this.#files.get("/" + namespace + "/" + appId + "/" + path);
    if (!stored) throw new KernelError("ENOENT", "Installed application asset is missing");
    if (stored.byteLength > 256 * 1024) throw new KernelError("EFBIG", "Application stylesheet asset exceeds 256 KiB");
    this.#auditEvent("app.asset.read", null, { appId, path });
    return text(stored);
  }

  _listInstalledBap(authority) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    // Provisioning and desktop sync use only actual .bap package records.
    return [...this.#installedApps.values()]
      .filter(record => record.baseImage !== true)
      .map(record => ({ ...record, requested: [...record.requested] }));
  }

  _listInstalledPackages(authority) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    // Package Manager sees every namespace, including immutable base-image priv-apps.
    return [...this.#installedApps.values()]
      .map(record => ({ ...record, requested: [...record.requested] }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async _isPreinstallSuppressed(authority, appId) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId)) throw new KernelError("EINVAL", "Invalid application id");
    if (!this.#preinstalledAppIds.has(appId)) return false;
    if (this.#preinstallSuppressed.has(appId)) return true;
    const marker = await this.#durableStore?.get("apps/preinstall-suppressed/" + appId);
    if (marker?.schema === "preinstall-suppressed-v1" && marker.appId === appId) {
      this.#preinstallSuppressed.add(appId);
      return true;
    }
    return false;
  }

  // Low-level Kernel app-manager entry points; UI must call through the trusted installer service.
  install(blob, signature) {
    return this._installBap(SYSTEM_AUTHORITY, blob, signature);
  }

  uninstall(appId) {
    return this._uninstallBap(SYSTEM_AUTHORITY, appId);
  }

  listInstalledApps() {
    return this._listInstalledBap(SYSTEM_AUTHORITY);
  }

  _tamper(authority, kind, key, value) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    if (kind === "cache") this.#files.set("/cache/raw/" + key, bytes(value));
    else if (kind === "compiled") this.#compiled.set(key, structuredClone(value));
    else throw new KernelError("EINVAL");
  }

  _tamperCompiledArtifact(authority, key, artifact) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    const record = this.#compiled.get(key);
    if (!record) throw new KernelError("ENOENT", "Compiled artifact not found");
    this.#compiled.set(key, { ...record, artifact: structuredClone(artifact) });
  }
}

export function createKernelHarness(options = {}) {
  const kernel = new MockKernel(options);
  const permissionsUI = Object.freeze({
    decide: (requestId, approved) => kernel._decideFromTrustedUI(UI_AUTHORITY, requestId, Boolean(approved))
  });
  const systemServices = Object.freeze({
    createKernelSession: () => kernel._createKernelSession(SYSTEM_AUTHORITY),
    grantKernelCapability: (session, capability) => kernel._grantKernelCapability(SYSTEM_AUTHORITY, session, capability),
    grantBuiltin: (session, capability) => kernel._grantBuiltin(SYSTEM_AUTHORITY, session, capability),
    grantCritical: (session, capability) => kernel._grantCriticalBuiltin(SYSTEM_AUTHORITY, session, capability),
    installPackage: (blob, signature) => kernel._installBap(SYSTEM_AUTHORITY, blob, signature),
    updatePackage: (appId, blob, signature) => kernel._updateBap(SYSTEM_AUTHORITY, appId, blob, signature),
    uninstallPackage: appId => kernel._uninstallBap(SYSTEM_AUTHORITY, appId),
    moveInstalledApp: (appId, target, confirmed) => kernel._moveInstalledBap(SYSTEM_AUTHORITY, appId, target, confirmed),
    permissionsSnapshot: uid => kernel._permissionManagerSnapshot(SYSTEM_AUTHORITY, uid),
    pendingPermissionRequests: () => kernel._pendingPermissionRequests(SYSTEM_AUTHORITY),
    decidePermission: (requestId, approved, scope) =>
      kernel._decideFromTrustedUI(UI_AUTHORITY, requestId, Boolean(approved), scope),
    setAppPermission: (appId, capability, enabled, scope, uid) =>
      kernel._setAppPermission(SYSTEM_AUTHORITY, appId, capability, enabled, scope, uid),
    readInstalledEntry: (appId, path) => kernel._readInstalledBapEntry(SYSTEM_AUTHORITY, appId, path),
    listInstalledModules: appId => kernel._listInstalledBapModules(SYSTEM_AUTHORITY, appId),
    readInstalledModule: (appId, path) => kernel._readInstalledBapModule(SYSTEM_AUTHORITY, appId, path),
    readInstalledAsset: (appId, path) => kernel._readInstalledBapAsset(SYSTEM_AUTHORITY, appId, path),
    listInstalledApps: () => kernel._listInstalledBap(SYSTEM_AUTHORITY),
    listInstalledPackages: () => kernel._listInstalledPackages(SYSTEM_AUTHORITY),
    isPreinstallSuppressed: appId => kernel._isPreinstallSuppressed(SYSTEM_AUTHORITY, appId),
    signDemoPackage: entries => kernel._signBap(SYSTEM_AUTHORITY, entries),
    auditDenied: (session, operation, target, reason) => kernel._system(SYSTEM_AUTHORITY, "auditDenied", session, operation, target, reason),
    auditPermissionUse: (session, capability, operation) =>
      kernel._system(SYSTEM_AUTHORITY, "auditPermissionUse", session, capability, operation),
    graphHandlerAudit: (session, action, detail) => kernel._system(SYSTEM_AUTHORITY, "graphHandlerAudit", session, action, detail),
    cacheIntegrityFailure: (key, expected, actual) => kernel._system(SYSTEM_AUTHORITY, "cacheIntegrityFailure", key, expected, actual),
    compiledIntegrityFailure: (key, reason) => kernel._system(SYSTEM_AUTHORITY, "compiledIntegrityFailure", key, reason),
    vdomCommit: (session, nodeId, descriptor) => kernel._system(SYSTEM_AUTHORITY, "vdomCommit", session, nodeId, descriptor),
    vdomRead: (session, nodeId) => kernel._system(SYSTEM_AUTHORITY, "vdomRead", session, nodeId),
    cachePut: (sha, value) => kernel._system(SYSTEM_AUTHORITY, "cachePut", sha, value),
    cacheRead: sha => kernel._system(SYSTEM_AUTHORITY, "cacheRead", sha),
    cacheIndexSet: (keyHash, sha) => kernel._system(SYSTEM_AUTHORITY, "cacheIndexSet", keyHash, sha),
    cacheIndexGet: keyHash => kernel._system(SYSTEM_AUTHORITY, "cacheIndexGet", keyHash),
    cacheIndexDelete: keyHash => kernel._system(SYSTEM_AUTHORITY, "cacheIndexDelete", keyHash),
    networkAudit: (session, type, detail) => kernel._system(SYSTEM_AUTHORITY, "networkAudit", session, type, detail),
    visualGraphRead: () => kernel._system(SYSTEM_AUTHORITY, "visualGraphRead"),
    visualGraphCommit: (graph, expectedGeneration) => kernel._system(SYSTEM_AUTHORITY, "visualGraphCommit", graph, expectedGeneration),
    cacheList: () => kernel._system(SYSTEM_AUTHORITY, "cacheList"),
    cacheListReferenced: () => kernel._system(SYSTEM_AUTHORITY, "cacheListReferenced"),
    cacheDelete: sha => kernel._system(SYSTEM_AUTHORITY, "cacheDelete", sha),
    compiledPut: (key, record) => kernel._system(SYSTEM_AUTHORITY, "compiledPut", key, record),
    compiledGet: key => kernel._system(SYSTEM_AUTHORITY, "compiledGet", key),
    compiledDelete: key => kernel._system(SYSTEM_AUTHORITY, "compiledDelete", key),
    startTransform: (session, instance, metadata) => kernel._system(SYSTEM_AUTHORITY, "startTransform", session, instance, metadata),
    consumeTransform: (session, instance, token) => kernel._system(SYSTEM_AUTHORITY, "consumeTransform", session, instance, token),
    rejectTransform: (session, instance, token, reason) => kernel._system(SYSTEM_AUTHORITY, "rejectTransform", session, instance, token, reason),
    signCompiled: payload => kernel._signCompiled(SYSTEM_AUTHORITY, payload),
    verifyCompiled: (payload, signature) => kernel._verifyCompiled(SYSTEM_AUTHORITY, payload, signature)
  });
  const router = new KernelRouter(kernel, systemServices);
  kernel._attachDynarouter(SYSTEM_AUTHORITY, router);
  const kernelRouter = kernel._getDynarouter(SYSTEM_AUTHORITY);

  const testHooks = Object.freeze({
    tamperCache: (sha, value) => kernel._tamper(SYSTEM_AUTHORITY, "cache", sha, value),
    tamperCompiled: (key, value) => kernel._tamper(SYSTEM_AUTHORITY, "compiled", key, value),
    tamperCompiledArtifact: (key, artifact) => kernel._tamperCompiledArtifact(SYSTEM_AUTHORITY, key, artifact)
  });
  return { kernel, permissionsUI, systemServices, testHooks, router: kernelRouter, ready: kernel.ready };
}

export function encode(value) {
  return bytes(value);
}

export function decode(value) {
  return text(value);
}
