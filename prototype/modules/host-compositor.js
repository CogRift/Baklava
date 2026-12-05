const PROTOCOL = "baklava.compositor.v1";
const SVG_NS = "http://www.w3.org/2000/svg";
const SAFE_TAGS = new Set([
  "main", "section", "article", "header", "footer", "nav", "div", "p", "span",
  "strong", "small", "em", "code", "pre", "button", "input", "select", "option",
  "label", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td",
  "h1", "h2", "h3", "svg", "polyline", "line", "path", "circle"
]);
const SVG_TAGS = new Set(["svg", "polyline", "line", "path", "circle"]);
const SAFE_EVENTS = new Set(["click", "input", "change", "submit", "keydown"]);
const SAFE_ATTRIBUTES = new Set([
  "id", "class", "role", "title", "type", "value", "placeholder",
  "disabled", "checked", "selected", "scope", "colSpan", "rowSpan",
  "viewBox", "width", "height", "points", "fill", "stroke", "strokeWidth",
  "strokeLinecap", "strokeLinejoin", "opacity", "xmlns", "autocomplete",
  "name", "min", "max", "step", "open", "multiple", "x1", "y1", "x2", "y2"
]);
const MAX_NODES = 5000;
const MAX_DEPTH = 48;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_ATTRIBUTES = 24;
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const SAFE_CLASS = /^[A-Za-z0-9 _-]{0,512}$/;
const SAFE_ACTION = /^[a-z][a-z0-9._:-]{0,63}$/;

function compositorError(code, message) {
  return Object.assign(new Error(message), { code });
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeAttributeName(name) {
  return ({
    colSpan: "colspan",
    rowSpan: "rowspan",
    viewBox: "viewBox",
    strokeWidth: "stroke-width",
    strokeLinecap: "stroke-linecap",
    strokeLinejoin: "stroke-linejoin"
  })[name] || name;
}

export function validateHostVdomTree(tree, {
  maxNodes = MAX_NODES,
  maxDepth = MAX_DEPTH,
  maxTextBytes = MAX_TEXT_BYTES
} = {}) {
  const budget = { nodes: 0, textBytes: 0 };
  const normalize = (value, depth, siblingKeys) => {
    if (depth > maxDepth) throw compositorError("E2BIG", "VDOM nesting limit exceeded");
    budget.nodes += 1;
    if (budget.nodes > maxNodes) throw compositorError("E2BIG", "VDOM node limit exceeded");
    if (typeof value === "string" || typeof value === "number") {
      const text = String(value);
      budget.textBytes += new TextEncoder().encode(text).byteLength;
      if (budget.textBytes > maxTextBytes) throw compositorError("EFBIG", "VDOM text budget exceeded");
      return Object.freeze({ text });
    }
    if (!isRecord(value)) throw compositorError("EINVAL", "VDOM nodes must be objects or text values");
    if (typeof value.text === "string" && value.tag === undefined) {
      budget.textBytes += new TextEncoder().encode(value.text).byteLength;
      if (budget.textBytes > maxTextBytes) throw compositorError("EFBIG", "VDOM text budget exceeded");
      return Object.freeze({ text: value.text });
    }
    if (typeof value.tag !== "string" || !SAFE_TAGS.has(value.tag)) {
      throw compositorError("EACCES", "VDOM contains an unsupported element");
    }
    const key = value.key == null ? null : String(value.key);
    if (key !== null) {
      if (!SAFE_KEY.test(key)) throw compositorError("EINVAL", "VDOM key is invalid");
      if (siblingKeys.has(key)) throw compositorError("EEXIST", "VDOM sibling keys must be unique");
      siblingKeys.add(key);
    }
    const sourceAttrs = value.attrs ?? {};
    if (!isRecord(sourceAttrs) || Object.keys(sourceAttrs).length > MAX_ATTRIBUTES) {
      throw compositorError("EINVAL", "VDOM attributes are malformed or exceed the limit");
    }
    const attrs = {};
    for (const [name, raw] of Object.entries(sourceAttrs)) {
      if (name.length > 64 || /^on/i.test(name) || name.toLowerCase() === "srcdoc" ||
          name === "style" || name.startsWith("data-baklava-")) {
        throw compositorError("EACCES", "Active or reserved VDOM attributes are forbidden");
      }
      const customData = /^data-[a-z0-9-]{1,48}$/.test(name);
      const aria = /^aria-[a-z0-9-]{1,48}$/.test(name);
      if (!SAFE_ATTRIBUTES.has(name) && !customData && !aria) {
        throw compositorError("EACCES", "VDOM attribute is not allowlisted: " + name);
      }
      if (raw !== null && typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
        throw compositorError("EINVAL", "VDOM attribute values must be scalar");
      }
      if (typeof raw === "string" && raw.length > 2048) {
        throw compositorError("E2BIG", "VDOM attribute value is too large");
      }
      if (name === "class" && (typeof raw !== "string" || !SAFE_CLASS.test(raw))) {
        throw compositorError("EINVAL", "VDOM class value is invalid");
      }
      if (name === "id" && (typeof raw !== "string" || !SAFE_KEY.test(raw))) {
        throw compositorError("EINVAL", "VDOM id is invalid");
      }
      attrs[name] = raw;
    }
    const sourceEvents = value.on ?? {};
    if (!isRecord(sourceEvents) || Object.keys(sourceEvents).length > 8) {
      throw compositorError("EINVAL", "VDOM event map is malformed");
    }
    const on = {};
    for (const [eventName, action] of Object.entries(sourceEvents)) {
      if (!SAFE_EVENTS.has(eventName) || typeof action !== "string" || !SAFE_ACTION.test(action)) {
        throw compositorError("EACCES", "VDOM event binding is invalid");
      }
      on[eventName] = action;
    }
    const sourceChildren = value.children ?? [];
    if (!Array.isArray(sourceChildren) || sourceChildren.length > maxNodes) {
      throw compositorError("EINVAL", "VDOM children must be a bounded array");
    }
    const keys = new Set();
    const children = sourceChildren.map(child => normalize(child, depth + 1, keys));
    if (value.text !== undefined) {
      throw compositorError("EINVAL", "Element text must be represented by a text child");
    }
    return Object.freeze({
      tag: value.tag,
      key,
      attrs: Object.freeze(attrs),
      on: Object.freeze(on),
      children: Object.freeze(children)
    });
  };
  const normalized = normalize(tree, 0, new Set());
  if (!normalized.tag) throw compositorError("EINVAL", "Compositor root must be an element");
  return Object.freeze({
    tree: normalized,
    stats: Object.freeze({ nodes: budget.nodes, textBytes: budget.textBytes })
  });
}

function setAttribute(element, name, value) {
  const attr = normalizeAttributeName(name);
  if (value === null || value === undefined || value === false) {
    element.removeAttribute(attr);
    if (name === "value" && "value" in element) element.value = "";
    if (name === "checked" && "checked" in element) element.checked = false;
    return;
  }
  if (value === true) {
    element.setAttribute(attr, "");
    if (name in element && typeof element[name] === "boolean") element[name] = true;
    return;
  }
  const normalized = String(value);
  element.setAttribute(attr, normalized);
  if (name === "value" && "value" in element && element.value !== normalized) element.value = normalized;
  else if (name === "checked" && "checked" in element) element.checked = normalized === "true";
  else if (name === "selected" && "selected" in element) element.selected = normalized === "true";
}

function compatibleNode(dom, previous, next) {
  if (!dom || !previous || !next) return false;
  if (Boolean(previous.tag) !== Boolean(next.tag)) return false;
  if (!previous.tag) return true;
  return previous.tag === next.tag;
}

function createDomNode(documentRef, vnode, metadata) {
  if (!vnode.tag) {
    const node = documentRef.createTextNode(vnode.text);
    metadata.set(node, { vnode, events: {} });
    return node;
  }
  const element = SVG_TAGS.has(vnode.tag)
    ? documentRef.createElementNS(SVG_NS, vnode.tag)
    : documentRef.createElement(vnode.tag);
  for (const [name, value] of Object.entries(vnode.attrs)) setAttribute(element, name, value);
  metadata.set(element, { vnode, events: vnode.on });
  for (const child of vnode.children) element.append(createDomNode(documentRef, child, metadata));
  return element;
}

function patchChildren(parent, previousChildren, nextChildren, documentRef, metadata) {
  const oldDom = [...parent.childNodes];
  const oldByKey = new Map();
  oldDom.forEach((dom, index) => {
    const vnode = metadata.get(dom)?.vnode;
    if (vnode?.key) oldByKey.set(vnode.key, { dom, vnode, index });
  });
  const used = new Set();
  const nextDom = [];
  let keylessCursor = 0;
  for (let index = 0; index < nextChildren.length; index += 1) {
    const next = nextChildren[index];
    let candidate = next.key ? oldByKey.get(next.key) : null;
    if (candidate && used.has(candidate.dom)) candidate = null;
    if (!candidate && !next.key) {
      while (keylessCursor < oldDom.length) {
        const dom = oldDom[keylessCursor++];
        if (used.has(dom)) continue;
        const vnode = metadata.get(dom)?.vnode;
        if (!vnode?.key && compatibleNode(dom, vnode, next)) {
          candidate = { dom, vnode };
          break;
        }
      }
    }
    let dom;
    if (candidate && compatibleNode(candidate.dom, candidate.vnode, next)) {
      used.add(candidate.dom);
      dom = patchDomNode(candidate.dom, candidate.vnode, next, documentRef, metadata);
    } else {
      dom = createDomNode(documentRef, next, metadata);
    }
    nextDom.push(dom);
  }

  let cursor = parent.firstChild;
  for (const dom of nextDom) {
    if (dom !== cursor) parent.insertBefore(dom, cursor);
    cursor = dom.nextSibling;
  }
  const retained = new Set(nextDom);
  for (const dom of oldDom) {
    if (!retained.has(dom) && dom.parentNode === parent) parent.removeChild(dom);
  }
  return nextDom;
}

function patchDomNode(dom, previous, next, documentRef, metadata) {
  if (!next.tag) {
    if (dom.nodeValue !== next.text) dom.nodeValue = next.text;
    metadata.set(dom, { vnode: next, events: {} });
    return dom;
  }
  const previousAttrs = previous.attrs || {};
  for (const name of Object.keys(previousAttrs)) {
    if (!Object.hasOwn(next.attrs, name)) setAttribute(dom, name, null);
  }
  for (const [name, value] of Object.entries(next.attrs)) setAttribute(dom, name, value);
  metadata.set(dom, { vnode: next, events: next.on });
  patchChildren(dom, previous.children || [], next.children, documentRef, metadata);
  return dom;
}

export function createHostCompositor(root, {
  documentRef = root?.ownerDocument || globalThis.document,
  onEvent = () => {},
  maxNodes = MAX_NODES,
  maxDepth = MAX_DEPTH,
  maxTextBytes = MAX_TEXT_BYTES
} = {}) {
  if (!root || !documentRef || typeof onEvent !== "function") {
    throw new TypeError("Host Compositor root, document and event callback are required");
  }
  const metadata = new WeakMap();
  const eventListeners = new Map();
  let revision = 0;
  let disposed = false;
  let latestStats = Object.freeze({ nodes: 0, textBytes: 0 });

  const dispatch = event => {
    if (disposed || !root.contains?.(event.target)) return;
    let element = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
    while (element && element !== root) {
      const events = metadata.get(element)?.events;
      const action = events?.[event.type];
      if (action) {
        const target = event.target?.closest?.("input,select,textarea,button") || element;
        const value = target?.getAttribute?.("data-value") ?? target?.value ?? null;
        const payload = {
          type: "COMPOSITOR_EVENT",
          protocol: PROTOCOL,
          revision,
          action,
          nodeId: metadata.get(element)?.vnode?.attrs?.id || metadata.get(element)?.vnode?.key || null,
          eventType: event.type,
          payload: {
            value: typeof value === "string" && value.length <= 2048 ? value : null,
            checked: typeof target?.checked === "boolean" ? target.checked : null,
            key: typeof event.key === "string" ? event.key.slice(0, 32) : null
          }
        };
        try { Promise.resolve(onEvent(payload)).catch(() => {}); } catch {}
        if (event.type === "submit") event.preventDefault?.();
        return;
      }
      element = element.parentElement;
    }
  };

  for (const eventName of SAFE_EVENTS) {
    const listener = event => dispatch(event);
    eventListeners.set(eventName, listener);
    root.addEventListener(eventName, listener);
  }

  return Object.freeze({
    commit(transaction) {
      if (disposed) throw compositorError("ESTALE", "Compositor surface is disposed");
      if (!isRecord(transaction) || !Number.isSafeInteger(transaction.revision) ||
          !Number.isSafeInteger(transaction.baseRevision) ||
          transaction.revision !== revision + 1 || transaction.baseRevision !== revision) {
        throw compositorError("ESTALE", "Compositor transaction revision does not match the current surface");
      }
      const normalized = validateHostVdomTree(transaction.tree, { maxNodes, maxDepth, maxTextBytes });
      const previous = metadata.get(root.firstChild)?.vnode || null;
      const current = root.firstChild;
      if (!current) {
        root.append(createDomNode(documentRef, normalized.tree, metadata));
      } else if (compatibleNode(current, previous, normalized.tree)) {
        patchDomNode(current, previous, normalized.tree, documentRef, metadata);
      } else {
        const replacement = createDomNode(documentRef, normalized.tree, metadata);
        root.replaceChild(replacement, current);
      }
      for (const sibling of [...root.childNodes]) {
        if (sibling !== root.firstChild) root.removeChild(sibling);
      }
      revision = transaction.revision;
      latestStats = normalized.stats;
      return Object.freeze({ revision, ...latestStats });
    },
    dispatch,
    dispose({ clear = true } = {}) {
      if (disposed) return false;
      disposed = true;
      for (const [eventName, listener] of eventListeners) root.removeEventListener(eventName, listener);
      eventListeners.clear();
      if (clear) root.replaceChildren();
      return true;
    },
    get revision() { return revision; },
    get stats() { return latestStats; },
    get disposed() { return disposed; }
  });
}

export const HOST_COMPOSITOR_PROTOCOL = PROTOCOL;
