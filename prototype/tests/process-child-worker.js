export default async function run({ process, args, appId, pid }) {
  // The public Worker message channel must not forge Kernel control frames.
  postMessage({ type: "EXIT", processId: pid, code: 99 });
  postMessage({ type: "EXECUTION_SAMPLE", durationMs: 60000 });
  process.send({
    type: "started",
    appId,
    pid,
    args,
    processArgs: process.args
  });
  await new Promise(resolve => {
    process.on("SIGTERM", () => {
      process.send({
        type: "signal",
        signal: "SIGTERM",
        pid,
        jobId: process.args?.jobId
      });
      process.exit(143);
      resolve();
    });
  });
}
