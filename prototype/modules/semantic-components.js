function node(component, props = {}, children = []) {
  // Optional semantic props are omitted at the IPC boundary instead of leaking
  // JavaScript `undefined` into the Kernel's strict JSON render-object contract.
  const dataProps = Object.fromEntries(
    Object.entries(props).filter(([, value]) => value !== undefined)
  );
  return Object.freeze({
    kind: "component",
    component,
    props: Object.freeze(dataProps),
    children: Object.freeze(children)
  });
}

/** MD3 Button. Actions are plain identifiers handled by the owning system app. */
export function Button(props = {}) {
  return node("Button", {
    label: String(props.label ?? "Button"),
    variant: props.variant ?? "filled",
    colorToken: props.colorToken ?? "md.sys.color.primary",
    onColorToken: props.onColorToken ?? "md.sys.color.onPrimary",
    action: props.action,
    appId: props.appId,
    anchorId: props.anchorId,
    disabled: props.disabled === true
  });
}

export function Text(props = {}) {
  return node("Text", {
    value: String(props.value ?? ""),
    tone: props.tone ?? "normal",
    size: props.size ?? "body"
  });
}

export function CodeBlock(props = {}) {
  return node("CodeBlock", {
    value: String(props.value ?? ""),
    label: String(props.label ?? "Output"),
    tone: props.tone ?? "normal"
  });
}

export function Divider() {
  return node("Divider");
}

/** Accessible popup menu. Use core.ux.openMenu() and provide an anchorId from a Button. */
export function Menu(props = {}, children = []) {
  if (!Array.isArray(children) || children.length < 1 || children.length > 64) {
    throw new TypeError("Menu requires 1–64 semantic menu items");
  }
  return node("Menu", {
    label: String(props.label ?? "Actions"),
    minWidth: Math.max(160, Math.min(360, Number(props.minWidth) || 220))
  }, children);
}

/** A keyboard-navigable action inside a system-owned Menu. */
export function MenuItem(props = {}) {
  const action = String(props.action ?? "");
  if (!/^[a-zA-Z][a-zA-Z0-9._:-]{0,95}$/.test(action)) {
    throw new TypeError("MenuItem requires a valid action identifier");
  }
  return node("MenuItem", {
    label: String(props.label ?? ""),
    action,
    appId: props.appId,
    shortcut: props.shortcut ? String(props.shortcut).slice(0, 32) : "",
    disabled: props.disabled === true,
    destructive: props.destructive === true
  });
}

export function MenuDivider() {
  return node("MenuDivider");
}

/** Native select rendered with MD3 surface and outline tokens. */
export function Select(props = {}) {
  const options = Array.isArray(props.options) ? props.options.map(item =>
    typeof item === "string" ? { value: item, label: item } : {
      value: String(item.value ?? item.id ?? ""),
      label: String(item.label ?? item.value ?? item.id ?? "")
    }
  ) : [];
  return node("Select", {
    label: String(props.label ?? "Select"),
    value: String(props.value ?? options[0]?.value ?? ""),
    fieldKey: props.fieldKey,
    anchorId: props.anchorId,
    disabled: props.disabled === true,
    options
  });
}

/** System Design API vertical fader, rendered and event-routed by the trusted renderer. */
export function VerticalSlider(props = {}) {
  const min = Number(props.min ?? 0), max = Number(props.max ?? 1);
  const step = Number(props.step ?? 0.01), value = Number(props.value ?? max);
  if (![min, max, step, value].every(Number.isFinite) || max <= min || step <= 0 ||
      value < min || value > max || typeof props.fieldKey !== "string" ||
      !/^[a-zA-Z0-9._:-]{1,128}$/.test(props.fieldKey)) {
    throw new RangeError("VerticalSlider requires a valid range, value and fieldKey");
  }
  return node("VerticalSlider", {
    label: String(props.label ?? "Volume"), value, min, max, step,
    fieldKey: props.fieldKey, disabled: props.disabled === true
  });
}

export function SegmentedControl(props = {}) {
  const options = Array.isArray(props.options) ? props.options.map(item =>
    typeof item === "string" ? { value: item, label: item } : {
      value: String(item.value ?? ""),
      label: String(item.label ?? item.value ?? "")
    }
  ) : [];
  if (!options.length || options.length > 8) throw new RangeError("SegmentedControl requires 1–8 options");
  return node("SegmentedControl", {
    label: String(props.label ?? "Select mode"),
    value: String(props.value ?? options[0].value),
    fieldKey: props.fieldKey,
    disabled: props.disabled === true,
    options
  });
}

/**
 * System Design API: a bounded N-position switch. The renderer owns the shared
 * track/indicator; callers provide only the stable option values and labels.
 */
export function NSwitch(props = {}) {
  const options = Array.isArray(props.options) ? props.options.map(item =>
    typeof item === "string" ? { value: item, label: item, disabled: false } : {
      value: String(item.value ?? ""),
      label: String(item.label ?? item.value ?? ""),
      disabled: item.disabled === true
    }
  ) : [];
  if (options.length < 2 || options.length > 12 ||
      options.some(item => !item.value || item.value.length > 64 || !item.label || item.label.length > 80) ||
      new Set(options.map(item => item.value)).size !== options.length) {
    throw new RangeError("NSwitch requires 2–12 unique, labeled options");
  }
  const value = String(props.value ?? options[0].value);
  if (!options.some(item => item.value === value)) {
    throw new RangeError("NSwitch value must match one of its options");
  }
  return node("NSwitch", {
    label: String(props.label ?? "Select value"),
    value,
    fieldKey: props.fieldKey,
    appId: props.appId,
    disabled: props.disabled === true,
    options
  });
}

export function Row(children = []) {
  if (!Array.isArray(children)) throw new TypeError("Row children must be an array");
  return node("Row", {}, children);
}

/** Create a semantic Card node. */
export function Card(props = {}, children = []) {
  return node("Card", {
    title: String(props.title ?? "Card"),
    subtitle: String(props.subtitle ?? ""),
    body: String(props.body ?? ""),
    containerToken: "md.sys.color.surfaceContainer",
    contentToken: "md.sys.color.onSurface",
    expand: props.expand === true
  }, children);
}

/** Create a semantic TextField node. */
export function TextField(props = {}) {
  return node("TextField", {
    label: String(props.label ?? "Text field"),
    value: String(props.value ?? ""),
    inputType: props.inputType ?? "text",
    token: "md.sys.color.outline",
    textToken: "md.sys.color.onSurface",
    fieldKey: props.fieldKey
  });
}

/**
 * System Design API anchored confirmation surface. The UI pipeline positions
 * this semantic dialog against the matching Button anchor and morphs it from
 * that control; applications do not create or position their own modal DOM.
 */
export function AnchoredDialog(props = {}, children = []) {
  const anchorId = String(props.anchorId ?? "");
  if (!anchorId || anchorId.length > 160) {
    throw new TypeError("AnchoredDialog requires a stable anchorId");
  }
  if (!Array.isArray(children)) throw new TypeError("AnchoredDialog children must be an array");
  return node("AnchoredDialog", {
    anchorId,
    title: String(props.title ?? "Confirm action"),
    body: String(props.body ?? ""),
    placement: ["auto", "above", "below"].includes(props.placement) ? props.placement : "auto",
    dismissOnOutside: props.dismissOnOutside !== false,
    containerToken: "md.sys.color.surfaceContainerHigh",
    contentToken: "md.sys.color.onSurface"
  }, children);
}

/**
 * System modal dialog. It is a semantic surface, not an app-created DOM overlay;
 * open it with `core.ux.openDialog()` or embed it in `core.ux.openPopup()`.
 */
export function Dialog(props = {}, children = []) {
  if (!Array.isArray(children)) throw new TypeError("Dialog children must be an array");
  return node("Dialog", {
    title: String(props.title ?? "Dialog"),
    body: String(props.body ?? ""),
    dismissOnOutside: props.dismissOnOutside !== false,
    dismissOnEscape: props.dismissOnEscape !== false,
    alert: props.alert === true,
    containerToken: "md.sys.color.surfaceContainerHigh",
    contentToken: "md.sys.color.onSurface"
  }, children);
}

/**
 * Popup container supplied by the system Design API. Popup instances may be
 * nested by passing a parent popup handle to `core.ux.openPopup()`.
 */
export function Popup(props = {}, children = []) {
  if (!Array.isArray(children)) throw new TypeError("Popup children must be an array");
  return node("Popup", {
    label: String(props.label ?? "Popup"),
    modal: props.modal !== false,
    placement: ["center", "top", "bottom"].includes(props.placement) ? props.placement : "center"
  }, children);
}

export function TopAppBar(props = {}) {
  return node("TopAppBar", {
    title: String(props.title ?? "Application"),
    containerToken: "md.sys.color.surfaceContainer",
    contentToken: "md.sys.color.onSurface"
  });
}

export function Column(children = []) {
  if (!Array.isArray(children)) throw new TypeError("Column children must be an array");
  return node("Column", {}, children);
}

/** System-owned, reusable graph/editor workspace with an isolated camera and viewport. */
export function EditorField(props = {}, children = []) {
  const variant = props.variant === "nested" ? "nested" : "graph";
  if (!Array.isArray(children)) throw new TypeError("EditorField children must be an array");
  const minZoom = Number(props.minZoom ?? 0.1);
  const maxZoom = Number(props.maxZoom ?? 4);
  const initialZoom = Number(props.initialZoom ?? 1);
  const gridSize = Number(props.gridSize ?? (variant === "nested" ? 18 : 22));
  if (!Number.isFinite(minZoom) || minZoom < 0.05 || minZoom > 1 ||
      !Number.isFinite(maxZoom) || maxZoom < 1 || maxZoom > 16 || maxZoom < minZoom ||
      !Number.isFinite(initialZoom) || initialZoom < minZoom || initialZoom > maxZoom ||
      !Number.isFinite(gridSize) || gridSize < 4 || gridSize > 256) {
    throw new RangeError("EditorField camera settings are outside supported limits");
  }
  return node("EditorField", {
    label: String(props.label ?? (variant === "nested" ? "Вложенный граф" : "Рабочая область графа")),
    variant,
    minZoom,
    maxZoom,
    initialZoom,
    gridSize
  }, children);
}

/** Showcase exercises the semantic nodes through the same MD3 Router path. */
export function createDesignShowcase(seed = "#6750a4") {
  return Column([
    TopAppBar({ title: "Expressive design system" }),
    Card({
      title: "Adaptive surface",
      subtitle: "Shared element card",
      body: "This semantic Card expands into a Dialog.",
      expand: true
    }),
    Button({ label: "Primary action", variant: "filled" }),
    Button({ label: "Tonal action", variant: "tonal" }),
    TextField({ label: "Seed color", value: seed, inputType: "text" }),
    Divider(),
    Text({ value: "Dialog and selection controls", tone: "muted" }),
    Select({ label: "Example", options: ["One", "Two"] })
  ]);
}
