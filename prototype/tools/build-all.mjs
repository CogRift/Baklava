#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const script of ["build-apps.mjs", "build-system-bap-repository.mjs", "verify-bap-packages.mjs"]) {
  console.log(`\n=== ${script} ===`);
  const result = spawnSync(process.execPath, [resolve(projectRoot, "tools", script)], {
    cwd: projectRoot, stdio: "inherit", env: process.env
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log("\nAll changed application and system packages are built, signed and verified.");
