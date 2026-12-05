import test from "node:test";
import assert from "node:assert/strict";
import { KernelError } from "../modules/contracts.js";
import {
  createDurableStateStore,
  IndexedDbDurableStateStore,
  MemoryDurableStateStore
} from "../modules/durable-state-store.js";

test("Durable state factory uses an in-memory adapter when IndexedDB is unavailable", () => {
  const store = createDurableStateStore({ indexedDB: null });
  assert.equal(store instanceof MemoryDurableStateStore, true);
  assert.equal(store.persistent, false);
});

test("Memory durable store commits multiple records atomically and returns detached copies", async () => {
  const store = new MemoryDurableStateStore();
  const result = await store.commit([
    { type: "put", key: "kernel.modules/demo", value: { version: 1, bytes: new Uint8Array([1, 2]) } },
    { type: "put", key: "system.extensions/theme", value: { priority: 10 } }
  ]);
  assert.equal(result.committed, true);
  const loaded = await store.get("kernel.modules/demo");
  loaded.bytes[0] = 99;
  assert.deepEqual(await store.get("kernel.modules/demo"), {
    version: 1, bytes: new Uint8Array([1, 2])
  });
  assert.equal((await store.list("kernel.modules/")).length, 1);
  assert.equal(await store.get("missing"), null);
});

test("durable store counts a key prefix without materializing record values", async () => {
  const store = new MemoryDurableStateStore();
  await store.commit([
    { type: "put", key: "security/audit/records/0001", value: { payload: "large one" } },
    { type: "put", key: "security/audit/records/0002", value: { payload: "large two" } },
    { type: "put", key: "security/audit/head", value: { sequence: 2 } },
    { type: "put", key: "security/grants/app/capability", value: { enabled: true } }
  ]);
  assert.equal(await store.count("security/audit/records/"), 2);
  assert.equal(await store.count("security/missing/"), 0);
  assert.equal(await store.count(""), 4);
  await store.commit([{ type: "delete", key: "security/audit/records/0001" }]);
  assert.equal(await store.count("security/audit/records/"), 1);
  await assert.rejects(store.count("x".repeat(257)), error => error.code === "EINVAL");
});

test("Memory durable store validates operation batches before mutating state", async () => {
  const store = new MemoryDurableStateStore();
  await store.commit([{ type: "put", key: "kernel.modules/existing", value: { version: 1 } }]);
  await assert.rejects(store.commit([
    { type: "put", key: "kernel.modules/other", value: { version: 2 } },
    { type: "put", key: "../escape", value: {} }
  ]), error => error.code === "EINVAL");
  assert.equal(await store.get("kernel.modules/other"), null);
  assert.deepEqual(await store.get("kernel.modules/existing"), { version: 1 });
});

test("Durable state rejects cycles, functions, accessors and oversized records", async () => {
  const store = new MemoryDurableStateStore();
  const cycle = {};
  cycle.self = cycle;
  await assert.rejects(store.commit([{ type: "put", key: "x", value: cycle }]),
    error => error.code === "EINVAL");
  await assert.rejects(store.commit([{ type: "put", key: "x", value: { method() {} } }]),
    error => error.code === "EINVAL");
  const accessor = {};
  Object.defineProperty(accessor, "secret", { enumerable: true, get() { return 1; } });
  await assert.rejects(store.commit([{ type: "put", key: "x", value: accessor }]),
    error => error.code === "EINVAL");
  await assert.rejects(store.commit([{ type: "put", key: "x", value: new Uint8Array(65 * 1024 * 1024) }]),
    error => error.code === "E2BIG");
});

test("Durable state only accepts bounded stable key names and delete is atomic", async () => {
  const store = new MemoryDurableStateStore();
  await assert.rejects(store.get("../bad"), error => error.code === "EINVAL");
  await store.commit([
    { type: "put", key: "system.extensions/a", value: { version: 1 } },
    { type: "put", key: "system.extensions/b", value: { version: 2 } }
  ]);
  await store.commit([{ type: "delete", key: "system.extensions/a" }]);
  assert.equal(await store.get("system.extensions/a"), null);
  assert.deepEqual(await store.get("system.extensions/b"), { version: 2 });
});

test("Memory durable store reuses a non-exported HMAC key for snapshot verification", async () => {
  const store = new MemoryDurableStateStore();
  const keyA = await store.getOrCreateCryptoKey("security/test-hmac");
  const keyB = await store.getOrCreateCryptoKey("security/test-hmac");
  assert.equal(keyA, keyB);
  assert.equal(keyA.extractable, false);
  const bytes = new TextEncoder().encode("signed snapshot");
  const signature = await crypto.subtle.sign("HMAC", keyA, bytes);
  assert.equal(await crypto.subtle.verify("HMAC", keyB, signature, bytes), true);
  assert.equal(await crypto.subtle.verify("HMAC", keyB, signature, new TextEncoder().encode("changed")), false);
});


test("Durable leases serialize owners, renew with fencing tokens and release safely", async () => {
  const store = new MemoryDurableStateStore();
  let now = 1000;
  const clock = () => now;
  const first = await store.acquireLease("migrations/locks/kernel", { ttlMs: 1000, now: clock });
  await assert.rejects(
    store.acquireLease("migrations/locks/kernel", { ttlMs: 1000, now: clock }),
    error => error.code === "EBUSY"
  );
  now += 900;
  const renewed = await first.renew();
  assert.equal(renewed.expiresAt, 2900);
  now = 2901;
  const second = await store.acquireLease("migrations/locks/kernel", { ttlMs: 1000, now: clock });
  await assert.rejects(first.renew(), error => error.code === "ELEASELOST");
  await first.release();
  await assert.rejects(
    store.acquireLease("migrations/locks/kernel", { ttlMs: 1000, now: clock }),
    error => error.code === "EBUSY"
  );
  await second.release();
  const third = await store.acquireLease("migrations/locks/kernel", { ttlMs: 1000, now: clock });
  await third.commit([{ type: "put", key: "fenced/test", value: { owner: "third" } }]);
  assert.deepEqual(await store.get("fenced/test"), { owner: "third" });
  await third.release();
});

test("durable lease commit checks ownership and applies records atomically", async () => {
  const store = new MemoryDurableStateStore();
  let now = 1000;
  const clock = () => now;
  const first = await store.acquireLease("fs/locks/alice/app", { ttlMs: 1000, now: clock });
  now = 2001;
  const second = await store.acquireLease("fs/locks/alice/app", { ttlMs: 1000, now: clock });
  await assert.rejects(first.commit([
    { type: "put", key: "fs/users/alice/app/a", value: { content: "stale" } },
    { type: "put", key: "fs/users/alice/app/b", value: { content: "stale" } }
  ]), error => error.code === "ELEASELOST");
  assert.equal(await store.get("fs/users/alice/app/a"), null);
  await second.commit([
    { type: "put", key: "fs/users/alice/app/a", value: { content: "current" } },
    { type: "put", key: "fs/users/alice/app/b", value: { content: "current" } }
  ]);
  assert.deepEqual(await store.get("fs/users/alice/app/a"), { content: "current" });
  assert.deepEqual(await store.get("fs/users/alice/app/b"), { content: "current" });
  await second.release();
});

test("IndexedDB adapter rejects cleanly when no compatible IndexedDB provider is injected", () => {
  assert.throws(() => new IndexedDbDurableStateStore({ indexedDB: null }),
    error => error instanceof KernelError && error.code === "ENOSYS");
});


test("durable store commits package, multiple user roots and grants under multiple fencing leases atomically", async () => {
  const store = new MemoryDurableStateStore();
  const first = await store.acquireLease("apps/locks/multi", { ttlMs: 10000 });
  const alice = await store.acquireLease("fs/locks/alice/multi", { ttlMs: 10000 });
  const bob = await store.acquireLease("fs/locks/bob/multi", { ttlMs: 10000 });
  await store.commitWithLeases([first, alice, bob], [
    { type: "put", key: "apps/multi/meta", value: { version: "2.0.0" } },
    { type: "put", key: "fs/users/alice/multi/file", value: { value: "alice" } },
    { type: "put", key: "fs/users/bob/multi/file", value: { value: "bob" } },
    { type: "put", key: "security/grants/alice/multi/cap", value: { capability: "cap" } }
  ]);
  assert.equal((await store.get("apps/multi/meta")).version, "2.0.0");
  assert.equal((await store.get("fs/users/alice/multi/file")).value, "alice");
  assert.equal((await store.get("fs/users/bob/multi/file")).value, "bob");

  await alice.release();
  const replacement = await store.acquireLease("fs/locks/alice/multi", { ttlMs: 10000 });
  await assert.rejects(store.commitWithLeases([first, alice, bob], [
    { type: "put", key: "apps/multi/meta", value: { version: "3.0.0" } }
  ]), error => error.code === "ELEASELOST");
  assert.equal((await store.get("apps/multi/meta")).version, "2.0.0");
  await Promise.all([first.release(), replacement.release(), bob.release()]);
});
