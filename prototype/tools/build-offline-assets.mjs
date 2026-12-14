#!/usr/bin/env node
import { readdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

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

const files = [];
for (const root of roots) await collect(resolve(prototypeRoot, root), files);
const assets = [...new Set(files)]
  .map(file => "./prototype/" + relative(prototypeRoot, file).split(sep).join("/"))
  .sort();
const manifest = {
  schema: "baklava-offline-assets-v1",
  version: 1,
  assets
};
await writeFile(outputPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log("Offline runtime manifest:", assets.length, "assets");
