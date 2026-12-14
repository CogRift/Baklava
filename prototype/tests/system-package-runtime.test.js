import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readBapArchive } from "../modules/bap-archive.js";
import { createSystemPackageRuntime } from "../modules/system-package-runtime.js";
import { hasMainActivity } from "../modules/activity-eligibility.js";

test("system package runtime resolves a side-effect CSS import without import.meta.url", async () => {
  const sources = new Map([
    ["code/main.js", 'export { mountGraphEditor } from "./priv-app/com.system.dynarouter.ui/entry.js";'],
    ["code/priv-app/com.system.dynarouter.ui/entry.js",
      'import "./graph-editor.css"; export function mountGraphEditor() {}'],
    ["code/priv-app/com.system.dynarouter.ui/graph-editor.css",
      ".router-graph-editor { color: rgb(1, 2, 3); }"],
    ["code/worker.js",
      'export { runResourceMonitorWorker as run } from "./priv-app/com.system.process-monitor/worker.js";'],
    ["code/priv-app/com.system.process-monitor/worker.js",
      "export function runResourceMonitorWorker() { return Promise.resolve(); }"]
  ]);
  const blobs = new Map();
  let nextUrl = 0;
  class FakeBlob {
    constructor(parts, options = {}) {
      this.source = parts.map(part => String(part)).join("");
      this.type = options.type || "";
    }
  }
  const URLApi = {
    createObjectURL(blob) {
      const url = "blob:system-package-test/" + (++nextUrl);
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURL(url) { blobs.delete(url); }
  };
  let importedSource = "";
  const packageScopes = [];
  const runtime = createSystemPackageRuntime({
    systemServices: {
      async listInstalledCodeFiles(_appId, uid, distribution) {
        packageScopes.push(["list", uid, distribution]);
        return [...sources.keys()];
      },
      async readInstalledModule(_appId, path, uid, distribution) {
        packageScopes.push(["read", uid, distribution]);
        assert.ok(sources.has(path), "only package-listed modules may be read");
        return sources.get(path);
      }
    },
    BlobCtor: FakeBlob,
    URLApi,
    importModule: async url => {
      importedSource = blobs.get(url)?.source || "";
      return { mountGraphEditor() {} };
    }
  });

  const loaded = await runtime.load("com.system.dynarouter.ui");
  assert.ok(packageScopes.length > 1);
  assert.ok(packageScopes.every(([, uid, distribution]) => uid === "system" && distribution === "system"),
    "system package reads must be pinned to the global system distribution, never a same-ID user package");
  assert.ok(importedSource.includes("export { mountGraphEditor }"));
  const entryBlob = [...blobs.values()].find(blob =>
    blob.source.includes("export function mountGraphEditor")
  );
  assert.ok(entryBlob, "entry module should be materialized");
  assert.ok(entryBlob.source.includes('import "blob:system-package-test/'));
  const cssBlob = [...blobs.values()].find(blob =>
    blob.source.includes("router-graph-editor") && blob.source.includes("createElement('style')")
  );
  assert.ok(cssBlob, "CSS must be materialized as a JavaScript style module");
  assert.ok(cssBlob.source.includes("rgb(1, 2, 3)"));
  assert.equal(sources.get("code/priv-app/com.system.dynarouter.ui/entry.js").includes("import.meta.url"), false);
  const workerUrl = await loaded.getModuleUrl("code/worker.js");
  assert.match(workerUrl, /^blob:system-package-test\//);
  const workerBlob = blobs.get(workerUrl);
  assert.ok(workerBlob?.source.includes("export { runResourceMonitorWorker as run }"));
  assert.ok(workerBlob?.source.includes("from \"blob:system-package-test/"),
    "worker entry's relative imports must be rewritten to package-owned Blob URLs");
  assert.throws(() => loaded.getModuleUrl("../outside.js"), /not installed/);

  loaded.dispose();
  assert.equal(blobs.size, 0, "all package Blob URLs must be revoked on dispose");
});


test("signed Resource Monitor BAP contains its Worker entry and isolated polling model", async () => {
  const path = new URL("../packages/system/com.system.process-monitor.bap", import.meta.url);
  const archive = await readBapArchive(new Blob([await readFile(path)]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const workerEntryPath = "code/worker.js";
  const workerPath = "code/priv-app/com.system.process-monitor/worker.js";
  const uiPath = "code/priv-app/com.system.process-monitor/entry.js";
  const workerEntry = new TextDecoder().decode(archive.entries.get(workerEntryPath) || new Uint8Array());
  const worker = new TextDecoder().decode(archive.entries.get(workerPath) || new Uint8Array());
  const ui = new TextDecoder().decode(archive.entries.get(uiPath) || new Uint8Array());

  assert.equal(manifest.id, "com.system.process-monitor");
  assert.equal(manifest.version, "0.2.5");
  assert.equal(manifest.system.workerEntry, workerEntryPath);
  assert.ok(workerEntry.includes("runResourceMonitorWorker as run"));
  assert.ok(worker.includes("createResourceMonitorWorkerModel"));
  assert.ok(worker.includes("maxProcesses"));
  assert.ok(worker.includes("process.ui.commit"), "all process inventory/model/VDOM work runs in the Worker");
  assert.ok(worker.includes("process.ui.onEvent"), "Host Compositor events return to the Worker model");
  assert.ok(ui.includes("createHostCompositor"), "the trusted host adapter owns DOM/composition");
  assert.ok(ui.includes("COMPOSITOR_ACK"), "Host Compositor commits are acknowledged over Kernel IPC");
  assert.equal(ui.includes("innerHTML"), false, "the host adapter has no string-to-DOM rendering path");
});

test("signed Graph Editor BAP consumes the System Design EditorField API without bundling its camera", async () => {
  const path = new URL("../packages/system/com.system.dynarouter.ui.bap", import.meta.url);
  const bytes = await readFile(path);
  const archive = await readBapArchive(new Blob([bytes]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const entryPath = "code/priv-app/com.system.dynarouter.ui/entry.js";
  const editorPath = "code/priv-app/com.system.dynarouter.ui/graph-editor.js";
  const cssPath = "code/priv-app/com.system.dynarouter.ui/graph-editor.css";
  const entry = new TextDecoder().decode(archive.entries.get(entryPath) || new Uint8Array());
  const editor = new TextDecoder().decode(archive.entries.get(editorPath) || new Uint8Array());
  const css = new TextDecoder().decode(archive.entries.get(cssPath) || new Uint8Array());

  assert.equal(manifest.id, "com.system.dynarouter.ui");
  assert.equal(manifest.version, "0.3.20");
  assert.ok(archive.entries.has(cssPath), "Graph Editor skin remains in the signed package");
  assert.ok(entry.includes("core.design.createEditorField(options, session)"));
  assert.ok(entry.includes("core.design.attachEditorField(created?.element || created, options, session)"));
  assert.ok(editor.includes("this.createEditorField({"));
  assert.doesNotMatch(entry + editor, /(?:import|new)\s+.*(?:editor-field\.js|EditorFieldCamera)/);
  assert.equal(archive.entries.has("code/modules/editor-field.js"), false,
    "the app must not ship a private copy of the system camera");
  assert.equal(archive.entries.has("code/modules/editor-field.css"), false,
    "shared EditorField layout styles are provided by the system shell");
  assert.ok(entry.includes('import "./graph-editor.css"'));
  assert.equal(entry.includes("import.meta.url"), false);
  assert.ok(css.includes(".router-graph-editor"));
  assert.ok(css.includes("--editor-field-grid-color"));
});


test("signed Design Service BAP contains the post-compositor Display Effects implementation", async () => {
  const path = new URL("../packages/system/com.system.design.bap", import.meta.url);
  const archive = await readBapArchive(new Blob([await readFile(path)]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const servicePath = "code/priv-app/com.system.design/service.js";
  const effectsPath = "code/modules/grayscale.js";
  const runtimePath = "code/modules/visual-graph-runtime.js";
  const service = new TextDecoder().decode(archive.entries.get(servicePath) || new Uint8Array());
  const effects = new TextDecoder().decode(archive.entries.get(effectsPath) || new Uint8Array());
  const runtime = new TextDecoder().decode(archive.entries.get(runtimePath) || new Uint8Array());

  assert.equal(manifest.id, "com.system.design");
  assert.equal(manifest.version, "0.2.10");
  assert.ok(service.includes('import "./design.css";'));
  assert.ok(service.includes('import "./editor-field.css";'));
  assert.ok(archive.entries.has("code/priv-app/com.system.design/design.css"));
  assert.ok(archive.entries.has("code/priv-app/com.system.design/editor-field.css"));
  assert.ok(service.includes("kind: rendered.kind"), "service must return the typed DisplayFrame contract");
  assert.ok(service.includes("compositorBase(stage, graph)"), "Compositor must consume the graph-connected base constant");
  assert.ok(effects.includes("kind: \"DisplayFrame\""));
  assert.ok(effects.includes("compositedFrame.renderObject?.kind !== \"RenderObject\""));
  assert.ok(runtime.includes("display-effects"));
  assert.ok(runtime.includes("value?.kind !== \"DisplayFrame\""));
});


test("signed Volume system activity uses the horizontal channel layout and Design API vertical faders", async () => {
  const path = new URL("../packages/system/com.system.volume.bap", import.meta.url);
  const archive = await readBapArchive(new Blob([await readFile(path)]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const entry = new TextDecoder().decode(archive.entries.get(
    "code/priv-app/com.system.volume/entry.js"
  ) || new Uint8Array());
  assert.equal(manifest.id, "com.system.volume");
  assert.equal(manifest.version, "0.1.8");
  assert.equal(manifest.desktop, true,
    "the explicit desktop flag controls shortcut visibility independently from its icon asset");
  assert.ok(manifest.activities?.some(activity => activity.id === "main"));
  assert.equal(manifest.system?.role, "ui");
  assert.equal(manifest.system?.uiExport, "mountVolumePanel");
  assert.equal(manifest.activities?.[0]?.screen, true);
  assert.equal(hasMainActivity(manifest), true, "the signed screen-bearing main activity is eligible for the desktop launcher");
  assert.equal(manifest.defaultRoles?.includes("desktop") ?? false, false,
    "a desktop shortcut must not claim the system desktop-provider role");
  assert.equal(manifest.activities?.[0]?.defaultRoles?.includes("desktop") ?? false, false);
  assert.ok(entry.includes("volume-panel-channels"));
  assert.ok(entry.includes("VerticalSlider"));
  assert.ok(entry.includes("audio-channel:"));
  assert.ok(entry.includes("audio-app:"));
  const styles = await readFile(new URL("../priv-app/com.system.design/design.css", import.meta.url), "utf8");
  assert.match(styles, /\.volume-panel > \.design-row\.volume-panel-channels\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(styles, /\.md3-vertical-slider-track/);
  assert.match(styles, /\.md3-vertical-slider-fill/);
  assert.match(styles, /\.md3-vertical-slider-thumb/);
});

test("service entry loads only its own dependency branch and not main or UI code", async () => {
  const sources = new Map([
    ["code/main.js", 'export { start } from "./service.js"; export { mount } from "./ui.js";'],
    ["code/service.js", 'import { shared } from "./shared.js"; export const start = () => shared;'],
    ["code/ui.js", 'import { shared } from "./shared.js"; export const mount = () => shared;'],
    ["code/shared.js", 'export const shared = "loaded";']
  ]);
  const reads = [];
  const blobs = new Map();
  let sequence = 0;
  class FakeBlob {
    constructor(parts, options = {}) { this.source = parts.join(""); this.type = options.type || ""; }
  }
  const URLApi = {
    createObjectURL(blob) { const url = "blob:lazy/" + (++sequence); blobs.set(url, blob); return url; },
    revokeObjectURL(url) { blobs.delete(url); }
  };
  const runtime = createSystemPackageRuntime({
    systemServices: {
      async listInstalledCodeFiles() { return [...sources.keys()]; },
      async readInstalledModule(_id, path) { reads.push(path); return sources.get(path); }
    },
    BlobCtor: FakeBlob,
    URLApi,
    memoryBudget: () => 1024 * 1024,
    importModule: async url => ({ source: blobs.get(url)?.source || "" })
  });
  const loaded = await runtime.load("com.example.lazy", "code/service.js");
  assert.ok(loaded.module.source.includes('from "blob:lazy/'));
  assert.ok(reads.includes("code/service.js"));
  assert.ok(reads.includes("code/shared.js"));
  assert.equal(reads.includes("code/main.js"), false);
  assert.equal(reads.includes("code/ui.js"), false);
  await loaded.release();
});

test("idle prepare warms module URLs without importing and pressure cleanup evicts them", async () => {
  const sources = new Map([
    ["code/ui.js", 'import { value } from "./shared.js"; export const mount = () => value;'],
    ["code/shared.js", 'export const value = 42;']
  ]);
  const blobs = new Map();
  let sequence = 0;
  let imports = 0;
  class FakeBlob { constructor(parts, options = {}) { this.source = parts.join(""); this.type = options.type || ""; } }
  const URLApi = {
    createObjectURL(blob) { const url = "blob:warm/" + (++sequence); blobs.set(url, blob); return url; },
    revokeObjectURL(url) { blobs.delete(url); }
  };
  let budget = 1024 * 1024;
  const runtime = createSystemPackageRuntime({
    systemServices: {
      async listInstalledCodeFiles() { return [...sources.keys()]; },
      async readInstalledModule(_id, path) { return sources.get(path); }
    },
    BlobCtor: FakeBlob,
    URLApi,
    memoryBudget: () => budget,
    importModule: async () => { imports++; return { mount() {} }; }
  });
  const warmed = await runtime.prepare("com.example.warm", ["code/ui.js"]);
  assert.equal(warmed.prepared, true);
  assert.equal(imports, 0, "warming only materializes source modules; it does not execute them");
  assert.equal(runtime.status().entries, 1);
  assert.ok(runtime.status().bytes > 0);
  budget = 0;
  runtime.trim();
  assert.equal(runtime.status().entries, 0);
  assert.equal(runtime.status().bytes, 0);
  assert.equal(blobs.size, 0, "eviction revokes all cached but unimported Blob URLs");
});

test("idle prepare is skipped when browser memory headroom is unknown or exhausted", async () => {
  let reads = 0;
  const runtime = createSystemPackageRuntime({
    systemServices: {
      async listInstalledCodeFiles() { return ["code/ui.js"]; },
      async readInstalledModule() { reads++; return "export default 1;"; }
    },
    memoryBudget: () => 0,
    importModule: async () => ({})
  });
  const result = await runtime.prepare("com.example.no-memory", ["code/ui.js"]);
  assert.equal(result.prepared, false);
  assert.equal(result.reason, "memory_budget");
  assert.equal(reads, 0);
});


test("concurrent package prewarm and demand load share module reads without false cycle errors", async () => {
  const sources = new Map([
    ["code/ui.js", 'import { shared } from "./shared.js"; export const mount = () => shared;'],
    ["code/shared.js", 'export const shared = 42;']
  ]);
  const readCounts = new Map();
  const blobs = new Map();
  let sequence = 0;
  class FakeBlob { constructor(parts, options = {}) { this.source = parts.join(""); this.type = options.type || ""; } }
  const URLApi = {
    createObjectURL(blob) { const url = "blob:concurrent/" + (++sequence); blobs.set(url, blob); return url; },
    revokeObjectURL(url) { blobs.delete(url); }
  };
  const runtime = createSystemPackageRuntime({
    systemServices: {
      async listInstalledCodeFiles() { return [...sources.keys()]; },
      async readInstalledModule(_id, path) {
        readCounts.set(path, (readCounts.get(path) || 0) + 1);
        await new Promise(resolve => setTimeout(resolve, 2));
        return sources.get(path);
      }
    },
    BlobCtor: FakeBlob,
    URLApi,
    memoryBudget: () => 1024 * 1024,
    importModule: async () => ({ mount() {} })
  });
  const [prepared, loaded] = await Promise.all([
    runtime.prepare("com.example.concurrent", ["code/ui.js"]),
    runtime.load("com.example.concurrent", "code/ui.js")
  ]);
  assert.equal(loaded.module.mount instanceof Function, true);
  assert.equal(readCounts.get("code/ui.js"), 1);
  assert.equal(readCounts.get("code/shared.js"), 1);
  await loaded.release();
  assert.equal(prepared.prepared, true);
});


test("signed Installer BAP imports the system AnchoredDialog semantic API", async () => {
  const path = new URL("../packages/system/com.system.installer.bap", import.meta.url);
  const archive = await readBapArchive(new Blob([await readFile(path)]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const entry = new TextDecoder().decode(archive.entries.get(
    "code/priv-app/com.system.installer/entry.js"
  ) || new Uint8Array());
  const semantics = new TextDecoder().decode(archive.entries.get(
    "code/modules/semantic-components.js"
  ) || new Uint8Array());
  assert.equal(manifest.id, "com.system.installer");
  assert.equal(manifest.version, "0.2.16");
  assert.equal(manifest.desktop, true);
  assert.equal(manifest.category, "system");
  assert.deepEqual(manifest.activities.map(item => item.id), ["main", "store", "details"]);
  assert.equal(manifest.activities.find(item => item.id === "store")?.screen, true);
  assert.equal(manifest.activities.find(item => item.id === "details")?.inputSchema?.required?.[0], "packageId");
  assert.equal(manifest.defaultRoles?.includes("desktop") ?? false, false);
  assert.match(entry, /import \{ AnchoredDialog \} from ".*semantic-components\.js"/);
  assert.ok(entry.includes('fieldKey: "app-profile:"'),
    "the signed Installer BAP must expose direct privilege selectors on installed app cards");
  assert.ok(entry.includes("core.ux?.createScreenSequence"),
    "the signed Installer BAP must create its optional UX-owned screen sequence");
  assert.ok(entry.includes("screenSequence.setActiveScreen(targetActivityId, nextData)"),
    "navigation updates the UX active-screen ID and input data together");
  assert.ok(entry.includes('screenSequence?.slot(activeActivityId, "content")'),
    "each Installer screen renders into its own UX layout slot");
  assert.equal(entry.includes("core.activities?.startActivity"), false,
    "switching Installer screens must not create another Activity window");
  assert.ok(entry.includes('action: "security-profile"'),
    "profile changes must use the dedicated App Manager action without needing a package file");
  assert.ok(semantics.includes("export function AnchoredDialog"));
  assert.ok(semantics.includes("anchorId: props.anchorId"),
    "Select semantic helpers preserve stable Design anchor IDs");
});


test("signed Animation system BAP owns the standalone timeline and spring runtime", async () => {
  const path = new URL("../packages/system/com.system.animation.bap", import.meta.url);
  const archive = await readBapArchive(new Blob([await readFile(path)]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const service = new TextDecoder().decode(archive.entries.get(
    "code/priv-app/com.system.animation/service.js"
  ) || new Uint8Array());
  const runtime = new TextDecoder().decode(archive.entries.get(
    "code/modules/animation-runtime.js"
  ) || new Uint8Array());

  assert.equal(manifest.id, "com.system.animation");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.system?.serviceExport, "startAnimationService");
  assert.ok(service.includes('"system.animation"'));
  assert.ok(service.includes("createAnimationRuntime"));
  assert.ok(runtime.includes("function tick("));
  assert.ok(runtime.includes("function normalizePhysics("));
  assert.ok(runtime.includes("function compose("));
});

test("signed UX Service BAP ships the adaptive split layout and pointer-resize fix", async () => {
  const archive = await readBapArchive(new Blob([await readFile(
    new URL("../packages/system/com.system.ux.bap", import.meta.url)
  )]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  const layouts = new TextDecoder().decode(archive.entries.get("code/modules/ux-layouts.js") || new Uint8Array());
  assert.equal(manifest.id, "com.system.ux");
  assert.equal(manifest.version, "0.1.8");
  assert.ok(layouts.includes('element.style.height = "100%"'));
  assert.ok(layouts.includes('applyRatio(vertical ?'));
  assert.ok(layouts.includes('column-gap:var(--ux-gap)'));
  const catalogue = JSON.parse(await readFile(new URL("../packages/system/index.json", import.meta.url), "utf8"));
  assert.equal(catalogue.packages.find(item => item.id === "com.system.ux")?.version, "0.1.8");
});
