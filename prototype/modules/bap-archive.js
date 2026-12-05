import { KernelError } from "./contracts.js";
import { toBytes } from "./contracts.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MAX_FILES = 1000;
const MAX_UNCOMPRESSED = 50 * 1024 * 1024;

function crcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
}
const CRC_TABLE = crcTable();

export function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function normalizeBapPath(path) {
  if (typeof path !== "string" || !path || path.startsWith("/") || path.startsWith("\\") ||
      /^[a-z]:/i.test(path) || path.includes("\\") || path.includes("\0")) {
    throw new KernelError("EACCES", "Unsafe absolute or malformed ZIP path");
  }
  const parts = path.split("/");
  if (parts.some(part => part === ".." || part === "." || part === "")) {
    throw new KernelError("EACCES", "Zip Slip path rejected");
  }
  return parts.join("/");
}

async function inflateRaw(data) {
  if (typeof DecompressionStream !== "function") {
    throw new KernelError("ENOSYS", "Native DecompressionStream is unavailable");
  }
  let stream;
  try { stream = new DecompressionStream("deflate-raw"); }
  catch { throw new KernelError("ENOSYS", "Browser does not support native deflate-raw"); }
  const output = await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(output);
}

export async function readBapArchive(blob, {
  maxFiles = MAX_FILES,
  maxUncompressedBytes = MAX_UNCOMPRESSED
} = {}) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimum = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= minimum; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new KernelError("EINVAL", "ZIP end-of-central-directory not found");

  const disk = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const entriesOnDisk = view.getUint16(eocd + 8, true);
  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (disk || centralDisk || entriesOnDisk !== entryCount ||
      entryCount > maxFiles || centralOffset + centralSize > eocd) {
    throw new KernelError("E_STATE_TOO_LARGE", "Multi-disk, excessive or malformed ZIP archive");
  }

  const entries = new Map();
  let cursor = centralOffset;
  let total = 0;
  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new KernelError("EINVAL", "Malformed ZIP central directory");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const externalAttributes = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (end > bytes.length || flags & 1 || (flags & 0x40)) {
      throw new KernelError("EINVAL", "Encrypted or malformed ZIP entry");
    }
    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    cursor = end;
    const isDirectory = rawName.endsWith("/");
    const name = normalizeBapPath(isDirectory ? rawName.slice(0, -1) : rawName);
    if (isDirectory) continue;
    if (entries.has(name)) throw new KernelError("EINVAL", "Duplicate ZIP path: " + name);
    if (entries.size >= maxFiles) throw new KernelError("E_STATE_TOO_LARGE", "ZIP file count exceeds 1000");
    if (uncompressedSize > maxUncompressedBytes || total + uncompressedSize > maxUncompressedBytes) {
      throw new KernelError("E_STATE_TOO_LARGE", "ZIP uncompressed size exceeds 50 MB");
    }
    // Unix symlinks are rejected; only regular files are accepted in a .bap.
    const unixMode = (externalAttributes >>> 16) & 0xf000;
    if (unixMode === 0xa000) throw new KernelError("EACCES", "Symlink entries are not allowed in .bap");

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new KernelError("EINVAL", "Malformed local ZIP header");
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength));
    if (normalizeBapPath(localName) !== name || localFlags !== flags || localMethod !== method) {
      throw new KernelError("E_INTEGRITY", "Local and central ZIP headers do not match");
    }
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length || dataEnd > centralOffset) throw new KernelError("EINVAL", "ZIP entry data overlaps directory");
    const compressed = bytes.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) content = compressed.slice();
    else if (method === 8) content = await inflateRaw(compressed, Math.min(uncompressedSize, maxUncompressedBytes - total));
    else throw new KernelError("EINVAL", "Unsupported ZIP compression method");
    if (content.byteLength !== uncompressedSize || crc32(content) !== expectedCrc) {
      throw new KernelError("E_INTEGRITY", "ZIP CRC or uncompressed size mismatch: " + name);
    }
    total += content.byteLength;
    entries.set(name, content);
  }

  return { entries, totalUncompressedBytes: total, fileCount: entries.size };
}

export function packageSignaturePayloadFromDigests(manifest, files) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      !Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) {
    throw new KernelError("EINVAL", "Package manifest and file digest index are required");
  }
  const normalized = files.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        typeof item.path !== "string" || normalizeBapPath(item.path) !== item.path ||
        item.path === "signature.sig" || typeof item.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/i.test(item.sha256)) {
      throw new KernelError("EINVAL", "Package file digest index is malformed");
    }
    return { path: item.path, sha256: item.sha256.toLowerCase() };
  }).sort((a, b) => a.path.localeCompare(b.path));
  if (new Set(normalized.map(item => item.path)).size !== normalized.length ||
      !normalized.some(item => item.path === "manifest.json")) {
    throw new KernelError("EINVAL", "Package file digest index contains duplicate or missing manifest paths");
  }
  return encoder.encode(JSON.stringify({ schema: "bap-signature-v1", manifest, files: normalized }));
}

export async function packageSignaturePayload(entries, cryptoProvider = globalThis.crypto) {
  const manifestBytes = entries.get("manifest.json");
  if (!manifestBytes) throw new KernelError("EINVAL", "manifest.json is required");
  let manifest;
  try { manifest = JSON.parse(decoder.decode(toBytes(manifestBytes))); }
  catch { throw new KernelError("EINVAL", "manifest.json is invalid JSON"); }
  const files = [];
  for (const [path, content] of entries) {
    if (path === "signature.sig") continue;
    const digest = new Uint8Array(await cryptoProvider.subtle.digest("SHA-256", toBytes(content)));
    files.push({
      path,
      sha256: Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return encoder.encode(JSON.stringify({
    schema: "bap-signature-v1",
    manifest,
    files
  }));
}

function concat(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

export function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [path, raw] of entries) {
    const name = encoder.encode(normalizeBapPath(path));
    const data = toBytes(raw);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    localParts.push(local, data);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x0314, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centralParts.push(central);
    offset += local.length + data.length;
  }
  const centralBytes = concat(centralParts);
  const localBytes = concat(localParts);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  const count = entries.size;
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, centralBytes.length, true);
  ev.setUint32(16, localBytes.length, true);
  return new Blob([localBytes, centralBytes, end], { type: "application/vnd.baklava.app+zip" });
}
