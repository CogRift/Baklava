import { hasDesktopIcon, hasMainActivity } from "./activity-eligibility.js?v=0.1.2";

/**
 * Desktop shortcut visibility and screen launchability are separate gates.
 * Icon assets are optional; the desktop provider renders a fallback monogram.
 */
export { hasDesktopIcon, hasMainActivity };

export function buildDesktopAppInventory({ installedApps = [], trustedSystemApps = [], userUid = "local" } = {}) {
  if (!Array.isArray(installedApps) || !Array.isArray(trustedSystemApps) ||
      typeof userUid !== "string" || !userUid) {
    throw new TypeError("Desktop app inventory requires package lists and an active user UID");
  }
  const userApps = installedApps.filter(record =>
    record?.distribution === "user" && record.ownerUid === userUid &&
    hasDesktopIcon(record) && hasMainActivity(record)
  );
  const sharedApps = installedApps.filter(record =>
    record?.distribution === "system" && record.ownerUid === "system" &&
    record.system?.desktopProvider !== true && hasDesktopIcon(record) && hasMainActivity(record)
  );
  const systemUiApps = trustedSystemApps.filter(record =>
    record?.distribution === "system" && record.ownerUid === "system" &&
    record.system?.desktopProvider !== true && hasDesktopIcon(record) && hasMainActivity(record)
  );
  const seen = new Set();
  return [...userApps, ...sharedApps, ...systemUiApps]
    .filter(record => !seen.has(record.id) && seen.add(record.id))
    .map(record => Object.freeze({
      id: record.id,
      name: record.name,
      version: record.version,
      distribution: record.distribution,
      ownerUid: record.ownerUid,
      icon: record.icon || null,
      desktop: hasDesktopIcon(record),
      systemPackage: record.systemPackage === true
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function findDesktopApp(inventory, appId) {
  if (!Array.isArray(inventory) || typeof appId !== "string") return null;
  return inventory.find(record => record.id === appId) || null;
}
