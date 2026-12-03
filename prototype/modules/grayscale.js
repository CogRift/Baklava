/** @experimental */
/** Grayscale effect branch. Example: handler.process(semanticTree) returns an effect descriptor. */
export function createGrayscaleHandler({ enabled = false } = {}) {
  return {
    id: "effects.grayscale",
    role: "mutator",
    branch: "effects",
    stateless: true,
    enabled,
    async process(_tree) {
      return { effects: this.enabled ? ["grayscale"] : [] };
    }
  };
}
