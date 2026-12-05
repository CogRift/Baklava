/**
 * Owns lazy root/container processes for trusted system UI applications.
 * System services have their own long-lived sessions; UI containers exist only
 * while an application has at least one open window.
 */
export function createSystemAppProcessRegistry({
  systemServices,
  getParentSession = () => null
} = {}) {
  if (typeof systemServices?.processStart !== "function" ||
      typeof systemServices?.processTerminate !== "function" ||
      typeof getParentSession !== "function") {
    throw new TypeError("System app process registry requires Kernel process services");
  }

  const sessions = new Map();

  function get(record) {
    if (!record || typeof record.id !== "string" ||
        !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(record.id) ||
        typeof record.name !== "string" || !record.name.trim() ||
        typeof record.version !== "string") {
      throw new TypeError("A verified system app record is required");
    }
    const current = sessions.get(record.id);
    if (current) return current;

    const parentSession = getParentSession(record.id) || null;
    const session = systemServices.processStart({
      appId: record.id,
      uid: "system",
      userUid: parentSession?.userUid || "local",
      parentSession,
      sandboxMode: "strict",
      processName: record.name + " · app",
      processKind: "application-root",
      processRole: "app-container",
      args: { packageVersion: record.version, systemPackage: true }
    });
    try {
      for (const capability of record.bootstrapCapabilities || []) {
        systemServices.grantCritical(session, capability);
      }
    } catch (error) {
      try { systemServices.processTerminate(session, "container_start_failed"); } catch {}
      throw error;
    }
    sessions.set(record.id, session);
    return session;
  }

  function terminate(appId, reason = "last_window_closed") {
    const session = sessions.get(appId);
    if (!session) return false;
    sessions.delete(appId);
    try {
      systemServices.processTerminate(session, reason);
      return true;
    } catch (error) {
      if (error?.code === "ESRCH" || error?.code === "ESTALE") return true;
      sessions.set(appId, session);
      throw error;
    }
  }

  function terminateAll(reason = "desktop_shutdown") {
    const failures = [];
    for (const appId of [...sessions.keys()]) {
      try { terminate(appId, reason); }
      catch (error) { failures.push({ appId, error }); }
    }
    if (failures.length) {
      const error = new AggregateError(failures.map(item => item.error),
        "One or more system app containers could not be terminated");
      error.failures = failures;
      throw error;
    }
    return true;
  }

  return Object.freeze({
    get,
    terminate,
    terminateAll,
    has: appId => sessions.has(appId),
    get size() { return sessions.size; }
  });
}
