/**
 * Signed application packages shipped in the trusted Baklava base image.
 * These are ordinary .bap applications, not Kernel/System Modules.
 */
export const SYSTEM_IMAGE_PACKAGES = Object.freeze([
  Object.freeze({
    id: "com.baklava.redteam-lab",
    version: "1.0.5",
    filename: "com.baklava.redteam-lab.bap",
    url: "./system-packages/com.baklava.redteam-lab.bap"
  }),
  Object.freeze({
    id: "com.baklava.permission-center",
    version: "1.0.0",
    filename: "com.baklava.permission-center.bap",
    url: "./system-packages/com.baklava.permission-center.bap"
  })
]);
