#!/usr/bin/env node
import { createPrivateKey, sign as signBytes, webcrypto } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { createStoredZip } from "../modules/bap-archive.js";
import { computePackageDigest } from "../modules/package-integrity.js";

const [sourceArg, outputArg] = process.argv.slice(2);
if (!sourceArg || !outputArg) {
  console.error("Usage: node tools/sign-system-extension.mjs <extension-source-dir> <output-file.bsm>");
  process.exit(2);
}
const source = resolve(sourceArg);
const output = resolve(outputArg);
if (!/\.bsm$/i.test(output)) throw new Error("Output file must use the .bsm extension");
const keyPath = process.env.BAKLAVA_EXTENSION_PRIVATE_KEY ||
  resolve(homedir(), ".config/baklava/keys/dev-publisher-private.pem");
const publisher = process.env.BAKLAVA_EXTENSION_PUBLISHER || "com.baklava.dev";
const keyId = process.env.BAKLAVA_EXTENSION_KEY_ID || "baklava-dev-local";
const idPattern = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
if (!idPattern.test(publisher) || !idPattern.test(keyId)) {
  throw new Error("Publisher and key IDs must be stable ASCII identifiers");
}
const privateKey = createPrivateKey(await readFile(keyPath));
if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Publisher key must be Ed25519");

async function collect(directory, prefix = "") {
  const result = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const absolute = resolve(directory, item.name);
    if (item.isSymbolicLink()) throw new Error("Symlinks are not allowed in .bsm source: " + absolute);
    const path = prefix ? prefix + "/" + item.name : item.name;
    if (item.isDirectory()) result.push(...await collect(absolute, path));
    else if (item.isFile()) result.push([path, new Uint8Array(await readFile(absolute))]);
    else throw new Error("Unsupported filesystem entry: " + absolute);
  }
  return result;
}

const sourceFiles = await collect(source);
const entries = new Map(sourceFiles);
if (!entries.has("extension.json") || !entries.has("payload.json")) {
  throw new Error("extension.json and payload.json are required");
}
for (const path of entries.keys()) {
  if (path !== "extension.json" && path !== "payload.json" && !path.startsWith("files/")) {
    throw new Error("Only extension.json, payload.json and files/** are allowed: " + path);
  }
}
const decoder = new TextDecoder("utf-8", { fatal: true });
const descriptor = JSON.parse(decoder.decode(entries.get("extension.json")));
const payload = JSON.parse(decoder.decode(entries.get("payload.json")));
if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
  throw new Error("payload.json must contain an object");
}
const resources = {};
for (const [path, content] of entries) {
  if (path.startsWith("files/")) resources[path.slice("files/".length)] = Buffer.from(content).toString("base64");
}
if (Object.keys(resources).length) {
  if (payload.files !== undefined) throw new Error("payload.json cannot predefine files");
  payload.files = resources;
}
const digest = await computePackageDigest({ descriptor, payload }, webcrypto);
const message = Buffer.from([
  "baklava-system-extension-v1", publisher, keyId, digest
].join("\n"));
const signature = signBytes(null, message, privateKey).toString("hex");
entries.set("signature.json", new TextEncoder().encode(JSON.stringify({
  schema: "baklava-system-extension-signature-v1",
  algorithm: "Ed25519",
  publisher,
  key_id: keyId,
  digest,
  signature
}) + "\n"));
const archive = createStoredZip(entries);
await writeFile(output, new Uint8Array(await archive.arrayBuffer()), { mode: 0o644 });
console.log("Signed", output, "with", publisher + "/" + keyId, "(Ed25519);", entries.size, "entries");
