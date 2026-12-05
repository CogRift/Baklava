import { PRIV_APP_MANIFESTS } from "../../modules/priv-app-manifests.js";

// System service packages are live providers. Mutating one through the service it
// currently hosts invalidates the caller/provider session halfway through the IPC.
// Such components are changed only by the boot-time system maintenance path.
const PROTECTED_SYSTEM_PACKAGE_IDS = new Set(PRIV_APP_MANIFESTS
  .filter(item => item.role === "service" || item.role === "permissions-manager" ||
    item.id === "com.system.installer")
  .map(item => item.id));

function assertPackageMutable(core, appId) {
  const record = core.installer.listPackages().find(item => item.id === appId);
  if (!record) {
    const error = new Error("Application is not installed: " + appId);
    error.code = "ENOENT";
    throw error;
  }
  if (record.baseImage === true && PROTECTED_SYSTEM_PACKAGE_IDS.has(appId)) {
    const error = new Error("This is a live system component. Update, move and removal are disabled while the system is running.");
    error.code = "EPERM";
    throw error;
  }
  return record;
}

// The inventory UI needs package metadata, not Kernel-private installation snapshots.
// In particular, quarantineProfile.systemModuleCopies duplicates the system Router
// descriptor graph for every quarantined app and must never cross the 32 KiB RTOS IPC.
function packageInventorySummary(record) {
  return {
    id: record.id,
    name: record.name,
    version: record.version,
    state: record.state,
    namespace: record.namespace,
    ...(typeof record.installMode === "string" ? { installMode: record.installMode } : {}),
    installTarget: record.installTarget || record.namespace,
    desktop: record.desktop === true,
    baseImage: record.baseImage === true,
    fileCount: Number.isSafeInteger(record.fileCount) ? record.fileCount : 0,
    totalUncompressedBytes: Number.isSafeInteger(record.totalUncompressedBytes)
      ? record.totalUncompressedBytes : 0,
    requested: Array.isArray(record.requested) ? [...record.requested] : [],
    protected: record.baseImage === true && PROTECTED_SYSTEM_PACKAGE_IDS.has(record.id)
  };
}

export async function startAppManagerService({ core, session, systemServices }) {
  if (!systemServices?.readInstalledEntry || !systemServices?.listInstalledModules ||
      !systemServices?.readInstalledModule || !systemServices?.readInstalledAsset ||
      !systemServices?.readInstalledLocale || !systemServices?.moveInstalledApp) {
    throw new TypeError("Privileged app-manager services are required");
  }
  await core.kernel.router.attach(session, "system.app-manager", {
    async process(request) {
      switch (request?.action) {
        case "list": {
          const records = core.installer.listPackages();
          const offset = request.offset ?? 0;
          const requestedLimit = request.limit ?? 12;
          if (!Number.isSafeInteger(offset) || offset < 0 || offset > records.length ||
              !Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
            const error = new Error("Invalid app-manager inventory page");
            error.code = "EINVAL";
            throw error;
          }
          // Keep the response bounded even when the caller asks for a very large page.
          const limit = Math.min(requestedLimit, 48);
          const items = records.slice(offset, offset + limit).map(packageInventorySummary);
          const nextOffset = offset + items.length;
          return { items, total: records.length, offset, nextOffset, limit };
        }
        case "read-entry":
          return systemServices.readInstalledEntry(request.appId, request.path);
        case "read-asset":
          return systemServices.readInstalledAsset(request.appId, request.path);
        case "read-locale":
          return systemServices.readInstalledLocale(request.appId, request.locale);
        case "list-modules":
          return systemServices.listInstalledModules(request.appId);
        case "read-module":
          return systemServices.readInstalledModule(request.appId, request.path);
        case "preview":
          return core.installer.preview(request.file);
        case "install": {
          const record = await core.installer.install(request.file, request.confirmed === true, {
            mode: request.mode || "quarantine",
            target: request.target || "apps",
            privilegeConfirmed: request.privilegeConfirmed === true
          });
          return packageInventorySummary(record);
        }
        case "update": {
          const candidate = await core.installer.preview(request.file);
          assertPackageMutable(core, candidate.id);
          const record = await core.installer.update(request.file, request.confirmed === true);
          return packageInventorySummary(record);
        }
        case "move": {
          assertPackageMutable(core, request.appId);
          const record = await core.installer.move(
            request.appId,
            request.target,
            request.confirmed === true
          );
          return packageInventorySummary(record);
        }
        case "uninstall":
          assertPackageMutable(core, request.appId);
          return core.installer.uninstall(request.appId);
        default: {
          const error = new Error("Unknown app-manager request");
          error.code = "EINVAL";
          throw error;
        }
      }
    }
  });
  return async () => { try { await core.kernel.router.detach(session, "system.app-manager"); } catch {} };
}
