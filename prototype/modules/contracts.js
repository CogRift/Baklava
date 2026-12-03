export class KernelError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "KernelError";
    this.code = code;
  }
}

export function toBytes(value) {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value === "string") return new TextEncoder().encode(value);
  throw new TypeError("Expected string, ArrayBuffer or Uint8Array");
}
