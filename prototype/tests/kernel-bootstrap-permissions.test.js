import test from "node:test";
import assert from "node:assert/strict";
import { createKernelHarness } from "../modules/kernel-mock.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createCore } from "../runtime/core.js";
import { startSignedSystemProcess } from "./helpers/system-packages.js";

function createRootConsoleTestCore(env, { auditRootConsole = null } = {}) {
  const handlers = new Map();
  let processSequence = 0;
  let spawnCount = 0;
  let lastDescriptor = null;
  const emit = value => {
    for (const handler of [...(handlers.get("message") || [])]) {
      handler({ signal: "message", detail: { processId: lastDescriptor?.processId, value } });
    }
  };
  const emitSignal = (signal, detail) => {
    for (const handler of [...(handlers.get(signal) || [])]) {
      handler({ signal, detail });
    }
  };
  const process = {
    ...env.modules.process,
    on(session, signal, handler) {
      const listeners = handlers.get(signal) || new Set();
      listeners.add(handler);
      handlers.set(signal, listeners);
      return () => {
        listeners.delete(handler);
        if (!listeners.size) handlers.delete(signal);
      };
    },
    async spawn(session, descriptor) {
      spawnCount += 1;
      lastDescriptor = {
        ...descriptor,
        processId: "root-console-worker-" + (++processSequence)
      };
      assert.equal(descriptor.name, "root-console-command");
      assert.match(descriptor.entryUrl, /^blob:/);
      setTimeout(() => {
        const source = descriptor.args.source;
        const simulatedExitCode = source.includes("/* simulate-root-worker-clean-exit */")
          ? 0
          : source.includes("/* simulate-root-worker-crash */") ? 1 : null;
        if (simulatedExitCode !== null) {
          emitSignal("SIGCHLD", {
            processId: lastDescriptor.processId,
            exitCode: simulatedExitCode
          });
          return;
        }
        if (source.includes("core.fs.list('/');")) {
          emit({
            type: "ROOT_CONSOLE_RPC",
            id: 1,
            namespace: "fs",
            method: "list",
            args: ["/"]
          });
          return;
        }
        const returnMatch = source.match(/^return\s+("(?:\\\\.|[^"\\\\])*");$/);
        if (returnMatch) {
          emit({ type: "ROOT_CONSOLE_RESULT", ok: true, value: JSON.parse(returnMatch[1]) });
          return;
        }
        const throwMatch = source.match(/^throw new Error\(("(?:\\\\.|[^"\\\\])*")\);$/);
        if (throwMatch) {
          emit({
            type: "ROOT_CONSOLE_RESULT",
            ok: false,
            error: { name: "Error", code: "Error", message: JSON.parse(throwMatch[1]) }
          });
          return;
        }
        emit({ type: "ROOT_CONSOLE_RESULT", ok: true, value: undefined });
      });
      return { processId: lastDescriptor.processId };
    },
    send(session, processId, value) {
      if (value?.type === "ROOT_CONSOLE_RPC_RESULT" && value.ok) {
        queueMicrotask(() => emit({
          type: "ROOT_CONSOLE_RESULT",
          ok: true,
          value: value.value
        }));
      }
      return true;
    },
    signal() { return true; }
  };
  const modules = { ...env.modules, process };
  const core = createCore({
    kernel: env.kernel,
    modules,
    cryptoProvider: globalThis.crypto,
    auditRootConsole: auditRootConsole || (async (session, type, detail) => {
      env.systemServices.networkAudit(session, type, detail);
      await env.kernel.flushAuditJournal();
    })
  });
  return Object.freeze({
    core,
    get spawnCount() { return spawnCount; },
    get lastDescriptor() { return lastDescriptor; },
    get listenerCount() {
      return [...handlers.values()].reduce((total, listeners) => total + listeners.size, 0);
    }
  });
}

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
  assert.deepEqual(rootInstalled.autoGrantedCapabilities, ["input.events"]);
  const rootSession = env.kernel.createSession({
    appId: rootInstalled.id, uid: "local", packageDistribution: "user"
  });
  assert.equal(rootSession.sandboxMode, "root");
  assert.equal(env.kernel.hasRootAuthority(rootSession), true);
  assert.equal(env.kernel.hasGrant(rootSession, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(rootSession, "files.system.write"), true);
  assert.equal(env.kernel.hasGrant(rootSession, "input.events"), true,
    "Root profile retains the baseline input stream only inside its own app window");
  assert.equal(env.kernel.hasGrant(rootSession, "system-api.execution.unsandboxed"), true,
    "Root implicitly satisfies all capability checks");
  assert.equal(createApplicationApi(env.core, {
    appId: rootInstalled.id, session: rootSession
  }).rootConsole, undefined);
  await assert.rejects(env.core.rootConsole.execute(rootSession, "return 1;"),
    error => error.code === "EACCES");

  // Root Console is a real signed System BAP, not a synthetic UID=system
  // process. Its manifest deliberately does not bootstrap the console grant.
  const consoleSession = await startSignedSystemProcess(env, "com.system.root-console");
  assert.equal(consoleSession.sandboxMode, "standard",
    "the System UI process remains sandboxed; the trusted Root profile is a separate Kernel authority");
  assert.equal(env.kernel.hasRootAuthority(consoleSession), true,
    "the signed base-image Root package receives Root authority from its Kernel identity");
  assert.equal(env.kernel.hasGrant(consoleSession, "system-api.root.console"), true);
  assert.equal(env.kernel.hasGrant(consoleSession, "files.system.write"), true);
  assert.deepEqual(await env.core.policy.request(consoleSession, "files.system.write"), {
    status: "granted", capability: "files.system.write", implicit: true
  });
  const workerEntryUrl = "blob:https://baklava.invalid/root-console-worker";
  const workerHarness = createRootConsoleTestCore(env);
  const rootEntries = await workerHarness.core.rootConsole.execute(
    consoleSession, "return await core.fs.list('/');", { workerEntryUrl }
  );
  assert.ok(Array.isArray(rootEntries), "Root Console brokers Core FS calls through the child Worker");
  assert.ok(rootEntries.length > 0, "Root Console can enumerate the full mounted filesystem");
  assert.equal(workerHarness.lastDescriptor.args.session.__baklavaRootConsoleSession, true);
  assert.equal(workerHarness.lastDescriptor.args.api.process, undefined,
    "Root Console commands cannot create independent or unparented processes");
  assert.equal(workerHarness.spawnCount, 1);

  const auditFailureMarker = "__baklavaRootConsoleMustNotExecute";
  delete globalThis[auditFailureMarker];
  const blockedHarness = createRootConsoleTestCore(env, {
    auditRootConsole: async () => {
      throw Object.assign(new Error("simulated durable audit failure"), { code: "EIO" });
    }
  });
  await assert.rejects(
    blockedHarness.core.rootConsole.execute(consoleSession,
      `globalThis.${auditFailureMarker}=true;`, { workerEntryUrl }),
    error => error.code === "EIO"
  );
  assert.equal(blockedHarness.spawnCount, 0,
    "the child Worker must not start before the durable pre-execution audit barrier");
  assert.equal(globalThis[auditFailureMarker], undefined,
    "Root Console source must never execute in the host realm");
  const successfulHostRealmMarker = "__baklavaRootConsoleMustStayOutOfHostRealm";
  delete globalThis[successfulHostRealmMarker];
  await workerHarness.core.rootConsole.execute(
    consoleSession, `globalThis.${successfulHostRealmMarker}=true;`, { workerEntryUrl }
  );
  assert.equal(globalThis[successfulHostRealmMarker], undefined,
    "successful Root commands must also stay inside the Kernel child Worker");

  const privateMarker = "root-console-source-must-not-enter-the-audit";
  assert.equal(await workerHarness.core.rootConsole.execute(consoleSession,
    `return ${JSON.stringify(privateMarker)};`, { workerEntryUrl }), privateMarker);
  await assert.rejects(workerHarness.core.rootConsole.execute(consoleSession,
    'throw new Error("failed-root-console-command");', { workerEntryUrl }),
  error => error.message === "failed-root-console-command");
  const spawnCountBeforeCrash = workerHarness.spawnCount;
  await assert.rejects(workerHarness.core.rootConsole.execute(
    consoleSession, "/* simulate-root-worker-crash */", { workerEntryUrl }
  ), error => error.code === "EWORKER" &&
    /exited before returning a result/.test(error.message));
  assert.equal(workerHarness.spawnCount, spawnCountBeforeCrash + 1);
  assert.equal(workerHarness.listenerCount, 0,
    "message and SIGCHLD listeners must both be detached after child exit");
  const spawnCountBeforeCleanExit = workerHarness.spawnCount;
  await assert.rejects(workerHarness.core.rootConsole.execute(
    consoleSession, "/* simulate-root-worker-clean-exit */", { workerEntryUrl }
  ), error => error.code === "EWORKER" &&
    /exited before returning a result \(exit 0\)/.test(error.message));
  assert.equal(workerHarness.spawnCount, spawnCountBeforeCleanExit + 1);
  assert.equal(workerHarness.listenerCount, 0,
    "listeners must also be detached after a clean child exit without a result");
  const consoleEvents = env.kernel.audit.filter(event =>
    event.appId === "com.system.root-console" && ["root.console.execute", "root.console.result"].includes(event.type)
  );
  assert.equal(consoleEvents.filter(event => event.type === "root.console.execute").length, 6);
  assert.equal(consoleEvents.filter(event => event.type === "root.console.result").length, 6);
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

test("User-distributed Privileged apps cannot request or use System filesystem write", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const archive = await createDemoBap(env.systemServices, {
    id: "com.example.privileged-system-writer",
    name: "Privileged System Writer",
    requested: ["files.system.write"]
  });
  await env.core.installer.install(archive, true, {
    mode: "elevated", distribution: "user", ownerUid: "local",
    privilegeLevel: "privileged", privilegeConfirmed: true
  });
  const session = env.kernel.createSession({
    appId: "com.example.privileged-system-writer",
    uid: "local",
    packageDistribution: "user"
  });
  assert.throws(
    () => env.core.policy.request(session, "files.system.write"),
    error => error.code === "EACCES"
  );
  await assert.rejects(
    env.core.fs.writeFile(session, "/etc/blocked.conf", "no"),
    error => error.code === "ENOENT" || error.code === "EACCES"
  );
});
