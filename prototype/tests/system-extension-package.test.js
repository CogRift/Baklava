import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { webcrypto } from "node:crypto";
import { createStoredZip } from "../modules/bap-archive.js";
import { computePackageDigest } from "../modules/package-integrity.js";
import {
  readSystemExtensionPackage,
  verifySystemExtensionSignature
} from "../modules/system-extension-package.js";
import { SystemExtensionManager } from "../modules/system-extension-manager.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";

const encoder = new TextEncoder();
const publisher = "com.test.publisher";
const keyId = "test-ed25519-2026";
const pair = generateKeyPairSync("ed25519");
const publicSpki = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");

function makeDescriptor(overrides = {}) {
  return {
    id: "com.test.system.metrics",
    version: "1.0.0",
    type: "system-module",
    targets: [],
    dependencies: [],
    conflicts: [],
    capabilities: [],
    priority: 0,
    extensionPoints: [],
    ...overrides
  };
}

async function makePackage({
  mutateEntries = null,
  name = "com.test.system.metrics.bsm",
  descriptor: descriptorOverrides = {},
  payload: payloadOverrides = { entry: "main.js" }
} = {}) {
  const descriptor = makeDescriptor(descriptorOverrides);
  const rawPayload = { ...payloadOverrides };
  const resource = encoder.encode("export function start() { return true; }");
  const payload = {
    ...rawPayload,
    files: { "main.js": Buffer.from(resource).toString("base64") }
  };
  const sha256 = await computePackageDigest({ descriptor, payload }, webcrypto);
  const message = encoder.encode([
    "baklava-system-extension-v1", publisher, keyId, sha256
  ].join("\n"));
  const signature = signBytes(null, Buffer.from(message), pair.privateKey).toString("hex");
  const entries = new Map([
    ["extension.json", encoder.encode(JSON.stringify(descriptor))],
    ["payload.json", encoder.encode(JSON.stringify(rawPayload))],
    ["files/main.js", resource],
    ["signature.json", encoder.encode(JSON.stringify({
      schema: "baklava-system-extension-signature-v1",
      algorithm: "Ed25519",
      publisher,
      key_id: keyId,
      digest: sha256,
      signature
    }))]
  ]);
  mutateEntries?.(entries);
  const blob = createStoredZip(entries);
  Object.defineProperty(blob, "name", { value: name });
  return blob;
}

const trustedVerifier = record => verifySystemExtensionSignature(record, {
  resolveTrustedKey: async (issuer, id, usage) =>
    issuer === publisher && id === keyId && usage === "system-extension" ? publicSpki : null,
  cryptoProvider: webcrypto
});

test(".bsm parser reads a separate System Extension package and hashes its resources", async () => {
  const file = await makePackage();
  const record = await readSystemExtensionPackage(file, { cryptoProvider: webcrypto });
  assert.equal(record.descriptor.id, "com.test.system.metrics");
  assert.equal(record.descriptor.type, "system-module");
  assert.equal(record.publisher, publisher);
  assert.equal(record.publisherKeyId, keyId);
  assert.equal(record.fileCount, 4);
  assert.equal(record.resourceCount, 1);
  assert.equal(Buffer.from(record.payload.files["main.js"], "base64").toString(),
    "export function start() { return true; }");
  assert.equal(await trustedVerifier(record), true);
});

test(".bsm preview exposes trust status without activating an extension", async () => {
  let starts = 0;
  const manager = new SystemExtensionManager({
    verifySignature: trustedVerifier,
    authorize: async () => true,
    loadSystemModule: async () => ({
      start: async () => { starts += 1; },
      healthCheck: async () => true,
      stop: async () => {}
    }),
    storage: new MemoryDurableStateStore()
  });
  const preview = await manager.previewArchive(await makePackage());
  assert.equal(preview.canInstall, true);
  assert.equal(preview.signatureValid, true);
  assert.equal(preview.digestValid, true);
  assert.equal(preview.publisher, publisher);
  assert.equal(starts, 0);
  assert.equal(manager.status().installed, 0);
});

test(".bsm install requires explicit confirmation, then runs the existing staged lifecycle", async () => {
  let starts = 0;
  const manager = new SystemExtensionManager({
    verifySignature: trustedVerifier,
    authorize: async () => true,
    loadSystemModule: async () => ({
      start: async () => { starts += 1; },
      healthCheck: async () => true,
      stop: async () => {}
    }),
    storage: new MemoryDurableStateStore()
  });
  const file = await makePackage();
  await assert.rejects(manager.installArchive({ appId: "system" }, file), error => error.code === "ECANCELED");
  assert.equal(manager.status().installed, 0);
  const installed = await manager.installArchive({ appId: "system" }, file, { confirmed: true });
  assert.equal(installed.id, "com.test.system.metrics");
  assert.equal(installed.state, "ready");
  assert.equal(starts, 1);
});

test("bootstrap uses its durable publisher trust registry for .bsm preview, install and revocation", async () => {
  const env = createPrototypeEnvironment();
  await env.ready;
  await env.publisherTrust.enroll(env.systemSession, {
    publisher,
    keyId,
    publicKeySpki: publicSpki,
    usages: ["system-extension"]
  });
  const file = await makePackage({
    descriptor: { type: "overlay", priority: 17 },
    payload: { resources: { "theme.accent": "#445566" } }
  });
  const preview = await env.systemExtensions.previewArchive(file);
  assert.equal(preview.canInstall, true);
  assert.equal(preview.signatureValid, true);
  const installed = await env.systemExtensions.installArchive(env.systemSession, file, { confirmed: true });
  assert.equal(installed.state, "ready");
  assert.equal(env.systemExtensions.resources()["theme.accent"], "#445566");

  await env.publisherTrust.revoke(env.systemSession, publisher, keyId, "integration test");
  const revokedPreview = await env.systemExtensions.previewArchive(file);
  assert.equal(revokedPreview.signatureValid, false);
  assert.equal(revokedPreview.canInstall, false);
});

test(".bsm parser rejects tampering, unknown paths and non-.bsm files", async () => {
  const tampered = await makePackage({
    mutateEntries(entries) { entries.set("files/main.js", encoder.encode("changed")); }
  });
  await assert.rejects(readSystemExtensionPackage(tampered, { cryptoProvider: webcrypto }),
    error => error.code === "E_INTEGRITY");

  const unexpected = await makePackage({
    mutateEntries(entries) { entries.set("executable.js", encoder.encode("alert(1)")); }
  });
  // The added file also invalidates the signed digest; path policy must reject first.
  await assert.rejects(readSystemExtensionPackage(unexpected, { cryptoProvider: webcrypto }),
    error => error.code === "EACCES");

  const wrongExtension = await makePackage({ name: "application.bap" });
  await assert.rejects(readSystemExtensionPackage(wrongExtension, { cryptoProvider: webcrypto }),
    error => error.code === "EINVAL");
});
