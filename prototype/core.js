const CONTRACTS = Object.freeze({
  layout: ["compute"],
  animation: ["open", "close"],
  vdom: ["publish", "read"],
  cache: ["get", "put", "gc", "status", "digest"],
  apps: ["install", "get", "list", "uninstall"],
  router: [
    "list", "attach", "detach", "process", "attachMapBranch", "replaceMapBranch",
    "processMap", "replaceStateless", "attachPipelineNode", "detachPipelineNode",
    "status", "visualGraphRead", "visualGraphCommit",
    "registerGraphHandler", "unregisterGraphHandler", "executeGraph"
  ],
  policy: ["request", "ensure", "check", "revoke"],
  network: ["request", "attachHandler", "detachHandler", "status"],
  scopedStore: ["writeTemp", "readTemp", "writeCache", "readCache"],
  fs: ["readFile", "writeFile", "unlink", "rename", "list", "stat", "lstat",
    "mkdir", "rmdir", "symlink", "readlink", "mkfifo", "fsync"],
  design: ["render", "setThemeHandler", "setEffect", "setMD3Enabled", "setSeed", "status"],
  i18n: ["getLocale", "setLocale", "subscribe"],
  installer: ["preview", "install", "update", "list", "listPackages", "uninstall", "move"]
});

function assertModule(name, module, methods) {
  if (!module || typeof module !== "object") throw new TypeError("Missing module: " + name);
  for (const method of methods) {
    if (typeof module[method] !== "function") {
      throw new TypeError(name + " module must implement " + method + "()");
    }
  }
}
function wrap(name, methods, modules) {
  return Object.freeze(Object.fromEntries(methods.map(method =>
    [method, (...args) => modules[name][method](...args)]
  )));
}

export function createCore({ kernel, modules }) {
  if (!kernel || typeof kernel.createSession !== "function") {
    throw new TypeError("A Kernel implementation is required");
  }
  for (const [name, methods] of Object.entries(CONTRACTS)) {
    assertModule(name, modules[name], methods);
  }

  const services = Object.freeze({
    securityProfile: () => kernel.securityProfile,
    audit: () => kernel.audit,
    session: options => kernel.createSession(options)
  });
  const router = wrap("router", CONTRACTS.router, modules);

  // The Router is a Kernel subsystem. core.router remains a compatibility alias;
  // new system and app code should use core.kernel.router.
  const objects = Object.freeze({
    get: (...args) => {
      if (typeof kernel.readGraphObject !== "function") throw new Error("Kernel object store is unavailable");
      return kernel.readGraphObject(...args);
    },
    set: (...args) => {
      if (typeof kernel.writeGraphObject !== "function") throw new Error("Kernel object store is unavailable");
      return kernel.writeGraphObject(...args);
    },
    delete: (...args) => {
      if (typeof kernel.deleteGraphObject !== "function") throw new Error("Kernel object store is unavailable");
      return kernel.deleteGraphObject(...args);
    }
  });
  const kernelApi = Object.freeze({ router, objects });

  return Object.freeze({
    version: "0.8.0",
    services,
    kernel: kernelApi,
    layout: wrap("layout", CONTRACTS.layout, modules),
    animation: wrap("animation", CONTRACTS.animation, modules),
    vdom: wrap("vdom", CONTRACTS.vdom, modules),
    cache: wrap("cache", CONTRACTS.cache, modules),
    apps: wrap("apps", CONTRACTS.apps, modules),
    router,
    policy: wrap("policy", CONTRACTS.policy, modules),
    network: wrap("network", CONTRACTS.network, modules),
    scopedStore: wrap("scopedStore", CONTRACTS.scopedStore, modules),
    fs: wrap("fs", CONTRACTS.fs, modules),
    design: wrap("design", CONTRACTS.design, modules),
    i18n: wrap("i18n", CONTRACTS.i18n, modules),
    installer: wrap("installer", CONTRACTS.installer, modules)
  });
}
