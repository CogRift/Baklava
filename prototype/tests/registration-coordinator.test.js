import test from "node:test";
import assert from "node:assert/strict";
import { createRegistrationCoordinator } from "../modules/registration-coordinator.js";

test("package update invalidates an in-flight app registration and queues only the newest revision", () => {
  const gate = createRegistrationCoordinator();
  const first = { id: "com.example.app", version: "1.0.0" };
  const updated = { id: "com.example.app", version: "1.1.0" };

  const oldRevision = gate.begin(first.id);
  assert.equal(oldRevision, 0);
  assert.equal(gate.isCurrent(first.id, oldRevision), true);
  gate.invalidate(first.id, updated);
  assert.equal(gate.isCurrent(first.id, oldRevision), false);
  assert.equal(gate.begin(first.id), null, "must serialize against the active registration");

  const pending = gate.finish(first.id);
  assert.equal(pending.hasPending, true);
  assert.equal(pending.value, updated);

  const newRevision = gate.begin(updated.id);
  assert.equal(newRevision, 1);
  assert.equal(gate.isCurrent(updated.id, newRevision), true);
  assert.equal(gate.finish(updated.id).hasPending, false);
});

test("uninstall supersedes a pending registration without scheduling a replacement", () => {
  const gate = createRegistrationCoordinator();
  const revision = gate.begin("com.example.app");
  gate.invalidate("com.example.app", null);
  assert.equal(gate.isCurrent("com.example.app", revision), false);

  const pending = gate.finish("com.example.app");
  assert.equal(pending.hasPending, true);
  assert.equal(pending.value, null);
  assert.equal(gate.begin("com.example.app"), 1);
});

test("duplicate registration requests do not create concurrent registration leases", () => {
  const gate = createRegistrationCoordinator();
  const revision = gate.begin("com.example.app");
  assert.equal(gate.begin("com.example.app"), null);
  assert.equal(gate.isCurrent("com.example.app", revision), true);
  gate.finish("com.example.app");
  assert.equal(gate.begin("com.example.app"), 0);
});


test("failed registration is not retried on every reconciliation tick until package revision changes", () => {
  const gate = createRegistrationCoordinator();
  const revision = gate.begin("com.example.app");
  assert.equal(revision, 0);
  assert.equal(gate.fail("com.example.app", revision), true);
  gate.finish("com.example.app");
  assert.equal(gate.begin("com.example.app"), null,
    "an unchanged failed package must not allocate another app root process");
  assert.equal(gate.fail("com.example.app", revision), false);

  gate.invalidate("com.example.app", { id: "com.example.app", version: "1.1.0" });
  const nextRevision = gate.begin("com.example.app");
  assert.equal(nextRevision, 1, "a new package revision can be registered");
  assert.equal(gate.isCurrent("com.example.app", nextRevision), true);
  gate.finish("com.example.app");
});
