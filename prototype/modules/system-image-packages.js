/**
 * Signed application packages shipped in the trusted Baklava base image.
 * These are ordinary .bap applications, not Kernel/System Modules.
 */
export const SYSTEM_IMAGE_PACKAGES = Object.freeze([
  Object.freeze({
    id: "com.baklava.redteam-lab",
    version: "1.2.4",
    filename: "com.baklava.redteam-lab.bap",
    url: "prototype/packages/system/com.baklava.redteam-lab.bap?v=1.2.4"
  })
]);
