export async function startAppManagerService({ core, session, systemServices }) {
  if (!systemServices?.readInstalledEntry || !systemServices?.listInstalledModules ||
      !systemServices?.readInstalledModule || !systemServices?.readInstalledAsset ||
      !systemServices?.moveInstalledApp) {
    throw new TypeError("Privileged app-manager services are required");
  }
  await core.kernel.router.attach(session, "system.app-manager", {
    async process(request) {
      switch (request?.action) {
        case "list":
          return core.installer.listPackages();
        case "read-entry":
          return systemServices.readInstalledEntry(request.appId, request.path);
        case "read-asset":
          return systemServices.readInstalledAsset(request.appId, request.path);
        case "list-modules":
          return systemServices.listInstalledModules(request.appId);
        case "read-module":
          return systemServices.readInstalledModule(request.appId, request.path);
        case "preview":
          return core.installer.preview(request.file);
        case "install":
          return core.installer.install(request.file, request.confirmed === true);
        case "update":
          return core.installer.update(request.file, request.confirmed === true);
        case "move":
          return core.installer.move(
            request.appId,
            request.target,
            request.confirmed === true
          );
        case "uninstall":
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
