import { KernelError } from "./contracts.js";
import { readBapArchive, normalizeBapPath } from "./bap-archive.js";
import { computePackageDigest } from "./package-integrity.js";

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 1000;
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

function parseJson(bytes, path) {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new KernelError("EINVAL", "System extension package contains invalid JSON: " + path);
  }
}

function assertSafeJson(value, path = "payload", depth = 0, seen = new WeakSet()) {
  if (depth > 32) throw new KernelError("E2BIG", "System extension payload nesting limit exceeded");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new KernelError("EINVAL", "Non-finite number in " + path);
    return;
  }
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    throw new KernelError("EINVAL", "Unsupported value in " + path);
  }
  if (seen.has(value)) throw new KernelError("EINVAL", "Cyclic system extension payload");
  seen.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) throw new KernelError("EINVAL", "Sparse array in " + path);
      assertSafeJson(value[index], path + "[" + index + "]", depth + 1, seen);
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new KernelError("EINVAL", "System extension payload objects must be plain");
    }
    for (const [key, child] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) {
        throw new KernelError("EINVAL", "Unsafe object key in " + path);
      }
      assertSafeJson(child, path + "." + key, depth + 1, seen);
    }
  }
  seen.delete(value);
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function parseSignature(bytes) {
  const envelope = parseJson(bytes, "signature.json");
  if (!envelope || envelope.schema !== "baklava-system-extension-signature-v1" ||
      envelope.algorithm !== "Ed25519" ||
      typeof envelope.publisher !== "string" || !ID.test(envelope.publisher) ||
      typeof envelope.key_id !== "string" || !ID.test(envelope.key_id) ||
      typeof envelope.digest !== "string" || !/^[a-f0-9]{64}$/.test(envelope.digest) ||
      typeof envelope.signature !== "string" || !/^(?:[a-f0-9]{2}){64}$/i.test(envelope.signature)) {
    throw new KernelError("E_INTEGRITY", "System extension signature envelope is malformed");
  }
  return envelope;
}

/**
 * Read a standalone .bsm system extension archive.
 *
 * Layout:
 *   extension.json   System extension descriptor
 *   payload.json     Declarative payload for patches/overlays and loader metadata
 *   files/**         Optional text resources, stored as base64 under payload.files
 *   signature.json   Ed25519 publisher signature over the package digest
 */
export async function readSystemExtensionPackage(file, {
  cryptoProvider = globalThis.baklavaCrypto || globalThis.crypto
} = {}) {
  const name = String(file?.name || "");
  if (!/\.bsm$/i.test(name)) {
    throw new KernelError("EINVAL", "System extension packages must use the .bsm extension");
  }
  if (!file || typeof file.arrayBuffer !== "function") {
    throw new KernelError("EINVAL", "A .bsm archive file is required");
  }
  if (Number(file.size || 0) > MAX_PACKAGE_BYTES) {
    throw new KernelError("EFBIG", "System extension archive exceeds 50 MiB");
  }

  const archive = await readBapArchive(file, {
    maxFiles: MAX_FILES,
    maxUncompressedBytes: MAX_PACKAGE_BYTES
  });
  const entries = archive.entries;
  for (const path of entries.keys()) {
    if (path !== "extension.json" && path !== "payload.json" && path !== "signature.json" &&
        !path.startsWith("files/")) {
      throw new KernelError("EACCES", "Unexpected path in .bsm archive: " + path);
    }
  }
  const descriptorBytes = entries.get("extension.json");
  const payloadBytes = entries.get("payload.json");
  const signatureBytes = entries.get("signature.json");
  if (!descriptorBytes || !payloadBytes || !signatureBytes) {
    throw new KernelError("EINVAL", ".bsm requires extension.json, payload.json and signature.json");
  }

  const descriptor = parseJson(descriptorBytes, "extension.json");
  const payload = parseJson(payloadBytes, "payload.json");
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new KernelError("EINVAL", "payload.json must contain a JSON object");
  }
  assertSafeJson(descriptor, "extension.json");
  assertSafeJson(payload);
  const resources = {};
  let resourceBytes = 0;
  for (const [path, content] of entries) {
    if (!path.startsWith("files/")) continue;
    const relative = normalizeBapPath(path.slice("files/".length));
    if (!relative || relative.startsWith("files/") || content.byteLength > MAX_FILE_BYTES) {
      throw new KernelError("EFBIG", "Invalid or oversized System Extension resource: " + path);
    }
    resourceBytes += content.byteLength;
    if (resourceBytes > MAX_PACKAGE_BYTES) throw new KernelError("EFBIG", "System Extension resources exceed package budget");
    resources[relative] = bytesToBase64(content);
  }
  if (Object.keys(resources).length) {
    if (payload.files !== undefined) throw new KernelError("EINVAL", "payload.json cannot override archive files/");
    payload.files = resources;
  }
  assertSafeJson(payload);

  const signature = parseSignature(signatureBytes);
  const packageRecord = {
    descriptor,
    payload,
    publisher: signature.publisher,
    publisherKeyId: signature.key_id,
    signature: JSON.stringify(signature)
  };
  packageRecord.sha256 = await computePackageDigest(packageRecord, cryptoProvider);
  if (packageRecord.sha256 !== signature.digest) {
    throw new KernelError("E_INTEGRITY", "System Extension signature digest does not match package content");
  }
  return Object.freeze({
    ...packageRecord,
    archiveBytes: Number(file.size || 0),
    fileCount: archive.fileCount,
    resourceCount: Object.keys(resources).length
  });
}

/** Verify an Ed25519 signature using an explicitly enrolled publisher key. */
export async function verifySystemExtensionSignature(packageRecord, {
  resolveTrustedKey,
  cryptoProvider = globalThis.baklavaCrypto || globalThis.crypto
} = {}) {
  if (typeof resolveTrustedKey !== "function") throw new TypeError("Publisher key resolver is required");
  let envelope;
  try { envelope = JSON.parse(String(packageRecord?.signature || "")); }
  catch { return false; }
  if (envelope?.schema !== "baklava-system-extension-signature-v1" ||
      envelope.algorithm !== "Ed25519" || envelope.digest !== packageRecord?.sha256 ||
      typeof envelope.publisher !== "string" || typeof envelope.key_id !== "string") return false;
  const encoded = await resolveTrustedKey(envelope.publisher, envelope.key_id, "system-extension");
  if (typeof encoded !== "string" || !encoded) return false;
  try {
    const binary = atob(encoded);
    const spki = Uint8Array.from(binary, char => char.charCodeAt(0));
    const key = await cryptoProvider.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    const message = encoder.encode([
      "baklava-system-extension-v1",
      envelope.publisher,
      envelope.key_id,
      envelope.digest
    ].join("\n"));
    const signature = Uint8Array.from(envelope.signature.match(/.{2}/g), byte => parseInt(byte, 16));
    return await cryptoProvider.subtle.verify({ name: "Ed25519" }, key, signature, message);
  } catch {
    return false;
  }
}
