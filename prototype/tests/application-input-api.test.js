import test from "node:test";
import assert from "node:assert/strict";
import { createInputApi } from "../modules/input-api.js";
import { APP_PERMISSION_CATALOG } from "../modules/permissions-catalog.js";
import { readFile } from "node:fs/promises";

const sandbox = await readFile(new URL("../modules/application-sandbox.js", import.meta.url), "utf8");
const kernel = await readFile(new URL("../modules/kernel-mock.js", import.meta.url), "utf8");
const inputApi = await readFile(new URL("../modules/input-api.js", import.meta.url), "utf8");

class FakeWindow {
  PointerEvent = class {};
  now = 0;
  listeners = new Map();
  performance = { now: () => this.now };
  addEventListener(type, handler) {
    const entries = this.listeners.get(type) || new Set();
    entries.add(handler); this.listeners.set(type, entries);
  }
  removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler); }
  dispatch(type, data = {}) {
    this.now += 16;
    for (const handler of [...(this.listeners.get(type) || [])]) handler({
      pointerId: 1, pointerType: "touch", clientX: 0, clientY: 0, pressure: 0.5,
      deltaX: 0, deltaY: 0, deltaZ: 0, deltaMode: 0, ...data
    });
  }
}

test("application input API emits mouse/touch pointer, swipe, wheel and multi-pointer transform events", async () => {
  const win = new FakeWindow();
  const api = createInputApi(win, async () => true);
  const events = [];
  api.subscribe(event => events.push(event));
  await api.ready;
  win.dispatch("pointerdown", { pointerId: 11, clientX: 10, clientY: 10 });
  win.dispatch("pointermove", { pointerId: 11, clientX: 80, clientY: 12 });
  win.dispatch("pointerup", { pointerId: 11, clientX: 80, clientY: 12 });
  assert.ok(events.some(event => event.type === "swipe" && event.direction === "right"));

  win.dispatch("pointerdown", { pointerId: 21, clientX: 100, clientY: 100 });
  win.dispatch("pointerdown", { pointerId: 22, clientX: 200, clientY: 100 });
  assert.equal(api.getState().pointerCount, 2);
  win.dispatch("pointermove", { pointerId: 22, clientX: 240, clientY: 100 });
  const transform = events.find(event => event.type === "gesturechange");
  assert.ok(transform);
  assert.equal(transform.gesture.scale, 1.4);
  assert.equal(transform.pointerCount, 2);
  assert.ok(events.some(event => event.type === "pinch" && event.scale === 1.4));
  assert.deepEqual(Object.keys(transform.pointers).sort(), ["21", "22"]);
  win.dispatch("pointerup", { pointerId: 21, clientX: 100, clientY: 100 });
  assert.ok(events.some(event => event.type === "gestureend"));

  win.dispatch("wheel", { deltaX: 3, deltaY: -120, ctrlKey: true });
  const wheel = events.find(event => event.type === "wheel");
  assert.equal(wheel.deltaY, -120);
  assert.equal(wheel.ctrlKey, true);
  api.dispose();
  assert.equal(win.listeners.get("pointerdown").size, 0);
});

test("input API receives events inside its own app window when baseline capability is granted", async () => {
  const win = new FakeWindow();
  const api = createInputApi(win, async () => true);
  await api.ready;
  assert.equal(win.listeners.get("pointerdown").size, 1);
  api.dispose();
});

test("input.events is a non-dangerous app-window capability, not global input control", () => {
  const permission = APP_PERMISSION_CATALOG.find(item => item.id === "input.events");
  assert.ok(permission);
  assert.equal(permission.managed, true);
  assert.equal(permission.scoped, false);
  assert.equal(permission.dangerous, false);
  assert.notEqual(permission.requiresExplicitConsent, true);
  assert.match(kernel, /autoGrantedCapabilities\.push\("input\.events"\)/);
  assert.match(sandbox, /createInputApi\(window,/);
  assert.match(inputApi, /Per-application-window input stream/);
});
