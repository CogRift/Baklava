import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleWebEntry } from "../tools/build-web-entry.mjs";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const buildDirectory = await mkdtemp(join(tmpdir(), "baklava-entry-contract-"));
const assembledPath = join(buildDirectory, "index.html");
await assembleWebEntry({ root: projectRoot, outputPath: assembledPath });
const html = await readFile(assembledPath, "utf8");

test.after(async () => {
  await rm(buildDirectory, { recursive: true, force: true });
});

test("first boot layout has a separate live console beside the progress card", () => {
  assert.match(html, /class="first-boot-layout"/);
  assert.match(html, /<aside class="first-boot-console"[^>]*aria-label="Консоль загрузки"/);
  assert.match(html, /id="first-boot-console-feed"[^>]*role="log"/);
  assert.match(html, /id="first-boot-console-count"/);
  const layout = html.indexOf('class="first-boot-layout"');
  const card = html.indexOf('class="first-boot-card"', layout);
  const consolePanel = html.indexOf('class="first-boot-console"', card);
  assert.ok(layout >= 0 && card > layout && consolePanel > card,
    "progress card and terminal must be sibling regions in one boot layout");
});

test("boot journal logs actual phase operations and bounds retained DOM lines", async () => {
  const boot = await read("../runtime/boot-screen.js");
  assert.match(boot, /const maxLogLines = 240/);
  assert.match(boot, /log\(phaseLabels\[phase\] \+ " — " \+ operation, "info"\)/);
  assert.match(boot, /progress\.packageName/);
  assert.match(boot, /log\("Загрузка остановлена:/);
  assert.match(boot, /log\("Компонент " \+ id \+ ": " \+ message, "warn"\)/);
  assert.match(boot, /window\.BaklavaBoot = Object\.freeze\(\{ update, complete, fail, warn, degrade, log/);
  assert.match(boot, /console\[method\] = \(\.\.\.args\) =>/);
  assert.match(boot, /content\.textContent = String\(message/);
  assert.doesNotMatch(boot, /logFeed\.innerHTML|logFeed\.insertAdjacentHTML/,
    "boot journal output must be inserted as text, never interpreted as markup");
});

test("runtime notice keeps accessible modal, focus and launch-failure behavior", async () => {
  const notice = await read("../runtime/runtime-notice.js");
  const loader = await read("../runtime/host-entry-loader.js");
  assert.match(html, /role="alertdialog"/);
  assert.match(html, /aria-labelledby="runtime-notice-title"/);
  assert.match(notice, /baklava:runtime-notice-dismissed/);
  assert.match(notice, /event\.key === "Escape"/);
  assert.match(notice, /event\.key !== "Tab"/);
  assert.match(notice, /lastFocusedElement/);
  assert.match(notice, /navigator\.clipboard\?\.writeText/);
  assert.match(notice, /registerRuntimeDiagnostics/);
  assert.match(loader, /location\.protocol === "file:"/);
  assert.match(loader, /command: "\.\/run\.sh"/);
  assert.match(loader, /new URL\("\.\.\/runtime\/host-entry\.js/);
});

test("boot terminal is responsive and respects reduced-motion preference", async () => {
  const css = await read("../web/styles.css");
  assert.match(css, /\.first-boot-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(360px, \.82fr\)/s);
  assert.match(css, /@media \(max-width: 900px\)\s*\{[^}]*\.first-boot-layout[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
  assert.match(css, /\.first-boot-console-feed\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.first-boot-log-line[^}]*grid-template-columns/s);
  assert.match(css, /prefers-reduced-motion:\s*reduce[^}]*first-boot-console/s);
});
