export default async function run({ process, args }) {
  process.send({
    type: "implicit-close",
    pid: process.pid,
    jobId: args?.jobId
  });
  // This must be normalized by the Kernel runtime into a process EXIT.
  self.close();
}
