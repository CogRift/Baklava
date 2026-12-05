import { KernelError } from "./contracts.js";
import { isCompiledExecutionGraph } from "./graph-compiler.js";
import { parseDataType } from "./graph-types.js";
import { GraphThreadPool } from "./graph-thread-pool.js";
import { GraphHandlerWorkerRuntime } from "./graph-handler-worker-runtime.js?v=0.1.1";

const isExecution = port => (port?.channel || "data") === "execution";
const dataEdges = graph => (graph?.edges || []).filter(edge => (edge.channel || "data") !== "execution");
const executionEdges = graph => (graph?.edges || []).filter(edge => edge.channel === "execution");
const isNativeBlob = value => typeof Blob === "function" &&
  (Object.prototype.toString.call(value) === "[object File]" ||
   Object.prototype.toString.call(value) === "[object Blob]") &&
  typeof value.arrayBuffer === "function" && Number.isSafeInteger(value.size);
const cloneSafe = (value, preserveNativeBlob = false) =>
  value === undefined ? undefined :
    preserveNativeBlob && isNativeBlob(value) ? value : structuredClone(value);

function readPath(value, path) {
  return String(path || "").split(".").filter(Boolean).reduce((current, part) => current?.[part], value);
}

function outputValuesFor(node, dataValues = []) {
  const values = new Array((node.outputs || []).length).fill(undefined);
  let cursor = 0;
  for (let index = 0; index < (node.outputs || []).length; index++) {
    if (isExecution(node.outputs[index])) continue;
    values[index] = dataValues[cursor++];
  }
  return values;
}

function emptyInputValue(port) {
  if (port?.cardinality === "many") return [];

  let type;
  try {
    type = parseDataType(port?.type || "Any");
  } catch {
    return {};
  }

  // Value<T> and Key<T> are wrappers around the actual payload type.
  while (["Value", "Key"].includes(type.name) && type.args?.length === 1) {
    type = type.args[0];
  }

  const name = String(type.name || "Any");
  const normalized = name.toLowerCase();

  if (normalized === "audiobuffer") {
    return { samples: new Float32Array(0), sampleRate: 48000 };
  }
  if (["array", "list", "sequence", "tuple"].includes(normalized)) return [];
  if (normalized === "set") return new Set();
  if (normalized === "map") return new Map();

  if (normalized === "float32array") return new Float32Array(0);
  if (normalized === "float64array") return new Float64Array(0);
  if (normalized === "int8array") return new Int8Array(0);
  if (normalized === "uint8array" || normalized === "bytes") return new Uint8Array(0);
  if (normalized === "uint8clampedarray") return new Uint8ClampedArray(0);
  if (normalized === "int16array") return new Int16Array(0);
  if (normalized === "uint16array") return new Uint16Array(0);
  if (normalized === "int32array") return new Int32Array(0);
  if (normalized === "uint32array") return new Uint32Array(0);
  if (normalized === "arraybuffer") return new ArrayBuffer(0);

  if (/^(number|numeric|integer|int|uint|float|double|decimal|bigint)(8|16|32|64)?$/.test(normalized)) {
    return 0;
  }
  if (["boolean", "bool"].includes(normalized)) return false;
  if (["string", "text", "char", "character", "url", "uri", "path"].includes(normalized)) return "";
  if (["null"].includes(normalized)) return null;

  // Any, KeyValueObject and domain objects start as an empty record.
  // Unknown custom object types follow the same deterministic rule.
  return {};
}

/**
 * Executes editable VisualGraph fragments. The executor never evaluates source
 * strings: handler nodes resolve only registered Router handler IDs.
 */
export class GraphExecutionEngine {
  #objects;
  #resolveHandler;
  #maxSteps;
  #maxDepth;
  #threadPool;
  #handlerExecutor;

  constructor({
    objects,
    resolveHandler = () => null,
    maxSteps = 10000,
    maxDepth = 32,
    maxConcurrency = 4,
    handlerExecutor = new GraphHandlerWorkerRuntime()
  } = {}) {
    if (!objects || typeof objects.get !== "function" || typeof objects.set !== "function") {
      throw new TypeError("GraphExecutionEngine requires the Kernel object-store API");
    }
    this.#objects = objects;
    this.#resolveHandler = resolveHandler;
    this.#maxSteps = maxSteps;
    this.#maxDepth = maxDepth;
    this.#threadPool = new GraphThreadPool({ maxConcurrency });
    if (!handlerExecutor || typeof handlerExecutor.execute !== "function") {
      throw new TypeError("GraphExecutionEngine requires an isolated handler executor");
    }
    this.#handlerExecutor = handlerExecutor;
  }

  async #runHandler(handler, payload, context, node, graph) {
    const accounting = context.processAccounting;
    let ticket = null;
    let failure = null;
    try {
      if (typeof accounting?.begin === "function") ticket = await accounting.begin();
      return await this.#handlerExecutor.execute(handler, payload, {
        session: context.session,
        scopeId: context.scopeId,
        node: cloneSafe(node),
        graphId: graph.id,
        generation: context.generation
      });
    } catch (error) {
      failure = error;
      try { await accounting?.fail?.(error); } catch {}
      throw error;
    } finally {
      if (ticket && typeof accounting?.finish === "function") {
        try {
          await accounting.finish(ticket);
        } catch (accountingError) {
          if (!failure) throw accountingError;
        }
      }
    }
  }

  async execute(graph, inputValues = {}, context = {}) {
    // Router executions always supply a compiler-produced immutable plan.
    // Standalone internal calls keep their legacy structural contract and use
    // the same prebuilt indexes without silently changing their type semantics.
    if (!graph || !Array.isArray(graph.graph?.nodes || graph.nodes) ||
        !Array.isArray(graph.graph?.edges || graph.edges)) {
      throw new KernelError("EINVAL", "Graph execution requires a graph with nodes and edges");
    }
    const compiledPlan = isCompiledExecutionGraph(graph) ? graph : null;
    if (compiledPlan) graph = compiledPlan.graph;
    const depth = Number(context.depth) || 0;
    if (depth > this.#maxDepth) throw new KernelError("ELOOP", "Nested graph depth limit exceeded");
    if (compiledPlan && context.generation !== undefined &&
        compiledPlan.generation !== context.generation) {
      throw new KernelError("ESTALE", "ExecutionGraph generation does not match the active Router generation");
    }

    const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
    if (nodeById.size !== graph.nodes.length) throw new KernelError("EINVAL", "Graph node IDs must be unique");
    const outputs = new Map();
    const evaluation = new Map();
    const branches = new Map();
    const executed = [];
    const compiledDataEdges = compiledPlan?.dataEdges || dataEdges(graph);
    const compiledExecutionEdges = compiledPlan?.executionEdges || executionEdges(graph);
    const dataIncomingIndex = compiledPlan?.dataIncoming || Object.create(null);
    const executionOutgoingIndex = compiledPlan?.executionOutgoing || Object.create(null);
    if (!compiledPlan) {
      for (const node of graph.nodes) {
        dataIncomingIndex[node.id] = (node.inputs || []).map(() => []);
        executionOutgoingIndex[node.id] = [];
      }
      for (const edge of compiledDataEdges) dataIncomingIndex[edge.to]?.[edge.input]?.push(edge);
      for (const edge of compiledExecutionEdges) executionOutgoingIndex[edge.from]?.push(edge);
      for (const list of Object.values(dataIncomingIndex)) {
        for (const edges of list) edges.sort((a, b) => String(a.from).localeCompare(String(b.from)));
      }
    }
    let steps = 0;

    const incoming = (nodeId, inputIndex) =>
      dataIncomingIndex[nodeId]?.[inputIndex] || [];

    const readNodeInput = async (node, inputIndex) => {
      const port = node.inputs?.[inputIndex];
      if (!port || isExecution(port)) return undefined;
      const edges = incoming(node.id, inputIndex);
      if (!edges.length) {
        const nodeInputs = inputValues?.[node.id];
        const supplied = nodeInputs && Object.hasOwn(nodeInputs, port.name)
          ? nodeInputs[port.name]
          : inputValues && Object.hasOwn(inputValues, port.name)
            ? inputValues[port.name]
            : node.kind === "source" || node.kind === "constant"
              ? inputValues?.[node.id]
              : undefined;
        const value = supplied === undefined ? emptyInputValue(port) : supplied;
        return cloneSafe(value, context.preserveNativeBlobs === true);
      }
      const values = [];
      for (const edge of edges) {
        await evaluateNode(edge.from);
        const source = outputs.get(edge.from) || [];
        values.push(source[Number(edge.output)]);
      }
      if (port.cardinality === "many") return values.flatMap(value =>
        Array.isArray(value) ? value : value === undefined ? [] : [value]
      );
      return values[0];
    };

    const evaluateNode = async nodeId => {
      if (outputs.has(nodeId)) return outputs.get(nodeId);
      const node = nodeById.get(nodeId);
      if (!node) throw new KernelError("ENOENT", "Graph edge references missing node: " + nodeId);
      if (evaluation.get(nodeId) === "running") {
        throw new KernelError("ELOOP", "Data dependency cycle at node " + nodeId);
      }
      if (++steps > this.#maxSteps) throw new KernelError("E2BIG", "Graph execution step budget exceeded");
      evaluation.set(nodeId, "running");

      const inputValuesForNode = [];
      for (let index = 0; index < (node.inputs || []).length; index++) {
        if (isExecution(node.inputs[index])) inputValuesForNode[index] = undefined;
        else inputValuesForNode[index] = await readNodeInput(node, index);
      }
      const dataInputs = (node.inputs || [])
        .map((port, index) => ({ port, index }))
        .filter(item => !isExecution(item.port));
      const values = dataInputs.map(item => inputValuesForNode[item.index]);
      let dataOutputs = [];
      let branch = null;

      if (!enabledNode(node)) {
        throw new KernelError("ENOTCONN", "Disabled graph node blocks execution: " + node.id);
      } else {
        switch (node.kind) {
          case "source":
          case "container-input": {
            const outputPort = (node.outputs || []).find(port => !isExecution(port));
            const sourceValue = inputValues?.[node.id] ??
              inputValues?.[outputPort?.name] ??
              inputValues?.[graph.inputs?.[0]?.name];
            // Router endpoints are data sources only. They must not dispatch the
            // service before downstream graph nodes have had a chance to process it.
            const frame = sourceValue && typeof sourceValue === "object" &&
              Object.hasOwn(sourceValue, "frame") ? sourceValue.frame : sourceValue;
            dataOutputs = [frame];
            break;
          }

          case "constant":
            dataOutputs = [cloneSafe(
              Object.hasOwn(node, "constantValue") ? node.constantValue : node.value
            )];
            break;

          case "passthrough":
          case "audio-buffer":
            dataOutputs = [values[0]];
            break;

          case "global-variable":
          case "local-variable": {
            const scope = node.kind === "global-variable" ? "global" : "local";
            const variableName = String(node.variableName || node.name || node.id);
            if (node.operation === "write" || node.operation === "set") {
              const nextValue = values[0];
              if (!nextValue || typeof nextValue !== "object" || Array.isArray(nextValue)) {
                throw new KernelError("EINVAL", "Object variable expects a key-value object");
              }
              dataOutputs = [await this.#objects.set(
                context.session, scope, variableName, nextValue, context.scopeId
              )];
            } else {
              dataOutputs = [await this.#objects.get(
                context.session, scope, variableName, context.scopeId
              )];
            }
            break;
          }

          case "registered": {
            if (!node.systemApi || typeof context.apiDispatch !== "function") {
              throw new KernelError("ENOSYS", "Registered Router API node has no Kernel dispatcher: " + node.id);
            }
            const namedInputs = Object.create(null);
            for (let index = 0; index < dataInputs.length; index++) {
              namedInputs[dataInputs[index].port.name] = values[index];
            }
            dataOutputs = [await context.apiDispatch(node.systemApi, namedInputs, node)];
            break;
          }

          case "handler": {
            const handlerId = String(node.handlerId || node.handler || "");
            const handler = this.#resolveHandler(context.session, handlerId);
            if (!handler || typeof handler.process !== "function") {
              throw new KernelError("ENOENT", "Graph handler is not registered: " + handlerId);
            }
            const result = await this.#runHandler(handler, values[0], context, node, graph);
            dataOutputs = [result];
            break;
          }

          case "multi-execution":
          case "repeat-container": {
            const items = Array.isArray(values[0]) ? values[0] : [];
            if (items.length > 1000) {
              throw new KernelError("E2BIG", "Multi-execution input exceeds 1000 items");
            }
            const nested = compiledPlan?.nestedPlans?.[node.id] || node.childrenGraph;
            if (!nested || !Array.isArray(nested.graph?.nodes || nested.nodes) ||
                !Array.isArray(nested.graph?.edges || nested.edges)) {
              throw new KernelError("EINVAL", "Multi-execution block has no nested graph field");
            }
            const multiplicity = node.multiplicity || "each";
            if (!["each", "ordered", "keyed"].includes(multiplicity)) {
              throw new KernelError("EINVAL", "Unknown multi-execution mode: " + multiplicity);
            }
            const keys = items.map((item, index) =>
              String(readPath(item, node.key || "id") ?? index)
            );
            if (multiplicity === "keyed" && new Set(keys).size !== keys.length) {
              throw new KernelError("EEXIST", "Duplicate key in keyed multi-execution");
            }
            const runOne = async (item, index) => {
              const key = keys[index];
              const nestedInputName = (nested.graph || nested).inputs?.[0]?.name || "item";
              const result = await this.execute(nested, {
                [nestedInputName]: item,
                item,
                value: item
              }, {
                ...context,
                depth: depth + 1,
                scopeId: String(context.scopeId || "graph") + ":" + node.id + ":" + index + ":" + key
              });
              return { key, value: result.value };
            };
            let results;
            if (multiplicity === "each") {
              results = await this.#threadPool.map(items, runOne);
            } else {
              results = [];
              for (let index = 0; index < items.length; index++) {
                results.push(await runOne(items[index], index));
              }
            }
            // All modes preserve the same { key, value }[] payload contract.
            dataOutputs = [results];
            break;
          }

          case "set-container": {
            const nested = compiledPlan?.nestedPlans?.[node.id] || node.childrenGraph;
            if (!nested) throw new KernelError("EINVAL", "Set container has no nested graph field");
            const nestedGraph = nested.graph || nested;
            const nestedInputName = nestedGraph.inputs?.[0]?.name || "object";
            const result = await this.execute(nested, {
              [nestedInputName]: values[0],
              object: values[0]
            }, {
              ...context,
              depth: depth + 1,
              scopeId: String(context.scopeId || "graph") + ":" + node.id
            });
            dataOutputs = [result.value];
            break;
          }

          case "conditional-splitter": {
            const allowed = Boolean(values[1]);
            branch = allowed ? "true" : "false";
            branches.set(node.id, branch);
            dataOutputs = [allowed ? values[0] : undefined, allowed ? undefined : values[0]];
            break;
          }

          case "value-transmitter":
            dataOutputs = [values[0]?.[node.valueField || "value"]];
            break;

          case "result-node":
            dataOutputs = [{
              key: values[0],
              value: values[1]
            }];
            break;

          case "transform-node": {
            const handlerId = String(node.handlerId || node.handler || "");
            const handler = this.#resolveHandler(context.session, handlerId);
            if (!handler || typeof handler.process !== "function") {
              throw new KernelError("ENOSYS", "Transform node has no registered implementation: " + node.id);
            }
            dataOutputs = [await this.#runHandler(handler, values[0], context, node, graph)];
            break;
          }

          case "array-input":
            dataOutputs = [values.flatMap(value => Array.isArray(value) ? value : value === undefined ? [] : [value])];
            break;

          case "compositor-add": {
            const base = values[0];
            const additions = Array.isArray(values[1]) ? values[1] : [values[1]];
            if (!base || typeof base !== "object") {
              throw new KernelError("EINVAL", "Compositor Add requires a base RenderObject");
            }
            if (!Array.isArray(base.children)) base.children = [];
            for (const addition of additions) {
              if (addition !== undefined && addition !== null) base.children.push(addition);
            }
            dataOutputs = [base];
            break;
          }

          case "sink":
            if (node.routerResult === true) {
              if (typeof node.routerRoute !== "string" ||
                  typeof context.routerDispatch !== "function") {
                throw new KernelError("ENOSYS", "Router result has no trusted supervisor dispatch");
              }
              dataOutputs = [await context.routerDispatch(node.routerRoute, values[0])];
            } else {
              dataOutputs = [values[0]];
            }
            break;

          case "container-output":
          case "value-output":
          case "object-output":
          case "array-output":
            dataOutputs = [values[0]];
            break;

          default:
            throw new KernelError("ENOSYS", "Graph node has no executable implementation: " +
              String(node.kind || "unknown") + " (" + node.id + ")");
        }
      }

      const result = outputValuesFor(node, dataOutputs);
      outputs.set(nodeId, result);
      evaluation.set(nodeId, "done");
      return result;
    };

    const runTriggered = async (nodeId, active = new Set()) => {
      if (active.has(nodeId)) throw new KernelError("ELOOP", "Execution signal cycle at node " + nodeId);
      if (!nodeById.has(nodeId)) throw new KernelError("ENOENT", "Execution edge references missing node");
      if (executed.includes(nodeId)) return;
      const node = nodeById.get(nodeId);
      const nextActive = new Set(active);
      nextActive.add(nodeId);
      await evaluateNode(nodeId);
      if (!executed.includes(nodeId)) executed.push(nodeId);
      let outgoing = executionOutgoingIndex[nodeId] || [];
      const currentOutputs = outputs.get(nodeId) || [];
      if (node.kind === "conditional-splitter") {
        const branch = branches.get(nodeId) || "false";
        outgoing = outgoing.filter(edge =>
          edge.branch === branch ||
          node.outputs?.[edge.output]?.name === branch
        );
      }
      for (const edge of outgoing) await runTriggered(edge.to, nextActive);
    };

    const executionTargets = new Set(compiledExecutionEdges.map(edge => edge.to));
    const entryNodes = graph.nodes.filter(node =>
      (node.kind === "source" || node.kind === "constant" || node.kind === "container-input") &&
      !executionTargets.has(node.id)
    );
    for (const entry of entryNodes) await runTriggered(entry.id);

    // Data-only fragments can still return their declared output node.
    if (graph.outputNodeId && nodeById.has(graph.outputNodeId)) {
      await evaluateNode(graph.outputNodeId);
    } else {
      for (const node of graph.nodes) {
        if (["sink", "container-output", "value-output", "object-output", "array-output"].includes(node.kind)) {
          await evaluateNode(node.id);
        }
      }
    }

    const nodeOutputs = Object.fromEntries([...outputs.entries()].map(([id, value]) => [id, value]));
    let value;
    if (graph.outputNodeId && outputs.has(graph.outputNodeId)) {
      const outputNode = nodeById.get(graph.outputNodeId);
      const dataOutputIndex = outputNode.outputs?.findIndex(port => !isExecution(port)) ?? -1;
      value = dataOutputIndex >= 0
        ? outputs.get(graph.outputNodeId)?.[dataOutputIndex]
        : undefined;
      if (value === undefined) {
        const source = incoming(graph.outputNodeId, 0)[0];
        if (source) value = outputs.get(source.from)?.[Number(source.output)];
      }
    } else {
      const sinks = graph.nodes.filter(node =>
        ["sink", "container-output", "value-output", "object-output", "array-output"].includes(node.kind)
      );
      const sinkValues = [];
      for (const sink of sinks) {
        const source = incoming(sink.id, 0)[0];
        if (source) sinkValues.push(outputs.get(source.from)?.[Number(source.output)]);
        else if (outputs.has(sink.id)) sinkValues.push(outputs.get(sink.id)?.[0]);
      }
      value = sinkValues.length === 1 ? sinkValues[0] : sinkValues;
    }
    return Object.freeze({
      graphId: graph.id || "anonymous",
      generation: context.generation ?? 0,
      value: cloneSafe(value),
      outputs: cloneSafe(nodeOutputs),
      executed: Object.freeze(executed)
    });
  }
}

function enabledNode(node) {
  return node?.enabled !== false && node?.disabled !== true;
}
