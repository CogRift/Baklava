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
