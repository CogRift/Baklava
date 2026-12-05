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
