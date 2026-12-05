import { KernelError } from "./contracts.js";
import { prepareSandboxModules } from "./application-sandbox.js";

const ALIAS_IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])@baklava\/app\/([^"']+)\2/g;
const DYNAMIC_IMPORT = /\bimport\s*\(([^)]*)\)/g;

function importedPaths(source) {
  const paths = new Set();
  ALIAS_IMPORT.lastIndex = 0;
  for (const match of source.matchAll(ALIAS_IMPORT)) paths.add(match[3]);
  DYNAMIC_IMPORT.lastIndex = 0;
  for (const match of source.matchAll(DYNAMIC_IMPORT)) {
    const argument = match[1].trim();
    if (!/^(?:"[^"]+"|'[^']+')$/.test(argument)) {
      throw new KernelError("EACCES", "Application Worker cannot use computed or non-literal dynamic imports");
    }
  }
  return [...paths];
}

/**
 * Builds a Worker entry exclusively from one installed BAP's validated modules.
 * All static and literal dynamic imports become blob URLs for that same package;
 * URLs are retained until the package is unregistered/updated and then revoked.
 */
export function createApplicationWorkerEntry(modules, entryPath, {
  URLApi = globalThis.URL,
  BlobCtor = globalThis.Blob
} = {}) {
  if (!URLApi || typeof URLApi.createObjectURL !== "function" ||
      typeof URLApi.revokeObjectURL !== "function" || typeof BlobCtor !== "function") {
    throw new KernelError("ENOSYS", "Application Worker module URLs are unavailable");
  }
  const prepared = prepareSandboxModules(modules, entryPath);
  const urls = new Map();
  const active = new Set();
  const created = new Set();

  const build = path => {
    if (urls.has(path)) return urls.get(path);
    if (active.has(path)) {
      throw new KernelError("ELOOP", "Circular imports are not supported in isolated application Workers: " + path);
    }
    const source = prepared[path];
    if (typeof source !== "string") throw new KernelError("ENOENT", "Application Worker module is missing: " + path);
    active.add(path);
    const dependencies = importedPaths(source);
    const dependencyUrls = new Map();
    for (const dependency of dependencies) {
      if (!Object.hasOwn(prepared, dependency)) {
        throw new KernelError("EACCES", "Application Worker import escapes its installed package: " + dependency);
      }
      dependencyUrls.set(dependency, build(dependency));
    }
    active.delete(path);
    ALIAS_IMPORT.lastIndex = 0;
    const rewritten = source.replace(ALIAS_IMPORT, (full, prefix, quote, dependency) => {
      const url = dependencyUrls.get(dependency);
      if (!url) throw new KernelError("EACCES", "Unresolved isolated Worker import: " + dependency);
      return prefix + quote + url + quote;
    });
    const url = URLApi.createObjectURL(new BlobCtor([rewritten], { type: "text/javascript" }));
    urls.set(path, url);
    created.add(url);
    return url;
  };

  try {
    const entryUrl = build(entryPath);
    let released = false;
    return Object.freeze({
      entryUrl,
      release() {
        if (released) return false;
        released = true;
        for (const url of created) {
          try { URLApi.revokeObjectURL(url); } catch {}
        }
        created.clear();
        urls.clear();
        return true;
      },
      get moduleCount() { return urls.size; }
    });
  } catch (error) {
    for (const url of created) {
      try { URLApi.revokeObjectURL(url); } catch {}
    }
    throw error;
  }
}
