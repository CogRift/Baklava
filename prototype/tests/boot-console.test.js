import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("first boot layout has a separate live console beside the progress card", async () => {
  const html = await read("../web/index.html");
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
  const html = await read("../web/index.html");
  assert.match(html, /const maxLogLines = 240/);
  assert.match(html, /log\(phaseLabels\[phase\] \+ " — " \+ operation, "info"\)/);
  assert.match(html, /progress\.packageName/);
  assert.match(html, /log\("Загрузка остановлена:/);
  assert.match(html, /log\("Компонент " \+ id \+ ": " \+ message, "warn"\)/);
  assert.match(html, /window\.BaklavaBoot = Object\.freeze\(\{ update, complete, fail, warn, degrade, log/);
  assert.match(html, /console\[method\] = \(\.\.\.args\) =>/);
  assert.match(html, /content\.textContent = String\(message/);
  assert.doesNotMatch(html, /logFeed\.innerHTML|logFeed\.insertAdjacentHTML/,
    "boot journal output must be inserted as text, never interpreted as markup");
});

test("boot terminal is responsive and respects reduced-motion preference", async () => {
  const css = await read("../web/styles.css");
  assert.match(css, /\.first-boot-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(360px, \.82fr\)/s);
  assert.match(css, /@media \(max-width: 900px\)\s*\{[^}]*\.first-boot-layout[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
  assert.match(css, /\.first-boot-console-feed\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.first-boot-log-line[^}]*grid-template-columns/s);
  assert.match(css, /prefers-reduced-motion:\s*reduce[^}]*first-boot-console/s);
});
