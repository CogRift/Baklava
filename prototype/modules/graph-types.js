const GENERIC_PATTERN = /^([A-Za-z][A-Za-z0-9]*)<(.+)>$/;

function splitGenericArguments(source) {
  const values = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "<") depth++;
    else if (char === ">") depth--;
    else if (char === "," && depth === 0) {
      values.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  values.push(source.slice(start).trim());
  return values;
}

export function parseDataType(reference) {
  if (typeof reference === "object" && reference !== null) {
    if (typeof reference.name !== "string") throw new TypeError("Data type object needs a name");
    return { name: reference.name, args: (reference.args || []).map(parseDataType) };
  }
  if (typeof reference !== "string" || !/^[A-Za-z][A-Za-z0-9_]*(?:<.*>)?$/.test(reference)) {
    throw new TypeError("Invalid data type reference: " + String(reference));
  }
  const match = GENERIC_PATTERN.exec(reference);
  if (!match) return { name: reference, args: [] };
  return {
    name: match[1],
    args: splitGenericArguments(match[2]).map(parseDataType)
  };
}

export function formatDataType(reference) {
  const type = typeof reference === "string" ? parseDataType(reference) : reference;
  return type.name + (type.args?.length
    ? "<" + type.args.map(formatDataType).join(",") + ">"
    : "");
}

export function isDataTypeAssignable(outputReference, inputReference) {
  let output;
  let input;
  try {
    output = parseDataType(outputReference);
    input = parseDataType(inputReference);
  } catch {
    return false;
  }
  if (input.name === "Any" && input.args.length === 0) return true;
  if (formatDataType(output) === formatDataType(input)) return true;
  if (output.name !== input.name || output.args.length !== input.args.length) return false;
  return output.args.every((argument, index) =>
    isDataTypeAssignable(argument, input.args[index])
  );
}

export function inferValueType(value) {
  if (value === null) return "Value<Null>";
  if (typeof value === "boolean") return "Value<Boolean>";
  if (typeof value === "number") return "Value<Number>";
  if (typeof value === "string") return "Value<String>";
  if (Array.isArray(value)) {
    const itemTypes = [...new Set(value.map(item => inferValueType(item)))];
    const itemType = itemTypes.length === 0 ? "Value<Any>" :
      itemTypes.length === 1 ? itemTypes[0] : "Value<Any>";
    return "Array<" + itemType + ">";
  }
  if (value && typeof value === "object") {
    return "KeyValueObject<Key<String>,Value<Any>>";
  }
  return "Value<Any>";
}

export function isArrayDataType(reference) {
  try {
    return parseDataType(reference).name === "Array";
  } catch {
    return false;
  }
}

export function getValueDataType(reference) {
  try {
    const type = parseDataType(reference);
    if (["Value", "Key"].includes(type.name) && type.args.length === 1) {
      return formatDataType(type.args[0]);
    }
    return formatDataType(type);
  } catch {
    return "Any";
  }
}

export function makeValueType(inner = "Any") {
  return "Value<" + formatDataType(inner) + ">";
}
export function makeKeyType(inner = "Any") {
  return "Key<" + formatDataType(inner) + ">";
}
export function makeObjectType(key = "Any", value = "Any") {
  return "KeyValueObject<" + makeKeyType(key) + "," + makeValueType(value) + ">";
}
export function makeArrayType(item = "Value<Any>") {
  return "Array<" + formatDataType(item) + ">";
}
