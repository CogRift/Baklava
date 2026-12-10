import test from "node:test";
import assert from "node:assert/strict";
import { encodeRtosEnvelope } from "../modules/rtos-wire-format.js";
import {
  expandSemanticRenderPayload,
  optimizeSemanticRenderPayload
} from "../modules/render-payload-optimizer.js";
import { applyViewportRenderOptimization } from "../modules/ui-design.js";
import { shouldRasterizeSurface } from "../modules/render-surface-rasterizer.js";

function bytes(value) {
  return new TextEncoder().encode(encodeRtosEnvelope(value, 16 * 1024 * 1024)).byteLength;
}

function card(title, index) {
  return {
    kind: "component",
    component: "Card",
    props: {
      title,
      subtitle: "Application details",
      body: "This is a repeated card body used to demonstrate semantic payload compaction.",
      density: "comfortable",
      tone: "surface"
    },
    children: [
      {
        kind: "component", component: "Text",
        props: { value: "Shared explanatory text", size: "body", tone: "normal" },
        children: []
      },
      {
        kind: "component", component: "Button",
        props: { label: "Manage", action: "manage-app", appId: "app." + index,
          variant: "outlined", disabled: false },
        children: []
      }
    ]
  };
}

test("semantic render optimizer interns repeated subtrees and groups common component props", () => {
  const tree = {
    kind: "component", component: "Column", props: { className: "package-list" },
    children: Array.from({ length: 180 }, (_, index) => card("Package " + index, index))
  };
  const before = bytes(tree);
  const optimized = optimizeSemanticRenderPayload(tree);
  assert.equal(optimized.stats.optimized, true);
  assert.ok(optimized.stats.savedBytes > 0);
  assert.equal(optimized.stats.sourceBytes, before,
    "reported source size measures the real tagged RTOS envelope");
  assert.equal(optimized.stats.payloadBytes, bytes(optimized.payload),
    "reported compact size measures the real tagged RTOS envelope");
  assert.ok(optimized.stats.sharedSubtrees > 0);
  assert.ok(optimized.stats.templates > 0,
    "repeated component shapes share a base template and keep only per-item changes");
  assert.ok(bytes(optimized.payload) < before * 0.8,
    "the actual RTOS envelope must be materially smaller");
  assert.deepEqual(expandSemanticRenderPayload(optimized.payload), tree,
    "expansion restores the exact original semantic tree");
});

test("semantic render optimizer leaves small payloads untouched", () => {
  const tree = {
    kind: "component", component: "Column", props: {},
    children: Array.from({ length: 3 }, (_, index) => ({
      kind: "component", component: "Text",
      props: { value: "unique-" + index }, children: []
    }))
  };
  const result = optimizeSemanticRenderPayload(tree);
  assert.equal(result.payload, tree);
  assert.equal(result.stats.optimized, false);
});

test("semantic render payload expansion rejects malformed and cyclic references", () => {
  const malformed = {
    __baklavaSemanticRender: "baklava.semantic-render.v1",
    root: 0, templates: [], nodes: [{ n: "Column", p: {}, c: [0] }]
  };
  assert.throws(() => expandSemanticRenderPayload(malformed), /references are invalid/);
});


test("large semantic lists use content-visibility without removing nodes or changing measured scroll size", () => {
  const children = Array.from({ length: 30 }, () => ({
    dataset: {},
    style: { setProperty(name, value) { this[name] = value; } },
    querySelector: () => null,
    getBoundingClientRect: () => ({ height: 42.2 })
  }));
  const list = { children };
  const mount = {
    matches: () => false,
    querySelectorAll: () => [list]
  };
  const documentRef = {
    defaultView: { CSS: { supports: (_property, value) => value === "auto" || value === "auto 1px" } }
  };
  const optimized = applyViewportRenderOptimization(mount, documentRef);
  assert.equal(optimized, 30);
  assert.equal(list.children.length, 30, "offscreen content remains in the DOM and accessibility tree");
  assert.ok(children.every(child => child.style.contentVisibility === "auto"));
  assert.ok(children.every(child => child.style["contain-intrinsic-size"] === "auto 43px"));
});


test("raster surface selection requires a measured 18% and 512-byte saving", () => {
  assert.equal(shouldRasterizeSurface(100_000, 81_999), true);
  assert.equal(shouldRasterizeSurface(100_000, 82_001), false);
  assert.equal(shouldRasterizeSurface(2_000, 1_600), false, "small payloads must save at least 512 bytes");
  assert.equal(shouldRasterizeSurface(2_000, 1_400), true);
  assert.equal(shouldRasterizeSurface(1_000, 1_100), false);
});
