const activeTransitions = new WeakMap();

export function getSharedElementTransform(from, to) {
  for (const rect of [from, to]) {
    if (!rect || !["left", "top", "width", "height"].every(key => Number.isFinite(rect[key]))) {
      throw new TypeError("shared element rectangles must contain finite left/top/width/height");
    }
    if (rect.width <= 0 || rect.height <= 0) throw new RangeError("shared element dimensions must be positive");
  }
  return {
    translateX: to.left - from.left,
    translateY: to.top - from.top,
    scaleX: to.width / from.width,
    scaleY: to.height / from.height
  };
}

/**
 * @experimental
 * Generate damped spring progress keyframes for an element transition.
 * Example: springKeyframes({from:0,to:1}).forEach(frame => ...).
 */
export function springKeyframes({
  from = 0, to = 1, duration = 420, stiffness = 210, damping = 24, mass = 1, samples = 32
} = {}) {
  for (const value of [from, to, duration, stiffness, damping, mass, samples]) {
    if (!Number.isFinite(value)) throw new TypeError("Spring parameters must be finite");
  }
  if (duration <= 0 || stiffness <= 0 || damping < 0 || mass <= 0 || samples < 2) {
    throw new RangeError("Invalid spring parameters");
  }
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const wd = omega * Math.sqrt(Math.max(0.0001, 1 - zeta * zeta));
  const endTime = duration / 1000;
  const raw = time => {
    const envelope = Math.exp(-zeta * omega * time);
    const oscillation = Math.cos(wd * time) + (zeta * omega / wd) * Math.sin(wd * time);
    return 1 - envelope * oscillation;
  };
  const finalValue = raw(endTime);
  return Array.from({ length: samples + 1 }, (_, index) => {
    const progress = index / samples;
    const physical = raw(progress * endTime) / finalValue;
    return {
      offset: progress,
      value: from + (to - from) * physical
    };
  });
}

function cancelOpenTransition(dialog) {
  const state = activeTransitions.get(dialog);
  if (!state) return;
  state.animations.forEach(animation => animation.cancel());
  state.clone.remove();
  state.targetElement?.style.setProperty("opacity", state.targetOpacity);
  if (activeTransitions.get(dialog) === state) activeTransitions.delete(dialog);
}

export async function transitionPopup(source, dialog, { duration = 260 } = {}) {
  if (dialog?.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
    if (!dialog.open) dialog.showModal?.();
    return;
  }
  if (!source || !dialog || typeof source.getBoundingClientRect !== "function") {
    throw new TypeError("source and dialog elements are required");
  }
  cancelOpenTransition(dialog);
  const sourceElement = source.querySelector("[data-shared-element]") || source;
  const sourceRect = sourceElement.getBoundingClientRect();
  if (!dialog.open) dialog.showModal();

  const targetElement = dialog.querySelector("[data-shared-element]");
  const targetRect = targetElement?.getBoundingClientRect();
  const clone = sourceElement.cloneNode(true);
  Object.assign(clone.style, {
    position: "fixed",
    left: sourceRect.left + "px",
    top: sourceRect.top + "px",
    width: sourceRect.width + "px",
    height: sourceRect.height + "px",
    margin: "0",
    zIndex: "10000",
    pointerEvents: "none",
    transformOrigin: "top left"
  });
  document.body.appendChild(clone);

  const targetOpacity = targetElement ? targetElement.style.opacity : "";
  if (targetElement) targetElement.style.opacity = "0";
  const transform = targetRect ? getSharedElementTransform(sourceRect, targetRect) : null;
  const spring = springKeyframes({ duration, stiffness: 210, damping: 24, mass: 1 });
  const cloneFrames = transform
    ? spring.map(frame => ({
        offset: frame.offset,
        transform: `translate(${transform.translateX * frame.value}px,${transform.translateY * frame.value}px) scale(${1 + (transform.scaleX - 1) * frame.value},${1 + (transform.scaleY - 1) * frame.value})`,
        borderRadius: (18 + 6 * frame.value) + "px"
      }))
    : spring.map(frame => ({ offset: frame.offset, opacity: 1 - frame.value }));
  const dialogFrames = spring.map(frame => ({
    offset: frame.offset,
    opacity: frame.value,
    filter: `blur(${10 * (1 - frame.value)}px)`
  }));
  const cloneAnimation = clone.animate(cloneFrames, { duration, easing: "linear", fill: "both" });
  const dialogAnimation = dialog.animate(dialogFrames, { duration, easing: "linear", fill: "both" });
  const state = { clone, targetElement, targetOpacity, animations: [cloneAnimation, dialogAnimation] };
  activeTransitions.set(dialog, state);

  try {
    await Promise.allSettled(state.animations.map(animation => animation.finished));
  } finally {
    clone.remove();
    if (activeTransitions.get(dialog) === state) {
      if (targetElement) targetElement.style.opacity = targetOpacity;
      dialog.style.opacity = "1";
      dialog.style.filter = "none";
      activeTransitions.delete(dialog);
    }
  }
}

export async function closePopup(dialog, { duration = 180 } = {}) {
  if (!dialog?.open) return;
  if (dialog.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
    dialog.close?.();
    return;
  }
  cancelOpenTransition(dialog);
  const spring = springKeyframes({ from: 1, to: 0, duration, stiffness: 210, damping: 24, mass: 1 });
  const animation = dialog.animate(spring.map(frame => ({
    offset: frame.offset,
    opacity: frame.value,
    filter: `blur(${8 * (1 - frame.value)}px)`
  })), { duration, easing: "linear", fill: "both" });
  try {
    await animation.finished.catch(() => undefined);
  } finally {
    animation.cancel();
    dialog.close();
    dialog.style.removeProperty("opacity");
    dialog.style.removeProperty("filter");
  }
}


/** Capture a stable visual source before the system renderer replaces its VDOM. */
export function captureSharedElement(source, documentRef = globalThis.document) {
  if (!source || typeof source.getBoundingClientRect !== "function" ||
      typeof source.cloneNode !== "function") return null;
  const element = source.querySelector?.("[data-shared-element]") || source;
  const rect = element.getBoundingClientRect();
  if (!["left", "top", "width", "height"].every(key => Number.isFinite(rect?.[key])) ||
      rect.width <= 0 || rect.height <= 0) return null;
  return Object.freeze({
    clone: element.cloneNode(true),
    rect: Object.freeze({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }),
    documentRef
  });
}

/**
 * Morph a captured source into a Design API surface (or back to its trigger).
 * All geometry and animation remain owned by the system UI renderer.
 */
export async function transitionSharedElement(snapshot, target, {
  documentRef = snapshot?.documentRef || globalThis.document,
  container = target?.parentElement || null,
  containerFrom = 0,
  containerTo = 1,
  duration = 320
} = {}) {
  const body = documentRef?.body || documentRef?.documentElement;
  if (documentRef?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return false;
  if (!snapshot?.clone || !target || typeof target.getBoundingClientRect !== "function" ||
      typeof target.animate !== "function" || typeof snapshot.clone.animate !== "function" ||
      !body?.appendChild) return false;
  const targetRect = target.getBoundingClientRect();
  if (!["left", "top", "width", "height"].every(key => Number.isFinite(targetRect?.[key])) ||
      targetRect.width <= 0 || targetRect.height <= 0) return false;

  const clone = snapshot.clone;
  Object.assign(clone.style, {
    position: "fixed",
    left: snapshot.rect.left + "px",
    top: snapshot.rect.top + "px",
    width: snapshot.rect.width + "px",
    height: snapshot.rect.height + "px",
    margin: "0",
    zIndex: "2147483000",
    pointerEvents: "none",
    transformOrigin: "top left"
  });
  body.appendChild(clone);
  const targetOpacity = target.style.opacity;
  target.style.opacity = "0";
  const containerOpacity = container?.style?.opacity;
  if (container?.style) container.style.opacity = "0";
  const transform = getSharedElementTransform(snapshot.rect, targetRect);
  const spring = springKeyframes({ duration, stiffness: 230, damping: 26, mass: 1 });
  const cloneFrames = spring.map(frame => ({
    offset: frame.offset,
    transform: `translate(${transform.translateX * frame.value}px,${transform.translateY * frame.value}px) scale(${1 + (transform.scaleX - 1) * frame.value},${1 + (transform.scaleY - 1) * frame.value})`,
    borderRadius: (12 + 14 * frame.value) + "px"
  }));
  const targetFrames = spring.map(frame => ({
    offset: frame.offset,
    opacity: frame.value,
    filter: `blur(${7 * (1 - frame.value)}px)`
  }));
  const animations = [];
  try {
    animations.push(clone.animate(cloneFrames, { duration, easing: "linear", fill: "both" }));
    animations.push(target.animate(targetFrames, { duration, easing: "linear", fill: "both" }));
    if (container?.animate) {
      animations.push(container.animate(spring.map(frame => ({
        offset: frame.offset,
        opacity: containerFrom + (containerTo - containerFrom) * frame.value,
        backdropFilter: `blur(${4 * (containerFrom + (containerTo - containerFrom) * frame.value)}px)`
      })), { duration: Math.min(duration, 220), easing: "linear", fill: "both" }));
    }
    await Promise.allSettled(animations.map(animation => animation.finished));
    return true;
  } catch (error) {
    console.debug("System shared-element transition skipped", error);
    for (const animation of animations) {
      try { animation.cancel(); } catch {}
    }
    return false;
  } finally {
    clone.remove();
    target.style.opacity = targetOpacity;
    if (target.style.removeProperty) target.style.removeProperty("filter");
    if (container?.style) {
      container.style.opacity = containerOpacity;
      if (container.style.removeProperty) container.style.removeProperty("backdrop-filter");
    }
  }
}
