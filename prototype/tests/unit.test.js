import test from "node:test";
import assert from "node:assert/strict";
import { computeFlow, createNestedFlowModel } from "../modules/flow.js";
import { getSharedElementTransform, springKeyframes } from "../modules/animation.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createAudioProviderSession } from "./helpers/audio-provider.js";
import { createCore } from "../runtime/core.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createDemoUserSession } from "./helpers/system-packages.js";

test("layout: computes adaptive columns without viewport breakpoints", () => {
  const narrow = computeFlow([1, 2, 3], { availableWidth: 340, minItemWidth: 160, gap: 12 });
  const wide = computeFlow([1, 2, 3], { availableWidth: 720, minItemWidth: 160, gap: 12 });
  assert.equal(Math.max(...narrow.map(item => item.column)), 1);
  assert.equal(Math.max(...wide.map(item => item.column)), 3 - 1);
  assert.ok(narrow[2].row > 0);
});

test("layout: preserves nested flow trees", () => {
  const tree = createNestedFlowModel({
    id: "root",
    children: [{ id: "card", children: [{ id: "child", children: [] }] }]
  }, { availableWidth: 400, minItemWidth: 150 });
  assert.equal(tree.id, "root");
  assert.equal(tree.children[0].id, "card");
  assert.equal(tree.children[0].children[0].id, "child");
});

test("animation: computes shared-element translate and scale", () => {
  assert.deepEqual(getSharedElementTransform(
    { left: 10, top: 20, width: 40, height: 50 },
    { left: 30, top: 10, width: 80, height: 25 }
  ), { translateX: 20, translateY: -10, scaleX: 2, scaleY: 0.5 });
  assert.throws(() => getSharedElementTransform(
    { left: 0, top: 0, width: 0, height: 5 },
    { left: 1, top: 1, width: 5, height: 5 }
  ), RangeError);
});

test("policy: request is pending until trusted UI approves", async () => {
  const env = createPrototypeEnvironment();
  const session = await createDemoUserSession(env, {
    appId: "policy.test", uid: "u1", requested: ["audio.out.speaker"]
  });
  const scope = { path: "audio.out.speaker" };
  const request = env.core.policy.request(session, "audio.out.speaker", scope);
  assert.equal(request.status, "pending");
  assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), false);
  await assert.rejects(
    env.kernel._decideFromTrustedUI(undefined, request.requestId, true),
    error => error.code === "EACCES"
  );
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), true);
  assert.equal(await env.core.policy.revoke(session, "audio.out.speaker"), true);
  assert.equal(env.core.policy.check(session, "audio.out.speaker", scope), false);
});

test("router: old pinned graph drains while stateless replacement becomes active", async () => {
  const env = createPrototypeEnvironment();
  const packageFile = await createDemoBap(env.systemServices, {
    id: "router.test", name: "Router Test", requested: ["audio.out.speaker"]
  });
  await env.core.installer.install(packageFile, true);
  const session = await createDemoUserSession(env, {
    appId: "router.test", uid: "u1", requested: ["audio.out.speaker"]
  });
  const request = env.core.policy.request(session, "audio.out.speaker", { path: "audio.out.speaker" });
  await env.permissionsUI.decide(request.requestId, true);

  const providerSession = await createAudioProviderSession(env);
  let finishOld;
  const oldHandler = {
    stateless: true,
    process: () => new Promise(resolve => { finishOld = () => resolve("old-frame"); })
  };
  await env.core.router.attach(providerSession, "audio.out.speaker", oldHandler);
  const oldFrame = env.core.router.process(session, "audio.out.speaker", {
    samples: new Float32Array(64), sampleRate: 48000
  });
  await Promise.resolve();
  const newHandler = { stateless: true, process: async () => "new-frame" };
  const replaced = await env.core.router.replaceStateless(providerSession, "audio.out.speaker", newHandler);
  assert.equal(replaced.swapped, true);
  assert.equal(env.core.router.status().retiredGraphs, 1);
  assert.equal(await env.core.router.process(session, "audio.out.speaker", {
    samples: new Float32Array(64), sampleRate: 48000
  }), "new-frame");
  finishOld();
  assert.equal(await oldFrame, "old-frame");
  assert.equal(env.core.router.status().retiredGraphs, 0);
});


test("shared-element transform maps an anchored control into its Design surface bounds", () => {
  const transform = getSharedElementTransform(
    { left: 40, top: 60, width: 120, height: 40 },
    { left: 50, top: 110, width: 360, height: 220 }
  );
  assert.deepEqual(transform, { translateX: 10, translateY: 50, scaleX: 3, scaleY: 5.5 });
  const spring = springKeyframes({ duration: 340 });
  assert.equal(spring[0].value, 0);
  assert.equal(spring.at(-1).value, 1);
});
