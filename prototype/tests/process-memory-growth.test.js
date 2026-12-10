import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";

const MiB = 1024 * 1024;
const baseLimits = {
  memoryBytes: MiB,
  renderMemoryBytes: 256 * 1024,
  cpuBudgetMsPerSecond: 5,
  maxDepth: 1
};

async function createFullProcess(appId) {
  const env = createPrototypeEnvironment({ documentRef: null, rtosWorkerCtor: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: appId,
    name: "Process Memory Growth Test",
    requested: []
  });
  await env.core.installer.install(file, true);
  const session = env.kernel.createSession({
    appId,
    uid: "local",
    sandboxMode: "strict",
    resourceLimits: baseLimits
  });
  const base = await env.systemServices.processReserveMemory(session, MiB, "base-quota");
  return { env, session, base };
}

async function waitForMemoryPrompt(systemServices) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const item = systemServices.pendingPermissionRequests().find(
      request => request.capability === "process.memory.grow"
    );
    if (item) return item;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Kernel did not publish the memory-growth request");
}

function observe(promise) {
  return promise.then(value => ({ value }), error => ({ error }));
}

test("memory growth once is bound to one allocation and revoked on release", async () => {
  const { env, session, base } = await createFullProcess("test.memory.once");
  const pending = observe(env.systemServices.processReserveMemory(
    session, 128 * 1024, "once-growth"
  ));
  const request = await waitForMemoryPrompt(env.systemServices);

  assert.equal(request.appId, session.appId);
  assert.equal(request.capability, "process.memory.grow");
  assert.equal(request.scope.bytes, 128 * 1024);
  assert.equal(request.scope.processId, session.processId);

  const decision = await env.systemServices.decideMemoryGrowth(request.requestId, "once");
  assert.equal(decision.status, "granted");
  const { value, error } = await pending;
  assert.equal(error, undefined);
  assert.equal(value.temporaryGrowthBytes, 128 * 1024);

  const beforeRelease = await env.systemServices.processStatus(session);
  assert.equal(beforeRelease.resources.memoryBytes, MiB);
  assert.equal(beforeRelease.memory.temporaryGrowthBytes, 128 * 1024);

  await env.systemServices.processReleaseMemory(session, value.allocationId);
  const afterRelease = await env.systemServices.processStatus(session);
  assert.equal(afterRelease.memory.temporaryGrowthBytes, 0);
  assert.equal(afterRelease.resources.memoryBytes, MiB);
  await env.systemServices.processReleaseMemory(session, base.allocationId);
});

test("memory growth always persists as an app-scoped quota for future processes", async () => {
  const { env, session, base } = await createFullProcess("test.memory.always");
  const pending = observe(env.systemServices.processReserveMemory(
    session, 256 * 1024, "always-growth"
  ));
  const request = await waitForMemoryPrompt(env.systemServices);

  const decision = await env.systemServices.decideMemoryGrowth(request.requestId, "always");
  assert.equal(decision.status, "granted");
  const { value, error } = await pending;
  assert.equal(error, undefined);
  assert.equal(value.temporaryGrowthBytes, 0);

  const increased = await env.systemServices.processStatus(session);
  assert.equal(increased.resources.memoryBytes, MiB + 256 * 1024);

  const nextSession = env.kernel.createSession({
    appId: session.appId,
    uid: session.uid,
    sandboxMode: "strict",
    resourceLimits: baseLimits
  });
  const inheritedGrant = await env.systemServices.processStatus(nextSession);
  assert.equal(inheritedGrant.resources.memoryBytes, MiB + 256 * 1024);

  await env.systemServices.processReleaseMemory(session, value.allocationId);
  await env.systemServices.processReleaseMemory(session, base.allocationId);
});

test("denied memory growth rejects the allocation without changing quota or usage", async () => {
  const { env, session, base } = await createFullProcess("test.memory.deny");
  const pending = observe(env.systemServices.processReserveMemory(
    session, 64 * 1024, "denied-growth"
  ));
  const request = await waitForMemoryPrompt(env.systemServices);

  const decision = await env.systemServices.decideMemoryGrowth(request.requestId, "deny");
  assert.equal(decision.status, "denied");
  const { value, error } = await pending;
  assert.equal(value, undefined);
  assert.equal(error?.code, "EACCES");

  const status = await env.systemServices.processStatus(session);
  assert.equal(status.resources.memoryBytes, MiB);
  assert.equal(status.memory.usedBytes, MiB);
  assert.equal(status.memory.temporaryGrowthBytes, 0);
  await env.systemServices.processReleaseMemory(session, base.allocationId);
});
