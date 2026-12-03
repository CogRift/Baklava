import { KernelError } from "./contracts.js";
import { graphSchema } from "./graph-model.js";
import { compileVisualGraph } from "./visual-graph-runtime.js";
import { GraphExecutionEngine } from "./graph-runtime.js";

const PATHS = new Map([
  ["audio.out.speaker", Object.freeze({
    id: "audio.out.speaker", kind: "line", mode: "stream", transport: "connection",
    frame: "Float32Array", sampleRate: 48000
  })],
  ["fs.io.transform", Object.freeze({
    id: "fs.io.transform", kind: "map", mode: "transform", transport: "connection",
    frame: "payload+request_token", input: "FileFrame", output: "FileFrame",
    schedulingClass: "background", failurePolicy: "fail-closed", statePolicy: "stateless"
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
  ["system.ui-design", Object.freeze({
    id: "system.ui-design", kind: "line", mode: "system-service",
    transport: "connection", frame: "DesignConfiguration",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
    systemProviders: ["com.system.design"]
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
  ["system.permissions", Object.freeze({
    id: "system.permissions", kind: "line", mode: "system-service",
    transport: "connection", frame: "PermissionUiRequest",
    schedulingClass: "interactive", failurePolicy: "fail-closed", statePolicy: "stateless",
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
  })]
]);

function cloneRoutes(routes) {
  return new Map(routes);
}

function routeKey(pathId, handlerId) {
  return pathId + "::" + handlerId;
}

export class KernelRouter {
  #kernel;
  #services;
  #visualGraphPlan = compileVisualGraph(graphSchema, 0);
  #visualGraphGeneration = 0;
  #current = {
    generation: 1,
    routes: new Map(),
    inFlight: 0,
    visualGraphPlan: compileVisualGraph(graphSchema, 0)
  };
  #retired = new Set();
  #stagedGraphs = new Map();
  #drops = 0;
  #nextHandler = 1;
  #graphHandlers = new Map();
  #graphEngine;
  #rtosRuntime = null;
  #rtosOwnerSession = null;
  #rtosLastFailure = null;

  constructor(kernel, systemServices) {
    this.#kernel = kernel;
    this.#services = systemServices;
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
      resolveHandler: (session, handlerId) => this.#resolveGraphHandler(session, handlerId),
      kernelDispatch: (session, requests, context) => this.#dispatchKernelRequests(session, requests, context)
    });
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
      capability: pathId,
      generation,
      inputType: path.input || path.frame || "Any",
      outputType: path.output || path.frame || "Any",
      executionChannel: "ExecutionSignal",
      schedulingClass: schedule,
      failurePolicy: path.failurePolicy || "fail-closed",
      statePolicy: path.statePolicy || "stateless"
    };
  }

  async startRtosPath(session, pathId, { capability = pathId } = {}) {
    this.#assertRtosAuthority(session);
    if (!this.#rtosRuntime) throw new KernelError("ENOSYS", "Router RTOS runtime is not attached");
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown Router path");
    const scope = pathId === "audio.out.speaker" ? { path: pathId } : {};
    if (!this.#kernel.hasGrant(session, pathId, scope)) {
      await this.#services.auditDenied(session, "router.rtos.start", pathId, "capability_missing");
      throw new KernelError("EACCES", "Router path capability is not granted");
    }
    if (capability !== pathId) throw new KernelError("EINVAL", "RTOS capability must match the Router path");
    return this.#rtosRuntime.startPath(this.#rtosOwnerSession, this.#rtosDescriptor(pathId));
  }

  async dispatchRtosPath(session, pathId, payload, {
    generation = this.#current.generation,
    capabilityScope = null,
    signal = null
  } = {}) {
    if (!this.#rtosRuntime || !this.#rtosOwnerSession) throw new KernelError("ENOSYS", "Router RTOS runtime is not attached");
    if (!PATHS.has(pathId)) throw new KernelError("ENOENT", "Unknown Router path");
    const requiredScope = capabilityScope ||
      (pathId === "audio.out.speaker" ? { path: pathId } : {});
    if (!this.#kernel.hasGrant(session, pathId, requiredScope)) {
      await this.#services.auditDenied(session, "router.rtos.dispatch", pathId, "capability_missing");
      throw new KernelError("EACCES", "Router path capability is not granted");
    }
    await this.#rtosRuntime.startPath(this.#rtosOwnerSession,
      this.#rtosDescriptor(pathId, generation));
    return this.#rtosRuntime.dispatch(session, pathId, payload, { signal });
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

  // List registered builtin paths and their line/map contracts.
  list() {
    return [...PATHS.values()].map(path => ({ ...path }));
  }

  // Attach one line mutator after a capability grant.
  async attach(session, pathId, handler) {
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown route path");
    if (path.kind !== "line") throw new KernelError("EINVAL", "Map paths require attachMapBranch()");
    if (path.systemProviders && !path.systemProviders.includes(session.appId)) {
      throw new KernelError("EACCES", "Only the registered system provider app can attach this route");
    }
    if (!this.#kernel.hasGrant(session, pathId, pathId === "audio.out.speaker" ? { path: pathId } : {})) {
      await this.#services.auditDenied(session, "router.attach", pathId, "capability_missing");
      throw new KernelError("EACCES", "Path capability is not granted");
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
    const routes = cloneRoutes(this.#current.routes);
    routes.set(pathId, handlerRecord);
    await this.#publish(routes);
    return { handlerId: handlerRecord.id, generation: this.#current.generation };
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
    if (this.#current.routes.has(key)) throw new KernelError("EEXIST", "Map handler already attached");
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
    const routes = cloneRoutes(this.#current.routes);
    routes.set(key, record);
    await this.#publish(routes);
    return { handlerId: record.id, generation: this.#current.generation };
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
    return this.#kernel.commitWithCapability(session, path.configureCapability, async () => {
      if (this.#current.routes.has(key)) throw new KernelError("EEXIST", "Pipeline node already attached");
      const record = Object.freeze({
        id: handler.id, appId: session.appId, uid: session.uid, pathId,
        role: "mutator", handler, order, stateless: handler.stateless === true
      });
      const routes = cloneRoutes(this.#current.routes);
      routes.set(key, record);
      await this.#publish(routes);
      return { handlerId: record.id, generation: this.#current.generation };
    });
  }

  async detachPipelineNode(session, pathId, handlerId) {
    const path = PATHS.get(pathId);
    if (!path || path.kind !== "pipeline") throw new KernelError("EINVAL", "Path is not a middleware pipeline");
    const key = routeKey(pathId, handlerId);
    return this.#kernel.commitWithCapability(session, path.configureCapability, async () => {
      const current = this.#current.routes.get(key);
      if (!current || current.appId !== session.appId || current.uid !== session.uid) {
        throw new KernelError("ENOENT", "Pipeline node not owned by session");
      }
      const routes = cloneRoutes(this.#current.routes);
      routes.delete(key);
      await this.#publish(routes);
      return { generation: this.#current.generation, detached: true };
    });
  }

  // Pin one graph generation across request middleware, kernel transport and response middleware.
  async processPipeline(session, pathId, payload, transport, { origin, method, generation = null, signal = null } = {}) {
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
    const records = [...graph.routes.values()]
      .filter(record => record.pathId === pathId)
      .sort((a, b) => a.order - b.order);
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
      graph.inFlight -= 1;
      if (graph.inFlight === 0) {
        this.#retired.delete(graph);
        this.#cleanupGraph(graph);
      }
    }
  }

  // Replace a stateless line handler using an atomic graph generation swap.
  async replaceStateless(session, pathId, nextHandler) {
    const current = this.#current.routes.get(pathId);
    if (!current || current.appId !== session.appId || current.uid !== session.uid) {
      throw new KernelError("ENOENT", "Handler not owned by session");
    }
    if (!current.stateless || nextHandler?.stateless !== true || typeof nextHandler.process !== "function") {
      throw new KernelError("EINVAL", "Both handlers must declare stateless=true");
    }
    if (!this.#kernel.hasGrant(session, pathId)) throw new KernelError("EACCES", "Path capability revoked");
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
  }

  // Atomically replace one branch node without disturbing sibling branches.
  async replaceMapBranch(session, pathId, handlerId, nextHandler) {
    const key = routeKey(pathId, handlerId);
    const current = this.#current.routes.get(key);
    if (!current || current.appId !== session.appId || current.uid !== session.uid) {
      throw new KernelError("ENOENT", "Map handler not owned by session");
    }
    if (!current.stateless || nextHandler?.stateless !== true || current.role !== nextHandler.role) {
      throw new KernelError("EINVAL", "Map branch replacement requires same role and stateless handlers");
    }
    if (!this.#kernel.hasGrant(session, pathId)) throw new KernelError("EACCES", "Path capability revoked");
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
  }

  // Detach one path handler; map handlers are selected by handlerId.
  async detach(session, pathId, handlerId = null) {
    if (PATHS.get(pathId)?.kind === "pipeline") {
      throw new KernelError("EACCES", "System pipeline nodes must be changed through the protected Network API");
    }
    const key = handlerId ? routeKey(pathId, handlerId) : pathId;
    const current = this.#current.routes.get(key);
    if (!current || current.appId !== session.appId || current.uid !== session.uid) {
      throw new KernelError("ENOENT", "Handler not owned by session");
    }
    const routes = cloneRoutes(this.#current.routes);
    routes.delete(key);
    await this.#publish(routes);
    return { generation: this.#current.generation, detached: true };
  }

  async #preparePublish(routes, visualGraphPlan = this.#current.visualGraphPlan) {
    const previous = this.#current;
    const candidate = {
      generation: previous.generation + 1,
      routes,
      inFlight: 0,
      visualGraphPlan
    };
    this.#stagedGraphs.set(candidate.generation, candidate);

    let workerTransaction = null;
    try {
      if (this.#rtosRuntime) {
        const activePaths = [...new Set([...candidate.routes.values()].map(item => item.pathId))];
        workerTransaction = await this.#rtosRuntime.prepareGeneration(candidate.generation, { activePaths });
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
        workerTransaction?.commit();
        this.#current = candidate;
        this.#stagedGraphs.delete(candidate.generation);
        if (previous.inFlight > 0) this.#retired.add(previous);
        else this.#cleanupGraph(previous);
        this.#rtosLastFailure = null;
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

  #cleanupGraph(graph) {
    for (const record of graph.routes.values()) {
      if (![...this.#current.routes.values()].some(active => active.handler === record.handler)) {
        record.handler.terminate?.("Handler replaced; old graph drained");
      }
    }
  }

  // Process one typed line frame against the graph generation pinned at admission.
  async process(session, pathId, frame, { generation = null, fromRtos = false } = {}) {
    const path = PATHS.get(pathId);
    if (!path) throw new KernelError("ENOENT", "Unknown route path");
    if (!this.#kernel.hasGrant(session, pathId, pathId === "audio.out.speaker" ? { path: pathId } : {})) {
      await this.#services.auditDenied(session, "router.process", pathId, "capability_missing");
      throw new KernelError("EACCES", "Route capability is not granted");
    }
    const graph = generation === null ? this.#current : this.#graphForGeneration(generation);
    if (!graph) throw new KernelError("ESTALE", "Router graph generation is no longer available");
    const routeState = graph.visualGraphPlan?.routes?.[pathId];
    if (routeState && !routeState.enabled && pathId !== "ui.design") {
      throw new KernelError("ENOTCONN", "Route is disconnected in the applied VisualGraph");
    }
    const record = graph.routes.get(pathId);
    if (!record) throw new KernelError("ENOTCONN", "No handler attached");
    const providerCall = path.systemProviders?.includes(record.appId) === true;
    if (!providerCall && (record.appId !== session.appId || record.uid !== session.uid)) {
      throw new KernelError("ENOENT", "Handler is outside this session namespace");
    }
    if (pathId === "audio.out.speaker" &&
        (!(frame?.samples instanceof Float32Array) || frame.samples.length > 4096)) {
      throw new KernelError("EINVAL", "Audio frame must be a bounded Float32Array");
    }
    if (!fromRtos && this.#rtosRuntime) {
      return this.dispatchRtosPath(session, pathId, frame, { generation: graph.generation });
    }
    graph.inFlight += 1;
    try {
      const result = await record.handler.process(frame, {
        generation: graph.generation,
        handlerId: record.id,
        session,
        visualGraphGeneration: graph.visualGraphPlan?.generation ?? 0,
        visualGraphPlan: graph.visualGraphPlan
      });
      // Permission prompt queue reads are background polling, not a permission
      // use or a security state change. Request/grant/deny events are audited by
      // Kernel itself; journaling every poll would flood IndexedDB and delay decisions.
      if (!(pathId === "system.permissions" && frame?.action === "pending")) {
        await this.#services.auditPermissionUse?.(session, pathId, "router.process");
      }
      return result;
    } finally {
      graph.inFlight -= 1;
      if (graph.inFlight === 0) {
        this.#retired.delete(graph);
        this.#cleanupGraph(graph);
      }
    }
  }

  // Split a map input and run its mutator branches concurrently; observers receive immutable copies.
  async processMap(session, pathId, frame, { generation = null, fromRtos = false } = {}) {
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
      graph.inFlight -= 1;
      if (graph.inFlight === 0) {
        this.#retired.delete(graph);
        this.#cleanupGraph(graph);
      }
    }
  }

  // Run a capability-protected transform using a Kernel-issued one-shot request token.
  async transform(session, handler, payload) {
    const activeTransformRoute = this.#current.visualGraphPlan?.routes?.["fs.io.transform"];
    if (activeTransformRoute && !activeTransformRoute.enabled) {
      throw new KernelError("ENOTCONN", "fs.io.transform is disconnected in the applied VisualGraph");
    }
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

  // Read the single source VisualGraph through the trusted system capability.
  async visualGraphRead(session) {
    if (!this.#kernel.hasGrant(session, "system-api.dynarouter.read")) {
      await this.#services.auditDenied(session, "router.visualGraph.read", "visual", "capability_missing");
      throw new KernelError("EACCES", "VisualGraph read capability is not granted");
    }
    const stored = await this.#services.visualGraphRead();
    if (stored.graph && stored.generation >= this.#visualGraphGeneration) {
      const plan = compileVisualGraph(stored.graph, stored.generation);
      if (stored.generation !== this.#visualGraphGeneration ||
          plan.nodeCount !== this.#visualGraphPlan.nodeCount ||
          plan.edgeCount !== this.#visualGraphPlan.edgeCount) {
        const previousPlan = this.#visualGraphPlan;
        const previousGeneration = this.#visualGraphGeneration;
        try {
          await this.#publish(cloneRoutes(this.#current.routes), plan);
          this.#visualGraphPlan = plan;
          this.#visualGraphGeneration = stored.generation;
        } catch (error) {
          this.#visualGraphPlan = previousPlan;
          this.#visualGraphGeneration = previousGeneration;
          throw error;
        }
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
    const nextPlan = compileVisualGraph(nextGraph, nextVisualGeneration);
    const prepared = await this.#preparePublish(cloneRoutes(this.#current.routes), nextPlan);
    const previousPlan = this.#visualGraphPlan;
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
      this.#visualGraphGeneration = committed.generation;
      return {
        ...committed,
        routerGeneration: this.#current.generation,
        executionGraphGeneration: this.#visualGraphGeneration,
        executionGraph: this.#visualGraphPlan
      };
    } catch (error) {
      prepared.rollback();
      this.#visualGraphPlan = previousPlan;
      this.#visualGraphGeneration = previousVisualGeneration;
      throw error;
    }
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
          throw new KernelError("EINVAL", "Kernel Router node expects { routePath, frame } messages");
        }
        results.push(await this.process(session, message.routePath, message.frame, {
          graphGeneration: context.generation
        }));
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
    const result = await this.#graphEngine.execute(sourceGraph, inputs, {
      session,
      scopeId,
      generation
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
      executionGraph: this.#current.visualGraphPlan,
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
