import test from "node:test";
import assert from "node:assert/strict";
import {
  TOOLBOX_CATEGORIES,
  resolveToolboxCategory
} from "../priv-app/com.system.dynarouter.ui/graph-editor.js";

test("Toolbox categories describe node responsibility, not security profile", () => {
  const cases = [
    [{ id: "Switch", category: "Flow Control", schemaLevel: "quarantine" }, "flow"],
    [{ id: "Multi-Execution", category: "Containers / CodeSpaces", schemaLevel: "quarantine" }, "containers"],
    [{ id: "Network.Request", category: "System API / Network", schemaLevel: "isolation" }, "network"],
    [{ id: "system.device.camera.capture", schemaLevel: "system" }, "devices"],
    [{ id: "system.device.location.read", schemaLevel: "system" }, "devices"],
    [{ id: "system.filesystem.read", schemaLevel: "system" }, "storage"],
    [{ id: "Compositor", category: "System / Rendering", schemaLevel: "system" }, "interface"],
    [{ id: "app-value", kind: "constant", schemaLevel: "isolation" }, "data"],
    [{ id: "audio.gain", kind: "registered", category: "Audio" }, "audio"],
    [{ id: "audio.gain", kind: "registered", category: "Audio" }, "audio"],
    [{ id: "third-party-node", kind: "registered", category: "Application" }, "custom"]
  ];

  for (const [definition, expected] of cases) {
    assert.equal(resolveToolboxCategory(definition), expected, definition.id);
  }
});

test("Changing schemaLevel does not move a block to another Toolbox category", () => {
  for (const id of ["Switch", "Network.Request", "Multi-Execution", "Compositor"]) {
    const categories = ["quarantine", "isolation", "elevated", "root", "system"]
      .map(schemaLevel => resolveToolboxCategory({ id, schemaLevel }));
    assert.equal(new Set(categories).size, 1, id);
  }
});

test("All resolved category identifiers have a visible palette definition", () => {
  const ids = new Set(TOOLBOX_CATEGORIES.map(category => category.id));
  for (const definition of [
    { id: "Switch" },
    { id: "Network.Request" },
    { id: "system.filesystem.read" },
    { id: "third-party-node" }
  ]) {
    assert.ok(ids.has(resolveToolboxCategory(definition)));
  }
});
