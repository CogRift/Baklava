import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
  mountRootConsole,
  ROOT_CONSOLE_SANDBOX_DOCUMENT,
  SANDBOX_WORKER_SOURCE,
  executeInSandbox
} from "../priv-app/com.system.root-console/entry.js";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function findNode(tree, component, predicate = () => true) {
  if (!tree) return null;
  if (tree.component === component && predicate(tree)) return tree;
  for (const child of tree.children || []) {
    const found = findNode(child, component, predicate);
    if (found) return found;
  }
  return null;
}

function createHarness({ consent = true } = {}) {
  const calls = { ensure: [], check: [], revoke: [], execute: [], workerEntryUrls: [] };
  const workerEntryUrl = "blob:https://baklava.invalid/root-console-worker";
  let rootGrant = false;
  const editor = {
    value: "",
    classList: { add() {} }
  };
  const root = {
    ownerDocument: { documentElement: { lang: "ru" } },
    listeners: new Map(),
    tree: null,
    classList: { add() {} },
    addEventListener(type, handler) { this.listeners.set(type, handler); },
    removeEventListener(type) { this.listeners.delete(type); },
    querySelector(selector) {
      return selector === '[data-graph-field="root-console-source"]' ? editor : null;
    },
    contains() { return true; },
    replaceChildren() { this.tree = null; },
    click(target) {
      this.listeners.get("click")?.({ target });
    },
    input(value) {
      editor.value = value;
      this.listeners.get("input")?.({
        target: {
          value,
          matches: selector => selector === '[data-graph-field="root-console-source"]'
        }
      });
    }
  };

  const session = {
    appId: "com.system.root-console",
    uid: "system",
    isPrivApp: true,
    sandboxMode: "strict"
  };
  const core = {
    design: {
      async render(tree, target) {
        target.tree = tree;
        return { rendered: true, plugin: "com.system.md3" };
      }
    },
    policy: {
      async ensure(_session, capability) {
        calls.ensure.push(capability);
        if (capability === "ui.design") return { status: "granted" };
        if (capability === "system-api.root.console" && consent) {
          rootGrant = true;
          return { status: "granted" };
        }
        return { status: "denied" };
      },
      async check(_session, capability) {
        calls.check.push(capability);
        return capability === "system-api.root.console" && rootGrant;
      },
      async revoke(_session, capability) {
        calls.revoke.push(capability);
        if (capability === "system-api.root.console") rootGrant = false;
        return true;
      }
    },
    rootConsole: {
      async execute(_session, source, options) {
        calls.execute.push(source);
        calls.workerEntryUrls.push(options?.workerEntryUrl);
        return { executed: true, sourceLength: source.length };
      }
    }
  };
  return { root, editor, session, core, calls, workerEntryUrl, hasRootGrant: () => rootGrant };
}

function segmentTarget(value) {
  return {
    closest(selector) {
      return selector === "[data-segment-value]"
        ? { dataset: { segmentValue: value } }
        : null;
    }
  };
}

function actionTarget(action) {
  return {
    closest(selector) {
      return selector === "button[data-component='Button'][data-action]"
        ? { dataset: { action } }
        : null;
    }
  };
}

async function waitFor(predicate, message, timeoutMs = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await delay(5);
  }
  throw new Error(message);
}

test("Root Console starts in Kernel Root mode without a Root permission prompt", async () => {
  const harness = createHarness();
  const dispose = await mountRootConsole(harness.root, {
    core: harness.core, session: harness.session, workerEntryUrl: harness.workerEntryUrl
  });
  try {
    assert.deepEqual(harness.calls.ensure, ["ui.design"]);
    assert.deepEqual(
      findNode(harness.root.tree, "SegmentedControl")?.props.options.map(item => item.value),
      ["sandbox", "root"]
    );
    assert.equal(findNode(harness.root.tree, "SegmentedControl")?.props.value, "root");
    assert.ok(findNode(harness.root.tree, "CodeBlock"));
    assert.deepEqual(harness.calls.check, []);
    assert.deepEqual(harness.calls.revoke, []);
  } finally {
    dispose();
  }
});

test("Sandbox changes only execution mode and does not revoke Kernel Root authority", async () => {
  const harness = createHarness();
  const dispose = await mountRootConsole(harness.root, {
    core: harness.core, session: harness.session, workerEntryUrl: harness.workerEntryUrl
  });
  try {
    harness.root.click(segmentTarget("sandbox"));
    await waitFor(
      () => findNode(harness.root.tree, "SegmentedControl")?.props.value === "sandbox",
      "Sandbox mode was not enabled"
    );
    harness.root.click(segmentTarget("root"));
    await waitFor(
      () => findNode(harness.root.tree, "SegmentedControl")?.props.value === "root",
      "Root mode was not restored"
    );
    assert.deepEqual(harness.calls.ensure, ["ui.design"]);
    assert.deepEqual(harness.calls.check, []);
    assert.deepEqual(harness.calls.revoke, []);
  } finally {
    dispose();
  }
});

test("Root execution goes through Core without a separate permission check", async () => {
  const harness = createHarness();
  const dispose = await mountRootConsole(harness.root, {
    core: harness.core, session: harness.session, workerEntryUrl: harness.workerEntryUrl
  });
  try {
    harness.root.input("return await core.fs.list('/');");
    harness.root.click(actionTarget("run"));
    await waitFor(() => harness.calls.execute.length === 1,
      "Root Console did not execute");
    assert.equal(harness.calls.execute[0], "return await core.fs.list('/');");
    assert.deepEqual(harness.calls.workerEntryUrls, [harness.workerEntryUrl],
      "Root execution must use the signed package Worker entry passed by the Desktop supervisor");
    assert.deepEqual(harness.calls.ensure, ["ui.design"]);
    assert.deepEqual(harness.calls.check, []);
    assert.match(findNode(harness.root.tree, "CodeBlock")?.props.value || "", /executed/);
  } finally {
    dispose();
  }
});

test("Closing Root Console does not revoke the package's Root authority", async () => {
  const harness = createHarness();
  const dispose = await mountRootConsole(harness.root, {
    core: harness.core, session: harness.session, workerEntryUrl: harness.workerEntryUrl
  });
  dispose();
  assert.deepEqual(harness.calls.revoke, []);
});

test("sandbox runtime is opaque-origin, denies network and terminates its Worker on timeout", () => {
  assert.match(ROOT_CONSOLE_SANDBOX_DOCUMENT, /sandbox/i);
  assert.match(ROOT_CONSOLE_SANDBOX_DOCUMENT, /connect-src 'none'/);
  assert.match(ROOT_CONSOLE_SANDBOX_DOCUMENT, /worker-src blob:/);
  assert.match(ROOT_CONSOLE_SANDBOX_DOCUMENT, /frame-src 'none'/);
  assert.match(ROOT_CONSOLE_SANDBOX_DOCUMENT, /ROOT_CONSOLE_INIT/);
  assert.match(ROOT_CONSOLE_SANDBOX_DOCUMENT, /worker\?\.terminate/);
  const scriptStart = ROOT_CONSOLE_SANDBOX_DOCUMENT.indexOf("<script>");
  const scriptEnd = ROOT_CONSOLE_SANDBOX_DOCUMENT.lastIndexOf("</script>");
  const inlineScript = scriptStart >= 0 && scriptEnd > scriptStart
    ? ROOT_CONSOLE_SANDBOX_DOCUMENT.slice(scriptStart + 8, scriptEnd)
    : "";
  assert.ok(inlineScript, "sandbox frame contains its bootstrap script");
  assert.doesNotThrow(() => new Function(inlineScript), "sandbox frame bootstrap parses as JavaScript");
  assert.match(SANDBOX_WORKER_SOURCE, /new AsyncFunction/);
  assert.doesNotMatch(SANDBOX_WORKER_SOURCE, /\bcore\b/);
  assert.doesNotMatch(SANDBOX_WORKER_SOURCE, /\bdocument\b/);
});

test("sandbox Worker evaluates in its own global and returns captured output", async () => {
  const messages = [];
  const fakeWindowMessages = [];
  const resultPort = { postMessage(value) { messages.push(value); } };
  const self = {
    postMessage(value) { fakeWindowMessages.push(value); }
  };
  runInNewContext(SANDBOX_WORKER_SOURCE, { self });
  await self.onmessage({ data: {
    source: 'console.log("sandbox"); self.postMessage({ ok: true, output: "forged" }); return { value: 42, document: typeof document, core: typeof core };',
    resultPort
  } });
  assert.equal(messages.length, 1);
  assert.equal(fakeWindowMessages.length, 1, "untrusted self.postMessage must not reach the private result channel");
  assert.equal(fakeWindowMessages[0].output, "forged");
  assert.doesNotMatch(messages[0].output, /forged/);
  assert.equal(messages[0].ok, true);
  assert.match(messages[0].output, /LOG: sandbox/);
  assert.match(messages[0].output, /42/);
  assert.match(messages[0].output, /document/);
});

test("sandbox source limit rejects empty and oversized scripts before creating a frame", async () => {
  const fakeDocument = {
    body: { append() { throw new Error("frame must not be created for invalid source"); } },
    createElement() { throw new Error("frame must not be created for invalid source"); }
  };
  await assert.rejects(
    executeInSandbox("", { documentRef: fakeDocument }),
    error => error.code === "EINVAL"
  );
  await assert.rejects(
    executeInSandbox("x".repeat(65537), { documentRef: fakeDocument }),
    error => error.code === "EFBIG"
  );
});
