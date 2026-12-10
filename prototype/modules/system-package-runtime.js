const IMPORT_SPECIFIER = /(\bfrom\s*|\bimport\s+|\bimport\s*\(\s*)(["'])(\.\.?\/[^"']+)\2(\s*\))?/g;
const DEFAULT_CACHE_LIMIT = 48 * 1024 * 1024;

function cleanSpecifier(specifier) {
  return specifier.split(/[?#]/, 1)[0];
}

function resolvePackagePath(fromPath, specifier) {
  const resolved = cleanSpecifier(specifier);
  const stack = fromPath.split("/");
  stack.pop();
  for (const part of resolved.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length <= 1) throw new Error("System package import escapes code root: " + specifier);
      stack.pop();
    } else stack.push(part);
  }
  const path = stack.join("/");
  if (!path.startsWith("code/")) throw new Error("System package import is outside code/: " + specifier);
  return path;
}

/** A conservative estimate. Storage quota is intentionally not used as RAM. */
export function estimatePackageMemoryBudget({
  performanceRef = globalThis.performance,
  navigatorRef = globalThis.navigator,
  maximumBytes = DEFAULT_CACHE_LIMIT
} = {}) {
  const memory = performanceRef?.memory;
  if (Number.isFinite(memory?.jsHeapSizeLimit) && Number.isFinite(memory?.usedJSHeapSize)) {
    const free = Math.max(0, memory.jsHeapSizeLimit - memory.usedJSHeapSize);
    // Keep at least 80% of the currently available JS heap outside this cache.
    return Math.max(0, Math.min(maximumBytes, Math.floor(free * 0.2) - 8 * 1024 * 1024));
  }
  const deviceMemory = Number(navigatorRef?.deviceMemory);
  if (Number.isFinite(deviceMemory) && deviceMemory > 0) {
    if (deviceMemory < 3) return 0;
    return Math.min(maximumBytes, Math.floor(deviceMemory * 4 * 1024 * 1024));
  }
  // Without a memory estimate, on-demand loading still works; background warming stays off.
  return 0;
}

/**
 * Loads signed system BAP source from Kernel storage on demand. Only the import
 * branch rooted at the requested entry is materialized. `prepare()` may warm
 * those Blob-backed module sources during browser idle time without executing
 * them. Cache eviction revokes unimported Blob URLs; JS engines do not expose a
 * reliable API to unload an already imported ESM module from the document realm.
 */
export function createSystemPackageRuntime({
  systemServices,
  documentRef = globalThis.document,
  BlobCtor = globalThis.Blob,
  URLApi = globalThis.URL,
  importModule = specifier => import(specifier),
  memoryBudget = () => estimatePackageMemoryBudget(),
  maxCacheBytes = DEFAULT_CACHE_LIMIT,
  onCacheChange = null
} = {}) {
  if (!systemServices?.listInstalledCodeFiles || !systemServices?.readInstalledModule ||
      typeof BlobCtor !== "function" || typeof URLApi?.createObjectURL !== "function" ||
      typeof URLApi?.revokeObjectURL !== "function" || typeof importModule !== "function" ||
      typeof memoryBudget !== "function") {
    throw new TypeError("System package runtime dependencies are required");
  }

  const bundles = new Map();
  const pendingBundles = new Map();
  let cacheBytes = 0;

  const notify = () => {
    try { onCacheChange?.(Object.freeze({
      entries: bundles.size,
      bytes: cacheBytes,
      budgetBytes: currentBudget()
    })); } catch {}
  };
  const currentBudget = () => {
    let value = 0;
    try { value = Number(memoryBudget()); } catch {}
    return Math.max(0, Math.min(maxCacheBytes, Number.isFinite(value) ? value : 0));
  };

  function disposeBundle(bundle) {
    if (!bundle || bundle.disposed) return;
    bundle.disposed = true;
    for (const url of bundle.urls) {
      try { URLApi.revokeObjectURL(url); } catch {}
    }
    bundle.urls.clear();
    bundle.urlCache.clear();
    bundle.importPromises.clear();
    cacheBytes = Math.max(0, cacheBytes - (bundle.cached ? bundle.bytes : 0));
    bundle.cached = false;
    if (bundles.get(bundle.appId) === bundle) bundles.delete(bundle.appId);
    notify();
  }

  function trim(targetBytes = currentBudget()) {
    const target = Math.max(0, Number(targetBytes) || 0);
    const candidates = [...bundles.values()]
      .filter(bundle => bundle.refs === 0)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    while (cacheBytes > target && candidates.length) disposeBundle(candidates.shift());
    notify();
    return Object.freeze({ entries: bundles.size, bytes: cacheBytes, budgetBytes: target });
  }

  async function createBundle(appId) {
    const paths = await systemServices.listInstalledCodeFiles(appId, "system", "system");
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 1000) {
      throw new Error("System package code file inventory is invalid: " + appId);
    }
    const fileSet = new Set(paths);
    const urlCache = new Map();
    const pending = new Map();
    const urls = new Set();
    let bytes = 0;
    const bundle = {
      appId, fileSet, urlCache, urls, bytes, refs: 0,
      cached: false, disposed: false, imported: new Map(), importPromises: new Map(),
      lastUsed: Date.now(), createModuleUrl: null
    };

    const createModuleUrl = (path, ancestry = []) => {
      if (bundle.disposed) return Promise.reject(new Error("System package cache entry was evicted: " + appId));
      if (ancestry.includes(path)) return Promise.reject(new Error("Circular system package module dependency: " + path));
      if (urlCache.has(path)) return Promise.resolve(urlCache.get(path));
      const existing = pending.get(path);
      if (existing) return existing;
      if (!fileSet.has(path)) return Promise.reject(new Error("System package module is missing: " + path));
      const nextAncestry = [...ancestry, path];
      const task = (async () => {
        const content = await systemServices.readInstalledModule(appId, path, "system", "system");
        const source = String(content);
        bytes += new TextEncoder().encode(source).byteLength;
        let url;
        if (path.endsWith(".json")) {
          url = URLApi.createObjectURL(new BlobCtor([source], { type: "application/json" }));
        } else if (path.endsWith(".css")) {
          const javascript = [
            "const css = " + JSON.stringify(source) + ";",
            "const style = document.createElement('style');",
            "style.dataset.systemPackage = " + JSON.stringify(appId) + ";",
            "style.textContent = css;",
            "(document.head || document.documentElement).append(style);",
            "export default style;"
          ].join("\n");
          url = URLApi.createObjectURL(new BlobCtor([javascript], { type: "text/javascript" }));
        } else if (path.endsWith(".js")) {
          const imports = new Map();
          IMPORT_SPECIFIER.lastIndex = 0;
          for (const match of source.matchAll(IMPORT_SPECIFIER)) {
            const specifier = match[3];
            if (!imports.has(specifier)) {
              imports.set(specifier, await createModuleUrl(
                resolvePackagePath(path, specifier), nextAncestry
              ));
            }
          }
          IMPORT_SPECIFIER.lastIndex = 0;
          const rewritten = source.replace(IMPORT_SPECIFIER, (full, prefix, quote, specifier, suffix = "") =>
            prefix + JSON.stringify(imports.get(specifier)) + suffix
          );
          url = URLApi.createObjectURL(new BlobCtor([rewritten], { type: "text/javascript" }));
        } else {
          throw new Error("Unsupported system package source file: " + path);
        }
        urlCache.set(path, url);
        urls.add(url);
        const previousBytes = bundle.bytes;
        bundle.bytes = bytes;
        if (bundle.cached && bytes > previousBytes) cacheBytes += bytes - previousBytes;
        return url;
      })().finally(() => pending.delete(path));
      pending.set(path, task);
      return task;
    };
    bundle.createModuleUrl = createModuleUrl;
    return bundle;
  }

  async function getBundle(appId) {
    const cached = bundles.get(appId);
    if (cached && !cached.disposed) {
      cached.lastUsed = Date.now();
      return cached;
    }
    let pending = pendingBundles.get(appId);
    if (!pending) {
      pending = createBundle(appId).finally(() => pendingBundles.delete(appId));
      pendingBundles.set(appId, pending);
    }
    return pending;
  }

  function retainIfRoom(bundle) {
    if (bundle.cached || bundle.disposed) return bundle.cached;
    const budget = currentBudget();
    if (budget <= 0 || bundle.bytes > budget) return false;
    trim(Math.max(0, budget - bundle.bytes));
    if (cacheBytes + bundle.bytes > budget) return false;
    bundle.cached = true;
    cacheBytes += bundle.bytes;
    bundles.set(bundle.appId, bundle);
    notify();
    return true;
  }

  function makeLease(bundle, entryPath, module) {
    bundle.lastUsed = Date.now();
    let released = false;
    return Object.freeze({
      module,
      get bytes() { return bundle.bytes; },
      getModuleUrl(path) {
        if (typeof path !== "string" || !bundle.fileSet.has(path)) {
          throw new Error("System package module is not installed: " + String(path));
        }
        bundle.lastUsed = Date.now();
        return bundle.createModuleUrl(path).then(url => {
          if (bundle.cached) trim(currentBudget());
          return url;
        });
      },
      async release() {
        if (released) return;
        released = true;
        bundle.refs = Math.max(0, bundle.refs - 1);
        bundle.lastUsed = Date.now();
        if (!bundle.cached) disposeBundle(bundle);
        else trim(currentBudget());
      },
      async dispose() { return this.release(); }
    });
  }

  async function prepare(appId, entryPaths = ["code/main.js"]) {
    if (!Array.isArray(entryPaths) || entryPaths.length < 1 || entryPaths.length > 16 ||
        entryPaths.some(path => typeof path !== "string" || !path.startsWith("code/"))) {
      throw new TypeError("System package prepare entry paths are invalid");
    }
    const budget = currentBudget();
    trim(budget);
    if (budget <= 0) return Object.freeze({ prepared: false, bytes: 0, reason: "memory_budget" });
    const bundle = await getBundle(appId);
    bundle.refs += 1;
    try {
      for (const path of entryPaths) await bundle.createModuleUrl(path);
      bundle.lastUsed = Date.now();
      const retained = retainIfRoom(bundle);
      if (retained) trim(currentBudget());
      if (!retained || !bundle.cached || bundle.disposed) {
        return Object.freeze({ prepared: false, bytes: bundle.bytes, reason: "memory_budget" });
      }
      return Object.freeze({ prepared: true, bytes: bundle.bytes });
    } catch (error) {
      throw error;
    } finally {
      bundle.refs = Math.max(0, bundle.refs - 1);
      if (!bundle.cached && bundle.refs === 0) disposeBundle(bundle);
      else trim(currentBudget());
    }
  }

  return Object.freeze({
    async load(appId, entryPath = "code/main.js") {
      if (typeof entryPath !== "string" || !entryPath.startsWith("code/")) {
        throw new TypeError("System package entry path is invalid");
      }
      trim(currentBudget());
      const bundle = await getBundle(appId);
      bundle.refs += 1; // Pin during URL creation/import so pressure cleanup cannot revoke it.
      let module;
      try {
        const entryUrl = await bundle.createModuleUrl(entryPath);
        bundle.lastUsed = Date.now();
        // A demand-loaded bundle may be retained when memory allows; otherwise it
        // is pinned only for the lifetime of the returned lease.
        retainIfRoom(bundle);
        if (!bundle.imported.has(entryPath)) {
          let pendingImport = bundle.importPromises.get(entryPath);
          if (!pendingImport) {
            pendingImport = Promise.resolve(importModule(entryUrl)).then(imported => {
              bundle.imported.set(entryPath, imported);
              return imported;
            }).finally(() => bundle.importPromises.delete(entryPath));
            bundle.importPromises.set(entryPath, pendingImport);
          }
          await pendingImport;
        }
        module = bundle.imported.get(entryPath);
      } catch (error) {
        bundle.refs = Math.max(0, bundle.refs - 1);
        if (!bundle.cached && bundle.refs === 0) disposeBundle(bundle);
        else trim(currentBudget());
        throw error;
      }
      return makeLease(bundle, entryPath, module);
    },
    prepare,
    trim,
    purge() { return trim(0); },
    status() {
      return Object.freeze({
        entries: bundles.size,
        bytes: cacheBytes,
        budgetBytes: currentBudget(),
        pinnedEntries: [...bundles.values()].filter(bundle => bundle.refs > 0).length
      });
    }
  });
}
