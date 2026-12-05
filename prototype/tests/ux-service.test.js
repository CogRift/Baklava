import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readBapArchive } from "../modules/bap-archive.js";
import { startUxService } from "../priv-app/com.system.ux/service.js";
import { startDefaultAppsService } from "../priv-app/com.system.defaults/service.js";
import { createApplicationApiShape, sandboxDocument } from "../modules/application-sandbox.js";

test("UX system service exposes templates and validates layout requests for app sessions", async () => {
  let handler;
  const core = { kernel: { router: {
    async attach(_session, path, value) { assert.equal(path, "system.ux"); handler = value; },
    async detach() {}
  } } };
  const dispose = await startUxService({ core, session: { appId: "com.system.ux", uid: "system" } });
  const caller = { appId: "com.example.app", uid: "local", processId: "proc-1" };
  const templates = handler.process({ action: "templates" }, { session: caller });
  assert.ok(templates.some(item => item.id === "split.horizontal"));
  const normalized = handler.process({ action: "resolve-layout", layout: {
    template: "split.horizontal", slots: { start: null, end: null }
  } }, { session: caller });
  assert.equal(normalized.template, "split.horizontal");
  assert.throws(() => handler.process({ action: "resolve-layout", layout: {
    template: "split.horizontal", slots: { left: null, right: null }
  } }, { session: caller }), { code: "EINVAL" });
  assert.throws(() => handler.process({ action: "templates" }, { session: { ...caller, sandboxMode: "quarantine" } }), { code: "EACCES" });
  await dispose();
});

test("Default Applications service resolves a selected role for an ordinary app without granting embedding", async () => {
  let handler;
  const core = {
    kernel: { router: {
      async attach(_session, path, value) { assert.equal(path, "system.default-apps"); handler = value; },
      async detach() {}
    } },
    installer: { listPackages: () => [{
      id: "com.example.editor", name: "Editor", version: "1.0.0", distribution: "user", ownerUid: "local",
      activities: [{ id: "editor", screen: true, defaultRoles: ["text-editor"] }]
    }] }
  };
  const systemServices = {
    readDefaultApps: async () => ({ selectedApps: { "text-editor": "com.example.editor" }, roles: [] }),
    writeDefaultApps: async () => ({})
  };
  const dispose = await startDefaultAppsService({
    core, session: { appId: "com.system.defaults", uid: "system" },
    systemServices, desktopHost: { activate: async () => {} }
  });
  const resolved = await handler.process({ action: "resolve", role: "text-editor" }, {
    session: { appId: "com.example.files", uid: "local", userUid: "local", processId: "proc-2" }
  });
  assert.equal(resolved.appId, "com.example.editor");
  assert.equal(resolved.activityId, "editor");
  assert.equal(resolved.distribution, "user");
  assert.equal(resolved.ownerUid, "local");
  await assert.rejects(handler.process({ action: "set", role: "text-editor", appId: "com.example.editor" }, {
    session: { appId: "com.example.files", uid: "local", processId: "proc-2" }
  }), { code: "EACCES" });
  await dispose();
});


test("application RPC shape exposes default-app and UX service methods to ordinary apps", () => {
  const shape = createApplicationApiShape({
    defaults: { get() {} },
    ux: { getTemplates() {}, resolveLayout() {} },
    activities: { embedActivity() {} }
  });
  assert.deepEqual(shape.defaults, ["get"]);
  assert.deepEqual(shape.ux, ["getTemplates", "resolveLayout"]);
  assert.match(sandboxDocument(), /function createUxLayoutSurface/);
});


test("signed UX service and Files release publish the implemented UX and text-editor contracts", async () => {
  const uxArchive = await readBapArchive(new Blob([await readFile(new URL("../system-packages/com.system.ux.bap", import.meta.url))]));
  const uxManifest = JSON.parse(new TextDecoder().decode(uxArchive.entries.get("manifest.json")));
  assert.equal(uxManifest.id, "com.system.ux");
  assert.equal(uxManifest.version, "0.1.1");
  assert.equal(uxManifest.system.serviceExport, "startUxService");
  assert.ok([...uxArchive.entries.keys()].some(path => path.endsWith("/modules/ux-layouts.js")));

  const filesArchive = await readBapArchive(new Blob([await readFile(new URL("../releases/com.baklava.files-1.0.13.bap", import.meta.url))]));
  const filesManifest = JSON.parse(new TextDecoder().decode(filesArchive.entries.get("manifest.json")));
  const editor = filesManifest.activities.find(item => item.id === "editor");
  assert.ok(filesManifest.defaultRoles.includes("text-editor"));
  assert.ok(editor.defaultRoles.includes("text-editor"));
  assert.ok(filesManifest.requested.includes("application.screen.embed"));
});
