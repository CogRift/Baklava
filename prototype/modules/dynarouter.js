import { KernelError } from "./contracts.js";
import { UserFilesystemApi, createKernelFilesystemRouterHandler } from "./user-filesystem.js";
import { graphSchema, mergeMissingRoutes } from "./graph-model.js?v=0.1.2";
import { compileVisualGraph } from "./visual-graph-runtime.js";
import { compileVisualGraphBundle } from "./graph-compiler-client.js?v=0.1.0";
import { GraphExecutionEngine } from "./graph-runtime.js?v=0.1.4";
import {
  compileExecutionGraph, compileExecutionGraphUnchecked, compileVisualRouterExecutionGraph
} from "./graph-compiler.js";

const PATHS = new Map([
  ["audio.out.speaker", Object.freeze({
    id: "audio.out.speaker", kind: "line", mode: "stream", transport: "connection",
    frame: "Float32Array", sampleRate: 48000, capability: "audio.out.speaker",
    systemProviders: ["kernel"], schedulingClass: "realtime"
  })],
  ["audio.fx.process", Object.freeze({
    id: "audio.fx.process", kind: "line", mode: "stream-transform", transport: "connection",
    frame: "AudioEffectFrame", input: "AudioEffectFrame", output: "Float32Array",
    capability: "audio.fx.process", systemProviders: ["kernel"], schedulingClass: "realtime"
  })],
  ["system.audio-mixer", Object.freeze({
    id: "system.audio-mixer", kind: "line", mode: "system-service",
    transport: "connection", frame: "AudioMixerRequest",
    capability: "system.audio-mixer", delegatedAuthorization: true,
    systemProviders: ["kernel"], schedulingClass: "interactive"
  })],
  ["fs.io.transform", Object.freeze({
    id: "fs.io.transform", kind: "map", mode: "transform", transport: "connection",
    frame: "payload+request_token", input: "FileFrame", output: "FileFrame",
    schedulingClass: "background", failurePolicy: "fail-closed", statePolicy: "stateless"
  })],
  ["system.filesystem", Object.freeze({
    id: "system.filesystem", kind: "line", mode: "kernel-filesystem-api",
    transport: "connection", frame: "FilesystemRequest",
    schedulingClass: "background", failurePolicy: "fail-closed", statePolicy: "stateless",
    // Initial file reads may need to hydrate the file from durable storage before
    // the first bounded chunk is available. Keep this allowance local to the FS route.
    callTimeoutMs: 60000,
    delegatedAuthorization: true,
    systemProviders: ["kernel"]
  })],
  ["ui.design", Object.freeze({
    id: "ui.design", kind: "line", mode: "ordered-render-pipeline",
    transport: "connection", frame: "SemanticVDOM -> RenderedVDOM",
    input: "SemanticVDOM", output: "RenderedVDOM",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.design"]
  })],
  ["network.egress", Object.freeze({
    id: "network.egress", kind: "pipeline", mode: "request-response",
    transport: "kernel-network-driver", frame: "NetworkRequest -> NetworkResponse",
    input: "NetworkRequest", output: "NetworkResponse",
    schedulingClass: "background", failurePolicy: "fail-closed", statePolicy: "stateless",
    capability: "network.egress", configureCapability: "network.configure"
  })],
  ["system.localization", Object.freeze({
    id: "system.localization", kind: "line", mode: "system-service",
    transport: "connection", frame: "LocalizationRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.localization"]
  })],
  ["system.animation", Object.freeze({
    id: "system.animation", kind: "line", mode: "system-service",
    transport: "connection", frame: "AnimationRequest",
    schedulingClass: "realtime", failurePolicy: "fail-closed", statePolicy: "stateless",
    delegatedAuthorization: true,
    systemProviders: ["com.system.animation"]
  })],
  ["system.ui-design", Object.freeze({
    id: "system.ui-design", kind: "line", mode: "system-service",
    transport: "connection", frame: "DesignConfiguration",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.design"]
  })],
  ["system.desktop", Object.freeze({
    id: "system.desktop", kind: "line", mode: "system-service",
    transport: "connection", frame: "DesktopConfigurationRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    delegatedAuthorization: true,
    systemProviders: ["com.system.desktop"]
  })],
  ["system.ux", Object.freeze({
    id: "system.ux", kind: "line", mode: "system-service",
    transport: "connection", frame: "UxLayoutRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    delegatedAuthorization: true,
    systemProviders: ["com.system.ux"]
  })],
  ["system.default-apps", Object.freeze({
    id: "system.default-apps", kind: "line", mode: "system-service",
    transport: "connection", frame: "DefaultApplicationRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    delegatedAuthorization: true,
    systemProviders: ["com.system.defaults"]
  })],
  ["system.window-manager", Object.freeze({
    id: "system.window-manager", kind: "line", mode: "system-service",
    transport: "connection", frame: "WindowRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.window-manager"]
  })],
  ["system.app-manager", Object.freeze({
    id: "system.app-manager", kind: "line", mode: "system-service",
    transport: "connection", frame: "AppManagerRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.app-manager"]
  })],
  ["system.app-inventory", Object.freeze({
    id: "system.app-inventory", kind: "line", mode: "system-service",
    transport: "connection", frame: "AppInventoryRequest", capability: "system.app-manager",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    delegatedAuthorization: true,
    systemProviders: ["com.system.app-manager"]
  })],
  ["system.permissions", Object.freeze({
    id: "system.permissions", kind: "line", mode: "system-service",
    transport: "connection", frame: "PermissionUiRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    callTimeoutMs: 20000,
    systemProviders: ["com.system.permissions"]
  })],
  ["device.location", Object.freeze({
    id: "device.location", kind: "line", mode: "system-service",
    transport: "connection", frame: "MockLocationRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.permissions"]
  })],
  ["device.camera", Object.freeze({
    id: "device.camera", kind: "line", mode: "system-service",
    transport: "connection", frame: "MockCameraRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.permissions"]
  })],
  ["system.network", Object.freeze({
    id: "system.network", kind: "line", mode: "system-service",
    transport: "connection", frame: "NetworkServiceRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.network"]
  })],
  ["system.cache", Object.freeze({
    id: "system.cache", kind: "line", mode: "system-service",
    transport: "connection", frame: "CacheServiceRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.cache"]
  })],
  ["system.processes", Object.freeze({
    id: "system.processes", kind: "line", mode: "system-service",
    transport: "connection", frame: "ProcessMonitorRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.process-monitor"]
  })]
]);


const execIn = { name: "activate", type: "ExecutionSignal", channel: "execution", cardinality: "many" };
const execOut = { name: "completed", type: "ExecutionSignal", channel: "execution", cardinality: "many" };
const apiNode = (id, label, category, path, action, inputs, output, requiresCapabilities = []) => Object.freeze({
  id: "kernel::" + id, localId: id, owner: "kernel", label,
  description: "Kernel Router API · " + path, kind: "registered", category,
  schemaLevel: "isolation", inputs: [...inputs, execIn], outputs: [output, execOut],
  dynamicPorts: { enabled: false },
  systemApi: { service: "kernel.router", method: "process", path, action },
  requiresCapabilities
});
const BUILTIN_API_NODES = Object.freeze([
  apiNode("system.device.camera.capture", "Камера · получить кадр", "System API / Device",
    "device.camera", "capture", [{ name: "mockId", type: "String" }], { name: "image", type: "ImageFrame" }, ["device.camera"]),
  apiNode("system.device.location.read", "Геолокация · получить данные", "System API / Device",
    "device.location", "read", [{ name: "mockId", type: "String" }], { name: "location", type: "Location" }, ["device.location"]),
  apiNode("system.filesystem.read", "Файловая система · открыть чтение", "System API / Filesystem",
    "system.filesystem", "beginRead", [{ name: "path", type: "String" }], { name: "file", type: "FileReference" }, []),
  apiNode("system.filesystem.read-chunk", "Файловая система · прочитать блок", "System API / Filesystem",
    "system.filesystem", "readChunk", [{ name: "file", type: "FileReference" }, { name: "offset", type: "Number" }, { name: "length", type: "Number" }], { name: "chunk", type: "FileChunk" }, []),
  apiNode("system.filesystem.write", "Файловая система · начать запись", "System API / Filesystem",
    "system.filesystem", "beginWrite", [{ name: "path", type: "String" }, { name: "size", type: "Number" }], { name: "file", type: "FileWriteHandle" }, []),
  apiNode("system.filesystem.write-chunk", "Файловая система · записать блок", "System API / Filesystem",
    "system.filesystem", "writeChunk", [{ name: "file", type: "FileWriteHandle" }, { name: "offset", type: "Number" }, { name: "data", type: "Bytes" }], { name: "written", type: "WriteChunkResult" }, []),
  apiNode("system.filesystem.commit", "Файловая система · зафиксировать запись", "System API / Filesystem",
    "system.filesystem", "commitWrite", [{ name: "file", type: "FileWriteHandle" }], { name: "committed", type: "FileWriteResult" }, []),
  apiNode("system.filesystem.abort", "Файловая система · отменить запись", "System API / Filesystem",
    "system.filesystem", "abortWrite", [{ name: "file", type: "FileWriteHandle" }], { name: "aborted", type: "Boolean" }, []),
  apiNode("system.filesystem.list", "Файловая система · список", "System API / Filesystem",
    "system.filesystem", "list", [{ name: "path", type: "String" }], { name: "entries", type: "Array<Any>" }, []),
  apiNode("system.filesystem.stat", "Файловая система · сведения", "System API / Filesystem",
    "system.filesystem", "stat", [{ name: "path", type: "String" }], { name: "metadata", type: "FileStat" }, []),
  apiNode("system.filesystem.remove", "Файловая система · удалить", "System API / Filesystem",
    "system.filesystem", "unlink", [{ name: "path", type: "String" }], { name: "removed", type: "Boolean" }, []),
  apiNode("system.filesystem.rename", "Файловая система · переименовать", "System API / Filesystem",
    "system.filesystem", "rename", [{ name: "from", type: "String" }, { name: "to", type: "String" }], { name: "renamed", type: "Boolean" }, []),
  apiNode("system.filesystem.mkdir", "Файловая система · создать каталог", "System API / Filesystem",
    "system.filesystem", "mkdir", [{ name: "path", type: "String" }], { name: "created", type: "Boolean" }, [])
]);

function cloneRoutes(routes) {
  return new Map(routes);
}

function includeRouteCompilationErrors(visualPlan, executionPlan) {
  const routes = { ...(visualPlan?.routes || {}) };
  for (const [pathId, error] of Object.entries(executionPlan?.routeErrors || {})) {
    routes[pathId] = Object.freeze({
      enabled: false,
      reason: "route_compile_error",
      error
    });
  }
  return Object.freeze({
    ...visualPlan,
    routes: Object.freeze(routes)
  });
}

function routeKey(pathId, handlerId) {
  return pathId + "::" + handlerId;
}

function graphHasPath(graph, startId, endId, channel) {
  if (!startId || !endId) return false;
  const edges = (graph?.edges || []).filter(edge =>
    channel === "execution"
      ? edge?.channel === "execution"
      : (edge?.channel || "data") !== "execution"
  );
  const adjacency = new Map();
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge.to);
  }
  const pending = [startId];
  const visited = new Set();
  while (pending.length) {
    const current = pending.shift();
    if (current === endId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    pending.push(...(adjacency.get(current) || []));

  }
  return false;
}

function hasRouterRoutePath(routePlan, channel) {
  const graph = routePlan?.graph;
  return Boolean(graph?.sourceNodeId && graph?.outputNodeId &&
    graphHasPath(graph, graph.sourceNodeId, graph.outputNodeId, channel));
}

function assertRouterRouteExecutable(routePlan, pathId) {
  // Data inputs may be unconnected: GraphExecutionEngine supplies their typed
  // empty value. ExecutionSignal is different; without it the terminal node
  // must not run.
  if (!hasRouterRoutePath(routePlan, "execution")) {
    throw new KernelError("ENOTCONN", "Applied Router path has no connected ExecutionSignal route: " + pathId);
  }
}

function requiredPathCapability(pathId) {
  return PATHS.get(pathId)?.capability || pathId;
}

function requiredPathScope(pathId, session = null) {
  const path = PATHS.get(pathId);
  // The trusted system provider receives an unscoped bootstrap grant. Clients
  // still need the exact per-path user grant before dispatching to this provider.
  if (path?.systemProviders?.includes(session?.appId)) return {};
  if (path?.capabilityScope) return { ...path.capabilityScope };
  const capability = requiredPathCapability(pathId);
  return capability === "audio.out.speaker" ? { path: capability } : {};
}

export class KernelRouter {
  #kernel;
  #services;
  #visualGraphPlan = compileVisualGraph(graphSchema, 0);
  #executionGraphPlan = compileVisualRouterExecutionGraph(graphSchema, { generation: 0, knownRoutes: [...PATHS.keys()] });
  #visualGraphGeneration = 0;
  #routeMutationQueue = Promise.resolve();
  #current = {
    generation: 1,
    routes: new Map(),
    inFlight: 0,
    visualGraphPlan: compileVisualGraph(graphSchema, 0),
    executionGraphPlan: compileVisualRouterExecutionGraph(graphSchema, { generation: 0, knownRoutes: [...PATHS.keys()] })
  };
  #retired = new Set();
  #stagedGraphs = new Map();
  #drops = 0;
  #nextHandler = 1;
  #graphHandlers = new Map();
  #toolboxNodes = new Map();
  #graphEngine;
  #rtosRuntime = null;
  #rtosOwnerSession = null;
  #rtosLastFailure = null;
  #visualGraphListeners = new Set();

  constructor(kernel, systemServices) {
    this.#kernel = kernel;
    this.#services = systemServices;
    for (const item of BUILTIN_API_NODES) this.#toolboxNodes.set(item.id, item);
    this.#current.routes.set("system.filesystem", Object.freeze({
      id: "kernel-filesystem-provider",
      appId: "kernel",
      uid: "system",
      pathId: "system.filesystem",
      role: "mutator",
      handler: createKernelFilesystemRouterHandler(new UserFilesystemApi(kernel)),
      stateless: true
    }));
    this.#graphHandlers.set("system.identity", Object.freeze({
      id: "system.identity",
      appId: "kernel",
      builtin: true,
      inputType: "Any",
      outputType: "Any",
      handler: Object.freeze({ process: payload => payload }),
      stateless: true
    }));
    this.#graphEngine = new GraphExecutionEngine({
      objects: {
        get: (...args) => kernel.readGraphObject(...args),
        set: (...args) => kernel.writeGraphObject(...args)
      },
      resolveHandler: (session, handlerId) => this.#resolveGraphHandler(session, handlerId)
    });
  }

  // Route map mutations must be serialized from snapshot through publication.
  // Otherwise concurrent service attaches can each clone the same generation and
  // the last commit silently drops every handler published by the other callers.
  #withRouteMutation(operation) {
    const task = this.#routeMutationQueue.then(operation);
    this.#routeMutationQueue = task.catch(() => {});
    return task;
  }

  // Attach the Worker/WASM executor to the Kernel-owned Router.
  attachRtosRuntime(session, runtime) {
    this.#assertRtosAuthority(session);
    if (!runtime || typeof runtime.startPath !== "function" ||
        typeof runtime.dispatch !== "function" || typeof runtime.advanceGeneration !== "function") {
      throw new KernelError("EINVAL", "Invalid Router RTOS runtime");
    }
    if (this.#rtosRuntime && this.#rtosRuntime !== runtime) {
      throw new KernelError("EALREADY", "Kernel Router already owns an RTOS runtime");
    }
    this.#rtosRuntime = runtime;
    this.#rtosOwnerSession = session;
    return Object.freeze({ attached: true, generation: this.#current.generation });
  }

  #rtosDescriptor(pathId, generation = this.#current.generation) {
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown Router path");
    const schedule = path.schedulingClass || (
      path.kind === "pipeline" ? "background" :
      path.id === "audio.out.speaker" ? "realtime" :
      path.id.startsWith("system.") || path.id === "ui.design" ? "interactive" : "normal"
    );
    return {
      routePath: pathId,
      capability: requiredPathCapability(pathId),
      generation,
      inputType: path.input || path.frame || "Any",
      outputType: path.output || path.frame || "Any",
      executionChannel: "ExecutionSignal",
      schedulingClass: schedule,
      failurePolicy: path.failurePolicy || "fail-closed",
      statePolicy: path.statePolicy || "stateless"
    };
  }

  async startRtosPath(session, pathId, { capability = null } = {}) {
    this.#assertRtosAuthority(session);
    if (!this.#rtosRuntime) throw new KernelError("ENOSYS", "Router RTOS runtime is not attached");
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown Router path");
    const requiredCapability = requiredPathCapability(pathId);
    const scope = requiredPathScope(pathId, session);
    if (!this.#kernel.hasGrant(session, requiredCapability, scope)) {
      await this.#services.auditDenied(session, "router.rtos.start", pathId, "capability_missing");
      throw new KernelError("EACCES", "Router path capability is not granted");
    }
    if (capability !== null && capability !== requiredCapability) {
      throw new KernelError("EINVAL", "RTOS capability must match the Router path contract");
    }
    return this.#rtosRuntime.startPath(this.#rtosOwnerSession, this.#rtosDescriptor(pathId));
  }

  async dispatchRtosPath(session, pathId, payload, {
    generation = this.#current.generation,
    capabilityScope = null,
    signal = null
  } = {}) {
    if (!this.#rtosRuntime || !this.#rtosOwnerSession) throw new KernelError("ENOSYS", "Router RTOS runtime is not attached");
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown Router path");
    const requiredScope = capabilityScope || requiredPathScope(pathId, session);
    if (!path.delegatedAuthorization &&
        !this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredScope)) {
      await this.#services.auditDenied(session, "router.rtos.dispatch", pathId, "capability_missing");
      throw new KernelError("EACCES", "Router path capability is not granted");
    }
    await this.#rtosRuntime.startPath(this.#rtosOwnerSession,
      this.#rtosDescriptor(pathId, generation));
    return this.#rtosRuntime.dispatch(session, pathId, payload, {
      signal,
      timeoutMs: path.callTimeoutMs
    });
  }

  stopRtosPath(session, pathId) {
    this.#assertRtosAuthority(session);
    if (!this.#rtosRuntime || !this.#rtosOwnerSession) return false;
    return this.#rtosRuntime.stopPath(this.#rtosOwnerSession, pathId);
  }

  rtosStatus(session) {
    this.#assertRtosAuthority(session);
    return this.#rtosRuntime?.status(this.#rtosOwnerSession) || Object.freeze({ active: 0, retired: 0, threads: [] });
  }

  retainRtosGeneration(session, generation) {
    this.#assertRtosAuthority(session);
    const graph = this.#graphForGeneration(generation);
    if (!graph) throw new KernelError("ESTALE", "Router graph generation is no longer available");
    graph.inFlight += 1;
    return graph.inFlight;
  }

  releaseRtosGeneration(session, generation) {
    this.#assertRtosAuthority(session);
    const graph = this.#graphForGeneration(generation);
    if (!graph) return false;
    graph.inFlight = Math.max(0, graph.inFlight - 1);
    if (graph.inFlight === 0) {
      if (this.#retired.has(graph)) {
        this.#retired.delete(graph);
        this.#cleanupGraph(graph);
      }
    }
    return true;
  }

  #assertRtosAuthority(session) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.edit")) {
      this.#services.auditDenied?.(session, "router.rtos.control", "kernel-owned-router", "capability_missing");
      throw new KernelError("EACCES", "Dynarouter edit capability is required for RTOS control");
    }
  }

  #graphForGeneration(generation) {
    if (this.#current.generation === generation) return this.#current;
    return this.#stagedGraphs.get(generation) ||
      [...this.#retired].find(graph => graph.generation === generation) || null;
  }

  subscribeVisualGraph(listener) {
    if (typeof listener !== "function") throw new TypeError("VisualGraph listener must be a function");
    this.#visualGraphListeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.#visualGraphListeners.delete(listener);
    };
  }

  #notifyVisualGraph(event) {
    for (const listener of [...this.#visualGraphListeners]) {
      try { listener(Object.freeze({ ...event })); }
      catch (error) { console.error("VisualGraph subscriber failed", error); }
    }
  }

  // List registered builtin paths and their line/map contracts.
  list() {
    return [...PATHS.values()].map(path => ({ ...path }));
  }

  #processAccounting(session) {
    return {
      begin: () => this.#services.processWorkBegin?.(session) ?? null,
      finish: ticket => this.#services.processWorkFinish?.(session, ticket),
      fail: error => this.#services.processRecordFault?.(session, error)
    };
  }

  // Attach one line mutator after a capability grant.
  async attach(session, pathId, handler) {
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown route path");
    if (path.kind !== "line") throw new KernelError("EINVAL", "Map paths require attachMapBranch()");
    const registeredSystemProvider = path.systemProviders?.includes(session.appId) === true;
    if (path.delegatedAuthorization && !registeredSystemProvider) {
      await this.#services.auditDenied(session, "router.attach", pathId, "unregistered_delegated_provider");
      throw new KernelError("EACCES", "Only the registered system provider app can attach this delegated route");
    }
    if (!path.delegatedAuthorization &&
        !this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
      await this.#services.auditDenied(session, "router.attach", pathId, "capability_missing");
      throw new KernelError("EACCES", "Path capability is not granted");
    }
    if (path.systemProviders && !registeredSystemProvider) {
      throw new KernelError("EACCES", "Only the registered system provider app can attach this route");
    }
    if (!handler || typeof handler.process !== "function") throw new KernelError("EINVAL", "Handler must implement process(frame)");
    const handlerRecord = Object.freeze({
      id: "handler-" + this.#nextHandler++,
      appId: session.appId,
      uid: session.uid,
      pathId,
      role: "mutator",
      handler,
      stateless: handler.stateless === true
    });
    return this.#withRouteMutation(async () => {
      if (!path.delegatedAuthorization &&
          !this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
        await this.#services.auditDenied(session, "router.attach", pathId, "capability_revoked_before_publish");
        throw new KernelError("EACCES", "Path capability was revoked before handler publication");
      }
      const routes = cloneRoutes(this.#current.routes);
      routes.set(pathId, handlerRecord);
      await this.#publish(routes);
      return { handlerId: handlerRecord.id, generation: this.#current.generation };
    });
  }

  // Attach a typed map node; parallel branches require an explicit splitter.
  async attachMapBranch(session, pathId, handler) {
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown route path");
    if (path.kind !== "map") throw new KernelError("EINVAL", "attachMapBranch requires a map path");
    if (path.systemProviders && !path.systemProviders.includes(session.appId)) {
      throw new KernelError("EACCES", "Only the registered system provider app can attach this map route");
    }
    if (!this.#kernel.hasGrant(session, pathId)) {
      await this.#services.auditDenied(session, "router.attach", pathId, "capability_missing");
      throw new KernelError("EACCES", "Path capability is not granted");
    }
    const role = handler?.role;
    if (!["mutator", "observer", "splitter"].includes(role)) throw new KernelError("EINVAL", "Invalid map handler role");
    const requiredMethod = role === "splitter" ? "split" : role === "observer" ? "observe" : "process";
    if (typeof handler[requiredMethod] !== "function") {
      throw new KernelError("EINVAL", "Handler role requires " + requiredMethod + "()");
    }
    if (!handler.id || !/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(handler.id)) {
      throw new KernelError("EINVAL", "Map handler id is required");
    }
    const key = routeKey(pathId, handler.id);
    const record = Object.freeze({
      id: handler.id,
      appId: session.appId,
      uid: session.uid,
      pathId,
      role,
      branch: handler.branch || null,
      handler,
      stateless: handler.stateless === true
    });
    return this.#withRouteMutation(async () => {
      if (!this.#kernel.hasGrant(session, pathId)) {
        await this.#services.auditDenied(session, "router.attach", pathId, "capability_revoked_before_publish");
        throw new KernelError("EACCES", "Path capability was revoked before handler publication");
      }
      if (this.#current.routes.has(key)) throw new KernelError("EEXIST", "Map handler already attached");
      const routes = cloneRoutes(this.#current.routes);
      routes.set(key, record);
      await this.#publish(routes);
      return { handlerId: record.id, generation: this.#current.generation };
    });
  }

  // Attach an ordered network middleware node to the protected egress pipeline.
  async attachPipelineNode(session, pathId, handler, { order = 100 } = {}) {
    const path = PATHS.get(pathId);
    if (!path || path.kind !== "pipeline") throw new KernelError("EINVAL", "Path is not a middleware pipeline");
    if (!this.#kernel.hasGrant(session, path.configureCapability)) {
      await this.#services.auditDenied(session, "router.pipeline.attach", pathId, "network.configure_missing");
      throw new KernelError("EACCES", "Pipeline configuration capability is not granted");
    }
    if (!handler || !handler.id || !/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(handler.id) ||
        typeof handler.processRequest !== "function") {
      throw new KernelError("EINVAL", "Pipeline node requires id and processRequest()");
    }
    if (!Number.isInteger(order) || order < 0 || order > 10000) throw new KernelError("EINVAL", "Invalid pipeline order");
    const key = routeKey(pathId, handler.id);
    return this.#kernel.commitWithCapability(session, path.configureCapability, () =>
      this.#withRouteMutation(async () => {
        if (this.#current.routes.has(key)) throw new KernelError("EEXIST", "Pipeline node already attached");
        const record = Object.freeze({
          id: handler.id, appId: session.appId, uid: session.uid, pathId,
          role: "mutator", handler, order, stateless: handler.stateless === true
        });
        const routes = cloneRoutes(this.#current.routes);
        routes.set(key, record);
        await this.#publish(routes);
        return { handlerId: record.id, generation: this.#current.generation };
      }));
  }

  async detachPipelineNode(session, pathId, handlerId) {
    const path = PATHS.get(pathId);
    if (!path || path.kind !== "pipeline") throw new KernelError("EINVAL", "Path is not a middleware pipeline");
    const key = routeKey(pathId, handlerId);
    return this.#kernel.commitWithCapability(session, path.configureCapability, () =>
      this.#withRouteMutation(async () => {
        const current = this.#current.routes.get(key);
        if (!current || current.appId !== session.appId || current.uid !== session.uid) {
          throw new KernelError("ENOENT", "Pipeline node not owned by session");
        }
        const routes = cloneRoutes(this.#current.routes);
        routes.delete(key);
        await this.#publish(routes);
        return { generation: this.#current.generation, detached: true };
      }));
  }

  // Pin one graph generation across request middleware, kernel transport and response middleware.
  async processPipeline(session, pathId, payload, transport, {
    origin, method, generation = null, signal = null, runMiddleware = true
  } = {}) {
    const throwIfAborted = () => {
      if (!signal?.aborted) return;
      const reason = signal.reason instanceof Error ? signal.reason : new Error("Router pipeline was cancelled");
      reason.name = "AbortError";
      if (typeof reason.code !== "string") reason.code = "ECANCELED";
      throw reason;
    };
    throwIfAborted();
    const path = PATHS.get(pathId);
    if (!path || path.kind !== "pipeline") throw new KernelError("EINVAL", "Path is not a middleware pipeline");
    if (typeof transport !== "function") throw new KernelError("EINVAL", "Kernel transport callback is required");
    const scope = { origin, method: String(method || "").toUpperCase() };
    if (!this.#kernel.hasGrant(session, pathId, scope)) {
      await this.#services.auditDenied(session, "router.pipeline.process", pathId, "capability_missing_or_scope_mismatch");
      throw new KernelError("EACCES", "Pipeline capability is not granted for this origin and method");
    }
    const graph = generation === null ? this.#current : this.#graphForGeneration(generation);
    if (!graph) throw new KernelError("ESTALE", "Router graph generation is no longer available");
    if (pathId === "network.egress" && !graph.visualGraphPlan?.network?.enabled) {
      throw new KernelError("ENOTCONN", "Network path is disconnected in the active VisualGraph");
    }
    const records = runMiddleware
      ? [...graph.routes.values()]
          .filter(record => record.pathId === pathId)
          .sort((a, b) => a.order - b.order)
      : [];
    graph.inFlight += 1;
    try {
      let request = payload;
      for (const record of records) {
        throwIfAborted();
        if (!this.#kernel.hasGrant(session, pathId, scope)) {
          await this.#services.auditDenied(session, "router.pipeline.process", pathId, "grant_revoked_during_pipeline");
          throw new KernelError("EACCES", "Network permission was revoked during request processing");
        }
        request = await record.handler.processRequest(request, {
          generation: graph.generation, handlerId: record.id, origin, method: scope.method, stage: "request", signal
        });
        throwIfAborted();
      }
      throwIfAborted();
      let response;
      try {
        response = await transport(request, { generation: graph.generation, signal });
      } catch (error) {
        throwIfAborted();
        throw error;
      }
      throwIfAborted();
      if (!this.#kernel.hasGrant(session, pathId, scope)) {
        await this.#services.auditDenied(session, "router.pipeline.process", pathId, "grant_revoked_after_transport");
        throw new KernelError("EACCES", "Network permission was revoked before response delivery");
      }
      for (const record of records.slice().reverse()) {
        throwIfAborted();
        if (!this.#kernel.hasGrant(session, pathId, scope)) {
          await this.#services.auditDenied(session, "router.pipeline.process", pathId, "grant_revoked_during_response");
          throw new KernelError("EACCES", "Network permission was revoked during response processing");
        }
        if (typeof record.handler.processResponse === "function") {
          response = await record.handler.processResponse(response, {
            generation: graph.generation, handlerId: record.id, origin, method: scope.method, stage: "response", signal
          });
          throwIfAborted();
        }
      }
      return { response, generation: graph.generation };
    } finally {
      this.#releaseGraph(graph);
    }
  }

  // Replace a stateless line handler using an atomic graph generation swap.
  async replaceStateless(session, pathId, nextHandler) {
    if (!this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
      await this.#services.auditDenied(session, "router.replace", pathId, "capability_missing_or_scope_mismatch");
      throw new KernelError("EACCES", "Path capability revoked or scope mismatch");
    }
    return this.#withRouteMutation(async () => {
      if (!this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
        await this.#services.auditDenied(session, "router.replace", pathId, "capability_revoked_before_publish");
        throw new KernelError("EACCES", "Path capability was revoked before handler replacement");
      }
      const current = this.#current.routes.get(pathId);
      if (!current || current.appId !== session.appId || current.uid !== session.uid) {
        throw new KernelError("ENOENT", "Handler not owned by session");
      }
      if (!current.stateless || nextHandler?.stateless !== true || typeof nextHandler.process !== "function") {
        throw new KernelError("EINVAL", "Both handlers must declare stateless=true");
      }
      const routes = cloneRoutes(this.#current.routes);
      routes.set(pathId, Object.freeze({
        id: "handler-" + this.#nextHandler++,
        appId: session.appId,
        uid: session.uid,
        pathId,
        role: "mutator",
        handler: nextHandler,
        stateless: true
      }));
      await this.#publish(routes);
      return { generation: this.#current.generation, swapped: true };
    });
  }

  // Atomically replace one branch node without disturbing sibling branches.
  async replaceMapBranch(session, pathId, handlerId, nextHandler) {
    const key = routeKey(pathId, handlerId);
    if (!this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
      await this.#services.auditDenied(session, "router.replace-map", pathId, "capability_missing_or_scope_mismatch");
      throw new KernelError("EACCES", "Path capability revoked or scope mismatch");
    }
    return this.#withRouteMutation(async () => {
      if (!this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
        await this.#services.auditDenied(session, "router.replace-map", pathId, "capability_revoked_before_publish");
        throw new KernelError("EACCES", "Path capability was revoked before map handler replacement");
      }
      const current = this.#current.routes.get(key);
      if (!current || current.appId !== session.appId || current.uid !== session.uid) {
        throw new KernelError("ENOENT", "Map handler not owned by session");
      }
      if (!current.stateless || nextHandler?.stateless !== true || current.role !== nextHandler.role) {
        throw new KernelError("EINVAL", "Map branch replacement requires same role and stateless handlers");
      }
      const nextId = nextHandler.id || handlerId;
      if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(nextId)) throw new KernelError("EINVAL", "Invalid replacement handler id");
      const nextKey = routeKey(pathId, nextId);
      if (nextKey !== key && this.#current.routes.has(nextKey)) throw new KernelError("EEXIST", "Replacement handler id already exists");
      const record = Object.freeze({
        ...current,
        id: nextId,
        handler: nextHandler,
        stateless: true
      });
      const routes = cloneRoutes(this.#current.routes);
      routes.delete(key);
      routes.set(nextKey, record);
      await this.#publish(routes);
      return { generation: this.#current.generation, swapped: true, handlerId: nextId };
    });
  }

  // Detach one path handler; map handlers are selected by handlerId.
  async detach(session, pathId, handlerId = null) {
    if (PATHS.get(pathId)?.kind === "pipeline") {
      throw new KernelError("EACCES", "System pipeline nodes must be changed through the protected Network API");
    }
    const key = handlerId ? routeKey(pathId, handlerId) : pathId;
    return this.#withRouteMutation(async () => {
      const current = this.#current.routes.get(key);
      if (!current || current.appId !== session.appId || current.uid !== session.uid) {
        throw new KernelError("ENOENT", "Handler not owned by session");
      }
      const routes = cloneRoutes(this.#current.routes);
      routes.delete(key);
      await this.#publish(routes);
      return { generation: this.#current.generation, detached: true };
    });
  }

  async #preparePublish(
    routes,
    visualGraphPlan = this.#current.visualGraphPlan,
    executionGraphPlan = this.#current.executionGraphPlan,
    { isolateWorkerFailures = false } = {}
  ) {
    const previous = this.#current;
    const candidate = {
      generation: previous.generation + 1,
      routes,
      inFlight: 0,
      visualGraphPlan,
      executionGraphPlan
    };
    this.#stagedGraphs.set(candidate.generation, candidate);

    let workerTransaction = null;
    try {
      if (this.#rtosRuntime) {
        const activePaths = [...new Set([...candidate.routes.values()].map(item => item.pathId))]
          .filter(pathId => PATHS.has(pathId));
        workerTransaction = await this.#rtosRuntime.prepareGeneration(candidate.generation, {
          activePaths,
          isolateFailures: isolateWorkerFailures
        });
      }
    } catch (error) {
      this.#rtosLastFailure = [{
        code: error?.code || "EIO",
        message: String(error?.message || error).slice(0, 1000)
      }];
      this.#stagedGraphs.delete(candidate.generation);
      throw error;
    }

    let settled = false;
    return Object.freeze({
      previousGeneration: previous.generation,
      generation: candidate.generation,
      commit: () => {
        if (settled) throw new KernelError("EALREADY", "Router publication transaction is already settled");
        // Worker transaction validates every staged Worker before changing any active route.
        const workerCommit = workerTransaction?.commit();
        const previousSpeaker = previous.routes.get("audio.out.speaker");
        const nextSpeaker = candidate.routes.get("audio.out.speaker");
        let nextSpeakerEnabled = false;
        try {
          const speakerPlan = candidate.executionGraphPlan?.routerRoutes?.["audio.out.speaker"];
          nextSpeakerEnabled = hasRouterRoutePath(speakerPlan, "data") &&
            hasRouterRoutePath(speakerPlan, "execution");
        } catch {}
        if (previousSpeaker && (!nextSpeakerEnabled || nextSpeaker?.handler !== previousSpeaker.handler)) {
          try { previousSpeaker.handler.onRouteDisabled?.({
            previousGeneration: previous.generation,
            generation: candidate.generation,
            reason: nextSpeakerEnabled ? "provider_replaced" : "visual_graph_disconnected"
          }); }
          catch (error) { console.error("Kernel audio output stop hook failed", error); }
        }
        this.#current = candidate;
        this.#stagedGraphs.delete(candidate.generation);
        if (previous.inFlight > 0) this.#retired.add(previous);
        else this.#cleanupGraph(previous);
        this.#rtosLastFailure = workerCommit?.failed?.length
          ? workerCommit.failed.map(item => ({
              routePath: item.routePath,
              code: item.error?.code || "EIO",
              message: String(item.error?.message || item.error).slice(0, 1000)
            }))
          : null;
        settled = true;
        return Object.freeze({
          previousGeneration: previous.generation,
          generation: candidate.generation
        });
      },
      rollback: () => {
        if (settled) return false;
        settled = true;
        try { workerTransaction?.rollback(); }
        finally { this.#stagedGraphs.delete(candidate.generation); }
        return true;
      }
    });
  }

  async #publish(routes, visualGraphPlan = this.#current.visualGraphPlan) {
    const transaction = await this.#preparePublish(routes, visualGraphPlan);
    try {
      return transaction.commit().previousGeneration;
    } catch (error) {
      transaction.rollback();
      throw error;
    }
  }

  #releaseGraph(graph) {
    graph.inFlight -= 1;
    if (graph.inFlight === 0) {
      this.#retired.delete(graph);
      this.#cleanupGraph(graph);
    }
  }

  #cleanupGraph(graph) {
    for (const record of graph.routes.values()) {
      if (![...this.#current.routes.values()].some(active => active.handler === record.handler)) {
        record.handler.terminate?.("Handler replaced; old graph drained");
      }
    }
  }

  // Process one typed line frame against the graph generation pinned at admission.
  async process(session, pathId, frame, {
    generation = null,
    fromRtos = false,
    fromGraph = false
  } = {}) {
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown route path");
    if (!path.delegatedAuthorization &&
        !this.#kernel.hasGrant(session, requiredPathCapability(pathId), requiredPathScope(pathId, session))) {
      await this.#services.auditDenied(session, "router.process", pathId, "capability_missing");
      throw new KernelError("EACCES", "Route capability is not granted");
    }
    const graph = generation === null ? this.#current : this.#graphForGeneration(generation);
    if (!graph) throw new KernelError("ESTALE", "Router graph generation is no longer available");
    const routeState = graph.visualGraphPlan?.routes?.[pathId];
    if (routeState && !routeState.enabled) {
      const error = new KernelError("ENOTCONN",
        "Route is disconnected in the applied VisualGraph: " + pathId);
      if (fromRtos) {
        this.#rtosRuntime?.abortPath(this.#rtosOwnerSession, pathId, error);
        throw error;
      }
      if (!fromGraph && this.#rtosRuntime) {
        try {
          return await this.dispatchRtosPath(session, pathId, frame, {
            generation: graph.generation
          });
        } catch (failure) {
          if (pathId === "ui.design" && failure?.code === "ENOTCONN") return null;
          throw failure;
        }
      }
      throw error;
    }
    const record = graph.routes.get(pathId);
    if (!record) throw new KernelError("ENOTCONN", "No handler attached");
    const providerCall = path.sharedProviders === true || path.systemProviders?.includes(record.appId) === true;
    if (!providerCall && (record.appId !== session.appId || record.uid !== session.uid)) {
      throw new KernelError("ENOENT", "Handler is outside this session namespace");
    }
    if (["audio.out.speaker", "audio.fx.process"].includes(pathId) &&
        (!(frame?.samples instanceof Float32Array) || frame.samples.length > 4096)) {
      throw new KernelError("EINVAL", "Audio frames must contain 0..4096 Float32 samples");
    }
    // Browser File/Blob package bodies stay in the trusted Kernel supervisor.
    // They can be arbitrarily larger than the bounded 32 KiB RTOS envelope and
    // must not be copied through Worker/WASM IPC. This narrow exception is only
    // for the immutable base-image Installer calling its own App Manager provider;
    // the request still traverses the compiled Router ExecutionGraph and all
    // normal session/capability/provider checks above.
    const packageFile = frame?.file;
    const nativePackageBlob = typeof Blob === "function" &&
      (Object.prototype.toString.call(packageFile) === "[object File]" ||
       Object.prototype.toString.call(packageFile) === "[object Blob]") &&
      typeof packageFile.arrayBuffer === "function" &&
      Number.isSafeInteger(packageFile.size) &&
      typeof packageFile.name === "string" &&
      packageFile.name.toLowerCase().endsWith(".bap");
    const trustedLocalPackageTransfer = pathId === "system.app-manager" &&
      providerCall && record.appId === "com.system.app-manager" &&
      record.uid === "system" && session?.appId === "com.system.installer" &&
      session?.uid === "system" && nativePackageBlob &&
      ["preview", "install", "update"].includes(frame?.action);

    if (!fromRtos && this.#rtosRuntime && !trustedLocalPackageTransfer) {
      return this.dispatchRtosPath(session, pathId, frame, { generation: graph.generation });
    }
    if (!fromGraph) {
      const routePlan = graph.executionGraphPlan?.routerRoutes?.[pathId];
      if (routePlan) {
        try {
          return await this.#executeRouterRoute(graph, session, pathId, frame, routePlan, {
            preserveNativeBlobs: trustedLocalPackageTransfer
          });
        } catch (error) {
          if (fromRtos && error?.code === "ENOTCONN") {
            this.#rtosRuntime?.abortPath(this.#rtosOwnerSession, pathId, error);
          }
          throw error;
        }
      }
      if (path.kind !== "pipeline" && pathId !== "ui.design") {
        throw new KernelError("ENOTCONN", "Applied ExecutionGraph has no executable Router path: " + pathId);
      }
    }
    graph.inFlight += 1;
    try {
      let result;
      try {
        result = await record.handler.process(frame, {
          generation: graph.generation,
          handlerId: record.id,
          session,
          visualGraphGeneration: graph.visualGraphPlan?.generation ?? 0,
          visualGraphPlan: graph.visualGraphPlan
        });
      } catch (error) {
        if (fromRtos && error?.code === "ENOTCONN") {
          this.#rtosRuntime?.abortPath(this.#rtosOwnerSession, pathId, error);
        }
        throw error;
      }
      // Permission prompt queue reads are background polling, not a permission
      // use or a security state change. Request/grant/deny events are audited by
      // Kernel itself; journaling every poll would flood IndexedDB and delay decisions.
      if (!((pathId === "system.permissions" && frame?.action === "pending") ||
            (pathId === "system.processes" && frame?.action === "snapshot"))) {
        await this.#services.auditPermissionUse?.(session, pathId, "router.process");
      }
      return result;
    } finally {
      this.#releaseGraph(graph);
    }
  }

  async #executeRouterRoute(graph, session, pathId, frame, routePlan, {
    routeAction = null,
    preserveNativeBlobs = false
  } = {}) {
    // Compilation is unconditional; route topology is consulted only when this
    // particular API is invoked, so broken paths do not block Apply or siblings.
    assertRouterRouteExecutable(routePlan, pathId);
    // Router ExecutionGraph is an asynchronous supervisor orchestration path.
    // Its wall-clock duration includes IndexedDB, package I/O, crypto and other
    // awaited services; charging that entire interval as process CPU causes
    // ordinary UI/installer activity to exhaust the 150 ms/s cooperative budget.
    // CPU-bound application work must use the explicit process work API around
    // synchronous/cooperative compute sections, not around this whole async call.
    graph.inFlight += 1;
    try {
      const result = await this.#graphEngine.execute(routePlan, {
        [routePlan.graph.sourceNodeId]: { routePath: pathId, frame }
      }, {
        session,
        scopeId: session?.sessionId || "router",
        generation: routePlan.generation,
        routerGeneration: graph.generation,
        routePath: pathId,
        routeAction,
        preserveNativeBlobs,
        processAccounting: this.#processAccounting(session),
        apiDispatch: async (api, input) => {
          if (!api || api.service !== "kernel.router" || api.method !== "process" ||
              typeof api.path !== "string" || !PATHS.has(api.path)) {
            throw new KernelError("EACCES", "Graph node requested an unregistered Kernel API");
          }
          if (api.action !== undefined && typeof api.action !== "string") {
            throw new KernelError("EINVAL", "Kernel API action is malformed");
          }
          return this.process(session, api.path, { ...(input || {}), action: api.action });
        },
        routerDispatch: async (endpointPath, endpointFrame) => {
          if (endpointPath !== pathId) {
            throw new KernelError("EACCES", "Router endpoint attempted to dispatch a different route");
          }
          const dispatched = await this.#dispatchKernelRequests(session, {
            routerRequests: [{ routePath: pathId, frame: endpointFrame }]
          }, {
            routerGeneration: graph.generation,
            routeAction,
            preserveNativeBlobs
          });
          return dispatched.routerResponses;
        }
      });
      if (!Array.isArray(result.value) || result.value.length !== 1) {
        throw new KernelError("EPROTO", "Router ExecutionGraph must return exactly one service response");
      }
      return result.value[0];
    } finally {
      this.#releaseGraph(graph);
    }
  }

  // Split a map input and run its mutator branches concurrently; observers receive immutable copies.
  async processMap(session, pathId, frame, {
    generation = null,
    fromRtos = false,
    fromGraph = false
  } = {}) {
    if (!this.#kernel.hasGrant(session, pathId)) {
      await this.#services.auditDenied(session, "router.processMap", pathId, "capability_missing");
      throw new KernelError("EACCES", "Map path capability is not granted");
    }
    const graph = generation === null ? this.#current : this.#graphForGeneration(generation);
    if (!graph) throw new KernelError("ESTALE", "Router graph generation is no longer available");
    const allowedProviders = new Set(PATHS.get(pathId)?.systemProviders || []);
    const routeState = graph.visualGraphPlan?.routes?.[pathId];
    if (routeState && !routeState.enabled) {
      throw new KernelError("ENOTCONN", "Map route is disconnected in the applied VisualGraph");
    }
    const handlers = [...graph.routes.values()].filter(item =>
      item.pathId === pathId &&
      ((item.appId === session.appId && item.uid === session.uid) || allowedProviders.has(item.appId))
    );
    if (!fromRtos && this.#rtosRuntime) {
      return this.dispatchRtosPath(session, pathId, frame, { generation: graph.generation });
    }
    if (!fromGraph) {
      const routePlan = graph.executionGraphPlan?.routerRoutes?.[pathId];
      if (routePlan) return this.#executeRouterRoute(graph, session, pathId, frame, routePlan);
      throw new KernelError("ENOTCONN", "Applied ExecutionGraph has no executable map Router path: " + pathId);
    }
    const splitters = handlers.filter(item => item.role === "splitter");
    if (splitters.length !== 1) throw new KernelError("EINVAL", "Map graph requires exactly one explicit splitter");
    graph.inFlight += 1;
    try {
      const split = await splitters[0].handler.split(structuredClone(frame));
      if (!split || typeof split !== "object" || !split.branches || typeof split.branches !== "object") {
        throw new KernelError("EINVAL", "Splitter must return named branches");
      }
      const mutators = handlers.filter(item => item.role === "mutator");
      const observers = handlers.filter(item => item.role === "observer");
      const outputs = await Promise.all(mutators.map(async record => {
        if (!record.branch || !(record.branch in split.branches)) throw new KernelError("EINVAL", "Mutator branch is not connected");
        const output = await record.handler.process(
          structuredClone(split.branches[record.branch]),
          { generation: graph.generation, branch: record.branch, handlerId: record.id, session }
        );
        return [record.branch, output];
      }));
      await Promise.all(observers.map(record => record.handler.observe(
        structuredClone(frame),
        { generation: graph.generation, handlerId: record.id, session }
      )));
      return { generation: graph.generation, branches: Object.fromEntries(outputs) };
    } finally {
      this.#releaseGraph(graph);
    }
  }

  async #runTransformHandler(session, handler, payload) {
    if (!this.#kernel.hasGrant(session, "fs.io.transform")) {
      await this.#services.auditDenied(session, "router.transform", "fs.io.transform", "capability_missing");
      throw new KernelError("EACCES", "Path capability is not granted");
    }
    if (typeof handler?.transform !== "function" || !handler.instanceId) {
      throw new KernelError("EINVAL", "Transform handler requires instanceId and transform()");
    }
    const token = await this.#services.startTransform(session, handler.instanceId, {
      operation: "prototype-transform",
      payloadType: payload?.type ?? typeof payload
    });
    let response;
    try {
      response = await handler.transform({ requestToken: token, payload });
    } catch (error) {
      await this.#services.rejectTransform(session, handler.instanceId, token, "handler_error");
      throw error;
    }
    if (!response || response.requestToken !== token || !("payload" in response)) {
      await this.#services.rejectTransform(session, handler.instanceId, token, "token_mismatch_or_missing_payload");
      throw new KernelError("EACCES", "Transform response token mismatch");
    }
    await this.#services.consumeTransform(session, handler.instanceId, response.requestToken);
    await this.#services.auditPermissionUse?.(session, "fs.io.transform", "router.transform");
    return response.payload;
  }

  // Filesystem transforms enter the same compiled Router graph as all other
  // service requests. The trusted Kernel supervisor performs token creation and commit checks.
  async transform(session, handler, payload) {
    const graph = this.#current;
    const activeTransformRoute = graph.visualGraphPlan?.routes?.["fs.io.transform"];
    const routePlan = graph.executionGraphPlan?.routerRoutes?.["fs.io.transform"];
    if (!activeTransformRoute?.enabled || !routePlan) {
      throw new KernelError("ENOTCONN", "fs.io.transform has no active compiled ExecutionGraph");
    }
    if (!this.#kernel.hasGrant(session, "fs.io.transform")) {
      await this.#services.auditDenied(session, "router.transform", "fs.io.transform", "capability_missing");
      throw new KernelError("EACCES", "Path capability is not granted");
    }
    return this.#executeRouterRoute(
      graph,
      session,
      "fs.io.transform",
      { operation: "transform" },
      routePlan,
      { routeAction: { kind: "filesystem-transform", routePath: "fs.io.transform", handler, payload } }
    );
  }

  // Read the app-contributed Toolbox catalog. Reading is separate from editing
  // the applied system graph and can therefore be granted by the safe install profile.
  toolboxNodes(session) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.read")) {
      throw new KernelError("EACCES", "Router read capability is not granted");
    }
    const levels = {
      quarantine: ["quarantine", "isolation"],
      isolation: ["quarantine", "isolation"],
      elevated: ["quarantine", "isolation", "elevated"],
      root: ["quarantine", "isolation", "elevated", "root"],
      system: ["quarantine", "isolation", "elevated", "root", "system"]
    };
    const visible = new Set(levels[session.schemaLevel || "isolation"] || levels.isolation);
    return [...this.#toolboxNodes.values()]
      .filter(item => visible.has(item.schemaLevel || "isolation"))
      .map(item => structuredClone(item))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  // Publish declarative Toolbox node templates owned by the calling application.
  // A batch over ten nodes requires a second, explicit dangerous capability.
  async registerToolboxNodes(session, definitions) {
    const knownKinds = new Set([
      "multi-execution", "set-container", "array-input", "global-variable",
      "local-variable", "constant", "handler", "value-output", "object-output", "array-output", "registered"
    ]);
    if (!Array.isArray(definitions) || definitions.length < 1 || definitions.length > 128) {
      throw new KernelError("EINVAL", "Toolbox registration expects 1..128 node definitions");
    }
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.node.register")) {
      const request = this.#kernel.requestGrant(session, "system-api.dynarouter.node.register");
      return { ...request, requiredCapability: "system-api.dynarouter.node.register" };
    }
    const prepared = definitions.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          typeof item.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(item.id) ||
          typeof item.label !== "string" || !item.label.trim() || item.label.length > 96 ||
          !knownKinds.has(item.kind) ||
          (item.schemaLevel !== undefined && !["quarantine", "isolation", "elevated", "root", "system"].includes(item.schemaLevel)) ||
          (item.toolboxCategory !== undefined && ![
            "flow", "data", "containers", "network", "devices", "storage", "interface", "audio", "custom"
          ].includes(item.toolboxCategory))) {
        throw new KernelError("EINVAL", "Invalid Toolbox node descriptor at index " + index);
      }
      if (item.description !== undefined &&
          (typeof item.description !== "string" || item.description.length > 512)) {
        throw new KernelError("EINVAL", "Toolbox node description is invalid");
      }
      return Object.freeze({
        id: session.appId + "::" + item.id,
        localId: item.id,
        owner: session.appId,
        label: item.label.trim(),
        description: item.description || "",
        kind: item.kind,
        inputs: Array.isArray(item.inputs) ? structuredClone(item.inputs) : [],
        outputs: Array.isArray(item.outputs) ? structuredClone(item.outputs) : [],
        category: typeof item.category === "string" ? item.category : "Application",
        toolboxCategory: item.toolboxCategory || null,
        schemaLevel: item.schemaLevel || "isolation",
        hasInnerCanvas: item.hasInnerCanvas === true,
        dynamicPorts: structuredClone(item.dynamicPorts || { enabled: false }),
        systemApi: item.systemApi ? structuredClone(item.systemApi) : null,
        requiresCapabilities: structuredClone(item.requiresCapabilities || []),
        capabilityCheck: item.capabilityCheck ? structuredClone(item.capabilityCheck) : null
      });
    });
    if (new Set(prepared.map(item => item.id)).size !== prepared.length) {
      throw new KernelError("EEXIST", "A Toolbox node ID is duplicated in this batch");
    }
    const collisions = prepared.filter(item => {
      const old = this.#toolboxNodes.get(item.id);
      return old && old.owner !== session.appId;
    });
    if (collisions.length) throw new KernelError("EEXIST", "A Toolbox node ID belongs to another application");

    const ownedBeforeCommit = [...this.#toolboxNodes.values()]
      .filter(item => item.owner === session.appId).length;
    const newBeforeCommit = prepared.filter(item => !this.#toolboxNodes.has(item.id)).length;
    if (ownedBeforeCommit + newBeforeCommit > 10 &&
        !this.#kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register")) {
      const request = this.#kernel.requestGrant(session, "system-api.dynarouter.nodes.bulk-register");
      return {
        ...request,
        requiredCapability: "system-api.dynarouter.nodes.bulk-register",
        requestedCount: ownedBeforeCommit + newBeforeCommit
      };
    }

    return this.#kernel.commitWithCapability(session, "system-api.dynarouter.node.register", async () => {
      const ownedNow = [...this.#toolboxNodes.values()]
        .filter(item => item.owner === session.appId).length;
      const bulkRequired = ownedNow + prepared.filter(item => !this.#toolboxNodes.has(item.id)).length > 10;
      if (ownedNow + prepared.filter(item => !this.#toolboxNodes.has(item.id)).length > 128) {
        throw new KernelError("EFBIG", "An application may register at most 128 Toolbox nodes");
      }
      if (bulkRequired && !this.#kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register")) {
        throw new KernelError("EACCES", "Bulk Toolbox registration permission was revoked before commit");
      }
      for (const item of prepared) this.#toolboxNodes.set(item.id, item);
      return {
        status: "registered",
        count: prepared.length,
        nodes: prepared.map(item => ({ ...item }))
      };
    });
  }

  async unregisterToolboxNode(session, nodeId) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.node.register")) {
      throw new KernelError("EACCES", "Toolbox registration capability is not granted");
    }
    if (typeof nodeId !== "string" || !nodeId.trim()) {
      throw new KernelError("EINVAL", "Toolbox node ID is required");
    }
    const key = session.appId + "::" + nodeId;
    const existing = this.#toolboxNodes.get(key);
    if (!existing) return { status: "not-found" };
    if (existing.owner !== session.appId) {
      throw new KernelError("EACCES", "Application cannot unregister another publisher's node");
    }
    return this.#kernel.commitWithCapability(session, "system-api.dynarouter.node.register", async () => {
      this.#toolboxNodes.delete(key);
      return { status: "unregistered", id: nodeId };
    });
  }

  // Read the single source VisualGraph through the trusted system capability.
  async visualGraphRead(session) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.read")) {
      await this.#services.auditDenied(session, "router.visualGraph.read", "visual", "capability_missing");
      throw new KernelError("EACCES", "VisualGraph read capability is not granted");
    }
    let stored = await this.#services.visualGraphRead();
    if (stored.graph && (stored.graph.schemaVersion || 0) < graphSchema.schemaVersion) {
      const migration = mergeMissingRoutes(stored.graph, graphSchema);
      if (migration.migrated) {
        stored = await this.#services.visualGraphCommit(migration.graph, stored.generation);
      }
    }
    if (stored.graph && stored.generation >= this.#visualGraphGeneration) {
      const { visualPlan, executionPlan } = await compileVisualGraphBundle(
        stored.graph, stored.generation, [...PATHS.keys()]
      );
      const plan = includeRouteCompilationErrors(visualPlan, executionPlan);
      if (stored.generation !== this.#visualGraphGeneration ||
          executionPlan.fingerprint !== this.#executionGraphPlan.fingerprint) {
        await this.#withRouteMutation(async () => {
          if (stored.generation < this.#visualGraphGeneration ||
              (stored.generation === this.#visualGraphGeneration &&
               executionPlan.fingerprint === this.#executionGraphPlan.fingerprint)) return;
          const previousPlan = this.#visualGraphPlan;
          const previousExecutionPlan = this.#executionGraphPlan;
          const previousGeneration = this.#visualGraphGeneration;
          try {
            const prepared = await this.#preparePublish(
              cloneRoutes(this.#current.routes), plan, executionPlan,
              { isolateWorkerFailures: true }
            );
            prepared.commit();
            this.#visualGraphPlan = plan;
            this.#executionGraphPlan = executionPlan;
            this.#visualGraphGeneration = stored.generation;
            this.#notifyVisualGraph({ generation: stored.generation, routerGeneration: this.#current.generation, source: "restore" });
          } catch (error) {
            this.#visualGraphPlan = previousPlan;
            this.#executionGraphPlan = previousExecutionPlan;
            this.#visualGraphGeneration = previousGeneration;
            throw error;
          }
        });
      }
    }
    return stored;
  }

  // Commit the source graph and publish its compiled runtime plan as one Router generation.
  async visualGraphCommit(session, graph, expectedGeneration) {
    if (!Number.isInteger(expectedGeneration) || expectedGeneration < 0) {
      throw new KernelError("EINVAL", "VisualGraph expected generation is required");
    }
    if (!graph || graph.id !== "visual" || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      throw new KernelError("EINVAL", "VisualGraph payload must contain nodes and edges");
    }

    const nextGraph = structuredClone(graph);
    const nextVisualGeneration = expectedGeneration + 1;
    // VisualGraph is an editable source artifact: persist it even when a route
    // is broken. Runtime health and ExecutionGraph compilation are isolated per
    // route, so one malformed path cannot reject the graph or poison siblings.
    const { visualPlan, executionPlan: nextExecutionPlan } = await compileVisualGraphBundle(
      nextGraph, nextVisualGeneration, [...PATHS.keys()]
    );
    const nextPlan = includeRouteCompilationErrors(visualPlan, nextExecutionPlan);
    return this.#withRouteMutation(async () => {
      const prepared = await this.#preparePublish(
        cloneRoutes(this.#current.routes), nextPlan, nextExecutionPlan,
        { isolateWorkerFailures: true }
      );
      const previousPlan = this.#visualGraphPlan;
      const previousExecutionPlan = this.#executionGraphPlan;
      const previousVisualGeneration = this.#visualGraphGeneration;

      try {
        const committed = await this.#kernel.commitWithCapability(
          session,
          "system-api.dynarouter.edit",
          async () => {
            const stored = await this.#services.visualGraphCommit(nextGraph, expectedGeneration);
            // Both candidate graph and all candidate Workers are ready before the
            // Kernel generation gate is released to readers or another committer.
            prepared.commit();
            return stored;
          }
        );
        this.#visualGraphPlan = nextPlan;
        this.#executionGraphPlan = nextExecutionPlan;
        this.#visualGraphGeneration = committed.generation;
        this.#notifyVisualGraph({ generation: committed.generation, routerGeneration: this.#current.generation, source: "apply" });
        return {
          ...committed,
          routerGeneration: this.#current.generation,
          executionGraphGeneration: this.#visualGraphGeneration,
          executionGraph: this.#executionGraphPlan,
          visualGraphPlan: this.#visualGraphPlan
        };
      } catch (error) {
        prepared.rollback();
        this.#visualGraphPlan = previousPlan;
        this.#executionGraphPlan = previousExecutionPlan;
        this.#visualGraphGeneration = previousVisualGeneration;
        throw error;
      }
    });
  }

  #resolveGraphHandler(session, handlerId) {
    const record = this.#graphHandlers.get(handlerId);
    if (!record) return null;
    if (!record.builtin && record.appId !== session?.appId &&
        !this.#kernel.hasGrant(session, "system-api.dynarouter.edit")) {
      throw new KernelError("EACCES", "Graph handler belongs to another application");
    }
    return record.handler;
  }

  #dispatchKernelRequests(session, requests, context = {}) {
    const routerMessages = requests.routerRequests || requests.router || [];
    return Promise.resolve().then(async () => {
      const results = [];
      for (const message of Array.isArray(routerMessages) ? routerMessages : [routerMessages]) {
        if (!message || typeof message.routePath !== "string") {
          throw new KernelError("EINVAL", "Router endpoint expects { routePath, frame } messages");
        }
        const path = PATHS.get(message.routePath);
        if (!path) throw new KernelError("ENOENT", "Router endpoint references an unknown route");
        const dispatchOptions = {
          generation: Number.isSafeInteger(context.routerGeneration)
            ? context.routerGeneration : null,
          fromRtos: true,
          fromGraph: true
        };
        const action = context.routeAction;
        if (action) {
          if (action.kind !== "filesystem-transform" ||
              action.routePath !== message.routePath ||
              message.routePath !== "fs.io.transform") {
            throw new KernelError("EACCES", "Invalid internal Kernel route action");
          }
          results.push(await this.#runTransformHandler(session, action.handler, action.payload));
          continue;
        }
        results.push(path.kind === "map"
          ? await this.processMap(session, message.routePath, message.frame, dispatchOptions)
          : await this.process(session, message.routePath, message.frame, dispatchOptions));
      }
      const checks = requests.capabilityChecks || [];
      const capabilityResults = (Array.isArray(checks) ? checks : [checks]).map(check =>
        this.#kernel.hasGrant(session, check.capability, check.scope || {})
      );
      return {
        routerResponses: results,
        filesystemResults: requests.filesystemRequests || [],
        capabilityResults,
        cryptoResults: requests.cryptoRequests || [],
        applicationResults: requests.applicationRequests || [],
        networkResponses: requests.networkRequests || [],
        graphResults: requests.graphRequests || []
      };
    });
  }

  async registerGraphHandler(session, definition, handler) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.edit")) {
      await this.#services.auditDenied(session, "router.graph_handler.register", definition?.id, "capability_missing");
      throw new KernelError("EACCES", "Graph handler registration requires system-api.dynarouter.edit");
    }
    if (!definition || typeof definition.id !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(definition.id) ||
        !handler || typeof handler.process !== "function") {
      throw new KernelError("EINVAL", "Graph handler requires a stable id and process(payload)");
    }
    return this.#kernel.commitWithCapability(session, "system-api.dynarouter.edit", async () => {
      if (this.#graphHandlers.has(definition.id)) {
        throw new KernelError("EEXIST", "Graph handler ID is already registered");
      }
      const record = Object.freeze({
        id: definition.id,
        appId: session.appId,
        inputType: definition.inputType || "Any",
        outputType: definition.outputType || "Any",
        handler,
        stateless: handler.stateless === true
      });
      this.#graphHandlers.set(record.id, record);
      await this.#services.graphHandlerAudit?.(session, "register", {
        id: record.id, inputType: record.inputType, outputType: record.outputType
      });
      return { id: record.id, registered: true };
    });
  }

  async unregisterGraphHandler(session, handlerId) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.edit")) {
      await this.#services.auditDenied(session, "router.graph_handler.unregister", handlerId, "capability_missing");
      throw new KernelError("EACCES", "Graph handler removal requires system-api.dynarouter.edit");
    }
    return this.#kernel.commitWithCapability(session, "system-api.dynarouter.edit", async () => {
      const record = this.#graphHandlers.get(handlerId);
      if (!record || record.appId !== session.appId) {
        throw new KernelError("ENOENT", "Graph handler is not owned by this application");
      }
      this.#graphHandlers.delete(handlerId);
      await this.#services.graphHandlerAudit?.(session, "unregister", { id: handlerId });
      return { id: handlerId, removed: true };
    });
  }

  async executeGraph(session, graph = null, inputs = {}, { scopeId = session?.sessionId } = {}) {
    if (!this.#kernel.hasGrant(session, "system-api.graph.execute")) {
      await this.#services.auditDenied(session, "router.graph.execute", graph?.id || "visual", "capability_missing");
      throw new KernelError("EACCES", "Graph execution capability is not granted");
    }
    let sourceGraph = graph;
    let generation = graph?.generation || 0;
    if (!sourceGraph || sourceGraph === "visual" || sourceGraph.id === "visual") {
      const stored = await this.#services.visualGraphRead();
      if (!stored.graph) throw new KernelError("ENOENT", "VisualGraph is not committed");
      sourceGraph = stored.graph;
      generation = stored.generation;
    }
    const executionPlan = sourceGraph === this.#executionGraphPlan?.graph
      ? this.#executionGraphPlan
      : compileExecutionGraphUnchecked(sourceGraph, { generation });
    const result = await this.#graphEngine.execute(executionPlan, inputs, {
      session,
      scopeId,
      generation,
      executionPlan,
      processAccounting: this.#processAccounting(session),
      apiDispatch: async (api, input) => {
        if (!api || api.service !== "kernel.router" || api.method !== "process" ||
            typeof api.path !== "string" || !PATHS.has(api.path)) {
          throw new KernelError("EACCES", "Graph node requested an unregistered Kernel API");
        }
        if (api.action !== undefined && typeof api.action !== "string") {
          throw new KernelError("EINVAL", "Kernel API action is malformed");
        }
        return this.process(session, api.path, { ...(input || {}), action: api.action });
      }
    });
    await this.#services.graphHandlerAudit?.(session, "execute", {
      graphId: sourceGraph.id || "anonymous",
      generation,
      executedNodes: result.executed.length
    });
    return result;
  }

  // Record datagram losses; delivery and retries remain the source application's responsibility.
  reconnect(pathId, { transport = "connection", dropped = 0 } = {}) {
    if (!PATHS.has(pathId)) throw new KernelError("ENOENT");
    if (!Number.isInteger(dropped) || dropped < 0) throw new KernelError("EINVAL");
    if (transport === "datagram") this.#drops += dropped;
    return this.status();
  }

  // Return the read-only plan pinned to a specific Router generation.
  visualGraphPlan(generation = null) {
    const graph = generation === null ? this.#current : this.#graphForGeneration(generation);
    if (!graph) throw new KernelError("ESTALE", "Router graph generation is no longer available");
    return graph.visualGraphPlan;
  }

  // Report graph generation, attached handlers and datagram drop count.
  status() {
    return {
      generation: this.#current.generation,
      visualGraphGeneration: this.#current.visualGraphPlan?.generation ?? 0,
      executionGraph: this.#current.executionGraphPlan,
      executionGraphMetrics: this.#current.executionGraphPlan?.metrics || null,
      graphHandlers: [...this.#graphHandlers.values()].map(({ id, appId, inputType, outputType, stateless }) => ({
        id, appId, inputType, outputType, stateless
      })),
      routes: [...this.#current.routes.entries()].map(([key, record]) => ({
        key, pathId: record.pathId, handlerId: record.id, role: record.role,
        branch: record.branch, appId: record.appId, stateless: record.stateless, order: record.order ?? null
      })),
      retiredGraphs: this.#retired.size,
      rtos: {
        enabled: Boolean(this.#rtosRuntime),
        ...(this.#rtosRuntime?.status() || { active: 0, retired: 0, threads: [] }),
        lastGenerationFailure: this.#rtosLastFailure
      },
      drops: this.#drops
    };
  }
}

export { KernelRouter as Dynarouter };
