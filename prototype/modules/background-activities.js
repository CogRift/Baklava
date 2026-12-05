/**
 * Owns hidden screen mounts requested by ordinary installed BAP applications.
 * These activities use the package's ordinary sandbox/session and never create
 * desktop shortcuts or system-service identities.
 */
export function createBackgroundActivityManager({
  activityManager,
  registerApp,
  documentRef = globalThis.document,
  hostParent = documentRef?.body
} = {}) {
  if (!activityManager || typeof activityManager.mountScreen !== "function" ||
      typeof registerApp !== "function" || !documentRef?.createElement || !hostParent?.append) {
    throw new TypeError("Background Activity Manager dependencies are incomplete");
  }
  const mounts = new Map();
  let host = null;

  const ensureHost = () => {
    if (host?.isConnected) return host;
    host = documentRef.createElement("div");
    host.id = "baklava-background-activities";
    host.setAttribute("aria-hidden", "true");
    // Do not use display:none: Chromium can defer the nested sandbox iframe's
    // load/boot lifecycle while its ancestor is not rendered. Keep a real,
    // composited but unreachable surface off-screen instead.
    host.inert = true;
    host.style.cssText = [
      "position:fixed!important",
      "left:-100000px!important",
      "top:-100000px!important",
      "width:2px!important",
      "height:2px!important",
      "min-width:2px!important",
      "min-height:2px!important",
      "max-width:2px!important",
      "max-height:2px!important",
      "overflow:hidden!important",
      "opacity:0!important",
      "pointer-events:none!important",
      "clip-path:inset(50%)!important",
      "contain:strict!important",
      "z-index:-1!important"
    ].join(";");
    hostParent.append(host);
    return host;
  };

  async function start(record) {
    if (!record || record.systemPackage === true || record.baseImage === true) return [];
    const activities = (record.activities || []).filter(item => item.background === true);
    if (!activities.length) return [];
    const session = await registerApp(record);
    if (!session) throw Object.assign(new Error("Background app process is unavailable"), { code: "ENOTCONN" });
    const started = [];
    for (const activity of activities) {
      const key = record.id + "::" + activity.id;
      if (mounts.has(key)) { started.push(mounts.get(key)); continue; }
      const root = documentRef.createElement("div");
      root.dataset.backgroundApp = record.id;
      root.dataset.backgroundActivity = activity.id;
      ensureHost().append(root);
      try {
        const mounted = await activityManager.mountScreen(record.id, activity.id, root, { uid: session.uid });
        const item = { key, appId: record.id, activityId: activity.id, root, ...mounted };
        mounts.set(key, item);
        started.push(item);
      } catch (error) {
        root.remove();
        throw error;
      }
    }
    return started;
  }

  async function stop(appId) {
    const selected = [...mounts.values()].filter(item => item.appId === appId);
    for (const item of selected) {
      mounts.delete(item.key);
      try { await item.dispose?.(); }
      finally { item.root.remove(); }
    }
    if (mounts.size === 0) {
      host?.remove();
      host = null;
    }
    return selected.length;
  }

  async function stopAll() {
    for (const appId of new Set([...mounts.values()].map(item => item.appId))) await stop(appId);
  }

  return Object.freeze({ start, stop, stopAll, list: () => [...mounts.values()].map(({ key, appId, activityId, processId }) => ({ key, appId, activityId, processId })) });
}
