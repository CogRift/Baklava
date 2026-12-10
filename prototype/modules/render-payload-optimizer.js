const FORMAT = "baklava.semantic-render.v1";
import { encodeRtosEnvelope } from "./rtos-wire-format.js?v=0.9.11";

const encoder = new TextEncoder();
const MAX_MEASURED_ENVELOPE_BYTES = 8 * 1024 * 1024;
const MAX_NODES = 5000;
const MAX_DEPTH = 48;
const MIN_INPUT_BYTES = 8 * 1024;

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function stableValue(value, seen = new WeakSet(), depth = 0) {
  if (depth > MAX_DEPTH) throw new RangeError("Semantic render props exceed the nesting limit");
  if (value === undefined) return "u";
  if (value === null) return "null";
  if (typeof value === "string") return "s" + JSON.stringify(value);
  if (typeof value === "boolean") return value ? "b1" : "b0";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Semantic render props must contain finite numbers");
    return "n" + String(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError("Semantic render props cannot contain cycles");
    seen.add(value);
    const result = "a[" + value.map(item => stableValue(item, seen, depth + 1)).join(",") + "]";
    seen.delete(value);
    return result;
  }
  if (isRecord(value)) {
    if (seen.has(value)) throw new TypeError("Semantic render props cannot contain cycles");
    seen.add(value);
    const keys = Object.keys(value).sort();
    const result = "o{" + keys.map(key => JSON.stringify(key) + ":" +
      stableValue(value[key], seen, depth + 1)).join(",") + "}";
    seen.delete(value);
    return result;
  }
  throw new TypeError("Semantic render props must be structured-clone data");
}

function cloneProps(props) {
  return structuredClone(props);
}

/**
 * Lossless, render-only VDOM transport compaction. Identical semantic subtrees
 * are interned once; similar siblings share immutable component/prop templates
 * while per-instance property deltas and child references remain explicit.
 * The original tree is kept by the UI owner for rerenders and event state.
 */
export function optimizeSemanticRenderPayload(tree, {
  minInputBytes = MIN_INPUT_BYTES,
  minSavingsBytes = 128,
  minSavingsRatio = 0.02
} = {}) {
  let originalJson;
  try { originalJson = JSON.stringify(tree); }
  catch (error) {
    throw Object.assign(new TypeError("Semantic render tree is not serializable: " +
      String(error?.message || error)), { code: "EINVAL" });
  }
  if (typeof originalJson !== "string") {
    throw Object.assign(new TypeError("Semantic render tree must be a JSON value"), { code: "EINVAL" });
  }
  let originalBytes = encoder.encode(originalJson).byteLength;
  try {
    originalBytes = encoder.encode(encodeRtosEnvelope(tree, MAX_MEASURED_ENVELOPE_BYTES)).byteLength;
  } catch (error) {
    return {
      payload: tree,
      stats: Object.freeze({ ...baseStats, sourceBytes: originalBytes, payloadBytes: originalBytes })
    };
  }
  const baseStats = {
    format: "semantic-vdom",
    sourceBytes: originalBytes,
    payloadBytes: originalBytes,
    savedBytes: 0,
    nodeCount: 0,
    uniqueNodeCount: 0,
    sharedSubtrees: 0,
    templates: 0,
    optimized: false,
    rasterizedNodes: 0
  };
  if (originalBytes < minInputBytes || !isRecord(tree) || tree.kind !== "component") {
    return { payload: tree, stats: Object.freeze(baseStats) };
  }

  const nodes = [];
  const interned = new Map();
  const active = new WeakSet();
  let nodeCount = 0;
  let sharedSubtrees = 0;

  function collect(node, depth) {
    if (depth > MAX_DEPTH) throw new RangeError("Semantic render tree exceeds the nesting limit");
    if (++nodeCount > MAX_NODES) throw new RangeError("Semantic render tree exceeds the node limit");
    if (!isRecord(node) || node.kind !== "component" || typeof node.component !== "string" ||
        !isRecord(node.props || {}) || !Array.isArray(node.children || [])) {
      throw new TypeError("Semantic render tree contains an invalid component node");
    }
    if (Object.keys(node).some(key => !["kind", "component", "props", "children"].includes(key))) {
      throw new TypeError("Semantic render tree contains unsupported node fields");
    }
    if (active.has(node)) throw new TypeError("Semantic render tree cannot contain cycles");
    active.add(node);
    const props = node.props || {};
    const children = (node.children || []).map(child => collect(child, depth + 1));
    const propsKey = stableValue(props);
    const signature = JSON.stringify([node.component, propsKey, children]);
    active.delete(node);
    const existing = interned.get(signature);
    if (existing !== undefined) {
      sharedSubtrees++;
      return existing;
    }
    const id = nodes.length;
    interned.set(signature, id);
    nodes.push({ component: node.component, props: cloneProps(props), children });
    return id;
  }

  let root;
  try { root = collect(tree, 0); }
  catch (error) {
    // Unsupported custom data remains on the ordinary, fully validated RTOS
    // path. The optimizer must never mutate or silently drop app-supplied data.
    return { payload: tree, stats: Object.freeze({ ...baseStats, nodeCount }) };
  }

  const groups = new Map();
  for (let id = 0; id < nodes.length; id++) {
    const item = nodes[id];
    const keys = Object.keys(item.props).sort();
    const groupKey = JSON.stringify([item.component, keys]);
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(id);
  }

  const templates = [];
  const templateForNode = new Map();
  const patches = new Map();
  for (const ids of groups.values()) {
    if (ids.length < 3) continue;
    const first = nodes[ids[0]];
    const keys = Object.keys(first.props);
    const shared = {};
    for (const key of keys) {
      const signature = stableValue(first.props[key]);
      if (ids.every(id => stableValue(nodes[id].props[key]) === signature)) {
        shared[key] = cloneProps({ value: first.props[key] }).value;
      }
    }
    if (!Object.keys(shared).length) continue;
    const templateId = templates.length;
    templates.push({ component: first.component, props: shared });
    for (const id of ids) {
      const patch = {};
      for (const [key, value] of Object.entries(nodes[id].props)) {
        if (!Object.hasOwn(shared, key)) patch[key] = cloneProps({ value }).value;
      }
      templateForNode.set(id, templateId);
      patches.set(id, patch);
    }
  }

  const packedNodes = nodes.map((item, id) => {
    const templateId = templateForNode.get(id);
    if (templateId !== undefined) {
      return { t: templateId, p: patches.get(id), c: item.children };
    }
    return { n: item.component, p: item.props, c: item.children };
  });
  const payload = {
    __baklavaSemanticRender: FORMAT,
    root,
    templates,
    nodes: packedNodes
  };
  const packedJson = JSON.stringify(payload);
  let payloadBytes;
  try {
    payloadBytes = encoder.encode(encodeRtosEnvelope(payload, MAX_MEASURED_ENVELOPE_BYTES)).byteLength;
  } catch {
    return {
      payload: tree,
      stats: Object.freeze({ ...baseStats, sourceBytes: originalBytes, payloadBytes: originalBytes,
        nodeCount, uniqueNodeCount: nodes.length, sharedSubtrees, templates: 0 })
    };
  }
  const requiredSavings = Math.max(minSavingsBytes, Math.ceil(originalBytes * minSavingsRatio));
  if (payloadBytes + requiredSavings >= originalBytes) {
    return {
      payload: tree,
      stats: Object.freeze({
        ...baseStats, nodeCount, uniqueNodeCount: nodes.length,
        sharedSubtrees, templates: 0
      })
    };
  }

  return {
    payload,
    stats: Object.freeze({
      format: "semantic-vdom-interned-v1",
      sourceBytes: originalBytes,
      payloadBytes,
      savedBytes: originalBytes - payloadBytes,
      nodeCount,
      uniqueNodeCount: nodes.length,
      sharedSubtrees,
      templates: templates.length,
      optimized: true,
      rasterizedNodes: 0
    })
  };
}

/** Rebuild the exact semantic component tree before Renderer sees the payload. */
export function expandSemanticRenderPayload(value, {
  maxNodes = MAX_NODES,
  maxDepth = MAX_DEPTH
} = {}) {
  if (!isRecord(value) || value.__baklavaSemanticRender !== FORMAT) return value;
  if (!Array.isArray(value.nodes) || !Array.isArray(value.templates) ||
      !Number.isSafeInteger(value.root) || value.nodes.length < 1 ||
      value.nodes.length > maxNodes || value.templates.length > value.nodes.length ||
      value.root < 0 || value.root >= value.nodes.length) {
    throw Object.assign(new Error("Optimized semantic render payload is malformed"), { code: "EINVAL" });
  }
  let expanded = 0;
  const active = new Set();
  function build(id, depth) {
    if (depth > maxDepth || ++expanded > maxNodes || !Number.isSafeInteger(id) ||
        id < 0 || id >= value.nodes.length || active.has(id)) {
      throw Object.assign(new Error("Optimized semantic render references are invalid"), { code: "E2BIG" });
    }
    active.add(id);
    const record = value.nodes[id];
    if (!isRecord(record) || !Array.isArray(record.c)) {
      throw Object.assign(new Error("Optimized semantic render node is malformed"), { code: "EINVAL" });
    }
    let component;
    let props;
    if (Number.isSafeInteger(record.t)) {
      const template = value.templates[record.t];
      if (!isRecord(template) || typeof template.component !== "string" ||
          !isRecord(template.props) || !isRecord(record.p)) {
        throw Object.assign(new Error("Optimized semantic render template is malformed"), { code: "EINVAL" });
      }
      component = template.component;
      props = { ...cloneProps(template.props), ...cloneProps(record.p) };
    } else {
      if (typeof record.n !== "string" || !isRecord(record.p)) {
        throw Object.assign(new Error("Optimized semantic render component is malformed"), { code: "EINVAL" });
      }
      component = record.n;
      props = cloneProps(record.p);
    }
    const children = record.c.map(childId => build(childId, depth + 1));
    active.delete(id);
    return { kind: "component", component, props, children };
  }
  return build(value.root, 0);
}
