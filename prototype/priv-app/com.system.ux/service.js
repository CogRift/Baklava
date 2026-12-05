import { normalizeUxLayout, uxLayoutTemplates } from "../../modules/ux-layouts.js";

const fail = (code, message) => Object.assign(new Error(message), { code });

export async function startUxService({ core, session }) {
  if (!session || session.appId !== "com.system.ux" || session.uid !== "system") {
    throw new TypeError("UX Service requires its trusted system process session");
  }
  const templates = uxLayoutTemplates();
  await core.kernel.router.attach(session, "system.ux", {
    stateless: true,
    process(request, context = {}) {
      const caller = context.session;
      if (!caller?.processId || caller.sandboxMode === "quarantine") {
        throw fail("EACCES", "UX Service requires an active, non-quarantined application process");
      }
      if (request?.action === "templates") return templates;
      if (request?.action === "resolve-layout") {
        return normalizeUxLayout(request.layout);
      }
      throw fail("EINVAL", "Unknown UX Service request");
    }
  });
  return async () => {
    try { await core.kernel.router.detach(session, "system.ux"); }
    catch (error) { if (error?.code !== "ESTALE" && error?.code !== "ENOENT") throw error; }
  };
}
