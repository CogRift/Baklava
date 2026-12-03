import { KernelError, toBytes } from "./contracts.js";

// Capability-scoped API exposed to untrusted, signed third-party .bap code.
// Privileged registries and control planes remain in the desktop supervisor and
// are available only through the corresponding Router service/capability.
const APPLICATION_METHODS = Object.freeze([
  "layout", "animation", "vdom", "cache", "router",
  "policy", "network", "scopedStore", "fs"
]);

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
    "visualGraphRead", "visualGraphCommit", "unregisterGraphHandler",
    "detachPipelineNode", "executeGraph"
  ], {
    list: () => router.list().map(item => typeof item === "string" ? ({ id: item, pathId: item }) : ({
      id: item.id ?? item.pathId,
      pathId: item.pathId ?? item.id,
      capability: item.capability,
      enabled: item.enabled
    })),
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

export function createApplicationApi(core, { appId } = {}) {
  if (!core || typeof core !== "object") throw new TypeError("Core API is required");
  if (!APP_ID.test(appId || "")) throw new KernelError("EINVAL", "Application API requires a bound appId");
  const router = createApplicationRouter(core.router);
  const api = {
    version: core.version,
    layout: core.layout,
    animation: pickMethods(core.animation, ["getSharedElementTransform", "springKeyframes"]),
    vdom: core.vdom,
    cache: createAppCache(core.cache, appId),
    router,
    policy: core.policy,
    network: createApplicationNetwork(core.network),
    scopedStore: core.scopedStore,
    fs: core.fs
  };
  if (core.kernel) {
    api.kernel = Object.freeze({
      router,
      objects: pickMethods(core.kernel.objects, ["get", "set", "delete"])
    });
  }
  return Object.freeze(api);
}
