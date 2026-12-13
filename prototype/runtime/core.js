const CONTRACTS = Object.freeze({
  process: [
    "status", "reserveMemory", "releaseMemory",
    "storeRenderObject", "readRenderObject", "releaseRenderObject",
    "beginCpuWork", "finishCpuWork", "spawn", "startIndependent", "signal", "send", "on", "exit",
    "heapAllocate", "heapWrite", "heapRead", "heapStoreObject",
    "heapLoadObject", "heapRelease", "accountExecution"
  ],
  layout: ["compute"],
  animation: ["open", "close"],
  vdom: ["publish", "read"],
  cache: ["get", "put", "gc", "status", "digest"],
  apps: ["install", "get", "list", "uninstall"],
  router: [
    "list", "attach", "detach", "process", "attachMapBranch", "replaceMapBranch",
    "processMap", "replaceStateless", "attachPipelineNode", "detachPipelineNode",
    "status", "visualGraphRead", "visualGraphCommit", "subscribeVisualGraph",
    "toolboxNodes", "registerToolboxNodes", "unregisterToolboxNode",
    "registerGraphHandler", "unregisterGraphHandler", "executeGraph"
  ],
  policy: ["request", "ensure", "check", "revoke"],
  network: ["request", "attachHandler", "detachHandler", "status"],
  scopedStore: ["writeTemp", "readTemp", "writeCache", "readCache"],
  fs: ["readFile", "writeFile", "beginRead", "readChunk", "closeRead",
    "beginWrite", "writeChunk", "commitWrite", "abortWrite", "unlink", "rename",
    "list", "stat", "lstat", "mkdir", "rmdir", "symlink", "readlink", "mkfifo", "fsync"],
  design: [
    "render", "openPopup", "openDialog", "updatePopup", "closePopup", "back", "canGoBack",
    "createEditorField", "attachEditorField", "releaseEditorField",
    "release", "releaseSession", "setThemeHandler", "setEffect", "setMD3Enabled", "setSeed", "status",
    "refreshAnimationFrames"
  ],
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

export function createCore({
  kernel, modules, auditRootConsole = null, resetSystemState = null,
  cryptoProvider = globalThis.crypto
}) {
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
  const processMethods = wrap("process", CONTRACTS.process, modules);
  const processApi = Object.freeze({
    ...processMethods,
    kill: processMethods.signal,
    heap: Object.freeze({
      allocate: processMethods.heapAllocate,
      write: processMethods.heapWrite,
      read: processMethods.heapRead,
      store: processMethods.heapStoreObject,
      load: processMethods.heapLoadObject,
      release: processMethods.heapRelease
    })
  });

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

  const publicCore = {
    version: "0.8.2",
    services,
    kernel: kernelApi,
    process: processApi,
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
    installer: Object.freeze({
      ...wrap("installer", CONTRACTS.installer, modules),
      ...(typeof modules.installer.installSystemPackage === "function" ? {
        installSystemPackage: (...args) => modules.installer.installSystemPackage(...args)
      } : {})
    })
  };
  publicCore.rootConsole = Object.freeze({
    async execute(session, source) {
      if (!session || session.appId !== "com.system.root-console" || session.uid !== "system" ||
          session.packageDistribution !== "system" || session.packageOwnerUid !== "system" ||
          session.systemPackage !== true || session.trustedRole !== "ui" ||
          session.packagePrivilegeLevel !== "root" ||
          typeof kernel.hasRootAuthority !== "function" || !kernel.hasRootAuthority(session)) {
        const error = new Error("Privileged JavaScript console is not authorized for this session");
        error.code = "EACCES";
        throw error;
      }
      if (typeof source !== "string") {
        const error = new Error("Root console source must be a string");
        error.code = "EINVAL";
        throw error;
      }
      const encoded = new TextEncoder().encode(source);
      if (encoded.byteLength > 65536) {
        const error = new Error("Root console source exceeds the 64 KiB UTF-8 limit");
        error.code = "EFBIG";
        throw error;
      }
      if (typeof auditRootConsole !== "function" || typeof cryptoProvider?.subtle?.digest !== "function") {
        const error = new Error("Root console requires WebCrypto and a durable audit service");
        error.code = "ENOSYS";
        throw error;
      }

      const digest = new Uint8Array(await cryptoProvider.subtle.digest("SHA-256", encoded));
      const sourceHash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      // The durable audit barrier must complete before any privileged source runs.
      await auditRootConsole(session, "root.console.execute", {
        sourceHash, bytes: encoded.byteLength
      });

      // Root Console scripts use the same session-bound Core FS shape as an
      // app behind the RPC broker: core.fs.list(path), not list(session, path).
      const boundFs = Object.freeze(Object.fromEntries(
        Object.keys(publicCore.fs).map(method => [
          method, (...args) => publicCore.fs[method](session, ...args)
        ])
      ));
      const executionCore = Object.freeze({ ...publicCore, fs: boundFs });
      const startedAt = Date.now();
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      let value;
      try {
        const execute = new AsyncFunction("core", "session", source);
        value = await execute(executionCore, session);
      } catch (error) {
        await auditRootConsole(session, "root.console.result", {
          sourceHash, ok: false, durationMs: Math.max(0, Date.now() - startedAt),
          errorCode: String(error?.code || error?.name || "ERROR").slice(0, 64)
        });
        throw error;
      }
      await auditRootConsole(session, "root.console.result", {
        sourceHash, ok: true, durationMs: Math.max(0, Date.now() - startedAt)
      });
      try { return structuredClone(value); }
      catch { return String(value); }
    },
    async reset(session, options = {}) {
      if (!session || session.appId !== "com.system.root" || session.uid !== "system" ||
          session.packageDistribution !== "system" || session.packageOwnerUid !== "system" ||
          session.systemPackage !== true || session.trustedRole !== "ui" ||
          session.packagePrivilegeLevel !== "root" ||
          typeof kernel.hasRootAuthority !== "function" || !kernel.hasRootAuthority(session)) {
        const error = new Error("Full system reset is restricted to the signed Root debug application");
        error.code = "EACCES";
        throw error;
      }
      if (!options || options.confirmed !== true) {
        const error = new Error("Full system reset requires explicit user confirmation");
        error.code = "ECANCELED";
        throw error;
      }
      if (typeof resetSystemState !== "function" || typeof auditRootConsole !== "function") {
        const error = new Error("Full system reset service is unavailable");
        error.code = "ENOSYS";
        throw error;
      }
      await auditRootConsole(session, "root.system.factory-reset", { scope: "full-system" });
      await resetSystemState(session);
      return Object.freeze({ reset: true, restarting: true });
    }
  });
  return Object.freeze(publicCore);
}
