import { KernelError } from "./contracts.js";
import { findAppPermission, REQUESTABLE_PERMISSION_IDS } from "./permissions-catalog.js?v=0.1.3";
import { normalizeBapPath } from "./bap-archive.js";

const APP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const LOCALE = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const PROVIDER_ID = /^[a-z][a-z0-9._-]{0,63}$/i;
const ALLOWED_FIELDS = new Set([
  "id", "name", "version", "requested", "provides", "entry",
  "description", "icon", "locales", "execution_model", "dataMigration", "desktop", "system", "activities", "defaultRoles", "category"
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

function validateSystemPackage(value, requested) {
  if (value === undefined) return null;
  const allowed = new Set([
    "role", "bootstrapCapabilities", "bootOrder", "serviceExport", "uiExport", "workerEntry", "uiMode", "desktopProvider", "desktopDefault", "defaultAppRoles"
  ]);
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.has(key)) ||
      !["service", "ui", "service-ui", "permissions-manager"].includes(value.role) ||
      !Array.isArray(value.bootstrapCapabilities) ||
      value.bootstrapCapabilities.length > 32 ||
      new Set(value.bootstrapCapabilities).size !== value.bootstrapCapabilities.length ||
      value.bootstrapCapabilities.some(capability =>
        typeof capability !== "string" || !REQUESTABLE_PERMISSION_IDS.includes(capability) ||
        !requested.includes(capability) || capability === "input.events" || findAppPermission(capability)?.dangerous === true ||
        findAppPermission(capability)?.requiresExplicitConsent === true) ||
      !Number.isSafeInteger(value.bootOrder) || value.bootOrder < 0 || value.bootOrder > 1000) {
    fail("EINVAL", "Signed system package metadata is malformed");
  }
  const exportName = /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/;
  for (const key of ["serviceExport", "uiExport"]) {
    if (value[key] !== undefined && (typeof value[key] !== "string" || !exportName.test(value[key]))) {
      fail("EINVAL", "System package export name is invalid: " + key);
    }
  }
  if (["service", "service-ui", "permissions-manager"].includes(value.role) &&
      typeof value.serviceExport !== "string") {
    fail("EINVAL", "System service package must declare serviceExport");
  }
  if (["ui", "service-ui", "permissions-manager"].includes(value.role) &&
      typeof value.uiExport !== "string") {
    fail("EINVAL", "System UI package must declare uiExport");
  }
  if (!["service", "service-ui", "permissions-manager"].includes(value.role) &&
      value.serviceExport !== undefined) {
    fail("EINVAL", "Only a system service role may declare serviceExport");
  }
  if (!["ui", "service-ui", "permissions-manager"].includes(value.role) &&
      value.uiExport !== undefined) {
    fail("EINVAL", "Only a system UI role may declare uiExport");
  }
  if (value.desktopProvider !== undefined && typeof value.desktopProvider !== "boolean") {
    fail("EINVAL", "system.desktopProvider must be a boolean");
  }
  if (value.desktopProvider === true &&
      (!["ui", "service-ui"].includes(value.role) || typeof value.uiExport !== "string" ||
       !Array.isArray(value.defaultAppRoles) || !value.defaultAppRoles.includes("desktop"))) {
    fail("EINVAL", "A desktop provider must be a system UI package with uiExport and defaultAppRoles containing desktop");
  }
  if (value.desktopDefault !== undefined && typeof value.desktopDefault !== "boolean") {
    fail("EINVAL", "system.desktopDefault must be a boolean");
  }
  if (value.desktopDefault === true && value.desktopProvider !== true) {
    fail("EINVAL", "Only a desktop provider may be the default desktop");
  }
  if (value.defaultAppRoles !== undefined &&
      (!Array.isArray(value.defaultAppRoles) || value.defaultAppRoles.length > 12 ||
       new Set(value.defaultAppRoles).size !== value.defaultAppRoles.length ||
       value.defaultAppRoles.some(role => typeof role !== "string" ||
         !/^[a-z][a-z0-9._-]{0,31}$/.test(role)))) {
    fail("EINVAL", "system.defaultAppRoles must be a unique list of valid role IDs");
  }
  if (value.uiMode !== undefined && value.uiMode !== "worker-vdom") {
    fail("EINVAL", "System package uiMode is unsupported");
  }
  if (value.workerEntry !== undefined) {
    let normalizedWorkerEntry;
    try { normalizedWorkerEntry = normalizeBapPath(value.workerEntry); }
    catch { fail("EINVAL", "System package workerEntry path is invalid"); }
    if (normalizedWorkerEntry !== value.workerEntry ||
        !value.workerEntry.startsWith("code/") || !value.workerEntry.endsWith(".js") ||
        !["ui", "service-ui"].includes(value.role)) {
      fail("EINVAL", "Only a system UI package may declare a code-owned JavaScript workerEntry");
    }
    if (value.uiMode === "worker-vdom" && typeof value.uiExport !== "string") {
      fail("EINVAL", "worker-vdom requires a Host UI adapter export");
    }
  }
  if (value.uiMode === "worker-vdom" &&
      (!value.workerEntry || !value.uiExport || !["ui", "service-ui"].includes(value.role))) {
    fail("EINVAL", "worker-vdom UI mode requires a system UI export and workerEntry");
  }
  return Object.freeze({
    role: value.role,
    bootstrapCapabilities: Object.freeze([...value.bootstrapCapabilities]),
    bootOrder: value.bootOrder,
    ...(value.serviceExport ? { serviceExport: value.serviceExport } : {}),
    ...(value.uiExport ? { uiExport: value.uiExport } : {}),
    ...(value.workerEntry ? { workerEntry: value.workerEntry } : {}),
    ...(value.uiMode ? { uiMode: value.uiMode } : {}),
    ...(value.desktopProvider === true ? { desktopProvider: true } : {}),
    ...(value.desktopDefault === true ? { desktopDefault: true } : {}),
    ...(value.defaultAppRoles?.length ? { defaultAppRoles: Object.freeze([...value.defaultAppRoles]) } : {})
  });
}

const ACTIVITY_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;
const ACTION_ID = /^[a-z][a-z0-9._-]{0,127}$/i;

function validateActivityInputSchema(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !["type", "properties", "required", "additionalProperties"].includes(key)) ||
      value.type !== "object" || !value.properties || typeof value.properties !== "object" ||
      Array.isArray(value.properties) || Object.keys(value.properties).length > 32 ||
      (value.additionalProperties !== undefined && value.additionalProperties !== false) ||
      (value.required !== undefined && (!Array.isArray(value.required) || value.required.length > 32))) {
    fail("EINVAL", "Activity inputSchema must be a bounded object schema with additionalProperties=false");
  }
  const properties = {};
  for (const [name, descriptor] of Object.entries(value.properties)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) ||
        !descriptor || typeof descriptor !== "object" || Array.isArray(descriptor) ||
        Object.keys(descriptor).some(key => !["type", "minLength", "maxLength", "minimum", "maximum", "pattern"].includes(key)) ||
        !["string", "number", "integer", "boolean"].includes(descriptor.type)) {
      fail("EINVAL", "Activity inputSchema contains an unsupported property: " + name);
    }
    const normalized = { type: descriptor.type };
    if (descriptor.type === "string") {
      const minLength = descriptor.minLength ?? 0;
      const maxLength = descriptor.maxLength ?? 4096;
      if (!Number.isSafeInteger(minLength) || !Number.isSafeInteger(maxLength) ||
          minLength < 0 || maxLength < minLength || maxLength > 4096 ||
          descriptor.minimum !== undefined || descriptor.maximum !== undefined) {
        fail("EINVAL", "Activity string property bounds are invalid: " + name);
      }
      normalized.minLength = minLength;
      normalized.maxLength = maxLength;
      if (descriptor.pattern !== undefined) {
        const pattern = descriptor.pattern;
        if (typeof pattern !== "string" || pattern.length > 256 || !pattern.startsWith("^") ||
            !pattern.endsWith("$") || /\\[1-9]|\(\?|\(.*[+*{].*\)[+*{]/.test(pattern)) {
          fail("EINVAL", "Activity string property pattern is invalid or too complex: " + name);
        }
        try { new RegExp(pattern); }
        catch { fail("EINVAL", "Activity string property pattern is malformed: " + name); }
        normalized.pattern = pattern;
      }
      if (descriptor.pattern !== undefined) {
        // Keep manifest patterns deliberately small and non-backtracking:
        // literals plus bounded character classes, with mandatory anchors.
        if (typeof descriptor.pattern !== "string" || descriptor.pattern.length > 128 ||
            !/^\^[a-zA-Z0-9_-]*(?:\[[a-zA-Z0-9_-]+\](?:\{\d{1,4}\})?)*\$$/.test(descriptor.pattern)) {
          fail("EINVAL", "Activity string pattern is not in the bounded safe subset: " + name);
        }
        try { new RegExp(descriptor.pattern); }
        catch { fail("EINVAL", "Activity string pattern is malformed: " + name); }
        normalized.pattern = descriptor.pattern;
      }
    } else if (["number", "integer"].includes(descriptor.type)) {
      const minimum = descriptor.minimum ?? -Number.MAX_SAFE_INTEGER;
      const maximum = descriptor.maximum ?? Number.MAX_SAFE_INTEGER;
      if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum > maximum ||
          descriptor.minLength !== undefined || descriptor.maxLength !== undefined) {
        fail("EINVAL", "Activity numeric property bounds are invalid: " + name);
      }
      normalized.minimum = minimum;
      normalized.maximum = maximum;
    } else if (descriptor.minLength !== undefined || descriptor.maxLength !== undefined ||
               descriptor.minimum !== undefined || descriptor.maximum !== undefined) {
      fail("EINVAL", "Activity boolean properties do not accept bounds: " + name);
    }
    properties[name] = Object.freeze(normalized);
  }
  const required = [...new Set(value.required || [])];
  if (required.length !== (value.required || []).length ||
      required.some(name => typeof name !== "string" || !Object.hasOwn(properties, name))) {
    fail("EINVAL", "Activity inputSchema.required must reference unique declared properties");
  }
  return Object.freeze({ type: "object", properties: Object.freeze(properties),
    required: Object.freeze(required), additionalProperties: false });
}

function validateActivities(value, mainEntry, entries, applicationDefaultRoles = [], { implicitMain = true } = {}) {
  if (value !== undefined && (!Array.isArray(value) || value.length > 64)) {
    fail("EINVAL", "manifest.activities must be an array of at most 64 activities");
  }
  const declared = value || [];
  const seen = new Set();
  const activities = [];
  for (const item of declared) {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).some(key => ![
          "id", "entry", "exported", "embeddable", "embeddableTo", "screen", "background", "defaultRoles",
          "actions", "mimeTypes", "launchMode", "inputSchema", "presentation"
        ].includes(key))) {
      fail("EINVAL", "Activity descriptor is malformed or contains unknown fields");
    }
    const id = item.id;
    const entry = item.entry;
    if (typeof id !== "string" || !ACTIVITY_ID.test(id) || seen.has(id)) {
      fail("EINVAL", "Activity IDs must be unique normalized identifiers");
    }
    let normalizedEntry;
    try { normalizedEntry = normalizeBapPath(entry); }
    catch { fail("EINVAL", "Activity entry path is invalid: " + id); }
    if (normalizedEntry !== entry || !entry.startsWith("code/") || !entry.endsWith(".js") ||
        !(entries.get(entry) instanceof Uint8Array)) {
      fail("EINVAL", "Activity entry must reference an existing package code module: " + id);
    }
    for (const flag of ["exported", "embeddable", "screen", "background"]) {
      if (item[flag] !== undefined && typeof item[flag] !== "boolean") {
        fail("EINVAL", "Activity " + flag + " must be boolean: " + id);
      }
    }
    const embeddable = item.embeddable === true;
    const embeddableTo = item.embeddableTo ?? [];
    if (!Array.isArray(embeddableTo) || embeddableTo.length > 32 ||
        new Set(embeddableTo).size !== embeddableTo.length ||
        embeddableTo.some(appId => appId !== "*" && (typeof appId !== "string" || !APP_ID.test(appId))) ||
        (!embeddable && embeddableTo.length)) {
      fail("EINVAL", "Activity embeddableTo must be a unique app allowlist and requires embeddable=true");
    }
    const activityDefaultRoles = item.defaultRoles ?? [];
    if (!Array.isArray(activityDefaultRoles) || activityDefaultRoles.length > 12 ||
        new Set(activityDefaultRoles).size !== activityDefaultRoles.length ||
        activityDefaultRoles.some(role => typeof role !== "string" ||
          !/^[a-z][a-z0-9._-]{0,31}$/.test(role) || !applicationDefaultRoles.includes(role))) {
      fail("EINVAL", "Activity defaultRoles must be a unique subset of application defaultRoles: " + id);
    }
    if (item.background === true && (item.screen !== true || item.exported === true)) {
      fail("EINVAL", "A background activity must be a non-exported screen activity: " + id);
    }
    if (activityDefaultRoles.length && item.screen !== true) {
      fail("EINVAL", "An activity that provides a default application role must be marked screen=true: " + id);
    }
    const actions = item.actions ?? [];
    const mimeTypes = item.mimeTypes ?? [];
    if (!Array.isArray(actions) || actions.length > 32 ||
        new Set(actions).size !== actions.length ||
        actions.some(action => typeof action !== "string" || !ACTION_ID.test(action)) ||
        !Array.isArray(mimeTypes) || mimeTypes.length > 32 ||
        new Set(mimeTypes).size !== mimeTypes.length ||
        mimeTypes.some(type => typeof type !== "string" || !MIME_TYPE.test(type))) {
      fail("EINVAL", "Activity actions or MIME types are invalid: " + id);
    }
    const launchMode = item.launchMode ?? "standard";
    if (!["standard", "singleTask"].includes(launchMode)) {
      fail("EINVAL", "Activity launchMode must be standard or singleTask: " + id);
    }
    const presentation = item.presentation ?? "window";
    if (!["window", "dialog", "fullscreen-dialog"].includes(presentation)) {
      fail("EINVAL", "Activity presentation must be window, dialog or fullscreen-dialog: " + id);
    }
    const activity = Object.freeze({
      id, entry, exported: item.exported ?? id === "main",
      embeddable, embeddableTo: Object.freeze([...embeddableTo]),
      screen: item.screen === true,
      ...(item.background === true ? { background: true } : {}),
      defaultRoles: Object.freeze([...activityDefaultRoles]),
      actions: Object.freeze([...actions]), mimeTypes: Object.freeze([...mimeTypes]),
      launchMode, presentation, inputSchema: validateActivityInputSchema(item.inputSchema)
    });
    if (id === "main" && entry !== mainEntry) {
      fail("EINVAL", "The main activity entry must match manifest.entry");
    }
    seen.add(id);
    activities.push(activity);
  }
  if (!seen.has("main") && implicitMain) {
    activities.unshift(Object.freeze({
      id: "main", entry: mainEntry, exported: true, embeddable: false,
      embeddableTo: Object.freeze([]), screen: false, defaultRoles: Object.freeze([]), actions: Object.freeze([]),
      mimeTypes: Object.freeze([]), launchMode: "singleTask", inputSchema: null
    }));
  }
  return Object.freeze(activities);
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

function validateLocales(declaration, entries, { verifyContents = true } = {}) {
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
    if (verifyContents) {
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
export function validateBapManifest(manifest, entries, { expectedId = null, verifyLocaleContents = true } = {}) {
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
  if (!Array.isArray(manifest.requested) || manifest.requested.length > REQUESTABLE_PERMISSION_IDS.length) {
    fail("EACCES", "manifest.requested must be a bounded list of application capabilities");
  }
  const duplicateCapability = manifest.requested.find((capability, index) =>
    manifest.requested.indexOf(capability) !== index);
  if (duplicateCapability !== undefined) {
    fail("EACCES", "Manifest declares duplicate capability: " + String(duplicateCapability));
  }
  const unsupportedCapability = manifest.requested.find(capability =>
    typeof capability !== "string" || !REQUESTABLE_PERMISSION_IDS.includes(capability));
  if (unsupportedCapability !== undefined) {
    const capability = String(unsupportedCapability);
    const permission = findAppPermission(capability);
    if (permission?.systemOnly === true) {
      fail("EACCES", "Capability " + capability +
        " is system-only and cannot be requested by a User or Privileged app");
    }
    fail("EACCES", "Manifest requests an unknown or unsupported capability: " + capability);
  }
  if (manifest.desktop !== undefined && typeof manifest.desktop !== "boolean") {
    fail("EINVAL", "manifest.desktop must be a boolean when provided");
  }
  if (manifest.description !== undefined &&
      (typeof manifest.description !== "string" || manifest.description.length > 2048)) {
    fail("EINVAL", "Manifest description must be a string no longer than 2048 characters");
  }
  const category = manifest.category === undefined ? "other" : manifest.category;
  if (typeof category !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(category)) {
    fail("EINVAL", "Manifest category must be a lowercase category key");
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
  const locales = validateLocales(manifest.locales, entries, { verifyContents: verifyLocaleContents });
  const defaultRoles = manifest.defaultRoles ?? [];
  if (!Array.isArray(defaultRoles) || defaultRoles.length > 12 ||
      new Set(defaultRoles).size !== defaultRoles.length ||
      defaultRoles.some(role => typeof role !== "string" || !/^[a-z][a-z0-9._-]{0,31}$/.test(role))) {
    fail("EINVAL", "manifest.defaultRoles must be a unique list of valid role IDs");
  }
  const system = validateSystemPackage(manifest.system, manifest.requested);
  const activities = validateActivities(manifest.activities, entry, entries, defaultRoles, {
    implicitMain: false
  });
  const dataMigration = validateDataMigration(manifest.dataMigration);
  for (const role of defaultRoles) {
    const providers = activities.filter(activity => activity.defaultRoles.includes(role));
    if (!providers.length) {
      fail("EINVAL", "An application that declares default role " + role + " must assign it to a screen activity");
    }
    if (providers.length > 1) {
      fail("EINVAL", "A default application role must identify exactly one screen activity: " + role);
    }
  }
  if (system?.desktopProvider === true &&
      (!defaultRoles.includes("desktop") || !activities.some(activity => activity.defaultRoles.includes("desktop")))) {
    fail("EINVAL", "A signed system desktop provider must declare the desktop role on one screen activity");
  }
  if (system?.workerEntry && !(entries.get(system.workerEntry) instanceof Uint8Array)) {
    fail("EINVAL", "Signed system workerEntry must reference an existing package code file");
  }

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
    category,
    requested: Object.freeze([...manifest.requested]),
    provides: structuredClone(provides),
    locales,
    activities,
    dataMigration,
    system,
    entry,
    icon: typeof manifest.icon === "string" ? manifest.icon : null,
    desktop: manifest.desktop !== false,
    defaultRoles: Object.freeze([...defaultRoles]),
    fileCount,
    totalUncompressedBytes: totalBytes
  });
}