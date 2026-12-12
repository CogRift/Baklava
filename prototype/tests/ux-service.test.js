import test from "node:test";
import { APPLICATION_RPC_SCHEMAS, APPLICATION_RPC_SESSION_METHODS } from "../modules/application-rpc-schema.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readBapArchive } from "../modules/bap-archive.js";
import { startUxService } from "../priv-app/com.system.ux/service.js";
import { normalizeUxScreenSequence } from "../modules/ux-layouts.js";
import { startDefaultAppsService } from "../priv-app/com.system.defaults/service.js";
import { createApplicationApiShape, sandboxDocument } from "../modules/application-sandbox.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { startSignedSystemProcess } from "./helpers/system-packages.js";

test("UX screen sequences validate Activity, nested layout and divider nodes with explicit state", () => {
  const sequence = normalizeUxScreenSequence({
    orientation: "vertical",
    mode: "active",
    state: { activeScreen: "store", selectedPackage: "com.example.app" },
    screens: [
      { id: "manager", type: "activity", intent: { appId: "com.example.installer", activityId: "main" } },
      { id: "separator", type: "divider", orientation: "horizontal", thickness: 2 },
      { id: "store", type: "activity", intent: {
        appId: "com.example.installer", activityId: "store", data: { category: "system" }
      } },
      { id: "inspector", type: "layout", layout: {
        template: "split.horizontal", slots: { start: "metadata", end: null }
      } }
    ]
  });
  assert.equal(sequence.orientation, "vertical");
  assert.equal(sequence.mode, "active");
  assert.equal(sequence.state.activeScreen, "store");
  assert.equal(sequence.screens[2].intent.data.category, "system");
  assert.equal(sequence.screens[3].layout.template, "split.horizontal");
  assert.throws(() => normalizeUxScreenSequence({
    screens: [
      { id: "same", type: "activity", intent: { appId: "com.example.app", activityId: "main" } },
      { id: "same", type: "divider" }
    ]
  }), { code: "EINVAL" });
  assert.throws(() => normalizeUxScreenSequence({
    state: { activeScreen: "missing" },
    screens: [{ id: "only", type: "divider" }]
  }), { code: "EINVAL" });
});

test("installed signed UX provider registers its delegated Router path without a synthetic permission", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const session = await startSignedSystemProcess(env, "com.system.ux", { processName: "UX Service" });
  let dispose = null;
  t.after(async () => {
    await dispose?.();
    await env.rtosRuntime?.dispose();
  });

  assert.equal(session.packageDistribution, "system");
  assert.equal(session.packageOwnerUid, "system");
  assert.equal(env.kernel.hasGrant(session, "system.ux"), false,
    "UX provider must not need a user-facing permission for its delegated endpoint");

  dispose = await startUxService({ core: env.core, session, systemServices: env.systemServices });
  const templates = await env.core.kernel.router.process(session, "system.ux", { action: "templates" });
  assert.ok(Array.isArray(templates));
  assert.ok(templates.some(item => item.id === "split.horizontal"));
});

test("UX system service exposes templates and validates layout requests for app sessions", async () => {
  let handler;
  const core = {
    kernel: { router: {
      async attach(_session, path, value) { assert.equal(path, "system.ux"); handler = value; },
      async detach() {},
      async process(caller, path, request) {
        assert.equal(caller.appId, "com.system.ux", "screen motion profile is fetched by the trusted UX process");
        assert.equal(caller.uid, "system");
        assert.equal(path, "system.ui-design");
        assert.deepEqual(request, { action: "motion-profile", component: "screen" });
        return {
          component: "screen",
          physics: { stiffness: 260, damping: 28, mass: 1 },
          entrance: { stiffness: 300, damping: 32, mass: 1 }
        };
      }
    } },
    installer: { listPackages: () => [] },
    policy: { check: () => false }
  };
  const dispose = await startUxService({ core, session: { appId: "com.system.ux", uid: "system" } });
  const caller = { appId: "com.example.app", uid: "local", processId: "proc-1" };
  const templates = await handler.process({ action: "templates" }, { session: caller });
  assert.ok(templates.some(item => item.id === "split.horizontal"));
  const normalized = await handler.process({ action: "resolve-layout", layout: {
    template: "split.horizontal", slots: { start: null, end: null }
  } }, { session: caller });
  assert.equal(normalized.template, "split.horizontal");
  const sequence = await handler.process({
    action: "resolve-screen-sequence",
    sequence: {
      mode: "active",
      state: { activeScreen: "store" },
      screens: [
        { id: "manager", type: "activity", intent: { appId: "com.example.app", activityId: "main" } },
        { id: "store", type: "activity", intent: { appId: "com.example.app", activityId: "store" } }
      ]
    }
  }, { session: caller });
  assert.equal(sequence.state.activeScreen, "store");
  assert.equal(sequence.motion.component, "screen");
  assert.deepEqual(sequence.motion.physics, { stiffness: 260, damping: 28, mass: 1 });
  await assert.rejects(handler.process({ action: "resolve-layout", layout: {
    template: "split.horizontal", slots: { left: null, right: null }
  } }, { session: caller }), { code: "EINVAL" });
  await assert.rejects(handler.process({ action: "templates" }, { session: { ...caller, sandboxMode: "quarantine" } }), { code: "EACCES" });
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


test("UX resolves only declared same-package background screen Activities and delegates FAB motion to Design", async () => {
  let handler;
  const designProfile = {
    component: "fab",
    physics: { stiffness: 280, damping: 30, mass: 1 },
    entrance: { stiffness: 300, damping: 32, mass: 1 }
  };
  const packageRecord = {
    id: "com.example.app",
    distribution: "user",
    ownerUid: "alice",
    activities: [
      { id: "welcome-background", screen: true, background: true, exported: false,
        embeddable: true, embeddableTo: ["com.example.app"] },
      { id: "normal-screen", screen: true, background: false, exported: false,
        embeddable: true, embeddableTo: ["com.example.app"] },
      { id: "exported-screen", screen: true, background: true, exported: true,
        embeddable: true, embeddableTo: ["com.example.app"] }
    ]
  };
  const core = {
    kernel: { router: {
      async attach(_session, path, value) { assert.equal(path, "system.ux"); handler = value; },
      async detach() {},
      async process(caller, path, request) {
        assert.equal(caller.appId, "com.system.ux", "only the trusted UX service may query the Design motion preset");
        assert.equal(caller.uid, "system");
        assert.equal(path, "system.ui-design");
        assert.equal(request.action, "motion-profile");
        if (request.component === "screen") return {
          component: "screen", physics: { stiffness: 260, damping: 28, mass: 1 },
          entrance: { stiffness: 300, damping: 32, mass: 1 }
        };
        assert.deepEqual(request, { action: "motion-profile", component: "fab" });
        return designProfile;
      }
    } },
    installer: { listPackages(uid) { assert.equal(uid, "alice"); return [packageRecord]; } },
    policy: { check: () => false }
  };
  const dispose = await startUxService({
    core, session: { appId: "com.system.ux", uid: "system", processId: "ux-service" }
  });
  const caller = {
    appId: "com.example.app", uid: "alice", userUid: "alice",
    packageDistribution: "user", packageOwnerUid: "alice",
    processId: "background-screen-owner", sandboxMode: "standard"
  };

  const background = await handler.process({
    action: "resolve-background-screen",
    intent: { appId: "com.example.app", activityId: "welcome-background", data: { greeting: "hello" } }
  }, { session: caller });
  assert.deepEqual(background, {
    appId: "com.example.app", activityId: "welcome-background", data: { greeting: "hello" }
  });
  await assert.rejects(handler.process({
    action: "resolve-background-screen",
    intent: { appId: "com.example.app", activityId: "normal-screen" }
  }, { session: caller }), { code: "EACCES" });
  await assert.rejects(handler.process({
    action: "resolve-background-screen",
    intent: { appId: "com.example.other", activityId: "welcome-background" }
  }, { session: caller }), { code: "EACCES" });
  await assert.rejects(handler.process({
    action: "resolve-background-screen",
    intent: { appId: "com.example.app", activityId: "exported-screen" }
  }, { session: caller }), { code: "EACCES" });

  const screenSequence = await handler.process({
    action: "resolve-screen-sequence",
    sequence: {
      orientation: "horizontal", state: { activeScreen: "store" },
      screens: [
        { id: "manager", type: "activity", intent: { appId: "com.example.app", activityId: "normal-screen" } },
        { id: "store", type: "activity", intent: { appId: "com.example.app", activityId: "welcome-background" } },
        { id: "splitter", type: "divider", orientation: "vertical" }
      ]
    }
  }, { session: caller });
  assert.equal(screenSequence.state.activeScreen, "store");
  assert.equal(screenSequence.screens[0].intent.activityId, "normal-screen");
  assert.equal(screenSequence.motion.component, "screen");

  const fab = await handler.process({
    action: "resolve-fab",
    config: { label: "Save", icon: "✓", size: 64, right: 20, bottom: 28 }
  }, { session: caller });
  assert.deepEqual(fab.motion, designProfile);
  assert.equal(fab.ariaLabel, "Save");
  assert.equal(fab.size, 64);
  await assert.rejects(handler.process({
    action: "resolve-fab", config: { label: "Bad", elevationHack: 9999 }
  }, { session: caller }), { code: "EINVAL" });
  await dispose();
});

test("application RPC shape exposes default-app and UX service methods to ordinary apps", () => {
  const shape = createApplicationApiShape({
    defaults: { get() {} },
    ux: { getTemplates() {}, resolveLayout() {}, resolveScreenSequence() {}, resolveBackgroundScreen() {}, resolveFab() {} },
    documents: { open() {}, readChunk() {}, status() {}, beginWrite() {}, writeChunk() {}, abortWrite() {}, reset() {}, commit() {}, close() {} },
    activities: { embedActivity() {} }
  });
  assert.deepEqual(shape.defaults, ["get"]);
  assert.deepEqual(shape.ux, ["getTemplates", "resolveLayout", "resolveScreenSequence", "resolveBackgroundScreen", "resolveFab"]);
  assert.ok(APPLICATION_RPC_SCHEMAS["ux.resolveScreenSequence"]);
  assert.equal(APPLICATION_RPC_SESSION_METHODS.has("ux.resolveScreenSequence"), true);
  assert.deepEqual(shape.documents, ["open", "readChunk", "status", "beginWrite", "writeChunk", "abortWrite", "reset", "commit", "close"]);
  assert.match(sandboxDocument(), /function createUxLayoutSurface/);
});


test("signed UX service and Files release publish the implemented UX and text-editor contracts", async () => {
  const uxArchive = await readBapArchive(new Blob([await readFile(new URL("../packages/system/com.system.ux.bap", import.meta.url))]));
  const uxManifest = JSON.parse(new TextDecoder().decode(uxArchive.entries.get("manifest.json")));
  assert.equal(uxManifest.id, "com.system.ux");
  assert.equal(uxManifest.version, "0.1.7");
  assert.equal(uxManifest.system.serviceExport, "startUxService");
  assert.ok([...uxArchive.entries.keys()].some(path => path.endsWith("/modules/ux-layouts.js")));

  const filesArchive = await readBapArchive(new Blob([await readFile(new URL("../packages/releases/com.baklava.files-1.0.18.bap", import.meta.url))]));
  const filesManifest = JSON.parse(new TextDecoder().decode(filesArchive.entries.get("manifest.json")));
  const editor = filesManifest.activities.find(item => item.id === "editor");
  assert.ok(filesManifest.defaultRoles.includes("text-editor"));
  assert.ok(editor.inputSchema.required.includes("documentId"));
  assert.equal(Object.hasOwn(editor.inputSchema.properties, "path"), false,
    "the editor must not receive or substitute an arbitrary source path");
  assert.ok(editor.defaultRoles.includes("text-editor"));
  assert.ok(filesManifest.requested.includes("application.screen.embed"));
});

test("UX Document Broker gives only the exact target Activity an opaque working copy and commits safely", async () => {
  const files = new Map([
    ["home/note.txt", new TextEncoder().encode("before")],
    ["home/attacker.txt", new TextEncoder().encode("attacker")]
  ]);
  const aliases = new Map([["home/alias.txt", "home/note.txt"]]);
  const objectVersions = new Map([...files.keys()].map(path => [path, 1]));
  const keyForPath = path => path.startsWith("/users/local/home/") ? path.slice("/users/local/".length) : path;
  const versionId = path => {
    const key = keyForPath(path);
    return "v1:" + createHash("sha256").update(key + ":" + objectVersions.get(key)).digest("hex");
  };
  const transfers = new Map();
  let nextTransfer = 0;
  let mutateSourceDuringRead = false;
  let denyHomeWrite = false;
  let handler;
  const filesystem = async (session, action, args) => {
    if (!session?.processId) throw Object.assign(new Error("no session"), { code: "EACCES" });
    if (action === "stat") {
      const path = aliases.get(args[0]) || args[0];
      const key = keyForPath(path);
      if (!files.has(key)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      const canonicalPath = key.startsWith("home/") ? "/users/local/" + key : key;
      return { path: canonicalPath, type: "file", size: files.get(key).byteLength, versionId: versionId(key) };
    }
    if (action === "beginRead") {
      const path = keyForPath(args[0]);
      const data = files.get(path);
      if (!data) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      const id = "read-" + (++nextTransfer);
      transfers.set(id, { mode: "read", path, data: data.slice(), offset: 0 });
      return { handle: id, size: data.byteLength, chunkBytes: 4 };
    }
    if (action === "readChunk") {
      const transfer = transfers.get(args[0]);
      if (!transfer || transfer.mode !== "read" || transfer.offset !== args[1]) throw Object.assign(new Error("bad read"), { code: "EINVAL" });
      const offset = args[1], end = Math.min(transfer.data.byteLength, offset + args[2]);
      const data = transfer.data.slice(offset, end);
      transfer.offset = end;
      const eof = end === transfer.data.byteLength;
      if (eof) {
        transfers.delete(args[0]);
        if (mutateSourceDuringRead) {
          mutateSourceDuringRead = false;
          objectVersions.set(transfer.path, (objectVersions.get(transfer.path) || 0) + 1);
        }
      }
      return { data, offset, nextOffset: end, eof };
    }
    if (action === "closeRead") { transfers.delete(args[0]); return { closed: true }; }
    if (action === "beginWrite") {
      const id = "write-" + (++nextTransfer);
      transfers.set(id, { mode: "write", path: keyForPath(args[0]), expectedSha256: args[2] || null,
        expectedVersionId: args[3] || null, data: new Uint8Array(args[1]), offset: 0 });
      return { handle: id, size: args[1], chunkBytes: 4 };
    }
    if (action === "writeChunk") {
      const transfer = transfers.get(args[0]), data = args[2];
      if (!transfer || transfer.mode !== "write" || transfer.offset !== args[1]) throw Object.assign(new Error("bad write"), { code: "EINVAL" });
      transfer.data.set(data, transfer.offset); transfer.offset += data.byteLength;
      return { nextOffset: transfer.offset };
    }
    if (action === "commitWrite") {
      const transfer = transfers.get(args[0]);
      if (!transfer || transfer.offset !== transfer.data.byteLength) throw Object.assign(new Error("incomplete"), { code: "ENODATA" });
      if (transfer.expectedSha256) {
        const current = files.get(transfer.path);
        const actual = current && createHash("sha256").update(current).digest("hex");
        if (actual !== transfer.expectedSha256 || versionId(transfer.path) !== transfer.expectedVersionId) {
          throw Object.assign(new Error("File object or content changed since the document working copy was opened"), { code: "ESTALE" });
        }
      }
      files.set(transfer.path, transfer.data.slice());
      objectVersions.set(transfer.path, (objectVersions.get(transfer.path) || 0) + 1);
      transfers.delete(args[0]);
      return { saved: true };
    }
    if (action === "abortWrite") { transfers.delete(args[0]); return { aborted: true }; }
    throw Object.assign(new Error("unsupported filesystem operation: " + action), { code: "ENOSYS" });
  };
  const core = {
    kernel: { router: {
      async attach(_session, path, value) { assert.equal(path, "system.ux"); handler = value; },
      async detach() {},
      async process(session, path, request) {
        if (path === "system.filesystem") return filesystem(session, request.action, request.args);
        throw Object.assign(new Error("bad route"), { code: "ENOENT" });
      }
    } },
    installer: { listPackages: () => [{
      id: "com.example.editor", distribution: "user", ownerUid: "local",
      activities: [{ id: "editor", screen: true, embeddable: true, exported: true, embeddableTo: ["com.baklava.files"] }]
    }] },
    policy: { check: (session, capability, scope) => {
      if (capability === "files.home.write") return session.appId === "com.baklava.files" && !denyHomeWrite;
      return session.appId === "com.baklava.files" && capability === "application.screen.embed" &&
        scope.targetAppId === "com.example.editor" && scope.targetDistribution === "user" &&
        scope.targetOwnerUid === "local" && scope.activityId === "editor";
    } }
  };
  const systemSession = { appId: "com.system.ux", uid: "system" };
  const owner = { appId: "com.baklava.files", uid: "local", userUid: "local", processId: "files-1",
    sessionEpoch: 1, packageDistribution: "user", packageOwnerUid: "local", sandboxMode: "standard" };
  let editor = { appId: "com.example.editor", uid: "local", userUid: "local", processId: "editor-1",
    sessionEpoch: 9, packageDistribution: "user", packageOwnerUid: "local", sandboxMode: "standard" };
  const dispose = await startUxService({ core, session: systemSession });
  mutateSourceDuringRead = true;
  await assert.rejects(handler.process({ action: "document-open", path: "home/alias.txt", target: {
    appId: "com.example.editor", activityId: "editor", distribution: "user", ownerUid: "local"
  } }, { session: owner }), { code: "ESTALE" });
  const opened = await handler.process({ action: "document-open", path: "home/alias.txt", target: {
    appId: editor.appId, activityId: "editor", distribution: "user", ownerUid: "local"
  } }, { session: owner });
  assert.match(opened.documentId, /^doc-[a-f0-9]{32}$/);
  assert.equal(opened.size, 6);
  assert.equal(Object.hasOwn(opened, "path"), false);
  aliases.set("home/alias.txt", "home/attacker.txt");
  const origin = { appId: owner.appId, uid: owner.uid, processId: owner.processId };
  editor = { ...editor, args: { embedded: true, activityId: "editor", intent: { data: { documentId: opened.documentId } }, origin } };
  const unrelated = { ...editor, appId: "com.example.other", processId: "other-1" };
  await assert.rejects(handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 4 }, { session: unrelated }), { code: "EACCES" });

  const first = await handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 4 }, { session: editor });
  assert.equal(new TextDecoder().decode(first.data), "befo");
  const rest = await handler.process({ action: "document-read", documentId: opened.documentId, offset: 4, length: 4 }, { session: editor });
  assert.equal(new TextDecoder().decode(rest.data), "re");
  await assert.rejects(handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 4 }, {
    session: { ...editor, processId: "same-package-different-activity" }
  }), { code: "EACCES" });
  await assert.rejects(handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 4 }, {
    session: { ...editor, args: { ...editor.args, activityId: "other", intent: { data: { documentId: opened.documentId } } } }
  }), { code: "EACCES" });
  await assert.rejects(handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 4 }, {
    session: { ...editor, args: { ...editor.args, origin: { ...origin, processId: "forged-parent" } } }
  }), { code: "EACCES" });

  await handler.process({ action: "document-begin-write", documentId: opened.documentId, size: 5 }, { session: editor });
  await handler.process({ action: "document-write", documentId: opened.documentId, offset: 0, data: new TextEncoder().encode("after") }, { session: editor });
  assert.equal(new TextDecoder().decode(files.get("home/note.txt")), "before",
    "editor writes are not published to the source before an explicit commit");
  const ownerStatus = await handler.process({ action: "document-status", documentId: opened.documentId }, { session: owner });
  assert.equal(ownerStatus.dirty, true, "the opening Activity can observe staged editor changes");
  const ownerLiveRead = await handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 12 }, { session: owner });
  assert.equal(new TextDecoder().decode(ownerLiveRead.data), "after",
    "the opening Activity can read the working copy while the editor is live");
  const committed = await handler.process({ action: "document-commit", documentId: opened.documentId }, { session: editor });
  assert.equal(committed.saved, true);
  assert.equal(new TextDecoder().decode(files.get("home/note.txt")), "after");
  assert.equal(new TextDecoder().decode(files.get("home/attacker.txt")), "attacker",
    "changing the source symlink after open cannot redirect a document commit");

  // A second editor works against its own isolated snapshot. A concurrent
  // external write invalidates the source revision and must never be replaced.
  const secondOpened = await handler.process({ action: "document-open", path: "home/note.txt", target: {
    appId: editor.appId, activityId: "editor", distribution: "user", ownerUid: "local"
  } }, { session: owner });
  const secondEditor = { ...editor, processId: "editor-2", args: {
    embedded: true, activityId: "editor", intent: { data: { documentId: secondOpened.documentId } }, origin
  } };
  await handler.process({ action: "document-read", documentId: secondOpened.documentId, offset: 0, length: 12 }, { session: secondEditor });
  await handler.process({ action: "document-begin-write", documentId: secondOpened.documentId, size: 7 }, { session: secondEditor });
  await handler.process({ action: "document-write", documentId: secondOpened.documentId, offset: 0, data: new TextEncoder().encode("stale!!") }, { session: secondEditor });
  files.set("home/note.txt", new TextEncoder().encode("external"));
  await assert.rejects(handler.process({ action: "document-commit", documentId: secondOpened.documentId }, { session: secondEditor }), { code: "ESTALE" });
  assert.equal(new TextDecoder().decode(files.get("home/note.txt")), "external",
    "commit refuses to overwrite a newer source revision");
  const preserved = await handler.process({ action: "document-read", documentId: secondOpened.documentId, offset: 0, length: 12 }, { session: owner });
  assert.equal(new TextDecoder().decode(preserved.data), "stale!!",
    "a failed commit keeps the staged working copy available for conflict recovery");
  await handler.process({ action: "document-close", documentId: secondOpened.documentId }, { session: owner });

  const partialOpened = await handler.process({ action: "document-open", path: "home/note.txt", target: {
    appId: editor.appId, activityId: "editor", distribution: "user", ownerUid: "local"
  } }, { session: owner });
  const partialEditor = { ...editor, processId: "editor-3", args: {
    embedded: true, activityId: "editor", intent: { data: { documentId: partialOpened.documentId } }, origin
  } };
  await handler.process({ action: "document-begin-write", documentId: partialOpened.documentId, size: 8 }, { session: partialEditor });
  await handler.process({ action: "document-write", documentId: partialOpened.documentId, offset: 0, data: new TextEncoder().encode("half") }, { session: partialEditor });
  await assert.rejects(handler.process({ action: "document-commit", documentId: partialOpened.documentId }, { session: partialEditor }), { code: "ENODATA" });
  assert.equal(new TextDecoder().decode(files.get("home/note.txt")), "external",
    "an incomplete chunk transfer cannot be committed");
  await handler.process({ action: "document-abort-write", documentId: partialOpened.documentId }, { session: partialEditor });
  await handler.process({ action: "document-close", documentId: partialOpened.documentId }, { session: owner });

  await handler.process({ action: "document-close", documentId: opened.documentId }, { session: owner });
  await assert.rejects(handler.process({ action: "document-read", documentId: opened.documentId, offset: 0, length: 4 }, { session: editor }), { code: "ESTALE" });

  denyHomeWrite = true;
  const readOnlyOpened = await handler.process({ action: "document-open", path: "home/attacker.txt", target: {
    appId: editor.appId, activityId: "editor", distribution: "user", ownerUid: "local"
  } }, { session: owner });
  assert.equal(readOnlyOpened.readOnly, true,
    "Document Broker derives read-only mode from the source mount grant");
  const readOnlyEditor = { ...editor, processId: "editor-readonly", args: {
    embedded: true, activityId: "editor", intent: { data: { documentId: readOnlyOpened.documentId } }, origin
  } };
  await assert.rejects(handler.process({ action: "document-begin-write", documentId: readOnlyOpened.documentId, size: 4 }, {
    session: readOnlyEditor
  }), { code: "EACCES" });
  await handler.process({ action: "document-close", documentId: readOnlyOpened.documentId }, { session: owner });
  denyHomeWrite = false;

  const concurrentOpens = await Promise.all(Array.from({ length: 8 }, () => handler.process({
    action: "document-open", path: "home/note.txt", target: {
      appId: editor.appId, activityId: "editor", distribution: "user", ownerUid: "local"
    }
  }, { session: owner })));
  await assert.rejects(handler.process({ action: "document-open", path: "home/note.txt", target: {
    appId: editor.appId, activityId: "editor", distribution: "user", ownerUid: "local"
  } }, { session: owner }), { code: "EMFILE" });
  for (const item of concurrentOpens) {
    await handler.process({ action: "document-close", documentId: item.documentId }, { session: owner });
  }
  await dispose();
});
