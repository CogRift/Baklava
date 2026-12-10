import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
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
  assert.equal(app.distribution, "user");
  assert.equal(app.ownerUid, "local");
  assert.equal(app.privilegeLevel, "normal");
  assert.deepEqual(app.autoGrantedCapabilities, [...DEFAULT_INSTALL_PERMISSION_IDS, "input.events"]);
  assert.equal(app.quarantineProfile.schema, "quarantine-profile-v1");
  assert.equal(app.quarantineProfile.filesystem, "emulated-app-private");
  assert.equal(app.quarantineProfile.executionBoundary, "sandboxed");
  assert.ok(Array.isArray(app.quarantineProfile.systemModuleCopies));

  const session = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(session.sandboxMode, "strict");
  for (const capability of DEFAULT_INSTALL_PERMISSION_IDS) {
    assert.equal(env.kernel.hasGrant(session, capability), true, capability + " should be granted");
  }

  const meta = await storage.get("packages-v2/users/local/apps/" + app.id + "/meta");
  assert.equal(meta.installMode, "quarantine");
  assert.deepEqual(meta.autoGrantedCapabilities, [...DEFAULT_INSTALL_PERMISSION_IDS, "input.events"]);
  assert.ok(meta.seal);
});

test("isolation does not auto-grant defaults and persists in the ordinary User distribution", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const file = await packageFor(env, "profiles.session", [...DEFAULT_INSTALL_PERMISSION_IDS]);
  const app = await env.core.installer.install(file, true, {
    mode: "isolation",
    distribution: "user",
    ownerUid: "local",
    privilegeLevel: "normal"
  });

  assert.equal(app.installMode, "isolation");
  assert.equal(app.distribution, "user");
  assert.equal(app.ownerUid, "local");
  assert.deepEqual(app.autoGrantedCapabilities, ["input.events"]);
  assert.ok(app.requested.includes("input.events"), "input access remains requestable");
  assert.ok(await storage.get("packages-v2/users/local/apps/" + app.id + "/meta"));

  const session = env.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(session.sandboxMode, "standard");
  assert.equal(env.kernel.hasGrant(session, "input.events"), true,
    "every app receives local input events for its own isolated window without a prompt");
  for (const capability of DEFAULT_INSTALL_PERMISSION_IDS) {
    assert.equal(env.kernel.hasGrant(session, capability), false, capability + " must not be auto-granted in isolation");
  }

  const pending = env.kernel.requestGrant(session, "system-api.dynarouter.read");
  assert.equal(pending.status, "pending", "the normal permission flow remains available");
  await env.permissionsUI.decide(pending.requestId, true);
  assert.equal(env.kernel.hasGrant(session, "system-api.dynarouter.read"), true);

  const rebooted = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await rebooted.ready;
  assert.equal(rebooted.core.apps.get(app.id)?.distribution, "user",
    "ordinary User packages must survive Kernel reconstruction");
  const rebootedSession = rebooted.kernel.createSession({ appId: app.id, uid: "local" });
  assert.equal(rebooted.kernel.hasGrant(rebootedSession, "input.events"), true,
    "the app-local input grant persists across Kernel reconstruction");
});

test("recovery preserves the baseline app-window input grant", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const file = await packageFor(env, "profiles.legacy-input-grant", ["input.events"]);
  const app = await env.core.installer.install(file, true, {
    mode: "isolation", distribution: "user", ownerUid: "local", privilegeLevel: "normal"
  });
  const storageKey = `security/package-grants-v3/user/local/local/${app.id}/input.events`;
  const legacyGrant = {
    schema: "permission-grant-v3",
    uid: "local",
    appId: app.id,
    distribution: "user",
    ownerUid: "local",
    capability: "input.events",
    scope: {},
    source: "install-profile",
    grantedAt: Date.now()
  };
  const payload = new TextEncoder().encode(JSON.stringify({
    schema: legacyGrant.schema,
    uid: legacyGrant.uid,
    appId: legacyGrant.appId,
    distribution: legacyGrant.distribution,
    ownerUid: legacyGrant.ownerUid,
    capability: legacyGrant.capability,
    scope: legacyGrant.scope,
    source: legacyGrant.source,
    grantedAt: legacyGrant.grantedAt
  }));
  const key = await storage.getOrCreateCryptoKey("security/permission-grant-hmac-v2", globalThis.crypto);
  const signature = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, payload));
  legacyGrant.seal = Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  await storage.commit([{ type: "put", key: storageKey, value: legacyGrant }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const session = recovered.kernel.createSession({ appId: app.id, uid: "local" });
  assert.ok(await storage.get(storageKey),
    "the baseline app-window input grant remains durable");
  assert.equal(recovered.kernel.hasGrant(session, "input.events"), true,
    "the app can continue receiving input in its own window after recovery");
});

test("elevated profile requires a warning acknowledgement and grants only manifest-requested capabilities", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const requested = ["device.camera", "audio.out.speaker"];
  const file = await packageFor(env, "profiles.elevated", requested);

  await assert.rejects(
    env.core.installer.install(file, true, {
      mode: "elevated", distribution: "user", ownerUid: "local",
      privilegeLevel: "privileged"
    }),
    error => error.code === "EACCES"
  );
  const installed = await env.core.installer.install(file, true, {
    mode: "elevated",
    distribution: "user",
    ownerUid: "local",
    privilegeLevel: "privileged",
    privilegeConfirmed: true
  });
  assert.equal(installed.installMode, "elevated");
  assert.deepEqual(installed.autoGrantedCapabilities, [...requested, "input.events"],
    "elevated profile includes only the app-local input baseline in addition to requested grants");

  const session = env.kernel.createSession({ appId: installed.id, uid: "local" });
  assert.equal(session.sandboxMode, "standard");
  assert.equal(env.kernel.hasGrant(session, "device.camera"), true);
  assert.equal(env.kernel.hasGrant(session, "audio.out.speaker"), true);
  assert.equal(env.kernel.hasGrant(session, "input.events"), true);

});

test("lowering Root to Privileged or Normal does not require an elevation confirmation", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await packageFor(env, "profiles.root-downgrade", []);
  const installed = await env.core.installer.install(file, true, {
    mode: "root", distribution: "user", ownerUid: "local",
    privilegeLevel: "root", privilegeConfirmed: true
  });

  await env.systemServices.setAppSecurityMode(
    installed.id, "elevated", "privileged", false, "local", "user"
  );
  let current = env.core.installer.listPackages("local").find(item => item.id === installed.id);
  assert.equal(current?.privilegeLevel, "privileged");
  assert.equal(current?.installMode, "elevated");

  await env.systemServices.setAppSecurityMode(
    installed.id, "isolation", "normal", false, "local", "user"
  );
  current = env.core.installer.listPackages("local").find(item => item.id === installed.id);
  assert.equal(current?.privilegeLevel, "normal");
  assert.equal(current?.installMode, "isolation");
});

test("Root mode is available in User distribution only with explicit Root privilege and confirmation", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await packageFor(env, "profiles.root-location", []);
  await assert.rejects(
    env.core.installer.install(file, true, {
      mode: "root", distribution: "user", ownerUid: "local",
      privilegeLevel: "root", privilegeConfirmed: false
    }),
    error => error.code === "EACCES"
  );
  await assert.rejects(
    env.core.installer.install(file, true, {
      mode: "root", distribution: "user", ownerUid: "local", privilegeLevel: "normal",
      privilegeConfirmed: true
    }),
    error => error.code === "EINVAL"
  );
  const installed = await env.core.installer.install(file, true, {
    mode: "root", distribution: "user", ownerUid: "local",
    privilegeLevel: "root", privilegeConfirmed: true
  });
  assert.equal(installed.distribution, "user");
  assert.equal(installed.privilegeLevel, "root");
  assert.equal(installed.installMode, "root");
  const session = env.kernel.createSession({ appId: installed.id, uid: "local" });
  assert.equal(session.sandboxMode, "root");
  assert.equal(env.kernel.hasGrant(session, "system-api.root.console"), true);
});
