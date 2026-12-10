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
      activities: [{ id: "main", entry: "code/main.js", exported: true }],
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
  assert.equal(result.category, "other", "the package category has a stable fallback key");
  assert.equal(result.icon, "assets/icon.svg");
  assert.ok(result.activities.some(activity => activity.id === "main"),
    "the package declares its launchable main activity separately");
  assert.equal(result.desktop, true, "desktop shortcuts default to enabled for compatibility");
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

test("signed system packages cannot use bootstrap to mint app-window input grants", () => {
  const entries = validEntries({
    requested: ["input.events"],
    system: {
      role: "service-ui",
      bootstrapCapabilities: ["input.events"],
      bootOrder: 100,
      serviceExport: "startService",
      uiExport: "mountUI"
    }
  });
  const manifest = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  assert.throws(() => validateBapManifest(manifest, entries),
    error => error.code === "EINVAL");
});

test("BAP manifest persists a stable application category key", () => {
  for (const category of ["productivity", "development", "multimedia", "security", "system", "other"]) {
    const entries = validEntries({ category });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.equal(validateBapManifest(parsed, entries).category, category);
  }
  for (const category of ["", "Productivity", "../security", "security/app", "x".repeat(49), 5, null]) {
    const entries = validEntries({ category });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error => error.code === "EINVAL");
  }
});

test("BAP manifest keeps desktop shortcut visibility independent from screen-bearing main Activity", () => {
  const defaults = validEntries({ activities: [{ id: "main", entry: "code/main.js", exported: true, screen: true }] });
  const defaultResult = validateBapManifest(
    JSON.parse(new TextDecoder().decode(defaults.get("manifest.json"))), defaults
  );
  assert.equal(defaultResult.desktop, true, "an omitted desktop flag preserves the legacy visible default");
  assert.equal(defaultResult.icon, null, "a missing image asset does not disable a desktop shortcut");

  const hidden = validEntries({ desktop: false,
    activities: [{ id: "main", entry: "code/main.js", exported: true, screen: true }] });
  const hiddenResult = validateBapManifest(
    JSON.parse(new TextDecoder().decode(hidden.get("manifest.json"))), hidden
  );
  assert.equal(hiddenResult.desktop, false);
  assert.equal(hiddenResult.activities.find(activity => activity.id === "main").screen, true,
    "hiding a shortcut does not remove or alter its screen Activity");

  const noScreen = validEntries({ desktop: true,
    activities: [{ id: "main", entry: "code/main.js", exported: true, screen: false }] });
  const noScreenResult = validateBapManifest(
    JSON.parse(new TextDecoder().decode(noScreen.get("manifest.json"))), noScreen
  );
  assert.equal(noScreenResult.desktop, true);
  assert.equal(noScreenResult.activities.find(activity => activity.id === "main").screen, false,
    "the desktop flag does not turn a process Activity into a screen");

  for (const invalid of ["false", 0, null, {}, []]) {
    const entries = validEntries({ desktop: invalid });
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

test("BAP background activities must be non-exported screen activities", () => {
  const valid = validEntries({
    activities: [{ id: "main", entry: "code/main.js", exported: false, screen: true, background: true }]
  });
  const result = validateBapManifest(
    JSON.parse(new TextDecoder().decode(valid.get("manifest.json"))), valid
  );
  assert.equal(result.activities[0].background, true);
  assert.equal(result.activities[0].screen, true);
  assert.equal(result.activities[0].exported, false);

  for (const activity of [
    { id: "main", entry: "code/main.js", exported: false, screen: false, background: true },
    { id: "main", entry: "code/main.js", exported: true, screen: true, background: true },
    { id: "main", entry: "code/main.js", exported: false, screen: true, background: "yes" }
  ]) {
    const entries = validEntries({ activities: [activity] });
    const parsed = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
    assert.throws(() => validateBapManifest(parsed, entries), error => error.code === "EINVAL");
  }
});

test("BAP manifest accepts privileged-only permission declarations but rejects duplicate, unknown and system-only requests", () => {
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

  const duplicate = validEntries({ requested: ["audio.out.speaker", "audio.out.speaker"] });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(duplicate.get("manifest.json"))), duplicate
  ), error => error.code === "EACCES" && error.message.includes("audio.out.speaker"));

  const unknown = validEntries({ requested: ["not.a.real.capability"] });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(unknown.get("manifest.json"))), unknown
  ), error => error.code === "EACCES" && error.message.includes("not.a.real.capability"));

  const systemOnly = validEntries({ requested: ["system-api.kernel.modules.manage"] });
  assert.throws(() => validateBapManifest(
    JSON.parse(new TextDecoder().decode(systemOnly.get("manifest.json"))), systemOnly
  ), error => error.code === "EACCES" &&
    /system-api\.kernel\.modules\.manage/.test(error.message) && /system-only/.test(error.message));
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
test("BAP activity declarations preserve explicit activities without synthesizing Main and validate typed exported screens", () => {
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
  assert.deepEqual(result.activities.map(activity => activity.id), ["details"],
    "manifest validation does not synthesize undeclared main activities");
  assert.equal(result.activities[0].entry, "code/details.js");
  assert.equal(result.activities[0].launchMode, "singleTask");
  assert.equal(result.activities[0].embeddableTo[0], "com.consumer");
  assert.equal(result.activities[0].inputSchema.required[0], "itemId");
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
