import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("the pre-runtime document paints the full-screen boot terminal before scripts", async () => {
  const html = await read("../../index.html");
  const style = html.indexOf("<style>");
  const body = html.indexOf("<body>");
  const terminal = html.indexOf('class="boot-terminal-screen"');
  const loader = html.indexOf("host-entry-loader.js");
  assert.ok(style >= 0 && style < body && terminal > body && loader > terminal);
  assert.match(html, /background: #080a0d/);
  assert.match(html, /ui-monospace/);
  assert.match(html, /id="first-boot-console-feed"/);
  assert.match(html, /id="entry-loading"/);
  assert.match(html, /aria-busy="true"/);
});

test("the runtime boot fragment continues the same terminal without a second progress surface", async () => {
  const html = await read("../web/fragments/first-boot.html");
  assert.match(html, /id="first-boot-screen" class="boot-terminal-screen"/);
  assert.match(html, /id="first-boot-console-feed"[^>]*role="log"/);
  assert.match(html, /id="first-boot-console-count"/);
  assert.match(html, /id="first-boot-error"/);
  assert.match(html, /id="first-boot-retry"/);
  assert.match(html, /id="first-boot-copy"/);
  assert.doesNotMatch(html, /first-boot-card|first-boot-layout|first-boot-progress-track|<aside/);
});

test("early loader status survives fragment replacement and is replayed into the journal", async () => {
  const loader = await read("../runtime/host-entry-loader.js");
  const moduleLoader = await read("../runtime/module-loader.js");
  const boot = await read("../runtime/boot-screen.js");
  assert.match(loader, /window\.BaklavaBootPrelude/);
  assert.match(loader, /function recordStatus\(status\)/);
  assert.match(loader, /BaklavaBootPrelude\.push/);
  assert.match(moduleLoader, /onStatus\("HTML modules \/ local dependencies"\)/);
  assert.match(moduleLoader, /onStatus\("system shell \/ runtime entry"\)/);
  assert.match(moduleLoader, /root\.setAttribute\("aria-busy", "true"\)/);
  assert.match(boot, /const prelude = Array\.isArray\(window\.BaklavaBootPrelude\)/);
  assert.match(boot, /for \(const item of prelude\)/);
  assert.match(boot, /root\?\.setAttribute\("aria-busy", "false"\)/);
});

test("boot journal reports all five real phases, bounded output and mutable package rows", async () => {
  const boot = await read("../runtime/boot-screen.js");
  assert.match(boot, /const phaseOrder = \["kernel", "packages", "services", "desktop", "applications"\]/);
  assert.match(boot, /kernel: "kernel initialization"/);
  assert.match(boot, /packages: "signed system BAP provisioning"/);
  assert.match(boot, /services: "system service deployment"/);
  assert.match(boot, /desktop: "desktop preparation"/);
  assert.match(boot, /applications: "application registration"/);
  assert.match(boot, /const maxLogLines = 240/);
  assert.match(boot, /const packageRows = new Map\(/);
  assert.match(boot, /row\.dataset\.packageId = id/);
  assert.match(boot, /checking installed version/);
  assert.match(boot, /downloading archive/);
  assert.match(boot, /verifying manifest and signature/);
  assert.match(boot, /already current/);
  assert.match(boot, /journalEntry/);
  assert.match(boot, /packageOutcomeLabels/);
  assert.match(boot, /content\.textContent = text/);
  assert.match(boot, /logFeed\.scrollTop = logFeed\.scrollHeight/);
  assert.doesNotMatch(boot, /logFeed\.innerHTML|logFeed\.insertAdjacentHTML/);
});

test("terminal layout fills the viewport and respects mobile and reduced-motion settings", async () => {
  const html = await read("../../index.html");
  assert.match(html, /\.boot-terminal-screen\s*\{[^}]*position: fixed;[^}]*inset: 0;/s);
  assert.match(html, /\.boot-terminal-feed\s*\{[^}]*overflow: auto/s);
  assert.match(html, /@media \(max-width: 520px\)/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
});

test("runtime notice markup remains an independent accessible modal fragment", async () => {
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
  assert.match(loader, /new URL\("\.\/module-loader\.js/);
});
