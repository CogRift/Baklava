import test from "node:test";
import assert from "node:assert/strict";
import { createKernelHarness } from "../modules/kernel-mock.js";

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

test("dangerous Priv-app root and unsandboxed capabilities require explicit user approval", async () => {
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

  const direct = kernel.createSession({
    appId: manifest.id,
    uid: "system",
    sandboxMode: "off",
    authorizer: app,
    rootConfirmed: true
  });
  assert.equal(direct.sandboxMode, "off");
  assert.equal(direct.isPrivApp, true);
});
