import { APPLICATION_PROCESS_ENTRY_AUTHORITY } from "./application-process-entry-authority.js";
import { createApplicationWorkerEntry } from "./application-worker-entry.js";
import { hasDesktopIcon, hasMainActivity } from "./activity-eligibility.js?v=0.1.2";
import { KernelRouter } from "./dynarouter.js?v=0.9.21";
import { validateBapManifest, compareBapVersions } from "./bap-manifest-validator.js?v=0.1.6";
import {
  APP_PERMISSION_IDS, PRIVILEGED_PERMISSION_IDS, REQUESTABLE_PERMISSION_IDS,
  DEFAULT_INSTALL_PERMISSION_IDS, findAppPermission
} from "./permissions-catalog.js?v=0.1.4";
import { SYSTEM_PACKAGE_MANIFESTS } from "./system-package-manifests.js?v=0.1.2";
import { KernelProcessManager } from "./process-manager.js?v=0.1.8";
import { validateHostVdomTree } from "./dom/host-compositor.js";
import { normalizePackageIdentity, normalizeInstallProfileOptions, packageRegistryKey, packageFileRoot, packageDurablePrefix, packageDataRoot, parsePackageDataPath } from "./package-identity.js";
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

// These are real Kernel VFS mount points, not directories inferred from the
// presence of files. Empty mounts remain visible and navigable to Root.
const ROOT_VFS_MOUNT_PATHS = Object.freeze([
  "/boot", "/sys", "/state", "/dom", "/vdom", "/users", "/tmp", "/cache",
  "/system", "/system/apps", "/vdom/nodes", "/tmp/vdom",
  "/tmp/scoped", "/tmp/dom", "/cache/scoped", "/cache/raw"
]);
class InstalledAppRegistry extends Map {
  set(_key, input) {
    const identity = normalizePackageIdentity(input);
    const record = Object.freeze({ ...input, ...identity });
    return super.set(packageRegistryKey(identity), record);
  }
  get(appId, uid = "local", distribution = null) {
    if (appId && typeof appId === "object") return super.get(packageRegistryKey(appId));
    if (typeof appId !== "string") return undefined;
    if (distribution === "system") return super.get(`system|system|${appId}`);
    if (distribution === "user") return super.get(`user|${uid}|${appId}`);
    return super.get(`user|${uid}|${appId}`) || super.get(`system|system|${appId}`);
  }
  has(appId, uid = "local", distribution = null) { return Boolean(this.get(appId, uid, distribution)); }
  delete(appId, uid = "local", distribution = null) {
    if (appId && typeof appId === "object") return super.delete(packageRegistryKey(appId));
    const record = this.get(appId, uid, distribution);
    return record ? super.delete(packageRegistryKey(record)) : false;
  }
  deleteRecord(record) { return super.delete(packageRegistryKey(record)); }
  recordsForApp(appId) { return [...this.values()].filter(item => item.id === appId); }
}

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
import {
  readBapArchive, packageSignaturePayload, packageSignaturePayloadFromDigests, normalizeBapPath
} from "./bap-archive.js";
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
  const match = path.match(new RegExp("^/" + root + "/([^/]+)/(system|user)/([^/]+)/([^/]+)(?:/|$)"));
  return match ? { uid: match[1], distribution: match[2], ownerUid: match[3], appId: match[4] } : null;
}

function principalKey(session) {
  // System-distributed packages have one global package owner and one system
  // runtime UID. Their managed grants are global to that package identity;
  // user-distributed packages remain partitioned by the active user UID.
  const userUid = session.packageDistribution === "system"
    ? session.uid
    : session.userUid || session.uid;
  return [session.uid, userUid, session.packageDistribution || "user",
    session.packageOwnerUid || session.uid, session.appId].join(":");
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

function isSystemPackageRecord(app) {
  return app?.distribution === "system" && app?.ownerUid === "system" &&
    app?.systemPackage === true;
}

function permissionAllowedForApp(app, capability) {
  if (APP_PERMISSION_IDS.includes(capability)) return true;
  const permission = findAppPermission(capability);
  if (permission?.systemAppOnly === true && !isSystemPackageRecord(app)) return false;
  return ["privileged", "root"].includes(app?.privilegeLevel) &&
    PRIVILEGED_PERMISSION_IDS.includes(capability);
}

function permissionAllowedForSession(session, app, capability) {
  if (APP_PERMISSION_IDS.includes(capability)) return true;
  return Boolean(permissionAllowedForApp(app, capability) &&
    ["privileged", "root"].includes(app?.privilegeLevel) &&
    session?.packagePrivilegeLevel === app.privilegeLevel &&
    session?.packageDistribution === app.distribution &&
    session?.packageOwnerUid === app.ownerUid);
}

function effectiveRequestedCapabilities(requested, principal) {
  return requested.filter(capability => permissionAllowedForApp(principal, capability));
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
    const allowedKeys = new Set(["targetAppId", "targetDistribution", "targetOwnerUid", "activityId"]);
    if (Object.keys(scope).length !== 4 || Object.keys(scope).some(key => !allowedKeys.has(key)) ||
        typeof scope.targetAppId !== "string" || !SAFE_ID.test(scope.targetAppId) ||
        !["system", "user"].includes(scope.targetDistribution) ||
        typeof scope.targetOwnerUid !== "string" || !SAFE_ID.test(scope.targetOwnerUid) ||
        (scope.targetDistribution === "system" && scope.targetOwnerUid !== "system") ||
        (scope.targetDistribution === "user" && scope.targetOwnerUid === "system") ||
        typeof scope.activityId !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(scope.activityId)) {
      throw new KernelError("EINVAL", "Screen embedding permission requires exact target package identity and activityId");
    }
    return { targetAppId: scope.targetAppId, targetDistribution: scope.targetDistribution,
      targetOwnerUid: scope.targetOwnerUid, activityId: scope.activityId };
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
        scope.targetAppId === "$home" || !["system", "user"].includes(scope.targetDistribution) ||
        typeof scope.targetOwnerUid !== "string" || !SAFE_ID.test(scope.targetOwnerUid) ||
        (scope.targetDistribution === "system" && scope.targetOwnerUid !== "system") ||
        (scope.targetDistribution === "user" && scope.targetOwnerUid === "system") ||
        scope.mode !== expectedMode || Object.keys(scope).length !== 4 ||
        Object.keys(scope).some(key => !["targetAppId", "targetDistribution", "targetOwnerUid", "mode"].includes(key))) {
      throw new KernelError("EINVAL", "Cross-app filesystem permission requires exact target package identity and access mode");
    }
    return { targetAppId: scope.targetAppId, targetDistribution: scope.targetDistribution,
      targetOwnerUid: scope.targetOwnerUid, mode: expectedMode };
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
  #systemFsKeyPromise;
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
  #rootFsDelegates = new WeakMap();
  #kernelSessions = new WeakSet();
  #revokedSessions = new WeakSet();
  #sessionsByApp = new Map();
  #sessionsByProcess = new Map();
  #processSignalHandlers = new Map();
  #processWorkers = new Map();
  #processEntryBundles = new Map();
  #processPorts = new Map();
  #processExecutionSlices = new Map();
  #processExecutors = new Map();
  #independentProcesses = new Map();
  #independentProcessReservations = new Map();
  #independentProcessStarts = new Map();
  #terminatingProcesses = new Set();
  #processWorkerCtor;
  #processMessageChannelCtor;
  #kernelProcessId = null;
  #files = new Map();
  #fileObjectIds = new Map();
  #systemFsOverrides = new Set();
  #systemFsDeletedPaths = new Set();
  #userFsFiles = new Map();
  #userFsMeta = new Map();
  #fifoStates = new Map();
  #grants = new Map();
  #pending = new Map();
  #permissionClock;
  #audit = [];
  #fds = new Map();
  #compiled = new Map();
  #transformOperations = new Map();
  #installedApps = new InstalledAppRegistry();
  #appRegistrySeals = new Map();
  #packageFileIndexes = new Map();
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
    privilegedAppManifests = [],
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
          manifest.distribution !== "system" ||
          (manifest.ownerUid !== undefined && manifest.ownerUid !== "system") || manifest.baseImage !== true ||
          typeof manifest.name !== "string" || !manifest.name.trim() ||
          typeof manifest.version !== "string" ||
          !Array.isArray(manifest.requested) ||
          !["normal", "privileged", "root"].includes(manifest.privilegeLevel || "privileged") ||
          manifest.requested.some(capability => !REQUESTABLE_PERMISSION_IDS.includes(capability)) ||
          new Set(manifest.requested).size !== manifest.requested.length ||
          !Array.isArray(manifest.bootstrapCapabilities || []) ||
          (manifest.bootstrapCapabilities || []).some(capability =>
            !manifest.requested.includes(capability) ||
            capability === "input.events" || findAppPermission(capability)?.dangerous === true ||
            findAppPermission(capability)?.requiresExplicitConsent === true ||
            !(PRIVILEGED_PERMISSION_IDS.includes(capability) ||
              DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) || capability === "ui.design" ||
              (manifest.id === "com.system.dynarouter.ui" && capability === "audio.fx.process"))) ||
          new Set(manifest.bootstrapCapabilities || []).size !== (manifest.bootstrapCapabilities || []).length ||
          this.#installedApps.has(manifest.id)) {
        throw new KernelError("E_INTEGRITY", "Trusted privileged-app manifest is invalid or duplicated");
      }
      this.#installedApps.set(manifest.id, Object.freeze({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        category: manifest.category || "other",
        requested: [...manifest.requested],
        bootstrapCapabilities: [...(manifest.bootstrapCapabilities || [])],
        provides: Object.freeze({ system_api: [] }),
        locales: null,
        entry: manifest.entry || "entry.js",
        icon: null,
        fileCount: 0,
        totalUncompressedBytes: 0,
        state: "installed",
        distribution: "system", ownerUid: "system", privilegeLevel: manifest.privilegeLevel || "privileged",
        baseImage: true, systemPackage: true,
        trustedRole: manifest.role || "ui"
      }));
    }
    const createHmacKey = keyName => durableStore?.getOrCreateCryptoKey
      ? durableStore.getOrCreateCryptoKey(keyName, this.#crypto)
      : this.#crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    this.#masterKeyPromise = createHmacKey("security/mock-kernel-master-hmac-v1");
    this.#appRegistryKeyPromise = createHmacKey("security/app-registry-hmac-v2");
    this.#grantKeyPromise = createHmacKey("security/permission-grant-hmac-v2");
    this.#userFsKeyPromise = createHmacKey("security/user-fs-hmac-v1");
    this.#auditJournalKeyPromise = createHmacKey("security/audit-journal-hmac-v1");
    this.#desktopStateKeyPromise = createHmacKey("security/desktop-state-hmac-v1");
    this.#defaultAppsKeyPromise = createHmacKey("security/default-apps-hmac-v1");
    this.#systemFsKeyPromise = createHmacKey("security/system-fs-hmac-v1");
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
    this.#appRecoveryPromise = this.#auditJournalReadyPromise.then(() => this._recoverInstalledApps());
    this.#grantRecoveryPromise = this.#appRecoveryPromise.then(() => this._recoverAppGrants());
    this.#fsRecoveryPromise = this.#grantRecoveryPromise.then(async () => {
      const users = await this._recoverUserFiles();
      const system = await this._recoverSystemFiles();
      return Object.freeze({ users, system });
    });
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
          // Appending one audit event must not materialize and clone the whole
          // ever-growing journal. Count the indexed key range and authenticate
          // only the anchored tail; full-chain verification remains a boot task.
          const recordCountPromise = typeof this.#durableStore.count === "function"
            ? this.#durableStore.count("security/audit/records/")
            : this.#durableStore.list("security/audit/records/").then(rows => rows.length);
          const [recordCount, head] = await Promise.all([
            recordCountPromise,
            this.#durableStore.get("security/audit/head")
          ]);
          let sequence = 0;
          let previousSeal = "0".repeat(64);
          if (!head) {
            if (recordCount) throw new KernelError("E_INTEGRITY", "Audit records exist without a durable head");
          } else {
            if (head.schema !== "audit-head-v1" || !Number.isSafeInteger(head.sequence) ||
                head.sequence < 1 || typeof head.seal !== "string" ||
                !/^(?:[a-f0-9]{2}){32}$/i.test(head.seal) || recordCount !== head.sequence) {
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

  #packageRecord(appId, uid = "local", distribution = null) {
    return this.#installedApps.get(appId, uid, distribution) || null;
  }

  #assertPermissionTarget(scope, userUid = null, allowOtherUsers = false) {
    if (!scope?.targetAppId || !scope?.targetDistribution || !scope?.targetOwnerUid) return;
    if (scope.targetDistribution === "user" && userUid &&
        scope.targetOwnerUid !== userUid && !allowOtherUsers) {
      throw new KernelError("EACCES", "Permission target belongs to another user");
    }
    const target = this.#packageRecord(scope.targetAppId, scope.targetOwnerUid, scope.targetDistribution);
    if (!target) throw new KernelError("ENOENT", "Permission target package is not installed");
  }


  #packageRoot(record) {
    return packageFileRoot(record);
  }

  #packageDurablePrefix(record) {
    return packageDurablePrefix(record);
  }

  #packageLockKey(record) {
    return "packages-v2/locks/" + packageRegistryKey(record).replaceAll("|", "/");
  }

  async #appRegistrySeal(appId, meta) {
    const key = await this.#appRegistryKeyPromise;
    const payloadRecord = {
      schema: meta.schema, appId,
      distribution: meta.distribution, ownerUid: meta.ownerUid,
      privilegeLevel: meta.privilegeLevel, systemPackage: meta.systemPackage === true,
      signature: meta.signature, signatureBytesLength: meta.signatureBytesLength,
      entryPaths: meta.entryPaths,
      installMode: meta.installMode,
      requestedCapabilities: meta.requestedCapabilities || [],
      autoGrantedCapabilities: meta.autoGrantedCapabilities || [],
      quarantineProfile: meta.quarantineProfile || null,
      ...(Array.isArray(meta.fileDigests) ? {
        manifestBytes: meta.manifestBytes,
        fileDigests: meta.fileDigests,
        fileSizes: meta.fileSizes,
        fileStorage: meta.fileStorage || "legacy-package-files-v1"
      } : {})
    };
    const payload = encoder.encode(JSON.stringify(payloadRecord));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyAppRegistrySeal(appId, meta) {
    if (typeof meta?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(meta.seal)) return false;
    const key = await this.#appRegistryKeyPromise;
    const payloadRecord = {
      schema: meta.schema, appId,
      distribution: meta.distribution, ownerUid: meta.ownerUid,
      privilegeLevel: meta.privilegeLevel, systemPackage: meta.systemPackage === true,
      signature: meta.signature, signatureBytesLength: meta.signatureBytesLength,
      entryPaths: meta.entryPaths,
      installMode: meta.installMode,
      requestedCapabilities: meta.requestedCapabilities || [],
      autoGrantedCapabilities: meta.autoGrantedCapabilities || [],
      quarantineProfile: meta.quarantineProfile || null,
      ...(Array.isArray(meta.fileDigests) ? {
        manifestBytes: meta.manifestBytes,
        fileDigests: meta.fileDigests,
        fileSizes: meta.fileSizes,
        fileStorage: meta.fileStorage || "legacy-package-files-v1"
      } : {})
    };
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

  #defaultAppCandidates(role, uid = null) {
    return [...this.#installedApps.values()]
      .filter(record => uid === null || record.distribution === "system" || record.ownerUid === uid)
      .filter(record => this.#recordDeclaresDefaultRole(record, role) &&
        (role !== "desktop" || this.#recordDefaultRoleActivity(record, role)))
      .sort((a, b) => Number(role === "desktop" && b.system?.desktopDefault === true) -
        Number(role === "desktop" && a.system?.desktopDefault === true) ||
        a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  #desktopProviderRecords(uid = null) { return this.#defaultAppCandidates("desktop", uid); }

  #defaultAppRoleCatalog(uid = null) {
    const roles = new Map();
    for (const record of this.#installedApps.values()) {
      if (uid !== null && record.distribution !== "system" && record.ownerUid !== uid) continue;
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
    const catalog = this.#defaultAppRoleCatalog(uid);
    const selectedApps = {};
    if (record) {
      if (record.schema !== "default-apps-v1" || record.uid !== uid ||
          !record.selectedApps || typeof record.selectedApps !== "object" || Array.isArray(record.selectedApps) ||
          Object.keys(record.selectedApps).length > 32 ||
          !Number.isSafeInteger(record.updatedAt) || record.updatedAt < 0 ||
          await this.#verifyDefaultAppsSeal(record) !== true) {
        this.#recordAuditEvent("defaults.apps.recovery.reject", null, { uid, reason: "invalid_or_unsealed_record" });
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
        else if (role === "text-editor" && candidates.length) selectedApps[role] = candidates[0].id;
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
          activityId: this.#recordDefaultRoleActivity(item, role)?.id || null,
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
    const catalog = this.#defaultAppRoleCatalog(uid);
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
      this.#recordAuditEvent("defaults.apps.update", null, { uid, roles: Object.keys(normalized) });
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
      const app = this.#packageRecord(item.appId, uid);
      if (!app || !hasDesktopIcon(app) || !hasMainActivity(app) || app.system?.desktopProvider === true) {
        throw new KernelError("ENOENT", "Desktop icon references an unavailable launchable application");
      }
      appIds.add(item.appId);
      positions.add(item.position);
      return { appId: item.appId, position: item.position };
    }).sort((a, b) => a.position - b.position || a.appId.localeCompare(b.appId));
  }

  async _listDesktopProviders(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel desktop authority required");
    if (!SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid desktop owner UID");
    await this.ready;
    return this.#desktopProviderRecords(uid).map(record => Object.freeze({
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
      this.#recordAuditEvent("desktop.state.recovery.reject", null, { uid, reason: "invalid_or_unsealed_record" });
      throw new KernelError("E_INTEGRITY", "Persisted desktop state failed integrity validation");
    }
    const existingPositions = record.iconPositions.filter(item => {
      if (!item || typeof item.appId !== "string") return false;
      const app = this.#packageRecord(item.appId, uid);
      return Boolean(app && hasDesktopIcon(app) && hasMainActivity(app) && app.system?.desktopProvider !== true);
    });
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
      this.#recordAuditEvent("desktop.state.update", null, {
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

  #userStorageUid(session) {
    return session?.userUid || session?.uid;
  }

  async #userFileKey(uid, appId, path) {
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", encoder.encode(path)));
    const encoded = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    if (appId === USER_HOME_OWNER_ID) return "fs/home/" + uid + "/" + encoded;
    const identity = parsePackageDataPath(path);
    if (!identity || identity.uid !== uid || identity.appId !== appId) {
      throw new KernelError("EACCES", "App data path has no exact package identity");
    }
    return "fs/users/" + uid + "/" + identity.distribution + "/" + identity.ownerUid + "/" + appId + "/" + encoded;
  }

  #userFsStoragePrefix(session) {
    const uid = this.#userStorageUid(session);
    return session.appId === USER_HOME_OWNER_ID
      ? "fs/home/" + uid + "/"
      : "fs/users/" + uid + "/" + session.packageDistribution + "/" +
        session.packageOwnerUid + "/" + session.appId + "/";
  }

  #isDurableUserFilePath(path, session = null) {
    if (typeof path !== "string") return false;
    const home = path.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})\/home\/(.+)$/i);
    const app = parsePackageDataPath(path);
    const isHome = session?.appId === USER_HOME_OWNER_ID;
    const valid = isHome ? Boolean(home) : Boolean(app);
    if (!valid || (session && (isHome ? home[1] !== this.#userStorageUid(session) :
        app.uid !== this.#userStorageUid(session) || app.appId !== session.appId ||
        app.distribution !== session.packageDistribution || app.ownerUid !== session.packageOwnerUid))) return false;
    try {
      const normalized = normalizeFsPath(path);
      if (normalized !== path || path.includes("\\") || path.includes("\0")) return false;
      const relative = isHome ? home[2] : app.relative;
      return relative.length <= 512 && !relative.split("/").some(part => !part || part === "." || part === "..") &&
        !relative.split("/").some(part => part.length > 128);
    } catch { return false; }
  }

  async #userFileSeal(record) {
    const key = await this.#userFsKeyPromise;
    const data = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId,
      distribution: record.distribution || null, ownerUid: record.ownerUid || null, path: record.path,
      byteLength: record.byteLength, sha256: record.sha256,
      ...(record.blobKey ? { blobKey: record.blobKey } : {}),
      modifiedAt: record.modifiedAt
    }));
    return Array.from(new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, data)),
      byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyUserFileSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#userFsKeyPromise;
    const data = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId,
      distribution: record.distribution || null, ownerUid: record.ownerUid || null, path: record.path,
      byteLength: record.byteLength, sha256: record.sha256,
      ...(record.blobKey ? { blobKey: record.blobKey } : {}),
      modifiedAt: record.modifiedAt
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), data);
  }

  #userFsBlobPrefix(session) {
    return this.#userFsStoragePrefix(session) + "blobs/";
  }

  async #userFsNodeSeal(record) {
    const key = await this.#userFsKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, kind: record.kind, uid: record.uid,
      appId: record.appId, distribution: record.distribution || null, ownerUid: record.ownerUid || null, path: record.path, target: record.target ?? null,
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
      appId: record.appId, distribution: record.distribution || null, ownerUid: record.ownerUid || null, path: record.path, target: record.target ?? null,
      modifiedAt: record.modifiedAt
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), payload);
  }

  async #makeUserFsNodeRecord(kind, uid, appId, path, target = null) {
    if (!["directory", "symlink", "fifo"].includes(kind)) {
      throw new KernelError("EINVAL", "Unsupported user filesystem node type");
    }
    const identity = appId === USER_HOME_OWNER_ID ? null : parsePackageDataPath(path);
    const record = {
      schema: "user-fs-node-v1", kind, uid, appId,
      ...(identity ? { distribution: identity.distribution, ownerUid: identity.ownerUid } : {}),
      path, target: kind === "symlink" ? target : null, modifiedAt: Date.now()
    };
    record.seal = await this.#userFsNodeSeal(record);
    return record;
  }

  resolveAppDataPath(session, targetAppId = session?.appId, targetIdentity = null) {
    this.#assertSession(session);
    if (!SAFE_ID.test(targetAppId || "")) throw new KernelError("EINVAL", "Invalid target application ID");
    const userUid = this.#userStorageUid(session);
    let record;
    if (targetIdentity) {
      const { distribution, ownerUid } = targetIdentity;
      if (!["system", "user"].includes(distribution) || !SAFE_ID.test(ownerUid || "") ||
          (distribution === "system" && ownerUid !== "system") ||
          (distribution === "user" && ownerUid === "system")) {
        throw new KernelError("EINVAL", "Invalid target package identity");
      }
      if (distribution === "user" && ownerUid !== userUid && !this.#hasRootFsAccess(session)) {
        throw new KernelError("EACCES", "A session cannot address another user's app data");
      }
      record = this.#packageRecord(targetAppId, ownerUid, distribution);
    } else if (targetAppId === session.appId) {
      record = this.#packageRecord(targetAppId, session.packageOwnerUid, session.packageDistribution);
    } else {
      record = this.#packageRecord(targetAppId, userUid);
    }
    if (!record) throw new KernelError("ENOENT", "Target application is not installed for this UID");
    const dataUid = targetIdentity?.distribution === "user" ? targetIdentity.ownerUid : userUid;
    return packageDataRoot(dataUid, record);
  }

  #userDataRoot(session) {
    return session.appId === USER_HOME_OWNER_ID
      ? "/users/" + this.#userStorageUid(session) + "/home"
      : packageDataRoot(this.#userStorageUid(session), {
          appId: session.appId, distribution: session.packageDistribution || "user",
          ownerUid: session.packageOwnerUid || session.uid,
          privilegeLevel: session.packagePrivilegeLevel || "normal"
        });
  }

  #userFsOwnerSession(session, path) {
    if (typeof path !== "string") return null;
    const activeUserUid = this.#userStorageUid(session);
    const rootAccess = this.#hasRootFsAccess(session);
    const makeOwnerSession = values => {
      const ownerSession = Object.freeze({ ...session, ...values });
      if (rootAccess) {
        const authority = this.#rootFsDelegates.get(session) || session;
        this.#rootFsDelegates.set(ownerSession, authority);
      }
      return ownerSession;
    };
    const homeMatch = path.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})\/home(?:\/|$)/i);
    if (homeMatch && (homeMatch[1] === activeUserUid || rootAccess)) {
      return makeOwnerSession({ userUid: homeMatch[1], appId: USER_HOME_OWNER_ID });
    }
    const identity = parsePackageDataPath(path);
    if (!identity || (identity.uid !== activeUserUid && !rootAccess)) return null;
    const target = this.#packageRecord(identity.appId, identity.ownerUid, identity.distribution);
    if (!target) return null;
    if (identity.distribution === "user" && identity.ownerUid !== identity.uid) return null;
    return makeOwnerSession({
      userUid: identity.uid,
      appId: identity.appId,
      packageDistribution: identity.distribution,
      packageOwnerUid: identity.ownerUid,
      packagePrivilegeLevel: target.privilegeLevel
    });
  }

  #isUserDataPath(session, path) {
    const owner = this.#userFsOwnerSession(session, path);
    return Boolean(owner && (path === this.#userDataRoot(owner) || this.#isDurableUserFilePath(path, owner)));
  }

  #isRootVolatileFsPath(path) {
    return typeof path === "string" && ["/tmp/scoped", "/tmp/dom", "/cache/scoped", "/cache/raw"]
      .some(root => path === root || path.startsWith(root + "/"));
  }

  #isScopedTemporaryPath(session, path) {
    if (!session || typeof path !== "string") return false;
    for (const root of ["tmp/scoped", "cache/scoped", "tmp/dom"]) {
      const owner = scopedOwner(path, root);
      if (owner?.uid !== this.#userStorageUid(session) || owner?.appId !== session.appId ||
          owner?.distribution !== session.packageDistribution || owner?.ownerUid !== session.packageOwnerUid) continue;
      const scopeRoot = "/" + root + "/" + owner.uid + "/" + owner.distribution + "/" +
        owner.ownerUid + "/" + owner.appId;
      if (path.startsWith(scopeRoot + "/")) return true;
    }
    return false;
  }

  async #ensureUserDirectories(session, path, operations = [], pending = new Map()) {
    const root = this.#userDataRoot(session);
    const parent = path.slice(0, Math.max(root.length, path.lastIndexOf("/")));
    if (parent === root || parent.length < root.length) return operations;
    const relative = parent.slice(root.length).replace(/^\//, "");
    let cursor = root;
    for (const part of relative.split("/").filter(Boolean)) {
      cursor += "/" + part;
      if (this.#files.has(cursor) || this.#userFsFiles.has(cursor)) throw new KernelError("ENOTDIR", "A file blocks a parent directory");
      const existing = this.#userFsMeta.get(cursor) || pending.get(cursor);
      if (existing) {
        if (existing.kind !== "directory") throw new KernelError("ENOTDIR", "A non-directory blocks a parent path");
        continue;
      }
      const record = await this.#makeUserFsNodeRecord("directory", this.#userStorageUid(session), session.appId, cursor);
      pending.set(cursor, record);
      operations.push({ type: "put", key: await this.#userFileKey(this.#userStorageUid(session), session.appId, cursor), value: record });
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

  async #makeUserFileRecord(uid, appId, path, value, blobKey = null) {
    const content = bytes(value);
    if (content.byteLength > 16 * 1024 * 1024) throw new KernelError("EFBIG", "User file exceeds 16 MiB");
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", content));
    const identity = appId === USER_HOME_OWNER_ID ? null : parsePackageDataPath(path);
    if (appId !== USER_HOME_OWNER_ID && (!identity || identity.uid !== uid || identity.appId !== appId)) {
      throw new KernelError("EACCES", "User file record requires an exact package identity");
    }
    const prefix = identity
      ? "fs/users/" + uid + "/" + identity.distribution + "/" + identity.ownerUid + "/" + appId + "/blobs/"
      : "fs/home/" + uid + "/blobs/";
    const record = {
      schema: "user-file-v2", uid, appId,
      ...(identity ? { distribution: identity.distribution, ownerUid: identity.ownerUid } : {}),
      path,
      byteLength: content.byteLength,
      sha256: Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join(""),
      blobKey: blobKey || prefix + this.#randomId(),
      modifiedAt: Date.now(), objectId: this.#randomId()
    };
    if (!record.blobKey.startsWith(prefix) || !/^[a-z0-9._:/-]{1,256}$/i.test(record.blobKey)) {
      throw new KernelError("EINVAL", "User file blob key is outside its owner namespace");
    }
    record.seal = await this.#userFileSeal(record);
    return { record, content };
  }

  async _recoverUserFiles() {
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

  #isPackagePayloadPath(path) {
    if (typeof path !== "string" || path.length > 512) return false;
    const parts = path.split("/").filter(Boolean);
    if (parts[0] === "system") {
      return parts.length >= 4 && parts[1] === "apps" && SAFE_ID.test(parts[2]);
    }
    if (parts[0] === "users") {
      return parts.length >= 5 && SAFE_ID.test(parts[1]) && parts[2] === "apps" && SAFE_ID.test(parts[3]);
    }
    return false;
  }

  #packageLocalOverrideCount(record) {
    const root = packageFileRoot(record).replace(/\/$/, "") + "/";
    let count = 0;
    for (const path of this.#systemFsOverrides) if (path.startsWith(root)) count++;
    for (const path of this.#systemFsDeletedPaths) if (path.startsWith(root)) count++;
    return count;
  }

  #isSystemFsPersistablePath(path) {
    if (typeof path !== "string" || !path.startsWith("/") || path === "/" || path.length > 512) return false;
    try {
      if (normalizeFsPath(path) !== path) return false;
    } catch {
      return false;
    }
    const first = path.split("/").filter(Boolean)[0] || "";
    const segments = path.split("/").filter(Boolean);
    if (["users", "security", "system", "packages"].includes(first) &&
        !this.#isPackagePayloadPath(path)) return false;
    if (["/tmp/scoped", "/tmp/dom", "/cache/scoped", "/cache/raw"].some(prefix =>
      path === prefix || path.startsWith(prefix + "/"))) return false;
    if (this.#isCodeSpaceStatePath(path)) return false;
    return true;
  }

  async #systemFsStorageKey(path) {
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", encoder.encode(path)));
    const suffix = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    return "systemfs/overrides/" + suffix;
  }

  async #sealSystemFsRecord(record) {
    const { seal: _seal, ...payload } = record;
    const signature = new Uint8Array(await this.#crypto.subtle.sign(
      "HMAC", await this.#systemFsKeyPromise, encoder.encode(JSON.stringify(payload))
    ));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifySystemFsRecord(record) {
    if (!record || record.schema !== "system-file-v1" ||
        !this.#isSystemFsPersistablePath(record.path) ||
        !["file", "directory", "deleted"].includes(record.kind) ||
        !Number.isFinite(record.modifiedAt) ||
        typeof record.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    if (record.kind === "file") {
      if (!(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
          record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
          (record.objectId !== undefined && !/^[a-f0-9]{32}$/i.test(record.objectId))) return false;
      const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
      const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      if (actual !== record.sha256) return false;
    } else if (record.content !== undefined || record.byteLength !== undefined || record.sha256 !== undefined) {
      return false;
    }
    const { seal, ...payload } = record;
    return this.#crypto.subtle.verify(
      "HMAC", await this.#systemFsKeyPromise, decodeHex(seal), encoder.encode(JSON.stringify(payload))
    );
  }

  async #makeSystemFsRecord(path, kind, content = null) {
    if (!this.#isSystemFsPersistablePath(path) || !["file", "directory", "deleted"].includes(kind)) {
      throw new KernelError("EINVAL", "Invalid system filesystem overlay entry");
    }
    const record = {
      schema: "system-file-v1", path, kind, modifiedAt: Date.now(),
      ...(kind === "file" ? { objectId: this.#randomId() } : {})
    };
    if (kind === "file") {
      const value = bytes(content);
      if (value.byteLength > 16 * 1024 * 1024) throw new KernelError("EFBIG", "System file exceeds 16 MiB");
      const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", value));
      record.content = value.slice();
      record.byteLength = value.byteLength;
      record.sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    }
    record.seal = await this.#sealSystemFsRecord(record);
    return record;
  }

  async #persistSystemFsUpdates(session, updates, leaseOverride = null) {
    if (!(updates instanceof Map) || updates.size < 1 || updates.size > 20000) {
      throw new KernelError("EINVAL", "System filesystem transaction must contain 1..20000 entries");
    }
    const records = [];
    const volatileUpdates = [];
    for (const [path, update] of updates) {
      if (this.#isRootVolatileFsPath(path)) {
        volatileUpdates.push({ path, update });
        continue;
      }
      const record = await this.#makeSystemFsRecord(path, update.kind, update.content ?? null);
      records.push({ path, record, key: await this.#systemFsStorageKey(path) });
    }

    if (records.length) {
      const commitRecords = async lease => {
        if (this.#durableStore?.list && this.#durableStore?.commit) {
          const existing = await this.#durableStore.list("systemfs/overrides/");
          const nextBytes = new Map(existing.map(row => [row.key, Number(row.value?.byteLength) || 0]));
          for (const item of records) nextBytes.set(item.key, item.record.byteLength || 0);
          if (nextBytes.size > 20000) throw new KernelError("EDQUOT", "System filesystem overlay exceeds 20,000 entries");
          const totalBytes = [...nextBytes.values()].reduce((sum, size) => sum + size, 0);
          if (totalBytes > 512 * 1024 * 1024) {
            throw new KernelError("EDQUOT", "System filesystem overlay exceeds 512 MiB");
          }
          await lease.renew();
          await lease.commit(records.map(item => ({ type: "put", key: item.key, value: item.record })));
        }
      };
      if (leaseOverride) await commitRecords(leaseOverride);
      else await this.#withDurableLease("systemfs/locks/tree", commitRecords, 30000);
    }

    for (const { path, record } of records) {
      if (this.#isPackagePayloadPath(path)) {
        if (record.kind === "deleted") {
          this.#systemFsOverrides.delete(path);
          this.#systemFsDeletedPaths.add(path);
        } else {
          this.#systemFsOverrides.add(path);
          this.#systemFsDeletedPaths.delete(path);
        }
      }
      if (record.kind === "file") {
        this.#userFsMeta.delete(path);
        this.#files.set(path, record.content.slice());
        this.#fileObjectIds.set(path, record.objectId || this.#randomId());
      } else if (record.kind === "directory") {
        this.#files.delete(path);
        this.#userFsMeta.set(path, { kind: "directory", target: null, modifiedAt: record.modifiedAt });
      } else {
        this.#files.delete(path);
        this.#fileObjectIds.delete(path);
        this.#userFsMeta.delete(path);
        this.#fifoStates.delete(path);
      }
    }
    for (const { path, update } of volatileUpdates) {
      if (update.kind === "file") {
        this.#userFsMeta.delete(path);
        this.#files.set(path, bytes(update.content));
        this.#fileObjectIds.set(path, this.#randomId());
      } else if (update.kind === "directory") {
        this.#files.delete(path);
        this.#userFsMeta.set(path, { kind: "directory", target: null, modifiedAt: Date.now() });
      } else if (update.kind === "deleted") {
        this.#files.delete(path);
        this.#fileObjectIds.delete(path);
        this.#userFsMeta.delete(path);
        this.#fifoStates.delete(path);
      } else {
        throw new KernelError("EINVAL", "Unsupported volatile filesystem node type");
      }
    }
    return Object.freeze({
      committed: true, entries: records.length + volatileUpdates.length,
      durable: records.length > 0 && this.#durableStore?.persistent === true
    });
  }

  async #readSystemFsFileForCompare(path) {
    if (this.#userFsMeta.has(path)) {
      const kind = this.#userFsMeta.get(path)?.kind;
      throw new KernelError(kind === "directory" ? "EISDIR" : "EINVAL", "Document source is not a regular file");
    }
    if (this.#isSystemFsPersistablePath(path) && typeof this.#durableStore?.get === "function") {
      const record = await this.#durableStore.get(await this.#systemFsStorageKey(path));
      if (record) {
        if (await this.#verifySystemFsRecord(record) !== true) {
          throw new KernelError("E_INTEGRITY", "System filesystem source failed integrity validation");
        }
        if (record.kind === "deleted") throw new KernelError("ENOENT", "Document source was deleted");
        if (record.kind !== "file") throw new KernelError("EISDIR", "Document source is not a regular file");
        return record.content.slice();
      }
    }
    const value = this.#files.get(path);
    if (value instanceof Uint8Array) return value.slice();
    if (this.#systemPathIsDirectory(path)) throw new KernelError("EISDIR", "Document source is a directory");
    throw new KernelError("ENOENT", "Document source no longer exists");
  }

  async _recoverSystemFiles() {
    if (!this.#durableStore?.list) return Object.freeze({ restored: 0, quarantined: 0, deferred: false });
    const rows = await this.#durableStore.list("systemfs/overrides/");
    const valid = [];
    const rejected = [];
    for (const row of rows) {
      const record = row.value;
      try {
        if (row.key !== await this.#systemFsStorageKey(record?.path || "") ||
            await this.#verifySystemFsRecord(record) !== true) {
          throw new KernelError("E_INTEGRITY", "System filesystem overlay failed path, content or HMAC validation");
        }
        valid.push({ key: row.key, record });
      } catch (error) {
        rejected.push({ key: row.key, path: typeof record?.path === "string" ? record.path : null,
          reason: error?.code || "E_INTEGRITY" });
      }
    }

    const byPath = new Map(valid.map(item => [item.record.path, item]));
    const conflicting = new Set();
    for (const item of valid) {
      const { path, kind } = item.record;
      const parts = path.split("/").filter(Boolean);
      let parent = "";
      for (const part of parts.slice(0, -1)) {
        parent += "/" + part;
        const ancestor = byPath.get(parent);
        if (ancestor && (ancestor.record.kind === "file" ||
            (ancestor.record.kind === "deleted" && kind !== "deleted"))) {
          conflicting.add(item.key);
          conflicting.add(ancestor.key);
        }
      }
      if (kind === "file" && valid.some(other => other.record.path.startsWith(path + "/"))) {
        conflicting.add(item.key);
        for (const other of valid) if (other.record.path.startsWith(path + "/")) conflicting.add(other.key);
      }
    }
    if (conflicting.size) {
      for (const item of valid) if (conflicting.has(item.key)) {
        rejected.push({ key: item.key, path: item.record.path, reason: "E_INTEGRITY" });
      }
    }

    const accepted = valid.filter(item => !conflicting.has(item.key))
      .sort((a, b) => a.record.path.split("/").length - b.record.path.split("/").length ||
        a.record.path.localeCompare(b.record.path));
    for (const { record } of accepted) {
      if (this.#isPackagePayloadPath(record.path)) {
        if (record.kind === "deleted") {
          this.#systemFsOverrides.delete(record.path);
          this.#systemFsDeletedPaths.add(record.path);
        } else {
          this.#systemFsOverrides.add(record.path);
          this.#systemFsDeletedPaths.delete(record.path);
        }
      }
      if (record.kind === "file") {
        this.#userFsMeta.delete(record.path);
        this.#files.set(record.path, record.content.slice());
        this.#fileObjectIds.set(record.path, record.objectId ||
          "legacy-" + record.modifiedAt + "-" + record.sha256);
      } else if (record.kind === "directory") {
        this.#files.delete(record.path);
        this.#userFsMeta.set(record.path, {
          kind: "directory", target: null, modifiedAt: record.modifiedAt
        });
      } else {
        this.#files.delete(record.path);
        this.#fileObjectIds.delete(record.path);
        this.#userFsMeta.delete(record.path);
        this.#fifoStates.delete(record.path);
      }
    }

    if (rejected.length) {
      const stamp = Date.now();
      await this.#durableStore.commit(rejected.flatMap((item, index) => [
        { type: "delete", key: item.key },
        { type: "put", key: "security/quarantine/system-files/" + stamp + "-" + index,
          value: { sourceKey: item.key, path: item.path, reason: item.reason, quarantinedAt: stamp } }
      ]));
      for (const item of rejected) {
        this.#recordAuditEvent("fs.system.recovery.reject", null, {
          path: item.path, reason: item.reason, recovery: "signed-overlay"
        });
      }
    }
    return Object.freeze({ restored: accepted.length, quarantined: rejected.length, deferred: false });
  }

  async #readUserFsFile(session, path, lease = null) {
    const descriptor = this.#userFsFiles.get(path);
    if (!descriptor) {
      const volatile = this.#files.get(path);
      if (volatile instanceof Uint8Array) return volatile.slice();
      throw new KernelError("ENOENT", "User file does not exist");
    }
    if (!this.#durableStore || typeof descriptor.blobKey !== "string") {
      throw new KernelError("EIO", "User file storage descriptor is unavailable");
    }
    const quarantine = async reason => {
      if (!lease || typeof lease.commit !== "function") {
        throw new KernelError("E_INTEGRITY", "Corrupt user file requires a fenced quarantine");
      }
      const uid = this.#userStorageUid(session);
      const metadataKey = await this.#userFileKey(uid, session.appId, path);
      const quarantineKey = "security/quarantine/files/" + Date.now() + "-" + this.#randomId();
      await lease.renew();
      await lease.commit([
        { type: "delete", key: metadataKey },
        { type: "delete", key: descriptor.blobKey },
        { type: "put", key: quarantineKey, value: {
          sourceKey: metadataKey, path, reason, quarantinedAt: Date.now()
        }}
      ]);
      this.#userFsFiles.delete(path);
      this.#files.delete(path);
      this.#fileObjectIds.delete(path);
      this.#recordAuditEvent("fs.recovery.reject", session, {
        path, reason, recovery: "lazy-per-file", quarantined: true
      });
      throw new KernelError("E_INTEGRITY", "User file failed integrity validation and was quarantined");
    };
    const blob = await this.#durableStore.get(descriptor.blobKey);
    if (!(blob instanceof Uint8Array) || blob.byteLength !== descriptor.byteLength ||
        blob.byteLength > 16 * 1024 * 1024) {
      return quarantine("blob_missing_or_invalid_size");
    }
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", blob));
    const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== descriptor.sha256) return quarantine("blob_hash_mismatch");
    return blob.slice();
  }

  async #persistUserFile(session, path, value, lease = null) {
    if (!this.#durableStore || !this.#isDurableUserFilePath(path, session)) return null;
    const persist = async activeLease => {
      const { record, content } = await this.#makeUserFileRecord(
        this.#userStorageUid(session), session.appId, path, value
      );
      const prefix = this.#userFsStoragePrefix(session);
      const metadataKeys = (await this.#durableStore.listKeys(prefix)).filter(key => !key.startsWith(prefix + "blobs/"));
      const key = await this.#userFileKey(this.#userStorageUid(session), session.appId, path);
      const previous = this.#userFsFiles.get(path) || null;
      const rootPrefix = this.#userDataRoot(session) + "/";
      const currentBytes = [...this.#userFsFiles.entries()].reduce((sum, [itemPath, descriptor]) =>
        sum + (itemPath.startsWith(rootPrefix) ? descriptor.byteLength : 0), 0);
      if (currentBytes - (previous?.byteLength || 0) + record.byteLength > 64 * 1024 * 1024) {
        throw new KernelError("EDQUOT", "User app data quota of 64 MiB exceeded");
      }
      if (!metadataKeys.includes(key) && metadataKeys.length >= 1024) {
        throw new KernelError("EDQUOT", "User app data file-count quota of 1024 exceeded");
      }
      const operations = [];
      const pending = new Map();
      await this.#ensureUserDirectories(session, path, operations, pending);
      const putMetadataKeys = new Set(operations.filter(item => item.type === "put" &&
        item.key.startsWith(prefix) && !item.key.startsWith(prefix + "blobs/")).map(item => item.key));
      const projectedCount = metadataKeys.length + [...putMetadataKeys].filter(item => !metadataKeys.includes(item)).length +
        (metadataKeys.includes(key) ? 0 : 1);
      if (projectedCount > 1024) throw new KernelError("EDQUOT", "User app data filesystem node quota exceeded");
      if (this.#userFsMeta.get(path)?.kind === "directory") throw new KernelError("EISDIR");
      if (this.#userFsMeta.has(path)) throw new KernelError("EINVAL", "Cannot overwrite a special file with regular content");
      if (previous?.blobKey) operations.push({ type: "delete", key: previous.blobKey });
      operations.push({ type: "put", key: record.blobKey, value: content });
      operations.push({ type: "put", key, value: record });
      await activeLease.renew();
      await activeLease.commit(operations);
      for (const [directory, directoryRecord] of pending) {
        this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: directoryRecord.modifiedAt
        });
      }
      this.#files.delete(path);
      this.#userFsFiles.set(path, {
        kind: "file", byteLength: record.byteLength, sha256: record.sha256,
        blobKey: record.blobKey, modifiedAt: record.modifiedAt
      });
      return { bytesWritten: content.byteLength, durable: this.#durableStore.persistent === true };
    };
    return lease ? persist(lease) : this.#withUserFsLease(session, persist);
  }

  async #refreshUserFsOwner(session, activeLease = null) {
    if (!this.#durableStore) return;
    const rootPrefix = this.#userDataRoot(session) + "/";
    const ownerPrefix = this.#userFsStoragePrefix(session);
    const blobPrefix = ownerPrefix + "blobs/";
    const keys = await this.#durableStore.listKeys(ownerPrefix);
    const metadataKeys = keys.filter(key => !key.startsWith(blobPrefix));
    const nextFiles = new Map();
    const nextNodes = new Map();
    let totalBytes = 0;
    const rejectedRows = [];
    for (const key of metadataKeys) {
      let record = null;
      try {
        record = await this.#durableStore.get(key);
        if (!record || record.uid !== this.#userStorageUid(session) || record.appId !== session.appId ||
            (session.appId !== USER_HOME_OWNER_ID &&
              (record.distribution !== session.packageDistribution || record.ownerUid !== session.packageOwnerUid)) ||
            !this.#isDurableUserFilePath(record.path, session) || !record.path.startsWith(rootPrefix) ||
            key !== await this.#userFileKey(this.#userStorageUid(session), session.appId, record.path)) {
          throw new KernelError("E_INTEGRITY", "User filesystem changed with an invalid owner or path");
        }
        if (record.schema === "user-file-v1") {
          if (!(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
              record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
              !Number.isFinite(record.modifiedAt) || await this.#verifyUserFileSeal(record) !== true) {
            throw new KernelError("E_INTEGRITY", "Legacy user file changed with an invalid HMAC seal or descriptor");
          }
          const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
          const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
          if (actual !== record.sha256) throw new KernelError("E_INTEGRITY", "Legacy user file content hash changed");
          const migrated = await this.#makeUserFileRecord(
            this.#userStorageUid(session), session.appId, record.path, record.content
          );
          if (!activeLease) throw new KernelError("E_INTEGRITY", "Legacy user file migration requires a fenced storage lease");
          await activeLease.renew();
          await activeLease.commit([
            { type: "put", key: migrated.record.blobKey, value: migrated.content },
            { type: "put", key, value: migrated.record }
          ]);
          record = migrated.record;
        }
        if (record.schema === "user-file-v2") {
          const descriptorPrefix = blobPrefix;
          if (!Number.isSafeInteger(record.byteLength) || record.byteLength < 0 ||
              record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
              !Number.isFinite(record.modifiedAt) || typeof record.blobKey !== "string" ||
              !record.blobKey.startsWith(descriptorPrefix) ||
              !/^[a-z0-9._:/-]{1,256}$/i.test(record.blobKey) ||
              await this.#verifyUserFileSeal(record) !== true) {
            throw new KernelError("E_INTEGRITY", "User file changed with an invalid HMAC seal or descriptor");
          }
          totalBytes += record.byteLength;
          nextFiles.set(record.path, {
            kind: "file", byteLength: record.byteLength, sha256: record.sha256,
            blobKey: record.blobKey, modifiedAt: record.modifiedAt
          });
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
        } else if (record.schema !== "user-file-v2") {
          throw new KernelError("E_INTEGRITY", "Unknown user filesystem record schema");
        }
      } catch (error) {
        rejectedRows.push({
          key,
          blobKey: typeof record?.blobKey === "string" && record.blobKey.startsWith(blobPrefix) ? record.blobKey : null,
          reason: error?.code || "E_INTEGRITY",
          path: typeof record?.path === "string" ? record.path : null
        });
      }
    }
    if (metadataKeys.length > 1024 || totalBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "Persisted user filesystem exceeds the owner quota");
    }
    if (rejectedRows.length) {
      if (!activeLease) throw new KernelError("E_INTEGRITY", "Corrupt user filesystem rows require a fenced quarantine");
      const stamp = Date.now();
      const operations = rejectedRows.flatMap((item, index) => [
        { type: "delete", key: item.key },
        ...(item.blobKey ? [{ type: "delete", key: item.blobKey }] : []),
        {
          type: "put",
          key: "security/quarantine/files/" + stamp + "-" + index,
          value: { sourceKey: item.key, path: item.path, reason: item.reason, quarantinedAt: stamp }
        }
      ]);
      await activeLease.renew();
      await activeLease.commit(operations);
      for (const item of rejectedRows) {
        this.#recordAuditEvent("fs.recovery.reject", session, {
          path: item.path, reason: item.reason, recovery: "lazy-per-file"
        });
      }
    }
    for (const path of [...this.#files.keys()]) if (path.startsWith(rootPrefix)) this.#files.delete(path);
    for (const path of [...this.#userFsFiles.keys()]) if (path.startsWith(rootPrefix)) this.#userFsFiles.delete(path);
    for (const path of [...this.#userFsMeta.keys()]) if (path.startsWith(rootPrefix)) this.#userFsMeta.delete(path);
    for (const path of [...this.#fifoStates.keys()]) {
      if (path.startsWith(rootPrefix) && nextNodes.get(path)?.kind !== "fifo") this.#fifoStates.delete(path);
    }
    for (const [path, descriptor] of nextFiles) this.#userFsFiles.set(path, descriptor);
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
    const uid = this.#userStorageUid(session);
    return session.appId === USER_HOME_OWNER_ID
      ? "fs/locks/" + uid + "/home"
      : "fs/locks/" + uid + "/" + session.packageDistribution + "/" +
        session.packageOwnerUid + "/" + session.appId;
  }

  async #withUserFsLease(session, callback, operation = "write", ownerSession = session) {
    if (!["read", "write"].includes(operation)) {
      throw new KernelError("EINVAL", "Invalid user filesystem operation mode");
    }
    const homeOwner = ownerSession.appId === USER_HOME_OWNER_ID;
    const sharedOwner = !homeOwner && (ownerSession.appId !== session.appId ||
      ownerSession.packageDistribution !== session.packageDistribution ||
      ownerSession.packageOwnerUid !== session.packageOwnerUid ||
      this.#userStorageUid(ownerSession) !== this.#userStorageUid(session));
    const callerPackage = this.#packageRecord(
      session.appId, session.packageOwnerUid, session.packageDistribution
    );
    if (!callerPackage) throw new KernelError("ENOENT", "Calling package identity is not installed");
    const lockKeys = [this.#packageLockKey(callerPackage)];
    if (sharedOwner) {
      const targetPackage = this.#packageRecord(
        ownerSession.appId, ownerSession.packageOwnerUid, ownerSession.packageDistribution
      );
      if (!targetPackage) throw new KernelError("ENOENT", "Target package identity is not installed");
      lockKeys.push(this.#packageLockKey(targetPackage));
    }
    lockKeys.push(this.#userFsLeaseKey(ownerSession));
    return this.#withDurableLeases(lockKeys, async leases => {
      const currentApp = await this.#refreshInstalledApp(session.appId, session.packageOwnerUid, session.packageDistribution);
      if (!currentApp) throw new KernelError("ENOENT", "Application is not installed");
      this.#assertSession(session);
      await this.#refreshAppGrants(session.appId, session.uid, session.packageDistribution);
      if (sharedOwner) {
        const ownerApp = await this.#refreshInstalledApp(ownerSession.appId, ownerSession.packageOwnerUid, ownerSession.packageDistribution);
        if (!ownerApp) throw new KernelError("ENOENT", "Target application is not installed");
      }
      let capability = null;
      let scope = null;
      if (homeOwner) {
        capability = operation === "read" ? "files.home.read" : "files.home.write";
        scope = { path: "home", mode: operation };
      } else if (sharedOwner) {
        capability = operation === "read" ? "files.app.read" : "files.app.write";
        scope = { targetAppId: ownerSession.appId,
          targetDistribution: ownerSession.packageDistribution,
          targetOwnerUid: ownerSession.packageOwnerUid,
          mode: operation };
      }
      // The application owns only its own isolated data tree. This is part of
      // its session namespace, not a user permission. Personal home and other
      // app trees remain separately consent-gated above.
      if (capability && !this.#hasRootFsAccess(session) && !this.hasGrant(session, capability, scope)) {
        this.#recordAuditEvent("fs.capability_denied", session, {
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

  #grantStorageKey(uid, appId, capability, app = null) {
    if (!app) app = this.#packageRecord(appId, uid);
    if (!app) throw new KernelError("ENOENT", "Grant target package is not installed");
    return "security/package-grants-v3/" + app.distribution + "/" + app.ownerUid + "/" + uid + "/" + appId + "/" + capability;
  }

  async #grantSeal(record) {
    const key = await this.#grantKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId,
      distribution: record.distribution, ownerUid: record.ownerUid,
      capability: record.capability, scope: record.scope,
      source: record.source || "user", grantedAt: record.grantedAt
    }));
    const signature = new Uint8Array(await this.#crypto.subtle.sign("HMAC", key, payload));
    return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #verifyGrantSeal(record) {
    if (typeof record?.seal !== "string" || !/^(?:[a-f0-9]{2}){32}$/i.test(record.seal)) return false;
    const key = await this.#grantKeyPromise;
    const payload = encoder.encode(JSON.stringify({
      schema: record.schema, uid: record.uid, appId: record.appId,
      distribution: record.distribution, ownerUid: record.ownerUid,
      capability: record.capability, scope: record.scope,
      source: record.source || "user", grantedAt: record.grantedAt
    }));
    return this.#crypto.subtle.verify("HMAC", key, decodeHex(record.seal), payload);
  }

  async #persistGrant(uid, appId, capability, scope, grantedAt = Date.now(), lease = null, app = null) {
    app ||= this.#packageRecord(appId, uid);
    if (!this.#durableStore || !app) return;
    const record = {
      schema: "permission-grant-v3", uid, appId,
      distribution: app.distribution, ownerUid: app.ownerUid,
      capability, scope: structuredClone(scope), source: "user", grantedAt
    };
    record.seal = await this.#grantSeal(record);
    const operations = [{
      type: "put", key: this.#grantStorageKey(uid, appId, capability, app), value: record
    }];
    if (lease) {
      await lease.renew();
      await lease.commit(operations);
    } else {
      await this.#durableStore.commit(operations);
    }
  }

  async #refreshAppGrants(appId, uid = "local", distribution = null) {
    if (!this.#durableStore) return 0;
    const app = this.#packageRecord(appId, uid, distribution);
    if (!app) throw new KernelError("ENOENT", "Application is not installed for this UID");
    for (const [key, grant] of [...this.#grants.entries()]) {
      if (grant.appId === appId && grant.uid === uid && grant.distribution === app.distribution &&
          grant.ownerUid === app.ownerUid) this.#grants.delete(key);
    }
    const prefix = "security/package-grants-v3/" + app.distribution + "/" + app.ownerUid + "/" + uid + "/" + appId + "/";
    const rows = await this.#durableStore.list(prefix);
    let restored = 0;
    for (const row of rows) {
      const record = row.value;
      if (!record || record.schema !== "permission-grant-v3" || record.uid !== uid ||
          record.appId !== appId || record.distribution !== app.distribution || record.ownerUid !== app.ownerUid ||
          !permissionAllowedForApp(app, record.capability) ||
          row.key !== this.#grantStorageKey(uid, appId, record.capability, app) ||
          !Number.isFinite(record.grantedAt) ||
          (!["process.memory.grow", "process.detached.multiple"].includes(record.capability) && !app.requested.includes(record.capability)) ||
          await this.#verifyGrantSeal(record) !== true) {
        throw new KernelError("E_INTEGRITY", "Persisted app permission grant failed identity, package or HMAC validation");
      }
      if (findAppPermission(record.capability)?.requiresExplicitConsent === true && record.source === "install-profile") {
        await this.#durableStore.commit([{ type: "delete", key: row.key }]);
        this.#recordAuditEvent("permission.recovery.revoke_legacy_auto_grant", null, {
          appId, uid, distribution: app.distribution, capability: record.capability
        });
        continue;
      }
      const scope = normalizeGrantScope(record.capability, record.scope);
      const key = principalKey({ uid, appId, packageDistribution: app.distribution, packageOwnerUid: app.ownerUid }) +
        ":" + record.capability + ":" + JSON.stringify(scope);
      this.#grants.set(key, {
        appId, uid, distribution: app.distribution, ownerUid: app.ownerUid,
        capability: record.capability, scope, session: null,
        grantedAt: record.grantedAt, managed: true, source: record.source || "user"
      });
      restored++;
    }
    return restored;
  }

  async _recoverAppGrants() {
    if (!this.#durableStore) return Object.freeze({ restored: 0, quarantined: 0 });
    const rows = await this.#durableStore.list("security/package-grants-v3/");
    let restored = 0, quarantined = 0, revokedLegacyInputGrants = 0;
    for (const row of rows) {
      const record = row.value;
      try {
        if (!record || record.schema !== "permission-grant-v3" ||
            !SAFE_ID.test(record.uid) || !SAFE_ID.test(record.ownerUid || "") || !SAFE_ID.test(record.appId) ||
            !["system", "user"].includes(record.distribution) ||
            (record.distribution === "system" && record.ownerUid !== "system") ||
            (record.distribution === "user" && record.ownerUid === "system")) {
          throw new KernelError("E_INTEGRITY", "Persisted grant has invalid package identity");
        }
        const app = this.#packageRecord(record.appId, record.ownerUid, record.distribution);
        if (!app || !permissionAllowedForApp(app, record.capability) ||
            row.key !== this.#grantStorageKey(record.uid, record.appId, record.capability, app) ||
            !Number.isFinite(record.grantedAt) || await this.#verifyGrantSeal(record) !== true ||
            (!["process.memory.grow", "process.detached.multiple"].includes(record.capability) && !app.requested.includes(record.capability))) {
          throw new KernelError("EACCES", "Persisted grant refers to an absent package or an undeclared capability");
        }
        if (findAppPermission(record.capability)?.requiresExplicitConsent === true && record.source === "install-profile") {
          await this.#durableStore.commit([{ type: "delete", key: row.key }]);
          revokedLegacyInputGrants++;
          this.#recordAuditEvent("permission.recovery.revoke_legacy_auto_grant", null, {
            appId: record.appId, uid: record.uid, distribution: app.distribution,
            capability: record.capability
          });
          continue;
        }
        const scope = normalizeGrantScope(record.capability, record.scope);
        const key = principalKey({ uid: record.uid, appId: record.appId,
          packageDistribution: app.distribution, packageOwnerUid: app.ownerUid }) +
          ":" + record.capability + ":" + JSON.stringify(scope);
        this.#grants.set(key, {
          appId: record.appId, uid: record.uid, distribution: app.distribution,
          ownerUid: app.ownerUid, capability: record.capability,
          scope, session: null, grantedAt: record.grantedAt, managed: true,
          source: record.source || "user"
        });
        restored++;
      } catch (error) {
        quarantined++;
        this.#recordAuditEvent("permission.recovery.reject", null, {
          appId: record?.appId || null, capability: record?.capability || null, reason: error?.code || "E_INTEGRITY"
        });
        await this.#durableStore.commit([
          { type: "delete", key: row.key },
          { type: "put", key: "security/quarantine/package-grants/" + Date.now() + "/" + quarantined,
            value: { sourceKey: row.key, reason: error?.code || "E_INTEGRITY", quarantinedAt: Date.now() } }
        ]);
      }
    }
    const metadataOperations = [];
    for (const app of this.#installedApps.values()) {
      if (!app.requested?.includes("input.events")) continue;
      const identity = normalizePackageIdentity(app);
      const metaKey = packageDurablePrefix(identity) + "meta";
      const meta = await this.#durableStore.get(metaKey);
      if (!meta || meta.appId !== app.id || meta.distribution !== app.distribution ||
          meta.ownerUid !== app.ownerUid || await this.#verifyAppRegistrySeal(app.id, meta) !== true) {
        throw new KernelError("E_INTEGRITY", "Installed package metadata failed validation during app-window input migration");
      }
      const autoGrantedCapabilities = [...new Set([...(meta.autoGrantedCapabilities || []), "input.events"])];
      if (!meta.autoGrantedCapabilities?.includes("input.events")) {
        const nextMeta = { ...meta, autoGrantedCapabilities };
        nextMeta.seal = await this.#appRegistrySeal(app.id, nextMeta);
        metadataOperations.push({ type: "put", key: metaKey, value: nextMeta });
        this.#installedApps.set(app.id, Object.freeze({ ...app, autoGrantedCapabilities }));
        this.#appRegistrySeals.set(packageRegistryKey(identity), nextMeta.seal);
      }
      const uid = app.ownerUid;
      const grantKey = this.#grantStorageKey(uid, app.id, "input.events", app);
      const memoryGrantKey = principalKey({ uid, appId: app.id, packageDistribution: app.distribution,
        packageOwnerUid: app.ownerUid }) + ":input.events:{}";
      if (!this.#grants.has(memoryGrantKey)) {
        const grant = {
          schema: "permission-grant-v3", uid, appId: app.id,
          distribution: app.distribution, ownerUid: app.ownerUid,
          capability: "input.events", scope: {}, source: "install-profile", grantedAt: Date.now()
        };
        grant.seal = await this.#grantSeal(grant);
        metadataOperations.push({ type: "put", key: grantKey, value: grant });
        this.#grants.set(memoryGrantKey, {
          appId: app.id, uid, distribution: app.distribution, ownerUid: app.ownerUid,
          capability: "input.events", scope: {}, session: null, grantedAt: grant.grantedAt,
          managed: true, source: "install-profile"
        });
      }
    }
    if (metadataOperations.length) await this.#durableStore.commit(metadataOperations);
    return Object.freeze({ restored, quarantined, revokedLegacyInputGrants,
      migratedPackageMetadata: metadataOperations.length });
  }

  async #verifyBapSignature(entries, signatureEnvelope) {
    return this.#verifyBapSignaturePayload(await packageSignaturePayload(entries, this.#crypto), signatureEnvelope);
  }

  async #verifyBapSignatureFromDigests(manifest, fileDigests, signatureEnvelope) {
    const payload = packageSignaturePayloadFromDigests(manifest, fileDigests);
    return this.#verifyBapSignaturePayload(payload, signatureEnvelope);
  }

  async #verifyBapSignaturePayload(payload, signatureEnvelope) {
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

  async _recoverInstalledApps() {
    if (!this.#durableStore) return Object.freeze({ restored: 0, quarantined: 0 });
    const interruptedStages = await this.#durableStore.listKeys("packages-v2/staging/");
    if (interruptedStages.length) await this.#durableStore.commit(
      interruptedStages.map(key => ({ type: "delete", key }))
    );
    const [systemKeys, userKeys] = await Promise.all([
      this.#durableStore.listKeys("packages-v2/system/apps/"),
      this.#durableStore.listKeys("packages-v2/users/")
    ]);
    const metadataKeys = [
      ...systemKeys.filter(key => /^packages-v2\/system\/apps\/[a-z0-9][a-z0-9._-]{0,63}\/meta$/i.test(key)),
      ...userKeys.filter(key => /^packages-v2\/users\/[a-z0-9][a-z0-9._-]{0,63}\/apps\/[a-z0-9][a-z0-9._-]{0,63}\/meta$/i.test(key))
    ];
    let restored = 0, quarantined = 0;
    for (const metaKey of metadataKeys) {
      const match = metaKey.match(/^packages-v2\/(?:system\/apps\/([^/]+)|users\/([^/]+)\/apps\/([^/]+))\/meta$/);
      const distribution = match?.[1] ? "system" : "user";
      const ownerUid = distribution === "system" ? "system" : match?.[2];
      const appId = distribution === "system" ? match?.[1] : match?.[3];
      if (!SAFE_ID.test(appId || "") || !SAFE_ID.test(ownerUid || "")) continue;
      const prefix = metaKey.slice(0, -"meta".length);
      try {
        const loaded = await this.#loadInstalledAppFromDurable(appId, ownerUid, distribution);
        if (!loaded || loaded.record.ownerUid !== ownerUid || loaded.record.distribution !== distribution) {
          throw new KernelError("E_INTEGRITY", "Package identity does not match its durable namespace");
        }
        this.#installedApps.set(appId, loaded.record);
        this.#appRegistrySeals.set(packageRegistryKey(loaded.record), loaded.meta.seal);
        this.#packageFileIndexes.set(packageRegistryKey(loaded.record), loaded.fileIndex);
        restored++;
      } catch (error) {
        quarantined++;
        this.#recordAuditEvent("app.recovery.reject", null, {
          appId, distribution, ownerUid, reason: error?.code || "E_INTEGRITY"
        });
        const packageKeys = await this.#durableStore.listKeys(prefix);
        await this.#durableStore.commit([
          ...packageKeys.map(key => ({ type: "delete", key })),
          { type: "put", key: "packages-v2/quarantine/" + distribution + "/" + ownerUid + "/" + appId + "/" + Date.now(),
            value: { appId, distribution, ownerUid, reason: error?.code || "E_INTEGRITY", quarantinedAt: Date.now() } }
        ]);
      }
    }
    return Object.freeze({ restored, quarantined, packageBytesLoaded: 0 });
  }

  async #loadInstalledAppFromDurable(appId, uid = "local", distribution = "user") {
    if (!this.#durableStore) return null;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || !["system", "user"].includes(distribution)) return null;
    const ownerUid = distribution === "system" ? "system" : uid;
    const identity = normalizePackageIdentity({ appId, distribution, ownerUid, privilegeLevel: "normal" });
    const prefix = packageDurablePrefix(identity);
    const meta = await this.#durableStore.get(prefix + "meta");
    if (!meta) return null;
    if (meta.schema !== "bap-installed-v2" || meta.appId !== appId || meta.distribution !== distribution ||
        meta.ownerUid !== ownerUid || !["normal", "privileged", "root"].includes(meta.privilegeLevel) ||
        !Array.isArray(meta.entryPaths) || meta.entryPaths.length < 2 || meta.entryPaths.length > 1000 ||
        new Set(meta.entryPaths).size !== meta.entryPaths.length || typeof meta.signature !== "string" ||
        !Number.isSafeInteger(meta.signatureBytesLength) || meta.signatureBytesLength < 1 || meta.signatureBytesLength > 4096 ||
        !["quarantine", "isolation", "elevated", "root", "system"].includes(meta.installMode) ||
        !Array.isArray(meta.requestedCapabilities) || meta.requestedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)) ||
        !Array.isArray(meta.autoGrantedCapabilities) || meta.autoGrantedCapabilities.some(item => !REQUESTABLE_PERMISSION_IDS.includes(item)) ||
        await this.#verifyAppRegistrySeal(appId, meta) !== true) {
      throw new KernelError("E_INTEGRITY", "Durable installed package record is invalid");
    }

    const entryPaths = [...meta.entryPaths];
    for (const path of entryPaths) {
      if (normalizeBapPath(path) !== path ||
          (path !== "manifest.json" && !path.startsWith("code/") && !path.startsWith("assets/") && !path.startsWith("locales/"))) {
        throw new KernelError("E_INTEGRITY", "Installed BAP path is outside its package namespace");
      }
    }
    const actualFileKeys = await this.#durableStore.listKeys(prefix + "files/");
    const expectedPaths = [...entryPaths].sort();
    if (meta.fileStorage === "sha256-blobs-v1") {
      if (actualFileKeys.length) throw new KernelError("E_INTEGRITY", "Content-addressed package contains legacy file records");
    } else {
      const actualPaths = actualFileKeys.map(key => key.slice((prefix + "files/").length)).sort();
      if (actualPaths.length !== expectedPaths.length || actualPaths.some((path, index) => path !== expectedPaths[index])) {
        throw new KernelError("E_INTEGRITY", "Installed BAP file inventory differs from its signed registry");
      }
    }

    let fileDigests = meta.fileDigests;
    let fileSizes = meta.fileSizes;
    let manifestBytes = meta.manifestBytes;
    let upgradedLegacyIndex = false;
    if (!Array.isArray(fileDigests) || !fileSizes || typeof fileSizes !== "object" || !manifestBytes) {
      // Legacy registries did not persist the signed file-hash index. Upgrade them
      // by reading one file at a time; package contents are never retained in RAM.
      fileDigests = [];
      fileSizes = {};
      manifestBytes = null;
      let total = 0;
      for (const path of expectedPaths) {
        const content = await this.#durableStore.get(prefix + "files/" + path);
        if (!(content instanceof Uint8Array)) throw new KernelError("E_INTEGRITY", "Installed BAP file is missing or malformed: " + path);
        total += content.byteLength;
        if (total > 50 * 1024 * 1024) throw new KernelError("E2BIG", "Installed BAP exceeds expanded-size limit");
        const hash = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", content));
        const digest = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
        fileDigests.push({ path, sha256: digest });
        fileSizes[path] = content.byteLength;
        await this.#durableStore.commit([{ type: "put", key: "packages-v2/blobs/" + digest, value: content }]);
        if (path === "manifest.json") {
          if (content.byteLength > 256 * 1024) throw new KernelError("E2BIG", "Installed manifest exceeds its size limit");
          manifestBytes = content.slice();
        }
      }
      upgradedLegacyIndex = true;
    }

    if (!Array.isArray(fileDigests) || fileDigests.length !== entryPaths.length ||
        !fileSizes || typeof fileSizes !== "object" || Array.isArray(fileSizes) ||
        Object.keys(fileSizes).length !== entryPaths.length || !(manifestBytes instanceof Uint8Array) ||
        manifestBytes.byteLength < 1 || manifestBytes.byteLength > 256 * 1024) {
      throw new KernelError("E_INTEGRITY", "Installed BAP lazy-file index is malformed");
    }
    const digestByPath = new Map();
    let totalBytes = 0;
    for (const item of fileDigests) {
      if (!item || typeof item.path !== "string" || !entryPaths.includes(item.path) ||
          typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(item.sha256) || digestByPath.has(item.path)) {
        throw new KernelError("E_INTEGRITY", "Installed BAP signed file digest is invalid");
      }
      digestByPath.set(item.path, item.sha256.toLowerCase());
      const size = fileSizes[item.path];
      if (!Number.isSafeInteger(size) || size < 0 || size > 50 * 1024 * 1024) {
        throw new KernelError("E_INTEGRITY", "Installed BAP file size metadata is invalid");
      }
      totalBytes += size;
    }
    if (digestByPath.size !== entryPaths.length || totalBytes > 50 * 1024 * 1024 ||
        fileSizes["manifest.json"] !== manifestBytes.byteLength) {
      throw new KernelError("E_INTEGRITY", "Installed BAP signed file index is incomplete or oversized");
    }

    const manifestHash = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", manifestBytes));
    const manifestDigest = Array.from(manifestHash, byte => byte.toString(16).padStart(2, "0")).join("");
    if (digestByPath.get("manifest.json") !== manifestDigest) {
      throw new KernelError("E_INTEGRITY", "Installed manifest bytes differ from the publisher-signed digest");
    }

    let envelope, manifest;
    try {
      envelope = JSON.parse(meta.signature);
      manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
    } catch { throw new KernelError("E_INTEGRITY", "Installed BAP signature envelope or manifest is malformed"); }
    if (manifest.system && (meta.systemPackage !== true ||
        envelope.key_id !== "baklava-dev-local" || envelope.publisher !== "com.baklava.dev")) {
      throw new KernelError("E_INTEGRITY", "System-origin package signature or provenance is invalid");
    }
    if (meta.systemPackage === true && !manifest.system) {
      throw new KernelError("E_INTEGRITY", "System-origin package lost its signed system descriptor");
    }
    if (await this.#verifyBapSignatureFromDigests(manifest, fileDigests, envelope) !== true) {
      throw new KernelError("E_INTEGRITY", "Installed BAP publisher signature is invalid");
    }

    const metadataEntries = new Map(entryPaths.map(path => [path, new Uint8Array()]));
    let validation;
    try {
      validation = validateBapManifest(manifest, metadataEntries, {
        expectedId: appId, verifyLocaleContents: false
      });
    } catch (error) {
      throw new KernelError("E_INTEGRITY", "Installed BAP manifest failed strict validation: " + String(error?.message || error));
    }

    let resolvedMeta = meta;
    if (upgradedLegacyIndex) {
      resolvedMeta = {
        ...meta,
        manifestBytes: manifestBytes.slice(),
        fileDigests: structuredClone(fileDigests),
        fileSizes: { ...fileSizes },
        fileStorage: "sha256-blobs-v1"
      };
      resolvedMeta.seal = await this.#appRegistrySeal(appId, resolvedMeta);
      await this.#durableStore.commit([
        ...actualFileKeys.map(key => ({ type: "delete", key })),
        { type: "put", key: prefix + "meta", value: resolvedMeta }
      ]);
    }

    const identityRecord = normalizePackageIdentity({
      appId, distribution, ownerUid, privilegeLevel: meta.privilegeLevel
    });
    const safeBootstrapCapabilities = validation.system
      ? validation.system.bootstrapCapabilities.filter(capability =>
          findAppPermission(capability)?.requiresExplicitConsent !== true)
      : [];
    const safeSystemMetadata = validation.system
      ? { ...validation.system, bootstrapCapabilities: safeBootstrapCapabilities }
      : null;
    const record = Object.freeze({
      id: validation.id,
      name: validation.name,
      version: validation.version,
      category: validation.category || "other",
      requested: [...meta.requestedCapabilities],
      provides: structuredClone(validation.provides),
      locales: validation.locales ? structuredClone(validation.locales) : null,
      activities: structuredClone(validation.activities),
      defaultRoles: [...(validation.defaultRoles || [])],
      entry: validation.entry,
      icon: validation.icon,
      desktop: validation.desktop,
      entryPaths: Object.freeze([...entryPaths]),
      fileCount: entryPaths.length + 1,
      totalUncompressedBytes: totalBytes + meta.signatureBytesLength,
      state: "installed",
      ...identityRecord,
      installMode: meta.installMode,
      ...(meta.systemPackage === true && validation.system ? { baseImage: true, systemPackage: true,
        trustedRole: validation.system.role,
        bootstrapCapabilities: [...safeBootstrapCapabilities],
        system: structuredClone(safeSystemMetadata) } : {}),
      autoGrantedCapabilities: [...meta.autoGrantedCapabilities],
      quarantineProfile: meta.quarantineProfile ? structuredClone(meta.quarantineProfile) : null
    });
    return Object.freeze({
      record, meta: resolvedMeta,
      fileIndex: { digests: digestByPath, sizes: new Map(Object.entries(fileSizes)) }
    });
  }

  async #buildUserDataMigration(uid, identity, migration) {
    const normalized = normalizePackageIdentity(identity);
    const session = {
      uid, appId: normalized.appId,
      packageDistribution: normalized.distribution,
      packageOwnerUid: normalized.ownerUid,
      packagePrivilegeLevel: normalized.privilegeLevel
    };
    const prefix = this.#userFsStoragePrefix(session);
    const blobPrefix = prefix + "blobs/";
    const storedKeys = await this.#durableStore.listKeys(prefix);
    const keys = storedKeys.filter(key => !key.startsWith(blobPrefix));
    const root = this.#userDataRoot(session);
    const records = new Map();
    // Include pre-existing orphan blobs too: after the migration, every blob
    // without a surviving descriptor can be removed in the same atomic commit.
    const originalBlobKeys = new Set(storedKeys.filter(key => key.startsWith(blobPrefix)));
    const pendingBlobWrites = new Map();
    let totalBytes = 0;
    for (const key of keys) {
      let record = await this.#durableStore.get(key);
      if (!record || record.uid !== uid || record.appId !== normalized.appId ||
          record.distribution !== normalized.distribution || record.ownerUid !== normalized.ownerUid ||
          !this.#isDurableUserFilePath(record.path, session) || !record.path.startsWith(root + "/") ||
          key !== await this.#userFileKey(uid, normalized.appId, record.path)) {
        throw new KernelError("E_INTEGRITY", "Data migration found an invalid filesystem package identity or path");
      }
      if (record.schema === "user-file-v1") {
        if (!(record.content instanceof Uint8Array) || record.content.byteLength !== record.byteLength ||
            record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            !Number.isFinite(record.modifiedAt) || await this.#verifyUserFileSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Data migration found an invalid legacy file record seal");
        }
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
        const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        if (actual !== record.sha256) throw new KernelError("E_INTEGRITY", "Data migration found a modified legacy file payload");
        const converted = await this.#makeUserFileRecord(uid, normalized.appId, record.path, record.content);
        pendingBlobWrites.set(converted.record.blobKey, converted.content);
        record = converted.record;
      }
      if (record.schema === "user-file-v2") {
        if (!Number.isSafeInteger(record.byteLength) || record.byteLength < 0 ||
            record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            typeof record.blobKey !== "string" || !record.blobKey.startsWith(blobPrefix) ||
            !Number.isFinite(record.modifiedAt) || await this.#verifyUserFileSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Data migration found an invalid file descriptor");
        }
        totalBytes += record.byteLength;
      } else if (record.schema === "user-fs-node-v1") {
        if (!["directory", "symlink", "fifo"].includes(record.kind) ||
            !Number.isFinite(record.modifiedAt) || await this.#verifyUserFsNodeSeal(record) !== true) {
          throw new KernelError("E_INTEGRITY", "Data migration found invalid filesystem node metadata");
        }
      } else {
        throw new KernelError("E_INTEGRITY", "Data migration found an unknown filesystem record schema");
      }
      records.set(record.path, record.schema === "user-file-v2" ? {
        schema: "user-file-v2", uid: record.uid, appId: record.appId,
        distribution: record.distribution, ownerUid: record.ownerUid,
        path: record.path, byteLength: record.byteLength, sha256: record.sha256,
        blobKey: record.blobKey, modifiedAt: record.modifiedAt, seal: record.seal
      } : structuredClone(record));
    }
    if (keys.length > 1024 || totalBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "User data exceeds quota before migration");
    }
    const absolute = relative => root + "/" + relative;
    const subTree = path => [...records.entries()].filter(([candidate]) =>
      candidate === path || candidate.startsWith(path + "/")
    );
    for (const operation of migration.operations) {
      if (operation.op === "delete") {
        const source = absolute(operation.path);
        for (const [path, record] of subTree(source)) {
          records.delete(path);
        }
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
          throw new KernelError("EEXIST", "Data migration destination path conflicts: " + operation.to);
        }
        if (oldRecord.schema === "user-file-v2") {
          let nextRecord;
          if (operation.op === "copy") {
            const blob = pendingBlobWrites.get(oldRecord.blobKey) ||
              await this.#durableStore.get(oldRecord.blobKey);
            if (!(blob instanceof Uint8Array) || blob.byteLength !== oldRecord.byteLength) {
              throw new KernelError("E_INTEGRITY", "Data migration copy source blob is missing or malformed");
            }
            const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", blob));
            const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
            if (actual !== oldRecord.sha256) throw new KernelError("E_INTEGRITY", "Data migration copy source blob failed integrity validation");
            const created = await this.#makeUserFileRecord(uid, normalized.appId, nextPath, blob);
            // Stage copied bytes in the same final multi-lease transaction as
            // package publication and metadata changes. A failed update must not
            // leave orphaned blobs behind or expose partially migrated data.
            pendingBlobWrites.set(created.record.blobKey, created.content);
            nextRecord = created.record;
          } else {
            const parsedIdentity = normalized.appId === USER_HOME_OWNER_ID ? null : parsePackageDataPath(nextPath);
            nextRecord = {
              schema: "user-file-v2", uid, appId: normalized.appId,
              ...(parsedIdentity ? { distribution: parsedIdentity.distribution, ownerUid: parsedIdentity.ownerUid } : {}),
              path: nextPath, byteLength: oldRecord.byteLength,
              sha256: oldRecord.sha256, blobKey: oldRecord.blobKey, modifiedAt: Date.now()
            };
            nextRecord.seal = await this.#userFileSeal(nextRecord);
          }
          replacements.push([oldPath, nextPath, nextRecord]);
        } else {
          const node = await this.#makeUserFsNodeRecord(oldRecord.kind, uid, normalized.appId,
            nextPath, oldRecord.target ?? null);
          replacements.push([oldPath, nextPath, node]);
        }
      }
      // `copy` creates an independent destination descriptor and leaves the
      // source subtree intact. Only rename transfers the original path.
      if (operation.op !== "copy") {
        for (const [oldPath] of moving) records.delete(oldPath);
      }
      for (const [, nextPath, nextRecord] of replacements) records.set(nextPath, nextRecord);
    }
    const nextBytes = [...records.values()].reduce((sum, record) =>
      sum + (record.schema === "user-file-v2" ? record.byteLength : 0), 0);
    if (records.size > 1024 || nextBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "Migrated user data exceeds filesystem quotas");
    }

    const operations = keys.map(key => ({ type: "delete", key }));
    const retainedBlobKeys = new Set([...records.values()]
      .filter(record => record.schema === "user-file-v2")
      .map(record => record.blobKey));
    for (const [blobKey, content] of pendingBlobWrites) {
      if (retainedBlobKeys.has(blobKey)) operations.push({ type: "put", key: blobKey, value: content });
    }
    for (const [path, record] of records) {
      operations.push({ type: "put", key: await this.#userFileKey(uid, normalized.appId, path), value: record });
    }
    // Remove blobs only when no file descriptor in the migrated tree retains
    // them. Rename reuses blobs; copy creates a new blob; delete may free one.
    for (const blobKey of originalBlobKeys) {
      if (!retainedBlobKeys.has(blobKey)) operations.push({ type: "delete", key: blobKey });
    }
    if (operations.length > 10000) throw new KernelError("E2BIG", "Data migration exceeds the durable transaction operation limit");
    return {
      operations,
      records: new Map([...records].map(([path, record]) => [path, structuredClone(record)])),
      root
    };
  }

  async #refreshInstalledApp(appId, uid = "local", distribution = null) {
    let current = this.#packageRecord(appId, uid, distribution);
    // Immutable trusted base-image records are provided by the system image,
    // not by the user/system BAP durable package store.
    if (current?.baseImage === true && current.fileCount === 0) return current;
    if (!current && this.#durableStore) {
      const candidates = distribution ? [distribution] : ["user", "system"];
      for (const candidate of candidates) {
        const ownerUid = candidate === "system" ? "system" : uid;
        const loaded = await this.#loadInstalledAppFromDurable(appId, ownerUid, candidate);
        if (!loaded) continue;
        current = loaded.record;
        this.#installedApps.set(appId, current);
        this.#appRegistrySeals.set(packageRegistryKey(current), loaded.meta.seal);
        this.#packageFileIndexes.set(packageRegistryKey(current), loaded.fileIndex);
        break;
      }
    }
    if (!current || !this.#durableStore) return current;

    const packageKey = packageRegistryKey(current);
    const knownSeal = this.#appRegistrySeals.get(packageKey);
    if (knownSeal) {
      const meta = await this.#durableStore.get(packageDurablePrefix(current) + "meta");
      if (meta && meta.seal === knownSeal) {
        if (meta.schema !== "bap-installed-v2" || meta.appId !== current.id ||
            meta.distribution !== current.distribution || meta.ownerUid !== current.ownerUid ||
            meta.privilegeLevel !== current.privilegeLevel ||
            await this.#verifyAppRegistrySeal(appId, meta) !== true) {
          throw new KernelError("E_INTEGRITY", "Installed package registry descriptor failed its cached identity seal");
        }
        // The descriptor was publisher-verified when this exact seal entered
        // the in-memory registry. Rechecking its HMAC is sufficient until the
        // durable descriptor changes; do not reconstruct and reverify the full
        // BAP signature on every permission decision or filesystem operation.
        return current;
      }
    }

    const loaded = await this.#loadInstalledAppFromDurable(appId, current.ownerUid, current.distribution);
    if (!loaded) {
      this.#invalidateAppSessions(appId, current);
      this.#installedApps.deleteRecord(current);
      this.#appRegistrySeals.delete(packageRegistryKey(current));
      this.#packageFileIndexes.delete(packageRegistryKey(current));
      for (const [key, grant] of [...this.#grants.entries()]) {
        if (grant.appId === appId && grant.distribution === current.distribution &&
            grant.ownerUid === current.ownerUid) this.#grants.delete(key);
      }
      const root = packageFileRoot(current);
      for (const path of [...this.#files.keys()]) if (path.startsWith(root)) this.#files.delete(path);
      return null;
    }
    if (current.version !== loaded.record.version ||
        current.privilegeLevel !== loaded.record.privilegeLevel ||
        packageRegistryKey(current) !== packageRegistryKey(loaded.record)) {
      this.#invalidateAppSessions(appId, current);
    }
    for (const path of [...this.#files.keys()]) if (path.startsWith(packageFileRoot(current))) this.#files.delete(path);
    this.#installedApps.set(appId, loaded.record);
    this.#appRegistrySeals.set(packageRegistryKey(loaded.record), loaded.meta.seal);
    this.#packageFileIndexes.set(packageRegistryKey(loaded.record), loaded.fileIndex);
    return this.#packageRecord(appId, loaded.record.ownerUid, loaded.record.distribution);
  }

  async #refreshInstalledAppForPermissionDecision(appId, uid = "local", distribution = null) {
    // #refreshInstalledApp authenticates the current descriptor HMAC and skips
    // expensive BAP reconstruction when its already-verified seal is unchanged.
    // If the descriptor changed, it performs the complete signed-package reload.
    return this.#refreshInstalledApp(appId, uid, distribution);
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
    this.#recordAuditEvent("kernel.router.initialize", null, { implementation: router.constructor?.name || "KernelRouter" });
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
    this.#recordAuditEvent("kernel.principal.initialize", session, { principal: "kernel" });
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
      "system-api.objects.global.write", "audio.out.speaker", "audio.fx.process", "system.audio-mixer",
      "ui.design", "system.ui-design", "system.localization", "system.filesystem"
    ];
    if (!allowed.includes(capability)) throw new KernelError("EACCES", "Not a kernel bootstrap capability");
    this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
      scope: {}, capability, session, appId: "kernel", uid: "system",
      grantedAt: Date.now(), source: "kernel-bootstrap"
    });
    this.#recordAuditEvent("permission.kernel_bootstrap_grant", session, { capability });
    return true;
  }


  createSession(options = {}) {
    const { appId, uid } = options;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid appId or uid");
    const parentSession = options.parentSession || null;
    const userUid = parentSession?.userUid || options.userUid || (uid === "system" ? "local" : uid);
    if (!SAFE_ID.test(userUid)) throw new KernelError("EINVAL", "Invalid active user UID");
    if (parentSession) {
      this.#assertSession(parentSession);
      if (parentSession.appId !== appId || parentSession.uid !== uid ||
          options.userUid !== undefined && options.userUid !== parentSession.userUid ||
          options.packageDistribution !== undefined && options.packageDistribution !== parentSession.packageDistribution ||
          options.packageOwnerUid !== undefined && options.packageOwnerUid !== parentSession.packageOwnerUid ||
          options.privilegeLevel !== undefined && options.privilegeLevel !== parentSession.packagePrivilegeLevel) {
        throw new KernelError("EACCES", "A child process must inherit its parent's app and package identity");
      }
      // A child is never allowed to select a weaker or stronger isolation mode.
      // Treat sandboxMode as an inherited value, not as a request parameter.
    }
    const requestedDistribution = options.packageDistribution ?? parentSession?.packageDistribution ?? null;
    if (requestedDistribution !== null && !["system", "user"].includes(requestedDistribution)) {
      throw new KernelError("EINVAL", "Invalid package distribution for session launch");
    }
    const registeredApp = this.#packageRecord(appId, uid, requestedDistribution);
    if (!registeredApp && requestedDistribution && !parentSession) {
      throw new KernelError("ENOENT", "Requested package distribution is not installed for this UID");
    }
    if (!registeredApp && !parentSession && this.#installedApps.recordsForApp(appId).some(record =>
      record.distribution === "user" && record.ownerUid !== uid
    )) {
      throw new KernelError("ENOENT", "Application is installed for another UID and is not visible to this user");
    }
    const installMode = registeredApp?.installMode || null;
    if (!registeredApp && !parentSession && options.privilegeLevel && options.privilegeLevel !== "normal") {
      throw new KernelError("EACCES", "Privilege level must come from an installed package record");
    }
    const privilegeLevel = registeredApp?.privilegeLevel || parentSession?.packagePrivilegeLevel || "normal";
    const packageDistribution = registeredApp?.distribution || parentSession?.packageDistribution || requestedDistribution || "user";
    const packageOwnerUid = registeredApp?.ownerUid || parentSession?.packageOwnerUid || options.packageOwnerUid ||
      (packageDistribution === "system" ? "system" : userUid);
    const isPrivApp = ["privileged", "root"].includes(privilegeLevel);
    let sandboxMode = parentSession?.sandboxMode || options.sandboxMode || "standard";
    if (!parentSession && options.sandboxMode === "off" && installMode !== "system") {
      throw new KernelError("EACCES", "Unsandboxed execution is available only to an explicitly confirmed system-mode installation");
    }
    if (!parentSession && options.sandboxMode === "root" && installMode !== "root") {
      throw new KernelError("EACCES", "Root execution is available only to an explicitly confirmed root-mode installation");
    }

    // A child process inherits its parent's already-resolved execution policy.
    // Package installMode applies only when creating a root process; applying it
    // again to descendants could silently weaken a strict system service.
    if (!parentSession) {
      if (installMode === "quarantine") sandboxMode = "strict";
      else if (installMode === "isolation" || installMode === "elevated") sandboxMode = "standard";
      else if (installMode === "root") sandboxMode = "root";
      else if (installMode === "system" && options.asAuthorizer !== true) sandboxMode = "off";
      else if (installMode === "system" && options.asAuthorizer === true) sandboxMode = "standard";
    }

    if (!["strict", "standard", "root", "off"].includes(sandboxMode)) {
      throw new KernelError("EINVAL", "Unknown isolation mode");
    }
    if (options.isPrivApp === true && !isPrivApp) {
      throw new KernelError("EACCES", "Privileged identity must match the Kernel package registry");
    }

    if (!parentSession && sandboxMode === "root" &&
        (privilegeLevel !== "root" || installMode !== "root")) {
      throw new KernelError("EACCES", "Root execution requires a confirmed Root install profile");
    }
    if (!parentSession && sandboxMode === "off") {
      const authorizer = options.authorizer;
      if (installMode !== "system" || options.rootConfirmed !== true || !authorizer ||
          authorizer.appId !== appId || authorizer.uid !== uid || authorizer.packagePrivilegeLevel !== "root" ||
          this.#revokedSessions.has(authorizer) || !this.#sessions.has(authorizer) ||
          !this.hasGrant(authorizer, "system-api.execution.unsandboxed") ||
          !this.hasGrant(authorizer, "system-api.root.console")) {
        throw new KernelError("EACCES", "System execution requires a confirmed system-mode Root package, same-package authorizer and both dangerous grants");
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
    const cpuBudgetParentProcessId = options.cpuBudgetParentProcessId ?? parentProcessId;
    const processId = this.#processManager.create({
      appId,
      uid,
      sessionId,
      parentProcessId,
      cpuBudgetParentProcessId,
      limits: Object.keys(requestedResources).length ? requestedResources : null,
      allowPolicyExpansion: memoryGrantLimit > 0,
      role: options.processRole || (appId === "kernel" ? "kernel" :
        installMode === "system" || registeredApp?.distribution === "system" ? "system" : "application"),
      name: options.processName || appId,
      kind: options.processKind || (parentProcessId ? "worker" : appId === "kernel" ? "kernel" : "application")
    });
    const kernel = this;
    const session = Object.freeze({
      appId,
      uid,
      userUid,
      packageDistribution,
      packageOwnerUid,
      packagePrivilegeLevel: privilegeLevel,
      sandboxMode,
      installMode,
      get packagePrivilegeLevel() {
        return kernel.#packageRecord(appId, packageOwnerUid, packageDistribution)?.privilegeLevel || privilegeLevel;
      },
      get systemPackage() {
        return kernel.#packageRecord(appId, packageOwnerUid, packageDistribution)?.systemPackage === true;
      },
      get trustedRole() {
        return kernel.#packageRecord(appId, packageOwnerUid, packageDistribution)?.trustedRole || null;
      },
      get isPrivApp() {
        return ["privileged", "root"].includes(kernel.#packageRecord(
          appId, packageOwnerUid, packageDistribution
        )?.privilegeLevel || privilegeLevel);
      },
      sessionId,
      sessionEpoch: 1,
      processId,
      args: processArgs
    });
    this.#sessions.add(session);
    this.#sessionsByProcess.set(processId, session);
    const sessionGroup = principalKey(session);
    if (!this.#sessionsByApp.has(sessionGroup)) this.#sessionsByApp.set(sessionGroup, new Set());
    this.#sessionsByApp.get(sessionGroup).add(session);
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
      const executionSlice = this.#processExecutionSlices.get(record.processId);
      if (executionSlice?.timer !== null && executionSlice?.timer !== undefined) {
        clearTimeout(executionSlice.timer);
      }
      this.#processExecutionSlices.delete(record.processId);
      this.#processWorkers.delete(record.processId);
      const entryBundle = this.#processEntryBundles.get(record.processId);
      this.#processEntryBundles.delete(record.processId);
      try { entryBundle?.release?.(); } catch {}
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
        const group = principalKey(current);
        this.#sessionsByApp.get(group)?.delete(current);
        if (this.#sessionsByApp.get(group)?.size === 0) this.#sessionsByApp.delete(group);
      }
    }
    try { this.#processManager.terminate(session.processId, reason); } catch {}
    for (const record of tree) this.#terminatingProcesses.delete(record.processId);
    this.#recordAuditEvent("process.exit", session, {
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

  async #resolveProcessRpcDescriptor(session, descriptor) {
    if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
      throw new KernelError("EINVAL", "Process descriptor must be an object");
    }
    const allowed = new Set(["name", "entryPath", "args", "resourceLimits"]);
    if (Object.keys(descriptor).some(key => !allowed.has(key)) ||
        typeof descriptor.entryPath !== "string" ||
        !/^code\/[a-zA-Z0-9._/-]+\.js$/.test(descriptor.entryPath) ||
        descriptor.entryPath.includes("..") || descriptor.entryPath.includes("//")) {
      throw new KernelError("EINVAL", "Application Worker must use an app-relative code/*.js entryPath");
    }
    const uid = session.packageOwnerUid || session.uid;
    const distribution = session.packageDistribution || "user";
    const paths = this._listInstalledBapModules(SYSTEM_AUTHORITY, session.appId, uid, distribution);
    if (!paths.includes(descriptor.entryPath)) {
      throw new KernelError("ENOENT", "Application Worker entry is not present in the installed package");
    }
    const modules = Object.create(null);
    for (const path of paths) {
      modules[path] = await this._readInstalledBapModule(
        SYSTEM_AUTHORITY, session.appId, path, uid, distribution
      );
    }
    const bundle = createApplicationWorkerEntry(modules, descriptor.entryPath);
    const workerOptions = {
      name: descriptor.name,
      args: descriptor.args ?? null,
      ...(descriptor.resourceLimits ? { resourceLimits: descriptor.resourceLimits } : {}),
      entryUrl: bundle.entryUrl
    };
    Object.defineProperty(workerOptions, APPLICATION_PROCESS_ENTRY_AUTHORITY, {
      value: true, enumerable: false, configurable: false, writable: false
    });
    return { descriptor: workerOptions, bundle };
  }

  #handleProcessWorkerMessage(session, port, message) {
    if (!message || typeof message !== "object" ||
        this.#processPorts.get(session.processId) !== port) return;
    if (message.type === "EXECUTION_START") {
      if (!Number.isSafeInteger(message.executionId) || message.executionId < 1 ||
          this.#processExecutionSlices.has(session.processId)) {
        this.#finishProcess(session, "execution_protocol_error", {
          exitCode: 1,
          error: Object.assign(new Error("Invalid or overlapping Worker execution slice"), { code: "EPROTO" })
        });
        return;
      }

      const slice = { executionId: message.executionId, state: "queued", timer: null };
      this.#processExecutionSlices.set(session.processId, slice);
      const grantWhenAvailable = () => {
        if (this.#processExecutionSlices.get(session.processId) !== slice ||
            !this.#processManager.isRunning(session.processId)) return;
        let remainingMs;
        try {
          remainingMs = this.#processManager.availableCpuBudget(session.processId);
        } catch (error) {
          this.#processExecutionSlices.delete(session.processId);
          this.#finishProcess(session, "cpu_accounting_unavailable", { exitCode: 1, error });
          return;
        }
        if (remainingMs > 0) {
          slice.state = "granted";
          slice.timer = null;
          try {
            port.postMessage({ type: "EXECUTION_GRANT", executionId: slice.executionId });
          } catch (error) {
            this.#processExecutionSlices.delete(session.processId);
            this.#finishProcess(session, "execution_channel_failed", { exitCode: 1, error });
          }
          return;
        }

        // The child's reserved allocation is exhausted. Keep its PID alive and
        // wait for its own quota window; parents and siblings keep their slices.
        let delayMs = 0;
        try {
          delayMs = this.#processManager.cpuThrottleDelayMs(session.processId);
        } catch (error) {
          this.#processExecutionSlices.delete(session.processId);
          this.#finishProcess(session, "cpu_accounting_unavailable", { exitCode: 1, error });
          return;
        }
        slice.state = "throttled";
        slice.timer = setTimeout(() => {
          slice.timer = null;
          grantWhenAvailable();
        }, Math.max(1, Math.ceil(delayMs || 16)));
      };
      grantWhenAvailable();
      return;
    }
    if (message.type === "EXECUTION_END") {
      const slice = this.#processExecutionSlices.get(session.processId);
      if (!slice || slice.executionId !== message.executionId || slice.state !== "granted") {
        this.#finishProcess(session, "execution_protocol_error", {
          exitCode: 1,
          error: Object.assign(new Error("Worker execution slice did not match its granted start frame"), { code: "EPROTO" })
        });
        return;
      }
      this.#processExecutionSlices.delete(session.processId);
      try {
        // Duration comes from performance.now() in the Worker and excludes
        // the IPC/message scheduling time spent in the Kernel.
        this.#processManager.accountExecution(session.processId, Number(message.durationMs));
      } catch (error) {
        this.#finishProcess(session, "execution_accounting_failed", { exitCode: 1, error });
      }
      return;
    }
    if (message.type === "EXECUTION_SAMPLE") {
      try {
        this.#processManager.accountExecution(session.processId, Number(message.durationMs));
      } catch (error) {
        this.#finishProcess(session, "execution_accounting_failed", { exitCode: 1, error });
      }
      return;
    }
    if (message.type === "READY") {
      this.#recordAuditEvent("process.ready", session, { processId: session.processId });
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
            case "process.spawn": {
              const resolved = await this.#resolveProcessRpcDescriptor(session, args[0] || {});
              try {
                value = this.#spawnProcess(session, resolved.descriptor);
                this.#processEntryBundles.set(value.processId, resolved.bundle);
              } catch (error) {
                resolved.bundle.release();
                throw error;
              }
              break;
            }
            case "process.startIndependent": {
              const resolved = await this.#resolveProcessRpcDescriptor(session, args[0] || {});
              try {
                value = await this.#spawnIndependentProcess(session, resolved.descriptor);
                this.#processEntryBundles.set(value.processId, resolved.bundle);
              } catch (error) {
                resolved.bundle.release();
                throw error;
              }
              break;
            }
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

  #normalizeProcessDescriptor(descriptor, { session = null } = {}) {
    let processRole = session?.processRole;
    if (session?.processId) {
      try { processRole = this.#processManager.status(session.processId).role || processRole; }
      catch {}
    }
    const isApplicationProcess = [
      "app-container", "application-worker", "independent-app-process"
    ].includes(processRole);
    if (isApplicationProcess && descriptor?.[APPLICATION_PROCESS_ENTRY_AUTHORITY] !== true) {
      throw new KernelError("EACCES", "Application Workers must be resolved from their own installed BAP package");
    }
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
    const normalized = this.#normalizeProcessDescriptor(descriptor, { session: parentSession });
    const { name, entry, args: processArgs } = normalized;
    const child = this.createSession({
      appId: parentSession.appId,
      uid: parentSession.uid,
      sandboxMode: parentSession.sandboxMode,
      ...(independent ? { cpuBudgetParentProcessId: parentSession.processId } : { parentSession }),
      processName: name,
      processKind: independent ? "independent-worker" : "worker",
      processRole: independent ? "independent-app-process" : "application-worker",
      resourceLimits: descriptor.resourceLimits || null,
      args: processArgs
    });
    let worker;
    let channel;
    try {
      const runtimeUrl = new URL("./process-worker-runtime.js?v=0.2.3", import.meta.url);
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
    this.#normalizeProcessDescriptor(descriptor, { session: callerSession });
    const principal = principalKey(callerSession);
    const activeCount = [...this.#independentProcesses.values()]
      .filter(record => record.principal === principal).length;
    const pendingCount = [...this.#independentProcessReservations.values()]
      .filter(record => record.principal === principal).length;
    const parentLineage = this.#findIndependentLineage(callerSession.processId);
    const launchDepth = (parentLineage?.depth || 0) + 1;
    if (launchDepth > MAX_INDEPENDENT_LAUNCH_DEPTH) {
      this.#recordAuditEvent("process.independent.reject", callerSession, {
        reason: "ELOOP", launchDepth,
        maxLaunchDepth: MAX_INDEPENDENT_LAUNCH_DEPTH,
        lineageId: parentLineage?.lineageId || null
      });
      throw new KernelError("ELOOP", "Independent process launch chain reached its depth limit (8)");
    }
    if (activeCount + pendingCount >= MAX_INDEPENDENT_PROCESSES_PER_PRINCIPAL) {
      this.#recordAuditEvent("process.independent.reject", callerSession, {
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
      this.#recordAuditEvent("process.independent.start", callerSession, {
        processId: result.processId,
        activeForPrincipal: activeCount + 1,
        ownerProcessId: callerSession.processId,
        lineageId: parentLineage?.lineageId || result.processId,
        launchDepth,
        maxLaunchDepth: MAX_INDEPENDENT_LAUNCH_DEPTH
      });
      return result;
    } catch (error) {
      this.#recordAuditEvent("process.independent.reject", callerSession, {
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

  #invalidateAppSessions(appId, record = null) {
    const groups = [...this.#sessionsByApp.entries()].filter(([key, sessions]) =>
      [...sessions].some(session => session.appId === appId && (!record ||
        session.packageDistribution === record.distribution && session.packageOwnerUid === record.ownerUid))
    );
    for (const [key, sessions] of groups) {
      for (const session of [...sessions]) {
        this.#finishProcess(session, "app_uninstalled_or_replaced");
      }
      this.#sessionsByApp.delete(key);
    }
    for (const [fd, entry] of [...this.#fds.entries()]) {
      const session = entry.session;
      if (session?.appId === appId && (!record ||
          session.packageDistribution === record.distribution && session.packageOwnerUid === record.ownerUid)) {
        this.#fds.delete(fd);
      }
    }
    for (const pending of this.#pending.values()) {
      const session = pending.session;
      if (session?.appId === appId && (!record ||
          session.packageDistribution === record.distribution && session.packageOwnerUid === record.ownerUid) &&
          pending.status === "pending") pending.status = "denied";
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

  #recordAuditEvent(type, session, detail = {}) {
    this.#auditPrincipalEvent(type, session?.appId, session?.uid, detail);
  }

  async #withGate(callback) {
    // The mutation gate serializes Kernel state changes only. Audit persistence
    // is an independent append-only queue; waiting for its durable-store lease
    // here lets an unrelated audit writer stall permission decisions and all
    // filesystem mutations. Callers that require a durable audit checkpoint
    // must explicitly await flushAuditJournal().
    let release;
    const previous = this.#gate;
    this.#gate = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      return await callback();
    } finally {
      release();
    }
  }

  #authorizePath(session, path, operation) {
    this.#assertSession(session);
    try {
      return this.#authorizePathInternal(session, path, operation);
    } catch (error) {
      this.#recordAuditEvent("fs.authorization_denied", session, {
        path: String(path),
        operation,
        code: error?.code || "ERROR"
      });
      throw error;
    }
  }

  #isRootAuthoritySession(session) {
    // User-FS owner views are Kernel-created immutable projections. Resolve
    // them to the authenticated original session before checking its profile.
    const authority = this.#rootFsDelegates.get(session) || session;
    const record = this.#packageRecord(
      authority?.appId, authority?.packageOwnerUid, authority?.packageDistribution
    );
    const confirmedUserRoot = record?.distribution === "user" &&
      record?.installMode === "root" && record?.privilegeLevel === "root" &&
      authority?.installMode === "root" && authority?.sandboxMode === "root" &&
      authority?.packagePrivilegeLevel === "root";
    const trustedSystemRoot = authority?.uid === "system" &&
      authority?.packageDistribution === "system" && authority?.packageOwnerUid === "system" &&
      record?.distribution === "system" && record?.ownerUid === "system" &&
      record?.systemPackage === true && record?.baseImage === true &&
      record?.privilegeLevel === "root" && authority?.packagePrivilegeLevel === "root" &&
      typeof record?.trustedRole === "string" && record.trustedRole.length > 0 &&
      authority?.trustedRole === record.trustedRole;
    return confirmedUserRoot || trustedSystemRoot;
  }

  #hasRootFsAccess(session) {
    return this.#isRootAuthoritySession(session);
  }

  #isTrustedSystemPackageSession(session) {
    const record = this.#packageRecord(
      session?.appId, session?.packageOwnerUid, session?.packageDistribution
    );
    return session?.uid === "system" &&
      session?.packageDistribution === "system" && session?.packageOwnerUid === "system" &&
      record?.distribution === "system" && record?.ownerUid === "system" &&
      record?.systemPackage === true;
  }

  #hasSystemFilesystemAccess(session, path, operation = "read") {
    if (!this.#isTrustedSystemPackageSession(session) ||
        !this.hasGrant(session, "files.system.write")) return false;
    const normalized = normalizeFsPath(path);
    const segments = normalized.split("/").filter(Boolean);
    const first = segments[0];
    const protectedPath = ["users", "security", "dom", "vdom", "packages"].includes(first) ||
      (first === "system" &&
        (normalized === "/system/apps" || normalized.startsWith("/system/apps/"))) ||
      ["/tmp/scoped", "/tmp/dom", "/tmp/vdom", "/cache/scoped", "/cache/raw"].some(prefix =>
        normalized === prefix || normalized.startsWith(prefix + "/")) ||
      (first === "apps" && segments[2] === "staging");
    if (protectedPath) return false;
    // A System write grant may edit files below a mounted directory, but may
    // not remove/rename the filesystem root or an entire top-level mount.
    if (operation === "write" && segments.length <= 1) return false;
    return true;
  }

  #canWriteSystemPath(session, path) {
    return this.#hasRootSystemAccess(session) ||
      this.#hasSystemFilesystemAccess(session, path, "write");
  }

  #authorizePathInternal(session, path, operation) {
    this.#assertSession(session);
    const normalized = normalizeFsPath(path);
    const first = normalized.split("/")[1];

    // A confirmed Root session owns the complete VFS namespace. The check is
    // bound to the exact installed package profile and its Kernel grants; it is
    // not inferred from a client-supplied path or privilege-level field.
    if (this.#hasRootFsAccess(session)) {
      this.#recordAuditEvent(operation === "write" ? "fs.root.write" : "fs.root.read", session, {
        path: normalized, rootProfile: true
      });
      return normalized;
    }

    // CodeSpace state is a narrowly-scoped system service exception. It does
    // not grant a general view of /state or any other VFS mount.
    if (this.#isCodeSpaceStatePath(normalized)) {
      if (session.uid !== "system" || session.appId !== "com.system.dynarouter.ui" ||
          this.#packageRecord(session.appId, session.uid)?.baseImage !== true) {
        throw new KernelError("ENOENT", "CodeSpace state is outside this principal namespace");
      }
      const capability = operation === "read"
        ? "system-api.dynarouter.read" : "system-api.dynarouter.edit";
      if (!this.hasGrant(session, capability)) {
        throw new KernelError("EACCES", "CodeSpace filesystem capability is not granted");
      }
      return normalized;
    }

    if (first === "security") {
      throw new KernelError("ENOENT", "Security mount is hidden in every application namespace");
    }
    if ((first === "dom" || first === "vdom" || normalized.startsWith("/tmp/vdom/")) && operation === "write") {
      throw new KernelError("EACCES", "DOM/VDOM writes require the Kernel bridge");
    }
    if (first === "cache" && normalized.startsWith("/cache/raw/")) {
      throw new KernelError("EACCES", "Raw cache is Kernel-managed");
    }

    const systemReadAccess = operation === "read" && this.hasGrant(session, "files.system.read");

    if (normalized.startsWith("/system/apps/")) {
      if (systemReadAccess) {
        this.#recordAuditEvent("fs.system.read", session, { path: normalized, packageTree: true });
        return normalized;
      }
      throw new KernelError("ENOENT", "System package tree is outside this filesystem view");
    }

    if (/^\/users\/[^/]+\/apps\//.test(normalized)) {
      throw new KernelError("ENOENT", "Installed user package code is accessible only through package APIs or Root");
    }

    if (normalized.startsWith("/users/")) {
      const userUid = this.#userStorageUid(session);
    const homeRoot = "/users/" + userUid + "/home";
      if (normalized === homeRoot || normalized.startsWith(homeRoot + "/")) return normalized;
      const ownerSession = this.#userFsOwnerSession(session, normalized);
      if (ownerSession && ownerSession.appId !== USER_HOME_OWNER_ID) {
        // Package app-data access is checked again by #withUserFsLease with an
        // exact files.app.* grant when the target package identity differs.
        return normalized;
      }
      throw new KernelError("ENOENT", "User-scoped path is outside this UID namespace");
    }

    for (const root of ["tmp/scoped", "cache/scoped", "tmp/dom"]) {
      if (normalized.startsWith("/" + root + "/")) {
        const owner = scopedOwner(normalized, root);
        if (!owner || owner.uid !== this.#userStorageUid(session) || owner.appId !== session.appId ||
            owner.distribution !== session.packageDistribution || owner.ownerUid !== session.packageOwnerUid) {
          throw new KernelError("ENOENT", "Path is outside this package identity namespace");
        }
        return normalized;
      }
    }

    if (this.#hasSystemFilesystemAccess(session, normalized, operation)) {
      this.#recordAuditEvent(operation === "write" ? "fs.system.write" : "fs.system.read", session, {
        path: normalized, systemPackageGrant: true
      });
      return normalized;
    }

    const segments = normalized.split("/").filter(Boolean);
    const protectedSystemPath = ["users", "security", "dom", "vdom", "packages"].includes(first) ||
      (first === "system" && !normalized.startsWith("/system/apps/")) ||
      ["/tmp/scoped", "/tmp/dom", "/tmp/vdom", "/cache/scoped", "/cache/raw"].some(prefix =>
        normalized === prefix || normalized.startsWith(prefix + "/")) ||
      (first === "apps" && segments[2] === "staging");
    // Privileged applications without the confirmed Root profile get an
    // explicitly read-only view of the same ordinary system mounts.
    if (operation === "read" && this.hasGrant(session, "files.system.read")) {
      if (protectedSystemPath) {
        throw new KernelError("ENOENT", "Protected filesystem mount is not part of the system browse view");
      }
      this.#recordAuditEvent("fs.system.read", session, { path: normalized });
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

  #hasRootSystemAccess(session) {
    return this.#hasRootFsAccess(session);
  }

  #rootPackageNode(path) {
    if (typeof path !== "string" || this.#systemFsDeletedPaths.has(path)) return null;
    for (const record of this.#installedApps.values()) {
      const root = packageFileRoot(record).replace(/\/$/, "");
      const userRoot = record.distribution === "user" ? "/users/" + record.ownerUid : null;
      const appParent = root.slice(0, root.lastIndexOf("/")) || "/";
      if (path === root || path === appParent || (userRoot && path === userRoot)) {
        return { record, relative: "", type: "directory", size: 0 };
      }
      if (!path.startsWith(root + "/")) continue;
      const relative = path.slice(root.length + 1);
      const overrideMeta = this.#userFsMeta.get(path);
      if (this.#systemFsOverrides.has(path)) {
        if (overrideMeta?.kind === "directory") {
          return { record, relative, type: "directory", size: 0 };
        }
        const override = this.#files.get(path);
        if (override instanceof Uint8Array) {
          return { record, relative, type: "file", size: override.byteLength };
        }
      }
      if (record.entryPaths?.includes(relative)) {
        const index = this.#packageFileIndexes.get(packageRegistryKey(record));
        const override = this.#files.get(path);
        return {
          record, relative, type: "file",
          size: override instanceof Uint8Array ? override.byteLength : index?.sizes?.get(relative) ?? 0
        };
      }
      const hasSignedChildren = record.entryPaths?.some(entry =>
        entry.startsWith(relative + "/") && !this.#systemFsDeletedPaths.has(root + "/" + entry));
      const hasOverlayChildren = [...this.#systemFsOverrides].some(candidate =>
        candidate.startsWith(path + "/") && !this.#systemFsDeletedPaths.has(candidate));
      if (hasSignedChildren || hasOverlayChildren) {
        return { record, relative, type: "directory", size: 0 };
      }
    }
    return null;
  }

  #rootPackageDirectoryEntries(session, directory) {
    if (!this.#hasRootFsAccess(session)) return [];
    const children = new Map();
    const add = (name, type) => {
      if (!name) return;
      const previous = children.get(name);
      children.set(name, { name, type: previous?.type === "directory" || type === "directory" ? "directory" : type });
    };
    for (const record of this.#installedApps.values()) {
      const root = packageFileRoot(record).replace(/\/$/, "");
      const appParent = root.slice(0, root.lastIndexOf("/")) || "/";
      if (record.distribution === "user") {
        const userRoot = "/users/" + record.ownerUid;
        if (directory === "/users") add(record.ownerUid, "directory");
        if (directory === userRoot) add("apps", "directory");
      }
      if (directory === appParent) add(record.id, "directory");
      let relative = null;
      if (directory === root) relative = "";
      else if (directory.startsWith(root + "/")) relative = directory.slice(root.length + 1);
      if (relative === null) continue;
      for (const entry of record.entryPaths || []) {
        if (relative && !entry.startsWith(relative + "/")) continue;
        const fullPath = root + "/" + entry;
        if (this.#systemFsDeletedPaths.has(fullPath)) continue;
        const remainder = relative ? entry.slice(relative.length + 1) : entry;
        if (!remainder) continue;
        const separator = remainder.indexOf("/");
        add(separator < 0 ? remainder : remainder.slice(0, separator), separator < 0 ? "file" : "directory");
      }
      for (const fullPath of this.#systemFsOverrides) {
        if (!fullPath.startsWith(root + "/") || this.#systemFsDeletedPaths.has(fullPath)) continue;
        const overlayRelative = fullPath.slice(root.length + 1);
        if (relative && !overlayRelative.startsWith(relative + "/")) continue;
        const remainder = relative ? overlayRelative.slice(relative.length + 1) : overlayRelative;
        if (!remainder) continue;
        const separator = remainder.indexOf("/");
        const type = separator >= 0 || this.#userFsMeta.get(fullPath)?.kind === "directory"
          ? "directory" : "file";
        add(separator < 0 ? remainder : remainder.slice(0, separator), type);
      }
    }
    return [...children.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }

  #systemPathHasChildren(path) {
    const prefix = path === "/" ? "/" : path + "/";
    return ROOT_VFS_MOUNT_PATHS.some(mount => mount !== path && mount.startsWith(prefix)) ||
      this.#rootPackageNode(path)?.type === "directory" ||
      [...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()].some(item =>
        item !== path && item.startsWith(prefix)
      );
  }

  #systemPathIsDirectory(path) {
    return path === "/" || ROOT_VFS_MOUNT_PATHS.includes(path) ||
      this.#userFsMeta.get(path)?.kind === "directory" ||
      this.#rootPackageNode(path)?.type === "directory" ||
      (!this.#files.has(path) && !this.#userFsFiles.has(path) && this.#systemPathHasChildren(path));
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
      modifiedAt: Date.now(), objectId: this.#randomId()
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
        (record.objectId !== undefined && !/^[a-f0-9]{32}$/i.test(record.objectId)) ||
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

  async #fileVersionId(path, ownerSession = null) {
    let identity = null;
    if (this.#isCodeSpaceStatePath(path) && typeof this.#durableStore?.get === "function") {
      const record = await this.#durableStore.get(this.#codeSpaceStorageKey(path));
      if (record) {
        const current = await this.#readCodeSpaceStateFile(path);
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", current));
        const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        identity = "codespace-object:" + (record.objectId || "legacy-" + record.modifiedAt + "-" + hash);
      }
    }
    const userDescriptor = this.#userFsFiles.get(path);
    if (userDescriptor?.kind === "file" && typeof userDescriptor.blobKey === "string") {
      identity = "user-object:" + userDescriptor.blobKey;
    } else if (this.#isSystemFsPersistablePath(path) && typeof this.#durableStore?.get === "function") {
      const record = await this.#durableStore.get(await this.#systemFsStorageKey(path));
      if (record) {
        if (await this.#verifySystemFsRecord(record) !== true) {
          throw new KernelError("E_INTEGRITY", "File object identity failed system overlay integrity validation");
        }
        if (record.kind === "deleted") throw new KernelError("ENOENT", "File object no longer exists");
        if (record.kind !== "file") throw new KernelError("EISDIR", "Path is not a regular file");
        identity = "system-object:" + (record.objectId ||
          "legacy-" + record.modifiedAt + "-" + record.sha256);
      }
    }
    if (identity === null) {
      const value = this.#files.get(path);
      if (!(value instanceof Uint8Array)) throw new KernelError("ENOENT", "File object no longer exists");
      let objectId = this.#fileObjectIds.get(path);
      if (!objectId) {
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", value));
        objectId = "base-" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      }
      identity = "memory-object:" + objectId;
    }
    const payload = encoder.encode(JSON.stringify({ path, identity }));
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", payload));
    return "v1:" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async #assertFileVersion(content, expectedSha256, expectedVersionId = null, currentVersionId = null) {
    if (expectedSha256 === null || expectedSha256 === undefined) {
      if (expectedVersionId !== null && expectedVersionId !== undefined) {
        throw new KernelError("EINVAL", "An object version cannot be checked without its content hash");
      }
      return;
    }
    if (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expectedSha256) ||
        (expectedVersionId !== null && (typeof expectedVersionId !== "string" || !/^v1:[a-f0-9]{64}$/i.test(expectedVersionId)))) {
      throw new KernelError("EINVAL", "A conditional filesystem write requires a SHA-256 version");
    }
    const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", content));
    const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== expectedSha256.toLowerCase() ||
        (expectedVersionId !== null && expectedVersionId !== currentVersionId)) {
      throw new KernelError("ESTALE", "File object or content changed since the document working copy was opened");
    }
  }

  async #writeCodeSpaceStateFile(session, path, content, expectedSha256 = null, expectedVersionId = null) {
    if (content.byteLength > 2 * 1024 * 1024) {
      throw new KernelError("EFBIG", "CodeSpace file exceeds the 2 MiB limit");
    }
    const key = this.#codeSpaceStorageKey(path);
    if (!this.#durableStore?.acquireLease || !this.#durableStore?.commit) {
      if (expectedSha256 !== null) {
        const current = this.#files.get(path);
        if (!(current instanceof Uint8Array)) throw new KernelError("ENOENT", "CodeSpace file does not exist");
        const versionId = await this.#fileVersionId(path, session);
        await this.#assertFileVersion(current, expectedSha256, expectedVersionId, versionId);
      }
      this.#files.set(path, content.slice());
      this.#fileObjectIds.set(path, this.#randomId());
      this.#recordAuditEvent("fs.write", session, { path, bytes: content.byteLength, durable: false });
      return { bytesWritten: content.byteLength, durable: false };
    }
    const lease = await this.#durableStore.acquireLease("locks/" + key, {
      ttlMs: 15000, cryptoProvider: this.#crypto
    });
    if (!lease) throw new KernelError("ENOSYS", "CodeSpace commits require fenced storage leases");
    try {
      if (expectedSha256 !== null) {
        const current = await this.#readCodeSpaceStateFile(path);
        const versionId = await this.#fileVersionId(path, session);
        await this.#assertFileVersion(current, expectedSha256, expectedVersionId, versionId);
      }
      const record = await this.#sealCodeSpaceStateRecord(path, content);
      await lease.commit([{ type: "put", key, value: record }]);
      this.#files.set(path, content.slice());
      this.#fileObjectIds.set(path, record.objectId);
      const durable = this.#durableStore.persistent === true;
      this.#recordAuditEvent("fs.write", session, { path, bytes: content.byteLength, durable });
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
    this.#fileObjectIds.delete(path);
    this.#recordAuditEvent("fs.unlink", session, { path, durable: this.#durableStore?.persistent === true });
    return { removed: true };
  }

  async readFile(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    if (this.#isCodeSpaceStatePath(normalized)) return this.#readCodeSpaceStateFile(normalized);
    const userDataPath = this.#isUserDataPath(session, normalized);
    const read = async (fsOwner, activeLease = null) => {
      const resolved = userDataPath
        ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
      const packageNode = this.#hasRootFsAccess(session) ? this.#rootPackageNode(resolved) : null;
      if (packageNode?.type === "directory") throw new KernelError("EISDIR");
      if (packageNode?.type === "file") {
        this.#recordAuditEvent("fs.root.package.read", session, {
          path: resolved, appId: packageNode.record.id,
          distribution: packageNode.record.distribution, ownerUid: packageNode.record.ownerUid
        });
        if (this.#systemFsOverrides.has(resolved)) {
          return this.#readSystemFsFileForCompare(resolved);
        }
        return this.#readInstalledBapPackageFile(packageNode.record, packageNode.relative);
      }
      const special = this.#userFsMeta.get(resolved);
      if (special?.kind === "directory") throw new KernelError("EISDIR");
      if (special?.kind === "fifo") return this.readFifoInternal(session, resolved);
      if (special) throw new KernelError("EINVAL", "Path is not a regular file");
      if (this.#userFsFiles.has(resolved)) return this.#readUserFsFile(fsOwner, resolved, activeLease);
      const value = this.#files.get(resolved);
      if (!value) throw new KernelError("ENOENT");
      return value.slice();
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (activeLease, fsOwner) => read(fsOwner, activeLease), "read")
      : read(session);
  }

  async writeFile(session, path, value, expectedSha256 = null, expectedVersionId = null) {
    return this.#withGate(async () => {
      await this.ready;
      const requested = this.#authorizePath(session, path, "write");
      if (this.#isCodeSpaceStatePath(requested)) {
        return this.#writeCodeSpaceStateFile(session, requested, bytes(value), expectedSha256, expectedVersionId);
      }
      const userDataPath = this.#isUserDataPath(session, requested);
      if (this.#isScopedTemporaryPath(session, requested)) {
        const scopeRoot = requested.slice(0, requested.lastIndexOf("/"));
        if (!scopeRoot || requested === scopeRoot) throw new KernelError("EISDIR");
        const special = this.#userFsMeta.get(requested);
        if (special?.kind === "directory") throw new KernelError("EISDIR");
        if (special) throw new KernelError("EINVAL", "Temporary scoped storage accepts regular files only");
        const content = bytes(value);
        if (expectedSha256 !== null) {
          const current = this.#files.get(requested);
          if (!(current instanceof Uint8Array)) throw new KernelError("ENOENT", "Temporary document source no longer exists");
          const versionId = await this.#fileVersionId(requested, session);
          await this.#assertFileVersion(current, expectedSha256, expectedVersionId, versionId);
        }
        this.#files.set(requested, content);
        this.#fileObjectIds.set(requested, this.#randomId());
        this.#recordAuditEvent("fs.write", session, {
          path: requested, bytes: content.byteLength, durable: false, scopedTemporary: true
        });
        return { bytesWritten: content.byteLength, durable: false };
      }
      const packageProjectionPath = this.#hasRootFsAccess(session) &&
        this.#isPackagePayloadPath(requested) &&
        this.#rootPackageNode(requested.slice(0, requested.lastIndexOf("/")) || "/")?.type === "directory";
      if (requested.startsWith("/users/") && !userDataPath && !packageProjectionPath) {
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
          if (expectedSha256 !== null) {
            if (this.#userFsMeta.has(normalized)) throw new KernelError("EINVAL", "Conditional document writes require a regular file");
            let current;
            if (this.#userFsFiles.has(normalized)) current = await this.#readUserFsFile(fsOwner, normalized, lease);
            else if (this.#files.has(normalized)) current = this.#files.get(normalized).slice();
            else throw new KernelError("ENOENT", "Document source no longer exists");
            const versionId = await this.#fileVersionId(normalized, fsOwner);
            await this.#assertFileVersion(current, expectedSha256, expectedVersionId, versionId);
          }
          if (this.#userFsMeta.get(normalized)?.kind === "fifo") {
            if (expectedSha256 !== null) throw new KernelError("EINVAL", "Conditional document writes do not support FIFOs");
            return this.writeFifoInternal(session, normalized, content);
          }
          if (this.#userFsMeta.has(normalized)) {
            throw new KernelError("EINVAL", "Cannot overwrite a special file with regular content");
          }
          const result = await this.#persistUserFile(fsOwner, normalized, content, lease);
          this.#recordAuditEvent("fs.write", session, {
            path: normalized, bytes: content.byteLength, durable: result?.durable === true
          });
          return result;
        }, "write");
      }
      if (requested === "/") throw new KernelError("EISDIR");
      const parent = requested.slice(0, requested.lastIndexOf("/")) || "/";
      if (!this.#systemPathIsDirectory(parent)) {
        throw new KernelError(this.#files.has(parent) ? "ENOTDIR" : "ENOENT", "Parent directory does not exist");
      }
      const existingMeta = this.#userFsMeta.get(requested);
      if (existingMeta?.kind === "directory" || this.#systemPathIsDirectory(requested)) {
        throw new KernelError("EISDIR");
      }
      if (existingMeta) throw new KernelError("EINVAL", "Cannot overwrite a special file with regular content");
      if (!this.#canWriteSystemPath(session, requested)) throw new KernelError("EACCES");
      const updates = new Map([[requested, { kind: "file", content }]]);
      let persisted;
      if (expectedSha256 !== null && this.#isSystemFsPersistablePath(requested)) {
        persisted = await this.#withDurableLease("systemfs/locks/tree", async lease => {
          const current = await this.#readSystemFsFileForCompare(requested);
          const versionId = await this.#fileVersionId(requested, session);
          await this.#assertFileVersion(current, expectedSha256, expectedVersionId, versionId);
          return this.#persistSystemFsUpdates(session, updates, lease);
        }, 30000);
      } else {
        if (expectedSha256 !== null) {
          const current = await this.#readSystemFsFileForCompare(requested);
          const versionId = await this.#fileVersionId(requested, session);
          await this.#assertFileVersion(current, expectedSha256, expectedVersionId, versionId);
        }
        persisted = await this.#persistSystemFsUpdates(session, updates);
      }
      this.#recordAuditEvent("fs.write", session, {
        path: requested, bytes: content.byteLength, durable: persisted.durable, rootProfile: true
      });
      return { bytesWritten: content.byteLength, durable: persisted.durable };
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
          const key = await this.#userFileKey(this.#userStorageUid(fsOwner), fsOwner.appId, normalized);
          const fileDescriptor = this.#userFsFiles.get(normalized);
          const existed = this.#files.has(normalized) || this.#userFsFiles.has(normalized) || this.#userFsMeta.has(normalized);
          if (existed && this.#durableStore) {
            const operations = [{ type: "delete", key }];
            if (fileDescriptor?.blobKey) operations.push({ type: "delete", key: fileDescriptor.blobKey });
            await lease.renew();
            await lease.commit(operations);
          }
          this.#files.delete(normalized);
          this.#userFsFiles.delete(normalized);
          this.#userFsMeta.delete(normalized);
          this.#fifoStates.delete(normalized);
          if (existed) this.#recordAuditEvent("fs.unlink", session, {
            path: normalized, durable: this.#durableStore?.persistent === true
          });
          return existed;
        }, "write");
      }
      const rootPackageNode = this.#hasRootFsAccess(session) ? this.#rootPackageNode(normalized) : null;
      if (rootPackageNode?.type === "file") {
        const persisted = await this.#persistSystemFsUpdates(session,
          new Map([[normalized, { kind: "deleted" }]]));
        this.#recordAuditEvent("fs.root.package.unlink", session, {
          path: normalized, appId: rootPackageNode.record.id,
          distribution: rootPackageNode.record.distribution, ownerUid: rootPackageNode.record.ownerUid,
          durable: persisted.durable
        });
        return true;
      }
      if (normalized.startsWith("/users/") || normalized === "/") throw new KernelError("EISDIR");
      const meta = this.#userFsMeta.get(normalized);
      if (meta?.kind === "directory" || this.#systemPathHasChildren(normalized)) {
        throw new KernelError("EISDIR", "Use rmdir for directories");
      }
      const existed = this.#files.has(normalized) || this.#userFsMeta.has(normalized);
      if (!existed) return false;
      if (!this.#canWriteSystemPath(session, normalized)) throw new KernelError("EACCES");
      const persisted = await this.#persistSystemFsUpdates(session,
        new Map([[normalized, { kind: "deleted" }]]));
      this.#recordAuditEvent("fs.unlink", session, {
        path: normalized, durable: persisted.durable, rootProfile: true
      });
      return true;
    });
  }

  async resolve(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const userDataPath = this.#isUserDataPath(session, normalized);
    const inspect = async fsOwner => {
      const resolved = userDataPath ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
      const packageNode = this.#hasRootFsAccess(session) ? this.#rootPackageNode(resolved) : null;
      const type = packageNode?.type || (this.#files.has(resolved) || this.#userFsFiles.has(resolved)
        ? "file" : this.#userFsMeta.get(resolved)?.kind);
      if (!type && resolved !== this.#userDataRoot(fsOwner) && !this.#systemPathIsDirectory(resolved) &&
          ![...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(resolved + "/"))) {
        throw new KernelError("ENOENT");
      }
      return Object.freeze({ path: resolved, type: type || "directory" });
    };
    return userDataPath
      ? this.#withUserFsPathLease(session, normalized, (_lease, fsOwner) => inspect(fsOwner), "read")
      : inspect(session);
  }

  async #rootUserDirectoryEntries(session, directory) {
    if (!this.#hasRootFsAccess(session) || !this.#durableStore?.listKeys) return [];
    if (directory !== "/users" && !/^\/users\/[a-z0-9][a-z0-9._-]{0,63}(?:\/scoped(?:\/(?:user|system)(?:\/[a-z0-9][a-z0-9._-]{0,63}){0,2})?)?$/i.test(directory)) {
      return [];
    }

    const userMatch = directory.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})/i);
    const uid = userMatch?.[1] || null;
    const prefixes = uid
      ? ["fs/home/" + uid + "/", "fs/users/" + uid + "/"]
      : ["fs/home/", "fs/users/"];
    const keys = (await Promise.all(prefixes.map(prefix => this.#durableStore.listKeys(prefix))))
      .flat()
      .filter(key => !key.includes("/blobs/"));
    const children = new Map();
    const addPath = (path, type) => {
      if (!path.startsWith(directory + "/")) return;
      const rest = path.slice(directory.length + 1);
      if (!rest) return;
      const name = rest.split("/")[0];
      const immediate = !rest.includes("/");
      const childType = immediate ? type : "directory";
      const previous = children.get(name);
      children.set(name, { name, type: previous?.type === "directory" ? "directory" : childType });
    };

    for (const key of keys) {
      const record = await this.#durableStore.get(key);
      if (!record || typeof record.path !== "string" || typeof record.uid !== "string" ||
          !SAFE_ID.test(record.uid) || !Number.isFinite(record.modifiedAt)) continue;
      const homePath = "/users/" + record.uid + "/home";
      const isHome = record.appId === USER_HOME_OWNER_ID &&
        (record.path === homePath || record.path.startsWith(homePath + "/")) &&
        key.startsWith("fs/home/" + record.uid + "/");
      const identity = isHome ? null : parsePackageDataPath(record.path);
      const isAppData = Boolean(identity && identity.uid === record.uid &&
        identity.appId === record.appId && identity.distribution === record.distribution &&
        identity.ownerUid === record.ownerUid && this.#packageRecord(
          identity.appId, identity.ownerUid, identity.distribution
        ));
      if (!isHome && !isAppData) continue;
      if (record.schema === "user-file-v1") {
        // Root may encounter a legacy inline-content descriptor before its owner
        // opens that data root. Verify it here so the parent app/data directories
        // stay visible; the normal owner refresh migrates it to blob-backed v2.
        if (!(record.content instanceof Uint8Array) ||
            !Number.isSafeInteger(record.byteLength) || record.byteLength < 0 ||
            record.content.byteLength !== record.byteLength ||
            record.byteLength > 16 * 1024 * 1024 ||
            !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            await this.#verifyUserFileSeal(record) !== true ||
            key !== await this.#userFileKey(record.uid, record.appId, record.path)) continue;
        const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", record.content));
        const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        if (actual !== record.sha256) continue;
        addPath(record.path, "file");
      } else if (record.schema === "user-file-v2") {
        const blobPrefix = isHome
          ? "fs/home/" + record.uid + "/blobs/"
          : "fs/users/" + record.uid + "/" + identity.distribution + "/" +
            identity.ownerUid + "/" + identity.appId + "/blobs/";
        if (!Number.isSafeInteger(record.byteLength) || record.byteLength < 0 ||
            record.byteLength > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
            typeof record.blobKey !== "string" || !record.blobKey.startsWith(blobPrefix) ||
            await this.#verifyUserFileSeal(record) !== true ||
            key !== await this.#userFileKey(record.uid, record.appId, record.path)) continue;
        addPath(record.path, "file");
      } else if (record.schema === "user-fs-node-v1") {
        if (!["directory", "symlink", "fifo"].includes(record.kind) ||
            await this.#verifyUserFsNodeSeal(record) !== true ||
            key !== await this.#userFileKey(record.uid, record.appId, record.path)) continue;
        addPath(record.path, record.kind);
      }
    }

    if (directory === "/users") {
      // A user mount is represented while at least one signed/owned home or
      // app-data descriptor exists. Directory names are derived from record
      // identity, never from arbitrary caller input.
      for (const key of keys) {
        const match = key.match(/^fs\/(?:home|users)\/([a-z0-9][a-z0-9._-]{0,63})\//i);
        if (!match) continue;
        const name = match[1];
        if (!children.has(name)) children.set(name, { name, type: "directory" });
      }
    } else if (/^\/users\/[^/]+$/i.test(directory)) {
      const hasHome = keys.some(key => key.startsWith("fs/home/"));
      const hasApps = keys.some(key => key.startsWith("fs/users/"));
      if (hasHome) children.set("home", { name: "home", type: "directory" });
      if (hasApps) children.set("scoped", { name: "scoped", type: "directory" });
    }

    return [...children.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }

  async list(session, path) {
    const normalized = this.#authorizePath(session, path, "read");
    await this.ready;
    const userDataPath = this.#isUserDataPath(session, normalized);
    const enumerate = async fsOwner => {
      const directory = userDataPath ? await this.#resolveUserPath(fsOwner, normalized) : normalized;
      const prefix = directory === "/" ? "/" : directory + "/";
      const children = new Map();
      const rootAccess = this.#hasRootFsAccess(session);
      for (const mount of ROOT_VFS_MOUNT_PATHS) {
        const separator = mount.lastIndexOf("/");
        const parent = mount.slice(0, separator) || "/";
        if (parent !== directory) continue;
        const name = mount.slice(separator + 1);
        if (!name) continue;
        if (!rootAccess && directory === "/" &&
            ["users", "security", "dom", "vdom", "system", "packages"].includes(name)) continue;
        if (!rootAccess && directory === "/tmp" && ["scoped", "dom", "vdom"].includes(name)) continue;
        if (!rootAccess && directory === "/cache" && ["scoped", "raw"].includes(name)) continue;
        children.set(name, { name, type: "directory" });
      }
      for (const candidate of [...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()]) {
        if (!candidate.startsWith(prefix) || candidate === directory) continue;
        const rest = candidate.slice(prefix.length);
        const name = rest.split("/")[0];
        if (!name) continue;
        // Only a confirmed Root session may enumerate the global user, VDOM,
        // package and process-private mount entries. Other profiles retain the
        // deliberately narrow system-root view.
        if (!rootAccess && directory === "/" && ["users", "security", "dom", "vdom", "system", "packages"].includes(name)) continue;
        if (!rootAccess && directory === "/tmp" && ["scoped", "dom", "vdom"].includes(name)) continue;
        if (!rootAccess && directory === "/cache" && ["scoped", "raw"].includes(name)) continue;
        const immediate = !rest.includes("/");
        const type = immediate ? (this.#userFsMeta.get(candidate)?.kind || "file") : "directory";
        children.set(name, { name, type });
      }
      if (rootAccess) {
        if (directory === "/") children.set("users", { name: "users", type: "directory" });
        for (const item of this.#rootPackageDirectoryEntries(session, directory)) {
          const existing = children.get(item.name);
          children.set(item.name, existing?.type === "directory" ? existing : item);
        }
        for (const item of await this.#rootUserDirectoryEntries(session, directory)) {
          const existing = children.get(item.name);
          children.set(item.name, existing?.type === "directory" ? existing : item);
        }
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
      const packageNode = this.#hasRootFsAccess(session) ? this.#rootPackageNode(resolved) : null;
      if (packageNode?.type === "file") {
        return Object.freeze({ path: resolved, type: "file", size: packageNode.size });
      }
      const special = this.#userFsMeta.get(resolved);
      if (this.#userFsFiles.has(resolved)) {
        return Object.freeze({ path: resolved, type: "file", size: this.#userFsFiles.get(resolved).byteLength,
          versionId: await this.#fileVersionId(resolved, fsOwner) });
      }
      if (this.#files.has(resolved)) {
        return Object.freeze({ path: resolved, type: "file", size: this.#files.get(resolved).byteLength,
          versionId: await this.#fileVersionId(resolved, fsOwner) });
      }
      if (special) {
        return Object.freeze({
          path: resolved, type: special.kind,
          size: special.kind === "symlink" ? encoder.encode(special.target).byteLength :
            special.kind === "fifo" ? this.#fifoStates.get(resolved)?.queuedBytes || 0 : 0
        });
      }
      const prefix = resolved === "/" ? "/" : resolved + "/";
      const rootMetadataChildren = this.#hasRootFsAccess(session)
        ? await this.#rootUserDirectoryEntries(session, resolved) : [];
      if (this.#systemPathIsDirectory(resolved) || resolved === this.#userDataRoot(fsOwner) ||
          rootMetadataChildren.length > 0 ||
          [...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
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
      const packageNode = this.#hasRootFsAccess(session) ? this.#rootPackageNode(normalized) : null;
      if (packageNode) return Object.freeze({
        path: normalized, type: packageNode.type, size: packageNode.size
      });
      const special = this.#userFsMeta.get(normalized);
      if (special) return Object.freeze({
        path: normalized, type: special.kind,
        size: special.kind === "symlink" ? encoder.encode(special.target).byteLength : 0
      });
      if (this.#userFsFiles.has(normalized)) return Object.freeze({
        path: normalized, type: "file", size: this.#userFsFiles.get(normalized).byteLength
      });
      if (this.#files.has(normalized)) return Object.freeze({
        path: normalized, type: "file", size: this.#files.get(normalized).byteLength
      });
      const prefix = normalized + "/";
      if (normalized === this.#userDataRoot(fsOwner) || this.#systemPathIsDirectory(normalized) ||
          [...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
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
      if (!owner) {
        if (!this.#canWriteSystemPath(session, normalized)) throw new KernelError("EACCES");
        if (normalized === "/") throw new KernelError("EEXIST");
        const parts = normalized.split("/").filter(Boolean);
        const created = [];
        let cursor = "";
        for (let index = 0; index < parts.length; index++) {
          cursor += "/" + parts[index];
          const meta = this.#userFsMeta.get(cursor);
          const isFile = this.#files.has(cursor);
          const isDirectory = !isFile && (meta?.kind === "directory" || this.#systemPathHasChildren(cursor));
          if (isFile || (meta && meta.kind !== "directory")) {
            throw new KernelError(index === parts.length - 1 ? "EEXIST" : "ENOTDIR");
          }
          if (isDirectory) {
            if (index === parts.length - 1 && !recursive) throw new KernelError("EEXIST");
            continue;
          }
          if (index !== parts.length - 1 && !recursive) {
            throw new KernelError("ENOENT", "Parent directory does not exist");
          }
          created.push(cursor);
        }
        if (!created.length) return false;
        const updates = new Map(created.map(directory => [directory, { kind: "directory" }]));
        const persisted = await this.#persistSystemFsUpdates(session, updates);
        this.#recordAuditEvent("fs.mkdir", session, {
          path: normalized, recursive, rootProfile: true, durable: persisted.durable
        });
        return true;
      }
      if (!this.#isDurableUserFilePath(normalized, owner)) throw new KernelError("EACCES");
      return this.#withUserFsPathLease(session, normalized, async (lease, fsOwner) => {
        if (this.#files.has(normalized) || this.#userFsFiles.has(normalized) || this.#userFsMeta.has(normalized)) {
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
          if (this.#files.has(cursor) || this.#userFsFiles.has(cursor) || existing && existing.kind !== "directory") throw new KernelError("ENOTDIR");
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
          operations.push({ type: "put", key: await this.#userFileKey(this.#userStorageUid(fsOwner), fsOwner.appId, item), value: record });
        }
        const currentNodeKeys = (await this.#durableStore.listKeys(this.#userFsStoragePrefix(fsOwner)))
          .filter(key => !key.startsWith(this.#userFsBlobPrefix(fsOwner)));
        if (currentNodeKeys.length + operations.length > 1024) throw new KernelError("EDQUOT", "User filesystem node quota exceeded");
        await lease.renew();
        await lease.commit(operations);
        for (const [item, record] of records) this.#userFsMeta.set(item, {
          kind: "directory", target: null, modifiedAt: record.modifiedAt
        });
        this.#recordAuditEvent("fs.mkdir", session, { path: normalized, recursive });
        return true;
      }, "write");
    });
  }

  async rmdir(session, path) {
    return this.#withGate(async () => {
      await this.ready;
      const normalized = this.#authorizePath(session, path, "write");
      const owner = this.#userFsOwnerSession(session, normalized);
      if (!owner) {
        if (!this.#canWriteSystemPath(session, normalized)) throw new KernelError("EACCES");
        if (normalized === "/") throw new KernelError("EBUSY");
        if (!this.#systemPathIsDirectory(normalized)) throw new KernelError("ENOTDIR");
        if (this.#systemPathHasChildren(normalized)) throw new KernelError("ENOTEMPTY");
        const persisted = await this.#persistSystemFsUpdates(session,
          new Map([[normalized, { kind: "deleted" }]]));
        this.#recordAuditEvent("fs.rmdir", session, {
          path: normalized, rootProfile: true, durable: persisted.durable
        });
        return true;
      }
      if (normalized === this.#userDataRoot(owner) || !this.#isDurableUserFilePath(normalized, owner)) {
        throw new KernelError("EACCES");
      }
      return this.#withUserFsPathLease(session, normalized, async (lease, fsOwner) => {
        if (this.#userFsMeta.get(normalized)?.kind !== "directory") throw new KernelError("ENOTDIR");
        const prefix = normalized + "/";
        if ([...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()].some(item => item.startsWith(prefix))) {
          throw new KernelError("ENOTEMPTY");
        }
        await lease.renew();
        await lease.commit([{ type: "delete", key: await this.#userFileKey(this.#userStorageUid(fsOwner), fsOwner.appId, normalized) }]);
        this.#userFsMeta.delete(normalized);
        this.#recordAuditEvent("fs.rmdir", session, { path: normalized });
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
        if (this.#files.has(link) || this.#userFsFiles.has(link) || this.#userFsMeta.has(link)) throw new KernelError("EEXIST");
        const operations = [];
        const pending = new Map();
        await this.#ensureUserDirectories(fsOwner, link, operations, pending);
        const linkTarget = target.startsWith("/") ? absolute : target;
        const record = await this.#makeUserFsNodeRecord("symlink", fsOwner.uid, fsOwner.appId, link, linkTarget);
        operations.push({ type: "put", key: await this.#userFileKey(this.#userStorageUid(fsOwner), fsOwner.appId, link), value: record });
        const currentNodeKeys = (await this.#durableStore.listKeys(this.#userFsStoragePrefix(fsOwner)))
          .filter(key => !key.startsWith(this.#userFsBlobPrefix(fsOwner)));
        if (currentNodeKeys.length + operations.filter(item => item.type === "put").length > 1024) {
          throw new KernelError("EDQUOT", "User filesystem node quota exceeded");
        }
        await lease.renew();
        await lease.commit(operations);
        for (const [directory, dirRecord] of pending) this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: dirRecord.modifiedAt
        });
        this.#userFsMeta.set(link, { kind: "symlink", target: linkTarget, modifiedAt: record.modifiedAt });
        this.#recordAuditEvent("fs.symlink", session, { path: link, target: linkTarget });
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
        if (this.#files.has(normalized) || this.#userFsFiles.has(normalized) || this.#userFsMeta.has(normalized)) throw new KernelError("EEXIST");
        const operations = [];
        const pending = new Map();
        await this.#ensureUserDirectories(fsOwner, normalized, operations, pending);
        const record = await this.#makeUserFsNodeRecord("fifo", fsOwner.uid, fsOwner.appId, normalized);
        operations.push({ type: "put", key: await this.#userFileKey(this.#userStorageUid(fsOwner), fsOwner.appId, normalized), value: record });
        const currentNodeKeys = (await this.#durableStore.listKeys(this.#userFsStoragePrefix(fsOwner)))
          .filter(key => !key.startsWith(this.#userFsBlobPrefix(fsOwner)));
        if (currentNodeKeys.length + operations.filter(item => item.type === "put").length > 1024) {
          throw new KernelError("EDQUOT", "User filesystem node quota exceeded");
        }
        await lease.renew();
        await lease.commit(operations);
        for (const [directory, dirRecord] of pending) this.#userFsMeta.set(directory, {
          kind: "directory", target: null, modifiedAt: dirRecord.modifiedAt
        });
        this.#userFsMeta.set(normalized, { kind: "fifo", target: null, modifiedAt: record.modifiedAt });
        this.#fifoStates.set(normalized, { queue: [], queuedBytes: 0, readers: 0, writers: 0 });
        this.#recordAuditEvent("fs.mkfifo", session, { path: normalized, durableMetadata: this.#durableStore.persistent === true });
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
    const movingVolatile = [...this.#files.entries()].filter(([path]) =>
      path === source || path.startsWith(source + "/")
    );
    const movingFiles = [...this.#userFsFiles.entries()].filter(([path]) =>
      path === source || path.startsWith(source + "/")
    );
    const movingMeta = [...this.#userFsMeta.entries()].filter(([path]) =>
      path === source || path.startsWith(source + "/")
    );
    if (!movingVolatile.length && !movingFiles.length && !movingMeta.length) throw new KernelError("ENOENT");
    if ([...this.#files.keys(), ...this.#userFsFiles.keys(), ...this.#userFsMeta.keys()].some(path =>
        path === destination || path.startsWith(destination + "/"))) {
      throw new KernelError("EEXIST");
    }

    const volatileReplacements = movingVolatile.map(([path, value]) => [destination + path.slice(source.length), value]);
    const fileReplacements = movingFiles.map(([path, descriptor]) => [destination + path.slice(source.length), descriptor]);
    const metaReplacements = movingMeta.map(([path, node]) => [destination + path.slice(source.length), node]);
    const allPaths = [
      ...movingVolatile.map(([path]) => path), ...movingFiles.map(([path]) => path),
      ...movingMeta.map(([path]) => path),
      ...volatileReplacements.map(([path]) => path), ...fileReplacements.map(([path]) => path),
      ...metaReplacements.map(([path]) => path)
    ];
    if (allPaths.some(path => !this.#isDurableUserFilePath(path, storageSession))) {
      throw new KernelError("EXDEV", "Durable rename must remain inside this app's user data tree");
    }

    const ownerPrefix = this.#userFsStoragePrefix(storageSession);
    const blobPrefix = ownerPrefix + "blobs/";
    const existingKeys = (await this.#durableStore.listKeys(ownerPrefix))
      .filter(key => !key.startsWith(blobPrefix));
    if (existingKeys.length > 1024) throw new KernelError("EDQUOT");
    const movedPaths = [
      ...movingVolatile.map(([path]) => path), ...movingFiles.map(([path]) => path),
      ...movingMeta.map(([path]) => path)
    ];
    const movingKeys = new Set();
    const operations = [];
    for (const oldPath of movedPaths) {
      const oldKey = await this.#userFileKey(this.#userStorageUid(storageSession), storageSession.appId, oldPath);
      movingKeys.add(oldKey);
      operations.push({ type: "delete", key: oldKey });
    }

    const rootPrefix = this.#userDataRoot(storageSession) + "/";
    const descriptors = [...this.#userFsFiles.entries()]
      .filter(([path]) => path.startsWith(rootPrefix)).map(([, item]) => item);
    const totalBytes = descriptors.reduce((sum, item) => sum + item.byteLength, 0);
    const movedBytes = movingFiles.reduce((sum, [, item]) => sum + item.byteLength, 0) +
      movingVolatile.reduce((sum, [, value]) => sum + value.byteLength, 0);
    if (totalBytes > 64 * 1024 * 1024 || totalBytes - movingFiles.reduce((sum, [, item]) => sum + item.byteLength, 0) +
        movedBytes > 64 * 1024 * 1024) {
      throw new KernelError("EDQUOT", "Durable rename exceeds user data quota");
    }

    const pending = new Map();
    await this.#ensureUserDirectories(storageSession, destination, operations, pending);
    const newMetadataCount = fileReplacements.length + metaReplacements.length + volatileReplacements.length + pending.size;
    const projectedCount = existingKeys.length - movingKeys.size + newMetadataCount;
    if (projectedCount > 1024 || operations.length + newMetadataCount > 10000) {
      throw new KernelError("EDQUOT", "Durable rename exceeds user filesystem node quota");
    }

    for (const [newPath, descriptor] of fileReplacements) {
      const identity = storageSession.appId === USER_HOME_OWNER_ID ? null : parsePackageDataPath(newPath);
      const record = {
        schema: "user-file-v2", uid: this.#userStorageUid(storageSession), appId: storageSession.appId,
        ...(identity ? { distribution: identity.distribution, ownerUid: identity.ownerUid } : {}),
        path: newPath,
        byteLength: descriptor.byteLength,
        sha256: descriptor.sha256,
        blobKey: descriptor.blobKey,
        modifiedAt: Date.now()
      };
      record.seal = await this.#userFileSeal(record);
      operations.push({
        type: "put",
        key: await this.#userFileKey(this.#userStorageUid(storageSession), storageSession.appId, newPath),
        value: record
      });
    }
    for (const [newPath, node] of metaReplacements) {
      const record = await this.#makeUserFsNodeRecord(node.kind, this.#userStorageUid(storageSession), storageSession.appId, newPath, node.target);
      operations.push({
        type: "put",
        key: await this.#userFileKey(this.#userStorageUid(storageSession), storageSession.appId, newPath),
        value: record
      });
    }
    for (const [newPath, value] of volatileReplacements) {
      const { record, content } = await this.#makeUserFileRecord(
        this.#userStorageUid(storageSession), storageSession.appId, newPath, value
      );
      operations.push({ type: "put", key: record.blobKey, value: content });
      operations.push({
        type: "put",
        key: await this.#userFileKey(this.#userStorageUid(storageSession), storageSession.appId, newPath),
        value: record
      });
      fileReplacements.push([newPath, {
        kind: "file", byteLength: record.byteLength, sha256: record.sha256,
        blobKey: record.blobKey, modifiedAt: record.modifiedAt
      }]);
    }
    await lease.renew();
    await lease.commit(operations);
    for (const [directory, record] of pending) {
      this.#userFsMeta.set(directory, { kind: "directory", target: null, modifiedAt: record.modifiedAt });
    }
    for (const [path] of movingVolatile) this.#files.delete(path);
    for (const [path] of movingFiles) this.#userFsFiles.delete(path);
    for (const [path] of movingMeta) this.#userFsMeta.delete(path);
    for (const [path, value] of volatileReplacements) this.#files.set(path, value);
    for (const [path, descriptor] of fileReplacements) this.#userFsFiles.set(path, descriptor);
    for (const [path, node] of metaReplacements) this.#userFsMeta.set(path, node);
    for (const [oldPath] of movingMeta) {
      const newPath = destination + oldPath.slice(source.length);
      const state = this.#fifoStates.get(oldPath);
      if (state) {
        this.#fifoStates.delete(oldPath);
        this.#fifoStates.set(newPath, state);
      }
    }
    this.#recordAuditEvent("fs.rename", callerSession, {
      from: source, to: destination,
      entries: movingVolatile.length + movingFiles.length + movingMeta.length,
      durable: this.#durableStore.persistent === true
    });
    return { moved: movingVolatile.length + movingFiles.length + movingMeta.length };
  }

  async rename(session, from, to) {
    return this.#withGate(async () => {
      await this.ready;
      const source = this.#authorizePath(session, from, "write");
      const destination = this.#authorizePath(session, to, "write");
      if (source === destination) return { moved: 0 };
      const rootAccess = this.#hasRootSystemAccess(session);
      const systemWriteAccess = !rootAccess &&
        source.split("/")[1] === destination.split("/")[1] &&
        this.#hasSystemFilesystemAccess(session, source, "write") &&
        this.#hasSystemFilesystemAccess(session, destination, "write");
      const systemMutationAccess = rootAccess || systemWriteAccess;
      if (source === "/" || destination === "/") throw new KernelError("EBUSY");
      if (source.split("/")[1] !== destination.split("/")[1] && !systemMutationAccess) throw new KernelError("EXDEV");
      const sourcePackageNode = rootAccess ? this.#rootPackageNode(source) : null;
      if (sourcePackageNode?.type === "file") {
        if (this.#rootPackageNode(destination) || this.#files.has(destination) ||
            this.#userFsMeta.has(destination) || this.#systemPathHasChildren(destination)) {
          throw new KernelError("EEXIST");
        }
        const destinationParent = destination.slice(0, destination.lastIndexOf("/")) || "/";
        if (!this.#systemPathIsDirectory(destinationParent)) {
          throw new KernelError(this.#files.has(destinationParent) ? "ENOTDIR" : "ENOENT");
        }
        if (!this.#canWriteSystemPath(session, destination)) throw new KernelError("EACCES");
        const content = this.#systemFsOverrides.has(source)
          ? await this.#readSystemFsFileForCompare(source)
          : await this.#readInstalledBapPackageFile(sourcePackageNode.record, sourcePackageNode.relative);
        const persisted = await this.#persistSystemFsUpdates(session, new Map([
          [source, { kind: "deleted" }],
          [destination, { kind: "file", content }]
        ]));
        this.#recordAuditEvent("fs.root.package.rename", session, {
          from: source, to: destination, appId: sourcePackageNode.record.id,
          distribution: sourcePackageNode.record.distribution,
          ownerUid: sourcePackageNode.record.ownerUid, durable: persisted.durable
        });
        return { moved: 1 };
      }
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
      if (systemMutationAccess) {
        if (destination.startsWith(source + "/")) throw new KernelError("EINVAL", "Cannot move a directory into itself");
        const sourceDirectory = this.#systemPathIsDirectory(source);
        const movingFiles = [...this.#files.entries()].filter(([path]) =>
          path === source || path.startsWith(source + "/")
        );
        const movingMeta = [...this.#userFsMeta.entries()].filter(([path]) =>
          path === source || path.startsWith(source + "/")
        );
        if (!movingFiles.length && !movingMeta.length && !sourceDirectory) throw new KernelError("ENOENT");
        if (this.#files.has(destination) || this.#userFsMeta.has(destination) ||
            this.#systemPathHasChildren(destination)) throw new KernelError("EEXIST");
        const destinationParent = destination.slice(0, destination.lastIndexOf("/")) || "/";
        if (!this.#systemPathIsDirectory(destinationParent)) {
          throw new KernelError(this.#files.has(destinationParent) ? "ENOTDIR" : "ENOENT");
        }
        if (sourceDirectory && !movingMeta.some(([path]) => path === source)) {
          movingMeta.unshift([source, { kind: "directory", target: null, modifiedAt: Date.now() }]);
        }
        const updates = new Map([[source, { kind: "deleted" }]]);
        for (const [path, value] of movingFiles) {
          updates.set(path, { kind: "deleted" });
          updates.set(destination + path.slice(source.length), { kind: "file", content: value });
        }
        for (const [path, value] of movingMeta) {
          updates.set(path, { kind: "deleted" });
          if (value.kind === "directory") {
            updates.set(destination + path.slice(source.length), { kind: "directory" });
          }
        }
        if (sourceDirectory) updates.set(destination, { kind: "directory" });
        const persisted = await this.#persistSystemFsUpdates(session, updates);
        const fifoState = this.#fifoStates.get(source);
        if (fifoState) {
          this.#fifoStates.delete(source);
          this.#fifoStates.set(destination, fifoState);
        }
        const moved = movingFiles.length + movingMeta.length;
        this.#recordAuditEvent("fs.rename", session, {
          from: source, to: destination, entries: moved, durable: persisted.durable,
          rootProfile: rootAccess, systemPackageGrant: systemWriteAccess
        });
        return { moved };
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
      this.#recordAuditEvent("fs.rename", session, { from: source, to: destination, entries: moving.length, durable: false });
      return { moved: moving.length };
    });
  }

  async fsync(session, path) {
    await this.ready;
    const normalized = this.#authorizePath(session, path, "read");
    const userDataPath = this.#isUserDataPath(session, normalized);
    const inspect = async fsOwner => {
      // User-file records may live only in the durable adapter after a cold
      // recovery; the in-memory maps are caches, not the authoritative index.
      // Resolve the exact owner-scoped record before deciding a path is absent.
      let durableRecord = null;
      if (userDataPath && this.#durableStore?.get) {
        const key = await this.#userFileKey(
          this.#userStorageUid(fsOwner), fsOwner.appId, normalized
        );
        durableRecord = await this.#durableStore.get(key);
      }
      const durableExists = durableRecord?.path === normalized && (
        durableRecord.schema === "user-file-v2" && await this.#verifyUserFileSeal(durableRecord) === true ||
        durableRecord.schema === "user-fs-node-v1" && await this.#verifyUserFsNodeSeal(durableRecord) === true
      );
      const exists = durableExists || this.#files.has(normalized) || this.#userFsMeta.has(normalized) ||
        normalized === this.#userDataRoot(fsOwner) ||
        [...this.#files.keys(), ...this.#userFsMeta.keys()].some(key => key.startsWith(normalized + "/"));
      if (!exists) throw new KernelError("ENOENT");
      let durablePath = userDataPath && this.#durableStore?.persistent === true;
      if (!userDataPath && this.#isSystemFsPersistablePath(normalized) &&
          this.#durableStore?.persistent === true && this.#durableStore?.get) {
        const record = await this.#durableStore.get(await this.#systemFsStorageKey(normalized));
        durablePath = record?.path === normalized && await this.#verifySystemFsRecord(record) === true;
      }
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
    } else if (owner && (owner.appId !== session.appId ||
        owner.packageDistribution !== session.packageDistribution || owner.packageOwnerUid !== session.packageOwnerUid)) {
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
      if (this.#sessions.has(session)) this.#recordAuditEvent("fd.access_denied", session, { fd, operation: "read", code: "ESTALE" });
      throw new KernelError("ESTALE", "FD does not belong to this session");
    }
    // Route every FD read through the normal syscall so permission revocation,
    // owner revalidation and durable leases apply after open as well.
    return this.readFile(session, entry.path);
  }

  async writeFd(session, fd, value) {
    const entry = this.#fds.get(fd);
    if (!entry || entry.session !== session || entry.sessionEpoch !== session.sessionEpoch || entry.mode !== "write") {
      if (this.#sessions.has(session)) this.#recordAuditEvent("fd.access_denied", session, { fd, operation: "write", code: "ESTALE" });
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
        this.#recordAuditEvent("permission.expire", item.session, {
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

  requestGrant(session, capability, scope = {}, requestOptions = {}) {
    this.#assertSession(session);
    if (!requestOptions || typeof requestOptions !== "object" || Array.isArray(requestOptions) ||
        Object.keys(requestOptions).some(key => key !== "presentation")) {
      throw new KernelError("EINVAL", "Permission request options are malformed");
    }
    const presentation = requestOptions.presentation ?? "window";
    if (presentation !== "window" && presentation !== "fullscreen") {
      throw new KernelError("EINVAL", "Permission request presentation must be window or fullscreen");
    }
    if (this.#hasRootFsAccess(session)) {
      this.#recordAuditEvent("permission.root_implicit", session, { capability });
      return { status: "granted", capability, implicit: true };
    }
    const now = this.#refreshPendingPermissionRequests();
    const app = this.#packageRecord(session.appId, session.packageOwnerUid, session.packageDistribution) || null;
    const legacySystemCapability = [
      "audio.out.speaker", "fs.io.transform", "network.configure",
      "system-api.graph.execute", "system-api.objects.global.read",
      "system-api.objects.global.write"
    ].includes(capability);
    if (!legacySystemCapability && !REQUESTABLE_PERMISSION_IDS.includes(capability)) {
      const permission = findAppPermission(capability);
      const reason = permission?.systemOnly === true ? "system_only" : "unknown_or_unsupported";
      this.#recordAuditEvent("permission.reject", session, { capability, reason });
      throw new KernelError("EACCES", permission?.systemOnly === true
        ? "Capability " + String(capability) + " is system-only and unavailable to User or Privileged apps"
        : "Unknown or unsupported capability: " + String(capability));
    }
    if (presentation === "fullscreen" && !this.hasGrant(session, "ui.dialog.fullscreen")) {
      this.#recordAuditEvent("permission.reject", session, {
        capability,
        reason: "fullscreen_dialog_permission_missing",
        requiredCapability: "ui.dialog.fullscreen"
      });
      throw new KernelError("EACCES",
        "Fullscreen permission prompts require the ui.dialog.fullscreen permission");
    }
    if (PRIVILEGED_PERMISSION_IDS.includes(capability) &&
        !permissionAllowedForSession(session, app, capability)) {
      const activeLevel = app?.privilegeLevel || session.packagePrivilegeLevel || "normal";
      const permission = findAppPermission(capability);
      const systemOnly = permission?.systemAppOnly === true && !isSystemPackageRecord(app);
      this.#recordAuditEvent("permission.reject", session, {
        capability, reason: systemOnly ? "system_app_only" : "privileged_profile_required",
        privilegeLevel: activeLevel
      });
      throw new KernelError("EACCES", systemOnly
        ? "Capability " + capability + " may only be requested by a trusted System application"
        : "Capability " + capability + " requires the Privileged or Root profile; this package is " + activeLevel);
    }
    const dynamicProcessPermission = capability === "process.detached.multiple";
    if (app && (!Array.isArray(app.requested) ||
        (!app.requested.includes(capability) && !dynamicProcessPermission) ||
        !permissionAllowedForApp(app, capability))) {
      this.#recordAuditEvent("permission.reject", session, {
        capability, reason: "capability_not_declared_by_installed_app"
      });
      throw new KernelError("EACCES", "Installed application did not declare this permission in its signed manifest");
    }
    if (scope?.all === true) {
      throw new KernelError("EACCES", "Wildcard permission scopes are reserved for explicitly confirmed elevated installation");
    }
    const normalizedScope = normalizeGrantScope(capability, scope);
    this.#assertPermissionTarget(normalizedScope, this.#userStorageUid(session), this.#hasRootFsAccess(session));
    const principal = principalKey(session) + ":" + capability;
    const scopeKey = JSON.stringify(normalizedScope);
    const key = principal + ":" + scopeKey;
    if (this.#grants.has(key)) return { status: "granted", capability };
    const pending = [...this.#pending.values()].find(item => item.key === key && item.status === "pending");
    if (pending) return {
      status: "pending", requestId: pending.id, capability,
      presentation: pending.presentation || "window"
    };
    const openRequests = [...this.#pending.values()].filter(item => item.status === "pending");
    const principalRequests = openRequests.filter(item =>
      item.session?.appId === session.appId && item.session?.uid === session.uid
    ).length;
    if (principalRequests >= MAX_PENDING_PERMISSION_REQUESTS_PER_APP ||
        openRequests.length >= MAX_PENDING_PERMISSION_REQUESTS_GLOBAL) {
      this.#recordAuditEvent("permission.reject", session, {
        capability,
        reason: principalRequests >= MAX_PENDING_PERMISSION_REQUESTS_PER_APP
          ? "per_app_pending_limit" : "global_pending_limit"
      });
      throw new KernelError("EBUSY", "Permission request queue is full; resolve an existing request first");
    }
    const id = "perm-" + this.#randomId();
    this.#pending.set(id, {
      id, key, principal, session, capability, scope: normalizedScope, presentation,
      status: "pending", requestedAt: now, expiresAt: now + PERMISSION_REQUEST_TTL_MS
    });
    this.#recordAuditEvent("permission.request", session, {
      capability, scope: normalizedScope, presentation
    });
    return { status: "pending", requestId: id, capability, presentation };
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

  hasRootAuthority(session) {
    this.#assertSession(session);
    return this.#hasRootFsAccess(session);
  }

  hasGrant(session, capability, requestedScope = {}) {
    this.#assertSession(session);
    if (this.#hasRootFsAccess(session)) return true;
    // The app-local input stream is confined by the opaque-origin sandbox iframe.
    // It is a baseline window capability, not a grant to observe/control other apps.
    if (capability === "input.events") {
      return true;
    }
    const principal = principalKey(session) + ":" + capability;
    for (const [key, grant] of this.#grants) {
      if (!key.startsWith(principal + ":")) continue;
      if (grant.scope?.all === true && capability !== "application.screen.embed") return true;
      if (capability === "application.screen.embed") {
        if (grant.scope.targetAppId !== requestedScope?.targetAppId ||
            grant.scope.targetDistribution !== requestedScope?.targetDistribution ||
            grant.scope.targetOwnerUid !== requestedScope?.targetOwnerUid ||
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
      if (requestedScope.targetDistribution !== undefined && grant.scope.targetDistribution !== requestedScope.targetDistribution) continue;
      if (requestedScope.targetOwnerUid !== undefined && grant.scope.targetOwnerUid !== requestedScope.targetOwnerUid) continue;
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
        this.#recordAuditEvent("graph.object.read_denied", session, { scope, name });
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
        this.#recordAuditEvent("graph.object.write_denied", session, { scope, name });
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
    this.#recordAuditEvent("graph.object.write", session, { scope, name, scopeId: scope === "local" ? scopeId : null });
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
        this.#recordAuditEvent("graph.object.delete_denied", session, { scope, name });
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
    if (removed) this.#recordAuditEvent("graph.object.delete", session, { scope, name, scopeId: scope === "local" ? scopeId : null });
    return removed;
  }

  async revokeGrant(session, capability) {
    this.#assertSession(session);
    await this.#grantRecoveryPromise;
    this.#assertAuditJournalHealthy();
    const app = this.#packageRecord(session.appId, session.uid, session.packageDistribution);
    if (!app) throw new KernelError("ENOENT", "Application package identity is not installed");
    const identity = normalizePackageIdentity(app);
    return this.#withDurableLease(this.#packageLockKey(identity), async lease => this.#withGate(async () => {
      const refreshed = await this.#refreshInstalledApp(session.appId, session.packageOwnerUid, session.packageDistribution);
      if (!refreshed || packageRegistryKey(refreshed) !== packageRegistryKey(identity)) {
        throw new KernelError("ESTALE", "Package identity changed before grant revocation");
      }
      this.#assertAuditJournalHealthy();
      const grantKey = this.#grantStorageKey(session.uid, session.appId, capability, refreshed);
      if (this.#durableStore) {
        await lease.renew();
        await lease.commit([{ type: "delete", key: grantKey }]);
      }
      const prefix = principalKey(session) + ":" + capability + ":";
      let revoked = false;
      for (const key of [...this.#grants.keys()]) {
        if (key.startsWith(prefix)) revoked = this.#grants.delete(key) || revoked;
      }
      this.#recordAuditEvent("permission.revoke", session, { capability, revoked });
      return revoked;
    }), 5000);
  }

  async commitWithCapability(session, capability, commit, scope = {}) {
    return this.#withGate(async () => {
      this.#assertSession(session);
      if (!this.hasGrant(session, capability, scope)) {
        this.#recordAuditEvent("authorization.denied", session, { capability, scope, reason: "revoked_before_commit" });
        throw new KernelError("EACCES", "Capability revoked before commit");
      }
      const result = await commit();
      this.#recordAuditEvent("operation.commit", session, { capability, scope });
      return result;
    });
  }

  async _decideFromTrustedUI(authority, requestId, approved, scopeOverride = undefined) {
    if (authority !== UI_AUTHORITY) throw new KernelError("EACCES", "Trusted UI authority required");
    this.#refreshPendingPermissionRequests();
    const initial = this.#pending.get(requestId);
    if (!initial) throw new KernelError("ESTALE", "Permission request expired");
    const appId = initial.session?.appId;
    const session = initial.session;
    if (!SAFE_ID.test(appId || "") || !session) throw new KernelError("ESTALE", "Permission request has no valid app session");
    await this.#grantRecoveryPromise;
    this.#assertAuditJournalHealthy();
    const initialApp = await this.#refreshInstalledAppForPermissionDecision(
      appId, session.uid, session.packageDistribution
    );
    if (!initialApp) throw new KernelError("ENOENT", "Application was uninstalled before permission decision");
    const identity = normalizePackageIdentity(initialApp);
    return this.#withDurableLease(this.#packageLockKey(identity), async lease => this.#withGate(async () => {
      this.#refreshPendingPermissionRequests();
      const item = this.#pending.get(requestId);
      if (!item || item.session !== session) throw new KernelError("ESTALE", "Permission request expired");
      const app = await this.#refreshInstalledAppForPermissionDecision(appId, session.uid, session.packageDistribution);
      if (!app || packageRegistryKey(app) !== packageRegistryKey(identity)) {
        throw new KernelError("ENOENT", "Application was uninstalled or moved before permission decision");
      }
      const dynamicProcessPermission = item.capability === "process.detached.multiple";
      // A package can be replaced by another Kernel runtime between the user
      // seeing a prompt and approving it. The refresh above intentionally
      // invalidates sessions and marks their pending requests denied. Preserve
      // the more useful security result when that exact update removed the
      // requested capability instead of collapsing it into a generic ESTALE.
      if (item.status !== "pending") {
        if (approved && item.status === "denied" &&
            !app.requested.includes(item.capability) && !dynamicProcessPermission) {
          this.#recordAuditEvent("permission.reject", item.session, {
            capability: item.capability, reason: "capability_removed_by_update"
          });
          throw new KernelError("EACCES", "Updated application no longer requests this permission");
        }
        throw new KernelError("ESTALE", "Permission request is no longer pending");
      }
      if (approved && ((!app.requested.includes(item.capability) && !dynamicProcessPermission) ||
          !permissionAllowedForSession(item.session, app, item.capability) && !APP_PERMISSION_IDS.includes(item.capability))) {
        item.status = "denied";
        this.#recordAuditEvent("permission.reject", item.session, {
          capability: item.capability, reason: "capability_removed_by_update"
        });
        throw new KernelError("EACCES", "Updated application no longer requests this permission");
      }
      this.#assertAuditJournalHealthy();
      const normalizedScope = approved && scopeOverride !== undefined
        ? normalizeGrantScope(item.capability, scopeOverride) : item.scope;
      this.#assertPermissionTarget(normalizedScope, this.#userStorageUid(session), this.#hasRootFsAccess(session));
      const nextKey = item.principal + ":" + JSON.stringify(normalizedScope);
      if (approved) {
        await this.#persistGrant(session.uid, appId, item.capability, normalizedScope,
          Date.now(), lease, app);
      }
      item.status = approved ? "granted" : "denied";
      item.scope = normalizedScope;
      item.key = nextKey;
      if (approved) {
        this.#grants.set(item.key, {
          scope: item.scope, capability: item.capability, session: item.session,
          appId, uid: session.uid, distribution: app.distribution, ownerUid: app.ownerUid,
          grantedAt: Date.now(), source: "user"
        });
      }
      this.#recordAuditEvent(approved ? "permission.grant" : "permission.deny", item.session, {
        capability: item.capability, scope: item.scope, requestId,
        distribution: app.distribution, ownerUid: app.ownerUid
      });
      return { status: item.status, capability: item.capability };
    }), 5000);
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
      this.#recordAuditEvent("process.memory.reserve", session, {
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
    this.#recordAuditEvent("process.memory.growth.request", session, {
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
      this.#recordAuditEvent("process.memory.growth.expire", session, { requestId });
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
    this.#recordAuditEvent("process.memory.reserve", session, {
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
      this.#recordAuditEvent("process.memory.growth.deny", item.session, {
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
      const app = this.#packageRecord(item.appId, item.uid);
      if (!app) throw new KernelError("ENOENT", "Application package was removed before memory grant");
      const grantKey = principalKey({ uid: item.uid, appId: item.appId,
        packageDistribution: app.distribution, packageOwnerUid: app.ownerUid }) + ":process.memory.grow:" + JSON.stringify(scope);
      await this.#withDurableLease(this.#packageLockKey(app), async lease => {
        this.#assertSession(item.session);
        if (Boolean(this.#packageRecord(item.appId, item.uid || "local"))) {
          await this.#persistGrant(
            item.uid, item.appId, "process.memory.grow", scope, Date.now(), lease, app
          );
        }
        this.#grants.set(grantKey, {
          uid: item.uid,
          appId: item.appId,
          distribution: app.distribution,
          ownerUid: app.ownerUid,
          capability: "process.memory.grow",
          scope,
          session: null,
          grantedAt: Date.now(),
          managed: true,
          source: "user"
        });
      });
      this.#processManager.increaseMemoryLimit(item.session.processId, item.scope.bytes);
      item.decision = "always";
    } else {
      item.decision = "once";
    }
    item.status = "granted";
    this.#recordAuditEvent("process.memory.growth.grant", item.session, {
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
    let normalizedDescriptor = descriptor;
    if (parentSession) {
      this.#assertSession(parentSession);
      if (descriptor.appId !== parentSession.appId || descriptor.uid !== parentSession.uid ||
          (descriptor.userUid !== undefined && descriptor.userUid !== parentSession.userUid) ||
          (descriptor.packageDistribution !== undefined && descriptor.packageDistribution !== parentSession.packageDistribution) ||
          (descriptor.packageOwnerUid !== undefined && descriptor.packageOwnerUid !== parentSession.packageOwnerUid) ||
          (descriptor.privilegeLevel !== undefined && descriptor.privilegeLevel !== parentSession.packagePrivilegeLevel)) {
        throw new KernelError("EACCES", "A child process must inherit its parent's complete app and package identity " +
          "(appId " + descriptor.appId + "/" + parentSession.appId +
          ", uid " + descriptor.uid + "/" + parentSession.uid +
          ", user " + String(descriptor.userUid ?? parentSession.userUid) + "/" + parentSession.userUid +
          ", distribution " + String(descriptor.packageDistribution ?? parentSession.packageDistribution) + "/" + parentSession.packageDistribution +
          ", owner " + String(descriptor.packageOwnerUid ?? parentSession.packageOwnerUid) + "/" + parentSession.packageOwnerUid + ")");
      }
      // Do not fail a valid child launch because a caller supplied a stale or
      // default sandbox hint. The parent session is the source of truth.
      normalizedDescriptor = {
        ...descriptor,
        userUid: parentSession.userUid,
        packageDistribution: parentSession.packageDistribution,
        packageOwnerUid: parentSession.packageOwnerUid,
        privilegeLevel: parentSession.packagePrivilegeLevel,
        sandboxMode: parentSession.sandboxMode
      };
    }
    const processName = typeof descriptor.processName === "string" && descriptor.processName.trim()
      ? descriptor.processName.trim().slice(0, 96) : descriptor.appId;
    const processKind = typeof descriptor.processKind === "string"
      ? descriptor.processKind.slice(0, 32) : parentSession ? "worker" : "application-root";
    const processRole = typeof descriptor.processRole === "string"
      ? descriptor.processRole.slice(0, 32) : parentSession ? "application-worker" : "app-container";
    return this.createSession({
      ...normalizedDescriptor,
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

  #vdomStoragePaths(session, nodeId) {
    const identity = {
      userUid: session.userUid || session.uid,
      distribution: session.packageDistribution || (session.uid === "system" ? "system" : "user"),
      ownerUid: session.packageOwnerUid || (session.uid === "system" ? "system" : session.uid),
      appId: session.appId
    };
    if (!SAFE_ID.test(identity.userUid || "") || !SAFE_ID.test(identity.ownerUid || "") ||
        !SAFE_ID.test(identity.appId || "") ||
        !["system", "user"].includes(identity.distribution) ||
        (identity.distribution === "system" && identity.ownerUid !== "system") ||
        (identity.distribution === "user" && identity.ownerUid === "system")) {
      throw new KernelError("EACCES", "VDOM storage requires a complete authenticated package identity");
    }
    const root = "/" + identity.userUid + "/" + identity.distribution + "/" +
      identity.ownerUid + "/" + identity.appId + "/";
    return {
      identity,
      sourcePath: "/dom" + root + nodeId + ".json",
      livePath: "/tmp/vdom" + root + nodeId + ".json",
      indexPath: "/vdom/nodes" + root + nodeId + ".json"
    };
  }

  async #readVdomStorageRecord(path, schema, identity, nodeId) {
    let payload;
    try {
      payload = JSON.parse(text(await this.#readSystemFsFileForCompare(path)));
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
    if (!payload || payload.schema !== schema || payload.nodeId !== nodeId ||
        payload.userUid !== identity.userUid || payload.distribution !== identity.distribution ||
        payload.ownerUid !== identity.ownerUid || payload.appId !== identity.appId ||
        !Number.isSafeInteger(payload.updatedAt) || !Number.isSafeInteger(payload.createdAt)) {
      throw new KernelError("E_INTEGRITY", "Persisted DOM/VDOM record identity or schema is invalid");
    }
    if (schema === "baklava-vdom-state-v1" &&
        (!Number.isSafeInteger(payload.revision) || payload.revision < 1)) {
      throw new KernelError("E_INTEGRITY", "Persisted VDOM revision is invalid");
    }
    const normalized = validateHostVdomTree(payload.tree).tree;
    return { ...payload, tree: normalized };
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
        this.#recordAuditEvent("permission.builtin_grant", session, { capability });
        return true;
      }
      case "auditPermissionUse": {
        const [session, capability, operation] = args;
        this.#assertSession(session);
        this.#recordAuditEvent("permission.use", session, { capability, operation: String(operation || "api") });
        return true;
      }
      case "auditDenied": {
        const [session, operation, target, reason] = args;
        this.#assertSession(session);
        this.#recordAuditEvent("authorization.denied", session, {
          operation, target, reason: String(reason || "capability_missing")
        });
        return true;
      }
      case "graphHandlerAudit": {
        const [session, action, detail] = args;
        this.#assertSession(session);
        this.#recordAuditEvent("graph.handler." + String(action), session, detail || {});
        return true;
      }
      case "cacheIntegrityFailure": {
        const [logicalKey, expected, actual] = args;
        this.#recordAuditEvent("cache.integrity_failure", null, {
          logicalKey: String(logicalKey), expected, actual
        });
        return true;
      }
      case "compiledIntegrityFailure": {
        const [key, reason] = args;
        this.#recordAuditEvent("threadgen.integrity_failure", null, { key, reason });
        return true;
      }
      case "vdomCommit": {
        const [session, nodeId, descriptor, options = {}] = args;
        this.#assertSession(session);
        if (!SAFE_ID.test(nodeId) || !options || typeof options !== "object" || Array.isArray(options)) {
          throw new KernelError("EINVAL", "Invalid VDOM commit identity or options");
        }
        const normalized = validateHostVdomTree(descriptor).tree;
        const encodedTree = JSON.stringify(normalized);
        if (encoder.encode(encodedTree).byteLength > 4 * 1024 * 1024) {
          throw new KernelError("EFBIG", "VDOM tree exceeds the 4 MiB Kernel limit");
        }
        const paths = this.#vdomStoragePaths(session, nodeId);
        const baseRevision = options.baseRevision ?? 0;
        if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
            (options.updateSource !== undefined && typeof options.updateSource !== "boolean")) {
          throw new KernelError("EINVAL", "Invalid VDOM revision or source update flag");
        }
        return this.#withDurableLease("systemfs/locks/tree", async lease => {
          const current = await this.#readVdomStorageRecord(
            paths.livePath, "baklava-vdom-state-v1", paths.identity, nodeId
          );
          if ((current?.revision ?? 0) !== baseRevision) {
            throw new KernelError("ESTALE", "VDOM changed since the caller read its base revision");
          }
          if (!current && options.updateSource === false) {
            throw new KernelError("ENOENT", "Cannot patch a VDOM tree before its source has been published");
          }
          const now = Date.now();
          const revision = baseRevision + 1;
          const stateRecord = {
            schema: "baklava-vdom-state-v1", ...paths.identity, nodeId, revision,
            createdAt: current?.createdAt ?? now, updatedAt: now, tree: normalized
          };
          const indexRecord = {
            schema: "baklava-vdom-index-v1", ...paths.identity, nodeId, revision,
            sourcePath: paths.sourcePath, livePath: paths.livePath, updatedAt: now
          };
          const updates = new Map([
            [paths.livePath, { kind: "file", content: bytes(JSON.stringify(stateRecord)) }],
            [paths.indexPath, { kind: "file", content: bytes(JSON.stringify(indexRecord)) }]
          ]);
          if (options.updateSource !== false) {
            const sourceRecord = {
              schema: "baklava-dom-source-v1", ...paths.identity, nodeId,
              createdAt: current?.createdAt ?? now, updatedAt: now, tree: normalized
            };
            updates.set(paths.sourcePath, {
              kind: "file", content: bytes(JSON.stringify(sourceRecord))
            });
          }
          await this.#persistSystemFsUpdates(session, updates, lease);
          this.#recordAuditEvent("vdom.commit", session, {
            nodeId, path: paths.indexPath,
            sourcePath: options.updateSource === false ? null : paths.sourcePath,
            livePath: paths.livePath, revision,
            nodes: validateHostVdomTree(normalized).stats.nodes
          });
          return {
            path: paths.indexPath, sourcePath: paths.sourcePath, livePath: paths.livePath,
            revision, committed: true, durable: this.#durableStore?.persistent === true
          };
        }, 30000);
      }
      case "vdomReadState": {
        const [session, nodeId] = args;
        this.#assertSession(session);
        if (!SAFE_ID.test(nodeId)) throw new KernelError("EINVAL", "Invalid VDOM node id");
        const paths = this.#vdomStoragePaths(session, nodeId);
        const record = await this.#readVdomStorageRecord(
          paths.livePath, "baklava-vdom-state-v1", paths.identity, nodeId
        );
        if (!record) throw new KernelError("ENOENT", "VDOM state does not exist");
        return {
          tree: record.tree, revision: record.revision, updatedAt: record.updatedAt,
          sourcePath: paths.sourcePath, livePath: paths.livePath
        };
      }
      case "vdomRead": {
        const [session, nodeId] = args;
        this.#assertSession(session);
        if (!SAFE_ID.test(nodeId)) throw new KernelError("EINVAL", "Invalid VDOM node id");
        const paths = this.#vdomStoragePaths(session, nodeId);
        const record = await this.#readVdomStorageRecord(
          paths.livePath, "baklava-vdom-state-v1", paths.identity, nodeId
        );
        if (!record) throw new KernelError("ENOENT", "VDOM state does not exist");
        return record.tree;
      }
      case "vdomReadSource": {
        const [session, nodeId] = args;
        this.#assertSession(session);
        if (!SAFE_ID.test(nodeId)) throw new KernelError("EINVAL", "Invalid DOM node id");
        const paths = this.#vdomStoragePaths(session, nodeId);
        const record = await this.#readVdomStorageRecord(
          paths.sourcePath, "baklava-dom-source-v1", paths.identity, nodeId
        );
        if (!record) throw new KernelError("ENOENT", "Source DOM does not exist");
        return record.tree;
      }
      case "visualGraphRead": {
        return await this.#readVisualGraphState();
      }
      case "visualGraphCommit": {
        const [graph, expectedGeneration] = args;
        const path = "/state/visual-graph.json";
        const key = "state/visual-graph";
        if (this.#durableStore && !this.#durableStore.acquireLease) {
          throw new KernelError("ENOSYS", "Durable VisualGraph commits require fenced storage leases");
        }
        return await this.#withDurableLease("locks/state/visual-graph", async lease => {
          // Contended commits wait for the owner to release the durable lease,
          // then re-read the authenticated generation. A stale writer receives
          // ESTALE instead of a transient EBUSY race during lease handoff.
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
          if (this.#durableStore) {
            await lease.commit([{ type: "put", key, value: record }]);
          } else {
            this.#files.set(path, bytes(JSON.stringify(record)));
          }
          this.#recordAuditEvent("router.visual_graph.commit", null, {
            generation, nodes: snapshot.nodes.length, edges: snapshot.edges.length
          });
          return { generation, committed: true };
        }, 15000);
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
        this.#recordAuditEvent(type, session, detail);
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
        return this.#processManager.accountExecution(session.processId, durationMs);
      }      case "processStatus": {
        const [session] = args;
        this.#assertSession(session);
        return this.#processManager.status(session.processId);
      }
      case "processList": {
        const [session, page = {}] = args;
        this.#assertSession(session);
        if (session.appId !== "com.system.process-monitor" || session.uid !== "system" ||
            this.#packageRecord(session.appId, session.uid)?.baseImage !== true ||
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
        this.#recordAuditEvent("process.memory.release", session, {
          bytes: result.releasedBytes, allocationId
        });
        return result;
      }
      case "processStoreRenderObject": {
        const [session, value] = args;
        this.#assertSession(session);
        const result = this.#processManager.storeRenderObject(session.processId, value);
        this.#recordAuditEvent("process.render.store", session, {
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
        this.#recordAuditEvent("process.render.release", session, {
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
        this.#recordAuditEvent("transform.reject", session, { reason: String(reason || "invalid_response") });
        return false;
      }
      case "consumeTransform": {
        const [session, handlerInstance, token] = args;
        this.#assertSession(session);
        const op = this.#transformOperations.get(token);
        if (!op || op.state !== "pending" || op.session !== session || op.handlerInstance !== handlerInstance) {
          this.#recordAuditEvent("transform.reject", session, { reason: "token_mismatch_or_replay" });
          throw new KernelError("EACCES", "Transform request token mismatch or replay");
        }
        if (!this.hasGrant(session, "fs.io.transform")) {
          this.#transformOperations.delete(token);
          this.#recordAuditEvent("transform.reject", session, { reason: "grant_revoked_before_commit" });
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
    if (capability === "input.events" || findAppPermission(capability)?.requiresExplicitConsent === true) {
      this.#recordAuditEvent("permission.bootstrap_reject", session, {
        capability, reason: "not_a_bootstrap_capability"
      });
      throw new KernelError("EACCES", "App-window input is granted by the application profile, not by system bootstrap");
    }
    const app = this.#packageRecord(session.appId, session.uid);
    const trustedCoreRole = ["service", "service-ui", "permissions-manager"].includes(app?.trustedRole);
    // Legacy test fixtures remain narrowly bootstrapped. Real system apps are
    // authorized only by the explicit capability list inside their signed BAP.
    const trustedUiDefault = app?.trustedRole === "ui" &&
      (DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) ||
        ["system.window-manager", "system.ui-design"].includes(capability) ||
        (app?.id === "com.system.dynarouter.ui" && capability === "audio.fx.process"));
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
      this.#recordAuditEvent("permission.bootstrap_reject", session, { capability, reason: "not_declared_critical" });
      throw new KernelError("EACCES", "Capability is not declared as a critical bootstrap permission for this trusted base-image component");
    }
    const grantSource = app.systemPackage === true ? "trusted-signed-system-bap" : "trusted-base-image";
    this.#grants.set(principalKey(session) + ":" + capability + ":{}", {
      scope: {}, capability, session, appId: session.appId, uid: session.uid,
      grantedAt: Date.now(), source: grantSource
    });
    this.#recordAuditEvent("permission.bootstrap_grant", session, {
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
    this.#recordAuditEvent("permission.builtin_grant", session, { capability });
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
      this.#recordAuditEvent("app.install.reject", null, {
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
      this.#recordAuditEvent("app.install.reject", null, { reason: "external_signature_mismatch" });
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

    const signaturePayload = await packageSignaturePayload(entries, this.#crypto);
    const fileDigests = JSON.parse(text(signaturePayload)).files;
    const valid = await this.#verifyBapSignaturePayload(signaturePayload, signatureEnvelope);
    if (!valid) {
      this.#recordAuditEvent("app.install.reject", null, { appId: manifest.id, reason: "signature_invalid" });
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
      fileDigests,
      validation: manifestValidation
    });
  }


  async _installBap(authority, blob, suppliedSignature, installOptions = {}) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!installOptions || typeof installOptions !== "object" || Array.isArray(installOptions)) {
      throw new KernelError("EINVAL", "Installation options must be an object");
    }
    const normalizedInstall = normalizeInstallProfileOptions(installOptions);
    const { mode: installMode, distribution } = normalizedInstall;
    const ownerUid = distribution === "system" ? "system" : (installOptions.ownerUid || "local");
    let privilegeLevel = normalizedInstall.privilegeLevel;
    const identity = normalizePackageIdentity({ appId: "pending.package", distribution, ownerUid, privilegeLevel });
    const elevatedMode = ["elevated", "root", "system"].includes(installMode);
    if (elevatedMode && installOptions.privilegeConfirmed !== true) {
      throw new KernelError("EACCES", "Elevated installation requires explicit warning confirmation");
    }
    if (installMode === "root" && privilegeLevel !== "root") {
      throw new KernelError("EINVAL", "Root isolation profile requires Root privilege level");
    }
    if (installMode === "system" && (distribution !== "system" || privilegeLevel !== "root")) {
      throw new KernelError("EACCES", "Unsandboxed system execution is available only to a system-owned Root profile");
    }
    if (installMode === "root" && privilegeLevel !== "root") {
      throw new KernelError("EINVAL", "Root isolation profile requires Root privilege level");
    }
    if (installMode === "elevated" && privilegeLevel === "normal") {
      throw new KernelError("EACCES", "Elevated installation requires at least Privileged level");
    }

    const prepared = await this.#prepareBap(blob, suppliedSignature);
    const {
      entries, totalUncompressedBytes, fileCount,
      manifestBytes, signatureBytes, signatureText, manifest, fileDigests,
      validation: manifestValidation, signatureEnvelope
    } = prepared;
    const systemPackage = manifestValidation.system !== null;
    if (systemPackage && installOptions.privilegeLevel === undefined) {
      const trustedSystemManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === manifest.id);
      privilegeLevel = trustedSystemManifest?.privilegeLevel || "privileged";
    }
    if (!systemPackage && privilegeLevel !== "normal" && installOptions.privilegeConfirmed !== true) {
      throw new KernelError("EACCES", "Privileged installation requires explicit warning confirmation");
    }
    if (systemPackage !== (installOptions.systemPackage === true)) {
      throw new KernelError("EACCES", "Signed system packages require the dedicated Kernel system-package installer");
    }
    if (systemPackage && (distribution !== "system" || ownerUid !== "system" ||
        !["isolation", "quarantine"].includes(installMode) ||
        signatureEnvelope?.key_id !== "baklava-dev-local" ||
        signatureEnvelope?.publisher !== "com.baklava.dev")) {
      throw new KernelError("EACCES", "System packages require the pinned publisher and system distribution");
    }
    if (systemPackage) {
      for (const capability of manifestValidation.system.bootstrapCapabilities) {
        const permission = findAppPermission(capability);
        if (permission?.dangerous === true ||
            !(APP_PERMISSION_IDS.includes(capability) || PRIVILEGED_PERMISSION_IDS.includes(capability) ||
              capability === "ui.design")) {
          throw new KernelError("EACCES", "System bootstrap capability is not eligible: " + capability);
        }
      }
    }
    const applicationEntry = manifestValidation.entry;
    const packageLocales = manifestValidation.locales;

    const declaredRequested = new Set(manifestValidation.requested);
    if (installMode === "system") declaredRequested.add("system-api.root.console");
    if (installMode === "system") declaredRequested.add("system-api.execution.unsandboxed");
    const policyPrincipal = { privilegeLevel, distribution, ownerUid, systemPackage };
    // A package may declare privileged-only capabilities while being installed
    // with Normal privilege. Keep the signed manifest intact, but omit those
    // capabilities from the effective installed request set. They cannot prompt,
    // be granted, or be used until an explicit privileged reinstall/profile change.
    declaredRequested.add("input.events");
    const requestedCapabilities = effectiveRequestedCapabilities([...declaredRequested], policyPrincipal);

    let autoGrantedCapabilities = [];
    if (installMode !== "isolation") {
      autoGrantedCapabilities = elevatedMode
        ? requestedCapabilities.filter(capability => findAppPermission(capability)?.requiresExplicitConsent !== true &&
            capability !== "application.screen.embed" &&
            (capability !== "files.system.write" || installMode === "root"))
        : requestedCapabilities.filter(capability => DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) &&
            findAppPermission(capability)?.requiresExplicitConsent !== true);
    }
    if (installMode === "system") {
      autoGrantedCapabilities.push("system-api.root.console");
    }
    if (installMode === "system") autoGrantedCapabilities.push("system-api.execution.unsandboxed");
    autoGrantedCapabilities.push("input.events");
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

    const packageIdentity = normalizePackageIdentity({ appId: manifest.id, distribution, ownerUid, privilegeLevel });
    const packageKey = packageRegistryKey(packageIdentity);
    const packagePrefix = packageDurablePrefix(packageIdentity);
    const packageRoot = packageFileRoot(packageIdentity);
    const entryPaths = [...entries.keys()].filter(path => path !== "signature.sig");
    return this.#withDurableLease("packages-v2/locks/" + packageKey.replaceAll("|", "/"), async lease => this.#withGate(async () => {
      if (await this.#refreshInstalledApp(manifest.id, ownerUid, distribution)) {
        throw new KernelError("EEXIST", "Application already installed");
      }
      const record = Object.freeze({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        category: manifestValidation.category || "other",
        requested: [...requestedCapabilities],
        provides: structuredClone(manifestValidation.provides),
        locales: packageLocales ? structuredClone(packageLocales) : null,
        activities: structuredClone(manifestValidation.activities),
        defaultRoles: [...(manifestValidation.defaultRoles || [])],
        entry: applicationEntry,
        icon: manifestValidation.icon,
        desktop: manifestValidation.desktop,
        entryPaths: [...entries.keys()].filter(path => path !== "signature.sig").sort(),
        fileCount,
        totalUncompressedBytes,
        state: "installed",
        distribution,
        ownerUid,
        privilegeLevel,
        installMode,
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

      if (this.#durableStore) {
        const durablePrefix = packagePrefix;
        const digestByPath = new Map(fileDigests.map(item => [item.path, item.sha256]));
        const uniqueBlobs = new Map();
        for (const path of entryPaths) uniqueBlobs.set(digestByPath.get(path), entries.get(path));
        const operations = [...uniqueBlobs].map(([digest, content]) => ({
          type: "put", key: "packages-v2/blobs/" + digest, value: content.slice()
        }));
        const meta = {
          schema: "bap-installed-v2",
          appId: manifest.id,
          distribution,
          ownerUid,
          privilegeLevel,
          installMode,
          requestedCapabilities: [...requestedCapabilities],
          autoGrantedCapabilities: [...autoGrantedCapabilities],
          quarantineProfile: quarantineProfile ? structuredClone(quarantineProfile) : null,
          systemPackage: systemPackage === true,
          signature: signatureText,
          signatureBytesLength: signatureBytes.byteLength,
          entryPaths,
          fileStorage: "sha256-blobs-v1",
          manifestBytes: manifestBytes.slice(),
          fileDigests: structuredClone(fileDigests),
          fileSizes: Object.fromEntries(entryPaths.map(path => [path, entries.get(path).byteLength]))
        };
        meta.seal = await this.#appRegistrySeal(manifest.id, meta);
        operations.push({ type: "put", key: durablePrefix + "meta", value: meta });
        if (this.#preinstalledAppIds.has(manifest.id)) {
          operations.push({ type: "delete", key: "packages-v2/system/suppressed/" + manifest.id });
        }
        for (const capability of autoGrantedCapabilities) {
          const descriptor = findAppPermission(capability);
          const scope = descriptor?.scoped ? { all: true } : {};
          const grant = {
            schema: "permission-grant-v3",
            uid: ownerUid,
            appId: manifest.id,
            distribution,
            ownerUid,
            capability,
            scope,
            source: "install-profile",
            grantedAt: Date.now()
          };
          grant.seal = await this.#grantSeal(grant);
          operations.push({
            type: "put",
            key: this.#grantStorageKey(ownerUid, manifest.id, capability, packageIdentity),
            value: grant
          });
        }
        await lease.renew();
        await lease.commit(operations);
        this.#appRegistrySeals.set(packageKey, meta.seal);
      }

      this.#packageFileIndexes.set(packageKey, {
        digests: new Map(fileDigests.map(item => [item.path, item.sha256])),
        sizes: new Map(entryPaths.map(path => [path, entries.get(path).byteLength]))
      });
      if (!this.#durableStore) {
        for (const [path, content] of entries) {
          if (path !== "signature.sig") this.#files.set(packageRoot + path, content.slice());
        }
      }
      this.#preinstallSuppressed.delete(manifest.id);
      this.#installedApps.set(manifest.id, record);

      for (const capability of autoGrantedCapabilities) {
        const descriptor = findAppPermission(capability);
        const scope = descriptor?.scoped ? { all: true } : {};
        const grantPrincipal = principalKey({
          uid: ownerUid,
          userUid: ownerUid,
          packageDistribution: distribution,
          packageOwnerUid: ownerUid,
          appId: manifest.id
        });
        const key = grantPrincipal + ":" + capability + ":" + JSON.stringify(scope);
        this.#grants.set(key, {
          appId: manifest.id,
          uid: ownerUid,
          distribution,
          ownerUid,
          capability,
          scope,
          session: null,
          grantedAt: Date.now(),
          managed: true,
          source: "install-profile"
        });
      }
      this.#recordAuditEvent("app.install.commit", null, {
        appId: manifest.id,
        version: manifest.version,
        fileCount,
        totalUncompressedBytes,
        installMode,
        distribution,
        ownerUid,
        privilegeLevel,
        autoGrantedCapabilities
      });
      return { ...record };
    }));
  }  async _updateBap(authority, appId, blob, suppliedSignature, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid package update identity");
    const prepared = await this.#prepareBap(blob, suppliedSignature);
    if (prepared.manifest.id !== appId) throw new KernelError("EINVAL", "Update package ID does not match the installed application");
    const {
      entries, totalUncompressedBytes, fileCount, signatureBytes, signatureText,
      manifestBytes, fileDigests, validation
    } = prepared;
    const migration = validation.dataMigration;
    const current = await this.#refreshInstalledApp(appId, uid, distribution);
    if (!current) throw new KernelError("ENOENT", "Application is not installed for this UID");
    const identity = normalizePackageIdentity(current);
    const packageKey = packageRegistryKey(identity);
    const packagePrefix = packageDurablePrefix(identity);
    const packageRoot = packageFileRoot(identity);
    if (Boolean(current.systemPackage) !== Boolean(validation.system)) {
      throw new KernelError("EACCES", "Update cannot add or remove trusted system-package provenance");
    }
    if (current.systemPackage === true &&
        (prepared.signatureEnvelope?.key_id !== "baklava-dev-local" ||
         prepared.signatureEnvelope?.publisher !== "com.baklava.dev")) {
      throw new KernelError("EACCES", "System-origin package update requires the pinned system publisher");
    }
    const nextRequestedCapabilities = effectiveRequestedCapabilities(validation.requested, current);
    if (migration && (migration.fromVersion !== current.version || migration.toVersion !== validation.version)) {
      throw new KernelError("EINVAL", "Data migration fromVersion/toVersion must exactly match installed and candidate versions");
    }
    return this.#withDurableLease(this.#packageLockKey(identity), async appLease => this.#withGate(async () => {
      const refreshed = await this.#refreshInstalledApp(appId, identity.ownerUid, identity.distribution);
      if (!refreshed || packageRegistryKey(refreshed) !== packageKey) throw new KernelError("ESTALE", "Package changed before update");
      const versionOrder = compareBapVersions(validation.version, refreshed.version);
      if (versionOrder <= 0) {
        this.#recordAuditEvent("app.update.reject", null, {
          appId, distribution: identity.distribution, ownerUid: identity.ownerUid,
          currentVersion: refreshed.version, candidateVersion: validation.version,
          reason: versionOrder === 0 ? "same_version" : "anti_downgrade"
        });
        throw new KernelError("EPERM", "Application update must have a strictly greater semantic version");
      }
      const grantPrefix = "security/package-grants-v3/" + identity.distribution + "/" + identity.ownerUid + "/";
      const grantRows = this.#durableStore ? await this.#durableStore.list(grantPrefix) : [];
      const nextAutoGrantedCapabilities = [...new Set([
        "input.events",
        ...(current.autoGrantedCapabilities || []).filter(capability =>
          nextRequestedCapabilities.includes(capability) && findAppPermission(capability)?.requiresExplicitConsent !== true)
      ])];
      const revokedGrants = grantRows.filter(row => row.value?.appId === appId &&
        row.value?.distribution === identity.distribution && row.value?.ownerUid === identity.ownerUid &&
        (!nextRequestedCapabilities.includes(row.value.capability) ||
          (row.value.source === "install-profile" &&
            (findAppPermission(row.value.capability)?.requiresExplicitConsent === true ||
              !nextAutoGrantedCapabilities.includes(row.value.capability)))) &&
        row.value.capability !== "process.detached.multiple");
      const fsRows = migration && this.#durableStore ? await this.#durableStore.list("fs/users/") : [];
      const userIds = migration
        ? [...new Set(fsRows.filter(row => row.value?.appId === appId &&
            row.value?.distribution === identity.distribution && row.value?.ownerUid === identity.ownerUid)
            .map(row => row.value.uid))].filter(owner => SAFE_ID.test(owner)).sort()
        : [];
      if (userIds.length > 255) throw new KernelError("E2BIG", "Update touches more than 255 user data roots");
      const sessionForUid = ownerUid => ({
        uid: ownerUid, appId,
        packageDistribution: identity.distribution,
        packageOwnerUid: identity.ownerUid,
        packagePrivilegeLevel: identity.privilegeLevel
      });
      const stageId = this.#randomId();
      const stagePrefix = "packages-v2/staging/" + identity.distribution + "/" + identity.ownerUid + "/" + appId + "/" + stageId + "/";
      const entryPaths = [...entries.keys()].filter(path => path !== "signature.sig");
      const stageOperations = [{ type: "put", key: stagePrefix + "meta", value: {
        schema: "bap-update-stage-v2", appId, distribution: identity.distribution,
        ownerUid: identity.ownerUid, fromVersion: current.version,
        toVersion: validation.version, signature: signatureText, entryPaths, stagedAt: Date.now()
      } }];
      if (this.#durableStore) {
        await appLease.renew();
        await appLease.commit(stageOperations);
      }
      try {
        const userLockKeys = userIds.map(owner => this.#userFsLeaseKey(sessionForUid(owner)));
        const commitUpdate = async leases => {
          const migrationResults = [];
          for (const owner of userIds) {
            migrationResults.push({ uid: owner,
              result: await this.#buildUserDataMigration(owner, identity, migration) });
          }
          const nextRequested = [...nextRequestedCapabilities];
          const nextAutoGranted = nextAutoGrantedCapabilities.filter(capability => nextRequested.includes(capability));
          const nextMeta = {
            schema: "bap-installed-v2",
            appId,
            distribution: identity.distribution,
            ownerUid: identity.ownerUid,
            privilegeLevel: identity.privilegeLevel,
            installMode: current.installMode || "isolation",
                  requestedCapabilities: nextRequested,
            autoGrantedCapabilities: nextAutoGranted,
            quarantineProfile: current.quarantineProfile || null,
            systemPackage: current.systemPackage === true,
            signature: signatureText,
            signatureBytesLength: signatureBytes.byteLength,
            entryPaths,
            fileStorage: "sha256-blobs-v1",
            manifestBytes: manifestBytes.slice(),
            fileDigests: structuredClone(fileDigests),
            fileSizes: Object.fromEntries(entryPaths.map(path => [path, entries.get(path).byteLength]))
          };
          nextMeta.seal = await this.#appRegistrySeal(appId, nextMeta);
          const existingKeys = this.#durableStore ? await this.#durableStore.listKeys(packagePrefix) : [];
          const finalOperations = existingKeys.map(key => ({ type: "delete", key }));
          if (this.#durableStore) {
            const uniqueBlobs = new Map(nextMeta.fileDigests.map(item => [item.sha256, item.path]));
            for (const [digest, path] of uniqueBlobs) finalOperations.push({
              type: "put", key: "packages-v2/blobs/" + digest, value: entries.get(path).slice()
            });
            finalOperations.push({ type: "put", key: packagePrefix + "meta", value: nextMeta });
          }
          for (const row of revokedGrants) finalOperations.push({ type: "delete", key: row.key });
          for (const item of migrationResults) finalOperations.push(...item.result.operations);
          if (this.#durableStore) {
            const stagedKeys = await this.#durableStore.listKeys(stagePrefix);
            finalOperations.push(...stagedKeys.map(key => ({ type: "delete", key })));
            if (finalOperations.length > 10000) throw new KernelError("E2BIG", "Atomic update exceeds durable transaction limit");
            await appLease.renew();
            for (const lease of leases) await lease.renew();
            await this.#durableStore.commitWithLeases([appLease, ...leases], finalOperations);
          }
          const nextRecord = Object.freeze({
            ...current,
            name: validation.name,
            version: validation.version,
            category: validation.category || "other",
            requested: nextRequested,
            provides: structuredClone(validation.provides),
            locales: validation.locales ? structuredClone(validation.locales) : null,
            activities: structuredClone(validation.activities),
            defaultRoles: [...(validation.defaultRoles || [])],
            dataMigration: migration ? structuredClone(migration) : null,
            entry: validation.entry,
            icon: validation.icon,
            desktop: validation.desktop,
            entryPaths: [...entries.keys()].filter(path => path !== "signature.sig").sort(),
            fileCount,
            totalUncompressedBytes,
            state: "installed",
            autoGrantedCapabilities: nextAutoGranted,
            ...(current.systemPackage === true ? {
              baseImage: true,
              systemPackage: true,
              trustedRole: validation.system.role,
              bootstrapCapabilities: [...validation.system.bootstrapCapabilities],
              system: structuredClone(validation.system)
            } : {})
          });
          for (const path of [...this.#files.keys()]) if (path.startsWith(packageRoot)) this.#files.delete(path);
          if (!this.#durableStore) {
            for (const [path, content] of entries) if (path !== "signature.sig") this.#files.set(packageRoot + path, content.slice());
          }
          for (const item of migrationResults) {
            const rootPrefix = item.result.root + "/";
            for (const path of [...this.#files.keys()]) if (path.startsWith(rootPrefix)) this.#files.delete(path);
            for (const path of [...this.#userFsMeta.keys()]) if (path.startsWith(rootPrefix)) {
              this.#userFsMeta.delete(path);
              this.#fifoStates.delete(path);
            }
            for (const record of item.result.records.values()) {
              if (record.schema === "user-file-v1") this.#files.set(record.path, record.content.slice());
              else {
                this.#userFsMeta.set(record.path, { kind: record.kind, target: record.target ?? null, modifiedAt: record.modifiedAt });
                if (record.kind === "fifo") this.#fifoStates.set(record.path, { queue: [], queuedBytes: 0, readers: 0, writers: 0 });
              }
            }
          }
          const revokedCaps = new Set(revokedGrants.map(row => row.value?.capability));
          for (const [grantKey, active] of [...this.#grants.entries()]) {
            if (active.appId === appId && active.distribution === identity.distribution &&
                active.ownerUid === identity.ownerUid && revokedCaps.has(active.capability)) this.#grants.delete(grantKey);
          }
          this.#invalidateAppSessions(appId, current);
          this.#installedApps.set(appId, nextRecord);
          this.#appRegistrySeals.set(packageKey, nextMeta.seal);
          const nextFileDigests = nextMeta.fileDigests;
          this.#packageFileIndexes.set(packageKey, {
            digests: new Map(nextFileDigests.map(item => [item.path, item.sha256])),
            sizes: new Map(Object.entries(nextMeta.fileSizes))
          });
          this.#recordAuditEvent("app.update.commit", null, {
            appId, distribution: identity.distribution, ownerUid: identity.ownerUid,
            fromVersion: current.version, toVersion: validation.version,
            migratedUsers: migrationResults.length, revokedGrants: revokedGrants.length,
            fileCount, totalUncompressedBytes
          });
          return { ...nextRecord };
        };
        if (userLockKeys.length && this.#durableStore) return await this.#withDurableLeases(userLockKeys, commitUpdate);
        return await commitUpdate([]);
      } catch (error) {
        if (this.#durableStore) {
          const stagedKeys = await this.#durableStore.listKeys(stagePrefix);
          if (stagedKeys.length) await this.#durableStore.commit(stagedKeys.map(key => ({ type: "delete", key })));
        }
        this.#recordAuditEvent("app.update.reject", null, {
          appId, distribution: identity.distribution, ownerUid: identity.ownerUid,
          currentVersion: current.version, candidateVersion: validation.version,
          reason: error?.code || "update_failed"
        });
        throw error;
      }
    }));
  }

  async _uninstallBap(authority, appId, uid = "local", distribution = null, maintenanceConfirmed = false) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    await this.ready;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof maintenanceConfirmed !== "boolean") {
      throw new KernelError("EINVAL", "Invalid package removal request");
    }
    const record = await this.#refreshInstalledApp(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    const critical = record.trustedRole === "service" || record.trustedRole === "permissions-manager" ||
      ["com.system.installer", "com.system.permissions"].includes(record.id);
    if (critical && maintenanceConfirmed !== true) {
      throw new KernelError("EPERM", "Critical live system components require explicit maintenance confirmation before removal");
    }
    const identity = normalizePackageIdentity(record);
    const key = packageRegistryKey(identity);
    const prefix = packageDurablePrefix(identity);
    const packageRoot = packageFileRoot(identity);
    const uninstallLeaseKeys = [
      this.#packageLockKey(identity), "systemfs/locks/tree"
    ].sort();
    return this.#withDurableLeases(uninstallLeaseKeys, async leases => this.#withGate(async () => {
      const current = await this.#refreshInstalledApp(appId, identity.ownerUid, identity.distribution);
      if (!current || packageRegistryKey(current) !== key) throw new KernelError("ESTALE", "Package identity changed before removal");
      const operations = [];
      if (this.#durableStore) {
        const packageKeys = await this.#durableStore.listKeys(prefix);
        operations.push(...packageKeys.map(key => ({ type: "delete", key })));
        const grantPrefix = "security/package-grants-v3/" + identity.distribution + "/" + identity.ownerUid + "/";
        const grantRows = await this.#durableStore.list(grantPrefix);
        operations.push(...grantRows.filter(row => row.value?.appId === appId &&
          row.value?.distribution === identity.distribution && row.value?.ownerUid === identity.ownerUid)
          .map(row => ({ type: "delete", key: row.key })));
        const fsKeys = await this.#durableStore.listKeys("fs/users/");
        const appDataPrefix = new RegExp("^fs/users/[^/]+/" + identity.distribution + "/" +
          identity.ownerUid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/" +
          appId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/");
        operations.push(...fsKeys.filter(key => appDataPrefix.test(key)).map(key => ({ type: "delete", key })));
        const stagingPrefix = "packages-v2/staging/" + identity.distribution + "/" + identity.ownerUid + "/" + appId + "/";
        const stageKeys = await this.#durableStore.listKeys(stagingPrefix);
        operations.push(...stageKeys.map(key => ({ type: "delete", key })));
        const overlayRows = await this.#durableStore.list("systemfs/overrides/");
        operations.push(...overlayRows.filter(row =>
          typeof row.value?.path === "string" && row.value.path.startsWith(packageRoot) &&
          this.#isPackagePayloadPath(row.value.path)
        ).map(row => ({ type: "delete", key: row.key })));
        if (identity.distribution === "system" &&
            (this.#preinstalledAppIds.has(appId) || record.systemPackage === true)) {
          operations.push({
            type: "put", key: "packages-v2/system/suppressed/" + appId,
            value: { schema: "preinstall-suppressed-v2", appId, distribution: "system", ownerUid: "system", uninstalledAt: Date.now() }
          });
        }
        if (operations.length > 10000) throw new KernelError("E2BIG", "Package removal exceeds durable transaction limit");
        if (operations.length) {
          for (const lease of leases) await lease.renew();
          if (typeof this.#durableStore.commitWithLeases !== "function") {
            throw new KernelError("ENOTSUP", "Package removal requires fenced package and filesystem cleanup");
          }
          await this.#durableStore.commitWithLeases(leases, operations);
        }
      }
      if (identity.distribution === "system" &&
          (this.#preinstalledAppIds.has(appId) || record.systemPackage === true)) {
        this.#preinstallSuppressed.add(appId);
      }
      for (const path of [...this.#files.keys()]) if (path.startsWith(packageRoot)) {
        this.#files.delete(path);
        this.#fileObjectIds.delete(path);
      }
      for (const path of [...this.#systemFsOverrides]) {
        if (path.startsWith(packageRoot)) this.#systemFsOverrides.delete(path);
      }
      for (const path of [...this.#systemFsDeletedPaths]) {
        if (path.startsWith(packageRoot)) this.#systemFsDeletedPaths.delete(path);
      }
      for (const path of [...this.#userFsMeta.keys()]) {
        if (path.startsWith(packageRoot)) {
          this.#userFsMeta.delete(path);
          this.#fifoStates.delete(path);
        }
      }
      for (const path of [...this.#files.keys()]) {
        const owner = parsePackageDataPath(path);
        if (owner?.appId === appId && owner.distribution === identity.distribution && owner.ownerUid === identity.ownerUid) {
          this.#files.delete(path);
        }
      }
      for (const path of [...this.#userFsMeta.keys()]) {
        const owner = parsePackageDataPath(path);
        if (owner?.appId === appId && owner.distribution === identity.distribution && owner.ownerUid === identity.ownerUid) {
          this.#userFsMeta.delete(path);
          this.#fifoStates.delete(path);
        }
      }
      for (const [grantKey, grant] of [...this.#grants.entries()]) {
        if (grant.appId === appId && grant.distribution === identity.distribution && grant.ownerUid === identity.ownerUid) {
          this.#grants.delete(grantKey);
        }
      }
      this.#invalidateAppSessions(appId, current);
      this.#installedApps.deleteRecord(current);
      this.#appRegistrySeals.delete(key);
      this.#packageFileIndexes.delete(key);
      this.#recordAuditEvent("app.uninstall.commit", null, {
        appId, distribution: identity.distribution, ownerUid: identity.ownerUid,
        scopedDataRemoved: true, criticalMaintenanceConfirmed: maintenanceConfirmed === true
      });
      return true;
    }));
  }

  async _moveInstalledBap(authority, appId, sourceDistribution, targetDistribution,
      targetOwnerUid, callerUid = "local", confirmed = false) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    await this.ready;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(callerUid) ||
        !["system", "user"].includes(sourceDistribution) ||
        !["system", "user"].includes(targetDistribution) || typeof confirmed !== "boolean") {
      throw new KernelError("EINVAL", "Invalid package distribution move request");
    }
    const source = await this.#refreshInstalledApp(appId, callerUid, sourceDistribution);
    if (!source) throw new KernelError("ENOENT", "Application is not installed for the requesting UID");
    const targetOwner = targetDistribution === "system" ? "system" : (targetOwnerUid || callerUid);
    const targetIdentity = normalizePackageIdentity({
      appId, distribution: targetDistribution, ownerUid: targetOwner,
      privilegeLevel: source.privilegeLevel
    });
    if (targetDistribution === "user" && targetOwner !== callerUid && confirmed !== true) {
      throw new KernelError("EACCES", "Moving a package to another user requires explicit owner confirmation");
    }
    if (source.distribution === targetIdentity.distribution && source.ownerUid === targetIdentity.ownerUid) {
      return { ...source };
    }
    if (targetDistribution === "system" && confirmed !== true) {
      throw new KernelError("EACCES", "Moving a package into the global system distribution requires explicit confirmation");
    }
    const targetKey = packageRegistryKey(targetIdentity);
    const targetPrefix = packageDurablePrefix(targetIdentity);
    const targetRoot = packageFileRoot(targetIdentity);
    const existingTarget = await this.#refreshInstalledApp(appId, targetIdentity.ownerUid, targetIdentity.distribution);
    if (existingTarget || this.#durableStore && await this.#durableStore.get(targetPrefix + "meta")) {
      throw new KernelError("EEXIST", "The target package identity already exists");
    }
    const sourceKey = packageRegistryKey(source);
    const sourcePrefix = packageDurablePrefix(source);
    const sourceRoot = packageFileRoot(source);
    return this.#withDurableLeases([
      this.#packageLockKey(source), this.#packageLockKey(targetIdentity),
      "systemfs/locks/tree"
    ], async leases => this.#withGate(async () => {
      const current = await this.#refreshInstalledApp(appId, source.ownerUid, source.distribution);
      if (!current || packageRegistryKey(current) !== sourceKey) {
        throw new KernelError("ESTALE", "Package identity changed before move");
      }
      const currentTarget = await this.#refreshInstalledApp(appId, targetIdentity.ownerUid, targetIdentity.distribution);
      if (currentTarget || this.#durableStore && await this.#durableStore.get(targetPrefix + "meta")) {
        throw new KernelError("EEXIST", "The target package identity already exists");
      }
      const moving = [...this.#files.entries()].filter(([path]) => path.startsWith(sourceRoot));
      if (!this.#durableStore && !moving.length && current.baseImage !== true) {
        throw new KernelError("EIO", "Installed package files are missing");
      }
      const meta = this.#durableStore ? await this.#durableStore.get(sourcePrefix + "meta") : null;
      if (this.#durableStore && (!meta || meta.schema !== "bap-installed-v2" || meta.appId !== appId ||
          meta.distribution !== source.distribution || meta.ownerUid !== source.ownerUid ||
          meta.privilegeLevel !== source.privilegeLevel ||
          await this.#verifyAppRegistrySeal(appId, meta) !== true)) {
        throw new KernelError("E_INTEGRITY", "Package registry record is missing or has an invalid identity seal");
      }
      // A distribution move is a new security boundary. Do not carry profile
      // elevation or grants into the new principal. Preserve Quarantine's strict
      // execution boundary; Elevated/Root/System are reduced to Isolation and
      // their profile-derived capabilities are removed from the effective set.
      const nextInstallMode = ["elevated", "root", "system"].includes(current.installMode)
        ? "isolation" : current.installMode;
      const manifestBytes = meta?.manifestBytes || this.#files.get(sourceRoot + "manifest.json");
      if (!(manifestBytes instanceof Uint8Array)) {
        throw new KernelError("E_INTEGRITY", "Signed package manifest is unavailable during distribution move");
      }
      let installedManifest;
      try { installedManifest = JSON.parse(text(manifestBytes)); }
      catch { throw new KernelError("E_INTEGRITY", "Signed package manifest is malformed during distribution move"); }
      if (installedManifest?.id !== appId || !Array.isArray(installedManifest.requested) ||
          installedManifest.requested.some(capability => typeof capability !== "string")) {
        throw new KernelError("E_INTEGRITY", "Signed package permission declarations are invalid during distribution move");
      }
      const requestedCapabilities = effectiveRequestedCapabilities(
        [...new Set([...installedManifest.requested, "input.events"])], targetIdentity
      );
      const autoGrantedCapabilities = [...new Set([
        "input.events",
        ...(nextInstallMode === "quarantine"
          ? requestedCapabilities.filter(capability => DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) &&
              findAppPermission(capability)?.requiresExplicitConsent !== true)
          : [])
      ])];
      const newRecord = Object.freeze({
        ...current,
        ...targetIdentity,
        installMode: nextInstallMode,
        requested: [...requestedCapabilities],
        autoGrantedCapabilities: [...autoGrantedCapabilities],
        quarantineProfile: nextInstallMode === "quarantine" ? current.quarantineProfile : null
      });
      const operations = [];
      const overlayMoves = [];
      const overlayPaths = new Set([
        ...[...this.#systemFsOverrides].filter(path => path.startsWith(sourceRoot)),
        ...[...this.#systemFsDeletedPaths].filter(path => path.startsWith(sourceRoot))
      ]);
      let metaNext = null;
      if (this.#durableStore) {
        const overlayRows = await this.#durableStore.list("systemfs/overrides/");
        for (const row of overlayRows) {
          const record = row.value;
          if (typeof record?.path !== "string" || !record.path.startsWith(sourceRoot) ||
              !this.#isPackagePayloadPath(record.path)) continue;
          if (row.key !== await this.#systemFsStorageKey(record.path) ||
              await this.#verifySystemFsRecord(record) !== true) {
            throw new KernelError("E_INTEGRITY", "Root package overlay failed integrity validation during distribution move");
          }
          overlayPaths.add(record.path);
        }
        for (const sourcePath of [...overlayPaths].sort()) {
          const sourceKeyForOverlay = await this.#systemFsStorageKey(sourcePath);
          let sourceOverlay = await this.#durableStore.get(sourceKeyForOverlay);
          if (!sourceOverlay) {
            const kind = this.#systemFsDeletedPaths.has(sourcePath) ? "deleted"
              : this.#userFsMeta.get(sourcePath)?.kind === "directory" ? "directory" : "file";
            const content = kind === "file" ? this.#files.get(sourcePath) : null;
            if (kind === "file" && !(content instanceof Uint8Array)) {
              throw new KernelError("E_INTEGRITY", "Root package override content is unavailable during distribution move");
            }
            sourceOverlay = await this.#makeSystemFsRecord(sourcePath, kind, content);
          }
          const targetPath = targetRoot + sourcePath.slice(sourceRoot.length);
          if (!this.#isPackagePayloadPath(targetPath)) {
            throw new KernelError("EINVAL", "Root package overlay target path is invalid after distribution move");
          }
          const targetKeyForOverlay = await this.#systemFsStorageKey(targetPath);
          if (await this.#durableStore.get(targetKeyForOverlay)) {
            throw new KernelError("EEXIST", "A Root overlay already exists at the target package path");
          }
          const targetOverlay = await this.#makeSystemFsRecord(
            targetPath, sourceOverlay.kind, sourceOverlay.content ?? null
          );
          overlayMoves.push({
            sourcePath, targetPath,
            sourceKey: sourceKeyForOverlay, targetKey: targetKeyForOverlay,
            sourceRecord: sourceOverlay, targetRecord: targetOverlay
          });
        }
        const packageKeys = await this.#durableStore.listKeys(sourcePrefix);
        operations.push(...overlayMoves.flatMap(item => [
          { type: "delete", key: item.sourceKey },
          { type: "put", key: item.targetKey, value: item.targetRecord }
        ]));
        metaNext = {
          ...meta,
          distribution: targetIdentity.distribution,
          ownerUid: targetIdentity.ownerUid,
          privilegeLevel: targetIdentity.privilegeLevel,
          installMode: nextInstallMode,
          requestedCapabilities: [...requestedCapabilities],
          autoGrantedCapabilities: [...autoGrantedCapabilities],
          quarantineProfile: nextInstallMode === "quarantine" ? meta.quarantineProfile || null : null
        };
        metaNext.seal = await this.#appRegistrySeal(appId, metaNext);
        operations.push({ type: "put", key: targetPrefix + "meta", value: metaNext });
        operations.push(...packageKeys.map(key => ({ type: "delete", key })));
        for (const capability of autoGrantedCapabilities) {
          const permission = findAppPermission(capability);
          const grant = {
            schema: "permission-grant-v3",
            uid: targetIdentity.ownerUid,
            appId,
            distribution: targetIdentity.distribution,
            ownerUid: targetIdentity.ownerUid,
            capability,
            scope: permission?.scoped ? { all: true } : {},
            source: "install-profile",
            grantedAt: Date.now()
          };
          grant.seal = await this.#grantSeal(grant);
          operations.push({
            type: "put",
            key: this.#grantStorageKey(targetIdentity.ownerUid, appId, capability, targetIdentity),
            value: grant
          });
        }
      } else {
        for (const sourcePath of [...overlayPaths].sort()) {
          const targetPath = targetRoot + sourcePath.slice(sourceRoot.length);
          if (!this.#isPackagePayloadPath(targetPath) ||
              this.#systemFsOverrides.has(targetPath) || this.#systemFsDeletedPaths.has(targetPath)) {
            throw new KernelError("EEXIST", "A Root overlay already exists at the target package path");
          }
          const kind = this.#systemFsDeletedPaths.has(sourcePath) ? "deleted"
            : this.#userFsMeta.get(sourcePath)?.kind === "directory" ? "directory" : "file";
          if (kind === "file" && !(this.#files.get(sourcePath) instanceof Uint8Array)) {
            throw new KernelError("E_INTEGRITY", "Root package override content is unavailable during distribution move");
          }
          overlayMoves.push({ sourcePath, targetPath, targetRecord: { kind } });
        }
      }
      // Grants are bound to the old package identity. Never copy them to the new identity.
      if (this.#durableStore) {
        const grantPrefix = "security/package-grants-v3/" + source.distribution + "/" + source.ownerUid + "/";
        const grantRows = await this.#durableStore.list(grantPrefix);
        for (const row of grantRows) {
          if (row.value?.appId === appId && row.value.distribution === source.distribution &&
              row.value.ownerUid === source.ownerUid) operations.push({ type: "delete", key: row.key });
        }
      }
      if (operations.length > 10000) throw new KernelError("E2BIG", "Package move exceeds the durable transaction limit");
      for (const lease of leases) await lease.renew();
      if (this.#durableStore && operations.length) {
        if (typeof this.#durableStore.commitWithLeases !== "function") {
          throw new KernelError("ENOTSUP", "Package move requires fenced multi-identity commit support");
        }
        await this.#durableStore.commitWithLeases(leases, operations);
      }
      this.#invalidateAppSessions(appId, current);
      for (const [key, grant] of [...this.#grants.entries()]) {
        if (grant.appId === appId && grant.distribution === source.distribution &&
            grant.ownerUid === source.ownerUid) this.#grants.delete(key);
      }
      for (const capability of autoGrantedCapabilities) {
        const permission = findAppPermission(capability);
        const scope = permission?.scoped ? { all: true } : {};
        const principal = principalKey({ uid: targetIdentity.ownerUid, appId,
          packageDistribution: targetIdentity.distribution, packageOwnerUid: targetIdentity.ownerUid });
        this.#grants.set(principal + ":" + capability + ":" + JSON.stringify(scope), {
          appId, uid: targetIdentity.ownerUid, distribution: targetIdentity.distribution,
          ownerUid: targetIdentity.ownerUid, capability, scope, session: null,
          grantedAt: Date.now(), managed: true, source: "install-profile"
        });
      }
      for (const [path, content] of moving) {
        const targetPath = targetRoot + path.slice(sourceRoot.length);
        this.#files.set(targetPath, content.slice());
        const objectId = this.#fileObjectIds.get(path);
        if (objectId) this.#fileObjectIds.set(targetPath, objectId);
        this.#files.delete(path);
        this.#fileObjectIds.delete(path);
      }
      for (const [path, descriptor] of [...this.#userFsMeta.entries()]) {
        if (!path.startsWith(sourceRoot)) continue;
        const targetPath = targetRoot + path.slice(sourceRoot.length);
        this.#userFsMeta.set(targetPath, { ...descriptor });
        this.#userFsMeta.delete(path);
      }
      for (const item of overlayMoves) {
        this.#systemFsOverrides.delete(item.sourcePath);
        this.#systemFsDeletedPaths.delete(item.sourcePath);
        if (item.targetRecord.kind === "deleted") {
          this.#systemFsDeletedPaths.add(item.targetPath);
        } else {
          this.#systemFsOverrides.add(item.targetPath);
        }
      }
      for (const sourcePath of overlayPaths) {
        if (this.#systemFsOverrides.has(sourcePath) || this.#systemFsDeletedPaths.has(sourcePath)) continue;
        const targetPath = targetRoot + sourcePath.slice(sourceRoot.length);
        const kind = this.#userFsMeta.get(targetPath)?.kind;
        if (kind === "directory") this.#systemFsOverrides.add(targetPath);
      }
      this.#installedApps.deleteRecord(current);
      this.#appRegistrySeals.delete(sourceKey);
      const movedFileIndex = this.#packageFileIndexes.get(sourceKey);
      this.#packageFileIndexes.delete(sourceKey);
      this.#installedApps.set(appId, newRecord);
      if (movedFileIndex) this.#packageFileIndexes.set(targetKey, movedFileIndex);
      if (metaNext?.seal) this.#appRegistrySeals.set(targetKey, metaNext.seal);
      this.#recordAuditEvent("app.distribution.move", null, {
        appId,
        fromDistribution: source.distribution, fromOwnerUid: source.ownerUid,
        toDistribution: targetIdentity.distribution, toOwnerUid: targetIdentity.ownerUid,
        privilegeLevel: source.privilegeLevel,
        appIdPreserved: true,
        grantsTransferred: false,
        appDataTransferred: false
      });
      return { ...newRecord };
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
        appName: this.#packageRecord(item.session.appId, item.session.uid)?.name || item.session.appId,
        uid: item.session.uid,
        processId: item.session.processId || null,
        capability: item.capability,
        scope: structuredClone(item.scope),
        presentation: item.presentation || "window",
        requestedAt: item.requestedAt
      }));
  }

  _permissionManagerSnapshot(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel permissions manager authority required");
    if (!SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid permissions owner UID");
    const apps = [...this.#installedApps.values()]
      .filter(record => record.distribution === "system" || (record.distribution === "user" && record.ownerUid === uid))
      .map(record => ({
        id: record.id,
        name: record.name,
        version: record.version,
        distribution: record.distribution,
        ownerUid: record.ownerUid,
        privilegeLevel: record.privilegeLevel,
        installMode: record.installMode || "quarantine",
        baseImage: record.baseImage === true,
        systemPackage: record.systemPackage === true,
        requested: [...record.requested]
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id) || a.distribution.localeCompare(b.distribution));
    const grants = [...this.#grants.entries()].map(([key, grant]) => ({
      appId: grant.appId ?? grant.session?.appId ?? key.split(":")[1],
      uid: grant.uid ?? grant.session?.uid ?? key.split(":")[0],
      distribution: grant.distribution || null,
      ownerUid: grant.ownerUid || null,
      capability: grant.capability,
      scope: structuredClone(grant.scope || {}),
      source: grant.source || "user",
      grantedAt: grant.grantedAt ?? null
    })).filter(grant => grant.uid === uid &&
      (grant.distribution === null || grant.distribution === "system" || grant.ownerUid === uid));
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

  async _setAppSecurityMode(authority, appId, installMode, privilegeLevel = "normal",
      privilegeConfirmed = false, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel permissions manager authority required");
    await this.#grantRecoveryPromise;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) ||
        !["quarantine", "isolation", "elevated", "root", "system"].includes(installMode) ||
        !["normal", "privileged", "root"].includes(privilegeLevel) || typeof privilegeConfirmed !== "boolean") {
      throw new KernelError("EINVAL", "Invalid package security or privilege profile update");
    }
    const current = await this.#refreshInstalledAppForPermissionDecision(appId, uid, distribution);
    if (!current) throw new KernelError("ENOENT", "Application is not installed for this UID");
    const identity = normalizePackageIdentity(current);
    const nextMode = installMode;
    if (nextMode === "elevated" && privilegeLevel === "normal") {
      throw new KernelError("EACCES", "Elevated profile requires at least privilegeLevel=privileged");
    }
    if (nextMode === "root" && privilegeLevel !== "root") {
      throw new KernelError("EACCES", "Root profile requires privilegeLevel=root");
    }
    if (nextMode === "system" &&
        (identity.distribution !== "system" || identity.ownerUid !== "system" || privilegeLevel !== "root")) {
      throw new KernelError("EACCES", "System execution profile requires a System-distributed Root package");
    }
    const privilegeRaised = ["normal", "privileged", "root"].indexOf(privilegeLevel) >
      ["normal", "privileged", "root"].indexOf(current.privilegeLevel);
    const elevatedMode = ["elevated", "root", "system"].includes(nextMode);
    const currentElevatedMode = ["elevated", "root", "system"].includes(current.installMode);
    const enteringElevatedMode = elevatedMode && !currentElevatedMode;
    if ((enteringElevatedMode || privilegeRaised) && privilegeConfirmed !== true) {
      throw new KernelError("EACCES", "Increasing privilege requires explicit warning confirmation");
    }
    if (nextMode === current.installMode && privilegeLevel === current.privilegeLevel) {
      return { appId, installMode: nextMode, privilegeLevel, changed: false };
    }
    const nextIdentity = normalizePackageIdentity({ ...identity, privilegeLevel });
    const packageKey = packageRegistryKey(identity);
    const packagePrefix = packageDurablePrefix(identity);
    const grantUid = identity.distribution === "user" ? identity.ownerUid : uid;
    const grantPrefix = "security/package-grants-v3/" + identity.distribution + "/" + identity.ownerUid + "/" + grantUid + "/" + appId + "/";
    const existingMeta = this.#durableStore
      ? await this.#durableStore.get(packagePrefix + "meta") : null;
    if (this.#durableStore &&
        (!existingMeta || existingMeta.schema !== "bap-installed-v2" ||
          existingMeta.appId !== appId || existingMeta.distribution !== identity.distribution ||
          existingMeta.ownerUid !== identity.ownerUid ||
          !(existingMeta.manifestBytes instanceof Uint8Array) ||
          await this.#verifyAppRegistrySeal(appId, existingMeta) !== true)) {
      throw new KernelError("E_INTEGRITY", "Persistent package record is missing or has an invalid identity seal");
    }
    // Durable BAP files are authoritative when IndexedDB-backed storage is active;
    // #files is only a volatile cache and is intentionally not populated at install.
    const manifestBytes = this.#files.get(packageFileRoot(current) + "manifest.json") ||
      existingMeta?.manifestBytes || null;
    if (!(manifestBytes instanceof Uint8Array)) {
      throw new KernelError("E_INTEGRITY", "Installed application manifest is unavailable");
    }
    let manifest;
    try { manifest = JSON.parse(text(manifestBytes)); }
    catch { throw new KernelError("E_INTEGRITY", "Installed application manifest is malformed"); }
    if (manifest?.id !== appId || !Array.isArray(manifest.requested) ||
        manifest.requested.some(capability => typeof capability !== "string" || !REQUESTABLE_PERMISSION_IDS.includes(capability))) {
      throw new KernelError("E_INTEGRITY", "Installed application manifest permissions are invalid");
    }
    const declaredRequested = new Set(manifest.requested);
    if (nextMode === "system") declaredRequested.add("system-api.root.console");
    if (nextMode === "system") declaredRequested.add("system-api.execution.unsandboxed");
    const policyRecord = { ...current, ...nextIdentity };
    declaredRequested.add("input.events");
    const requestedCapabilities = effectiveRequestedCapabilities([...declaredRequested], policyRecord);
    let autoGrantedCapabilities = [];
    if (nextMode === "quarantine") {
      autoGrantedCapabilities = requestedCapabilities.filter(capability => DEFAULT_INSTALL_PERMISSION_IDS.includes(capability) &&
        findAppPermission(capability)?.requiresExplicitConsent !== true);
    } else if (elevatedMode) {
      autoGrantedCapabilities = requestedCapabilities.filter(capability => findAppPermission(capability)?.requiresExplicitConsent !== true &&
        capability !== "application.screen.embed" &&
        (capability !== "files.system.write" || nextMode === "root"));
    }
    if (nextMode === "system") autoGrantedCapabilities.push("system-api.root.console");
    if (nextMode === "system") autoGrantedCapabilities.push("system-api.execution.unsandboxed");
    autoGrantedCapabilities.push("input.events");
    autoGrantedCapabilities = [...new Set(autoGrantedCapabilities)];
    let quarantineProfile = null;
    if (nextMode === "quarantine") {
      quarantineProfile = {
        schema: "quarantine-profile-v1", filesystem: "emulated-app-private",
        moduleSnapshotKind: "router-descriptor-copy",
        systemModuleCopies: (this.#router?.list?.() || []).map(item => structuredClone(typeof item === "string" ? { id: item } : item)),
        routerGeneration: this.#router?.status?.().generation ?? 0,
        executionBoundary: "sandboxed"
      };
    }

    const nextMeta = existingMeta ? {
      ...existingMeta,
      privilegeLevel,
      installMode: nextMode,
      requestedCapabilities,
      autoGrantedCapabilities,
      quarantineProfile,
      distribution: identity.distribution,
      ownerUid: identity.ownerUid
    } : null;
    if (nextMeta) nextMeta.seal = await this.#appRegistrySeal(appId, nextMeta);

    const grantRows = this.#durableStore ? await this.#durableStore.list(grantPrefix) : [];
    const shouldRevoke = record => !requestedCapabilities.includes(record.capability) ||
      !permissionAllowedForApp(policyRecord, record.capability) ||
      (record.source === "install-profile" && !autoGrantedCapabilities.includes(record.capability));
    const revokedRows = grantRows.filter(row => row.value?.appId === appId &&
      row.value?.distribution === identity.distribution && row.value?.ownerUid === identity.ownerUid && shouldRevoke(row.value));
    const newGrantRecords = [];
    for (const capability of autoGrantedCapabilities) {
      const existing = grantRows.find(row => row.value?.appId === appId &&
        row.value?.distribution === identity.distribution && row.value?.ownerUid === identity.ownerUid &&
        row.value?.uid === grantUid && row.value?.capability === capability && !shouldRevoke(row.value));
      const active = [...this.#grants.values()].find(grant => grant.appId === appId && grant.uid === grantUid &&
        grant.distribution === identity.distribution && grant.ownerUid === identity.ownerUid &&
        grant.capability === capability && grant.source !== "install-profile");
      if (existing || active) continue;
      if (current.autoGrantedCapabilities?.includes(capability) && !revokedRows.some(row => row.value?.capability === capability)) continue;
      const descriptor = findAppPermission(capability);
      const scope = descriptor?.scoped ? { all: true } : {};
      const record = {
        schema: "permission-grant-v3", uid: grantUid, appId,
        distribution: identity.distribution, ownerUid: identity.ownerUid,
        capability, scope, source: "install-profile", grantedAt: Date.now()
      };
      record.seal = await this.#grantSeal(record);
      newGrantRecords.push(record);
    }
    const operations = [];
    if (nextMeta) operations.push({ type: "put", key: packagePrefix + "meta", value: nextMeta });
    operations.push(...revokedRows.map(row => ({ type: "delete", key: row.key })));
    for (const record of newGrantRecords) operations.push({
      type: "put", key: this.#grantStorageKey(record.uid, appId, record.capability, current), value: record
    });
    if (operations.length > 10000) throw new KernelError("E2BIG", "Security profile update exceeds durable transaction limit");

    return this.#withDurableLease(this.#packageLockKey(identity), async lease => this.#withGate(async () => {
      const fresh = await this.#refreshInstalledApp(appId, identity.ownerUid, identity.distribution);
      if (!fresh || packageRegistryKey(fresh) !== packageKey) throw new KernelError("ESTALE", "Package changed before security profile update");
      if (this.#durableStore && operations.length) {
        await lease.renew();
        await lease.commit(operations);
      }
      const revokedSet = new Set(revokedRows.map(row => row.value?.capability));
      for (const [grantKey, grant] of [...this.#grants.entries()]) {
        if (grant.appId === appId && grant.uid === grantUid &&
            grant.distribution === identity.distribution && grant.ownerUid === identity.ownerUid &&
            (revokedSet.has(grant.capability) || shouldRevoke(grant))) this.#grants.delete(grantKey);
      }
      for (const record of newGrantRecords) {
        const principal = principalKey({ uid: record.uid, appId,
          packageDistribution: identity.distribution, packageOwnerUid: identity.ownerUid });
        const grantKey = principal + ":" + record.capability + ":" + JSON.stringify(record.scope);
        this.#grants.set(grantKey, { ...record, session: null, managed: true });
      }
      const updated = Object.freeze({ ...fresh, ...nextIdentity,
        installMode: nextMode, requested: requestedCapabilities,
        autoGrantedCapabilities, quarantineProfile });
      this.#installedApps.set(appId, updated);
      if (nextMeta) this.#appRegistrySeals.set(packageKey, nextMeta.seal);
      this.#invalidateAppSessions(appId, fresh);
      this.#recordAuditEvent("app.security_profile.change", null, {
        appId, distribution: identity.distribution, ownerUid: identity.ownerUid,
        previousInstallMode: current.installMode, installMode: nextMode,
        previousPrivilegeLevel: current.privilegeLevel, privilegeLevel,
        revokedCapabilities: [...revokedSet], addedAutoGrants: newGrantRecords.map(record => record.capability)
      });
      return {
        appId,
        previousInstallMode: current.installMode,
        previousPrivilegeLevel: current.privilegeLevel,
        installMode: nextMode,
        privilegeLevel,
        requested: [...requestedCapabilities],
        autoGrantedCapabilities: [...autoGrantedCapabilities],
        changed: true,
        sessionsInvalidated: true
      };
    }));
  }

  async _setAppPermission(authority, appId, capability, enabled, scope = {}, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel permissions manager authority required");
    await this.#grantRecoveryPromise;
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof enabled !== "boolean") {
      throw new KernelError("EINVAL", "Invalid application permission update");
    }
    if (!REQUESTABLE_PERMISSION_IDS.includes(capability)) {
      throw new KernelError("EACCES", "Permission cannot be managed for applications");
    }
    const normalizedScope = enabled ? normalizeGrantScope(capability, scope) : {};
    if (enabled) this.#assertPermissionTarget(normalizedScope, null, true);
    const initial = await this.#refreshInstalledAppForPermissionDecision(appId, uid, distribution);
    if (!initial) throw new KernelError("ENOENT", "Application is not installed for this UID");
    const identity = normalizePackageIdentity(initial);
    return this.#withDurableLease(this.#packageLockKey(identity), async lease => this.#withGate(async () => {
      const app = await this.#refreshInstalledAppForPermissionDecision(appId, uid, identity.distribution);
      if (!app || packageRegistryKey(app) !== packageRegistryKey(identity)) {
        throw new KernelError("ESTALE", "Package identity changed before permission update");
      }
      if ((!app.requested.includes(capability) && capability !== "process.detached.multiple") ||
          !permissionAllowedForApp(app, capability)) {
        throw new KernelError("EACCES", "Application did not request or is not eligible for this permission");
      }
      if (capability === "files.system.write" && enabled &&
          (app.installMode !== "root" || app.privilegeLevel !== "root")) {
        throw new KernelError("EACCES", "System filesystem mutation can only be granted by the confirmed Root profile");
      }
      const principal = principalKey({ uid, appId,
        packageDistribution: app.distribution, packageOwnerUid: app.ownerUid });
      const memoryPrefix = principal + ":" + capability + ":";
      const persistentKey = this.#grantStorageKey(uid, appId, capability, app);
      if (enabled) {
        await this.#persistGrant(uid, appId, capability, normalizedScope, Date.now(), lease, app);
      } else if (this.#durableStore) {
        await lease.renew();
        await lease.commit([{ type: "delete", key: persistentKey }]);
      }
      for (const key of [...this.#grants.keys()]) if (key.startsWith(memoryPrefix)) this.#grants.delete(key);
      for (const pending of this.#pending.values()) {
        if (pending.session?.uid === uid && pending.session?.appId === appId &&
            pending.session?.packageDistribution === app.distribution &&
            pending.session?.packageOwnerUid === app.ownerUid &&
            pending.capability === capability && pending.status === "pending") {
          pending.status = enabled ? "granted" : "denied";
        }
      }
      if (enabled) {
        this.#grants.set(memoryPrefix + JSON.stringify(normalizedScope), {
          appId, uid, distribution: app.distribution, ownerUid: app.ownerUid,
          capability, scope: normalizedScope, session: null,
          grantedAt: Date.now(), managed: true
        });
      }
      this.#recordAuditEvent(enabled ? "permission.manager.grant" : "permission.manager.revoke", null, {
        appId, uid, distribution: app.distribution, ownerUid: app.ownerUid,
        capability, scope: normalizedScope
      });
      return { appId, uid, distribution: app.distribution, ownerUid: app.ownerUid,
        capability, enabled, scope: normalizedScope };
    }));
  }

  async #readInstalledBapPackageFile(record, path) {
    const root = packageFileRoot(record);
    const projectedPath = root + path;
    if (this.#systemFsDeletedPaths.has(projectedPath)) {
      throw new KernelError("ENOENT", "Installed package entry was removed by Root");
    }
    if (this.#systemFsOverrides.has(projectedPath)) {
      return this.#readSystemFsFileForCompare(projectedPath);
    }
    const index = this.#packageFileIndexes.get(packageRegistryKey(record));
    const expectedDigest = index?.digests?.get(path);
    const expectedSize = index?.sizes?.get(path);
    let stored = this.#files.get(root + path);
    if (!stored && this.#durableStore) {
      if (!expectedDigest) throw new KernelError("E_INTEGRITY", "Installed application file has no signed digest descriptor: " + path);
      stored = await this.#durableStore.get("packages-v2/blobs/" + expectedDigest);
    }
    if (!(stored instanceof Uint8Array)) throw new KernelError("EIO", "Installed application file is missing: " + path);
    if (expectedDigest) {
      if (Number.isSafeInteger(expectedSize) && stored.byteLength !== expectedSize) {
        throw new KernelError("E_INTEGRITY", "Installed application file size differs from its signed descriptor: " + path);
      }
      const digest = new Uint8Array(await this.#crypto.subtle.digest("SHA-256", stored));
      const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      if (actual !== expectedDigest) throw new KernelError("E_INTEGRITY", "Installed application file hash differs from its publisher signature: " + path);
    } else if (this.#durableStore) {
      throw new KernelError("E_INTEGRITY", "Installed application file has no signed digest descriptor: " + path);
    }
    return stored.slice();
  }

  async _readInstalledBapEntry(authority, appId, path, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof path !== "string") throw new KernelError("EINVAL", "Invalid application entry request");
    const record = this.#packageRecord(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    if (path !== record.entry) throw new KernelError("EACCES", "Only the registered application entry can be read");
    const stored = await this.#readInstalledBapPackageFile(record, record.entry);
    this.#recordAuditEvent("app.entry.read", null, {
      appId, distribution: record.distribution, ownerUid: record.ownerUid, path: record.entry
    });
    return text(stored);
  }

  _listInstalledBapModules(authority, appId, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid application ID");
    const record = this.#packageRecord(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    return (record.entryPaths || []).filter(path => path.startsWith("code/") && path.endsWith(".js")).sort();
  }

  _listInstalledBapCodeFiles(authority, appId, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid application ID");
    const record = this.#packageRecord(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    return (record.entryPaths || []).filter(path => path.startsWith("code/") && /\.(?:js|css|json)$/.test(path)).sort();
  }

  async _readInstalledBapModule(authority, appId, path, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof path !== "string" ||
        !/^code\/[a-zA-Z0-9._/-]+\.(?:js|css|json)$/.test(path) || path.includes("..") || path.includes("//")) {
      throw new KernelError("EINVAL", "Invalid installed application module path");
    }
    const record = this.#packageRecord(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    if (!record.entryPaths?.includes(path)) throw new KernelError("ENOENT", "Installed application module is not declared");
    const stored = await this.#readInstalledBapPackageFile(record, path);
    if (stored.byteLength > 1024 * 1024) throw new KernelError("EFBIG", "Application module exceeds 1 MiB");
    this.#recordAuditEvent("app.module.read", null, { appId, distribution: record.distribution, ownerUid: record.ownerUid, path });
    return text(stored);
  }

  async _readInstalledBapAsset(authority, appId, path, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof path !== "string" ||
        !/^assets\/[a-zA-Z0-9._/-]{1,200}$/.test(path) || path.includes("..") || path.includes("//")) {
      throw new KernelError("EINVAL", "Invalid installed application asset path");
    }
    const record = this.#packageRecord(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    if (!record.entryPaths?.includes(path)) throw new KernelError("ENOENT", "Installed application asset is not declared");
    const stored = await this.#readInstalledBapPackageFile(record, path);
    if (stored.byteLength > 256 * 1024) throw new KernelError("EFBIG", "Application stylesheet asset exceeds 256 KiB");
    this.#recordAuditEvent("app.asset.read", null, { appId, distribution: record.distribution, ownerUid: record.ownerUid, path });
    return text(stored);
  }

  async _readInstalledBapLocale(authority, appId, locale, uid = "local", distribution = null) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId) || !SAFE_ID.test(uid) || typeof locale !== "string" ||
        !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(locale)) {
      throw new KernelError("EINVAL", "Invalid installed application locale request");
    }
    const record = this.#packageRecord(appId, uid, distribution);
    if (!record) throw new KernelError("ENOENT", "Application is not installed for this UID");
    if (!record.locales?.available?.includes(locale)) {
      throw new KernelError("EACCES", "Requested locale is not declared by the installed package");
    }
    const path = "locales/" + locale + ".json";
    if (!record.entryPaths?.includes(path)) throw new KernelError("ENOENT", "Installed application locale is not declared");
    const stored = await this.#readInstalledBapPackageFile(record, path);
    if (stored.byteLength > 256 * 1024) throw new KernelError("EFBIG", "Application locale catalog exceeds 256 KiB");
    this.#recordAuditEvent("app.locale.read", null, { appId, distribution: record.distribution, ownerUid: record.ownerUid, locale });
    return text(stored);
  }

  _listInstalledBap(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    if (!SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid application owner UID");
    // The launcher inventory is scoped to the active user: it contains that
    // user's packages plus ordinary packages in the shared System distribution.
    // Trusted base-image services/UI are registered through their dedicated
    // system-package lifecycle and must not be duplicated as ordinary shortcuts.
    return [...this.#installedApps.values()]
      .filter(record => record.baseImage !== true && (
        record.distribution === "system" && record.ownerUid === "system" ||
        record.distribution === "user" && record.ownerUid === uid
      ))
      .map(record => ({ ...record, requested: [...record.requested] }));
  }

  _listInstalledPackages(authority, uid = "local") {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES");
    if (!SAFE_ID.test(uid)) throw new KernelError("EINVAL", "Invalid package inventory UID");
    return [...this.#installedApps.values()]
      .filter(record => record.distribution === "system" || (record.distribution === "user" && record.ownerUid === uid))
      .map(record => {
        const localOverrideCount = this.#packageLocalOverrideCount(record);
        return {
          ...record,
          requested: [...record.requested],
          locallyModified: localOverrideCount > 0,
          localOverrideCount
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id) || a.distribution.localeCompare(b.distribution));
  }

  async _isPreinstallSuppressed(authority, appId) {
    if (authority !== SYSTEM_AUTHORITY) throw new KernelError("EACCES", "Kernel app-manager authority required");
    if (!SAFE_ID.test(appId)) throw new KernelError("EINVAL", "Invalid application id");
    if (this.#preinstallSuppressed.has(appId)) return true;
    const marker = await this.#durableStore?.get("packages-v2/system/suppressed/" + appId);
    if (marker?.schema === "preinstall-suppressed-v2" && marker.appId === appId && marker.distribution === "system" && marker.ownerUid === "system") {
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
      mode: "isolation",
      distribution: "system",
      ownerUid: "system",
      systemPackage: true
    }),
    updatePackage: (appId, blob, signature, uid = "local", distribution = null) =>
      kernel._updateBap(SYSTEM_AUTHORITY, appId, blob, signature, uid, distribution),
    uninstallPackage: (appId, uid = "local", distribution = null, maintenanceConfirmed = false) =>
      kernel._uninstallBap(SYSTEM_AUTHORITY, appId, uid, distribution, maintenanceConfirmed),
    moveInstalledApp: (appId, sourceDistribution, targetDistribution, targetOwnerUid, callerUid = "local", confirmed = false) =>
      kernel._moveInstalledBap(SYSTEM_AUTHORITY, appId, sourceDistribution, targetDistribution, targetOwnerUid, callerUid, confirmed),
    permissionsSnapshot: uid => kernel._permissionManagerSnapshot(SYSTEM_AUTHORITY, uid),
    pendingPermissionRequests: () => kernel._pendingPermissionRequests(SYSTEM_AUTHORITY),
    decidePermission: (requestId, approved, scope) =>
      kernel._decideFromTrustedUI(UI_AUTHORITY, requestId, Boolean(approved), scope),
    setAppPermission: (appId, capability, enabled, scope, uid = "local", distribution = null) =>
      kernel._setAppPermission(SYSTEM_AUTHORITY, appId, capability, enabled, scope, uid, distribution),
    setAppSecurityMode: (appId, installMode, privilegeLevel, privilegeConfirmed, uid = "local", distribution = null) =>
      kernel._setAppSecurityMode(SYSTEM_AUTHORITY, appId, installMode, privilegeLevel, privilegeConfirmed, uid, distribution),
    readInstalledEntry: (appId, path, uid = "local", distribution = null) => kernel._readInstalledBapEntry(SYSTEM_AUTHORITY, appId, path, uid, distribution),
    listInstalledModules: (appId, uid = "local", distribution = null) => kernel._listInstalledBapModules(SYSTEM_AUTHORITY, appId, uid, distribution),
    listInstalledCodeFiles: (appId, uid = "local", distribution = null) => kernel._listInstalledBapCodeFiles(SYSTEM_AUTHORITY, appId, uid, distribution),
    readInstalledModule: (appId, path, uid = "local", distribution = null) => kernel._readInstalledBapModule(SYSTEM_AUTHORITY, appId, path, uid, distribution),
    readInstalledAsset: (appId, path, uid = "local", distribution = null) => kernel._readInstalledBapAsset(SYSTEM_AUTHORITY, appId, path, uid, distribution),
    listDesktopProviders: (uid = "local") => kernel._listDesktopProviders(SYSTEM_AUTHORITY, uid),
    readDesktopState: uid => kernel._readDesktopState(SYSTEM_AUTHORITY, uid),
    writeDesktopState: (uid, state) => kernel._writeDesktopState(SYSTEM_AUTHORITY, uid, state),
    readDefaultApps: uid => kernel._readDefaultApps(SYSTEM_AUTHORITY, uid),
    writeDefaultApps: (uid, selectedApps) => kernel._writeDefaultApps(SYSTEM_AUTHORITY, uid, selectedApps),
    readInstalledLocale: (appId, locale, uid = "local", distribution = null) => kernel._readInstalledBapLocale(SYSTEM_AUTHORITY, appId, locale, uid, distribution),
    listInstalledApps: (uid = "local") => kernel._listInstalledBap(SYSTEM_AUTHORITY, uid),
    listInstalledPackages: (uid = "local") => kernel._listInstalledPackages(SYSTEM_AUTHORITY, uid),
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
    vdomCommit: (session, nodeId, descriptor, options) => kernel._system(SYSTEM_AUTHORITY, "vdomCommit", session, nodeId, descriptor, options),
    vdomRead: (session, nodeId) => kernel._system(SYSTEM_AUTHORITY, "vdomRead", session, nodeId),
    vdomReadState: (session, nodeId) => kernel._system(SYSTEM_AUTHORITY, "vdomReadState", session, nodeId),
    vdomReadSource: (session, nodeId) => kernel._system(SYSTEM_AUTHORITY, "vdomReadSource", session, nodeId),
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
