import { SYSTEM_PACKAGE_MANIFESTS } from "../../modules/system-package-manifests.js";
import { findAppPermission } from "../../modules/permissions-catalog.js";
import { getPermissionMockData } from "../../modules/permission-mock-data.js";

// System service packages are live providers. Mutating one through the service it
// currently hosts invalidates the caller/provider session halfway through the IPC.
// Such components are changed only by the boot-time system maintenance path.
const PROTECTED_SYSTEM_PACKAGE_IDS = new Set(SYSTEM_PACKAGE_MANIFESTS
  .filter(item => item.role === "service" || item.role === "permissions-manager" ||
    item.id === "com.system.installer")
  .map(item => item.id));

function assertPackageMutable(core, appId, uid, distribution = null, options = {}) {
  const record = core.installer.listPackages(uid).find(item =>
    item.id === appId && (distribution === null || item.distribution === distribution));
  if (!record) {
    const error = new Error("Application is not installed for this UID");
    error.code = "ENOENT";
    throw error;
  }
  if (record.distribution === "system" && PROTECTED_SYSTEM_PACKAGE_IDS.has(appId) &&
      (options.operation !== "uninstall" || options.maintenanceConfirmed !== true)) {
    const error = new Error("Critical live system component requires a confirmed maintenance removal");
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
    category: record.category || "other",
    state: record.state,
    distribution: record.distribution,
    ownerUid: record.ownerUid,
    privilegeLevel: record.privilegeLevel,
    baseImage: record.baseImage === true,
    installMode: record.installMode || "isolation",
    location: record.distribution === "system"
      ? `/system/apps/${record.id}`
      : `/users/${record.ownerUid}/apps/${record.id}`,
    systemPackage: record.systemPackage === true,
    fileCount: Number.isSafeInteger(record.fileCount) ? record.fileCount : 0,
    totalUncompressedBytes: Number.isSafeInteger(record.totalUncompressedBytes)
      ? record.totalUncompressedBytes : 0,
    locallyModified: record.locallyModified === true,
    localOverrideCount: Number.isSafeInteger(record.localOverrideCount) ? record.localOverrideCount : 0,
    requested: Array.isArray(record.requested) ? [...record.requested] : [],
    protected: record.distribution === "system" && PROTECTED_SYSTEM_PACKAGE_IDS.has(record.id)
  };
}

function inventoryEntry(record) {
  return {
    id: record.id,
    name: record.name,
    version: record.version,
    category: record.category || "other",
    state: record.state,
    distribution: record.distribution,
    ownerUid: record.ownerUid,
    privilegeLevel: record.privilegeLevel,
    baseImage: record.baseImage === true,
    location: record.distribution === "system"
      ? `/system/apps/${record.id}`
      : `/users/${record.ownerUid}/apps/${record.id}`,
    systemPackage: record.systemPackage === true,
    locallyModified: record.locallyModified === true,
    localOverrideCount: Number.isSafeInteger(record.localOverrideCount) ? record.localOverrideCount : 0,
    protected: record.distribution === "system" && PROTECTED_SYSTEM_PACKAGE_IDS.has(record.id),
    synthetic: false
  };
}

function syntheticInventoryEntries(input, installedIds = new Set()) {
  if (!Array.isArray(input) || input.length > 64) {
    const error = new Error("Trusted app inventory fixture is malformed");
    error.code = "EIO";
    throw error;
  }
  const seen = new Set();
  return input.map(record => {
    const id = typeof record?.id === "string" ? record.id : "";
    const name = typeof record?.name === "string" ? record.name : "";
    const version = typeof record?.version === "string" ? record.version : "0.0.0";
    if (!/^mock\.[a-z0-9][a-z0-9._-]{0,55}$/i.test(id) ||
        !name || name.length > 80 || !/^[^\x00-\x1f\x7f]+$/u.test(name) ||
        !version || version.length > 32 || !/^[a-z0-9.+-]+$/i.test(version) || seen.has(id)) {
      const error = new Error("Trusted app inventory fixture contains invalid metadata");
      error.code = "EIO";
      throw error;
    }
    if (installedIds.has(id)) {
      const error = new Error("Mock app inventory ID collides with an installed package");
      error.code = "EEXIST";
      throw error;
    }
    seen.add(id);
    return {
      id, name, version,
      state: "synthetic",
      distribution: "synthetic",
      ownerUid: null,
      privilegeLevel: "normal",
      baseImage: false,
      location: null,
      systemPackage: false,
      namespace: "mock",
      synthetic: true
    };
  });
}

export async function startAppManagerService({ core, session, systemServices }) {
  if (!systemServices?.readInstalledEntry || !systemServices?.listInstalledModules ||
      !systemServices?.readInstalledModule || !systemServices?.readInstalledAsset ||
      !systemServices?.readInstalledLocale || !systemServices?.moveInstalledApp ||
      !systemServices?.setAppSecurityMode) {
    throw new TypeError("Privileged app-manager services are required");
  }
  await core.kernel.router.attach(session, "system.app-manager", {
    async process(request, context = {}) {
      const caller = context?.session;
      if (!caller || typeof caller.uid !== "string") {
        const error = new Error("App Manager requires an authenticated caller session");
        error.code = "EACCES";
        throw error;
      }
      const callerUid = caller.userUid || caller.uid;
      switch (request?.action) {
        case "list": {
          // The manager's inventory is a merged view: shared System packages and
          // the caller's own User distribution. Keep both identities so a User
          // install can shadow a System package without hiding either record.
          const systemRecords = core.installer.listPackages("system");
          const userRecords = callerUid === "system" ? [] : core.installer.listPackages(callerUid);
          const records = [...systemRecords, ...userRecords.filter(record =>
            record.distribution !== "system" || record.ownerUid !== "system")];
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
          return systemServices.readInstalledEntry(request.appId, request.path, callerUid, request.distribution || null);
        case "read-asset":
          return systemServices.readInstalledAsset(request.appId, request.path, callerUid, request.distribution || null);
        case "read-locale":
          return systemServices.readInstalledLocale(request.appId, request.locale, callerUid, request.distribution || null);
        case "list-modules":
          return systemServices.listInstalledModules(request.appId, callerUid, request.distribution || null);
        case "read-module":
          return systemServices.readInstalledModule(request.appId, request.path, callerUid, request.distribution || null);
        case "preview":
          return core.installer.preview(request.file);
        case "install-system": {
          if (caller.appId !== "com.system.installer" || request.confirmed !== true) {
            const error = new Error("Only the trusted System Installer may install a confirmed System package");
            error.code = "EACCES";
            throw error;
          }
          const candidate = await core.installer.preview(request.file);
          if (!candidate.system || !candidate.signaturePresent || !candidate.signature) {
            const error = new Error("A signed system-package manifest and publisher signature are required");
            error.code = "EACCES";
            throw error;
          }
          const record = await core.installer.installSystemPackage(request.file);
          return packageInventorySummary(record);
        }
        case "install": {
          if (callerUid === "system") {
            const error = new Error("User package installation requires an active non-system user session");
            error.code = "EACCES";
            throw error;
          }
          const record = await core.installer.install(request.file, request.confirmed === true, {
            mode: request.mode || "quarantine",
            distribution: "user",
            ownerUid: callerUid,
            ...(request.target !== undefined ? { target: request.target } : {}),
            ...(request.privilegeLevel !== undefined ? { privilegeLevel: request.privilegeLevel } : {}),
            privilegeConfirmed: request.privilegeConfirmed === true
          });
          return packageInventorySummary(record);
        }
        case "update": {
          const candidate = await core.installer.preview(request.file);
          const available = core.installer.listPackages(callerUid).filter(item => item.id === candidate.id);
          const distribution = request.distribution || (available.some(item => item.distribution === "user") ? "user" : "system");
          const current = assertPackageMutable(core, candidate.id, callerUid, distribution);
          let record = await core.installer.update(request.file, request.confirmed === true, callerUid, distribution);
          const profileRequested = request.privilegeLevel !== undefined || request.installMode !== undefined;
          if (profileRequested) {
            if (distribution !== "user" || current.ownerUid !== callerUid ||
                current.baseImage === true || current.systemPackage === true) {
              const error = new Error("Security profiles can be changed only for the active user's installed applications");
              error.code = "EPERM";
              throw error;
            }
            const privilegeLevel = request.privilegeLevel ?? current.privilegeLevel ?? "normal";
            const installMode = request.installMode ?? current.installMode ?? "isolation";
            if (!["normal", "privileged", "root"].includes(privilegeLevel) ||
                !["quarantine", "isolation", "elevated", "root", "system"].includes(installMode) ||
                (request.privilegeConfirmed !== undefined && typeof request.privilegeConfirmed !== "boolean")) {
              const error = new Error("Updated package security profile is malformed");
              error.code = "EINVAL";
              throw error;
            }
            await systemServices.setAppSecurityMode(candidate.id, installMode, privilegeLevel,
              request.privilegeConfirmed === true, callerUid, distribution);
            record = core.installer.listPackages(callerUid).find(item =>
              item.id === candidate.id && item.distribution === distribution && item.ownerUid === callerUid) || record;
          }
          return packageInventorySummary(record);
        }
        case "security-profile": {
          if (typeof request.appId !== "string" ||
              !["normal", "privileged", "root"].includes(request.privilegeLevel) ||
              !["quarantine", "isolation", "elevated", "root", "system"].includes(request.installMode) ||
              (request.privilegeConfirmed !== undefined && typeof request.privilegeConfirmed !== "boolean")) {
            const error = new Error("Application security profile request is malformed");
            error.code = "EINVAL";
            throw error;
          }
          const distribution = request.distribution || "user";
          const current = assertPackageMutable(core, request.appId, callerUid, distribution);
          if (distribution !== "user" || current.ownerUid !== callerUid ||
              current.baseImage === true || current.systemPackage === true) {
            const error = new Error("Security profiles can be changed only for the active user's installed applications");
            error.code = "EPERM";
            throw error;
          }
          await systemServices.setAppSecurityMode(request.appId, request.installMode,
            request.privilegeLevel, request.privilegeConfirmed === true, callerUid, distribution);
          const updated = core.installer.listPackages(callerUid).find(item =>
            item.id === request.appId && item.distribution === distribution && item.ownerUid === callerUid);
          if (!updated) {
            const error = new Error("Application disappeared after its security profile changed");
            error.code = "ESTALE";
            throw error;
          }
          return packageInventorySummary(updated);
        }
        case "move": {
          const knownPackages = core.installer.listPackages(callerUid);
          const sourceDistribution = request.sourceDistribution ||
            (knownPackages.some(item => item.id === request.appId && item.distribution === "user") ? "user" : "system");
          const targetDistribution = request.targetDistribution;
          assertPackageMutable(core, request.appId, callerUid, sourceDistribution);
          if (!["system", "user"].includes(targetDistribution)) {
            const error = new Error("Invalid target package distribution");
            error.code = "EINVAL";
            throw error;
          }
          const targetOwnerUid = targetDistribution === "system" ? "system" : callerUid;
          if (request.targetOwnerUid !== undefined && request.targetOwnerUid !== targetOwnerUid) {
            const error = new Error("App Manager cannot select another user's package owner");
            error.code = "EACCES";
            throw error;
          }
          const record = await core.installer.move(
            request.appId, targetDistribution, request.confirmed === true, callerUid, targetOwnerUid,
            sourceDistribution
          );
          return packageInventorySummary(record);
        }
        case "uninstall":
          const visible = core.installer.listPackages(callerUid).filter(item => item.id === request.appId);
          const distribution = request.distribution || (visible.some(item => item.distribution === "user") ? "user" : "system");
          const maintenanceConfirmed = request.maintenanceConfirmed === true;
          assertPackageMutable(core, request.appId, callerUid, distribution, {
            operation: "uninstall", maintenanceConfirmed
          });
          return core.installer.uninstall(request.appId, callerUid, distribution, maintenanceConfirmed);
        default: {
          const error = new Error("Unknown app-manager request");
          error.code = "EINVAL";
          throw error;
        }
      }
    }
  });
  try {
    await core.kernel.router.attach(session, "system.app-inventory", {
      async process(request, context = {}) {
        const caller = context?.session;
        if (!caller || !core.policy.check(caller, "system.app-inventory.read")) {
          const error = new Error("Installed application inventory permission is not granted");
          error.code = "EACCES";
          throw error;
        }
        if (request?.action !== "list" ||
            Object.keys(request).some(key => !["action", "offset", "limit"].includes(key))) {
          const error = new Error("Unknown or unsupported app inventory request field");
          error.code = "EINVAL";
          throw error;
        }
        const offset = request.offset ?? 0;
        const requestedLimit = request.limit ?? 24;
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000 ||
            !Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
          const error = new Error("Invalid app inventory page");
          error.code = "EINVAL";
          throw error;
        }
        const limit = Math.min(requestedLimit, 48);
        const descriptor = findAppPermission("system.app-inventory.read");
        const mockId = (descriptor?.mockIds || []).find(id =>
          core.policy.check(caller, "system.app-inventory.read", { mode: "mock", mockId: id }));
        const installedPackages = core.installer.listPackages(caller.userUid || caller.uid);
        const allItems = mockId
          ? syntheticInventoryEntries(
            getPermissionMockData("system.app-inventory.read", mockId),
            new Set(installedPackages.map(record => record.id))
          )
          : installedPackages.map(inventoryEntry);
        if (offset > allItems.length) {
          const error = new Error("Invalid app inventory page");
          error.code = "EINVAL";
          throw error;
        }
        const items = allItems.slice(offset, offset + limit);
        const nextOffset = offset + items.length;
        return { items, total: allItems.length, offset, nextOffset, limit };
      }
    });
  } catch (error) {
    try { await core.kernel.router.detach(session, "system.app-manager"); } catch {}
    throw error;
  }
  return async () => {
    try { await core.kernel.router.detach(session, "system.app-inventory"); } catch {}
    try { await core.kernel.router.detach(session, "system.app-manager"); } catch {}
  };
}
