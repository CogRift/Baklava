import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("first boot markup remains an independently loaded HTML fragment", async () => {
  const html = await read("../web/fragments/first-boot.html");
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

test("boot journal logs actual operations and bounds retained DOM lines", async () => {
  const boot = await read("../runtime/boot-screen.js");
  assert.match(boot, /const maxLogLines = 240/);
  assert.match(boot, /log\(operation\.startsWith\("\[BOOT\]"\) \? operation : phaseLabels\[phase\]/);
  assert.match(boot, /progress\.packageName/);
  assert.match(boot, /log\("Загрузка остановлена:/);
  assert.match(boot, /log\("Компонент " \+ id \+ ": " \+ message, "warn"\)/);
  assert.match(boot, /window\.BaklavaBoot = Object\.freeze\(\{ update, complete, fail, warn, degrade, log/);
  assert.match(boot, /console\[method\] = \(\.\.\.args\) =>/);
  assert.match(boot, /content\.textContent = String\(message/);
  assert.doesNotMatch(boot, /logFeed\.innerHTML|logFeed\.insertAdjacentHTML/,
    "boot journal output must be inserted as text, never interpreted as markup");
});

test("runtime notice markup is an independent accessible modal fragment", async () => {
  const html = await read("../web/fragments/runtime-notice.html");
  const notice = await read("../runtime/runtime-notice.js");
  const loader = await read("../runtime/host-entry-loader.js");
  assert.match(html, /role="alertdialog"/);
  assert.match(html, /aria-labelledby="runtime-notice-title"/);
  assert.match(html, /id="runtime-notice-copy-diagnostics"/);
  assert.match(notice, /baklava:runtime-notice-dismissed/);
  assert.match(notice, /event\.key === "Escape"/);
  assert.match(notice, /event\.key !== "Tab"/);
  assert.match(notice, /lastFocusedElement/);
  assert.match(notice, /navigator\.clipboard\?\.writeText/);
  assert.match(notice, /registerRuntimeDiagnostics/);
  assert.match(loader, /location\.protocol === "file:"/);
  assert.match(loader, /cd prototype && \.\/run\.sh/);
  assert.match(loader, /new URL\("\.\/module-loader\.js/);
});

test("boot terminal is responsive and respects reduced-motion preference", async () => {
  const css = await read("../priv-app/com.system.design/design.css");
  assert.match(css, /\.first-boot-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(360px, \.82fr\)/s);
  assert.match(css, /@media \(max-width: 900px\)\s*\{[^}]*\.first-boot-layout[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
  assert.match(css, /\.first-boot-console-feed\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.first-boot-log-line[^}]*grid-template-columns/s);
  assert.match(css, /prefers-reduced-motion:\s*reduce[^}]*first-boot-console/s);
  const boot = await read("../runtime/boot-screen.js");
  assert.match(boot, /const packageRows = new Map\(/);
  assert.match(boot, /row\.dataset\.packageId = id/);
  assert.match(boot, /pacman -S /);
  assert.match(boot, /phase === "packages" && logPackage\(progress\)/);
  assert.match(boot, /logFeed\.scrollTop = logFeed\.scrollHeight/);
});

test("the pre-runtime entry paints a terminal before modules are fetched", async () => {
  const html = await read("../../index.html");
  const style = html.indexOf("<style>");
  const body = html.indexOf("<body>");
  const terminal = html.indexOf('class="entry-terminal"');
  assert.ok(style >= 0 && style < body && terminal > body);
  assert.match(html, /background: #080a0d/);
  assert.match(html, /ui-monospace/);
  assert.match(html, /\[BOOT\]/);
});
