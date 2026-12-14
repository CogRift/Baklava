import test from "node:test";
import assert from "node:assert/strict";
import { createCore } from "../runtime/core.js";

function noop() {}
function moduleSet() {
  return {
    process: {
      on: noop,
      status: noop, reserveMemory: noop, releaseMemory: noop,
      storeRenderObject: noop, readRenderObject: noop, releaseRenderObject: noop,
      beginCpuWork: noop, finishCpuWork: noop, spawn: noop, startIndependent: noop, signal: noop, send: noop, exit: noop,
      heapAllocate: noop, heapWrite: noop, heapRead: noop, heapStoreObject: noop,
      heapLoadObject: noop, heapRelease: noop, accountExecution: noop
    },
    layout: { compute: () => "layout-a" },
    animation: { open: noop, close: noop },
    vdom: { publish: noop, patch: noop, read: noop, readSource: noop, readState: noop },
    cache: { put: noop, get: noop, gc: noop, status: noop, digest: noop },
    apps: { install: noop, get: noop, list: noop, uninstall: noop },
    router: {
      list: () => [], attach: noop, detach: noop, process: noop,
      attachMapBranch: noop, replaceMapBranch: noop, processMap: noop,
      replaceStateless: noop, attachPipelineNode: noop, detachPipelineNode: noop,
      status: () => ({ generation: 1 }), visualGraphRead: noop, visualGraphCommit: noop, subscribeVisualGraph: noop,
      toolboxNodes: () => [], registerToolboxNodes: noop, unregisterToolboxNode: noop,
      registerGraphHandler: noop, unregisterGraphHandler: noop, executeGraph: noop
    },
    policy: { request: noop, ensure: noop, check: () => false, revoke: noop },
    network: { request: noop, attachHandler: noop, detachHandler: noop, status: noop },
    scopedStore: { writeTemp: noop, readTemp: noop, writeCache: noop, readCache: noop },
    fs: { readFile: noop, writeFile: noop, beginRead: noop, readChunk: noop, closeRead: noop,
      beginWrite: noop, writeChunk: noop, commitWrite: noop, abortWrite: noop,
      unlink: noop, rename: noop, list: noop, stat: noop, lstat: noop,
      mkdir: noop, rmdir: noop, symlink: noop, readlink: noop, mkfifo: noop, fsync: noop },
    design: {
      render: noop, openPopup: noop, openDialog: noop, updatePopup: noop, closePopup: noop,
      back: noop, canGoBack: noop,
      createEditorField: noop, attachEditorField: noop, releaseEditorField: noop,
      release: noop, releaseSession: noop, setThemeHandler: noop, setEffect: noop,
      setMD3Enabled: noop, setSeed: noop, back: noop, canGoBack: noop, status: noop,
      refreshAnimationFrames: noop
    },
    i18n: { getLocale: noop, setLocale: noop, subscribe: noop },
    installer: { preview: noop, install: noop, update: noop, list: noop, listPackages: noop, uninstall: noop, move: noop }
  };
}

test("maintainability §26.4: replace animation and router modules without changing core", async () => {
  const modules = moduleSet();
  const core = createCore({ kernel: { createSession: noop }, modules });

  modules.animation = {
    open: async () => "replacement-animation",
    close: async () => "replacement-animation-close"
  };
  modules.router = {
    list: () => [],
    attach: async () => "replacement-router-attach",
    detach: async () => true,
    process: async () => "replacement-router-process",
    attachMapBranch: noop,
    replaceMapBranch: noop,
    processMap: noop,
    replaceStateless: () => ({ generation: 2, swapped: true }),
    attachPipelineNode: noop,
    detachPipelineNode: noop,
    processPipeline: noop,
    status: () => ({ generation: 2, drops: 0 }),
    visualGraphRead: noop,
    visualGraphCommit: noop,
    subscribeVisualGraph: noop,
    toolboxNodes: () => [],
    registerToolboxNodes: noop,
    unregisterToolboxNode: noop,
    registerGraphHandler: noop,
    unregisterGraphHandler: noop,
    executeGraph: noop
  };

  assert.equal(await core.animation.open(), "replacement-animation");
  assert.equal(await core.router.attach(), "replacement-router-attach");
  assert.equal(core.router.status().generation, 2);
  assert.equal(core.kernel.router, core.router);
  assert.equal(core.kernel.router.status().generation, 2);
});
