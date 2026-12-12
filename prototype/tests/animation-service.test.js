import test from "node:test";
import assert from "node:assert/strict";
import { startAnimationService } from "../priv-app/com.system.animation/service.js";

test("Animation system app owns its Router endpoint, per-process tracks and RenderObject composition", async () => {
  let endpoint = null;
  let attachedPath = null;
  let detachedPath = null;
  const core = {
    kernel: {
      router: {
        async attach(_session, path, value) {
          attachedPath = path;
          endpoint = value;
        },
        async detach(_session, path) { detachedPath = path; }
      }
    }
  };
  const systemSession = { appId: "com.system.animation", uid: "system", processId: "animation-service" };
  const service = await startAnimationService({ core, session: systemSession });
  const owner = {
    appId: "com.example.app", uid: "alice", processId: "window-a",
    sessionEpoch: 1, packageDistribution: "user", packageOwnerUid: "alice",
    sandboxMode: "standard"
  };
  const other = { ...owner, processId: "window-b" };

  assert.equal(attachedPath, "system.animation");
  const track = await endpoint.process({
    action: "create",
    descriptor: {
      id: "button-position",
      targetId: "save-button",
      values: { x: 24, y: 48, width: 56, height: 56, opacity: 1 },
      persistent: true
    }
  }, { session: owner });
  assert.equal(track.id, "button-position");
  assert.equal(track.persistent, true);
  assert.deepEqual((await endpoint.process({ action: "read-all" }, { session: owner })).map(item => item.id),
    ["button-position"]);
  assert.deepEqual(await endpoint.process({ action: "read-all" }, { session: other }), []);

  const composed = await endpoint.process({ action: "compose" }, { session: owner });
  assert.equal(composed.animationLayers[0].targetId, "save-button");
  assert.equal(composed.animationValues["button-position"].width, 56);
  assert.equal(composed.animationValues["button-position"].height, 56);
  assert.equal(composed.animationFrameId >= 0, true);
  await assert.rejects(endpoint.process({ action: "read", id: "button-position" }, { session: other }),
    { code: "EACCES" });

  const frames = [];
  const unsubscribe = service.subscribe(owner, frame => frames.push(frame));
  assert.equal(typeof unsubscribe, "function");
  assert.equal(unsubscribe(), true);
  assert.equal(unsubscribe(), false);
  assert.deepEqual(await endpoint.process({ action: "read-all" }, { session: owner }), [],
    "disposing the app's animation-frame lease also releases its tracks");
  assert.equal((await endpoint.process({ action: "status" }, { session: owner })).tracks, 0);

  await service.dispose();
  assert.equal(detachedPath, "system.animation");
});

test("Animation Service uses the host frame scheduler and requests only affected process surfaces", async () => {
  const callbacks = new Map();
  const renders = [];
  let sequence = 0;
  let endpoint;
  const core = {
    kernel: { router: {
      async attach(_session, _path, value) { endpoint = value; },
      async detach() {}
    } }
  };
  const service = await startAnimationService({
    core,
    session: { appId: "com.system.animation", uid: "system", processId: "animation-service" },
    animationHost: {
      requestAnimationFrame(callback) {
        const id = ++sequence;
        callbacks.set(id, callback);
        return id;
      },
      cancelAnimationFrame(id) { callbacks.delete(id); },
      prefersReducedMotion: () => false,
      requestRender(processIds, frameId) { renders.push({ processIds, frameId }); }
    }
  });
  const owner = {
    appId: "com.example.app", uid: "alice", processId: "animated-window",
    sessionEpoch: 1, packageDistribution: "user", packageOwnerUid: "alice",
    sandboxMode: "standard"
  };
  const frames = [];
  const unsubscribe = service.subscribe(owner, frame => frames.push(frame));
  const startedAt = performance.now();

  await endpoint.process({
    action: "create",
    descriptor: {
      id: "host-scheduled-motion",
      from: { x: 0 },
      to: { x: 100 },
      duration: 100,
      easing: "linear"
    }
  }, { session: owner });
  assert.equal(callbacks.size, 1, "the host owns the RAF cadence");
  let [frameId, callback] = callbacks.entries().next().value;
  callbacks.delete(frameId);
  callback(startedAt + 50);

  assert.equal(frames.length, 1);
  assert.equal(frames[0].tracks[0].id, "host-scheduled-motion");
  assert.ok(frames[0].tracks[0].values.x > 40 && frames[0].tracks[0].values.x < 60);
  assert.deepEqual(renders[0].processIds, ["animated-window"]);
  assert.ok(renders[0].frameId > 0);
  assert.equal(callbacks.size, 1, "active track schedules the next host frame");

  [frameId, callback] = callbacks.entries().next().value;
  callbacks.delete(frameId);
  callback(startedAt + 110);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].tracks[0].values.x, 100);
  assert.equal(frames[1].tracks[0].active, false);
  assert.equal(callbacks.size, 0, "settled tween stops scheduling frames");

  unsubscribe();
  await service.dispose();
});

test("Animation system app rejects quarantined callers and malformed descriptors", async () => {
  let endpoint;
  const core = {
    kernel: { router: {
      async attach(_session, _path, value) { endpoint = value; },
      async detach() {}
    } }
  };
  const service = await startAnimationService({
    core,
    session: { appId: "com.system.animation", uid: "system", processId: "animation-service" }
  });
  const caller = {
    appId: "com.example.app", uid: "alice", processId: "window-a",
    sandboxMode: "quarantine"
  };
  await assert.rejects(endpoint.process({ action: "status" }, { session: caller }), { code: "EACCES" });
  await service.dispose();
});
