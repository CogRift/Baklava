import test from "node:test";
import assert from "node:assert/strict";
import { ensureSystemPermissions } from "../modules/system-permissions.js";

test("system UI keeps waiting on the same pending permission request until explicitly granted", async () => {
  const session = Object.freeze({ appId: "com.system.graph", uid: "system" });
  const calls = [];
  const states = [
    { status: "pending", requestId: "request-1" },
    { status: "pending", requestId: "request-1" },
    { status: "granted", capability: "system-api.dynarouter.read" }
  ];
  const core = {
    policy: {
      async ensure(receivedSession, capability, scope, options) {
        calls.push({ receivedSession, capability, scope, options });
        return states.shift();
      }
    }
  };
  const result = await ensureSystemPermissions(core, session, ["system-api.dynarouter.read"]);
  assert.equal(result[0].status, "granted");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.receivedSession === session));
  assert.ok(calls.every(call => call.capability === "system-api.dynarouter.read"));
  assert.deepEqual(calls.map(call => call.options), Array(3).fill({ timeoutMs: 120000, pollMs: 120 }));
});

test("system UI stops mounting only after the user explicitly denies a requested capability", async () => {
  const calls = [];
  const core = {
    policy: {
      async ensure(_session, capability) {
        calls.push(capability);
        return capability === "system-api.dynarouter.read"
          ? { status: "granted" }
          : { status: "denied", requestId: "request-denied" };
      }
    }
  };
  await assert.rejects(
    ensureSystemPermissions(core, { appId: "com.system.graph", uid: "system" }, [
      "system-api.dynarouter.read", "system-api.dynarouter.edit", "ui.design"
    ]),
    error => error.code === "EACCES" &&
      error.capability === "system-api.dynarouter.edit" &&
      error.permissionStatus === "denied"
  );
  assert.deepEqual(calls, ["system-api.dynarouter.read", "system-api.dynarouter.edit"]);
});

test("system permission helper rejects malformed input rather than silently bypassing checks", async () => {
  await assert.rejects(
    ensureSystemPermissions({}, null, ["system.permissions"]),
    error => error instanceof TypeError
  );
  await assert.rejects(
    ensureSystemPermissions({ policy: { ensure: async () => ({ status: "granted" }) } },
      { appId: "com.system.test", uid: "system" }, [""]),
    error => error instanceof TypeError
  );
});
