const LEVELS = ["quarantine", "isolation", "elevated", "root", "system"];
const ACCESS = Object.freeze({
  quarantine: ["quarantine", "isolation"],
  isolation: ["quarantine", "isolation"],
  elevated: ["quarantine", "isolation", "elevated"],
  root: ["quarantine", "isolation", "elevated", "root"],
  system: LEVELS
});
const CODE_SPACE_ROOT = "/state/codespaces/";
const CODE_SPACE_INDEX = CODE_SPACE_ROOT + "index.json";
const CODE_SPACE_ID = /^(?!index$)[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function clone(value) {
  return structuredClone(value);
}

function codeSpacePath(id) {
  return CODE_SPACE_ROOT + id + ".json";
}

function validateCodeSpaceGraph(graph) {
  if (!graph || typeof graph !== "object" || Array.isArray(graph) ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw failure("EINVAL", "CodeSpace graph must contain nodes and edges");
  }
}

function validateCodeSpaceId(id) {
  if (typeof id !== "string" || !CODE_SPACE_ID.test(id)) {
    throw failure("EINVAL", "Invalid CodeSpace ID");
  }
}

function makeCodeSpaceTree(records) {
  const depths = new Map();
  const visiting = new Set();
  const roots = [...records.values()].filter(item => item.parentId === null);
  if (records.size && roots.length !== 1) {
    throw failure("E_INTEGRITY", "CodeSpace tree must contain exactly one root");
  }
  const depthOf = id => {
    if (depths.has(id)) return depths.get(id);
    if (visiting.has(id)) throw failure("E_CYCLE", "CodeSpace parent cycle detected");
    const record = records.get(id);
    if (!record) throw failure("ENOENT", "CodeSpace parent does not exist: " + id);
    visiting.add(id);
    let depth = 0;
    if (record.parentId !== null) {
      if (!records.has(record.parentId)) {
        throw failure("E_INTEGRITY", "CodeSpace parent is missing: " + record.parentId);
      }
      depth = depthOf(record.parentId) + 1;
    }
    visiting.delete(id);
    if (depth > 8) throw failure("E_DEPTH_EXCEEDED", "CodeSpace nesting is limited to 8 levels");
    depths.set(id, depth);
    return depth;
  };
  for (const id of records.keys()) depthOf(id);
  return depths;
}

function validateRecord(record, expectedId) {
  if (!record || typeof record !== "object" || record.id !== expectedId ||
      !(record.parentId === null || (typeof record.parentId === "string" && CODE_SPACE_ID.test(record.parentId))) ||
      !Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt)) {
    throw failure("E_INTEGRITY", "Stored CodeSpace record is malformed: " + expectedId);
  }
  validateCodeSpaceGraph(record.graph);
  return record;
}

/** @typedef {{id:string,title:string,category:string,schemaLevel:"quarantine"|"isolation"|"elevated"|"root"|"system",inputs:Array<{id:string,type:string,channel?:"data"|"execution",cardinality?:"one"|"many"}>,outputs:Array<{id:string,type:string,channel?:"data"|"execution",cardinality?:"one"|"many"}>,hasInnerCanvas:boolean,dynamicPorts?:{enabled:boolean,direction?:"input"|"output"|"both",channel?:"data"|"execution",min?:number,max?:number}}} RouterGraphNodeDef */

/**
 * RouterGraphAPI owns the CodeSpace tree. Its files are written through the
 * privileged application's kernel.fs facade; the Kernel authorizes the
 * /state/codespaces namespace for the Router Graph system application only.
 */
export function createRouterGraphAPI(router, session, fs = null) {
  if (!router || !session) throw new TypeError("Router and session are required");

  const requireFs = () => {
    if (!fs || typeof fs.readFile !== "function" || typeof fs.writeFile !== "function" ||
        typeof fs.unlink !== "function") {
      throw failure("ENOSYS", "Kernel filesystem is required for CodeSpace persistence");
    }
  };

  const readJson = async (path, fallback) => {
    try {
      const value = await fs.readFile(session, path);
      return JSON.parse(new TextDecoder().decode(value));
    } catch (error) {
      if (error?.code === "ENOENT") return fallback;
      throw error;
    }
  };

  const writeJson = (path, value) =>
    fs.writeFile(session, path, JSON.stringify(value));

  const readRecords = async () => {
    requireFs();
    const index = await readJson(CODE_SPACE_INDEX, { schema: "codespace-index-v1", ids: [] });
    if (index?.schema !== "codespace-index-v1" || !Array.isArray(index.ids) ||
        index.ids.some(id => typeof id !== "string" || !CODE_SPACE_ID.test(id)) ||
        new Set(index.ids).size !== index.ids.length) {
      throw failure("E_INTEGRITY", "CodeSpace index is malformed");
    }
    const records = new Map();
    for (const id of index.ids) {
      const value = await readJson(codeSpacePath(id), null);
      if (!value) throw failure("E_INTEGRITY", "CodeSpace index points to a missing record: " + id);
      records.set(id, validateRecord(value, id));
    }
    makeCodeSpaceTree(records);
    return { records, index };
  };

  const writeIndex = (ids, rootId) =>
    writeJson(CODE_SPACE_INDEX, { schema: "codespace-index-v1", rootId, ids: [...ids].sort() });

  return Object.freeze({
    async registerNode(nodeDef) {
      validateNodeDef(nodeDef);
      const allowed = ACCESS[session.schemaLevel || "isolation"];
      if (!allowed?.includes(nodeDef.schemaLevel)) {
        throw failure("EACCES", "Node schema level exceeds application profile");
      }
      return router.registerToolboxNodes(session, [{
        id: nodeDef.id,
        label: nodeDef.title,
        kind: "registered",
        category: nodeDef.category,
        toolboxCategory: nodeDef.toolboxCategory || null,
        schemaLevel: nodeDef.schemaLevel,
        inputs: nodeDef.inputs,
        outputs: nodeDef.outputs,
        hasInnerCanvas: nodeDef.hasInnerCanvas,
        dynamicPorts: nodeDef.dynamicPorts || { enabled: false },
        systemApi: nodeDef.systemApi,
        requiresCapabilities: nodeDef.requiresCapabilities,
        capabilityCheck: nodeDef.capabilityCheck
      }]);
    },

    unregisterNode(nodeId) {
      if (typeof nodeId !== "string" || !nodeId.trim()) {
        throw failure("EINVAL", "Node ID is required");
      }
      return router.unregisterToolboxNode(session, nodeId);
    },

    async listCodeSpaces() {
      const { records } = await readRecords();
      return [...records.values()].map(clone);
    },

    async getCodeSpace(id) {
      validateCodeSpaceId(id);
      const { records } = await readRecords();
      const record = records.get(id);
      if (!record) throw failure("ENOENT", "CodeSpace does not exist: " + id);
      return clone(record);
    },

    async createCodeSpace({ id, parentId = null, graph }) {
      validateCodeSpaceId(id);
      validateCodeSpaceGraph(graph);
      if (!(parentId === null || (typeof parentId === "string" && CODE_SPACE_ID.test(parentId)))) {
        throw failure("EINVAL", "Invalid CodeSpace parent ID");
      }
      const { records, index } = await readRecords();
      if (records.has(id)) throw failure("EEXIST", "CodeSpace already exists: " + id);
      if (parentId !== null && !records.has(parentId)) {
        throw failure("ENOENT", "CodeSpace parent does not exist: " + parentId);
      }
      if (parentId === null && records.size) {
        throw failure("EEXIST", "A CodeSpace root already exists");
      }
      const now = Date.now();
      const record = { id, parentId, graph: clone(graph), createdAt: now, updatedAt: now };
      const next = new Map(records);
      next.set(id, record);
      makeCodeSpaceTree(next);
      await writeJson(codeSpacePath(id), record);
      await writeIndex(next.keys(), parentId === null ? id : index.rootId || [...records.values()].find(item => item.parentId === null)?.id);
      return clone(record);
    },

    async updateCodeSpace(id, patch) {
      validateCodeSpaceId(id);
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        throw failure("EINVAL", "CodeSpace patch must be an object");
      }
      const { records, index } = await readRecords();
      const current = records.get(id);
      if (!current) throw failure("ENOENT", "CodeSpace does not exist: " + id);
      const nextRecord = { ...current, updatedAt: Date.now() };
      if (Object.hasOwn(patch, "graph")) {
        validateCodeSpaceGraph(patch.graph);
        nextRecord.graph = clone(patch.graph);
      }
      if (Object.hasOwn(patch, "parentId")) {
        if (!(patch.parentId === null || (typeof patch.parentId === "string" && CODE_SPACE_ID.test(patch.parentId)))) {
          throw failure("EINVAL", "Invalid CodeSpace parent ID");
        }
        nextRecord.parentId = patch.parentId;
      }
      if (Object.keys(patch).some(key => !["graph", "parentId"].includes(key))) {
        throw failure("EINVAL", "Unsupported CodeSpace patch field");
      }
      const next = new Map(records);
      next.set(id, nextRecord);
      makeCodeSpaceTree(next);
      if ([...next.values()].filter(item => item.parentId === null).length !== 1) {
        throw failure("EINVAL", "CodeSpace tree must retain a single root");
      }
      await writeJson(codeSpacePath(id), nextRecord);
      await writeIndex(next.keys(), index.rootId);
      return clone(nextRecord);
    },

    async deleteCodeSpace(id) {
      validateCodeSpaceId(id);
      const { records, index } = await readRecords();
      const target = records.get(id);
      if (!target) return { deleted: [] };
      if (target.parentId === null) {
        throw failure("EPERM", "The root CodeSpace cannot be deleted");
      }
      const deleted = new Set([id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const record of records.values()) {
          if (!deleted.has(record.id) && deleted.has(record.parentId)) {
            deleted.add(record.id);
            changed = true;
          }
        }
      }
      const retained = [...records.keys()].filter(item => !deleted.has(item));
      await writeIndex(retained, index.rootId);
      for (const childId of deleted) {
        await fs.unlink(session, codeSpacePath(childId)).catch(error => {
          if (error?.code !== "ENOENT") throw error;
        });
      }
      return { deleted: [...deleted] };
    }
  });
}

function validateNodeDef(nodeDef) {
  if (!nodeDef || typeof nodeDef !== "object" || Array.isArray(nodeDef) ||
      typeof nodeDef.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(nodeDef.id) ||
      typeof nodeDef.title !== "string" || !nodeDef.title.trim() ||
      typeof nodeDef.category !== "string" || !nodeDef.category.trim() ||
      (nodeDef.toolboxCategory !== undefined && ![
        "flow", "data", "containers", "network", "devices", "storage", "interface", "custom"
      ].includes(nodeDef.toolboxCategory)) ||
      !LEVELS.includes(nodeDef.schemaLevel) ||
      !Array.isArray(nodeDef.inputs) || !Array.isArray(nodeDef.outputs) ||
      typeof nodeDef.hasInnerCanvas !== "boolean") {
    throw failure("EINVAL", "Invalid RouterGraph node definition");
  }
  for (const port of [...nodeDef.inputs, ...nodeDef.outputs]) {
    if (!port || typeof port.id !== "string" || typeof port.type !== "string" ||
        !["data", "execution", undefined].includes(port.channel) ||
        !["one", "many", undefined].includes(port.cardinality)) {
      throw failure("EINVAL", "Invalid RouterGraph port definition");
    }
  }
  if (nodeDef.dynamicPorts?.enabled &&
      !["input", "output", "both"].includes(nodeDef.dynamicPorts.direction)) {
    throw failure("EINVAL", "Dynamic ports require a valid direction");
  }
}
