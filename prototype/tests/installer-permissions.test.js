import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { startPermissionsService } from "../priv-app/com.system.permissions/service.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

async function installDemo(env, options = {}) {
  const file = await createDemoBap(env.systemServices, options);
  return env.core.installer.install(file, true);
}

test("app installer moves a package between /apps and /priv-app without changing its code", async () => {
  const env = createPrototypeEnvironment();
  const app = await installDemo(env, {
    id: "move.demo",
    name: "Move Demo",
    requested: ["audio.out.speaker"]
  });

  assert.equal(app.namespace, "apps");
  const oldSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard", isPrivApp: false
  });
  assert.equal(oldSession.isPrivApp, false);
  assert.match(env.modules.apps.readEntry(app.id, app.entry), /Hello from a \.bap application/);
  await assert.rejects(
    env.core.installer.move(app.id, "priv-app"),
    error => error.code === "EACCES"
  );

  const privilegedNamespace = await env.core.installer.move(app.id, "priv-app", true);
  assert.equal(privilegedNamespace.namespace, "priv-app");
  assert.throws(
    () => env.core.policy.check(oldSession, "audio.out.speaker"),
    error => error.code === "ESTALE"
  );
  const privilegedSession = env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "standard", isPrivApp: true
  });
  assert.equal(privilegedSession.isPrivApp, true);
  assert.equal(privilegedSession.sandboxMode, "standard");
  assert.equal(env.core.policy.check(privilegedSession, "audio.out.speaker"), false);
  assert.throws(() => env.kernel.createSession({
    appId: app.id, uid: "local", sandboxMode: "off", isPrivApp: true
  }), error => error.code === "EACCES");
  assert.match(env.modules.apps.readEntry(app.id, app.entry), /Hello from a \.bap application/);
  assert.match(env.systemServices.readInstalledAsset(app.id, "assets/icon.svg"), /<svg/);

  const ordinaryNamespace = await env.core.installer.move(app.id, "apps", true);
  assert.equal(ordinaryNamespace.namespace, "apps");
  assert.equal(env.core.apps.get(app.id).namespace, "apps");
  assert.ok(env.kernel.audit.some(event => event.type === "app.namespace.move" &&
    event.detail.from === "apps" && event.detail.to === "priv-app"));
});

test("permissions manager grants only requested permissions and revocation blocks the route", async () => {
  const env = createPrototypeEnvironment();
  const app = await installDemo(env, {
    id: "permission.demo",
    name: "Permission Demo",
    requested: ["audio.out.speaker"]
  });
  const session = env.kernel.createSession({
    appId: app.id,
    uid: "local",
    sandboxMode: "standard"
  });

  await assert.rejects(
    env.systemServices.setAppPermission(app.id, "fs.io.transform", true, {}, "local"),
    error => error.code === "EACCES"
  );

  const granted = await env.systemServices.setAppPermission(
    app.id, "audio.out.speaker", true, { path: "audio.out.speaker" }, "local"
  );
  assert.equal(granted.enabled, true);
  assert.equal(env.core.policy.check(session, "audio.out.speaker"), true);

  await env.core.router.attach(session, "audio.out.speaker", {
    stateless: true,
    process: async frame => ({ frames: frame.samples.length })
  });
  const processed = await env.core.router.process(session, "audio.out.speaker", {
    samples: new Float32Array(64),
    sampleRate: 48000
  });
  assert.equal(processed.frames, 64);

  const snapshot = env.systemServices.permissionsSnapshot("local");
  assert.ok(snapshot.grants.some(grant =>
    grant.appId === app.id && grant.capability === "audio.out.speaker"
  ));
  assert.ok(snapshot.activity.some(event =>
    event.appId === app.id && event.type === "permission.use" &&
    event.detail.capability === "audio.out.speaker"
  ));

  await env.systemServices.setAppPermission(
    app.id, "audio.out.speaker", false, {}, "local"
  );
  assert.equal(env.core.policy.check(session, "audio.out.speaker"), false);
  await assert.rejects(
    env.core.router.process(session, "audio.out.speaker", {
      samples: new Float32Array(64),
      sampleRate: 48000
    }),
    error => error.code === "EACCES"
  );
});

test("permissions Router management actions are limited to the trusted system Permissions app", async () => {
  const env = createPrototypeEnvironment();
  await installDemo(env, {
    id: "managed.demo",
    name: "Managed Demo",
    requested: ["audio.out.speaker"]
  });

  const managerSession = env.kernel.createSession({
    appId: "com.system.permissions",
    uid: "system",
    sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(managerSession, "system.permissions");
  const dispose = await startPermissionsService({
    core: env.core,
    session: managerSession,
    systemServices: env.systemServices
  });

  try {
    const snapshot = await env.core.kernel.router.process(managerSession, "system.permissions", {
      action: "snapshot"
    });
    assert.ok(snapshot.apps.some(app => app.id === "managed.demo"));

    const attacker = env.kernel.createSession({
      appId: "attacker.demo",
      uid: "local",
      sandboxMode: "standard"
    });
    env.systemServices.grantBuiltin(attacker, "system.permissions");
    await assert.rejects(
      env.core.kernel.router.process(attacker, "system.permissions", { action: "snapshot" }),
      error => error.code === "EACCES"
    );
  } finally {
    dispose();
  }
});


test("preinstalled applications remain removable; Kernel records suppression and manual reinstall clears it", async () => {
  const env = createPrototypeEnvironment({ preinstalledAppIds: ["com.baklava.redteam-lab"] });
  const redTeam = await installDemo(env, {
    id: "com.baklava.redteam-lab",
    name: "Red-Team Lab",
    requested: []
  });
  const managerSession = env.kernel.createSession({
    appId: "com.system.app-manager", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(managerSession, "system.app-manager");
  const dispose = await startAppManagerService({ core: env.core, session: managerSession, systemServices: env.systemServices });
  try {
    assert.equal(await env.core.kernel.router.process(managerSession, "system.app-manager", {
      action: "uninstall", appId: redTeam.id
    }), true);
    assert.equal(env.core.apps.get(redTeam.id), null);
    assert.equal(await env.systemServices.isPreinstallSuppressed(redTeam.id), true);
    await installDemo(env, { id: redTeam.id, name: "Red-Team Lab", requested: [] });
    assert.equal(await env.systemServices.isPreinstallSuppressed(redTeam.id), false);
    assert.ok(env.core.apps.get(redTeam.id));
  } finally { await dispose(); }
});


test("preinstall suppression survives Kernel reconstruction and manual reinstall clears the tombstone", async () => {
  const durableStateStore = new MemoryDurableStateStore();
  const options = { durableStateStore, preinstalledAppIds: ["com.baklava.redteam-lab"] };
  const first = createPrototypeEnvironment(options);
  const app = await installDemo(first, { id: "com.baklava.redteam-lab", name: "Red-Team Lab", requested: [] });
  assert.ok(app);
  await first.core.installer.uninstall(app.id);
  assert.equal(await first.systemServices.isPreinstallSuppressed(app.id), true);

  const second = createPrototypeEnvironment(options);
  await second.ready;
  assert.equal(await second.systemServices.isPreinstallSuppressed(app.id), true);
  await installDemo(second, { id: app.id, name: "Red-Team Lab", requested: [] });
  assert.equal(await second.systemServices.isPreinstallSuppressed(app.id), false);
});
