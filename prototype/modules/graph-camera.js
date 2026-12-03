const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function graphScreenToWorld(state, x, y) {
  const zoom = Math.max(0.0001, Number(state?.zoom) || 1);
  return {
    x: (x - (Number(state?.x) || 0)) / zoom,
    y: (y - (Number(state?.y) || 0)) / zoom
  };
}

export function graphWorldToScreen(state, x, y) {
  const zoom = Math.max(0.0001, Number(state?.zoom) || 1);
  return {
    x: x * zoom + (Number(state?.x) || 0),
    y: y * zoom + (Number(state?.y) || 0)
  };
}

export function graphZoomAt(state, point, factor, minZoom = 0.08, maxZoom = 1.8) {
  const previous = clamp(Number(state.zoom) || 1, minZoom, maxZoom);
  const next = clamp(previous * factor, minZoom, maxZoom);
  const world = graphScreenToWorld({ ...state, zoom: previous }, point.x, point.y);
  return {
    zoom: next,
    x: point.x - world.x * next,
    y: point.y - world.y * next
  };
}

export function graphFitBounds(bounds, viewport, {
  padding = 64,
  minZoom = 0.08,
  maxZoom = 1.8,
  maxFitZoom = 1
} = {}) {
  if (!bounds || !viewport || bounds.width <= 0 || bounds.height <= 0 ||
      viewport.width <= padding * 2 || viewport.height <= padding * 2) {
    return { zoom: 1, x: viewport?.width ? viewport.width / 2 : 0, y: viewport?.height ? viewport.height / 2 : 0 };
  }
  const zoom = clamp(
    Math.min(
      (viewport.width - padding * 2) / bounds.width,
      (viewport.height - padding * 2) / bounds.height,
      maxFitZoom
    ),
    minZoom,
    maxZoom
  );
  return {
    zoom,
    x: (viewport.width - bounds.width * zoom) / 2 - bounds.left * zoom,
    y: (viewport.height - bounds.height * zoom) / 2 - bounds.top * zoom
  };
}

export function graphBounds(records, measureNode = () => ({ width: 280, height: 180 })) {
  if (!Array.isArray(records) || records.length === 0) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const record of records) {
    const size = measureNode(record) || {};
    const width = Math.max(1, Number(size.width) || 280);
    const height = Math.max(1, Number(size.height) || 180);
    const x = Number(record.pos_x) || 0;
    const y = Number(record.pos_y) || 0;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Camera controller for Drawflow's precanvas. Owns pan/zoom and captures canvas
 * gestures before Drawflow only when the user is navigating, never when editing
 * nodes or connections.
 */
export function createGraphCamera(instance, element, {
  documentRef = globalThis.document,
  minZoom = 0.08,
  maxZoom = 1.8,
  wheelSensitivity = 0.0018
} = {}) {
  if (!instance || !element) throw new TypeError("Graph camera requires a Drawflow instance and canvas element");
  instance.zoom_min = minZoom;
  instance.zoom_max = maxZoom;

  let disposed = false;
  let spaceDown = false;
  let pan = null;
  const pointers = new Map();
  let pinch = null;

  const getState = () => ({
    x: Number(instance.canvas_x) || 0,
    y: Number(instance.canvas_y) || 0,
    zoom: Number(instance.zoom) || 1
  });

  function apply(state = getState()) {
    instance.canvas_x = state.x;
    instance.canvas_y = state.y;
    instance.zoom = state.zoom;
    if (instance.precanvas) {
      instance.precanvas.style.transform =
        "translate3d(" + state.x + "px, " + state.y + "px, 0) scale(" + state.zoom + ")";
      instance.precanvas.style.transformOrigin = "0 0";
    }
    instance.zoom_last_value = state.zoom;
  }

  function localPoint(clientX, clientY) {
    const rect = element.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function screenToWorld(localX, localY) {
    return graphScreenToWorld(getState(), localX, localY);
  }

  function worldToScreen(worldX, worldY) {
    return graphWorldToScreen(getState(), worldX, worldY);
  }

  function zoomAt(clientX, clientY, factor) {
    const state = graphZoomAt(getState(), localPoint(clientX, clientY), factor, minZoom, maxZoom);
    apply(state);
    return state;
  }

  function panBy(dx, dy) {
    const state = getState();
    apply({ ...state, x: state.x + dx, y: state.y + dy });
  }

  function fit() {
    const rect = element.getBoundingClientRect();
    const records = Object.values(instance.export().drawflow.Home.data);
    const bounds = graphBounds(records, record => {
      const nodeElement = element.querySelector("#node-" + CSS.escape(String(record.id)));
      return {
        width: nodeElement?.offsetWidth || 280,
        height: nodeElement?.offsetHeight || 180
      };
    });
    if (!bounds) return getState();
    const next = graphFitBounds(bounds, { width: rect.width, height: rect.height }, {
      padding: 64, minZoom, maxZoom, maxFitZoom: 1
    });
    apply(next);
    return next;
  }

  function reset() {
    const rect = element.getBoundingClientRect();
    const current = getState();
    const center = {
      x: (rect.width / 2 - current.x) / current.zoom,
      y: (rect.height / 2 - current.y) / current.zoom
    };
    apply({
      zoom: clamp(1, minZoom, maxZoom),
      x: rect.width / 2 - center.x,
      y: rect.height / 2 - center.y
    });
  }

  function centerOn(worldX, worldY, zoom = 0.6) {
    const rect = element.getBoundingClientRect();
    const nextZoom = clamp(zoom, minZoom, maxZoom);
    apply({
      zoom: nextZoom,
      x: rect.width / 2 - worldX * nextZoom,
      y: rect.height / 2 - worldY * nextZoom
    });
  }

  function isInteractive(target) {
    return Boolean(target?.closest?.(
      "button,input,textarea,select,[contenteditable=true],.drawflow-delete,.input,.output,.point"
    ));
  }
  function isNode(target) {
    return Boolean(target?.closest?.(".drawflow-node"));
  }
  function isBackground(target) {
    return Boolean(target?.closest?.(".graph-canvas,.parent-drawflow,.drawflow"));
  }

  function startPan(event) {
    pan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: getState()
    };
    element.classList.add("is-panning");
    try { element.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function pointerDown(event) {
    if (disposed || isInteractive(event.target)) return;
    if (event.pointerType === "touch") {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2) {
        const points = [...pointers.values()];
        pinch = {
          distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
          midpoint: {
            x: (points[0].x + points[1].x) / 2,
            y: (points[0].y + points[1].y) / 2
          }
        };
        pan = null;
        element.classList.add("is-panning");
        for (const id of pointers.keys()) {
          try { element.setPointerCapture(id); } catch {}
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!isNode(event.target)) startPan(event);
      return;
    }

    const isMiddle = event.button === 1;
    const isSpacePan = spaceDown && event.button === 0;
    const isBackgroundPan = event.button === 0 && isBackground(event.target) &&
      !isNode(event.target) && !event.target.closest?.(".connection");
    if (isMiddle || isSpacePan || isBackgroundPan) startPan(event);
  }

  function pointerMove(event) {
    if (pointers.has(event.pointerId)) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2 && pinch) {
        const points = [...pointers.values()];
        const nextDistance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
        const nextMidpoint = {
          x: (points[0].x + points[1].x) / 2,
          y: (points[0].y + points[1].y) / 2
        };
        const anchor = pinch.midpoint;
        zoomAt(anchor.x, anchor.y, nextDistance / Math.max(1, pinch.distance));
        panBy(nextMidpoint.x - pinch.midpoint.x, nextMidpoint.y - pinch.midpoint.y);
        pinch = { distance: nextDistance, midpoint: nextMidpoint };
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (!pan || pan.pointerId !== event.pointerId) return;
    apply({
      ...pan.origin,
      x: pan.origin.x + event.clientX - pan.startX,
      y: pan.origin.y + event.clientY - pan.startY
    });
    event.preventDefault();
    event.stopPropagation();
  }

  function finishPointer(event) {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pan?.pointerId === event.pointerId || pointers.size === 0) {
      pan = null;
      element.classList.remove("is-panning");
    }
  }

  function wheel(event) {
    if (disposed || isInteractive(event.target)) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    // Editor convention: the wheel always zooms towards the pointer. Ctrl/Cmd
    // trackpad gestures naturally follow the same path; the canvas never scrolls.
    const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
    const amount = clamp(delta, -600, 600);
    const direction = event.deltaMode === 0 ? wheelSensitivity : wheelSensitivity / 16;
    zoomAt(event.clientX, event.clientY, Math.exp(-amount * direction));
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function keyDown(event) {
    if (event.code === "Space" && !isInteractive(event.target)) {
      spaceDown = true;
      element.classList.add("space-pan-ready");
      event.preventDefault();
    }
  }
  function keyUp(event) {
    if (event.code === "Space") {
      spaceDown = false;
      element.classList.remove("space-pan-ready");
    }
  }
  function mouseDown(event) {
    // Drawflow uses a separate mousedown listener. Do not let it begin its own
    // editor_selected drag when this pointer gesture is already panning.
    if (pan && (event.button === 0 || event.button === 1)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  function touchStart(event) {
    if (pan || pointers.size > 1) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  function touchMove(event) {
    if (pan || pointers.size > 1) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  function touchEnd(event) {
    if (pointers.size > 0) event.stopImmediatePropagation();
  }

  element.addEventListener("pointerdown", pointerDown, true);
  element.addEventListener("pointermove", pointerMove, true);
  element.addEventListener("pointerup", finishPointer, true);
  element.addEventListener("pointercancel", finishPointer, true);
  element.addEventListener("lostpointercapture", finishPointer, true);
  element.addEventListener("mousedown", mouseDown, true);
  element.addEventListener("touchstart", touchStart, { passive: false, capture: true });
  element.addEventListener("touchmove", touchMove, { passive: false, capture: true });
  element.addEventListener("touchend", touchEnd, true);
  element.addEventListener("wheel", wheel, { passive: false, capture: true });
  documentRef?.addEventListener("keydown", keyDown);
  documentRef?.addEventListener("keyup", keyUp);

  return Object.freeze({
    fit,
    reset,
    zoomIn: (factor = 1.22) => zoomAt(
      element.getBoundingClientRect().left + element.clientWidth / 2,
      element.getBoundingClientRect().top + element.clientHeight / 2, factor
    ),
    zoomOut: (factor = 1 / 1.22) => zoomAt(
      element.getBoundingClientRect().left + element.clientWidth / 2,
      element.getBoundingClientRect().top + element.clientHeight / 2, factor
    ),
    zoomAt,
    panBy,
    centerOn,
    screenToWorld,
    worldToScreen,
    getState,
    dispose() {
      if (disposed) return;
      disposed = true;
      element.removeEventListener("pointerdown", pointerDown, true);
      element.removeEventListener("pointermove", pointerMove, true);
      element.removeEventListener("pointerup", finishPointer, true);
      element.removeEventListener("pointercancel", finishPointer, true);
      element.removeEventListener("lostpointercapture", finishPointer, true);
      element.removeEventListener("mousedown", mouseDown, true);
      element.removeEventListener("touchstart", touchStart, true);
      element.removeEventListener("touchmove", touchMove, true);
      element.removeEventListener("touchend", touchEnd, true);
      element.removeEventListener("wheel", wheel, true);
      documentRef?.removeEventListener("keydown", keyDown);
      documentRef?.removeEventListener("keyup", keyUp);
      pointers.clear();
      pan = null;
      pinch = null;
      element.classList.remove("is-panning", "space-pan-ready");
    }
  });
}
