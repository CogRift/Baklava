import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ActivityManager } from "../modules/activity-manager.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";

function fixture({ grant = true, embeddableTo = ["com.consumer"], lazyModules = false, multipleScreens = false, parentActivityHost = false } = {}) {
  const registered = new Map();
  const launched = [];
  const pushedActivities = [];
  const backProcesses = [];
  const closedWindows = [];
  const focusedWindows = [];
  const childCleanups = new Map();
  const terminated = [];
  const processDescriptors = [];
  let processSequence = 0;
  let now = 100;
  const activityLayer = {
    clientWidth: 1000, clientHeight: 700,
    ownerDocument: {
      createElement() {
        return {
          style: {}, dataset: {}, removed: false, parentElement: null, ownerDocument: this,
          clientWidth: 1000, clientHeight: 700, children: [],
          append(...items) { for (const item of items) { item.parentElement = this; this.children.push(item); } },
          remove() { this.removed = true; this.parentElement?.children?.splice(this.parentElement.children.indexOf(this), 1); },
          querySelector(selector) {
            if (selector === "[data-baklava-activity-layer]") return this.children.find(item => item.dataset?.baklavaActivityLayer === "true") || null;
            return null;
          }
        };
      }
    },
    append(element) { element.parentElement = this; }
  };
  const windows = {
    registerApp(manifest, mount) { registered.set(manifest.id, { manifest, mount }); },
    unregisterApp(id) { registered.delete(id); },
    launch(id, options) {
      launched.push({ id, options });
      return "window-" + launched.length;
    },
    async pushActivity(windowId, id, options) {
      pushedActivities.push({ windowId, id, options });
      return { windowId, depth: pushedActivities.length + 1 };
    },
    getActivityHost(processId) {
      return processId === "consumer-process" ? { activityLayer, windowId: parentActivityHost ? "parent-window" : null } : null;
    },
    async close(windowId) { closedWindows.push(windowId); return true; },
    focus(windowId) { focusedWindows.push(windowId); return true; },
    registerChildCleanup(processId, cleanup) {
      if (processId !== "consumer-process") return null;
      childCleanups.set(processId, cleanup);
      return () => childCleanups.delete(processId);
    },
    async closeProcess(processId) { return processId === "child-1"; },
    async backProcess(processId) { backProcesses.push(processId); return processId === "consumer-process"; }
  };
  const systemServices = {
    processStatus(session) {
      if (!session?.processId) throw Object.assign(new Error("stale session"), { code: "ESTALE" });
      return { processId: session.processId, state: "running" };
    },
    processStart(descriptor) {
      processDescriptors.push(descriptor);
      processSequence++;
      return {
        appId: descriptor.appId,
        uid: descriptor.uid,
        userUid: descriptor.userUid || descriptor.parentSession?.userUid || descriptor.uid,
        packageDistribution: descriptor.packageDistribution || descriptor.parentSession?.packageDistribution || "user",
        packageOwnerUid: descriptor.packageOwnerUid || descriptor.parentSession?.packageOwnerUid || descriptor.uid,
        packagePrivilegeLevel: descriptor.parentSession?.packagePrivilegeLevel || "normal",
        sandboxMode: descriptor.sandboxMode || descriptor.parentSession?.sandboxMode || "standard",
        processId: "child-" + processSequence,
        args: descriptor.args
      };
    },
    processAttachRuntime() { return true; },
    processAccountExecution() {},
    processTerminate(session, reason) { terminated.push({ session, reason }); }
  };
  const core = { policy: { check: () => grant } };
  const mounted = [];
  const localeUpdates = [];
  const loadedEntries = [];
  let lastWindowClosed = 0;
  const manager = new ActivityManager({
    core, windows, systemServices,
    now: () => now,
    createApplicationApi: (_core, options) => ({ appId: options.appId }),
    createApplicationApiShape: () => ({ activities: [
      "startActivity", "finishActivity", "embedActivity", "updateEmbeddedSurface", "unembedActivity"
    ] }),
    mountSandboxedApplication: async options => {
      mounted.push(options);
      const dispose = () => { dispose.disposed = true; };
      dispose.setLocale = locale => { dispose.locale = locale; localeUpdates.push(locale.locale); return true; };
      return dispose;
    }
  });
  const inputSchema = {
    type: "object",
    properties: {
      itemId: { type: "string", minLength: 1, maxLength: 32 },
      page: { type: "integer", minimum: 1, maximum: 10 }
    },
    required: ["itemId"], additionalProperties: false
  };
  const record = {
    id: "com.target",
    name: "Target",
    version: "1.0.0",
    defaultRoles: multipleScreens ? ["desktop"] : [],
    activities: [
      { id: "main", entry: "code/main.js", exported: true, embeddable: false,
        embeddableTo: [], screen: multipleScreens, defaultRoles: multipleScreens ? ["desktop"] : [],
        actions: [], mimeTypes: [], launchMode: "singleTask", inputSchema: null },
      { id: "details", entry: "code/details.js", exported: true, embeddable: true,
        embeddableTo: multipleScreens ? ["com.consumer", "com.target"] : embeddableTo,
        screen: multipleScreens, defaultRoles: [], actions: ["com.example.action.SHOW_DETAILS"],
        mimeTypes: ["application/x-item"], launchMode: "standard", inputSchema },
      ...(multipleScreens ? [
        { id: "preferences", entry: "code/preferences.js", exported: true, embeddable: true,
          embeddableTo: ["com.target"], screen: true, defaultRoles: [], actions: [], mimeTypes: [],
          launchMode: "standard", inputSchema: null },
        { id: "help", entry: "code/help.js", exported: false, embeddable: true,
          embeddableTo: ["com.target"], screen: true, defaultRoles: [], actions: [], mimeTypes: [],
          launchMode: "standard", inputSchema: null }
      ] : [])
    ]
  };
  const targetSession = {
    appId: record.id, uid: "local", userUid: "local",
    packageDistribution: "user", packageOwnerUid: "local",
    packagePrivilegeLevel: "normal", sandboxMode: "standard",
    processId: "target-root"
  };
  const packageOptions = {
    record, session: targetSession,
    getLocalization: async locale => ({ locale: locale || "ru" }),
    windowProcessOptions: (session, args) => ({ session, args }),
    onLastWindowClosed: () => { lastWindowClosed += 1; }
  };
  if (lazyModules) {
    packageOptions.loadModules = async entry => {
      loadedEntries.push(entry);
      return { modules: { [entry]: "export function mount() {}" }, styles: "" };
    };
  } else {
    packageOptions.modules = Object.fromEntries(record.activities.map(activity => [activity.entry, ""]));
  }
  manager.registerPackage(packageOptions);
  return {
    manager, windows, registered, launched, pushedActivities, backProcesses, closedWindows, focusedWindows, childCleanups, terminated, mounted, localeUpdates, loadedEntries,
    processDescriptors, targetSession, packageOptions,
    get lastWindowClosed() { return lastWindowClosed; },
    documentRef: activityLayer.ownerDocument,
    caller: { appId: "com.consumer", uid: "local", processId: "consumer-process" },
    advance(ms) { now += ms; }
  };
}

test("Activity manifest registration creates a launchable window entry for each activity", () => {
  const env = fixture();
  assert.ok(env.registered.has("com.target"));
  assert.ok(env.registered.has("com.target::activity::details"));
});

test("explicit Activity launch validates typed data and passes origin plus arguments", async () => {
  const env = fixture();
  const result = await env.manager.startActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: "item-42", page: 2 }
  });
  assert.equal(result.windowId, "window-1");
  assert.equal(result.activityId, "details");
  assert.equal(env.launched[0].id, "com.target::activity::details");
  assert.deepEqual(env.launched[0].options.args, {
    activityId: "details",
    intent: { action: null, mimeType: null, data: { itemId: "item-42", page: 2 } },
    origin: { appId: "com.consumer", uid: "local" }
  });
  assert.equal(env.launched[0].options.singleton, false);
});

test("standard Activity navigation pushes onto the existing Window Activity stack", async () => {
  const env = fixture({ parentActivityHost: true });
  const first = await env.manager.startActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: "first" }
  });
  const second = await env.manager.startActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: "second" }
  });
  assert.equal(first.windowId, "parent-window");
  assert.equal(second.windowId, "parent-window");
  assert.equal(env.launched.length, 0, "navigation must not create another top-level window");
  assert.equal(env.pushedActivities.length, 2);
  assert.equal(env.pushedActivities[0].windowId, "parent-window");
  assert.equal(env.pushedActivities[0].id, "com.target::activity::details");
  assert.equal(env.pushedActivities[0].options.singleton, false);
  assert.deepEqual(env.pushedActivities.map(item => item.options.args.intent.data.itemId), ["first", "second"]);
});

test("singleTask screen navigation from an existing activity replaces the screen in the same window", async () => {
  const env = fixture({ parentActivityHost: true, multipleScreens: true });
  const result = await env.manager.startActivity(env.caller, { appId: "com.target" });
  assert.deepEqual(result, {
    windowId: "parent-window", appId: "com.target", activityId: "main"
  });
  assert.equal(env.launched.length, 0, "an in-window singleTask navigation must not launch a new top-level window");
  assert.equal(env.pushedActivities.length, 1);
  assert.equal(env.pushedActivities[0].windowId, "parent-window");
  assert.equal(env.pushedActivities[0].options.singleton, true,
    "singleTask identity remains available to the task stack while the current window is reused");
});

test("desktop-style appId launch starts the declared main Activity and honors singleTask", async () => {
  const env = fixture();
  const result = await env.manager.startActivity(env.caller, { appId: "com.target" });
  assert.deepEqual(result, {
    windowId: "window-1", appId: "com.target", activityId: "main"
  });
  assert.equal(env.launched[0].id, "com.target");
  assert.equal(env.launched[0].options.singleton, true);
  assert.equal(typeof env.launched[0].options.onRestart, "function");
  const restartedOptions = await env.launched[0].options.onRestart();
  assert.equal(restartedOptions.session.processId, "target-root");
  assert.deepEqual(restartedOptions.args, {
    activityId: "main",
    intent: { action: null, mimeType: null, data: {} },
    origin: { appId: "com.consumer", uid: "local" }
  });
  assert.equal(typeof restartedOptions.onRestart, "function");
  assert.equal(typeof restartedOptions.onLastWindowClosed, "function");
  assert.equal(restartedOptions.singleton, true);
});

test("crashed-window restart re-resolves a package released after its last window closes", async () => {
  const env = fixture();
  let restartedSession = null;
  env.manager.setPackageResolver(async appId => {
    assert.equal(appId, "com.target");
    restartedSession = { ...env.targetSession, processId: "target-root-restarted" };
    env.packageOptions.session = restartedSession;
    env.manager.registerPackage(env.packageOptions);
  });
  await env.manager.startActivity(env.caller, { appId: "com.target" });
  const restart = env.launched[0].options.onRestart;

  env.manager.unregisterPackage({ appId: "com.target", distribution: "user", ownerUid: "local" });
  assert.equal(env.registered.has("com.target"), false,
    "closing the failed window may release its idle package registration");

  const options = await restart();
  assert.equal(env.registered.has("com.target"), true,
    "restart must restore the WindowManager registration before launch");
  assert.equal(options.session, restartedSession,
    "the replacement window must use the newly registered package runtime session");
  assert.equal(options.session.processId, "target-root-restarted",
    "the old app-container session was invalidated when the package was released");
  assert.equal(options.args.activityId, "main");
});

test("system desktop icon launch dispatches ordinary apps through the Activity Manager API", async () => {
  const source = await readFile(new URL("../runtime/desktop.js", import.meta.url), "utf8");
  assert.match(source, /desktop: createDesktopApi\(context\.session\)/);
  const legacyMountResolvers = source.match(/const mount = context\.module\?\.mount \|\| context\.module\?\.\[record\.system\.uiExport\];/g) || [];
  assert.equal(legacyMountResolvers.length, 2,
    "both system main Activity windows and desktop screen Activities must accept legacy uiExport-only packages");
  assert.match(source, /function resolveDesktopLauncherSession\(preferredSession = null\)/);
  assert.match(source, /async function launchSystemApp\(record, callerSession = null\)/);
  assert.match(source, /return await activityManager\.startActivity\(await resolveDesktopLauncherSession\(callerSession\), \{\s*appId: record\.id,\s*activityId: "main"/);
  assert.match(source, /createDesktopApi\(callerSession\)\.launch\("com\.system\.installer"\)/);
  assert.match(source, /const callerSession = activeDesktop\?\.session \|\| serviceSessions\.get\("com\.system\.defaults"\)/);
  assert.match(source, /if \(!stillOpen\) return releaseInstalledApp\(record, null, \{ keepSourceCache: true \}\)/,
    "WindowManager.close must await idle package teardown before Activity restart resolves a replacement runtime");
  assert.doesNotMatch(source, /const desktopApi = createDesktopApi\(\)/,
    "no system launch API may exist without a bound caller session");
  assert.match(source, /activityManager\.startActivity\(await resolveDesktopLauncherSession\(callerSession\), \{\s*appId: record\.id,\s*activityId: "main"/);
  assert.doesNotMatch(source, /windows\.launch\(record\.id, await createInstalledWindowOptions/);
});

test("Activity launch rejects malformed typed input and undeclared target", async () => {
  const env = fixture();
  await assert.rejects(env.manager.startActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: 7 }
  }), error => error.code === "EINVAL");
  await assert.rejects(env.manager.startActivity(env.caller, {
    appId: "com.target", activityId: "private"
  }), error => error.code === "ENOENT");
  assert.equal(env.launched.length, 0);
});

test("action and MIME intents resolve declared activity handlers", async () => {
  const env = fixture();
  const result = await env.manager.startActivity(env.caller, {
    action: "com.example.action.SHOW_DETAILS",
    mimeType: "application/x-item",
    data: { itemId: "abc" }
  });
  assert.equal(result.activityId, "details");
  assert.equal(env.launched.length, 1);
});

test("embedded Activity requires source opt-in, allowlist and exact destination grant", async () => {
  const denied = fixture({ grant: false });
  await assert.rejects(denied.manager.embedActivity(
    denied.caller, { appId: "com.target", activityId: "details" },
    "slot-a", { x: 0, y: 0, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 700 }
  ), error => error.code === "EACCES");

  const wrongRelationship = fixture({ grant: true, embeddableTo: ["com.other"] });
  await assert.rejects(wrongRelationship.manager.embedActivity(
    wrongRelationship.caller, { appId: "com.target", activityId: "details" },
    "slot-a", { x: 0, y: 0, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 700 }
  ), error => error.code === "EACCES");
});

test("embedded Activity mounts as a separate surface and updates geometry through owner session", async () => {
  const env = fixture();
  const bounds = { x: 20, y: 30, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 700 };
  const result = await env.manager.embedActivity(
    env.caller, { appId: "com.target", activityId: "details", data: { itemId: "x" } },
    "slot-b", bounds
  );
  assert.equal(result.surfaceId, "surface-1");
  assert.equal(env.mounted.length, 1);
  assert.equal(env.mounted[0].entry, "code/details.js");
  assert.equal(env.mounted[0].session.appId, "com.target");
  assert.deepEqual(env.mounted[0].session.args.origin, { appId: "com.consumer", uid: "local", processId: "consumer-process" });
  assert.equal(env.processDescriptors[0].parentSession, env.targetSession,
    "cross-app embedding starts under the target package root, not under the caller's different app identity");
  assert.equal(env.processDescriptors[0].appId, "com.target");
  assert.equal(env.processDescriptors[0].uid, "local");
  assert.equal(env.processDescriptors[0].packageDistribution, "user");

  env.advance(50);
  assert.deepEqual(await env.manager.updateEmbeddedSurface(env.caller, result.surfaceId, {
    ...bounds, x: 100
  }), { surfaceId: result.surfaceId, updated: true });
  await assert.rejects(env.manager.updateEmbeddedSurface(
    { ...env.caller, processId: "different-process" }, result.surfaceId, bounds
  ), error => error.code === "ESTALE");

  const removed = await env.manager.unembedActivity(env.caller, result.surfaceId);
  assert.equal(removed.closed, true);
  assert.equal(env.mounted[0] && env.mounted.length, 1);
  assert.equal(env.terminated.length, 1);
});

test("system Back closes embedded child Activities in reverse launch order before leaving the parent", async () => {
  const env = fixture();
  const bounds = { x: 0, y: 0, width: 320, height: 240, viewportWidth: 1000, viewportHeight: 700 };
  const first = await env.manager.embedActivity(env.caller,
    { appId: "com.target", activityId: "details", data: { itemId: "first" } }, "first", bounds);
  const second = await env.manager.embedActivity(env.caller,
    { appId: "com.target", activityId: "details", data: { itemId: "second" } }, "second", bounds);

  const firstBack = await env.manager.backActivity(env.caller);
  assert.equal(firstBack.surfaceId, second.surfaceId);
  assert.deepEqual(env.terminated.map(item => item.session.processId), ["child-2"]);
  assert.equal(await env.manager.backActivity(env.caller).then(result => result.surfaceId), first.surfaceId);
  assert.deepEqual(env.terminated.map(item => item.session.processId), ["child-2", "child-1"]);
  assert.deepEqual(env.backProcesses, [], "the parent Activity remains mounted after embedded children close");
});

test("embedded Activities load lazy package modules before sandbox mounting", async () => {
  const env = fixture({ lazyModules: true });
  const result = await env.manager.embedActivity(
    env.caller, { appId: "com.target", activityId: "details", data: { itemId: "lazy-file-editor" } },
    "slot-lazy", { x: 0, y: 0, width: 320, height: 240, viewportWidth: 1000, viewportHeight: 700 }
  );
  assert.equal(result.activityId, "details");
  assert.deepEqual(env.loadedEntries, ["code/details.js"],
    "the embedded screen must resolve its signed package module graph through the lazy loader");
  assert.equal(env.mounted.length, 1);
  assert.ok(env.mounted[0].modules["code/details.js"]);
  assert.equal(env.mounted[0].styles, "");
});

test("embedded Activity is disposed when the destination application window closes", async () => {
  const env = fixture();
  await env.manager.embedActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: "x" }
  }, "slot-c", {
    x: 0, y: 0, width: 320, height: 240, viewportWidth: 1000, viewportHeight: 700
  });
  const closeParent = env.childCleanups.get("consumer-process");
  assert.equal(typeof closeParent, "function");
  await closeParent();
  assert.equal(env.mounted[0].session.processId, "child-1");
  assert.equal(env.terminated.length, 1);
  assert.equal(env.terminated[0].reason, "parent_closed");
});

test("Activity finish closes the matching Activity window process", async () => {
  const env = fixture();
  env.manager.startActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: "x" }
  });
  assert.equal(await env.manager.finishActivity({ processId: "child-1" }), true);
  assert.equal(env.launched.length, 1);
});
test("an application locale change updates all live app and embedded surfaces", async () => {
  const env = fixture();
  await env.manager.setSystemLocale("ru");
  await env.manager.embedActivity(env.caller, {
    appId: "com.target", activityId: "details", data: { itemId: "x" }
  }, "slot-locale", {
    x: 0, y: 0, width: 320, height: 240, viewportWidth: 1000, viewportHeight: 700
  });
  await env.manager.setSystemLocale("en");
  assert.equal(env.mounted.length, 1);
  assert.equal(env.mounted[0].localization.locale, "ru");
  assert.equal(env.localeUpdates.at(-1), "en");
});

test("lazy Activity package sources are loaded only for mounted windows and not retained by ActivityManager", async () => {
  const env = fixture({ lazyModules: true });
  assert.deepEqual(env.loadedEntries, [], "registration must not read any application module source");
  const mount = env.registered.get("com.target::activity::details").mount;
  const context = {
    session: { processId: "activity-process" }, windowId: "window-1",
    onError() {}, registerProcessRuntime() {}, accountExecution() {}
  };
  await mount({}, context);
  await mount({}, { ...context, windowId: "window-2" });
  assert.deepEqual(env.loadedEntries, ["code/details.js", "code/details.js"],
    "the ActivityManager releases each returned source bundle; the shared LRU cache owns retention");
  assert.equal(env.mounted[0].entry, "code/details.js");
  assert.ok(env.mounted[0].modules["code/details.js"]);
});

test("closing the last Activity window does not stop a package with a mounted desktop screen", async () => {
  const env = fixture({ multipleScreens: true });
  const root = env.documentRef.createElement("div");
  const screen = await env.manager.mountScreen("com.target", "main", root);
  assert.equal(env.manager.hasMountedScreen("com.target"), true);

  await env.manager.startActivity(env.caller, { appId: "com.target", activityId: "details", data: { itemId: "x" } });
  const windowOptions = env.launched[0].options;
  windowOptions.onLastWindowClosed();
  assert.equal(env.lastWindowClosed, 0,
    "an active screen Activity is a live package reference even when no ordinary window remains");

  await screen.dispose();
  assert.equal(env.manager.hasMountedScreen("com.target"), false);
  windowOptions.onLastWindowClosed();
  assert.equal(env.lastWindowClosed, 1);
});

test("one application can declare multiple screen activities and embed sibling screens inside its main screen", async () => {
  const env = fixture({ multipleScreens: true, grant: false });
  assert.deepEqual(env.registered.has("com.target"), true);
  assert.deepEqual(env.registered.has("com.target::activity::details"), true);
  assert.deepEqual(env.registered.has("com.target::activity::preferences"), true);
  assert.deepEqual(env.registered.has("com.target::activity::help"), true);

  const root = env.documentRef.createElement("div");
  const mainScreen = await env.manager.mountScreen("com.target", "main", root);
  const mainSession = env.mounted[0].session;
  assert.equal(mainScreen.activityId, "main");

  const details = await env.manager.embedActivity(mainSession,
    { appId: "com.target", activityId: "details", data: { itemId: "doc-1" } },
    "details", { x: 0, y: 0, width: 420, height: 600, viewportWidth: 1000, viewportHeight: 700 });
  const preferences = await env.manager.embedActivity(mainSession,
    { appId: "com.target", activityId: "preferences" },
    "preferences", { x: 430, y: 0, width: 300, height: 600, viewportWidth: 1000, viewportHeight: 700 });
  assert.equal(details.appId, "com.target");
  assert.equal(preferences.appId, "com.target");
  assert.equal(env.mounted[1].entry, "code/details.js");
  assert.equal(env.mounted[2].entry, "code/preferences.js");
  assert.equal(env.mounted[1].session.args.origin.appId, "com.target",
    "an app may embed its own screen activities inside its primary activity");
  assert.equal(env.processDescriptors[1].parentSession, mainSession,
    "same-package embedded activities remain normal identity-inheriting child processes");

  // An embedded screen can itself host another activity without replacing its own content.
  const help = await env.manager.embedActivity(env.mounted[1].session,
    { appId: "com.target", activityId: "help" },
    "help", { x: 20, y: 20, width: 180, height: 140, viewportWidth: 420, viewportHeight: 600 });
  assert.equal(help.activityId, "help");
  assert.equal(env.mounted[3].entry, "code/help.js");
  assert.ok(env.mounted[1].root.className === "baklava-activity-content",
    "each embedded screen has its own content layer and a separate child-activity layer");

  await mainScreen.dispose();
  assert.equal(env.terminated.length, 4,
    "disposing the main screen recursively disposes its two children and the nested help activity");
  assert.equal(env.mounted.every(item => item && typeof item.entry === "string"), true);
});


test("Kernel permits cross-app embedding as a separate target-identity process", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const callerId = "com.consumer.embed-check";
  const targetId = "com.target.embed-check";
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: callerId,
    name: "Embedding Consumer",
    requested: ["application.screen.embed"]
  }), true, { distribution: "user", ownerUid: "alice", mode: "isolation" });
  await env.core.installer.install(await createDemoBap(env.systemServices, {
    id: targetId,
    name: "Embedded Target",
    requested: [],
    activities: [
      { id: "main", entry: "code/main.js", exported: true, launchMode: "singleTask" },
      { id: "details", entry: "code/main.js", exported: true,
        embeddable: true, embeddableTo: [callerId] }
    ]
  }), true, { distribution: "user", ownerUid: "alice", mode: "isolation" });

  const caller = env.kernel.createSession({ appId: callerId, uid: "alice" });
  const target = env.kernel.createSession({ appId: targetId, uid: "alice" });
  await env.systemServices.setAppPermission(callerId, "application.screen.embed", true,
    { targetAppId: targetId, targetDistribution: "user", targetOwnerUid: "alice",
      activityId: "details" }, "alice");

  const mounted = [];
  const terminated = [];
  const processDescriptors = [];
  const children = new Map();
  const ownerDocument = {
    createElement() {
      return {
        style: {}, dataset: {}, ownerDocument: this, children: [], removed: false,
        append(...items) { this.children.push(...items); },
        remove() { this.removed = true; }
      };
    }
  };
  const activityLayer = {
    ownerDocument, clientWidth: 800, clientHeight: 600,
    append(element) { element.parentElement = this; }
  };
  const windows = {
    registerApp() {}, unregisterApp() {}, launch() { return "window-1"; },
    getActivityHost(processId) { return processId === caller.processId ? { activityLayer } : null; },
    registerChildCleanup(processId, cleanup) {
      children.set(processId, cleanup);
      return () => children.delete(processId);
    },
    async closeProcess() { return true; }
  };
  const manager = new ActivityManager({
    core: env.core,
    windows,
    systemServices: {
      processStatus: session => env.systemServices.processStatus(session),
      processStart: descriptor => {
        processDescriptors.push(descriptor);
        return env.systemServices.processStart(descriptor);
      },
      processAttachRuntime: (session, runtime) => env.systemServices.processAttachRuntime(session, runtime),
      processAccountExecution: (session, duration) => env.systemServices.processAccountExecution(session, duration),
      processTerminate: (session, reason) => {
        terminated.push({ session, reason });
        return env.systemServices.processTerminate(session, reason);
      }
    },
    createApplicationApi: (_core, options) => ({ appId: options.appId }),
    createApplicationApiShape: () => ({}),
    mountSandboxedApplication: async options => {
      mounted.push(options);
      return () => {};
    }
  });
  const targetRecord = env.core.installer.listPackages("alice")
    .find(item => item.id === targetId && item.distribution === "user");
  manager.registerPackage({
    record: targetRecord,
    session: target,
    modules: { "code/main.js": "" },
    getLocalization: async () => ({ locale: "en" }),
    windowProcessOptions: () => ({})
  });

  const result = await manager.embedActivity(caller,
    { appId: targetId, activityId: "details" }, "cross-app-slot",
    { x: 0, y: 0, width: 320, height: 240, viewportWidth: 800, viewportHeight: 600 });
  assert.equal(result.appId, targetId);
  assert.equal(mounted.length, 1);
  const embeddedSession = mounted[0].session;
  assert.equal(embeddedSession.appId, targetId);
  assert.equal(embeddedSession.uid, "alice");
  assert.equal(embeddedSession.packageDistribution, "user");
  assert.equal(embeddedSession.packageOwnerUid, "alice");
  assert.equal(embeddedSession.packagePrivilegeLevel, target.packagePrivilegeLevel);
  assert.equal(processDescriptors[0].parentSession, target,
    "Kernel child identity is inherited from the target app runtime, not the embedding caller");

  await manager.unembedActivity(caller, result.surfaceId);
  assert.equal(terminated.length, 1);
  assert.equal(terminated[0].session, embeddedSession);
});

test("mounted screen child keeps the registered package identity rather than a caller-supplied UID", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "com.example.user-screen",
    name: "User Screen",
    requested: [],
    defaultRoles: ["desktop"],
    activities: [{
      id: "main", entry: "code/main.js", exported: true,
      screen: true, defaultRoles: ["desktop"], launchMode: "singleTask"
    }]
  });
  const record = await env.core.installer.install(file, true, {
    distribution: "user", ownerUid: "alice"
  });
  const packageSession = env.kernel.createSession({ appId: record.id, uid: "alice" });
  let mountedSession = null;
  const windows = {
    registerApp() {}, unregisterApp() {}, launch() { return "window-screen"; },
    getActivityHost() { return null; }, list() { return []; }
  };
  const manager = new ActivityManager({
    core: env.core, windows, systemServices: env.systemServices,
    mountSandboxedApplication: async () => () => {},
    createApplicationApi: () => ({}),
    createApplicationApiShape: () => ({})
  });
  manager.registerPackage({
    record,
    session: packageSession,
    loadActivity: async () => ({ module: {}, release() {} }),
    mountScreen: async context => { mountedSession = context.session; return () => {}; },
    getLocalization: async () => ({}),
    windowProcessOptions: () => ({})
  });
  const documentRef = {
    createElement() {
      return {
        style: {}, dataset: {}, children: [],
        append(item) { this.children.push(item); },
        remove() {}, querySelector() { return null; }
      };
    }
  };
  const root = {
    ownerDocument: documentRef, style: {}, dataset: {}, children: [],
    append(item) { this.children.push(item); }
  };

  const mounted = await manager.mountScreen(record.id, "main", root, {
    uid: "system", userUid: "alice", distribution: "user", ownerUid: "alice"
  });
  assert.equal(mounted.appId, record.id);
  assert.equal(mountedSession.uid, "alice");
  assert.equal(mountedSession.userUid, "alice");
  assert.equal(mountedSession.packageDistribution, "user");
  assert.equal(mountedSession.packageOwnerUid, "alice");
  await mounted.dispose();
});

test("shared system desktop screen resolves technical system UID and active user UID separately", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [] });
  await env.ready;
  const id = "com.system.desktop.grid";
  const bytes = await readFile(new URL("../packages/system/" + id + ".bap", import.meta.url));
  const record = await env.core.installer.installSystemPackage(new Blob([bytes]));
  const packageSession = env.kernel.createSession({
    appId: id, uid: "system", userUid: "local",
    packageDistribution: "system", packageOwnerUid: "system"
  });
  assert.equal(packageSession.uid, "system");
  assert.equal(packageSession.userUid, "local");
  assert.equal(packageSession.packageDistribution, "system");
  assert.equal(packageSession.packageOwnerUid, "system");

  const windows = {
    registerApp() {}, unregisterApp() {}, launch() { return "window-system-desktop"; },
    getActivityHost() { return null; }, list() { return []; }
  };
  const manager = new ActivityManager({
    core: env.core, windows, systemServices: env.systemServices,
    mountSandboxedApplication: async () => () => {},
    createApplicationApi: () => ({}),
    createApplicationApiShape: () => ({})
  });
  let screenSession = null;
  manager.registerPackage({
    record, session: packageSession,
    loadActivity: async () => ({ module: {}, release() {} }),
    mountScreen: async context => { screenSession = context.session; return () => {}; },
    getLocalization: async () => ({}),
    windowProcessOptions: () => ({})
  });
  const documentRef = {
    createElement() {
      return { style: {}, dataset: {}, children: [], append(item) { this.children.push(item); },
        remove() {}, querySelector() { return null; } };
    }
  };
  const root = { ownerDocument: documentRef, style: {}, dataset: {}, children: [],
    append(item) { this.children.push(item); } };

  const screen = await manager.mountScreen(id, "main", root, {
    uid: packageSession.uid,
    userUid: packageSession.userUid,
    distribution: packageSession.packageDistribution,
    ownerUid: packageSession.packageOwnerUid
  });
  assert.equal(screen.appId, id);
  assert.equal(screenSession.uid, "system");
  assert.equal(screenSession.userUid, "local");
  assert.equal(screenSession.packageDistribution, "system");
  assert.equal(screenSession.packageOwnerUid, "system");
  assert.equal(manager.hasMountedScreen(id, {
    distribution: "system", ownerUid: "system", userUid: "local"
  }), true);
  assert.equal(manager.hasMountedScreen(id, {
    distribution: "system", ownerUid: "system", userUid: "alice"
  }), false);
  await screen.dispose();
});


test("desktop system Back consumes a popup or embedded screen without closing the desktop provider root", async () => {
  const env = fixture({ multipleScreens: true });
  const desktopRoot = env.documentRef.createElement("main");
  const desktop = await env.manager.mountScreen("com.target", "main", desktopRoot, {
    uid: "local", userUid: "local", distribution: "user", ownerUid: "local"
  });
  const desktopSession = env.mounted[0].session;
  assert.equal(await env.manager.backActivity(desktopSession), false,
    "Back at the desktop-provider root does not terminate the desktop screen");
  assert.equal(env.terminated.some(item => item.session.processId === desktop.processId), false);
  const bounds = { x: 0, y: 0, width: 320, height: 240, viewportWidth: 1000, viewportHeight: 700 };
  const child = await env.manager.embedActivity(desktopSession,
    { appId: "com.target", activityId: "details", data: { itemId: "desktop-child" } },
    "desktop-child", bounds);
  assert.equal(env.manager.canBackScreen(desktop.processId), true);
  assert.equal((await env.manager.backScreen(desktop.processId)).surfaceId, child.surfaceId);
  assert.equal(env.manager.canBackScreen(desktop.processId), false);
  assert.equal(env.terminated.some(item => item.session.processId === "child-2"), true);
  assert.equal(env.terminated.some(item => item.session.processId === desktop.processId), false,
    "system Back never closes the desktop provider root when no child navigation remains");
  await desktop.dispose();
  assert.equal(env.terminated.some(item => item.session.processId === desktop.processId), true);
});

test("Activity Back routes through the active caller process without closing the parent window", async () => {
  const env = fixture({ parentActivityHost: true });
  assert.equal(await env.manager.backActivity(env.caller), true);
  assert.deepEqual(env.backProcesses, ["consumer-process"]);
  assert.deepEqual(env.closedWindows, []);
  assert.deepEqual(env.terminated, []);
});
