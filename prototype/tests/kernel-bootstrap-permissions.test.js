import test from "node:test";
import assert from "node:assert/strict";
import { createKernelHarness } from "../modules/kernel-mock.js";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createCore } from "../core.js";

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

test("Priv-app UI permissions are not automatically granted merely because they are in the base image", () => {
  const { kernel, systemServices } = createKernelHarness();
  const editor = kernel.createSession({
    appId: "com.system.dynarouter.ui", uid: "system", sandboxMode: "strict"
  });

  assert.equal(kernel.hasGrant(editor, "system-api.dynarouter.read"), false);
  assert.equal(kernel.hasGrant(editor, "system-api.dynarouter.edit"), false);
  assert.throws(
    () => systemServices.grantCritical(editor, "system-api.dynarouter.edit"),
    error => error?.code === "EACCES"
  );

  const permissions = kernel.createSession({
    appId: "com.system.permissions", uid: "system", sandboxMode: "strict"
  });
  systemServices.grantCritical(permissions, "system.permissions");
  assert.equal(kernel.hasGrant(permissions, "system.permissions"), true);
});

test("dangerous root/system execution requires an explicit install-mode confirmation", async () => {
  // A permission grant alone is insufficient to bypass the sandbox.
  const manifest = {
    id: "com.example.root-tools",
    name: "Root Tools",
    version: "1.0.0",
    requested: ["system-api.root.console", "system-api.execution.unsandboxed"],
    bootstrapCapabilities: [],
    namespace: "priv-app",
    baseImage: true
  };
  const { kernel, permissionsUI } = createKernelHarness({
    privilegedAppManifests: [manifest]
  });
  const app = kernel.createSession({
    appId: manifest.id, uid: "system", sandboxMode: "strict"
  });
  const rootRequest = kernel.requestGrant(app, "system-api.root.console");
  const unsandboxedRequest = kernel.requestGrant(app, "system-api.execution.unsandboxed");
  assert.equal(rootRequest.status, "pending");
  assert.equal(unsandboxedRequest.status, "pending");
  assert.equal(kernel.hasGrant(app, "system-api.root.console"), false);
  assert.equal(kernel.hasGrant(app, "system-api.execution.unsandboxed"), false);
  await permissionsUI.decide(rootRequest.requestId, true);
  await permissionsUI.decide(unsandboxedRequest.requestId, true);
  assert.equal(kernel.hasGrant(app, "system-api.root.console"), true);
  assert.equal(kernel.hasGrant(app, "system-api.execution.unsandboxed"), true);
  assert.throws(() => kernel.createSession({
    appId: manifest.id, uid: "system", sandboxMode: "off",
    authorizer: app, rootConfirmed: true
  }), error => error.code === "EACCES",
  "user grants do not substitute for explicit system-mode installation");

  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const rootPackage = await createDemoBap(env.systemServices, {
    id: "com.example.root-install", name: "Root Install", requested: []
  });
  await assert.rejects(
    env.core.installer.install(rootPackage, true, { mode: "root", target: "priv-app" }),
    error => error.code === "EACCES"
  );
  const rootInstalled = await env.core.installer.install(rootPackage, true, {
    mode: "root", target: "priv-app", privilegeConfirmed: true
  });
  assert.deepEqual(rootInstalled.autoGrantedCapabilities, ["system-api.root.console"]);
  const rootSession = env.kernel.createSession({
    appId: rootInstalled.id, uid: "local"
  });
  assert.equal(rootSession.sandboxMode, "root");
  assert.equal(env.kernel.hasGrant(rootSession, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(rootSession, "system-api.execution.unsandboxed"), false);

  assert.equal(createApplicationApi(env.core, {
    appId: rootInstalled.id, session: rootSession
  }).rootConsole, undefined,
  "even a root-profile BAP must not receive a host-realm execution method");
  await assert.rejects(
    env.core.rootConsole.execute(rootSession, "return 1;"),
    error => error.code === "EACCES",
    "only the dedicated trusted host-side Root Console app may invoke execution"
  );

  const consoleSession = env.kernel.createSession({
    appId: "com.system.root-console", uid: "system", sandboxMode: "strict"
  });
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
  await assert.rejects(
    env.core.rootConsole.execute(consoleSession, "throw new Error('failed-root-console-command');"),
    error => error.message === "failed-root-console-command"
  );
  const consoleEvents = env.kernel.audit.filter(event =>
    event.appId === "com.system.root-console" && ["root.console.execute", "root.console.result"].includes(event.type)
  );
  assert.equal(consoleEvents.filter(event => event.type === "root.console.execute").length, 2);
  assert.equal(consoleEvents.filter(event => event.type === "root.console.result").length, 2);
  assert.equal(consoleEvents[0].detail.bytes > 0, true);
  assert.match(consoleEvents[0].detail.sourceHash, /^[a-f0-9]{64}$/);
  assert.equal(consoleEvents.some(event => JSON.stringify(event).includes(privateMarker)), false,
    "the audit journal records command digests, never source text");
  assert.equal(consoleEvents.at(-1).detail.ok, false);

  const isolatedSession = env.kernel.createSession({ appId: "ordinary.root-console", uid: "local" });
  await assert.rejects(
    env.core.rootConsole.execute(isolatedSession, "return 1;"),
    error => error.code === "EACCES"
  );
  const oversizedUtf8Source = "return '" + "é".repeat(40000) + "';";
  await assert.rejects(
    env.core.rootConsole.execute(consoleSession, oversizedUtf8Source),
    error => error.code === "EFBIG",
    "UTF-8 bytes, not JavaScript character count, enforce the 64 KiB command limit"
  );

  const systemPackage = await createDemoBap(env.systemServices, {
    id: "com.example.system-install", name: "System Install", requested: []
  });
  await assert.rejects(
    env.core.installer.install(systemPackage, true, { mode: "system", target: "priv-app" }),
    error => error.code === "EACCES"
  );
  const systemInstalled = await env.core.installer.install(systemPackage, true, {
    mode: "system", target: "priv-app", privilegeConfirmed: true
  });
  assert.ok(systemInstalled.autoGrantedCapabilities.includes("system-api.root.console"));
  assert.ok(systemInstalled.autoGrantedCapabilities.includes("system-api.execution.unsandboxed"));
  const authorizer = env.kernel.createSession({
    appId: systemInstalled.id, uid: "local", asAuthorizer: true
  });
  assert.equal(authorizer.sandboxMode, "standard");
  assert.equal(env.kernel.hasGrant(authorizer, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(authorizer, "system-api.execution.unsandboxed"), true);
  const direct = env.kernel.createSession({
    appId: systemInstalled.id, uid: "local", sandboxMode: "off",
    authorizer, rootConfirmed: true
  });
  assert.equal(direct.sandboxMode, "off");
  assert.equal(direct.isPrivApp, true);
  assert.throws(() => env.kernel.createSession({
    appId: systemInstalled.id, uid: "another-user", sandboxMode: "off",
    authorizer, rootConfirmed: true
  }), error => error.code === "EACCES");
});
