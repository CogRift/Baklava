const SVG_NS = "http://www.w3.org/2000/svg";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finitePositive = (value, fallback) =>
  Number.isFinite(value) && value > 0 ? value : fallback;

export function resolveEditorFieldZoom(currentZoom, factor, minZoom = 0.35, maxZoom = 2.5) {
  const current = finitePositive(currentZoom, 1);
  const multiplier = finitePositive(factor, 1);
  return clamp(current * multiplier, minZoom, maxZoom);
}

export function editorFieldPoint({
  clientX, clientY, rect, clientWidth, clientHeight,
  scrollLeft = 0, scrollTop = 0, zoom = 1
}) {
  const width = Math.max(1, Number(clientWidth) || 0);
  const height = Math.max(1, Number(clientHeight) || 0);
  const rectWidth = Math.max(1, Number(rect?.width) || width);
  const rectHeight = Math.max(1, Number(rect?.height) || height);
  const scaleX = width / rectWidth;
  const scaleY = height / rectHeight;
  const localX = (Number(clientX) - (Number(rect?.left) || 0)) * scaleX;
  const localY = (Number(clientY) - (Number(rect?.top) || 0)) * scaleY;
  const scale = finitePositive(zoom, 1);
  return {
    x: (localX + (Number(scrollLeft) || 0)) / scale,
    y: (localY + (Number(scrollTop) || 0)) / scale,
    localX,
    localY
  };
}

export function editorFieldAnchoredScroll({
  scrollLeft = 0, scrollTop = 0, localX = 0, localY = 0,
  zoom = 1, nextZoom = 1
}) {
  const current = finitePositive(zoom, 1);
  const next = finitePositive(nextZoom, current);
  const graphX = ((Number(scrollLeft) || 0) + (Number(localX) || 0)) / current;
  const graphY = ((Number(scrollTop) || 0) + (Number(localY) || 0)) / current;
  return {
    scrollLeft: graphX * next - (Number(localX) || 0),
    scrollTop: graphY * next - (Number(localY) || 0),
    graphX,
    graphY
  };
}

/**
 * System-owned EditorField component factory.
 *
 * The field has one scroll viewport, one zoomed extent and one graph-space
 * scene. SVG wires and graph nodes live inside that scene and are transformed
 * together exactly once. Applications may render the semantic EditorField
 * node through ui.design, then attach their own graph model to its slots.
 */
export function createEditorFieldElement(documentRef = globalThis.document, {
  label = "Editor field",
  fieldClassName = "",
  viewportClassName = "",
  sceneClassName = ""
} = {}) {
  if (!documentRef?.createElement || !documentRef?.createElementNS) {
    throw new TypeError("EditorField requires a DOM document");
  }

  const element = documentRef.createElement("section");
  element.className = ["system-editor-field", fieldClassName].filter(Boolean).join(" ");
  element.dataset.systemUiComponent = "EditorField";
  Object.assign(element.style, {
    position: "relative", display: "flex", flex: "1 1 auto",
    width: "100%", minWidth: "0", minHeight: "0", overflow: "hidden"
  });

  const viewport = documentRef.createElement("div");
  viewport.className = [
    "system-editor-field__viewport", viewportClassName
  ].filter(Boolean).join(" ");
  viewport.dataset.editorFieldViewport = "true";
  viewport.tabIndex = 0;
  viewport.setAttribute("role", "application");
  viewport.setAttribute("aria-label", String(label));
  Object.assign(viewport.style, {
    position: "relative", display: "block", flex: "1 1 auto",
    width: "100%", height: "100%", minWidth: "0", minHeight: "0",
    overflow: "auto", overscrollBehavior: "contain", touchAction: "none"
  });

  const extent = documentRef.createElement("div");
  extent.className = "system-editor-field__extent";
  extent.dataset.editorFieldExtent = "true";
  Object.assign(extent.style, {
    position: "relative", flex: "0 0 auto", minWidth: "100%", minHeight: "100%"
  });

  const scene = documentRef.createElement("div");
  scene.className = ["system-editor-field__scene", sceneClassName].filter(Boolean).join(" ");
  scene.dataset.editorFieldScene = "true";
  Object.assign(scene.style, {
    position: "relative", isolation: "isolate", transformOrigin: "0 0"
  });

  const svg = documentRef.createElementNS(SVG_NS, "svg");
  svg.classList.add("graph-wires");
  svg.setAttribute("aria-label", String(label) + " connections");
  svg.setAttribute("focusable", "false");
  Object.assign(svg.style, {
    position: "absolute", inset: "0", overflow: "visible",
    transformOrigin: "0 0", pointerEvents: "none"
  });

  const nodeLayer = documentRef.createElement("div");
  nodeLayer.className = "graph-node-layer";
  nodeLayer.dataset.editorFieldNodes = "true";
  Object.assign(nodeLayer.style, {
    position: "absolute", inset: "0", overflow: "visible",
    transformOrigin: "0 0"
  });

  scene.append(svg, nodeLayer);
  extent.append(scene);
  viewport.append(extent);
  element.append(viewport);

  return Object.freeze({ element, viewport, extent, scene, svg, nodeLayer });
}

function getFieldParts(field) {
  if (!field?.matches?.("[data-system-ui-component='EditorField']")) {
    throw new TypeError("EditorField camera requires a system EditorField element");
  }
  const viewport = field.querySelector("[data-editor-field-viewport]");
  const extent = field.querySelector("[data-editor-field-extent]");
  const scene = field.querySelector("[data-editor-field-scene]");
  const svg = scene?.querySelector("svg.graph-wires");
  const nodeLayer = scene?.querySelector("[data-editor-field-nodes]");
  if (!viewport || !extent || !scene || !svg || !nodeLayer) {
    throw new TypeError("EditorField DOM structure is incomplete");
  }
  return { element: field, viewport, extent, scene, svg, nodeLayer };
}

function isInteractiveTarget(target) {
  return Boolean(target?.closest?.(
    ".graph-node, button, input, select, textarea, a, [contenteditable='true'], [data-editor-field-interactive]"
  ));
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Camera/gesture controller shared by every system EditorField instance.
 * The controller never modifies graph data; it owns only viewport geometry.
 */
export class EditorFieldCamera {
  #parts;
  #abort = new AbortController();
  #zoom = 1;
  #minZoom;
  #maxZoom;
  #contentWidth = 1;
  #contentHeight = 1;
  #onViewportChange;
  #isSpacePressed;
  #mousePan = null;
  #touchPoints = new Map();
  #touchPan = null;
  #pinch = null;

  constructor(field, {
    initialZoom = 1,
    minZoom = 0.35,
    maxZoom = 2.5,
    onViewportChange = () => {},
    isSpacePressed = () => false
  } = {}) {
    this.#parts = getFieldParts(field);
    this.#minZoom = finitePositive(minZoom, 0.35);
    this.#maxZoom = Math.max(this.#minZoom, finitePositive(maxZoom, 2.5));
    this.#zoom = clamp(finitePositive(initialZoom, 1), this.#minZoom, this.#maxZoom);
    this.#onViewportChange = onViewportChange;
    this.#isSpacePressed = isSpacePressed;
    this.#bindEvents();
    this.#applyGeometry();
  }

  get element() { return this.#parts.element; }
  get viewport() { return this.#parts.viewport; }
  get extent() { return this.#parts.extent; }
  get scene() { return this.#parts.scene; }
  get svg() { return this.#parts.svg; }
  get nodeLayer() { return this.#parts.nodeLayer; }
  get zoom() { return this.#zoom; }
  get minZoom() { return this.#minZoom; }
  get maxZoom() { return this.#maxZoom; }

  setZoom(value, anchor = null) {
    const next = clamp(Number(value), this.#minZoom, this.#maxZoom);
    if (!Number.isFinite(next) || Math.abs(next - this.#zoom) < 0.000001) return false;
    const localX = anchor?.clientX === undefined
      ? this.viewport.clientWidth / 2
      : this.#localPoint(anchor.clientX, anchor.clientY).localX;
    const localY = anchor?.clientY === undefined
      ? this.viewport.clientHeight / 2
      : this.#localPoint(anchor.clientX, anchor.clientY).localY;
    const scroll = editorFieldAnchoredScroll({
      scrollLeft: this.viewport.scrollLeft,
      scrollTop: this.viewport.scrollTop,
      localX,
      localY,
      zoom: this.#zoom,
      nextZoom: next
    });
    this.#zoom = next;
    this.#applyGeometry();
    this.viewport.scrollLeft = scroll.scrollLeft;
    this.viewport.scrollTop = scroll.scrollTop;
    this.#notify();
    return true;
  }

  zoomBy(factor, anchor = null) {
    const next = resolveEditorFieldZoom(this.#zoom, factor, this.#minZoom, this.#maxZoom);
    return this.setZoom(next, anchor);
  }

  setContentSize(width, height) {
    this.#contentWidth = Math.max(1, Math.ceil(Number(width) || 1));
    this.#contentHeight = Math.max(1, Math.ceil(Number(height) || 1));
    this.#applyGeometry();
  }

  clientToGraph(clientX, clientY) {
    const point = this.#localPoint(clientX, clientY);
    return {
      x: (point.localX + this.viewport.scrollLeft) / this.#zoom,
      y: (point.localY + this.viewport.scrollTop) / this.#zoom
    };
  }

  #localPoint(clientX, clientY) {
    const viewport = this.viewport;
    const rect = viewport.getBoundingClientRect();
    const point = editorFieldPoint({
      clientX, clientY, rect,
      clientWidth: viewport.clientWidth,
      clientHeight: viewport.clientHeight,
      zoom: this.#zoom
    });
    return point;
  }

  #applyGeometry() {
    const viewport = this.viewport;
    const extent = this.extent;
    const scene = this.scene;
    extent.style.width = Math.max(this.#contentWidth * this.#zoom, viewport.clientWidth || 0) + "px";
    extent.style.height = Math.max(this.#contentHeight * this.#zoom, viewport.clientHeight || 0) + "px";
    scene.style.width = this.#contentWidth + "px";
    scene.style.height = this.#contentHeight + "px";
    scene.style.transformOrigin = "0 0";
    scene.style.transform = "scale(" + this.#zoom + ")";
  }

  #notify() {
    try { this.#onViewportChange(this); } catch { /* Rendering observers cannot break camera input. */ }
  }

  #bindEvents() {
    const { signal } = this.#abort;
    const viewport = this.viewport;

    viewport.addEventListener("scroll", () => this.#notify(), { signal, passive: true });
    viewport.addEventListener("wheel", event => this.#wheel(event), {
      signal, capture: true, passive: false
    });
    viewport.addEventListener("pointerdown", event => this.#pointerDown(event), {
      signal, capture: true
    });
    viewport.addEventListener("pointermove", event => this.#pointerMove(event), { signal });
    viewport.addEventListener("pointerup", event => this.#pointerUp(event), { signal });
    viewport.addEventListener("pointercancel", event => this.#pointerCancel(event), { signal });
    viewport.addEventListener("lostpointercapture", event => this.#pointerCancel(event), { signal });
  }

  #ownsEvent(event) {
    const owner = event.target?.closest?.("[data-editor-field-viewport]");
    return !owner || owner === this.viewport;
  }

  #wheel(event) {
    if (!this.#ownsEvent(event)) return;
    // The active graph viewport owns wheel even at a zoom bound. This prevents
    // browser scroll chaining/page movement while keeping wheel outside fields native.
    event.preventDefault();
    event.stopPropagation();
    const multiplier = event.deltaMode === 1 ? 16
      : event.deltaMode === 2 ? Math.max(1, this.viewport.clientHeight) : 1;
    const delta = Number(event.deltaY) * multiplier;
    if (!Number.isFinite(delta) || delta === 0) return;
    this.zoomBy(Math.exp(-delta * 0.0012), {
      clientX: event.clientX,
      clientY: event.clientY
    });
  }

  #pointerDown(event) {
    if (!this.#ownsEvent(event) || isInteractiveTarget(event.target)) return;
    const isTouch = event.pointerType === "touch";
    const isMousePan = event.button === 1 ||
      (event.button === 0 && this.#isSpacePressed());
    if (isTouch && event.button === 0) {
      this.#touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      try { this.viewport.setPointerCapture(event.pointerId); } catch {}
      this.#startTouchGesture();
      event.preventDefault();
      return;
    }
    if (!isMousePan) return;
    this.#mousePan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: this.viewport.scrollLeft,
      scrollTop: this.viewport.scrollTop
    };
    try { this.viewport.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
  }

  #startTouchGesture() {
    const points = [...this.#touchPoints.values()];
    this.#mousePan = null;
    this.#touchPan = null;
    this.#pinch = null;
    if (points.length >= 2) {
      const center = midpoint(points[0], points[1]);
      this.#pinch = {
        distance: Math.max(1, distance(points[0], points[1])),
        zoom: this.#zoom,
        anchor: this.clientToGraph(center.x, center.y)
      };
    } else if (points.length === 1) {
      this.#touchPan = {
        pointerId: [...this.#touchPoints.keys()][0],
        startX: points[0].x,
        startY: points[0].y,
        scrollLeft: this.viewport.scrollLeft,
        scrollTop: this.viewport.scrollTop
      };
    }
  }

  #pointerMove(event) {
    if (!this.#ownsEvent(event)) return;
    if (this.#touchPoints.has(event.pointerId)) {
      this.#touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const points = [...this.#touchPoints.values()];
      if (this.#pinch && points.length >= 2) {
        const center = midpoint(points[0], points[1]);
        const nextZoom = clamp(
          this.#pinch.zoom * distance(points[0], points[1]) / this.#pinch.distance,
          this.#minZoom, this.#maxZoom
        );
        this.#zoom = nextZoom;
        this.#applyGeometry();
        const local = this.#localPoint(center.x, center.y);
        this.viewport.scrollLeft = this.#pinch.anchor.x * nextZoom - local.localX;
        this.viewport.scrollTop = this.#pinch.anchor.y * nextZoom - local.localY;
        this.#notify();
      } else if (this.#touchPan) {
        this.viewport.scrollLeft = this.#touchPan.scrollLeft -
          (event.clientX - this.#touchPan.startX);
        this.viewport.scrollTop = this.#touchPan.scrollTop -
          (event.clientY - this.#touchPan.startY);
        this.#notify();
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!this.#mousePan || this.#mousePan.pointerId !== event.pointerId) return;
    this.viewport.scrollLeft = this.#mousePan.scrollLeft -
      (event.clientX - this.#mousePan.startX);
    this.viewport.scrollTop = this.#mousePan.scrollTop -
      (event.clientY - this.#mousePan.startY);
    this.#notify();
    event.preventDefault();
    event.stopPropagation();
  }

  #pointerUp(event) {
    if (this.#touchPoints.has(event.pointerId)) {
      this.#touchPoints.delete(event.pointerId);
      this.#startTouchGesture();
      event.stopPropagation();
      return;
    }
    if (this.#mousePan?.pointerId === event.pointerId) {
      this.#mousePan = null;
      this.#notify();
      event.stopPropagation();
    }
  }

  #pointerCancel(event) {
    if (this.#touchPoints.delete(event.pointerId)) this.#startTouchGesture();
    if (this.#mousePan?.pointerId === event.pointerId) this.#mousePan = null;
    this.#notify();
  }

  destroy() {
    this.#abort.abort();
    this.#mousePan = null;
    this.#touchPan = null;
    this.#pinch = null;
    this.#touchPoints.clear();
  }
}
