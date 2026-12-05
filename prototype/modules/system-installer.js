import { KernelError } from "./contracts.js";
import { readBapArchive, createStoredZip } from "./bap-archive.js";
import { validateBapManifest } from "./bap-manifest-validator.js?v=0.1.4";
import { normalizeInstallProfileOptions } from "./package-identity.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

export class SystemInstaller {
  #services;
  #appManager;

  constructor(systemServices, appManager) {
    this.#services = systemServices;
    this.#appManager = appManager;
  }

  // Read manifest and signature metadata in memory only; never writes archive content to the mock FS.
  async preview(file) {
    if (!file || typeof file.arrayBuffer !== "function") throw new TypeError("Expected a File or Blob");
    if (file.name && !file.name.toLowerCase().endsWith(".bap")) {
      throw new KernelError("EINVAL", "Application package must use the .bap extension");
    }
    const { entries, fileCount, totalUncompressedBytes } = await readBapArchive(file);
    const manifestBytes = entries.get("manifest.json");
    if (!manifestBytes) throw new KernelError("EINVAL", "manifest.json is missing");
    let manifest;
    try { manifest = validateBapManifest(JSON.parse(decoder.decode(manifestBytes)), entries); }
    catch (error) {
      if (error instanceof KernelError) throw error;
      throw new KernelError("EINVAL", "Cannot preview manifest.json");
    }
    return Object.freeze({
      ...manifest,
      fileCount,
      totalUncompressedBytes,
      signaturePresent: entries.has("signature.sig"),
      signature: entries.has("signature.sig") ? decoder.decode(entries.get("signature.sig")).trim() : null,
      trust: "unverified-preview"
    });
  }

  // Install only after a separate, explicit user confirmation.
  async install(file, userConfirmed, options = {}) {
    if (userConfirmed !== true) throw new KernelError("EACCES", "Explicit user confirmation is required");
    const { mode, target, privilegeLevel, distribution } = normalizeInstallProfileOptions(options);
    if ((["elevated", "root", "system"].includes(mode) || privilegeLevel !== "normal") &&
        options.privilegeConfirmed !== true) {
      throw new KernelError("EACCES", "Privileged installation requires acknowledging the privilege warning");
    }
    if (!file?.name?.toLowerCase().endsWith(".bap")) {
      throw new KernelError("EINVAL", "Application package must use the .bap extension");
    }
    const preview = await this.preview(file);
    if (!preview.signaturePresent || !preview.signature) {
      throw new KernelError("E_INTEGRITY", "signature.sig is missing");
    }
    return this.#appManager.install(file, preview.signature, {
      mode,
      target,
      distribution,
      privilegeLevel,
      privilegeConfirmed: options.privilegeConfirmed === true,
      ...(distribution === "system" ? { ownerUid: "system" } :
        typeof options.ownerUid === "string" ? { ownerUid: options.ownerUid } : {})
    });
  }

  // First-boot system image installation is a separate supervisor-only
  // operation. A package cannot choose this path from the ordinary Installer UI.
  async installSystemPackage(file) {
    const preview = await this.preview(file);
    if (!preview.system || !preview.signaturePresent || !preview.signature) {
      throw new KernelError("EACCES", "A signed system package manifest is required");
    }
    return this.#services.installSystemPackage(file, preview.signature);
  }

  // Update a signed package only after explicit confirmation and full shared manifest/signature validation.
  async update(file, userConfirmed, uid = "local", distribution = null) {
    if (userConfirmed !== true) throw new KernelError("EACCES", "Explicit user confirmation is required");
    if (!file?.name?.toLowerCase().endsWith(".bap")) {
      throw new KernelError("EINVAL", "Application package must use the .bap extension");
    }
    const preview = await this.preview(file);
    if (!preview.signaturePresent || !preview.signature) {
      throw new KernelError("E_INTEGRITY", "signature.sig is missing");
    }
    return this.#appManager.update(preview.id, file, preview.signature, uid, distribution);
  }

  // List installed packages from the Kernel app-manager registry.
  list(uid = "local") {
    return this.#appManager.list(uid);
  }

  // Return complete package inventory independently from launcher visibility.
  listPackages(uid = "local") {
    return this.#appManager.listPackages(uid);
  }

  // Remove an installed package and all per-user scoped data through Kernel app-manager.
  uninstall(appId, uid = "local", distribution = null, maintenanceConfirmed = false) {
    return this.#appManager.uninstall(appId, uid, distribution, maintenanceConfirmed);
  }

  // Distribution changes never alter appId or the package's privilege profile.
  move(appId, targetDistribution, confirmed = false, uid = "local", targetOwnerUid = undefined,
      sourceDistribution = "user") {
    return this.#appManager.move(appId, targetDistribution, confirmed, uid, targetOwnerUid, sourceDistribution);
  }
}

/**
 * @experimental
 * Build an in-memory signed .bap sample for prototype demonstration; signing helper exists only in mock-kernel.
 * Example: const file = await createDemoBap(systemServices); const preview = await installer.preview(file).
 */
export async function createDemoBap(systemServices, {
  id = "demo.speaker",
  name = "Speaker Demo",
  version = "1.0.0",
  requested = ["audio.out.speaker", "files.user.read", "files.user.write"],
  defaultRoles = undefined,
  dataMigration = undefined,
  activities = undefined,
  desktop = undefined,
  category = "other",
  system = undefined,
  workerEntry = null
} = {}) {
  const entries = new Map([
    ["manifest.json", JSON.stringify({
      id, name, version, requested, provides: [],
      description: "A small signed demo application package",
      category,
      ...(system === undefined ? {} : { system }),
      ...(defaultRoles === undefined ? {} : { defaultRoles }),
      locales: { default: "ru", available: ["ru", "en"], path: "locales/{locale}.json" },
      ...(dataMigration === undefined ? {} : { dataMigration }),
      ...(desktop === undefined ? {} : { desktop }),
      activities: activities === undefined ? [{
        id: "main", entry: "code/main.js", exported: true, screen: true, launchMode: "singleTask"
      }] : activities
    }, null, 2)],
    ["locales/ru.json", JSON.stringify({ appName: "Пример приложения", hello: "Привет" })],
    ["locales/en.json", JSON.stringify({ appName: "Demo application", hello: "Hello" })],
    ["code/main.js", "export function main() { return 'Hello from a .bap application'; }\n"],
    ["assets/icon.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="18" fill="#6278bd"/><path d="M25 18v28l23-14z" fill="#fff"/></svg>'],
    ["assets/style.css", ".demo-app{display:block;color:inherit}"]
  ]);
  if (typeof workerEntry === "string") entries.set("code/worker.js", workerEntry);
  const signature = await systemServices.signDemoPackage(entries);
  entries.set("signature.sig", signature + "\n");
  const blob = createStoredZip(entries);
  Object.defineProperty(blob, "name", { value: name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".bap" });
  return blob;
}