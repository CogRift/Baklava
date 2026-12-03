function processFrame(kind, options, frame) {
  if (kind === "identity") return frame;
  if (kind !== "gain") throw new Error("Unsupported handler type: " + kind);
  const gain = Number(options?.gain ?? 1);
  if (!Number.isFinite(gain) || gain < 0 || gain > 2) throw new Error("Invalid gain");
  if (!(frame?.samples instanceof Float32Array)) throw new Error("Expected Float32Array samples");
  const samples = new Float32Array(frame.samples.length);
  for (let i = 0; i < frame.samples.length; i++) samples[i] = frame.samples[i] * gain;
  return { ...frame, samples };
}

self.onmessage = event => {
  const { id, kind, options, frame } = event.data || {};
  try {
    const result = processFrame(kind, options, frame);
    const transfer = result?.samples instanceof Float32Array ? [result.samples.buffer] : [];
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (error) {
    self.postMessage({ id, ok: false, error: error?.message || "handler failure" });
  }
};
