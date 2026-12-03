export async function startLocalizationService({ core, session }) {
  const available = new Set(["ru", "en"]);
  let locale = "ru";
  try {
    const stored = await core.scopedStore.readCache(session, "locale.json");
    const text = typeof stored === "string" ? stored : new TextDecoder().decode(stored);
    const parsed = JSON.parse(text);
    if (available.has(parsed.locale)) locale = parsed.locale;
  } catch { /* First boot or empty scoped store. */ }

  const handler = {
    id: "com.system.localization",
    stateless: false,
    async process(request) {
      if (request?.action === "get") return { locale, available: [...available] };
      if (request?.action === "set") {
        if (!available.has(request.locale)) {
          const error = new Error("Unsupported locale: " + request.locale);
          error.code = "EINVAL";
          throw error;
        }
        locale = request.locale;
        try {
          await core.scopedStore.writeCache(
            session, "locale.json", new TextEncoder().encode(JSON.stringify({ locale }))
          );
        } catch { /* The active session still owns the live setting if persistence is unavailable. */ }
        return { locale, available: [...available] };
      }
      const error = new Error("Unknown localization request");
      error.code = "EINVAL";
      throw error;
    }
  };
  await core.kernel.router.attach(session, "system.localization", handler);
  return async () => { try { await core.kernel.router.detach(session, "system.localization"); } catch {} };
}
