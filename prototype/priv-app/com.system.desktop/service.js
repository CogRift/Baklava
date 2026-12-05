const fail = (code, message) => Object.assign(new Error(message), { code });

export async function startDesktopService({ core, session, systemServices, desktopHost }) {
  if (!session || session.appId !== "com.system.desktop" || session.uid !== "system" ||
      typeof systemServices?.listDesktopProviders !== "function" ||
      typeof systemServices?.readDesktopState !== "function" ||
      typeof systemServices?.writeDesktopState !== "function" ||
      typeof desktopHost?.activate !== "function") {
    throw new TypeError("Desktop service requires its trusted Kernel session and host bridge");
  }

  const requireSettingsCaller = caller => {
    if (caller?.appId !== "com.system.settings" || caller?.uid !== "system") {
      throw fail("EACCES", "Only trusted System Settings may change the selected desktop");
    }
  };

  await core.kernel.router.attach(session, "system.desktop", {
    async process(request, context = {}) {
      requireSettingsCaller(context.session);
      const providers = await systemServices.listDesktopProviders();
      const state = await systemServices.readDesktopState("local");
      const selected = providers.find(item => item.id === state.selectedDesktopId) || providers.find(item => item.isDefault) || providers[0] || null;

      switch (request?.action) {
        case "snapshot":
          return {
            providers,
            selectedDesktopId: selected?.id || null,
            selectedDesktopName: selected?.name || null
          };
        case "select": {
          const desktopId = request.desktopId;
          if (typeof desktopId !== "string" || !providers.some(item => item.id === desktopId)) {
            throw fail("ENOENT", "The selected desktop application is not installed or trusted");
          }
          if (desktopId === state.selectedDesktopId) {
            return { selectedDesktopId: desktopId, changed: false };
          }
          const previousDesktopId = state.selectedDesktopId;
          await desktopHost.activate(desktopId);
          try {
            const nextState = await systemServices.writeDesktopState("local", {
              selectedDesktopId: desktopId,
              iconPositions: state.iconPositions
            });
            return { selectedDesktopId: nextState.selectedDesktopId, changed: true };
          } catch (error) {
            if (previousDesktopId && providers.some(item => item.id === previousDesktopId)) {
              try { await desktopHost.activate(previousDesktopId); } catch {}
            }
            throw error;
          }
        }
        default:
          throw fail("EINVAL", "Unknown desktop service action");
      }
    }
  });

  return async () => {
    try { await core.kernel.router.detach(session, "system.desktop"); }
    catch (error) { if (error?.code !== "ESTALE" && error?.code !== "ENOENT") throw error; }
  };
}
