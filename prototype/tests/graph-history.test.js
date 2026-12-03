import test from "node:test";
import assert from "node:assert/strict";
import { GraphHistory } from "../modules/graph-history.js";

const graph = (x, label = "A") => ({
  id: "visual",
  schemaVersion: 6,
  nodes: [{ id: "n1", x, y: 0, label }],
  edges: []
});

test("history supports undo and redo, truncating a changed redo branch", () => {
  const history = new GraphHistory(graph(0));
  history.record(graph(10));
  history.record(graph(20));
  assert.deepEqual(history.undo(), graph(10));
  assert.deepEqual(history.undo(), graph(0));
  assert.deepEqual(history.redo(), graph(10));
  history.record(graph(15));
  assert.equal(history.canRedo, false);
  assert.deepEqual(history.undo(), graph(10));
});

test("continuous node movement coalesces into one undo entry", async () => {
  const history = new GraphHistory(graph(0));
  history.record(graph(4), { coalesce: true, delay: 10 });
  history.record(graph(8), { coalesce: true, delay: 10 });
  history.record(graph(12), { coalesce: true, delay: 10 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(history.size, 2);
  assert.deepEqual(history.undo(), graph(0));
});

test("undo captures a pending current drag before restoring its previous snapshot", () => {
  const history = new GraphHistory(graph(0));
  history.record(graph(8), { coalesce: true, delay: 1000 });
  assert.deepEqual(history.undo(graph(8)), graph(0));
  assert.deepEqual(history.redo(), graph(8));
});

test("history is bounded and duplicate snapshots are ignored", () => {
  const history = new GraphHistory(graph(0), { limit: 3 });
  history.record(graph(0));
  history.record(graph(1));
  history.record(graph(2));
  history.record(graph(3));
  assert.equal(history.size, 3);
  assert.deepEqual(history.undo(), graph(2));
  assert.deepEqual(history.undo(), graph(1));
  assert.equal(history.canUndo, false);
});

test("history disposal cancels pending movement snapshots", async () => {
  const history = new GraphHistory(graph(0));
  history.record(graph(2), { coalesce: true, delay: 20 });
  history.dispose();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(history.size, 0);
  assert.equal(history.canUndo, false);
});
