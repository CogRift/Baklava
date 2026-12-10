
const executionInput = { name: "activate", type: "ExecutionSignal", channel: "execution", cardinality: "many" };
const executionOutput = { name: "completed", type: "ExecutionSignal", channel: "execution", cardinality: "many" };
const samplesInput = { name: "samples", type: "Float32Array" };
const samplesOutput = { name: "samples", type: "Float32Array" };
const audioNode = (id, label, action, inputs, output = samplesOutput) => ({
  id,
  label,
  description: "Обработка аудиобуфера в графе приложения",
  kind: "registered",
  category: "Audio",
  toolboxCategory: "audio",
  schemaLevel: "isolation",
  inputs: [...inputs, executionInput],
  outputs: [output, executionOutput],
  dynamicPorts: { enabled: false },
  systemApi: { service: "kernel.router", method: "process", path: "audio.fx.process", action },
  requiresCapabilities: ["audio.fx.process"]
});

const audioOutputNode = Object.freeze({
  id: "audio.output",
  label: "Вывод звука",
  description: "Передаёт PCM-буфер в системный аудиовыход через Kernel Router",
  kind: "registered",
  category: "Audio",
  toolboxCategory: "audio",
  schemaLevel: "isolation",
  inputs: [samplesInput, executionInput],
  outputs: [{ name: "result", type: "Any" }, executionOutput],
  dynamicPorts: { enabled: false },
  systemApi: {
    service: "kernel.router",
    method: "process",
    path: "audio.out.speaker"
  },
  requiresCapabilities: ["audio.out.speaker"]
});

const AUDIO_TOOLBOX_NODES = Object.freeze([
  audioOutputNode,
  audioNode("audio.gain", "Звук · громкость", "gain", [samplesInput, { name: "gain", type: "Number" }]),
  audioNode("audio.soft-clip", "Звук · мягкое насыщение", "soft-clip", [samplesInput, { name: "drive", type: "Number" }]),
  audioNode("audio.hard-clip", "Звук · ограничитель", "hard-clip", [samplesInput, { name: "threshold", type: "Number" }]),
  audioNode("audio.bitcrush", "Звук · биткрашер", "bitcrush", [samplesInput, { name: "bits", type: "Number" }]),
  audioNode("audio.tremolo", "Звук · тремоло", "tremolo", [
    samplesInput, { name: "depth", type: "Number" }, { name: "rateHz", type: "Number" },
    { name: "phase", type: "Number" }
  ]),
  audioNode("audio.invert", "Звук · инверсия фазы", "invert", [samplesInput])
].map(item => Object.freeze(item)));

export async function mount(root, { core }) {
  if (!core?.kernel?.router || typeof core.kernel.router.registerToolboxNodes !== "function" ||
      !core?.policy || typeof core.policy.ensure !== "function") {
    throw new TypeError("Audio Nodes requires the app-scoped Router and permission APIs");
  }

  let disposed = false;
  let registered = false;

  // Return MOUNTED immediately. Permission review and node registration run in
  // the background, so a user decision cannot time out the OS startup handshake.
  const registration = (async () => {
    const permission = await core.policy.ensure(
      "system-api.dynarouter.node.register",
      {},
      { timeoutMs: 120000, pollMs: 250 }
    );
    if (permission?.status !== "granted") {
      throw Object.assign(new Error("Toolbox registration permission was not granted: " +
        String(permission?.status || "unknown")), { code: "EACCES" });
    }
    if (disposed) return;

    const result = await core.kernel.router.registerToolboxNodes(AUDIO_TOOLBOX_NODES);
    if (result?.status !== "registered" || result.count !== AUDIO_TOOLBOX_NODES.length) {
      throw Object.assign(new Error("Audio Toolbox nodes could not be registered"), {
        code: result?.code || "EACCES"
      });
    }
    registered = true;

    if (disposed) {
      for (const node of AUDIO_TOOLBOX_NODES) {
        try { await core.kernel.router.unregisterToolboxNode(node.id); } catch {}
      }
      registered = false;
    }
  })().catch(error => {
    if (!disposed) console.warn("Audio Nodes registration failed", error);
  });

  // Registration is intentionally not awaited; cleanup never blocks package
  // update/uninstall on an outstanding permission prompt.
  return async () => {
    disposed = true;
    if (!registered) return;
    for (const node of AUDIO_TOOLBOX_NODES) {
      try { await core.kernel.router.unregisterToolboxNode(node.id); } catch {}
    }
    registered = false;
    void registration;
  };
}

export { AUDIO_TOOLBOX_NODES };
