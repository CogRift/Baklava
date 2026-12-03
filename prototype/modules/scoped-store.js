import { KernelError } from "./contracts.js";

const NAME = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

function scopedPath(root, session, name) {
  if (!NAME.test(name) || name.includes("..")) throw new KernelError("EINVAL", "Invalid scoped key");
  return `/${root}/${session.uid}/${session.appId}/${name}`;
}

export class ScopedStore {
  #kernel;
  constructor(kernel) { this.#kernel = kernel; }

  // Write session-private temporary data under /tmp/scoped/<uid>/<app-id>/.
  writeTemp(session, name, value) {
    return this.#kernel.writeFile(session, scopedPath("tmp/scoped", session, name), value);
  }

  // Read only the current session's temporary data from /tmp/scoped/.
  readTemp(session, name) {
    return this.#kernel.readFile(session, scopedPath("tmp/scoped", session, name));
  }

  // Write session-private cache data under /cache/scoped/<uid>/<app-id>/.
  writeCache(session, name, value) {
    return this.#kernel.writeFile(session, scopedPath("cache/scoped", session, name), value);
  }

  // Read only the current session's cache data from /cache/scoped/.
  readCache(session, name) {
    return this.#kernel.readFile(session, scopedPath("cache/scoped", session, name));
  }
}
