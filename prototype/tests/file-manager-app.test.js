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

test("Baklava Files is a normal BAP app and requests only protected user locations", async () => {
  const files = await collectFiles(appRoot);
  const entries = new Map();
  for (const [name, path] of files) entries.set(name, new Uint8Array(await readFile(path)));
  const sourceManifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  const manifest = validateBapManifest(sourceManifest, entries);

  assert.equal(manifest.id, "com.baklava.files");
  assert.equal(manifest.system, null);
  assert.equal(sourceManifest.privApp, undefined);
  assert.deepEqual([...manifest.requested].sort(), [
    "files.app.read", "files.app.write", "files.home.read", "files.home.write", "ui.design"
  ]);
  assert.equal(manifest.requested.some(capability => capability === "files.fs.read" || capability === "files.fs.write"), false);
  assert.equal(entries.has("code/main.js"), true);
  assert.equal(entries.has("assets/style.css"), true);
  assert.equal(sourceManifest.version, "1.0.2");
});

test("Baklava Files asks for one exact other-app target and leaves own app-data implicit", async () => {
  const source = await readFile(join(appRoot, "code/main.js"), "utf8");
  assert.match(source, /const FILE_MANAGER_APP_ID = "com\.baklava\.files"/);
  assert.match(source, /if \(path === "" \|\| !path\.startsWith\("app\/"\)\) return null/);
  assert.match(source, /scope:\{ targetAppId, mode \}/);
  assert.match(source, /core\.policy\.ensure\(request\.capability, request\.scope/);
  assert.match(source, /core\.fs\.list\(path\)/);
  assert.match(source, /core\.fs\.rename\(selectedItem\.path,destination\)/);
  assert.doesNotMatch(source, /files\.user\.(read|write)/);
  assert.match(source, /core\.design\.openDialog/);
  assert.match(source, /core\.design\.onEvent/);
  assert.match(source, /core\.policy\.ensure\("ui\.design"/);
  assert.doesNotMatch(source, /<dialog\b|showModal\(/i,
    "all app confirmation dialogs must be rendered by the system Design API");
  assert.match(source, /void navigate\("home",true\)/,
    "initial file permission prompts must not block the sandbox MOUNTED handshake");
  assert.doesNotMatch(source, /await navigate\("home",true\)/,
    "mount must finish while a user is deciding whether to grant home access");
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
  assert.equal(item.version, "1.0.2");
  assert.equal(item.systemPackage, false);
  assert.equal(item.url, "/releases/com.baklava.files-1.0.2.bap");
});
