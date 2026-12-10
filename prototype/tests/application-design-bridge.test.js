import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import {
  APPLICATION_API_SURFACE_BINDER,
  createApplicationApi
} from "../modules/application-api.js";
import {
  createApplicationApiShape,
  createApplicationEditorField,
  createApplicationRpcBroker,
  sandboxDocument
} from "../modules/application-sandbox.js";
import {
  APPLICATION_RPC_SCHEMAS,
  APPLICATION_RPC_SESSION_METHODS,
  validateApplicationRpcArguments
} from "../modules/application-rpc-schema.js";

function rpc(port, request) {
  return new Promise(resolve => {
    const listener = event => {
      if (event.data?.type !== "RPC_RESPONSE" || event.data.id !== request.id) return;
      port.removeEventListener("message", listener);
      resolve(event.data);
    };
    port.addEventListener("message", listener);
    port.start();
    port.postMessage(request);
  });
}

function semantic(component, props = {}, children = []) {
  return { kind: "component", component, props, children };
}

function makeDesignRecorder() {
  const calls = [];
  let sequence = 0;
  const create = async (method, tree, target, session, options) => {
    const id = "design-popup-" + (++sequence).toString(36);
    const item = { id, method, tree, target, session, options, closed: false, updates: [] };
    calls.push(item);
    return Object.freeze({
      id,
      async update(nextTree) {
        if (item.closed) throw Object.assign(new Error("Closed"), { code: "ESTALE" });
        item.updates.push(nextTree);
        item.tree = nextTree;
      },
      close() {
        if (item.closed) return false;
        item.closed = true;
        return true;
      }
    });
  };
  return {
    calls,
    openPopup: (tree, target, session, options) => create("popup", tree, target, session, options),
    openDialog: (tree, target, session, options) => {
      if (tree?.kind !== "component" || tree.component !== "Dialog") {
        throw new TypeError("Dialog required");
      }
      return create("dialog", tree, target, session, options);
    }
  };
}

test("sandboxed apps build a serializable system EditorField semantic node", () => {
  const children = [semantic("Card", { title: "Graph node" })];
  const fieldTree = createApplicationEditorField({
    label: "Reusable graph", minZoom: 0.1, maxZoom: 4, gridSize: 18
  }, children);
  assert.deepEqual(fieldTree, {
    kind: "component", component: "EditorField",
    props: { label: "Reusable graph", minZoom: 0.1, maxZoom: 4, gridSize: 18 },
    children
  });
  assert.notEqual(fieldTree.children, children,
    "the semantic child list is owned by the returned tree");
  assert.throws(() => createApplicationEditorField({}, "not-an-array"),
    /children must be an array/);
});

test("sandboxed applications no longer receive the deprecated core.design popup alias", () => {
  const source = sandboxDocument();
  assert.doesNotMatch(source, /api\.design\s*=\s*api\.ux/);
  assert.match(source, /api\.ux=facade\.api/);
});

test("sandbox UX facade exposes EditorField helpers without sending host objects through RPC", async () => {
  const source = await (await import("node:fs/promises")).readFile(
    new URL("../modules/application-sandbox.js", import.meta.url), "utf8");
  assert.match(source, /editorField:\s*createApplicationEditorField/);
  assert.match(source, /openEditorField:\s*\(props = \{\}, children = \[\], options = \{\}\) =>/);
  assert.match(source, /return open\("openPopup", createApplicationEditorField\(props, children\)/);
  assert.doesNotMatch(source, /createApplicationDesignFacade[\s\S]{0,400}postMessage\([^)]*camera/);
});

test("ui.design is omitted unless a signed manifest requests the capability", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const core = { ...env.core, design: makeDesignRecorder() };
  const denied = createApplicationApi(core, { appId: "com.test.no-design" });
  const allowed = createApplicationApi(core, {
    appId: "com.test.design",
    requestedCapabilities: ["ui.design"]
  });
  assert.equal(denied[APPLICATION_API_SURFACE_BINDER], undefined);
  assert.equal(allowed.design, undefined, "the unbound API never exposes host design methods directly");
  assert.equal(typeof allowed[APPLICATION_API_SURFACE_BINDER], "function");
});

test("UX API is session-bound and supports nested popup/dialog ownership", async t => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const recorder = makeDesignRecorder();
  const core = { ...env.core, design: recorder };
  const session = Object.freeze({ appId: "com.test.design-bridge", uid: "alice", processId: "p-1" });
  const otherSession = Object.freeze({ appId: "com.test.other", uid: "alice", processId: "p-2" });
  const root = { kind: "host-window-root" };
  const baseApi = createApplicationApi(core, {
    appId: session.appId,
    requestedCapabilities: ["ui.design"]
  });
  const uxSurface = baseApi[APPLICATION_API_SURFACE_BINDER]({ root, session });
  const api = Object.freeze({ ...baseApi, ux: Object.freeze({ ...baseApi.ux, ...uxSurface }) });
  const shape = createApplicationApiShape(api);

  assert.deepEqual(shape.ux.filter(method => ["openPopup", "openDialog", "updatePopup", "closePopup"].includes(method)),
    ["openPopup", "openDialog", "updatePopup", "closePopup"]);
  for (const method of ["openPopup", "openDialog", "updatePopup", "closePopup"]) {
    assert.ok(APPLICATION_RPC_SCHEMAS["ux." + method]);
    assert.ok(APPLICATION_RPC_SESSION_METHODS.has("ux." + method));
  }
  assert.throws(() => validateApplicationRpcArguments("ux", "openPopup", []),
    error => error.code === "EINVAL");
  assert.throws(() => validateApplicationRpcArguments("ux", "openPopup", [
    semantic("Popup"), { parentId: "arbitrary-host-selector" }
  ]), error => error.code === "EINVAL");

  await assert.rejects(uxSurface.openPopup(otherSession, semantic("Popup")),
    error => error.code === "EACCES");
  assert.equal(recorder.calls.length, 0, "foreign sessions cannot allocate Design surfaces");

  const { port1, port2 } = new MessageChannel();
  const close = createApplicationRpcBroker({ api, session, apiShape: shape, port: port1 });
  t.after(() => { close(); port2.close(); });

  const dialogTree = semantic("Dialog", { title: "Confirm", dismissOnEscape: true }, [
    semantic("Button", { label: "OK", action: "confirm" })
  ]);
  const opened = await rpc(port2, {
    type: "RPC_REQUEST", id: 1, module: "ux", method: "openDialog",
    args: [dialogTree, { dismissOnOutside: false }]
  });
  assert.equal(opened.ok, true);
  assert.equal(opened.value.id, "design-popup-1");
  assert.equal(recorder.calls[0].method, "dialog");
  assert.equal(recorder.calls[0].target, root);
  assert.equal(recorder.calls[0].session, session);

  const child = await rpc(port2, {
    type: "RPC_REQUEST", id: 2, module: "ux", method: "openPopup",
    args: [semantic("Popup"), { parentId: opened.value.id, placement: "bottom" }]
  });
  assert.equal(child.ok, true);
  assert.equal(child.value.id, "design-popup-2");
  assert.equal(recorder.calls[1].target.id, opened.value.id,
    "nested popup receives its parent handle, never an app-provided DOM target");
  assert.equal(recorder.calls[1].options.placement, "bottom");

  const updated = await rpc(port2, {
    type: "RPC_REQUEST", id: 3, module: "ux", method: "updatePopup",
    args: [child.value.id, semantic("Popup", { placement: "top" })]
  });
  assert.equal(updated.ok, true);
  assert.equal(recorder.calls[1].updates.length, 1);

  const closed = await rpc(port2, {
    type: "RPC_REQUEST", id: 4, module: "ux", method: "closePopup",
    args: [child.value.id]
  });
  assert.equal(closed.ok, true);
  assert.equal(closed.value, true);
  assert.equal(recorder.calls[1].closed, true);
});


test("sandbox UX facade contains the anchored Menu API with a strict semantic contract", () => {
  const source = sandboxDocument();
  assert.match(source, /openMenu:\s*\(tree, options = \{\}\)\s*=>?\s*\{/);
  assert.match(source, /tree\.component !== "Menu"/);
  assert.match(source, /openMenu requires an exact semantic button anchorId/);
  assert.match(source, /dismissOnOutside:\s*true/);
  assert.match(source, /async handleBack\(\)/);
  assert.match(source, /event.key === "Escape" \|\| event.key === "BrowserBack"/);
  assert.match(source, /api.activities\?\.back\?\./);
  assert.match(source, /event\?\.type === "baklava:design-dismiss"/);
  assert.match(source, /forgetHandle\(event.popupId\)/);
});
