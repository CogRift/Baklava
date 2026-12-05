import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createPermissionScope } from "../test-apps/com.baklava.permission-center/code/permissions.js";

test("screen embedding permission is exact to one target application and activity", async () => {
  const env = createPrototypeEnvironment();
  const session = env.kernel.createSession({ appId: "com.consumer", uid: "alice" });
  const scope = { targetAppId: "com.publisher", activityId: "details" };
  const request = env.core.policy.request(session, "application.screen.embed", scope);
  assert.equal(request.status, "pending");
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", scope), true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", {
    targetAppId: "com.publisher", activityId: "main"
  }), false);
  assert.equal(env.core.policy.check(session, "application.screen.embed", {
    targetAppId: "com.other", activityId: "details"
  }), false);
});

test("screen embedding grants reject missing, wildcard and path-like targets", async () => {
  const env = createPrototypeEnvironment();
  const session = env.kernel.createSession({ appId: "com.consumer.invalid", uid: "alice" });
  for (const scope of [
    {},
    { targetAppId: "*", activityId: "details" },
    { targetAppId: "com.publisher", activityId: "../main" },
    { targetAppId: "com.publisher", activityId: "details", all: true }
  ]) {
    assert.throws(() => env.core.policy.request(session, "application.screen.embed", scope),
      error => ["EINVAL", "EACCES"].includes(error.code));
  }
});

test("elevated installation never auto-grants a global screen embedding permission", async () => {
  const env = createPrototypeEnvironment();
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "com.consumer.embed",
    name: "Embedding Consumer",
    version: "1.0.0",
    requested: ["application.screen.embed"]
  });
  const installed = await env.core.installer.install(file, true, {
    mode: "elevated", target: "apps", privilegeConfirmed: true
  });
  assert.equal(installed.autoGrantedCapabilities.includes("application.screen.embed"), false);
  const session = env.kernel.createSession({
    appId: "com.consumer.embed", uid: "local", sandboxMode: "standard"
  });
  const exactScope = { targetAppId: "com.publisher", activityId: "details" };
  assert.equal(env.core.policy.check(session, "application.screen.embed", exactScope), false);
  const request = env.core.policy.request(session, "application.screen.embed", exactScope);
  assert.equal(request.status, "pending");
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", exactScope), true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", {
    targetAppId: "com.publisher", activityId: "private"
  }), false);
});


test("Permission Center builds an exact target app and Activity scope for screen embedding", () => {
  assert.deepEqual(createPermissionScope("application.screen.embed", {
    targetAppId: "com.publisher", activityId: "details"
  }), { targetAppId: "com.publisher", activityId: "details" });
  assert.throws(() => createPermissionScope("application.screen.embed", {
    targetAppId: "com.publisher", activityId: "../main"
  }), /exact target app ID and activity ID/);
  assert.throws(() => createPermissionScope("application.screen.embed", {
    targetAppId: "", activityId: "main"
  }), /exact target app ID and activity ID/);
});
