import test from "node:test";
import assert from "node:assert/strict";
import {
  createHostCompositor,
  validateHostVdomTree,
  HOST_COMPOSITOR_PROTOCOL
} from "../modules/dom/host-compositor.js";

class FakeNode {
  constructor(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
    this.listeners = new Map();
    this.nodeValue = null;
  }

  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] || null;
  }

  append(...nodes) {
    for (const node of nodes) this.insertBefore(node, null);
  }

  insertBefore(node, reference) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const index = reference == null ? this.childNodes.length : this.childNodes.indexOf(reference);
    if (index < 0) throw new Error("Reference node is not a child");
    this.childNodes.splice(index, 0, node);
    node.parentNode = this;
    return node;
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index < 0) throw new Error("Node is not a child");
    this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  replaceChild(next, previous) {
    const index = this.childNodes.indexOf(previous);
    if (index < 0) throw new Error("Node is not a child");
    if (next.parentNode) next.parentNode.removeChild(next);
    this.childNodes[index] = next;
    next.parentNode = this;
    previous.parentNode = null;
    return previous;
  }

  replaceChildren(...nodes) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    this.append(...nodes);
  }

  contains(target) {
    if (this === target) return true;
    return this.childNodes.some(child => child.contains(target));
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event) {
    event.target ||= this;
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    return !event.defaultPrevented;
  }
}

class FakeElement extends FakeNode {
  constructor(tagName) {
    super(1, tagName.toUpperCase());
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    this.value = "";
    this.checked = false;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  closest(selector) {
    const tags = selector.split(",").map(value => value.trim().toUpperCase());
    let current = this;
    while (current?.nodeType === 1) {
      if (tags.includes(current.tagName)) return current;
      current = current.parentElement;
    }
    return null;
  }
}

class FakeDocument {
  createElement(tagName) {
    return new FakeElement(tagName);
  }

  createElementNS(_namespace, tagName) {
    return new FakeElement(tagName);
  }

  createTextNode(value) {
    const node = new FakeNode(3, "#text");
    node.nodeValue = String(value);
    return node;
  }
}

function tree(children = []) {
  return { tag: "main", key: "root", attrs: { class: "shell" }, children };
}

test("Host VDOM validator accepts bounded semantic HTML/SVG nodes and returns immutable statistics", () => {
  const validated = validateHostVdomTree(tree([
    { tag: "button", key: "refresh", attrs: { type: "button", "aria-label": "Refresh" },
      on: { click: "refresh" }, children: ["Refresh"] },
    { tag: "svg", key: "chart", attrs: { viewBox: "0 0 300 100" }, children: [
      { tag: "line", attrs: { x1: "0", y1: "10", x2: "300", y2: "10", stroke: "#fff" } }
    ] }
  ]));
  assert.equal(validated.tree.tag, "main");
  assert.ok(validated.stats.nodes >= 5);
  assert.ok(validated.stats.textBytes >= 7);
  assert.ok(Object.isFrozen(validated.tree));
  assert.equal(HOST_COMPOSITOR_PROTOCOL, "baklava.compositor.v1");
});

test("Host VDOM validator rejects executable tags, active attributes, inline styles and duplicate keys", () => {
  const invalidTrees = [
    tree([{ tag: "script", children: ["alert(1)"] }]),
    tree([{ tag: "div", attrs: { onclick: "alert(1)" } }]),
    tree([{ tag: "div", attrs: { srcdoc: "<script/>" } }]),
    tree([{ tag: "div", attrs: { style: "position:fixed" } }]),
    tree([{ tag: "div", attrs: { href: "javascript:alert(1)" } }]),
    tree([{ tag: "button", on: { click: "javascript:alert(1)" } }]),
    tree([{ tag: "span", key: "same" }, { tag: "span", key: "same" }])
  ];
  for (const value of invalidTrees) {
    assert.throws(() => validateHostVdomTree(value), error =>
      ["EACCES", "EINVAL", "EEXIST"].includes(error.code));
  }
});

test("Host VDOM validator enforces node, depth and text budgets", () => {
  assert.throws(() => validateHostVdomTree(tree(["x", "y"]), { maxNodes: 2 }),
    error => error.code === "E2BIG");
  let nested = "leaf";
  for (let index = 0; index < 5; index += 1) nested = { tag: "div", children: [nested] };
  assert.throws(() => validateHostVdomTree(tree([nested]), { maxDepth: 3 }),
    error => error.code === "E2BIG");
  assert.throws(() => validateHostVdomTree(tree(["x".repeat(20)]), { maxTextBytes: 4 }),
    error => error.code === "EFBIG");
});

test("Host Compositor applies keyed reconciliation, delegated events and acknowledged revisions", () => {
  const documentRef = new FakeDocument();
  const root = documentRef.createElement("section");
  const events = [];
  const compositor = createHostCompositor(root, {
    documentRef,
    onEvent: event => events.push(event)
  });

  const first = compositor.commit({
    revision: 1,
    baseRevision: 0,
    tree: tree([
      { tag: "button", key: "stable-button", attrs: { id: "refresh", type: "button", value: "refresh" },
        on: { click: "refresh" }, children: ["Refresh"] },
      { tag: "span", key: "status", children: ["Ready"] }
    ])
  });
  assert.deepEqual(first, { revision: 1, nodes: 5, textBytes: 12 });
  const button = root.firstChild.childNodes[0];
  const status = root.firstChild.childNodes[1];

  const second = compositor.commit({
    revision: 2,
    baseRevision: 1,
    tree: tree([
      { tag: "span", key: "status", children: ["Updated"] },
      { tag: "button", key: "stable-button", attrs: { id: "refresh", type: "button", value: "refresh" },
        on: { click: "refresh" }, children: ["Refresh now"] }
    ])
  });
  assert.equal(second.revision, 2);
  assert.equal(root.firstChild.childNodes[0], status, "keyed status node must be moved rather than recreated");
  assert.equal(root.firstChild.childNodes[1], button, "keyed button must retain DOM identity");
  assert.equal(status.firstChild.nodeValue, "Updated");

  root.dispatchEvent({
    type: "click",
    target: button,
    preventDefault() { this.defaultPrevented = true; }
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "COMPOSITOR_EVENT");
  assert.equal(events[0].protocol, HOST_COMPOSITOR_PROTOCOL);
  assert.equal(events[0].revision, 2);
  assert.equal(events[0].action, "refresh");
  assert.equal(events[0].nodeId, "refresh");
  assert.equal(events[0].payload.value, "refresh");

  assert.throws(() => compositor.commit({
    revision: 4, baseRevision: 3, tree: tree([])
  }), error => error.code === "ESTALE");
  assert.equal(compositor.revision, 2);
  assert.equal(compositor.dispose(), true);
  assert.equal(compositor.dispose(), false);
  assert.equal(root.listeners.get("click").size, 0);
  assert.equal(root.childNodes.length, 0);
});

test("Host Compositor does not dispatch events from outside its surface", () => {
  const documentRef = new FakeDocument();
  const root = documentRef.createElement("section");
  const outside = documentRef.createElement("button");
  const events = [];
  const compositor = createHostCompositor(root, {
    documentRef,
    onEvent: event => events.push(event)
  });
  compositor.commit({
    revision: 1, baseRevision: 0,
    tree: tree([{ tag: "button", key: "inside", on: { click: "inside" }, children: ["In"] }])
  });
  root.dispatchEvent({ type: "click", target: outside });
  assert.equal(events.length, 0);
  compositor.dispose();
});
