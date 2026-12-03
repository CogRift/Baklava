import { KernelError } from "./contracts.js";

const SEGMENT = /^[^/\\\x00-\x1f\x7f]+$/u;
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;

/** App-owned filesystem facade. Paths are relative to /users/<uid>/scoped/<app-id>/data/. */
export class UserFilesystemApi {
  #kernel;

  constructor(kernel) {
    if (!kernel || typeof kernel.readFile !== "function" || typeof kernel.writeFile !== "function") {
      throw new TypeError("UserFilesystemApi requires Kernel filesystem syscalls");
    }
    this.#kernel = kernel;
  }

  #path(session, relative, { allowRoot = false } = {}) {
    if (typeof relative !== "string" || relative.length > 512 || relative.includes("\\") ||
        relative.includes("\0") || ENCODED_SEPARATOR.test(relative)) {
      throw new KernelError("EINVAL", "Invalid app-relative filesystem path");
    }
    if (relative === "" && allowRoot) {
      return "/users/" + session.uid + "/scoped/" + session.appId + "/data";
    }
    if (!relative || relative.startsWith("/") || relative.endsWith("/") || relative.includes("//")) {
      throw new KernelError("EINVAL", "Filesystem paths must be relative and contain no empty segments");
    }
    const parts = relative.split("/");
    if (parts.some(part => part === "." || part === ".." || !SEGMENT.test(part) || part.length > 128)) {
      throw new KernelError("EACCES", "Filesystem traversal or invalid path segment rejected");
    }
    return "/users/" + session.uid + "/scoped/" + session.appId + "/data/" + parts.join("/");
  }

  readFile(session, path) { return this.#kernel.readFile(session, this.#path(session, path)); }
  writeFile(session, path, value) { return this.#kernel.writeFile(session, this.#path(session, path), value); }
  unlink(session, path) { return this.#kernel.unlink(session, this.#path(session, path)); }
  rename(session, from, to) {
    return this.#kernel.rename(session, this.#path(session, from), this.#path(session, to));
  }
  list(session, path = "") { return this.#kernel.list(session, this.#path(session, path, { allowRoot: true })); }
  stat(session, path = "") { return this.#kernel.stat(session, this.#path(session, path, { allowRoot: true })); }
  lstat(session, path = "") { return this.#kernel.lstat(session, this.#path(session, path, { allowRoot: true })); }
  mkdir(session, path, options = {}) { return this.#kernel.mkdir(session, this.#path(session, path), options); }
  rmdir(session, path) { return this.#kernel.rmdir(session, this.#path(session, path)); }
  symlink(session, target, linkPath) {
    const safeLink = this.#path(session, linkPath);
    const linkParent = linkPath.includes("/") ? linkPath.slice(0, linkPath.lastIndexOf("/")) : "";
    const targetFromParent = linkParent ? linkParent + "/" + target : target;
    this.#path(session, targetFromParent);
    return this.#kernel.symlink(session, target, safeLink);
  }
  readlink(session, path) { return this.#kernel.readlink(session, this.#path(session, path)); }
  mkfifo(session, path) { return this.#kernel.mkfifo(session, this.#path(session, path)); }
  fsync(session, path = "") { return this.#kernel.fsync(session, this.#path(session, path, { allowRoot: true })); }
}
