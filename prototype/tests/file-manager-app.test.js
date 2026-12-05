import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBapManifest } from "../modules/bap-manifest-validator.js";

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

test("Baklava Files requests explicit home, app-data, system browse/write and app-inventory capabilities", async () => {
  const files = await collectFiles(appRoot);
  const entries = new Map();
  for (const [name, path] of files) entries.set(name, new Uint8Array(await readFile(path)));
  const sourceManifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  const manifest = validateBapManifest(sourceManifest, entries);

  assert.equal(manifest.id, "com.baklava.files");
  assert.equal(manifest.system, null);
  assert.equal(sourceManifest.privApp, undefined);
  assert.deepEqual([...manifest.requested].sort(), [
    "application.screen.embed", "files.app.read", "files.app.write", "files.home.read", "files.home.write",
    "files.system.read", "files.system.write", "system.app-inventory.read", "ui.design"
  ]);
  assert.equal(manifest.requested.some(capability => capability === "files.fs.read" || capability === "files.fs.write"), false);
  assert.equal(entries.has("code/main.js"), true);
  assert.equal(entries.has("code/editor.js"), true);
  assert.equal(entries.has("assets/style.css"), true);
  assert.equal(manifest.activities.length, 2);
  const mainActivity = manifest.activities.find(activity => activity.id === "main");
  assert.ok(mainActivity);
  assert.equal(mainActivity.screen, true, "Baklava Files main activity is a desktop-launchable UI screen");
  const editorActivity = manifest.activities.find(activity => activity.id === "editor");
  assert.ok(editorActivity);
  assert.equal(editorActivity.screen, true);
  assert.equal(editorActivity.embeddable, true);
  assert.equal(editorActivity.exported, false);
  assert.deepEqual(editorActivity.embeddableTo, ["com.baklava.files"]);
  assert.deepEqual(editorActivity.inputSchema.required, ["path", "name", "size"]);
  assert.equal(editorActivity.inputSchema.properties.readOnly.type, "boolean");
  assert.equal(editorActivity.inputSchema.properties.binary.type, "boolean");
  assert.equal(sourceManifest.version, "1.0.13");
  assert.deepEqual(sourceManifest.defaultRoles, ["text-editor"]);
  assert.deepEqual(editorActivity.defaultRoles, ["text-editor"]);
});

test("Baklava Files asks for one exact other-app target and leaves own app-data implicit", async () => {
  const source = await readFile(join(appRoot, "code/main.js"), "utf8");
  assert.match(source, /const FILE_MANAGER_APP_ID = "com\.baklava\.files"/);
  assert.match(source, /if \(path === "\/" \|\| path\.startsWith\("\/"\)\)/);
  assert.match(source, /capability:mode === "write" \? "files.system.write" : "files.system.read"/);
  assert.match(source, /core\.apps\.list\(/);
  assert.match(source, /async function refreshSystemWritePermission\(/);
  assert.match(source, /const writeGranted = await core\.policy\?\.check\?\.\("files\.system\.write"/);
  assert.match(source, /rootFilesystemAccess = systemWriteGranted/);
  assert.doesNotMatch(source, /core\.policy\?\.check\?\.\("system-api\.root\.console"/,
    "Root UI detection relies on the Kernel-enforced Root-only files.system.write grant");
  assert.match(source, /system\.app-inventory\.read/);
  assert.match(source, /if \(path === "" \|\| !path\.startsWith\("app\/"\)\) return null/);
  assert.match(source, /scope:\{ targetAppId, targetDistribution, targetOwnerUid, mode \}/);
  assert.match(source, /core\.policy\.ensure\(request\.capability, request\.scope/);
  assert.match(source, /core\.fs\.list\(path\)/);
  assert.match(source, /core\.fs\.beginRead\(path\)/);
  assert.match(source, /core\.fs\.readChunk\(/);
  assert.match(source, /core\.fs\.beginWrite\(path, data\.byteLength\)/);
  assert.match(source, /core\.fs\.writeChunk\(/);
  assert.match(source, /MAX_FILE_BYTES = 16 \* 1024 \* 1024/);
  assert.match(source, /queuedNavigation/);
  assert.match(source, /closePopup:false/);
  assert.match(source, /function mediaDescriptor\(/);
  assert.match(source, /core\.ux\?\.createLayout/);
  assert.match(source, /template: "split\.horizontal"/);
  assert.match(source, /core\.defaults\?\.get\?\.\("text-editor"\)/);
  assert.match(source, /core\.policy\.ensure\("application\.screen\.embed"/);
  assert.match(source, /uxLayout\.embedActivity\("end"/);
  assert.match(source, /editorSlot\.replaceChildren\(\)/);
  assert.doesNotMatch(source, /core\.activities\.embedActivity/);
  assert.match(source, /is-drop-target/);
  assert.doesNotMatch(source, /core\.fs\.(readFile|writeFile)\(/,
    "large file bodies must use the bounded transfer-handle API");
  const editorSource = await readFile(join(appRoot, "code/editor.js"), "utf8");
  assert.match(editorSource, /core\.process\?\.args\?\.intent\?\.data/);
  assert.match(editorSource, /core\.fs\.beginRead\(path\)/);
  assert.match(editorSource, /const readOnly = args\?\.readOnly === true/);
  assert.match(editorSource, /saveButton\.hidden = readOnly/);
  assert.match(editorSource, /if \(readOnly \|\| busy \|\| !dirty/);
  assert.match(editorSource, /rootFilesystemAccess = writeGranted === true/);
  assert.match(editorSource, /function fromHex\(/);
  assert.match(editorSource, /function toHex\(/);
  assert.match(editorSource, /const content = binaryMode \? fromHex\(hex\.value\)/);
  assert.equal((editorSource.match(/MAX_EDIT_BYTES = 16 \* 1024 \* 1024/g) || []).length, 1);
  assert.match(source, /\.\.\.\(currentLocation === "system" && !systemRootWritable\(\) \? \{ readOnly:true \} : \{\}\)/);
  assert.match(editorSource, /core\.fs\.beginWrite\(path, data\.byteLength\)/);
  assert.doesNotMatch(editorSource, /core\.activities\.finishActivity\(/,
    "the parent Files activity exclusively owns the embedded editor lifecycle");
  assert.match(editorSource, /function isStale\(/);
  assert.match(editorSource, /if \(!isStale\(error\)\) await core\.fs\.abortWrite/);
  assert.match(source, /core\.fs\.rename\(selectedItem\.path,destination\)/);
  assert.doesNotMatch(source, /files\.user\.(read|write)/);
  assert.match(source, /core\.ux\.openDialog/);
  assert.match(source, /core\.ux\.onEvent/);
  assert.match(source, /core\.policy\.ensure\("ui\.design"/);
  assert.doesNotMatch(source, /<dialog\b|showModal\(/i,
    "all app confirmation dialogs must be rendered by the system Design API");
  assert.match(source, /refreshSystemWritePermission\(\)\.then\(\(\) => \{/,
    "the initial root permission check must finish before selecting the initial VFS path");
  assert.match(source, /navigate\(rootFilesystemAccess \? \"\/\" : \"home\", true\)/,
    "confirmed Root sessions begin at the VFS root rather than requesting home consent");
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


test("ordinary repository catalogue contains signed Baklava Files release", async () => {
  const catalogue = JSON.parse(await readFile(new URL("../repository/index.json", import.meta.url), "utf8"));
  const item = catalogue.packages.find(entry => entry.id === "com.baklava.files");
  assert.ok(item);
  assert.equal(item.version, "1.0.13");
  assert.equal(item.systemPackage, false);
  assert.equal(item.url, "/releases/com.baklava.files-1.0.13.bap");
});
