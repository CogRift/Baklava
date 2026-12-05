import test from "node:test";
import assert from "node:assert/strict";
import { createSystemAppProcessRegistry } from "../modules/system-app-processes.js";

function fixture(overrides = {}) {
  const calls = { starts: [], grants: [], stops: [] };
  let sequence = 0;
  const systemServices = {
    processStart(options) {
      calls.starts.push(options);
      return { appId: options.appId, processId: "proc-" + (++sequence) };
    },
    grantCritical(session, capability) {
      calls.grants.push([session.processId, capability]);
    },
    processTerminate(session, reason) {
      calls.stops.push([session.processId, reason]);
    },
    ...overrides
  };
  return { calls, registry: createSystemAppProcessRegistry({ systemServices }) };
}

const app = Object.freeze({
  id: "com.system.process-monitor",
  name: "Resource Monitor",
  version: "0.1.3",
  bootstrapCapabilities: ["system.processes", "ui.design"]
});

test("system app containers are created lazily and reused while the app is open", () => {
  const { calls, registry } = fixture();
  assert.equal(registry.size, 0);
  assert.equal(calls.starts.length, 0);

  const first = registry.get(app);
  const second = registry.get(app);

  assert.equal(first, second);
  assert.equal(registry.size, 1);
  assert.equal(calls.starts.length, 1);
  assert.equal(calls.starts[0].processKind, "application-root");
  assert.equal(calls.starts[0].processRole, "app-container");
  assert.equal(calls.starts[0].processName, "Resource Monitor · app");
  assert.deepEqual(calls.grants, [
    ["proc-1", "system.processes"],
    ["proc-1", "ui.design"]
  ]);
});

test("closing the last window terminates the app container and next launch gets a new PID", () => {
  const { calls, registry } = fixture();
  const first = registry.get(app);
  assert.equal(registry.terminate(app.id, "last_window_closed"), true);
  assert.equal(registry.has(app.id), false);
  assert.deepEqual(calls.stops, [[first.processId, "last_window_closed"]]);

  const second = registry.get(app);
  assert.notEqual(second.processId, first.processId);
  assert.equal(calls.starts.length, 2);
});

test("system app containers join their owning service in the PID tree", () => {
  const parentSession = { processId: "service-pid", appId: app.id, uid: "system" };
  const calls = [];
  const registry = createSystemAppProcessRegistry({
    systemServices: {
      processStart(options) { calls.push(options); return { processId: "app-pid" }; },
      processTerminate() {},
      grantCritical() {}
    },
    getParentSession: appId => appId === app.id ? parentSession : null
  });
  registry.get(app);
  assert.equal(calls[0].parentSession, parentSession);
});

test("terminating a missing or already revoked container is harmless", () => {
  const { calls, registry } = fixture();
  assert.equal(registry.terminate(app.id), false);
  const session = registry.get(app);
  calls.stops.length = 0;
  assert.equal(registry.terminate(app.id), true);
  assert.equal(registry.terminate(app.id), false);
  assert.equal(calls.stops.length, 1);
  assert.equal(session.processId, "proc-1");
});

test("failed capability provisioning terminates the partially created container", () => {
  const failure = Object.assign(new Error("grant failed"), { code: "EACCES" });
  const calls = { starts: 0, stops: [] };
  const registry = createSystemAppProcessRegistry({
    systemServices: {
      processStart() { calls.starts += 1; return { processId: "partial" }; },
      grantCritical() { throw failure; },
      processTerminate(session, reason) { calls.stops.push([session.processId, reason]); }
    }
  });
  assert.throws(() => registry.get(app), error => error === failure);
  assert.equal(registry.size, 0);
  assert.deepEqual(calls.stops, [["partial", "container_start_failed"]]);
});

test("terminateAll releases every currently active system app container", () => {
  const { calls, registry } = fixture();
  registry.get(app);
  registry.get({ ...app, id: "com.system.settings", name: "System Settings" });
  assert.equal(registry.size, 2);
  assert.equal(registry.terminateAll("desktop_shutdown"), true);
  assert.equal(registry.size, 0);
  assert.deepEqual(calls.stops.map(item => item[1]), ["desktop_shutdown", "desktop_shutdown"]);
});
