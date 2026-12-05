import { createPrototypeEnvironment } from "../bootstrap.js?v=0.9.19";

const output = document.querySelector("#result");
const debug = {
  workerErrors: [], workerMessages: [], hostMessages: [],
  messages: [], exits: [], signalResult: null
};
let env = null;
let parent = null;
const report = value => {
  output.textContent = JSON.stringify(value, null, 2);
  globalThis.__processRuntimeResult = value;
};
const waitFor = async (predicate, timeoutMs = 8000) => {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    const value = predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Object.assign(new Error("Timed out waiting for process event"), { code: "ETIMEDOUT" });
};
class TracedWorker extends Worker {
  constructor(url, options) {
    super(url, options);
    this.addEventListener("message", event => debug.workerMessages.push(event.data));
    this.addEventListener("error", event => debug.workerErrors.push({
      message: event.message || "Worker error",
      filename: event.filename || "",
      line: event.lineno || 0
    }));
    this.addEventListener("messageerror", () => debug.workerErrors.push({ message: "Worker message deserialization failed" }));
  }
  postMessage(message, ...rest) {
    debug.hostMessages.push(message);
    return super.postMessage(message, ...rest);
  }
}

try {
  env = createPrototypeEnvironment({
    documentRef: null,
    rtosWorkerCtor: null,
    processWorkerCtor: TracedWorker
  });
  await env.ready;
  parent = env.kernel.createSession({
    appId: "test.browser-process",
    uid: "browser-test",
    sandboxMode: "strict",
    processName: "Browser process integration",
    processKind: "application-root",
    args: { origin: "browser-test", launch: 7 }
  });
  env.core.process.on(parent, "message", event => {
    debug.messages.push(event.detail);
  });
  env.core.process.on(parent, "SIGCHLD", event => {
    debug.exits.push(event.detail);
  });

  const args = {
    jobId: "job-browser-42",
    mode: "incremental",
    sources: ["photos", "documents"],
    options: { recursive: true, batchSize: 64 },
    bytes: new Uint8Array([0, 7, 127, 255]),
    buffer: new Uint16Array([1, 257, 4095]).buffer
  };
  const entryUrl = new URL("./process-child-worker.js", import.meta.url).href;
  const child = await env.core.process.spawn(parent, {
    name: "browser-argument-probe",
    entryUrl,
    args,
    resourceLimits: {
      memoryBytes: 16 * 1024 * 1024,
      renderMemoryBytes: 2 * 1024 * 1024,
      cpuBudgetMsPerSecond: 100,
      maxChildProcesses: 1,
      maxDepth: 2
    }
  });
  debug.child = child;
  debug.stage = "waiting-started";
  const startedMessage = await waitFor(() => debug.messages.find(message => message.value?.type === "started"));
  const started = startedMessage.value;
  debug.stage = "started-received";
  if (started.pid !== child.processId ||
      started.appId !== parent.appId ||
      started.args.jobId !== args.jobId ||
      started.processArgs.jobId !== args.jobId ||
      started.args.options.batchSize !== 64 ||
      [...started.args.bytes].join(",") !== "0,7,127,255" ||
      [...new Uint16Array(started.args.buffer)].join(",") !== "1,257,4095") {
    throw Object.assign(new Error("Worker launch arguments were not preserved"), { code: "EARGS" });
  }

  const parentStatusBeforeSignal = await env.core.process.status(parent);
  const childCountBeforeSignal = parentStatusBeforeSignal.childProcessCount;
  debug.stage = "before-signal-call";
  const signalCall = env.core.process.signal(parent, child.processId, "SIGTERM");
  debug.signalResult = await Promise.race([
    Promise.resolve(signalCall),
    new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 1500))
  ]);
  if (debug.signalResult?.timedOut) {
    throw Object.assign(new Error("Kernel process.signal() did not resolve"), { code: "ESIGNAL_CALL" });
  }
  debug.stage = "signal-call-returned";
  const signalResult = debug.signalResult;
  const signalMessage = await waitFor(() => debug.messages.find(message => message.value?.type === "signal"));
  const signalled = signalMessage.value;
  const childExit = await waitFor(() => debug.exits.find(event => event.processId === child.processId));
  const forgedExitIgnored = !debug.exits.some(event => event.processId === child.processId && event.exitCode === 99);
  const forgedCpuIgnored = parentStatusBeforeSignal.cpu.treeWindowUsedMs < 50;
  const forgedFramesWereSent = debug.workerMessages.some(message =>
    message.type === "EXIT" && message.code === 99
  ) && debug.workerMessages.some(message =>
    message.type === "EXECUTION_SAMPLE" && message.durationMs === 60000
  );
  if (!forgedFramesWereSent || !forgedExitIgnored || !forgedCpuIgnored ||
      childCountBeforeSignal !== 1 ||
      signalResult.terminated !== false ||
      signalled.signal !== "SIGTERM" ||
      signalled.jobId !== args.jobId ||
      childExit.exitCode !== 143) {
    throw Object.assign(new Error("Process signal or child-exit delivery failed"), { code: "ESIGNAL" });
  }

  const implicitCloseChild = await env.core.process.spawn(parent, {
    name: "implicit-close-probe",
    entryUrl: new URL("./process-close-worker.js", import.meta.url).href,
    args: { jobId: "job-close-17" }
  });
  const implicitCloseMessage = await waitFor(() =>
    debug.messages.find(message => message.value?.type === "implicit-close" &&
      message.processId === implicitCloseChild.processId)
  );
  const implicitCloseExit = await waitFor(() =>
    debug.exits.find(event => event.processId === implicitCloseChild.processId)
  );
  if (implicitCloseMessage.value.jobId !== "job-close-17" ||
      implicitCloseExit.exitCode !== 0 ||
      (await env.core.process.status(parent)).childProcessCount !== 0) {
    throw Object.assign(new Error("Direct Worker close was not normalized to process exit"), {
      code: "ECLOSE"
    });
  }

  const inventory = env.systemServices.processList(parent);
  await env.systemServices.processTerminate(parent, "browser_test_complete");
  await env.dispose?.();
  report({
    passed: true,
    childProcessId: child.processId,
    argumentsPreserved: true,
    forgedSystemMessagesIgnored: true,
    signal: signalled.signal,
    exitCode: childExit.exitCode,
    activeProcessesBeforeParentExit: inventory.total
  });
} catch (error) {
  let parentStatus = null;
  try { if (parent && env) parentStatus = await env.core.process.status(parent); } catch {}
  report({
    passed: false,
    code: error.code || "EIO",
    message: String(error.message || error),
    parentProcess: parentStatus,
    debug
  });
}
