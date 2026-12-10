import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createPermissionScope } from "../test-apps/com.baklava.permission-center/code/permissions.js";

async function installUserApp(env, appId, requested = [], ownerUid = "alice") {
  const file = await createDemoBap(env.systemServices, { id: appId, name: appId, requested });
  return env.core.installer.install(file, true, { mode: "isolation", distribution: "user", ownerUid });
}

test("screen embedding permission is exact to one target application and activity", async () => {
  const env = createPrototypeEnvironment();
  await installUserApp(env, "com.consumer", ["application.screen.embed"]);
  await installUserApp(env, "com.publisher");
  const session = env.kernel.createSession({ appId: "com.consumer", uid: "alice", packageDistribution: "user" });
  const scope = { targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "alice", activityId: "details" };
  const request = env.core.policy.request(session, "application.screen.embed", scope);
  assert.equal(request.status, "pending");
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", scope), true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", {
    targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "alice", activityId: "main"
  }), false);
  assert.equal(env.core.policy.check(session, "application.screen.embed", {
    targetAppId: "com.other", targetDistribution: "user", targetOwnerUid: "alice", activityId: "details"
  }), false);
});

test("screen embedding grants reject missing, wildcard and path-like targets", async () => {
  const env = createPrototypeEnvironment();
  await installUserApp(env, "com.consumer.invalid", ["application.screen.embed"]);
  const session = env.kernel.createSession({ appId: "com.consumer.invalid", uid: "alice", packageDistribution: "user" });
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
    mode: "elevated", distribution: "user", ownerUid: "local", privilegeLevel: "privileged", privilegeConfirmed: true
  });
  assert.equal(installed.autoGrantedCapabilities.includes("application.screen.embed"), false);
  const session = env.kernel.createSession({
    appId: "com.consumer.embed", uid: "local", packageDistribution: "user", sandboxMode: "standard"
  });
  await installUserApp(env, "com.publisher", [], "local");
  const exactScope = { targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "local", activityId: "details" };
  assert.equal(env.core.policy.check(session, "application.screen.embed", exactScope), false);
  const request = env.core.policy.request(session, "application.screen.embed", exactScope);
  assert.equal(request.status, "pending");
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", exactScope), true);
  assert.equal(env.core.policy.check(session, "application.screen.embed", {
    targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "local", activityId: "private"
  }), false);
});


test("Permission Center builds an exact target app and Activity scope for screen embedding", () => {
  assert.deepEqual(createPermissionScope("application.screen.embed", {
    targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "local", activityId: "details"
  }), { targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "local", activityId: "details" });
  assert.throws(() => createPermissionScope("application.screen.embed", {
    targetAppId: "com.publisher", targetDistribution: "user", targetOwnerUid: "local", activityId: "../main"
  }), /exact target package identity/);
  assert.throws(() => createPermissionScope("application.screen.embed", {
    targetAppId: "", targetDistribution: "user", targetOwnerUid: "local", activityId: "main"
  }), /exact target package identity/);
});
