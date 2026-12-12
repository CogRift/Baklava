import "./design.css";
import "./editor-field.css";
import { createMd3Handler } from "../../modules/md3.js";
import { createBareHandler } from "../../modules/bare.js";
import { createGrayscaleHandler } from "../../modules/grayscale.js";
import { executeUiDesignPlan } from "../../modules/visual-graph-runtime.js";
import { expandSemanticRenderPayload } from "../../modules/render-payload-optimizer.js";

export function applyAnimationFrame(tree, animationValues) {
  const apply = node => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return node;
    const props = node.props && typeof node.props === "object" && !Array.isArray(node.props)
      ? { ...node.props } : null;
    if (props) {
      // Only a compositor response from the trusted Animation Service supplies
      // evaluated values; strip any app-authored lookalike from the source VDOM.
      delete props.animationValues;
      const id = typeof props.animationId === "string" ? props.animationId : "";
      if (id && Object.hasOwn(animationValues || {}, id)) props.animationValues = animationValues[id];
    }
    const result = { ...node, ...(props ? { props } : {}) };
    if (Array.isArray(node.children)) result.children = node.children.map(apply);
    return result;
  };
  return apply(tree);
}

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
        async compositorAdd(base, addition, stage, execution) {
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
          let tree = addition.tree;
          let animationApplied = false;
          let renderObject = {
            ...base,
            children: [...(base.children || []), addition.tree],
            effectLayers: [
              ...(base.effectLayers || []),
              ...(addition.effects || [])
            ]
          };
          // Animation is a separately installed system application. Ask only
          // for bounded per-track values: the large RenderObject/tree stay in
          // this Design process and never cross the Animation Router IPC.
          try {
            const animated = await core.kernel.router.process(context.session, "system.animation", {
              action: "compose"
            });
            if (animated && animated.animationValues && Array.isArray(animated.animationLayers)) {
              tree = applyAnimationFrame(tree, animated.animationValues);
              renderObject = {
                ...renderObject,
                animationLayers: [...(renderObject.animationLayers || []), ...animated.animationLayers],
                animationValues: animated.animationValues,
                animationFrameId: animated.animationFrameId
              };
              animationApplied = true;
            }
          } catch (error) {
            if (error?.code !== "ENOTCONN" && error?.code !== "ENOENT") throw error;
          }
          return {
            ...addition,
            tree,
            composited: true,
            renderObject,
            pipeline: [...(execution?.completedStages || ["ui.api", "renderer"]), "compositor.add",
              ...(animationApplied ? ["animation.post-render"] : [])]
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
      } else if (request?.action === "motion-profile") {
        if (!["fab", "screen"].includes(request.component)) {
          const error = new Error("Unknown design motion profile");
          error.code = "EINVAL";
          throw error;
        }
        // Design owns motion policy; the separate Animation application owns
        // interpolation, persistent physics and per-tick animation values.
        if (request.component === "screen") return {
          component: "screen",
          physics: { stiffness: 260, damping: 28, mass: 1, settlePosition: 0.06, settleVelocity: 0.06 },
          entrance: { stiffness: 300, damping: 32, mass: 1 }
        };
        return {
          component: "fab",
          physics: { stiffness: 280, damping: 30, mass: 1, settlePosition: 0.06, settleVelocity: 0.06 },
          entrance: { stiffness: 300, damping: 32, mass: 1 }
        };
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
