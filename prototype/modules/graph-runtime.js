import { KernelError } from "./contracts.js";

const isExecution = port => (port?.channel || "data") === "execution";
const dataEdges = graph => (graph?.edges || []).filter(edge => (edge.channel || "data") !== "execution");
const executionEdges = graph => (graph?.edges || []).filter(edge => edge.channel === "execution");
const cloneSafe = value => value === undefined ? undefined : structuredClone(value);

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

/**
 * Executes editable VisualGraph fragments. The executor never evaluates source
 * strings: handler nodes resolve only registered Router handler IDs.
 */
export class GraphExecutionEngine {
  #objects;
  #resolveHandler;
  #kernelDispatch;
  #maxSteps;
  #maxDepth;

  constructor({
    objects,
    resolveHandler = () => null,
    kernelDispatch = null,
    maxSteps = 10000,
    maxDepth = 32
  } = {}) {
    if (!objects || typeof objects.get !== "function" || typeof objects.set !== "function") {
      throw new TypeError("GraphExecutionEngine requires the Kernel object-store API");
    }
    this.#objects = objects;
    this.#resolveHandler = resolveHandler;
    this.#kernelDispatch = kernelDispatch;
    this.#maxSteps = maxSteps;
    this.#maxDepth = maxDepth;
  }

  async execute(graph, inputValues = {}, context = {}) {
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      throw new KernelError("EINVAL", "Graph execution requires a graph with nodes and edges");
    }
    const depth = Number(context.depth) || 0;
    if (depth > this.#maxDepth) throw new KernelError("ELOOP", "Nested graph depth limit exceeded");

    const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
    if (nodeById.size !== graph.nodes.length) throw new KernelError("EINVAL", "Graph node IDs must be unique");
    const outputs = new Map();
    const evaluation = new Map();
    const branches = new Map();
    const executed = [];
    let steps = 0;

    const incoming = (nodeId, inputIndex) => dataEdges(graph)
      .filter(edge => edge.to === nodeId && Number(edge.input) === inputIndex)
      .sort((a, b) => String(a.from).localeCompare(String(b.from)));

    const readNodeInput = async (node, inputIndex) => {
      const port = node.inputs?.[inputIndex];
      if (!port || isExecution(port)) return undefined;
      const edges = incoming(node.id, inputIndex);
      if (!edges.length) {
        const supplied = inputValues?.[node.id]?.[port.name] ??
          inputValues?.[port.name] ??
          (node.kind === "source" || node.kind === "constant" ? inputValues?.[node.id] : undefined);
        return cloneSafe(supplied);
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
        dataOutputs = [values.find(value => value !== undefined)];
      } else {
        switch (node.kind) {
          case "source":
          case "container-input": {
            const outputPort = (node.outputs || []).find(port => !isExecution(port));
            dataOutputs = [inputValues?.[node.id] ??
              inputValues?.[outputPort?.name] ??
              inputValues?.[graph.inputs?.[0]?.name]];
            break;
          }

          case "constant":
            dataOutputs = [cloneSafe(
              Object.hasOwn(node, "constantValue") ? node.constantValue : node.value
            )];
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

          case "handler": {
            const handlerId = String(node.handlerId || node.handler || "");
            const handler = this.#resolveHandler(context.session, handlerId);
            if (!handler || typeof handler.process !== "function") {
              throw new KernelError("ENOENT", "Graph handler is not registered: " + handlerId);
            }
            const result = await handler.process(values[0], {
              session: context.session,
              scopeId: context.scopeId,
              node: cloneSafe(node),
              graphId: graph.id,
              generation: context.generation
            });
            dataOutputs = [result];
            break;
          }

          case "kernel-core": {
            if (typeof this.#kernelDispatch === "function") {
              const requests = Object.create(null);
              for (let index = 0; index < dataInputs.length; index++) {
                requests[dataInputs[index].port.name] = values[index];
              }
              const response = await this.#kernelDispatch(context.session, requests, context);
              const outputPorts = (node.outputs || []).filter(port => !isExecution(port));
              dataOutputs = outputPorts.map(port => response?.[port.name] ?? []);
            } else {
              dataOutputs = values;
            }
            break;
          }

          case "multi-execution":
          case "repeat-container": {
            const items = Array.isArray(values[0]) ? values[0] : [];
            if (items.length > 1000) {
              throw new KernelError("E2BIG", "Multi-execution input exceeds 1000 items");
            }
            const nested = node.childrenGraph;
            if (!nested || !Array.isArray(nested.nodes) || !Array.isArray(nested.edges)) {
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
              const nestedInputName = nested.inputs?.[0]?.name || "item";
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
              results = await Promise.all(items.map(runOne));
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
            if (!node.childrenGraph) throw new KernelError("EINVAL", "Set container has no nested graph field");
            const nestedInputName = node.childrenGraph.inputs?.[0]?.name || "object";
            const result = await this.execute(node.childrenGraph, {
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

          case "transform-node":
            dataOutputs = [values[0]];
            break;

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
          case "container-output":
          case "value-output":
          case "object-output":
          case "array-output":
            dataOutputs = [values[0]];
            break;

          default:
            dataOutputs = [values[0]];
            break;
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
      let outgoing = executionEdges(graph).filter(edge => edge.from === nodeId);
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

    const entryNodes = graph.nodes.filter(node =>
      (node.kind === "source" || node.kind === "constant" || node.kind === "container-input") &&
      !executionEdges(graph).some(edge => edge.to === node.id)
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
