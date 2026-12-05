import { compileVisualRouterExecutionGraph } from "./graph-compiler.js";
import { compileVisualGraph } from "./visual-graph-runtime.js";

const isNodeWorker = typeof process === "object" &&
  Boolean(process.versions && process.versions.node);
let receive;
let send;
if (isNodeWorker) {
  const { parentPort } = await import("node:worker_threads");
  receive = handler => parentPort.on("message", handler);
  send = message => parentPort.postMessage(message);
} else {
  receive = handler => self.addEventListener("message", event => handler(event.data));
  send = message => self.postMessage(message);
}

receive(message => {
  try {
    const visualPlan = compileVisualGraph(message.graph, message.generation);
    const executionPlan = compileVisualRouterExecutionGraph(message.graph, {
      generation: message.generation,
      knownRoutes: message.knownRoutes
    });
    send({ ok: true, visualPlan, executionPlan });
  } catch (error) {
    send({ ok: false, error: {
      name: String(error?.name || "Error").slice(0, 80),
      code: typeof error?.code === "string" ? error.code : "ECOMPILE",
      message: String(error?.message || error || "Graph compilation failed").slice(0, 2000)
    } });
  }
});
