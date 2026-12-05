import { estimatePackageMemoryBudget } from "./system-package-runtime.js";

const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const IMPORT_SPECIFIER = /\b(?:from\s*|import\s*\(\s*|import\s+)(["'])(\.\.?\/[^"']+)\1/g;

function resolveModulePath(fromPath, specifier, available) {
  if (specifier.includes("?") || specifier.includes("#") || specifier.includes("\\")) {
    throw new Error("Unsupported package module import: " + specifier);
  }
  const parts = fromPath.split("/");
  parts.pop();
  for (const segment of specifier.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length <= 1) throw new Error("Application module import escapes code root: " + specifier);
      parts.pop();
    } else parts.push(segment);
  }
  let target = parts.join("/");
  if (!target.endsWith(".js")) {
    if (available.has(target + ".js")) target += ".js";
    else if (available.has(target + "/index.js")) target += "/index.js";
  }
  if (!available.has(target)) throw new Error("Imported application module is missing: " + target);
  return target;
}

/** LRU source cache for ordinary BAPs. Sources are handed to the app sandbox only on launch. */
export function createInstalledPackageSourceCache({
  systemServices,
  memoryBudget = () => estimatePackageMemoryBudget(),
  maxCacheBytes = DEFAULT_MAX_BYTES
} = {}) {
  if (typeof systemServices?.listInstalledModules !== "function" ||
      typeof systemServices?.readInstalledModule !== "function" ||
      typeof memoryBudget !== "function") {
    throw new TypeError("Installed package cache dependencies are required");
  }
  const entries = new Map();
  const pending = new Map();
  let cacheBytes = 0;

  function budget() {
    let value = 0;
    try { value = Number(memoryBudget()); } catch {}
    return Math.max(0, Math.min(maxCacheBytes, Number.isFinite(value) ? value : 0));
  }

  function trim(targetBytes = budget()) {
    const target = Math.max(0, Number(targetBytes) || 0);
    const lru = [...entries.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt);
    while (cacheBytes > target && lru.length) {
      const [key, entry] = lru.shift();
      entries.delete(key);
      cacheBytes = Math.max(0, cacheBytes - entry.bytes);
    }
    return Object.freeze({ entries: entries.size, bytes: cacheBytes, budgetBytes: target });
  }

  async function read(appId, path) {
    const key = appId + "\u0000" + path;
    const cached = entries.get(key);
    if (cached) {
      cached.usedAt = Date.now();
      return cached.source;
    }
    let request = pending.get(key);
    if (!request) {
      request = Promise.resolve(systemServices.readInstalledModule(appId, path)).then(source => {
        const text = String(source);
        const size = new TextEncoder().encode(text).byteLength;
        const available = budget();
        if (available > 0 && size <= available) {
          trim(Math.max(0, available - size));
          if (cacheBytes + size <= available) {
            entries.set(key, { source: text, bytes: size, usedAt: Date.now() });
            cacheBytes += size;
          }
        }
        return text;
      }).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return request;
  }

  async function load(appId, entryPath = "code/main.js") {
    trim(budget());
    const paths = await systemServices.listInstalledModules(appId);
    if (!Array.isArray(paths) || !paths.length || paths.length > 128 ||
        paths.some(path => typeof path !== "string" || !/^code\/[a-zA-Z0-9._/-]+\.js$/.test(path) || path.includes(".."))) {
      throw new Error("Invalid installed BAP JavaScript module inventory: " + appId);
    }
    const available = new Set(paths);
    if (!available.has(entryPath)) throw new Error("Application entry module is missing: " + entryPath);

    const loaded = new Map();
    const visited = new Set();
    let frontier = [entryPath];
    while (frontier.length) {
      const batch = [...new Set(frontier)].filter(path => !visited.has(path));
      frontier = [];
      if (!batch.length) continue;
      if (visited.size + batch.length > 128) {
        throw new Error("Application import graph exceeds the 128-module limit: " + appId);
      }
      for (const path of batch) visited.add(path);
      const sources = await Promise.all(batch.map(path => read(appId, path)));
      for (let index = 0; index < batch.length; index++) {
        const path = batch[index];
        const source = sources[index];
        loaded.set(path, source);
        IMPORT_SPECIFIER.lastIndex = 0;
        for (const match of source.matchAll(IMPORT_SPECIFIER)) {
          const dependency = resolveModulePath(path, match[2], available);
          if (!visited.has(dependency)) frontier.push(dependency);
        }
      }
    }

    const modules = Object.fromEntries(loaded);
    let styles = "";
    try {
      const css = await systemServices.readInstalledAsset(appId, "assets/style.css");
      styles = String(css);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    return Object.freeze({ modules, styles, entry: entryPath,
      bytes: [...loaded.values()].reduce((sum, source) =>
        sum + new TextEncoder().encode(source).byteLength, new TextEncoder().encode(styles).byteLength) });
  }

  async function prepare(appId, entryPath = "code/main.js") {
    const availableBytes = budget();
    if (availableBytes <= 0) return Object.freeze({ prepared: false, bytes: 0, reason: "memory_budget" });
    const paths = await systemServices.listInstalledModules(appId);
    if (!Array.isArray(paths) || !paths.length || paths.length > 128 ||
        paths.some(path => typeof path !== "string" || !/^code\/[a-zA-Z0-9._/-]+\.js$/.test(path) || path.includes(".."))) {
      throw new Error("Invalid installed BAP JavaScript module inventory: " + appId);
    }
    const available = new Set(paths);
    if (!available.has(entryPath)) entryPath = available.has("code/main.js") ? "code/main.js" : paths[0];
    const visited = new Set();
    const queue = [entryPath];
    let preparedBytes = 0;
    while (queue.length && budget() > 0) {
      const path = queue.shift();
      if (visited.has(path)) continue;
      visited.add(path);
      const source = await read(appId, path);
      preparedBytes += new TextEncoder().encode(source).byteLength;
      IMPORT_SPECIFIER.lastIndex = 0;
      for (const match of source.matchAll(IMPORT_SPECIFIER)) {
        queue.push(resolveModulePath(path, match[2], available));
      }
    }
    return Object.freeze({ prepared: preparedBytes > 0, bytes: preparedBytes,
      reason: preparedBytes ? null : "memory_budget" });
  }

  function invalidate(appId) {
    const prefix = appId + "\u0000";
    for (const [key, entry] of entries) {
      if (!key.startsWith(prefix)) continue;
      entries.delete(key);
      cacheBytes = Math.max(0, cacheBytes - entry.bytes);
    }
  }

  return Object.freeze({
    load,
    prepare,
    trim,
    invalidate,
    purge() { return trim(0); },
    status() { return Object.freeze({ entries: entries.size, bytes: cacheBytes, budgetBytes: budget() }); }
  });
}
