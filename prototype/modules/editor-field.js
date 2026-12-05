const SVG_NS = "http://www.w3.org/2000/svg";
// Native scroll containers have finite browser limits. A large, re-centered
// graph-space window gives the editor an effectively unbounded camera.
const WORLD_MARGIN = 1_000_000;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finitePositive = (value, fallback) =>
  Number.isFinite(value) && value > 0 ? value : fallback;
const finiteNumber = (value, fallback) =>
  Number.isFinite(Number(value)) ? Number(value) : fallback;
const positiveModulo = (value, divisor) =>
  ((value % divisor) + divisor) % divisor;

export function resolveEditorFieldZoom(currentZoom, factor, minZoom = 0.35, maxZoom = 2.5) {
  const current = finitePositive(currentZoom, 1);
  const multiplier = finitePositive(factor, 1);
  return clamp(current * multiplier, minZoom, maxZoom);
}

/** Wheel zoom is multiplicative: the same wheel delta always applies the same percentage change. */
export function editorFieldWheelZoomFactor(deltaPixels, sensitivity = 0.0012) {
  const delta = Number(deltaPixels);
  if (!Number.isFinite(delta)) return 1;
  const rate = finitePositive(sensitivity, 0.0012);
  return Math.exp(clamp(-delta * rate, -4, 4));
}

/**
 * Keep the visible dot grid legible at every zoom level. The world spacing is
 * snapped to powers of two, so all grid points remain aligned to the same
 * graph-space origin while the on-screen interval never collapses into noise.
 */
export function editorFieldGridStep(gridSize = 22, zoom = 1, minScreenSpacing = 18) {
  const baseStep = finitePositive(gridSize, 22) * finitePositive(zoom, 1);
  const target = finitePositive(minScreenSpacing, 18);
  const level = clamp(Math.round(Math.log2(target / baseStep)), 0, 12);
  return baseStep * (2 ** level);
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
    width: "100%", height: "100%", minWidth: "0", minHeight: "240px", overflow: "hidden"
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
    overflow: "auto", overscrollBehavior: "contain", touchAction: "none",
    scrollbarWidth: "none", scrollbarGutter: "auto", msOverflowStyle: "none", cursor: "grab",
    backgroundColor: "var(--editor-field-background, #111c29)",
    backgroundImage: "radial-gradient(var(--editor-field-grid-color, #40546a) 1px, transparent 1px)",
    backgroundRepeat: "repeat"
  });

  const extent = documentRef.createElement("div");
  extent.className = "system-editor-field__extent";
  extent.dataset.editorFieldExtent = "true";
  Object.assign(extent.style, {
    position: "relative", flex: "0 0 auto", minWidth: "100%", minHeight: "100%",
    overflow: "hidden", backgroundColor: "transparent"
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
    // The SVG plane itself must not intercept clicks on graph nodes or ports.
    // Individual edge hit-paths opt back in with pointer-events:stroke.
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

export function getEditorFieldParts(field) {
  if (field?.dataset?.systemUiComponent !== "EditorField") {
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

function isInteractiveTarget(target, viewport) {
  const interactive = target?.closest?.(
    ".graph-edge-hit, .graph-node, button, input, select, textarea, a, [contenteditable='true'], [data-editor-field-interactive]"
  );
  if (!interactive) return false;
  // An inner EditorField lives inside an outer graph node. That ancestor node
  // must not make the entire nested canvas inert; only interactive elements
  // owned by this exact viewport suppress its background pan gesture.
  return interactive.closest?.("[data-editor-field-viewport]") === viewport;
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
  #worldWidth = WORLD_MARGIN * 2 + 1;
  #worldHeight = WORLD_MARGIN * 2 + 1;
  #originX = -WORLD_MARGIN;
  #originY = -WORLD_MARGIN;
  #gridSize;
  #pendingInitialCenter = false;
  #initialCenterObserver = null;
  #initialCenterFrame = null;
  #onViewportChange;
  #mousePan = null;
  #touchPoints = new Map();
  #touchPan = null;
  #pinch = null;
  #zoomAnimationFrame = null;
  #zoomAnimationStart = 0;
  #zoomAnimationFrom = 1;
  #zoomAnimationTo = 1;
  #zoomAnimationAnchor = null;
  #zoomAnimationDuration = 150;

  constructor(field, {
    initialZoom = 1,
    minZoom = 0.35,
    maxZoom = 2.5,
    gridSize = 22,
    initialOriginX = -WORLD_MARGIN,
    initialOriginY = -WORLD_MARGIN,
    initialScrollLeft = null,
    initialScrollTop = null,
    onViewportChange = () => {}
  } = {}) {
    this.#parts = getEditorFieldParts(field);
    this.#minZoom = finitePositive(minZoom, 0.35);
    this.#maxZoom = Math.max(this.#minZoom, finitePositive(maxZoom, 2.5));
    this.#zoom = clamp(finitePositive(initialZoom, 1), this.#minZoom, this.#maxZoom);
    this.#gridSize = finitePositive(gridSize, 22);
    this.#originX = finiteNumber(initialOriginX, -WORLD_MARGIN);
    this.#originY = finiteNumber(initialOriginY, -WORLD_MARGIN);
    this.#pendingInitialCenter = !Number.isFinite(initialScrollLeft) &&
      !Number.isFinite(initialScrollTop);
    this.#onViewportChange = onViewportChange;
    this.#bindEvents();
    this.#applyGeometry();
    if (Number.isFinite(initialScrollLeft)) this.viewport.scrollLeft = initialScrollLeft;
    if (Number.isFinite(initialScrollTop)) this.viewport.scrollTop = initialScrollTop;
    if (this.#pendingInitialCenter) {
      if (!this.#centerInitialWorld()) this.#observeInitialCenter();
    }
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
  get originX() { return this.#originX; }
  get originY() { return this.#originY; }

  setZoom(value, anchor = null) {
    const next = clamp(Number(value), this.#minZoom, this.#maxZoom);
    if (!Number.isFinite(next) || Math.abs(next - this.#zoom) < 0.000001) return false;
    this.#cancelZoomAnimation();
    this.#applyZoom(next, anchor);
    return true;
  }

  zoomBy(factor, anchor = null) {
    const baseZoom = this.#zoomAnimationFrame !== null
      ? this.#zoomAnimationTo : this.#zoom;
    const next = resolveEditorFieldZoom(baseZoom, factor, this.#minZoom, this.#maxZoom);
    if (Math.abs(next - baseZoom) < 0.000001) return false;
    const view = this.element.ownerDocument?.defaultView;
    const requestFrame = view?.requestAnimationFrame?.bind(view);
    if (typeof requestFrame !== "function") return this.setZoom(next, anchor);

    this.#cancelZoomAnimation();
    this.#zoomAnimationFrom = this.#zoom;
    this.#zoomAnimationTo = next;
    this.#zoomAnimationAnchor = anchor;
    this.#zoomAnimationStart = Number(view.performance?.now?.()) || 0;
    const distance = Math.abs(Math.log(next / Math.max(this.#zoom, 0.000001)));
    // Keep interpolation, but shorten its tail substantially: touch gestures
    // should track the finger instead of feeling like a delayed spring.
    this.#zoomAnimationDuration = clamp(58 + distance * 22, 58, 96);
    const tick = timestamp => {
      this.#zoomAnimationFrame = null;
      const elapsed = Math.max(0, Number(timestamp) - this.#zoomAnimationStart);
      const progress = clamp(elapsed / this.#zoomAnimationDuration, 0, 1);
      // A lighter quadratic ease preserves visual continuity without the
      // long inertial tail that made mobile pinch/wheel input feel detached.
      const eased = 1 - Math.pow(1 - progress, 2);
      const current = this.#zoomAnimationFrom +
        (this.#zoomAnimationTo - this.#zoomAnimationFrom) * eased;
      this.#applyZoom(progress >= 1 ? this.#zoomAnimationTo : current, this.#zoomAnimationAnchor);
      if (progress < 1) {
        this.#zoomAnimationFrame = requestFrame(tick);
      } else {
        this.#zoomAnimationAnchor = null;
      }
    };
    this.#zoomAnimationFrame = requestFrame(tick);
    return true;
  }

  #applyZoom(next, anchor = null) {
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
    this.#syncScroll();
  }

  #cancelZoomAnimation() {
    if (this.#zoomAnimationFrame === null) return;
    const view = this.element.ownerDocument?.defaultView;
    try { view?.cancelAnimationFrame?.(this.#zoomAnimationFrame); } catch {}
    this.#zoomAnimationFrame = null;
    this.#zoomAnimationAnchor = null;
  }

  #centerInitialWorld() {
    if (!this.#pendingInitialCenter ||
        this.viewport.clientWidth <= 0 || this.viewport.clientHeight <= 0) return false;
    this.#applyGeometry();
    this.viewport.scrollLeft = -this.#originX * this.#zoom;
    this.viewport.scrollTop = -this.#originY * this.#zoom;
    this.#applyGridPlacement();
    this.#pendingInitialCenter = false;
    this.#initialCenterObserver?.disconnect?.();
    this.#initialCenterObserver = null;
    const view = this.element.ownerDocument?.defaultView;
    if (this.#initialCenterFrame !== null) {
      try { view?.cancelAnimationFrame?.(this.#initialCenterFrame); } catch {}
      this.#initialCenterFrame = null;
    }
    this.#notify();
    return true;
  }

  #observeInitialCenter() {
    if (!this.#pendingInitialCenter || this.#initialCenterObserver ||
        this.#initialCenterFrame !== null) return;
    const view = this.element.ownerDocument?.defaultView;
    const Observer = view?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof Observer === "function") {
      this.#initialCenterObserver = new Observer(() => {
        this.#centerInitialWorld();
      });
      this.#initialCenterObserver.observe(this.viewport);
      return;
    }
    const requestFrame = view?.requestAnimationFrame?.bind(view);
    if (typeof requestFrame === "function") {
      this.#initialCenterFrame = requestFrame(() => {
        this.#initialCenterFrame = null;
        this.#centerInitialWorld();
      });
    }
  }

  setContentSize(width, height) {
    this.#contentWidth = Math.max(1, Math.ceil(Number(width) || 1));
    this.#contentHeight = Math.max(1, Math.ceil(Number(height) || 1));
    this.#applyGeometry();
    if (this.#pendingInitialCenter && !this.#centerInitialWorld()) {
      this.#observeInitialCenter();
    }
  }

  clientToGraph(clientX, clientY) {
    const point = this.#localPoint(clientX, clientY);
    return {
      x: this.#originX + (point.localX + this.viewport.scrollLeft) / this.#zoom,
      y: this.#originY + (point.localY + this.viewport.scrollTop) / this.#zoom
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
    // The scroll window is deliberately much larger than the current graph.
    // Its origin is virtual and is shifted as the camera approaches an edge.
    this.#worldWidth = Math.max(this.#contentWidth + WORLD_MARGIN * 2,
      (viewport.clientWidth || 0) / this.#zoom + WORLD_MARGIN * 2);
    this.#worldHeight = Math.max(this.#contentHeight + WORLD_MARGIN * 2,
      (viewport.clientHeight || 0) / this.#zoom + WORLD_MARGIN * 2);
    extent.style.width = this.#worldWidth * this.#zoom + "px";
    extent.style.height = this.#worldHeight * this.#zoom + "px";
    scene.style.width = this.#contentWidth + "px";
    scene.style.height = this.#contentHeight + "px";
    scene.style.transformOrigin = "0 0";
    scene.style.transform = "scale(" + this.#zoom + ")";
    this.#applyScenePlacement();
  }

  #applyScenePlacement() {
    this.scene.style.left = (-this.#originX * this.#zoom) + "px";
    this.scene.style.top = (-this.#originY * this.#zoom) + "px";
    this.#applyGridPlacement();
  }

  #applyGridPlacement() {
    // At low zoom, use a coarser power-of-two world interval instead of
    // shrinking every dot toward sub-pixel spacing. Power-of-two intervals
    // preserve alignment with the same graph-space origin at every zoom.
    const step = editorFieldGridStep(this.#gridSize, this.#zoom);
    const phaseX = positiveModulo(
      -(this.#originX * this.#zoom + this.viewport.scrollLeft), step
    );
    const phaseY = positiveModulo(
      -(this.#originY * this.#zoom + this.viewport.scrollTop), step
    );
    this.viewport.style.backgroundSize = step + "px " + step + "px";
    this.viewport.style.backgroundPosition = phaseX + "px " + phaseY + "px";
  }

  #syncScroll() {
    this.#recenterIfNeeded();
    this.#applyGridPlacement();
    this.#notify();
  }

  #recenterAxis(axis) {
    const horizontal = axis === "x";
    const scrollKey = horizontal ? "scrollLeft" : "scrollTop";
    const viewportSize = horizontal ? this.viewport.clientWidth : this.viewport.clientHeight;
    const worldSize = horizontal ? this.#worldWidth : this.#worldHeight;
    const maxScroll = Math.max(0, worldSize * this.#zoom - viewportSize);
    const current = Math.max(0, Number(this.viewport[scrollKey]) || 0);
    const edge = Math.min(WORLD_MARGIN * this.#zoom * 0.25, maxScroll * 0.25);
    if (maxScroll <= edge * 2 || (current > edge && current < maxScroll - edge)) return false;

    const target = maxScroll / 2;
    const correction = target - current;
    if (Math.abs(correction) < 1) return false;
    if (horizontal) this.#originX += (current - target) / this.#zoom;
    else this.#originY += (current - target) / this.#zoom;
    this.viewport[scrollKey] = target;

    // Keep an active drag's reference scroll in the same rebased coordinate
    // frame, otherwise the next pointermove would produce a visible jump.
    const startAxis = horizontal ? "startX" : "startY";
    const lastAxis = horizontal ? "lastX" : "lastY";
    if (this.#mousePan) {
      this.#mousePan[scrollKey] = target;
      this.#mousePan[startAxis] = this.#mousePan[lastAxis] ?? this.#mousePan[startAxis];
    }
    if (this.#touchPan) {
      this.#touchPan[scrollKey] = target;
      this.#touchPan[startAxis] = this.#touchPan[lastAxis] ?? this.#touchPan[startAxis];
    }
    this.#applyScenePlacement();
    return true;
  }

  #recenterIfNeeded() {
    this.#recenterAxis("x");
    this.#recenterAxis("y");
  }

  #notify() {
    try { this.#onViewportChange(this); } catch { /* Rendering observers cannot break camera input. */ }
  }

  #bindEvents() {
    const { signal } = this.#abort;
    const viewport = this.viewport;

    viewport.addEventListener("scroll", () => this.#syncScroll(), {
      signal, passive: true
    });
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
    // EditorField owns all wheel gestures while the pointer is over it, so
    // neither the document nor a parent/nested camera can steal the gesture.
    event.preventDefault();
    event.stopPropagation();
    const multiplier = event.deltaMode === 1 ? 16
      : event.deltaMode === 2 ? Math.max(1, this.viewport.clientHeight) : 1;
    const deltaY = Number(event.deltaY) * multiplier;
    const deltaX = Number(event.deltaX) * multiplier;

    if (event.ctrlKey || event.metaKey) {
      if (!Number.isFinite(deltaY) || deltaY === 0) return;
      this.zoomBy(editorFieldWheelZoomFactor(deltaY), {
        clientX: event.clientX,
        clientY: event.clientY
      });
      return;
    }

    if (event.shiftKey) {
      const horizontalDelta = deltaY || deltaX;
      if (!Number.isFinite(horizontalDelta) || horizontalDelta === 0) return;
      this.viewport.scrollLeft += horizontalDelta;
    } else {
      if (!Number.isFinite(deltaY) || deltaY === 0) return;
      this.viewport.scrollTop += deltaY;
    }
    this.#syncScroll();
  }

  #pointerDown(event) {
    if (!this.#ownsEvent(event) || isInteractiveTarget(event.target, this.viewport)) return;
    const isTouch = event.pointerType === "touch";
    // Primary-button drag on empty space pans the world. Middle-button drag
    // remains supported as an alternative; nodes and controls are filtered above.
    const isMousePan = event.button === 0 || event.button === 1;
    if (isTouch && event.button === 0) {
      this.#touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      try { this.viewport.setPointerCapture(event.pointerId); } catch {}
      this.#startTouchGesture();
      event.preventDefault();
      return;
    }
    if (!isMousePan) return;
    this.#cancelZoomAnimation();
    this.#mousePan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      scrollLeft: this.viewport.scrollLeft,
      scrollTop: this.viewport.scrollTop,
      previousCursor: this.viewport.style.cursor || "grab"
    };
    this.viewport.classList?.add?.("is-panning");
    this.viewport.style.cursor = "grabbing";
    try { this.viewport.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
    event.stopPropagation();
  }

  #startTouchGesture() {
    this.#cancelZoomAnimation();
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
        this.viewport.scrollLeft = (this.#pinch.anchor.x - this.#originX) * nextZoom - local.localX;
        this.viewport.scrollTop = (this.#pinch.anchor.y - this.#originY) * nextZoom - local.localY;
        this.#syncScroll();
      } else if (this.#touchPan) {
        this.viewport.scrollLeft = this.#touchPan.scrollLeft -
          (event.clientX - this.#touchPan.startX);
        this.viewport.scrollTop = this.#touchPan.scrollTop -
          (event.clientY - this.#touchPan.startY);
        this.#touchPan.lastX = event.clientX;
        this.#touchPan.lastY = event.clientY;
        this.#syncScroll();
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
    this.#mousePan.lastX = event.clientX;
    this.#mousePan.lastY = event.clientY;
    this.#syncScroll();
    event.preventDefault();
    event.stopPropagation();
  }

  #finishMousePan() {
    if (!this.#mousePan) return false;
    this.viewport.classList?.remove?.("is-panning");
    this.viewport.style.cursor = this.#mousePan.previousCursor || "grab";
    this.#mousePan = null;
    this.#notify();
    return true;
  }

  #pointerUp(event) {
    if (this.#touchPoints.has(event.pointerId)) {
      this.#touchPoints.delete(event.pointerId);
      this.#startTouchGesture();
      event.stopPropagation();
      return;
    }
    if (this.#mousePan?.pointerId === event.pointerId) {
      this.#finishMousePan();
      event.stopPropagation();
    }
  }

  #pointerCancel(event) {
    if (this.#touchPoints.delete(event.pointerId)) this.#startTouchGesture();
    if (this.#mousePan?.pointerId === event.pointerId) this.#finishMousePan();
    else this.#notify();
  }

  destroy() {
    this.#cancelZoomAnimation();
    this.#initialCenterObserver?.disconnect?.();
    this.#initialCenterObserver = null;
    if (this.#initialCenterFrame !== null) {
      const view = this.element.ownerDocument?.defaultView;
      try { view?.cancelAnimationFrame?.(this.#initialCenterFrame); } catch {}
      this.#initialCenterFrame = null;
    }
    this.#abort.abort();
    this.#mousePan = null;
    this.#touchPan = null;
    this.#pinch = null;
    this.#touchPoints.clear();
  }
}
