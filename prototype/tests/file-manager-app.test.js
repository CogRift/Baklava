import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBapManifest } from "../modules/bap-manifest-validator.js";
import { readBapArchive } from "../modules/bap-archive.js";

const appRoot = fileURLToPath(new URL("../test-apps/com.baklava.files/", import.meta.url));

async function collectFiles(directory, base = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(path, base));
    else if (entry.isFile()) files.push([relative(base, path).split("\\\\").join("/"), path]);
  }
  return files;
}

async function loadPackage() {
  const files = await collectFiles(appRoot);
  const entries = new Map();
  for (const [name, path] of files) entries.set(name, new Uint8Array(await readFile(path)));
  const sourceManifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  return { entries, sourceManifest, manifest: validateBapManifest(sourceManifest, entries) };
}

test("Baklava Files declares two Activities and an opaque, tightly validated editor document handle", async () => {
  const { entries, sourceManifest, manifest } = await loadPackage();
  assert.equal(manifest.id, "com.baklava.files");
  assert.equal(manifest.system, null);
  assert.equal(sourceManifest.privApp, undefined);
  assert.deepEqual([...manifest.requested].sort(), [
    "application.screen.embed", "files.app.read", "files.app.write", "files.home.read", "files.home.write",
    "files.system.read", "files.system.write", "system.app-inventory.read", "ui.design"
  ]);
  assert.equal(entries.has("code/main.js"), true);
  assert.equal(entries.has("code/editor.js"), true);
  assert.equal(entries.has("assets/style.css"), true);
  assert.equal(manifest.activities.length, 2);
  const mainActivity = manifest.activities.find(activity => activity.id === "main");
  const editorActivity = manifest.activities.find(activity => activity.id === "editor");
  assert.equal(mainActivity.screen, true);
  assert.equal(editorActivity.screen, true);
  assert.equal(editorActivity.embeddable, true);
  assert.equal(editorActivity.exported, false);
  assert.deepEqual(editorActivity.embeddableTo, ["com.baklava.files"]);
  assert.deepEqual(editorActivity.inputSchema.required, ["documentId", "name", "size"]);
  assert.deepEqual(editorActivity.inputSchema.properties.documentId, {
    type: "string", minLength: 36, maxLength: 36, pattern: "^doc-[a-f0-9]{32}$"
  });
  assert.equal(Object.hasOwn(editorActivity.inputSchema.properties, "path"), false);
  assert.equal(editorActivity.inputSchema.properties.readOnly.type, "boolean");
  assert.equal(editorActivity.inputSchema.properties.binary.type, "boolean");
  assert.equal(sourceManifest.version, "1.0.19");
  const mainSource = await readFile(join(appRoot, "code/main.js"), "utf8");
  assert.ok(mainSource.includes('core.policy?.check?.("files.system.read", {})'),
    "system root visibility must be based on the active Kernel read grant");
  assert.ok(mainSource.includes("button.hidden = !(systemReadGranted || rootFilesystemAccess)"),
    "Root and explicitly authorized privileged sessions must see the system root location");
  assert.ok(mainSource.includes('navigate(systemReadGranted || rootFilesystemAccess ? "/" : "home", true)'),
    "initial navigation must open the system root when the Kernel grants it");
  assert.doesNotMatch(mainSource, /session\?\.isPrivApp/,
    "filesystem visibility must not be inferred from package distribution or the legacy priv-app flag");
  assert.match(mainSource, /const visibleItems = Array\.isArray\(listed\) \? listed : \[\]/,
    "directory enumeration must not silently truncate large Root directories");
  assert.doesNotMatch(mainSource, /listed\.slice\(0, MAX_TREE_ITEMS\)/,
    "the UI must not impose an arbitrary per-directory listing cap");
  assert.match(mainSource, /Keep the listed node visible and mark its size unknown/,
    "one failed stat must not hide otherwise readable siblings");
  assert.match(mainSource, /files-ux-layout/);
  assert.match(mainSource, /is-editor-active/);
  assert.match(mainSource, /files-mobile-return/,
    "narrow layouts must provide an explicit return-to-files control");
  const styles = await readFile(join(appRoot, "assets/style.css"), "utf8");
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?files-ux-layout\[data-adaptive-mode="vertical"\]\.is-editor-active/,
    "mobile UX must use a full-screen destination instead of a cramped two-pane split");
  assert.match(styles, /files-mobile-return/);
  assert.deepEqual(sourceManifest.defaultRoles, ["text-editor"]);
  assert.deepEqual(editorActivity.defaultRoles, ["text-editor"]);
});

test("Files delegates source access to UX Document Broker and never forwards file paths to the editor", async () => {
  const main = await readFile(join(appRoot, "code/main.js"), "utf8");
  const editor = await readFile(join(appRoot, "code/editor.js"), "utf8");
  assert.match(main, /core\.defaults\?\.get\?\.\("text-editor"\)/);
  assert.match(main, /core\.policy\.ensure\("application\.screen\.embed"/);
  assert.match(main, /core\.documents\.open\(item\.path/);
  assert.match(main, /documentId, name: item\.name, size: document\.size/);
  assert.match(main, /uxLayout\.embedActivity\("end"/);
  assert.match(main, /core\.documents\.status\(documentId\)/);
  assert.match(main, /documentWatchTimer = setTimeout\(poll, 450\)/);
  assert.match(main, /core\.documents\?\.close\?\.\(documentId\)/);
  assert.doesNotMatch(main, /data:\s*\{[^}]*path:\s*item\.path/s,
    "the source path must never be embedded into the target Activity intent");

  assert.match(editor, /const documentId = typeof args\?\.documentId === "string"/);
  assert.match(editor, /core\.documents\.readChunk\(documentId/);
  assert.match(editor, /core\.documents\.beginWrite\(documentId/);
  assert.match(editor, /core\.documents\.writeChunk\(documentId/);
  assert.match(editor, /core\.documents\.reset\(documentId\)/);
  assert.match(editor, /core\.documents\.commit\(documentId\)/);
  assert.match(editor, /stageTimer = setTimeout\(/);
  assert.match(editor, /220\)/, "editor changes are staged into the broker working copy without waiting for Save");
  assert.match(editor, /await core\.documents\.close\(documentId\)/);
  assert.doesNotMatch(editor, /core\.fs\./, "the editor must not access the VFS by path");
  assert.doesNotMatch(editor, /args\?\.path|const path\s*=|\.path\s*\)/,
    "the editor must not accept a path or substitute a different source file");
});

test("Files keeps privilege prompts and confirmation dialogs on the system UI path", async () => {
  const source = await readFile(join(appRoot, "code/main.js"), "utf8");
  assert.match(source, /core\.apps\.list\(/);
  assert.match(source, /core\.policy\.ensure\(request\.capability, request\.scope/);
  assert.match(source, /core\.policy\.ensure\("ui\.design"/);
  assert.match(source, /core\.ux\.openDialog/);
  assert.match(source, /core\.ux\.onEvent/);
  assert.doesNotMatch(source, /<dialog\b|showModal\(/i);
});

test("Baklava Files locale catalogs use the nested package localization contract", async () => {
  const { createLocalizer } = await import("../modules/localization.js");
  const catalogs = {};
  for (const locale of ["ru", "en"]) {
    catalogs[locale] = JSON.parse(await readFile(join(appRoot, "locales", locale + ".json"), "utf8"));
  }
  const localizer = createLocalizer(catalogs, "ru", "en");
  assert.equal(localizer.t("dialog.createFolder"), "Новая папка");
  assert.equal(localizer.t("dialog.name"), "Имя");
  assert.equal(localizer.t("dialog.cancel"), "Отмена");
  assert.equal(localizer.t("dialog.ok"), "Продолжить");
  localizer.setLocale("en");
  assert.equal(localizer.t("dialog.createFolder"), "New folder");
  assert.equal(localizer.t("dialog.cancel"), "Cancel");
});

test("ordinary repository catalogue contains the signed current Baklava Files release", async () => {
  const catalogue = JSON.parse(await readFile(new URL("../packages/repository/index.json", import.meta.url), "utf8"));
  const item = catalogue.packages.find(entry => entry.id === "com.baklava.files");
  assert.ok(item);
  assert.equal(item.version, "1.0.19");
  assert.equal(item.systemPackage, false);
  assert.equal(item.url, "../releases/com.baklava.files-1.0.19.bap");
  const archive = await readBapArchive(new Blob([await readFile(new URL("../packages/releases/com.baklava.files-1.0.19.bap", import.meta.url))]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  assert.equal(manifest.version, "1.0.19");
});
