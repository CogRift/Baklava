import test from "node:test";
import assert from "node:assert/strict";
import { validateBapManifest, compareBapVersions } from "../modules/bap-manifest-validator.js";

const bytes = value => new TextEncoder().encode(value);

function validEntries(manifest = {}) {
  return new Map([
    ["manifest.json", bytes(JSON.stringify({
      id: "manifest.demo",
      name: "Manifest Demo",
      version: "1.2.3",
      requested: ["audio.out.speaker"],
      provides: [],
      entry: "code/main.js",
      description: "Valid sample",
      locales: { default: "en", available: ["en", "ru"], path: "locales/{locale}.json" },
      ...manifest
    }))],
    ["code/main.js", bytes("export const ready = true;")],
    ["assets/icon.svg", bytes("<svg/>")],
    ["locales/en.json", bytes(JSON.stringify({ title: "Application" }))],
    ["locales/ru.json", bytes(JSON.stringify({ title: "Приложение" }))]
  ]);
}

test("BAP manifest validator returns a normalized immutable application descriptor", () => {
  const entries = validEntries({ icon: "assets/icon.svg", provides: { system_api: ["widgets.register"] } });
  const result = validateBapManifest(JSON.parse(new TextDecoder().decode(entries.get("manifest.json"))), entries);
  assert.equal(result.id, "manifest.demo");
  assert.equal(result.entry, "code/main.js");
  assert.equal(result.icon, "assets/icon.svg");
  assert.deepEqual(result.requested, ["audio.out.speaker"]);
  assert.deepEqual(result.provides, { system_api: ["widgets.register"] });
  assert.deepEqual(result.locales.available, ["en", "ru"]);
  assert.equal(result.fileCount, 5);
});

test("BAP manifest rejects unknown fields, privileged role claims and unsupported execution models", () => {
  for (const manifest of [
    { unknownRuntimeFlag: true },
    { trusted_role: "system-installer" },
    { execution_model: "worker" },
    { execution_model: "root" }
  ]) {
    const entries = validEntries(manifest);
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error =>
      ["EACCES", "EUNSUPPORTED"].includes(error.code));
  }
});

test("BAP manifest rejects duplicate, unknown and system-only permission requests", () => {
  for (const requested of [
    ["audio.out.speaker", "audio.out.speaker"],
    ["not.a.real.capability"],
    ["system-api.kernel.modules.manage"]
  ]) {
    const entries = validEntries({ requested });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error => error.code === "EACCES");
  }
});

test("BAP manifest rejects malformed providers and poisoned provider object keys", () => {
  const invalid = [
    { system_api: "widgets.register" },
    { system_api: ["widgets.register", "widgets.register"] },
    { "../system": ["widgets.register"] },
    JSON.parse('{"__proto__":{"system_api":["widgets.register"]}}')
  ];
  for (const provides of invalid) {
    const entries = validEntries({ provides });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error =>
      ["EINVAL", "EACCES"].includes(error.code));
  }
});

test("BAP manifest requires every locale to be declared, valid UTF-8 JSON object and unique", () => {
  const cases = [
    { declaration: { default: "en", available: ["en", "en"], path: "locales/{locale}.json" } },
    { declaration: { default: "en", available: ["en", "fr"], path: "locales/{locale}.json" } },
    { declaration: { default: "en", available: ["en"], path: "locales/{locale}.json" }, file: bytes("{broken") },
    { declaration: { default: "en", available: ["en"], path: "locales/{locale}.json" }, file: bytes("[]") },
    { declaration: { default: "en", available: ["en"], path: "locales/{locale}.json", extra: true } }
  ];
  for (const item of cases) {
    const entries = validEntries({ locales: item.declaration });
    if (item.file) entries.set("locales/en.json", item.file);
    if (item.declaration.available.includes("fr")) entries.set("locales/fr.json", bytes("{}"));
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries));
  }
});

test("BAP manifest binds entry and icon paths to existing package-owned files", () => {
  const entriesA = validEntries({ entry: "assets/icon.svg" });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(entriesA.get("manifest.json"))), entriesA
  ), error => error.code === "EINVAL");

  const entriesB = validEntries({ entry: "code/../assets/icon.svg" });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(entriesB.get("manifest.json"))), entriesB
  ), error => error.code === "EACCES");

  const entriesC = validEntries({ icon: "assets/missing.svg" });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(entriesC.get("manifest.json"))), entriesC
  ), error => error.code === "EINVAL");
});

test("BAP manifest rejects unlisted locale files and paths outside the package layout", () => {
  for (const [path, content] of [
    ["locales/fr.json", bytes("{}")],
    ["priv/system.js", bytes("export const root = true;")],
    ["code/../outside.js", bytes("x")]
  ]) {
    const entries = validEntries();
    entries.set(path, content);
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries));
  }
});

test("BAP semantic versions compare release/prerelease ordering for anti-downgrade", () => {
  assert.equal(compareBapVersions("1.2.0", "1.1.99"), 1);
  assert.equal(compareBapVersions("1.2.0", "1.2.0"), 0);
  assert.equal(compareBapVersions("1.2.0", "1.2.1"), -1);
  assert.equal(compareBapVersions("1.2.0-rc.2", "1.2.0-rc.10"), -1);
  assert.equal(compareBapVersions("1.2.0", "1.2.0-rc.10"), 1);
  assert.equal(compareBapVersions("1.2.0-alpha", "1.2.0-beta"), -1);
  assert.throws(() => compareBapVersions("1.02.0", "1.2.0"), error => error.code === "EINVAL");
});

test("BAP data migration manifest accepts only bounded normalized declarative operations", () => {
  const migration = {
    fromVersion: "1.0.0",
    toVersion: "2.0.0",
    operations: [
      { op: "rename", from: "settings/v1.json", to: "settings.json" },
      { op: "copy", from: "settings.json", to: "backup/settings.json" },
      { op: "delete", path: "cache/old-index.json" }
    ]
  };
  const entries = validEntries({ version: "2.0.0", dataMigration: migration });
  const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  const result = validateBapManifest(parsed, entries);
  assert.deepEqual(result.dataMigration, migration);
  for (const invalid of [
    { ...migration, fromVersion: "not-semver" },
    { ...migration, operations: [{ op: "exec", code: "alert(1)" }] },
    { ...migration, operations: [{ op: "delete", path: "../outside" }] },
    { ...migration, operations: [{ op: "copy", from: "a", to: "/outside" }] },
    { ...migration, operations: [{ op: "rename", from: "a", to: "a/child" }] },
    { ...migration, operations: [{ op: "delete", path: "a", extra: true }] }
  ]) {
    const bad = validEntries({ version: "2.0.0", dataMigration: invalid });
    assert.throws(() => validateBapManifest(
      JSON.parse(new TextDecoder().decode(bad.get("manifest.json"))), bad
    ), error => ["EINVAL", "EACCES"].includes(error.code));
  }
});
