/**
 * Wait for explicit user decisions before mounting a privileged system UI.
 *
 * PolicyClient.ensure() intentionally returns "pending" after a bounded wait.
 * System windows must keep waiting on that same request instead of treating a
 * still-open permission dialog as a denial or manufacturing another request.
 */
export async function ensureSystemPermissions(core, session, capabilities, {
  timeoutMs = 120000,
  pollMs = 120
} = {}) {
  if (!core?.policy || !session || !Array.isArray(capabilities)) {
    throw new TypeError("System permission gate requires Policy API, session and capability list");
  }
  const results = [];
  for (const capability of capabilities) {
    if (typeof capability !== "string" || !capability) {
      throw new TypeError("System capability names must be non-empty strings");
    }
    let result;
    do {
      result = await core.policy.ensure(session, capability, {}, { timeoutMs, pollMs });
    } while (result?.status === "pending");

    if (result?.status !== "granted") {
      const error = new Error("Permission " + capability + " was " + (result?.status || "not granted"));
      error.code = "EACCES";
      error.capability = capability;
      error.permissionStatus = result?.status || "unknown";
      throw error;
    }
    results.push(result);
  }
  return results;
}
