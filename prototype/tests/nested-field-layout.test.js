import test from "node:test";
import assert from "node:assert/strict";
import { measureNestedGraphBounds, placeNestedField } from "../modules/nested-field-layout.js";

test("nested field bounds include real node dimensions and normalize negative coordinates", () => {
  const bounds = measureNestedGraphBounds([
    { x: -40, y: 30 }, { x: 300, y: 260 }
  ], (node, index) => ({ width: node.x < 0 ? 240 : 420, height: 160 }));
  assert.deepEqual(bounds, {
    left: -40, top: 30, width: 808, height: 438
  });
});

test("empty nested graph gets a small editable surface", () => {
  assert.deepEqual(measureNestedGraphBounds([]), {
    left: 0, top: 0, width: 360, height: 220
  });
});

test("nested field stays inside the graph viewport and is anchored in camera coordinates", () => {
  const placement = placeNestedField({
    anchorRect: { left: 700, top: 300 },
    triggerRect: { left: 720, top: 360, bottom: 380, top: 350 },
    boundaryRect: { left: 100, top: 100, right: 900, bottom: 700, width: 800, height: 600 },
    contentBounds: { width: 1200, height: 900 },
    zoom: 0.5
  });
  assert.equal(placement.width, 704);
  assert.equal(placement.height, 528);
  assert.equal(placement.screenLeft, 188);
  assert.equal(placement.screenTop, 108);
  assert.equal(placement.left, (188 - 700) / 0.5);
  assert.equal(placement.top, (108 - 300) / 0.5);
  assert.equal(placement.inverseZoom, 2);
});

test("nested field placement clamps to a narrow viewport without NaN", () => {
  const placement = placeNestedField({
    anchorRect: { left: 0, top: 0 },
    triggerRect: { left: 0, top: 0, bottom: 10 },
    boundaryRect: { left: 0, top: 0, right: 280, bottom: 220, width: 280, height: 220 },
    contentBounds: { width: 900, height: 900 },
    zoom: 0.08
  });
  for (const value of Object.values(placement)) assert.ok(Number.isFinite(value));
  assert.ok(placement.screenLeft >= 8);
  assert.ok(placement.screenLeft + placement.width <= 272);
  assert.ok(placement.screenTop >= 8);
  assert.ok(placement.screenTop + placement.height <= 212);
});
