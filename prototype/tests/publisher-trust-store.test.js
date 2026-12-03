import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes, webcrypto } from "node:crypto";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { PublisherTrustStore } from "../modules/publisher-trust-store.js";

const publisher = "com.test.publisher";
const usages = ["system-extension"];
const actor = { authorized: true, appId: "com.system.test" };

function keyPair() {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey,
    publicKeySpki: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  };
}

function createStore(storage, audit = async () => {}) {
  return new PublisherTrustStore({
    storage,
    cryptoProvider: webcrypto,
    authorize: async (principal, capability) => {
      if (!principal?.authorized || capability !== "system-api.publishers.manage") {
        throw Object.assign(new Error("publisher trust denied"), { code: "EACCES" });
      }
    },
    audit
  });
}

function signedExtensionRecord(privateKey, keyId, digest = "a".repeat(64)) {
  const message = Buffer.from([
    "baklava-system-extension-v1", publisher, keyId, digest
  ].join("\n"));
  const signature = signBytes(null, message, privateKey).toString("hex");
  return {
    sha256: digest,
    signature: JSON.stringify({
      schema: "baklava-system-extension-signature-v1",
      algorithm: "Ed25519",
      publisher,
      key_id: keyId,
      digest,
      signature
    })
  };
}

test("publisher trust enrolls Ed25519 keys durably and verifies only declared usage", async () => {
  const storage = new MemoryDurableStateStore();
  const events = [];
  const trust = createStore(storage, async (_actor, type, detail) => events.push({ type, detail }));
  const pair = keyPair();
  const enrolled = await trust.enroll(actor, {
    publisher,
    keyId: "key-2026-a",
    publicKeySpki: pair.publicKeySpki,
    usages
  });
  assert.equal(enrolled.status, "active");
  assert.match(enrolled.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(enrolled.auditRecorded, true);
  assert.equal(await trust.verifySystemExtension(signedExtensionRecord(pair.privateKey, "key-2026-a")), true);
  assert.equal(await trust.resolvePublicKey(publisher, "key-2026-a", "bap"), null);
  assert.equal(events.length, 1);
});

test("publisher trust is deny-by-default and all mutations require system authorization", async () => {
  const trust = createStore(new MemoryDurableStateStore());
  const pair = keyPair();
  await assert.rejects(trust.enroll({ authorized: false }, {
    publisher, keyId: "key-denied", publicKeySpki: pair.publicKeySpki, usages
  }), error => error.code === "EACCES");
  assert.deepEqual(await trust.list(actor), []);
  assert.equal(await trust.verifySystemExtension(signedExtensionRecord(pair.privateKey, "key-denied")), false);
});

test("publisher revoke takes effect immediately and revoked key IDs cannot be re-enrolled", async () => {
  const storage = new MemoryDurableStateStore();
  const trust = createStore(storage);
  const pair = keyPair();
  await trust.enroll(actor, { publisher, keyId: "key-revoke", publicKeySpki: pair.publicKeySpki, usages });
  assert.equal(await trust.verifySystemExtension(signedExtensionRecord(pair.privateKey, "key-revoke")), true);
  const revoked = await trust.revoke(actor, publisher, "key-revoke", "compromised");
  assert.equal(revoked.status, "revoked");
  assert.equal(await trust.verifySystemExtension(signedExtensionRecord(pair.privateKey, "key-revoke")), false);
  assert.equal(await trust.resolvePublicKey(publisher, "key-revoke", "system-extension"), null);
  await assert.rejects(trust.enroll(actor, {
    publisher, keyId: "key-revoke", publicKeySpki: pair.publicKeySpki, usages
  }), error => error.code === "EEXIST");
});

test("publisher rotation atomically revokes the old key and activates the new key", async () => {
  const storage = new MemoryDurableStateStore();
  const trust = createStore(storage);
  const oldPair = keyPair();
  const nextPair = keyPair();
  await trust.enroll(actor, {
    publisher, keyId: "key-old", publicKeySpki: oldPair.publicKeySpki, usages
  });
  const result = await trust.rotate(actor, {
    publisher,
    oldKeyId: "key-old",
    newKeyId: "key-new",
    publicKeySpki: nextPair.publicKeySpki,
    usages,
    reason: "scheduled_rotation"
  });
  assert.equal(result.previous.status, "revoked");
  assert.equal(result.current.status, "active");
  assert.equal(await trust.verifySystemExtension(signedExtensionRecord(oldPair.privateKey, "key-old")), false);
  assert.equal(await trust.verifySystemExtension(signedExtensionRecord(nextPair.privateKey, "key-new")), true);
  assert.deepEqual((await trust.list(actor)).map(record => [record.keyId, record.status]), [
    ["key-new", "active"], ["key-old", "revoked"]
  ]);
});

test("publisher trust records are HMAC-sealed and tampering fails closed", async () => {
  const storage = new MemoryDurableStateStore();
  const trust = createStore(storage);
  const pair = keyPair();
  await trust.enroll(actor, {
    publisher, keyId: "key-tamper", publicKeySpki: pair.publicKeySpki, usages
  });
  const recordKey = "security/publishers/" + publisher + "/key-tamper";
  const record = await storage.get(recordKey);
  await storage.commit([{
    type: "put",
    key: recordKey,
    value: { ...record, status: "revoked", revokedAt: null }
  }]);
  await assert.rejects(trust.resolvePublicKey(publisher, "key-tamper", "system-extension"),
    error => error.code === "E_INTEGRITY");
});

test("publisher trust registry survives manager reconstruction and exposes revocations", async () => {
  const storage = new MemoryDurableStateStore();
  const pair = keyPair();
  const first = createStore(storage);
  await first.enroll(actor, {
    publisher, keyId: "key-persistent", publicKeySpki: pair.publicKeySpki, usages
  });
  await first.revoke(actor, publisher, "key-persistent", "test revoke");
  const second = createStore(storage);
  const records = await second.list(actor, { publisher });
  assert.equal(records.length, 1);
  assert.equal(records[0].status, "revoked");
  assert.equal(await second.verifySystemExtension(signedExtensionRecord(pair.privateKey, "key-persistent")), false);
});
