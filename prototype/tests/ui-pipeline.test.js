import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { startDesignService } from "../priv-app/com.system.design/service.js";
import {
  createDesignShowcase, Dialog, Text, Select, Divider, Button, Column, Row
} from "../modules/semantic-components.js";
import { springKeyframes } from "../modules/animation.js";
import { UiDesignPipeline } from "../modules/ui-design.js";

async function createDesignEnvironment() {
  const env = createPrototypeEnvironment();
  const session = env.kernel.createSession({
    appId: "com.system.design",
    uid: "system",
    sandboxMode: "strict"
  });
  env.systemServices.grantBuiltin(session, "ui.design");
  env.systemServices.grantBuiltin(session, "system.ui-design");
  const dispose = await startDesignService({ core: env.core, session });
  return { env, dispose };
}

test("ui.design is a sequential line: semantic tree → renderer → optional effect handler → output", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    await env.core.design.setEffect("effects.grayscale", true);
    const tree = createDesignShowcase("#6750a4");
    const result = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.equal(result.plugin, "com.system.md3");
    assert.equal(result.raw, false);
    assert.ok(result.tokenMap["md.sys.color.primary"]);
    assert.deepEqual(result.effects, ["grayscale"]);
    assert.deepEqual(result.pipeline, [
      "ui.api", "renderer", "effects.handler", "compositor.add"
    ]);
    const route = env.modules.router.list().find(item => item.id === "ui.design");
    assert.equal(route.kind, "line");
    assert.equal(route.mode, "ordered-render-pipeline");
    assert.equal(env.modules.router.list().some(item => item.id === "system.ui-design"), true);
  } finally { dispose?.(); }
});

test("ui.design: com.system.bare swaps renderer while effects remain a later serial stage", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    await env.core.design.setThemeHandler("com.system.bare");
    const tree = createDesignShowcase();
    const result = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.equal(result.plugin, "com.system.bare");
    assert.equal(result.raw, true);
    assert.equal(result.tree.component, tree.component);
    assert.equal(result.tree.children.length, tree.children.length);
    assert.deepEqual(result.effects, []);
    assert.deepEqual(result.pipeline, [
      "ui.api", "renderer", "effects.handler", "compositor.add"
    ]);
  } finally { dispose?.(); }
});

test("ui.design: MD3 seed reconfigures the WASM-generated palette through system Router API", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const tree = createDesignShowcase("#6750a4");
    const first = await env.modules.router.process(env.systemSession, "ui.design", tree);
    await env.core.design.setSeed("#006c4c");
    const second = await env.modules.router.process(env.systemSession, "ui.design", tree);
    assert.notEqual(
      first.tokenMap["md.sys.color.primary"],
      second.tokenMap["md.sys.color.primary"]
    );
  } finally { dispose?.(); }
});


class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.className = "";
    this.value = "";
    this.disabled = false;
    this.style = { setProperty() {} };
    this.classList = {
      toggle() {}, add() {}, remove() {}
    };
  }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); return item; }
  replaceChildren(...items) { this.children = items; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
}
class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName, this); }
}

test("MD3 Router renders the permission dialog, fixture selector and action controls", async () => {
  const { env, dispose } = await createDesignEnvironment();
  try {
    const tree = Dialog({ title: "Permission request", body: "Demo App requests location." }, [
      Column([
        Text({ value: "Demo App", tone: "muted" }),
        Select({
          label: "Sample data",
          value: "location.city-center",
          fieldKey: "permission-mock-source",
          options: [
            { value: "location.city-center", label: "City center" },
            { value: "location.coast", label: "Coast" }
          ]
        }),
        Divider(),
        Row([
          Button({ label: "Deny", variant: "text", action: "permission-deny" }),
          Button({ label: "Allow", variant: "filled", action: "permission-allow" })
        ])
      ])
    ]);
    const documentRef = new FakeDocument();
    const mount = new FakeElement("div", documentRef);
    const design = new UiDesignPipeline({
      router: env.modules.router, session: env.systemSession, documentRef
    });
    const result = await design.render(tree, mount, env.systemSession);
    assert.equal(result.plugin, "com.system.md3");
    assert.equal(mount.dataset.designPlugin, "com.system.md3");
    const backdrop = mount.children[0];
    assert.equal(backdrop.className, "md3-dialog-backdrop");
    const surface = backdrop.children[0];
    assert.equal(surface.attributes.role, "dialog");
    assert.equal(surface.attributes["aria-modal"], "true");
    const walk = element => [element, ...(element.children || []).flatMap(walk)];
    const all = walk(backdrop);
    assert.ok(all.some(item => item.tagName === "SELECT" &&
      item.dataset.graphField === "permission-mock-source"));
    assert.ok(all.some(item => item.tagName === "HR"));
    assert.deepEqual(all.filter(item => item.dataset.action).map(item => item.dataset.action), [
      "permission-deny", "permission-allow"
    ]);
  } finally { dispose?.(); }
});

test("spring motion: keyframes are bounded, ordered and end at target", () => {
  const frames = springKeyframes({ from: 0, to: 1, duration: 420, samples: 24 });
  assert.equal(frames.length, 25);
  assert.equal(frames[0].offset, 0);
  assert.equal(frames.at(-1).offset, 1);
  assert.ok(Math.abs(frames.at(-1).value - 1) < 1e-8);
  assert.throws(() => springKeyframes({ duration: -1 }), RangeError);
});
