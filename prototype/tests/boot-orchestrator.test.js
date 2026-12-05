import test from "node:test";
import assert from "node:assert/strict";
import { checkBootDependencies, runBootTasks } from "../modules/boot-orchestrator.js";

test("boot dependency checker rejects missing dependencies and cycles", () => {
  assert.throws(() => checkBootDependencies([{ id: "a", run() {}, dependsOn: ["missing"] }]), /Missing boot dependency/);
  assert.throws(() => checkBootDependencies([
    { id: "a", run() {}, dependsOn: ["b"] },
    { id: "b", run() {}, dependsOn: ["a"] }
  ]), error => error.code === "ELOOP");
});

test("independent boot tasks start in parallel and dependent tasks wait", async () => {
  const started = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const run = runBootTasks([
    { id: "a", run: async () => { started.push("a"); await gate; return 1; } },
    { id: "b", run: async () => { started.push("b"); return 2; } },
    { id: "c", dependsOn: ["a", "b"], run: async () => { started.push("c"); return 3; } }
  ], { retries: 0 });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(started.sort(), ["a", "b"]);
  release();
  const result = await run;
  assert.equal(result.ok, true);
  assert.ok(started.includes("c"));
});

test("failed boot task is retried once and successful peers are not restarted", async () => {
  let attempts = 0;
  let peerRuns = 0;
  const result = await runBootTasks([
    { id: "unstable", run: async () => { if (++attempts === 1) throw new Error("transient"); return "ok"; } },
    { id: "peer", run: async () => ++peerRuns }
  ]);
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
  assert.equal(peerRuns, 1);
});

test("permanently failed task is reported while independent tasks still boot", async () => {
  let peer = false;
  const result = await runBootTasks([
    { id: "broken", run: async () => { throw new Error("permanent"); } },
    { id: "peer", run: async () => { peer = true; } }
  ]);
  assert.equal(result.ok, false);
  assert.equal(peer, true);
  assert.equal(result.errors[0].id, "broken");
});

test("failed dependency does not block dependent boot tasks in degraded mode", async () => {
  const started = [];
  const result = await runBootTasks([
    { id: "localization", run: async () => { throw new Error("catalog unavailable"); } },
    { id: "permissions", dependsOn: ["localization"], run: async () => { started.push("permissions"); return true; } },
    { id: "desktop", dependsOn: ["permissions"], run: async () => { started.push("desktop"); return true; } }
  ], { retries: 0, continueOnDependencyFailure: true });
  assert.deepEqual(started, ["permissions", "desktop"]);
  assert.deepEqual(result.errors.map(item => item.id), ["localization"]);
});

test("boot task attempts a bounded repair before its retry", async () => {
  const events = [];
  let attempts = 0;
  const result = await runBootTasks([{
    id: "system-defaults",
    run: async () => {
      attempts++;
      if (attempts === 1) throw new Error("stale module cache");
      return "ready";
    },
    recover: async context => {
      events.push([context.attempt, context.nextAttempt, context.error.message]);
    }
  }], {
    retries: 1,
    onState: state => events.push(state.state)
  });
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
  assert.deepEqual(events.filter(item => Array.isArray(item)), [[1, 2, "stale module cache"]]);
  assert.ok(events.includes("repairing"));
});

test("repair failure is reported but does not stop the final retry or independent tasks", async () => {
  let runs = 0;
  const result = await runBootTasks([
    { id: "broken", run: async () => { runs++; throw new Error("still broken"); }, recover: async () => { throw new Error("repair failed"); } },
    { id: "healthy", run: async () => "ready" }
  ], { retries: 1, continueOnDependencyFailure: true });
  assert.equal(runs, 2);
  assert.deepEqual(result.errors.map(item => item.id), ["broken"]);
  assert.equal(result.results.find(item => item.id === "healthy").ok, true);
});
