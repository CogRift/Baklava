import { createAnimationRuntime } from "../../modules/animation-runtime.js";

const fail = (code, message) => Object.assign(new Error(message), { code });

function assertAnimationCaller(session) {
  if (!session?.processId || typeof session.appId !== "string" ||
      session.sandboxMode === "quarantine" || session.status === "terminated") {
    throw fail("EACCES", "Animation API requires an active non-quarantined process");
  }
}

export async function startAnimationService({ core, session, animationHost = null }) {
  if (!session || session.appId !== "com.system.animation" || session.uid !== "system") {
    throw new TypeError("Animation Service requires its trusted system process session");
  }
  if (typeof core?.kernel?.router?.attach !== "function") {
    throw new TypeError("Animation Service requires Kernel Router");
  }

  const runtime = createAnimationRuntime({
    requestFrame: animationHost?.requestAnimationFrame,
    cancelFrame: animationHost?.cancelAnimationFrame,
    reducedMotion: animationHost?.prefersReducedMotion || (() => false)
  });
  const unsubscribeFrames = runtime.subscribeAll(frame => {
    const processIds = Array.isArray(frame.processIds) ? frame.processIds : [];
    if (!processIds.length) return;
    try {
      animationHost?.requestRender?.(processIds, frame.frameId);
    } catch (error) {
      console.warn("Animation compositor frame notification failed", error);
    }
  });

  await core.kernel.router.attach(session, "system.animation", {
    stateless: true,
    async process(request, context = {}) {
      const caller = context.session;
      assertAnimationCaller(caller);
      switch (request?.action) {
        case "create":
          return runtime.create(caller, request.descriptor);
        case "update":
          return runtime.update(caller, request.id, request.patch);
        case "remove":
          return { removed: runtime.remove(caller, request.id) };
        case "read":
          return runtime.read(caller, request.id);
        case "read-all":
          return runtime.readAll(caller);
        case "compose":
          // Return only bounded per-track metadata. The RenderObject and semantic
          // tree stay local to the Design compositor; large UI payloads never
          // cross the Animation Router IPC boundary.
          return runtime.compose(caller);
        case "status":
          return runtime.status();
        default:
          throw fail("EINVAL", "Unknown Animation Service request");
      }
    }
  });

  const dispose = async () => {
    unsubscribeFrames();
    runtime.dispose();
    try { await core.kernel.router.detach(session, "system.animation"); }
    catch (error) {
      if (error?.code !== "ESTALE" && error?.code !== "ENOENT") throw error;
    }
  };
  return Object.freeze({
    subscribe(owner, callback) {
      const unsubscribe = runtime.subscribe(owner, callback);
      let active = true;
      return () => {
        if (!active) return false;
        active = false;
        unsubscribe();
        runtime.disposeProcess(owner);
        return true;
      };
    },
    dispose
  });
}
