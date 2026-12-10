import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBapManifest } from "../modules/bap-manifest-validator.js";
import { readBapArchive } from "../modules/bap-archive.js";
import { hasDesktopIcon, hasMainActivity } from "../modules/desktop-launcher.js";
import { createVisualGraph, withExecutionPorts } from "../modules/graph-model.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { GraphExecutionEngine } from "../modules/graph-runtime.js";
import { AudioProcessor } from "../modules/audio-dsp.js";
import { mount, AUDIO_TOOLBOX_NODES } from "../test-apps/com.baklava.audio-nodes/code/main.js";

const appRoot = fileURLToPath(new URL("../test-apps/com.baklava.audio-nodes/", import.meta.url));
async function collectFiles(directory, base = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(path, base));
    else if (entry.isFile()) files.push([relative(base, path).replaceAll("\\\\", "/"), path]);
  }
  return files;
}

test("Audio Nodes has a screen-capable main activity but explicitly hides its desktop shortcut", async () => {
  const entries = new Map();
  for (const [name, path] of await collectFiles(appRoot)) entries.set(name, new Uint8Array(await readFile(path)));
  const source = JSON.parse(new TextDecoder().decode(entries.get("manifest.json")));
  const manifest = validateBapManifest(source, entries);
  assert.equal(manifest.id, "com.baklava.audio-nodes");
  assert.equal(manifest.system, null);
  assert.equal(source.desktop, false);
  assert.equal(manifest.desktop, false);
  assert.equal(hasDesktopIcon(manifest), false);
  assert.equal(Object.hasOwn(source, "icon"), false);
  assert.equal(hasMainActivity(manifest), true);
  assert.deepEqual([...manifest.requested], ["system-api.dynarouter.node.register"]);
  assert.equal(manifest.activities.length, 1);
  assert.deepEqual(manifest.activities[0].background, true);
  assert.equal(manifest.activities[0].screen, true);
  assert.equal(manifest.activities[0].exported, false);
  assert.equal(entries.has("code/processors.js"), true);
  assert.equal(AUDIO_TOOLBOX_NODES.length, 7);
  assert.ok(AUDIO_TOOLBOX_NODES.every(node => node.toolboxCategory === "audio"));
  const output = AUDIO_TOOLBOX_NODES.find(node => node.id === "audio.output");
  assert.ok(output, "the Toolbox must include a dedicated speaker output node");
  assert.equal(output.systemApi.path, "audio.out.speaker");
  assert.deepEqual(output.requiresCapabilities, ["audio.out.speaker"]);
  assert.equal(output.inputs[0].type, "Float32Array");
  assert.equal(output.outputs[0].type, "Any");
  const effects = AUDIO_TOOLBOX_NODES.filter(node => node.id !== "audio.output");
  assert.equal(effects.length, 6);
  assert.ok(effects.every(node => node.systemApi.path === "audio.fx.process"));
  assert.ok(effects.every(node => node.requiresCapabilities.includes("audio.fx.process")));
});

test("Audio Nodes registers app-owned effect templates through the ordinary Router API", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const packageFile = await createDemoBap(env.systemServices, {
    id: "com.baklava.audio-nodes", name: "Audio Nodes", requested: ["system-api.dynarouter.node.register", "system-api.dynarouter.read"]
  });
  await env.core.installer.install(packageFile, true);
  const session = env.kernel.createSession({ appId: "com.baklava.audio-nodes", uid: "local", sandboxMode: "standard" });
  const registered = [];
  const core = {
    policy: { ensure: async capability => ({ status: "granted", capability }) },
    kernel: { router: {
      registerToolboxNodes: async definitions => {
        registered.push(...definitions);
        return { status: "registered", count: definitions.length };
      },
      unregisterToolboxNode: async id => ({ status: "unregistered", id })
    } }
  };
  const dispose = await mount(null, { core });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(registered.length, 7);
    assert.ok(registered.every(node => node.toolboxCategory === "audio"));
    const output = registered.find(node => node.id === "audio.output");
    assert.equal(output?.systemApi?.path, "audio.out.speaker");
    assert.deepEqual(output?.requiresCapabilities, ["audio.out.speaker"]);
  } finally { await dispose(); }
  assert.equal(registered.length, 7, "the app registered its complete Toolbox catalog before cleanup");
});

test("Audio output Toolbox node dispatches PCM to the Kernel speaker route under the consuming app grant", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const packageFile = await createDemoBap(env.systemServices, {
    id: "audio.output.client",
    name: "Audio Output Client",
    requested: ["audio.out.speaker"]
  });
  await env.core.installer.install(packageFile, true);
  const session = env.kernel.createSession({
    appId: "audio.output.client", uid: "local", sandboxMode: "standard"
  });
  await env.systemServices.setAppPermission(
    session.appId, "audio.out.speaker", true, { path: "audio.out.speaker" }, session.uid
  );

  const initial = await env.core.router.visualGraphRead(env.systemSession);
  await env.core.router.visualGraphCommit(
    env.systemSession, createVisualGraph(env.core.router.list()), initial.generation
  );

  let received = null;
  await env.core.router.attach(env.systemSession, "audio.out.speaker", {
    stateless: true,
    process: (frame, context) => {
      received = {
        samples: Array.from(frame.samples),
        appId: context.session.appId
      };
      return { accepted: frame.samples.length, output: "test-speaker" };
    }
  });

  const output = AUDIO_TOOLBOX_NODES.find(node => node.id === "audio.output");
  const source = withExecutionPorts({
    id: "pcm-source",
    label: "PCM source",
    kind: "source",
    x: 0,
    y: 0,
    inputs: [],
    outputs: [{ name: "samples", type: "Float32Array" }]
  });
  const graph = {
    id: "audio-output-node-test",
    schemaVersion: 1,
    nodes: [source, structuredClone(output)],
    edges: [
      { from: source.id, to: output.id, output: 0, input: 0, channel: "data" },
      { from: source.id, to: output.id, output: 1, input: 1, channel: "execution" }
    ]
  };
  const samples = Float32Array.from([0.25, -0.5, 0.125]);
  const engine = new GraphExecutionEngine({
    objects: {
      get: async () => null,
      set: async (_session, _scope, _name, value) => value
    },
    handlerExecutor: { execute: async handler => handler.process() }
  });
  const result = await engine.execute(graph, { samples }, {
    session,
    apiDispatch: async (api, input) => {
      assert.equal(api.service, "kernel.router");
      assert.equal(api.method, "process");
      assert.equal(api.path, "audio.out.speaker");
      return env.core.router.process(session, api.path, input);
    }
  });

  assert.ok(result.executed.includes(output.id));
  assert.deepEqual(received, {
    samples: [0.25, -0.5, 0.125],
    appId: "audio.output.client"
  });
  assert.equal(result.outputs[output.id][0].accepted, 3);

  // The execution wire remains connected, but the PCM data input is not.
  // Its declared Float32Array type supplies an empty no-op frame.
  const unconnectedInputGraph = {
    ...graph,
    edges: graph.edges.filter(edge => edge.channel === "execution")
  };
  const silent = await engine.execute(unconnectedInputGraph, {}, {
    session,
    apiDispatch: async (api, input) => {
      assert.equal(api.path, "audio.out.speaker");
      assert.ok(input.samples instanceof Float32Array);
      assert.equal(input.samples.length, 0);
      return env.core.router.process(session, api.path, input);
    }
  });
  assert.ok(silent.executed.includes(output.id));
  assert.equal(silent.outputs[output.id][0].accepted, 0);
  assert.deepEqual(received.samples, [],
    "the Kernel speaker must receive the empty typed input, not a bypassed old frame");
});

test("Audio Nodes mount completes while permission approval is pending", async () => {
  let resolvePermission;
  const registered = [];
  const core = {
    policy: {
      ensure: () => new Promise(resolve => { resolvePermission = resolve; })
    },
    kernel: { router: {
      registerToolboxNodes: async definitions => {
        registered.push(...definitions);
        return { status: "registered", count: definitions.length };
      },
      unregisterToolboxNode: async () => ({ status: "unregistered" })
    } }
  };
  const dispose = await mount(null, { core });
  assert.equal(typeof dispose, "function", "MOUNTED cleanup handle must be returned without waiting for user consent");
  assert.equal(registered.length, 0);
  await dispose();
  resolvePermission({ status: "granted" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(registered.length, 0, "a disposed background activity must not register after permission arrives");
});

test("speaker output follows the applied Router graph and stops when its Data or Execution route is broken", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const file = await createDemoBap(env.systemServices, {
    id: "audio.fx.client", name: "Audio FX Client", requested: ["audio.fx.process", "audio.out.speaker"]
  });
  await env.core.installer.install(file, true);
  const session = env.kernel.createSession({ appId: "audio.fx.client", uid: "local", sandboxMode: "standard" });
  const frame = { action: "invert", samples: Float32Array.from([0.5, -0.25]), sampleRate: 48000 };
  const initial = await env.core.router.visualGraphRead(env.systemSession);
  const initialGraph = createVisualGraph(env.core.router.list());
  await env.core.router.visualGraphCommit(env.systemSession, initialGraph, initial.generation);

  await assert.rejects(env.core.router.process(session, "audio.fx.process", frame), error => error.code === "EACCES");
  await assert.rejects(env.core.router.process(session, "audio.out.speaker", frame), error => error.code === "EACCES");
  await env.systemServices.setAppPermission(session.appId, "audio.fx.process", true, {}, session.uid);
  await env.systemServices.setAppPermission(session.appId, "audio.out.speaker", true,
    { path: "audio.out.speaker" }, session.uid);

  await assert.rejects(env.core.router.process(session, "audio.out.speaker", frame), error => error.code === "ENOTCONN",
    "a graph-connected route without a Kernel speaker provider cannot emit audio");
  await assert.rejects(env.core.router.process(session, "audio.fx.process", frame), error => error.code === "ENOTCONN",
    "a graph-connected DSP route without a processor cannot transform audio");

  const processor = new AudioProcessor();
  await env.core.router.attach(env.systemSession, "audio.fx.process", {
    stateless: true, process: input => processor.process(input)
  });
  let speakerStop = null;
  await env.core.router.attach(env.systemSession, "audio.out.speaker", {
    stateless: true,
    process: input => ({ accepted: input.samples.length, output: "kernel-test-speaker" }),
    onRouteDisabled: detail => { speakerStop = detail.reason; }
  });

  const processed = await env.core.router.process(session, "audio.fx.process", frame);
  assert.deepEqual(Array.from(processed), [-0.5, 0.25]);
  assert.deepEqual(await env.core.router.process(session, "audio.out.speaker", frame), {
    accepted: 2, output: "kernel-test-speaker"
  }, "a connected Data+ExecutionSignal route reaches the Kernel-owned speaker");

  await assert.rejects(env.core.router.attach(session, "audio.out.speaker", {
    process: () => ({ accepted: 999 })
  }), error => error.code === "EACCES",
  "an app that has audio permission still cannot attach or impersonate the Kernel speaker provider");

  const current = await env.core.router.visualGraphRead(env.systemSession);
  const brokenData = structuredClone(current.graph);
  brokenData.edges = brokenData.edges.filter(edge => !(
    edge.from === "audio-speaker-buffer" &&
    edge.to === "service-result-audio.out.speaker" &&
    edge.channel !== "execution"
  ));
  await env.core.router.visualGraphCommit(env.systemSession, brokenData, current.generation);
  assert.equal(speakerStop, "visual_graph_disconnected",
    "disconnecting the applied speaker graph synchronously stops already scheduled output");
  const silent = await env.core.router.process(session, "audio.out.speaker", frame);
  assert.deepEqual(silent, { accepted: 0, output: "kernel-test-speaker" },
    "a disconnected Data input supplies an empty PCM frame rather than failing validation");

  const afterDataDisconnect = await env.core.router.visualGraphRead(env.systemSession);
  const brokenExecution = structuredClone(afterDataDisconnect.graph);
  brokenExecution.edges = brokenExecution.edges.filter(edge => !(
    edge.from === "audio-speaker-buffer" &&
    edge.to === "service-result-audio.out.speaker" &&
    edge.channel === "execution"
  ));
  await env.core.router.visualGraphCommit(env.systemSession, brokenExecution, afterDataDisconnect.generation);
  await assert.rejects(env.core.router.process(session, "audio.out.speaker", frame),
    error => error.code === "ENOTCONN",
    "the speaker must also fail when its ExecutionSignal route is broken");
});

test("AudioProcessor provides bounded gain, clipping, bitcrush, tremolo and phase inversion", () => {
  const processor = new AudioProcessor();
  const gain = processor.process({ action: "gain", gain: 2, samples: Float32Array.from([0.2, -0.4]) });
  assert.ok(Math.abs(gain[0] - 0.4) < 1e-6 && Math.abs(gain[1] + 0.8) < 1e-6);
  assert.deepEqual(Array.from(processor.process({ action: "hard-clip", threshold: 0.25, samples: Float32Array.from([0.5, -0.5]) })), [0.25, -0.25]);
  assert.deepEqual(Array.from(processor.process({ action: "invert", samples: Float32Array.from([0.5, -0.25]) })), [-0.5, 0.25]);
  const crushed = processor.process({ action: "bitcrush", bits: 4, samples: Float32Array.from([0.5, -0.5]) });
  assert.ok(crushed.every(Number.isFinite));
  const tremolo = processor.process({ action: "tremolo", depth: 1, rateHz: 5, phase: 0, samples: new Float32Array([1, 1, 1, 1]) });
  assert.equal(tremolo[0], 0.5);
  assert.throws(() => processor.process({ action: "unknown", samples: new Float32Array([1]) }), error => error.code === "EINVAL");
  assert.deepEqual(processor.process({ action: "gain", samples: new Float32Array(0) }), new Float32Array(0));
  assert.throws(() => processor.process({ action: "gain", samples: new Float32Array(4097) }), error => error.code === "EINVAL");
});


test("ordinary repository catalogue publishes Audio Nodes 1.0.7 as a hidden-shortcut non-system BAP", async () => {
  const { readFile } = await import("node:fs/promises");
  const catalogue = JSON.parse(await readFile(new URL("../packages/repository/index.json", import.meta.url), "utf8"));
  const item = catalogue.packages.find(entry => entry.id === "com.baklava.audio-nodes");
  assert.ok(item);
  assert.equal(item.version, "1.0.7");
  assert.equal(item.systemPackage, false);
  assert.equal(item.url, "/packages/releases/com.baklava.audio-nodes-1.0.7.bap");
  const archive = await readBapArchive(new Blob([await readFile(new URL("../packages/releases/com.baklava.audio-nodes-1.0.7.bap", import.meta.url))]));
  const manifest = JSON.parse(new TextDecoder().decode(archive.entries.get("manifest.json")));
  assert.equal(manifest.desktop, false);
  assert.equal(manifest.version, "1.0.7");
  assert.deepEqual(manifest.requested, ["system-api.dynarouter.node.register"]);
  const source = new TextDecoder().decode(archive.entries.get("code/main.js"));
  assert.match(source, /audio\.output/);
  assert.match(source, /audio\.out\.speaker/);
});
