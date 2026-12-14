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
  vdom: ["publish", "patch", "read", "readSource", "readState"],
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
  const rootConsoleRpcMethods = Object.freeze({
    fs: CONTRACTS.fs,
    layout: CONTRACTS.layout,
    animation: CONTRACTS.animation,
    vdom: CONTRACTS.vdom,
    cache: CONTRACTS.cache,
    apps: CONTRACTS.apps,
    router: CONTRACTS.router,
    policy: CONTRACTS.policy,
    network: CONTRACTS.network,
    scopedStore: CONTRACTS.scopedStore,
    design: CONTRACTS.design,
    i18n: CONTRACTS.i18n,
    installer: Object.freeze([
      ...CONTRACTS.installer,
      ...(typeof publicCore.installer.installSystemPackage === "function"
        ? ["installSystemPackage"] : [])
    ]),
    "kernel.router": CONTRACTS.router,
    "kernel.objects": Object.freeze(["get", "set", "delete"])
  });
  const rootConsoleApi = Object.freeze(Object.fromEntries(
    Object.entries(rootConsoleRpcMethods).map(([namespace, methods]) =>
      [namespace, Object.freeze([...methods])]
    )
  ));

  async function executeRootConsoleWorker(session, source, workerEntryUrl, sourceHash) {
    let entry;
    try { entry = new URL(workerEntryUrl); } catch {}
    if (!entry || entry.protocol !== "blob:" ||
        (globalThis.location?.origin && entry.origin !== globalThis.location.origin)) {
      const error = new Error("Root Console requires its signed System BAP Worker entry");
      error.code = "ENOSYS";
      throw error;
    }
    if (typeof processMethods.spawn !== "function" ||
        typeof processMethods.on !== "function" ||
        typeof processMethods.send !== "function" ||
        typeof processMethods.signal !== "function") {
      const error = new Error("Kernel-managed Root Console Worker processes are unavailable");
      error.code = "ENOSYS";
      throw error;
    }

    const sessionToken = Object.freeze({
      __baklavaRootConsoleSession: true,
      appId: session.appId,
      uid: session.uid,
      processId: session.processId,
      userUid: session.userUid || session.uid
    });
    const workerArgs = {
      source,
      session: sessionToken,
      api: rootConsoleApi
    };
    const startedAt = Date.now();
    const timeoutMs = 120000;

    return await new Promise((resolve, reject) => {
      let childProcessId = null;
      let detach = null;
      let detachExit = null;
      let timer = null;
      let settled = false;

      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        try { detach?.(); } catch {}
        try { detachExit?.(); } catch {}
        detach = null;
        detachExit = null;
      };

      const finish = async (error, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          await auditRootConsole(session, "root.console.result", {
            sourceHash,
            ok: !error,
            durationMs: Math.max(0, Date.now() - startedAt),
            ...(error ? {
              errorCode: String(error?.code || error?.name || "ERROR").slice(0, 64)
            } : {})
          });
        } catch (auditError) {
          reject(auditError);
          return;
        }
        if (error) reject(error);
        else {
          try { resolve(structuredClone(value)); }
          catch { resolve(String(value)); }
        }
      };

      const replaceSessionToken = (value, depth = 0) => {
        if (depth > 32) {
          const error = new Error("Root Console RPC argument nesting exceeds 32 levels");
          error.code = "E2BIG";
          throw error;
        }
        if (value === null || typeof value !== "object") return value;
        if (value.__baklavaRootConsoleSession === true) return session;
        if (Array.isArray(value)) {
          return value.map(item => replaceSessionToken(item, depth + 1));
        }
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) return value;
        return Object.fromEntries(Object.entries(value).map(([key, item]) =>
          [key, replaceSessionToken(item, depth + 1)]
        ));
      };

      const respondToRpc = async packet => {
        const methods = rootConsoleRpcMethods[packet.namespace];
        if (!Array.isArray(methods) || !methods.includes(packet.method) ||
            !Array.isArray(packet.args) || packet.args.length > 64 ||
            !Number.isSafeInteger(packet.id) || packet.id < 1) {
          throw Object.assign(new Error("Root Console Core RPC method is not allowed"), {
            code: "EACCES"
          });
        }
        const target = packet.namespace === "kernel.router"
          ? publicCore.kernel.router
          : packet.namespace === "kernel.objects"
            ? publicCore.kernel.objects
            : publicCore[packet.namespace];
        const method = target?.[packet.method];
        if (typeof method !== "function") {
          throw Object.assign(new Error("Root Console Core API method is unavailable"), {
            code: "ENOSYS"
          });
        }
        const args = replaceSessionToken(packet.args);
        const invocationArgs = packet.namespace === "fs"
          ? [session, ...args]
          : args;
        const result = await method(...invocationArgs);
        try { return structuredClone(result); }
        catch { return String(result); }
      };

      const onMessage = async event => {
        const detail = event?.detail;
        if (settled || !childProcessId || detail?.processId !== childProcessId) return;
        const packet = detail?.value;
        if (!packet || typeof packet !== "object") return;

        if (packet.type === "ROOT_CONSOLE_RPC") {
          try {
            const value = await respondToRpc(packet);
            processMethods.send(session, childProcessId, {
              type: "ROOT_CONSOLE_RPC_RESULT", id: packet.id, ok: true, value
            });
          } catch (error) {
            try {
              processMethods.send(session, childProcessId, {
                type: "ROOT_CONSOLE_RPC_RESULT",
                id: packet.id,
                ok: false,
                error: {
                  name: String(error?.name || "Error").slice(0, 80),
                  code: String(error?.code || "EIO").slice(0, 64),
                  message: String(error?.message || error).slice(0, 2000)
                }
              });
            } catch {}
          }
          return;
        }

        if (packet.type === "ROOT_CONSOLE_RESULT") {
          if (packet.ok === true) {
            await finish(null, packet.value);
          } else {
            const error = new Error(String(packet.error?.message || "Root Console command failed"));
            error.name = String(packet.error?.name || "Error").slice(0, 80);
            error.code = String(packet.error?.code || "ERROR").slice(0, 64);
            if (typeof packet.error?.stack === "string") error.stack = packet.error.stack.slice(0, 8000);
            await finish(error);
          }
        }
      };

      const onChildExit = event => {
        const detail = event?.detail;
        if (settled || event?.signal !== "SIGCHLD" || !childProcessId ||
            detail?.processId !== childProcessId) return;
        const exitCode = Number.isInteger(detail.exitCode) ? detail.exitCode : 1;
        const error = Object.assign(
          new Error("Root Console command Worker exited before returning a result (exit " + exitCode + ")"),
          { code: "EWORKER" }
        );
        void finish(error);
      };

      void (async () => {
        try {
          detach = processMethods.on(session, "message", onMessage);
          detachExit = processMethods.on(session, "SIGCHLD", onChildExit);
          const child = await processMethods.spawn(session, {
            name: "root-console-command",
            entryUrl: entry.href,
            args: workerArgs
          });
          if (!child || typeof child.processId !== "string" || !child.processId) {
            throw Object.assign(new Error("Kernel did not create a Root Console child PID"), {
              code: "EIO"
            });
          }
          childProcessId = child.processId;
          timer = setTimeout(() => {
            const error = Object.assign(
              new Error("Root Console command exceeded its 120-second execution limit"),
              { code: "ETIMEDOUT" }
            );
            try { processMethods.signal(session, childProcessId, "SIGTERM"); } catch {}
            void finish(error);
          }, timeoutMs);
        } catch (error) {
          await finish(error);
        }
      })();
    });
  }

  publicCore.rootConsole = Object.freeze({
    async execute(session, source, { workerEntryUrl } = {}) {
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
      let workerEntry;
      try { workerEntry = new URL(workerEntryUrl); } catch {}
      if (!workerEntry || workerEntry.protocol !== "blob:" ||
          (globalThis.location?.origin && workerEntry.origin !== globalThis.location.origin)) {
        const error = new Error("Root Console requires its signed System BAP Worker entry");
        error.code = "ENOSYS";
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

      return executeRootConsoleWorker(session, source, workerEntryUrl, sourceHash);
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
      await auditRootConsole(session, "root.system.reset", { scope: "complete-site-origin-and-kernel" });
      await resetSystemState(session);
      return Object.freeze({ reset: true, restarting: true });
    }
  });
  return Object.freeze(publicCore);
}
