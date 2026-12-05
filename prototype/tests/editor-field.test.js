import test from "node:test";
import assert from "node:assert/strict";
import {
  createEditorFieldElement,
  EditorFieldCamera,
  editorFieldAnchoredScroll,
  editorFieldPoint,
  editorFieldWheelZoomFactor,
  editorFieldGridStep,
  resolveEditorFieldZoom
} from "../modules/editor-field.js";

test("EditorField camera zoom is bounded and ignores invalid scale factors", () => {
  assert.equal(resolveEditorFieldZoom(1, 2), 2);
  assert.equal(resolveEditorFieldZoom(2.4, 2), 2.5);
  assert.equal(resolveEditorFieldZoom(0.4, 0.1), 0.35);
  assert.equal(resolveEditorFieldZoom(1, 0), 1);
  assert.equal(resolveEditorFieldZoom(Number.NaN, Number.NaN), 1);
});

test("EditorField wheel zoom factor is proportional to the current scale", () => {
  const factor = editorFieldWheelZoomFactor(-120);
  assert.ok(factor > 1);
  assert.ok(Math.abs(editorFieldWheelZoomFactor(120) * factor - 1) < 1e-12);
  assert.equal(editorFieldWheelZoomFactor(0), 1);
  assert.equal(editorFieldWheelZoomFactor(Number.NaN), 1);
  assert.equal(editorFieldWheelZoomFactor(-120, 0), factor);
  const atHalfScale = resolveEditorFieldZoom(0.5, factor, 0.1, 4);
  const atDoubleScale = resolveEditorFieldZoom(2, factor, 0.1, 4);
  assert.ok(Math.abs(atHalfScale / 0.5 - atDoubleScale / 2) < 1e-12,
    "the same wheel delta applies the same relative zoom at 0.5× and 2×");
});

test("EditorField adapts grid density to zoom without changing its world-space origin", () => {
  assert.equal(editorFieldGridStep(22, 1), 22);
  assert.equal(editorFieldGridStep(22, 0.5), 22);
  assert.equal(editorFieldGridStep(22, 0.1), 17.6);
  for (const zoom of [0.1, 0.12, 0.2, 0.35, 0.5, 0.7, 1, 2, 4]) {
    const step = editorFieldGridStep(22, zoom);
    assert.ok(step >= 18 / Math.sqrt(2) - 1e-8,
      `grid interval at ${zoom}× must stay large enough to avoid visual noise`);
    assert.ok(Number.isFinite(step) && step > 0);
  }
  assert.equal(editorFieldGridStep(18, 0.1), 18 * 0.1 * 8);
});

test("EditorField maps pointer coordinates through CSS scaling, scrolling and camera zoom", () => {
  const point = editorFieldPoint({
    clientX: 200,
    clientY: 100,
    rect: { left: 100, top: 50, width: 400, height: 200 },
    clientWidth: 800,
    clientHeight: 400,
    scrollLeft: 300,
    scrollTop: 50,
    zoom: 2
  });
  assert.deepEqual(point, { x: 250, y: 75, localX: 200, localY: 100 });
});

test("EditorField zoom keeps the graph point under the pointer stationary", () => {
  const before = {
    scrollLeft: 360,
    scrollTop: 180,
    localX: 140,
    localY: 80,
    zoom: 1.5
  };
  const changed = editorFieldAnchoredScroll({ ...before, nextZoom: 2.25 });
  assert.equal(changed.scrollLeft, 610);
  assert.equal(changed.scrollTop, 310);
  assert.equal((changed.scrollLeft + before.localX) / 2.25, changed.graphX);
  assert.equal((changed.scrollTop + before.localY) / 2.25, changed.graphY);
});

class FakeElement {
  constructor(name = "div") {
    this.name = name;
    this.className = "";
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.listeners = new Map();
    this.clientWidth = 500;
    this.clientHeight = 400;
    this.scrollLeft = 250;
    this.scrollTop = 200;
    this.tabIndex = -1;
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.ownerDocument = null;
  }
  matches(selector) {
    return selector === "[data-system-ui-component='EditorField']" &&
      this.dataset.systemUiComponent === "EditorField";
  }
  querySelector(selector) {
    if (selector === "[data-editor-field-viewport]") return this.viewport;
    if (selector === "[data-editor-field-extent]") return this.extent;
    if (selector === "[data-editor-field-scene]") return this.scene;
    if (selector === "svg.graph-wires") return this.svg;
    if (selector === "[data-editor-field-nodes]") return this.nodeLayer;
    return null;
  }
  addEventListener(type, callback, options) {
    const list = this.listeners.get(type) || [];
    list.push({ callback, options });
    this.listeners.set(type, list);
  }
  setPointerCapture() {}
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getBoundingClientRect() {
    return { left: 100, top: 50, width: 500, height: 400 };
  }
  closest(selector) {
    return selector === "[data-editor-field-viewport]" ? this : null;
  }
  append(...items) { this.children.push(...items); }
}

function createFakeField({ animation = null } = {}) {
  const field = new FakeElement("section");
  const view = animation ? {
    performance: { now: () => animation.now },
    requestAnimationFrame(callback) {
      const id = ++animation.nextId;
      animation.frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { animation.frames.delete(id); }
  } : null;
  field.ownerDocument = { defaultView: view };
  field.dataset.systemUiComponent = "EditorField";
  field.viewport = new FakeElement("viewport");
  field.viewport.dataset.editorFieldViewport = "true";
  field.extent = new FakeElement("extent");
  field.scene = new FakeElement("scene");
  field.scene.dataset.editorFieldScene = "true";
  field.svg = new FakeElement("svg");
  field.nodeLayer = new FakeElement("nodes");
  field.viewport.closest = selector =>
    selector === "[data-editor-field-viewport]" ? field.viewport : null;
  field.scene.querySelector = selector =>
    selector === "svg.graph-wires" ? field.svg :
      selector === "[data-editor-field-nodes]" ? field.nodeLayer : null;
  field.querySelector = selector => {
    if (selector === "[data-editor-field-viewport]") return field.viewport;
    if (selector === "[data-editor-field-extent]") return field.extent;
    if (selector === "[data-editor-field-scene]") return field.scene;
    return null;
  };
  return field;
}

function dispatch(element, type, event) {
  const listener = element.listeners.get(type)?.[0];
  assert.ok(listener, "expected " + type + " listener");
  const dispatched = {
    target: element,
    pointerType: "mouse",
    button: 0,
    pointerId: 1,
    clientX: 300,
    clientY: 150,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
    ...event
  };
  listener.callback(dispatched);
  return { ...dispatched, listener };
}

test("EditorField wheel zoom is pointer-anchored and blocks document scroll even at bounds", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  camera.setContentSize(2000, 1600);
  const oldGraph = camera.clientToGraph(300, 150);

  const wheel = dispatch(field.viewport, "wheel", {
    deltaY: -100,
    deltaMode: 0,
    ctrlKey: true,
    clientX: 300,
    clientY: 150
  });
  assert.equal(wheel.defaultPrevented, true);
  assert.equal(wheel.propagationStopped, true);
  assert.equal(wheel.listener.options.passive, false);
  assert.equal(wheel.listener.options.capture, true);
  assert.ok(camera.zoom > 1);
  const anchored = camera.clientToGraph(300, 150);
  assert.ok(Math.abs(anchored.x - oldGraph.x) < 1e-8);
  assert.ok(Math.abs(anchored.y - oldGraph.y) < 1e-8);

  const bounded = dispatch(field.viewport, "wheel", {
    deltaY: -100000,
    deltaMode: 0,
    ctrlKey: true,
    clientX: 300,
    clientY: 150
  });
  assert.equal(camera.zoom, 2.5);
  assert.equal(bounded.defaultPrevented, true);
  assert.equal(bounded.listener.options.passive, false);
  assert.equal(field.viewport.scrollLeft >= 0, true);
  camera.destroy();
});

test("EditorField wheel scrolls vertically, Shift+wheel scrolls horizontally, and Ctrl+wheel zooms", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  camera.setContentSize(2400, 1800);
  const initialZoom = camera.zoom;
  const initialLeft = field.viewport.scrollLeft;
  const initialTop = field.viewport.scrollTop;

  const vertical = dispatch(field.viewport, "wheel", {
    deltaY: 120, deltaX: 0, deltaMode: 0, clientX: 300, clientY: 150
  });
  assert.equal(vertical.defaultPrevented, true);
  assert.equal(camera.zoom, initialZoom, "normal wheel never changes zoom");
  assert.equal(field.viewport.scrollTop, initialTop + 120);
  assert.equal(field.viewport.scrollLeft, initialLeft);

  const horizontal = dispatch(field.viewport, "wheel", {
    deltaY: 120, deltaX: 0, deltaMode: 0, shiftKey: true, clientX: 300, clientY: 150
  });
  assert.equal(horizontal.defaultPrevented, true);
  assert.equal(camera.zoom, initialZoom);
  assert.equal(field.viewport.scrollLeft, initialLeft + 120);
  assert.equal(field.viewport.scrollTop, initialTop + 120);

  const zoom = dispatch(field.viewport, "wheel", {
    deltaY: -120, deltaX: 0, deltaMode: 0, ctrlKey: true, clientX: 300, clientY: 150
  });
  assert.equal(zoom.defaultPrevented, true);
  assert.ok(camera.zoom > initialZoom);
  assert.equal(field.viewport.scrollLeft >= 0, true);
  assert.equal(field.viewport.scrollTop >= 0, true);
  camera.destroy();
});

test("EditorField interpolates wheel zoom over animation frames and keeps the pointer anchor fixed", () => {
  const animation = { now: 0, nextId: 0, frames: new Map() };
  const field = createFakeField({ animation });
  const camera = new EditorFieldCamera(field);
  camera.setContentSize(2000, 1600);
  const anchor = { clientX: 300, clientY: 150 };
  const localX = 200;
  const localY = 100;
  const original = camera.clientToGraph(anchor.clientX, anchor.clientY);

  assert.equal(camera.zoomBy(2, anchor), true);
  assert.equal(camera.zoom, 1, "the first input schedules animation rather than jumping immediately");
  const firstFrame = animation.frames.values().next().value;
  animation.frames.clear();
  animation.now = 75;
  firstFrame(animation.now);
  assert.ok(camera.zoom > 1 && camera.zoom < 2, "intermediate frame must interpolate the target scale");
  const intermediate = camera.clientToGraph(anchor.clientX, anchor.clientY);
  assert.ok(Math.abs(intermediate.x - original.x) < 1e-8);
  assert.ok(Math.abs(intermediate.y - original.y) < 1e-8);

  const nextFrame = animation.frames.values().next().value;
  animation.frames.clear();
  animation.now = 250;
  nextFrame(animation.now);
  assert.equal(camera.zoom, 2);
  assert.equal(animation.frames.size, 0);
  camera.destroy();
});


test("EditorField exposes a virtually unbounded world and keeps graph coordinates stable when re-centering", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  camera.setContentSize(2400, 1800);
  const initial = camera.clientToGraph(300, 150);

  assert.ok(field.viewport.scrollLeft > 900_000);
  assert.match(field.scene.style.left, /^1000000px$/);
  assert.ok(Number.parseFloat(field.extent.style.width) > 2_000_000);
  assert.equal(field.viewport.style.backgroundSize, "22px 22px");

  field.viewport.scrollLeft = 0;
  field.viewport.scrollTop = 0;
  dispatch(field.viewport, "scroll", {});
  const afterLeftRecenter = camera.clientToGraph(300, 150);
  assert.ok(field.viewport.scrollLeft > 900_000);
  assert.ok(field.viewport.scrollTop > 900_000);
  assert.ok(camera.originX < -1_000_000);
  assert.ok(camera.originY < -1_000_000);
  assert.ok(Math.abs(afterLeftRecenter.x - (camera.originX +
    (field.viewport.scrollLeft + 200) / camera.zoom)) < 1e-8);
  assert.ok(Math.abs(afterLeftRecenter.x - (initial.x - 1_000_000)) < 1e-8);

  const maxLeft = camera.extent.style.width;
  field.viewport.scrollLeft = Number.parseFloat(maxLeft) - field.viewport.clientWidth;
  field.viewport.scrollTop = Number.parseFloat(camera.extent.style.height) - field.viewport.clientHeight;
  const beforeRightRecenter = camera.clientToGraph(300, 150);
  dispatch(field.viewport, "scroll", {});
  const afterRightRecenter = camera.clientToGraph(300, 150);
  assert.ok(Math.abs(afterRightRecenter.x - beforeRightRecenter.x) < 1e-8);
  assert.ok(Math.abs(afterRightRecenter.y - beforeRightRecenter.y) < 1e-8);
  assert.ok(camera.viewport.scrollLeft > 900_000);
  assert.ok(camera.viewport.scrollTop > 900_000);
  assert.equal(field.scene.style.left, (-camera.originX * camera.zoom) + "px");
  camera.destroy();
});


test("EditorField grid remains locked to graph coordinates through wheel scroll, zoom and world re-centering", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  camera.setContentSize(2400, 1800);
  const phase = (value, step) => ((value % step) + step) % step;
  const assertGridPhase = () => {
    const step = editorFieldGridStep(22, camera.zoom);
    const [x, y] = field.viewport.style.backgroundPosition.split(" ").map(Number.parseFloat);
    assert.ok(Math.abs(x - phase(-(camera.originX * camera.zoom + field.viewport.scrollLeft), step)) < 1e-8);
    assert.ok(Math.abs(y - phase(-(camera.originY * camera.zoom + field.viewport.scrollTop), step)) < 1e-8);
    assert.equal(field.extent.style.backgroundImage, undefined,
      "the virtual extent must not paint a second independently scrolling grid");
  };

  field.viewport.scrollLeft += 317;
  field.viewport.scrollTop += 149;
  dispatch(field.viewport, "scroll", {});
  assertGridPhase();

  camera.setZoom(0.7, { clientX: 300, clientY: 150 });
  assertGridPhase();

  field.viewport.scrollLeft = 0;
  field.viewport.scrollTop = 0;
  const before = camera.clientToGraph(300, 150);
  dispatch(field.viewport, "scroll", {});
  const after = camera.clientToGraph(300, 150);
  assert.ok(Math.abs(after.x - before.x) < 1e-8);
  assert.ok(Math.abs(after.y - before.y) < 1e-8);
  assertGridPhase();
  camera.destroy();
});

test("EditorField recentres after an API-created detached field is mounted", () => {
  const field = createFakeField();
  const viewport = field.viewport;
  let left = viewport.scrollLeft;
  let top = viewport.scrollTop;
  viewport.clientWidth = 0;
  viewport.clientHeight = 0;
  Object.defineProperties(viewport, {
    scrollLeft: {
      configurable: true,
      get: () => left,
      set: value => { if (viewport.clientWidth > 0) left = value; }
    },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: value => { if (viewport.clientHeight > 0) top = value; }
    }
  });

  const camera = new EditorFieldCamera(field);
  camera.setContentSize(2400, 1800);
  assert.equal(viewport.scrollLeft, 250, "the detached scroll assignment is ignored");
  assert.equal(viewport.scrollTop, 200);

  viewport.clientWidth = 500;
  viewport.clientHeight = 400;
  camera.setContentSize(2400, 1800);
  assert.ok(viewport.scrollLeft > 900_000);
  assert.ok(viewport.scrollTop > 900_000);
  const graphPoint = camera.clientToGraph(300, 150);
  assert.ok(Math.abs(graphPoint.x) < 250);
  assert.ok(Math.abs(graphPoint.y) < 200);
  camera.destroy();
});

test("EditorField zooming out preserves the pointer anchor without hitting the left edge", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  camera.setContentSize(1800, 1200);
  const anchor = { clientX: 350, clientY: 210 };
  const before = camera.clientToGraph(anchor.clientX, anchor.clientY);
  assert.equal(camera.setZoom(camera.minZoom, anchor), true);
  const after = camera.clientToGraph(anchor.clientX, anchor.clientY);
  assert.ok(Math.abs(after.x - before.x) < 1e-8);
  assert.ok(Math.abs(after.y - before.y) < 1e-8);
  assert.ok(field.viewport.scrollLeft > 0);
  assert.ok(field.viewport.scrollTop > 0);
  assert.ok(Math.abs(Number.parseFloat(field.viewport.style.backgroundSize) -
    editorFieldGridStep(22, camera.minZoom)) < 1e-8);
  assert.ok(Number.parseFloat(field.viewport.style.backgroundSize) >= 18 / Math.sqrt(2));
  camera.destroy();
});

test("EditorField re-centering does not interrupt an active background pan", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  dispatch(field.viewport, "pointerdown", {
    pointerType: "mouse", button: 1, pointerId: 7, clientX: 200, clientY: 150
  });
  field.viewport.scrollLeft = 0;
  dispatch(field.viewport, "scroll", {});
  const recentered = field.viewport.scrollLeft;
  dispatch(field.viewport, "pointermove", {
    pointerType: "mouse", button: 1, pointerId: 7, clientX: 220, clientY: 150
  });
  assert.equal(field.viewport.scrollLeft, recentered - 20);
  camera.destroy();
});

test("EditorField leaves explicitly interactive wire hit targets to the graph editor", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field);
  const wireHit = {
    closest(selector) {
      if (selector.includes(".graph-edge-hit")) return this;
      if (selector === "[data-editor-field-viewport]") return field.viewport;
      return null;
    }
  };
  const event = dispatch(field.viewport, "pointerdown", {
    target: wireHit, pointerType: "mouse", button: 0, pointerId: 9,
    clientX: 250, clientY: 160
  });
  assert.notEqual(field.viewport.style.cursor, "grabbing", "wire selection must not start background panning");
  assert.equal(event.defaultPrevented, undefined, "wire pointerdown must reach the graph editor");
  camera.destroy();
});

test("EditorField background supports primary-button drag and two-finger pinch without touching graph data", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field, { isSpacePressed: () => false });
  const startLeft = field.viewport.scrollLeft;
  const startTop = field.viewport.scrollTop;
  dispatch(field.viewport, "pointerdown", {
    pointerType: "mouse", button: 0, pointerId: 4, clientX: 200, clientY: 150
  });
  assert.equal(field.viewport.style.cursor, "grabbing");
  const move = dispatch(field.viewport, "pointermove", {
    pointerType: "mouse", button: 0, pointerId: 4, clientX: 250, clientY: 170
  });
  assert.equal(field.viewport.scrollLeft, startLeft - 50);
  assert.equal(field.viewport.scrollTop, startTop - 20);
  assert.equal(move.defaultPrevented, true);
  dispatch(field.viewport, "pointerup", { pointerType: "mouse", button: 0, pointerId: 4 });
  assert.equal(field.viewport.style.cursor, "grab", "cursor is restored after panning ends");

  const touchField = createFakeField();
  const touchCamera = new EditorFieldCamera(touchField);
  dispatch(touchField.viewport, "pointerdown", {
    pointerType: "touch", button: 0, pointerId: 10, clientX: 200, clientY: 120
  });
  dispatch(touchField.viewport, "pointerdown", {
    pointerType: "touch", button: 0, pointerId: 11, clientX: 300, clientY: 120
  });
  dispatch(touchField.viewport, "pointermove", {
    pointerType: "touch", button: 0, pointerId: 11, clientX: 400, clientY: 120
  });
  assert.ok(touchCamera.zoom > 1.9 && touchCamera.zoom <= touchCamera.maxZoom);
  camera.destroy();
  touchCamera.destroy();
});

test("system EditorField factory creates one shared viewport, extent, SVG and node scene", () => {
  const created = [];
  const documentRef = {
    createElement(name) {
      const element = new FakeElement(name);
      created.push(element);
      return element;
    },
    createElementNS(namespace, name) {
      assert.equal(namespace, "http://www.w3.org/2000/svg");
      const element = new FakeElement(name);
      created.push(element);
      return element;
    }
  };
  const field = createEditorFieldElement(documentRef, { label: "Graph" });
  assert.equal(field.element.dataset.systemUiComponent, "EditorField");
  assert.equal(field.viewport.dataset.editorFieldViewport, "true");
  assert.equal(field.extent.dataset.editorFieldExtent, "true");
  assert.equal(field.scene.dataset.editorFieldScene, "true");
  assert.equal(field.nodeLayer.dataset.editorFieldNodes, "true");
  assert.deepEqual(field.scene.children, [field.svg, field.nodeLayer]);
  assert.deepEqual(field.extent.children, [field.scene]);
  assert.deepEqual(field.viewport.children, [field.extent]);
  assert.deepEqual(field.element.children, [field.viewport]);
});
