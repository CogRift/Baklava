import { inspectNetworkRuntime } from "./visual-graph-runtime.js";
import { KernelError, toBytes } from "./contracts.js";

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

function normalizeHeaders(input = {}) {
  const headers = {};
  for (const [name, value] of Object.entries(input)) {
    const key = name.toLowerCase();
    if (!/^[a-z0-9-]+$/.test(key) || typeof value !== "string" || /[\r\n]/.test(value)) {
      throw new KernelError("EINVAL", "Invalid network header");
    }
    if (["host", "content-length", "cookie", "connection", "transfer-encoding"].includes(key)) {
      throw new KernelError("EACCES", "Header is controlled by the system network driver");
    }
    headers[key] = value;
  }
  return headers;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason : new Error("Network request was cancelled");
    reason.name = "AbortError";
    if (typeof reason.code !== "string") reason.code = "ECANCELED";
    throw reason;
  }
}

async function readBounded(response, limit) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > limit) throw new KernelError("EFBIG", "Network response exceeds configured limit");
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel("response size limit");
        throw new KernelError("EFBIG", "Network response exceeds configured limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

export class NetworkService {
  #policy;
  #services;
  #cache;
  #router;
  #transport;
  #maxResponseBytes;
  #responseMeta = new Map();

  constructor({ policy, systemServices, cache, router, transport = globalThis.fetch, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES }) {
    if (typeof transport !== "function") throw new TypeError("System network transport is required");
    this.#policy = policy;
    this.#services = systemServices;
    this.#cache = cache;
    this.#router = router;
    this.#transport = transport;
    this.#maxResponseBytes = maxResponseBytes;
  }

  status() {
    const router = this.#router.status();
    const handlers = router.routes.filter(record => record.pathId === "network.egress")
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
      .map(({ handlerId, order, appId }) => ({ id: handlerId, order, owner: appId }));
    const nodes = [
      { id: "network-api", kind: "source", role: "ingress", label: "Network Request API" },
      { id: "network-permission-check", kind: "kernel", role: "policy", label: "Permissions Gate" },
      { id: "network-splitter", kind: "conditional-splitter", role: "branch", label: "Permission Branch" },
      { id: "network-cache-lookup", kind: "system", role: "cache-lookup", label: "Checksum Cache · lookup" },
      { id: "network-middleware", kind: "system", role: "mutator", label: "Network Middleware", handlers },
      { id: "network-driver", kind: "system", role: "transport", label: "Kernel Network Driver" },
      { id: "network-cache-commit", kind: "system", role: "cache-commit", label: "Checksum Cache · commit" },
      { id: "network-response", kind: "sink", role: "response", label: "Application Response" },
      { id: "network-denied", kind: "sink", role: "denied", label: "Access Denied" }
    ];
    const visualRoute = inspectNetworkRuntime(this.#router.visualGraphPlan());
    return {
      generation: router.generation,
      visualGraphGeneration: router.visualGraphGeneration ?? 0,
      path: "network.egress",
      enabled: visualRoute.enabled,
      reason: visualRoute.reason,
      stages: visualRoute.stages || [],
      nodes,
      handlers,
      cache: { maxBytes: this.#cache.maxBytes, ...this.#cache.status() }
    };
  }

  async attachHandler(session, handler, { order = 100 } = {}) {
    const result = await this.#router.attachPipelineNode(session, "network.egress", handler, { order });
    await this.#services.networkAudit(session, "network.handler.attach", { id: handler.id, order });
    return result;
  }

  async detachHandler(session, handlerId) {
    const result = await this.#router.detachPipelineNode(session, "network.egress", handlerId);
    await this.#services.networkAudit(session, "network.handler.detach", { id: handlerId });
    return result;
  }

  async request(session, input, options = {}, executionContext = {}) {
    const signal = executionContext.signal || null;
    throwIfAborted(signal);
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new KernelError("EACCES", "Only credential-free HTTPS URLs are allowed");
    }
    const method = String(options.method || "GET").toUpperCase();
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      throw new KernelError("EINVAL", "Unsupported HTTP method");
    }
    const origin = url.origin;
    if (!this.#policy.check(session, "network.egress", { origin, method })) {
      await this.#services.auditDenied(session, "network.request", origin, "capability_missing_or_scope_mismatch");
      throw new KernelError("EACCES", "network.egress permission is missing for this origin or method");
    }
    const activeNetworkRoute = inspectNetworkRuntime(
      this.#router.visualGraphPlan(executionContext.generation ?? null)
    );
    if (!activeNetworkRoute?.enabled || activeNetworkRoute.runtimeReady === false) {
      throw new KernelError("ENOTCONN", "network.egress is disconnected in the applied VisualGraph");
    }
    const networkStages = new Set((activeNetworkRoute.stages || [])
      .filter(stage => stage.enabled)
      .map(stage => stage.operation));
    if (!networkStages.has("transport")) {
      throw new KernelError("ENOTCONN", "Network graph has no active transport stage");
    }
    const middlewareEnabled = networkStages.has("middleware");
    const cacheLookupEnabled = networkStages.has("cache.lookup");
    const cacheCommitEnabled = networkStages.has("cache.commit");
    const maxBytes = Math.min(
      Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : this.#maxResponseBytes,
      this.#maxResponseBytes
    );
    const headers = normalizeHeaders(options.headers);
    const body = options.body == null ? undefined : toBytes(options.body);
    if (body && ["GET", "HEAD"].includes(method)) throw new KernelError("EINVAL", method + " requests cannot carry a body");
    if (body && body.byteLength > 1024 * 1024) throw new KernelError("EFBIG", "Request body exceeds 1 MiB");
    if (!executionContext.fromRtos && this.#router.status().rtos?.enabled) {
      return this.#router.dispatchRtosPath(session, "network.egress", {
        url: url.href,
        options: {
          method,
          headers,
          body,
          maxBytes,
          cache: options.cache
        }
      }, {
        generation: executionContext.generation ?? this.#router.status().generation,
        capabilityScope: { origin: url.origin, method },
        signal
      });
    }
    const cacheable = cacheLookupEnabled && cacheCommitEnabled &&
      method === "GET" && options.cache !== false && !headers.authorization;
    const headerKey = await this.#cache.digest(JSON.stringify(Object.entries(headers).sort(([a], [b]) => a.localeCompare(b))));
    const cacheKey = "network:" + method + ":" + url.href + ":" + headerKey;
    if (cacheable) {
      try {
        const cached = await this.#cache.get(cacheKey);
        const metadata = this.#responseMeta.get(cacheKey) || { status: 200, statusText: "OK", headers: {} };
        const sha256 = await this.#cache.digest(cached);
        throwIfAborted(signal);
        await this.#services.networkAudit(session, "network.cache.hit", {
          origin, method, bytes: cached.byteLength, sha256
        });
        await this.#services.auditPermissionUse?.(session, "network.egress", "network.cache.hit");
        throwIfAborted(signal);
        return { ...metadata, body: cached, sha256, fromCache: true, url: url.href };
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }

    const pipeline = await this.#router.processPipeline(
      session,
      "network.egress",
      { url: url.href, method, headers, body },
      async packet => {
        if (!packet || typeof packet.url !== "string" || typeof packet.method !== "string") {
          throw new KernelError("EINVAL", "Network middleware returned an invalid request packet");
        }
        packet.method = packet.method.toUpperCase();
        if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(packet.method)) {
          throw new KernelError("EINVAL", "Network middleware produced an unsupported HTTP method");
        }
        packet.body = packet.body == null ? undefined : toBytes(packet.body);
        if (packet.body && packet.body.byteLength > 1024 * 1024) throw new KernelError("EFBIG", "Network middleware exceeded request body limit");
        const finalUrl = new URL(packet.url);
        if (finalUrl.protocol !== "https:" || finalUrl.username || finalUrl.password) {
          throw new KernelError("EACCES", "Network handler produced a forbidden destination");
        }
        if (!this.#policy.check(session, "network.egress", { origin: finalUrl.origin, method: packet.method })) {
          await this.#services.auditDenied(session, "network.request", finalUrl.origin, "handler_destination_outside_grant");
          throw new KernelError("EACCES", "Network handler destination is outside the granted origin scope");
        }
        const response = await this.#transport(finalUrl.href, {
          method: packet.method,
          headers: normalizeHeaders(packet.headers),
          body: packet.body,
          redirect: "error",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
          signal: signal || undefined
        });
        throwIfAborted(signal);
        return {
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          body: await readBounded(response, maxBytes),
          url: finalUrl.href
        };
      },
      {
        origin,
        method,
        generation: executionContext.generation ?? null,
        signal,
        runMiddleware: middlewareEnabled
      }
    );

    throwIfAborted(signal);
    const result = pipeline.response;
    if (!(result.body instanceof Uint8Array)) result.body = toBytes(result.body);
    if (result.body.byteLength > maxBytes) throw new KernelError("EFBIG", "Network middleware exceeded response size limit");
    throwIfAborted(signal);
    if (cacheable && result.status >= 200 && result.status < 300) {
      throwIfAborted(signal);
      const cached = await this.#cache.put(cacheKey, result.body);
      result.sha256 = cached.sha256;
      this.#responseMeta.delete(cacheKey);
      this.#responseMeta.set(cacheKey, { status: result.status, statusText: result.statusText, headers: result.headers });
      while (this.#responseMeta.size > 1024) this.#responseMeta.delete(this.#responseMeta.keys().next().value);
    } else {
      result.sha256 = await this.#cache.digest(result.body);
    }
    throwIfAborted(signal);
    result.fromCache = false;
    await this.#services.networkAudit(session, "network.request", {
      origin, method, status: result.status, bytes: result.body.byteLength,
      sha256: result.sha256, generation: pipeline.generation
    });
    await this.#services.auditPermissionUse?.(session, "network.egress", "network.request");
    return result;
  }
}
