import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { DEFAULT_INSTALL_PERMISSION_IDS } from "../modules/permissions-catalog.js";

async function packageFor(env, id, requested) {
  return createDemoBap(env.systemServices, {
    id,
    name: id,
    requested
  });
}

test("quarantine is the default profile and persists its sealed emulated-FS isolation profile with safe defaults", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const file = await packageFor(env, "profiles.quarantine", [...DEFAULT_INSTALL_PERMISSION_IDS]);
  const app = await env.core.installer.install(file, true);

  assert.equal(app.installMode, "quarantine");
  assert.equal(app.installTarget, "apps");
  assert.equal(app.namespace, "apps");
  assert.deepEqual(app.autoGrantedCapabilities, [...DEFAULT_INSTALL_PERMISSION_IDS]);
  assert.equal(app.quarantineProfile.schema, "quarantine-profile-v1");
  assert.equal(app.quarantineProfile.filesystem, "emulated-app-private");
  assert.equal(app.quarantineProfile.executionBoundary, "sandboxed");
  assert.ok(Array.isArray(app.quarantineProfile.systemModuleCopies));

  const session = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(session.sandboxMode, "strict");
  for (const capability of DEFAULT_INSTALL_PERMISSION_IDS) {
    assert.equal(env.kernel.hasGrant(session, capability), true, capability + " should be granted");
  }

  const meta = await storage.get("apps/" + app.id + "/meta");
  assert.equal(meta.installMode, "quarantine");
  assert.deepEqual(meta.autoGrantedCapabilities, [...DEFAULT_INSTALL_PERMISSION_IDS]);
  assert.ok(meta.seal);
});

test("isolation does not auto-grant any default permission and session destination is temporary", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const file = await packageFor(env, "profiles.session", [...DEFAULT_INSTALL_PERMISSION_IDS]);
  const app = await env.core.installer.install(file, true, {
    mode: "isolation",
    target: "session"
  });

  assert.equal(app.installMode, "isolation");
  assert.equal(app.installTarget, "session");
  assert.deepEqual(app.autoGrantedCapabilities, []);
  assert.equal(await storage.get("apps/" + app.id + "/meta"), null);
  assert.equal((await storage.list("apps/" + app.id + "/files/")).length, 0);

  const session = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(session.sandboxMode, "standard");
  for (const capability of DEFAULT_INSTALL_PERMISSION_IDS) {
    assert.equal(env.kernel.hasGrant(session, capability), false, capability + " must not be auto-granted in isolation");
  }

  const pending = env.kernel.requestGrant(session, "system-api.dynarouter.read");
  assert.equal(pending.status, "pending", "the normal permission flow remains available");
  await env.permissionsUI.decide(pending.requestId, true);
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.read"), true);

  const rebooted = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await rebooted.ready;
  assert.equal(rebooted.core.apps.get(app.id), null,
    "session-only packages must not be restored by a later Kernel instance");
});

test("elevated profile requires a warning acknowledgement and grants only manifest-requested capabilities", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = ["device.camera", "audio.out.speaker", "files.user.read"];
  const file = await packageFor(env, "profiles.elevated", requested);

  await assert.rejects(
    env.core.installer.install(file, true, { mode: "elevated", target: "apps" }),
    error => error.code === "EACCES"
  );
  const installed = await env.core.installer.install(file, true, {
    mode: "elevated",
    target: "apps",
    privilegeConfirmed: true
  });
  assert.equal(installed.installMode, "elevated");
  assert.deepEqual(installed.autoGrantedCapabilities, requested);

  const session = env.kernel.createSession({ appId: installed.id, uid: "local" });
  assert.equal(session.sandboxMode, "standard");
  assert.equal(env.kernel.hasGrant(session, "device.camera"), true);
  assert.equal(env.kernel.hasGrant(session, "audio.out.speaker"), true);
  assert.equal(env.kernel.hasGrant(session, "files.user.read", {
    path: "app-data",
    mode: "read"
  }), true);
});

test("root/system modes require /priv-app and keep privilege as an explicit install decision", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await packageFor(env, "profiles.root-location", []);
  for (const mode of ["root", "system"]) {
    await assert.rejects(
      env.core.installer.install(file, true, {
        mode,
        target: "apps",
        privilegeConfirmed: true
      }),
      error => error.code === "EACCES"
    );
  }
});
