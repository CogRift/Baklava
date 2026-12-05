import { KernelError } from "./contracts.js";

const DEFAULT_LIMITS = Object.freeze({
  memoryBytes: 64 * 1024 * 1024,
  renderMemoryBytes: 16 * 1024 * 1024,
  cpuBudgetMsPerSecond: 150,
  maxChildProcesses: 8,
  maxDepth: 8
});

const MIN_LIMITS = Object.freeze({
  memoryBytes: 1024 * 1024,
  renderMemoryBytes: 256 * 1024,
  cpuBudgetMsPerSecond: 5,
  maxChildProcesses: 0,
  maxDepth: 1
});

const MAX_LIMITS = Object.freeze({
  memoryBytes: 512 * 1024 * 1024,
  renderMemoryBytes: 128 * 1024 * 1024,
  cpuBudgetMsPerSecond: 950,
  maxChildProcesses: 64,
  maxDepth: 8
});

const SAFE_LABEL = /^[a-z0-9._ -]{1,64}$/i;

function fail(code, message) {
  throw new KernelError(code, message);
}

function boundedLimit(value, key, fallback) {
  const number = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(number) || number < MIN_LIMITS[key] || number > MAX_LIMITS[key]) {
    fail("EINVAL", "Invalid process resource limit: " + key);
  }
  return number;
}

function safeObjectBytes(value) {
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    fail("EINVAL", "Render objects must be acyclic JSON data");
  }
  if (typeof json !== "string") fail("EINVAL", "Render object is not serializable");
  const bytes = new TextEncoder().encode(json).byteLength;
  if (bytes < 1 || bytes > 4 * 1024 * 1024) {
    fail("E2BIG", "Render object must be between 1 byte and 4 MiB");
  }
  return bytes;
}

function assertPlainData(value, depth = 0, state = { nodes: 0 }) {
  if (++state.nodes > 10000 || depth > 24) fail("E2BIG", "Render object exceeds structural limits");
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    if (typeof value === "string" && value.length > 4 * 1024 * 1024) fail("E2BIG", "Render object string is too long");
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("EINVAL", "Render object numbers must be finite");
    return;
  }
  if (typeof value !== "object") fail("EINVAL", "Render object contains a non-data value");
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    if (value.length > 4096) fail("E2BIG", "Render object array is too large");
    for (const item of value) assertPlainData(item, depth + 1, state);
    return;
  }
  if (prototype !== Object.prototype && prototype !== null) {
    fail("EINVAL", "Render objects may contain plain objects only");
  }
  for (const [key, child] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) {
      fail("EACCES", "Render object contains a forbidden property");
    }
    assertPlainData(child, depth + 1, state);
  }
}

export class KernelProcessManager {
  #records = new Map();
  #crypto;
  #clock;
  #sequence = 0;

  constructor({ cryptoProvider = globalThis.crypto, clock = () => Date.now() } = {}) {
    if (typeof cryptoProvider?.getRandomValues !== "function" ||
        typeof clock !== "function") {
      throw new KernelError("EINVAL", "Process manager requires secure randomness and a clock");
    }
    this.#crypto = cryptoProvider;
    this.#clock = clock;
  }

  #id() {
    const bytes = new Uint8Array(16);
    this.#crypto.getRandomValues(bytes);
    return "proc-" + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  #record(processId, { allowTerminated = false } = {}) {
    const record = this.#records.get(processId);
    if (!record || (!allowTerminated && record.state !== "running")) {
      fail(record ? "ESTALE" : "ESRCH", "Process is not running");
    }
    return record;
  }

  #pruneExitedRecords(requiredSlots = 1) {
    if (4096 - this.#records.size >= requiredSlots) return;
    const exited = [...this.#records.values()]
      .filter(record => record.state !== "running")
      .sort((a, b) => (a.terminatedAt || 0) - (b.terminatedAt || 0));
    for (const record of exited) {
      this.#records.delete(record.id);
      if (4096 - this.#records.size >= requiredSlots) return;
    }
  }

  #children(parentId) {
    return [...this.#records.values()].filter(item =>
      item.parentProcessId === parentId && item.state === "running"
    );
  }

  #ancestors(record) {
    const result = [];
    let current = record;
    let depth = 0;
    while (current.parentProcessId) {
      if (++depth > MAX_LIMITS.maxDepth) fail("ELOOP", "Process parent chain exceeds its depth limit");
      current = this.#record(current.parentProcessId);
      result.push(current);
    }
    return result;
  }

  #subtreeUsage(record, field, visited = new Set()) {
    if (visited.has(record.id)) fail("ELOOP", "Process hierarchy contains a cycle");
    visited.add(record.id);
    let total = record[field];
    for (const child of this.#children(record.id)) {
      total += this.#subtreeUsage(child, field, visited);
    }
    return total;
  }

  #resetCpuWindows(record, now, visited = new Set()) {
    if (visited.has(record.id)) fail("ELOOP", "Process hierarchy contains a cycle");
    visited.add(record.id);
    if (now < record.cpuWindowStartedAt) {
      record.cpuWindowStartedAt = now;
      record.cpuWindowUsedMs = 0;
      record.cpuBudgetWindowUsedMs = 0;
    } else if (now - record.cpuWindowStartedAt >= 1000) {
      const elapsedWindows = Math.floor((now - record.cpuWindowStartedAt) / 1000);
      record.cpuWindowStartedAt += elapsedWindows * 1000;
      record.cpuWindowUsedMs = 0;
      record.cpuBudgetWindowUsedMs = 0;
    }
    for (const child of this.#children(record.id)) this.#resetCpuWindows(child, now, visited);
  }

  #activeCpuMs(record, now) {
    let total = 0;
    for (const ticket of record.activeCpuTickets.values()) {
      total += Math.max(0, now - Math.max(ticket.startedAt, record.cpuWindowStartedAt));
    }
    return total;
  }

  #subtreeCpuWindowUsage(record, now, visited = new Set()) {
    if (visited.has(record.id)) fail("ELOOP", "Process hierarchy contains a cycle");
    visited.add(record.id);
    let total = record.cpuBudgetWindowUsedMs + this.#activeCpuMs(record, now);
    for (const child of this.#children(record.id)) {
      total += this.#subtreeCpuWindowUsage(child, now, visited);
    }
    return total;
  }

  #subtreeMeasuredCpuWindowUsage(record, visited = new Set()) {
    if (visited.has(record.id)) fail("ELOOP", "Process hierarchy contains a cycle");
    visited.add(record.id);
    let total = record.cpuWindowUsedMs;
    for (const child of this.#children(record.id)) {
      total += this.#subtreeMeasuredCpuWindowUsage(child, visited);
    }
    return total;
  }

  #subtreeActiveCpuCalls(record, visited = new Set()) {
    if (visited.has(record.id)) fail("ELOOP", "Process hierarchy contains a cycle");
    visited.add(record.id);
    let total = record.activeCpuTickets.size;
    for (const child of this.#children(record.id)) {
      total += this.#subtreeActiveCpuCalls(child, visited);
    }
    return total;
  }

  #effectiveLimits(requested, parent, allowPolicyExpansion = false) {
    const limits = {};
    for (const key of Object.keys(DEFAULT_LIMITS)) {
      const requestedValue = boundedLimit(requested?.[key], key, DEFAULT_LIMITS[key]);
      const policyCap = allowPolicyExpansion && key === "memoryBytes"
        ? MAX_LIMITS[key] : DEFAULT_LIMITS[key];
      limits[key] = Math.min(requestedValue, policyCap, parent ? parent.limits[key] : policyCap);
    }
    return limits;
  }

  create({
    appId, uid, sessionId, parentProcessId = null, limits = null,
    allowPolicyExpansion = false, role = "application",
    name = appId, kind = "application"
  }) {
    if (typeof appId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(appId) ||
        typeof uid !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(uid) ||
        typeof sessionId !== "string" || sessionId.length < 16) {
      fail("EINVAL", "Invalid process identity");
    }
    const parent = parentProcessId ? this.#record(parentProcessId) : null;
    if (parent) {
      if (parent.uid !== uid) fail("EACCES", "Child process must remain in its parent's user identity");
      if (this.#children(parent.id).length >= parent.limits.maxChildProcesses) {
        fail("EAGAIN", "Parent process reached its child-process limit");
      }
      if (parent.depth + 1 > parent.limits.maxDepth) fail("ELOOP", "Process nesting depth exceeded");
    }
    this.#pruneExitedRecords();
    if (this.#records.size >= 4096) {
      fail("EAGAIN", "Kernel process table reached its 4096-process limit");
    }
    const processId = this.#id();
    const record = {
      id: processId,
      appId,
      uid,
      sessionId,
      parentProcessId,
      depth: parent ? parent.depth + 1 : 0,
      role: String(role).slice(0, 32),
      name: String(name || appId).slice(0, 96),
      kind: String(kind || "application").slice(0, 32),
      state: "running",
      createdAt: this.#clock(),
      terminatedAt: null,
      exitReason: null,
      limits: this.#effectiveLimits(limits, parent, allowPolicyExpansion),
      memoryUsedBytes: 0,
      temporaryMemoryBonusBytes: 0,
      renderMemoryUsedBytes: 0,
      cpuWindowStartedAt: this.#clock(),
      cpuWindowUsedMs: 0,
      cpuBudgetWindowUsedMs: 0,
      cpuTotalMs: 0,
      workElapsedMs: 0,
      activeCpuTickets: new Map(),
      lastActivityAt: this.#clock(),
      failureCount: 0,
      lastError: null,
      allocations: new Map(),
      heapAllocations: new Map(),
      heapUsedBytes: 0,
      heapPeakBytes: 0,
      renderObjects: new Map()
    };
    this.#records.set(processId, record);
    return processId;
  }

  assertRunnable(processId) {
    const record = this.#record(processId);
    const now = this.#clock();
    for (const owner of [record, ...this.#ancestors(record)]) {
      this.#resetCpuWindows(owner, now);
      if (this.#subtreeCpuWindowUsage(owner, now) >= owner.limits.cpuBudgetMsPerSecond) {
        fail("ECPU", "Process or parent container exhausted its cooperative CPU budget");
      }
    }
    return true;
  }

  beginCpu(processId) {
    this.assertRunnable(processId);
    const record = this.#record(processId);
    const ticket = Object.freeze({
      processId,
      ticketId: "cpu-" + (++this.#sequence).toString(36),
      startedAt: this.#clock()
    });
    record.activeCpuTickets.set(ticket.ticketId, ticket);
    record.lastActivityAt = ticket.startedAt;
    return ticket;
  }

  finishCpu(ticket) {
    if (!ticket || typeof ticket.processId !== "string" ||
        typeof ticket.ticketId !== "string" || !Number.isFinite(ticket.startedAt)) {
      fail("EINVAL", "Invalid CPU accounting ticket");
    }
    const record = this.#record(ticket.processId);
    const active = record.activeCpuTickets.get(ticket.ticketId);
    if (!active || active.startedAt !== ticket.startedAt) {
      fail("ESTALE", "CPU accounting ticket is no longer active");
    }
    const now = this.#clock();
    this.#resetCpuWindows(record, now);
    record.activeCpuTickets.delete(ticket.ticketId);
    const elapsed = Math.max(0, now - ticket.startedAt);
    const windowElapsed = Math.max(0, now - Math.max(ticket.startedAt, record.cpuWindowStartedAt));
    record.cpuBudgetWindowUsedMs += windowElapsed;
    record.workElapsedMs += elapsed;
    record.lastActivityAt = now;
    for (const parent of this.#ancestors(record)) {
      this.#resetCpuWindows(parent, now);
      parent.workElapsedMs += elapsed;
      if (this.#subtreeCpuWindowUsage(parent, now) > parent.limits.cpuBudgetMsPerSecond) {
        fail("ECPU", "Process exceeded its parent container CPU budget");
      }
    }
    if (this.#subtreeCpuWindowUsage(record, now) > record.limits.cpuBudgetMsPerSecond) {
      fail("ECPU", "Process exceeded its cooperative CPU budget");
    }
    return this.status(ticket.processId);
  }

  availableCpuBudget(processId) {
    const record = this.#record(processId);
    const now = this.#clock();
    let remainingMs = Number.POSITIVE_INFINITY;
    for (const owner of [record, ...this.#ancestors(record)]) {
      this.#resetCpuWindows(owner, now);
      remainingMs = Math.min(
        remainingMs,
        owner.limits.cpuBudgetMsPerSecond - this.#subtreeCpuWindowUsage(owner, now)
      );
    }
    return Math.max(0, Number.isFinite(remainingMs) ? remainingMs : 0);
  }

  accountExecution(processId, durationMs) {
    const record = this.#record(processId);
    if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 60_000) {
      fail("EINVAL", "Execution sample must be between 0 and 60000 ms");
    }
    const now = this.#clock();
    this.#resetCpuWindows(record, now);
    const startedAt = now - durationMs;
    const elapsedInWindow = Math.max(0, now - Math.max(startedAt, record.cpuWindowStartedAt));
    const measuredInWindow = Math.min(durationMs, elapsedInWindow);
    record.cpuWindowUsedMs += measuredInWindow;
    record.cpuBudgetWindowUsedMs += measuredInWindow;
    record.cpuTotalMs += durationMs;
    record.lastActivityAt = now;
    for (const owner of [record, ...this.#ancestors(record)]) {
      this.#resetCpuWindows(owner, now);
      if (this.#subtreeCpuWindowUsage(owner, now) > owner.limits.cpuBudgetMsPerSecond) {
        fail("ECPU", owner.id === record.id
          ? "Process exceeded its measured JavaScript CPU budget"
          : "Process tree exceeded its parent container CPU budget");
      }
    }
    return this.status(processId);
  }

  isDescendant(processId, ancestorProcessId, { includeSelf = false } = {}) {
    if (typeof processId !== "string" || typeof ancestorProcessId !== "string") return false;
    if (includeSelf && processId === ancestorProcessId) return this.isRunning(processId);
    let current = this.#records.get(processId);
    const visited = new Set();
    while (current?.parentProcessId) {
      if (visited.has(current.id)) fail("ELOOP", "Process hierarchy contains a cycle");
      visited.add(current.id);
      if (current.parentProcessId === ancestorProcessId) return true;
      current = this.#records.get(current.parentProcessId);
    }
    return false;
  }

  requiredMemoryGrowth(processId, bytes) {
    const record = this.#record(processId);
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 16 * 1024 * 1024) {
      fail("EINVAL", "Invalid managed memory allocation request");
    }
    const used = this.#subtreeUsage(record, "memoryUsedBytes");
    const required = Math.max(0, used + bytes - record.limits.memoryBytes);
    if (!required) return 0;
    if (record.limits.memoryBytes + required > MAX_LIMITS.memoryBytes) {
      fail("EDQUOT", "Process reached the Kernel hard memory ceiling");
    }
    for (const parent of this.#ancestors(record)) {
      if (this.#subtreeUsage(parent, "memoryUsedBytes") + bytes > parent.limits.memoryBytes) {
        fail("EDQUOT", "Parent container quota does not permit this allocation");
      }
    }
    return required;
  }

  increaseMemoryLimit(processId, bytes) {
    const record = this.#record(processId);
    if (!Number.isSafeInteger(bytes) || bytes < 1 ||
        record.limits.memoryBytes + bytes > MAX_LIMITS.memoryBytes) {
      fail("EDQUOT", "Requested memory growth exceeds the Kernel hard ceiling");
    }
    for (const parent of this.#ancestors(record)) {
      if (this.#subtreeUsage(parent, "memoryUsedBytes") > parent.limits.memoryBytes) {
        fail("EDQUOT", "Parent container memory quota exceeded");
      }
    }
    record.limits.memoryBytes += bytes;
    return record.limits.memoryBytes;
  }

  reserveMemory(processId, bytes, {
    label = "managed",
    temporaryGrowthBytes = 0
  } = {}) {
    const record = this.#record(processId);
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 16 * 1024 * 1024 ||
        typeof label !== "string" || !SAFE_LABEL.test(label) ||
        !Number.isSafeInteger(temporaryGrowthBytes) || temporaryGrowthBytes < 0 ||
        temporaryGrowthBytes > 16 * 1024 * 1024) {
      fail("EINVAL", "Invalid managed memory allocation request");
    }
    const used = this.#subtreeUsage(record, "memoryUsedBytes");
    const required = Math.max(0, used + bytes - record.limits.memoryBytes);
    if (required > temporaryGrowthBytes) {
      fail("EDQUOT", "Process memory quota exceeded");
    }
    for (const parent of this.#ancestors(record)) {
      if (this.#subtreeUsage(parent, "memoryUsedBytes") + bytes > parent.limits.memoryBytes) {
        fail("EDQUOT", "Parent container memory quota exceeded");
      }
    }
    const temporary = required;
    const allocationId = "mem-" + (++this.#sequence).toString(36);
    record.allocations.set(allocationId, {
      bytes, label, temporaryGrowthBytes: temporary, createdAt: this.#clock()
    });
    record.memoryUsedBytes += bytes;
    record.temporaryMemoryBonusBytes += temporary;
    record.lastActivityAt = this.#clock();
    return Object.freeze({
      allocationId, bytes, usedBytes: record.memoryUsedBytes,
      temporaryGrowthBytes: temporary
    });
  }

  releaseMemory(processId, allocationId) {
    const record = this.#record(processId);
    const allocation = record.allocations.get(allocationId);
    if (!allocation) fail("ENOENT", "Managed memory allocation does not belong to this process");
    record.allocations.delete(allocationId);
    record.memoryUsedBytes -= allocation.bytes;
    record.lastActivityAt = this.#clock();
    record.temporaryMemoryBonusBytes = Math.max(
      0, record.temporaryMemoryBonusBytes - (allocation.temporaryGrowthBytes || 0)
    );
    return Object.freeze({
      releasedBytes: allocation.bytes,
      usedBytes: record.memoryUsedBytes,
      temporaryGrowthReleasedBytes: allocation.temporaryGrowthBytes || 0
    });
  }

  storeRenderObject(processId, value) {
    const record = this.#record(processId);
    assertPlainData(value);
    const bytes = safeObjectBytes(value);
    for (const owner of [record, ...this.#ancestors(record)]) {
      const used = this.#subtreeUsage(owner, "renderMemoryUsedBytes");
      if (used + bytes > owner.limits.renderMemoryBytes) {
        fail("EDQUOT", "Process or parent container render-memory quota exceeded");
      }
    }
    const objectId = "render-" + (++this.#sequence).toString(36);
    record.renderObjects.set(objectId, { value: structuredClone(value), bytes, createdAt: this.#clock() });
    record.renderMemoryUsedBytes += bytes;
    record.lastActivityAt = this.#clock();
    return Object.freeze({ objectId, bytes, usedBytes: record.renderMemoryUsedBytes });
  }

  readRenderObject(processId, objectId) {
    const record = this.#record(processId);
    const item = record.renderObjects.get(objectId);
    if (!item) fail("ENOENT", "Render object does not belong to this process");
    return structuredClone(item.value);
  }

  releaseRenderObject(processId, objectId) {
    const record = this.#record(processId);
    const item = record.renderObjects.get(objectId);
    if (!item) fail("ENOENT", "Render object does not belong to this process");
    record.renderObjects.delete(objectId);
    record.renderMemoryUsedBytes -= item.bytes;
    record.lastActivityAt = this.#clock();
    return Object.freeze({ releasedBytes: item.bytes, usedBytes: record.renderMemoryUsedBytes });
  }

  heapAllocate(processId, byteLength, { kind = "buffer", label = "js-heap" } = {}) {
    const record = this.#record(processId);
    if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > 16 * 1024 * 1024 ||
        typeof kind !== "string" || !/^[a-z][a-z0-9._-]{0,31}$/i.test(kind)) {
      fail("EINVAL", "Invalid JavaScript heap allocation");
    }
    for (const owner of [record, ...this.#ancestors(record)]) {
      if (this.#subtreeUsage(owner, "memoryUsedBytes") + byteLength > owner.limits.memoryBytes) {
        fail("EDQUOT", "JavaScript heap reached a process or parent memory limit");
      }
    }
    let buffer;
    try {
      buffer = new ArrayBuffer(byteLength);
      new Uint8Array(buffer).fill(0);
    } catch (error) {
      fail("ENOMEM", "JavaScript heap could not reserve the requested bytes");
    }
    const heapId = "heap-" + (++this.#sequence).toString(36);
    const allocationId = "mem-" + (++this.#sequence).toString(36);
    record.allocations.set(allocationId, {
      bytes: byteLength, label, temporaryGrowthBytes: 0, createdAt: this.#clock()
    });
    record.memoryUsedBytes += byteLength;
    record.heapAllocations.set(heapId, {
      buffer, allocationId, byteLength, kind, createdAt: this.#clock()
    });
    record.heapUsedBytes += byteLength;
    record.heapPeakBytes = Math.max(record.heapPeakBytes, record.heapUsedBytes);
    record.lastActivityAt = this.#clock();
    return Object.freeze({
      heapId, processId, byteLength, kind,
      usedBytes: record.heapUsedBytes, limitBytes: record.limits.memoryBytes
    });
  }

  heapWrite(processId, heapId, offset, source) {
    const record = this.#record(processId);
    const allocation = record.heapAllocations.get(heapId);
    if (!allocation) fail("ENOENT", "JavaScript heap handle does not belong to this process");
    const bytes = source instanceof Uint8Array ? source
      : source instanceof ArrayBuffer ? new Uint8Array(source)
      : ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      : null;
    if (!bytes || !Number.isSafeInteger(offset) || offset < 0 ||
        offset + bytes.byteLength > allocation.byteLength) {
      fail("EINVAL", "JavaScript heap write is outside the allocation");
    }
    new Uint8Array(allocation.buffer, offset, bytes.byteLength).set(bytes);
    record.lastActivityAt = this.#clock();
    return Object.freeze({ writtenBytes: bytes.byteLength, heapId });
  }

  heapRead(processId, heapId, offset = 0, byteLength = null) {
    const record = this.#record(processId);
    const allocation = record.heapAllocations.get(heapId);
    if (!allocation) fail("ENOENT", "JavaScript heap handle does not belong to this process");
    const length = byteLength === null ? allocation.byteLength - offset : byteLength;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length < 0 || offset + length > allocation.byteLength) {
      fail("EINVAL", "JavaScript heap read is outside the allocation");
    }
    record.lastActivityAt = this.#clock();
    return new Uint8Array(allocation.buffer.slice(offset, offset + length));
  }

  heapStoreObject(processId, value, { kind = "object" } = {}) {
    assertPlainData(value);
    let serialized;
    try { serialized = JSON.stringify(value); }
    catch { fail("EINVAL", "JavaScript heap objects must be JSON serializable"); }
    if (typeof serialized !== "string") fail("EINVAL", "JavaScript heap object is not serializable");
    const byteLength = safeObjectBytes(value);
    const bytes = new TextEncoder().encode(serialized);
    if (bytes.byteLength !== byteLength) fail("EIO", "JavaScript heap object size changed during allocation");
    const allocation = this.heapAllocate(processId, Math.max(1, bytes.byteLength), { kind });
    try {
      if (bytes.byteLength) this.heapWrite(processId, allocation.heapId, 0, bytes);
      return Object.freeze({ ...allocation, encoding: "utf-8-json", payloadBytes: bytes.byteLength });
    } catch (error) {
      this.heapRelease(processId, allocation.heapId);
      throw error;
    }
  }

  heapLoadObject(processId, heapId) {
    const bytes = this.heapRead(processId, heapId);
    const text = new TextDecoder().decode(bytes);
    try { return JSON.parse(text); }
    catch { fail("EILSEQ", "JavaScript heap object is not valid UTF-8 JSON"); }
  }

  heapRelease(processId, heapId) {
    const record = this.#record(processId);
    const allocation = record.heapAllocations.get(heapId);
    if (!allocation) fail("ENOENT", "JavaScript heap handle does not belong to this process");
    record.heapAllocations.delete(heapId);
    record.heapUsedBytes -= allocation.byteLength;
    const memory = record.allocations.get(allocation.allocationId);
    if (memory) {
      record.allocations.delete(allocation.allocationId);
      record.memoryUsedBytes -= memory.bytes;
    }
    record.lastActivityAt = this.#clock();
    return Object.freeze({ releasedBytes: allocation.byteLength, usedBytes: record.heapUsedBytes });
  }

  status(processId) {
    const record = this.#record(processId);
    const now = this.#clock();
    this.#resetCpuWindows(record, now);
    const descendants = this.#subtreeUsage(record, "memoryUsedBytes");
    const renderDescendants = this.#subtreeUsage(record, "renderMemoryUsedBytes");
    const ownActiveMs = this.#activeCpuMs(record, now);
    const treeBudgetMs = this.#subtreeCpuWindowUsage(record, now);
    const treeMeasuredCpuMs = this.#subtreeMeasuredCpuWindowUsage(record);
    const treeActiveCalls = this.#subtreeActiveCpuCalls(record);
    const error = record.lastError ? Object.freeze({ ...record.lastError }) : null;
    return Object.freeze({
      processId: record.id,
      appId: record.appId,
      uid: record.uid,
      parentProcessId: record.parentProcessId,
      childProcessCount: this.#children(record.id).length,
      depth: record.depth,
      role: record.role,
      name: record.name,
      kind: record.kind,
      execution: Object.freeze({
        context: record.kind === "worker" ? "dedicated-worker"
          : record.kind === "application-window" ? "sandboxed-iframe"
          : record.kind === "kernel" ? "kernel-host" : "shared-renderer",
        preemptible: record.kind === "worker",
        enforcement: record.kind === "worker" ? "supervisor-watchdog"
          : record.kind === "application-window" ? "post-callback-only"
          : "runtime-dependent"
      }),
      state: record.state,
      createdAt: record.createdAt,
      ageMs: Math.max(0, now - record.createdAt),
      lastActivityAt: record.lastActivityAt,
      failureCount: record.failureCount,
      lastError: error,
      resources: Object.freeze({ ...record.limits }),
      heap: Object.freeze({
        usedBytes: record.heapUsedBytes,
        treeUsedBytes: this.#subtreeUsage(record, "heapUsedBytes"),
        peakBytes: record.heapPeakBytes,
        allocationCount: record.heapAllocations.size,
        limitBytes: record.limits.memoryBytes
      }),
      memory: Object.freeze({
        usedBytes: record.memoryUsedBytes,
        treeUsedBytes: descendants,
        limitBytes: record.limits.memoryBytes,
        temporaryGrowthBytes: record.temporaryMemoryBonusBytes
      }),
      renderMemory: Object.freeze({
        usedBytes: record.renderMemoryUsedBytes,
        treeUsedBytes: renderDescendants,
        limitBytes: record.limits.renderMemoryBytes
      }),
      cpu: Object.freeze({
        // CPU is the measured synchronous JavaScript execution time. In-flight
        // work is tracked separately because it may be awaiting timers or I/O.
        windowUsedMs: record.cpuWindowUsedMs,
        usagePercent: record.cpuWindowUsedMs / 10,
        totalAccountedMs: record.cpuTotalMs,
        inFlightMs: ownActiveMs,
        activeCalls: record.activeCpuTickets.size,
        workElapsedMs: record.workElapsedMs,
        budgetUsedMs: record.cpuBudgetWindowUsedMs + ownActiveMs,
        budgetPercent: record.limits.cpuBudgetMsPerSecond
          ? (record.cpuBudgetWindowUsedMs + ownActiveMs) / record.limits.cpuBudgetMsPerSecond * 100 : 0,
        treeWindowUsedMs: treeMeasuredCpuMs,
        treeUsagePercent: treeMeasuredCpuMs / 10,
        treeBudgetUsedMs: treeBudgetMs,
        treeBudgetPercent: record.limits.cpuBudgetMsPerSecond
          ? treeBudgetMs / record.limits.cpuBudgetMsPerSecond * 100 : 0,
        treeActiveCalls,
        windowLimitMs: record.limits.cpuBudgetMsPerSecond
      })
    });
  }

  get count() {
    return this.#records.size;
  }

  get activeCount() {
    let count = 0;
    for (const record of this.#records.values()) {
      if (record.state === "running") count += 1;
    }
    return count;
  }

  list({ limit = 32, offset = 0 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4096 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 4096) {
      fail("EINVAL", "Process inventory page must be within the 4096-record limit");
    }
    const active = [...this.#records.values()]
      .filter(record => record.state === "running")
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .slice(offset, offset + limit);
    return Object.freeze(active.map(record => this.status(record.id)));
  }

  recordFault(processId, error) {
    const record = this.#record(processId);
    record.failureCount += 1;
    record.lastActivityAt = this.#clock();
    record.lastError = Object.freeze({
      code: typeof error?.code === "string" ? error.code.slice(0, 64) : "EIO",
      message: String(error?.message || error || "Process execution failed").slice(0, 500),
      at: record.lastActivityAt
    });
    return Object.freeze({
      processId: record.id,
      failureCount: record.failureCount,
      lastError: record.lastError
    });
  }

  terminate(processId, reason = "session_closed") {
    const record = this.#record(processId);
    for (const child of this.#children(record.id)) this.terminate(child.id, "parent_terminated");
    record.allocations.clear();
    record.heapAllocations.clear();
    record.heapUsedBytes = 0;
    record.renderObjects.clear();
    record.memoryUsedBytes = 0;
    record.renderMemoryUsedBytes = 0;
    record.state = "terminated";
    record.terminatedAt = this.#clock();
    record.exitReason = String(reason).slice(0, 64);
    this.#records.delete(processId);
    return true;
  }

  isRunning(processId) {
    return this.#records.get(processId)?.state === "running";
  }
}
