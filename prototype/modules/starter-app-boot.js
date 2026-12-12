/**
 * One-time, per-user installation of the small Baklava starter-app set.
 * These are ordinary signed User packages, never members of the system image.
 * The marker records that an app was initially provisioned so an explicit
 * user uninstall is not silently undone on the next boot.
 */
export const STARTER_USER_APPS = Object.freeze([
  Object.freeze({
    id: "com.baklava.files",
    version: "1.0.18",
    filename: "com.baklava.files-1.0.18.bap",
    url: "prototype/packages/releases/com.baklava.files-1.0.18.bap"
  }),
  Object.freeze({
    id: "com.baklava.tone-player",
    version: "1.0.2",
    filename: "com.baklava.tone-player-1.0.2.bap",
    url: "prototype/packages/releases/com.baklava.tone-player-1.0.2.bap"
  })
]);

const STARTER_IDS = new Set(STARTER_USER_APPS.map(item => item.id));
const SAFE_UID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function markerKey(uid) {
  return "system/starter-apps/" + uid;
}

function completedFromMarker(marker, uid) {
  if (marker?.schema !== "baklava-starter-user-apps-v1" || marker.uid !== uid ||
      !Array.isArray(marker.completedApps) || marker.completedApps.length > STARTER_USER_APPS.length ||
      !Number.isSafeInteger(marker.updatedAt) || marker.updatedAt < 0) return new Set();
  return new Set(marker.completedApps.filter(id => STARTER_IDS.has(id)));
}

function compareVersions(left, right) {
  const parse = value => String(value || "0").split(".").map(part => Number.parseInt(part, 10));
  const a = parse(left), b = parse(right);
  for (let index = 0; index < 3; index++) {
    const delta = (a[index] || 0) - (b[index] || 0);
    if (delta) return delta < 0 ? -1 : 1;
  }
  return 0;
}

function namedPackageFile(bytes, filename) {
  const blob = new Blob([bytes], { type: "application/vnd.baklava.app+zip" });
  if (typeof globalThis.File === "function") return new File([blob], filename, { type: blob.type });
  Object.defineProperty(blob, "name", { value: filename, configurable: true });
  return blob;
}

/**
 * Install the curated starter applications for one authenticated user.
 * A failure for one package is isolated and does not prevent the other app
 * or the rest of the operating system from starting.
 */
export async function provisionStarterUserApps({
  durableStore,
  installer,
  uid = "local",
  fetcher = globalThis.fetch,
  baseUrl = globalThis.location?.href || "http://localhost/"
} = {}) {
  if (!durableStore || typeof durableStore.get !== "function" ||
      typeof durableStore.commit !== "function" ||
      typeof installer?.listPackages !== "function" || typeof installer?.preview !== "function" ||
      typeof installer?.install !== "function" || typeof installer?.update !== "function" ||
      typeof uid !== "string" || !SAFE_UID.test(uid) || typeof fetcher !== "function") {
    const missing = [];
    if (typeof durableStore?.get !== "function") missing.push("durableStore.get");
    if (typeof durableStore?.commit !== "function") missing.push("durableStore.commit");
    for (const method of ["listPackages", "preview", "install", "update"]) {
      if (typeof installer?.[method] !== "function") missing.push("installer." + method);
    }
    if (typeof uid !== "string" || !SAFE_UID.test(uid)) missing.push("valid uid");
    if (typeof fetcher !== "function") missing.push("fetcher");
    throw new TypeError("Starter application provisioning dependencies are missing: " + missing.join(", "));
  }

  const key = markerKey(uid);
  let lease = null;
  if (typeof durableStore.acquireLease === "function") {
    lease = await durableStore.acquireLease("system/starter-apps/locks/" + uid, { ttlMs: 120000 });
  }
  const completed = completedFromMarker(await durableStore.get(key), uid);
  const installed = [];
  const updated = [];
  const skipped = [];
  const failed = [];
  const base = new URL(baseUrl);
  const releasesRoot = new URL("prototype/packages/releases/", base);

  const persistMarker = async () => {
    const marker = {
      schema: "baklava-starter-user-apps-v1",
      uid,
      completedApps: STARTER_USER_APPS.filter(item => completed.has(item.id)).map(item => item.id),
      updatedAt: Date.now()
    };
    if (lease) {
      await lease.renew();
      await lease.commit([{ type: "put", key, value: marker }]);
    } else {
      await durableStore.commit([{ type: "put", key, value: marker }]);
    }
  };

  try {
    for (const descriptor of STARTER_USER_APPS) {
      try {
        const existing = installer.listPackages(uid).find(item =>
          item.id === descriptor.id && item.distribution === "user" && item.ownerUid === uid
        );
        // The completion marker prevents reinstalling an app the user removed,
        // but must never pin an installed package to an obsolete version.
        if (!existing && completed.has(descriptor.id)) {
          skipped.push({ id: descriptor.id, reason: "already-provisioned" });
          continue;
        }
        if (existing && compareVersions(existing.version, descriptor.version) >= 0) {
          completed.add(descriptor.id);
          skipped.push({ id: descriptor.id, reason: "already-installed" });
          await persistMarker();
          continue;
        }

        const packageUrl = new URL(descriptor.url, base);
        const relativePackagePath = packageUrl.pathname.startsWith(releasesRoot.pathname)
          ? packageUrl.pathname.slice(releasesRoot.pathname.length)
          : "";
        if (packageUrl.origin !== base.origin ||
            !/^[a-z0-9._-]+\.bap$/i.test(relativePackagePath)) {
          throw Object.assign(new Error("Starter package URL is outside the same-origin releases directory"), { code: "EACCES" });
        }
        const response = await fetcher(packageUrl.href, { cache: "no-store" });
        if (!response?.ok) {
          throw Object.assign(new Error("Starter package download failed: HTTP " + (response?.status || "error")), { code: "EIO" });
        }
        const file = namedPackageFile(await response.arrayBuffer(), descriptor.filename);
        const preview = await installer.preview(file);
        if (preview.id !== descriptor.id || preview.version !== descriptor.version ||
            !preview.signaturePresent || !preview.signature) {
          throw Object.assign(new Error("Starter package identity, version or signature does not match the built-in descriptor"), { code: "E_INTEGRITY" });
        }
        if (lease) await lease.renew();
        const record = existing
          ? await installer.update(file, true, uid, "user")
          : await installer.install(file, true, {
              mode: "isolation",
              distribution: "user",
              ownerUid: uid,
              privilegeLevel: "normal"
            });
        if (record.id !== descriptor.id || record.distribution !== "user" ||
            record.ownerUid !== uid || record.privilegeLevel !== "normal" ||
            record.systemPackage === true || record.baseImage === true) {
          throw Object.assign(new Error("Starter package was not installed with ordinary User identity and Normal privilege"), { code: "E_INTEGRITY" });
        }
        completed.add(descriptor.id);
        if (existing) updated.push({ id: descriptor.id, fromVersion: existing.version, version: descriptor.version });
        else installed.push({ id: descriptor.id, version: descriptor.version });
        await persistMarker();
      } catch (error) {
        failed.push({ id: descriptor.id, code: error?.code || "EIO", message: String(error?.message || error) });
      }
    }
    return Object.freeze({
      uid,
      installed: Object.freeze(installed),
      updated: Object.freeze(updated),
      skipped: Object.freeze(skipped),
      failed: Object.freeze(failed),
      completedApps: Object.freeze([...completed])
    });
  } finally {
    try { await lease?.release(); } catch {}
  }
}
