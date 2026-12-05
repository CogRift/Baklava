import test from "node:test";
import assert from "node:assert/strict";
import { computeUxSplitMode, normalizeUxLayout, uxLayoutTemplates } from "../modules/ux-layouts.js";

test("UX service publishes built-in split and composable layout templates", () => {
  const templates = uxLayoutTemplates();
  assert.ok(templates.some(item => item.id === "split.horizontal" && item.slots.join(",") === "start,end"));
  assert.ok(templates.some(item => item.id === "split.vertical" && item.slots.join(",") === "top,bottom"));
  assert.ok(templates.some(item => item.id === "stack.tabs" && item.slots.join(",") === "first,second"));
  assert.ok(templates.some(item => item.id === "single" && item.slots[0] === "content"));
});

test("UX layout descriptors normalize nested templates and responsive constraints", () => {
  const result = normalizeUxLayout({
    template: "split.horizontal", ratio: 0.62, breakpoint: 760,
    slots: {
      start: { template: "split.vertical", ratio: 0.7, slots: { top: null, bottom: "preview" } },
      end: null
    }
  });
  assert.equal(result.ratio, 0.62);
  assert.equal(result.slots.start.template, "split.vertical");
  assert.equal(result.slots.start.slots.bottom, "preview");
  assert.equal(result.slots.end, null);
});

test("UX layout descriptor rejects unknown slots, invalid ratios and excessive nesting", () => {
  assert.throws(() => normalizeUxLayout({ template: "split.horizontal", slots: { left: null, right: null } }), { code: "EINVAL" });
  assert.throws(() => normalizeUxLayout({ template: "split.horizontal", ratio: 0.99 }), { code: "EINVAL" });
  let nested = { template: "single" };
  for (let index = 0; index < 8; index += 1) nested = { template: "single", slots: { content: nested } };
  assert.throws(() => normalizeUxLayout(nested), { code: "E2BIG" });
});

test("horizontal split switches to vertical on narrow viewports and vertical split adapts on short viewports", () => {
  assert.equal(computeUxSplitMode({ template: "split.horizontal", width: 520, height: 900, breakpoint: 760 }), "vertical");
  assert.equal(computeUxSplitMode({ template: "split.horizontal", width: 1200, height: 900, breakpoint: 760 }), "horizontal");
  assert.equal(computeUxSplitMode({ template: "split.vertical", width: 900, height: 300 }), "horizontal");
});
