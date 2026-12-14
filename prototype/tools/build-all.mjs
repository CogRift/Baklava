#!/usr/bin/env node
const scripts = [
  "build-offline-assets.mjs",
  "build-apps.mjs",
  "build-system-bap-repository.mjs",
  "verify-bap-packages.mjs"
];

for (const script of scripts) {
  console.log(`\n=== ${script} ===`);
  await import(new URL(script, import.meta.url));
}

console.log("\nAll changed application and system packages are built, signed and verified.");
