const fail = (code, message) => Object.assign(new Error(message), { code });

export async function startDefaultAppsService({ core, session, systemServices, desktopHost }) {
  if (!session || session.appId !== "com.system.defaults" || session.uid !== "system" ||
      typeof systemServices?.readDefaultApps !== "function" ||
      typeof systemServices?.writeDefaultApps !== "function" ||
      typeof desktopHost?.activate !== "function") {
    throw new TypeError("Default Applications service requires its trusted Kernel session and desktop host bridge");
  }
  await core.kernel.router.attach(session, "system.default-apps", {
    async process(request, context = {}) {
      const caller = context.session;
      if (request?.action === "resolve") {
          if (!caller?.processId || caller.sandboxMode === "quarantine") {
            throw fail("EACCES", "An active non-quarantined application process is required");
          }
          const role = request.role;
          if (typeof role !== "string" || !/^[a-z][a-z0-9._-]{0,31}$/.test(role)) {
            throw fail("EINVAL", "A valid default application role is required");
          }
          const userUid = caller.userUid || caller.uid;
          const snapshot = await systemServices.readDefaultApps(userUid);
          const selectedAppId = snapshot.selectedApps[role] || null;
          if (!selectedAppId) return null;
          const record = core.installer.listPackages().find(item => item.id === selectedAppId &&
            (item.distribution === "system" || item.ownerUid === userUid));
          const activity = record?.activities?.find(item => item.screen === true &&
            Array.isArray(item.defaultRoles) && item.defaultRoles.includes(role));
          if (!record || !activity) throw fail("ESTALE", "Selected default application no longer provides this Activity role");
          return Object.freeze({
            appId: record.id, activityId: activity.id, name: record.name, version: record.version,
            distribution: record.distribution || "user", ownerUid: record.ownerUid || userUid
          });
      }
      if (!["com.system.settings", "com.system.defaults"].includes(caller?.appId) || caller?.uid !== "system") {
        throw fail("EACCES", "Only System Settings or the trusted default-app service may change default applications");
      }
      switch (request?.action) {
        case "snapshot":
          return systemServices.readDefaultApps("local");
        case "set": {
          const role = request.role;
          const appId = request.appId;
          if (typeof role !== "string" || !/^[a-z][a-z0-9._-]{0,31}$/.test(role) ||
              typeof appId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(appId)) {
            throw fail("EINVAL", "Default application role and app ID are required");
          }
          const before = await systemServices.readDefaultApps("local");
          const roleInfo = before.roles.find(item => item.role === role);
          if (!roleInfo?.choices.some(item => item.id === appId)) {
            throw fail("EACCES", "The application is not a trusted choice for this default role");
          }
          if (before.selectedApps[role] === appId) return before;
          if (role === "desktop") await desktopHost.activate(appId);
          try {
            return await systemServices.writeDefaultApps("local", {
              ...before.selectedApps,
              [role]: appId
            });
          } catch (error) {
            if (role === "desktop" && before.selectedApps.desktop) {
              try { await desktopHost.activate(before.selectedApps.desktop); } catch {}
            }
            throw error;
          }
        }
        default:
          throw fail("EINVAL", "Unknown default-app service action");
      }
    }
  });
  return async () => {
    try { await core.kernel.router.detach(session, "system.default-apps"); }
    catch (error) { if (error?.code !== "ESTALE" && error?.code !== "ENOENT") throw error; }
  };
}
