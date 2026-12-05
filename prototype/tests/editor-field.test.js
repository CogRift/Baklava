import test from "node:test";
import assert from "node:assert/strict";
import {
  createEditorFieldElement,
  EditorFieldCamera,
  editorFieldAnchoredScroll,
  editorFieldPoint,
  resolveEditorFieldZoom
} from "../modules/editor-field.js";

test("EditorField camera zoom is bounded and ignores invalid scale factors", () => {
  assert.equal(resolveEditorFieldZoom(1, 2), 2);
  assert.equal(resolveEditorFieldZoom(2.4, 2), 2.5);
  assert.equal(resolveEditorFieldZoom(0.4, 0.1), 0.35);
  assert.equal(resolveEditorFieldZoom(1, 0), 1);
  assert.equal(resolveEditorFieldZoom(Number.NaN, Number.NaN), 1);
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

function createFakeField() {
  const field = new FakeElement("section");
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
  const oldGraphX = (field.viewport.scrollLeft + 200) / camera.zoom;
  const oldGraphY = (field.viewport.scrollTop + 100) / camera.zoom;

  const wheel = dispatch(field.viewport, "wheel", {
    deltaY: -100,
    deltaMode: 0,
    clientX: 300,
    clientY: 150
  });
  assert.equal(wheel.defaultPrevented, true);
  assert.equal(wheel.propagationStopped, true);
  assert.equal(wheel.listener.options.passive, false);
  assert.equal(wheel.listener.options.capture, true);
  assert.ok(camera.zoom > 1);
  assert.equal((field.viewport.scrollLeft + 200) / camera.zoom, oldGraphX);
  assert.equal((field.viewport.scrollTop + 100) / camera.zoom, oldGraphY);

  const bounded = dispatch(field.viewport, "wheel", {
    deltaY: -100000,
    deltaMode: 0,
    clientX: 300,
    clientY: 150
  });
  assert.equal(camera.zoom, 2.5);
  assert.equal(bounded.defaultPrevented, true);
  assert.equal(bounded.listener.options.passive, false);
  assert.equal(field.viewport.scrollLeft >= 0, true);
  camera.destroy();
});

test("EditorField background supports mouse pan and two-finger pinch without touching graph data", () => {
  const field = createFakeField();
  const camera = new EditorFieldCamera(field, { isSpacePressed: () => false });
  const startLeft = field.viewport.scrollLeft;
  dispatch(field.viewport, "pointerdown", {
    pointerType: "mouse", button: 1, pointerId: 4, clientX: 200, clientY: 150
  });
  const move = dispatch(field.viewport, "pointermove", {
    pointerType: "mouse", button: 1, pointerId: 4, clientX: 250, clientY: 170
  });
  assert.equal(field.viewport.scrollLeft, startLeft - 50);
  assert.equal(move.options, undefined);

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
