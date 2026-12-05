import { KernelRouter } from "./dynarouter.js?v=0.9.11";
import { validateBapManifest, compareBapVersions } from "./bap-manifest-validator.js";
import {
  APP_PERMISSION_IDS, PRIV_APP_PERMISSION_IDS, REQUESTABLE_PERMISSION_IDS,
  DEFAULT_INSTALL_PERMISSION_IDS, findAppPermission
} from "./permissions-catalog.js";
import { PRIV_APP_MANIFESTS } from "./priv-app-manifests.js";
import { KernelProcessManager } from "./process-manager.js?v=0.1.7";
export { KernelProcessManager };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const UI_AUTHORITY = Symbol("trusted-permissions-ui");
const SYSTEM_AUTHORITY = Symbol("mock-kernel-system-services");
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const USER_HOME_OWNER_ID = "$home";
const PERMISSION_REQUEST_TTL_MS = 5 * 60 * 1000;
const PERMISSION_REQUEST_RETENTION_MS = 10 * 60 * 1000;
const MAX_PENDING_PERMISSION_REQUESTS_PER_APP = 8;
const MAX_PENDING_PERMISSION_REQUESTS_GLOBAL = 256;
// Independent roots outlive their launchers, so they need their own anti-fork-bomb
// policy. These limits never apply to ordinary descendants or Activity children.
const MAX_INDEPENDENT_PROCESSES_PER_PRINCIPAL = 8;
const MAX_INDEPENDENT_LAUNCH_DEPTH = 8;
const MAX_INDEPENDENT_STARTS_PER_MINUTE = 8;
const INDEPENDENT_START_WINDOW_MS = 60 * 1000;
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

function cloneProcessArguments(value) {
  const seen = new WeakSet();
  let entries = 0;
  let bytes = 0;
  const visit = (item, depth = 0) => {
    if (++entries > 10000 || depth > 24) {
      throw new KernelError("E2BIG", "Process arguments exceed structural limits");
    }
    if (item === null || typeof item === "boolean") {
      bytes += 1;
      return;
    }
    if (typeof item === "string") {
      bytes += encoder.encode(item).byteLength;
      return;
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new KernelError("EINVAL", "Process arguments must contain finite numbers");
      bytes += 8;
      return;
    }
    if (typeof item !== "object") {
      throw new KernelError("EINVAL", "Process arguments must contain structured-clone data only");
    }
    if (item instanceof ArrayBuffer) {
      bytes += item.byteLength;
      return;
    }
    if (ArrayBuffer.isView(item) && item.buffer instanceof ArrayBuffer) {
      bytes += item.byteLength;
      return;
    }
    if (seen.has(item)) throw new KernelError("EINVAL", "Process arguments cannot contain circular references");
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        if (item.length > 10000) throw new KernelError("E2BIG", "Process argument array is too large");
        for (const child of item) visit(child, depth + 1);
        return;
      }
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new KernelError("EINVAL", "Process arguments must use plain objects and arrays");
      }
      const descriptors = Object.getOwnPropertyDescriptors(item);
      for (const [key, descriptor] of Object.entries(descriptors)) {
        if (!descriptor.enumerable) continue;
        if (["__proto__", "prototype", "constructor"].includes(key) ||
            !Object.hasOwn(descriptor, "value")) {
          throw new KernelError("EACCES", "Process argument contains a forbidden or accessor property");
        }
        bytes += encoder.encode(key).byteLength;
        visit(descriptor.value, depth + 1);
      }
    } finally {
      seen.delete(item);
    }
  };
  visit(value);
  if (bytes > 1024 * 1024) throw new KernelError("E2BIG", "Process arguments exceed 1 MiB");
  if (typeof structuredClone !== "function") {
    throw new KernelError("ENOSYS", "Structured clone is required for process arguments");
  }
  try { return structuredClone(value); }
  catch { throw new KernelError("EINVAL", "Process arguments cannot be structured-cloned"); }
}

function permissionAllowedForApp(app, capability) {
  if (APP_PERMISSION_IDS.includes(capability)) return true;
  return (app?.namespace === "priv-app" || app?.baseImage === true) &&
    PRIV_APP_PERMISSION_IDS.includes(capability);
}

function permissionAllowedForSession(session, app, capability) {
  if (APP_PERMISSION_IDS.includes(capability)) return true;
  return Boolean((session?.isPrivApp === true && app?.namespace === "priv-app" ||
    app?.baseImage === true) && PRIV_APP_PERMISSION_IDS.includes(capability));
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
  if (capability === "process.memory.grow") {
    if (Object.keys(scope).length !== 1 ||
        !Number.isSafeInteger(scope.memoryLimitBytes) ||
        scope.memoryLimitBytes < 1024 * 1024 ||
        scope.memoryLimitBytes > 512 * 1024 * 1024) {
      throw new KernelError("EINVAL", "Memory growth grant requires a capped memoryLimitBytes scope");
    }
    return { memoryLimitBytes: scope.memoryLimitBytes };
  }
  if (capability === "application.screen.embed") {
    const allowedKeys = new Set(["targetAppId", "activityId"]);
    if (Object.keys(scope).length !== 2 ||
        Object.keys(scope).some(key => !allowedKeys.has(key)) ||
        typeof scope.targetAppId !== "string" ||
        !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(scope.targetAppId) ||
        typeof scope.activityId !== "string" ||
        !/^[a-z][a-z0-9._-]{0,63}$/.test(scope.activityId)) {
      throw new KernelError("EINVAL", "Screen embedding permission requires an exact targetAppId and activityId");
    }
    return { targetAppId: scope.targetAppId, activityId: scope.activityId };
  }
  if (capability === "network.configure" && Object.keys(scope).length) {
    throw new KernelError("EINVAL", "network.configure does not accept a scope");
  }
  const descriptor = findAppPermission(capability);
  const exactFilesystemScope = [
    "files.home.read", "files.home.write", "files.app.read", "files.app.write"
  ].includes(capability);
  if (descriptor?.scoped && !exactFilesystemScope && scope.all === true && Object.keys(scope).length === 1) {
    return { all: true };
  }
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
  if (capability === "files.home.read" || capability === "files.home.write") {
    const expectedMode = capability === "files.home.read" ? "read" : "write";
    if (scope.path !== "home" || scope.mode !== expectedMode ||
        Object.keys(scope).length !== 2 || Object.keys(scope).some(key => !["path", "mode"].includes(key))) {
      throw new KernelError("EINVAL", "Home filesystem permissions require the exact home scope and access mode");
    }
    return { path: "home", mode: expectedMode };
  }
  if (capability === "files.app.read" || capability === "files.app.write") {
    const expectedMode = capability === "files.app.read" ? "read" : "write";
    if (typeof scope.targetAppId !== "string" || !SAFE_ID.test(scope.targetAppId) ||
        scope.targetAppId === "$home" || scope.mode !== expectedMode || Object.keys(scope).length !== 2 ||
        Object.keys(scope).some(key => !["targetAppId", "mode"].includes(key))) {
      throw new KernelError("EINVAL", "Cross-app filesystem permission requires one exact target app and access mode");
    }
    return { targetAppId: scope.targetAppId, mode: expectedMode };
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
  #desktopStateKeyPromise;
  #defaultAppsKeyPromise;
  #desktopStateMemory = new Map();
  #defaultAppsMemory = new Map();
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
  #sessionsByProcess = new Map();
  #processSignalHandlers = new Map();
  #processWorkers = new Map();
  #processPorts = new Map();
  #processExecutionWatchdogs = new Map();
  #processExecutors = new Map();
  #independentProcesses = new Map();
  #independentProcessReservations = new Map();
  #independentProcessStarts = new Map();
  #terminatingProcesses = new Set();
  #processWorkerCtor;
  #processMessageChannelCtor;
  #kernelProcessId = null;
  #files = new Map();
  #userFsMeta = new Map();
  #fifoStates = new Map();
  #grants = new Map();
  #pending = new Map();
  #permissionClock;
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
  #processManager;

  constructor({
    platformAnchor = false,
    cryptoProvider = globalThis.crypto,
    durableStore = null,
    preinstalledAppIds = [],
    privilegedAppManifests = PRIV_APP_MANIFESTS,
    publisherKeyResolver = null,
    permissionClock = () => Date.now(),
    processWorkerCtor = globalThis.Worker,
    processMessageChannelCtor = globalThis.MessageChannel
  } = {}) {
    if (!cryptoProvider?.subtle) throw new Error("WebCrypto is required (use localhost or HTTPS)");
    if (typeof permissionClock !== "function") throw new KernelError("EINVAL", "Permission clock must be a function");
    this.#crypto = globalThis.crypto?.subtle?.sign ? globalThis.crypto : cryptoProvider;
    this.#processManager = new KernelProcessManager({
      cryptoProvider: this.#crypto,
      clock: permissionClock
    });
    this.#processWorkerCtor = typeof processWorkerCtor === "function" ? processWorkerCtor : null;
    this.#processMessageChannelCtor = typeof processMessageChannelCtor === "function"
      ? processMessageChannelCtor : null;
    this.#durableStore = durableStore;
    this.#permissionClock = permissionClock;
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
            !(PRIV_APP_PERMISSION_IDS.includes(capability) ||
              DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) || capability === "ui.design") ||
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
    this.#desktopStateKeyPromise = createHmacKey("security/desktop-state-hmac-v1");
    this.#defaultAppsKeyPromise = createHmacKey("security/default-apps-hmac-v1");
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

  #assertAuditJournalHealthy() {
    if (this.#auditJournalError) throw this.#auditJournalError;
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
    const payloadRecord = {
      schema: meta.schema, appId, namespace: meta.namespace,
      signature: meta.signature, signatureBytesLength: meta.signatureBytesLength, entryPaths: meta.entryPaths
    };
    if (meta.installMode !== undefined || meta.installTarget !== undefined) {
      payloadRecord.installation = {
        installMode: meta.installMode || "isolation",
        installTarget: meta.installTarget || meta.namespace,
        requestedCapabilities: meta.requestedCapabilities || [],
        autoGrantedCapabilities: meta.autoGrantedCapabilities || [],
        quarantineProfile: meta.quarantineProfile || null
      };
    }
    const payload = encoder.encode(JSON.stringify(payloadRecord));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyAppRegistrySeal(appId, meta) {
    if (typeof meta?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(meta.seal)) return false;
    const key = await this.#appRegistryKeyPromise;
    const payloadRecord = {
      schema: meta.schema, appId, namespace: meta.namespace,
      signature: meta.signature, signatureBytesLength: meta.signatureBytesLength, entryPaths: meta.entryPaths
    };
    if (meta.installMode !== undefined || meta.installTarget !== undefined) {
      payloadRecord.installation = {
        installMode: meta.installMode || "isolation",
        installTarget: meta.installTarget || meta.namespace,
        requestedCapabilities: meta.requestedCapabilities || [],
        autoGrantedCapabilities: meta.autoGrantedCapabilities || [],
        quarantineProfile: meta.quarantineProfile || null
      };
    }
    const payload = encoder.encode(JSON.stringify(payloadRecord));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(meta.seal), payload);
  }

  #desktopStateStorageKey(uid) {
    return "desktop/layout/" + uid;
  }

  #desktopStatePayload(record) {
    return encoder.encode(JSON.stringify({
      schema: record.schema,
      uid: record.uid,
      iconPositions: record.iconPositions,
      updatedAt: record.updatedAt
    }));
  }

  async #desktopStateSeal(record) {
    const key = await this.#desktopStateKeyPromise;
    return Array.from(new Uint8Array(await this.#crypto.subtle.sign(
      "HMAC", key, this.#desktopStatePayload(record)
    )), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyDesktopStateSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#desktopStateKeyPromise;
    return this.#crypto.subtle.verify(
      "HMAC", key, decodeHex(record.seal), this.#desktopStatePayload(record)
    );
  }

  #recordDeclaresDefaultRole(record, role) {
    return Array.isArray(record.defaultRoles) && record.defaultRoles.includes(role) ||
      Array.isArray(record.system?.defaultAppRoles) && record.system.defaultAppRoles.includes(role) ||
      role === "desktop" && record.system?.desktopProvider === true;
  }

  #recordDefaultRoleActivity(record, role) {
    if (!Array.isArray(record.activities)) return null;
    return record.activities.find(activity => activity?.screen === true &&
      Array.isArray(activity.defaultRoles) && activity.defaultRoles.includes(role)) || null;
  }

  #defaultAppCandidates(role) {
    return [...this.#installedApps.values()]
      .filter(record => this.#recordDeclaresDefaultRole(record, role) &&
        (role !== "desktop" || this.#recordDefaultRoleActivity(record, role)))
      .sort((a, b) => Number(role === "desktop" && b.system?.desktopDefault === true) -
        Number(role === "desktop" && a.system?.desktopDefault === true) ||
        a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  #desktopProviderRecords() { return this.#defaultAppCandidates("desktop"); }

  #defaultAppRoleCatalog() {
    const roles = new Map();
    for (const record of this.#installedApps.values()) {
      const declared = new Set([
        ...(Array.isArray(record.defaultRoles) ? record.defaultRoles : []),
        ...(Array.isArray(record.system?.defaultAppRoles) ? record.system.defaultAppRoles : [])
      ]);
      if (record.system?.desktopProvider === true) declared.add("desktop");
      for (const role of declared) {
        if (role === "desktop" && !this.#recordDefaultRoleActivity(record, role)) continue;
        if (!roles.has(role)) roles.set(role, []);
        roles.get(role).push(record);
      }
    }
    for (const [role, records] of roles) {
      records.sort((a, b) => Number(role === "desktop" && b.system?.desktopDefault === true) -
        Number(role === "desktop" && a.system?.desktopDefault === true) ||
        a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    }
    return roles;
  }

  #defaultAppsStorageKey(uid) {
    return "defaults/apps/" + uid;
  }

  #defaultAppsPayload(record) {
    return encoder.encode(JSON.stringify({
      schema: record.schema,
      uid: record.uid,
      selectedApps: record.selectedApps,
      updatedAt: record.updatedAt
    }));
  }

  async #defaultAppsSeal(record) {
    const key = await this.#defaultAppsKeyPromise;
    return Array.from(new Uint8Array(await this.#crypto.subtle.sign(
      "HMAC", key, this.#defaultAppsPayload(record)
    )), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyDefaultAppsSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#defaultAppsKeyPromise;
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), this.#defaultAppsPayload(record));
  }

  async _readDefaultApps(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel default-app authority required");
    if (typeof uid !== "string" || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid default-app owner UID");
    await this.ready;
    const key = this.#defaultAppsStorageKey(uid);
    const record = this.#durableStore?.get
      ? await this.#durableStore.get(key)
      : this.#defaultAppsMemory.get(key) || null;
    const catalog = this.#defaultAppRoleCatalog();
    const selectedApps = {};
    if (record) {
      if (record.schema !== "default-apps-v1" || record.uid !== uid ||
          !record.selectedApps || typeof record.selectedApps !== "object" || Array.isArray(record.selectedApps) ||
          Object.keys(record.selectedApps).length > 32 ||
          !Number.isSafeInteger(record.updatedAt) || record.updatedAt < 0 ||
          await this.#verifyDefaultAppsSeal(record) !== true) {
        this.#auditEvent("defaults.apps.recovery.reject", null, { uid, reason: "invalid_or_unsealed_record" });
        throw new KernelError("E_INTEGRITY", "Persisted default application selection failed integrity validation");
      }
      for (const [role, appId] of Object.entries(record.selectedApps)) {
        const candidates = catalog.get(role) || [];
        if (typeof appId === "string" && candidates.some(item => item.id === appId)) selectedApps[role] = appId;
      }
    }
    for (const [role, candidates] of catalog) {
      if (!selectedApps[role]) {
        const markedDefault = candidates.find(item =>
          role === "desktop" && item.system?.desktopDefault === true
        );
        if (markedDefault) selectedApps[role] = markedDefault.id;
      }
    }
    return Object.freeze({
      uid,
      selectedApps: Object.freeze({ ...selectedApps }),
      roles: Object.freeze([...catalog].map(([role, candidates]) => Object.freeze({
        role,
        selectedAppId: selectedApps[role] || null,
        choices: Object.freeze(candidates.map(item => Object.freeze({
          id: item.id, name: item.name, version: item.version,
          icon: item.icon || null,
          ...(role === "desktop" ? { activityId: this.#recordDefaultRoleActivity(item, role)?.id || null } : {}),
          isDefault: role === "desktop" && item.system?.desktopDefault === true
        })))
      }))),
      updatedAt: record?.updatedAt || 0,
      initialized: Boolean(record)
    });
  }

  async _writeDefaultApps(authority, uid = "local", selectedApps = {}) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel default-app authority required");
    if (typeof uid !== "string" || !SAFE_ID.test(uid) || !selectedApps ||
        typeof selectedApps !== "object" || Array.isArray(selectedApps) ||
        Object.keys(selectedApps).length > 32 ||
        Object.keys(selectedApps).some(role => !/^[a-z][a-z0-9._-]{0,31}$/.test(role))) {
      throw new KernelError("EINVAL", "Invalid default application selection map");
    }
    await this.ready;
    const catalog = this.#defaultAppRoleCatalog();
    const normalized = {};
    for (const [role, appId] of Object.entries(selectedApps)) {
      const choices = catalog.get(role) || [];
      if (typeof appId !== "string" || !choices.some(item => item.id === appId)) {
        throw new KernelError("EACCES", "The selected application is not a trusted provider for role: " + role);
      }
      normalized[role] = appId;
    }
    return this.#withDurableLease("defaults/apps/locks/" + uid, async lease => {
      const current = {
        schema: "default-apps-v1",
        uid,
        selectedApps: normalized,
        updatedAt: Date.now()
      };
      current.seal = await this.#defaultAppsSeal(current);
      if (this.#durableStore) {
        await lease.renew();
        await lease.commit([{ type: "put", key: this.#defaultAppsStorageKey(uid), value: current }]);
      } else {
        this.#defaultAppsMemory.set(this.#defaultAppsStorageKey(uid), current);
      }
      this.#auditEvent("defaults.apps.update", null, { uid, roles: Object.keys(normalized) });
      return this._readDefaultApps(authority, uid);
    });
  }

  #validateDesktopIconPositions(value, uid) {
    if (!Array.isArray(value) || value.length > 512) {
      throw new KernelError("EINVAL", "Desktop layout must contain at most 512 icon positions");
    }
    const appIds = new Set();
    const positions = new Set();
    return value.map(item => {
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          Object.keys(item).some(key => !["appId", "position"].includes(key)) ||
          typeof item.appId !== "string" || !SAFE_ID.test(item.appId) ||
          !Number.isSafeInteger(item.position) || item.position < 0 || item.position > 4095 ||
          appIds.has(item.appId) || positions.has(item.position)) {
        throw new KernelError("EINVAL", "Desktop icon layout contains an invalid or duplicate position");
      }
      const app = this.#installedApps.get(item.appId);
      if (!app || app.desktop === false || app.system?.desktopProvider === true ||
          app.trustedRole === "service") {
        throw new KernelError("ENOENT", "Desktop icon references an unavailable launchable application");
      }
      appIds.add(item.appId);
      positions.add(item.position);
      return { appId: item.appId, position: item.position };
    }).sort((a, b) => a.position - b.position || a.appId.localeCompare(b.appId));
  }

  async _listDesktopProviders(authority) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel desktop authority required");
    await this.ready;
    return this.#desktopProviderRecords().map(record => Object.freeze({
      id: record.id,
      name: record.name,
      version: record.version,
      icon: record.icon || null,
      activityId: this.#recordDefaultRoleActivity(record, "desktop")?.id || null,
      isDefault: record.system?.desktopDefault === true
    }));
  }

  async _readDesktopState(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel desktop authority required");
    if (typeof uid !== "string" || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid desktop owner UID");
    await this.ready;
    const key = this.#desktopStateStorageKey(uid);
    const record = this.#durableStore?.get
      ? await this.#durableStore.get(key)
      : this.#desktopStateMemory.get(key) || null;
    if (!record) {
      return Object.freeze({
        uid,
        iconPositions: Object.freeze([]),
        updatedAt: 0,
        initialized: false
      });
    }
    if (record.schema !== "desktop-layout-v1" || record.uid !== uid ||
        !Number.isSafeInteger(record.updatedAt) || record.updatedAt < 0 ||
        !Array.isArray(record.iconPositions) || record.iconPositions.length > 512 ||
        await this.#verifyDesktopStateSeal(record) !== true) {
      this.#auditEvent("desktop.state.recovery.reject", null, { uid, reason: "invalid_or_unsealed_record" });
      throw new KernelError("E_INTEGRITY", "Persisted desktop state failed integrity validation");
    }
    const existingPositions = record.iconPositions.filter(item =>
      item && typeof item.appId === "string" && this.#installedApps.get(item.appId)?.desktop !== false &&
      this.#installedApps.has(item.appId) && this.#installedApps.get(item.appId)?.system?.desktopProvider !== true
    );
    const iconPositions = this.#validateDesktopIconPositions(existingPositions, uid);
    return Object.freeze({
      uid,
      iconPositions: Object.freeze(iconPositions.map(item => Object.freeze(item))),
      updatedAt: record.updatedAt,
      initialized: true
    });
  }

  async _writeDesktopState(authority, uid = "local", value = {}) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel desktop authority required");
    if (typeof uid !== "string" || !SAFE_ID.test(uid) || !value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some(key => key !== "iconPositions")) {
      throw new KernelError("EINVAL", "Invalid desktop state update");
    }
    await this.ready;
    const iconPositions = this.#validateDesktopIconPositions(value.iconPositions || [], uid);
    return this.#withDurableLease("desktop/locks/" + uid, async lease => {
      const current = {
        schema: "desktop-layout-v1",
        uid,
        iconPositions,
        updatedAt: Date.now()
      };
      current.seal = await this.#desktopStateSeal(current);
      if (this.#durableStore) {
        await lease.renew();
        await lease.commit([{ type: "put", key: this.#desktopStateStorageKey(uid), value: current }]);
      } else {
        this.#desktopStateMemory.set(this.#desktopStateStorageKey(uid), current);
      }
      this.#auditEvent("desktop.state.update", null, {
        uid, iconCount: iconPositions.length
      });
      return Object.freeze({
        uid,
        iconPositions: Object.freeze(iconPositions.map(item => Object.freeze(item))),
        updatedAt: current.updatedAt,
        initialized: true
      });
    });
  }

  async #userFileKey(uid, appId, path) {
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", encoder.encode(path)));
    const encoded = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    const prefix = appId === USER_HOME_OWNER_ID
      ? "fs/home/" + uid + "/"
      : "fs/users/" + uid + "/" + appId + "/";
    return prefix + encoded;
  }

  #userFsStoragePrefix(session) {
    return session.appId === USER_HOME_OWNER_ID
      ? "fs/home/" + session.uid + "/"
      : "fs/users/" + session.uid + "/" + session.appId + "/";
  }

  #isDurableUserFilePath(path, session = null) {
    if (typeof path !== "string") return false;
    const home = path.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})\/home\/(.+)$/i);
    const app = path.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})\/scoped\/([a-z0-9][a-z0-9._-]{0,63})\/data\/(.+)$/i);
    const match = session?.appId === USER_HOME_OWNER_ID ? home : app;
    if (!match || (session && match[1] !== session.uid) ||
        (session?.appId !== USER_HOME_OWNER_ID && session && match[2] !== session.appId)) return false;
    try {
      const normalized = normalizeFsPath(path);
      if (normalized !== path || path.includes("\\") || path.includes("\0")) return false;
      const relative = session?.appId === USER_HOME_OWNER_ID ? match[2] : match[3];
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
    return session.appId === USER_HOME_OWNER_ID
      ? "/users/" + session.uid + "/home"
      : "/users/" + session.uid + "/scoped/" + session.appId + "/data";
  }

  #userFsOwnerSession(session, path) {
    if (typeof path !== "string") return null;
    const homeRoot = "/users/" + session.uid + "/home";
    if (path === homeRoot || path.startsWith(homeRoot + "/")) {
      return Object.freeze({ ...session, appId: USER_HOME_OWNER_ID });
    }
    const match = path.match(/^\/users\/([^/]+)\/scoped\/([a-z0-9][a-z0-9._-]{0,63})\/data(?:\/|$)/i);
    if (!match || match[1] !== session.uid) return null;
    if (match[2] === session.appId) return session;
    return Object.freeze({ ...session, appId: match[2] });
  }

  #isUserDataPath(session, path) {
    const owner = this.#userFsOwnerSession(session, path);
    return Boolean(owner && (path === this.#userDataRoot(owner) || this.#isDurableUserFilePath(path, owner)));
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
    // User data is restored per (uid, appId) on first filesystem access.
    // Eager recovery previously cloned every file from every app into the
    // Kernel heap and re-hashed the entire user data volume before desktop boot.
    // #refreshUserFsOwner performs the same HMAC, SHA-256, path, node-count and
    // quota checks for the requesting owner before any bytes become visible.
    return Object.freeze({
      restored: 0,
      quarantined: 0,
      deferred: true,
      strategy: "lazy-per-owner"
    });
  }

  async #persistUserFile(session, path, value, lease = null) {
    if (!this.#durableStore || !this.#isDurableUserFilePath(path, session)) return null;
    const persist = async activeLease => {
      const record = await this.#makeUserFileRecord(session.uid, session.appId, path, value);
      const prefix = this.#userFsStoragePrefix(session);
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

  async #refreshUserFsOwner(session, activeLease = null) {
    if (!this.#durableStore) return;
    const rootPrefix = this.#userDataRoot(session) + "/";
    const rows = await this.#durableStore.list(this.#userFsStoragePrefix(session));
    const nextFiles = new Map();
    const nextNodes = new Map();
    let totalBytes = 0;
    const rejectedRows = [];
    for (const row of rows) {
      const record = row.value;
      try {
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
      } catch (error) {
        rejectedRows.push({
          key: row.key,
          reason: error?.code || "E_INTEGRITY",
          path: typeof record?.path === "string" ? record.path : null
        });
      }
    }
    if (rows.length > 1024 || totalBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "Persisted user filesystem exceeds the owner quota");
    }
    if (rejectedRows.length) {
      if (!activeLease) throw new KernelError("E_INTEGRITY", "Corrupt user filesystem rows require a fenced quarantine");
      const stamp = Date.now();
      const operations = rejectedRows.flatMap((item, index) => [
        { type: "delete", key: item.key },
        {
          type: "put",
          key: "security/quarantine/files/" + stamp + "-" + index,
          value: {
            sourceKey: item.key,
            path: item.path,
            reason: item.reason,
            quarantinedAt: stamp
          }
        }
      ]);
      await activeLease.renew();
      await activeLease.commit(operations);
      for (const item of rejectedRows) {
        this.#auditEvent("fs.recovery.reject", session, {
          path: item.path,
          reason: item.reason,
          recovery: "lazy-per-owner"
        });
      }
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
    return session.appId === USER_HOME_OWNER_ID
      ? "fs/locks/" + session.uid + "/home"
      : "fs/locks/" + session.uid + "/" + session.appId;
  }

  async #withUserFsLease(session, callback, operation = "write", ownerSession = session) {
    if (!["read", "write"].includes(operation)) {
      throw new KernelError("EINVAL", "Invalid user filesystem operation mode");
    }
    const homeOwner = ownerSession.appId === USER_HOME_OWNER_ID;
    const sharedOwner = !homeOwner && ownerSession.appId !== session.appId;
    const lockKeys = ["apps/locks/" + session.appId];
    if (sharedOwner) lockKeys.push("apps/locks/" + ownerSession.appId);
    lockKeys.push(this.#userFsLeaseKey(ownerSession));
    return this.#withDurableLeases(lockKeys, async leases => {
      const currentApp = await this.#refreshInstalledApp(session.appId);
      if (!currentApp) throw new KernelError("ENOENT", "Application is not installed");
      this.#assertSession(session);
      await this.#refreshAppGrants(session.appId);
      if (sharedOwner) {
        const ownerApp = await this.#refreshInstalledApp(ownerSession.appId);
        if (!ownerApp) throw new KernelError("ENOENT", "Target application is not installed");
      }
      let capability = null;
      let scope = null;
      if (homeOwner) {
        capability = operation === "read" ? "files.home.read" : "files.home.write";
        scope = { path: "home", mode: operation };
      } else if (sharedOwner) {
        capability = operation === "read" ? "files.app.read" : "files.app.write";
        scope = { targetAppId: ownerSession.appId, mode: operation };
      }
      // The application owns only its own isolated data tree. This is part of
      // its session namespace, not a user permission. Personal home and other
      // app trees remain separately consent-gated above.
      if (capability && !this.hasGrant(session, capability, scope)) {
        this.#auditEvent("fs.capability_denied", session, {
          capability, operation,
          targetAppId: sharedOwner ? ownerSession.appId : null,
          reason: "grant_changed_before_operation"
        });
        throw new KernelError("EACCES", "Filesystem capability is not currently granted: " + capability);
      }
      const activeLease = Object.freeze({
        renew: async () => { for (const item of leases) await item.renew(); },
        commit: operations => {
          if (!this.#durableStore) return Promise.resolve();
          if (typeof this.#durableStore.commitWithLeases !== "function") {
            throw new KernelError("ENOTSUP", "Durable store does not support fenced multi-lease commits");
          }
          return this.#durableStore.commitWithLeases(leases, operations);
        },
        release: async () => true
      });
      await this.#refreshUserFsOwner(ownerSession, activeLease);
      return callback(activeLease, ownerSession);
    });
  }

  #withUserFsPathLease(session, path, callback, operation = "read") {
    const ownerSession = this.#userFsOwnerSession(session, path);
    if (!ownerSession || !(path === this.#userDataRoot(ownerSession) ||
        this.#isDurableUserFilePath(path, ownerSession))) {
      throw new KernelError("EACCES", "Path is outside an authorized user filesystem root");
    }
    return this.#withUserFsLease(session, callback, operation, ownerSession);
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
    if (!this.#durableStore || this.#installedApps.get(appId)?.installTarget === "session") return;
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
    if (app.installTarget === "session") {
      return [...this.#grants.values()].filter(grant => grant.appId === appId).length;
    }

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
          (!["process.memory.grow", "process.detached.multiple"].includes(record.capability) && !app.requested.includes(record.capability)) ||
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
        if (!app || (!["process.memory.grow", "process.detached.multiple"].includes(record.capability) &&
            !app.requested.includes(record.capability))) {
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

  #baseImageNamespaceKey(appId) {
    return "system/base-image-namespaces/" + appId;
  }

  async #baseImageNamespaceSeal(appId, namespace) {
    const key = await this.#masterKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: "base-image-namespace-v1", appId, namespace
    }));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyBaseImageNamespace(record) {
    if (!record || record.schema !== "base-image-namespace-v1" ||
        !SAFE_ID.test(record.appId || "") || !["apps", "priv-app"].includes(record.namespace) ||
        typeof record.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) {
      return false;
    }
    const key = await this.#masterKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: "base-image-namespace-v1",
      appId: record.appId,
      namespace: record.namespace
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), payload);
  }

  async #recoverBaseImageNamespaces() {
    if (!this.#durableStore) return 0;
    const rows = await this.#durableStore.list("system/base-image-namespaces/");
    let restored = 0;
    for (const row of rows) {
      const record = row.value;
      const app = this.#installedApps.get(record?.appId);
      const valid = row.key === this.#baseImageNamespaceKey(record?.appId || "") &&
        app?.baseImage === true && await this.#verifyBaseImageNamespace(record);
      if (valid) {
        this.#installedApps.set(record.appId, Object.freeze({
          ...app,
          namespace: record.namespace,
          installTarget: record.namespace
        }));
        restored++;
      } else {
        this.#auditEvent("app.base_image_namespace.reject", null, {
          key: row.key,
          appId: record?.appId || null
        });
        await this.#durableStore.commit([{ type: "delete", key: row.key }]);
      }
    }
    return restored;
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
            (meta.installMode !== undefined && !["quarantine", "isolation", "elevated", "root", "system"].includes(meta.installMode)) ||
            (meta.installTarget !== undefined && !["apps", "priv-app"].includes(meta.installTarget)) ||
            (meta.requestedCapabilities !== undefined && (!Array.isArray(meta.requestedCapabilities) || meta.requestedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)))) ||
            (meta.autoGrantedCapabilities !== undefined && (!Array.isArray(meta.autoGrantedCapabilities) || meta.autoGrantedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)))) ||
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
        if (manifest.system &&
            (envelope.key_id !== "baklava-dev-local" || envelope.publisher !== "com.baklava.dev")) {
          throw new KernelError("E_INTEGRITY", "Recovered system package is not signed by the pinned system publisher");
        }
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
          requested: [...(meta.requestedCapabilities || validation.requested)],
          provides: structuredClone(validation.provides),
          locales: validation.locales ? structuredClone(validation.locales) : null,
          activities: structuredClone(validation.activities),
          defaultRoles: [...(validation.defaultRoles || [])],
          entry: validation.entry,
          icon: validation.icon,
          desktop: validation.desktop,
          fileCount: entries.size + 1,
          totalUncompressedBytes: totalBytes + meta.signatureBytesLength,
          state: "installed",
          namespace: meta.namespace,
          installMode: meta.installMode || "isolation",
          installTarget: meta.installTarget || meta.namespace,
          ...(validation.system ? {
            baseImage: true,
            systemPackage: true,
            trustedRole: validation.system.role,
            bootstrapCapabilities: [...validation.system.bootstrapCapabilities],
            system: structuredClone(validation.system)
          } : {}),
          autoGrantedCapabilities: [...(meta.autoGrantedCapabilities || [])],
          quarantineProfile: meta.quarantineProfile ? structuredClone(meta.quarantineProfile) : null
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
    await this.#recoverBaseImageNamespaces();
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
        (meta.installMode !== undefined && !["quarantine", "isolation", "elevated", "root", "system"].includes(meta.installMode)) ||
        (meta.installTarget !== undefined && !["apps", "priv-app"].includes(meta.installTarget)) ||
        (meta.requestedCapabilities !== undefined && (!Array.isArray(meta.requestedCapabilities) || meta.requestedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)))) ||
        (meta.autoGrantedCapabilities !== undefined && (!Array.isArray(meta.autoGrantedCapabilities) || meta.autoGrantedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)))) ||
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
    if (manifest.system &&
        (envelope.key_id !== "baklava-dev-local" || envelope.publisher !== "com.baklava.dev")) {
      throw new KernelError("E_INTEGRITY", "Durable system package is not signed by the pinned system publisher");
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
      requested: [...(meta.requestedCapabilities || validation.requested)],
      provides: structuredClone(validation.provides),
      locales: validation.locales ? structuredClone(validation.locales) : null,
      activities: structuredClone(validation.activities),
      defaultRoles: [...(validation.defaultRoles || [])],
      entry: validation.entry,
      icon: validation.icon,
      desktop: validation.desktop,
      fileCount: entries.size + 1,
      totalUncompressedBytes: totalBytes + meta.signatureBytesLength,
      state: "installed",
      namespace: meta.namespace,
      installMode: meta.installMode || "isolation",
      installTarget: meta.installTarget || meta.namespace,
      ...(validation.system ? {
        baseImage: true,
        systemPackage: true,
        trustedRole: validation.system.role,
        bootstrapCapabilities: [...validation.system.bootstrapCapabilities],
        system: structuredClone(validation.system)
      } : {}),
      autoGrantedCapabilities: [...(meta.autoGrantedCapabilities || [])],
      quarantineProfile: meta.quarantineProfile ? structuredClone(meta.quarantineProfile) : null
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
    if ((current?.baseImage === true && current?.systemPackage !== true) ||
        current?.installTarget === "session") return current;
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
    if ((current?.baseImage === true && current?.systemPackage !== true) ||
        current?.installTarget === "session") return current;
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
        (meta.installMode !== undefined && !["quarantine", "isolation", "elevated", "root", "system"].includes(meta.installMode)) ||
        (meta.installTarget !== undefined && !["apps", "priv-app"].includes(meta.installTarget)) ||
        (meta.requestedCapabilities !== undefined && (!Array.isArray(meta.requestedCapabilities) || meta.requestedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)))) ||
        (meta.autoGrantedCapabilities !== undefined && (!Array.isArray(meta.autoGrantedCapabilities) || meta.autoGrantedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)))) ||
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
    const session = this.createSession({
      appId: "kernel", uid: "system", sandboxMode: "strict",
      processName: "Kernel", processKind: "kernel", processRole: "kernel"
    });
    this.#kernelProcessId = session.processId;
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
      "system.localization", "system.filesystem"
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
    const { appId, uid } = options;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid appId or uid");
    const parentSession = options.parentSession || null;
    if (parentSession) {
      this.#assertSession(parentSession);
      if (parentSession.appId !== appId || parentSession.uid !== uid) {
        throw new KernelError("EACCES", "A child process must keep its parent's app and UID identity");
      }
      if (options.sandboxMode && options.sandboxMode !== parentSession.sandboxMode) {
        throw new KernelError("EACCES", "A child process cannot change its parent's isolation mode");
      }
    }
    const registeredApp = this.#installedApps.get(appId) || null;
    const installMode = registeredApp?.baseImage === true ? null : registeredApp?.installMode || null;
    const isPrivApp = registeredApp?.namespace === "priv-app";
    let sandboxMode = parentSession?.sandboxMode || options.sandboxMode || "standard";
    if (!parentSession && options.sandboxMode === "off" && installMode !== "system") {
      throw new KernelError("EACCES", "Unsandboxed execution is available only to an explicitly confirmed system-mode installation");
    }
    if (options.sandboxMode === "root" && installMode !== "root") {
      throw new KernelError("EACCES", "Root execution is available only to an explicitly confirmed root-mode installation");
    }

    if (installMode === "quarantine") sandboxMode = "strict";
    else if (installMode === "isolation" || installMode === "elevated") sandboxMode = "standard";
    else if (installMode === "root") sandboxMode = "root";
    else if (installMode === "system" && options.asAuthorizer !== true) sandboxMode = "off";
    else if (installMode === "system" && options.asAuthorizer === true) sandboxMode = "standard";

    if (!["strict", "standard", "root", "off"].includes(sandboxMode)) {
      throw new KernelError("EINVAL", "Unknown isolation mode");
    }
    if (options.isPrivApp === true && !isPrivApp) {
      throw new KernelError("EACCES", "Priv-app identity must match a Kernel-registered /priv-app manifest");
    }

    if (!parentSession && sandboxMode === "root") {
      const rootGrant = [...this.#grants.values()].some(grant =>
        grant.appId === appId && grant.uid === uid && grant.capability === "system-api.root.console"
      );
      if (installMode !== "root" || !isPrivApp || !rootGrant) {
        throw new KernelError("EACCES", "Root JS console requires a confirmed root-mode /priv-app installation and its grant");
      }
    }
    if (!parentSession && sandboxMode === "off") {
      const authorizer = options.authorizer;
      if (installMode !== "system" || options.rootConfirmed !== true || !authorizer ||
          authorizer.appId !== appId || authorizer.uid !== uid || !authorizer.isPrivApp ||
          this.#revokedSessions.has(authorizer) || !this.#sessions.has(authorizer) ||
          !this.hasGrant(authorizer, "system-api.execution.unsandboxed") ||
          !this.hasGrant(authorizer, "system-api.root.console")) {
        throw new KernelError("EACCES", "System execution requires a confirmed system-mode /priv-app installation, same-app authorizer and both dangerous grants");
      }
    }
    const sessionId = this.#randomId();
    const processArgs = cloneProcessArguments(options.args ?? null);
    const memoryGrantLimit = [...this.#grants.values()]
      .filter(grant =>
        grant.appId === appId && grant.uid === uid &&
        grant.capability === "process.memory.grow" &&
        Number.isSafeInteger(grant.scope?.memoryLimitBytes)
      )
      .reduce((maximum, grant) => Math.max(maximum, grant.scope.memoryLimitBytes), 0);
    const requestedResources = {
      ...(registeredApp?.resources || {}),
      ...(options.resourceLimits || {})
    };
    if (memoryGrantLimit) requestedResources.memoryBytes = Math.max(
      memoryGrantLimit, requestedResources.memoryBytes || 0
    );
    const parentProcessId = parentSession?.processId || options.parentProcessId || null;
    const processId = this.#processManager.create({
      appId,
      uid,
      sessionId,
      parentProcessId,
      limits: Object.keys(requestedResources).length ? requestedResources : null,
      allowPolicyExpansion: memoryGrantLimit > 0,
      role: options.processRole || (appId === "kernel" ? "kernel" :
        installMode === "system" || registeredApp?.baseImage === true ? "system" : "application"),
      name: options.processName || appId,
      kind: options.processKind || (parentProcessId ? "worker" : appId === "kernel" ? "kernel" : "application")
    });
    const kernel = this;
    const session = Object.freeze({
      appId,
      uid,
      sandboxMode,
      installMode,
      get isPrivApp() {
        return kernel.#installedApps.get(appId)?.namespace === "priv-app";
      },
      sessionId,
      sessionEpoch: 1,
      processId,
      args: processArgs
    });
    this.#sessions.add(session);
    this.#sessionsByProcess.set(processId, session);
    if (!this.#sessionsByApp.has(appId)) this.#sessionsByApp.set(appId, new Set());
    this.#sessionsByApp.get(appId).add(session);
    return session;
  }

  #registerProcessSignalHandler(session, signal, handler) {
    this.#assertSession(session);
    const allowed = new Set([
      "SIGTERM", "SIGINT", "SIGHUP", "SIGUSR1", "SIGUSR2", "SIGCHLD", "message"
    ]);
    if (!allowed.has(signal) || typeof handler !== "function") {
      throw new KernelError("EINVAL", "process.on requires a supported signal and function handler");
    }
    const bySignal = this.#processSignalHandlers.get(session.processId) || new Map();
    const handlers = bySignal.get(signal) || new Set();
    handlers.add(handler);
    bySignal.set(signal, handlers);
    this.#processSignalHandlers.set(session.processId, bySignal);
    return () => {
      handlers.delete(handler);
      if (!handlers.size) bySignal.delete(signal);
      if (!bySignal.size) this.#processSignalHandlers.delete(session.processId);
    };
  }

  #deliverRegisteredSignal(session, signal, detail) {
    const handlers = [...(this.#processSignalHandlers.get(session.processId)?.get(signal) || [])];
    if (!handlers.length) return false;
    for (const handler of handlers) {
      const startedAt = globalThis.performance?.now?.() ?? Date.now();
      try {
        const result = handler(Object.freeze({ signal, detail: structuredClone(detail ?? null) }));
        if (result && typeof result.then === "function") {
          result.catch(error => this.#finishProcess(session, "signal_handler_failed", {
            exitCode: 1, error
          }));
        }
      } catch (error) {
        this.#finishProcess(session, "signal_handler_failed", { exitCode: 1, error });
        break;
      } finally {
        const durationMs = Math.max(0,
          (globalThis.performance?.now?.() ?? Date.now()) - startedAt);
        if (durationMs > 0) {
          try { this.#processManager.accountExecution(session.processId, durationMs); } catch {}
        }
      }
    }
    return true;
  }

  #attachProcessRuntime(session, executor = null) {
    this.#assertSession(session);
    if (executor === null) {
      this.#processExecutors.delete(session.processId);
      return true;
    }
    if (!executor || typeof executor !== "object" ||
        (typeof executor.signal !== "function" && typeof executor.terminate !== "function")) {
      throw new KernelError("EINVAL", "Process executor must provide signal() or terminate()");
    }
    this.#processExecutors.set(session.processId, executor);
    return () => {
      if (this.#processExecutors.get(session.processId) === executor) {
        this.#processExecutors.delete(session.processId);
      }
    };
  }

  #processRpcError(error) {
    return {
      code: String(error?.code || "EIO").slice(0, 64),
      message: String(error?.message || error || "Process RPC failed").slice(0, 500)
    };
  }

  #finishProcess(session, reason = "exit", { exitCode = 0, error = null } = {}) {
    if (!session || !this.#sessions.has(session) ||
        !this.#processManager.isRunning(session.processId) ||
        this.#terminatingProcesses.has(session.processId)) return false;
    const records = this.#processManager.list({ limit: 4096 });
    const tree = records
      .filter(record => record.processId === session.processId ||
        this.#processManager.isDescendant(record.processId, session.processId))
      .sort((a, b) => b.depth - a.depth);
    const detachedOwnerPid = this.#independentProcesses.get(session.processId)?.ownerProcessId || null;
    const parentPid = this.#processManager.status(session.processId).parentProcessId || detachedOwnerPid;
    for (const record of tree) this.#terminatingProcesses.add(record.processId);
    if (error) {
      try { this.#processManager.recordFault(session.processId, error); } catch {}
    }
    for (const record of tree) {
      this.#independentProcesses.delete(record.processId);
      const current = this.#sessionsByProcess.get(record.processId);
      const worker = this.#processWorkers.get(record.processId);
      const port = this.#processPorts.get(record.processId);
      const executor = this.#processExecutors.get(record.processId);
      const executionWatchdog = this.#processExecutionWatchdogs.get(record.processId);
      if (executionWatchdog?.timer !== null && executionWatchdog?.timer !== undefined) {
        clearTimeout(executionWatchdog.timer);
      }
      this.#processExecutionWatchdogs.delete(record.processId);
      this.#processWorkers.delete(record.processId);
      this.#processPorts.delete(record.processId);
      this.#processExecutors.delete(record.processId);
      this.#processSignalHandlers.delete(record.processId);
      if (executor && typeof executor.terminate === "function") {
        try { executor.terminate(reason); } catch {}
      }
      if (port) {
        try { port.onmessage = null; port.close(); } catch {}
      }
      if (worker) {
        try { worker.terminate(); } catch {}
      }
      if (current) {
        this.#revokedSessions.add(current);
        this.#sessionsByProcess.delete(record.processId);
        this.#sessionsByApp.get(current.appId)?.delete(current);
      }
    }
    try { this.#processManager.terminate(session.processId, reason); } catch {}
    for (const record of tree) this.#terminatingProcesses.delete(record.processId);
    this.#auditEvent("process.exit", session, {
      processId: session.processId,
      reason: String(reason).slice(0, 64),
      exitCode: Number.isInteger(exitCode) ? exitCode : 1,
      signal: reason.startsWith("signal:") ? reason.slice(7, 24) : null
    });
    const childExit = { processId: session.processId, exitCode, reason };
    const parentSession = parentPid ? this.#sessionsByProcess.get(parentPid) : null;
    const parentPort = parentPid ? this.#processPorts.get(parentPid) : null;
    const parentExecutor = parentPid ? this.#processExecutors.get(parentPid) : null;
    try {
      if (parentSession && this.#deliverRegisteredSignal(parentSession, "SIGCHLD", childExit)) return true;
      if (parentPort) parentPort.postMessage({
        type: "SIGNAL", signal: "SIGCHLD", detail: childExit
      });
      else parentExecutor?.signal?.("SIGCHLD", childExit);
    } catch {}
    return true;
  }

  #sendProcessMessage(caller, processId, value) {
    this.#assertSession(caller);
    if (typeof processId !== "string" || !processId) {
      throw new KernelError("EINVAL", "A child process ID is required");
    }
    const status = this.#processManager.status(processId);
    const independent = this.#independentProcesses.get(processId);
    const ownsIndependent = independent && independent.appId === caller.appId && independent.uid === caller.uid;
    if (status.parentProcessId !== caller.processId && !ownsIndependent) {
      throw new KernelError("EACCES", "A process may message only its direct children or its app's independent processes");
    }
    const target = this.#sessionsByProcess.get(processId);
    const port = this.#processPorts.get(processId);
    if (!target || !this.#processWorkers.has(processId) || !port) {
      throw new KernelError("ESRCH", "Target child Worker is not active");
    }
    const payload = cloneProcessArguments(value);
    try {
      port.postMessage({
        type: "CHILD_MESSAGE",
        processId: caller.processId,
        value: payload
      });
    } catch (error) {
      throw new KernelError("EPIPE", "Could not deliver a message to the child Worker: " +
        String(error?.message || error));
    }
    return Object.freeze({ processId, delivered: true });
  }

  #sendProcessSignal(caller, processId, signal) {
    this.#assertSession(caller);
    const allowed = new Set(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGUSR1", "SIGUSR2"]);
    if (!allowed.has(signal)) throw new KernelError("EINVAL", "Unsupported process signal");
    const independent = typeof processId === "string"
      ? this.#independentProcesses.get(processId) : null;
    const ownsIndependent = independent && independent.appId === caller.appId && independent.uid === caller.uid;
    if (typeof processId !== "string" || processId === this.#kernelProcessId ||
        (!this.#processManager.isDescendant(processId, caller.processId) && !ownsIndependent)) {
      throw new KernelError("EACCES", "A process may signal only its descendants or its app's independent processes");
    }
    const target = this.#sessionsByProcess.get(processId);
    if (!target) throw new KernelError("ESRCH", "Target process is not active");
    const port = this.#processPorts.get(processId);
    const executor = this.#processExecutors.get(processId);
    if (signal === "SIGKILL") {
      this.#finishProcess(target, "signal:" + signal, { exitCode: 137 });
      return Object.freeze({ processId, signal, delivered: true, terminated: true });
    }
    if (this.#deliverRegisteredSignal(target, signal, { sender: caller.processId })) {
      return Object.freeze({
        processId, signal, delivered: true,
        terminated: !this.#processManager.isRunning(processId)
      });
    }
    if (executor?.signal) {
      executor.signal(signal, { sender: caller.processId });
      return Object.freeze({ processId, signal, delivered: true, terminated: false });
    }
    if (port) {
      port.postMessage({ type: "SIGNAL", signal, detail: { sender: caller.processId } });
      return Object.freeze({ processId, signal, delivered: true, terminated: false });
    }
    this.#finishProcess(target, "signal:" + signal, {
      exitCode: signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143
    });
    return Object.freeze({ processId, signal, delivered: true, terminated: true });
  }

  #handleProcessWorkerMessage(session, port, message) {
    if (!message || typeof message !== "object" ||
        this.#processPorts.get(session.processId) !== port) return;
    if (message.type === "EXECUTION_START") {
      if (!Number.isSafeInteger(message.executionId) || message.executionId < 1 ||
          this.#processExecutionWatchdogs.has(session.processId)) {
        this.#finishProcess(session, "execution_protocol_error", {
          exitCode: 152,
          error: Object.assign(new Error("Invalid or overlapping Worker execution slice"), { code: "EPROTO" })
        });
        return;
      }
      let remainingMs;
      try {
        remainingMs = this.#processManager.availableCpuBudget(session.processId);
      } catch (error) {
        this.#finishProcess(session, "cpu_budget_unavailable", { exitCode: 152, error });
        return;
      }
      if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
        this.#finishProcess(session, "cpu_budget_exceeded", {
          exitCode: 152,
          error: Object.assign(new Error("Worker exhausted its process-tree CPU budget"), { code: "ECPU" })
        });
        return;
      }
      const startedAt = globalThis.performance?.now?.() ?? Date.now();
      const watchdog = {
        executionId: message.executionId,
        startedAt,
        timer: null
      };
      watchdog.timer = setTimeout(() => {
        if (this.#processExecutionWatchdogs.get(session.processId) !== watchdog) return;
        this.#finishProcess(session, "cpu_watchdog", {
          exitCode: 152,
          error: Object.assign(new Error(
            "Dedicated Worker did not yield before its CPU budget expired"
          ), { code: "ECPU" })
        });
      }, Math.max(1, Math.ceil(remainingMs)));
      this.#processExecutionWatchdogs.set(session.processId, watchdog);
      return;
    }
    if (message.type === "EXECUTION_END") {
      const watchdog = this.#processExecutionWatchdogs.get(session.processId);
      if (!watchdog || watchdog.executionId !== message.executionId) {
        this.#finishProcess(session, "execution_protocol_error", {
          exitCode: 152,
          error: Object.assign(new Error("Worker execution slice did not match its start frame"), { code: "EPROTO" })
        });
        return;
      }
      clearTimeout(watchdog.timer);
      this.#processExecutionWatchdogs.delete(session.processId);
      const endedAt = globalThis.performance?.now?.() ?? Date.now();
      const durationMs = Math.max(0, endedAt - watchdog.startedAt);
      try {
        this.#processManager.accountExecution(session.processId, durationMs);
      } catch (error) {
        this.#finishProcess(session, error?.code === "ECPU"
          ? "cpu_budget_exceeded" : "execution_accounting_failed", {
          exitCode: error?.code === "ECPU" ? 152 : 1,
          error
        });
      }
      return;
    }
    // Backward compatibility for runtimes that have not yet been cache-busted.
    if (message.type === "EXECUTION_SAMPLE") {
      try {
        this.#processManager.accountExecution(session.processId, Number(message.durationMs));
      } catch (error) {
        this.#finishProcess(session, error?.code === "ECPU"
          ? "cpu_budget_exceeded" : "execution_accounting_failed", {
          exitCode: error?.code === "ECPU" ? 152 : 1,
          error
        });
      }
      return;
    }
    if (message.type === "READY") {
      this.#auditEvent("process.ready", session, { processId: session.processId });
      return;
    }
    if (message.type === "MESSAGE") {
      const independent = this.#independentProcesses.get(session.processId);
      const parentPid = this.#processManager.status(session.processId).parentProcessId ||
        independent?.ownerProcessId || null;
      try {
        const parentSession = this.#sessionsByProcess.get(parentPid);
        const detail = { processId: session.processId, value: message.value };
        if (parentSession && this.#deliverRegisteredSignal(parentSession, "message", detail)) return;
        const parentPort = this.#processPorts.get(parentPid);
        if (parentPort) parentPort.postMessage({
          type: "CHILD_MESSAGE", processId: session.processId, value: message.value
        });
        else this.#processExecutors.get(parentPid)?.signal?.("message", detail);
      } catch {}
      return;
    }
    if (message.type === "RPC") {
      const respond = (ok, value) => {
        try { port.postMessage({ type: "RPC_RESULT", id: message.id, ok, ...(ok ? { value } : { error: this.#processRpcError(value) }) }); }
        catch {}
      };
      void (async () => {
        try {
          const args = Array.isArray(message.args) ? message.args : [];
          let value;
          switch (message.operation) {
            case "heap.allocate":
              value = this.#processManager.heapAllocate(session.processId, args[0], args[1] || {});
              break;
            case "heap.write":
              value = this.#processManager.heapWrite(session.processId, args[0], args[1], args[2]);
              break;
            case "heap.read":
              value = this.#processManager.heapRead(session.processId, args[0], args[1] ?? 0, args[2] ?? null);
              break;
            case "heap.storeObject":
              value = this.#processManager.heapStoreObject(session.processId, args[0], args[1] || {});
              break;
            case "heap.loadObject":
              value = this.#processManager.heapLoadObject(session.processId, args[0]);
              break;
            case "heap.release":
              value = this.#processManager.heapRelease(session.processId, args[0]);
              break;
            case "process.spawn":
              value = this.#spawnProcess(session, args[0] || {});
              break;
            case "process.startIndependent":
              value = await this.#spawnIndependentProcess(session, args[0] || {});
              break;
            case "process.signal":
              value = this.#sendProcessSignal(session, args[0], args[1]);
              break;
            default:
              throw new KernelError("ENOSYS", "Unknown process runtime operation");
          }
          respond(true, value);
        } catch (error) { respond(false, error); }
      })();
      return;
    }
    if (message.type === "FAULT") {
      const error = Object.assign(new Error(message.error?.message || "Worker process failed"), {
        code: message.error?.code || "EWORKER"
      });
      this.#finishProcess(session, "worker_fault", { exitCode: 1, error });
      return;
    }
    if (message.type === "EXIT") {
      this.#finishProcess(session, "worker_exit", {
        exitCode: Number.isInteger(message.code) ? message.code : 0
      });
    }
  }

  #normalizeProcessDescriptor(descriptor) {
    if (!this.#processWorkerCtor || !this.#processMessageChannelCtor) {
      throw new KernelError("ENOSYS", "Dedicated Worker and private MessageChannel process runtimes are required");
    }
    if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
      throw new KernelError("EINVAL", "Process descriptor must be an object");
    }
    const name = typeof descriptor.name === "string" ? descriptor.name.trim() : "";
    const entryUrl = typeof descriptor.entryUrl === "string" ? descriptor.entryUrl : "";
    if (!name || name.length > 96 || !entryUrl || entryUrl.length > 2048) {
      throw new KernelError("EINVAL", "Process name and entryUrl are required");
    }
    let entry;
    try { entry = new URL(entryUrl, globalThis.location?.href || import.meta.url); }
    catch { throw new KernelError("EINVAL", "Invalid process entry URL"); }
    if (!["http:", "https:", "blob:"].includes(entry.protocol) ||
        (globalThis.location?.origin && entry.origin !== globalThis.location.origin)) {
      throw new KernelError("EACCES", "Process entry must be same-origin code or an application Blob module");
    }
    return { name, entry, args: cloneProcessArguments(descriptor.args ?? null) };
  }

  #spawnProcess(parentSession, descriptor, { independent = false } = {}) {
    this.#assertSession(parentSession);
    const normalized = this.#normalizeProcessDescriptor(descriptor);
    const { name, entry, args: processArgs } = normalized;
    const child = this.createSession({
      appId: parentSession.appId,
      uid: parentSession.uid,
      sandboxMode: parentSession.sandboxMode,
      ...(independent ? {} : { parentSession }),
      processName: name,
      processKind: independent ? "independent-worker" : "worker",
      processRole: independent ? "independent-app-process" : "application-worker",
      resourceLimits: descriptor.resourceLimits || null,
      args: processArgs
    });
    let worker;
    let channel;
    try {
      const runtimeUrl = new URL("./process-worker-runtime.js?v=0.2.0", import.meta.url);
      worker = new this.#processWorkerCtor(runtimeUrl, {
        type: "module",
        name: parentSession.appId + ":" + name
      });
      channel = new this.#processMessageChannelCtor();
      const hostPort = channel.port1;
      this.#processWorkers.set(child.processId, worker);
      this.#processPorts.set(child.processId, hostPort);

      const onMessage = event => this.#handleProcessWorkerMessage(
        child, hostPort, event?.data === undefined ? event : event.data
      );
      const onError = event => {
        event?.preventDefault?.();
        const error = Object.assign(new Error(event?.message || "Worker process crashed"), { code: "EWORKER" });
        this.#finishProcess(child, "worker_fault", { exitCode: 1, error });
      };

      if (typeof hostPort.addEventListener === "function") {
        hostPort.addEventListener("message", onMessage);
        hostPort.addEventListener("messageerror", event => onError({
          message: "Worker process control message could not be deserialized: " + String(event?.message || "")
        }));
        hostPort.start?.();
      } else {
        hostPort.onmessage = onMessage;
      }
      if (typeof worker.addEventListener === "function") {
        worker.addEventListener("error", onError);
        worker.addEventListener("messageerror", event => onError({
          message: "Worker process bootstrap message could not be deserialized: " + String(event?.message || "")
        }));
      } else if (typeof worker.on === "function") {
        worker.on("error", onError);
        worker.on("exit", code => {
          if (this.#processManager.isRunning(child.processId) && code !== 0) {
            this.#finishProcess(child, "worker_exit", { exitCode: code });
          }
        });
      } else {
        throw new KernelError("ENOSYS", "Worker does not expose a supported event API");
      }
      worker.postMessage({
        type: "START",
        processId: child.processId,
        appId: parentSession.appId,
        entryUrl: entry.href,
        args: child.args,
        controlPort: channel.port2
      }, [channel.port2]);
    } catch (error) {
      try { channel?.port1?.close(); } catch {}
      try { channel?.port2?.close(); } catch {}
      try { worker?.terminate(); } catch {}
      this.#processWorkers.delete(child.processId);
      this.#processPorts.delete(child.processId);
      this.#finishProcess(child, "worker_start_failed", { exitCode: 1, error });
      throw error instanceof KernelError ? error :
        new KernelError("EWORKER", "Could not start child process: " + String(error?.message || error));
    }
    return Object.freeze({
      processId: child.processId,
      appId: child.appId,
      parentProcessId: independent ? null : parentSession.processId,
      name,
      kind: independent ? "independent-worker" : "worker",
      independent,
      state: "starting"
    });
  }

  #findIndependentLineage(processId) {
    let currentId = processId;
    // Ordinary children inherit the detached-process lineage of their nearest
    // independent ancestor, without being moved out of their real PID parent tree.
    for (let depth = 0; currentId && depth <= MAX_INDEPENDENT_LAUNCH_DEPTH; depth += 1) {
      const independent = this.#independentProcesses.get(currentId);
      if (independent) return independent;
      let status;
      try { status = this.#processManager.status(currentId); }
      catch { return null; }
      currentId = status.parentProcessId || null;
    }
    return null;
  }

  #reserveIndependentStart(principal, now) {
    const starts = (this.#independentProcessStarts.get(principal) || [])
      .filter(timestamp => Number.isFinite(timestamp) && now >= timestamp &&
        now - timestamp < INDEPENDENT_START_WINDOW_MS);
    if (starts.length >= MAX_INDEPENDENT_STARTS_PER_MINUTE) {
      throw new KernelError("EAGAIN", "Independent process start rate limit exceeded (8 per minute)");
    }
    starts.push(now);
    this.#independentProcessStarts.set(principal, starts);
  }

  async #spawnIndependentProcess(callerSession, descriptor) {
    this.#assertSession(callerSession);
    // Validate before opening a permission prompt. Independent processes are
    // separate roots, not descendants of the UI/application process that called us.
    this.#normalizeProcessDescriptor(descriptor);
    const principal = principalKey(callerSession);
    const activeCount = [...this.#independentProcesses.values()]
      .filter(record => record.principal === principal).length;
    const pendingCount = [...this.#independentProcessReservations.values()]
      .filter(record => record.principal === principal).length;
    const parentLineage = this.#findIndependentLineage(callerSession.processId);
    const launchDepth = (parentLineage?.depth || 0) + 1;
    if (launchDepth > MAX_INDEPENDENT_LAUNCH_DEPTH) {
      this.#auditEvent("process.independent.reject", callerSession, {
        reason: "ELOOP", launchDepth,
        maxLaunchDepth: MAX_INDEPENDENT_LAUNCH_DEPTH,
        lineageId: parentLineage?.lineageId || null
      });
      throw new KernelError("ELOOP", "Independent process launch chain reached its depth limit (8)");
    }
    if (activeCount + pendingCount >= MAX_INDEPENDENT_PROCESSES_PER_PRINCIPAL) {
      this.#auditEvent("process.independent.reject", callerSession, {
        reason: "EAGAIN", activeCount, pendingCount,
        maxIndependentProcesses: MAX_INDEPENDENT_PROCESSES_PER_PRINCIPAL
      });
      throw new KernelError("EAGAIN", "Application reached its limit of 8 active or pending independent processes");
    }

    const reservationId = "independent-start-" + this.#randomId();
    // This reservation is inserted synchronously before any prompt/wait. Concurrent
    // callers therefore see it and cannot all claim the first free slot.
    this.#independentProcessReservations.set(reservationId, {
      principal,
      appId: callerSession.appId,
      uid: callerSession.uid,
      ownerProcessId: callerSession.processId,
      lineageId: parentLineage?.lineageId || null,
      launchDepth
    });
    const launchStartedAt = this.#permissionClock();

    try {
      this.#reserveIndependentStart(principal, launchStartedAt);
      if (activeCount + pendingCount >= 1 &&
          !this.hasGrant(callerSession, "process.detached.multiple")) {
        const request = this.requestGrant(callerSession, "process.detached.multiple");
        if (request.status !== "granted") {
          const deadline = Date.now() + PERMISSION_REQUEST_TTL_MS;
          let status = "pending";
          while (status === "pending" && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 120));
            status = this.permissionRequestStatus(callerSession, request.requestId);
          }
          if (status !== "granted" || !this.hasGrant(callerSession, "process.detached.multiple")) {
            throw new KernelError(status === "expired" || status === "pending" ? "ETIMEDOUT" : "EACCES",
              status === "expired" || status === "pending"
                ? "Independent process permission request expired"
                : "Additional independent process launch was denied");
          }
        }
      }

      this.#assertSession(callerSession);
      const result = this.#spawnProcess(callerSession, descriptor, { independent: true });
      this.#independentProcesses.set(result.processId, {
        principal,
        appId: callerSession.appId,
        uid: callerSession.uid,
        ownerProcessId: callerSession.processId,
        parentIndependentProcessId: parentLineage?.processId || null,
        lineageId: parentLineage?.lineageId || result.processId,
        depth: launchDepth,
        startedAt: launchStartedAt
      });
      this.#auditEvent("process.independent.start", callerSession, {
        processId: result.processId,
        activeForPrincipal: activeCount + 1,
        ownerProcessId: callerSession.processId,
        lineageId: parentLineage?.lineageId || result.processId,
        launchDepth,
        maxLaunchDepth: MAX_INDEPENDENT_LAUNCH_DEPTH
      });
      return result;
    } catch (error) {
      this.#auditEvent("process.independent.reject", callerSession, {
        reason: String(error?.code || "EIO"),
        activeForPrincipal: activeCount,
        pendingForPrincipal: pendingCount
      });
      throw error;
    } finally {
      this.#independentProcessReservations.delete(reservationId);
    }
  }

  #assertSession(session) {
    if (!session || !this.#sessions.has(session)) throw new KernelError("EACCES", "Untrusted session identity");
    if (this.#revokedSessions.has(session) || !this.#processManager.isRunning(session.processId)) {
      throw new KernelError("ESTALE", "Application process or session has been invalidated");
    }
  }

  #invalidateAppSessions(appId) {
    const sessions = this.#sessionsByApp.get(appId);
    if (sessions) {
      for (const session of [...sessions]) {
        this.#finishProcess(session, "app_uninstalled_or_replaced");
      }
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

    // CodeSpace state is a narrowly-scoped system service exception. It does
    // not grant a general view of /state or any other VFS mount.
    if (this.#isCodeSpaceStatePath(normalized)) {
      if (session.uid !== "system" || session.appId !== "com.system.dynarouter.ui" ||
          this.#installedApps.get(session.appId)?.baseImage !== true) {
        throw new KernelError("ENOENT", "CodeSpace state is outside this principal namespace");
      }
      const capability = operation === "read"
        ? "system-api.dynarouter.read" : "system-api.dynarouter.edit";
      if (!this.hasGrant(session, capability)) {
        throw new KernelError("EACCES", "CodeSpace filesystem capability is not granted");
      }
      return normalized;
    }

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
      const home = normalized.match(/^\/users\/([^/]+)\/home(?:\/|$)/);
      const appData = normalized.match(/^\/users\/([^/]+)\/scoped\/([a-z0-9][a-z0-9._-]{0,63})\/data(?:\/|$)/i);
      if (home && home[1] === session.uid) return normalized;
      if (appData && appData[1] === session.uid) {
        // Same-user app data is addressable only via the separate exact
        // files.app.* grant, rechecked after acquiring caller+owner leases.
        return normalized;
      }
      throw new KernelError("ENOENT", "User-scoped path is outside this UID namespace");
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

  #isCodeSpaceStatePath(path) {
    return typeof path === "string" && (
      path === "/state/codespaces/index.json" ||
      /^\/state\/codespaces\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.json$/.test(path)
    );
  }

  #codeSpaceStorageKey(path) {
    return "state/codespaces/" + path.slice("/state/codespaces/".length, -".json".length);
  }

  async #sealCodeSpaceStateRecord(path, content) {
    const payload = {
      schema: "codespace-file-v1",
      path,
      content: content.slice(),
      byteLength: content.byteLength,
      modifiedAt: Date.now()
    };
    const signature = new Uint8Array(await this.#crypto.subtle.sign(
      "HMAC",
      await this.#masterKeyPromise,
      encoder.encode(JSON.stringify(payload))
    ));
    const seal = [...signature].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return { ...payload, seal };
  }

  async #readCodeSpaceStateFile(path) {
    const key = this.#codeSpaceStorageKey(path);
    const record = this.#durableStore?.get ? await this.#durableStore.get(key) : null;
    if (!record) {
      const memory = this.#files.get(path);
      if (memory) return memory.slice();
      throw new KernelError("ENOENT", "CodeSpace file does not exist");
    }
    if (record.schema !== "codespace-file-v1" || record.path !== path ||
        !(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
        record.byteLength > 2 * 1024 * 1024 || !Number.isFinite(record.modifiedAt) ||
        typeof record.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) {
      throw new KernelError("E_INTEGRITY", "CodeSpace file record is malformed");
    }
    const { seal, ...payload } = record;
    const valid = await this.#crypto.subtle.verify(
      "HMAC", await this.#masterKeyPromise, decodeHex(seal), encoder.encode(JSON.stringify(payload))
    );
    if (!valid) throw new KernelError("E_INTEGRITY", "CodeSpace file integrity check failed");
    return record.content.slice();
  }

  async #writeCodeSpaceStateFile(session, path, content) {
    if (content.byteLength > 2 * 1024 * 1024) {
      throw new KernelError("EFBIG", "CodeSpace file exceeds the 2 MiB limit");
    }
    const key = this.#codeSpaceStorageKey(path);
    if (!this.#durableStore?.acquireLease || !this.#durableStore?.commit) {
      this.#files.set(path, content.slice());
      this.#auditEvent("fs.write", session, { path, bytes: content.byteLength, durable: false });
      return { bytesWritten: content.byteLength, durable: false };
    }
    const lease = await this.#durableStore.acquireLease("locks/" + key, {
      ttlMs: 15000, cryptoProvider: this.#crypto
    });
    if (!lease) throw new KernelError("ENOSYS", "CodeSpace commits require fenced storage leases");
    try {
      const record = await this.#sealCodeSpaceStateRecord(path, content);
      await lease.commit([{ type: "put", key, value: record }]);
      this.#files.set(path, content.slice());
      const durable = this.#durableStore.persistent === true;
      this.#auditEvent("fs.write", session, { path, bytes: content.byteLength, durable });
      return { bytesWritten: content.byteLength, durable };
    } finally {
      await lease.release?.().catch(() => {});
    }
  }

  async #unlinkCodeSpaceStateFile(session, path) {
    const key = this.#codeSpaceStorageKey(path);
    const existing = this.#durableStore?.get ? await this.#durableStore.get(key) : null;
    if (!existing && !this.#files.has(path)) throw new KernelError("ENOENT", "CodeSpace file does not exist");
    if (this.#durableStore?.acquireLease && this.#durableStore?.commit) {
      const lease = await this.#durableStore.acquireLease("locks/" + key, {
        ttlMs: 15000, cryptoProvider: this.#crypto
      });
      if (!lease) throw new KernelError("ENOSYS", "CodeSpace deletion requires a storage lease");
      try { await lease.commit([{ type: "delete", key }]); }
      finally { await lease.release?.().catch(() => {}); }
    }
    this.#files.delete(path);
    this.#auditEvent("fs.unlink", session, { path, durable: this.#durableStore?.persistent === true });
    return { removed: true };
  }

  async readFile(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    if (this.#isCodeSpaceStatePath(normalized)) return this.#readCodeSpaceStateFile(normalized);
    const userDataPath = this.#isUserDataPath(session, normalized);
    const read = async fsOwner => {
      const resolved = userDataPath
        ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
      const special = this.#userFsMeta.get(resolved);
      if (special?.kind === "directory") throw new KernelError("EISDIR");
      if (special?.kind === "fifo") return this.readFifoInternal(session, resolved);
      if (special) throw new KernelError("EINVAL", "Path is not a regular file");
      const value = this.#files.get(resolved);
      if (!value) throw new KernelError("ENOENT");
      return value.slice();
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => read(fsOwner), "read")
      : read(session);
  }

  async writeFile(session, path, value) {
    return this.#withGate(async () => {
      await this.ready;
      const requested = this.#authorizePath(session, path, "write");
      if (this.#isCodeSpaceStatePath(requested)) {
        return this.#writeCodeSpaceStateFile(session, requested, bytes(value));
      }
      const userDataPath = this.#isUserDataPath(session, requested);
      if (requested.startsWith("/users/") && !userDataPath) {
        throw new KernelError("EISDIR", "The user filesystem mount root is a directory");
      }
      const content = bytes(value);
      if (userDataPath) {
        return this.#withUserFsPathLease(session, requested, async (lease, fsOwner) => {
          const normalized = await this.#resolveUserPath(fsOwner, requested);
          if (!this.#isDurableUserFilePath(normalized, fsOwner)) {
            throw new KernelError("EACCES", "User file target is outside its storage root");
          }
          if (this.#userFsMeta.get(normalized)?.kind === "directory") throw new KernelError("EISDIR");
          if (this.#userFsMeta.get(normalized)?.kind === "fifo") {
            return this.writeFifoInternal(session, normalized, content);
          }
          if (this.#userFsMeta.has(normalized)) {
            throw new KernelError("EINVAL", "Cannot overwrite a special file with regular content");
          }
          await this.#persistUserFile(fsOwner, normalized, content, lease);
          this.#files.set(normalized, content);
          const durable = this.#durableStore?.persistent === true;
          this.#auditEvent("fs.write", session, { path: normalized, bytes: content.byteLength, durable });
          return { bytesWritten: content.byteLength, durable };
        }, "write");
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
      if (this.#isCodeSpaceStatePath(normalized)) return this.#unlinkCodeSpaceStateFile(session, normalized);
      if (this.#isUserDataPath(session, normalized)) {
        return this.#withUserFsPathLease(session, normalized, async (lease, fsOwner) => {
          if (normalized === this.#userDataRoot(fsOwner)) throw new KernelError("EISDIR");
          const special = this.#userFsMeta.get(normalized);
          if (special?.kind === "directory") throw new KernelError("EISDIR", "Use rmdir for directories");
          const key = await this.#userFileKey(fsOwner.uid, fsOwner.appId, normalized);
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
        }, "write");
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
    const userDataPath = this.#isUserDataPath(session, normalized);
    const inspect = async fsOwner => {
      const resolved = userDataPath ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
      const type = this.#files.has(resolved) ? "file" : this.#userFsMeta.get(resolved)?.kind;
      if (!type && resolved !== this.#userDataRoot(fsOwner) &&
          ![...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(resolved + "/"))) {
        throw new KernelError("ENOENT");
      }
      return Object.freeze({ path: resolved, type: type || "directory" });
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => inspect(fsOwner), "read")
      : inspect(session);
  }

  async list(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const userDataPath = this.#isUserDataPath(session, normalized);
    const enumerate = async fsOwner => {
      const directory = userDataPath ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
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
      return [...children.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => enumerate(fsOwner), "read")
      : enumerate(session);
  }

  async stat(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const userDataPath = this.#isUserDataPath(session, normalized);
    const inspect = async fsOwner => {
      const resolved = userDataPath ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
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
      if (resolved === this.#userDataRoot(fsOwner) ||
          [...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
        return Object.freeze({ path: resolved, type: "directory", size: 0 });
      }
      throw new KernelError("ENOENT");
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => inspect(fsOwner), "read")
      : inspect(session);
  }

  async lstat(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const userDataPath = this.#isUserDataPath(session, normalized);
    const inspect = async fsOwner => {
      const special = this.#userFsMeta.get(normalized);
      if (special) return Object.freeze({
        path: normalized, type: special.kind,
        size: special.kind === "symlink" ? encoder.encode(special.target).byteLength : 0
      });
      if (this.#files.has(normalized)) return Object.freeze({
        path: normalized, type: "file", size: this.#files.get(normalized).byteLength
      });
      const prefix = normalized + "/";
      if (normalized === this.#userDataRoot(fsOwner) ||
          [...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
        return Object.freeze({ path: normalized, type: "directory", size: 0 });
      }
      throw new KernelError("ENOENT");
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => inspect(fsOwner), "read")
      : inspect(session);
  }

  async mkdir(session, path, { recursive = false } = {}) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      const owner = this.#userFsOwnerSession(session, normalized);
      if (!owner || !this.#isDurableUserFilePath(normalized, owner)) throw new KernelError("EACCES");
      return this.#withUserFsPathLease(session, normalized, async (lease, fsOwner) => {
        if (this.#files.has(normalized) || this.#userFsMeta.has(normalized)) {
          if (recursive && this.#userFsMeta.get(normalized)?.kind === "directory") return false;
          throw new KernelError("EEXIST");
        }
        const root = this.#userDataRoot(fsOwner);
        const relative = normalized.slice(root.length).replace(/^\//, "");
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
          const record = await this.#makeUserFsNodeRecord("directory", fsOwner.uid, fsOwner.appId, item);
          records.push([item, record]);
          operations.push({ type: "put", key: await this.#userFileKey(fsOwner.uid, fsOwner.appId, item), value: record });
        }
        const currentNodes = await this.#durableStore.list(this.#userFsStoragePrefix(fsOwner));
        if (currentNodes.length + operations.length > 1024) throw new KernelError("EDQUOT", "User filesystem node quota exceeded");
        await lease.renew();
        await lease.commit(operations);
        for (const [item, record] of records) this.#userFsMeta.set(item, {
          kind: "directory", target: null, modifiedAt: record.modifiedAt
        });
        this.#auditEvent("fs.mkdir", session, { path: normalized, recursive });
        return true;
      }, "write");
    });
  }

  async rmdir(session, path) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      const owner = this.#userFsOwnerSession(session, normalized);
      if (!owner || normalized === this.#userDataRoot(owner) || !this.#isDurableUserFilePath(normalized, owner)) {
        throw new KernelError("EACCES");
      }
      return this.#withUserFsPathLease(session, normalized, async (lease, fsOwner) => {
        if (this.#userFsMeta.get(normalized)?.kind !== "directory") throw new KernelError("ENOTDIR");
        const prefix = normalized + "/";
        if ([...this.#files.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
          throw new KernelError("ENOTEMPTY");
        }
        await lease.renew();
        await lease.commit([{ type: "delete", key: await this.#userFileKey(fsOwner.uid, fsOwner.appId, normalized) }]);
        this.#userFsMeta.delete(normalized);
        this.#auditEvent("fs.rmdir", session, { path: normalized });
        return true;
      }, "write");
    });
  }

  async symlink(session, target, linkPath) {
    return this.#withGate(async () => {
      await this.ready;
      const link = this.#authorizePath(session, linkPath, "write");
      const owner = this.#userFsOwnerSession(session, link);
      if (!owner || !this.#isDurableUserFilePath(link, owner) || typeof target !== "string" || !target.length || target.length > 512) {
        throw new KernelError("EINVAL", "Symlink path or target is invalid");
      }
      return this.#withUserFsPathLease(session, link, async (lease, fsOwner) => {
        const base = link.slice(0, link.lastIndexOf("/")) || this.#userDataRoot(fsOwner);
        const absolute = target.startsWith("/") ? normalizeFsPath(target) : normalizeFsPath(base + "/" + target);
        if (!this.#isDurableUserFilePath(absolute, fsOwner)) {
          throw new KernelError("EACCES", "Symlink target must remain inside the same user filesystem root");
        }
        if (this.#files.has(link) || this.#userFsMeta.has(link)) throw new KernelError("EEXIST");
        const operations = [];
        const pending = new Map();
        await this.#ensureUserDirectories(fsOwner, link, operations, pending);
        const linkTarget = target.startsWith("/") ? absolute : target;
        const record = await this.#makeUserFsNodeRecord("symlink", fsOwner.uid, fsOwner.appId, link, linkTarget);
        operations.push({ type: "put", key: await this.#userFileKey(fsOwner.uid, fsOwner.appId, link), value: record });
        const currentNodes = await this.#durableStore.list(this.#userFsStoragePrefix(fsOwner));
        if (currentNodes.length + operations.filter(item => item.type === "put").length > 1024) {
          throw new KernelError("EDQUOT", "User filesystem node quota exceeded");
        }
        await lease.renew();
        await lease.commit(operations);
        for (const [directory, dirRecord] of pending) this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: dirRecord.modifiedAt
        });
        this.#userFsMeta.set(link, { kind: "symlink", target: linkTarget, modifiedAt: record.modifiedAt });
        this.#auditEvent("fs.symlink", session, { path: link, target: linkTarget });
        return true;
      }, "write");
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
    return this.#isUserDataPath(session, normalized)
      ? this.#withUserFsPathLease(session, normalized, (_lease, _fsOwner) => inspect(), "read")
      : inspect();
  }

  async mkfifo(session, path) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      const owner = this.#userFsOwnerSession(session, normalized);
      if (!owner || !this.#isDurableUserFilePath(normalized, owner)) throw new KernelError("EACCES");
      return this.#withUserFsPathLease(session, normalized, async (lease, fsOwner) => {
        if (this.#files.has(normalized) || this.#userFsMeta.has(normalized)) throw new KernelError("EEXIST");
        const operations = [];
        const pending = new Map();
        await this.#ensureUserDirectories(fsOwner, normalized, operations, pending);
        const record = await this.#makeUserFsNodeRecord("fifo", fsOwner.uid, fsOwner.appId, normalized);
        operations.push({ type: "put", key: await this.#userFileKey(fsOwner.uid, fsOwner.appId, normalized), value: record });
        const currentNodes = await this.#durableStore.list(this.#userFsStoragePrefix(fsOwner));
        if (currentNodes.length + operations.filter(item => item.type === "put").length > 1024) {
          throw new KernelError("EDQUOT", "User filesystem node quota exceeded");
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
      }, "write");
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

  async #renameUserFsUnderLease(callerSession, storageSession, source, destination, lease) {
    if (!this.#isDurableUserFilePath(source, storageSession) ||
        !this.#isDurableUserFilePath(destination, storageSession)) {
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
    if (allPaths.some(path => !this.#isDurableUserFilePath(path, storageSession))) {
      throw new KernelError("EXDEV", "Durable rename must remain inside this app's user data tree");
    }

    const ownerPrefix = this.#userFsStoragePrefix(storageSession);
    const existingRecords = await this.#durableStore.list(ownerPrefix);
    if (existingRecords.length > 1024) throw new KernelError("EDQUOT");
    const movingKeys = new Set();
    const operations = [];
    for (const oldPath of [...moving.map(([path]) => path), ...movingMeta.map(([path]) => path)]) {
      const oldKey = await this.#userFileKey(storageSession.uid, storageSession.appId, oldPath);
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
    await this.#ensureUserDirectories(storageSession, destination, operations, pending);
    if (totalCount + pending.size > 1024) {
      throw new KernelError("EDQUOT", "Durable rename exceeds user filesystem node quota");
    }
    for (const [newPath, value] of replacements) {
      const record = await this.#makeUserFileRecord(storageSession.uid, storageSession.appId, newPath, value);
      operations.push({ type: "put", key: await this.#userFileKey(storageSession.uid, storageSession.appId, newPath), value: record });
    }
    for (const [newPath, node] of metaReplacements) {
      const record = await this.#makeUserFsNodeRecord(node.kind, storageSession.uid, storageSession.appId, newPath, node.target);
      operations.push({ type: "put", key: await this.#userFileKey(storageSession.uid, storageSession.appId, newPath), value: record });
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
    this.#auditEvent("fs.rename", callerSession, {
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
      const sourceOwner = this.#userFsOwnerSession(session, source);
      const destinationOwner = this.#userFsOwnerSession(session, destination);
      if (source.startsWith("/users/") || destination.startsWith("/users/")) {
        if (!sourceOwner || !destinationOwner || sourceOwner.appId !== destinationOwner.appId ||
            !this.#isUserDataPath(session, source) || !this.#isUserDataPath(session, destination)) {
          throw new KernelError("EXDEV", "Atomic rename cannot cross user filesystem ownership roots");
        }
        return this.#withUserFsPathLease(session, source, (lease, fsOwner) =>
          this.#renameUserFsUnderLease(session, fsOwner, source, destination, lease), "write");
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
    const userDataPath = this.#isUserDataPath(session, normalized);
    const inspect = async fsOwner => {
      const exists = this.#files.has(normalized) || this.#userFsMeta.has(normalized) ||
        normalized === this.#userDataRoot(fsOwner) ||
        [...this.#files.keys(), ...this.#userFsMeta.keys()].some(key => key.startsWith(normalized + "/"));
      if (!exists) throw new KernelError("ENOENT");
      const durablePath = userDataPath && this.#durableStore?.persistent === true;
      return {
        durable: durablePath,
        persistent: this.#durableStore?.persistent === true,
        adapter: this.#durableStore?.persistent === true ? "indexeddb" : "memory"
      };
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => inspect(fsOwner), "read")
      : inspect(session);
  }

  openFile(session, path, mode = "read") {
    const normalized = this.#authorizePath(session, path, mode === "write" ? "write" : "read");
    if (!["read", "write"].includes(mode)) throw new KernelError("EINVAL");
    const owner = this.#userFsOwnerSession(session, normalized);
    if (owner?.appId === USER_HOME_OWNER_ID) {
      const capability = mode === "read" ? "files.home.read" : "files.home.write";
      if (!this.hasGrant(session, capability, { path: "home", mode })) {
        throw new KernelError("EACCES", "Filesystem capability is not granted: " + capability);
      }
    } else if (owner && owner.appId !== session.appId) {
      const capability = mode === "read" ? "files.app.read" : "files.app.write";
      if (!this.hasGrant(session, capability, { targetAppId: owner.appId, mode })) {
        throw new KernelError("EACCES", "Filesystem capability is not granted: " + capability);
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
    // Route every FD read through the normal syscall so permission revocation,
    // owner revalidation and durable leases apply after open as well.
    return this.readFile(session, entry.path);
  }

  async writeFd(session, fd, value) {
    const entry = this.#fds.get(fd);
    if (!entry || entry.session !== session || entry.sessionEpoch !== session.sessionEpoch || entry.mode !== "write") {
      if (this.#sessions.has(session)) this.#auditEvent("fd.access_denied", session, { fd, operation: "write", code: "ESTALE" });
      throw new KernelError("ESTALE", "FD does not belong to this session");
    }
    // An open descriptor is not a permanent grant: the write syscall is
    // re-authorized so revocation takes effect before the next write.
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

  #refreshPendingPermissionRequests(now = this.#permissionClock()) {
    for (const [requestId, item] of this.#pending) {
      if (item.status === "pending" && Number.isFinite(item.expiresAt) && now >= item.expiresAt) {
        item.status = "expired";
        this.#auditEvent("permission.expire", item.session, {
          capability: item.capability, requestId
        });
      }
      if (item.status !== "pending" && Number.isFinite(item.requestedAt) &&
          now - item.requestedAt >= PERMISSION_REQUEST_RETENTION_MS) {
        this.#pending.delete(requestId);
      }
    }
    return now;
  }

  requestGrant(session, capability, scope = {}) {
    this.#assertSession(session);
    const now = this.#refreshPendingPermissionRequests();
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
    const dynamicProcessPermission = capability === "process.detached.multiple";
    if (app && (!Array.isArray(app.requested) ||
        (!app.requested.includes(capability) && !dynamicProcessPermission) ||
        !permissionAllowedForApp(app, capability))) {
      this.#auditEvent("permission.reject", session, {
        capability, reason: "capability_not_declared_by_installed_app"
      });
      throw new KernelError("EACCES", "Installed application did not declare this permission in its signed manifest");
    }
    if (scope?.all === true) {
      throw new KernelError("EACCES", "Wildcard permission scopes are reserved for explicitly confirmed elevated installation");
    }
    const normalizedScope = normalizeGrantScope(capability, scope);
    const principal = principalKey(session) + ":" + capability;
    const scopeKey = JSON.stringify(normalizedScope);
    const key = principal + ":" + scopeKey;
    if (this.#grants.has(key)) return { status: "granted", capability };
    const pending = [...this.#pending.values()].find(item => item.key === key && item.status === "pending");
    if (pending) return { status: "pending", requestId: pending.id, capability };
    const openRequests = [...this.#pending.values()].filter(item => item.status === "pending");
    const principalRequests = openRequests.filter(item =>
      item.session?.appId === session.appId && item.session?.uid === session.uid
    ).length;
    if (principalRequests >= MAX_PENDING_PERMISSION_REQUESTS_PER_APP ||
        openRequests.length >= MAX_PENDING_PERMISSION_REQUESTS_GLOBAL) {
      this.#auditEvent("permission.reject", session, {
        capability,
        reason: principalRequests >= MAX_PENDING_PERMISSION_REQUESTS_PER_APP
          ? "per_app_pending_limit" : "global_pending_limit"
      });
      throw new KernelError("EBUSY", "Permission request queue is full; resolve an existing request first");
    }
    const id = "perm-" + this.#randomId();
    this.#pending.set(id, {
      id, key, principal, session, capability, scope: normalizedScope,
      status: "pending", requestedAt: now, expiresAt: now + PERMISSION_REQUEST_TTL_MS
    });
    this.#auditEvent("permission.request", session, { capability, scope: normalizedScope });
    return { status: "pending", requestId: id, capability };
  }

  permissionRequestStatus(session, requestId) {
    this.#assertSession(session);
    this.#refreshPendingPermissionRequests();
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
    // Legacy files.user.* identifiers now describe the app-owned private tree.
    // The entitlement follows the installed app identity and never extends to
    // home/ or another application's storage.
    if (capability === "files.user.read" || capability === "files.user.write") {
      return this.#installedApps.has(session.appId);
    }
    const principal = principalKey(session) + ":" + capability;
    for (const [key, grant] of this.#grants) {
      if (!key.startsWith(principal + ":")) continue;
      if (grant.scope?.all === true && capability !== "application.screen.embed") return true;
      if (capability === "application.screen.embed") {
        if (grant.scope.targetAppId !== requestedScope?.targetAppId ||
            grant.scope.activityId !== requestedScope?.activityId) continue;
        return true;
      }
      if (!requestedScope || !Object.keys(requestedScope).length) return true;
      if (capability === "network.egress") {
        if (grant.scope.origin !== requestedScope.origin) continue;
        let requestedMethods = null;
        if (requestedScope.methods !== undefined) {
          if (!Array.isArray(requestedScope.methods) || !requestedScope.methods.length) continue;
          requestedMethods = requestedScope.methods.map(method => String(method).toUpperCase());
        } else if (requestedScope.method !== undefined) {
          requestedMethods = [String(requestedScope.method).toUpperCase()];
        }
        if (requestedMethods && !requestedMethods.every(method =>
          (grant.scope.methods || []).includes(method))) continue;
        return true;
      }
      if (requestedScope.path !== undefined && grant.scope.path !== requestedScope.path) continue;
      if (requestedScope.targetAppId !== undefined && grant.scope.targetAppId !== requestedScope.targetAppId) continue;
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

  async revokeGrant(session, capability) {
    this.#assertSession(session);
    await this.#grantRecoveryPromise;
    this.#assertAuditJournalHealthy();
    return this.#withDurableLease("apps/locks/" + session.appId, async lease => {
      const durableMeta = this.#durableStore
        ? await this.#durableStore.get("apps/" + session.appId + "/meta")
        : null;
      const hasManagedApp = this.#installedApps.has(session.appId) || durableMeta !== null;
      if (hasManagedApp && !await this.#refreshInstalledApp(session.appId)) {
        throw new KernelError("ENOENT", "Application is not installed");
      }
      this.#assertAuditJournalHealthy();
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
    }, 5000);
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
    this.#refreshPendingPermissionRequests();
    const initial = this.#pending.get(requestId);
    if (!initial) throw new KernelError("ESTALE", "Permission request expired");
    const appId = initial.session?.appId;
    if (!SAFE_ID.test(appId || "")) throw new KernelError("ESTALE", "Permission request has no valid app session");

    // Grant recovery is global boot work; finish it before acquiring the app lock.
    // The actual decision is serialized only with operations on this same package.
    await this.#grantRecoveryPromise;
    this.#assertAuditJournalHealthy();
    return this.#withDurableLease("apps/locks/" + appId, async lease => {
      this.#refreshPendingPermissionRequests();
      const item = this.#pending.get(requestId);
      if (!item || item.status !== "pending") throw new KernelError("ESTALE", "Permission request expired");
      const durableMeta = this.#durableStore
        ? await this.#durableStore.get("apps/" + appId + "/meta")
        : null;
      const hasManagedApp = this.#installedApps.has(appId) || durableMeta !== null;
      const app = hasManagedApp ? await this.#refreshInstalledAppForPermissionDecision(appId) : null;
      if (hasManagedApp && !app) {
        throw new KernelError("ENOENT", "Application was uninstalled before permission decision");
      }
      const dynamicProcessPermission = item.capability === "process.detached.multiple";
      if (approved && app && ((!app.requested.includes(item.capability) && !dynamicProcessPermission) ||
          !permissionAllowedForSession(item.session, app, item.capability) &&
            !APP_PERMISSION_IDS.includes(item.capability))) {
        item.status = "denied";
        this.#auditEvent("permission.reject", item.session, {
          capability: item.capability, reason: "capability_removed_by_update"
        });
        throw new KernelError("EACCES", "Updated application no longer requests this permission");
      }
      this.#assertAuditJournalHealthy();
      const normalizedScope = approved && scopeOverride !== undefined
        ? normalizeGrantScope(item.capability, scopeOverride) : item.scope;
      const nextKey = item.principal + ":" + JSON.stringify(normalizedScope);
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
    }, 5000);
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

  async #reserveProcessMemory(session, sizeBytes, label) {
    const requiredGrowth = this.#processManager.requiredMemoryGrowth(session.processId, sizeBytes);
    if (!requiredGrowth) {
      const result = this.#processManager.reserveMemory(session.processId, sizeBytes, { label });
      this.#auditEvent("process.memory.reserve", session, {
        bytes: sizeBytes, allocationId: result.allocationId, label
      });
      return result;
    }

    const now = this.#permissionClock();
    const requestId = "memgrow-" + this.#randomId();
    const item = {
      id: requestId,
      key: principalKey(session) + ":process.memory.grow:" + session.processId,
      principal: principalKey(session),
      session,
      appId: session.appId,
      uid: session.uid,
      capability: "process.memory.grow",
      scope: { bytes: requiredGrowth, allocationBytes: sizeBytes, processId: session.processId },
      kind: "memory-growth",
      status: "pending",
      decision: null,
      requestedAt: now,
      expiresAt: now + PERMISSION_REQUEST_TTL_MS
    };
    this.#pending.set(requestId, item);
    this.#auditEvent("process.memory.growth.request", session, {
      requestId, bytes: requiredGrowth, allocationBytes: sizeBytes
    });

    const deadline = Date.now() + PERMISSION_REQUEST_TTL_MS;
    while (item.status === "pending" && Date.now() < deadline) {
      this.#refreshPendingPermissionRequests();
      if (item.status !== "pending") break;
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    if (item.status === "pending") {
      item.status = "expired";
      this.#auditEvent("process.memory.growth.expire", session, { requestId });
    }
    if (item.status !== "granted") {
      throw new KernelError(
        item.status === "expired" ? "ETIMEDOUT" : "EACCES",
        item.status === "expired"
          ? "Memory growth request expired"
          : "Memory growth request was denied"
      );
    }

    const result = this.#processManager.reserveMemory(session.processId, sizeBytes, {
      label,
      temporaryGrowthBytes: item.decision === "once" ? item.scope.bytes : 0
    });
    this.#auditEvent("process.memory.reserve", session, {
      bytes: sizeBytes,
      allocationId: result.allocationId,
      label,
      memoryGrowth: item.decision,
      temporaryGrowthBytes: result.temporaryGrowthBytes || 0
    });
    return result;
  }

  async #decideMemoryGrowth(requestId, choice) {
    if (typeof requestId !== "string" ||
        !["once", "always", "deny"].includes(choice)) {
      throw new KernelError("EINVAL", "Invalid memory growth decision");
    }
    this.#refreshPendingPermissionRequests();
    const item = this.#pending.get(requestId);
    if (!item || item.kind !== "memory-growth" || item.capability !== "process.memory.grow") {
      throw new KernelError("ENOENT", "Memory growth request does not exist");
    }
    if (item.status !== "pending") {
      throw new KernelError("ESTALE", "Memory growth request is no longer pending");
    }
    this.#assertSession(item.session);
    if (choice === "deny") {
      item.status = "denied";
      item.decision = "deny";
      this.#auditEvent("process.memory.growth.deny", item.session, {
        requestId, bytes: item.scope.bytes
      });
      return { status: "denied", requestId };
    }

    const requiredNow = this.#processManager.requiredMemoryGrowth(
      item.session.processId, item.scope.allocationBytes
    );
    if (requiredNow > item.scope.bytes) {
      item.status = "denied";
      item.decision = "deny";
      throw new KernelError("EAGAIN", "Process usage changed; request memory growth again");
    }

    if (choice === "always") {
      const current = this.#processManager.status(item.session.processId);
      const memoryLimitBytes = current.resources.memoryBytes + item.scope.bytes;
      const scope = normalizeGrantScope("process.memory.grow", { memoryLimitBytes });
      const grantKey = item.uid + ":" + item.appId + ":process.memory.grow:" + JSON.stringify(scope);
      await this.#withDurableLease("apps/locks/" + item.appId, async lease => {
        this.#assertSession(item.session);
        if (this.#installedApps.has(item.appId)) {
          await this.#persistGrant(
            item.uid, item.appId, "process.memory.grow", scope, Date.now(), lease
          );
        }
        this.#grants.set(grantKey, {
          uid: item.uid,
          appId: item.appId,
          capability: "process.memory.grow",
          scope,
          session: null,
          grantedAt: Date.now(),
          managed: true
        });
      });
      this.#processManager.increaseMemoryLimit(item.session.processId, item.scope.bytes);
      item.decision = "always";
    } else {
      item.decision = "once";
    }
    item.status = "granted";
    this.#auditEvent("process.memory.growth.grant", item.session, {
      requestId, choice, bytes: item.scope.bytes
    });
    return { status: "granted", requestId, choice };
  }

  #startProcessDescriptor(descriptor) {
    if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor) ||
        typeof descriptor.appId !== "string" || !SAFE_ID.test(descriptor.appId) ||
        typeof descriptor.uid !== "string" || !descriptor.uid ||
        descriptor.appId === "kernel") {
      throw new KernelError("EINVAL", "Invalid Kernel process start descriptor");
    }
    const parentSession = descriptor.parentSession || null;
    if (parentSession) {
      this.#assertSession(parentSession);
      if (descriptor.appId !== parentSession.appId || descriptor.uid !== parentSession.uid ||
          (descriptor.sandboxMode && descriptor.sandboxMode !== parentSession.sandboxMode)) {
        throw new KernelError("EACCES", "A child process must inherit its parent's app identity and isolation mode");
      }
    }
    const processName = typeof descriptor.processName === "string" && descriptor.processName.trim()
      ? descriptor.processName.trim().slice(0, 96) : descriptor.appId;
    const processKind = typeof descriptor.processKind === "string"
      ? descriptor.processKind.slice(0, 32) : parentSession ? "worker" : "application-root";
    const processRole = typeof descriptor.processRole === "string"
      ? descriptor.processRole.slice(0, 32) : parentSession ? "application-worker" : "app-container";
    return this.createSession({
      ...descriptor,
      parentSession,
      processName,
      processKind,
      processRole
    });
  }

  _startProcess(authority, descriptor) {
    if (authority !== SYSTEM_AUTHORITY) {
      throw new KernelError("EACCES", "Trusted Kernel process launcher only");
    }
    return this.#startProcessDescriptor(descriptor);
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
      case "processStart": {
        const [descriptor] = args;
        return this.#startProcessDescriptor(descriptor);
      }
      case "processAttachRuntime": {
        const [session, executor] = args;
        return this.#attachProcessRuntime(session, executor);
      }
      case "processRegisterSignalHandler": {
        const [session, signal, handler] = args;
        return this.#registerProcessSignalHandler(session, signal, handler);
      }
      case "processSpawn": {
        const [session, descriptor] = args;
        this.#assertSession(session);
        return this.#spawnProcess(session, descriptor);
      }
      case "processStartIndependent": {
        const [session, descriptor] = args;
        this.#assertSession(session);
        return this.#spawnIndependentProcess(session, descriptor);
      }
      case "processSignal": {
        const [session, processId, signal] = args;
        this.#assertSession(session);
        return this.#sendProcessSignal(session, processId, signal);
      }
      case "processSend": {
        const [session, processId, value] = args;
        this.#assertSession(session);
        return this.#sendProcessMessage(session, processId, value);
      }
      case "processExit": {
        const [session, exitCode] = args;
        this.#assertSession(session);
        return this.#finishProcess(session, "process_exit", {
          exitCode: Number.isInteger(exitCode) ? exitCode : 0
        });
      }
      case "processTerminate": {
        const [session, reason] = args;
        this.#assertSession(session);
        return this.#finishProcess(session, String(reason || "session_closed").slice(0, 64));
      }
      case "processHeapAllocate": {
        const [session, size, options] = args;
        this.#assertSession(session);
        return this.#processManager.heapAllocate(session.processId, size, options || {});
      }
      case "processHeapWrite": {
        const [session, heapId, offset, bytes] = args;
        this.#assertSession(session);
        return this.#processManager.heapWrite(session.processId, heapId, offset, bytes);
      }
      case "processHeapRead": {
        const [session, heapId, offset, size] = args;
        this.#assertSession(session);
        return this.#processManager.heapRead(session.processId, heapId, offset, size ?? null);
      }
      case "processHeapStoreObject": {
        const [session, value, options] = args;
        this.#assertSession(session);
        return this.#processManager.heapStoreObject(session.processId, value, options || {});
      }
      case "processHeapLoadObject": {
        const [session, heapId] = args;
        this.#assertSession(session);
        return this.#processManager.heapLoadObject(session.processId, heapId);
      }
      case "processHeapRelease": {
        const [session, heapId] = args;
        this.#assertSession(session);
        return this.#processManager.heapRelease(session.processId, heapId);
      }
      case "processAccountExecution": {
        const [session, durationMs] = args;
        this.#assertSession(session);
        try {
          return this.#processManager.accountExecution(session.processId, durationMs);
        } catch (error) {
          if (error?.code === "ECPU") {
            try {
              await this.#finishProcess(session, "cpu_budget_exceeded", { exitCode: 152 });
            } catch {}
          }
          throw error;
        }
      }      case "processStatus": {
        const [session] = args;
        this.#assertSession(session);
        return this.#processManager.status(session.processId);
      }
      case "processList": {
        const [session, page = {}] = args;
        this.#assertSession(session);
        if (session.appId !== "com.system.process-monitor" || session.uid !== "system" ||
            this.#installedApps.get(session.appId)?.baseImage !== true ||
            !this.hasGrant(session, "system.processes")) {
          throw new KernelError("EACCES", "System process inventory is restricted to the trusted Resource Monitor component");
        }
        const total = this.#processManager.activeCount;
        const offset = Number.isSafeInteger(page?.offset) ? page.offset : 0;
        const limit = Number.isSafeInteger(page?.limit) ? page.limit : 32;
        if (offset < 0 || offset > 4096 || limit < 1 || limit > 32) {
          throw new KernelError("EINVAL", "Process inventory page must use offset 0..4096 and limit 1..32");
        }
        const records = this.#processManager.list({ limit, offset });
        const nextOffset = offset + records.length < total ? offset + records.length : null;
        return {
          total,
          offset,
          nextOffset,
          truncated: nextOffset !== null,
          processes: records.map(record => ({
            processId: record.processId,
            appId: record.appId,
            uid: record.uid,
            parentProcessId: record.parentProcessId,
            childProcessCount: record.childProcessCount,
            depth: record.depth,
            role: record.role,
            name: record.name,
            kind: record.kind,
            execution: record.execution,
            state: record.state,
            ageMs: record.ageMs,
            lastActivityAt: record.lastActivityAt,
            failureCount: record.failureCount,
            lastError: record.lastError ? {
              code: record.lastError.code,
              message: record.lastError.message.slice(0, 180),
              at: record.lastError.at
            } : null,
            heap: {
              usedBytes: record.heap.usedBytes,
              treeUsedBytes: record.heap.treeUsedBytes,
              peakBytes: record.heap.peakBytes,
              allocationCount: record.heap.allocationCount,
              limitBytes: record.heap.limitBytes
            },
            memory: {
              usedBytes: record.memory.usedBytes,
              treeUsedBytes: record.memory.treeUsedBytes,
              limitBytes: record.memory.limitBytes
            },
            renderMemory: {
              usedBytes: record.renderMemory.usedBytes,
              treeUsedBytes: record.renderMemory.treeUsedBytes,
              limitBytes: record.renderMemory.limitBytes
            },
            cpu: {
              windowUsedMs: record.cpu.windowUsedMs,
              inFlightMs: record.cpu.inFlightMs,
              workElapsedMs: record.cpu.workElapsedMs,
              budgetUsedMs: record.cpu.budgetUsedMs,
              activeCalls: record.cpu.activeCalls,
              treeActiveCalls: record.cpu.treeActiveCalls,
              windowLimitMs: record.cpu.windowLimitMs,
              usagePercent: record.cpu.usagePercent,
              budgetPercent: record.cpu.budgetPercent,
              treeWindowUsedMs: record.cpu.treeWindowUsedMs,
              treeBudgetUsedMs: record.cpu.treeBudgetUsedMs,
              treeUsagePercent: record.cpu.treeUsagePercent,
              treeBudgetPercent: record.cpu.treeBudgetPercent,
              totalAccountedMs: record.cpu.totalAccountedMs
            }
          }))
        };
      }
      case "processRecordFault": {
        const [session, error] = args;
        this.#assertSession(session);
        return this.#processManager.recordFault(session.processId, error);
      }
      case "processReserveMemory": {
        const [session, sizeBytes, label] = args;
        this.#assertSession(session);
        return this.#reserveProcessMemory(session, sizeBytes, label);
      }
      case "decideMemoryGrowth": {
        const [requestId, choice] = args;
        return this.#decideMemoryGrowth(requestId, choice);
      }
      case "processReleaseMemory": {
        const [session, allocationId] = args;
        this.#assertSession(session);
        const result = this.#processManager.releaseMemory(session.processId, allocationId);
        this.#auditEvent("process.memory.release", session, {
          bytes: result.releasedBytes, allocationId
        });
        return result;
      }
      case "processStoreRenderObject": {
        const [session, value] = args;
        this.#assertSession(session);
        const result = this.#processManager.storeRenderObject(session.processId, value);
        this.#auditEvent("process.render.store", session, {
          bytes: result.bytes, objectId: result.objectId
        });
        return result;
      }
      case "processReadRenderObject": {
        const [session, objectId] = args;
        this.#assertSession(session);
        return this.#processManager.readRenderObject(session.processId, objectId);
      }
      case "processReleaseRenderObject": {
        const [session, objectId] = args;
        this.#assertSession(session);
        const result = this.#processManager.releaseRenderObject(session.processId, objectId);
        this.#auditEvent("process.render.release", session, {
          bytes: result.releasedBytes, objectId
        });
        return result;
      }
      case "processWorkBegin": {
        const [session] = args;
        this.#assertSession(session);
        return this.#processManager.beginCpu(session.processId);
      }
      case "processWorkFinish": {
        const [session, ticket] = args;
        this.#assertSession(session);
        if (ticket?.processId !== session.processId) {
          throw new KernelError("EACCES", "CPU accounting ticket belongs to another process");
        }
        return this.#processManager.finishCpu(ticket);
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
    const trustedCoreRole = ["service", "service-ui", "permissions-manager"].includes(app?.trustedRole);
    // Legacy test fixtures remain narrowly bootstrapped. Real system apps are
    // authorized only by the explicit capability list inside their signed BAP.
    const trustedUiDefault = app?.trustedRole === "ui" &&
      (DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) ||
        ["system.window-manager", "system.ui-design"].includes(capability));
    const trustedSettingsDefaults = app?.id === "com.system.settings" &&
      capability === "system.default-apps";
    const trustedInstallerBootstrap = app?.id === "com.system.installer" &&
      capability === "system.app-manager";
    const trustedSignedSystemPackage = app?.systemPackage === true &&
      app?.system?.bootstrapCapabilities?.includes(capability) === true;
    if (session.uid !== "system" || !app || app.baseImage !== true ||
        !(trustedSignedSystemPackage || trustedCoreRole || trustedUiDefault || trustedSettingsDefaults || trustedInstallerBootstrap) ||
        !app.requested.includes(capability) ||
        !Array.isArray(app.bootstrapCapabilities) || !app.bootstrapCapabilities.includes(capability)) {
      this.#auditEvent("permission.bootstrap_reject", session, { capability, reason: "not_declared_critical" });
      throw new KernelError("EACCES", "Capability is not declared as a critical bootstrap permission for this trusted base-image component");
    }
    const grantSource = app.systemPackage === true ? "trusted-signed-system-bap" : "trusted-base-image";
    this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
      scope: {}, capability, session, appId: session.appId, uid: session.uid,
      grantedAt: Date.now(), source: grantSource
    });
    this.#auditEvent("permission.bootstrap_grant", session, {
      capability, source: grantSource, role: app.trustedRole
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
    if (manifestValidation.system &&
        (signatureEnvelope.key_id !== "baklava-dev-local" ||
         signatureEnvelope.publisher !== "com.baklava.dev")) {
      throw new KernelError("EACCES", "System package metadata requires the pinned Baklava system publisher");
    }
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


  async _installBap(authority, blob, suppliedSignature, installOptions = {}) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!installOptions || typeof installOptions !== "object" || Array.isArray(installOptions)) {
      throw new KernelError("EINVAL", "Installation options must be an object");
    }
    const installMode = installOptions.mode || "quarantine";
    const installTarget = installOptions.target || "apps";
    const modes = ["quarantine", "isolation", "elevated", "root", "system"];
    const targets = ["session", "apps", "priv-app"];
    if (!modes.includes(installMode)) throw new KernelError("EINVAL", "Unknown installation security mode");
    if (!targets.includes(installTarget)) throw new KernelError("EINVAL", "Unknown installation destination");
    const namespace = installTarget === "priv-app" ? "priv-app" : "apps";
    const elevatedMode = ["elevated", "root", "system"].includes(installMode);
    if (elevatedMode && installOptions.privilegeConfirmed !== true) {
      throw new KernelError("EACCES", "Elevated installation requires explicit warning confirmation");
    }
    if (["root", "system"].includes(installMode) && namespace !== "priv-app") {
      throw new KernelError("EACCES", "Root and system installations require the /priv-app destination");
    }

    const prepared = await this.#prepareBap(blob, suppliedSignature);
    const {
      entries, totalUncompressedBytes, fileCount,
      manifestBytes, signatureBytes, signatureText, manifest,
      validation: manifestValidation, signatureEnvelope
    } = prepared;
    const systemPackage = manifestValidation.system !== null;
    if (systemPackage !== (installOptions.systemPackage === true)) {
      throw new KernelError("EACCES", "Signed system packages require the dedicated Kernel system-package installer");
    }
    if (systemPackage && (installTarget !== "priv-app" ||
        !["isolation", "quarantine"].includes(installMode) ||
        signatureEnvelope?.key_id !== "baklava-dev-local" ||
        signatureEnvelope?.publisher !== "com.baklava.dev")) {
      throw new KernelError("EACCES", "System packages must be pinned-publisher BAPs installed isolated into /priv-app");
    }
    if (systemPackage) {
      for (const capability of manifestValidation.system.bootstrapCapabilities) {
        const permission = findAppPermission(capability);
        if (permission?.dangerous === true ||
            !(APP_PERMISSION_IDS.includes(capability) || PRIV_APP_PERMISSION_IDS.includes(capability) ||
              capability === "ui.design")) {
          throw new KernelError("EACCES", "System bootstrap capability is not eligible: " + capability);
        }
      }
    }
    const applicationEntry = manifestValidation.entry;
    const packageLocales = manifestValidation.locales;

    const requested = new Set(manifestValidation.requested);
    if (installMode === "root" || installMode === "system") requested.add("system-api.root.console");
    if (installMode === "system") requested.add("system-api.execution.unsandboxed");
    const requestedCapabilities = [...requested];
    const policyPrincipal = { namespace };
    for (const capability of requestedCapabilities) {
      if (!permissionAllowedForApp(policyPrincipal, capability)) {
        throw new KernelError("EACCES", "The selected destination cannot receive requested permission: " + capability);
      }
    }

    let autoGrantedCapabilities = [];
    if (installMode !== "isolation") {
      autoGrantedCapabilities = elevatedMode
        ? requestedCapabilities.filter(capability => capability !== "application.screen.embed")
        : requestedCapabilities.filter(capability => DEFAULT_INSTALL_PERMISSION_IDS.includes(capability));
    }
    if (installMode === "root" || installMode === "system") {
      autoGrantedCapabilities.push("system-api.root.console");
    }
    if (installMode === "system") autoGrantedCapabilities.push("system-api.execution.unsandboxed");
    autoGrantedCapabilities = [...new Set(autoGrantedCapabilities)];

    let quarantineProfile = null;
    if (installMode === "quarantine") {
      const descriptors = this.#router?.list?.() || [];
      quarantineProfile = {
        schema: "quarantine-profile-v1",
        filesystem: "emulated-app-private",
        moduleSnapshotKind: "router-descriptor-copy",
        systemModuleCopies: descriptors.map(item => structuredClone(
          typeof item === "string" ? { id: item } : item
        )),
        routerGeneration: this.#router?.status?.().generation ?? 0,
        executionBoundary: "sandboxed"
      };
    }

    return this.#withDurableLease("apps/locks/" + manifest.id, async lease => this.#withGate(async () => {
      if (await this.#refreshInstalledApp(manifest.id)) {
        throw new KernelError("EEXIST", "Application already installed");
      }
      const record = Object.freeze({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        requested: [...requestedCapabilities],
        provides: structuredClone(manifestValidation.provides),
        locales: packageLocales ? structuredClone(packageLocales) : null,
        activities: structuredClone(manifestValidation.activities),
        defaultRoles: [...(manifestValidation.defaultRoles || [])],
        entry: applicationEntry,
        icon: manifestValidation.icon,
        desktop: manifestValidation.desktop,
        fileCount,
        totalUncompressedBytes,
        state: "installed",
        namespace,
        installMode,
        installTarget,
        ...(systemPackage ? {
          baseImage: true,
          systemPackage: true,
          trustedRole: manifestValidation.system.role,
          bootstrapCapabilities: [...manifestValidation.system.bootstrapCapabilities],
          system: structuredClone(manifestValidation.system)
        } : {}),
        autoGrantedCapabilities: [...autoGrantedCapabilities],
        quarantineProfile: quarantineProfile ? structuredClone(quarantineProfile) : null
      });

      if (this.#durableStore && installTarget !== "session") {
        const durablePrefix = "apps/" + manifest.id + "/";
        const entryPaths = [...entries.keys()].filter(path => path !== "signature.sig");
        const operations = entryPaths.map(path => ({
          type: "put", key: durablePrefix + "files/" + path, value: entries.get(path).slice()
        }));
        const meta = {
          schema: "bap-installed-v1",
          namespace,
          installMode,
          installTarget,
          requestedCapabilities: [...requestedCapabilities],
          autoGrantedCapabilities: [...autoGrantedCapabilities],
          quarantineProfile: quarantineProfile ? structuredClone(quarantineProfile) : null,
          signature: signatureText,
          signatureBytesLength: signatureBytes.byteLength,
          entryPaths
        };
        meta.seal = await this.#appRegistrySeal(manifest.id, meta);
        operations.push({ type: "put", key: durablePrefix + "meta", value: meta });
        if (this.#preinstalledAppIds.has(manifest.id)) {
          operations.push({ type: "delete", key: "apps/preinstall-suppressed/" + manifest.id });
        }
        for (const capability of autoGrantedCapabilities) {
          const descriptor = findAppPermission(capability);
          const scope = descriptor?.scoped ? { all: true } : {};
          const grant = {
            schema: "permission-grant-v1",
            uid: "local",
            appId: manifest.id,
            capability,
            scope,
            grantedAt: Date.now()
          };
          grant.seal = await this.#grantSeal(grant);
          operations.push({
            type: "put",
            key: this.#grantStorageKey("local", manifest.id, capability),
            value: grant
          });
        }
        await lease.renew();
        await lease.commit(operations);
        this.#appRegistrySeals.set(manifest.id, meta.seal);
      }

      const stagingPrefix = "/" + namespace + "/" + manifest.id + "/staging/";
      const staging = new Map([[stagingPrefix + "manifest.json", manifestBytes.slice()]]);
      for (const [path, content] of entries) {
        if (path === "manifest.json" || path === "signature.sig") continue;
        staging.set(stagingPrefix + path, content.slice());
      }
      for (const [path, content] of staging) this.#files.set(path, content);
      for (const [path, content] of staging) {
        this.#files.set("/" + namespace + "/" + manifest.id + "/" + path.slice(stagingPrefix.length), content);
        this.#files.delete(path);
      }
      this.#preinstallSuppressed.delete(manifest.id);
      this.#installedApps.set(manifest.id, record);

      for (const capability of autoGrantedCapabilities) {
        const descriptor = findAppPermission(capability);
        const scope = descriptor?.scoped ? { all: true } : {};
        const key = "local:" + manifest.id + ":" + capability + ":" + JSON.stringify(scope);
        this.#grants.set(key, {
          appId: manifest.id,
          uid: "local",
          capability,
          scope,
          session: null,
          grantedAt: Date.now(),
          managed: true,
          source: "install-mode:" + installMode
        });
      }
      this.#auditEvent("app.install.commit", null, {
        appId: manifest.id,
        version: manifest.version,
        fileCount,
        totalUncompressedBytes,
        installMode,
        installTarget,
        autoGrantedCapabilities
      });
      return { ...record };
    }));
  }  async _updateBap(authority, appId, blob, suppliedSignature) {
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
        for (const capability of validation.requested) {
          if (!permissionAllowedForApp(current, capability)) {
            throw new KernelError("EACCES", "Update cannot add a permission that is unavailable in the installed namespace: " + capability);
          }
        }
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
          row.value?.appId === appId && !validation.requested.includes(row.value.capability) &&
          row.value.capability !== "process.detached.multiple"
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
            const nextRequested = [...validation.requested];
            const nextAutoGranted = (current.autoGrantedCapabilities || [])
              .filter(capability => nextRequested.includes(capability));
            const nextMeta = {
              schema: "bap-installed-v1",
              namespace: current.namespace,
              installMode: current.installMode || "isolation",
              installTarget: current.installTarget || current.namespace,
              requestedCapabilities: nextRequested,
              autoGrantedCapabilities: nextAutoGranted,
              quarantineProfile: current.quarantineProfile || null,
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
              activities: structuredClone(validation.activities),
              defaultRoles: [...(validation.defaultRoles || [])],
              dataMigration: migration ? structuredClone(migration) : null,
              entry: validation.entry,
              icon: validation.icon,
              desktop: validation.desktop,
              fileCount,
              totalUncompressedBytes,
              state: "installed",
              namespace: current.namespace,
              installMode: current.installMode || "isolation",
              installTarget: current.installTarget || current.namespace,
              autoGrantedCapabilities: nextAutoGranted,
              quarantineProfile: current.quarantineProfile ? structuredClone(current.quarantineProfile) : null,
              ...(current.baseImage === true ? {
                baseImage: true,
                ...(current.systemPackage === true ? {
                  systemPackage: true,
                  trustedRole: current.trustedRole,
                  bootstrapCapabilities: [...(current.bootstrapCapabilities || [])],
                  system: structuredClone(current.system)
                } : {})
              } : {})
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
              if (active.appId === appId && !validation.requested.includes(active.capability) &&
                  active.capability !== "process.detached.multiple") {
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
        if (this.#preinstalledAppIds.has(appId) || record.systemPackage === true) {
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
      if (this.#preinstalledAppIds.has(appId) || record.systemPackage === true) {
        this.#preinstallSuppressed.add(appId);
      }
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
    await this.ready;
    if (!SAFE_ID.test(appId) || !["apps", "priv-app"].includes(target)) {
      throw new KernelError("EINVAL", "Invalid application move target");
    }
    if (target === "priv-app" && confirmed !== true) {
      throw new KernelError("EACCES", "Moving an application into priv-app requires explicit confirmation");
    }
    return this.#withDurableLease("apps/locks/" + appId, async lease => {
      const current = await this.#refreshInstalledApp(appId);
      if (!current) throw new KernelError("ENOENT", "Application is not installed");
      const source = current.namespace === "priv-app" ? "priv-app" : "apps";
      if (source === target) return { ...current };
      const fromPrefix = `/${source}/${appId}/`;
      const toPrefix = `/${target}/${appId}/`;
      const moving = [...this.#files.entries()].filter(([path]) => path.startsWith(fromPrefix));
      if (!moving.length && current.baseImage !== true) {
        throw new KernelError("EIO", "Installed package files are missing");
      }
      if ([...this.#files.keys()].some(path => path.startsWith(toPrefix))) {
        throw new KernelError("EEXIST", "Move destination already exists");
      }

      const downgraded = current.baseImage !== true && target === "apps" &&
        ["elevated", "root", "system"].includes(current.installMode);
      const nextMode = downgraded ? "isolation" : (current.installMode || "isolation");
      const nextRequested = (current.requested || []).filter(capability => {
        if (nextMode === "isolation" && ["system-api.root.console", "system-api.execution.unsandboxed"].includes(capability)) return false;
        return permissionAllowedForApp({ ...current, namespace: target }, capability);
      });
      const nextAutoGranted = downgraded
        ? []
        : (current.autoGrantedCapabilities || []).filter(capability => nextRequested.includes(capability));
      const nextTarget = current.installTarget === "session" ? "session" : target;
      const updated = Object.freeze({
        ...current,
        namespace: target,
        installTarget: nextTarget,
        installMode: nextMode,
        requested: nextRequested,
        autoGrantedCapabilities: nextAutoGranted,
        ...(nextMode === "isolation" && nextMode !== current.installMode ? { quarantineProfile: null } : {})
      });

      const operations = [];
      let nextMeta = null;
      if (current.baseImage === true && this.#durableStore) {
        const namespaceRecord = {
          schema: "base-image-namespace-v1",
          appId,
          namespace: target
        };
        namespaceRecord.seal = await this.#baseImageNamespaceSeal(appId, target);
        operations.push({ type: "put", key: this.#baseImageNamespaceKey(appId), value: namespaceRecord });
      }
      if (this.#durableStore && current.installTarget !== "session" &&
          (current.baseImage !== true || current.systemPackage === true)) {
        const metaKey = "apps/" + appId + "/meta";
        const meta = await this.#durableStore.get(metaKey);
        if (!meta || meta.schema !== "bap-installed-v1" ||
            await this.#verifyAppRegistrySeal(appId, meta) !== true) {
          if (current.baseImage !== true) {
            throw new KernelError("E_INTEGRITY", "Persistent app registry record is missing or has an invalid seal");
          }
        } else {
          nextMeta = {
            ...meta,
            namespace: target,
            installMode: nextMode,
            installTarget: nextTarget,
            requestedCapabilities: nextRequested,
            autoGrantedCapabilities: nextAutoGranted,
            quarantineProfile: updated.quarantineProfile || null
          };
          nextMeta.seal = await this.#appRegistrySeal(appId, nextMeta);
          operations.push({ type: "put", key: metaKey, value: nextMeta });
        }
      }

      const revokedGrantRows = this.#durableStore && (
        nextRequested.length !== (current.requested || []).length ||
        nextAutoGranted.length !== (current.autoGrantedCapabilities || []).length ||
        downgraded
      ) ? (await this.#durableStore.list("security/grants/")).filter(row =>
        row.value?.appId === appId &&
        (!nextRequested.includes(row.value.capability) || downgraded)
      ) : [];
      for (const row of revokedGrantRows) operations.push({ type: "delete", key: row.key });

      if (operations.length) {
        await lease.renew();
        await lease.commit(operations);
      }
      if (nextMeta) this.#appRegistrySeals.set(appId, nextMeta.seal);
      for (const [path, value] of moving) this.#files.set(toPrefix + path.slice(fromPrefix.length), value.slice());
      for (const [path] of moving) this.#files.delete(path);

      const revokedCapabilities = new Set(revokedGrantRows.map(row => row.value?.capability));
      if (downgraded) {
        for (const grant of this.#grants.values()) {
          if (grant.appId === appId) revokedCapabilities.add(grant.capability);
        }
      }
      for (const [key, grant] of [...this.#grants.entries()]) {
        if (grant.appId === appId && revokedCapabilities.has(grant.capability)) this.#grants.delete(key);
      }
      if (current.baseImage !== true) this.#invalidateAppSessions(appId);
      this.#installedApps.set(appId, updated);
      this.#auditPrincipalEvent("app.namespace.move", appId,
        current.baseImage === true ? "system" : "local", {
          from: source,
          to: target,
          previousInstallMode: current.installMode || "isolation",
          installMode: nextMode,
          explicitConfirmation: confirmed === true
        });
      return { ...updated };
    });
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
      uid: record.baseImage === true ? "system" : "local",
      namespace: record.namespace || "apps",
      installMode: record.installMode || "quarantine",
      installTarget: record.installTarget || record.namespace || "apps",
      baseImage: record.baseImage === true,
      systemPackage: record.systemPackage === true,
      requested: [...record.requested]
    })).sort((a, b) => a.name.localeCompare(b.name));
    const grants = [...this.#grants.entries()].map(([key, grant]) => ({
      appId: grant.appId ?? grant.session?.appId ?? key.split(":")[1],
      uid: grant.uid ?? grant.session?.uid ?? key.split(":")[0],
      capability: grant.capability,
      scope: structuredClone(grant.scope || {}),
      grantedAt: grant.grantedAt ?? null
    })).filter(grant => grant.uid === uid);
    const activity = this.#audit
      .filter(item => item.uid === uid || item.uid === "system")
      .slice(-32)
      .map(item => ({
        type: item.type,
        appId: item.appId,
        timestamp: item.timestamp,
        detail: {
          ...(typeof item.detail?.capability === "string" ? { capability: item.detail.capability } : {}),
          ...(typeof item.detail?.operation === "string" ? { operation: item.detail.operation } : {})
        }
      }))
      .reverse();
    return { apps, grants, activity };
  }

  async _setAppSecurityMode(authority, appId, installMode, privilegeConfirmed = false) {
    if (authority !== SYSTEM_AUTHORITY) {
      throw new KernelError("EACCES", "Kernel permissions manager authority required");
    }
    await this.#grantRecoveryPromise;
    if (!SAFE_ID.test(appId) ||
        !["quarantine", "isolation", "elevated", "root", "system"].includes(installMode) ||
        typeof privilegeConfirmed !== "boolean") {
      throw new KernelError("EINVAL", "Invalid application security profile update");
    }

    return this.#withDurableLease("apps/locks/" + appId, async lease => {
      const current = await this.#refreshInstalledApp(appId);
      if (!current) throw new KernelError("ENOENT", "Application is not installed");
      if (current.baseImage === true || current.systemPackage === true) {
        throw new KernelError("EPERM", "Security profiles of immutable system packages cannot be changed here");
      }
      if (current.installMode === installMode) {
        return { appId, installMode, previousInstallMode: installMode, changed: false };
      }

      const elevatedMode = ["elevated", "root", "system"].includes(installMode);
      if (elevatedMode && privilegeConfirmed !== true) {
        throw new KernelError("EACCES", "Elevated security profiles require explicit warning confirmation");
      }
      if (["root", "system"].includes(installMode) && current.namespace !== "priv-app") {
        throw new KernelError("EACCES", "Root and System profiles require the /priv-app namespace");
      }

      // Derive the baseline from the already publisher-verified installed manifest.
      // Do not build future profiles from the previous profile's augmented request set.
      const manifestPath = "/" + current.namespace + "/" + appId + "/manifest.json";
      const manifestBytes = this.#files.get(manifestPath);
      if (!(manifestBytes instanceof Uint8Array)) {
        throw new KernelError("E_INTEGRITY", "Installed application manifest is unavailable");
      }
      let manifest;
      try { manifest = JSON.parse(text(manifestBytes)); }
      catch { throw new KernelError("E_INTEGRITY", "Installed application manifest is malformed"); }
      if (manifest?.id !== appId || !Array.isArray(manifest.requested) ||
          manifest.requested.some(capability => typeof capability !== "string" ||
            !REQUESTABLE_PERMISSION_IDS.includes(capability))) {
        throw new KernelError("E_INTEGRITY", "Installed application manifest permissions are invalid");
      }

      const requested = new Set(manifest.requested);
      if (installMode === "root" || installMode === "system") requested.add("system-api.root.console");
      if (installMode === "system") requested.add("system-api.execution.unsandboxed");
      const requestedCapabilities = [...requested];
      for (const capability of requestedCapabilities) {
        if (!permissionAllowedForApp(current, capability)) {
          throw new KernelError("EACCES", "The selected security profile is not eligible for " + capability);
        }
      }

      let autoGrantedCapabilities = [];
      if (installMode !== "isolation") {
        autoGrantedCapabilities = elevatedMode
          ? requestedCapabilities.filter(capability => capability !== "application.screen.embed")
          : requestedCapabilities.filter(capability => DEFAULT_INSTALL_PERMISSION_IDS.includes(capability));
      }
      if (installMode === "root" || installMode === "system") {
        autoGrantedCapabilities.push("system-api.root.console");
      }
      if (installMode === "system") {
        autoGrantedCapabilities.push("system-api.execution.unsandboxed");
      }
      autoGrantedCapabilities = [...new Set(autoGrantedCapabilities)];

      let quarantineProfile = null;
      if (installMode === "quarantine") {
        quarantineProfile = {
          schema: "quarantine-profile-v1",
          filesystem: "emulated-app-private",
          moduleSnapshotKind: "router-descriptor-copy",
          systemModuleCopies: (this.#router?.list?.() || []).map(item => structuredClone(
            typeof item === "string" ? { id: item } : item
          )),
          routerGeneration: this.#router?.status?.().generation ?? 0,
          executionBoundary: "sandboxed"
        };
      }

      const uid = "local";
      const previousAuto = new Set(current.autoGrantedCapabilities || []);
      const nextAuto = new Set(autoGrantedCapabilities);
      const operations = [];
      let nextMeta = null;
      const persistent = Boolean(this.#durableStore && current.installTarget !== "session");
      if (persistent) {
        const metaKey = "apps/" + appId + "/meta";
        const meta = await this.#durableStore.get(metaKey);
        if (!meta || meta.schema !== "bap-installed-v1" ||
            await this.#verifyAppRegistrySeal(appId, meta) !== true) {
          throw new KernelError("E_INTEGRITY", "Persistent app registry record is missing or has an invalid seal");
        }
        nextMeta = {
          ...meta,
          installMode,
          requestedCapabilities: requestedCapabilities,
          autoGrantedCapabilities,
          quarantineProfile: quarantineProfile ? structuredClone(quarantineProfile) : null
        };
        nextMeta.seal = await this.#appRegistrySeal(appId, nextMeta);
        operations.push({ type: "put", key: metaKey, value: nextMeta });
      }

      const grantsToRemove = [...previousAuto].filter(capability => !nextAuto.has(capability));
      for (const capability of grantsToRemove) {
        if (persistent) {
          operations.push({ type: "delete", key: this.#grantStorageKey(uid, appId, capability) });
        }
      }

      // Preserve manually managed grants. Add only the profile grants that do not
      // already exist; an existing grant must retain its exact user-approved scope.
      const grantsToAdd = [];
      for (const capability of nextAuto) {
        if (previousAuto.has(capability)) continue;
        const inMemory = [...this.#grants.values()].find(grant =>
          grant.appId === appId && grant.uid === uid && grant.capability === capability
        );
        if (inMemory) continue;
        const grantKey = this.#grantStorageKey(uid, appId, capability);
        const persisted = persistent ? await this.#durableStore.get(grantKey) : null;
        if (persisted) {
          if (persisted.schema !== "permission-grant-v1" || persisted.uid !== uid ||
              persisted.appId !== appId || persisted.capability !== capability ||
              await this.#verifyGrantSeal(persisted) !== true) {
            throw new KernelError("E_INTEGRITY", "Existing permission grant failed HMAC validation");
          }
          const scope = normalizeGrantScope(capability, persisted.scope);
          this.#grants.set(uid + ":" + appId + ":" + capability + ":" + JSON.stringify(scope), {
            appId, uid, capability, scope, session: null,
            grantedAt: persisted.grantedAt, managed: true
          });
          continue;
        }
        const descriptor = findAppPermission(capability);
        const scope = descriptor?.scoped ? { all: true } : {};
        const grant = {
          schema: "permission-grant-v1", uid, appId, capability,
          scope, grantedAt: Date.now()
        };
        if (persistent) {
          grant.seal = await this.#grantSeal(grant);
          operations.push({ type: "put", key: grantKey, value: grant });
        }
        grantsToAdd.push({ capability, scope, grantedAt: grant.grantedAt });
      }

      if (operations.length) {
        await lease.renew();
        await lease.commit(operations);
      }
      if (nextMeta) this.#appRegistrySeals.set(appId, nextMeta.seal);

      const revoked = new Set(grantsToRemove);
      for (const [key, grant] of [...this.#grants.entries()]) {
        if (grant.appId === appId && grant.uid === uid && revoked.has(grant.capability)) {
          this.#grants.delete(key);
        }
      }
      for (const item of grantsToAdd) {
        const key = uid + ":" + appId + ":" + item.capability + ":" + JSON.stringify(item.scope);
        this.#grants.set(key, {
          appId, uid, capability: item.capability,
          scope: item.scope, session: null,
          grantedAt: item.grantedAt, managed: true, source: "install-mode:" + installMode
        });
      }

      const updated = Object.freeze({
        ...current,
        installMode,
        requested: requestedCapabilities,
        autoGrantedCapabilities,
        quarantineProfile: quarantineProfile ? structuredClone(quarantineProfile) : null
      });
      this.#installedApps.set(appId, updated);

      // Existing processes captured their sandbox policy at creation. Revoke them
      // before returning so the next launch must use the newly committed profile.
      this.#invalidateAppSessions(appId);
      this.#auditPrincipalEvent("app.security_mode.change", appId, uid, {
        previousInstallMode: current.installMode || "quarantine",
        installMode,
        privilegeConfirmed: privilegeConfirmed === true,
        revokedAutoGrants: grantsToRemove,
        addedAutoGrants: grantsToAdd.map(item => item.capability)
      });
      return {
        appId,
        installMode,
        previousInstallMode: current.installMode || "quarantine",
        requested: [...requestedCapabilities],
        autoGrantedCapabilities: [...autoGrantedCapabilities],
        changed: true,
        sessionsInvalidated: true
      };
    });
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
    return this.#withDurableLease("apps/locks/" + appId, async lease => {
      const app = await this.#refreshInstalledAppForPermissionDecision(appId);
      if (!app) throw new KernelError("ENOENT", "Application is not installed");
      if ((!app.requested.includes(capability) && capability !== "process.detached.multiple") ||
          !permissionAllowedForApp(app, capability)) {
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
    });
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

  _listInstalledBapCodeFiles(authority, appId) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId)) throw new KernelError("EINVAL", "Invalid application id");
    const record = this.#installedApps.get(appId);
    if (!record) throw new KernelError("ENOENT", "Application is not installed");
    const namespace = record.namespace === "priv-app" ? "priv-app" : "apps";
    const prefix = "/" + namespace + "/" + appId + "/code/";
    return [...this.#files.keys()]
      .filter(key => key.startsWith(prefix) && /\.(?:js|css|json)$/.test(key))
      .map(key => key.slice(("/" + namespace + "/" + appId + "/").length))
      .sort();
  }

  _readInstalledBapModule(authority, appId, path) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || typeof path !== "string" ||
        !/^code\/[a-zA-Z0-9._/-]+\.(?:js|css|json)$/.test(path) ||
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

  _readInstalledBapLocale(authority, appId, locale) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || typeof locale !== "string" ||
        !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(locale)) {
      throw new KernelError("EINVAL", "Invalid installed application locale request");
    }
    const record = this.#installedApps.get(appId);
    if (!record) throw new KernelError("ENOENT", "Application is not installed");
    if (!record.locales?.available?.includes(locale)) {
      throw new KernelError("EACCES", "Requested locale is not declared by the installed package");
    }
    const namespace = record.namespace === "priv-app" ? "priv-app" : "apps";
    const stored = this.#files.get("/" + namespace + "/" + appId + "/locales/" + locale + ".json");
    if (!stored) throw new KernelError("ENOENT", "Installed application locale is missing");
    if (stored.byteLength > 256 * 1024) throw new KernelError("EFBIG", "Application locale catalog exceeds 256 KiB");
    this.#auditEvent("app.locale.read", null, { appId, locale });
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
    installPackage: (blob, signature, options = {}) => kernel._installBap(SYSTEM_AUTHORITY, blob, signature, options),
    installSystemPackage: (blob, signature) => kernel._installBap(SYSTEM_AUTHORITY, blob, signature, {
      mode: "isolation", target: "priv-app", systemPackage: true
    }),
    updatePackage: (appId, blob, signature) => kernel._updateBap(SYSTEM_AUTHORITY, appId, blob, signature),
    uninstallPackage: appId => kernel._uninstallBap(SYSTEM_AUTHORITY, appId),
    moveInstalledApp: (appId, target, confirmed) => kernel._moveInstalledBap(SYSTEM_AUTHORITY, appId, target, confirmed),
    permissionsSnapshot: uid => kernel._permissionManagerSnapshot(SYSTEM_AUTHORITY, uid),
    pendingPermissionRequests: () => kernel._pendingPermissionRequests(SYSTEM_AUTHORITY),
    decidePermission: (requestId, approved, scope) =>
      kernel._decideFromTrustedUI(UI_AUTHORITY, requestId, Boolean(approved), scope),
    setAppPermission: (appId, capability, enabled, scope, uid) =>
      kernel._setAppPermission(SYSTEM_AUTHORITY, appId, capability, enabled, scope, uid),
    setAppSecurityMode: (appId, installMode, privilegeConfirmed) =>
      kernel._setAppSecurityMode(SYSTEM_AUTHORITY, appId, installMode, privilegeConfirmed),
    readInstalledEntry: (appId, path) => kernel._readInstalledBapEntry(SYSTEM_AUTHORITY, appId, path),
    listInstalledModules: appId => kernel._listInstalledBapModules(SYSTEM_AUTHORITY, appId),
    listInstalledCodeFiles: appId => kernel._listInstalledBapCodeFiles(SYSTEM_AUTHORITY, appId),
    readInstalledModule: (appId, path) => kernel._readInstalledBapModule(SYSTEM_AUTHORITY, appId, path),
    readInstalledAsset: (appId, path) => kernel._readInstalledBapAsset(SYSTEM_AUTHORITY, appId, path),
    listDesktopProviders: () => kernel._listDesktopProviders(SYSTEM_AUTHORITY),
    readDesktopState: uid => kernel._readDesktopState(SYSTEM_AUTHORITY, uid),
    writeDesktopState: (uid, state) => kernel._writeDesktopState(SYSTEM_AUTHORITY, uid, state),
    readDefaultApps: uid => kernel._readDefaultApps(SYSTEM_AUTHORITY, uid),
    writeDefaultApps: (uid, selectedApps) => kernel._writeDefaultApps(SYSTEM_AUTHORITY, uid, selectedApps),
    readInstalledLocale: (appId, locale) => kernel._readInstalledBapLocale(SYSTEM_AUTHORITY, appId, locale),
    listInstalledApps: () => kernel._listInstalledBap(SYSTEM_AUTHORITY),
    listInstalledPackages: () => kernel._listInstalledPackages(SYSTEM_AUTHORITY),
    isPreinstallSuppressed: appId => kernel._isPreinstallSuppressed(SYSTEM_AUTHORITY, appId),
    signDemoPackage: entries => kernel._signBap(SYSTEM_AUTHORITY, entries),
    auditDenied: (session, operation, target, reason) => kernel._system(SYSTEM_AUTHORITY, "auditDenied", session, operation, target, reason),
    auditPermissionUse: (session, capability, operation) =>
      kernel._system(SYSTEM_AUTHORITY, "auditPermissionUse", session, capability, operation),
    graphHandlerAudit: (session, action, detail) => kernel._system(SYSTEM_AUTHORITY, "graphHandlerAudit", session, action, detail),
    processStart: descriptor => kernel._startProcess(SYSTEM_AUTHORITY, descriptor),
    processStatus: session => kernel._system(SYSTEM_AUTHORITY, "processStatus", session),
    processList: (session, page) => kernel._system(SYSTEM_AUTHORITY, "processList", session, page),
    processSpawn: (session, descriptor) => kernel._system(SYSTEM_AUTHORITY, "processSpawn", session, descriptor),
    processStartIndependent: (session, descriptor) => kernel._system(SYSTEM_AUTHORITY, "processStartIndependent", session, descriptor),
    processSignal: (session, processId, signal) => kernel._system(SYSTEM_AUTHORITY, "processSignal", session, processId, signal),
    processSend: (session, processId, value) => kernel._system(SYSTEM_AUTHORITY, "processSend", session, processId, value),
    processExit: (session, code) => kernel._system(SYSTEM_AUTHORITY, "processExit", session, code),
    processTerminate: (session, reason) => kernel._system(SYSTEM_AUTHORITY, "processTerminate", session, reason),
    processAttachRuntime: (session, executor) => kernel._system(SYSTEM_AUTHORITY, "processAttachRuntime", session, executor),
    processRegisterSignalHandler: (session, signal, handler) => kernel._system(SYSTEM_AUTHORITY, "processRegisterSignalHandler", session, signal, handler),
    processHeapAllocate: (session, size, options) => kernel._system(SYSTEM_AUTHORITY, "processHeapAllocate", session, size, options),
    processHeapWrite: (session, heapId, offset, data) => kernel._system(SYSTEM_AUTHORITY, "processHeapWrite", session, heapId, offset, data),
    processHeapRead: (session, heapId, offset, size) => kernel._system(SYSTEM_AUTHORITY, "processHeapRead", session, heapId, offset, size),
    processHeapStoreObject: (session, value, options) => kernel._system(SYSTEM_AUTHORITY, "processHeapStoreObject", session, value, options),
    processHeapLoadObject: (session, heapId) => kernel._system(SYSTEM_AUTHORITY, "processHeapLoadObject", session, heapId),
    processHeapRelease: (session, heapId) => kernel._system(SYSTEM_AUTHORITY, "processHeapRelease", session, heapId),
    processAccountExecution: (session, durationMs) => kernel._system(SYSTEM_AUTHORITY, "processAccountExecution", session, durationMs),
    processRecordFault: (session, error) => kernel._system(SYSTEM_AUTHORITY, "processRecordFault", session, error),
    processReserveMemory: (session, sizeBytes, label) => kernel._system(SYSTEM_AUTHORITY, "processReserveMemory", session, sizeBytes, label),
    decideMemoryGrowth: (requestId, choice) => kernel._system(SYSTEM_AUTHORITY, "decideMemoryGrowth", requestId, choice),
    processReleaseMemory: (session, allocationId) => kernel._system(SYSTEM_AUTHORITY, "processReleaseMemory", session, allocationId),
    processStoreRenderObject: (session, value) => kernel._system(SYSTEM_AUTHORITY, "processStoreRenderObject", session, value),
    processReadRenderObject: (session, objectId) => kernel._system(SYSTEM_AUTHORITY, "processReadRenderObject", session, objectId),
    processReleaseRenderObject: (session, objectId) => kernel._system(SYSTEM_AUTHORITY, "processReleaseRenderObject", session, objectId),
    processWorkBegin: session => kernel._system(SYSTEM_AUTHORITY, "processWorkBegin", session),
    processWorkFinish: (session, ticket) => kernel._system(SYSTEM_AUTHORITY, "processWorkFinish", session, ticket),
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
