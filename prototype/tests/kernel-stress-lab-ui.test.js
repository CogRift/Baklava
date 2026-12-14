import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "../test-apps/com.baklava.kernel-stress-lab");

test("KSL composes its surface through the system UX and Animation services", async () => {
  const source = await readFile(resolve(app, "code/main.js"), "utf8");
  assert.match(source, /core\.ux\.createLayout/);
  assert.match(source, /core\.ux\.createFab/);
  assert.match(source, /core\.animation\.create/);
  assert.match(source, /await uxLayout\?\.dispose/);
});

test("KSL includes real CPU, GPU framebuffer and render-tree workloads", async () => {
  const source = await readFile(resolve(app, "code/main.js"), "utf8");
  assert.match(source, /sliceMs = 20 \+/);
  assert.match(source, /core\.process\.spawn/);
  const worker = await readFile(resolve(app, "code/cpu-stress-worker.js"), "utf8");
  assert.match(worker, /process\.on\("SIGTERM"/);
  assert.match(worker, /performance\.now\(\) \+ 24/);
  assert.match(source, /getContext\("webgl2"/);
  assert.match(source, /texImage2D/);
  assert.match(source, /createFramebuffer/);
  assert.match(source, /index < 10000/);
  assert.match(source, /requestAnimationFrame/);
});

test("KSL exercises the system UX and Animation APIs under concurrent API load", async () => {
  const source = await readFile(resolve(app, "code/main.js"), "utf8");
  assert.match(source, /core\.ux\.createLayout/);
  assert.match(source, /core\.animation\.create/);
  assert.match(source, /core\.kernel\.router\.list/);
  assert.match(source, /core\.process\.status/);
});

test("KSL exposes a bounded run window and a manual stop path", async () => {
  const source = await readFile(resolve(app, "code/main.js"), "utf8");
  assert.match(source, /MAX_DURATION_SECONDS = 120/);
  assert.match(source, /MAX_CALLS_PER_SECOND = 256/);
  assert.match(source, /function stopTest\(/);
  assert.match(source, /stopRequested/);
});
