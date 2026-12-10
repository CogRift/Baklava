#!/usr/bin/env node
import { createPrivateKey, createPublicKey, verify as verifyBytes, webcrypto } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { packageSignaturePayload, readBapArchive } from "../modules/bap-archive.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keyPath = process.env.BAKLAVA_BAP_PRIVATE_KEY ||
  resolve(homedir(), ".config/baklava/keys/dev-publisher-private.pem");
const privateKey = createPrivateKey(await readFile(keyPath));
const publicKey = createPublicKey(privateKey);
const decoder = new TextDecoder("utf-8", { fatal: true });
let verified = 0;

for (const directory of ["packages/system", "packages/releases"]) {
  const root = resolve(projectRoot, directory);
  const names = (await readdir(root)).filter(name => name.endsWith(".bap")).sort();
  for (const name of names) {
    const path = join(root, name);
    const archive = await readBapArchive(new Blob([await readFile(path)]));
    const manifest = JSON.parse(decoder.decode(archive.entries.get("manifest.json")));
    const signature = JSON.parse(decoder.decode(archive.entries.get("signature.sig")));
    if (signature.algorithm !== "Ed25519" || typeof signature.signature !== "string" ||
        !/^[a-f0-9]{128}$/i.test(signature.signature)) {
      throw new Error(`${directory}/${name}: invalid Ed25519 signature envelope`);
    }
    const payload = await packageSignaturePayload(archive.entries, webcrypto);
    if (!verifyBytes(null, Buffer.from(payload), publicKey, Buffer.from(signature.signature, "hex"))) {
      throw new Error(`${directory}/${name}: signature verification failed`);
    }
    if (directory === "packages/system" && manifest.id + ".bap" !== name) {
      throw new Error(`${directory}/${name}: filename does not match package id ${manifest.id}`);
    }
    if (directory === "packages/releases" && name !== `${manifest.id}.bap` &&
        !name.startsWith(`${manifest.id}-`)) {
      throw new Error(`${directory}/${name}: filename does not match package id ${manifest.id}`);
    }
    verified++;
  }
}
console.log(`Verified ${verified} Ed25519-signed BAP archives.`);
