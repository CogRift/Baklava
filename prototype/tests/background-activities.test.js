import test from "node:test";
import assert from "node:assert/strict";
import { createBackgroundActivityManager } from "../modules/background-activities.js";

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.style = { cssText: "" };
    this.attributes = {};
    this.isConnected = false;
    this.removed = false;
  }
  append(child) { this.children.push(child); child.parent = this; child.isConnected = true; }
  setAttribute(name, value) { this.attributes[name] = value; }
  remove() {
    this.removed = true;
    this.isConnected = false;
    if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this);
  }
}
function fakeDocument() {
  const body = new FakeNode("body");
  return { body, createElement: tag => new FakeNode(tag) };
}

test("background Activity mounts only explicitly opted-in ordinary BAP activities in a hidden host", async () => {
  const documentRef = fakeDocument();
  const calls = [];
  const manager = createBackgroundActivityManager({
    documentRef,
    hostParent: documentRef.body,
    registerApp: async record => {
      calls.push(["register", record.id]);
      return { uid: "local" };
    },
    activityManager: {
      async mountScreen(appId, activityId, root, options) {
        calls.push(["mount", appId, activityId, root, options]);
        return { processId: 77, dispose: async () => calls.push(["dispose", appId, activityId]) };
      }
    }
  });
  const record = {
    id: "com.example.nodes",
    systemPackage: false,
    activities: [
      { id: "main", screen: true, background: true, exported: false },
      { id: "settings", screen: false, background: false, exported: true }
    ]
  };
  const started = await manager.start(record);
  assert.equal(started.length, 1);
  assert.equal(started[0].activityId, "main");
  assert.equal(started[0].root.parent.id, "baklava-background-activities");
  assert.equal(started[0].root.parent.hidden, undefined);
  assert.equal(started[0].root.parent.inert, true);
  assert.equal(started[0].root.parent.style.cssText.includes("display:none"), false);
  assert.equal(started[0].root.parent.style.cssText.includes("left:-100000px"), true);
  assert.equal(started[0].root.parent.style.cssText.includes("pointer-events:none"), true);
  assert.equal(calls.filter(item => item[0] === "mount").length, 1);
  assert.equal((await manager.start(record)).length, 1, "start is idempotent");
  assert.equal(calls.filter(item => item[0] === "mount").length, 1);
  assert.equal(await manager.stop(record.id), 1);
  assert.equal(manager.list().length, 0);
  assert.equal(documentRef.body.children.length, 0);
  assert.deepEqual(calls.filter(item => item[0] === "dispose").map(item => item.slice(1)),
    [["com.example.nodes", "main"]]);
});

test("background manager refuses system packages and does not launch ordinary foreground apps", async () => {
  const documentRef = fakeDocument();
  let registered = 0;
  const manager = createBackgroundActivityManager({
    documentRef, hostParent: documentRef.body,
    registerApp: async () => { registered++; return { uid: "local" }; },
    activityManager: { mountScreen: async () => ({ dispose() {} }) }
  });
  await manager.start({ id: "com.system.fake", systemPackage: true, activities: [{ id: "main", background: true }] });
  await manager.start({ id: "com.example.foreground", activities: [{ id: "main", background: false }] });
  assert.equal(registered, 0);
  assert.equal(manager.list().length, 0);
});

test("background activity startup failures remove their hidden mount root", async () => {
  const documentRef = fakeDocument();
  const manager = createBackgroundActivityManager({
    documentRef, hostParent: documentRef.body,
    registerApp: async () => ({ uid: "local" }),
    activityManager: { mountScreen: async () => { throw Object.assign(new Error("not granted"), { code: "EACCES" }); } }
  });
  await assert.rejects(manager.start({
    id: "com.example.denied", activities: [{ id: "main", screen: true, background: true }]
  }), error => error.code === "EACCES");
  assert.equal(documentRef.body.children.length, 1);
  assert.equal(documentRef.body.children[0].children.length, 0);
  await manager.stop("com.example.denied");
  assert.equal(documentRef.body.children.length, 0);
});
