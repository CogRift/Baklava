export async function startProcessMonitorService({ core, session, systemServices }) {
  if (!core?.kernel?.router || typeof systemServices?.processList !== "function") {
    throw new TypeError("Kernel process inventory service is required");
  }
  await core.kernel.router.attach(session, "system.processes", {
    async process(request) {
      if (request?.action !== "snapshot") {
        const error = new Error("Unknown process monitor request");
        error.code = "EINVAL";
        throw error;
      }
      return systemServices.processList(session, {
        offset: Number.isSafeInteger(request.offset) ? request.offset : 0,
        limit: Number.isSafeInteger(request.limit) ? request.limit : 32
      });
    }
  });
  return async () => {
    try { await core.kernel.router.detach(session, "system.processes"); } catch {}
  };
}
