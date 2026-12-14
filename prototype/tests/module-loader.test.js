import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("repository root entrypoint supports root and project-site deployment paths", async () => {
  const html = await read("../../index.html");
  const bootstrap = await read("../runtime/host-entry-loader.js");
  assert.match(html, /<main id="baklava-root"/);
  assert.ok(html.includes('href="./prototype/web/favicon.svg"'));
  assert.ok(html.includes('src="./prototype/runtime/host-entry-loader.js?v=0.2.2"'));
  assert.doesNotMatch(html, /@include|\.build\/web/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.ok(bootstrap.includes('new URL("../../", scriptURL)'));
  assert.ok(bootstrap.includes('new URL("service-worker.js", appBaseURL)'));
  assert.ok(bootstrap.includes('{ scope: appBaseURL.pathname, updateViaCache: "none" }'));
  assert.ok(bootstrap.includes("await registration.update()"));
  assert.ok(bootstrap.includes("waitForWorkerActivation(pendingWorker)"));
  assert.ok(bootstrap.includes("await navigator.serviceWorker.ready"));
  assert.ok(bootstrap.includes("await waitForController()"));
  assert.ok(bootstrap.includes("const offlineCacheReady = await prepareOfflineCache"));
  assert.ok(!bootstrap.includes("void prepareOfflineCache"));
  assert.ok(!bootstrap.includes("setTimeout"));
  assert.ok(!bootstrap.includes("Promise.race"));
});

test("runtime loader fetches HTML and local vendor modules while CSS stays package-owned", async () => {
  const loader = await read("../runtime/module-loader.js");
  const designService = await read("../priv-app/com.system.design/service.js");
  const designCss = await read("../priv-app/com.system.design/design.css");
  const editorFieldCss = await read("../priv-app/com.system.design/editor-field.css");
  const graphEditor = await read("../priv-app/com.system.dynarouter.ui/entry.js");
  assert.ok(loader.includes("web/fragments/first-boot.html"));
  assert.ok(loader.includes("web/fragments/runtime-notice.html"));
  assert.ok(loader.includes("fetchModuleFile"));
  assert.ok(loader.includes('credentials: "same-origin"'));
  assert.ok(loader.includes('cache: "no-cache"'));
  assert.ok(loader.includes("export async function importModule"));
  assert.ok(!loader.includes("loadStylesheet"));
  assert.ok(!loader.includes("web/styles.css"));
  assert.ok(!loader.includes("modules/editor-field.css"));
  assert.ok(loader.includes('loadClassicScript("vendor/nacl-fast.min.js"'));
  assert.ok(loader.includes('template.content.querySelector("script")'));
  assert.ok(loader.includes("Duplicate DOM id in HTML modules"));
  assert.ok(loader.includes('import("./host-entry.js'));
  assert.ok(designService.includes('import "./design.css";'));
  assert.ok(designService.includes('import "./editor-field.css";'));
  assert.ok(designCss.includes(".md3-dialog-surface"));
  assert.ok(editorFieldCss.includes(".system-editor-field__viewport"));
  assert.ok(graphEditor.includes('import "./graph-editor.css";'),
    "Graph Editor owns its app-specific stylesheet in its own package");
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
