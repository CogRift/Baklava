const str = (maxLength = 256, minLength = 1, pattern = null) =>
  ({ type: "string", minLength, maxLength, pattern });
const int = (min = 0, max = Number.MAX_SAFE_INTEGER) =>
  ({ type: "integer", min, max });
const bool = { type: "boolean" };
const bytes = { type: "bytes", maxBytes: 1024 * 1024 };
const fsChunkBytes = { type: "bytes", maxBytes: 12 * 1024 };
const cloneable = { type: "cloneable", maxDepth: 24, maxEntries: 10000 };
const obj = (properties = {}, required = [], additional = false) => ({
  type: "object", properties, required, additionalProperties: additional
});
const array = (items = cloneable, maxItems = 4096) => ({
  type: "array", items, maxItems
});
const optional = schema => ({ ...schema, optional: true });
const union = (...schemas) => ({ type: "union", anyOf: schemas });
const recordOfStrings = obj({}, [], str(8192, 0));
const graph = obj({
  id: str(80),
  nodes: array(cloneable, 10000),
  edges: array(cloneable, 20000),
  generation: optional(int()),
  metadata: optional(cloneable)
}, ["id", "nodes", "edges"], true);
const scope = obj({
  path: optional(str(256)),
  mode: optional(str(48)),
  targetAppId: optional(str(64, 1, "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")),
  targetDistribution: optional(str(8, 4, "^(system|user)$")),
  targetOwnerUid: optional(str(64, 1)),
  activityId: optional(str(64, 1, "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")),
  io: optional(obj({
    in: optional(array(str(128), 32)),
    out: optional(array(str(128), 32))
  }, [], false)),
  position: optional(obj({ x: optional({ type: "number" }), y: optional({ type: "number" }) }, [], false)),
  origin: optional(str(2048)),
  methods: optional(array(str(12, 3), 6))
}, [], false);
const networkOptions = obj({
  method: optional(str(8, 3, "^(GET|HEAD|POST|PUT|PATCH|DELETE)$")),
  headers: optional(recordOfStrings),
  body: optional(union(str(1024 * 1024, 0), bytes, { type: "null" })),
  maxBytes: optional(int(1, 8 * 1024 * 1024)),
  cache: optional(bool)
}, [], false);
const idPattern = "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$";
const fsPath = str(512, 0,
  "^(?!.*//)(?!.*(?:^|/)\\.\\.?(/|$))(?!.*%(?:2f|5c))(?!.*\\\\)(?:/|/?[^/]+(?:/[^/]+)*)?$");
const appInventoryOptions = obj({
  offset: optional(int(0, 100000)),
  limit: optional(int(1, 48))
}, [], false);
const activityIntent = obj({
  appId: optional(str(64, 1, idPattern)),
  activityId: optional(str(64, 1, idPattern)),
  action: optional(str(128, 1, "^[a-zA-Z][a-zA-Z0-9._-]*$")),
  mimeType: optional(str(128, 3)),
  data: optional(cloneable)
}, [], false);
const documentId = str(36, 36, "^doc-[a-f0-9]{32}$");
const documentTarget = obj({
  appId: str(64, 1, idPattern), activityId: str(64, 1, idPattern),
  distribution: str(8, 4, "^(system|user)$"), ownerUid: str(64, 1, idPattern)
}, ["appId", "activityId", "distribution", "ownerUid"], false);
const designPopupId = str(64, 14, "^design-popup-[a-z0-9]+$");
const designOptions = obj({
  modal: optional(bool),
  placement: optional(str(16, 1, "^(center|top|bottom)$")),
  dismissOnEscape: optional(bool),
  dismissOnOutside: optional(bool),
  parentId: optional(designPopupId),
  anchorId: optional(str(160, 1, "^[a-zA-Z0-9._:-]+$"))
}, [], false);
const activityBounds = obj({
  x: { type: "number", min: -16384, max: 16384 },
  y: { type: "number", min: -16384, max: 16384 },
  width: { type: "number", min: 24, max: 4096 },
  height: { type: "number", min: 24, max: 4096 },
  viewportWidth: { type: "number", min: 1, max: 16384 },
  viewportHeight: { type: "number", min: 1, max: 16384 }
}, ["x", "y", "width", "height", "viewportWidth", "viewportHeight"], false);

const schemas = {
  "process.status": [],
  "process.reserveMemory": [int(1, 16 * 1024 * 1024), optional(str(64, 1, "^[a-zA-Z0-9._ -]+$"))],
  "process.releaseMemory": [str(64, 5, "^mem-[a-z0-9]+$")],
  "process.storeRenderObject": [cloneable],
  "process.readRenderObject": [str(64, 5, "^render-[a-z0-9]+$")],
  "process.releaseRenderObject": [str(64, 5, "^render-[a-z0-9]+$")],
  "process.spawn": [obj({
    name: str(96, 1),
    entryPath: str(512, 1, "^code/[a-zA-Z0-9._/-]+\\.js$"),
    args: optional(cloneable),
    resourceLimits: optional(obj({
      memoryBytes: optional(int(1024 * 1024, 512 * 1024 * 1024)),
      renderMemoryBytes: optional(int(256 * 1024, 128 * 1024 * 1024)),
      cpuBudgetMsPerSecond: optional(int(5, 950)),
      maxDepth: optional(int(1, 8))
    }, [], false))
  }, ["name", "entryPath"], false)],
  "process.startIndependent": [obj({
    name: str(96, 1),
    entryPath: str(512, 1, "^code/[a-zA-Z0-9._/-]+\\.js$"),
    args: optional(cloneable),
    resourceLimits: optional(obj({
      memoryBytes: optional(int(1024 * 1024, 512 * 1024 * 1024)),
      renderMemoryBytes: optional(int(256 * 1024, 128 * 1024 * 1024)),
      cpuBudgetMsPerSecond: optional(int(5, 950)),
      maxDepth: optional(int(1, 8))
    }, [], false))
  }, ["name", "entryPath"], false)],
  "process.signal": [str(64, 8, "^[a-zA-Z0-9._-]+$"), str(8, 6, "^(SIGTERM|SIGKILL|SIGINT|SIGHUP|SIGUSR1|SIGUSR2)$")],
  "process.exit": [optional(int(0, 255))],
  "process.heapAllocate": [int(1, 16 * 1024 * 1024), optional(obj({
    kind: optional(str(32, 1, "^[a-z][a-z0-9._-]*$"))
  }, [], false))],
  "process.heapWrite": [str(64, 6, "^heap-[a-z0-9]+$"), int(), bytes,],
  "process.heapRead": [str(64, 6, "^heap-[a-z0-9]+$"), optional(int()), optional(union({ type: "null" }, int(0, 1024 * 1024)))],
  "process.heapStoreObject": [cloneable, optional(obj({
    kind: optional(str(32, 1, "^[a-z][a-z0-9._-]*$"))
  }, [], false))],
  "process.heapLoadObject": [str(64, 6, "^heap-[a-z0-9]+$")],
  "process.heapRelease": [str(64, 6, "^heap-[a-z0-9]+$")],

  "layout.compute": [array(cloneable, 10000), optional(obj({
    availableWidth: { type: "number", min: 0 },
    minItemWidth: optional({ type: "number", min: 0.1, max: 10000 }),
    gap: optional({ type: "number", min: 0, max: 10000 })
  }, ["availableWidth"], false))],

  "animation.create": [cloneable],
  "animation.update": [str(96, 1, "^[A-Za-z0-9][A-Za-z0-9._:-]*$"), cloneable],
  "animation.remove": [str(96, 1, "^[A-Za-z0-9][A-Za-z0-9._:-]*$")],
  "animation.read": [str(96, 1, "^[A-Za-z0-9][A-Za-z0-9._:-]*$")],
  "animation.readAll": [],
  "animation.getSharedElementTransform": [obj({
    left: { type: "number" }, top: { type: "number" },
    width: { type: "number", min: 0.1 }, height: { type: "number", min: 0.1 }
  }, ["left", "top", "width", "height"], false),
  obj({
    left: { type: "number" }, top: { type: "number" },
    width: { type: "number", min: 0.1 }, height: { type: "number", min: 0.1 }
  }, ["left", "top", "width", "height"], false)],
  "animation.springKeyframes": [optional(obj({
    from: optional({ type: "number" }), to: optional({ type: "number" }),
    duration: optional({ type: "number", min: 1, max: 10000 }),
    stiffness: optional({ type: "number", min: 0.1, max: 10000 }),
    damping: optional({ type: "number", min: 0, max: 10000 }),
    mass: optional({ type: "number", min: 0.01, max: 10000 }),
    samples: optional(int(2, 256))
  }, [], false))],

  "vdom.publish": [str(64, 1, idPattern), cloneable],
  "vdom.patch": [str(64, 1, idPattern), array(cloneable, 512), optional(int(0))],
  "vdom.read": [str(64, 1, idPattern)],
  "vdom.readSource": [str(64, 1, idPattern)],
  "vdom.readState": [str(64, 1, idPattern)],

  "cache.digest": [union(str(1024 * 1024, 0), bytes)],
  "cache.put": [str(256), union(str(1024 * 1024, 0), bytes)],
  "cache.get": [str(256)],
  "cache.status": [],

  "apps.list": [optional(appInventoryOptions)],
  "defaults.get": [str(32, 1, "^[a-z][a-z0-9._-]{0,31}$")],
  "ux.getTemplates": [],
  "ux.resolveLayout": [cloneable],
  "ux.resolveScreenSequence": [cloneable],
  "ux.resolveBackgroundScreen": [cloneable],
  "ux.resolveFab": [cloneable],

  "router.list": [],
  "router.status": [],
  "router.detach": [str(128), optional(str(64))],
  "router.process": [str(128), cloneable],
  "router.processMap": [str(128), cloneable],
  "router.visualGraphRead": [],
  "router.visualGraphCommit": [graph, int()],
  "router.toolboxNodes": [],
  "router.registerToolboxNodes": [array(cloneable, 128)],
  "router.registerNode": [cloneable],
  "router.unregisterNode": [str(64, 2, idPattern)],
  "router.unregisterToolboxNode": [str(64, 2, idPattern)],
  "router.unregisterGraphHandler": [str(64, 2, idPattern)],
  "router.detachPipelineNode": [str(128), str(64, 2, idPattern)],
  "router.executeGraph": [
    optional(union({ type: "null" }, str(128), graph)),
    optional(obj({}, [], true)),
    optional(obj({ scopeId: optional(str(128)) }, [], false))
  ],

  "activities.startActivity": [activityIntent],
  "activities.finishActivity": [optional(cloneable)],
  "activities.back": [],
  "activities.embedActivity": [activityIntent, str(80, 1, "^[a-zA-Z0-9._-]+$"), activityBounds],
  "activities.updateEmbeddedSurface": [str(64, 1, "^surface-[0-9]+$"), activityBounds],
  "activities.unembedActivity": [str(64, 1, "^surface-[0-9]+$")],

  "ux.openPopup": [cloneable, optional(designOptions)],
  "ux.openDialog": [cloneable, optional(designOptions)],
  "ux.updatePopup": [designPopupId, cloneable],
  "ux.closePopup": [designPopupId],

  "policy.request": [str(128), optional(scope), optional(obj({
    presentation: optional(str(16, 1, "^(window|fullscreen)$"))
  }, [], false))],
  "policy.ensure": [str(128), optional(scope), optional(obj({
    timeoutMs: optional(int(1000, 300000)),
    pollMs: optional(int(50, 1000)),
    presentation: optional(str(16, 1, "^(window|fullscreen)$"))
  }, [], false))],
  "policy.check": [str(128), optional(scope)],
  "policy.revoke": [str(128)],

  "network.request": [str(2048, 1), optional(networkOptions)],
  "network.status": [],
  "network.detachHandler": [str(64, 2, idPattern)],

  "documents.open": [fsPath, documentTarget],
  "documents.readChunk": [documentId, int(0, 16 * 1024 * 1024), optional(int(1, 12 * 1024))],
  "documents.status": [documentId],
  "documents.beginWrite": [documentId, int(0, 16 * 1024 * 1024)],
  "documents.writeChunk": [documentId, int(0, 16 * 1024 * 1024), fsChunkBytes],
  "documents.abortWrite": [documentId],
  "documents.reset": [documentId],
  "documents.commit": [documentId],
  "documents.close": [documentId],

  "scopedStore.writeTemp": [str(81), union(str(1024 * 1024, 0), bytes)],
  "scopedStore.readTemp": [str(81)],
  "scopedStore.writeCache": [str(81), union(str(1024 * 1024, 0), bytes)],
  "scopedStore.readCache": [str(81)],

  "fs.readFile": [fsPath],
  "fs.writeFile": [fsPath, union(str(1024 * 1024, 0), bytes)],
  "fs.beginRead": [fsPath],
  "fs.readChunk": [str(64, 1), int(0, 16 * 1024 * 1024), int(1, 12 * 1024)],
  "fs.closeRead": [str(64, 1)],
  "fs.beginWrite": [fsPath, int(0, 16 * 1024 * 1024),
    optional(str(64, 64, "^[a-fA-F0-9]{64}$")),
    optional(str(67, 67, "^v1:[a-fA-F0-9]{64}$"))],
  "fs.writeChunk": [str(64, 1), int(0, 16 * 1024 * 1024), fsChunkBytes],
  "fs.commitWrite": [str(64, 1)],
  "fs.abortWrite": [str(64, 1)],
  "fs.unlink": [fsPath],
  "fs.rename": [fsPath, fsPath],
  "fs.list": [optional(fsPath)],
  "fs.stat": [optional(fsPath)],
  "fs.lstat": [optional(fsPath)],
  "fs.mkdir": [fsPath, optional(obj({ recursive: optional(bool) }, [], false))],
  "fs.rmdir": [fsPath],
  "fs.symlink": [fsPath, fsPath],
  "fs.readlink": [fsPath],
  "fs.mkfifo": [fsPath],
  "fs.fsync": [optional(fsPath)],

  "kernel.router.list": [],
  "kernel.router.status": [],
  "kernel.router.detach": [str(128), optional(str(64))],
  "kernel.router.process": [str(128), cloneable],
  "kernel.router.processMap": [str(128), cloneable],
  "kernel.router.visualGraphRead": [],
  "kernel.router.visualGraphCommit": [graph, int()],
  "kernel.router.toolboxNodes": [],
  "kernel.router.registerToolboxNodes": [array(cloneable, 128)],
  "kernel.router.registerNode": [cloneable],
  "kernel.router.unregisterNode": [str(64, 2, idPattern)],
  "kernel.router.unregisterToolboxNode": [str(64, 2, idPattern)],
  "kernel.router.unregisterGraphHandler": [str(64, 2, idPattern)],
  "kernel.router.detachPipelineNode": [str(128), str(64, 2, idPattern)],
  "kernel.router.executeGraph": [
    optional(union({ type: "null" }, str(128), graph)),
    optional(obj({}, [], true)),
    optional(obj({ scopeId: optional(str(128)) }, [], false))
  ],

  "kernel.objects.get": [str(16, 1), str(128), optional(str(128))],
  "kernel.objects.set": [str(16, 1), str(128), cloneable, optional(str(128))],
  "kernel.objects.delete": [str(16, 1), str(128), optional(str(128))]
};

export const APPLICATION_RPC_SCHEMAS = Object.freeze(
  Object.fromEntries(Object.entries(schemas).map(([key, value]) => [key, Object.freeze(value)]))
);

export const APPLICATION_RPC_SESSION_METHODS = Object.freeze(new Set([
  "apps.list", "defaults.get", "ux.getTemplates", "ux.resolveLayout", "ux.resolveScreenSequence",
  "ux.resolveBackgroundScreen", "ux.resolveFab",
  "animation.create", "animation.update", "animation.remove", "animation.read", "animation.readAll",
  "process.status", "process.reserveMemory", "process.releaseMemory",
  "process.storeRenderObject", "process.readRenderObject", "process.releaseRenderObject",
  "process.spawn", "process.startIndependent", "process.signal", "process.exit",
  "process.heapAllocate", "process.heapWrite", "process.heapRead",
  "process.heapStoreObject", "process.heapLoadObject", "process.heapRelease",
  "vdom.publish", "vdom.patch", "vdom.read", "vdom.readSource", "vdom.readState",
  "router.detach", "router.process", "router.processMap",
  "router.visualGraphRead", "router.visualGraphCommit", "router.toolboxNodes",
  "router.registerToolboxNodes", "router.registerNode", "router.unregisterNode", "router.unregisterToolboxNode", "router.unregisterGraphHandler",
  "router.detachPipelineNode", "router.executeGraph",
  "activities.startActivity", "activities.finishActivity", "activities.back", "activities.embedActivity",
  "activities.updateEmbeddedSurface", "activities.unembedActivity",
  "ux.openPopup", "ux.openDialog", "ux.updatePopup", "ux.closePopup",
  "policy.request", "policy.ensure", "policy.check", "policy.revoke",
  "network.request", "network.detachHandler",
  "documents.open", "documents.readChunk", "documents.status", "documents.beginWrite", "documents.writeChunk",
  "documents.abortWrite", "documents.reset", "documents.commit", "documents.close",
  "scopedStore.writeTemp", "scopedStore.readTemp",
  "scopedStore.writeCache", "scopedStore.readCache",
  "fs.readFile", "fs.writeFile", "fs.beginRead", "fs.readChunk", "fs.closeRead",
  "fs.beginWrite", "fs.writeChunk", "fs.commitWrite", "fs.abortWrite", "fs.unlink", "fs.rename", "fs.list",
  "fs.stat", "fs.lstat", "fs.mkdir", "fs.rmdir", "fs.symlink",
  "fs.readlink", "fs.mkfifo", "fs.fsync",
  "kernel.router.detach", "kernel.router.process", "kernel.router.processMap",
  "kernel.router.visualGraphRead", "kernel.router.visualGraphCommit",
  "kernel.router.toolboxNodes", "kernel.router.registerToolboxNodes",
  "kernel.router.registerNode", "kernel.router.unregisterNode", "kernel.router.unregisterToolboxNode",
  "kernel.router.unregisterGraphHandler", "kernel.router.detachPipelineNode",
  "kernel.router.executeGraph",
  "kernel.objects.get", "kernel.objects.set", "kernel.objects.delete"
]));

function fail(path, expected) {
  const error = new TypeError(path + " must be " + expected);
  error.code = "EINVAL";
  throw error;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateCloneable(value, path, limits, state, depth = 0) {
  if (++state.entries > limits.maxEntries) fail(path, "within the object-entry limit");
  if (depth > limits.maxDepth) fail(path, "within the nesting-depth limit");
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    state.bytes += typeof value === "string" ? new TextEncoder().encode(value).byteLength : 1;
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(path, "a finite number");
    state.bytes += 8;
    return;
  }
  if (value instanceof Uint8Array || value instanceof Float32Array ||
      value instanceof Int8Array || value instanceof Uint16Array ||
      value instanceof Int16Array || value instanceof Uint32Array ||
      value instanceof Int32Array || value instanceof Float64Array) {
    state.bytes += value.byteLength;
    if (value.byteLength > 1024 * 1024) fail(path, "a typed array no larger than 1 MiB");
    return;
  }
  if (value instanceof ArrayBuffer) {
    state.bytes += value.byteLength;
    if (value.byteLength > 1024 * 1024) fail(path, "an ArrayBuffer no larger than 1 MiB");
    return;
  }
  if (typeof value !== "object") fail(path, "structured-clone-safe JSON data");
  if (state.seen.has(value)) fail(path, "acyclic data");
  state.seen.add(value);
  if (Array.isArray(value)) {
    if (value.length > 10000) fail(path, "an array no larger than 10000 items");
    for (let i = 0; i < value.length; i += 1) validateCloneable(value[i], path + "[" + i + "]", limits, state, depth + 1);
  } else {
    if (!isPlainObject(value)) fail(path, "a plain object");
    const keys = Object.keys(value);
    if (keys.length > 1000) fail(path, "an object no larger than 1000 keys");
    for (const key of keys) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") fail(path + "." + key, "a safe property name");
      state.bytes += key.length;
      validateCloneable(value[key], path + "." + key, limits, state, depth + 1);
    }
  }
  state.seen.delete(value);
}

function validateValue(value, schema, path) {
  if (schema.type === "union") {
    for (const variant of schema.anyOf) {
      try { validateValue(value, variant, path); return; } catch {}
    }
    fail(path, "one of the allowed value types");
  }
  if (schema.type === "null") {
    if (value !== null) fail(path, "null");
    return;
  }
  if (value === undefined) fail(path, "a supplied value");
  switch (schema.type) {
    case "string":
      if (typeof value !== "string" || value.length < (schema.minLength ?? 0) ||
          value.length > (schema.maxLength ?? Infinity) ||
          (schema.pattern && !new RegExp(schema.pattern).test(value))) fail(path, "a valid string");
      return;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value) ||
          (schema.min !== undefined && value < schema.min) ||
          (schema.max !== undefined && value > schema.max)) fail(path, "a finite number in range");
      return;
    case "integer":
      if (!Number.isSafeInteger(value) || value < schema.min || value > schema.max) fail(path, "an integer in range");
      return;
    case "boolean":
      if (typeof value !== "boolean") fail(path, "a boolean");
      return;
    case "bytes":
      if (!(value instanceof Uint8Array) && !(value instanceof ArrayBuffer)) fail(path, "Uint8Array or ArrayBuffer");
      if (value.byteLength > schema.maxBytes) fail(path, "a byte buffer within the size limit");
      return;
    case "array":
      if (!Array.isArray(value) || value.length > schema.maxItems) fail(path, "an array within the item limit");
      value.forEach((item, index) => validateValue(item, schema.items, path + "[" + index + "]"));
      return;
    case "object": {
      if (!isPlainObject(value)) fail(path, "a plain object");
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key)) fail(path + "." + key, "a required property");
      }
      for (const [key, item] of Object.entries(value)) {
        const child = schema.properties[key];
        if (!child && schema.additionalProperties === false) fail(path + "." + key, "a declared property");
        const valueSchema = child || (schema.additionalProperties === true ? cloneable : schema.additionalProperties);
        validateValue(item, valueSchema, path + "." + key);
      }
      return;
    }
    case "cloneable":
      validateCloneable(value, path, schema, { entries: 0, bytes: 0, seen: new WeakSet() });
      return;
    default:
      throw new TypeError("Unknown application RPC schema type: " + schema.type);
  }
}

export function validateApplicationRpcArguments(moduleName, methodName, args) {
  const key = moduleName + "." + methodName;
  const schema = APPLICATION_RPC_SCHEMAS[key];
  if (!schema) {
    const error = new Error("No application RPC schema is registered for " + key);
    error.code = "EACCES";
    throw error;
  }
  if (!Array.isArray(args)) fail("args", "an argument array");
  const requiredCount = schema.filter(item => !item.optional).length;
  if (args.length < requiredCount || args.length > schema.length) {
    fail("args", "exactly " + schema.length + " arguments, at least " + requiredCount + " required");
  }
  schema.forEach((item, index) => {
    if (index >= args.length) {
      if (!item.optional) fail("args[" + index + "]", "a required argument");
      return;
    }
    validateValue(args[index], item, "args[" + index + "]");
  });
  const state = { entries: 0, bytes: 0, seen: new WeakSet() };
  validateCloneable(args, "args", { maxDepth: 32, maxEntries: 20000 }, state);
  if (state.bytes > 1024 * 1024) {
    const error = new Error("Application RPC payload exceeds 1 MiB");
    error.code = "EFBIG";
    throw error;
  }
  return true;
}