const encoder = new TextEncoder();
const ROUTE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const CAPABILITY_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const MAX_ROUTE_METADATA_BYTES = 16 * 1024;
const WASM_PAGE_BYTES = 64 * 1024;
const WASM_DATA_OFFSET = 1024;
const MAX_MEMORY_PAGES = 4;
const MAX_PAYLOAD_BYTES = MAX_MEMORY_PAGES * WASM_PAGE_BYTES - WASM_DATA_OFFSET;
const SCHEDULING_CLASSES = new Set(["realtime", "interactive", "normal", "background"]);
const FAILURE_POLICIES = new Set(["fail-closed", "bypass"]);
const STATE_POLICIES = new Set(["stateless", "reconnect", "state-transfer"]);

function encodeU32(value) {
  let number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > 0xffffffff) {
    throw new RangeError("WASM section length is out of range");
  }
  const bytes = [];
  do {
    let byte = number & 0x7f;
    number >>>= 7;
    if (number) byte |= 0x80;
    bytes.push(byte);
  } while (number);
  return bytes;
}

function section(id, payload) {
  return [id, ...encodeU32(payload.length), ...payload];
}

function customSection(name, payload) {
  const nameBytes = encoder.encode(name);
  return section(0, [...encodeU32(nameBytes.length), ...nameBytes, ...payload]);
}

function validateRouteDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    throw new TypeError("Router thread descriptor is required");
  }
  const routePath = descriptor.routePath;
  const capability = descriptor.capability || routePath;
  const generation = Number(descriptor.generation);
  const maxPayloadBytes = Number(descriptor.maxPayloadBytes ?? 128 * 1024);
  const minimumPages = Math.ceil((maxPayloadBytes + WASM_DATA_OFFSET) / WASM_PAGE_BYTES);
  const memoryPages = Number(descriptor.memoryPages ?? minimumPages);
  const inputType = String(descriptor.inputType || "Any");
  const outputType = String(descriptor.outputType || "Any");
  const executionChannel = String(descriptor.executionChannel || "ExecutionSignal");
  const schedulingClass = String(descriptor.schedulingClass || "normal");
  const failurePolicy = String(descriptor.failurePolicy || "fail-closed");
  const statePolicy = String(descriptor.statePolicy || "stateless");
  if (typeof routePath !== "string" || !ROUTE_ID.test(routePath)) {
    throw new TypeError("Invalid Router thread routePath");
  }
  if (typeof capability !== "string" || !CAPABILITY_ID.test(capability)) {
    throw new TypeError("Invalid Router thread capability");
  }
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new TypeError("Router thread generation must be a positive integer");
  }
  if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < 1 || maxPayloadBytes > MAX_PAYLOAD_BYTES) {
    throw new RangeError("Router thread payload limit must be within 1.." + MAX_PAYLOAD_BYTES + " bytes");
  }
  if (!Number.isInteger(memoryPages) || memoryPages < minimumPages || memoryPages > MAX_MEMORY_PAGES) {
    throw new RangeError("Router WASM memory must provide enough 64 KiB pages for its payload budget (maximum " + MAX_MEMORY_PAGES + ")");
  }
  if (!inputType || inputType.length > 128 || !outputType || outputType.length > 128) {
    throw new TypeError("Router thread input/output type is invalid");
  }
  if (executionChannel !== "ExecutionSignal") {
    throw new TypeError("Router thread execution channel must remain ExecutionSignal");
  }
  if (!SCHEDULING_CLASSES.has(schedulingClass)) throw new TypeError("Unknown Router thread scheduling class");
  if (!FAILURE_POLICIES.has(failurePolicy)) throw new TypeError("Unknown Router thread failure policy");
  if (failurePolicy !== "fail-closed") {
    throw new TypeError("Router bypass policy is not implemented; use fail-closed");
  }
  if (!STATE_POLICIES.has(statePolicy)) throw new TypeError("Unknown Router thread state policy");
  if (statePolicy !== "stateless") {
    throw new TypeError("State migration is not implemented in the prototype; use stateless");
  }
  return Object.freeze({
    routePath,
    capability,
    generation,
    memoryPages,
    maxPayloadBytes,
    inputType,
    outputType,
    executionChannel,
    schedulingClass,
    failurePolicy,
    statePolicy,
    compilerVersion: String(descriptor.compilerVersion || "baklava-router-wasm-0.2.0")
  });
}

/**
 * Compile a minimal WASM RTOS dispatch module.
 *
 * The module owns a bounded linear memory and exposes run(ptr, len).
 * Its only import is kernel.ipc(ptr, len) -> status. The imported function
 * forwards a serialized, route-bound envelope to the Worker supervisor.
 * No JS, DOM, fetch, filesystem, or ambient browser imports are present.
 */
export function compileRouterThread(descriptor) {
  const metadata = validateRouteDescriptor(descriptor);
  const metadataBytes = encoder.encode(JSON.stringify(metadata));
  if (metadataBytes.byteLength > MAX_ROUTE_METADATA_BYTES) {
    throw new RangeError("Router thread metadata exceeds 16 KiB");
  }

  const wasm = [
    0x00, 0x61, 0x73, 0x6d,
    0x01, 0x00, 0x00, 0x00,

    // type 0: (i32, i32) -> i32
    ...section(1, [0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f]),

    // import kernel.ipc: function type 0
    ...section(2, [
      0x01,
      0x06, 0x6b, 0x65, 0x72, 0x6e, 0x65, 0x6c,
      0x03, 0x69, 0x70, 0x63,
      0x00, 0x00
    ]),

    // function 1: a narrow trampoline to the Kernel IPC import
    ...section(3, [0x01, 0x00]),

    // Bounded linear memory sized for the configured RTOS envelope.
    ...section(5, [0x01, 0x01, ...encodeU32(metadata.memoryPages), ...encodeU32(metadata.memoryPages)]),

    // exports: memory and run (defined function index 1)
    ...section(7, [
      0x02,
      0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
      0x03, 0x72, 0x75, 0x6e, 0x00, 0x01
    ]),

    // locals=0; local.get 0; local.get 1; call 0; end
    ...section(10, [
      0x01, 0x08,
      0x00, 0x20, 0x00, 0x20, 0x01, 0x10, 0x00, 0x0b
    ]),

    ...customSection("baklava.route", [...metadataBytes])
  ];

  return Uint8Array.from(wasm);
}

export async function inspectRouterThreadModule(bytes, WebAssemblyApi = WebAssembly) {
  const module = await WebAssemblyApi.compile(bytes);
  const imports = WebAssemblyApi.Module.imports(module);
  const exports = WebAssemblyApi.Module.exports(module);
  const custom = WebAssemblyApi.Module.customSections(module, "baklava.route");
  if (imports.length !== 1 || imports[0].module !== "kernel" ||
      imports[0].name !== "ipc" || imports[0].kind !== "function") {
    throw new TypeError("Router WASM module must import only kernel.ipc");
  }
  if (!exports.some(item => item.name === "memory" && item.kind === "memory") ||
      !exports.some(item => item.name === "run" && item.kind === "function")) {
    throw new TypeError("Router WASM module is missing its memory/run ABI");
  }
  if (custom.length !== 1) throw new TypeError("Router WASM module metadata is missing");
  const metadata = JSON.parse(new TextDecoder().decode(custom[0]));
  validateRouteDescriptor(metadata);
  return Object.freeze({ module, metadata, imports, exports });
}
