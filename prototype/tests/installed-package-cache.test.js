import test from "node:test";
import assert from "node:assert/strict";
import { createInstalledPackageSourceCache } from "../modules/installed-package-cache.js";

test("installed package cache reads only the selected entry's static dependency graph", async () => {
  const sources = new Map([
    ["code/main.js", 'export { mount } from "./main-view.js";'],
    ["code/main-view.js", 'import { value } from "./shared.js"; export const mount = () => value;'],
    ["code/details.js", 'import { value } from "./shared.js"; export const mount = () => value;'],
    ["code/shared.js", 'export const value = 42;'],
    ["code/unrelated.js", 'export const unrelated = true;']
  ]);
  const reads = [];
  const cache = createInstalledPackageSourceCache({
    systemServices: {
      async listInstalledModules() { return [...sources.keys()]; },
      async readInstalledModule(_appId, path) { reads.push(path); return sources.get(path); },
      async readInstalledAsset() { return ".app { color: red }"; }
    },
    memoryBudget: () => 1024 * 1024
  });
  const loaded = await cache.load("com.example.app", "code/details.js");
  assert.deepEqual(Object.keys(loaded.modules).sort(), ["code/details.js", "code/shared.js"]);
  assert.deepEqual(reads.sort(), ["code/details.js", "code/shared.js"]);
  assert.equal(loaded.styles, ".app { color: red }");
});

test("idle prepare warms source strings gradually and memory pressure evicts LRU entries", async () => {
  const sources = new Map([
    ["code/main.js", 'export { mount } from "./view.js";'],
    ["code/view.js", 'export function mount() {}'],
    ["code/unrelated.js", 'export const unused = true;']
  ]);
  const reads = [];
  const cache = createInstalledPackageSourceCache({
    systemServices: {
      async listInstalledModules() { return [...sources.keys()]; },
      async readInstalledModule(_appId, path) { reads.push(path); return sources.get(path); }
    },
    memoryBudget: () => 1024 * 1024
  });
  const prepared = await cache.prepare("com.example.app", "code/main.js");
  assert.equal(prepared.prepared, true);
  assert.deepEqual(reads.sort(), ["code/main.js", "code/view.js"]);
  assert.equal(cache.status().entries, 2);
  cache.trim(0);
  assert.equal(cache.status().entries, 0);
  assert.equal(cache.status().bytes, 0);
});

test("installed package prewarm is skipped when there is no memory headroom", async () => {
  let reads = 0;
  const cache = createInstalledPackageSourceCache({
    systemServices: {
      async listInstalledModules() { return ["code/main.js"]; },
      async readInstalledModule() { reads++; return "export default 1;"; }
    },
    memoryBudget: () => 0
  });
  const result = await cache.prepare("com.example.app");
  assert.equal(result.prepared, false);
  assert.equal(result.reason, "memory_budget");
  assert.equal(reads, 0);
});
