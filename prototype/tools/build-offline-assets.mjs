#!/usr/bin/env node
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const prototypeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(prototypeRoot, "runtime", "offline-assets.json");
const roots = ["runtime", "modules", "web", "vendor"];
const extensions = new Set([".js", ".mjs", ".wasm", ".json", ".html", ".svg", ".css"]);

async function collect(directory, output = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const absolute = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      await collect(absolute, output);
    } else if (entry.isFile() && extensions.has(entry.name.slice(entry.name.lastIndexOf(".")))) {
      if (absolute !== outputPath) output.push(absolute);
    }
  }
  return output;
}

const collected = [];
for (const root of roots) await collect(resolve(prototypeRoot, root), collected);
const files = [...new Set(collected)].sort();
const assets = files
  .map(file => "./prototype/" + relative(prototypeRoot, file).split(sep).join("/"))
  .sort();

const buildHash = createHash("sha256");
for (const file of files) {
  buildHash.update(relative(prototypeRoot, file).split(sep).join("/"));
  buildHash.update(await readFile(file));
}
const buildId = buildHash.digest("hex").slice(0, 16);
const manifest = {
  schema: "baklava-offline-assets-v1",
  version: 1,
  buildId,
  assets
};
await writeFile(outputPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

// The Service Worker script changes whenever any precached runtime file changes.
// A new cache generation is then installed atomically before the new worker claims
// clients, so cache-first serving cannot pin stale code across deployments.
const serviceWorkerPath = resolve(prototypeRoot, "..", "service-worker.js");
const serviceWorkerSource = await readFile(serviceWorkerPath, "utf8");
const nextCacheName = "baklava-static-" + buildId;
const updatedServiceWorker = serviceWorkerSource.replace(
  /const CACHE_NAME = "baklava-static-[a-z0-9-]+";/,
  "const CACHE_NAME = \"" + nextCacheName + "\";"
);
if (!updatedServiceWorker.includes('const CACHE_NAME = "' + nextCacheName + '";')) {
  throw new Error("Could not update the Service Worker cache generation");
}
await writeFile(serviceWorkerPath, updatedServiceWorker, "utf8");
console.log("Offline runtime manifest:", assets.length, "assets · cache", nextCacheName);
