import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createCryptoProvider } from "../modules/crypto-provider.js";

globalThis.self ||= globalThis;
vm.runInThisContext(readFileSync(new URL("../vendor/nacl-fast.min.js", import.meta.url), "utf8"));

const nativeRandom = { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) };

test("HTTP fallback computes SHA-256 without SubtleCrypto", async () => {
  const crypto = createCryptoProvider(nativeRandom);
  const input = new TextEncoder().encode("abc");
  const actual = Buffer.from(await crypto.subtle.digest("SHA-256", input)).toString("hex");
  const expected = Buffer.from(await webcrypto.subtle.digest("SHA-256", input)).toString("hex");
  assert.equal(actual, expected);
});

test("HTTP fallback generates and verifies HMAC-SHA-256", async () => {
  const crypto = createCryptoProvider(nativeRandom);
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const message = new TextEncoder().encode("Baklava");
  const signature = await crypto.subtle.sign("HMAC", key, message);
  assert.equal(await crypto.subtle.verify("HMAC", key, signature, message), true);
  assert.equal(await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode("tampered")), false);
});

test("HTTP fallback verifies Ed25519 BAP signatures", async () => {
  const crypto = createCryptoProvider(nativeRandom);
  const pair = generateKeyPairSync("ed25519");
  const message = new TextEncoder().encode("signed package");
  const signature = sign(null, message, pair.privateKey);
  const publicKey = await crypto.subtle.importKey("spki", pair.publicKey.export({ format: "der", type: "spki" }), { name: "Ed25519" }, false, ["verify"]);
  assert.equal(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, message), true);
  assert.equal(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, new TextEncoder().encode("tampered")), false);
});

test("HTTP fallback refuses to initialize without a secure random source", () => {
  assert.throws(() => createCryptoProvider({}), /secure random source/);
});

test("HTTPS provider preserves native non-extractable CryptoKeys for IndexedDB durability", async () => {
  const crypto = createCryptoProvider(webcrypto);
  const key = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]
  );
  assert.equal(key.type, "secret");
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, "HMAC");
  assert.deepEqual([...key.usages].sort(), ["sign", "verify"]);
  const message = new TextEncoder().encode("persistent-kernel-key");
  const signature = await crypto.subtle.sign("HMAC", key, message);
  assert.equal(await crypto.subtle.verify("HMAC", key, signature, message), true);
  assert.equal(await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode("changed")), false);
});
