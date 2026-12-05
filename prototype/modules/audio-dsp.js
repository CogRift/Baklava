const clamp = (value, min, max, fallback) =>
  Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback;

function copyFrame(frame) {
  if (!(frame?.samples instanceof Float32Array) ||
      frame.samples.length < 1 || frame.samples.length > 4096) {
    throw Object.assign(new TypeError("Audio processor expects 1..4096 Float32 samples"), { code: "EINVAL" });
  }
  return new Float32Array(frame.samples);
}

export class AudioProcessor {
  process(frame) {
    const samples = copyFrame(frame);
    switch (frame.action) {
      case "gain": {
        const gain = clamp(frame.gain, 0, 4, 1);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.max(-1, Math.min(1, samples[i] * gain));
        break;
      }
      case "soft-clip": {
        const drive = clamp(frame.drive, 0.1, 24, 3);
        const normalizer = Math.tanh(drive);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.tanh(samples[i] * drive) / normalizer;
        break;
      }
      case "hard-clip": {
        const threshold = clamp(frame.threshold, 0.05, 1, 0.7);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.max(-threshold, Math.min(threshold, samples[i]));
        break;
      }
      case "bitcrush": {
        const bits = Math.round(clamp(frame.bits, 2, 16, 8));
        const levels = Math.pow(2, bits - 1) - 1;
        for (let i = 0; i < samples.length; i++) samples[i] = Math.round(samples[i] * levels) / levels;
        break;
      }
      case "tremolo": {
        const depth = clamp(frame.depth, 0, 1, 0.5);
        const rateHz = clamp(frame.rateHz, 0.1, 20, 4);
        const phase = clamp(frame.phase, 0, Math.PI * 2, 0);
        for (let i = 0; i < samples.length; i++) {
          const lfo = 0.5 + 0.5 * Math.sin((i / 48000) * Math.PI * 2 * rateHz + phase);
          samples[i] *= 1 - depth + depth * lfo;
        }
        break;
      }
      case "invert":
        for (let i = 0; i < samples.length; i++) samples[i] = -samples[i];
        break;
      default:
        throw Object.assign(new Error("Unknown audio effect: " + String(frame.action)), { code: "EINVAL" });
    }
    return samples;
  }
}
