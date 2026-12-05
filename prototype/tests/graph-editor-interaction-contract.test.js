import test from "node:test";
import assert from "node:assert/strict";
import { graphWireEndpointInset } from "../priv-app/com.system.dynarouter.ui/graph-editor.js";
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
  assert.match(source, /this\.#safelyAddNode\(definition, \{[\s\S]*?\}, context\.graph\)/);
  assert.match(source, /const renderedContext = \[\.\.\.this\.contexts\]\.find/);
});

test("graph port anchors use the SVG screen matrix shared with the node scene", () => {
  assert.match(source, /svg\?\.getScreenCTM\?\.\(\)/);
  assert.match(source, /point\.matrixTransform\(matrix\.inverse\(\)\)/);
  assert.match(source, /this\.#localPoint\(context,[\s\S]*?rect\.left \+ rect\.width \/ 2/);
});

test("adding a node is transactional and reports failures without destroying the editor", () => {
  assert.match(source, /#safelyAddNode\(definition, position = null, explicitGraph = null\)/);
  assert.match(source, /const snapshot = clone\(this\.graph\)/);
  assert.match(source, /this\.graph = normalizeGraph\(snapshot\)/);
  assert.match(source, /this\.onError\(error\)/);
  assert.match(entrySource, /onError: error => \{/);
  assert.match(entrySource, /Не удалось добавить узел/);
});

test("mobile pointer cancellation only ends the gesture owned by that pointer", () => {
  assert.match(source, /pointercancel", event => this\.#cancelInteraction\(event\)/);
  assert.match(source, /lostpointercapture", event => this\.#cancelInteraction\(event\)/);
  assert.match(source, /if \(event && activePointerId !== null && event\.pointerId !== activePointerId\) return/);
  assert.match(styles, /\.graph-port::before[^}]*width:32px;\s*height:32px/);
  assert.match(styles, /#graph-canvas[\s\S]*?\.system-editor-field__viewport[^}]*touch-action:none/);
  assert.match(styles, /\.graph-wires, \.graph-edge-hit \{ touch-action:none; \}/);
});

test("camera movement redraws SVG wires in the same frame as the scene transform", () => {
  assert.match(source, /onViewportChange: \(\) => this\.#renderWires\(\)/);
  const nestedCameraCallback = source.match(/onViewportChange: current => \{([\s\S]*?)\n      \},\n      isSpacePressed/)?.[1] || "";
  assert.match(nestedCameraCallback, /this\.#renderWires\(\)/);
  assert.match(nestedCameraCallback, /Camera transforms are applied in requestAnimationFrame/);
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

test("root and nested graphs obtain isolated cameras from the system Design EditorField API", () => {
  assert.match(entrySource, /core\.design\.createEditorField\(options, session\)/);
  assert.match(entrySource, /fieldMount: canvas/);
  assert.match(source, /this\.rootField = this\.createEditorField\(/);
  assert.match(source, /const fieldHandle = this\.createEditorField\(/);
  assert.doesNotMatch(source, /new EditorFieldCamera/);
  assert.doesNotMatch(entrySource, /createEditorFieldElement/);
  assert.match(source, /inner\.append\(childContext\.field\)/);
  assert.match(fieldSource, /data-editor-field-viewport/);
  assert.match(fieldSource, /data-editor-field-extent/);
  assert.match(fieldSource, /data-editor-field-scene/);
});

test("Graph Editor idempotently binds every field through the host-owned camera registry", () => {
  assert.match(entrySource, /core\.design\.createEditorField\(options, session\)/);
  assert.match(entrySource, /core\.design\.attachEditorField\(created\?\.element \|\| created, options, session\)/);
  assert.match(entrySource, /handle\?\.camera/);
  assert.match(entrySource, /handle\.camera\.setContentSize/);
  assert.doesNotMatch(source, /new EditorFieldCamera/);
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
  assert.match(fieldSource, /Math\.exp\(clamp\(-delta \* rate, -4, 4\)\)/);
  assert.match(fieldSource, /event\.ctrlKey \|\| event\.metaKey/);
  assert.match(fieldSource, /event\.shiftKey/);
  assert.match(fieldSource, /this\.viewport\.scrollTop \+= deltaY/);
  assert.match(fieldSource, /this\.viewport\.scrollLeft \+= horizontalDelta/);
  assert.match(fieldSource, /zoomBy\(editorFieldWheelZoomFactor\(deltaY\)/);
  assert.match(fieldSource, /isMousePan = event\.button === 0 \|\| event\.button === 1/);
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


test("application Toolbox updates are refreshed on editor focus without replacing the graph", () => {
  assert.match(source, /refreshToolboxDefinitions\(definitions\)/);
  assert.match(source, /this\.toolboxAbort\.abort\(\)/);
  assert.match(source, /this\.\#renderToolbox\(\{ searchQuery: previousSearch, expandedCategories \}\)/);
  assert.match(entrySource, /window\.addEventListener\("focus", refreshToolboxOnReturn/);
  assert.match(entrySource, /editor\?\.refreshToolboxDefinitions\(composeToolboxDefinitions\(latest\)\)/);
  assert.match(entrySource, /const composeToolboxDefinitions = customNodes => \[/);
  assert.match(entrySource, /\.\.\.nodeCatalog\.nodes/);
  assert.doesNotMatch(entrySource, /refreshToolboxOnReturn[\s\S]{0,500}installEditor\(currentGraph\)/);
});


test("wire hit paths are marked interactive so EditorField does not capture them for background pan", () => {
  assert.ok(source.includes('"data-editor-field-interactive": "true"'));
});

test("wire overlay hit-testing resolves an obscured output port through its owning graph node", () => {
  assert.match(source, /pointTargets\.map\(target => target\.closest\?\.\("\.graph-port-output"\)\)/);
  assert.match(source, /const outputNodeElement = outputHandle\.closest\?\.\("\.graph-node"\) \|\| nodeElement/);
  assert.match(source, /const context = this\.nodeContexts\.get\(outputNodeElement\)/);
});

test("connections are selectable and deletable without deleting them on the first click", () => {
  assert.match(source, /path\.graph-edge-hit\[data-edge-index\]/);
  assert.match(source, /this\.selectEdge\(edge, context\.graph\)/);
  assert.match(source, /removeSelectedEdge\(\)/);
  assert.match(source, /key === "delete" \|\| key === "backspace"/);
  assert.match(source, /Удалить соединение/);
  assert.doesNotMatch(source, /edges\.splice\(index, 1\);\s*this\.#changed\(\);/);
});

test("connections render above node surfaces with a wide transparent hit stroke and clear port endpoints", () => {
  assert.match(styles, /\.graph-wires \{ z-index:3; pointer-events:none; \}/);
  assert.match(styles, /\.graph-edge-hit \{[^}]*stroke-width:16[^}]*pointer-events:stroke/);
  assert.match(styles, /\.graph-node-layer\.has-dragging-node \{ z-index:4; \}/);
  assert.match(source, /graphWireEndpointInset\(matrix, context\.zoom \|\| 1, from\.screenRadiusX/);
  assert.match(source, /screenRadiusX: Math\.max\(0, rect\.width \/ 2\)/);
  assert.equal(graphWireEndpointInset({ a: 2, b: 0 }), 3.5);
  assert.equal(graphWireEndpointInset({ a: 0.5, b: 0 }), 14);
  assert.equal(graphWireEndpointInset(null, 2), 3.5);
  assert.equal(graphWireEndpointInset({ a: 2, b: 0 }, 1, 10), 5);
  assert.match(source, /class: "graph-edge " \+ edgeClass \+ \(selected \? " is-selected" : ""\)/);
  assert.match(source, /visible\.style\.pointerEvents = "none"/);
  assert.match(source, /event\.target\.closest\?\.\("path\.graph-edge-hit\[data-edge-index\]"\)/);
});


test("the SVG wire plane does not swallow node/port events; only dedicated edge strokes are interactive", () => {
  assert.match(fieldSource, /transformOrigin: "0 0", pointerEvents: "none"/);
  assert.match(styles, /\.graph-wires \{ z-index:3; pointer-events:none; \}/);
  assert.match(styles, /\.graph-edge-hit \{[^}]*pointer-events:stroke/);
  assert.match(styles, /\.graph-edge \{[^}]*pointer-events:none/);
});
