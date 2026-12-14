import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";
import { runInNewContext } from "node:vm";
import {
  createApplicationApiShape,
  createApplicationRpcBroker,
  prepareSandboxModules,
  sandboxDocument,
  isResizeObserverLoopDiagnostic
} from "../modules/application-sandbox.js";
import {
  APPLICATION_RPC_SCHEMAS, APPLICATION_RPC_SESSION_METHODS, validateApplicationRpcArguments
} from "../modules/application-rpc-schema.js?v=0.10.3";
import {
  APPLICATION_CAPABILITY_LOCKDOWN_SCRIPT,
  applyApplicationWorkerCapabilityLockdown
} from "../modules/application-capability-lockdown.js";
import { createApplicationApi } from "../modules/application-api.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";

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

test("sandbox ignores only browser-generated ResizeObserver loop diagnostics", () => {
  assert.equal(isResizeObserverLoopDiagnostic({
    message: "ResizeObserver loop completed with undelivered notifications.", error: null
  }), true);
  assert.equal(isResizeObserverLoopDiagnostic({ message: "ResizeObserver loop limit exceeded", error: null }), true);
  assert.equal(isResizeObserverLoopDiagnostic({
    message: "ResizeObserver loop completed with undelivered notifications.", error: new Error("app error")
  }), false, "an actual application Error must remain fatal");
  assert.equal(isResizeObserverLoopDiagnostic({ message: "TypeError: Cannot read properties of null", error: null }), false);
  assert.match(sandboxDocument(), /if\(isResizeObserverLoopDiagnostic\(event\)\)return/);
  assert.match(sandboxDocument(), /html,body\{width:100%;height:100%;margin:0;overflow:hidden;/,
    "the iframe document must not become a second scroll surface");
  assert.match(sandboxDocument(), /#baklava-app-root\{height:100%;min-height:0;width:100%;box-sizing:border-box;overflow:auto;overscroll-behavior:contain\}/,
    "the app root must own contained scrolling while retaining a definite height for full-surface UX layouts");
});

test("application iframe disables browser-native I/O regardless of app security level", async () => {
  const navigator = {
    mediaDevices: {}, geolocation: {}, bluetooth: {}, usb: {}, serial: {}, hid: {}, clipboard: {}
  };
  const realm = {
    navigator,
    AudioContext: function AudioContext() {},
    webkitAudioContext: function WebkitAudioContext() {},
    OfflineAudioContext: function OfflineAudioContext() {},
    Audio: function Audio() {},
    speechSynthesis: {}, SpeechSynthesisUtterance: function SpeechSynthesisUtterance() {},
    fetch() {}, XMLHttpRequest: function XMLHttpRequest() {}, WebSocket: function WebSocket() {},
    Worker: function Worker() {}, indexedDB: {}, caches: {},
    showOpenFilePicker() {}, showSaveFilePicker() {}, showDirectoryPicker() {},
    alert() {}, confirm() {}, prompt() {}, open() {},
    eval() {}, Function() {}
  };
  realm.globalThis = realm;
  runInNewContext(APPLICATION_CAPABILITY_LOCKDOWN_SCRIPT, realm);
  for (const name of [
    "OfflineAudioContext", "AudioWorkletNode", "HTMLAudioElement", "speechSynthesis",
    "SpeechSynthesisUtterance", "fetch", "XMLHttpRequest", "WebSocket", "Worker",
    "indexedDB", "caches", "showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker",
    "alert", "confirm", "prompt", "open", "eval", "Function"
  ]) assert.equal(realm[name], undefined, name + " must not bypass a Kernel capability");
  for (const name of ["mediaDevices", "geolocation", "bluetooth", "usb", "serial", "hid", "clipboard"]) {
    assert.equal(navigator[name], undefined, "navigator." + name + " must be brokered by the Kernel");
  }
  assert.equal(typeof realm.AudioContext, "function", "the iframe replaces this global with a mediated AudioContext facade before importing app code");
  assert.equal(typeof realm.Audio, "function", "the iframe replaces this global with a mediated WAV Audio facade before importing app code");

  const html = sandboxDocument();
  assert.match(html, /media-src 'none'/);
  const sandboxSource = await (await import("node:fs/promises")).readFile(
    new URL("../modules/application-sandbox.js", import.meta.url), "utf8");
  assert.match(sandboxSource, /frame\.setAttribute\("sandbox", "allow-scripts"\)/,
    "ordinary BAPs mounted through this path keep the opaque-origin browser sandbox even when the Kernel session mode is off");
  assert.doesNotMatch(sandboxSource, /frame\.removeAttribute\("sandbox"\)/,
    "no ordinary BAP security profile may remove the iframe sandbox");
  assert.match(sandboxSource, /isPrivApp: session\.isPrivApp === true/,
    "the host passes the verified privilege bit to the app mount context as informational metadata");
  assert.match(sandboxSource, /isPrivApp:payload\.session\?\.isPrivApp===true/,
    "the iframe freezes the privilege bit into its mount session");
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /Native capability is disabled/);
  assert.doesNotMatch(html, /media-src data: blob:/);
  assert.match(html, /installMediatedAudioApi/);
  assert.match(html, /AudioContextFacade/);
  assert.match(html, /type:"AUDIO_FRAME"/);
});

test("application Workers never receive the iframe's mediated audio globals or native output constructors", () => {
  const realm = {
    AudioContext: function NativeAudioContext() {},
    webkitAudioContext: function NativeWebkitAudioContext() {},
    Audio: function NativeAudio() {},
    HTMLAudioElement: function NativeHTMLAudioElement() {},
    fetch() {}, Worker() {}, eval() {}, Function() {}
  };
  realm.globalThis = realm;
  applyApplicationWorkerCapabilityLockdown(realm);
  for (const name of ["AudioContext", "webkitAudioContext", "Audio", "HTMLAudioElement"]) {
    assert.equal(realm[name], undefined, name + " must remain unavailable in Workers");
  }
});

test("application process launch accepts only package-relative entryPath and brands the Kernel call", async () => {
  const calls = [];
  const env = createPrototypeEnvironment({ documentRef: null });
  const session = Object.freeze({ appId: "com.test.worker-app", uid: "alice", processRole: "app-container" });
  const core = {
    ...env.core,
    process: {
      spawn: async (...args) => { calls.push(["spawn", ...args]); return { started: true }; },
      startIndependent: async (...args) => { calls.push(["independent", ...args]); return { started: true }; }
    }
  };
  const resolved = [];
  const api = createApplicationApi(core, {
    appId: session.appId,
    resolveProcessEntry: async (caller, entryPath) => {
      assert.equal(caller, session);
      resolved.push(entryPath);
      return "blob:https://baklava.test/package-worker-entry";
    }
  });
  assert.deepEqual(await api.process.spawn(session, {
    name: "worker", entryPath: "code/workers/index.js", args: { task: "scan" }
  }), { started: true });
  assert.deepEqual(await api.process.startIndependent(session, {
    name: "detached", entryPath: "code/workers/detached.js"
  }), { started: true });
  assert.deepEqual(resolved, ["code/workers/index.js", "code/workers/detached.js"]);
  assert.equal(calls.length, 2);
  for (const [kind, caller, descriptor] of calls) {
    assert.equal(caller, session);
    assert.match(descriptor.entryUrl, /^blob:/);
    assert.equal(descriptor.entryPath, undefined);
    assert.equal(Object.keys(descriptor).includes("entryUrl"), true);
    assert.equal(Object.getOwnPropertySymbols(descriptor).length, 1,
      "the unforgeable Kernel authority is carried outside the RPC-serializable fields");
  }
  await assert.rejects(
    api.process.spawn(session, { name: "escape", entryUrl: "https://baklava.test/kernel.js" }),
    error => error.code === "EINVAL"
  );
  await assert.rejects(
    api.process.spawn(session, { name: "escape", entryPath: "../kernel.js" }),
    error => error.code === "EINVAL"
  );
});

test("Kernel refuses arbitrary Worker URLs from application and application-worker principals", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  const app = env.kernel.createSession({
    appId: "com.test.untrusted-worker", uid: "alice", sandboxMode: "standard",
    processRole: "app-container"
  });
  const child = env.kernel.createSession({
    appId: "com.test.untrusted-worker", uid: "alice", sandboxMode: "standard",
    processRole: "application-worker", parentSession: app
  });
  for (const session of [app, child]) {
    await assert.rejects(
      env.core.process.spawn(session, {
        name: "escape", entryUrl: "https://127.0.0.1/prototype/modules/kernel-mock.js"
      }),
      error => error.code === "EACCES"
    );
    await assert.rejects(
      env.core.process.startIndependent(session, {
        name: "escape", entryUrl: "https://127.0.0.1/prototype/modules/kernel-mock.js"
      }),
      error => error.code === "EACCES"
    );
  }
});

test("every method in the real Application API has an RPC schema and session policy", () => {
  const router = {
    list: () => [],
    status: () => ({ generation: 1, visualGraphGeneration: 1 }),
    registerToolboxNodes: () => ({ status: "registered" }),
    unregisterToolboxNode: () => true
  };
  const api = createApplicationApi({
    version: "0.9.0",
    router,
    layout: {},
    animation: {},
    vdom: {},
    cache: {},
    policy: {},
    network: { status: () => ({ enabled: true }) },
    scopedStore: {},
    fs: {},
    kernel: { objects: {} }
  }, { appId: "com.test.rpc-contract" });
  const shape = createApplicationApiShape(api);

  for (const [moduleName, methods] of Object.entries(shape)) {
    for (const methodName of methods) {
      const key = moduleName + "." + methodName;
      assert.ok(APPLICATION_RPC_SCHEMAS[key], "missing RPC schema for " + key);
    }
  }

  assert.ok(shape.router.includes("registerNode"));
  assert.ok(APPLICATION_RPC_SESSION_METHODS.has("router.registerNode"),
    "router node registration must always receive the supervisor-bound session");
  assert.ok(APPLICATION_RPC_SCHEMAS["kernel.router.registerNode"]);
  assert.ok(APPLICATION_RPC_SESSION_METHODS.has("kernel.router.registerNode"));
});

test("apps.list is session-bound, starts its lazy provider and rejects caller-injected mock fixtures", async () => {
  const calls = [];
  const serviceStarts = [];
  const callOrder = [];
  const session = Object.freeze({ appId: "com.test.inventory", uid: "alice" });
  const core = {
    version: "0.9.0",
    router: {
      list: () => [],
      status: () => ({ generation: 1, visualGraphGeneration: 1 })
    },
    kernel: {
      router: {
        async process(...args) {
          callOrder.push("route");
          calls.push(args);
          return { items: [], total: 0, offset: args[2].offset, nextOffset: args[2].offset, limit: args[2].limit };
        },
        list: () => [],
        status: () => ({ generation: 1, visualGraphGeneration: 1 })
      },
      objects: {}
    },
    cache: {
      digest: async () => "digest",
      get: async () => new Uint8Array(),
      put: async () => ({ sha256: "digest", bytes: 0 }),
      status: () => ({ usedBytes: 0, itemCount: 0 })
    },
    layout: {}, animation: {}, vdom: {}, policy: {
      check: (_session, capability) => capability === "system.app-inventory.read"
    },
    network: {}, scopedStore: {}, fs: {}
  };
  const api = createApplicationApi(core, {
    appId: session.appId,
    requestedCapabilities: ["system.app-inventory.read"],
    ensureSystemService: async appId => {
      callOrder.push("service");
      serviceStarts.push(appId);
      return { appId: "com.system.app-manager", processId: "service-process" };
    }
  });
  const shape = createApplicationApiShape(api);
  assert.deepEqual(shape.apps, ["list"]);
  assert.ok(APPLICATION_RPC_SCHEMAS["apps.list"]);
  assert.equal(APPLICATION_RPC_SESSION_METHODS.has("apps.list"), true);

  const { port1, port2 } = new MessageChannel();
  const close = createApplicationRpcBroker({ api, session, apiShape: shape, port: port1 });
  try {
    const response = await rpc(port2, {
      type: "RPC_REQUEST", id: 7001, module: "apps", method: "list",
      args: [{ offset: 0, limit: 24 }]
    });
    assert.equal(response.ok, true);
    assert.deepEqual(serviceStarts, ["com.system.app-manager"],
      "the lazy App Manager system service must start before inventory dispatch");
    assert.deepEqual(callOrder, ["service", "route"]);
    assert.deepEqual(calls, [[session, "system.app-inventory", {
      action: "list", offset: 0, limit: 24
    }]]);

    const callerSuppliedFixture = await rpc(port2, {
      type: "RPC_REQUEST", id: 7002, module: "apps", method: "list",
      args: [{ syntheticApps: [{ id: "mock.injected", name: "Caller supplied" }] }]
    });
    assert.equal(callerSuppliedFixture.ok, false);
    assert.equal(callerSuppliedFixture.error.code, "EINVAL");

    const unknownOption = await rpc(port2, {
      type: "RPC_REQUEST", id: 7003, module: "apps", method: "list",
      args: [{ privileged: true }]
    });
    assert.equal(unknownOption.ok, false);
    assert.equal(unknownOption.error.code, "EINVAL");
    assert.equal(calls.length, 1, "invalid options must be rejected before reaching Kernel Router");
  } finally {
    close();
    port2.close();
  }
});

test("sandbox API shape exposes only approved modules and nested Kernel facades", () => {
  const shape = createApplicationApiShape({
    version: "0.5.0",
    router: { list() {}, process() {}, hiddenValue: 1 },
    kernel: { router: { list() {}, process() {} }, objects: { get() {}, set() {} } },
    installer: { install() {} },
    rootConsole: { execute() {} }
  });
  assert.deepEqual(shape.router, ["list", "process"]);
  assert.deepEqual(shape["kernel.router"], ["list", "process"]);
  assert.deepEqual(shape["kernel.objects"], ["get", "set"]);
  assert.equal(shape.installer, undefined);
  assert.equal(shape.rootConsole, undefined,
    "host-realm Root Console execution is never part of the application API shape");
  assert.equal(APPLICATION_RPC_SCHEMAS["rootConsole.execute"], undefined,
    "no RPC schema may dispatch application-supplied source into the host realm");
});

test("sandbox RPC binds the real session instead of trusting an app-supplied identity", async () => {
  const { port1, port2 } = new MessageChannel();
  const session = Object.freeze({ appId: "com.test.app", uid: "u1" });
  let received;
  const core = {
    policy: { request: async (...args) => { received = args; return { status: "pending" }; } }
  };
  const close = createApplicationRpcBroker({
    api: core, session, apiShape: { policy: ["request"] }, port: port1
  });
  const result = await rpc(port2, {
    type: "RPC_REQUEST", id: 1, module: "policy", method: "request",
    args: ["audio.out.speaker", { path: "audio.out.speaker" }]
  });
  assert.equal(result.ok, true);
  assert.equal(received[0], session);
  assert.equal(received[1], "audio.out.speaker");
  close(); port2.close();
});

test("sandbox RPC rejects methods outside the application API allowlist", async () => {
  const { port1, port2 } = new MessageChannel();
  const close = createApplicationRpcBroker({
    api: { installer: { install() { throw new Error("must not run"); } } },
    session: {}, apiShape: { router: ["list"] }, port: port1
  });
  const result = await rpc(port2, {
    type: "RPC_REQUEST", id: 2, module: "installer", method: "install", args: []
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "EACCES");
  close(); port2.close();
});

test("sandbox RPC enforces message-size and per-second call limits", async () => {
  const { port1, port2 } = new MessageChannel();
  const close = createApplicationRpcBroker({
    api: { router: { list: () => [], process: () => ({ accepted: true }) } },
    session: {}, apiShape: { router: ["list", "process"] }, port: port1,
    maxCallsPerSecond: 1, maxMessageBytes: 4, now: () => 10
  });
  const tooLarge = await rpc(port2, {
    type: "RPC_REQUEST", id: 3, module: "router", method: "process",
    args: ["audio.out.speaker", { payload: "large" }]
  });
  assert.equal(tooLarge.error.code, "EFBIG");
  const first = await rpc(port2, {
    type: "RPC_REQUEST", id: 4, module: "router", method: "list", args: []
  });
  assert.equal(first.ok, true);
  const second = await rpc(port2, {
    type: "RPC_REQUEST", id: 5, module: "router", method: "list", args: []
  });
  assert.equal(second.error.code, "EBUSY");
  close(); port2.close();
});

test("sandbox RPC cancellation aborts the supervisor-owned network signal", async () => {
  const { port1, port2 } = new MessageChannel();
  const session = Object.freeze({ appId: "com.test.cancel", uid: "u1" });
  let networkSignal;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const close = createApplicationRpcBroker({
    api: {
      network: {
        request: async (_session, _url, _options, context) => {
          networkSignal = context.signal;
          markStarted();
          await new Promise((resolve, reject) => {
            context.signal.addEventListener("abort", () => reject(context.signal.reason), { once: true });
          });
        }
      }
    },
    session,
    apiShape: { network: ["request"] },
    port: port1
  });
  const response = new Promise(resolve => {
    const listener = event => {
      if (event.data?.type !== "RPC_RESPONSE" || event.data.id !== 81) return;
      port2.removeEventListener("message", listener);
      resolve(event.data);
    };
    port2.addEventListener("message", listener);
    port2.start();
  });
  port2.postMessage({
    type: "RPC_REQUEST", id: 81, module: "network", method: "request",
    args: ["https://example.com/resource", { method: "GET", cache: false }]
  });
  await started;
  assert.equal(networkSignal.aborted, false);
  port2.postMessage({ type: "RPC_CANCEL", id: 81 });
  const result = await response;
  assert.equal(networkSignal.aborted, true);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "ECANCELED");
  assert.equal(result.error.name, "AbortError");
  close();
  port2.close();
});

test("closing the application RPC broker aborts all active operations", async () => {
  const { port1, port2 } = new MessageChannel();
  let networkSignal;
  let markStarted;
  let markAborted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const aborted = new Promise(resolve => { markAborted = resolve; });
  const close = createApplicationRpcBroker({
    api: {
      network: {
        request: async (_session, _url, _options, context) => {
          networkSignal = context.signal;
          markStarted();
          await new Promise(resolve => context.signal.addEventListener("abort", () => {
            markAborted();
            resolve();
          }, { once: true }));
        }
      }
    },
    session: { appId: "com.test.close", uid: "u1" },
    apiShape: { network: ["request"] },
    port: port1
  });
  port2.postMessage({
    type: "RPC_REQUEST", id: 82, module: "network", method: "request",
    args: ["https://example.com/resource", { method: "GET", cache: false }]
  });
  await started;
  close();
  await aborted;
  assert.equal(networkSignal.aborted, true);
  port2.close();
});

test("sandbox rewrites relative module imports into package-scoped import-map aliases", () => {
  const modules = prepareSandboxModules({
    "code/main.js": 'import { answer } from "./lib/math.js"; export function mount() { return answer; }',
    "code/lib/math.js": 'export const answer = 42;'
  }, "code/main.js");
  assert.match(modules["code/main.js"], /from "@baklava\/app\/code\/lib\/math\.js"/);
  assert.match(modules["code/lib/math.js"], /answer = 42/);
});

test("sandbox resolves parent-relative imports only within the package code root", () => {
  const modules = prepareSandboxModules({
    "code/views/main.js": 'export { value } from "../shared.js";',
    "code/shared.js": "export const value = true;"
  }, "code/views/main.js");
  assert.match(modules["code/views/main.js"], /@baklava\/app\/code\/shared\.js/);
  assert.throws(() => prepareSandboxModules({
    "code/main.js": 'import { secret } from "../../outside.js";'
  }, "code/main.js"), error => error.code === "EACCES");
});

test("sandbox rejects bare, missing, and malformed module imports", () => {
  assert.throws(() => prepareSandboxModules({
    "code/main.js": 'import React from "react";'
  }, "code/main.js"), error => error.code === "EUNSUPPORTED");
  assert.throws(() => prepareSandboxModules({
    "code/main.js": 'import { helper } from "./missing.js";'
  }, "code/main.js"), error => error.code === "ENOENT");
  assert.throws(() => prepareSandboxModules({
    "code/main.js": "export function mount() {}"
  }, "../manifest.json"), error => error.code === "EINVAL");
});

test("RPC schemas reject malformed arguments before the Kernel API is called", async () => {
  const { port1, port2 } = new MessageChannel();
  let called = false;
  const close = createApplicationRpcBroker({
    api: { policy: { request: async () => { called = true; return { status: "pending" }; } } },
    session: { appId: "com.test.schema", uid: "u1" },
    apiShape: { policy: ["request"] }, port: port1
  });
  const result = await rpc(port2, {
    type: "RPC_REQUEST", id: 20, module: "policy", method: "request",
    args: ["network.egress", { origin: "https://example.com", methods: ["GET"], unexpected: true }]
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "EINVAL");
  assert.equal(called, false);
  close(); port2.close();
});

test("application Worker RPC schemas require package-relative entryPath for spawn and independent start", () => {
  for (const method of ["spawn", "startIndependent"]) {
    assert.equal(validateApplicationRpcArguments("process", method, [{
      name: "indexer", entryPath: "code/workers/indexer.js", args: { mode: "scan" }
    }]), true);
    assert.throws(() => validateApplicationRpcArguments("process", method, [{
      name: "indexer", entryUrl: "https://example.test/worker.js"
    }]), error => error.code === "EINVAL");
  }
});

test("RPC schemas validate network options, complete VDOM trees, patch batches and object store calls", () => {
  assert.equal(validateApplicationRpcArguments("network", "request", [
    "https://example.com/data", { method: "GET", maxBytes: 4096, headers: { accept: "application/json" } }
  ]), true);
  assert.throws(() => validateApplicationRpcArguments("network", "request", [
    "https://example.com/data", { method: "TRACE", redirect: "follow" }
  ]), error => error.code === "EINVAL");
  const tree = {
    tag: "section",
    key: "status",
    attrs: { role: "status", "data-state": "ok" },
    on: { click: "status.open" },
    children: [
      { text: "Ready" },
      {
        tag: "button", key: "refresh", attrs: { type: "button" },
        on: { click: "status.refresh" }, children: [{ text: "Refresh" }]
      }
    ]
  };
  assert.equal(validateApplicationRpcArguments("vdom", "publish", ["status-card", tree]), true);
  assert.equal(validateApplicationRpcArguments("vdom", "patch", [
    "status-card", [{ type: "setText", path: [0], value: "Loaded" }], 1
  ]), true);
  assert.equal(validateApplicationRpcArguments("vdom", "readState", ["status-card"]), true);
  assert.throws(() => validateApplicationRpcArguments("vdom", "patch", [
    "status-card", "setText", 1
  ]), error => error.code === "EINVAL");
  const cyclicTree = { tag: "section", children: [] };
  cyclicTree.children.push(cyclicTree);
  assert.throws(() => validateApplicationRpcArguments("vdom", "publish", [
    "status-card", cyclicTree
  ]), error => error.code === "EINVAL");
  assert.equal(validateApplicationRpcArguments("kernel.objects", "set", [
    "local", "theme", { mode: "dark" }, "window-1"
  ]), true);
});

test("RPC schema gate rejects any API shape with an undocumented method", () => {
  const { port1, port2 } = new MessageChannel();
  assert.throws(() => createApplicationRpcBroker({
    api: { router: { arbitrary() {} } },
    session: {}, apiShape: { router: ["arbitrary"] }, port: port1
  }), /without an RPC schema/);
  port1.close(); port2.close();
});

test("RPC schema rejects cyclic payloads through the broker before JSON serialization", async () => {
  const { port1, port2 } = new MessageChannel();
  const close = createApplicationRpcBroker({
    api: { router: { process() { throw new Error("must not execute"); } } },
    session: {}, apiShape: { router: ["process"] }, port: port1
  });
  const cyclic = {};
  cyclic.self = cyclic;
  const result = await rpc(port2, {
    type: "RPC_REQUEST", id: 21, module: "router", method: "process",
    args: ["audio.out.speaker", cyclic]
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "EINVAL");
  close(); port2.close();
});

test("RPC schema rejects sparse arrays and prototype-mutating object keys", () => {
  const sparse = new Array(2);
  assert.throws(() => validateApplicationRpcArguments("router", "process", ["audio.out.speaker", { sparse }]),
    error => error.code === "EINVAL");
  const poisoned = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => validateApplicationRpcArguments("router", "process", ["audio.out.speaker", poisoned]),
    error => error.code === "EINVAL");
  assert.equal({}.polluted, undefined);
});

test("RPC schema bounds nested data depth and rejects cyclic objects", () => {
  let deep = {};
  let current = deep;
  for (let index = 0; index < 30; index += 1) {
    current.child = {};
    current = current.child;
  }
  assert.throws(() => validateApplicationRpcArguments("router", "process", ["audio.out.speaker", deep]),
    error => error.code === "EINVAL");
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => validateApplicationRpcArguments("router", "process", ["audio.out.speaker", cyclic]),
    error => error.code === "EINVAL");
});



test("application RPC accepts normalized absolute paths but leaves authorization to the Kernel filesystem facade", () => {
  for (const [method, args] of [
    ["readFile", ["profiles/settings.json"]],
    ["writeFile", ["profiles/settings.json", "dark-theme"]],
    ["rename", ["profiles/settings.json", "profiles/current.json"]],
    ["mkdir", ["profiles", { recursive: true }]],
    ["symlink", ["profiles/settings.json", "settings-link"]],
    ["mkfifo", ["ipc/worker"]]
  ]) {
    assert.equal(validateApplicationRpcArguments("fs", method, args), true);
  }
  assert.equal(validateApplicationRpcArguments("fs", "readFile", ["/"]), true,
    "absolute paths pass schema validation and are gated by the authenticated Kernel filesystem facade");
  assert.equal(validateApplicationRpcArguments("fs", "readFile", ["/priv-app/com.system.files/manifest.json"]), true);
  for (const bad of ["../outside", "a/../../b", "a%2fb", "a\\\\b"]) {
    assert.throws(() => validateApplicationRpcArguments("fs", "readFile", [bad]),
      error => error.code === "EINVAL");
  }
  assert.equal(APPLICATION_RPC_SESSION_METHODS.has("fs.writeFile"), true);
  for (const method of ["beginRead", "readChunk", "closeRead", "beginWrite", "writeChunk", "commitWrite", "abortWrite"]) {
    assert.equal(APPLICATION_RPC_SESSION_METHODS.has("fs." + method), true, "fs." + method + " must be session-bound");
    assert.ok(APPLICATION_RPC_SCHEMAS["fs." + method], "fs." + method + " must have an RPC schema");
  }
  assert.equal(APPLICATION_RPC_SCHEMAS["fs.writeChunk"][2].maxBytes, 12 * 1024);
});
test("Activity RPC facade exposes only schema-backed session-bound activity methods", async () => {
  const env = createPrototypeEnvironment();
  const calls = [];
  const activityManager = {
    startActivity: async (...args) => { calls.push(["start", ...args]); return { windowId: "window-1" }; },
    finishActivity: async (...args) => { calls.push(["finish", ...args]); return true; },
    back: async (...args) => { calls.push(["back", ...args]); return true; },
    embedActivity: async (...args) => { calls.push(["embed", ...args]); return { surfaceId: "surface-1" }; },
    updateEmbeddedSurface: async (...args) => { calls.push(["update", ...args]); return true; },
    unembedActivity: async (...args) => { calls.push(["unembed", ...args]); return true; }
  };
  const api = createApplicationApi(env.core, {
    appId: "com.test.activity-client", activities: activityManager
  });
  const shape = createApplicationApiShape(api);
  assert.deepEqual(shape.activities, [
    "startActivity", "finishActivity", "back", "embedActivity", "updateEmbeddedSurface", "unembedActivity"
  ]);
  for (const method of shape.activities) {
    assert.ok(APPLICATION_RPC_SCHEMAS["activities." + method]);
    assert.ok(APPLICATION_RPC_SESSION_METHODS.has("activities." + method));
  }

  const { port1, port2 } = new MessageChannel();
  const session = Object.freeze({ appId: "com.test.activity-client", uid: "alice", processId: "activity-caller" });
  const close = createApplicationRpcBroker({ api, session, apiShape: shape, port: port1 });
  const response = await rpc(port2, {
    type: "RPC_REQUEST", id: 901, module: "activities", method: "startActivity",
    args: [{ appId: "com.target", activityId: "details", data: { itemId: "x" } }]
  });
  assert.equal(response.ok, true);
  assert.deepEqual(calls[0], ["start", session, {
    appId: "com.target", activityId: "details", data: { itemId: "x" }
  }]);
  close();
  port2.close();
});