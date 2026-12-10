#!/usr/bin/env node
import { createPrivateKey, createPublicKey, sign as signBytes, verify as verifyBytes, webcrypto } from "node:crypto";
import { readFile, readdir, lstat, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { createStoredZip, packageSignaturePayload, readBapArchive } from "../modules/bap-archive.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = resolve(projectRoot, "test-apps");
const releasesRoot = resolve(projectRoot, "packages/releases");
const keyPath = process.env.BAKLAVA_BAP_PRIVATE_KEY ||
  resolve(homedir(), ".config/baklava/keys/dev-publisher-private.pem");
const publisher = process.env.BAKLAVA_BAP_PUBLISHER || "com.baklava.dev";
const keyId = process.env.BAKLAVA_BAP_KEY_ID || "baklava-dev-local";
const decoder = new TextDecoder("utf-8", { fatal: true });

function parseVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value));
  if (!match) throw new Error(`Invalid semantic version: ${value}`);
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] || "" };
}
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (const key of ["major", "minor", "patch"]) {
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  }
  if (!x.prerelease && y.prerelease) return 1;
  if (x.prerelease && !y.prerelease) return -1;
  return x.prerelease.localeCompare(y.prerelease);
}
function bumpPatch(value) {
  const parsed = parseVersion(value);
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}
function packageFilename(id, version) { return `${id}-${version}.bap`; }

async function collectSource(directory, prefix = "") {
  const entries = new Map();
  for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const absolute = resolve(directory, item.name);
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) throw new Error(`Symlinks are forbidden in BAP source: ${absolute}`);
    const path = prefix ? `${prefix}/${item.name}` : item.name;
    if (info.isDirectory()) {
      for (const [nestedPath, bytes] of await collectSource(absolute, path)) entries.set(nestedPath, bytes);
    } else if (info.isFile() && path !== "signature.sig") {
      if (path !== "manifest.json" && !path.startsWith("code/") &&
          !path.startsWith("assets/") && !path.startsWith("locales/")) {
        throw new Error(`Source path outside permitted BAP roots: ${path}`);
      }
      entries.set(path, new Uint8Array(await readFile(absolute)));
    } else {
      throw new Error(`Unsupported filesystem entry in BAP source: ${absolute}`);
    }
  }
  return entries;
}
function readManifest(entries, sourceName) {
  const bytes = entries.get("manifest.json");
  if (!bytes) throw new Error(`${sourceName}: manifest.json is missing`);
  const manifest = JSON.parse(decoder.decode(bytes));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      !/^[a-z0-9][a-z0-9.-]{2,127}$/i.test(manifest.id || "")) {
    throw new Error(`${sourceName}: manifest identity is invalid`);
  }
  parseVersion(manifest.version);
  if (manifest.entry && typeof manifest.entry !== "string") throw new Error(`${sourceName}: manifest entry is invalid`);
  return manifest;
}
function samePayload(sourceEntries, archiveEntries) {
  const archived = [...archiveEntries.keys()].filter(path => path !== "signature.sig").sort();
  const source = [...sourceEntries.keys()].filter(path => path !== "signature.sig").sort();
  if (source.length !== archived.length || source.some((path, i) => path !== archived[i])) return false;
  return source.every(path => Buffer.from(sourceEntries.get(path)).equals(Buffer.from(archiveEntries.get(path))));
}
async function verifyArchive(entries, publicKey, expected) {
  const signatureBytes = entries.get("signature.sig");
  if (!signatureBytes) return false;
  try {
    const signature = JSON.parse(decoder.decode(signatureBytes));
    const manifest = JSON.parse(decoder.decode(entries.get("manifest.json")));
    if (signature.algorithm !== "Ed25519" || signature.publisher !== publisher ||
        signature.key_id !== keyId || typeof signature.signature !== "string" ||
        !/^[a-f0-9]{128}$/i.test(signature.signature) ||
        (expected && (manifest.id !== expected.id || manifest.version !== expected.version))) return false;
    const payload = await packageSignaturePayload(entries, webcrypto);
    return verifyBytes(null, Buffer.from(payload), publicKey, Buffer.from(signature.signature, "hex"));
  } catch { return false; }
}
async function readRelease(path) {
  const blob = new Blob([await readFile(path)]);
  return readBapArchive(blob);
}
async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, bytes, { mode: 0o644 });
  await rename(temp, path);
}

const privateKey = createPrivateKey(await readFile(keyPath));
if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("BAP publisher key must be Ed25519");
const publicKey = createPublicKey(privateKey);
await mkdir(releasesRoot, { recursive: true });
const apps = (await readdir(sourceRoot, { withFileTypes: true }))
  .filter(item => item.isDirectory()).map(item => item.name).sort();
let built = 0, unchanged = 0, bumped = 0;

for (const appDirName of apps) {
  const appDir = resolve(sourceRoot, appDirName);
  let entries = await collectSource(appDir);
  let manifest = readManifest(entries, appDirName);
  if (manifest.id !== appDirName) throw new Error(`${appDirName}: directory name must match manifest id ${manifest.id}`);
  let version = manifest.version;
  let filename = packageFilename(manifest.id, version);
  let output = resolve(releasesRoot, filename);
  let existing = null;

  try { existing = await readRelease(output); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }

  if (existing && samePayload(entries, existing.entries)) {
    if (await verifyArchive(existing.entries, publicKey, { id: manifest.id, version })) {
      console.log(`Unchanged ${manifest.id}@${version}`);
      unchanged++;
      continue;
    }
    console.warn(`Repairing invalid signature: ${filename}`);
  } else if (existing) {
    // Published versions are immutable. Auto-increment patch instead of replacing
    // a release that may already be installed or mirrored by another repository.
    const previousVersion = version;
    do {
      version = bumpPatch(version);
      filename = packageFilename(manifest.id, version);
      output = resolve(releasesRoot, filename);
      try { existing = await readRelease(output); }
      catch (error) { if (error?.code === "ENOENT") { existing = null; } else throw error; }
      if (existing && samePayload(entries, existing.entries) &&
          await verifyArchive(existing.entries, publicKey, { id: manifest.id, version })) break;
      if (existing) throw new Error(`${manifest.id}: ${filename} already exists with different content; resolve release history manually`);
    } while (existing);
    manifest = { ...manifest, version };
    entries.set("manifest.json", new TextEncoder().encode(JSON.stringify(manifest, null, 2) + "\n"));
    await writeAtomic(resolve(appDir, "manifest.json"), entries.get("manifest.json"));
    console.log(`Version bumped ${manifest.id}: ${previousVersion} -> ${version}`);
    bumped++;
    if (existing) {
      console.log(`Unchanged ${manifest.id}@${version}`);
      unchanged++;
      continue;
    }
  }

  // Refuse to publish a downgrade relative to any existing release of this app.
  const priorVersions = [];
  for (const file of await readdir(releasesRoot)) {
    const match = new RegExp(`^${manifest.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(.+)\\.bap$`).exec(file);
    if (match) {
      try { priorVersions.push(match[1]); } catch {}
    }
  }
  const newest = priorVersions.filter(value => { try { parseVersion(value); return true; } catch { return false; } })
    .sort(compareVersions).at(-1);
  if (newest && compareVersions(version, newest) < 0) {
    throw new Error(`${manifest.id}: refusing version downgrade ${version}; newest release is ${newest}`);
  }

  const payload = await packageSignaturePayload(entries, webcrypto);
  const signature = signBytes(null, Buffer.from(payload), privateKey).toString("hex");
  entries.set("signature.sig", new TextEncoder().encode(JSON.stringify({
    algorithm: "Ed25519", publisher, key_id: keyId, signature
  }) + "\n"));
  const archiveBlob = createStoredZip(new Map([...entries].sort(([a], [b]) => a.localeCompare(b))));
  const bytes = new Uint8Array(await archiveBlob.arrayBuffer());
  await writeAtomic(output, bytes);
  const verified = await readRelease(output);
  if (!samePayload(entries, verified.entries) ||
      !(await verifyArchive(verified.entries, publicKey, { id: manifest.id, version }))) {
    throw new Error(`Post-build signature verification failed: ${filename}`);
  }
  console.log(`Built ${filename} (${verified.fileCount} files, ${bytes.byteLength} bytes)`);
  built++;
}

// Refresh ordinary-app descriptors immediately so `build:apps` is independently
// publishable. Keep system and externally managed entries; replace IDs backed by
// the current test-app source tree with metadata from their signed archive.
const repositoryPath = resolve(projectRoot, "packages/repository", "index.json");
let previousRepository = { schema: "baklava-bap-repository-v1", packages: [] };
try { previousRepository = JSON.parse(await readFile(repositoryPath, "utf8")); }
catch (error) { if (error?.code !== "ENOENT") throw error; }
const sourceAppIds = new Set();
const appDescriptors = [];
for (const appDirName of apps) {
  const sourceManifest = readManifest(await collectSource(resolve(sourceRoot, appDirName)), appDirName);
  sourceAppIds.add(sourceManifest.id);
  const filename = packageFilename(sourceManifest.id, sourceManifest.version);
  const archive = await readRelease(resolve(releasesRoot, filename));
  const signedManifest = JSON.parse(decoder.decode(archive.entries.get("manifest.json")));
  if (signedManifest.id !== sourceManifest.id || signedManifest.version !== sourceManifest.version ||
      !(await verifyArchive(archive.entries, publicKey, { id: sourceManifest.id, version: sourceManifest.version }))) {
    throw new Error(`Catalogue refused an unsigned or mismatched release: ${filename}`);
  }
  appDescriptors.push({
    id: signedManifest.id,
    name: signedManifest.name,
    description: signedManifest.description || "",
    category: signedManifest.category || "other",
    version: signedManifest.version,
    filename,
    url: "/packages/releases/" + filename,
    systemPackage: false
  });
}
const retainedEntries = (previousRepository.packages || []).filter(item => !sourceAppIds.has(item.id));
const packages = [...retainedEntries, ...appDescriptors].sort((a, b) => a.id.localeCompare(b.id));
const catalogueUnchanged = JSON.stringify(previousRepository.packages || []) === JSON.stringify(packages);
const repository = {
  schema: "baklava-bap-repository-v1",
  generatedAt: catalogueUnchanged && previousRepository.generatedAt ? previousRepository.generatedAt : new Date().toISOString(),
  packages
};
const repositoryBytes = Buffer.from(JSON.stringify(repository, null, 2) + "\n");
let repositoryChanged = true;
try { repositoryChanged = !(await readFile(repositoryPath)).equals(repositoryBytes); }
catch (error) { if (error?.code !== "ENOENT") throw error; }
if (repositoryChanged) await writeAtomic(repositoryPath, repositoryBytes);

console.log(`Application packages: ${built} built, ${unchanged} unchanged, ${bumped} automatic patch bumps; repository index ${repositoryChanged ? "updated" : "unchanged"}.`);
