import { KernelError } from "./contracts.js";

/**
 * @experimental
 * Patch-code remains a fail-closed stub. RTOS launches are delegated to the
 * Kernel-owned Router runtime; priv-app code never creates Workers directly.
 */
export const privAppStubs = Object.freeze({
  // Placeholder for a future signed patch operation; never applies code in this prototype.
  applyPatch() {
    throw new KernelError("ENOSYS", "priv-app patch-code is not implemented in the prototype");
  },
  // Launch one registered Kernel Router path as a supervised WASM Worker thread.
  launchRtosTask({ router, session, routePath, capability = routePath } = {}) {
    if (!router || typeof router.startRtosPath !== "function" ||
        !session || typeof routePath !== "string") {
      throw new KernelError("EINVAL", "RTOS launch requires the Kernel Router, session and routePath");
    }
    return router.startRtosPath(session, routePath, { capability });
  },
  // Dispatch a request through the active RTOS Worker for the registered route.
  dispatchRtosTask({ router, session, routePath, payload } = {}) {
    if (!router || typeof router.dispatchRtosPath !== "function" ||
        !session || typeof routePath !== "string") {
      throw new KernelError("EINVAL", "RTOS dispatch requires the Kernel Router, session and routePath");
    }
    return router.dispatchRtosPath(session, routePath, payload);
  },
  // Stop the supervised Worker for a route; the Kernel retains the graph until drain.
  stopRtosTask({ router, session, routePath } = {}) {
    if (!router || typeof router.stopRtosPath !== "function" ||
        !session || typeof routePath !== "string") {
      throw new KernelError("EINVAL", "RTOS stop requires the Kernel Router, session and routePath");
    }
    return router.stopRtosPath(session, routePath);
  }
});
