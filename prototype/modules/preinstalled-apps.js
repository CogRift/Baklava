import { compareBapVersions } from "./bap-manifest-validator.js?v=0.1.6";
import { checkBootDependencies, runBootTasks } from "./boot-orchestrator.js";

/**
 * Provision signed .bap applications declared by the trusted base-image catalogue.
 * Independent packages are processed concurrently. Dependencies are validated
 * before any download or install starts; a failed prerequisite blocks consumers.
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

  const report = detail => {
    try { onProgress?.(Object.freeze(detail)); } catch { /* Progress UI cannot stop provisioning. */ }
  };
  const descriptors = packages.map((item, index) => {
    if (!item || typeof item.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.id)) {
      throw Object.assign(new Error("Invalid preinstalled package identity at index " + index), { code: "EINVAL" });
    }
    const dependsOn = item.dependsOn === undefined ? [] : item.dependsOn;
    if (!Array.isArray(dependsOn) ||
        dependsOn.some(id => typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) ||
        new Set(dependsOn).size !== dependsOn.length) {
      throw Object.assign(new Error("Invalid dependency list for " + item.id), { code: "EINVAL" });
    }
    return { item, index, id: item.id, dependsOn: [...dependsOn] };
  });

  const outcomes = new Map();
  const tasks = descriptors.map(({ item, index, id, dependsOn }) => ({
    id,
    dependsOn,
    async run({ dependencyResults }) {
      const suppressedDependency = dependsOn.find(dependency =>
        dependencyResults.get(dependency)?.value?.suppressed === true
      );
      if (suppressedDependency) {
        throw Object.assign(
          new Error("Required package is suppressed: " + suppressedDependency),
          { code: "EDEPENDENCY", dependency: suppressedDependency }
        );
      }

      const emit = (stage, extra = {}) => report({
        id, version: item.version || null, index, total: packages.length, stage, ...extra
      });

      try {
        emit("checking");
        if (typeof item.url !== "string" || typeof item.filename !== "string" ||
            !item.filename.toLowerCase().endsWith(".bap") || typeof item.version !== "string") {
          throw Object.assign(new Error("Invalid preinstalled package descriptor"), { code: "EINVAL" });
        }

        if (await isSuppressed(id)) {
          const result = { id, suppressed: true, skipped: true };
          outcomes.set(id, result);
          emit("complete", { outcome: "suppressed" });
          return result;
        }

        const current = appRegistry.get(id) ||
          (typeof installer.listPackages === "function"
            ? installer.listPackages().find(record => record.id === id)
            : null) ||
          appRegistry.list().find(record => record.id === id) || null;

        if (item.systemPackage === true && current && current.systemPackage !== true) {
          throw Object.assign(new Error("Installed package identity conflicts with the system image"), {
            code: "EEXIST"
          });
        }
        if (current && compareBapVersions(current.version, item.version) >= 0) {
          const result = { ...current, provisioned: true, unchanged: true };
          outcomes.set(id, result);
          emit("complete", { outcome: "unchanged" });
          return result;
        }

        emit("downloading");
        const response = await fetcher(item.url, { cache: "no-store" });
        if (!response?.ok) {
          throw Object.assign(new Error("Preinstalled package download failed: " + id), {
            code: "EIO", status: response?.status
          });
        }
        const file = fileFactory(await response.blob(), item.filename);
        emit("verifying");
        const preview = await installer.preview(file);
        if (preview.id !== id || preview.version !== item.version ||
            !preview.signaturePresent || !preview.signature) {
          throw Object.assign(new Error(
            "Preinstalled package metadata mismatch: expected " + id + "@" + item.version +
            ", received " + String(preview.id) + "@" + String(preview.version) +
            ", signature=" + String(preview.signaturePresent && Boolean(preview.signature))
          ), { code: "E_INTEGRITY" });
        }

        // System BAPs use the dedicated supervisor-only Kernel entry point.
        // Legacy/user preinstall descriptors remain ordinary signed applications.
        emit("installing");
        let installed;
        if (item.systemPackage === true) {
          if (!preview.system || typeof installer.installSystemPackage !== "function") {
            throw Object.assign(new Error("Repository entry is not a trusted system package: " + id), {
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

        outcomes.set(id, installed);
        emit("complete", { outcome: "installed" });
        return installed;
      } catch (error) {
        const failure = {
          id,
          failed: true,
          error: { code: error?.code || "EIO", message: String(error?.message || error) }
        };
        outcomes.set(id, failure);
        emit("failed", { error: failure.error });
        try { onPackageError?.({ item, error }); } catch { /* Diagnostics cannot stop provisioning. */ }
        throw error;
      }
    }
  }));

  // This validates every edge, missing prerequisite and cycle before the first
  // package can cause network traffic or mutate Kernel package storage.
  checkBootDependencies(tasks);
  const execution = await runBootTasks(tasks, { retries: 0 });

  for (const result of execution.results) {
    if (result.ok || outcomes.has(result.id)) continue;
    const error = result.error || Object.assign(new Error("Package dependency failed"), { code: "EDEPENDENCY" });
    const descriptor = descriptors.find(item => item.id === result.id);
    const failure = {
      id: result.id,
      failed: true,
      error: { code: error.code || "EDEPENDENCY", message: String(error.message || error) }
    };
    outcomes.set(result.id, failure);
    report({
      id: result.id,
      version: descriptor?.item?.version || null,
      index: descriptor?.index ?? -1,
      total: packages.length,
      stage: "failed",
      error: failure.error
    });
    try { onPackageError?.({ item: descriptor?.item || null, error }); } catch {}
  }

  return descriptors.map(({ id }) => outcomes.get(id) || {
    id,
    failed: true,
    error: { code: "EIO", message: "Package provisioning ended without a result" }
  });
}
