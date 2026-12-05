import { KernelError } from "./contracts.js";

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/**
 * Normalize the old apps/priv-app installer target into the current, independent
 * distribution + privilege model. `priv-app` is a compatibility alias for an
 * explicitly confirmed Privileged profile (or Root when the selected mode is
 * root/system); it is never itself an authorization credential.
 */
export function normalizeInstallProfileOptions(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new KernelError("EINVAL", "Installation options must be an object");
  }
  const mode = options.mode || "quarantine";
  if (!["quarantine", "isolation", "elevated", "root", "system"].includes(mode)) {
    throw new KernelError("EINVAL", "Unknown isolation profile");
  }
  const target = options.target ?? null;
  if (target !== null && !["apps", "priv-app"].includes(target)) {
    throw new KernelError("EINVAL", "Unknown legacy installation target; use apps or priv-app");
  }
  const distribution = options.distribution ||
    (target === "priv-app" && mode === "system" ? "system" : "user");
  const privilegeLevel = options.privilegeLevel ?? (target === "priv-app"
    ? (["root", "system"].includes(mode) ? "root" : "privileged")
    : "normal");
  if (!["normal", "privileged", "root"].includes(privilegeLevel)) {
    throw new KernelError("EINVAL", "Unknown package privilege level");
  }
  if (target === "priv-app" && privilegeLevel === "normal") {
    throw new KernelError("EINVAL", "The legacy priv-app target requires Privileged or Root privilege level");
  }
  return Object.freeze({ mode, target, distribution, privilegeLevel });
}

export function normalizePackageIdentity(input = {}) {
  const appId = input.appId ?? input.id;
  const distribution = input.distribution ?? "user";
  const ownerUid = distribution === "system" ? "system" : (input.ownerUid ?? input.uid ?? "local");
  if (!SAFE_ID.test(appId || "") || !["system", "user"].includes(distribution) || !SAFE_ID.test(ownerUid || "")) {
    throw new KernelError("EINVAL", "Invalid package identity");
  }
  if (distribution === "system" && ownerUid !== "system") {
    throw new KernelError("EINVAL", "System packages must use the global system owner");
  }
  if (distribution === "user" && ownerUid === "system") {
    throw new KernelError("EINVAL", "User packages cannot use the system owner UID");
  }
  const privilegeLevel = input.privilegeLevel ?? "normal";
  if (!["normal", "privileged", "root"].includes(privilegeLevel)) {
    throw new KernelError("EINVAL", "Unknown package privilege level");
  }
  return Object.freeze({ appId, distribution, ownerUid, privilegeLevel });
}

export function packageRegistryKey(identity) {
  const normalized = normalizePackageIdentity(identity);
  return normalized.distribution === "system"
    ? `system|system|${normalized.appId}`
    : `user|${normalized.ownerUid}|${normalized.appId}`;
}

export function packageFileRoot(identity) {
  const normalized = normalizePackageIdentity(identity);
  return normalized.distribution === "system"
    ? `/system/apps/${normalized.appId}/`
    : `/users/${normalized.ownerUid}/apps/${normalized.appId}/`;
}

export function packageDurablePrefix(identity) {
  const normalized = normalizePackageIdentity(identity);
  return normalized.distribution === "system"
    ? `packages-v2/system/apps/${normalized.appId}/`
    : `packages-v2/users/${normalized.ownerUid}/apps/${normalized.appId}/`;
}

export function packageDataRoot(uid, identity) {
  const normalized = normalizePackageIdentity(identity);
  if (!SAFE_ID.test(uid || "")) throw new KernelError("EINVAL", "Invalid package data user UID");
  return `/users/${uid}/scoped/${normalized.distribution}/${normalized.ownerUid}/${normalized.appId}/data`;
}

export function parsePackageDataPath(path) {
  if (typeof path !== "string") return null;
  const match = path.match(/^\/users\/([a-z0-9][a-z0-9._-]{0,63})\/scoped\/(system|user)\/([a-z0-9][a-z0-9._-]{0,63})\/([a-z0-9][a-z0-9._-]{0,63})\/data(?:\/(.*))?$/i);
  if (!match) return null;
  const [, uid, distribution, ownerUid, appId, relative = ""] = match;
  try {
    const identity = normalizePackageIdentity({ appId, distribution: distribution.toLowerCase(), ownerUid, privilegeLevel: "normal" });
    if (identity.distribution === "user" && identity.ownerUid !== uid) return null;
    return Object.freeze({ uid, ...identity, relative });
  } catch { return null; }
}
