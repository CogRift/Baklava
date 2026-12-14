import test from "node:test";
import { readFile } from "node:fs/promises";
import { applyAnimationValues } from "../modules/ui-design.js";
import { applyAnimationFrame } from "../priv-app/com.system.design/service.js";
import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { startDesignService } from "../priv-app/com.system.design/service.js";
import {
  createDesignShowcase, Dialog, AnchoredDialog, Text, Select, Divider, Button, Column, Row,
  SegmentedControl, CodeBlock, EditorField, NSwitch, Popup, VerticalSlider, Menu, MenuItem, MenuDivider
} from "../modules/semantic-components.js";
import { springKeyframes, transitionPopup, closePopup, transitionSharedElement } from "../modules/animation.js";
import { UiDesignPipeline } from "../modules/ui-design.js";
import { encodeRtosEnvelope } from "../modules/rtos-wire-format.js";
import { graphSchema, createVisualGraph } from "../modules/graph-model.js";
import { compileVisualGraph, executeUiDesignPlan } from "../modules/visual-graph-runtime.js";

async function createDesignEnvironment() {
  const env = createPrototypeEnvironment();
  const session = env.kernel.createSession({
    appId: "com.system.design",
    uid: "system",
    sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(session, "ui.design");
  env.systemServices.grantBuiltin(session, "system.ui-design");
  const dispose = await startDesignService({ core: env.core, session });
  return { env, dispose };
}

test("Design applies only Animation Service tick values and removes forged app values", () => {
  const source = {
    kind: "component", component: "Button",
    props: { animationId: "track-1", animationValues: { x: 9999, style: "position:fixed" } },
    children: [{ kind: "component", component: "Text", props: {
      animationId: "missing-track", animationValues: { opacity: 0 }
    }, children: [] }]
  };
  const rendered = applyAnimationFrame(source, {
    "track-1": { x: 24, y: 8, opacity: 0.75 }
  });
  assert.deepEqual(rendered.props.animationValues, { x: 24, y: 8, opacity: 0.75 });
  assert.equal(rendered.children[0].props.animationValues, undefined);
  assert.deepEqual(source.props.animationValues, { x: 9999, style: "position:fixed" },
    "compositor evaluation must not mutate the source tree");
});

test("post-render animation values become bounded host geometry/style, not app-authored CSS", () => {
  const values = {};
  const element = { style: values, dataset: {} };
  assert.equal(applyAnimationValues(element, {
    x: 12, y: -8, width: 140, height: 52, opacity: 0.6, scale: 1.15,
    background: "url(https://attacker.invalid/)"
  }, "fab-track"), true);
  assert.equal(values.transform, "translate3d(12px,-8px,0) scale(1.15)");
  assert.equal(values.transformOrigin, "top left");
  assert.equal(values.width, "140px");
  assert.equal(values.height, "52px");
  assert.equal(values.opacity, "0.6");
  assert.equal(element.dataset.animationId, "fab-track");
  assert.equal("background" in values, false);

  const clamped = { style: {}, dataset: {} };
  applyAnimationValues(clamped, {
    x: 999999, y: -999999, width: 999999, height: -20, opacity: 5, scale: 80
  }, "bounded-track");
  assert.equal(clamped.style.width, "4096px");
  assert.equal(clamped.style.height, "1px");
  assert.equal(clamped.style.opacity, "1");
  assert.equal(clamped.style.transform, "translate3d(100000px,-100000px,0) scale(10)");
  assert.equal(applyAnimationValues({ style: {}, dataset: {} }, { x: Infinity }), false);
});

test("UI pipeline compiles actual graph stages and rejects a disconnected post-compositor edge at invocation", async () => {
  const active = compileVisualGraph(graphSchema, 17);
  assert.equal(active.uiDesign.enabled, true);
  assert.deepEqual(active.uiDesign.stages
    .filter(stage => stage.operation)
    .map(stage => stage.operation), ["renderer", "compositor-add", "display.effects"]);
  const disconnected = structuredClone(graphSchema);
  disconnected.edges = disconnected.edges.filter(edge =>
    !(edge.from === "ui-compositor" && edge.to === "ui-effects" && edge.channel === "data")
  );
  const rejected = compileVisualGraph(disconnected, 18);
  assert.equal(rejected.uiDesign.enabled, true);
  assert.equal(Object.hasOwn(rejected.uiDesign, "runtimeReady"), false,
    "compilation does not evaluate whether the route is executable");
  await assert.rejects(
    executeUiDesignPlan(rejected, {}, {
      render: value => value,
      effects: value => value,
      compositorBase: () => ({}),
      compositorAdd: (_base, addition) => addition
    }),
    error => error.code === "ENOTCONN"
  );
});

test("system Display Effects is a required post-compositor stage and emits an unmodified frame when filters are disabled", async () => {
  const calls = [];
  const result = await executeUiDesignPlan(compileVisualGraph(graphSchema), { component: "Root" }, {
    render: async value => { calls.push("renderer"); return { tree: value, effects: [] }; },
    compositorBase: async (stage, graph) => {
      const baseInput = stage.inputs.find(input => input.inputIndex === 0);
      const baseNode = graph.nodes.find(node => node.id === baseInput.nodeId);
      calls.push("base:" + baseNode.id);
      return structuredClone(baseNode.constantValue);
    },
    compositorAdd: async (base, addition) => {
      calls.push("compositor");
      return { ...addition, composited: true,
        renderObject: { ...base, children: [addition.tree] }, pipeline: ["compositor.add"] };
    },
    effects: async value => {
      calls.push("display-effects");
      return { kind: "DisplayFrame", ...value, effects: [] };
    }
  });
  assert.deepEqual(calls, ["renderer", "base:ui-render-base", "compositor", "display-effects"]);
  assert.equal(result.kind, "DisplayFrame");
  assert.deepEqual(result.effects, []);
});

test("ui.design is a sequential graph: renderer → compositor → system display effects → screen", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    await env.core.design.setEffect("effects.grayscale", true);
    const tree = createDesignShowcase("#6750a4");
    const result = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.equal(result.plugin, "com.system.md3");
    assert.equal(result.raw, false);
    assert.ok(result.theme["--md-sys-color-primary"]);
    assert.equal(Object.hasOwn(result, "tokenMap"), false);
    assert.equal(typeof result.renderObject.objectId, "string");
    assert.ok(result.renderObject.bytes > 0);
    const storedRenderObject = await env.core.process.readRenderObject(
      env.systemSession, result.renderObject.objectId
    );
    assert.equal(storedRenderObject.kind, "RenderObject");
    assert.equal(storedRenderObject.children.length, 1);
    assert.ok((await env.core.process.status(env.systemSession)).renderMemory.usedBytes > 0);
    assert.equal(result.kind, "DisplayFrame");
    assert.deepEqual(result.effects, ["grayscale"]);
    assert.equal(result.kind, "DisplayFrame");
    assert.deepEqual(result.pipeline, [
      "ui.api", "renderer", "compositor.add", "display.effects"
    ]);
    const route = env.modules.router.list().find(item => item.id === "ui.design");
    assert.equal(route.kind, "line");
    assert.equal(route.mode, "ordered-render-pipeline");
    assert.equal(env.modules.router.list().some(item => item.id === "system.ui-design"), true);
  } finally { dispose?.(); }
});

test("system Display Effects applies a real filter to the finished surface before screen attachment", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const documentRef = new FakeDocument();
    const mount = new FakeElement("div", documentRef);
    const design = new UiDesignPipeline({
      router: env.modules.router, session: env.systemSession, documentRef
    });
    const tree = createDesignShowcase("#6750a4");
    await design.setEffect("effects.grayscale", true);
    const rendered = await design.render(tree, mount, env.systemSession);
    const surface = mount.children[0];
    assert.equal(rendered.rendered, true);
    assert.equal(surface.style.filter, "grayscale(1)");
    assert.equal(surface.dataset.displayEffects, "grayscale");
    assert.equal(mount.dataset.displayEffects, "grayscale");
    assert.deepEqual(rendered.pipeline, [
      "ui.api", "renderer", "compositor.add", "display.effects", "display.present"
    ]);
    await design.setEffect("effects.grayscale", false);
    const nextSurface = mount.children[0];
    assert.equal(nextSurface.style.filter, "");
    assert.equal(nextSurface.dataset.displayEffects, "");
    design.dispose();
  } finally { dispose?.(); }
});

test("ui.design: com.system.bare swaps renderer while post-compositor display effects remain active", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    await env.core.design.setThemeHandler("com.system.bare");
    const tree = createDesignShowcase();
    const result = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.equal(result.plugin, "com.system.bare");
    assert.equal(result.raw, true);
    assert.equal(result.tree.component, tree.component);
    assert.equal(result.tree.children.length, tree.children.length);
    assert.deepEqual(result.effects, []);
    assert.deepEqual(result.pipeline, [
      "ui.api", "renderer", "compositor.add", "display.effects"
    ]);
  } finally { dispose?.(); }
});

test("ui.design: MD3 seed reconfigures the WASM-generated palette through system Router API", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const tree = createDesignShowcase("#6750a4");
    const first = await env.modules.router.process(env.systemSession, "ui.design", tree);
    await env.core.design.setSeed("#006c4c");
    const second = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.notEqual(
      first.theme["--md-sys-color-primary"],
      second.theme["--md-sys-color-primary"]
    );
  } finally { dispose?.(); }
});


class FakeCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
    this.bubbles = options.bubbles === true;
    this.cancelable = options.cancelable === true;
    this.defaultPrevented = false;
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = {};
    this.className = "";
    this.value = "";
    this.disabled = false;
    this.tabIndex = 0;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 0;
    this.scrollWidth = 0;
    this.clientHeight = 0;
    this.clientWidth = 0;
    this.hidden = false;
    this.listeners = new Map();
    this.style = { setProperty(name, value) { this[name] = String(value); } };
    this.classList = {
      add: (...names) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); names.forEach(name => set.add(name)); this.className = [...set].join(" "); },
      remove: (...names) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); names.forEach(name => set.delete(name)); this.className = [...set].join(" "); },
      toggle: (name, force) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const enabled = force === undefined ? !set.has(name) : Boolean(force);
        if (enabled) set.add(name); else set.delete(name);
        this.className = [...set].join(" ");
        return enabled;
      }
    };
  }
  append(...items) { for (const item of items) this.appendChild(item); }
  appendChild(item) {
    item.parentElement?.removeChild?.(item);
    item.parentElement = this;
    this.children.push(item);
    return item;
  }
  removeChild(item) {
    const index = this.children.indexOf(item);
    if (index >= 0) this.children.splice(index, 1);
    item.parentElement = null;
    return item;
  }
  remove() { this.parentElement?.removeChild?.(this); }
  replaceChildren(...items) {
    for (const item of this.children) item.parentElement = null;
    this.children = [];
    this.append(...items);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  contains(item) {
    for (let cursor = item; cursor; cursor = cursor.parentElement) if (cursor === this) return true;
    return false;
  }
  matches(selector) {
    const selectors = String(selector).split(",").map(item => item.trim());
    return selectors.some(item => {
      if (item === "*") return true;
      if (item === "[data-design-anchor]") return Boolean(this.dataset.designAnchor);
      if (item === "[data-design-menu='true']") return this.dataset.designMenu === "true";
      if (item === "[role=menuitem]:not(:disabled)") return this.attributes.role === "menuitem" && !this.disabled;
      if (item === "[role=menuitem]") return this.attributes.role === "menuitem";
      if (item === "[data-system-ui-component='EditorField']") return this.dataset.systemUiComponent === "EditorField";
      if (item === "[data-editor-field-viewport]") return this.dataset.editorFieldViewport === "true";
      if (item === "[data-editor-field-extent]") return this.dataset.editorFieldExtent === "true";
      if (item === "[data-editor-field-scene]") return this.dataset.editorFieldScene === "true";
      if (item === "[data-editor-field-nodes]") return this.dataset.editorFieldNodes === "true";
      if (item === "svg.graph-wires") return this.tagName === "SVG" && this.className.split(/\\s+/).includes("graph-wires");
      if (item === "[data-nswitch-option='true']") return this.dataset.nswitchOption === "true";
      if (item === "[data-graph-field]") return Boolean(this.dataset.graphField);
      if (item === ".design-column") return this.className.split(/\s+/).includes("design-column");
      if (item === ".design-row") return this.className.split(/\s+/).includes("design-row");
      if (item === ".md3-dialog-backdrop") return this.className.split(/\s+/).includes("md3-dialog-backdrop");
      if (item === ".md3-dialog-surface") return this.className.split(/\s+/).includes("md3-dialog-surface");
      if (item === ".md3-popup-root") return this.className.split(/\s+/).includes("md3-popup-root");
      if (item === ".md3-popup-host") return this.className.split(/\s+/).includes("md3-popup-host");
      if (item === ".md3-nswitch") return this.className.split(/\s+/).includes("md3-nswitch");
      if (item === "button[data-component='Button'][data-action]") return this.tagName === "BUTTON" && this.dataset.component === "Button" && Boolean(this.dataset.action);
      if (item === "button:not(:disabled)") return this.tagName === "BUTTON" && !this.disabled;
      if (item === "input:not(:disabled)") return this.tagName === "INPUT" && !this.disabled;
      if (item === "select:not(:disabled)") return this.tagName === "SELECT" && !this.disabled;
      if (item === "textarea:not(:disabled)") return this.tagName === "TEXTAREA" && !this.disabled;
      if (item === "[href]") return Boolean(this.attributes.href);
      if (item === "[tabindex]:not([tabindex='-1'])") return Object.hasOwn(this.attributes, "tabindex") && this.attributes.tabindex !== "-1";
      return false;
    });
  }
  closest(selector) {
    for (let cursor = this; cursor; cursor = cursor.parentElement) if (cursor.matches?.(selector)) return cursor;
    return null;
  }
  querySelectorAll(selector) {
    const result = [];
    const visit = parent => {
      for (const child of parent.children || []) {
        if (child.matches?.(selector) || selector === "*") result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item !== listener));
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this;
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    if (event.bubbles && this.parentElement) this.parentElement.dispatchEvent(event);
    return !event.defaultPrevented;
  }
  getClientRects() { return [{}]; }
  getBoundingClientRect() { return { left: 20, top: 20, right: 140, bottom: 56, width: 120, height: 36 }; }
  focus() { this.ownerDocument.activeElement = this; }
}

class FakeDocument {
  constructor() {
    this.listeners = new Map();
    this.activeElement = null;
    this.defaultView = {
      CustomEvent: FakeCustomEvent,
      getComputedStyle: element => ({
        overflowY: element.style?.overflowY || "visible",
        overflowX: element.style?.overflowX || "visible"
      })
    };
    this.body = new FakeElement("body", this);
  }
  createElement(tagName) { return new FakeElement(tagName, this); }
  createElementNS(namespace, tagName) {
    assert.equal(namespace, "http://www.w3.org/2000/svg");
    return new FakeElement(tagName, this);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item !== listener));
  }
  dispatchEvent(event) {
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    return !event.defaultPrevented;
  }
}


test("EditorField is a shared system UI component rendered with one camera viewport and scene", async () => {
  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const mount = new FakeElement("div", documentRef);
  const design = new UiDesignPipeline({
    router: env.modules.router, session: env.systemSession, documentRef
  });
  try {
    const semanticField = EditorField({ label: "Dataflow graph", gridSize: 18 }, [
      Text({ value: "A child rendered inside the system graph scene" })
    ]);
    assert.equal(semanticField.component, "EditorField");
    assert.equal(semanticField.props.label, "Dataflow graph");
    assert.equal(semanticField.props.gridSize, 18);
    const result = await design.render(semanticField, mount, env.systemSession);
    assert.equal(result.rendered, true);
    const field = mount.children[0];
    assert.equal(field.dataset.designComponent, "EditorField");
    assert.equal(field.dataset.systemUiComponent, "EditorField");
    const viewport = field.children[0];
    const extent = viewport.children[0];
    const scene = extent.children[0];
    assert.equal(viewport.dataset.editorFieldViewport, "true");
    assert.equal(extent.dataset.editorFieldExtent, "true");
    assert.equal(scene.dataset.editorFieldScene, "true");
    assert.equal(scene.children.length, 2);
    assert.equal(scene.children[0].tagName, "SVG");
    assert.equal(scene.children[1].dataset.editorFieldNodes, "true");
    assert.equal(scene.children[1].children.length, 1, "semantic children render into the graph node layer");

    const attached = design.attachEditorField(field, {}, env.systemSession);
    assert.equal(attached.element, field);
    assert.equal(attached.camera.minZoom, 0.1);
    assert.equal(attached.camera.maxZoom, 4);
    attached.viewport.clientWidth = 500;
    attached.viewport.clientHeight = 400;
    attached.camera.setContentSize(100, 100);
    assert.ok(attached.viewport.scrollLeft > 900_000, "semantic fields are auto-wired to a virtual camera after layout");
    assert.ok(Number.parseFloat(attached.extent.style.width) > 2_000_000);
    assert.equal(attached.viewport.style.backgroundSize, "18px 18px");

    const programmatic = design.createEditorField({ label: "Reusable API field", gridSize: 14 }, env.systemSession);
    assert.equal(programmatic.camera.zoom, 1);
    assert.equal(programmatic.viewport.style.backgroundSize, "14px 14px");
    const foreign = env.kernel.createSession({ appId: "com.test.foreign-editor-field", uid: "alice" });
    assert.throws(() => design.attachEditorField(field, {}, foreign), error => error.code === "EACCES");
    assert.throws(() => design.releaseEditorField(programmatic, foreign), error => error.code === "EACCES");
    assert.equal(programmatic.destroy(), true);
    assert.equal(programmatic.destroy(), false);
  } finally {
    design.dispose();
    dispose?.();
  }
});

test("broken ui.design aborts only its WASM thread, audits ENOTCONN and renders an empty result", async t => {
  const env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: Worker,
    rtosCallTimeoutMs: 2000
  });
  const serviceSession = env.kernel.createSession({
    appId: "com.system.design", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(serviceSession, "ui.design");
  env.systemServices.grantBuiltin(serviceSession, "system.ui-design");
  const disposeService = await startDesignService({ core: env.core, session: serviceSession });
  const editorSession = env.kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "system"
  });
  env.systemServices.grantBuiltin(editorSession, "system-api.dynarouter.read");
  env.systemServices.grantBuiltin(editorSession, "system-api.dynarouter.edit");
  const documentRef = new FakeDocument();
  const mount = new FakeElement("div", documentRef);
  const design = new UiDesignPipeline({
    router: env.modules.router,
    session: env.systemSession,
    documentRef
  });
  t.after(async () => {
    await disposeService?.();
    await env.rtosRuntime?.dispose();
    env.kernel.disposeSessions?.();
  });

  const graph = createVisualGraph(env.core.router.list());
  const firstCommit = await env.core.router.visualGraphCommit(editorSession, graph, 0);
  assert.equal(firstCommit.visualGraphPlan.routes["ui.design"].enabled, true);

  const firstRender = await design.render({
    kind: "component", component: "Text", props: { value: "previous render" }, children: []
  }, mount, env.systemSession);
  assert.equal(firstRender.rendered, true);
  assert.equal(mount.children.length, 1);
  assert.ok(env.rtosRuntime.status().threads.some(thread => thread.routePath === "ui.design"));

  const broken = structuredClone(graph);
  broken.edges = broken.edges.filter(edge =>
    !(edge.from === "ui-compositor" && edge.to === "ui-effects" &&
      edge.channel === "execution")
  );
  const applied = await env.core.router.visualGraphCommit(editorSession, broken, firstCommit.generation);
  assert.equal(applied.generation, firstCommit.generation + 1);
  assert.equal(applied.visualGraphPlan.routes["ui.design"].enabled, true);
  assert.equal(Object.hasOwn(applied.visualGraphPlan.uiDesign, "runtimeReady"), false);

  const result = await design.render({
    kind: "component", component: "Text", props: { value: "must not render" }, children: []
  }, mount, env.systemSession);
  assert.equal(result, null);
  assert.deepEqual(mount.children, [], "old RenderObject must be removed, not reused");
  assert.equal(mount.dataset.designPlugin, "");
  assert.equal(env.rtosRuntime.status().threads.some(thread => thread.routePath === "ui.design"), false);

  const abortRecord = env.kernel.audit.find(entry =>
    entry.type === "router.thread.abort" &&
    entry.detail?.code === "ENOTCONN" &&
    String(entry.detail?.message || "").startsWith("Script/Thread ") &&
    String(entry.detail?.message || "").endsWith(" aborted with ENOTCONN")
  );
  assert.ok(abortRecord, "Kernel audit must contain the exact thread abort record");

  // A sibling service path still dispatches through the same Router/Kernel.
  const sibling = await design.setSeed("#006c4c");
  assert.equal(sibling.seed, "#006c4c");
  assert.ok(env.rtosRuntime.status().threads.some(thread =>
    thread.routePath === "system.ui-design"
  ), "the sibling UI control thread remains available");
  assert.equal(env.core.router.status().visualGraphGeneration, applied.generation);
  assert.equal(env.core.router.status().generation > 0, true);
});

test("MD3 Router renders the permission dialog, fixture selector and action controls", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const tree = Dialog({ title: "Permission request", body: "Demo App requests location." }, [
      Column([
        Text({ value: "Demo App", tone: "muted" }),
        Select({
          label: "Sample data",
          value: "location.city-center",
          fieldKey: "permission-mock-source",
          options: [
            { value: "location.city-center", label: "City center" },
            { value: "location.coast", label: "Coast" }
          ]
        }),
        Divider(),
        Row([
          Button({ label: "Deny", variant: "text", action: "permission-deny" }),
          Button({ label: "Allow", variant: "filled", action: "permission-allow" })
        ])
      ])
    ]);
    const documentRef = new FakeDocument();
    const mount = new FakeElement("div", documentRef);
    const design = new UiDesignPipeline({
      router: env.modules.router, session: env.systemSession, documentRef
    });
    const result = await design.render(tree, mount, env.systemSession);
    assert.equal(result.plugin, "com.system.md3");
    assert.equal(mount.dataset.designPlugin, "com.system.md3");
    const backdrop = mount.children[0];
    assert.equal(backdrop.className, "md3-dialog-backdrop");
    const surface = backdrop.children[0];
    assert.equal(surface.attributes.role, "dialog");
    assert.equal(surface.attributes["aria-modal"], "true");
    const walk = element => [element, ...(element.children || []).flatMap(walk)];
    const all = walk(backdrop);
    assert.ok(all.some(item => item.tagName === "SELECT" &&
      item.dataset.graphField === "permission-mock-source"));
    assert.ok(all.some(item => item.tagName === "HR"));
    assert.deepEqual(all.filter(item => item.dataset.action).map(item => item.dataset.action), [
      "permission-deny", "permission-allow"
    ]);
  } finally { dispose?.(); }
});

test("spring motion: keyframes are bounded, ordered and end at target", () => {
  const frames = springKeyframes({ from: 0, to: 1, duration: 420, samples: 24 });
  assert.equal(frames.length, 25);
  assert.equal(frames[0].offset, 0);
  assert.equal(frames.at(-1).offset, 1);
  assert.ok(Math.abs(frames.at(-1).value - 1) < 1e-8);
  assert.throws(() => springKeyframes({ duration: -1 }), RangeError);
});


test("MD3 serializes the palette once per tree so large screens fit the 128 KiB RTOS IPC budget", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const tree = {
      kind: "component",
      component: "Column",
      props: {},
      children: Array.from({ length: 48 }, (_, index) => ({
        kind: "component",
        component: "Card",
        props: {
          title: "Application " + index,
          subtitle: "com.example.application-" + index,
          body: "A permission overview with representative application metadata."
        },
        children: [
          {
            kind: "component",
            component: "Text",
            props: { value: "Requested capabilities: files, network, audio" },
            children: []
          },
          {
            kind: "component",
            component: "Button",
            props: { label: "Manage", action: "select-app", appId: "example-" + index },
            children: []
          }
        ]
      }))
    };

    const result = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.ok(result.theme["--md-sys-color-primary"]);
    assert.equal(Object.hasOwn(result, "tokenMap"), false);
    assert.equal(Object.hasOwn(result, "renderObject"), true);
    assert.equal(typeof result.renderObject.objectId, "string");
    assert.ok(result.renderObject.bytes > 0);
    assert.equal(Object.hasOwn(result, "composited"), false);

    const descendants = [];
    const visit = node => {
      for (const child of node.children || []) {
        descendants.push(child);
        visit(child);
      }
    };
    visit(result.tree);
    assert.ok(descendants.length > 100);
    assert.ok(descendants.every(node => !Object.hasOwn(node.props || {}, "resolvedColorTokens")),
      "palette metadata must not be duplicated into the VDOM");

    const encoded = encodeRtosEnvelope(result);
    const byteLength = new TextEncoder().encode(encoded).byteLength;
    assert.ok(byteLength <= 128 * 1024,
      `MD3 render response exceeds 128 KiB RTOS budget: ${byteLength} bytes`);
    assert.deepEqual(result.pipeline, [
      "ui.api", "renderer", "compositor.add", "display.effects"
    ]);
  } finally {
    dispose?.();
  }
});


test("UiDesignPipeline compresses a large application screen before RTOS dispatch and renders its full content", async t => {
  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  documentRef.defaultView.CSS = { supports: () => true };
  const mount = new FakeElement("div", documentRef);
  const design = new UiDesignPipeline({
    router: env.modules.router, session: env.systemSession, documentRef
  });
  t.after(async () => {
    design.dispose();
    await dispose?.();
    await env.rtosRuntime?.dispose();
  });
  const tree = {
    kind: "component", component: "Column", props: { className: "large-package-list" },
    children: Array.from({ length: 220 }, (_, index) => ({
      kind: "component", component: "Card",
      props: {
        title: "Package " + index,
        subtitle: "Application identity and capability overview",
        body: `Package ${index} details: ` + ("unique permission and lifecycle information for this package ".repeat(12))
      },
      children: [
        { kind: "component", component: "Text", props: {
          value: "Requested capabilities include files, network and audio", size: "body", tone: "normal"
        }, children: [] },
        { kind: "component", component: "Button", props: {
          label: "Manage", action: "select-app", appId: "package." + index, variant: "outlined", disabled: false
        }, children: [] }
      ]
    }))
  };
  const before = new TextEncoder().encode(JSON.stringify(tree)).byteLength;
  assert.ok(before > 128 * 1024, "fixture must exceed the expanded RTOS budget");
  const result = await design.render(tree, mount, env.systemSession);
  assert.equal(result.rendered, true);
  const optimization = design.status().renderOptimization;
  assert.equal(optimization.optimized, true);
  assert.ok(optimization.savedBytes > 0);
  assert.ok(optimization.payloadBytes < optimization.sourceBytes);
  assert.equal(optimization.viewportCullingNodes, 220,
    "large vertical lists use content-visibility but retain every semantic row");
  assert.equal(mount.children.length, 1);
  assert.equal(mount.children[0].children.length, 220);
  assert.ok(mount.children[0].children.every(child => child.style.contentVisibility === "auto"));
  assert.equal(mount.children[0].children[0].children[0].textContent, "Package 0");
  assert.equal(mount.children[0].children.at(-1).children[0].textContent, "Package 219");
});

test("MD3 semantic renderer supports the Root Console mode switch and code output", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const tree = Column([
      SegmentedControl({
        label: "Execution mode",
        fieldKey: "console-mode",
        value: "sandbox",
        options: [
          { value: "sandbox", label: "Sandbox" },
          { value: "root", label: "Root" }
        ]
      }),
      CodeBlock({ value: "sandbox ready", label: "Execution output" })
    ]);
    const documentRef = new FakeDocument();
    const mount = new FakeElement("div", documentRef);
    const design = new UiDesignPipeline({
      router: env.modules.router, session: env.systemSession, documentRef
    });
    const result = await design.render(tree, mount, env.systemSession);
    assert.equal(result.plugin, "com.system.md3");

    const walk = element => [element, ...(element.children || []).flatMap(walk)];
    const all = walk(mount.children[0]);
    const segmentButtons = all.filter(item => item.dataset.segmentValue);
    assert.deepEqual(segmentButtons.map(item => item.dataset.segmentValue), ["sandbox", "root"]);
    assert.deepEqual(segmentButtons.map(item => item.attributes["aria-pressed"]), ["true", "false"]);
    const code = all.find(item => item.className.includes("md3-code-block"));
    assert.equal(code.textContent, "sandbox ready");
    assert.equal(code.attributes["aria-label"], "Execution output");
  } finally {
    dispose?.();
  }
});


test("ui.design releases surfaces by owner session and prunes sessions invalidated without an explicit release", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const serviceSession = env.kernel.createSession({
    appId: "com.system.design", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(serviceSession, "ui.design");
  env.systemServices.grantBuiltin(serviceSession, "system.ui-design");
  const disposeService = await startDesignService({ core: env.core, session: serviceSession });
  const editorSession = env.kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(editorSession, "system-api.dynarouter.read");
  env.systemServices.grantBuiltin(editorSession, "system-api.dynarouter.edit");
  const closingSession = env.kernel.createSession({
    appId: "com.system.settings", uid: "system", sandboxMode: "strict"
  });
  const liveSession = env.kernel.createSession({
    appId: "com.system.windows", uid: "system", sandboxMode: "strict"
  });
  const staleSession = env.kernel.createSession({
    appId: "com.system.installer", uid: "system", sandboxMode: "strict"
  });
  for (const session of [closingSession, liveSession, staleSession]) {
    env.systemServices.grantBuiltin(session, "ui.design");
  }
  const calls = new Map();
  const router = {
    ...env.modules.router,
    process(session, ...args) {
      calls.set(session, (calls.get(session) || 0) + 1);
      return env.modules.router.process(session, ...args);
    },
    subscribeVisualGraph: env.modules.router.subscribeVisualGraph.bind(env.modules.router)
  };
  const documentRef = new FakeDocument();
  const design = new UiDesignPipeline({ router, session: env.systemSession, documentRef });
  const first = new FakeElement("div", documentRef);
  const second = new FakeElement("div", documentRef);
  const live = new FakeElement("div", documentRef);
  const stale = new FakeElement("div", documentRef);
  const tree = { kind: "component", component: "Text", props: { value: "owned surface" }, children: [] };
  t.after(async () => {
    design.dispose();
    await disposeService?.();
    await env.rtosRuntime?.dispose();
    env.kernel.disposeSessions?.();
  });

  await design.render(tree, first, closingSession);
  await design.render(tree, second, closingSession);
  await design.render(tree, live, liveSession);
  await design.render(tree, stale, staleSession);
  assert.equal(calls.get(closingSession), 2);
  assert.equal(calls.get(liveSession), 1);
  assert.equal(calls.get(staleSession), 1);

  assert.throws(() => design.release(first, liveSession), error => error.code === "EACCES");
  assert.equal(design.release(first, closingSession), true);
  assert.equal(design.releaseSession(closingSession), 1,
    "closing a Window releases every remaining surface owned by its process session");
  await env.systemServices.processTerminate(closingSession, "window_closed");
  await env.systemServices.processTerminate(staleSession, "window_closed_without_release");

  const graph = createVisualGraph(env.core.router.list());
  await env.core.router.visualGraphCommit(editorSession, graph, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.get(closingSession), 2, "released sessions are never called during graph refresh");
  assert.equal(calls.get(liveSession), 2, "live sessions continue to refresh");
  assert.equal(calls.get(staleSession), 2, "a missed release is attempted only once before ESTALE pruning");

  const changed = structuredClone(graph);
  changed.nodes.find(node => node.id === "ui-renderer").disabled = true;
  await env.core.router.visualGraphCommit(editorSession, changed, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.get(closingSession), 2);
  assert.equal(calls.get(liveSession), 3);
  assert.equal(calls.get(staleSession), 2, "invalidated sessions are pruned after their first ESTALE");
});

test("applying a changed UI graph rerenders the current surface without a new render request", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const serviceSession = env.kernel.createSession({ appId: "com.system.design", uid: "system", sandboxMode: "strict" });
  env.systemServices.grantBuiltin(serviceSession, "ui.design");
  env.systemServices.grantBuiltin(serviceSession, "system.ui-design");
  const disposeService = await startDesignService({ core: env.core, session: serviceSession });
  const editorSession = env.kernel.createSession({ appId: "com.system.dynarouter.ui", uid: "system" });
  env.systemServices.grantBuiltin(editorSession, "system-api.dynarouter.read");
  env.systemServices.grantBuiltin(editorSession, "system-api.dynarouter.edit");
  const documentRef = new FakeDocument();
  const mount = new FakeElement("div", documentRef);
  const secondMount = new FakeElement("div", documentRef);
  const design = new UiDesignPipeline({ router: env.modules.router, session: env.systemSession, documentRef });
  t.after(async () => {
    design.dispose();
    await disposeService?.();
    await env.rtosRuntime?.dispose();
    env.kernel.disposeSessions?.();
  });
  const graph = createVisualGraph(env.core.router.list());
  await env.core.router.visualGraphCommit(editorSession, graph, 0);
  const first = await design.render({
    kind: "component", component: "Text", props: { value: "visible before apply" }, children: []
  }, mount, env.systemSession);
  assert.equal(first.rendered, true);
  assert.equal(mount.children.length, 1);
  const second = await design.render({
    kind: "component", component: "Text", props: { value: "second mounted surface" }, children: []
  }, secondMount, env.systemSession);
  assert.equal(second.rendered, true);
  assert.equal(secondMount.children.length, 1);

  const changed = structuredClone(graph);
  changed.nodes.find(node => node.id === "ui-renderer").disabled = true;
  await env.core.router.visualGraphCommit(editorSession, changed, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(mount.children, [], "the active screen must reflect the newly applied broken renderer graph");
  assert.deepEqual(secondMount.children, [], "every mounted surface must reflect the applied graph");
  await env.core.router.visualGraphCommit(editorSession, graph, 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mount.children.length, 1,
    "repairing the graph must restore the remembered UI surface without another render request");
  assert.equal(secondMount.children.length, 1,
    "all remembered surfaces must recover after the graph is repaired");
});


test("AnchoredDialog is a system Design semantic component keyed to its triggering Button", async () => {
  const tree = Column([
    Button({ label: "Move package", action: "move", appId: "demo.app", anchorId: "move:demo.app" }),
    AnchoredDialog({
      anchorId: "move:demo.app",
      title: "Confirm move",
      body: "Move demo.app into /priv-app?",
      placement: "auto"
    }, [Row([
      Button({ label: "Cancel", action: "cancel" }),
      Button({ label: "Confirm", action: "confirm" })
    ])])
  ]);
  const { env, dispose } = await createDesignEnvironment();
  try {
    const documentRef = new FakeDocument();
    const mount = new FakeElement("main", documentRef);
    const design = new UiDesignPipeline({
      router: env.modules.router, session: env.systemSession, documentRef
    });
    const result = await design.render(tree, mount, env.systemSession);
    assert.equal(result.rendered, true);
    const visit = (item, predicate) => {
      if (predicate(item)) return item;
      for (const child of item.children || []) {
        const found = visit(child, predicate);
        if (found) return found;
      }
      return null;
    };
    const trigger = visit(mount.children[0], item => item.dataset?.designAnchor === "move:demo.app");
    const overlay = visit(mount.children[0], item => item.dataset?.designAnchoredDialog === "true");
    const panel = visit(mount.children[0], item => item.dataset?.sharedElement === "anchored-dialog");
    assert.ok(trigger, "trigger Button is registered as a Design shared-element anchor");
    assert.ok(overlay, "Design API renders a system-owned anchored dialog backdrop");
    assert.equal(overlay.dataset.designAnchorId, "move:demo.app");
    assert.ok(panel, "dialog surface is the morph target controlled by system Design");
    assert.equal(panel.attributes.role, "alertdialog");
    assert.equal(panel.attributes["aria-modal"], "true");
    design.dispose();
  } finally { dispose?.(); }
});


test("Select controls can anchor system Design confirmation dialogs", async () => {
  const tree = Column([
    Select({
      label: "Privilege level",
      value: "normal",
      fieldKey: "profile-level",
      anchorId: "profile:demo.app",
      options: [
        { value: "normal", label: "Normal" },
        { value: "privileged", label: "Privileged" },
        { value: "root", label: "Root" }
      ]
    }),
    AnchoredDialog({
      anchorId: "profile:demo.app",
      title: "Confirm privilege change",
      body: "The selected security profile will be applied.",
      placement: "auto"
    }, [Row([Button({ label: "Confirm", action: "confirm" })])])
  ]);
  const { env, dispose } = await createDesignEnvironment();
  try {
    const documentRef = new FakeDocument();
    const mount = new FakeElement("main", documentRef);
    const design = new UiDesignPipeline({
      router: env.modules.router, session: env.systemSession, documentRef
    });
    const result = await design.render(tree, mount, env.systemSession);
    assert.equal(result.rendered, true);
    const visit = (item, predicate) => {
      if (predicate(item)) return item;
      for (const child of item.children || []) {
        const found = visit(child, predicate);
        if (found) return found;
      }
      return null;
    };
    const trigger = visit(mount.children[0], item => item.dataset?.designAnchor === "profile:demo.app");
    const overlay = visit(mount.children[0], item => item.dataset?.designAnchoredDialog === "true");
    assert.ok(trigger, "the native Select is registered as a Design anchor");
    assert.equal(trigger.tagName, "SELECT");
    assert.ok(overlay, "the warning is rendered as a Design-owned anchored dialog");
    assert.equal(overlay.dataset.designAnchorId, "profile:demo.app");
    design.dispose();
  } finally { dispose?.(); }
});


test("ui.design preserves scroll position of app content when its semantic tree is rerendered", async () => {
  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const mount = new FakeElement("main", documentRef);
  const design = new UiDesignPipeline({
    router: env.modules.router, session: env.systemSession, documentRef
  });
  try {
    const first = await design.render(Column([Text({ value: "Before" })]), mount, env.systemSession);
    assert.equal(first.rendered, true);
    const scroller = mount.children[0];
    scroller.style.overflowY = "auto";
    scroller.clientHeight = 240;
    scroller.scrollHeight = 1600;
    scroller.scrollTop = 780;
    const next = await design.render(Column([Text({ value: "After" })]), mount, env.systemSession);
    assert.equal(next.rendered, true);
    assert.equal(mount.children[0].scrollTop, 780,
      "an action confirmation render must not reset the user's current scroll position");
  } finally {
    design.dispose();
    dispose?.();
  }
});


test("System Design VerticalSlider renders an accessible vertical range control", async () => {
  const tree = VerticalSlider({
    label: "Media volume", fieldKey: "volume.media", value: 0.65,
    min: 0, max: 1, step: 0.01
  });
  assert.equal(tree.component, "VerticalSlider");
  assert.throws(() => VerticalSlider({ label: "bad", fieldKey: "volume", value: 2 }), /valid range/);
  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const mount = new FakeElement("main", documentRef);
  const design = new UiDesignPipeline({ router: env.modules.router, session: env.systemSession, documentRef });
  try {
    const volumeTree = {
      kind: "component", component: "Column", props: { className: "volume-panel" },
      children: [{ kind: "component", component: "Row", props: { className: "volume-panel-channels" }, children: [tree] }]
    };
    const result = await design.render(volumeTree, mount, env.systemSession);
    assert.equal(result.rendered, true);
    const renderedElements = mount.querySelectorAll("*");
    const panel = renderedElements.find(element => String(element.className).split(/\s+/).includes("volume-panel"));
    const row = renderedElements.find(element => String(element.className).split(/\s+/).includes("volume-panel-channels"));
    assert.ok(panel, "trusted activity can scope the shared semantic layout with a safe class name");
    assert.ok(row, "Row keeps its horizontal layout identity through the Design renderer");
    const input = mount.querySelector("[data-graph-field]");
    assert.ok(input);
    assert.equal(input.type, "range");
    assert.equal(input.value, "0.65");
    assert.equal(input.style.writingMode, "vertical-lr");
    const control = input.parentElement;
    assert.equal(control.className, "md3-vertical-slider-control");
    const track = control.children[0];
    assert.equal(track.className, "md3-vertical-slider-track");
    assert.deepEqual(track.children.map(child => child.className), [
      "md3-vertical-slider-fill", "md3-vertical-slider-thumb"
    ]);
    assert.equal(input.getAttribute("aria-valuetext"), "65%");
    assert.ok(input.listeners.get("input")?.length, "fader updates its custom Design API indicator while dragging");
  } finally {
    design.dispose();
    dispose?.();
  }
});

test("System Design NSwitch validates and renders an accessible five-position control", async () => {
  const values = ["quarantine", "isolation", "elevated", "root", "system"];
  const tree = NSwitch({
    label: "Security level",
    value: "elevated",
    fieldKey: "security-mode",
    appId: "security.demo",
    options: values.map(value => ({ value, label: value }))
  });
  assert.equal(tree.component, "NSwitch");
  assert.equal(tree.props.options.length, 5);
  assert.throws(() => NSwitch({ options: ["same", "same"] }), /unique/);
  assert.throws(() => NSwitch({ options: ["only"] }), /2–12/);
  assert.throws(() => NSwitch({ options: ["one", "two"], value: "missing" }), /match/);

  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const mount = new FakeElement("main", documentRef);
  const design = new UiDesignPipeline({ router: env.modules.router, session: env.systemSession, documentRef });
  try {
    const result = await design.render(Column([tree]), mount, env.systemSession);
    assert.equal(result.rendered, true);
    const group = mount.querySelector(".md3-nswitch");
    assert.ok(group);
    assert.equal(group.dataset.nswitchCount, "5");
    assert.equal(group.getAttribute("role"), "radiogroup");
    const options = group.querySelectorAll("[data-nswitch-option='true']");
    assert.equal(options.length, 5);
    assert.deepEqual(options.filter(option => option.getAttribute("aria-checked") === "true").map(option => option.dataset.nswitchValue), ["elevated"]);
    assert.equal(group.style["--md3-nswitch-index"], "2");
    const changes = [];
    mount.addEventListener("baklava:design-nswitch", event => changes.push(event.detail));
    const keyboardEvent = {
      type: "keydown", target: options[2], key: "ArrowRight", isTrusted: true,
      prevented: false, preventDefault() { this.prevented = true; }
    };
    documentRef.dispatchEvent(keyboardEvent);
    assert.equal(keyboardEvent.prevented, true);
    assert.equal(documentRef.activeElement, options[3]);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].value, "root");
    assert.equal(changes[0].originalEvent, keyboardEvent);
  } finally {
    design.dispose();
    dispose?.();
  }
});

test("UX Menu renders semantic menu items, supports keyboard navigation and auto-dismisses after selection", async () => {
  const tree = Menu({ label: "File actions", minWidth: 240 }, [
    MenuItem({ label: "Rename", action: "file.rename", shortcut: "F2" }),
    MenuItem({ label: "Delete", action: "file.delete", destructive: true }),
    MenuDivider(),
    MenuItem({ label: "Unavailable", action: "file.disabled", disabled: true })
  ]);
  assert.equal(tree.component, "Menu");
  assert.equal(tree.props.label, "File actions");
  assert.equal(tree.children.length, 4);
  assert.throws(() => MenuItem({ label: "Invalid" }), /action identifier/);

  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const owner = new FakeElement("main", documentRef);
  documentRef.body.appendChild(owner);
  const design = new UiDesignPipeline({ router: env.modules.router, session: env.systemSession, documentRef });
  const actions = [];
  const dismissed = [];
  owner.addEventListener("baklava:design-action", event => actions.push(event.detail));
  owner.addEventListener("baklava:design-dismiss", event => dismissed.push(event.detail));
  try {
    await design.render(Column([Button({ label: "Actions", action: "noop", anchorId: "file-actions" })]), owner, env.systemSession);
    const popup = await design.openPopup(tree, owner, env.systemSession, {
      modal: false, anchorId: "file-actions", dismissOnEscape: true, dismissOnOutside: true
    });
    const menu = documentRef.body.querySelector("[data-design-menu='true']");
    assert.ok(menu);
    assert.equal(menu.getAttribute("role"), "menu");
    assert.equal(menu.getAttribute("aria-label"), "File actions");
    const menuItems = menu.querySelectorAll("[role=menuitem]");
    assert.equal(menuItems.length, 3);
    assert.equal(menuItems[0].dataset.action, "file.rename");
    assert.equal(menuItems[1].className.includes("is-destructive"), true);
    assert.equal(menuItems[2].disabled, true);

    const keyboard = { type: "keydown", target: menuItems[0], key: "ArrowDown", preventDefault() { this.prevented = true; } };
    menu.dispatchEvent(keyboard);
    assert.equal(keyboard.prevented, true);
    assert.equal(documentRef.activeElement, menuItems[1]);

    const selected = { type: "click", target: menuItems[0], isTrusted: true };
    documentRef.dispatchEvent(selected);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].action, "file.rename");
    assert.equal(actions[0].originalEvent, selected);
    assert.equal(documentRef.body.querySelectorAll(".md3-popup-host").length, 0,
      "selecting a menu item closes its popup without a separate app close call");
    assert.equal(design.closePopup(popup, env.systemSession), false);
    assert.equal(dismissed.length, 1);
    assert.equal(dismissed[0].reason, "closed");
    assert.equal(dismissed[0].popupId, popup.id);
  } finally {
    design.dispose();
    dispose?.();
  }
});

test("System Design popup API forwards trusted actions to its owner and supports nested popup embedding", async () => {
  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const owner = new FakeElement("main", documentRef);
  const activityLayer = new FakeElement("section", documentRef);
  documentRef.body.appendChild(owner);
  documentRef.body.appendChild(activityLayer);
  const design = new UiDesignPipeline({ router: env.modules.router, session: env.systemSession, documentRef });
  const actions = [];
  owner.addEventListener("baklava:design-action", event => actions.push(event.detail));
  try {
    await design.render(Column([Text({ value: "Owner surface" })]), owner, env.systemSession);
    const popup = await design.openDialog(Dialog({
      title: "Confirm security change",
      body: "This action terminates running processes."
    }, [Row([
      Button({ label: "Cancel", action: "cancel-security-mode" }),
      Button({ label: "Confirm", action: "confirm-security-mode", appId: "security.demo" })
    ])]), owner, env.systemSession, {
      dismissOnEscape: false,
      portalTarget: activityLayer,
      permissionPrompt: true
    });

    const popupHost = activityLayer.querySelector(".md3-popup-host");
    assert.ok(popupHost, "Design mounts the prompt in the caller's visible Activity layer");
    assert.equal(popupHost.dataset.popupWindow, "true");
    assert.equal(popupHost.dataset.popupPermission, "true");
    assert.equal(documentRef.body.querySelectorAll(".md3-popup-host").length, 1);
    const firstButton = documentRef.body.querySelector("button[data-component='Button'][data-action]");
    assert.ok(firstButton, "dialog buttons are rendered into the Design-owned popup portal");
    const trustedClick = { type: "click", target: firstButton, isTrusted: true };
    documentRef.dispatchEvent(trustedClick);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].action, "cancel-security-mode");
    assert.equal(actions[0].originalEvent, trustedClick,
      "the bridge forwards the original trusted browser event instead of manufacturing consent");

    const nested = await design.openPopup(Popup({ modal: true }, [Dialog({
      title: "Nested popup"
    }, [Row([Button({ label: "Nested confirm", action: "nested-confirm" })])])]), popup, env.systemSession);
    assert.equal(nested.id.startsWith("design-popup-"), true);
    const nestedButton = nested && [...documentRef.body.querySelectorAll("button[data-component='Button'][data-action]")]
      .find(button => button.dataset.action === "nested-confirm");
    assert.ok(nestedButton, "a popup can host another popup from the same Design API");
    const nestedClick = { type: "click", target: nestedButton, isTrusted: true };
    documentRef.dispatchEvent(nestedClick);
    assert.equal(actions.length, 2);
    assert.equal(actions[1].action, "nested-confirm");
    assert.equal(actions[1].originalEvent, nestedClick);

    const foreignSession = env.kernel.createSession({ appId: "foreign.popup", uid: "local" });
    await assert.rejects(design.openPopup(Popup({}, []), popup, foreignSession), error => error.code === "EACCES");
    assert.throws(() => design.closePopup(popup, foreignSession), error => error.code === "EACCES");

    assert.equal(design.closePopup(popup, env.systemSession), true);
    assert.equal(documentRef.body.querySelectorAll(".md3-popup-host").length, 0,
      "closing a parent recursively closes and removes its nested popups");
  } finally {
    design.dispose();
    dispose?.();
  }
});


test("system Design Back closes only the newest popup owned by the exact process session", async () => {
  const { env, dispose } = await createDesignEnvironment();
  const documentRef = new FakeDocument();
  const owner = new FakeElement("main", documentRef);
  documentRef.body.appendChild(owner);
  const design = new UiDesignPipeline({ router: env.modules.router, session: env.systemSession, documentRef });
  try {
    const first = await design.openDialog(Dialog({ title: "First" }, []), owner, env.systemSession);
    const second = await design.openDialog(Dialog({ title: "Second" }, []), owner, env.systemSession);
    const foreign = env.kernel.createSession({ appId: "foreign.back", uid: "local" });
    assert.equal(design.canGoBack(env.systemSession), true);
    assert.equal(design.canGoBack(foreign), false);
    assert.equal(design.back(foreign), false, "Back cannot dismiss another process' popup");
    assert.equal(design.back(env.systemSession), true);
    assert.equal(documentRef.body.querySelectorAll(".md3-popup-host").length, 1);
    assert.equal(design.closePopup(second, env.systemSession), false);
    assert.equal(design.back(env.systemSession), true);
    assert.equal(documentRef.body.querySelectorAll(".md3-popup-host").length, 0);
    assert.equal(design.back(env.systemSession), false);
    assert.equal(design.closePopup(first, env.systemSession), false);
  } finally {
    design.dispose();
    dispose?.();
  }
});

test("system Design semantic Row separates adjacent actions and wraps on narrow surfaces", async () => {
  const css = await readFile(new URL("../priv-app/com.system.design/design.css", import.meta.url), "utf8");
  const rowStart = css.indexOf(".design-row {");
  assert.notEqual(rowStart, -1, "System Design must define the shared semantic Row layout");
  const rowEnd = css.indexOf("}", rowStart);
  assert.notEqual(rowEnd, -1, "System Design Row rule must be closed");
  const rowRule = css.slice(rowStart, rowEnd);
  assert.match(rowRule, /display: flex;/);
  assert.match(rowRule, /align-items: center;/);
  assert.match(rowRule, /flex-wrap: wrap;/);
  assert.match(rowRule, /gap: 8px;/);
});

test("system transitions honor prefers-reduced-motion without starting Web Animations", async () => {
  const view = { matchMedia: query => ({ matches: query === "(prefers-reduced-motion: reduce)" }) };
  const documentRef = { defaultView: view, body: { appendChild() { throw new Error("must not create a transition clone"); } } };
  let opened = 0;
  let closed = 0;
  const dialog = {
    open: false,
    ownerDocument: documentRef,
    showModal() { this.open = true; opened++; },
    close() { this.open = false; closed++; }
  };
  await transitionPopup(null, dialog);
  assert.equal(opened, 1);
  assert.equal(dialog.open, true);
  await closePopup(dialog);
  assert.equal(closed, 1);
  assert.equal(dialog.open, false);
  const animatedTarget = {
    getBoundingClientRect() { return { left: 10, top: 10, width: 40, height: 40 }; },
    animate() { throw new Error("must not animate reduced-motion target"); }
  };
  assert.equal(await transitionSharedElement({ clone: {}, rect: { left: 0, top: 0, width: 20, height: 20 } },
    animatedTarget, { documentRef }), false);
});
