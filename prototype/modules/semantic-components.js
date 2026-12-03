function node(component, props = {}, children = []) {
  return Object.freeze({
    kind: "component",
    component,
    props: Object.freeze({ ...props }),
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

export function Divider() {
  return node("Divider");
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

/** MD3 modal surface; children are semantic components rendered by ui.design. */
export function Dialog(props = {}, children = []) {
  return node("Dialog", {
    title: String(props.title ?? "Dialog"),
    body: String(props.body ?? ""),
    containerToken: "md.sys.color.surface",
    contentToken: "md.sys.color.onSurface"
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
