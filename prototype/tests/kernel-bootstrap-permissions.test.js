import test from "node:test";
import assert from "node:assert/strict";
import { createKernelHarness } from "../modules/kernel-mock.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createCore } from "../runtime/core.js";
import { startSignedSystemProcess } from "./helpers/system-packages.js";

test("Kernel owns a non-application principal with narrowly bootstrapped capabilities", () => {
  const { kernel, systemServices } = createKernelHarness();
  const kernelPrincipal = systemServices.createKernelSession();

  assert.equal(kernelPrincipal.appId, "kernel");
  assert.equal(kernelPrincipal.uid, "system");
  assert.equal(kernelPrincipal.isPrivApp, false);
  assert.equal(kernel.listInstalledApps().some(app => app.id === "kernel"), false);
  systemServices.grantKernelCapability(kernelPrincipal, "system-api.dynarouter.edit");
  assert.equal(kernel.hasGrant(kernelPrincipal, "system-api.dynarouter.edit"), true);

  assert.throws(
    () => systemServices.grantKernelCapability(kernel.createSession({
      appId: "com.example.app", uid: "local", sandboxMode: "strict"
    }), "system-api.dynarouter.edit"),
    error => error?.code === "EACCES"
  );
  assert.throws(
    () => systemServices.grantKernelCapability(kernelPrincipal, "system-api.execution.unsandboxed"),
    error => error?.code === "EACCES"
  );
});

test("signed base-image UI receives only the explicitly declared bootstrap capabilities", async () => {
  const env = createPrototypeEnvironment();
  await env.ready;
  const editor = await startSignedSystemProcess(env, "com.system.dynarouter.ui");

  assert.equal(env.kernel.hasGrant(editor, "system-api.dynarouter.read"), true,
    "the signed manifest explicitly declares this safe bootstrap capability");
  assert.equal(env.kernel.hasGrant(editor, "system-api.dynarouter.edit"), false,
    "being a base-image UI does not automatically grant edit access");
  assert.throws(() => env.systemServices.grantCritical(editor, "system-api.dynarouter.edit"),
    error => error?.code === "EACCES");

  const permissions = await startSignedSystemProcess(env, "com.system.permissions");
  assert.equal(env.kernel.hasGrant(permissions, "system.permissions"), true);
});

test("dangerous Root and System execution require the matching confirmed install profile", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;

  // User consent alone can grant requested permissions, but cannot turn an
  // Isolation package into a host-realm unsandboxed process.
  const ordinaryPackage = await createDemoBap(env.systemServices, {
    id: "com.example.root-tools",
    name: "Root Tools",
    requested: ["system-api.root.console", "system-api.execution.unsandboxed"]
  });
  await env.core.installer.install(ordinaryPackage, true, {
    mode: "isolation", distribution: "user", ownerUid: "local",
    privilegeLevel: "root", privilegeConfirmed: true
  });
  const isolated = env.kernel.createSession({
    appId: "com.example.root-tools", uid: "local", packageDistribution: "user", sandboxMode: "strict"
  });
  const rootRequest = env.kernel.requestGrant(isolated, "system-api.root.console");
  const unsandboxedRequest = env.kernel.requestGrant(isolated, "system-api.execution.unsandboxed");
  assert.equal(rootRequest.status, "pending");
  assert.equal(unsandboxedRequest.status, "pending");
  await env.permissionsUI.decide(rootRequest.requestId, true);
  await env.permissionsUI.decide(unsandboxedRequest.requestId, true);
  assert.equal(env.kernel.hasGrant(isolated, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(isolated, "system-api.execution.unsandboxed"), true);
  assert.throws(() => env.kernel.createSession({
    appId: isolated.appId, uid: isolated.uid, packageDistribution: "user", sandboxMode: "off",
    authorizer: isolated, rootConfirmed: true
  }), error => error.code === "EACCES",
  "user grants do not substitute for the Root/System install profile");

  const rootPackage = await createDemoBap(env.systemServices, {
    id: "com.example.root-install", name: "Root Install", requested: []
  });
  await assert.rejects(env.core.installer.install(rootPackage, true, {
    mode: "root", distribution: "user", ownerUid: "local", privilegeLevel: "root"
  }), error => error.code === "EACCES");
  const rootInstalled = await env.core.installer.install(rootPackage, true, {
    mode: "root", distribution: "user", ownerUid: "local",
    privilegeLevel: "root", privilegeConfirmed: true
  });
  assert.deepEqual(rootInstalled.autoGrantedCapabilities, ["system-api.root.console", "input.events"]);
  const rootSession = env.kernel.createSession({
    appId: rootInstalled.id, uid: "local", packageDistribution: "user"
  });
  assert.equal(rootSession.sandboxMode, "root");
  assert.equal(env.kernel.hasGrant(rootSession, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(rootSession, "input.events"), true,
    "Root profile retains the baseline input stream only inside its own app window");
  assert.equal(env.kernel.hasGrant(rootSession, "system-api.execution.unsandboxed"), false);
  assert.equal(createApplicationApi(env.core, {
    appId: rootInstalled.id, session: rootSession
  }).rootConsole, undefined);
  await assert.rejects(env.core.rootConsole.execute(rootSession, "return 1;"),
    error => error.code === "EACCES");

  // Root Console is a real signed System BAP, not a synthetic UID=system
  // process. Its manifest deliberately does not bootstrap the console grant.
  const consoleSession = await startSignedSystemProcess(env, "com.system.root-console");
  assert.equal(env.kernel.hasGrant(consoleSession, "system-api.root.console"), false);
  const consoleRequest = await env.core.policy.request(consoleSession, "system-api.root.console");
  assert.equal(consoleRequest.status, "pending");
  await env.permissionsUI.decide(consoleRequest.requestId, true);
  assert.equal(env.kernel.hasGrant(consoleSession, "system-api.root.console"), true);

  const blockedCore = createCore({
    kernel: env.kernel,
    modules: env.modules,
    cryptoProvider: globalThis.crypto,
    auditRootConsole: async () => { throw Object.assign(new Error("simulated durable audit failure"), { code: "EIO" }); }
  });
  const auditFailureMarker = "__baklavaRootConsoleMustNotExecute";
  delete globalThis[auditFailureMarker];
  await assert.rejects(
    blockedCore.rootConsole.execute(consoleSession, `globalThis.${auditFailureMarker}=true;`),
    error => error.code === "EIO"
  );
  assert.equal(globalThis[auditFailureMarker], undefined,
    "host-realm source must not execute before the pre-execution audit barrier succeeds");

  const privateMarker = "root-console-source-must-not-enter-the-audit";
  assert.equal(await env.core.rootConsole.execute(consoleSession,
    `return ${JSON.stringify(privateMarker)};`), privateMarker);
  await assert.rejects(env.core.rootConsole.execute(consoleSession,
    "throw new Error('failed-root-console-command');"),
  error => error.message === "failed-root-console-command");
  const consoleEvents = env.kernel.audit.filter(event =>
    event.appId === "com.system.root-console" && ["root.console.execute", "root.console.result"].includes(event.type)
  );
  assert.equal(consoleEvents.filter(event => event.type === "root.console.execute").length, 2);
  assert.equal(consoleEvents.filter(event => event.type === "root.console.result").length, 2);
  assert.equal(consoleEvents[0].detail.bytes > 0, true);
  assert.match(consoleEvents[0].detail.sourceHash, /^[a-f0-9]{64}$/);
  assert.equal(consoleEvents.some(event => JSON.stringify(event).includes(privateMarker)), false);
  assert.equal(consoleEvents.at(-1).detail.ok, false);

  const isolatedSession = env.kernel.createSession({
    appId: "com.example.root-tools", uid: "local", packageDistribution: "user"
  });
  await assert.rejects(env.core.rootConsole.execute(isolatedSession, "return 1;"),
    error => error.code === "EACCES");
  const oversizedUtf8Source = "return '" + "é".repeat(40000) + "';";
  await assert.rejects(env.core.rootConsole.execute(consoleSession, oversizedUtf8Source),
    error => error.code === "EFBIG");

  const systemPackage = await createDemoBap(env.systemServices, {
    id: "com.example.system-install", name: "System Install", requested: []
  });
  await assert.rejects(env.core.installer.install(systemPackage, true, {
    mode: "system", distribution: "system", privilegeLevel: "root"
  }), error => error.code === "EACCES");
  const systemInstalled = await env.core.installer.install(systemPackage, true, {
    mode: "system", distribution: "system", privilegeLevel: "root", privilegeConfirmed: true
  });
  assert.ok(systemInstalled.autoGrantedCapabilities.includes("system-api.root.console"));
  assert.ok(systemInstalled.autoGrantedCapabilities.includes("system-api.execution.unsandboxed"));
  const authorizer = env.kernel.createSession({
    appId: systemInstalled.id, uid: "system", packageDistribution: "system",
    sandboxMode: "standard", asAuthorizer: true
  });
  assert.equal(authorizer.sandboxMode, "standard");
  const direct = env.kernel.createSession({
    appId: systemInstalled.id, uid: "system", packageDistribution: "system",
    sandboxMode: "off", authorizer, rootConfirmed: true
  });
  assert.equal(direct.sandboxMode, "off");
  assert.equal(direct.packageDistribution, "system");
  assert.throws(() => env.kernel.createSession({
    appId: systemInstalled.id, uid: "another-user", packageDistribution: "system", sandboxMode: "off",
    authorizer, rootConfirmed: true
  }), error => error.code === "EACCES");
});
