/** @experimental */
/** Post-compositor screen effect. The handler never mutates the source graph or VDOM. */
export function createGrayscaleHandler({ enabled = false } = {}) {
  return {
    id: "effects.grayscale",
    role: "display-effect",
    stateless: true,
    enabled: Boolean(enabled),
    async process(compositedFrame) {
      if (!compositedFrame?.composited ||
          compositedFrame.renderObject?.kind !== "RenderObject" ||
          !compositedFrame.tree) {
        const error = new Error("Grayscale requires a fully composited RenderObject");
        error.code = "EINVAL";
        throw error;
      }
      const effects = this.enabled
        ? [...new Set([...(compositedFrame.effects || []), "grayscale"])]
        : [...(compositedFrame.effects || [])];
      const layers = this.enabled
        ? [...(compositedFrame.renderObject.effectLayers || []), { id: this.id }]
        : [...(compositedFrame.renderObject.effectLayers || [])];
      return {
        kind: "DisplayFrame",
        generation: compositedFrame.generation,
        plugin: compositedFrame.plugin,
        raw: compositedFrame.raw === true,
        tree: compositedFrame.tree,
        theme: compositedFrame.theme || {},
        renderObject: { ...compositedFrame.renderObject, effectLayers: layers },
        effects,
        pipeline: [...(compositedFrame.pipeline || []), "display.effects"]
      };
    }
  };
}
