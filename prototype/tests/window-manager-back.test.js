import test from "node:test";
import assert from "node:assert/strict";
import { WindowManager } from "../modules/window-manager.js";

class FakeEventTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, callback) {
    const list = this.listeners.get(type) || [];
    list.push(callback);
    this.listeners.set(type, list);
  }
  removeEventListener(type, callback) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item !== callback));
  }
  dispatchEvent(event) {
    event.target ||= this;
    event.currentTarget = this;
    for (const listener of [...(this.listeners.get(event.type) || [])]) listener.call(this, event);
    return !event.defaultPrevented;
  }
}

class FakeElement extends FakeEventTarget {
  constructor() {
    super();
    this.dataset = {};
    this.style = {};
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.children = [];
    this.hidden = false;
    this.attributes = {};
    this.textContent = "";
    this.clientWidth = 1000;
    this.clientHeight = 700;
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = [...items]; }
  remove() { this.removed = true; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  querySelector(selector) {
    if (selector === "[data-window]") return this;
    if (selector === "[data-window-title]") return this.title;
    if (selector === "[data-window-content]") return this.content;
    if (selector === '[data-window-action="back"]') return this.windowBack;
    if (selector === '[data-window-action="minimize"]' ||
        selector === '[data-window-action="maximize"]' ||
        selector === '[data-window-action="close"]') return new FakeElement();
    return this.children.find(item => selector === '[data-app-ref="' + item.dataset?.appRef + '"]') || null;
  }
  querySelectorAll(selector) {
    return selector === "[data-app-ref]" ? this.children.filter(item => item.dataset?.appRef) : [];
  }
  closest(selector) {
    if (selector === "[data-window-id]") return this.dataset.windowId ? this : null;
    if (selector === "[data-app-ref]") return this.dataset.appRef ? this : null;
    if (selector === "[data-window-action]") return this.dataset.windowAction ? this : null;
    return null;
  }
}

function fixture() {
  const backButton = new FakeElement();
  backButton.dataset.systemBack = "";
  const root = new FakeElement();
  const taskbar = new FakeElement();
  const title = new FakeElement();
  const content = new FakeElement();
  const windowBack = new FakeElement();
  const template = { content: { cloneNode: () => ({ querySelector: () => {
    const element = new FakeElement();
    element.title = title;
    element.content = content;
    element.windowBack = windowBack;
    return element;
  } }) } };
  const windowRef = new FakeEventTarget();
  windowRef.EventTarget = FakeEventTarget;
  windowRef.performance = { now: () => Date.now() };
  windowRef.location = { href: "https://baklava.test/" };
  windowRef.history = {
    state: null, pushCalls: [], backCalls: 0,
    pushState(state, title, url) { this.state = state; this.pushCalls.push({ state, title, url }); },
    back() { this.backCalls += 1; }
  };
  const documentRef = new FakeEventTarget();
  documentRef.defaultView = windowRef;
  documentRef.querySelector = selector => selector === "[data-system-back]" ? backButton : null;
  documentRef.createElement = () => new FakeElement();
  const manager = new WindowManager({ root, taskbar, template, documentRef });
  return { manager, backButton, documentRef, taskbar };
}

test("system Back uses the active Activity UX handler and the Taskbar button shares the same dispatcher", async () => {
  const env = fixture();
  let handled = 0;
  const dispose = () => {};
  dispose.handleBack = async () => { handled += 1; return true; };
  env.manager.registerApp({ id: "com.test.back", name: "Back Test" }, () => dispose);
  const windowId = env.manager.launch("com.test.back", {
    session: { appId: "com.test.back", uid: "alice", processId: "back-process" },
    core: {}
  });
  assert.equal(env.backButton.disabled, false);
  assert.equal(await env.manager.backActive(), true);
  assert.equal(handled, 1);

  env.backButton.dispatchEvent({ type: "click" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handled, 2, "the right-hand Taskbar control dispatches through the active window");

  await env.manager.close(windowId);
  assert.equal(env.backButton.disabled, true, "Back is disabled when there is no active task");
  await env.manager.dispose();
});

test("system Design popup Back runs before app UX and Activity navigation", async () => {
  const env = fixture();
  const order = [];
  const dispose = () => {};
  dispose.handleBack = async () => { order.push("sandbox"); return true; };
  env.manager.registerApp({ id: "com.test.back.popup", name: "Popup Back" }, () => dispose);
  env.manager.launch("com.test.back.popup", {
    session: { appId: "com.test.back.popup", uid: "alice", processId: "popup-back-process" },
    core: { design: { back: () => { order.push("design"); return true; } } }
  });
  assert.equal(await env.manager.backActive(), true);
  assert.deepEqual(order, ["design"], "the shared Design layer dismisses system-owned and app-owned portals first");
  await env.manager.dispose();
});

test("host Escape and Alt-Left shortcuts use the same system Back dispatcher", async () => {
  const env = fixture();
  let handled = 0;
  const dispose = () => {};
  dispose.handleBack = async () => { handled += 1; return true; };
  env.manager.registerApp({ id: "com.test.back.keys", name: "Back Keys" }, () => dispose);
  env.manager.launch("com.test.back.keys", {
    session: { appId: "com.test.back.keys", uid: "alice", processId: "back-keys-process" },
    core: {}
  });
  const event = key => ({
    type: "keydown", key, altKey: key === "ArrowLeft", defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; }
  });
  const escape = event("Escape");
  env.documentRef.dispatchEvent(escape);
  const altLeft = event("ArrowLeft");
  env.documentRef.dispatchEvent(altLeft);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handled, 2);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(altLeft.defaultPrevented, true);
  await env.manager.dispose();
});

test("Activity mount receives launch and pushed intent arguments", async () => {
  const env = fixture();
  const received = [];
  const mountedRoots = [];
  env.manager.registerApp({ id: "com.test.activity-args", name: "Activity Args" }, (_root, context) => {
    received.push(context.args);
    mountedRoots.push(_root);
    return () => {};
  });
  const session = {
    appId: "com.test.activity-args", uid: "local", userUid: "local",
    packageDistribution: "system", packageOwnerUid: "system", processId: "activity-args-process"
  };
  const launchArgs = {
    activityId: "main",
    intent: { action: null, mimeType: null, data: { source: "launch" } }
  };
  const detailsArgs = {
    activityId: "details",
    intent: { action: null, mimeType: null, data: { packageId: "store.details.sample" } }
  };

  const windowId = env.manager.launch("com.test.activity-args", {
    core: {}, session, args: launchArgs
  });
  await env.manager.pushActivity(windowId, "com.test.activity-args", {
    core: {}, session: { ...session, processId: "activity-details-process" }, args: detailsArgs
  });

  assert.deepEqual(received, [launchArgs, detailsArgs]);
  const activityRootStyle = "position:absolute;inset:0;overflow:hidden;overscroll-behavior:contain";
  assert.deepEqual(mountedRoots.map(root => root.style.cssText), [activityRootStyle, activityRootStyle],
    "window and pushed Activity surfaces must clip host overflow instead of becoming scroll containers");

  const dialogContainer = new FakeElement();
  dialogContainer.ownerDocument = env.documentRef;
  dialogContainer.isConnected = true;
  const dialogId = env.manager.launchDialog("com.test.activity-args", dialogContainer, {
    core: {}, session
  });
  assert.equal(mountedRoots[2].style.cssText, activityRootStyle,
    "dialog Activity surfaces must also clip host overflow");
  await env.manager.closeDialog(dialogId);
  await env.manager.close(windowId);
  await env.manager.dispose();
});


test("Taskbar Back stays available for a desktop screen when no application window is open", async () => {
  const env = fixture();
  let canGoBack = false;
  let handled = 0;
  env.manager.setSystemBackHandler({
    canGoBack: () => canGoBack,
    back: async () => { handled += 1; canGoBack = false; env.manager.refreshBackState(); return true; }
  });
  assert.equal(env.backButton.disabled, true);
  canGoBack = true;
  env.manager.refreshBackState();
  assert.equal(env.backButton.disabled, false);
  env.backButton.dispatchEvent({ type: "click" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handled, 1);
  assert.equal(env.backButton.disabled, true);
  await env.manager.dispose();
});


test("browser history Back dispatches to the active task and does not leave the shell when consumed", async () => {
  const env = fixture();
  let handled = 0;
  const dispose = () => {};
  dispose.handleBack = async () => { handled += 1; return true; };
  env.manager.registerApp({ id: "com.test.back.history", name: "History Back" }, () => dispose);
  env.manager.launch("com.test.back.history", {
    session: { appId: "com.test.back.history", uid: "alice", processId: "history-process" },
    core: {}
  });
  assert.equal(env.documentRef.defaultView.history.state.__baklavaSystemBack, "baklava-system-back");
  env.documentRef.defaultView.dispatchEvent({ type: "popstate" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handled, 1);
  assert.equal(env.documentRef.defaultView.history.backCalls, 0,
    "a consumed Back action keeps the browser on the Baklava shell");
  await env.manager.dispose();
});

test("browser history Back leaves the shell when the active root task has nothing to consume", async () => {
  const env = fixture();
  env.manager.registerApp({ id: "com.test.back.history.root", name: "Root" }, () => () => {});
  env.manager.launch("com.test.back.history.root", {
    session: { appId: "com.test.back.history.root", uid: "alice", processId: "root-history-process" },
    core: {}
  });
  env.documentRef.defaultView.dispatchEvent({ type: "popstate" });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(env.documentRef.defaultView.history.backCalls, 1,
    "an unconsumed Back returns browser navigation to the previous entry");
  await env.manager.dispose();
});
