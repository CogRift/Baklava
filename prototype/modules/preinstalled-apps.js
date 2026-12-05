import { compareBapVersions } from "./bap-manifest-validator.js?v=0.1.4";

/**
 * Provision signed .bap applications declared by the trusted base-image catalogue.
 * Installs remain ordinary Kernel App Manager records; requested permissions are
 * never granted here. Explicit user uninstall is persisted as a Kernel tombstone.
 */
export async function provisionPreinstalledApps({
  packages, appRegistry, installer, isSuppressed = async () => false,
  fetcher = globalThis.fetch,
  fileFactory = (blob, name) => new File([blob], name, { type: "application/octet-stream" }),
  onPackageError = null,
  onProgress = null
}) {
  if (!Array.isArray(packages) || !appRegistry || !installer ||
      typeof installer.preview !== "function" || typeof installer.install !== "function" ||
      typeof installer.update !== "function" || typeof fetcher !== "function" ||
      typeof isSuppressed !== "function") {
    throw new TypeError("Preinstalled package provisioning dependencies are required");
  }
  const results = [];
  const report = detail => { try { onProgress?.(Object.freeze(detail)); } catch { /* UI progress cannot stop provisioning. */ } };
  for (const [index, item] of packages.entries()) {
    report({ id: item?.id || null, version: item?.version || null, index, total: packages.length, stage: "checking" });
    try {
      if (!item || typeof item.id !== "string" || typeof item.url !== "string" ||
          typeof item.filename !== "string" || typeof item.version !== "string") {
        throw Object.assign(new Error("Invalid preinstalled package descriptor"), { code: "EINVAL" });
      }
      if (await isSuppressed(item.id)) {
        results.push({ id: item.id, suppressed: true, skipped: true });
        report({ id: item.id, version: item.version, index, total: packages.length, stage: "complete", outcome: "suppressed" });
        continue;
      }

      const current = appRegistry.get(item.id) ||
        (typeof installer.listPackages === "function"
          ? installer.listPackages().find(record => record.id === item.id)
          : null) ||
        appRegistry.list().find(record => record.id === item.id) || null;
      if (item.systemPackage === true && current && current.systemPackage !== true) {
        throw Object.assign(new Error("Installed package identity conflicts with the system image"), {
          code: "EEXIST"
        });
      }
      if (current && compareBapVersions(current.version, item.version) >= 0) {
        results.push({ ...current, provisioned: true, unchanged: true });
        report({ id: item.id, version: item.version, index, total: packages.length, stage: "complete", outcome: "unchanged" });
        continue;
      }

      report({ id: item.id, version: item.version, index, total: packages.length, stage: "downloading" });
      const response = await fetcher(item.url, { cache: "no-store" });
      if (!response?.ok) {
        throw Object.assign(new Error("Preinstalled package download failed: " + item.id), {
          code: "EIO", status: response?.status
        });
      }
      const file = fileFactory(await response.blob(), item.filename);
      report({ id: item.id, version: item.version, index, total: packages.length, stage: "verifying" });
      const preview = await installer.preview(file);
      if (preview.id !== item.id || preview.version !== item.version ||
          !preview.signaturePresent || !preview.signature) {
        throw Object.assign(new Error(
          "Preinstalled package metadata mismatch: expected " + item.id + "@" + item.version +
          ", received " + String(preview.id) + "@" + String(preview.version) +
          ", signature=" + String(preview.signaturePresent && Boolean(preview.signature))
        ), { code: "E_INTEGRITY" });
      }

      // System BAPs use the dedicated supervisor-only Kernel entry point.
      // Legacy/user preinstall descriptors remain ordinary signed applications.
      let installed;
      report({ id: item.id, version: item.version, index, total: packages.length, stage: "installing" });
      if (item.systemPackage === true) {
        if (!preview.system || typeof installer.installSystemPackage !== "function") {
          throw Object.assign(new Error("Repository entry is not a trusted system package: " + item.id), {
            code: "EACCES"
          });
        }
        if (current && current.systemPackage !== true) {
          throw Object.assign(new Error("Installed package identity conflicts with the system image"), {
            code: "EEXIST"
          });
        }
        installed = !current
          ? await installer.installSystemPackage(file)
          : await installer.update(file, true);
      } else {
        if (preview.system) {
          throw Object.assign(new Error("System package cannot be installed through the ordinary preinstall path"), {
            code: "EACCES"
          });
        }
        installed = !current
          ? await installer.install(file, true)
          : await installer.update(file, true);
      }
      results.push(installed);
      report({ id: item.id, version: item.version, index, total: packages.length, stage: "complete", outcome: "installed" });
    } catch (error) {
      const failure = {
        id: typeof item?.id === "string" ? item.id : null,
        failed: true,
        error: { code: error?.code || "EIO", message: String(error?.message || error) }
      };
      results.push(failure);
      report({ id: failure.id, version: item?.version || null, index, total: packages.length, stage: "failed", error: failure.error });
      try { onPackageError?.({ item, error }); } catch { /* Diagnostics cannot stop boot. */ }
    }
  }
  return results;
}
