import { KernelError } from "../contracts.js";
import { validateHostVdomTree } from "./host-compositor.js";

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_PATCH_OPERATIONS = 512;

function assertNodeId(nodeId) {
  if (typeof nodeId !== "string" || !SAFE_ID.test(nodeId)) {
    throw new KernelError("EINVAL", "Invalid DOM/VDOM node id");
  }
}

function normalizeTree(tree) {
  try {
    return validateHostVdomTree(tree).tree;
  } catch (error) {
    throw new KernelError(error?.code || "EINVAL", error?.message || "Invalid VDOM tree");
  }
}

function assertPath(path, allowRoot = true) {
  if (!Array.isArray(path) || path.length > 48 || (!allowRoot && path.length === 0) ||
      path.some(index => !Number.isSafeInteger(index) || index < 0)) {
    throw new KernelError("EINVAL", "VDOM node path must be a bounded array of child indexes");
  }
}

function nodeAt(root, path) {
  let current = root;
  for (const index of path) {
    if (!current || !Array.isArray(current.children) || index >= current.children.length) {
      throw new KernelError("ENOENT", "VDOM patch path does not exist");
    }
    current = current.children[index];
  }
  return current;
}

function parentAt(root, path) {
  assertPath(path, false);
  const parentPath = path.slice(0, -1);
  const parent = nodeAt(root, parentPath);
  if (!parent || typeof parent.tag !== "string") {
    throw new KernelError("ENOTDIR", "VDOM patch parent is not an element");
  }
  if (!Array.isArray(parent.children)) parent.children = [];
  return { parent, index: path[path.length - 1] };
}

function clone(value) {
  try {
    return structuredClone(value);
  } catch {
    throw new KernelError("EINVAL", "VDOM patch payload is not structured-cloneable");
  }
}

function applyOne(root, operation) {
  if (!operation || typeof operation !== "object" || Array.isArray(operation) ||
      typeof operation.type !== "string") {
    throw new KernelError("EINVAL", "VDOM patch operation must be a typed object");
  }

  switch (operation.type) {
    case "insert": {
      assertPath(operation.parentPath);
      const parent = nodeAt(root, operation.parentPath);
      if (!parent || typeof parent.tag !== "string" ||
          !Number.isSafeInteger(operation.index) || operation.index < 0 ||
          operation.index > (parent.children?.length || 0)) {
        throw new KernelError("EINVAL", "Invalid VDOM insert target or index");
      }
      if (!Array.isArray(parent.children)) parent.children = [];
      parent.children.splice(operation.index, 0, clone(operation.node));
      return root;
    }
    case "remove": {
      const { parent, index } = parentAt(root, operation.path);
      if (index >= parent.children.length) throw new KernelError("ENOENT", "VDOM remove target does not exist");
      parent.children.splice(index, 1);
      return root;
    }
    case "replace": {
      if (!Object.hasOwn(operation, "node")) throw new KernelError("EINVAL", "VDOM replace requires a node");
      const replacement = clone(operation.node);
      if (operation.path?.length === 0) {
        assertPath(operation.path);
        return replacement;
      }
      const { parent, index } = parentAt(root, operation.path);
      if (index >= parent.children.length) throw new KernelError("ENOENT", "VDOM replace target does not exist");
      parent.children[index] = replacement;
      return root;
    }
    case "move": {
      assertPath(operation.path, false);
      assertPath(operation.parentPath);
      const source = operation.path;
      const destinationParent = operation.parentPath;
      if (destinationParent.length >= source.length &&
          source.every((index, at) => destinationParent[at] === index)) {
        throw new KernelError("EINVAL", "A VDOM node cannot be moved into itself or its descendant");
      }
      const { parent: sourceParent, index: sourceIndex } = parentAt(root, source);
      if (sourceIndex >= sourceParent.children.length) throw new KernelError("ENOENT", "VDOM move source does not exist");
      const [moved] = sourceParent.children.splice(sourceIndex, 1);
      const adjustedParent = nodeAt(root, destinationParent);
      if (!adjustedParent || typeof adjustedParent.tag !== "string") {
        throw new KernelError("ENOTDIR", "VDOM move destination is not an element");
      }
      if (!Array.isArray(adjustedParent.children)) adjustedParent.children = [];
      let index = operation.index;
      if (!Number.isSafeInteger(index) || index < 0) throw new KernelError("EINVAL", "Invalid VDOM move index");
      if (sourceParent === adjustedParent && sourceIndex < index) index -= 1;
      if (index > adjustedParent.children.length) throw new KernelError("EINVAL", "VDOM move index is out of range");
      adjustedParent.children.splice(index, 0, moved);
      return root;
    }
    case "setText": {
      if (typeof operation.value !== "string" || operation.value.length > 512 * 1024) {
        throw new KernelError("EINVAL", "VDOM text update must be a bounded string");
      }
      const target = nodeAt(root, operation.path);
      if (Object.hasOwn(target, "text") && target.tag === undefined) {
        target.text = operation.value;
      } else if (typeof target.tag === "string") {
        target.children = operation.value ? [{ text: operation.value }] : [];
      } else {
        throw new KernelError("EINVAL", "VDOM text target is not a text or element node");
      }
      return root;
    }
    case "setAttribute": {
      if (typeof operation.name !== "string" || operation.name.length > 64 ||
          (operation.value !== null && !["string", "number", "boolean"].includes(typeof operation.value))) {
        throw new KernelError("EINVAL", "Invalid VDOM attribute update");
      }
      const target = nodeAt(root, operation.path);
      if (!target || typeof target.tag !== "string") throw new KernelError("EINVAL", "Attributes require an element node");
      if (!target.attrs || typeof target.attrs !== "object" || Array.isArray(target.attrs)) target.attrs = {};
      if (operation.value === null) delete target.attrs[operation.name];
      else target.attrs[operation.name] = operation.value;
      return root;
    }
    case "setEvent": {
      if (typeof operation.event !== "string" || operation.event.length > 32 ||
          (operation.action !== null && typeof operation.action !== "string")) {
        throw new KernelError("EINVAL", "Invalid VDOM event update");
      }
      const target = nodeAt(root, operation.path);
      if (!target || typeof target.tag !== "string") throw new KernelError("EINVAL", "Events require an element node");
      if (!target.on || typeof target.on !== "object" || Array.isArray(target.on)) target.on = {};
      if (operation.action === null) delete target.on[operation.event];
      else target.on[operation.event] = operation.action;
      return root;
    }
    case "setKey": {
      const target = nodeAt(root, operation.path);
      if (!target || typeof target.tag !== "string") throw new KernelError("EINVAL", "Keys require an element node");
      if (operation.key === null) delete target.key;
      else if (typeof operation.key === "string") target.key = operation.key;
      else throw new KernelError("EINVAL", "VDOM key must be a string or null");
      return root;
    }
    case "setChildren": {
      const target = nodeAt(root, operation.path);
      if (!target || typeof target.tag !== "string" || !Array.isArray(operation.children)) {
        throw new KernelError("EINVAL", "setChildren requires an element and a child array");
      }
      target.children = clone(operation.children);
      return root;
    }
    default:
      throw new KernelError("EINVAL", "Unsupported VDOM patch operation: " + operation.type);
  }
}

/**
 * Apply bounded structural and semantic DOM changes to a VDOM tree.
 * Supported mutations: insert/remove/replace/move, text, attributes,
 * event bindings, keys and complete child-list replacement.
 */
export function applyVdomOperations(tree, operations) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > MAX_PATCH_OPERATIONS) {
    throw new KernelError("EINVAL", "VDOM patch must contain 1..512 operations");
  }
  let next = clone(normalizeTree(tree));
  for (const operation of operations) next = applyOne(next, operation);
  return normalizeTree(next);
}

export class DomVdomBridge {
  #services;

  constructor(_kernel, systemServices) {
    this.#services = systemServices;
  }

  async publish(session, nodeId, tree) {
    assertNodeId(nodeId);
    const normalized = normalizeTree(tree);
    const current = await this.#services.vdomReadState(session, nodeId).catch(error => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    const committed = await this.#services.vdomCommit(session, nodeId, normalized, {
      baseRevision: current?.revision ?? 0,
      updateSource: true
    });
    return { ...committed, descriptor: normalized };
  }

  async patch(session, nodeId, operations, expectedRevision = null) {
    assertNodeId(nodeId);
    const current = await this.#services.vdomReadState(session, nodeId);
    if (expectedRevision !== null && expectedRevision !== current.revision) {
      throw new KernelError("ESTALE", "VDOM patch revision does not match the current tree");
    }
    const normalized = applyVdomOperations(current.tree, operations);
    const committed = await this.#services.vdomCommit(session, nodeId, normalized, {
      baseRevision: current.revision,
      updateSource: false
    });
    return { ...committed, descriptor: normalized };
  }

  async read(session, nodeId) {
    assertNodeId(nodeId);
    return this.#services.vdomRead(session, nodeId);
  }

  async readSource(session, nodeId) {
    assertNodeId(nodeId);
    return this.#services.vdomReadSource(session, nodeId);
  }

  async readState(session, nodeId) {
    assertNodeId(nodeId);
    return this.#services.vdomReadState(session, nodeId);
  }
}
