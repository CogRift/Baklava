import test from "node:test";
import assert from "node:assert/strict";
import { deepFreeze } from "../modules/deep-freeze.js";

test("deepFreeze freezes nested and shared references without breaking cycles", () => {
  const child = { value: 42 };
  const root = { left: child, right: child };
  root.self = root;

  const result = deepFreeze(root);

  assert.strictEqual(result, root);
  assert.strictEqual(result.left, child);
  assert.strictEqual(result.right, child);
  assert.strictEqual(result.self, root);
  assert.equal(Object.isFrozen(root), true);
  assert.equal(Object.isFrozen(child), true);
  assert.throws(() => { child.value = 7; }, TypeError);
});

test("deepFreeze leaves primitives and nullish values unchanged", () => {
  for (const value of [null, undefined, true, 0, "value"]) {
    assert.strictEqual(deepFreeze(value), value);
  }
});
