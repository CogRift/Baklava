import { compileVisualRouterExecutionGraph } from "./graph-compiler.js";
import { compileVisualGraph } from "./visual-graph-runtime.js";

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

/**
 * Compile the pure VisualGraph plans away from the browser renderer thread.
 * Node/test environments without a browser Worker use the same deterministic
 * compiler synchronously; browser Worker startup failure falls back safely.
 */
export async function compileVisualGraphBundle(graph, generation, knownRoutes = []) {
  const WorkerCtor = globalThis.Worker;
  if (typeof WorkerCtor !== "function") {
    return {
      visualPlan: compileVisualGraph(graph, generation),
      executionPlan: compileVisualRouterExecutionGraph(graph, { generation, knownRoutes })
    };
  }

  let worker;
  try {
    worker = new WorkerCtor(new URL("./graph-compiler-worker.js", import.meta.url), {
      type: "module",
      name: "Baklava VisualGraph Compiler"
    });
    const result = await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        callback(value);
      };
      worker.addEventListener("message", event => {
        const message = event.data;
        if (!message || typeof message !== "object") {
          finish(reject, new Error("Graph compiler Worker returned an invalid response"));
        } else if (message.ok === true) {
          finish(resolve, message);
        } else {
          const error = new Error(message.error?.message || "Graph compiler Worker failed");
          error.name = message.error?.name || "Error";
          error.code = message.error?.code || "ECOMPILE";
          finish(reject, error);
        }
      }, { once: true });
      worker.addEventListener("error", event => finish(reject,
        event.error || new Error(event.message || "Graph compiler Worker crashed")), { once: true });
      worker.addEventListener("messageerror", () => finish(reject,
        new Error("Graph compiler Worker response could not be cloned")), { once: true });
      worker.postMessage({ graph, generation, knownRoutes });
    });
    return {
      visualPlan: deepFreeze(result.visualPlan),
      executionPlan: deepFreeze(result.executionPlan)
    };
  } catch (error) {
    console.warn("Graph compiler Worker unavailable; using bounded synchronous fallback", error);
    return {
      visualPlan: compileVisualGraph(graph, generation),
      executionPlan: compileVisualRouterExecutionGraph(graph, { generation, knownRoutes })
    };
  } finally {
    try { worker?.terminate(); } catch {}
  }
}
