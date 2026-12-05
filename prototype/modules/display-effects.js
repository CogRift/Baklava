import { KernelError } from "./contracts.js";

// System-owned screen-stage effects. These are applied to the fully rendered
// surface before the host attaches it to the visible screen mount.
const FILTERS = Object.freeze({
  grayscale: "grayscale(1)"
});

export function applyDisplayEffects(surface, effects = []) {
  if (!surface || !surface.style || !Array.isArray(effects)) {
    throw new KernelError("EINVAL", "Display Effects requires a rendered surface and an effect list");
  }
  const normalized = [...new Set(effects.map(effect => {
    if (typeof effect !== "string" || !Object.hasOwn(FILTERS, effect)) {
      throw new KernelError("ENOSYS", "Display effect is not registered: " + String(effect));
    }
    return effect;
  }))];
  const filter = normalized.map(effect => FILTERS[effect]).join(" ");
  // CSS filter participates in the browser's final surface compositing. The
  // DOM tree and its interactive descendants remain unchanged.
  surface.style.filter = filter;
  if (surface.dataset) surface.dataset.displayEffects = normalized.join(" ");
  return Object.freeze({ effects: Object.freeze(normalized), filter });
}
