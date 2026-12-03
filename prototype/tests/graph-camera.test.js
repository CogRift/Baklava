import test from "node:test";
import assert from "node:assert/strict";
import {
  graphZoomAt, graphFitBounds, graphBounds
} from "../modules/graph-camera.js";

test("zoom preserves the world point beneath the cursor", () => {
  const state = { x: 120, y: -45, zoom: 1.2 };
  const point = { x: 460, y: 240 };
  const before = {
    x: (point.x - state.x) / state.zoom,
    y: (point.y - state.y) / state.zoom
  };
  const after = graphZoomAt(state, point, 1.4, 0.08, 1.8);
  assert.ok(Math.abs((point.x - after.x) / after.zoom - before.x) < 1e-9);
  assert.ok(Math.abs((point.y - after.y) / after.zoom - before.y) < 1e-9);
});

test("zoom clamps to editor bounds without moving the zoom anchor", () => {
  const state = { x: 10, y: 20, zoom: 1 };
  const point = { x: 200, y: 140 };
  const zoomedIn = graphZoomAt(state, point, 100, 0.08, 1.8);
  const zoomedOut = graphZoomAt(state, point, 0.00001, 0.08, 1.8);
  assert.equal(zoomedIn.zoom, 1.8);
  assert.equal(zoomedOut.zoom, 0.08);
  assert.ok(Math.abs((point.x - zoomedIn.x) / zoomedIn.zoom -
    (point.x - state.x) / state.zoom) < 1e-9);
});

test("fit uses untransformed node bounds and centers all nodes in the viewport", () => {
  const bounds = graphBounds([
    { pos_x: 100, pos_y: 50 },
    { pos_x: 500, pos_y: 300 }
  ], () => ({ width: 200, height: 100 }));
  assert.deepEqual(bounds, { left: 100, top: 50, width: 600, height: 350 });
  const result = graphFitBounds(bounds, { width: 1000, height: 700 }, { padding: 50 });
  assert.ok(result.zoom > 0 && result.zoom <= 1);
  const left = bounds.left * result.zoom + result.x;
  const top = bounds.top * result.zoom + result.y;
  const right = (bounds.left + bounds.width) * result.zoom + result.x;
  const bottom = (bounds.top + bounds.height) * result.zoom + result.y;
  assert.ok(left >= 49);
  assert.ok(top >= 49);
  assert.ok(right <= 951);
  assert.ok(bottom <= 651);
  assert.ok(Math.abs((left + right) / 2 - 500) < 1e-8);
  assert.ok(Math.abs((top + bottom) / 2 - 350) < 1e-8);
});

test("empty graph and invalid viewport do not produce NaN transforms", () => {
  assert.equal(graphBounds([]), null);
  const result = graphFitBounds(null, { width: 0, height: 0 });
  assert.ok(Number.isFinite(result.x));
  assert.ok(Number.isFinite(result.y));
  assert.ok(Number.isFinite(result.zoom));
});
