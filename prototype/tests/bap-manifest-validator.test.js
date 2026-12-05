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
  assert.equal(result.desktop, true, "existing manifests default to a desktop shortcut");
  assert.deepEqual(result.requested, ["audio.out.speaker"]);
  assert.deepEqual(result.provides, { system_api: ["widgets.register"] });
  assert.deepEqual(result.locales.available, ["en", "ru"]);
  assert.equal(result.fileCount, 5);
});

test("signed system package workerEntry is restricted to package-owned code modules", () => {
  const valid = validEntries({
    requested: ["audio.out.speaker"],
    system: {
      role: "service-ui",
      bootstrapCapabilities: [],
      bootOrder: 100,
      serviceExport: "startService",
      uiExport: "mountUI",
      workerEntry: "code/worker.js"
    }
  });
  valid.set("code/worker.js", bytes("export const run = () => {};"));
  const result = validateBapManifest(
    JSON.parse(new TextDecoder().decode(valid.get("manifest.json"))), valid
  );
  assert.equal(result.system.workerEntry, "code/worker.js");

  const missing = validEntries({
    system: {
      role: "service-ui", bootstrapCapabilities: [], bootOrder: 100,
      serviceExport: "startService", uiExport: "mountUI", workerEntry: "code/missing-worker.js"
    }
  });
  const missingManifest = JSON.parse(new TextDecoder().decode(missing.get("manifest.json")));
  assert.throws(() => validateBapManifest(missingManifest, missing),
    error => error.code === "EINVAL");

  for (const workerEntry of [
    "../worker.js", "code/../worker.js", "/worker.js", "assets/worker.js", "code/worker.ts"
  ]) {
    const entries = validEntries({
      system: {
        role: "service-ui", bootstrapCapabilities: [], bootOrder: 100,
        serviceExport: "startService", uiExport: "mountUI", workerEntry
      }
    });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error => error.code === "EINVAL");
  }
});

test("BAP manifest desktop shortcut metadata is optional but strictly boolean", () => {
  const hiddenEntries = validEntries({ desktop: false });
  const hidden = validateBapManifest(
    JSON.parse(new TextDecoder().decode(hiddenEntries.get("manifest.json"))),
    hiddenEntries
  );
  assert.equal(hidden.desktop, false);

  for (const desktop of ["false", 0, 1, null, {}]) {
    const entries = validEntries({ desktop });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error => error.code === "EINVAL");
  }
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

test("BAP manifest accepts priv-app-only permissions but rejects duplicate, unknown and system-only requests", () => {
  for (const capability of [
    "system.app-manager",
    "system-api.dynarouter.edit",
    "system-api.root.console",
    "system-api.execution.unsandboxed"
  ]) {
    const entries = validEntries({ requested: [capability] });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    const result = validateBapManifest(parsed, entries);
    assert.deepEqual(result.requested, [capability]);
  }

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
test("BAP activity declarations normalize a default Main screen and typed exported screens", () => {
  const entries = validEntries({
    activities: [{
      id: "details",
      entry: "code/details.js",
      exported: true,
      embeddable: true,
      embeddableTo: ["com.consumer"],
      actions: ["com.example.action.SHOW"],
      mimeTypes: ["application/x-item"],
      launchMode: "singleTask",
      inputSchema: {
        type: "object",
        properties: { itemId: { type: "string", minLength: 1, maxLength: 64 } },
        required: ["itemId"],
        additionalProperties: false
      }
    }]
  });
  entries.set("code/details.js", bytes("export function mount() {}"));
  const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  const result = validateBapManifest(parsed, entries);
  assert.deepEqual(result.activities.map(activity => activity.id), ["main", "details"]);
  assert.equal(result.activities[0].entry, "code/main.js");
  assert.equal(result.activities[0].launchMode, "singleTask");
  assert.equal(result.activities[1].embeddableTo[0], "com.consumer");
  assert.equal(result.activities[1].inputSchema.required[0], "itemId");
});

test("BAP activity declarations reject path escapes, duplicate IDs and invalid embedding allowlists", () => {
  const cases = [
    { activities: [{ id: "details", entry: "../outside.js" }] },
    { activities: [
      { id: "details", entry: "code/main.js" },
      { id: "details", entry: "code/main.js" }
    ] },
    { activities: [{
      id: "details", entry: "code/main.js", embeddable: false, embeddableTo: ["com.consumer"]
    }] },
    { activities: [{
      id: "details", entry: "code/main.js", embeddable: true, embeddableTo: ["../escape"]
    }] },
    { activities: [{
      id: "details", entry: "code/main.js", exported: "yes"
    }] },
    { activities: [{
      id: "details", entry: "code/main.js", inputSchema: {
        type: "object", properties: { itemId: { type: "array" } }
      }
    }] }
  ];
  for (const metadata of cases) {
    const entries = validEntries(metadata);
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries),
      error => ["EINVAL", "EACCES"].includes(error.code));
  }
});

test("default desktop role requires an explicit screen activity and survives manifest normalization", () => {
  const entries = validEntries({
    defaultRoles: ["desktop"],
    activities: [{ id: "desktop", entry: "code/main.js", exported: true, screen: true,
      defaultRoles: ["desktop"], launchMode: "singleTask" }]
  });
  const result = validateBapManifest(
    JSON.parse(new TextDecoder().decode(entries.get("manifest.json"))), entries
  );
  assert.deepEqual(result.defaultRoles, ["desktop"]);
  assert.equal(result.activities.find(activity => activity.id === "desktop").screen, true);
  assert.deepEqual(result.activities.find(activity => activity.id === "desktop").defaultRoles, ["desktop"]);

  const noScreen = validEntries({ defaultRoles: ["desktop"], activities: [{ id: "desktop", entry: "code/main.js", screen: true }] });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(noScreen.get("manifest.json"))), noScreen
  ), error => error.code === "EINVAL");

  const duplicateRoles = validEntries({
    defaultRoles: ["desktop", "desktop"],
    activities: [{ id: "desktop", entry: "code/main.js", screen: true }]
  });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(duplicateRoles.get("manifest.json"))), duplicateRoles
  ), error => error.code === "EINVAL");
});


test("one BAP may expose many screen activities while assigning desktop role to exactly one", () => {
  const entries = validEntries({
    defaultRoles: ["desktop"],
    activities: [
      { id: "home", entry: "code/main.js", screen: true, defaultRoles: ["desktop"] },
      { id: "inspector", entry: "code/inspector.js", screen: true, embeddable: true, embeddableTo: ["manifest.demo"] },
      { id: "settings-panel", entry: "code/settings.js", screen: true, embeddable: true, embeddableTo: ["manifest.demo"] },
      { id: "help-panel", entry: "code/help.js", screen: true, embeddable: true, embeddableTo: ["manifest.demo"] }
    ]
  });
  for (const path of ["code/inspector.js", "code/settings.js", "code/help.js"]) entries.set(path, bytes("export function main() {}"));
  const result = validateBapManifest(JSON.parse(new TextDecoder().decode(entries.get("manifest.json"))), entries);
  assert.equal(result.activities.filter(activity => activity.screen).length, 4);
  assert.deepEqual(result.activities.find(activity => activity.defaultRoles.includes("desktop")).id, "home");
  assert.equal(result.activities.filter(activity => activity.embeddable).length, 3);

  const ambiguous = validEntries({
    defaultRoles: ["desktop"],
    activities: [
      { id: "home", entry: "code/main.js", screen: true, defaultRoles: ["desktop"] },
      { id: "alternate-home", entry: "code/main.js", screen: true, defaultRoles: ["desktop"] }
    ]
  });
  assert.throws(() => validateBapManifest(JSON.parse(new TextDecoder().decode(ambiguous.get("manifest.json"))), ambiguous),
    error => error.code === "EINVAL");
});
