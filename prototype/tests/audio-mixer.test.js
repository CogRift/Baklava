import test from "node:test";
import assert from "node:assert/strict";
import { AudioMixer } from "../modules/audio-mixer.js";

test("all application audio categories share one speaker and media has per-app gain", async () => {
  const frames = [];
  const speaker = {
    async process(frame, options) {
      assert.equal(options.authorize(), true);
      frames.push(new Float32Array(frame.samples));
      return { accepted: frame.samples.length, output: "shared-kernel-speaker" };
    }
  };
  const mixer = new AudioMixer({ speaker });
  const session = { appId: "com.example.player", processRole: "app-container" };
  const frame = { samples: Float32Array.from([1, -0.5]), sampleRate: 48000 };
  await mixer.process({ ...frame, category: "media" }, { session, authorize: () => true });
  mixer.setAppVolume(session.appId, 0.25);
  await mixer.process({ ...frame, category: "media" }, { session, authorize: () => true });
  await mixer.process({ ...frame, category: "notification" }, { session, authorize: () => true });
  mixer.setChannelVolume("notification", 0.5);
  await mixer.process({ ...frame, category: "notification" }, { session, authorize: () => true });
  assert.deepEqual(Array.from(frames[0]), [1, -0.5]);
  assert.deepEqual(Array.from(frames[1]), [0.25, -0.125]);
  assert.deepEqual(Array.from(frames[2]), [1, -0.5]);
  assert.deepEqual(Array.from(frames[3]), [0.5, -0.25]);
  assert.equal(mixer.snapshot().applications[0].volume, 0.25);
  assert.equal(mixer.snapshot().channels.notification, 0.5);
  await assert.rejects(mixer.process({ ...frame, category: "notification" }, {
    session, authorize: () => false
  }), error => error.code === "EACCES");
  await assert.rejects(mixer.process({ samples: [1, 0], category: "media" }, {
    session, authorize: () => true
  }), error => error.code === "EINVAL");
});

test("an empty PCM frame is authorized but does not count as playback activity", async () => {
  let received = null;
  const mixer = new AudioMixer({
    speaker: { process: async (frame, options) => {
      assert.equal(options.authorize(), true);
      received = frame;
      return { accepted: frame.samples.length, output: "speaker" };
    } }
  });
  const result = await mixer.process({
    samples: new Float32Array(0), sampleRate: 48000, category: "media"
  }, {
    session: { appId: "com.example.player", processRole: "app-container" },
    authorize: () => true
  });
  assert.equal(received.samples.length, 0);
  assert.equal(result.accepted, 0);
  assert.equal(mixer.snapshot().applications.length, 0);
});

test("audio mixer binds the stream to authenticated app identity and expires activity after 60 seconds", async () => {
  let now = 1000;
  const mixer = new AudioMixer({
    speaker: { process: async frame => ({ accepted: frame.samples.length }) },
    now: () => now
  });
  const frame = { samples: Float32Array.from([0.1]), category: "media" };
  await assert.rejects(mixer.process(frame, { session: {} }), error => error.code === "EACCES");
  await assert.rejects(mixer.process({ ...frame, category: "system" }, {
    session: { appId: "com.example.app" }
  }), error => error.code === "EINVAL");
  await mixer.process(frame, { session: { appId: "com.example.app" } });
  assert.equal(mixer.snapshot().applications[0].remainingMs, 60000);
  now += 59999;
  assert.equal(mixer.snapshot().applications.length, 1);
  now += 1;
  assert.equal(mixer.snapshot().applications.length, 0);
});

test("audio mixer rechecks the Kernel grant through the speaker authorization callback", async () => {
  const mixer = new AudioMixer({ speaker: { process: async (_frame, options) => {
    if (!options.authorize()) throw Object.assign(new Error("revoked"), { code: "EACCES" });
    return { accepted: 1 };
  } } });
  await assert.rejects(mixer.process({
    samples: Float32Array.from([1]), category: "media"
  }, { session: { appId: "com.example.app" }, authorize: () => false }), error => error.code === "EACCES");
});

test("audio mixer restores and persists channel and per-app levels", () => {
  let persisted = null;
  const mixer = new AudioMixer({
    speaker: { process: async frame => ({ accepted: frame.samples.length }) },
    initialState: { channels: { media: 0.6, alarm: 0.3 }, applications: { "com.example.player": 0.2 } },
    onChange: state => { persisted = state; }
  });
  assert.equal(mixer.snapshot().channels.media, 0.6);
  assert.equal(mixer.snapshot().channels.alarm, 0.3);
  mixer.setAppVolume("com.example.player", 0.45);
  mixer.setChannelVolume("notification", 0.75);
  assert.equal(persisted.applications["com.example.player"], 0.45);
  assert.equal(persisted.channels.notification, 0.75);
});


test("Kernel Router registers the protected system audio mixer endpoint", async () => {
  const { createPrototypeEnvironment } = await import("../runtime/bootstrap.js");
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const descriptor = env.core.router.list().find(item => item.id === "system.audio-mixer");
  assert.equal(descriptor?.kind, "line");
  assert.equal(descriptor?.delegatedAuthorization, true);
  assert.deepEqual(descriptor?.systemProviders, ["kernel"]);
  assert.equal(env.kernel.hasGrant(env.systemSession, "system.audio-mixer"), true);
  await env.core.router.attach(env.systemSession, "system.audio-mixer", {
    process: (request, context) => {
      if (context.session?.appId !== "com.system.volume") {
        throw Object.assign(new Error("Only Volume may control the audio mixer"), { code: "EACCES" });
      }
      return { accepted: request?.action === "snapshot" };
    }
  });
  const volumeSession = env.kernel.createSession({ appId: "com.system.volume", uid: "system" });
  assert.deepEqual(await env.core.router.process(volumeSession, "system.audio-mixer", { action: "snapshot" }), { accepted: true });
  const otherSession = env.kernel.createSession({ appId: "com.system.settings", uid: "system" });
  await assert.rejects(env.core.router.process(otherSession, "system.audio-mixer", { action: "snapshot" }),
    error => error.code === "EACCES");
});
