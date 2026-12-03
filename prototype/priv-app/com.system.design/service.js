import { createMd3Handler } from "../../modules/md3.js";
import { createBareHandler } from "../../modules/bare.js";
import { createGrayscaleHandler } from "../../modules/grayscale.js";
import { executeUiDesignPlan } from "../../modules/visual-graph-runtime.js";

/**
 * Trusted design priv-app. Its ordered stages are selected from the active
 * VisualGraph generation passed by Dynarouter; no hard-coded branch graph exists.
 */
export async function startDesignService({ core, session }) {
  const md3 = createMd3Handler();
  const bare = createBareHandler();
  const grayscale = createGrayscaleHandler({ enabled: false });
  let activeTheme = "com.system.md3";

  const renderPipeline = {
    id: "com.system.design.render-pipeline",
    stateless: false,
    async process(semanticTree, context) {
      return executeUiDesignPlan(context.visualGraphPlan, semanticTree, {
        raw(input, metadata = {}) {
          return {
            plugin: "com.system.bare",
            raw: true,
            tree: input,
            theme: {},
            effects: [],
            graphFallback: metadata.reason || null
          };
        },
        async render(input) {
          const renderer = activeTheme === "com.system.md3" ? md3 : bare;
          return renderer.process(input, context);
        },
        async effects(rendered) {
          const result = await grayscale.process(rendered, context);
          return {
            ...rendered,
            effects: result.effects || []
          };
        },
        compositorBase(stage) {
          const baseInput = stage.inputs.find(input => input.inputIndex === 0);
          return {
            kind: "RenderObject",
            sourceNode: baseInput?.nodeId || null,
            children: [],
            effectLayers: []
          };
        },
        compositorAdd(base, addition) {
          if (!base || base.kind !== "RenderObject") {
            const error = new Error("Compositor Add requires a RenderObject base input");
            error.code = "EINVAL";
            throw error;
          }
          if (!addition?.tree) {
            const error = new Error("Compositor Add requires a rendered content input");
            error.code = "EINVAL";
            throw error;
          }
          const renderObject = {
            ...base,
            children: [...(base.children || []), addition.tree],
            effectLayers: [
              ...(base.effectLayers || []),
              ...(addition.effects || [])
            ]
          };
          return {
            ...addition,
            composited: true,
            renderObject,
            pipeline: ["ui.api", "renderer", "effects.handler", "compositor.add"]
          };
        }
      });
    }
  };

  await core.kernel.router.attach(session, "ui.design", renderPipeline);

  const control = {
    async process(request) {
      if (request?.action === "theme") {
        if (!["com.system.md3", "com.system.bare"].includes(request.pluginId)) {
          const error = new Error("Unknown design handler");
          error.code = "EINVAL";
          throw error;
        }
        activeTheme = request.pluginId;
      } else if (request?.action === "effect" && request.effectId === "effects.grayscale") {
        grayscale.enabled = Boolean(request.enabled);
      } else if (request?.action === "seed") {
        md3.setSeed(request.seed);
      } else {
        const error = new Error("Unknown design service request");
        error.code = "EINVAL";
        throw error;
      }
      return {
        themeHandler: activeTheme,
        effects: { "effects.grayscale": grayscale.enabled },
        seed: request.seed
      };
    }
  };

  await core.kernel.router.attach(session, "system.ui-design", control);
  return async () => {
    try { await core.kernel.router.detach(session, "system.ui-design"); } catch {}
    try { await core.kernel.router.detach(session, "ui.design"); } catch {}
  };
}
