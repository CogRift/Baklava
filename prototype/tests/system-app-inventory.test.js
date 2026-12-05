import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";
import { getPermissionMockOptions } from "../modules/permission-mock-data.js";
import { createApplicationApi } from "../modules/application-api.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";

const CAPABILITY = "system.app-inventory.read";

test("ordinary apps can request read-only inventory and choose a Kernel-owned mock dataset", async () => {
  const managerManifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.app-manager");
  assert.ok(managerManifest);
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [managerManifest] });
  await env.ready;
  const managerSession = env.kernel.createSession({
    appId: managerManifest.id, uid: "system", sandboxMode: "strict"
  });
  for (const capability of managerManifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(managerSession, capability);
  }
  let dispose = null;
  let managerStarts = 0;
  const ensureSystemService = async appId => {
    assert.equal(appId, "com.system.app-manager");
    if (!dispose) {
      managerStarts += 1;
      dispose = await startAppManagerService({
        core: env.core, session: managerSession, systemServices: env.systemServices
      });
    }
    return managerSession;
  };
  try {
    const file = await createDemoBap(env.systemServices, {
      id: "inventory.viewer", name: "Inventory Viewer", requested: [CAPABILITY]
    });
    const installed = await env.core.installer.install(file, true, {
      mode: "isolation", distribution: "user", privilegeLevel: "normal", ownerUid: "alice"
    });
    assert.equal(installed.privilegeLevel, "normal");
    assert.deepEqual(installed.requested, [CAPABILITY]);

    const viewer = env.kernel.createSession({ appId: installed.id, uid: "alice" });
    assert.equal(viewer.isPrivApp, false, "the inventory permission must not elevate the package");
    const api = createApplicationApi(env.core, {
      appId: installed.id,
      requestedCapabilities: [CAPABILITY],
      ensureSystemService
    });
    await assert.rejects(api.apps.list(viewer), error => error.code === "EACCES");
    assert.equal(managerStarts, 0,
      "an app without the permission must not trigger lazy startup of the provider");

    const pending = env.kernel.requestGrant(viewer, CAPABILITY);
    assert.equal(pending.status, "pending", "Normal apps must enter the trusted permission prompt");
    const options = getPermissionMockOptions(CAPABILITY, "ru");
    assert.deepEqual(options.map(item => item.id), ["apps.sample", "apps.development", "apps.empty"]);
    await env.systemServices.decidePermission(pending.requestId, true, {
      mode: "mock", mockId: "apps.sample"
    });
    assert.equal(env.core.policy.check(viewer, CAPABILITY, {
      mode: "mock", mockId: "apps.sample"
    }), true);

    const firstPage = await api.apps.list(viewer, { offset: 0, limit: 2 });
    assert.equal(managerStarts, 1,
      "the first authorized inventory request must start the lazy App Manager provider");
    assert.equal(firstPage.total, 4);
    assert.equal(firstPage.items.length, 2);
    assert.ok(firstPage.items.every(item => item.synthetic && item.distribution === "synthetic"));
    assert.equal(firstPage.items.some(item => item.id === installed.id), false,
      "mock mode must not disclose real installed packages");
    const secondPage = await api.apps.list(viewer, { offset: firstPage.nextOffset, limit: 2 });
    assert.equal(managerStarts, 1, "subsequent inventory requests must reuse the started provider");
    assert.equal(secondPage.total, 4);
    assert.equal(secondPage.items.length, 2);
    assert.deepEqual([...firstPage.items, ...secondPage.items].map(item => item.id), [
      "mock.notes", "mock.gallery", "mock.music", "mock.weather"
    ]);

    await env.systemServices.setAppPermission(installed.id, CAPABILITY, true, {
      mode: "mock", mockId: "apps.empty"
    }, "alice", "user");
    const emptyFixture = await api.apps.list(viewer);
    assert.deepEqual(emptyFixture, { items: [], total: 0, offset: 0, nextOffset: 0, limit: 48 });

    await env.systemServices.setAppPermission(installed.id, CAPABILITY, true, {}, "alice", "user");
    const realInventory = await api.apps.list(viewer);
    assert.ok(realInventory.items.some(item => item.id === installed.id && item.synthetic === false));
    assert.equal(realInventory.items.some(item => item.id.startsWith("mock.")), false,
      "real mode must not include any synthetic fixture rows");

    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "list", synthetic: [{ id: "mock.injected", name: "Caller supplied" }]
    }), error => error.code === "EINVAL");

    const collisionFile = await createDemoBap(env.systemServices, {
      id: "mock.notes", name: "Real package using a mock fixture ID"
    });
    await env.core.installer.install(collisionFile, true, {
      mode: "isolation", distribution: "user", privilegeLevel: "normal", ownerUid: "alice"
    });
    await env.systemServices.setAppPermission(installed.id, CAPABILITY, true, {
      mode: "mock", mockId: "apps.sample"
    }, "alice", "user");
    await assert.rejects(api.apps.list(viewer), error => error.code === "EEXIST",
    "Kernel-owned mock IDs must not shadow a real installed package ID");
    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-manager", {
      action: "list"
    }), error => error.code === "EACCES");
    await assert.rejects(env.core.kernel.router.process(viewer, "system.app-inventory", {
      action: "install"
    }), error => error.code === "EINVAL");
  } finally {
    await dispose?.();
  }
});
