export class WebAudioSpeaker {
  #context;
  #sampleRate;

  constructor({ AudioContextCtor = globalThis.AudioContext, sampleRate = 48000 } = {}) {
    this.AudioContextCtor = AudioContextCtor;
    this.#sampleRate = sampleRate;
  }

  // Play a routed Float32Array frame; the caller must invoke this after a user gesture.
  async process(frame) {
    if (!(frame?.samples instanceof Float32Array)) throw new TypeError("Speaker expects Float32Array samples");
    if (!this.AudioContextCtor) return { accepted: frame.samples.length, output: "mock-unavailable" };
    this.#context ||= new this.AudioContextCtor({ sampleRate: this.#sampleRate });
    if (this.#context.state === "suspended") await this.#context.resume();
    const buffer = this.#context.createBuffer(1, frame.samples.length, this.#sampleRate);
    buffer.copyToChannel(frame.samples, 0);
    const source = this.#context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#context.destination);
    source.start();
    return { accepted: frame.samples.length, output: "speaker" };
  }

  close() {
    return this.#context?.close();
  }
}
