#!/usr/bin/env node
import { createPrivateKey, sign as signBytes } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { createStoredZip, packageSignaturePayload } from "../modules/bap-archive.js";

const [appArg, outputArg] = process.argv.slice(2);
if (!appArg || !outputArg) {
  console.error("Usage: node tools/sign-bap.mjs <app-source-dir> <output-file.bap>");
  process.exit(2);
}
const appDir = resolve(appArg);
const output = resolve(outputArg);
const keyPath = process.env.BAKLAVA_BAP_PRIVATE_KEY ||
  resolve(homedir(), ".config/baklava/keys/dev-publisher-private.pem");
const privateKey = createPrivateKey(await readFile(keyPath));
if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Publisher key must be Ed25519");

async function collect(dir, prefix = "") {
  const result = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const absolute = resolve(dir, item.name);
    if (item.isSymbolicLink()) throw new Error("Symlinks are not allowed in BAP source: " + absolute);
    const rel = prefix ? prefix + "/" + item.name : item.name;
    if (item.isDirectory()) result.push(...await collect(absolute, rel));
    else if (item.isFile() && rel !== "signature.sig") result.push([rel, new Uint8Array(await readFile(absolute))]);
    else if (!item.isFile()) throw new Error("Unsupported filesystem entry: " + absolute);
  }
  return result;
}

const entries = new Map(await collect(appDir).then(items => items.sort(([a],[b]) => a.localeCompare(b))));
if (!entries.has("manifest.json")) throw new Error("manifest.json is required");
for (const path of entries.keys()) {
  if (path !== "manifest.json" && !path.startsWith("code/") &&
      !path.startsWith("assets/") && !path.startsWith("locales/")) {
    throw new Error("Source path outside permitted BAP roots: " + path);
  }
}
const payload = await packageSignaturePayload(entries, globalThis.crypto);
const signature = signBytes(null, Buffer.from(payload), privateKey).toString("hex");
entries.set("signature.sig", JSON.stringify({
  algorithm: "Ed25519",
  publisher: process.env.BAKLAVA_BAP_PUBLISHER || "com.baklava.dev",
  key_id: "baklava-dev-local",
  signature
}) + "\n");
const archive = createStoredZip(entries);
await writeFile(output, new Uint8Array(await archive.arrayBuffer()), { mode: 0o644 });
console.log("Signed", output, "with baklava-dev-local (Ed25519);", entries.size, "entries");
