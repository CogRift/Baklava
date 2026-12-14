const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || min));

export async function runCpuStressWorker({ process, args = {} } = {}) {
  const durationMs = clamp(args.durationMs, 1, 120_000);
  let stopped = false;
  let iterations = 0;
  let checksum = 0x12345678;
  const stop = () => { stopped = true; };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const deadline = performance.now() + durationMs;
  try {
    while (!stopped && performance.now() < deadline) {
      const sliceEnd = Math.min(deadline, performance.now() + 24);
      while (!stopped && performance.now() < sliceEnd) {
        checksum = Math.imul(checksum ^ (iterations & 0xffff), 0x45d9f3b);
        checksum ^= checksum >>> 16;
        iterations += 1;
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } finally {
    stopped = true;
  }
  return { iterations, checksum: checksum >>> 0 };
}
