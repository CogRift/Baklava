import { readFile } from "node:fs/promises";
import { createDemoBap } from "../../modules/system-installer.js";

/** Install a real publisher-signed system BAP fixture through the same Kernel
 * verification path used by first boot. Tests must not create phantom package
 * registry records or bypass the signed system-package admission path. */
export async function installSignedSystemPackage(env, appId) {
  if (!/^[a-z0-9][a-z0-9.-]{0,62}$/i.test(appId)) {
    throw new TypeError("Invalid system package fixture ID");
  }
  const existing = env.core.installer.listPackages("local").find(record =>
    record.id === appId && record.distribution === "system" && record.ownerUid === "system");
  if (existing) return existing;
  const archive = await readFile(new URL(`../../packages/system/${appId}.bap`, import.meta.url));
  return env.core.installer.installSystemPackage(new Blob([archive], {
    type: "application/vnd.baklava.app+zip"
  }));
}

export async function installSignedSystemPackages(env, appIds) {
  const installed = [];
  for (const appId of appIds) installed.push(await installSignedSystemPackage(env, appId));
  return installed;
}

/** Start an installed signed system package and materialize only the bootstrap
 * rights explicitly declared in that package's verified manifest. */
export async function startSignedSystemProcess(env, appId, options = {}) {
  const record = await installSignedSystemPackage(env, appId);
  const session = env.systemServices.processStart({
    appId,
    uid: "system",
    sandboxMode: "strict",
    processName: options.processName || record.name || appId,
    processKind: options.processKind || "system-service"
  });
  for (const capability of record.bootstrapCapabilities || []) {
    env.systemServices.grantCritical(session, capability);
  }
  return session;
}


/** Install a normal, signed demo application under one specific User identity.
 * This keeps tests subject to the same installed-package and requested-right
 * checks as production processes without relying on synthetic Kernel records. */
export async function installDemoUserPackage(env, {
  appId,
  uid = "local",
  name = appId,
  requested = [],
  version = "1.0.0",
  ...manifestOptions
}) {
  if (typeof appId !== "string" || !/^[a-z0-9][a-z0-9.-]{0,62}$/i.test(appId)) {
    throw new TypeError("Invalid User package fixture ID");
  }
  const existing = env.core.installer.listPackages(uid).find(record =>
    record.id === appId && record.distribution === "user" && record.ownerUid === uid);
  if (existing) return existing;
  const archive = await createDemoBap(env.systemServices, {
    id: appId, name, version, requested, ...manifestOptions
  });
  return env.core.installer.install(archive, true, {
    mode: "isolation", distribution: "user", ownerUid: uid,
    privilegeLevel: "normal"
  });
}

export async function createDemoUserSession(env, options = {}) {
  const { appId, uid = "local", requested = [], sandboxMode = "standard", ...manifestOptions } = options;
  await installDemoUserPackage(env, { appId, uid, requested, ...manifestOptions });
  return env.kernel.createSession({ appId, uid, packageDistribution: "user", sandboxMode });
}
