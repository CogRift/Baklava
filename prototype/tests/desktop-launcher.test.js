import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildDesktopAppInventory, findDesktopApp, hasDesktopIcon, hasMainActivity } from "../modules/desktop-launcher.js";

test("only packages declaring a screen-bearing main activity enter the launcher inventory", () => {
  const userPackage = {
    id: "com.example.reader", name: "Reader User", version: "1.0.0",
    distribution: "user", ownerUid: "alice", desktop: true,
    activities: [{ id: "main", screen: true }], icon: null
  };
  const hiddenPackage = {
    id: "com.example.background", name: "Background utility", version: "1.0.0",
    distribution: "user", ownerUid: "alice", desktop: false,
    activities: [{ id: "main", screen: true }], icon: "assets/icon.svg"
  };
  const processOnlyPackage = {
    id: "com.example.worker", name: "Worker", version: "1.0.0",
    distribution: "user", ownerUid: "alice", desktop: true,
    activities: [{ id: "main", screen: false }], icon: null
  };
  const sharedPackage = {
    id: "com.example.shared", name: "Shared", version: "1.0.0",
    distribution: "system", ownerUid: "system", desktop: true,
    activities: [{ id: "main", screen: true }], icon: null
  };
  const trustedUi = {
    id: "com.system.settings", name: "Settings", version: "1.0.0",
    distribution: "system", ownerUid: "system", systemPackage: true,
    activities: [{ id: "main", screen: true }], icon: null
  };
  const systemUtility = {
    id: "com.system.utility", name: "System Utility", version: "1.0.0",
    distribution: "system", ownerUid: "system", systemPackage: true, baseImage: true,
    activities: [{ id: "main", screen: true }], icon: "assets/icon.svg"
  };
  const desktopProvider = {
    id: "com.system.desktop.grid", name: "Desktop", version: "1.0.0",
    distribution: "system", ownerUid: "system", systemPackage: true,
    system: { desktopProvider: true }, activities: [{ id: "main", screen: true }]
  };
  const otherUserPackage = {
    ...userPackage, id: "com.example.other", ownerUid: "bob", name: "Other User"
  };

  assert.equal(hasDesktopIcon(userPackage), true);
  assert.equal(hasDesktopIcon({ ...userPackage, desktop: false }), false);
  assert.equal(hasDesktopIcon({ ...userPackage, desktop: undefined }), true,
    "missing desktop metadata keeps the backwards-compatible visible default");
  assert.equal(hasDesktopIcon({ ...userPackage, desktop: false, icon: "assets/icon.svg" }), false,
    "desktop:false hides the shortcut even when an icon asset and screen activity exist");
  assert.equal(hasMainActivity(userPackage), true);
  assert.equal(hasMainActivity({ ...userPackage, activities: [{ id: "main" }] }), false,
    "a process-only main activity is not a desktop icon");
  assert.equal(hasMainActivity(processOnlyPackage), false);
  assert.equal(hasMainActivity(hiddenPackage), true,
    "desktop visibility and screen eligibility are independent checks");
  const inventory = buildDesktopAppInventory({
    installedApps: [hiddenPackage, processOnlyPackage, sharedPackage, otherUserPackage, userPackage, systemUtility],
    trustedSystemApps: [trustedUi, desktopProvider],
    userUid: "alice"
  });
  assert.deepEqual(inventory.map(item => item.id).sort(), [
    "com.example.reader", "com.example.shared", "com.system.settings", "com.system.utility"
  ]);
  assert.equal(inventory.find(item => item.id === "com.example.reader").icon, null,
    "an absent icon asset does not suppress an otherwise eligible desktop shortcut");
  assert.equal(inventory.find(item => item.id === "com.example.reader").desktop, true);
  assert.equal(inventory.some(item => item.id === hiddenPackage.id), false,
    "desktop:false hides only the shortcut even though the app has an icon asset and screen Activity");
  assert.equal(inventory.some(item => item.id === processOnlyPackage.id), false,
    "desktop:true cannot make a process-only Activity appear as a shortcut");
});

test("a per-user package shadows the same appId in the shared System distribution", () => {
  const userCopy = {
    id: "com.example.same", name: "User copy", version: "1.0.0",
    distribution: "user", ownerUid: "alice", desktop: true,
    activities: [{ id: "main", screen: true }]
  };
  const systemCopy = {
    id: "com.example.same", name: "System copy", version: "1.0.0",
    distribution: "system", ownerUid: "system", desktop: true,
    activities: [{ id: "main", screen: true }]
  };
  const inventory = buildDesktopAppInventory({ installedApps: [systemCopy, userCopy], userUid: "alice" });
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0].name, "User copy");
  assert.equal(findDesktopApp(inventory, userCopy.id).distribution, "user");
});

test("system service startup does not resolve an undefined documentRef and only Animation receives the frame host", async () => {
  const source = await readFile(new URL("../runtime/desktop.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bdocumentRef\s*\?\./,
    "the Desktop runtime must not reference a documentRef binding that is never declared");
  assert.match(source, /const serviceContext = \{ core, session, windows, systemServices, desktopHost \}/);
  assert.match(source, /if \(record\.id === [\"']com\.system\.animation[\"']\) \{[\s\S]*?const view = document\.defaultView;[\s\S]*?serviceContext\.animationHost = \{/);
  assert.match(source, /const serviceHandle = await start\(serviceContext\)/);
});

test("trusted Desktop Host imports both inventory helpers before serving system app shortcuts", async () => {
  const source = await readFile(new URL("../runtime/desktop.js", import.meta.url), "utf8");
  assert.match(source, /import\s*\{\s*buildDesktopAppInventory\s*,\s*findDesktopApp\s*\}\s*from\s*["']\.\.\/modules\/desktop-launcher\.js(?:\?v=[^"']+)?["']/);
  assert.match(source, /async listApps\(\)\s*\{\s*const inventory\s*=\s*buildDesktopAppInventory\(/);
  assert.match(source, /const launchRecordForId\s*=\s*appId\s*=>\s*findDesktopApp\(/);
});


test("shortcut flag and screen-bearing main Activity are independent requirements", () => {
  const base = {
    id: "com.example.flags", name: "Flags", version: "1.0.0",
    distribution: "user", ownerUid: "alice", icon: null
  };
  const visible = { ...base, desktop: true, activities: [{ id: "main", screen: true }] };
  const noShortcut = { ...base, desktop: false, activities: [{ id: "main", screen: true }] };
  const noScreen = { ...base, desktop: true, activities: [{ id: "main", screen: false }] };
  assert.equal(hasDesktopIcon(visible), true);
  assert.equal(hasMainActivity(visible), true);
  assert.equal(hasDesktopIcon(noShortcut), false);
  assert.equal(hasMainActivity(noShortcut), true,
    "disabling the icon does not disable the application's main screen Activity");
  assert.equal(hasDesktopIcon(noScreen), true,
    "the icon flag does not turn a process Activity into a screen");
  assert.equal(hasMainActivity(noScreen), false);
  assert.deepEqual(buildDesktopAppInventory({
    installedApps: [visible, noShortcut, noScreen], userUid: "alice"
  }).map(item => item.id), ["com.example.flags"]);
});
