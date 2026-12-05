import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";

test("read-only app inventory is delegated to the trusted manager and keeps fake records virtual", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const managerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.app-manager");
  assert.ok(managerManifest);
  const managerSession = env.kernel.createSession({
    appId: managerManifest.id, uid: "system", sandboxMode: "strict"
  });
  for (const capability of managerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(managerSession, capability);
  }
  const dispose = await startAppManagerService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });
  try {
    await env.core.installer.install(await createDemoBap(env.systemServices, {
      id: "inventory.viewer",
      name: "Inventory Viewer",
      requested: ["system.app-inventory.read"]
    }), true, { mode: "isolation", distribution: "user", privilegeLevel: "privileged", ownerUid: "alice" });
    const viewer = env.kernel.createSession({ appId: "inventory.viewer", uid: "alice" });
    assert.equal(viewer.isPrivApp, true);

    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "list"
    }), error => error.code === "EACCES");

    await env.systemServices.setAppPermission(
      "inventory.viewer", "system.app-inventory.read", true, {}, "alice"
    );
    const inventory = await env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "list",
      offset: 0,
      limit: 48,
      synthetic: [{ id: "mock.notes", name: "Mock Notes", version: "0.0.1" }]
    });
    assert.ok(inventory.items.some(item => item.id === "inventory.viewer" && item.synthetic === false));
    const mock = inventory.items.find(item => item.id === "mock.notes");
    assert.deepEqual({
      id: mock.id, name: mock.name, namespace: mock.namespace,
      state: mock.state, synthetic: mock.synthetic
    }, {
      id: "mock.notes", name: "Mock Notes", namespace: "mock",
      state: "synthetic", synthetic: true
    });

    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "list", synthetic: [{ id: "inventory.viewer", name: "Shadow", version: "1" }]
    }), error => error.code === "EINVAL");
    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "list", synthetic: [{ id: "real.app", name: "Not mock", version: "1" }]
    }), error => error.code === "EINVAL");
    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-manager", {
      action: "list"
    }), error => error.code === "EACCES");
    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "install"
    }), error => error.code === "EINVAL");
  } finally {
    await dispose();
  }
});
