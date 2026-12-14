import { encodeRtosEnvelope, DEFAULT_MAX_RTOS_PAYLOAD_BYTES } from "./rtos-wire-format.js?v=0.9.11";
import { KernelError } from "./contracts.js";
import { compileRouterThread } from "./wasm-router-compiler.js?v=0.2.0";

const routePattern = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const clone = value => value === undefined ? undefined : structuredClone(value);
const toError = error => ({
  code: typeof error?.code === "string" ? error.code : "EIO",
  message: String(error?.message || error || "Router thread failed").slice(0, 2000)
});

function workerErrorFromEvent(event, routePath) {
  const sourceError = event instanceof Error ? event : event?.error;
  const message = String(sourceError?.message || event?.message || "Worker error").slice(0, 2000);
  const filename = typeof event?.filename === "string" ? event.filename : "";
  const line = Number(event?.lineno ?? event?.lineNumber ?? 0);
  const column = Number(event?.colno ?? event?.columnNumber ?? 0);
  const position = filename
    ? `${filename}${line > 0 ? `:${line}` : ""}${column > 0 ? `:${column}` : ""}`
    : line > 0 ? `line ${line}${column > 0 ? `:${column}` : ""}` : "";
  const error = new Error(
    `Router Worker "${routePath}" failed: ${message}${position ? ` (${position})` : ""}`,
    sourceError ? { cause: sourceError } : undefined
  );
  error.name = sourceError?.name || "WorkerError";
  error.code = typeof sourceError?.code === "string" ? sourceError.code : "EWORKER";
  if (typeof sourceError?.stack === "string") error.stack = sourceError.stack;
  return error;
}

function attachWorkerListeners(worker, onMessage, onError, onExit, routePath) {
  if (typeof worker.addEventListener === "function") {
    worker.addEventListener("message", event => onMessage(event.data));
    worker.addEventListener("error", event => onError(workerErrorFromEvent(event, routePath)));
    return;
  }
  if (typeof worker.on === "function") {
    worker.on("message", onMessage);
    worker.on("error", error => onError(workerErrorFromEvent(error, routePath)));
    worker.on("exit", code => onExit?.(code));
    return;
  }
  worker.onmessage = event => onMessage(event.data);
  worker.onerror = event => onError(workerErrorFromEvent(event, routePath));
}

async function settleMapWithLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = { status: "fulfilled", value: await mapper(items[index], index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Supervises one WASM Worker per active Router path.
 *
 * The Worker has one capability-bound kernel.ipc import and one bounded WASM
 * memory page. Actual Kernel operations remain in the supervisor dispatcher,
 * where the original session is checked again by KernelRouter.
 */
export class RtosRouterRuntime {
  #threadgen;
  #dispatcher;
  #workerFactory;
  #WorkerCtor;
  #threads = new Map();
  #starting = new Map();
  #staged = new Set();
  #retired = new Set();
  #terminatingWorkers = new Set();
  #nextThread = 1;
  #nextCall = 1;
  #watchdogMs;
  #callTimeoutMs;
  #maxConcurrentBoots;
  #maxPayloadBytes;
  #deferredResponseBytes = 0;
  #maxDeferredResponseBytes = 64 * 1024 * 1024;
  #maxDeferredResponseBytesPerCall = 16 * 1024 * 1024;
  #deferredRequestBytes = 0;
  #maxDeferredRequestBytes = 64 * 1024 * 1024;
  #maxDeferredRequestBytesPerCall = 8 * 1024 * 1024;
  #setTimeout;
  #clearTimeout;
  #onFailure;
  #onThreadStart;
  #onThreadStop;

  constructor({
    threadgen,
    dispatcher,
    WorkerCtor = globalThis.Worker,
    workerFactory = null,
    watchdogMs = 3000,
    callTimeoutMs = 5000,
    maxConcurrentBoots = 2,
    maxPayloadBytes = DEFAULT_MAX_RTOS_PAYLOAD_BYTES,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout,
    onFailure = () => {},
    onThreadStart = () => {},
    onThreadStop = () => {}
  } = {}) {
    if (!threadgen || typeof threadgen.loadOrRebuild !== "function") {
      throw new TypeError("RtosRouterRuntime requires the HMAC-backed ThreadgenCache");
    }
    if (typeof dispatcher !== "function") throw new TypeError("Router IPC dispatcher is required");
    if (typeof workerFactory !== "function" && typeof WorkerCtor !== "function") {
      throw new KernelError("ENOSYS", "Web Worker is not available in this runtime");
    }
    if (!Number.isInteger(watchdogMs) || watchdogMs < 10 || watchdogMs > 60000) {
      throw new RangeError("Invalid Router thread boot watchdog");
    }
    if (!Number.isInteger(callTimeoutMs) || callTimeoutMs < 10 || callTimeoutMs > 120000) {
      throw new RangeError("Invalid Router thread call watchdog");
    }
    if (!Number.isInteger(maxConcurrentBoots) || maxConcurrentBoots < 1 || maxConcurrentBoots > 16) {
      throw new RangeError("Router Worker boot concurrency must be within 1..16");
    }
    if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < 1 ||
        maxPayloadBytes > 4 * 64 * 1024 - 1024) {
      throw new RangeError("Router thread payload budget must fit within four bounded WASM pages");
    }
    this.#threadgen = threadgen;
    this.#dispatcher = dispatcher;
    this.#workerFactory = workerFactory;
    this.#WorkerCtor = WorkerCtor;
    this.#watchdogMs = watchdogMs;
    this.#callTimeoutMs = callTimeoutMs;
    this.#maxConcurrentBoots = maxConcurrentBoots;
    this.#maxPayloadBytes = maxPayloadBytes;
    this.#setTimeout = setTimeoutFn === globalThis.setTimeout
      ? setTimeoutFn.bind(globalThis)
      : setTimeoutFn;
    this.#clearTimeout = clearTimeoutFn === globalThis.clearTimeout
      ? clearTimeoutFn.bind(globalThis)
      : clearTimeoutFn;
    this.#onFailure = onFailure;
    this.#onThreadStart = onThreadStart;
    this.#onThreadStop = onThreadStop;
  }

  startPath(session, options = {}) {
    return this.#scheduleStart(session, options, true).then(thread => this.#snapshot(thread));
  }

  #scheduleStart(session, options, activate) {
    const routePath = options.routePath;
    const generation = Number(options.generation);
    const key = String(routePath) + "@" + generation + (activate ? ":active" : ":staged");
    const pending = this.#starting.get(key);
    if (pending) return pending;
    const promise = this.#startPath(session, options, activate).finally(() => {
      if (this.#starting.get(key) === promise) this.#starting.delete(key);
    });
    this.#starting.set(key, promise);
    return promise;
  }

  async #startPath(session, {
    routePath,
    capability = routePath,
    generation,
    compilerVersion = "baklava-router-wasm-0.1.0",
    inputType = "Any",
    outputType = "Any",
    executionChannel = "ExecutionSignal",
    schedulingClass = "normal",
    failurePolicy = "fail-closed",
    statePolicy = "stateless"
  } = {}, activate = true) {
    if (!session || typeof session.appId !== "string" || typeof session.uid !== "string") {
      throw new KernelError("EINVAL", "Router thread requires a bound Kernel session");
    }
    if (typeof routePath !== "string" || !routePattern.test(routePath) ||
        typeof capability !== "string" || !routePattern.test(capability)) {
      throw new KernelError("EINVAL", "Invalid Router path or capability");
    }
    if (!Number.isSafeInteger(generation) || generation < 1) {
      throw new KernelError("EINVAL", "Router generation must be a positive integer");
    }

    const current = this.#threads.get(routePath);
    if (current && current.generation > generation) {
      throw new KernelError("ESTALE", "Cannot publish an older Router generation");
    }
    if (current && current.generation === generation && current.state === "ready") {
      if (current.session !== session || current.capability !== capability) {
        throw new KernelError("EEXIST", "Router path is already owned by another session");
      }
      return current;
    }

    const descriptor = Object.freeze({
      routePath, capability, generation,
      memoryPages: Math.ceil((this.#maxPayloadBytes + 1024) / (64 * 1024)),
      maxPayloadBytes: this.#maxPayloadBytes, compilerVersion,
      inputType, outputType, executionChannel, schedulingClass, failurePolicy, statePolicy
    });
    const cached = await this.#threadgen.loadOrRebuild({
      appId: session.appId,
      slot: "router-" + routePath,
      manifest: descriptor,
      sources: { abi: 1, route: descriptor },
      compile: async () => ({
        wasm: [...compileRouterThread(descriptor)],
        descriptor
      })
    });
    if (!cached.artifact?.wasm || !Array.isArray(cached.artifact.wasm)) {
      throw new KernelError("E_INTEGRITY", "Threadgen returned an invalid WASM artifact");
    }

    let worker;
    try {
      worker = this.#workerFactory
        ? this.#workerFactory(descriptor)
        : new this.#WorkerCtor(new URL("./rtos-thread-worker.js?v=0.9.2", import.meta.url), {
          type: "module",
          name: "baklava-rtos-" + routePath
        });
    } catch (error) {
      try { this.#onFailure(toError(error), this.#snapshot({
        id: "rtos-pending-" + routePath,
        routePath, capability, generation, state: "failed", inFlight: 0,
        retired: false, descriptor
      })); } catch {}
      throw error;
    }
    if (!worker || typeof worker.postMessage !== "function") {
      throw new KernelError("ENOSYS", "Router Worker factory did not return a Worker");
    }

    const thread = {
      id: "rtos-" + this.#nextThread++,
      routePath,
      capability,
      generation,
      session,
      descriptor,
      worker,
      cache: cached.cache,
      state: "booting",
      inFlight: 0,
      pending: new Map(),
      ipc: new Map(),
      retired: false,
      bootTimer: null,
      generationTransition: null,
      lastError: null,
      startNotified: false,
      stopNotified: false
    };
    try {
      attachWorkerListeners(
        worker,
        message => this.#onWorkerMessage(thread, message),
        error => this.#failThread(thread, error),
        code => {
          if (thread.state === "ready" && !thread.retired) {
            this.#failThread(thread, new KernelError("EIO", "Router Worker exited unexpectedly: " + code));
          }
        },
        thread.routePath
      );
      await new Promise((resolve, reject) => {
        thread.resolveBoot = resolve;
        thread.rejectBoot = reject;
        thread.bootTimer = this.#setTimeout(() => {
          this.#failThread(thread, new KernelError("ETIMEDOUT", "Router WASM thread boot watchdog expired"));
        }, this.#watchdogMs);
        const wasm = Uint8Array.from(cached.artifact.wasm);
        if (globalThis.__BAKLAVA_RTOS_DEBUG) {
          console.debug("[Baklava RTOS] boot post", routePath, generation, wasm.byteLength);
        }
        worker.postMessage({
          type: "BOOT",
          wasm,
          routePath,
          capability,
          generation
        }, [wasm.buffer]);
      });
    } catch (error) {
      const failureAlreadyReported = thread.state === "failed";
      this.#terminateThread(thread, error);
      if (!failureAlreadyReported) {
        try { this.#onFailure(toError(error), this.#snapshot(thread)); } catch {}
      }
      throw error;
    } finally {
      if (thread.bootTimer) this.#clearTimeout(thread.bootTimer);
      thread.bootTimer = null;
    }

    if (activate) this.#activateThread(thread);
    else this.#staged.add(thread);
    return thread;
  }

  #activateThread(thread) {
    if (thread.state !== "ready") throw new KernelError("EWORKER", "Cannot activate a non-ready Router thread");
    const previous = this.#threads.get(thread.routePath);
    // Worker boots are asynchronous. An older generation may finish after a
    // newer one and must never overwrite it merely because READY arrived later.
    if (previous && previous.generation > thread.generation) {
      this.#terminateThread(thread, new KernelError("ESTALE", "A newer Router generation is already active"));
      throw new KernelError("ESTALE", "A newer Router generation is already active");
    }
    this.#staged.delete(thread);
    this.#threads.set(thread.routePath, thread);
    if (previous && previous !== thread) {
      this.#releaseGenerationTransition(previous, previous.generationTransition, false);
      previous.retired = true;
      this.#retired.add(previous);
      this.#drainRetired(previous);
    }
  }

  #retireActiveThread(thread) {
    if (this.#threads.get(thread.routePath) !== thread) return false;
    this.#releaseGenerationTransition(thread, thread.generationTransition, false);
    this.#threads.delete(thread.routePath);
    thread.retired = true;
    thread.state = "draining";
    this.#retired.add(thread);
    this.#drainRetired(thread);
    return true;
  }

  async #prepareThreadGeneration(thread, generation) {
    const descriptor = Object.freeze({ ...thread.descriptor, generation });
    let resolveGate;
    const transition = {
      generation, descriptor, cache: null, timer: null,
      resolveStage: null, rejectStage: null,
      promise: new Promise(resolve => { resolveGate = resolve; }),
      resolveGate
    };
    thread.generationTransition = transition;
    try {
      const cached = await this.#threadgen.loadOrRebuild({
        appId: thread.session.appId,
        slot: "router-" + thread.routePath,
        manifest: descriptor,
        sources: { abi: 1, route: descriptor },
        compile: async () => ({ wasm: [...compileRouterThread(descriptor)], descriptor })
      });
      if (!cached.artifact?.wasm || !Array.isArray(cached.artifact.wasm)) {
        throw new KernelError("E_INTEGRITY", "Threadgen returned an invalid staged WASM artifact");
      }
      transition.cache = cached.cache;
      const wasm = Uint8Array.from(cached.artifact.wasm);
      await new Promise((resolve, reject) => {
        transition.resolveStage = resolve;
        transition.rejectStage = reject;
        transition.timer = this.#setTimeout(() => {
          reject(new KernelError("ETIMEDOUT", "Router Worker generation staging watchdog expired"));
        }, this.#watchdogMs);
        try {
          thread.worker.postMessage({
            type: "PREPARE_GENERATION", wasm,
            routePath: descriptor.routePath,
            capability: descriptor.capability,
            generation: descriptor.generation
          }, [wasm.buffer]);
        } catch (error) {
          reject(error);
        }
      });
      return { kind: "reuse", thread, descriptor, cache: cached.cache, transition };
    } catch (error) {
      this.#releaseGenerationTransition(thread, transition, false);
      throw error;
    } finally {
      if (transition.timer) this.#clearTimeout(transition.timer);
      transition.timer = null;
    }
  }

  #releaseGenerationTransition(thread, transition, commit, error = null) {
    if (!transition || thread.generationTransition !== transition) return false;
    if (transition.timer) this.#clearTimeout(transition.timer);
    transition.timer = null;
    transition.resolveStage = null;
    const rejectStage = transition.rejectStage;
    transition.rejectStage = null;
    if (!commit && rejectStage) {
      rejectStage(error || new KernelError("ECANCELED", "Router generation staging was cancelled"));
    }
    if (commit && thread.state === "ready") {
      const previousSnapshot = this.#snapshot(thread);
      const nextSnapshot = this.#snapshot({
        ...thread,
        generation: transition.generation,
        descriptor: transition.descriptor,
        cache: transition.cache
      });
      let nextGenerationPinned = false;
      try {
        // Transfer the route's graph-retention lease without a gap: pin the
        // new graph first, then release the old graph after the Worker has
        // accepted the ordered COMMIT message. In-flight calls keep their own
        // captured generation and release their graph pins independently.
        this.#onThreadStart(nextSnapshot, thread.session);
        nextGenerationPinned = true;
        thread.worker.postMessage({
          type: "COMMIT_GENERATION",
          generation: transition.generation
        });
        thread.generation = transition.generation;
        thread.descriptor = transition.descriptor;
        thread.cache = transition.cache;
        try {
          this.#onThreadStop(previousSnapshot, thread.session);
        } catch (error) {
          try { this.#onFailure(toError(error), previousSnapshot); } catch {}
        }
      } catch (error) {
        if (nextGenerationPinned) {
          try { this.#onThreadStop(nextSnapshot, thread.session); } catch {}
        }
        thread.generationTransition = null;
        transition.resolveGate?.(false);
        this.#failThread(thread, error);
        return false;
      }
    } else if (!commit && thread.state === "ready") {
      try {
        thread.worker.postMessage({
          type: "ROLLBACK_GENERATION",
          generation: transition.generation
        });
      } catch (error) {
        this.#failThread(thread, error);
      }
    }
    thread.generationTransition = null;
    transition.resolveGate?.(true);
    return true;
  }

  async prepareGeneration(generation, { activePaths = null, isolateFailures = false } = {}) {
    if (!Number.isSafeInteger(generation) || generation < 1) {
      throw new KernelError("EINVAL", "Router generation must be a positive integer");
    }
    const active = [...this.#threads.values()];
    const allowedPaths = activePaths === null ? null : new Set(activePaths);
    const retained = allowedPaths === null ? active : active.filter(thread => allowedPaths.has(thread.routePath));
    const removed = allowedPaths === null ? [] : active.filter(thread => !allowedPaths.has(thread.routePath));

    // Reuse active route Workers across graph publications by staging only
    // the generation-bound WASM module. Existing in-flight IPC stays pinned
    // to its captured generation; new dispatches wait behind the stage gate.
    // Replace a Worker only when it is not ready or already has a transition.
    const stagedResults = await settleMapWithLimit(retained, this.#maxConcurrentBoots, async previous => {
      if (previous.state === "ready" && !previous.generationTransition) {
        return this.#prepareThreadGeneration(previous, generation);
      }
      const replacement = await this.#scheduleStart(previous.session, {
        ...previous.descriptor,
        generation
      }, false);
      return { kind: "replacement", previous, thread: replacement };
    });
    const prepared = stagedResults
      .filter(result => result.status === "fulfilled")
      .map(result => result.value);
    const staged = prepared.filter(item => item.kind === "replacement").map(item => item.thread);
    const reused = prepared.filter(item => item.kind === "reuse");
    const failed = stagedResults.flatMap((result, index) => result.status === "rejected"
      ? [{ routePath: retained[index].routePath, error: toError(result.reason) }]
      : []);
    if (failed.length && !isolateFailures) {
      for (const thread of staged) {
        this.#terminateThread(thread, new KernelError("ECANCELED", "Router generation staging rolled back"));
      }
      for (const item of reused) {
        this.#releaseGenerationTransition(item.thread, item.transition, false);
      }
      throw stagedResults.find(result => result.status === "rejected").reason;
    }
    const failedPaths = new Set(failed.map(item => item.routePath));
    const removedAtCommit = [
      ...removed,
      ...retained.filter(thread => failedPaths.has(thread.routePath))
    ];
    let settled = false;
    return Object.freeze({
      generation,
      count: prepared.length,
      removed: removedAtCommit.length,
      failed: Object.freeze(failed),
      commit: () => {
        if (settled) throw new KernelError("EALREADY", "Router generation transaction is already settled");
        const changedReuse = reused.find(item =>
          this.#threads.get(item.thread.routePath) !== item.thread ||
          item.thread.generationTransition !== item.transition
        );
        if (changedReuse) {
          throw new KernelError("ESTALE", "A reused Router Worker changed during generation staging");
        }
        const lateFailures = prepared.flatMap(item => {
          const thread = item.thread;
          const ready = thread.state === "ready" &&
            (item.kind !== "reuse" || thread.generationTransition === item.transition);
          return ready ? [] : [{
            routePath: thread.routePath,
            error: thread.lastError || {
              code: "EWORKER",
              message: "Router Worker stopped before generation commit"
            }
          }];
        });
        if (lateFailures.length && !isolateFailures) {
          throw new KernelError("EWORKER", "A staged Router Worker stopped before generation commit");
        }
        const activePrepared = prepared.filter(item => !lateFailures.some(failure =>
          failure.routePath === item.thread.routePath
        ));
        const activeStaged = activePrepared
          .filter(item => item.kind === "replacement")
          .map(item => item.thread);
        const activeReused = activePrepared.filter(item => item.kind === "reuse");

        // Validate every route before mutating any active mapping or generation.
        const staleConflict = activeStaged.find(thread => {
          const activeThread = this.#threads.get(thread.routePath);
          return activeThread && activeThread.generation > thread.generation;
        });
        if (staleConflict) {
          throw new KernelError("ESTALE", "A newer Router generation is already active for " + staleConflict.routePath);
        }
        const lateFailedPaths = new Set(lateFailures.map(item => item.routePath));
        const routesToRetire = [
          ...removedAtCommit,
          ...retained.filter(thread => lateFailedPaths.has(thread.routePath))
        ];
        for (const item of activeReused) {
          this.#releaseGenerationTransition(item.thread, item.transition, true);
        }
        for (const thread of activeStaged) this.#activateThread(thread);
        for (const thread of routesToRetire) this.#retireActiveThread(thread);
        settled = true;
        const commitFailures = [
          ...failed,
          ...lateFailures.map(item => ({ routePath: item.routePath, error: item.error }))
        ];
        return Object.freeze({
          generation,
          active: activePrepared.length,
          removed: routesToRetire.length,
          failed: Object.freeze(commitFailures)
        });
      },
      rollback: () => {
        if (settled) return false;
        settled = true;
        for (const thread of staged) {
          this.#terminateThread(thread, new KernelError("ECANCELED", "Router generation staging rolled back"));
        }
        for (const item of reused) {
          this.#releaseGenerationTransition(item.thread, item.transition, false);
        }
        return true;
      }
    });
  }

  async dispatch(session, routePath, payload, { signal = null, timeoutMs = null } = {}) {
    const thread = this.#threads.get(routePath);
    if (!thread || thread.state !== "ready") {
      throw new KernelError("ENOTCONN", "Router path has no active WASM RTOS thread");
    }
    const transition = thread.generationTransition;
    if (transition) {
      await transition.promise;
      if (this.#threads.get(routePath) !== thread || thread.state !== "ready") {
        throw new KernelError("ESTALE", "Router route changed while its generation was being published");
      }
    }
    if (!session || typeof session.appId !== "string" || typeof session.uid !== "string") {
      throw new KernelError("EINVAL", "Router call requires a bound Kernel session");
    }
    if (thread.retired) throw new KernelError("ESTALE", "Router thread generation is retired");
    const callTimeoutMs = timeoutMs ?? this.#callTimeoutMs;
    if (!Number.isInteger(callTimeoutMs) || callTimeoutMs < 10 || callTimeoutMs > 120000) {
      throw new KernelError("EINVAL", "Router call timeout must be within 10..120000 ms");
    }

    if (signal?.aborted) {
      const reason = signal.reason instanceof Error ? signal.reason : new Error("Router call was cancelled");
      reason.name = "AbortError";
      if (typeof reason.code !== "string") reason.code = "ECANCELED";
      throw reason;
    }

    const callId = this.#nextCall++;
    const requestEnvelope = {
      callId, routePath, generation: thread.generation,
      capability: thread.capability, payload
    };
    let workerPayload = payload;
    let deferredRequest = null;
    try {
      encodeRtosEnvelope(requestEnvelope, this.#maxPayloadBytes);
    } catch (error) {
      if (!(error instanceof RangeError) || routePath !== "ui.design") {
        throw new KernelError(error instanceof RangeError ? "E2BIG" : "EINVAL",
          `Router request "${routePath}": ${error?.message || "payload cannot cross the RTOS IPC boundary"}`);
      }
      let retainedPayload;
      let retainedBytes;
      try {
        retainedPayload = clone(payload);
        const encodedPayload = encodeRtosEnvelope(retainedPayload, this.#maxDeferredRequestBytesPerCall);
        retainedBytes = new TextEncoder().encode(encodedPayload).byteLength;
      } catch (largeError) {
        throw new KernelError(largeError instanceof RangeError ? "E2BIG" : "EINVAL",
          "Router request ui.design exceeds the bounded supervisor request capacity: " +
          (largeError?.message || "invalid payload"));
      }
      if (this.#deferredRequestBytes + retainedBytes > this.#maxDeferredRequestBytes) {
        throw new KernelError("ENOBUFS", "Kernel deferred Router request memory budget is exhausted");
      }
      const reference = thread.id + ":" + thread.generation + ":" + callId + ":request";
      deferredRequest = {
        payload: retainedPayload,
        bytes: retainedBytes,
        reference
      };
      this.#deferredRequestBytes += retainedBytes;
      workerPayload = { __baklavaSupervisorRequestRef: reference };
      try {
        encodeRtosEnvelope({ ...requestEnvelope, payload: workerPayload }, this.#maxPayloadBytes);
      } catch (referenceError) {
        this.#deferredRequestBytes = Math.max(0, this.#deferredRequestBytes - retainedBytes);
        throw new KernelError("E2BIG", "Router request reference exceeds the configured IPC budget");
      }
    }

    thread.inFlight += 1;
    return await new Promise((resolve, reject) => {
      const pending = {
        resolve, reject, timer: null, session, signal, onAbort: null,
        generation: requestEnvelope.generation,
        hasDeferredRequest: Boolean(deferredRequest),
        deferredRequestPayload: deferredRequest?.payload || null,
        deferredRequestBytes: deferredRequest?.bytes || 0,
        deferredRequestRef: deferredRequest?.reference || null,
        deferredRequestDispatching: false,
        deferredRequestReleasePending: false,
        hasDeferredResponse: false, deferredResponseValue: null,
        deferredResponseBytes: 0, deferredResponseRef: null
      };
      const settleAbort = () => {
        if (thread.pending.get(callId) !== pending) return;
        const reason = signal?.reason instanceof Error ? signal.reason :
          new KernelError("ECANCELED", "Router RTOS call was cancelled");
        reason.name = "AbortError";
        if (typeof reason.code !== "string") reason.code = "ECANCELED";
        thread.pending.delete(callId);
        this.#releaseDeferredResponse(pending);
        this.#releaseDeferredRequest(pending);
        this.#clearTimeout(pending.timer);
        signal?.removeEventListener("abort", pending.onAbort);
        thread.ipc.get(callId)?.abort(reason);
        try {
          thread.worker.postMessage({ type: "CANCEL", callId, error: toError(reason) });
        } catch {}
        thread.inFlight = Math.max(0, thread.inFlight - 1);
        reject(reason);
        this.#drainRetired(thread);
      };
      pending.onAbort = settleAbort;
      pending.timer = this.#setTimeout(() => {
        const error = new KernelError("ETIMEDOUT", `Router RTOS thread "${routePath}" call watchdog expired after ${callTimeoutMs} ms`);
        this.#failThread(thread, error);
      }, callTimeoutMs);
      thread.pending.set(callId, pending);
      signal?.addEventListener("abort", pending.onAbort, { once: true });
      if (signal?.aborted) {
        settleAbort();
        return;
      }
      try {
        thread.worker.postMessage({ type: "DISPATCH", callId, payload: clone(workerPayload) });
      } catch (error) {
        this.#clearTimeout(pending.timer);
        signal?.removeEventListener("abort", pending.onAbort);
        thread.pending.delete(callId);
        this.#releaseDeferredRequest(pending);
        thread.inFlight = Math.max(0, thread.inFlight - 1);
        reject(error);
        this.#drainRetired(thread);
      }
    });
  }

  async advanceGeneration(generation) {
    const transaction = await this.prepareGeneration(generation);
    try {
      transaction.commit();
      return Object.freeze({ generation, replaced: transaction.count, failed: [] });
    } catch (error) {
      transaction.rollback();
      throw error;
    }
  }

  abortPath(session, routePath, error = new KernelError("ENOTCONN", "Router route is disconnected")) {
    const thread = this.#threads.get(routePath);
    if (!thread) return false;
    if (thread.session !== session) {
      throw new KernelError("EACCES", "Router thread belongs to another session");
    }
    const failure = error instanceof Error ? error :
      new KernelError("ENOTCONN", String(error || "Router route is disconnected"));
    if (typeof failure.code !== "string") failure.code = "ENOTCONN";
    this.#failThread(thread, failure);
    return true;
  }

  stopPath(session, routePath) {
    const thread = this.#threads.get(routePath);
    if (!thread) return false;
    if (thread.session !== session) throw new KernelError("EACCES", "Router thread belongs to another session");
    this.#threads.delete(routePath);
    thread.retired = true;
    this.#retired.add(thread);
    this.#drainRetired(thread, true);
    return true;
  }

  status(session = null) {
    const threads = [...this.#threads.values()]
      .filter(thread => !session || thread.session === session)
      .map(thread => this.#snapshot(thread));
    return Object.freeze({
      active: threads.length,
      staged: this.#staged.size,
      retired: this.#retired.size,
      deferredRequestBytes: this.#deferredRequestBytes,
      deferredResponseBytes: this.#deferredResponseBytes,
      threads
    });
  }

  dispose() {
    const threads = new Set([...this.#threads.values(), ...this.#staged, ...this.#retired]);
    for (const thread of threads) {
      this.#terminateThread(thread, new KernelError("ESTALE", "Router RTOS runtime disposed"));
    }
    this.#threads.clear();
    this.#staged.clear();
    this.#retired.clear();
    // Node Workers release their OS thread asynchronously. Return the drain
    // promise so test and shutdown callers can avoid accumulating live threads.
    return Promise.allSettled([...this.#terminatingWorkers]);
  }

  #snapshot(thread) {
    return Object.freeze({
      id: thread.id,
      routePath: thread.routePath,
      capability: thread.capability,
      generation: thread.generation,
      inputType: thread.descriptor.inputType,
      outputType: thread.descriptor.outputType,
      executionChannel: thread.descriptor.executionChannel,
      schedulingClass: thread.descriptor.schedulingClass,
      failurePolicy: thread.descriptor.failurePolicy,
      statePolicy: thread.descriptor.statePolicy,
      state: thread.state,
      inFlight: thread.inFlight,
      retired: thread.retired,
      transitioning: Boolean(thread.generationTransition),
      cache: thread.cache,
      lastError: thread.lastError
    });
  }

  #releaseDeferredResponse(pending) {
    if (!pending?.hasDeferredResponse) return;
    this.#deferredResponseBytes = Math.max(
      0, this.#deferredResponseBytes - pending.deferredResponseBytes
    );
    pending.hasDeferredResponse = false;
    pending.deferredResponseValue = null;
    pending.deferredResponseBytes = 0;
    pending.deferredResponseRef = null;
  }

  #releaseDeferredRequest(pending) {
    if (!pending?.hasDeferredRequest) return;
    // Once the supervisor has resolved the reference, the dispatcher owns this
    // private copy until its async work settles. Keep it charged against the
    // aggregate budget even if the caller aborts during that work.
    if (pending.deferredRequestDispatching) {
      pending.deferredRequestReleasePending = true;
      return;
    }
    this.#deferredRequestBytes = Math.max(
      0, this.#deferredRequestBytes - pending.deferredRequestBytes
    );
    pending.hasDeferredRequest = false;
    pending.deferredRequestPayload = null;
    pending.deferredRequestBytes = 0;
    pending.deferredRequestRef = null;
  }

  #onWorkerMessage(thread, message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "READY") {
      if (globalThis.__BAKLAVA_RTOS_DEBUG) {
        console.debug("[Baklava RTOS] ready", thread.routePath, thread.generation);
      }
      if (message.routePath !== thread.routePath || message.generation !== thread.generation || message.abi !== 1) {
        this.#failThread(thread, new KernelError("EABI", "Router Worker READY metadata mismatch"));
        return;
      }
      if (thread.bootTimer) this.#clearTimeout(thread.bootTimer);
      thread.bootTimer = null;
      try {
        this.#onThreadStart(this.#snapshot(thread), thread.session);
        thread.startNotified = true;
      } catch (error) {
        this.#failThread(thread, error);
        return;
      }
      thread.state = "ready";
      thread.resolveBoot?.(this.#snapshot(thread));
      thread.resolveBoot = null;
      thread.rejectBoot = null;
      return;
    }
    if (message.type === "BOOT_FAILED") {
      if (globalThis.__BAKLAVA_RTOS_DEBUG) {
        console.error("[Baklava RTOS] boot failed", thread.routePath, thread.generation, message.error);
      }
      this.#failThread(thread, new KernelError(
        message.error?.code || "EWORKER",
        message.error?.message || "Router WASM thread failed to boot"
      ));
      return;
    }
    if (message.type === "GENERATION_READY") {
      const transition = thread.generationTransition;
      if (!transition) return;
      if (message.routePath !== thread.routePath ||
          message.generation !== transition.generation || message.abi !== 1) {
        transition.rejectStage?.(new KernelError("EABI", "Staged Router Worker metadata mismatch"));
        return;
      }
      if (transition.timer) this.#clearTimeout(transition.timer);
      transition.timer = null;
      const resolve = transition.resolveStage;
      transition.resolveStage = null;
      transition.rejectStage = null;
      resolve?.(true);
      return;
    }
    if (message.type === "GENERATION_FAILED") {
      const transition = thread.generationTransition;
      if (!transition || message.generation !== transition.generation) return;
      const error = new KernelError(
        message.error?.code || "EWORKER",
        message.error?.message || "Router Worker failed to stage its next generation"
      );
      const reject = transition.rejectStage;
      transition.resolveStage = null;
      transition.rejectStage = null;
      reject?.(error);
      return;
    }
    if (message.type === "GENERATION_COMMIT_FAILED") {
      this.#failThread(thread, new KernelError(
        message.error?.code || "EWORKER",
        message.error?.message || "Router Worker failed to commit its staged generation"
      ));
      return;
    }
    if (message.type === "KERNEL_IPC") {
      void this.#dispatchKernelIpc(thread, message);
      return;
    }
    if (message.type === "RESULT") {
      const pending = thread.pending.get(message.callId);
      if (!pending) return;
      thread.pending.delete(message.callId);
      this.#releaseDeferredRequest(pending);
      this.#clearTimeout(pending.timer);
      pending.signal?.removeEventListener("abort", pending.onAbort);
      thread.inFlight = Math.max(0, thread.inFlight - 1);
      if (message.ok && pending.hasDeferredResponse) {
        const marker = message.value;
        if (marker?.__baklavaSupervisorResponseRef !== pending.deferredResponseRef) {
          this.#releaseDeferredResponse(pending);
          pending.reject(new KernelError("EINTEGRITY", "Router Worker returned an invalid deferred response reference"));
        } else {
          try {
            const value = clone(pending.deferredResponseValue);
            this.#releaseDeferredResponse(pending);
            pending.resolve(value);
          } catch (error) {
            this.#releaseDeferredResponse(pending);
            pending.reject(new KernelError("EIO", "Cannot clone deferred Router response: " + (error?.message || error)));
          }
        }
      } else if (message.ok) {
        pending.resolve(clone(message.value));
      } else {
        this.#releaseDeferredResponse(pending);
        pending.reject(new KernelError(message.error?.code || "EIO", message.error?.message || "Router thread failed"));
      }
      this.#drainRetired(thread);
    }
  }

  async #dispatchKernelIpc(thread, message) {
    const callId = message.callId;
    const pending = thread.pending.get(callId);
    if (!pending || thread.state !== "ready" ||
        message.routePath !== thread.routePath ||
        message.generation !== pending.generation ||
        message.capability !== thread.capability) {
      this.#replyKernelIpc(thread, callId, false, undefined,
        new KernelError("EACCES", "Router IPC envelope does not match the active thread"));
      return;
    }
    if (thread.ipc.has(callId)) {
      this.#replyKernelIpc(thread, callId, false, undefined,
        new KernelError("EEXIST", "Duplicate Router IPC call id"));
      return;
    }

    const controller = new AbortController();
    thread.ipc.set(callId, controller);
    try {
      let dispatchPayload = message.payload;
      let useDeferredRequest = false;
      if (pending.hasDeferredRequest) {
        const reference = message.payload?.__baklavaSupervisorRequestRef;
        if (reference !== pending.deferredRequestRef ||
            Object.keys(message.payload || {}).length !== 1) {
          throw new KernelError("EACCES", "Router Worker supplied an invalid supervisor request reference");
        }
        dispatchPayload = pending.deferredRequestPayload;
        pending.deferredRequestDispatching = true;
        useDeferredRequest = true;
      } else if (message.payload && typeof message.payload === "object" &&
          Object.hasOwn(message.payload, "__baklavaSupervisorRequestRef")) {
        throw new KernelError("EACCES", "Unexpected supervisor request reference");
      }
      const result = await this.#dispatcher(pending.session, thread.routePath,
        useDeferredRequest ? dispatchPayload : clone(dispatchPayload), {
        generation: pending.generation,
        capability: thread.capability,
        signal: controller.signal,
        threadId: thread.id
      });
      if (!thread.pending.has(callId) || controller.signal.aborted) return;

      let ipcResult = result;
      if (result !== undefined) {
        try {
          encodeRtosEnvelope(result, this.#maxPayloadBytes);
        } catch (error) {
          if (!(error instanceof RangeError)) {
            throw new KernelError("EINVAL",
              "Router response " + thread.routePath + ": " + (error?.message || "invalid RTOS payload"));
          }
          let encoded;
          try {
            encoded = encodeRtosEnvelope(result, this.#maxDeferredResponseBytesPerCall);
          } catch (largeError) {
            throw new KernelError(largeError instanceof RangeError ? "E2BIG" : "EINVAL",
              "Router response " + thread.routePath + " exceeds the bounded supervisor response capacity: " +
              (largeError?.message || "invalid payload"));
          }
          const encodedBytes = new TextEncoder().encode(encoded).byteLength;
          const activeCall = thread.pending.get(callId);
          if (!activeCall) return;
          if (this.#deferredResponseBytes + encodedBytes > this.#maxDeferredResponseBytes) {
            throw new KernelError("ENOBUFS", "Kernel deferred Router response memory budget is exhausted");
          }
          const reference = thread.id + ":" + pending.generation + ":" + callId;
          activeCall.hasDeferredResponse = true;
          activeCall.deferredResponseValue = result;
          activeCall.deferredResponseBytes = encodedBytes;
          activeCall.deferredResponseRef = reference;
          this.#deferredResponseBytes += encodedBytes;
          ipcResult = { __baklavaSupervisorResponseRef: reference };
        }
      }
      this.#replyKernelIpc(thread, callId, true, ipcResult);
    } catch (error) {
      this.#replyKernelIpc(thread, callId, false, undefined, error);
    } finally {
      thread.ipc.delete(callId);
      if (pending.deferredRequestDispatching) {
        pending.deferredRequestDispatching = false;
        this.#releaseDeferredRequest(pending);
      }
    }
  }

  #replyKernelIpc(thread, callId, ok, value, error = null) {
    try {
      thread.worker.postMessage({
        type: "IPC_RESULT",
        callId,
        ok,
        value: ok ? clone(value) : undefined,
        error: ok ? undefined : toError(error)
      });
    } catch (postError) {
      this.#failThread(thread, postError);
    }
  }

  #terminateWorker(worker) {
    try {
      const result = worker?.terminate?.();
      if (!result || typeof result.then !== "function") return;
      let tracked;
      tracked = Promise.resolve(result)
        .catch(() => {})
        .finally(() => this.#terminatingWorkers.delete(tracked));
      this.#terminatingWorkers.add(tracked);
    } catch {}
  }

  #failThread(thread, error) {
    if (thread.state === "failed" || thread.state === "stopped") return;
    thread.state = "failed";
    this.#releaseGenerationTransition(thread, thread.generationTransition, false);
    thread.lastError = toError(error);
    thread.rejectBoot?.(error);
    thread.resolveBoot = null;
    thread.rejectBoot = null;
    if (thread.bootTimer) this.#clearTimeout(thread.bootTimer);
    thread.bootTimer = null;
    for (const controller of thread.ipc.values()) controller.abort(error);
    thread.ipc.clear();
    for (const pending of thread.pending.values()) {
      this.#releaseDeferredResponse(pending);
      this.#releaseDeferredRequest(pending);
      this.#clearTimeout(pending.timer);
      pending.signal?.removeEventListener("abort", pending.onAbort);
      pending.reject(error);
    }
    thread.pending.clear();
    thread.inFlight = 0;
    this.#notifyThreadStop(thread);
    if (this.#threads.get(thread.routePath) === thread) this.#threads.delete(thread.routePath);
    this.#staged.delete(thread);
    this.#retired.delete(thread);
    this.#terminateWorker(thread.worker);
    try { this.#onFailure(thread.lastError, this.#snapshot(thread)); } catch {}
  }

  #terminateThread(thread, error) {
    if (thread.state === "stopped") return;
    thread.state = "stopped";
    this.#releaseGenerationTransition(thread, thread.generationTransition, false, error);
    thread.rejectBoot?.(error);
    if (thread.bootTimer) this.#clearTimeout(thread.bootTimer);
    for (const controller of thread.ipc.values()) controller.abort(error);
    for (const pending of thread.pending.values()) {
      this.#releaseDeferredResponse(pending);
      this.#releaseDeferredRequest(pending);
      this.#clearTimeout(pending.timer);
      pending.signal?.removeEventListener("abort", pending.onAbort);
      pending.reject(error);
    }
    thread.ipc.clear();
    thread.pending.clear();
    thread.inFlight = 0;
    this.#terminateWorker(thread.worker);
    this.#notifyThreadStop(thread);
    this.#staged.delete(thread);
    this.#retired.delete(thread);
  }

  #notifyThreadStop(thread) {
    if (!thread.startNotified || thread.stopNotified) return;
    thread.stopNotified = true;
    try { this.#onThreadStop(this.#snapshot(thread), thread.session); }
    catch (error) {
      try { this.#onFailure(toError(error), this.#snapshot(thread)); } catch {}
    }
  }

  #drainRetired(thread, force = false) {
    if (!thread.retired || (!force && thread.inFlight > 0)) return;
    this.#terminateThread(thread, new KernelError("ESTALE", "Router generation drained"));
  }
}

