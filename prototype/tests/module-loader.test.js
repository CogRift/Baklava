import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("repository root entrypoint supports root and project-site deployment paths", async () => {
  const html = await read("../../index.html");
  const bootstrap = await read("../runtime/host-entry-loader.js");
  assert.match(html, /<main id="baklava-root"/);
  assert.ok(html.includes('href="./prototype/web/favicon.svg"'));
  assert.ok(html.includes('src="./prototype/runtime/host-entry-loader.js?v=0.2.0"'));
  assert.doesNotMatch(html, /@include|\.build\/web/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.ok(bootstrap.includes('new URL("../../", scriptURL)'));
  assert.ok(bootstrap.includes('new URL("service-worker.js", appBaseURL)'));
  assert.ok(bootstrap.includes("{ scope: appBaseURL.pathname }"));
});

test("runtime loader fetches independent HTML, CSS and arbitrary module files", async () => {
  const loader = await read("../runtime/module-loader.js");
  assert.match(loader, /web\/fragments\/first-boot\.html/);
  assert.match(loader, /web\/fragments\/runtime-notice\.html/);
  assert.match(loader, /fetchModuleFile/);
  assert.match(loader, /credentials: "same-origin"/);
  assert.match(loader, /cache: "no-cache"/);
  assert.match(loader, /export async function importModule/);
  assert.match(loader, /loadStylesheet\("web\/styles\.css"/);
  assert.match(loader, /loadStylesheet\("modules\/editor-field\.css"/);
  assert.match(loader, /loadClassicScript\("vendor\/nacl-fast\.min\.js"/);
  assert.match(loader, /template\.content\.querySelector\("script"\)/);
  assert.match(loader, /Duplicate DOM id in HTML modules/);
  assert.match(loader, /import\("\.\/host-entry\.js/);
});

test("static assets are downloaded at runtime and retain the existing prototype URL space", async () => {
  const server = await read("../serve.py");
  const root = await read("../../index.html");
  assert.match(server, /REPOSITORY_ROOT = ROOT\.parent/);
  assert.match(server, /return str\(REPOSITORY_ROOT \/ "index\.html"\)/);
  assert.match(server, /request_path == "\/service-worker\.js"/);
  assert.match(server, /request_path\.startswith\("\/prototype\/"\)/);
  assert.doesNotMatch(server, /build-web-entry|Assembling the browser entrypoint|\.build.*web.*index/);
  assert.ok(root.includes('href="./prototype/web/favicon.svg"'));
});

test("development and build commands never assemble a finished HTML document", async () => {
  const prototypePackage = JSON.parse(await read("../package.json"));
  const rootPackage = JSON.parse(await read("../../package.json"));
  assert.equal(prototypePackage.scripts.dev, "python3 ./serve.py");
  assert.equal(prototypePackage.scripts.build, "node tools/build-all.mjs");
  assert.doesNotMatch(prototypePackage.scripts.verify, /build:web/);
  assert.equal(prototypePackage.scripts["build:web"], undefined);
  assert.equal(rootPackage.scripts["build:web"], undefined);
  const run = await read("../run.sh");
  assert.doesNotMatch(run, /build-web-entry/);
});
