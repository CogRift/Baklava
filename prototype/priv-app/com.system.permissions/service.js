import { findAppPermission } from "../../modules/permissions-catalog.js";
import { getPermissionMockData, isPermissionMockId } from "../../modules/permission-mock-data.js";

const MANAGER_APP_ID = "com.system.permissions";

function assertManagerSession(context) {
  const caller = context?.session;
  if (caller?.appId !== MANAGER_APP_ID || caller?.uid !== "system") {
    const error = new Error("Permission management requires the trusted Permissions application");
    error.code = "EACCES";
    throw error;
  }
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

export async function startPermissionsService({ core, session, systemServices }) {
  if (!systemServices?.permissionsSnapshot || !systemServices?.setAppPermission ||
      !systemServices?.pendingPermissionRequests || !systemServices?.decidePermission) {
    throw new TypeError("Privileged permissions manager services are required");
  }
  const mockProviderDisposers = [];
  // The trusted Permissions service owns these provider routes; apps cannot grant
  // themselves this builtin registration capability.
  for (const capability of ["device.location", "device.camera"]) {
    systemServices.grantBuiltin(session, capability);
  }
  for (const capability of ["device.location", "device.camera"]) {
    await core.kernel.router.attach(session, capability, {
      async process(request, context) {
        const caller = context?.session;
        if (!caller) fail("EACCES", "Missing caller session");
        const mockId = request?.mockId;
        if (!isPermissionMockId(capability, mockId) ||
            !core.policy.check(caller, capability, { mode: "mock", mockId })) {
          await systemServices.auditDenied(caller, "permission.mock-data", capability, "matching_mock_grant_missing");
          fail("EACCES", "Mock data requires a matching mock permission grant");
        }
        const data = getPermissionMockData(capability, mockId);
        if (!data) fail("ENOENT", "Mock fixture not found");
        await systemServices.auditPermissionUse(caller, capability, "mock-data.read");
        return data;
      }
    });
    mockProviderDisposers.push(capability);
  }

  await core.kernel.router.attach(session, "system.permissions", {
    async process(request, context) {
      const caller = context?.session;
      switch (request?.action) {
        case "snapshot":
          assertManagerSession(context);
          return systemServices.permissionsSnapshot("local");
        case "pending":
          assertManagerSession(context);
          return systemServices.pendingPermissionRequests();
        case "decide": {
          assertManagerSession(context);
          if (typeof request.requestId !== "string" || typeof request.approved !== "boolean") {
            fail("EINVAL", "Permission decision is malformed");
          }
          let scope;
          if (request.approved && request.mock === true) {
            const descriptor = findAppPermission(request.capability);
            if (!descriptor?.mockable || !isPermissionMockId(request.capability, request.mockId)) {
              fail("EINVAL", "Unsupported mock permission fixture");
            }
            scope = { mode: "mock", mockId: request.mockId };
          }
          return systemServices.decidePermission(request.requestId, request.approved, scope);
        }
        case "set":
          assertManagerSession(context);
          return systemServices.setAppPermission(
            request.appId,
            request.capability,
            request.enabled === true,
            request.scope || {},
            "local"
          );
        case "audit":
          assertManagerSession(context);
          return core.services.audit().slice(-300).reverse();
        case "request":
          if (!caller) fail("EACCES", "Missing caller session");
          return core.policy.request(caller, request.capability, request.scope || {});
        case "check":
          if (!caller) fail("EACCES", "Missing caller session");
          return { granted: core.policy.check(caller, request.capability, request.scope || {}) };
        case "revoke":
          if (!caller) fail("EACCES", "Missing caller session");
          return { revoked: await core.policy.revoke(caller, request.capability) };
        default:
          fail("EINVAL", "Unknown permissions request");
      }
    }
  });
  return async () => {
    try { await core.kernel.router.detach(session, "system.permissions"); } catch {}
    for (const capability of mockProviderDisposers) {
      try { await core.kernel.router.detach(session, capability); } catch {}
    }
  };
}
