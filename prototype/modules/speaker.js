export class WebAudioSpeaker {
  #context;
  #sampleRate;
  #nextStartAt = 0;
  #sources = new Set();
  #closed = false;
  #epoch = 0;
  #maxAheadSeconds;

  constructor({ AudioContextCtor = globalThis.AudioContext, sampleRate = 48000, maxAheadSeconds = 0.12 } = {}) {
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 ||
        !Number.isFinite(maxAheadSeconds) || maxAheadSeconds < 0.02 || maxAheadSeconds > 0.5) {
      throw new TypeError("Invalid speaker timing configuration");
    }
    this.AudioContextCtor = AudioContextCtor;
    this.#sampleRate = sampleRate;
    this.#maxAheadSeconds = maxAheadSeconds;
  }

  // Bound accepted-but-not-yet-heard audio. This prevents a caller from
  // pre-queuing seconds of output that would survive a later grant revoke.
  async process(frame, { authorize = null } = {}) {
    if (this.#closed) throw Object.assign(new Error("Audio output is closed"), { code: "ESTALE" });
    if (!(frame?.samples instanceof Float32Array) || frame.samples.length > 4096) {
      throw Object.assign(new TypeError("Speaker expects 0..4096 Float32 samples"), { code: "EINVAL" });
    }
    const epoch = this.#epoch;
    const assertActive = () => {
      if (this.#closed) throw Object.assign(new Error("Audio output is closed"), { code: "ESTALE" });
      if (epoch !== this.#epoch) throw Object.assign(new Error("Audio route was stopped"), { code: "ECANCELED" });
      if (typeof authorize === "function" && authorize() !== true) {
        throw Object.assign(new Error("Audio output permission is no longer granted"), { code: "EACCES" });
      }
    };
    assertActive();
    if (frame.samples.length === 0) {
      return { accepted: 0, output: "speaker", sampleRate: this.#sampleRate, scheduledAt: null };
    }
    if (!this.AudioContextCtor) return { accepted: frame.samples.length, output: "mock-unavailable" };
    this.#context ||= new this.AudioContextCtor({ sampleRate: this.#sampleRate });
    if (this.#context.state === "suspended") await this.#context.resume();
    assertActive();
    if (this.#context.state !== "running") {
      throw Object.assign(new Error("Browser audio output is not running"), { code: "EAGAIN" });
    }

    const duration = frame.samples.length / this.#sampleRate;
    while (true) {
      assertActive();
      const now = this.#context.currentTime;
      const queuedAhead = Math.max(0, this.#nextStartAt - now);
      const remaining = queuedAhead + duration - this.#maxAheadSeconds;
      if (remaining <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.max(1, Math.min(20, remaining * 1000))));
    }
    assertActive();

    const buffer = this.#context.createBuffer(1, frame.samples.length, this.#sampleRate);
    buffer.copyToChannel(frame.samples, 0);
    const source = this.#context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#context.destination);
    this.#sources.add(source);
    source.onended = () => {
      this.#sources.delete(source);
      try { source.disconnect(); } catch {}
    };
    const startAt = Math.max(this.#context.currentTime, this.#nextStartAt);
    this.#nextStartAt = startAt + duration;
    source.start(startAt);
    return {
      accepted: frame.samples.length,
      output: "speaker",
      sampleRate: this.#sampleRate,
      scheduledAt: startAt
    };
  }

  // Called synchronously when the applied speaker route is disconnected or the
  // Kernel provider is replaced. Stop all already scheduled buffers as well.
  stop() {
    this.#epoch += 1;
    const stopped = this.#sources.size;
    for (const source of this.#sources) {
      try { source.stop(); } catch {}
      try { source.disconnect(); } catch {}
    }
    this.#sources.clear();
    this.#nextStartAt = 0;
    return stopped;
  }

  async close() {
    if (this.#closed) return false;
    this.#closed = true;
    this.stop();
    if (this.#context && this.#context.state !== "closed") await this.#context.close();
    this.#context = null;
    return true;
  }
}
