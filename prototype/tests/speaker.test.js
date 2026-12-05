import test from "node:test";
import assert from "node:assert/strict";
import { WebAudioSpeaker } from "../modules/speaker.js";

function fakeAudioContext() {
  const sources = [];
  const context = {
    state: "running",
    currentTime: 0,
    destination: {},
    async resume() { this.state = "running"; },
    createBuffer(_channels, length, sampleRate) {
      return { length, sampleRate, copyToChannel(samples) { this.samples = new Float32Array(samples); } };
    },
    createBufferSource() {
      const source = {
        stopped: false, disconnected: false,
        connect() {},
        start(at) { this.startedAt = at; },
        stop() { this.stopped = true; },
        disconnect() { this.disconnected = true; }
      };
      sources.push(source);
      return source;
    },
    async close() { this.state = "closed"; }
  };
  return { context, sources };
}

test("an empty PCM frame is a valid silent no-op and does not create an AudioContext", async () => {
  let contextCreated = false;
  const speaker = new WebAudioSpeaker({
    AudioContextCtor: function AudioContext() {
      contextCreated = true;
      throw new Error("empty audio must not open the device");
    }
  });
  const result = await speaker.process({ samples: new Float32Array(0), sampleRate: 48000 });
  assert.equal(result.accepted, 0);
  assert.equal(result.output, "speaker");
  assert.equal(contextCreated, false);
  await speaker.close();
});

test("Kernel speaker stops all playing and queued sources immediately on route disconnect", async () => {
  const fake = fakeAudioContext();
  const speaker = new WebAudioSpeaker({ AudioContextCtor: function AudioContext() { return fake.context; } });
  const frame = { samples: new Float32Array(4096), sampleRate: 48000 };
  await speaker.process(frame);
  assert.equal(fake.sources.length, 1);
  assert.equal(fake.sources[0].stopped, false);
  assert.equal(speaker.stop(), 1);
  assert.equal(fake.sources[0].stopped, true);
  assert.equal(fake.sources[0].disconnected, true);
  assert.equal(speaker.stop(), 0);
  await speaker.close();
});

test("Kernel speaker aborts a pending frame when the applied route is disconnected", async () => {
  const fake = fakeAudioContext();
  const speaker = new WebAudioSpeaker({ AudioContextCtor: function AudioContext() { return fake.context; } });
  const frame = { samples: new Float32Array(4096), sampleRate: 48000 };
  await speaker.process(frame);
  const pending = speaker.process(frame);
  setTimeout(() => speaker.stop(), 5);
  await assert.rejects(pending, error => error.code === "ECANCELED");
  assert.equal(fake.sources.length, 1, "the waiting frame must not create another AudioBufferSource");
  await speaker.close();
});

test("Kernel speaker rechecks the caller's live grant while waiting to schedule audio", async () => {
  const fake = fakeAudioContext();
  const speaker = new WebAudioSpeaker({ AudioContextCtor: function AudioContext() { return fake.context; } });
  const frame = { samples: new Float32Array(4096), sampleRate: 48000 };
  await speaker.process(frame);
  let checks = 0;
  const pending = speaker.process(frame, { authorize: () => ++checks === 1 });
  await assert.rejects(pending, error => error.code === "EACCES");
  assert.equal(checks, 2);
  assert.equal(fake.sources.length, 1);
  await speaker.close();
});
