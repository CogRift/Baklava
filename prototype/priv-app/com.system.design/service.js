import { createMd3Handler } from "../../modules/md3.js";
import { createBareHandler } from "../../modules/bare.js";
import { createGrayscaleHandler } from "../../modules/grayscale.js";
import { executeUiDesignPlan } from "../../modules/visual-graph-runtime.js";
import { expandSemanticRenderPayload } from "../../modules/render-payload-optimizer.js";

/**
 * Trusted design priv-app. Its ordered stages are selected from the active
 * VisualGraph generation passed by Dynarouter; no hard-coded branch graph exists.
 */
export async function startDesignService({ core, session }) {
  const md3 = createMd3Handler();
  const bare = createBareHandler();
  const grayscale = createGrayscaleHandler({ enabled: false });
  let activeTheme = "com.system.md3";
  const activeRenderObjects = new Map();
  const renderQueues = new Map();

  async function withRenderLock(processId, operation) {
    const previous = renderQueues.get(processId) || Promise.resolve();
    let unlock;
    const gate = new Promise(resolve => { unlock = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    renderQueues.set(processId, tail);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      unlock();
      if (renderQueues.get(processId) === tail) renderQueues.delete(processId);
    }
  }

  const renderPipeline = {
    id: "com.system.design.render-pipeline",
    stateless: false,
    async process(semanticTree, context) {
      const cpuTicket = await core.process.beginCpuWork(context.session);
      let rendered;
      try {
        // The payload optimizer is transport-only: expand all interned nodes and
        // property patches before the normal VisualGraph Renderer executes.
        const sourceTree = expandSemanticRenderPayload(semanticTree);
        rendered = await executeUiDesignPlan(context.visualGraphPlan, sourceTree, {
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
        async effects(composited, stage) {
          const handlerId = stage.handler;
          if (handlerId !== grayscale.id) {
            const error = new Error("Display effect handler is not registered: " + String(handlerId));
            error.code = "ENOSYS";
            throw error;
          }
          return grayscale.process(composited, context);
        },
        compositorBase(stage, graph) {
          const baseInput = stage.inputs.find(input => input.inputIndex === 0);
          const baseNode = graph?.nodes?.find(node => node.id === baseInput?.nodeId);
          if (baseNode?.kind !== "constant" || baseNode.constantValue?.kind !== "RenderObject") {
            const error = new Error("Compositor base must come from the connected RenderObject constant");
            error.code = "EINVAL";
            throw error;
          }
          return structuredClone(baseNode.constantValue);
        },
        compositorAdd(base, addition, stage, execution) {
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
            pipeline: [...(execution?.completedStages || ["ui.api", "renderer"]), "compositor.add"]
          };
        }
        });
      } finally {
        await core.process.finishCpuWork(context.session, cpuTicket);
      }
      // RenderObject lives in the caller's process-scoped render-memory pool.
      // Only its opaque handle crosses the route; the VDOM remains the UI payload.
      const processId = context.session?.processId;
      if (typeof processId !== "string") {
        const error = new Error("ui.design requires an authenticated process identity");
        error.code = "EACCES";
        throw error;
      }
      const renderHandle = await withRenderLock(processId, async () => {
        const previousId = activeRenderObjects.get(processId);
        let stored;
        try {
          stored = await core.process.storeRenderObject(context.session, rendered.renderObject);
        } catch (error) {
          if (error?.code !== "EDQUOT" || !previousId) throw error;
          await core.process.releaseRenderObject(context.session, previousId);
          activeRenderObjects.delete(processId);
          stored = await core.process.storeRenderObject(context.session, rendered.renderObject);
          activeRenderObjects.set(processId, stored.objectId);
          return stored;
        }
        if (previousId) {
          try { await core.process.releaseRenderObject(context.session, previousId); }
          catch (error) { if (error?.code !== "ENOENT") throw error; }
        }
        activeRenderObjects.set(processId, stored.objectId);
        return stored;
      });
      return {
        kind: rendered.kind,
        generation: context.generation,
        renderObject: {
          objectId: renderHandle.objectId,
          bytes: renderHandle.bytes
        },
        plugin: rendered.plugin || "com.system.bare",
        raw: rendered.raw === true,
        tree: rendered.tree,
        theme: rendered.theme || {},
        effects: Array.isArray(rendered.effects) ? rendered.effects : [],
        pipeline: Array.isArray(rendered.pipeline) ? rendered.pipeline : [],
        graphFallback: rendered.graphFallback || null
      };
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
