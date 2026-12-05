import { KernelError } from "./contracts.js";

const NAME = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

function scopedPath(root, session, name) {
  if (!NAME.test(name) || name.includes("..")) throw new KernelError("EINVAL", "Invalid scoped key");
  const userUid = session.userUid || session.uid;
  const distribution = session.packageDistribution || "user";
  const ownerUid = session.packageOwnerUid || session.uid;
  return `/${root}/${userUid}/${distribution}/${ownerUid}/${session.appId}/${name}`;
}

export class ScopedStore {
  #kernel;
  constructor(kernel) { this.#kernel = kernel; }

  // Write session-private temporary data under /tmp/scoped/<userUid>/<distribution>/<ownerUid>/<app-id>/.
  writeTemp(session, name, value) {
    return this.#kernel.writeFile(session, scopedPath("tmp/scoped", session, name), value);
  }

  // Read only the current session's temporary data from /tmp/scoped/.
  readTemp(session, name) {
    return this.#kernel.readFile(session, scopedPath("tmp/scoped", session, name));
  }

  // Write session-private cache data under /cache/scoped/<userUid>/<distribution>/<ownerUid>/<app-id>/.
  writeCache(session, name, value) {
    return this.#kernel.writeFile(session, scopedPath("cache/scoped", session, name), value);
  }

  // Read only the current session's cache data from /cache/scoped/.
  readCache(session, name) {
    return this.#kernel.readFile(session, scopedPath("cache/scoped", session, name));
  }
}
