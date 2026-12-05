import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../priv-app/com.system.dynarouter.ui/graph-editor.js", import.meta.url), "utf8");
const styles = await readFile(new URL("../priv-app/com.system.dynarouter.ui/graph-editor.css", import.meta.url), "utf8");
const fieldSource = await readFile(new URL("../modules/editor-field.js", import.meta.url), "utf8");
const entrySource = await readFile(new URL("../priv-app/com.system.dynarouter.ui/entry.js", import.meta.url), "utf8");

test("toolbox preview is rendered by the live graph node renderer", () => {
  assert.match(source, /this\.#renderNode\(previewNode, null, \{ preview: true \}\)/);
  assert.match(source, /#renderNode\(node, context, \{ preview = false \} = \{\}\)/);
  assert.match(source, /graph-node-inner-preview/);
});

test("whole node surface is draggable while graph ports remain interactive", () => {
  assert.match(source, /const nodeElement = event\.target\.closest\?\.\("\.graph-node"\)/);
  assert.match(source, /event\.target\.closest\?\.\("\.graph-port, \.graph-port-control, button, input, select, textarea"\)/);
  assert.match(source, /this\.canvas\.setPointerCapture\(event\.pointerId\)/);
  assert.match(source, /pointerId: event\.pointerId/);
});

test("nested graph insertion passes the graph under the pointer explicitly", () => {
  assert.match(source, /this\.addNode\(definition, \{[\s\S]*?\}, context\.graph\)/);
  assert.match(source, /const renderedContext = \[\.\.\.this\.contexts\]\.find/);
});

test("wire redraw is event-driven instead of an unconditional animation loop", () => {
  const body = source.match(/#scheduleWires\(\) \{([\s\S]*?)\n  \}/)?.[1] || "";
  assert.match(body, /requestAnimationFrame/);
  assert.doesNotMatch(body, /if \(this\.drag \|\| this\.connection\) this\.#scheduleWires/);
});

test("node touch drag and toolbox preview layout have explicit interaction styles", () => {
  assert.match(styles, /\.graph-node \{[^}]*touch-action:none/);
  assert.match(styles, /\.graph-node\.is-dragging[^}]*z-index:40/);
  assert.match(styles, /\.graph-toolbox-block > \.graph-node[^}]*position:relative !important/);
  assert.match(styles, /\.graph-toolbox-block > \.graph-node[^}]*transform:none !important/);
  assert.doesNotMatch(source, /const preview = makeElement\("div", "graph-toolbox-node-preview"\)/);
  assert.match(styles, /\.graph-toolbox-block > \.graph-node \.graph-node-inner-preview/);
});

test("root and nested graphs use the same system EditorField component and independent camera instances", () => {
  assert.match(entrySource, /createEditorFieldElement\(document/);
  assert.match(source, /const rootCamera = new EditorFieldCamera\(this\.canvas/);
  assert.match(source, /const camera = new EditorFieldCamera\(field/);
  assert.match(source, /inner\.append\(childContext\.field\)/);
  assert.match(fieldSource, /data-editor-field-viewport/);
  assert.match(fieldSource, /data-editor-field-extent/);
  assert.match(fieldSource, /data-editor-field-scene/);
});

test("wire SVG and nodes share one graph-space scene scaled exactly once by EditorField", () => {
  assert.match(source, /context\.camera\.setContentSize\(width, height\)/);
  assert.match(source, /context\.svg\.style\.width = width \+ "px"/);
  assert.match(source, /context\.svg\.style\.height = height \+ "px"/);
  assert.match(source, /context\.nodeLayer\.style\.width = width \+ "px"/);
  assert.match(fieldSource, /scene\.style\.transform = "scale\(" \+ this\.#zoom \+ "\)"/);
  assert.match(source, /context\.camera\.clientToGraph\(/);
  assert.match(source, /const anchorCache = new Map\(\)/);
});

test("pointer-captured click cannot clear the node selected on pointerdown", () => {
  const selectionClick = source.match(/this\.canvas\.addEventListener\("click", event => \{\n      \/\/ Selection and blank-canvas deselection[\s\S]*?\n    \}, \{ signal \}\);/)?.[0] || "";
  assert.ok(selectionClick, "selection click handler should document the Pointer Capture behavior");
  assert.doesNotMatch(selectionClick, /selectNode\(null/);
  assert.match(source, /if \(!nestedViewport\) this\.selectNode\(null, this\.graph\)/);
});

test("wheel is owned by the active EditorField camera, including nested fields and zoom bounds", () => {
  assert.match(fieldSource, /viewport\.addEventListener\("wheel", event => this\.#wheel\(event\)/);
  assert.match(fieldSource, /#ownsEvent\(event\)/);
  assert.match(fieldSource, /event\.preventDefault\(\)/);
  assert.match(fieldSource, /event\.stopPropagation\(\)/);
  assert.match(fieldSource, /Math\.exp\(-delta \* 0\.0012\)/);
  assert.match(fieldSource, /setZoom\(next, anchor\)/);
  assert.doesNotMatch(fieldSource, /event\.ctrlKey|event\.metaKey/);
});

test("toolbox previews are created only after their category is opened", () => {
  assert.match(source, /let previewRendered = false/);
  assert.match(source, /const renderPreview = \(\) => \{/);
  assert.match(source, /if \(previewRendered\) return/);
  assert.match(source, /if \(expanded\) ensurePreviews\(\)/);
  assert.match(source, /group\.ensurePreviews\(\)/);
});

test("Graph Editor boot reads independent sources concurrently and skips the duplicate root CodeSpace read", () => {
  assert.match(entrySource, /const \[stored, toolboxResult\] = await Promise\.all\(\[/);
  assert.match(entrySource, /core\.kernel\.router\.visualGraphRead\(session\)/);
  assert.match(entrySource, /core\.kernel\.router\.toolboxNodes\(session\)/);
  assert.match(entrySource, /const rootRecord = stored\.graph \? null : await graphApi\.getCodeSpace\("root"\)/);
  assert.match(entrySource, /if \(!stored\.graph\) \{/);
  assert.match(entrySource, /if \(error\?\.code !== "ENOENT"\) throw error/);
});
