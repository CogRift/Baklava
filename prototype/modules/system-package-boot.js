import { compareBapVersions, validateBapManifest } from "./bap-manifest-validator.js?v=0.1.6";
import { SYSTEM_PACKAGE_MANIFESTS } from "./system-package-manifests.js?v=0.1.1";
import { readBapArchive } from "./bap-archive.js";

const BOOTSTRAP_KEY = "system/packages/bootstrap-v9";
const REPOSITORY_PATH = "prototype/packages/repository/index.json";
const MAX_SYSTEM_PACKAGES = 64;
const ARCHIVE_CACHE_DB = "baklava-system-bap-cache-v2";
const ARCHIVE_CACHE_STORE = "entries";

// System package dependencies are derived from signed base-image policy, not
// from the untrusted repository locator. Only capabilities with a package
// provider create package-install edges; Kernel-owned APIs need no BAP edge.
const SYSTEM_CAPABILITY_PACKAGES = Object.freeze({
  "system.app-manager": "com.system.app-manager",
  "system.cache": "com.system.cache",
  "ui.design": "com.system.design",
  "system.ui-design": "com.system.design",
  "system.default-apps": "com.system.defaults",
  "system.localization": "com.system.localization",
  "system.network": "com.system.network",
  "system.permissions": "com.system.permissions",
  "system.processes": "com.system.process-monitor",
  "system.window-manager": "com.system.window-manager"
});
const SYSTEM_PACKAGE_DEPENDENCIES = new Map(SYSTEM_PACKAGE_MANIFESTS.map(entry => [
  entry.id,
  Object.freeze([...new Set((entry.requested || [])
    .map(capability => SYSTEM_CAPABILITY_PACKAGES[capability])
    .filter(packageId => packageId && packageId !== entry.id))])
]));

function validateCatalogue(catalogue, repositoryUrl) {
  if (catalogue?.schema !== "baklava-bap-repository-v1" ||
      !Array.isArray(catalogue.packages) ||
      catalogue.packages.length < 1 || catalogue.packages.length > 512) {
    throw new Error("Invalid Baklava BAP repository catalogue");
  }
  const seen = new Set();
  const packages = [];
  for (const item of catalogue.packages) {
    if (!item || typeof item.id !== "string" ||
        !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.id) ||
        typeof item.name !== "string" || !item.name.trim() || item.name.length > 120 ||
        typeof item.category !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(item.category) ||
        typeof item.version !== "string" ||
        typeof item.filename !== "string" || !item.filename.endsWith(".bap") ||
        typeof item.url !== "string" || typeof item.systemPackage !== "boolean" || seen.has(item.id)) {
      throw new Error("Invalid or duplicated BAP repository descriptor");
    }
    seen.add(item.id);
    const url = new URL(item.url, repositoryUrl);
    const packagesRootPath = new URL("../", repositoryUrl).pathname;
    const relativePackagePath = url.pathname.startsWith(packagesRootPath)
      ? url.pathname.slice(packagesRootPath.length)
      : "";
    if (url.origin !== repositoryUrl.origin ||
        !/^(?:system|releases)\/[a-z0-9._/-]+\.bap$/i.test(relativePackagePath) ||
        relativePackagePath.split("/").some(part => part === "." || part === "..")) {
      throw new Error("Repository package URL is outside trusted package directories");
    }
    if (item.systemPackage === true) {
      packages.push({
        id: item.id,
        name: item.name,
        category: item.category,
        version: item.version,
        filename: item.filename,
        url: url.href,
        systemPackage: true,
        dependsOn: SYSTEM_PACKAGE_DEPENDENCIES.get(item.id) || Object.freeze([])
      });
    }
  }
  if (packages.length < 1 || packages.length > MAX_SYSTEM_PACKAGES) {
    throw new Error("System package catalogue is empty or too large");
  }
  return packages;
}

async function hasCompleteBootstrap(marker, installedPackages, isSuppressed) {
  if (marker?.schema !== "baklava-system-package-bootstrap-v9" ||
      !Array.isArray(marker.packages) ||
      marker.packages.length > MAX_SYSTEM_PACKAGES) return false;
  const byIdentity = new Map(installedPackages
    .filter(record => record.systemPackage === true && record.distribution === "system" && record.ownerUid === "system")
    .map(record => [record.distribution + "|" + record.ownerUid + "|" + record.id, record]));
  const markerById = new Map(marker.packages.map(item => [item.id, item]));
  // The committed marker must cover the current trusted package catalogue, not
  // merely validate the subset that happened to be present when it was written.
  // This makes adding a new signed base-image service an incremental migration:
  // unchanged installed BAPs remain untouched and only missing/newer packages download.
  for (const expected of SYSTEM_PACKAGE_MANIFESTS) {
    if (await isSuppressed(expected.id)) continue;
    const committed = markerById.get(expected.id);
    if (!committed || compareBapVersions(committed.version, expected.version) < 0) return false;
  }
  for (const item of marker.packages) {
    if (await isSuppressed(item.id)) continue;
    const record = byIdentity.get("system|system|" + item.id);
    if (!record || compareBapVersions(record.version, item.version) < 0 ||
        record.distribution !== "system") return false;
  }
  return true;
}

/**
 * This cache stores only untrusted bytes and repository descriptors. It is not
 * an identity or grant store: every cached BAP is re-parsed and its pinned
 * Ed25519 signature is re-verified by Kernel before installation.
 */
export function createSystemPackageArchiveCache({
  indexedDB = globalThis.indexedDB,
  dbName = ARCHIVE_CACHE_DB
} = {}) {
  if (!indexedDB || typeof indexedDB.open !== "function") return null;
  let databasePromise;
  const open = () => {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ARCHIVE_CACHE_STORE)) {
          db.createObjectStore(ARCHIVE_CACHE_STORE, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("System package cache database open failed"));
      request.onblocked = () => reject(new Error("System package cache database upgrade is blocked"));
    }).catch(error => {
      databasePromise = null;
      throw error;
    });
    return databasePromise;
  };

  return Object.freeze({
    async get(key) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(ARCHIVE_CACHE_STORE, "readonly");
        const request = transaction.objectStore(ARCHIVE_CACHE_STORE).get(key);
        request.onsuccess = () => resolve(request.result?.value ?? null);
        request.onerror = () => reject(request.error || new Error("System package cache read failed"));
        transaction.onabort = () => reject(transaction.error || new Error("System package cache read aborted"));
      });
    },
    async put(key, value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(ARCHIVE_CACHE_STORE, "readwrite");
        transaction.objectStore(ARCHIVE_CACHE_STORE).put({ key, value });
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => reject(transaction.error || new Error("System package cache write failed"));
        transaction.onabort = () => reject(transaction.error || new Error("System package cache write aborted"));
      });
    },
    async clear() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(ARCHIVE_CACHE_STORE, "readwrite");
        transaction.objectStore(ARCHIVE_CACHE_STORE).clear();
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => reject(transaction.error || new Error("System package cache reset failed"));
        transaction.onabort = () => reject(transaction.error || new Error("System package cache reset aborted"));
      });
    }
  });
}

/**
 * Bootstrap system BAPs exactly once. Durable Kernel storage is authoritative
 * when available. On insecure HTTP origins, where Kernel deliberately uses a
 * volatile state adapter, a separate IndexedDB byte cache prevents repeated
 * network downloads; its content remains untrusted until Kernel verifies each
 * publisher signature during install.
 */
export async function provisionSystemPackages({
  durableStore,
  installer,
  appRegistry,
  systemServices,
  fetcher = globalThis.fetch,
  baseUrl = globalThis.location?.href || "http://localhost/",
  archiveCache = createSystemPackageArchiveCache(),
  onProgress = null
} = {}) {
  if (!durableStore || !installer?.listPackages ||
      typeof installer.installSystemPackage !== "function" ||
      typeof installer.update !== "function" ||
      !appRegistry?.list || !systemServices?.isPreinstallSuppressed ||
      typeof fetcher !== "function") {
    throw new TypeError("System package bootstrap dependencies are required");
  }

  const report = progress => { try { onProgress?.(Object.freeze(progress)); } catch { /* Progress UI cannot block boot. */ } };
  report({ phase: "kernel", percent: 7, title: "Ядро готово", detail: "Проверка состава системного образа" });
  const installed = installer.listPackages();
  const marker = await durableStore.get(BOOTSTRAP_KEY);
  const bootstrapComplete = await hasCompleteBootstrap(
    marker, installed, systemServices.isPreinstallSuppressed
  );

  // Once the signed base image has been committed, boot is strictly offline:
  // no repository index refresh and no BAP archive requests. Updates are an
  // explicit Installer operation, never an implicit side effect of rebooting.
  if (bootstrapComplete) {
    report({ phase: "packages", percent: 84, title: "Системные пакеты готовы", detail: "Используются ранее установленные пакеты · автономный запуск" });
    return Object.freeze({
      skippedDownload: true,
      offline: true,
      cachedArchives: false,
      packages: installed.filter(record => record.systemPackage === true && record.distribution === "system" && record.ownerUid === "system")
    });
  }

  // This path is reached only while the base image is incomplete (first bootstrap
  // or explicit recovery after a storage reset). A completed image returned above
  // and never refreshes the repository as a side effect of rebooting.

  const repositoryUrl = new URL(REPOSITORY_PATH, baseUrl);
  report({ phase: "packages", percent: 10, title: "Проверка репозитория", detail: "Чтение каталога подписанных системных пакетов" });
  let catalogue = null;
  let packages = null;
  let cacheComplete = false;

  // During incomplete bootstrap/recovery, fetch the small signed-package locator
  // catalogue. Package archives remain demand-fetched by the version-aware
  // provisioner below; ordinary completed-image boots never reach this block.
  try {
    const response = await fetcher(repositoryUrl.href, { cache: "no-store" });
    if (!response?.ok) throw new Error("Repository returned HTTP " + (response?.status || "error"));
    catalogue = await response.json();
    packages = validateCatalogue(catalogue, repositoryUrl);
    try { await archiveCache?.put("catalogue", catalogue); } catch {}
  } catch (networkError) {
    try {
      catalogue = await archiveCache?.get("catalogue");
      if (catalogue) packages = validateCatalogue(catalogue, repositoryUrl);
    } catch {
      catalogue = null;
      packages = null;
    }
    if (!packages) {
      if (bootstrapComplete) {
        report({ phase: "packages", percent: 82, title: "Продолжение автономного запуска", detail: "Репозиторий недоступен; используются ранее проверенные системные пакеты" });
        return Object.freeze({
          skippedDownload: true,
          offline: true,
          cachedArchives: false,
          packages: installed.filter(record => record.systemPackage === true && record.distribution === "system" && record.ownerUid === "system")
        });
      }
      throw networkError;
    }
  }

  if (archiveCache) {
    const cached = await Promise.all(packages.map(async item => {
      try { return await archiveCache.get("package:" + item.id); }
      catch { return null; }
    }));
    cacheComplete = cached.every((record, index) =>
      record && record.version === packages[index].version &&
      (record.bytes instanceof Uint8Array || record.bytes instanceof ArrayBuffer)
    );
  }

  const byUrl = new Map(packages.map(item => [item.url, item]));
  const archiveFetcher = async (input, options) => {
    const url = new URL(input, repositoryUrl).href;
    const descriptor = byUrl.get(url);
    if (!descriptor) throw new Error("System package fetch is outside the verified repository catalogue");
    const inspectDescriptor = async blob => {
      // Inspect the bytes directly. Going through the public File picker API here
      // made early boot dependent on browser File wrappers and hid parse failures.
      try {
        const { entries } = await readBapArchive(blob);
        const manifestBytes = entries.get("manifest.json");
        if (!manifestBytes) return { valid: false, reason: "manifest.json is missing" };
        const manifest = validateBapManifest(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)), entries);
        const signature = entries.get("signature.sig");
        const signaturePresent = Boolean(signature && new TextDecoder("utf-8", { fatal: true }).decode(signature).trim());
        return {
          valid: manifest.id === descriptor.id && manifest.name === descriptor.name &&
            manifest.category === descriptor.category && manifest.version === descriptor.version &&
            Boolean(manifest.system) === descriptor.systemPackage && signaturePresent,
          id: manifest.id,
          version: manifest.version,
          signaturePresent
        };
      } catch (error) {
        return { valid: false, reason: String(error?.message || error) };
      }
    };

    if (archiveCache) {
      try {
        const cached = await archiveCache.get("package:" + descriptor.id);
        if (cached && cached.version === descriptor.version &&
            (cached.bytes instanceof Uint8Array || cached.bytes instanceof ArrayBuffer)) {
          const bytes = cached.bytes instanceof Uint8Array ? cached.bytes : new Uint8Array(cached.bytes);
          const blob = new Blob([bytes], { type: "application/vnd.baklava.app+zip" });
          const inspection = await inspectDescriptor(blob);
          if (inspection.valid) return { ok: true, status: 200, blob: async () => blob };
          // Stale or mislabeled cache entry: discard it logically and fetch fresh bytes.
        }
      } catch {}
    }

    const response = await fetcher(url, { ...options, cache: "no-store" });
    if (!response?.ok || !archiveCache) return response;
    const blob = await response.blob();
    const inspection = await inspectDescriptor(blob);
    if (!inspection.valid) {
      const actual = inspection.id
        ? String(inspection.id) + "@" + String(inspection.version) + ", signature=" + String(inspection.signaturePresent)
        : String(inspection.reason || "unreadable archive");
      throw new Error("Downloaded system package mismatch: expected " + descriptor.id + "@" + descriptor.version + "; received " + actual);
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try {
      await archiveCache.put("package:" + descriptor.id, {
        version: descriptor.version,
        filename: descriptor.filename,
        bytes
      });
    } catch {
      // Cache write failure must not block a verified network installation.
    }
    return {
      ok: true,
      status: response.status || 200,
      blob: async () => new Blob([bytes], { type: blob.type || "application/octet-stream" })
    };
  };

  const { provisionPreinstalledApps } = await import("./preinstalled-apps.js?v=0.1.2");
  const stageOffset = { checking: 0.02, downloading: 0.18, verifying: 0.48, installing: 0.72, complete: 1, failed: 0.96 };
  const packageProgress = new Map();
  const results = await provisionPreinstalledApps({
    packages,
    appRegistry,
    installer,
    isSuppressed: systemServices.isPreinstallSuppressed,
    fetcher: archiveFetcher,
    onProgress: event => {
      const previous = packageProgress.get(event.id) || 0;
      const next = Math.max(previous, stageOffset[event.stage] ?? previous);
      packageProgress.set(event.id, next);
      const completedWeight = [...packageProgress.values()].reduce((sum, weight) => sum + weight, 0);
      const ratio = completedWeight / Math.max(1, packages.length);
      report({
        phase: "packages",
        percent: Math.min(78, 13 + ratio * 64),
        packageId: event.id || null,
        packageVersion: event.version || null,
        packageStage: event.stage,
        packageOutcome: event.outcome || null,
        packageError: event.error?.message || null
      });
    }
  });
  const failed = results.filter(result => result.failed === true);
  if (failed.length) {
    throw new Error("System package provisioning failed: " +
      failed.map(item => item.id + " (" + item.error?.message + ")").join("; "));
  }

  report({ phase: "packages", percent: 80, title: "Проверка системного образа", detail: "Сверка установленных пакетов с каталогом" });
  const finalPackages = installer.listPackages();
  const byIdentity = new Map(finalPackages
    .filter(record => record.distribution === "system" && record.ownerUid === "system")
    .map(record => [record.distribution + "|" + record.ownerUid + "|" + record.id, record]));
  for (const descriptor of packages) {
    if (await systemServices.isPreinstallSuppressed(descriptor.id)) continue;
    const record = byIdentity.get("system|system|" + descriptor.id);
    if (!record?.systemPackage || !record.baseImage || record.distribution !== "system" ||
        record.ownerUid !== "system" ||
        compareBapVersions(record.version, descriptor.version) < 0) {
      throw new Error("System package was not committed to Kernel storage: " + descriptor.id);
    }
  }

  report({ phase: "packages", percent: 82, title: "Сохранение системного образа", detail: "Фиксация завершённого развёртывания" });
  await durableStore.commit([{
    type: "put",
    key: BOOTSTRAP_KEY,
    value: {
      schema: "baklava-system-package-bootstrap-v9",
      packages: packages.map(({ id, version }) => ({ id, version })),
      completedAt: Date.now()
    }
  }]);

  report({ phase: "packages", percent: 84, title: "Системные пакеты готовы", detail: "Проверенные компоненты установлены и сохранены" });
  const changedPackages = results.filter(result =>
    result.failed !== true && result.suppressed !== true && result.unchanged !== true
  );
  return Object.freeze({
    skippedDownload: bootstrapComplete && changedPackages.length === 0,
    offline: false,
    cachedArchives: cacheComplete,
    packages: finalPackages.filter(record => record.systemPackage === true && record.distribution === "system" && record.ownerUid === "system")
  });
}
