import { compareBapVersions } from "./bap-manifest-validator.js";

/**
 * Provision signed .bap applications declared by the trusted base-image catalogue.
 * Installs remain ordinary Kernel App Manager records; requested permissions are
 * never granted here. Explicit user uninstall is persisted as a Kernel tombstone.
 */
export async function provisionPreinstalledApps({
  packages, appRegistry, installer, isSuppressed = async () => false,
  fetcher = globalThis.fetch,
  fileFactory = (blob, name) => new File([blob], name, { type: "application/octet-stream" }),
  onPackageError = null
}) {
  if (!Array.isArray(packages) || !appRegistry || !installer ||
      typeof installer.preview !== "function" || typeof installer.install !== "function" ||
      typeof installer.update !== "function" || typeof fetcher !== "function" ||
      typeof isSuppressed !== "function") {
    throw new TypeError("Preinstalled package provisioning dependencies are required");
  }
  const results = [];
  for (const item of packages) {
    try {
      if (!item || typeof item.id !== "string" || typeof item.url !== "string" ||
          typeof item.filename !== "string" || typeof item.version !== "string") {
        throw Object.assign(new Error("Invalid preinstalled package descriptor"), { code: "EINVAL" });
      }
      if (await isSuppressed(item.id)) {
        results.push({ id: item.id, suppressed: true, skipped: true });
        continue;
      }

      const current = appRegistry.get(item.id);
      if (current && compareBapVersions(current.version, item.version) >= 0) {
        results.push({ ...current, provisioned: true, unchanged: true });
        continue;
      }

      const response = await fetcher(item.url, { cache: "no-store" });
      if (!response?.ok) {
        throw Object.assign(new Error("Preinstalled package download failed: " + item.id), {
          code: "EIO", status: response?.status
        });
      }
      const file = fileFactory(await response.blob(), item.filename);
      const preview = await installer.preview(file);
      if (preview.id !== item.id || preview.version !== item.version ||
          !preview.signaturePresent || !preview.signature) {
        throw Object.assign(new Error("Preinstalled package identity, version or signature metadata mismatch"), {
          code: "E_INTEGRITY"
        });
      }

      // `true` is the trusted base-image install decision, not an app permission grant.
      // SystemInstaller revalidates the archive and Kernel verifies the publisher signature.
      const installed = !current
        ? await installer.install(file, true)
        : await installer.update(file, true);
      results.push(installed);
    } catch (error) {
      const failure = {
        id: typeof item?.id === "string" ? item.id : null,
        failed: true,
        error: { code: error?.code || "EIO", message: String(error?.message || error) }
      };
      results.push(failure);
      try { onPackageError?.({ item, error }); } catch { /* Diagnostics cannot stop boot. */ }
    }
  }
  return results;
}
