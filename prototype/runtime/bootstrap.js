import { createCore } from "./core.js?v=0.8.16";
import { createSystemPackageArchiveCache } from "../modules/system-package-boot.js?v=0.1.20";
import { createCryptoProvider } from "../modules/crypto-provider.js?v=0.8.5";
import { createKernelHarness } from "../modules/kernel-mock.js?v=0.9.51";
import { computeFlow } from "../modules/flow.js";
import { transitionPopup, closePopup, getSharedElementTransform, springKeyframes } from "../modules/animation.js?v=0.2.1";
import { ChecksumCache } from "../modules/checksum-cache.js";
import { DomVdomBridge } from "../modules/dom/dom-vdom-bridge.js";
import { AppManager } from "../modules/app-manager.js?v=0.8.5";
// The Router instance is boot-owned by Kernel; bootstrap only obtains its restricted API.
import { PolicyClient } from "../modules/policy.js";
import { NetworkService } from "../modules/network.js?v=0.9.0";
import { ScopedStore } from "../modules/scoped-store.js";
import { RouterFilesystemApi } from "../modules/user-filesystem.js";
import { ThreadgenCache } from "../modules/threadgen-cache.js?v=0.1.1";
import { RtosRouterRuntime } from "../modules/rtos-router-runtime.js?v=0.9.12";
import { KernelModuleManager } from "../modules/kernel-module-manager.js";
import { createDurableStateStore, MemoryDurableStateStore } from "../modules/durable-state-store.js?v=0.9.2";
import { KernelNucleus } from "../modules/kernel-nucleus.js";
import { SystemExtensionManager } from "../modules/system-extension-manager.js?v=0.9.0";
import { PublisherTrustStore } from "../modules/publisher-trust-store.js";
import { KernelMigrationRunner } from "../modules/kernel-migration-runner.js";
import { UiDesignPipeline } from "../modules/ui-design.js?v=0.9.20";
import { SystemInstaller } from "../modules/system-installer.js?v=0.1.2";
import { WindowManager } from "../modules/window-manager.js?v=0.8.19";
import { LocalizationClient } from "../modules/localization.js";
import { clearBrowserOriginData, navigateToFreshBoot } from "../modules/origin-data-reset.js";

export function createPrototypeEnvironment({
  platformAnchor = false, documentRef = globalThis.document,
  networkTransport = globalThis.fetch, cacheMaxBytes = 32 * 1024 * 1024,
  rtosWorkerCtor = globalThis.Worker, rtosWorkerFactory = null,
  rtosWatchdogMs = 3000, rtosCallTimeoutMs = 15000,
  processWorkerCtor = globalThis.Worker,
  kernelModuleTrustVerifier = async () => false,
  kernelModuleLoader = async () => {
    throw Object.assign(new Error("No trusted Kernel Module loader is configured"), { code: "ENOSYS" });
  },
  systemExtensionTrustVerifier = null,
  systemExtensionLoader = async () => {
    throw Object.assign(new Error("No trusted System Module loader is configured"), { code: "ENOSYS" });
  },
  migrationScripts = [],
  migrationTargets = {},
  migrationTrustVerifier = async () => false,
  durableStateStore: providedDurableStore = null,
  preinstalledAppIds = [],
  privilegedAppManifests = undefined,
  permissionClock = () => Date.now()
} = {}) {
  const cryptoProvider = createCryptoProvider(globalThis.crypto);
  globalThis.baklavaCrypto = cryptoProvider;
  const hasNativeWebCrypto = typeof globalThis.crypto?.subtle?.generateKey === "function" &&
    typeof globalThis.crypto?.subtle?.sign === "function" &&
    typeof globalThis.crypto?.subtle?.verify === "function";
  const durableStore = providedDurableStore ||
    (hasNativeWebCrypto ? createDurableStateStore() : new MemoryDurableStateStore());
  let publisherTrust = null;
  const harness=createKernelHarness({
    platformAnchor,
    cryptoProvider,
    durableStore,
    preinstalledAppIds,
    ...(Array.isArray(privilegedAppManifests) ? { privilegedAppManifests } : {}),
    permissionClock,
    processWorkerCtor,
    publisherKeyResolver: (publisher, keyId, usage) =>
      publisherTrust ? publisherTrust.resolvePublicKey(publisher, keyId, usage) : null
  });
  const {kernel,permissionsUI,systemServices,testHooks,router}=harness;
  // Kernel owns a dedicated non-application principal. It has no app manifest,
  // package namespace, or user-facing application identity.
  const systemSession=systemServices.createKernelSession();
  for (const capability of [
    "system-api.dynarouter.edit", "system-api.dynarouter.read",
    "system-api.kernel.modules.install", "system-api.kernel.modules.manage",
    "system-api.extensions.install", "system-api.extensions.manage",
    "system-api.publishers.manage", "system-api.migrations.manage",
    "ui.design", "system.ui-design", "system.localization",
    "system-api.graph.execute", "audio.out.speaker", "audio.fx.process", "system.audio-mixer",
    "system-api.objects.global.read", "system-api.objects.global.write"
  ]) systemServices.grantKernelCapability(systemSession, capability);
  publisherTrust = new PublisherTrustStore({
    storage: durableStore,
    cryptoProvider,
    authorize: async (actor, capability, context = {}) => {
      if (!kernel.hasGrant(actor, capability)) {
        await systemServices.auditDenied(actor, "publisher.trust", context.operation || "manage", "capability_missing");
        throw Object.assign(new Error("Publisher trust management capability denied"), { code: "EACCES" });
      }
      return true;
    },
    audit: (actor, type, detail) => systemServices.networkAudit(actor, type, detail)
  });
  const cache=new ChecksumCache(systemServices,cryptoProvider,{maxBytes:cacheMaxBytes});
  const policy=new PolicyClient(kernel);
  const network=new NetworkService({policy,systemServices,cache,router,transport:networkTransport});
  const design=new UiDesignPipeline({
    router, session:systemSession, documentRef,
    authorize: candidate => Boolean(candidate && kernel.hasGrant(candidate, "ui.design")),
    authorizeFullscreen: (candidate, options = {}) => Boolean(candidate && (
      kernel.hasGrant(candidate, "ui.dialog.fullscreen") ||
      // Only the trusted Permissions system service may render a prompt for an
      // already-Kernel-authorized fullscreen request on behalf of its caller.
      (options.systemPermissionPrompt === true &&
        candidate.appId === "com.system.permissions" &&
        candidate.uid === "system")
    ))
  });
  const appManager=new AppManager(systemServices);
  const installer=new SystemInstaller(systemServices,appManager);
  const i18n=new LocalizationClient(router,{documentRef});
  const windows=documentRef?.querySelector?.("#window-layer") ? new WindowManager({
    root:documentRef.querySelector("#window-layer"),
    taskbar:documentRef.querySelector("#taskbar-windows"),
    template:documentRef.querySelector("#app-window-template"),
    documentRef
  }) : createWindowManagerFallback();
  design.setBackStateChangeListener(() => windows.refreshBackState?.());
  const modules={
    process: {
      status: session => systemServices.processStatus(session),
      reserveMemory: (session, sizeBytes, label = "managed") =>
        systemServices.processReserveMemory(session, sizeBytes, label),
      releaseMemory: (session, allocationId) =>
        systemServices.processReleaseMemory(session, allocationId),
      storeRenderObject: (session, value) =>
        systemServices.processStoreRenderObject(session, value),
      readRenderObject: (session, objectId) =>
        systemServices.processReadRenderObject(session, objectId),
      releaseRenderObject: (session, objectId) =>
        systemServices.processReleaseRenderObject(session, objectId),
      beginCpuWork: session => systemServices.processWorkBegin(session),
      finishCpuWork: (session, ticket) =>
        systemServices.processWorkFinish(session, ticket),
      spawn: (session, descriptor) => systemServices.processSpawn(session, descriptor),
      startIndependent: (session, descriptor) => systemServices.processStartIndependent(session, descriptor),
      signal: (session, processId, signal) =>
        systemServices.processSignal(session, processId, signal),
      send: (session, processId, value) =>
        systemServices.processSend(session, processId, value),
      on: (session, signal, handler) =>
        systemServices.processRegisterSignalHandler(session, signal, handler),
      exit: (session, code = 0) => systemServices.processExit(session, code),
      heapAllocate: (session, size, options) => systemServices.processHeapAllocate(session, size, options),
      heapWrite: (session, heapId, offset, data) =>
        systemServices.processHeapWrite(session, heapId, offset, data),
      heapRead: (session, heapId, offset = 0, size = null) =>
        systemServices.processHeapRead(session, heapId, offset, size),
      heapStoreObject: (session, value, options) =>
        systemServices.processHeapStoreObject(session, value, options),
      heapLoadObject: (session, heapId) => systemServices.processHeapLoadObject(session, heapId),
      heapRelease: (session, heapId) => systemServices.processHeapRelease(session, heapId),
      accountExecution: (session, durationMs) =>
        systemServices.processAccountExecution(session, durationMs)
    },
    layout:{compute:computeFlow}, animation:{
      open:transitionPopup, close:closePopup, getSharedElementTransform, springKeyframes
    },
    vdom:new DomVdomBridge(kernel,systemServices), cache, apps:appManager, router, policy, network,
    scopedStore:new ScopedStore(kernel), fs:new RouterFilesystemApi(router), design, installer, i18n, windows
  };
  const threadgen=new ThreadgenCache(systemServices,{cryptoProvider});
  let kernelModules;
  kernelModules = new KernelModuleManager({
    abiVersion: "1.0",
    verifySignature: kernelModuleTrustVerifier,
    authorize: async (actor, capability, context = {}) => {
      if (actor?.moduleId) {
        const caller = kernelModules.status(actor.moduleId);
        if (!caller || caller.state !== "ready" || !caller.capabilities.includes(capability)) {
          throw Object.assign(new Error("Kernel Module internal capability denied"), { code: "EACCES" });
        }
        return true;
      }
      if (!kernel.hasGrant(actor, capability)) {
        try {
          await systemServices.auditDenied(actor, "kernel.module.bus", context.moduleId || "kernel-module", "capability_missing");
        } catch {}
        throw Object.assign(new Error("Kernel Module capability denied: " + capability), { code: "EACCES" });
      }
      return true;
    },
    instantiate: kernelModuleLoader,
    storage: durableStore
  });
  const systemExtensions = new SystemExtensionManager({
    verifySignature: typeof systemExtensionTrustVerifier === "function"
      ? systemExtensionTrustVerifier
      : packageRecord => publisherTrust.verifySystemExtension(packageRecord),
    authorize: async (actor, capability) => {
      if (!kernel.hasGrant(actor, capability)) {
        try {
          await systemServices.auditDenied(actor, "system.extension.manager", capability, "capability_missing");
        } catch {}
        throw Object.assign(new Error("System extension capability denied: " + capability), { code: "EACCES" });
      }
      return true;
    },
    loadSystemModule: systemExtensionLoader,
    storage: durableStore
  });
  const migrationRunner = new KernelMigrationRunner({
    storage: durableStore,
    cryptoProvider: globalThis.crypto?.subtle?.generateKey
      ? globalThis.crypto
      : cryptoProvider,
    verifyScript: migrationTrustVerifier,
    authorize: async (actor, capability) => {
      if (!kernel.hasGrant(actor, capability)) {
        try {
          await systemServices.auditDenied(actor, "kernel.migrations", capability, "capability_missing");
        } catch {}
        throw Object.assign(new Error("Migration capability denied"), { code: "EACCES" });
      }
      return true;
    }
  });
  const migrationBoot = (async () => {
    await migrationRunner.registerRoot(systemSession, "kernel", { schemaVersion: 1 });
    await migrationRunner.registerRoot(systemSession, "system", { schemaVersion: 1 });
    if (!Array.isArray(migrationScripts)) {
      throw Object.assign(new Error("migrationScripts must be an array of trusted script descriptors"), { code: "EINVAL" });
    }
    for (const script of migrationScripts) await migrationRunner.registerMigration(systemSession, script);
    for (const [root, targetVersion] of Object.entries(migrationTargets || {})) {
      await migrationRunner.migrate(systemSession, root, targetVersion);
    }
    return Object.freeze({ roots: migrationRunner.listRoots() });
  })();
  const recovery = (async () => {
    await migrationBoot;
    await harness.ready;
    const [modulesResult, extensionsResult] = await Promise.all([
      kernelModules.recover(systemSession),
      systemExtensions.recover(systemSession)
    ]);
    return Object.freeze([modulesResult, extensionsResult]);
  })();
  const nucleus = new KernelNucleus({
    kernel,
    moduleManager: kernelModules,
    systemExtensions,
    migrationRunner,
    recovery
  });
  let rtosRuntime = null;
  if (typeof rtosWorkerFactory === "function" || typeof rtosWorkerCtor === "function") {
    rtosRuntime = new RtosRouterRuntime({
      threadgen,
      WorkerCtor: rtosWorkerCtor,
      workerFactory: rtosWorkerFactory,
      watchdogMs: rtosWatchdogMs,
      callTimeoutMs: rtosCallTimeoutMs,
      dispatcher: (session, pathId, payload, context) => {
        const path = router.list().find(item => item.id === pathId);
        if (!path) throw new Error("Unknown RTOS Router path: " + pathId);
        if (path.kind === "map") {
          return router.processMap(session, pathId, payload, {
            generation: context.generation,
            fromRtos: true,
            signal: context.signal
          });
        }
        if (path.kind === "pipeline") {
          if (pathId !== "network.egress" || !payload || typeof payload.url !== "string") {
            throw new Error("RTOS pipeline payload must contain an HTTPS URL");
          }
          return network.request(session, payload.url, payload.options || {}, {
            generation: context.generation,
            fromRtos: true
          });
        }
        return router.process(session, pathId, payload, {
          generation: context.generation,
          fromRtos: true
        });
      },
      onThreadStart: (thread, session) => router.retainRtosGeneration(session, thread.generation),
      onThreadStop: (thread, session) => router.releaseRtosGeneration(session, thread.generation),
      onFailure: (error, thread) => {
        if (error?.code === "ENOTCONN") {
          const message = "Script/Thread " + String(thread?.id || thread?.routePath || "unknown") +
            " aborted with ENOTCONN";
          try {
            systemServices.networkAudit(systemSession, "router.thread.abort", {
              message,
              threadId: thread?.id || null,
              routePath: thread?.routePath || null,
              code: "ENOTCONN"
            });
          } catch {}
        }
        console.error("Router RTOS thread failure", thread?.routePath, error);
      }
    });
    router.attachRtosRuntime(systemSession, rtosRuntime);
  }
  const core=createCore({
    kernel,
    modules,
    cryptoProvider,
    auditRootConsole: async (session, type, detail) => {
      systemServices.networkAudit(session, type, detail);
      // Fail closed: privileged code does not execute until its audit record is durable.
      await kernel.flushAuditJournal();
    },
    resetSystemState: async () => {
      const archiveCache = createSystemPackageArchiveCache();
      if (typeof archiveCache?.clear !== "function") {
        throw Object.assign(new Error("System package archive cache cannot be cleared"), { code: "ENOSYS" });
      }
      await archiveCache.clear();
      if (typeof durableStore.clearAll !== "function") {
        throw Object.assign(new Error("Durable store does not support a complete reset"), { code: "ENOSYS" });
      }
      await durableStore.clearAll();
      await clearBrowserOriginData({ globalRef: globalThis });
      navigateToFreshBoot(globalThis);
    }
  });
  return Object.freeze({
    core, kernel, nucleus, kernelModules, systemExtensions, publisherTrust, migrationRunner,
    durableStore, ready: nucleus.ready,
    permissionsUI, systemServices, systemSession, testHooks, threadgen, rtosRuntime, modules, router
  });
}

function createWindowManagerFallback() {
  const apps=new Map(), windows=new Map();
  return {
    registerApp(manifest,mount){apps.set(manifest.id,{manifest,mount});},
    unregisterApp(id){return apps.delete(id);},
    launch(id){if(!apps.has(id))throw new Error("Unknown app "+id);return id;},
    list(){return [...windows.values()];},
    setSystemBackHandler(){return true;},refreshBackState(){return false;},
    close(){return false;},focus(){return false;}
  };
}
