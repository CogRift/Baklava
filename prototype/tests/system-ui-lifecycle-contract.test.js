import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const windowManager = await readFile(
  new URL("../modules/window-manager.js", import.meta.url), "utf8"
);
const processMonitor = await readFile(
  new URL("../priv-app/com.system.process-monitor/entry.js", import.meta.url), "utf8"
);

test("WindowManager releases all ui.design surfaces owned by the closing process session", () => {
  assert.match(windowManager,
    /record\.options\?\.core\?\.design\?\.releaseSession\?\.\(record\.processSession\)/
  );
  assert.ok(windowManager.indexOf("record.dispose?.()") <
    windowManager.indexOf("releaseSession?.(record.processSession)"));
  assert.ok(windowManager.indexOf("releaseSession?.(record.processSession)") <
    windowManager.indexOf('record.terminateProcess(record.processSession, "window_closed")'));
});

test("Resource Monitor awaits the asynchronous Kernel process.on disposer before closing", () => {
  assert.match(processMonitor,
    /const removeMessageListener = await core\.process\.on\(session, "message", handleWorkerMessage\)/
  );
  assert.match(processMonitor, /removeMessageListener\?\.\(\)/);
  assert.ok(processMonitor.indexOf("await core.process.on(") <
    processMonitor.indexOf("return async () => {\n    if (disposed) return;"));
});


test("WindowManager owns a per-window Activity stack with isolated process lifecycles", () => {
  assert.match(windowManager, /activityStack:\s*\[\{ appId, activityId:/);
  assert.match(windowManager, /async pushActivity\(windowId, appId, options = \{\}\)/);
  assert.match(windowManager, /async popActivity\(windowId\)/);
  assert.match(windowManager, /previous\.root\.hidden = true/);
  assert.match(windowManager, /entry\.options\?\.core\?\.design\?\.releaseSession\?\.\(entry\.processSession\)/);
  assert.match(windowManager, /entry\.terminateProcess\?\.\(entry\.processSession, "activity_finished"\)/);
  assert.match(windowManager, /if \(record\.activityStack\?\.length > 1\) return this\.popActivity\(record\.id\)/);
  assert.match(windowManager, /activities: \(activityStack \|\| \[\]\)\.map\(entry => entry\.appId\)/);
});
