import { APPLICATION_PROCESS_ENTRY_AUTHORITY } from "./application-process-entry-authority.js";
import { KernelError, toBytes } from "./contracts.js";

// Capability-scoped API exposed to untrusted, signed third-party .bap code.
// Privileged registries and control planes remain in the desktop supervisor and
// are available only through the corresponding Router service/capability.
const APPLICATION_METHODS = Object.freeze([
  "process", "layout", "animation", "vdom", "cache", "router", "apps",
  "policy", "network", "scopedStore", "fs", "activities", "ux", "defaults", "documents"
]);

// A non-enumerable supervisor-only hook. The opaque app iframe never receives
// the host target or a DesignPipeline instance; application-sandbox binds this
// hook to the window root and the exact authenticated process session.
export const APPLICATION_API_SURFACE_BINDER = Symbol.for("baklava.application.surface-binder");
export const APPLICATION_API_ANIMATION_BINDER = Symbol.for("baklava.application.animation-binder");

const APP_CACHE_QUOTA = 4 * 1024 * 1024;
const APP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function createAppCache(coreCache, appId) {
  const prefix = "app:" + appId + ":";
  const keyFor = key => {
    if (typeof key !== "string" || !key.trim() || key.length > 256 || key.includes("..")) {
      throw new KernelError("EINVAL", "Invalid application cache key");
    }
    return prefix + key;
  };
  return Object.freeze({
    maxBytes: APP_CACHE_QUOTA,
    digest: value => coreCache.digest(value),
    async put(key, value) {
      const logicalKey = keyFor(key);
      const content = toBytes(value);
      let previousBytes = 0;
      try { previousBytes = (await coreCache.get(logicalKey)).byteLength; }
      catch (error) { if (error?.code !== "ENOENT") throw error; }
      const used = coreCache.status({ prefix }).usedBytes;
      if (used - previousBytes + content.byteLength > APP_CACHE_QUOTA) {
        throw new KernelError("EDQUOT", "Application cache quota exceeded");
      }
      const result = await coreCache.put(logicalKey, content);
      return { sha256: result.sha256, bytes: result.bytes };
    },
    get: key => coreCache.get(keyFor(key)),
    status: () => ({ ...coreCache.status({ prefix }), maxBytes: APP_CACHE_QUOTA })
  });
}

function pickMethods(target, names, overrides = {}) {
  const result = {};
  for (const name of names) {
    if (typeof overrides[name] === "function") result[name] = overrides[name];
    else if (typeof target?.[name] === "function") result[name] = (...args) => target[name](...args);
  }
  return Object.freeze(result);
}

function createApplicationRouter(router) {
  return pickMethods(router, [
    "list", "status", "detach", "process", "processMap",
    "visualGraphRead", "visualGraphCommit", "toolboxNodes", "registerToolboxNodes", "unregisterToolboxNode", "registerNode", "unregisterNode",
    "unregisterGraphHandler", "detachPipelineNode", "executeGraph"
  ], {
    list: () => router.list().map(item => typeof item === "string" ? ({ id: item, pathId: item }) : ({
      id: item.id ?? item.pathId,
      pathId: item.pathId ?? item.id,
      capability: item.capability,
      enabled: item.enabled
    })),
    registerNode: nodeDef => router.registerToolboxNodes([{
      id: nodeDef.id, label: nodeDef.title, kind: "registered",
      category: nodeDef.category, toolboxCategory: nodeDef.toolboxCategory, schemaLevel: nodeDef.schemaLevel,
      inputs: nodeDef.inputs, outputs: nodeDef.outputs,
      hasInnerCanvas: nodeDef.hasInnerCanvas,
      dynamicPorts: nodeDef.dynamicPorts || { enabled: false },
      systemApi: nodeDef.systemApi, requiresCapabilities: nodeDef.requiresCapabilities,
      capabilityCheck: nodeDef.capabilityCheck
    }]),
    unregisterNode: nodeId => router.unregisterToolboxNode(nodeId),
    status: () => {
      const value = router.status();
      return {
        generation: value.generation,
        visualGraphGeneration: value.visualGraphGeneration,
        routeCount: Array.isArray(value.routes) ? value.routes.length : 0
      };
    }
  });
}

function createApplicationNetwork(network) {
  return pickMethods(network, ["request", "status", "detachHandler"], {
    status: () => {
      const value = network.status();
      return {
        path: value.path,
        enabled: value.enabled,
        reason: value.reason,
        generation: value.generation
      };
    }
  });
}

export function createApplicationApi(core, {
  appId, activities = null, requestedCapabilities = [], resolveProcessEntry = null,
  ensureSystemService = null, subscribeAnimationFrames = null
} = {}) {
  if (!core || typeof core !== "object") throw new TypeError("Core API is required");
  if (!APP_ID.test(appId || "")) throw new KernelError("EINVAL", "Application API requires a bound appId");
  const router = createApplicationRouter(core.router);
  const baseProcess = pickMethods(core.process, [
    "status", "reserveMemory", "releaseMemory",
    "storeRenderObject", "readRenderObject", "releaseRenderObject",
    "signal", "exit", "heapAllocate", "heapWrite", "heapRead",
    "heapStoreObject", "heapLoadObject", "heapRelease"
  ]);
  const launchApplicationProcess = async (method, session, descriptor) => {
    if (typeof resolveProcessEntry !== "function") {
      throw new KernelError("ENOTSUP", "Application Worker entry resolution is unavailable");
    }
    const allowed = new Set(["name", "entryPath", "args", "resourceLimits"]);
    if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor) ||
        Object.keys(descriptor).some(key => !allowed.has(key)) ||
        typeof descriptor.entryPath !== "string" ||
        !/^code\/[a-zA-Z0-9._/-]+\.js$/.test(descriptor.entryPath) ||
        descriptor.entryPath.includes("..") || descriptor.entryPath.includes("//")) {
      throw new KernelError("EINVAL", "Application Worker must use an app-relative code/*.js entryPath");
    }
    const entryUrl = await resolveProcessEntry(session, descriptor.entryPath);
    if (typeof entryUrl !== "string" || !entryUrl.startsWith("blob:")) {
      throw new KernelError("EACCES", "Supervisor did not provide an isolated package Worker URL");
    }
    const { entryPath: _entryPath, ...workerOptions } = descriptor;
    Object.defineProperty(workerOptions, APPLICATION_PROCESS_ENTRY_AUTHORITY, {
      value: true, enumerable: false, configurable: false, writable: false
    });
    workerOptions.entryUrl = entryUrl;
    const target = core.process?.[method];
    if (typeof target !== "function") throw new KernelError("ENOSYS", "Kernel process method is unavailable");
    return target.call(core.process, session, workerOptions);
  };
  const process = Object.freeze({
    ...baseProcess,
    spawn: (session, descriptor) => launchApplicationProcess("spawn", session, descriptor),
    startIndependent: (session, descriptor) =>
      launchApplicationProcess("startIndependent", session, descriptor)
  });
  const apps = Array.isArray(requestedCapabilities) && requestedCapabilities.includes("system.app-inventory.read") &&
    typeof core.kernel?.router?.process === "function" ? Object.freeze({
    async list(session, options = {}) {
      if (!options || typeof options !== "object" || Array.isArray(options) ||
          (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)) {
        throw new KernelError("EINVAL", "Application inventory options must be a plain object");
      }
      const allowed = new Set(["offset", "limit"]);
      if (Object.keys(options).some(key => !allowed.has(key))) {
        throw new KernelError("EINVAL", "Unknown application inventory option");
      }
      const offset = options.offset ?? 0;
      const limit = options.limit ?? 48;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000 ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 48) {
        throw new KernelError("EINVAL", "Invalid application inventory options");
      }
      if (typeof core.policy?.check === "function" &&
          !core.policy.check(session, "system.app-inventory.read")) {
        throw new KernelError("EACCES", "Application inventory permission is not granted");
      }
      if (typeof ensureSystemService === "function") {
        const serviceSession = await ensureSystemService("com.system.app-manager");
        if (!serviceSession) {
          throw new KernelError("ENOTCONN", "Application inventory service could not be started");
        }
      }
      return core.kernel.router.process(session, "system.app-inventory", {
        action: "list", offset, limit
      });
    }
  }) : null;
  const api = {
    version: core.version,
    process,
    layout: core.layout,
    animation: Object.freeze({
      ...pickMethods(core.animation, ["getSharedElementTransform", "springKeyframes"]),
      async create(session, descriptor) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.animation");
        return core.kernel.router.process(session, "system.animation", { action: "create", descriptor });
      },
      async update(session, id, patch) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.animation");
        return core.kernel.router.process(session, "system.animation", { action: "update", id, patch });
      },
      async remove(session, id) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.animation");
        return core.kernel.router.process(session, "system.animation", { action: "remove", id });
      },
      async read(session, id) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.animation");
        return core.kernel.router.process(session, "system.animation", { action: "read", id });
      },
      async readAll(session) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.animation");
        return core.kernel.router.process(session, "system.animation", { action: "read-all" });
      }
    }),
    vdom: core.vdom,
    cache: createAppCache(core.cache, appId),
    router,
    ...(apps ? { apps } : {}),
    policy: core.policy,
    network: createApplicationNetwork(core.network),
    scopedStore: core.scopedStore,
    fs: core.fs
  };
  if (core.kernel?.router?.process) {
    api.defaults = Object.freeze({
      async get(session, role) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.defaults");
        return core.kernel.router.process(session, "system.default-apps", { action: "resolve", role });
      }
    });
    api.ux = Object.freeze({
      async getTemplates(session) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.ux");
        return core.kernel.router.process(session, "system.ux", { action: "templates" });
      },
      async resolveLayout(session, layout) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.ux");
        return core.kernel.router.process(session, "system.ux", { action: "resolve-layout", layout });
      },
      async resolveScreenSequence(session, sequence) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.ux");
        return core.kernel.router.process(session, "system.ux", { action: "resolve-screen-sequence", sequence });
      },
      async resolveBackgroundScreen(session, intent) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.ux");
        return core.kernel.router.process(session, "system.ux", { action: "resolve-background-screen", intent });
      },
      async resolveFab(session, config) {
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.design");
        if (typeof ensureSystemService === "function") await ensureSystemService("com.system.ux");
        return core.kernel.router.process(session, "system.ux", { action: "resolve-fab", config });
      }
    });
    const uxRequest = async (session, request) => {
      if (typeof ensureSystemService === "function") await ensureSystemService("com.system.ux");
      return core.kernel.router.process(session, "system.ux", request);
    };
    api.documents = Object.freeze({
      open: (session, path, target) => uxRequest(session, { action: "document-open", path, target }),
      readChunk: (session, documentId, offset, length = 12 * 1024) =>
        uxRequest(session, { action: "document-read", documentId, offset, length }),
      status: (session, documentId) => uxRequest(session, { action: "document-status", documentId }),
      beginWrite: (session, documentId, size) =>
        uxRequest(session, { action: "document-begin-write", documentId, size }),
      writeChunk: (session, documentId, offset, data) =>
        uxRequest(session, { action: "document-write", documentId, offset, data }),
      abortWrite: (session, documentId) => uxRequest(session, { action: "document-abort-write", documentId }),
      reset: (session, documentId) => uxRequest(session, { action: "document-reset", documentId }),
      commit: (session, documentId) => uxRequest(session, { action: "document-commit", documentId }),
      close: (session, documentId) => uxRequest(session, { action: "document-close", documentId })
    });
  }
  if (activities) {
    api.activities = Object.freeze({
      startActivity: (session, intent) => activities.startActivity(session, intent),
      finishActivity: (session, result = null) => activities.finishActivity(session, result),
      back: session => activities.backActivity(session),
      embedActivity: (session, intent, slotId, bounds) =>
        activities.embedActivity(session, intent, slotId, bounds),
      updateEmbeddedSurface: (session, surfaceId, bounds) =>
        activities.updateEmbeddedSurface(session, surfaceId, bounds),
      unembedActivity: (session, surfaceId) => activities.unembedActivity(session, surfaceId)
    });
  }
  if (Array.isArray(requestedCapabilities) && requestedCapabilities.includes("ui.design")) {
    Object.defineProperty(api, APPLICATION_API_SURFACE_BINDER, {
      enumerable: false,
      value: ({ root, session: boundSession } = {}) => {
        if (!root || !boundSession || typeof core.design?.openPopup !== "function" ||
            typeof core.design?.openDialog !== "function") {
          throw new KernelError("ENOSYS", "The system UX surface is unavailable");
        }
        const popups = new Map();
        const forgetPopup = popupId => {
          const closeDescendants = parentId => {
            for (const [childId, child] of [...popups]) {
              if (child.parentId !== parentId) continue;
              closeDescendants(childId);
              popups.delete(childId);
            }
          };
          closeDescendants(popupId);
          popups.delete(popupId);
        };
        const onPopupDismiss = event => {
          const popupId = String(event?.detail?.popupId || "");
          if (popupId) forgetPopup(popupId);
        };
        root.addEventListener?.("baklava:design-dismiss", onPopupDismiss);
        const assertSession = caller => {
          if (caller !== boundSession) {
            throw new KernelError("EACCES", "UX popup belongs to another application session");
          }
        };
        const getTarget = (options = {}) => {
          const parentId = options?.parentId;
          if (parentId === undefined || parentId === null || parentId === "") return root;
          const parent = popups.get(parentId);
          if (!parent) throw new KernelError("ESTALE", "Parent UX popup is no longer active");
          return parent.handle;
        };
        const cleanOptions = options => {
          const { parentId: _parentId, ...rest } = options || {};
          return rest;
        };
        const remember = (handle, options = {}) => {
          if (popups.size >= 32) {
            handle.close();
            throw new KernelError("EBUSY", "Application UX popup limit reached");
          }
          popups.set(handle.id, {
            handle,
            parentId: options?.parentId ? String(options.parentId) : null
          });
          return Object.freeze({ id: handle.id });
        };
        return Object.freeze({
          async openPopup(caller, tree, options = {}) {
            assertSession(caller);
            const handle = await core.design.openPopup(
              tree, getTarget(options), caller, cleanOptions(options)
            );
            return remember(handle, options);
          },
          async openDialog(caller, tree, options = {}) {
            assertSession(caller);
            const handle = await core.design.openDialog(
              tree, getTarget(options), caller, cleanOptions(options)
            );
            return remember(handle, options);
          },
          async updatePopup(caller, popupId, tree) {
            assertSession(caller);
            const record = popups.get(popupId);
            if (!record) throw new KernelError("ESTALE", "UX popup is no longer active");
            await record.handle.update(tree);
            return true;
          },
          closePopup(caller, popupId) {
            assertSession(caller);
            const record = popups.get(popupId);
            if (!record) return false;
            forgetPopup(popupId);
            return record.handle.close();
          }
        });
      }
    });
  }
  if (typeof subscribeAnimationFrames === "function") {
    Object.defineProperty(api, APPLICATION_API_ANIMATION_BINDER, {
      enumerable: false,
      value: ({ session, emit } = {}) => {
        if (!session?.processId || typeof emit !== "function") {
          throw new KernelError("EINVAL", "Animation subscription requires a bound process and event sink");
        }
        return subscribeAnimationFrames(session, emit);
      }
    });
  }
  if (core.kernel) {
    api.kernel = Object.freeze({
      router,
      objects: pickMethods(core.kernel.objects, ["get", "set", "delete"])
    });
  }
  return Object.freeze(api);
}