const CHANNELS = new Set(["media", "notification", "alarm"]);
const clamp = value => Math.max(0, Math.min(1, Number(value)));

export class AudioMixer {
  #speaker;
  #appVolumes = new Map();
  #channelVolumes = new Map([["media", 1], ["notification", 1], ["alarm", 1]]);
  #active = new Map();
  #listeners = new Set();
  #now;
  #retentionMs;
  #onChange;

  constructor({ speaker, now = () => Date.now(), retentionMs = 60000, initialState = null, onChange = null } = {}) {
    if (!speaker || typeof speaker.process !== "function" ||
        !Number.isSafeInteger(retentionMs) || retentionMs < 1000 || retentionMs > 300000) {
      throw new TypeError("AudioMixer requires a speaker and a bounded activity retention window");
    }
    this.#speaker = speaker;
    this.#now = now;
    this.#retentionMs = retentionMs;
    this.#onChange = typeof onChange === "function" ? onChange : null;
    for (const [category, value] of Object.entries(initialState?.channels || {})) {
      if (CHANNELS.has(category) && Number.isFinite(Number(value))) this.#channelVolumes.set(category, clamp(value));
    }
    for (const [appId, value] of Object.entries(initialState?.applications || {})) {
      if (/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(appId) && Number.isFinite(Number(value))) {
        this.#appVolumes.set(appId, clamp(value));
      }
    }
  }

  async process(frame, context = {}) {
    const session = context.session;
    const appId = String(session?.appId || "");
    if (!appId) throw Object.assign(new Error("Audio stream has no authenticated application identity"), { code: "EACCES" });
    if (!(frame?.samples instanceof Float32Array) || frame.samples.length > 4096 ||
        (frame.sampleRate !== undefined && frame.sampleRate !== 48000) ||
        frame.samples.some(value => !Number.isFinite(value))) {
      throw Object.assign(new Error("Audio mixer expects a bounded finite 48 kHz Float32 frame"), { code: "EINVAL" });
    }
    const category = frame?.category ?? "media";
    if (!CHANNELS.has(category)) throw Object.assign(new Error("Unknown audio category"), { code: "EINVAL" });
    if (category !== "media" && session?.processRole !== "app-container" &&
        session?.processRole !== "application-worker") {
      // System-generated alarms/notifications are still routed by the Kernel;
      // callers cannot claim a more privileged process identity.
    }
    if (typeof context.authorize === "function" && context.authorize(category) !== true) {
      throw Object.assign(new Error("Audio category permission is not granted"), { code: "EACCES" });
    }
    const appGain = category === "media" ? (this.#appVolumes.get(appId) ?? 1) : 1;
    const channelGain = this.#channelVolumes.get(category) ?? 1;
    const samples = new Float32Array(frame.samples);
    const gain = appGain * channelGain;
    if (gain <= 0) samples.fill(0);
    else for (let i = 0; i < samples.length; i++) samples[i] = Math.max(-1, Math.min(1, samples[i] * gain));
    const result = await this.#speaker.process({ samples, sampleRate: frame.sampleRate }, {
      authorize: () => typeof context.authorize === "function" ? context.authorize(category) : true
    });
    if (samples.length === 0) return { ...result, appId, category, gain };
    if (category === "media") this.#active.set(appId, {
      appId, category, lastPlayedAt: this.#now(),
      expiresAt: this.#now() + this.#retentionMs,
      volume: appGain
    });
    this.#emit();
    return { ...result, appId, category, gain };
  }

  setAppVolume(appId, value) {
    if (typeof appId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(appId)) {
      throw Object.assign(new Error("Invalid application ID"), { code: "EINVAL" });
    }
    const volume = clamp(value);
    if (!Number.isFinite(volume)) throw Object.assign(new Error("Invalid application volume"), { code: "EINVAL" });
    this.#appVolumes.set(appId, volume);
    this.#emit();
    return { appId, volume };
  }

  setChannelVolume(category, value) {
    if (!CHANNELS.has(category)) throw Object.assign(new Error("Unknown audio category"), { code: "EINVAL" });
    const volume = clamp(value);
    if (!Number.isFinite(volume)) throw Object.assign(new Error("Invalid channel volume"), { code: "EINVAL" });
    this.#channelVolumes.set(category, volume);
    this.#emit();
    return { category, volume };
  }

  snapshot() {
    const now = this.#now();
    for (const [appId, item] of this.#active) if (item.expiresAt <= now) this.#active.delete(appId);
    return {
      retentionMs: this.#retentionMs,
      channels: Object.fromEntries(this.#channelVolumes),
      applications: [...this.#active.values()].map(item => ({
        ...item, volume: this.#appVolumes.get(item.appId) ?? 1,
        remainingMs: Math.max(0, item.expiresAt - now)
      })).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
    };
  }

  settings() {
    return {
      channels: Object.fromEntries(this.#channelVolumes),
      applications: Object.fromEntries(this.#appVolumes)
    };
  }

  subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("Audio mixer listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit() {
    try { this.#onChange?.(this.settings()); } catch {}
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) {
      try { listener(snapshot); } catch {}
    }
  }
}
