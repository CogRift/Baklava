const TAG = "baklava.rtos.v1";
const MAX_DEPTH = 32;
const MAX_ENTRIES = 20000;
export const DEFAULT_MAX_RTOS_PAYLOAD_BYTES = 128 * 1024;

function toBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const typedArrayTypes = new Map([
  ["Float32Array", Float32Array],
  ["Float64Array", Float64Array],
  ["Int8Array", Int8Array],
  ["Uint8Array", Uint8Array],
  ["Int16Array", Int16Array],
  ["Uint16Array", Uint16Array],
  ["Int32Array", Int32Array],
  ["Uint32Array", Uint32Array]
]);

function encodeValue(value, state, depth) {
  if (++state.entries > MAX_ENTRIES) throw new RangeError("RTOS payload has too many entries");
  if (depth > MAX_DEPTH) throw new RangeError("RTOS payload nesting limit exceeded");
  if (value === undefined) return { $rtos: TAG, type: "Undefined" };
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return { $rtos: TAG, type: "BigInt", data: value.toString() };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("RTOS payload numbers must be finite");
    return value;
  }
  if (value instanceof ArrayBuffer) {
    state.bytes += value.byteLength;
    return { $rtos: TAG, type: "ArrayBuffer", data: toBase64(new Uint8Array(value)) };
  }
  if (ArrayBuffer.isView(value)) {
    const type = value.constructor?.name;
    if (!typedArrayTypes.has(type)) throw new TypeError("Unsupported RTOS typed array: " + type);
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    state.bytes += bytes.byteLength;
    return { $rtos: TAG, type, data: toBase64(bytes), length: value.length };
  }
  if (Array.isArray(value)) {
    if (state.seen.has(value)) throw new TypeError("RTOS payload cannot contain cycles");
    state.seen.add(value);
    const encoded = value.map(item => encodeValue(item, state, depth + 1));
    state.seen.delete(value);
    return encoded;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("RTOS payload supports only plain objects and typed arrays");
    }
    if (state.seen.has(value)) throw new TypeError("RTOS payload cannot contain cycles");
    state.seen.add(value);
    const encoded = {};
    const escapedEntries = [];
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) {
        throw new TypeError("RTOS payload contains an unsafe property name");
      }
      const child = encodeValue(item, state, depth + 1);
      if (key === "$rtos") escapedEntries.push([key, child]);
      else Object.defineProperty(encoded, key, {
        value: child, enumerable: true, configurable: true, writable: true
      });
    }
    state.seen.delete(value);
    // Escape the reserved marker key so a caller cannot forge a special value.
    return escapedEntries.length
      ? { $rtos: TAG, type: "Object", data: [
          ...Object.entries(encoded),
          ...escapedEntries
        ] }
      : encoded;
  }
  throw new TypeError("Unsupported RTOS payload value");
}

function decodeValue(value) {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (!value || typeof value !== "object") return value;
  if (value.$rtos !== TAG) {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(result, key, {
        value: decodeValue(item),
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    return result;
  }
  if (value.type === "Undefined") return undefined;
  if (value.type === "BigInt") return BigInt(value.data);
  if (value.type === "Array") return value.data.map(decodeValue);
  if (value.type === "Object") {
    const result = {};
    for (const [key, item] of value.data) {
      Object.defineProperty(result, key, {
        value: decodeValue(item),
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    return result;
  }
  const bytes = fromBase64(value.data);
  if (value.type === "ArrayBuffer") return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const Constructor = typedArrayTypes.get(value.type);
  if (!Constructor) throw new TypeError("Unknown RTOS payload type: " + value.type);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Constructor(buffer, 0, value.length);
}

export function encodeRtosEnvelope(value, maxBytes = DEFAULT_MAX_RTOS_PAYLOAD_BYTES) {
  const state = { entries: 0, bytes: 0, seen: new WeakSet() };
  const encoded = JSON.stringify(encodeValue(value, state, 0));
  const size = new TextEncoder().encode(encoded).byteLength;
  if (size > maxBytes) throw new RangeError(`RTOS payload exceeds the configured IPC budget (${size} bytes > ${maxBytes} bytes)`);
  return encoded;
}

export function decodeRtosEnvelope(encoded) {
  return decodeValue(JSON.parse(encoded));
}
