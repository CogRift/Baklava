import { KernelError } from "./contracts.js";
import { APP_PERMISSION_IDS } from "./permissions-catalog.js";
import { normalizeBapPath } from "./bap-archive.js";

const APP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const LOCALE = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const PROVIDER_ID = /^[a-z][a-z0-9._-]{0,63}$/i;
const ALLOWED_FIELDS = new Set([
  "id", "name", "version", "requested", "provides", "entry",
  "description", "icon", "locales", "execution_model", "dataMigration", "desktop"
]);
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_PROVIDES_DEPTH = 8;
const MAX_PROVIDES_NODES = 4096;

function fail(code, message) {
  throw new KernelError(code, message);
}

function assertSafeJson(value, state, depth = 0) {
  if (++state.nodes > MAX_PROVIDES_NODES || depth > MAX_PROVIDES_DEPTH) {
    fail("E2BIG", "Manifest metadata exceeds structural limits");
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    if (typeof value === "string" && value.length > 4096) fail("E2BIG", "Manifest metadata string is too long");
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("EINVAL", "Manifest metadata numbers must be finite");
    return;
  }
  if (!value || typeof value !== "object") fail("EINVAL", "Manifest metadata must be JSON data");
  if (Array.isArray(value)) {
    if (value.length > 1024) fail("E2BIG", "Manifest metadata array is too large");
    for (const item of value) assertSafeJson(item, state, depth + 1);
    return;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail("EINVAL", "Manifest metadata must contain plain objects");
  for (const [key, child] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) {
      fail("EACCES", "Manifest metadata contains a forbidden object key");
    }
    assertSafeJson(child, state, depth + 1);
  }
}

function validateProvides(value) {
  if (value === undefined) return [];
  if (Array.isArray(value)) {
    if (value.length > 128 || value.some(item => typeof item !== "string" || !PROVIDER_ID.test(item)) ||
        new Set(value).size !== value.length) {
      fail("EINVAL", "manifest.provides array must contain unique provider IDs");
    }
    return [...value];
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("EINVAL", "manifest.provides must be an array or a provider map");
  }
  assertSafeJson(value, { nodes: 0 });
  for (const [provider, contracts] of Object.entries(value)) {
    if (!PROVIDER_ID.test(provider) || !Array.isArray(contracts) || contracts.length > 128 ||
        contracts.some(item => typeof item !== "string" || !PROVIDER_ID.test(item)) ||
        new Set(contracts).size !== contracts.length) {
      fail("EINVAL", "manifest.provides provider map is malformed: " + provider);
    }
  }
  return structuredClone(value);
}

function validateDataPath(path) {
  if (typeof path !== "string" || !path.length || path.length > 512 ||
      path.startsWith("/") || path.endsWith("/") || path.includes("\\") ||
      path.includes("//") || /%(?:2f|5c)/i.test(path)) {
    fail("EINVAL", "Data migration paths must be app-relative and normalized");
  }
  const parts = path.split("/");
  if (parts.some(part => !part || part === "." || part === ".." ||
      part.length > 128 || /[\x00-\x1f\x7f]/.test(part))) {
    fail("EACCES", "Data migration path escapes the application data root");
  }
  return parts.join("/");
}

function validateDataMigration(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !["fromVersion", "toVersion", "operations"].includes(key)) ||
      typeof value.fromVersion !== "string" || !SEMVER.test(value.fromVersion) ||
      typeof value.toVersion !== "string" || !SEMVER.test(value.toVersion) ||
      !Array.isArray(value.operations) || value.operations.length > 128) {
    fail("EINVAL", "Manifest dataMigration descriptor is malformed");
  }
  const operations = value.operations.map((operation, index) => {
    if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
      fail("EINVAL", "Data migration operation " + index + " is malformed");
    }
    if (operation.op === "delete" &&
        Object.keys(operation).length === 2 && Object.hasOwn(operation, "path")) {
      return Object.freeze({ op: "delete", path: validateDataPath(operation.path) });
    }
    if (["rename", "copy"].includes(operation.op) &&
        Object.keys(operation).length === 3 && Object.hasOwn(operation, "from") &&
        Object.hasOwn(operation, "to")) {
      const from = validateDataPath(operation.from);
      const to = validateDataPath(operation.to);
      if (from === to || operation.op === "rename" && to.startsWith(from + "/")) {
        fail("EINVAL", "Data migration operation has an invalid source/destination pair");
      }
      return Object.freeze({ op: operation.op, from, to });
    }
    fail("EINVAL", "Unsupported data migration operation at index " + index);
  });
  return Object.freeze({
    fromVersion: value.fromVersion,
    toVersion: value.toVersion,
    operations: Object.freeze(operations)
  });
}

export function compareBapVersions(left, right) {
  const parse = value => {
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
    if (!match) fail("EINVAL", "Invalid semantic version: " + value);
    return {
      core: match.slice(1, 4).map(Number),
      pre: match[4] ? match[4].split(".") : null
    };
  };
  const a = parse(left), b = parse(right);
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  if (a.pre === null && b.pre === null) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    if (a.pre[i] === undefined) return -1;
    if (b.pre[i] === undefined) return 1;
    const an = /^\d+$/.test(a.pre[i]), bn = /^\d+$/.test(b.pre[i]);
    if (an && bn) {
      const av = Number(a.pre[i]), bv = Number(b.pre[i]);
      if (av !== bv) return av < bv ? -1 : 1;
    } else if (an !== bn) return an ? -1 : 1;
    else if (a.pre[i] !== b.pre[i]) return a.pre[i] < b.pre[i] ? -1 : 1;
  }
  return 0;
}

function validateLocales(declaration, entries) {
  if (declaration === undefined) return null;
  if (!declaration || typeof declaration !== "object" || Array.isArray(declaration) ||
      Object.keys(declaration).some(key => !["default", "available", "path"].includes(key)) ||
      !Array.isArray(declaration.available) || declaration.available.length < 1 ||
      declaration.available.length > 32 || declaration.available.some(tag => !LOCALE.test(tag)) ||
      new Set(declaration.available).size !== declaration.available.length ||
      typeof declaration.default !== "string" || !LOCALE.test(declaration.default) ||
      !declaration.available.includes(declaration.default) ||
      declaration.path !== "locales/{locale}.json") {
    fail("EINVAL", "Application locale declaration is invalid");
  }
  for (const locale of declaration.available) {
    const path = "locales/" + locale + ".json";
    const bytes = entries.get(path);
    if (!(bytes instanceof Uint8Array)) fail("EINVAL", "Declared locale catalog is missing: " + path);
    let catalog;
    try {
      catalog = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      fail("EINVAL", "Locale catalog must be valid UTF-8 JSON: " + path);
    }
    if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) {
      fail("EINVAL", "Locale catalog root must be a JSON object: " + path);
    }
    assertSafeJson(catalog, { nodes: 0 });
  }
  return Object.freeze({
    default: declaration.default,
    available: Object.freeze([...declaration.available]),
    path: declaration.path
  });
}

/**
 * Validate the complete untrusted .bap manifest against the signed archive file map.
 * The same function is used at install time and during Kernel recovery.
 */
export function validateBapManifest(manifest, entries, { expectedId = null } = {}) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      !entries || typeof entries.get !== "function" || !entries.has("manifest.json")) {
    fail("EINVAL", "Application manifest and file map are required");
  }
  if (Object.keys(manifest).some(key => !ALLOWED_FIELDS.has(key))) {
    const unknown = Object.keys(manifest).find(key => !ALLOWED_FIELDS.has(key));
    fail("EACCES", "Unsupported .bap manifest field: " + unknown);
  }
  const manifestBytes = entries.get("manifest.json");
  if (!(manifestBytes instanceof Uint8Array) || manifestBytes.byteLength > MAX_MANIFEST_BYTES) {
    fail("E2BIG", "Application manifest exceeds 256 KiB or is not byte content");
  }
  if (!APP_ID.test(manifest.id || "") || (expectedId !== null && manifest.id !== expectedId)) {
    fail("EINVAL", "Manifest application ID is invalid or does not match the registry key");
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim() || manifest.name.length > 120 ||
      typeof manifest.version !== "string" || !SEMVER.test(manifest.version)) {
    fail("EINVAL", "Manifest name or semantic version is invalid");
  }
  if (manifest.execution_model !== undefined && manifest.execution_model !== "main") {
    fail("EUNSUPPORTED", "Only the main application execution model is currently supported");
  }
  if (manifest.requested !== undefined && !Array.isArray(manifest.requested)) {
    fail("EINVAL", "manifest.requested must be an array");
  }
  if (!Array.isArray(manifest.requested) || manifest.requested.length > APP_PERMISSION_IDS.length ||
      manifest.requested.some(capability => typeof capability !== "string" || !APP_PERMISSION_IDS.includes(capability)) ||
      new Set(manifest.requested).size !== manifest.requested.length) {
    fail("EACCES", "Manifest requests an unknown, duplicate or unsupported application permission");
  }
  if (manifest.desktop !== undefined && typeof manifest.desktop !== "boolean") {
    fail("EINVAL", "manifest.desktop must be a boolean when provided");
  }
  if (manifest.description !== undefined &&
      (typeof manifest.description !== "string" || manifest.description.length > 2048)) {
    fail("EINVAL", "Manifest description must be a string no longer than 2048 characters");
  }
  if (manifest.icon !== undefined &&
      (typeof manifest.icon !== "string" || manifest.icon.length > 512 ||
       !manifest.icon.startsWith("assets/") || normalizeBapPath(manifest.icon) !== manifest.icon ||
       !entries.has(manifest.icon))) {
    fail("EINVAL", "Manifest icon must refer to an existing package asset");
  }
  const entry = manifest.entry ?? "code/main.js";
  if (typeof entry !== "string" || !entry.startsWith("code/") ||
      normalizeBapPath(entry) !== entry || !entries.has(entry)) {
    fail("EINVAL", "Application entry must reference an existing file under code/");
  }
  const provides = validateProvides(manifest.provides);
  const locales = validateLocales(manifest.locales, entries);
  const dataMigration = validateDataMigration(manifest.dataMigration);

  let totalBytes = 0;
  let fileCount = 0;
  for (const [path, content] of entries) {
    if (path === "signature.sig") continue;
    if (normalizeBapPath(path) !== path || !(content instanceof Uint8Array)) {
      fail("EACCES", "Package path or file payload is invalid: " + path);
    }
    if (path !== "manifest.json" && !path.startsWith("code/") && !path.startsWith("assets/") &&
        !path.startsWith("locales/")) {
      fail("EACCES", "Package entry outside code/, assets/ and declared locales/: " + path);
    }
    if (path.startsWith("locales/")) {
      if (!locales || !/^locales\/[a-z]{2}(?:-[A-Z]{2})?\.json$/.test(path) ||
          !locales.available.includes(path.slice("locales/".length, -".json".length))) {
        fail("EACCES", "Unlisted locale package entry: " + path);
      }
    }
    fileCount++;
    totalBytes += content.byteLength;
    if (fileCount > 1000 || totalBytes > 50 * 1024 * 1024) {
      fail("E2BIG", "Application package exceeds file-count or expanded-size limits");
    }
  }
  if (!entries.has("manifest.json")) fail("EINVAL", "manifest.json is missing");
  return Object.freeze({
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    requested: Object.freeze([...manifest.requested]),
    provides: structuredClone(provides),
    locales,
    dataMigration,
    entry,
    icon: typeof manifest.icon === "string" ? manifest.icon : null,
    desktop: manifest.desktop !== false,
    fileCount,
    totalUncompressedBytes: totalBytes
  });
}
