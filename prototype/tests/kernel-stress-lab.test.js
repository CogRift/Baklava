import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PerformanceRecorder } from "../test-apps/com.baklava.kernel-stress-lab/code/performance-monitor.js";
import { validateBapManifest } from "../modules/bap-manifest-validator.js";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "../test-apps/com.baklava.kernel-stress-lab");

async function packageEntries() {
  const paths = [
    "manifest.json",
    "code/main.js",
    "code/cpu-stress-worker.js",
    "code/performance-monitor.js",
    "assets/style.css",
    "assets/icon.svg",
    "locales/ru.json",
    "locales/en.json"
  ];
  const entries = new Map();
  for (const path of paths) {
    entries.set(path, new Uint8Array(await readFile(resolve(appDir, path))));
  }
  return entries;
}

test("Kernel Stress Lab package manifest and every referenced entry validate", async () => {
  const entries = await packageEntries();
  const manifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  const validated = validateBapManifest(manifest, entries);
  assert.equal(validated.id, "com.baklava.kernel-stress-lab");
  assert.equal(validated.entry, "code/main.js");
  assert.deepEqual(validated.locales.available, ["ru", "en"]);
  assert.ok(manifest.requested.includes("audio.out.speaker"));
  assert.ok(manifest.requested.includes("system-api.dynarouter.read"));
});

test("performance recorder retains bounded numeric samples and exports CSV/JSON", () => {
  const recorder = new PerformanceRecorder();
  recorder.record({
    atMs: 250,
    scenario: "api",
    eventLoopLagMs: 7.5,
    apiLatencyP95Ms: 12.25,
    cpuSliceP95Ms: null,
    memoryUsedBytes: 4096,
    memoryLimitBytes: 1048576,
    workCount: 12,
    successCount: 11,
    errorCount: 1
  });
  const samples = recorder.samples;
  assert.equal(samples.length, 1);
  assert.equal(samples[0].eventLoopLagMs, 7.5);
  assert.match(recorder.toCSV(), /at_ms,scenario,event_loop_lag_ms/);
  assert.match(recorder.toCSV(), /250,api,7.5,12.25/);
  const json = recorder.toJSON({ scenario: "api" });
  assert.equal(json.format, "baklava-kernel-stress-log-v1");
  assert.equal(json.metadata.scenario, "api");
  assert.equal(json.samples.length, 1);
  samples.push({ atMs: 999 });
  assert.equal(recorder.length, 1);
});

test("performance recorder caps long sessions to its bounded ring buffer", () => {
  const recorder = new PerformanceRecorder();
  for (let index = 0; index < 1900; index++) {
    recorder.record({
      atMs: index * 250,
      scenario: "loop",
      eventLoopLagMs: index % 20,
      memoryUsedBytes: 0
    });
  }
  assert.equal(recorder.length, 1800);
  assert.equal(recorder.samples[0].atMs, 100 * 250);
  assert.equal(recorder.samples.at(-1).atMs, 1899 * 250);
});
