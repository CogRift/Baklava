#!/usr/bin/env node
import { createPrivateKey, sign as signBytes, webcrypto } from "node:crypto";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { resolve, relative, dirname, isAbsolute, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { createStoredZip, packageSignaturePayload, readBapArchive } from "../modules/bap-archive.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = resolve(projectRoot, "packages/system");
const keyPath = process.env.BAKLAVA_BAP_PRIVATE_KEY ||
  resolve(homedir(), ".config/baklava/keys/dev-publisher-private.pem");
const privateKey = createPrivateKey(await readFile(keyPath));
if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("System package publisher key must be Ed25519");

const roles = {
  "com.system.app-manager": { role: "service", service: "service.js", serviceExport: "startAppManagerService", bootOrder: 40 },
  "com.system.cache": { role: "service", service: "service.js", serviceExport: "startCacheService", bootOrder: 80 },
  "com.system.design": { role: "service", service: "service.js", serviceExport: "startDesignService", bootOrder: 20 },
  "com.system.animation": { role: "service", service: "service.js", serviceExport: "startAnimationService", bootOrder: 22 },
  "com.system.defaults": { role: "service", service: "service.js", serviceExport: "startDefaultAppsService", bootOrder: 55 },
  "com.system.desktop.grid": { role: "ui", ui: "entry.js", uiExport: "mountDesktopGrid", bootOrder: 500, desktopProvider: true, desktopDefault: true },
  "com.system.desktop.compact": { role: "ui", ui: "entry.js", uiExport: "mountDesktopCompact", bootOrder: 500, desktopProvider: true },
  "com.system.dynarouter.ui": { role: "ui", ui: "entry.js", uiExport: "mountGraphEditor", bootOrder: 500 },
  "com.system.installer": {
    role: "ui", ui: "entry.js", uiExport: "mountInstaller", bootOrder: 500, screen: true,
    activities: [
      { id: "store", exported: false, screen: true, launchMode: "singleTask" },
      { id: "details", exported: false, screen: true, launchMode: "standard",
        inputSchema: { type: "object", properties: { packageId: { type: "string", minLength: 1, maxLength: 64 } }, required: ["packageId"] } }
    ]
  },
  "com.system.localization": { role: "service", service: "service.js", serviceExport: "startLocalizationService", bootOrder: 10 },
  "com.system.network": { role: "service", service: "service.js", serviceExport: "startNetworkService", bootOrder: 90 },
  "com.system.permissions": {
    role: "permissions-manager", service: "service.js", serviceExport: "startPermissionsService",
    ui: "entry.js", uiExport: "mountPermissions", bootOrder: 50
  },
  "com.system.process-monitor": {
    role: "service-ui", service: "service.js", serviceExport: "startProcessMonitorService",
    ui: "entry.js", uiExport: "mountResourceMonitor",
    worker: "worker.js", workerExport: "runResourceMonitorWorker", uiMode: "worker-vdom", bootOrder: 100
  },
  "com.system.root-console": { role: "ui", ui: "entry.js", uiExport: "mountRootConsole", worker: "worker.js", workerExport: "runRootConsoleWorker", bootOrder: 500 },
  "com.system.root": {
    role: "ui", ui: "entry.js", uiExport: "mountRootResetDialog",
    bootOrder: 500, presentation: "dialog"
  },
  "com.system.settings": { role: "ui", ui: "entry.js", uiExport: "mountSettings", bootOrder: 500 },
  "com.system.ux": { role: "service", service: "service.js", serviceExport: "startUxService", bootOrder: 25 },
  "com.system.window-manager": { role: "service", service: "service.js", serviceExport: "startWindowManagerService", bootOrder: 30 },
  "com.system.windows": { role: "ui", ui: "entry.js", uiExport: "mountWindows", bootOrder: 500 },
  "com.system.volume": { role: "ui", ui: "entry.js", uiExport: "mountVolumePanel", bootOrder: 500, screen: true }
};

const descriptors = [];
await mkdir(outputRoot, { recursive: true });

async function writeIfChanged(path, bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    const previous = await readFile(path);
    if (previous.equals(Buffer.from(data))) return false;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const temp = path + "." + process.pid + ".tmp";
  await writeFile(temp, data, { mode: 0o644 });
  const { rename } = await import("node:fs/promises");
  await rename(temp, path);
  return true;
}

async function writeCatalogueIfChanged(path, value) {
  let previous = null;
  try { previous = JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
  const samePackages = previous &&
    JSON.stringify(previous.packages || []) === JSON.stringify(value.packages || []);
  const next = {
    ...value,
    generatedAt: samePackages && previous.generatedAt ? previous.generatedAt : value.generatedAt
  };
  return writeIfChanged(path, Buffer.from(JSON.stringify(next, null, 2) + "\n"));
}

function normalizeSpecifier(specifier) {
  return specifier.split(/[?#]/, 1)[0];
}

function resolveProjectImport(fromPath, specifier) {
  if (!specifier.startsWith(".")) return null;
  const target = resolve(dirname(fromPath), normalizeSpecifier(specifier));
  const rel = relative(projectRoot, target);
  if (!rel || rel.startsWith(".." + sep) || rel === ".." || isAbsolute(rel)) {
    throw new Error("System package import escapes prototype root: " + fromPath + " -> " + specifier);
  }
  return target;
}

const importPatterns = [
  /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s*)?["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g
];

async function collectDependencyGraph(roots) {
  const files = new Map();
  const visiting = new Set();
  async function visit(path) {
    if (files.has(path)) return;
    if (visiting.has(path)) return;
    visiting.add(path);
    const content = await readFile(path);
    files.set(path, new Uint8Array(content));
    const source = content.toString("utf8");
    const imports = new Set();
    for (const pattern of importPatterns) {
      pattern.lastIndex = 0;
      for (const match of source.matchAll(pattern)) imports.add(match[1]);
    }
    for (const specifier of imports) {
      const target = resolveProjectImport(path, specifier);
      if (!target) continue;
      const extension = extname(target);
      if (![".js", ".json", ".css"].includes(extension)) {
        throw new Error("Unsupported system package dependency " + target);
      }
      try {
        await stat(target);
      } catch {
        throw new Error("Missing system package dependency: " + target +
          " imported from " + relative(projectRoot, path));
      }
      await visit(target);
    }
    visiting.delete(path);
  }
  for (const root of roots) await visit(resolve(projectRoot, root));
  return files;
}

for (const manifest of SYSTEM_PACKAGE_MANIFESTS) {
  const id = manifest.id;
  const spec = roles[id];
  if (!spec) throw new Error("No package entry descriptor for " + id);
  const roots = [];
  if (spec.service) roots.push("priv-app/" + id + "/" + spec.service);
  if (spec.ui) roots.push("priv-app/" + id + "/" + spec.ui);
  if (spec.worker) roots.push("priv-app/" + id + "/" + spec.worker);
  const graph = await collectDependencyGraph(roots);

  const entries = new Map();
  for (const [absolute, content] of graph) {
    const packagePath = "code/" + relative(projectRoot, absolute).split(sep).join("/");
    entries.set(packagePath, content);
  }

  const exports = [];
  if (spec.service) exports.push("export { " + spec.serviceExport +
    " } from \"./priv-app/" + id + "/" + spec.service + "\";");
  if (spec.ui) exports.push("export { " + spec.uiExport +
    " } from \"./priv-app/" + id + "/" + spec.ui + "\";");
  if (spec.ui) exports.push("export { " + spec.uiExport + " as mount } from \"./priv-app/" + id + "/" + spec.ui + "\";");
  entries.set("code/main.js", new TextEncoder().encode(exports.join("\n") + "\n"));
  if (spec.worker) {
    entries.set("code/worker.js", new TextEncoder().encode(
      "export { " + spec.workerExport + " as run } from \"./priv-app/" + id + "/" + spec.worker + "\";\n"
    ));
  }

  const system = {
    role: spec.role,
    bootstrapCapabilities: [...manifest.bootstrapCapabilities],
    bootOrder: spec.bootOrder,
    ...(spec.serviceExport ? { serviceExport: spec.serviceExport } : {}),
    ...(spec.uiExport ? { uiExport: spec.uiExport } : {}),
    ...(spec.worker ? { workerEntry: "code/worker.js" } : {}),
    ...(spec.uiMode ? { uiMode: spec.uiMode } : {}),
    ...(spec.desktopProvider ? { desktopProvider: true, defaultAppRoles: ["desktop"] } : {}),
    ...(spec.desktopDefault ? { desktopDefault: true } : {})
  };
  const manifestJson = {
    id,
    name: manifest.name,
    version: manifest.version,
    entry: "code/main.js",
    requested: [...manifest.requested],
    provides: [],
    description: "Publisher-signed Baklava system application package",
    // Shortcut visibility is an explicit package flag, independent from both
    // the screen-bearing main Activity and the presence of an icon asset.
    desktop: manifest.desktop ?? Boolean(spec.ui),
    category: manifest.category || "other",
    system,
    ...(spec.ui ? {
      ...(spec.desktopProvider ? { defaultRoles: ["desktop"] } : {}),
      activities: [
        {
          id: "main", entry: "code/main.js", exported: true,
          screen: spec.screen !== false,
          ...(spec.desktopProvider ? { defaultRoles: ["desktop"] } : {}),
          ...(spec.presentation ? { presentation: spec.presentation } : {}),
          launchMode: "singleTask"
        },
        ...(spec.activities || []).map(activity => ({
          ...activity,
          entry: "code/main.js"
        }))
      ]
    } : {})
  };
  entries.set("manifest.json", new TextEncoder().encode(JSON.stringify(manifestJson, null, 2) + "\n"));

  const payload = await packageSignaturePayload(entries, webcrypto);
  const signature = signBytes(null, Buffer.from(payload), privateKey).toString("hex");
  entries.set("signature.sig", new TextEncoder().encode(JSON.stringify({
    algorithm: "Ed25519",
    publisher: "com.baklava.dev",
    key_id: "baklava-dev-local",
    signature
  }) + "\n"));

  const archive = createStoredZip(entries);
  const filename = id + ".bap";
  const output = resolve(outputRoot, filename);
  const written = await writeIfChanged(output, new Uint8Array(await archive.arrayBuffer()));
  descriptors.push({
    id,
    name: manifest.name,
    description: "Подписанный системный компонент Baklava",
    category: manifest.category || "other",
    version: manifest.version,
    filename,
    url: "./" + filename,
    systemPackage: true
  });
  console.log(written ? "Built" : "Unchanged", filename, entries.size, "entries", (await stat(output)).size, "bytes");
}

const catalogue = {
  schema: "baklava-bap-repository-v1",
  generatedAt: new Date().toISOString(),
  packages: descriptors.sort((a, b) => a.id.localeCompare(b.id))
};
const systemIndexChanged = await writeCatalogueIfChanged(resolve(outputRoot, "index.json"), catalogue);

// Publish signed application releases alongside system packages. Metadata comes
// from the signed package manifest, not from filenames or user-controlled UI labels.
const repositoryPackages = descriptors.map(item => ({
  ...item,
  url: "../system/" + item.filename
}));
for (const appDir of (await (await import("node:fs/promises")).readdir(resolve(projectRoot, "test-apps"), { withFileTypes: true }))
  .filter(item => item.isDirectory()).map(item => item.name).sort()) {
  const sourceManifestPath = resolve(projectRoot, "test-apps", appDir, "manifest.json");
  let app;
  try { app = JSON.parse(await readFile(sourceManifestPath, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") continue; throw error; }
  const filename = app.id + "-" + app.version + ".bap";
  const path = resolve(projectRoot, "packages/releases", filename);
  try {
    const archive = await readBapArchive(new Blob([await readFile(path)]));
    const signedManifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(archive.entries.get("manifest.json")));
    if (signedManifest.id !== app.id || signedManifest.version !== app.version) {
      throw new Error("Release archive does not match source manifest: " + filename);
    }
    repositoryPackages.push({
      id: signedManifest.id,
      name: signedManifest.name,
      description: signedManifest.description || "",
      category: signedManifest.category || "other",
      version: signedManifest.version,
      filename,
      url: "../releases/" + filename,
      systemPackage: false
    });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}
await mkdir(resolve(projectRoot, "packages/repository"), { recursive: true });
const repositoryIndexChanged = await writeCatalogueIfChanged(resolve(projectRoot, "packages/repository/index.json"), {
  schema: "baklava-bap-repository-v1",
  generatedAt: new Date().toISOString(),
  packages: repositoryPackages.sort((a, b) => a.id.localeCompare(b.id))
});
console.log("System packages:", descriptors.length, "(index", systemIndexChanged ? "updated" : "unchanged", "); repository packages:", repositoryPackages.length,
  "(index", repositoryIndexChanged ? "updated" : "unchanged", ")");
