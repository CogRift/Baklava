import test from "node:test";
import assert from "node:assert/strict";
import { computeWindowGeometry } from "../modules/window-manager.js";

test("window geometry fits narrow portrait viewports", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 390, viewportHeight: 844,
    requestedWidth: 900, requestedHeight: 560
  });
  assert.deepEqual(frame, { left: 12, top: 36, width: 366, height: 560 });
});

test("window geometry fits narrow landscape viewports", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 844, viewportHeight: 390,
    requestedWidth: 900, requestedHeight: 560
  });
  assert.deepEqual(frame, { left: 12, top: 12, width: 820, height: 366 });
});

test("desktop windows retain cascade positions and requested size", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 1920, viewportHeight: 1080,
    requestedWidth: 900, requestedHeight: 560,
    cascadeIndex: 2
  });
  assert.deepEqual(frame, { left: 316, top: 84, width: 900, height: 560 });
});
