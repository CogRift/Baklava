import { KernelError } from "./contracts.js";
import { sha256Hex } from "./checksum-cache.js";

const encoder = new TextEncoder();

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new KernelError("EINVAL", "Package integrity input must use plain structured data");
  }
  return "{" + Object.keys(value).sort().map(key => {
    if (["__proto__", "constructor", "prototype"].includes(key)) {
      throw new KernelError("EINVAL", "Package integrity input has an unsafe property name");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) {
      throw new KernelError("EINVAL", "Package integrity input cannot contain accessors");
    }
    return JSON.stringify(key) + ":" + canonical(descriptor.value);
  }).join(",") + "}";
}

function contentBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return encoder.encode(canonical(value ?? null));
}

export async function computePackageDigest(packageRecord, cryptoProvider = globalThis.baklavaCrypto || globalThis.crypto) {
  if (!packageRecord || typeof packageRecord !== "object" ||
      !packageRecord.descriptor || typeof packageRecord.descriptor !== "object") {
    throw new KernelError("EINVAL", "Signed package record requires a descriptor");
  }
  if (!cryptoProvider?.subtle?.digest) {
    throw new KernelError("ENOSYS", "A SHA-256 provider is required for package verification");
  }
  const descriptorDigest = await sha256Hex(encoder.encode(canonical(packageRecord.descriptor)), cryptoProvider);
  const payloadDigest = await sha256Hex(contentBytes(packageRecord.payload), cryptoProvider);
  const archiveDigest = packageRecord.archive === undefined
    ? null
    : await sha256Hex(contentBytes(packageRecord.archive), cryptoProvider);
  const signedMetadata = {
    schema: "baklava-extension-package-v1",
    descriptorDigest,
    payloadDigest,
    archiveDigest
  };
  return sha256Hex(encoder.encode(canonical(signedMetadata)), cryptoProvider);
}

export async function verifyPackageDigest(packageRecord, expectedDigest, cryptoProvider) {
  if (typeof expectedDigest !== "string" || !/^[a-f0-9]{64}$/i.test(expectedDigest)) return false;
  const actual = await computePackageDigest(packageRecord, cryptoProvider);
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expectedDigest.toLowerCase().charCodeAt(index);
  }
  return difference === 0;
}
