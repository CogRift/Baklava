import test from "node:test";
import assert from "node:assert/strict";
import { createAnimationRuntime } from "../modules/animation-runtime.js";

function session(processId, appId = "com.example.motion") {
  return {
    processId, sessionEpoch: 1, appId, uid: "alice",
    packageDistribution: "user", packageOwnerUid: "alice"
  };
}

test("Animation Service publishes tween variables per tick and scopes subscriptions by process", () => {
  let now = 0;
  const runtime = createAnimationRuntime({
    clock: () => now,
    requestFrame: null,
    reducedMotion: () => false
  });
  const owner = session("motion-a");
  const other = session("motion-b", "com.example.other");
  const frames = [];
  const otherFrames = [];
  const unsubscribe = runtime.subscribe(owner, frame => frames.push(frame));
  runtime.subscribe(other, frame => otherFrames.push(frame));

  const track = runtime.create(owner, {
    id: "fab-entrance",
    targetId: "fab-primary",
    from: { x: 10, y: 30, width: 48, height: 48, opacity: 0 },
    to: { x: 10, y: 10, width: 56, height: 56, opacity: 1 },
    duration: 100,
    easing: "linear"
  });
  assert.equal(track.active, true);
  now = 50;
  runtime.tick(now);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].tracks.length, 1);
  assert.equal(frames[0].tracks[0].id, "fab-entrance");
  assert.deepEqual(frames[0].tracks[0].values, {
    x: 10, y: 20, width: 52, height: 52, opacity: 0.5
  });
  assert.equal(frames[0].processIds.includes("motion-a"), true);
  assert.equal(otherFrames.length, 1);
  assert.deepEqual(otherFrames[0].tracks, []);

  now = 100;
  runtime.tick(now);
  assert.deepEqual(runtime.read(owner, "fab-entrance").values, {
    x: 10, y: 10, width: 56, height: 56, opacity: 1
  });
  assert.equal(runtime.read(owner, "fab-entrance").finished, true);
  assert.equal(otherFrames[1].tracks.length, 0);
  assert.throws(() => runtime.read(other, "fab-entrance"), { code: "EACCES" });

  const composed = runtime.compose(owner);
  assert.equal(composed.animationLayers[0].id, "fab-entrance");
  assert.equal(composed.animationLayers[0].targetId, "fab-primary");
  assert.equal(composed.animationValues["fab-entrance"].opacity, 1);
  assert.deepEqual(composed.animationValues["fab-entrance"], {
    x: 10, y: 10, width: 56, height: 56, opacity: 1
  });
  assert.equal(composed.animationFrameId > 0, true);

  unsubscribe();
  runtime.dispose();
});

test("persistent spring tracks preserve velocity across retargeting and settle at the requested geometry", () => {
  let now = 0;
  const runtime = createAnimationRuntime({
    clock: () => now, requestFrame: null, reducedMotion: () => false
  });
  const owner = session("physics-window");
  runtime.create(owner, {
    id: "button-physics",
    targetId: "button",
    from: { x: 0, y: 0, width: 48, height: 48 },
    to: { x: 160, y: 70, width: 64, height: 64 },
    physics: { stiffness: 260, damping: 26, mass: 1 }
  });

  for (let frame = 1; frame <= 4; frame += 1) {
    now = frame * 16;
    runtime.tick(now);
  }
  const moving = runtime.read(owner, "button-physics");
  assert.equal(moving.active, true);
  assert.ok(moving.values.x > 0 && moving.values.x < 160);
  assert.ok(Math.abs(moving.velocity.x) > 0);

  const priorVelocity = moving.velocity.x;
  runtime.update(owner, "button-physics", {
    to: { x: 80, y: 25, width: 56, height: 56 }
  });
  assert.equal(runtime.read(owner, "button-physics").velocity.x, priorVelocity);

  for (let frame = 5; frame <= 600; frame += 1) {
    now = frame * 16;
    runtime.tick(now);
  }
  const settled = runtime.read(owner, "button-physics");
  assert.equal(settled.active, false);
  assert.deepEqual(settled.values, { x: 80, y: 25, width: 56, height: 56 });
  assert.deepEqual(settled.velocity, { x: 0, y: 0, width: 0, height: 0 });

  assert.equal(runtime.disposeProcess(owner), 1);
  assert.deepEqual(runtime.readAll(owner), []);
  assert.equal(runtime.status().tracks, 0);
  runtime.dispose();
});

test("animation IDs are scoped to their owning process rather than globally", () => {
  let now = 0;
  const runtime = createAnimationRuntime({
    clock: () => now,
    requestFrame: null,
    reducedMotion: () => false
  });
  const firstOwner = session("window-one", "com.example.first");
  const secondOwner = session("window-two", "com.example.second");
  runtime.create(firstOwner, {
    id: "primary-button",
    from: { x: 0 },
    to: { x: 100 },
    duration: 100,
    easing: "linear"
  });
  runtime.create(secondOwner, {
    id: "primary-button",
    from: { x: 200 },
    to: { x: 300 },
    duration: 100,
    easing: "linear"
  });

  now = 50;
  runtime.tick(now);
  assert.equal(runtime.read(firstOwner, "primary-button").values.x, 50);
  assert.equal(runtime.read(secondOwner, "primary-button").values.x, 250);
  runtime.update(firstOwner, "primary-button", { to: { x: 80 } });
  assert.equal(runtime.read(secondOwner, "primary-button").target.x, 300);
  runtime.remove(secondOwner, "primary-button");
  assert.equal(runtime.read(firstOwner, "primary-button").target.x, 80);
  assert.equal(runtime.readAll(secondOwner).length, 0);
  assert.equal(runtime.disposeProcess(firstOwner), 1);
  runtime.dispose();
});

test("reduced motion resolves immediately and descriptor limits reject malformed tracks", () => {
  const owner = session("reduced-window");
  const runtime = createAnimationRuntime({
    clock: () => 10,
    requestFrame: null,
    reducedMotion: () => true
  });
  const track = runtime.create(owner, {
    id: "instant",
    from: { opacity: 0 },
    to: { opacity: 1 },
    duration: 400
  });
  assert.equal(track.active, false);
  assert.deepEqual(track.values, { opacity: 1 });
  assert.throws(() => runtime.create(owner, {
    from: { opacity: 0 }, to: { opacity: 1 }, weird: true
  }), { code: "EINVAL" });
  assert.throws(() => runtime.create(owner, {
    from: { x: 0 }, to: { x: 1 }, physics: { stiffness: 0 }
  }), { code: "EINVAL" });
  runtime.dispose();
});
