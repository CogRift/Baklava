import { isDataTypeAssignable } from "./graph-types.js";

/**
 * Validate one proposed wire. Array<T> is a payload type; cardinality= many
 * means multiple independent wires and is not inferred from that payload.
 */
export function validateDrawflowConnection(source, target, outputClass, inputClass) {
  const outputIndex = Number(String(outputClass).replace("output_", "")) - 1;
  const inputIndex = Number(String(inputClass).replace("input_", "")) - 1;
  const outputPort = source?.data?.outputs?.[outputIndex];
  const inputPort = target?.data?.inputs?.[inputIndex];
  if (!outputPort || !inputPort) return { valid: false, reason: "port_not_found" };

  const outputChannel = outputPort.channel || "data";
  const inputChannel = inputPort.channel || "data";
  if (outputChannel !== inputChannel) return { valid: false, reason: "channel_mismatch" };

  if (outputChannel === "execution") {
    if (outputPort.type !== "ExecutionSignal" || inputPort.type !== "ExecutionSignal") {
      return { valid: false, reason: "invalid_execution_signal" };
    }
  } else if (!isDataTypeAssignable(outputPort.type, inputPort.type)) {
    return {
      valid: false,
      reason: "type_mismatch",
      outputType: outputPort.type,
      inputType: inputPort.type
    };
  }

  const inputConnections = target?.inputs?.[inputClass]?.connections || [];
  if (inputPort.cardinality !== "many" && inputConnections.length > 1) {
    return { valid: false, reason: "input_already_connected" };
  }
  return {
    valid: true,
    type: outputPort.type,
    channel: outputChannel,
    cardinality: inputPort.cardinality || "one",
    payloadShape: outputPort.type.startsWith("Array<") ? "array" :
      outputPort.type.startsWith("KeyValueObject<") ? "object" : "single"
  };
}
