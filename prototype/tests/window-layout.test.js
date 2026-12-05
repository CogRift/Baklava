import test from "node:test";
import assert from "node:assert/strict";
import { computeWindowGeometry } from "../modules/window-manager.js";

test("window geometry fits narrow portrait viewports", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 390, viewportHeight: 844,
    requestedWidth: 900, requestedHeight: 560
  });
  assert.deepEqual(frame, { left: 12, top: 142, width: 366, height: 560 });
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
  assert.deepEqual(frame, { left: 566, top: 308, width: 900, height: 560 });
});


test("default application window scales to an ultrawide workspace", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 2560, viewportHeight: 1080
  });
  assert.deepEqual(frame, { left: 440, top: 97, width: 1680, height: 886 });
});

test("default application window scales to a laptop workspace", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 1366, viewportHeight: 768
  });
  assert.deepEqual(frame, { left: 151, top: 69, width: 1065, height: 630 });
});

test("default application window stays usable in portrait", () => {
  const frame = computeWindowGeometry({
    viewportWidth: 390, viewportHeight: 844
  });
  assert.deepEqual(frame, { left: 15, top: 76, width: 360, height: 692 });
});
