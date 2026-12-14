function resetError(area, cause) {
  const detail = cause?.message ? String(cause.message) : String(cause || "unknown error");
  const error = new Error(`Reset could not clear ${area}: ${detail}`);
  error.code = cause?.code === "EBUSY" ? "EBUSY" : "EIO";
  if (cause) error.cause = cause;
  return error;
}

function clearWebStorage(globalRef, propertyName) {
  let storage;
  try {
    storage = globalRef[propertyName];
    if (storage == null) return false;
    if (typeof storage.clear !== "function") {
      throw new Error(`${propertyName} does not expose clear()`);
    }
    storage.clear();
    return true;
  } catch (error) {
    throw resetError(propertyName, error);
  }
}

function cookiePaths(pathname) {
  const paths = new Set(["/"]);
  const parts = String(pathname || "/").split("/").filter(Boolean);
  let prefix = "";
  for (const part of parts) {
    prefix += `/${part}`;
    paths.add(prefix);
    paths.add(`${prefix}/`);
  }
  return [...paths];
}

function clearAccessibleCookies(documentRef, locationRef) {
  if (!documentRef) return 0;

  try {
    const current = String(documentRef.cookie || "");
    const names = [...new Set(current.split(";")
      .map(part => part.split("=", 1)[0].trim())
      .filter(Boolean))];
    if (!names.length) return 0;

    const paths = cookiePaths(locationRef?.pathname);
    const hostname = String(locationRef?.hostname || "");
    const domains = [null, hostname, hostname ? `.${hostname}` : null]
      .filter((value, index, values) => value !== null && values.indexOf(value) === index);
    domains.unshift(null);

    for (const name of names) {
      for (const path of paths) {
        for (const domain of domains) {
          const domainAttribute = domain ? `; domain=${domain}` : "";
          documentRef.cookie =
            `${name}=; Max-Age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=${path}${domainAttribute}; SameSite=Lax`;
        }
      }
    }

    const remaining = new Set(String(documentRef.cookie || "").split(";")
      .map(part => part.split("=", 1)[0].trim())
      .filter(Boolean));
    const uncleared = names.filter(name => remaining.has(name));
    if (uncleared.length) {
      throw new Error(`Cookies remain accessible: ${uncleared.join(", ")}`);
    }
    return names.length;
  } catch (error) {
    throw resetError("site cookies", error);
  }
}

async function unregisterServiceWorkers(serviceWorkerContainer) {
  if (!serviceWorkerContainer) return 0;
  if (typeof serviceWorkerContainer.getRegistrations !== "function") return 0;

  try {
    const registrations = await serviceWorkerContainer.getRegistrations();
    let removed = 0;
    for (const registration of registrations) {
      if (typeof registration?.unregister !== "function") {
        throw new Error("A Service Worker registration cannot be unregistered");
      }
      const didUnregister = await registration.unregister();
      if (didUnregister === false) {
        throw new Error("A Service Worker registration refused to unregister");
      }
      removed += 1;
    }
    return removed;
  } catch (error) {
    throw resetError("Service Worker registrations", error);
  }
}

async function deleteCacheStorage(cacheStorage) {
  if (!cacheStorage) return 0;
  if (typeof cacheStorage.keys !== "function" || typeof cacheStorage.delete !== "function") {
    throw resetError("Cache Storage", new Error("Cache Storage API is incomplete"));
  }

  try {
    const names = await cacheStorage.keys();
    for (const name of names) {
      const deleted = await cacheStorage.delete(name);
      if (!deleted) throw new Error(`Cache "${name}" could not be deleted`);
    }
    const remaining = await cacheStorage.keys();
    if (remaining.length) {
      throw new Error(`Cache Storage still contains: ${remaining.join(", ")}`);
    }
    return names.length;
  } catch (error) {
    throw resetError("Cache Storage", error);
  }
}

function deleteIndexedDatabase(indexedDB, name) {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.deleteDatabase(name);
    } catch (error) {
      reject(resetError(`IndexedDB database "${name}"`, error));
      return;
    }

    request.onsuccess = () => resolve(true);
    request.onerror = () => reject(resetError(
      `IndexedDB database "${name}"`,
      request.error || new Error("deleteDatabase failed")
    ));
    request.onblocked = () => {
      const error = new Error(
        `IndexedDB database "${name}" is still open in another tab; close other Baklava tabs and retry Reset`
      );
      error.code = "EBUSY";
      reject(error);
    };
  });
}

async function deleteOriginIndexedDatabases(indexedDB) {
  if (!indexedDB) return 0;
  if (typeof indexedDB.databases !== "function") {
    throw Object.assign(new Error("IndexedDB database enumeration is required for a complete origin reset"), { code: "ENOSYS" });
  }

  try {
    const databases = await indexedDB.databases();
    const names = [...new Set(databases
      .map(database => database?.name)
      .filter(name => typeof name === "string" && name.length > 0))];
    for (const name of names) await deleteIndexedDatabase(indexedDB, name);
    return names.length;
  } catch (error) {
    throw resetError("IndexedDB databases", error);
  }
}

async function clearOriginPrivateFiles(storageManager) {
  if (!storageManager || typeof storageManager.getDirectory !== "function") return 0;

  try {
    const root = await storageManager.getDirectory();
    if (!root || typeof root.entries !== "function" || typeof root.removeEntry !== "function") {
      throw new Error("Origin Private File System returned an invalid root directory");
    }

    const names = [];
    for await (const [name] of root.entries()) names.push(name);
    for (const name of names) {
      await root.removeEntry(name, { recursive: true });
    }

    const remaining = [];
    for await (const [name] of root.entries()) remaining.push(name);
    if (remaining.length) {
      throw new Error(`Origin Private File System still contains: ${remaining.join(", ")}`);
    }
    return names.length;
  } catch (error) {
    throw resetError("Origin Private File System", error);
  }
}

/**
 * Clears all browser-managed, same-origin state that Baklava can access.
 * The signed base image and files served by the deployment are intentionally
 * retained; the next navigation downloads them again as needed.
 */
export async function clearBrowserOriginData({ globalRef = globalThis } = {}) {
  const localStorage = clearWebStorage(globalRef, "localStorage");
  const sessionStorage = clearWebStorage(globalRef, "sessionStorage");
  const cookies = clearAccessibleCookies(globalRef.document, globalRef.location);
  const serviceWorkers = await unregisterServiceWorkers(globalRef.navigator?.serviceWorker);
  const caches = await deleteCacheStorage(globalRef.caches);
  const indexedDatabases = await deleteOriginIndexedDatabases(globalRef.indexedDB);
  const opfsEntries = await clearOriginPrivateFiles(globalRef.navigator?.storage);

  return Object.freeze({
    localStorage,
    sessionStorage,
    cookies,
    serviceWorkers,
    caches,
    indexedDatabases,
    opfsEntries
  });
}

/** Navigate to a cache-busted copy of the site's entry URL after reset succeeds. */
export function navigateToFreshBoot(globalRef = globalThis) {
  const locationRef = globalRef.location;
  if (!locationRef) {
    throw Object.assign(new Error("Reset cannot restart without a browser location"), { code: "ENOSYS" });
  }

  if (typeof locationRef.replace === "function" && typeof locationRef.href === "string") {
    try {
      const URLConstructor = globalRef.URL || URL;
      const target = new URLConstructor(locationRef.href);
      target.search = "";
      target.hash = "";
      target.searchParams.set("__baklava_reset", Date.now().toString(36));
      locationRef.replace(target.href);
      return true;
    } catch (error) {
      throw resetError("clean boot navigation", error);
    }
  }

  if (typeof locationRef.reload === "function") {
    locationRef.reload();
    return true;
  }

  throw Object.assign(new Error("Reset cannot restart: Location API is unavailable"), { code: "ENOSYS" });
}
