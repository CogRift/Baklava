import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { createDemoBap } from "../modules/system-installer.js";

async function createAuditedEnvironment(store = new MemoryDurableStateStore()) {
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await env.ready;
  return env;
}

test("Kernel security audit journal appends HMAC-linked records and restores its sequence across Kernel reconstruction", async () => {
  const store = new MemoryDurableStateStore();
  const first = await createAuditedEnvironment(store);
  const file = await createDemoBap(first.systemServices, {
    id: "audit.demo", name: "Audit Demo", requested: ["audio.out.speaker"]
  });
  await first.core.installer.install(file, true);
  const session = first.kernel.createSession({ appId: "audit.demo", uid: "local" });
  const pending = first.core.policy.request(session, "audio.out.speaker", { path: "audio.out.speaker" });
  assert.equal(pending.status, "pending");
  await first.permissionsUI.decide(pending.requestId, true);
  await first.kernel.flushAuditJournal();

  const rows = await store.list("security/audit/records/");
  const head = await store.get("security/audit/head");
  const key = await store.getOrCreateCryptoKey("security/audit-journal-hmac-v1", globalThis.crypto);
  assert.equal(key.extractable, false);
  assert.ok(rows.length >= 3, "bootstrap, permission request and grant are journaled");
  assert.equal(rows[0].value.sequence, 1);
  assert.equal(rows.at(-1).value.sequence, rows.length);
  assert.equal(rows[0].value.previousSeal, "0".repeat(64));
  for (let index = 1; index < rows.length; index += 1) {
    assert.equal(rows[index].value.previousSeal, rows[index - 1].value.seal);
  }
  assert.equal(head.schema, "audit-head-v1");
  assert.equal(head.sequence, rows.length);
  assert.equal(head.seal, rows.at(-1).value.seal);
  assert.equal(first.kernel.auditJournalStatus.integrity, "verified");

  const second = await createAuditedEnvironment(store);
  assert.ok(second.kernel.audit.length >= rows.length, "verified audit history is restored to the Kernel audit view");
  assert.deepEqual(
    second.kernel.audit.filter(event => event.seq <= rows.length).map(event => event.type),
    rows.map(row => row.value.type)
  );
  await second.kernel.flushAuditJournal();
  const recoveredSequence = second.kernel.auditJournalStatus.sequence;
  assert.ok(recoveredSequence >= rows.length);
  const recoveredHead = await store.get("security/audit/head");
  const nextSession = second.kernel.createSession({ appId: "audit.next", uid: "bob" });
  second.core.policy.request(nextSession, "audio.out.speaker", { path: "audio.out.speaker" });
  await second.kernel.flushAuditJournal();
  const after = await store.list("security/audit/records/");
  assert.equal(after.length, recoveredSequence + 1);
  assert.equal(after.at(-1).value.sequence, recoveredSequence + 1);
  assert.equal(after.at(-1).value.previousSeal, recoveredHead.seal);
});

test("Kernel refuses to boot when an HMAC-linked audit record has been modified", async () => {
  const store = new MemoryDurableStateStore();
  const first = await createAuditedEnvironment(store);
  first.kernel.createSession({ appId: "audit.tamper", uid: "alice" });
  await first.kernel.flushAuditJournal();
  const [record] = await store.list("security/audit/records/");
  await store.commit([{
    type: "put",
    key: record.key,
    value: { ...record.value, detail: { forged: true } }
  }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await recovered.ready;
  assert.equal(recovered.nucleus.status().state, "degraded");
  assert.equal(recovered.nucleus.status().startupError.code, "E_INTEGRITY");
  assert.equal(recovered.kernel.auditJournalStatus.integrity, "failed");
  const session = recovered.kernel.createSession({ appId: "audit.recovery", uid: "alice" });
  await assert.rejects(recovered.kernel.revokeGrant(session, "audio.out.speaker"),
    error => error.code === "E_INTEGRITY");
});

test("Kernel refuses to boot when the audit head is missing, truncated or inconsistent", async t => {
  for (const tamper of ["missing", "sequence", "seal"]) {
    await t.test(tamper, async () => {
      const store = new MemoryDurableStateStore();
      const first = await createAuditedEnvironment(store);
      first.kernel.createSession({ appId: "audit.head", uid: "alice" });
      await first.kernel.flushAuditJournal();
      const head = await store.get("security/audit/head");
      assert.ok(head);
      if (tamper === "missing") {
        await store.commit([{ type: "delete", key: "security/audit/head" }]);
      } else if (tamper === "sequence") {
        await store.commit([{ type: "put", key: "security/audit/head", value: { ...head, sequence: head.sequence + 1 } }]);
      } else {
        await store.commit([{ type: "put", key: "security/audit/head", value: { ...head, seal: "00".repeat(32) } }]);
      }
      const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
      await recovered.ready;
  assert.equal(recovered.nucleus.status().state, "degraded");
  assert.equal(recovered.nucleus.status().startupError.code, "E_INTEGRITY");
  assert.equal(recovered.kernel.auditJournalStatus.integrity, "failed");
  const session = recovered.kernel.createSession({ appId: "audit.recovery", uid: "alice" });
  await assert.rejects(recovered.kernel.revokeGrant(session, "audio.out.speaker"),
    error => error.code === "E_INTEGRITY");
    });
  }
});

test("Kernel refuses to boot when an audit record is deleted from the middle of the sequence", async () => {
  const store = new MemoryDurableStateStore();
  const first = await createAuditedEnvironment(store);
  first.kernel.createSession({ appId: "audit.gap", uid: "alice" });
  await first.kernel.flushAuditJournal();
  const rows = await store.list("security/audit/records/");
  assert.ok(rows.length >= 2);
  await store.commit([{ type: "delete", key: rows[0].key }]);
  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: store });
  await recovered.ready;
  assert.equal(recovered.nucleus.status().state, "degraded");
  assert.equal(recovered.nucleus.status().startupError.code, "E_INTEGRITY");
  assert.equal(recovered.kernel.auditJournalStatus.integrity, "failed");
  const session = recovered.kernel.createSession({ appId: "audit.recovery", uid: "alice" });
  await assert.rejects(recovered.kernel.revokeGrant(session, "audio.out.speaker"),
    error => error.code === "E_INTEGRITY");
});

test("audit journal persistence failure makes later Kernel-gated mutations fail closed", async () => {
  const base = new MemoryDurableStateStore();
  let breakJournal = false;
  const leaseMap = new WeakMap();
  const store = {
    persistent: false,
    get: key => base.get(key),
    list: prefix => base.list(prefix),
    listKeys: prefix => base.listKeys(prefix),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto),
    acquireLease: async (key, options) => {
      const lease = await base.acquireLease(key, options);
      const wrapped = Object.freeze({
        renew: () => lease.renew(),
        release: () => lease.release(),
        commit: operations => {
          if (breakJournal && operations.some(item => item.key.startsWith("security/audit/"))) {
            throw Object.assign(new Error("simulated audit write failure"), { code: "EIO" });
          }
          return lease.commit(operations);
        }
      });
      leaseMap.set(wrapped, lease);
      return wrapped;
    },
    commitWithLeases: (leases, operations) => {
      if (breakJournal && operations.some(item => item.key.startsWith("security/audit/"))) {
        throw Object.assign(new Error("simulated audit write failure"), { code: "EIO" });
      }
      return base.commitWithLeases(leases.map(lease => leaseMap.get(lease) || lease), operations);
    },
    commit: operations => {
      if (breakJournal && operations.some(item => item.key.startsWith("security/audit/"))) {
        throw Object.assign(new Error("simulated audit write failure"), { code: "EIO" });
      }
      return base.commit(operations);
    }
  };
  const env = await createAuditedEnvironment(store);
  const session = env.kernel.createSession({ appId: "audit.io", uid: "alice" });
  await env.kernel.flushAuditJournal();
  breakJournal = true;
  env.core.policy.request(session, "audio.out.speaker", { path: "audio.out.speaker" });
  await assert.rejects(env.kernel.flushAuditJournal(), error => error.code === "EIO");
  await assert.rejects(env.kernel.revokeGrant(session, "audio.out.speaker"), error => error.code === "EIO");
});


test("audit append counts the durable key range instead of cloning every historical record", async () => {
  class CountingStore extends MemoryDurableStateStore {
    countCalls = 0;
    listCalls = 0;
    async count(prefix = "") {
      if (prefix === "security/audit/records/") this.countCalls += 1;
      return super.count(prefix);
    }
    async list(prefix = "") {
      if (prefix === "security/audit/records/") this.listCalls += 1;
      return super.list(prefix);
    }
  }
  const store = new CountingStore();
  const env = await createAuditedEnvironment(store);
  await env.kernel.flushAuditJournal();
  const session = env.kernel.createSession({ appId: "audit.count", uid: "alice" });
  await env.kernel.flushAuditJournal();
  const historicalCount = await store.count("security/audit/records/");
  assert.ok(historicalCount > 0);
  const listCallsBefore = store.listCalls;
  const countCallsBefore = store.countCalls;

  const pending = env.core.policy.request(session, "device.camera");
  assert.equal(pending.status, "pending");
  await env.kernel.flushAuditJournal();

  assert.equal(store.listCalls, listCallsBefore,
    "appending after boot must not load and clone the historical audit journal");
  assert.ok(store.countCalls > countCallsBefore,
    "each append checks the indexed record count");
  assert.equal(await store.count("security/audit/records/"), historicalCount + 1);
});

test("audit journal batches synchronous events into one fenced HMAC-linked transaction", async () => {
  class CountingStore extends MemoryDurableStateStore {
    auditBatchCommits = 0;
    async commitWithLeases(leases, operations) {
      if (operations.some(operation => operation.key.startsWith("security/audit/records/"))) {
        this.auditBatchCommits += 1;
      }
      return super.commitWithLeases(leases, operations);
    }
  }
  const store = new CountingStore();
  const env = await createAuditedEnvironment(store);
  await env.kernel.flushAuditJournal();
  const beforeRows = await store.list("security/audit/records/");
  const beforeCommits = store.auditBatchCommits;

  for (let index = 0; index < 24; index += 1) {
    const session = env.kernel.createSession({
      appId: "audit.batch." + index,
      uid: "alice"
    });
    const pending = env.core.policy.request(session, "device.camera");
    assert.equal(pending.status, "pending");
  }
  await env.kernel.flushAuditJournal();

  const rows = await store.list("security/audit/records/");
  const appended = rows.slice(beforeRows.length);
  assert.equal(appended.length, 24);
  assert.equal(store.auditBatchCommits - beforeCommits, 1,
    "a synchronous burst is committed as one transaction, not 24 serial IndexedDB transactions");
  for (let index = 0; index < appended.length; index += 1) {
    assert.equal(appended[index].value.sequence, beforeRows.length + index + 1);
    if (index > 0) {
      assert.equal(appended[index].value.previousSeal, appended[index - 1].value.seal);
    }
  }
  const head = await store.get("security/audit/head");
  assert.equal(head.sequence, rows.length);
  assert.equal(head.seal, rows.at(-1).value.seal);
});
