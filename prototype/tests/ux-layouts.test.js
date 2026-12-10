import test from "node:test";
import assert from "node:assert/strict";
import { computeUxSplitMode, createUxLayoutSurface, normalizeUxLayout, uxLayoutTemplates } from "../modules/ux-layouts.js";

test("UX service publishes built-in split and composable layout templates", () => {
  const templates = uxLayoutTemplates();
  assert.ok(templates.some(item => item.id === "split.horizontal" && item.slots.join(",") === "start,end"));
  assert.ok(templates.some(item => item.id === "split.vertical" && item.slots.join(",") === "top,bottom"));
  assert.ok(templates.some(item => item.id === "stack.tabs" && item.slots.join(",") === "first,second"));
  assert.ok(templates.some(item => item.id === "single" && item.slots[0] === "content"));
});

test("UX layout descriptors normalize nested templates and responsive constraints", () => {
  const result = normalizeUxLayout({
    template: "split.horizontal", ratio: 0.62, breakpoint: 760,
    slots: {
      start: { template: "split.vertical", ratio: 0.7, slots: { top: null, bottom: "preview" } },
      end: null
    }
  });
  assert.equal(result.ratio, 0.62);
  assert.equal(result.slots.start.template, "split.vertical");
  assert.equal(result.slots.start.slots.bottom, "preview");
  assert.equal(result.slots.end, null);
});

test("UX layout descriptor rejects unknown slots, invalid ratios and excessive nesting", () => {
  assert.throws(() => normalizeUxLayout({ template: "split.horizontal", slots: { left: null, right: null } }), { code: "EINVAL" });
  assert.throws(() => normalizeUxLayout({ template: "split.horizontal", ratio: 0.99 }), { code: "EINVAL" });
  let nested = { template: "single" };
  for (let index = 0; index < 8; index += 1) nested = { template: "single", slots: { content: nested } };
  assert.throws(() => normalizeUxLayout(nested), { code: "E2BIG" });
});

test("horizontal split switches to vertical on narrow viewports and vertical split adapts on short viewports", () => {
  assert.equal(computeUxSplitMode({ template: "split.horizontal", width: 520, height: 900, breakpoint: 760 }), "vertical");
  assert.equal(computeUxSplitMode({ template: "split.horizontal", width: 1200, height: 900, breakpoint: 760 }), "horizontal");
  assert.equal(computeUxSplitMode({ template: "split.vertical", width: 900, height: 300 }), "horizontal");
});


test("UX ResizeObserver deliveries defer adaptive layout writes to an animation frame", async () => {
  const frames = new Map();
  const observers = [];
  let nextFrame = 0;
  class FakeElement {
    constructor(ownerDocument) {
      this.ownerDocument = ownerDocument;
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this.style = { setProperty(name, value) { this[name] = String(value); } };
      this.rect = { left: 0, top: 0, width: 520, height: 700 };
      this.className = "";
      this.hidden = false;
      this.tabIndex = 0;
    }
    append(...items) { this.children.push(...items); }
    remove() {}
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    addEventListener(type, callback) {
      const list = this.listeners.get(type) || [];
      list.push(callback);
      this.listeners.set(type, list);
    }
    getBoundingClientRect() { return this.rect; }
  }
  const doc = {
    head: { append() {} },
    defaultView: {
      ResizeObserver: class {
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe(target) { this.target = target; }
        disconnect() { this.disconnected = true; }
      },
      requestAnimationFrame(callback) {
        const id = ++nextFrame;
        frames.set(id, callback);
        return id;
      },
      cancelAnimationFrame(id) { frames.delete(id); }
    },
    getElementById() { return null; },
    createElement() { return new FakeElement(doc); }
  };
  const root = { ownerDocument: doc, children: [], append(element) { this.children.push(element); } };
  const surface = createUxLayoutSurface({
    root,
    remoteUx: { async resolveLayout(input) { return normalizeUxLayout(input); } },
    activities: { async embedActivity() {}, async updateEmbeddedSurface() {}, async unembedActivity() {} },
    session: { processId: "files-window" }
  });
  const layout = await surface.createLayout({
    template: "split.horizontal", ratio: 0.58, minPaneSize: 260, breakpoint: 760,
    gap: 10, slots: { start: null, end: null }
  });
  const element = root.children[0];
  const observer = observers.find(item => item.target === element);
  assert.ok(observer, "the layout root is observed for responsive mode changes");
  assert.equal(element.dataset.adaptiveMode, "vertical",
    "the initial breakpoint is measured after the layout is inserted into the DOM");
  assert.equal(element.children[1].getAttribute("aria-orientation"), "horizontal");

  element.rect = { ...element.rect, width: 900 };
  observer.callback();
  assert.equal(element.dataset.adaptiveMode, "vertical",
    "ResizeObserver callback must not synchronously mutate the observed layout");
  assert.equal(frames.size, 1, "one animation-frame update is coalesced");
  const [frameId, applyFrame] = frames.entries().next().value;
  frames.delete(frameId);
  applyFrame();
  assert.equal(element.dataset.adaptiveMode, "horizontal");
  assert.equal(element.children[1].getAttribute("aria-orientation"), "vertical");

  observer.callback();
  assert.equal(frames.size, 1);
  const [nextId, nextFrameCallback] = frames.entries().next().value;
  frames.delete(nextId);
  nextFrameCallback();
  assert.equal(element.dataset.adaptiveMode, "horizontal",
    "repeated deliveries leave the applied responsive mode unchanged");

  observer.callback();
  assert.equal(frames.size, 1);
  await layout.dispose();
  assert.equal(frames.size, 0, "disposing a layout cancels pending frame work");
  assert.equal(observer.disconnected, true);
  await surface.dispose();
});
