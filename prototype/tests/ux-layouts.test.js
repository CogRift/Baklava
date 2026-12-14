import test from "node:test";
import assert from "node:assert/strict";
import { computeUxSplitMode, createUxLayoutSurface, normalizeUxLayout, normalizeUxScreenSequence, uxLayoutTemplates } from "../modules/ux-layouts.js";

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

test("UX screen sequence normalizes Activity, nested layout and divider screens with active state", () => {
  const descriptor = normalizeUxScreenSequence({
    orientation: "horizontal",
    gap: 12,
    mode: "active",
    activeKey: "page",
    state: { page: "editor", documentId: "doc-17" },
    screens: [
      {
        id: "editor",
        type: "activity",
        intent: {
          appId: "com.example.editor",
          activityId: "editor-main",
          data: { documentId: "doc-17" }
        }
      },
      {
        id: "divider",
        type: "divider",
        orientation: "vertical",
        thickness: 2
      },
      {
        id: "preview",
        type: "layout",
        layout: { template: "single", slots: { content: "preview" } }
      }
    ]
  });
  assert.equal(descriptor.mode, "active");
  assert.equal(descriptor.activeKey, "page");
  assert.equal(descriptor.state.page, "editor");
  assert.deepEqual(descriptor.screens[0].intent.data, { documentId: "doc-17" });
  assert.equal(descriptor.screens[1].thickness, 2);
  assert.equal(descriptor.screens[2].layout.template, "single");
  assert.equal(Object.isFrozen(descriptor.screens), true);
});

test("UX screen sequence rejects unknown state targets, duplicate IDs and invalid Activity intents", () => {
  const base = {
    screens: [
      { id: "main", type: "activity", intent: { appId: "com.example.app", activityId: "main" } },
      { id: "settings", type: "activity", intent: { appId: "com.example.app", activityId: "settings" } }
    ],
    state: { activeScreen: "main" }
  };
  assert.throws(() => normalizeUxScreenSequence({
    ...base, state: { activeScreen: "missing" }
  }), { code: "EINVAL" });
  assert.throws(() => normalizeUxScreenSequence({
    ...base, screens: [base.screens[0], base.screens[0]]
  }), { code: "EINVAL" });
  assert.throws(() => normalizeUxScreenSequence({
    screens: [{ id: "bad", type: "activity", intent: { appId: "com.example.app" } }]
  }), { code: "EINVAL" });
  assert.throws(() => normalizeUxScreenSequence({
    ...base, unsupported: true
  }), { code: "EINVAL" });
  assert.throws(() => normalizeUxScreenSequence({
    mode: "all",
    screens: Array.from({ length: 5 }, (_, index) => ({
      id: "screen-" + index, type: "activity",
      intent: { appId: "com.example.app", activityId: "screen-" + index }
    }))
  }), { code: "EINVAL" }, "simultaneous Activity panes respect the four-surface process quota");
});

test("horizontal split switches to vertical on narrow viewports and vertical split adapts on short viewports", () => {
  assert.equal(computeUxSplitMode({ template: "split.horizontal", width: 520, height: 900, breakpoint: 760 }), "vertical");
  assert.equal(computeUxSplitMode({ template: "split.horizontal", width: 1200, height: 900, breakpoint: 760 }), "horizontal");
  assert.equal(computeUxSplitMode({ template: "split.vertical", width: 900, height: 300 }), "horizontal");
});


test("UX screen sequence mounts Activity screens through Activity Manager and animates active-screen transitions", async () => {
  class FakeElement {
    constructor(ownerDocument) {
      this.ownerDocument = ownerDocument;
      this.dataset = {};
      this.style = { setProperty(name, value) { this[name] = String(value); } };
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.rect = { left: 32, top: 48, width: 420, height: 320 };
      this.hidden = false;
      this.className = "";
    }
    append(...items) {
      for (const item of items) {
        this.children.push(item);
        item.parentElement = this;
      }
    }
    remove() {
      const siblings = this.parentElement?.children;
      if (siblings) {
        const index = siblings.indexOf(this);
        if (index >= 0) siblings.splice(index, 1);
      }
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    addEventListener(type, callback) {
      const values = this.listeners.get(type) || [];
      values.push(callback);
      this.listeners.set(type, values);
    }
    removeEventListener(type, callback) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item !== callback));
    }
    getBoundingClientRect() { return this.rect; }
  }
  const viewListeners = new Map();
  const doc = {
    head: { append() {} },
    defaultView: {
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener(type, callback) {
        const values = viewListeners.get(type) || [];
        values.push(callback);
        viewListeners.set(type, values);
      },
      removeEventListener(type, callback) {
        viewListeners.set(type, (viewListeners.get(type) || []).filter(item => item !== callback));
      }
    },
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return new FakeElement(doc); }
  };
  const root = new FakeElement(doc);
  const mounted = [];
  const unmounted = [];
  const animationTracks = [];
  const removedTracks = [];
  const session = { processId: "installer-window", appId: "com.example.installer" };
  const surface = createUxLayoutSurface({
    root,
    session,
    remoteUx: {
      async resolveLayout(input) { return normalizeUxLayout(input); },
      async resolveScreenSequence(input) {
        return {
          ...normalizeUxScreenSequence(input),
          motion: { entrance: { stiffness: 300, damping: 32, mass: 1 } }
        };
      }
    },
    activities: {
      async embedActivity(owner, intent, slotId, bounds) {
        mounted.push({ owner, intent, slotId, bounds });
        return { surfaceId: "surface-" + intent.activityId };
      },
      async updateEmbeddedSurface() { return true; },
      async unembedActivity(owner, surfaceId) {
        unmounted.push({ owner, surfaceId });
        return true;
      }
    },
    animation: {
      async create(owner, descriptor) {
        const track = { id: descriptor.id, values: { ...descriptor.from } };
        animationTracks.push({ owner, descriptor, track });
        return track;
      },
      async remove(owner, id) { removedTracks.push({ owner, id }); return true; }
    }
  });

  const sequence = await surface.createScreenSequence({
    orientation: "horizontal",
    mode: "active",
    state: { activeScreen: "manager" },
    screens: [
      { id: "manager", type: "activity", intent: {
        appId: "com.example.installer", activityId: "main"
      } },
      { id: "store", type: "activity", intent: {
        appId: "com.example.installer", activityId: "store"
      } },
      { id: "tools", type: "layout", layout: {
        template: "single", slots: { content: null }, gap: 0
      } },
      { id: "separator", type: "divider", orientation: "vertical", thickness: 2 }
    ]
  });

  assert.ok(sequence.slot("tools") instanceof FakeElement, "a screen may expose a nested UX layout slot");
  assert.equal(sequence.screenElement("separator").getAttribute("role"), "separator");
  assert.equal(root.children.length, 1, "screen sequence is one UX surface in the current Activity window");
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0].intent.activityId, "main");
  assert.equal(mounted[0].slotId.startsWith("ux-sequence-"), true);
  assert.equal(mounted[0].bounds.width, 420);
  assert.equal(animationTracks.length, 1);
  assert.equal(animationTracks[0].descriptor.physics.stiffness, 300);

  await sequence.setActiveScreen("store", { packageId: "com.example.package" });
  assert.equal(sequence.getState().activeScreen, "store");
  assert.equal(sequence.getState().data.packageId, "com.example.package");
  assert.deepEqual(mounted[1].intent.data, { packageId: "com.example.package" });
  assert.equal(unmounted.length, 1);
  assert.equal(unmounted[0].surfaceId, "surface-main");
  assert.equal(mounted.length, 2);
  assert.equal(mounted[1].intent.activityId, "store");
  assert.equal(animationTracks.length, 2);
  assert.equal(removedTracks.length, 1, "the previous screen transition track is retired before a new one starts");

  const latestTrack = animationTracks[1].track;
  assert.equal(sequence.animationId(), latestTrack.id);
  assert.deepEqual(animationTracks[1].descriptor.from, { x: 16, y: 0, opacity: 0 });
  assert.deepEqual(animationTracks[1].descriptor.to, { x: 0, y: 0, opacity: 1 });
  assert.equal(sequence.element.style.opacity, undefined,
    "UX does not imperatively consume animation frames; Design applies Animation values during post-render composition");

  await sequence.dispose();
  assert.equal(unmounted.length, 2);
  assert.equal(unmounted[1].surfaceId, "surface-store");
  assert.equal(removedTracks.length, 2);
  assert.equal(root.children.length, 0);
  await surface.dispose();
});

test("UX screen sequence rolls back sibling Activities when an initial mount fails", async () => {
  class FakeElement {
    constructor(ownerDocument) {
      this.ownerDocument = ownerDocument;
      this.dataset = {};
      this.style = { setProperty(name, value) { this[name] = String(value); } };
      this.children = [];
      this.attributes = new Map();
      this.rect = { left: 0, top: 0, width: 320, height: 240 };
    }
    append(...items) {
      for (const item of items) {
        this.children.push(item);
        item.parentElement = this;
      }
    }
    remove() {
      const siblings = this.parentElement?.children;
      if (siblings) {
        const index = siblings.indexOf(this);
        if (index >= 0) siblings.splice(index, 1);
      }
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getBoundingClientRect() { return this.rect; }
  }
  const doc = {
    head: { append() {} },
    defaultView: {
      innerWidth: 800, innerHeight: 600,
      addEventListener() {}, removeEventListener() {}
    },
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return new FakeElement(doc); }
  };
  const root = new FakeElement(doc);
  const mounted = [];
  const unmounted = [];
  const surface = createUxLayoutSurface({
    root,
    session: { processId: "rollback-window", appId: "com.example.app" },
    remoteUx: {
      async resolveLayout(input) { return normalizeUxLayout(input); },
      async resolveScreenSequence(input) {
        return { ...normalizeUxScreenSequence(input), motion: {} };
      }
    },
    activities: {
      async embedActivity(_session, intent) {
        if (intent.activityId === "broken") throw Object.assign(new Error("mount rejected"), { code: "EIO" });
        mounted.push(intent.activityId);
        return { surfaceId: "surface-" + intent.activityId };
      },
      async updateEmbeddedSurface() { return true; },
      async unembedActivity(_session, surfaceId) { unmounted.push(surfaceId); return true; }
    }
  });

  await assert.rejects(surface.createScreenSequence({
    mode: "all",
    screens: [
      { id: "first", type: "activity", intent: { appId: "com.example.app", activityId: "first" } },
      { id: "broken", type: "activity", intent: { appId: "com.example.app", activityId: "broken" } }
    ]
  }), { code: "EIO" });
  assert.deepEqual(mounted, ["first"]);
  assert.deepEqual(unmounted, ["surface-first"]);
  assert.equal(root.children.length, 0, "failed sequence container is removed");
  await surface.dispose();
});

test("UX ResizeObserver deliveries defer adaptive layout writes to an animation frame", async () => {
  const frames = new Map();
  const observers = [];
  const injectedStyles = [];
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
    head: { append(style) { injectedStyles.push(style.textContent); } },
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
  const singleLayout = await surface.createLayout({ template: "single", slots: { content: null } });
  assert.equal(singleLayout.element.dataset.template, "single");
  assert.equal(singleLayout.slot("content").className, "baklava-ux-slot");
  assert.ok(injectedStyles.some(css => css.includes('.baklava-ux-layout[data-template="single"]>.baklava-ux-slot{height:100%;min-height:0}')),
    "single-layout slots must be height-bounded so system-owned overflow can scroll");
  await singleLayout.dispose();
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
