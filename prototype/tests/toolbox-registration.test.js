import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { SYSTEM_PACKAGE_MANIFESTS } from "../modules/system-package-manifests.js";

function definitions(count, prefix = "generated") {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${String(index).padStart(2, "0")}`,
    label: `Generated node ${index + 1}`,
    kind: "constant",
    inputs: [],
    outputs: [{ id: "value", type: "Any" }]
  }));
}

test("Toolbox registration grants up to ten nodes by the safe bootstrap right and gates bulk registration", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.dynarouter.ui");
  const session = env.kernel.createSession({
    appId: manifest.id, uid: "system", sandboxMode: "strict"
  });
  for (const capability of manifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(session, capability);
  }

  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.edit"), false);
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register"), false);
  const initialNodes = env.router.toolboxNodes(session);
  assert.deepEqual(initialNodes.filter(node => node.owner !== "kernel"), []);
  assert.ok(initialNodes.some(node => node.localId === "system.device.camera.capture"));
  assert.ok(initialNodes.some(node => node.localId === "system.device.location.read"));
  assert.ok(initialNodes.some(node => node.localId === "system.filesystem.read"));
  const appNodes = () => env.router.toolboxNodes(session).filter(node => node.owner !== "kernel");

  const first = await env.router.registerToolboxNodes(session, definitions(10));
  assert.equal(first.status, "registered");
  assert.equal(first.count, 10);
  assert.equal(appNodes().length, 10);
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register"), false);

  await assert.rejects(
    env.router.registerToolboxNodes(session, [{ id: "x", label: "Invalid short ID", kind: "constant" }]),
    error => error.code === "EINVAL"
  );
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register"), false,
    "invalid descriptors must be rejected before any broader permission is requested");

  const commitsBeforePending = env.kernel.audit.filter(event =>
    event.type === "operation.commit" && event.detail.capability === "system-api.dynarouter.node.register"
  ).length;
  const pending = await env.router.registerToolboxNodes(session, definitions(1, "bulk"));
  assert.equal(pending.status, "pending");
  assert.equal(pending.requiredCapability, "system-api.dynarouter.nodes.bulk-register");
  assert.equal(pending.requestedCount, 11);
  assert.equal(appNodes().length, 10,
    "nothing is registered before the user's explicit bulk approval");
  assert.equal(env.kernel.audit.filter(event =>
    event.type === "operation.commit" && event.detail.capability === "system-api.dynarouter.node.register"
  ).length, commitsBeforePending,
  "a pending permission request must not create a false commit audit event");

  await env.permissionsUI.decide(pending.requestId, true);
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.nodes.bulk-register"), true);
  const second = await env.router.registerToolboxNodes(session, definitions(1, "bulk"));
  assert.equal(second.status, "registered");
  assert.equal(appNodes().length, 11);
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.edit"), false,
    "Toolbox registration does not grant permission to edit the applied system graph");
});

test("Toolbox registration remains deny-by-default for applications without the small-node grant", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const app = env.kernel.createSession({ appId: "untrusted.toolbox", uid: "local" });
  await assert.rejects(
    Promise.resolve().then(() => env.router.toolboxNodes(app)),
    error => error.code === "EACCES"
  );
});


test("Toolbox registration preserves validated functional category metadata", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const manifest = SYSTEM_PACKAGE_MANIFESTS.find(item => item.id === "com.system.dynarouter.ui");
  const session = env.kernel.createSession({
    appId: manifest.id, uid: "system", sandboxMode: "strict"
  });
  for (const capability of manifest.bootstrapCapabilities) {
    env.systemServices.grantCritical(session, capability);
  }

  await env.router.registerToolboxNodes(session, [{
    id: "storage-file-reader",
    label: "File reader",
    kind: "registered",
    category: "Application",
    toolboxCategory: "storage",
    schemaLevel: "isolation",
    inputs: [],
    outputs: [{ id: "content", type: "String" }]
  }]);
  const registered = env.router.toolboxNodes(session).find(node =>
    node.localId === "storage-file-reader"
  );
  assert.equal(registered?.toolboxCategory, "storage");

  await assert.rejects(
    env.router.registerToolboxNodes(session, [{
      id: "invalid-category-node",
      label: "Invalid category",
      kind: "registered",
      toolboxCategory: "kernel-internals",
      schemaLevel: "isolation",
      inputs: [],
      outputs: []
    }]),
    error => error.code === "EINVAL"
  );
});
