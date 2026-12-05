import { KernelError } from "./contracts.js";

const SEGMENT = /^[^/\\\x00-\x1f\x7f]+$/u;
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;

/** Session-bound VFS facade. App-relative, home/ and exact app/<appId>/ paths are logical aliases; the Kernel authorizes every resolved mount. */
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
    // A validated absolute path is passed through unchanged. The Kernel remains
    // the authority for every mount and capability; this facade does not elevate it.
    if (relative.startsWith("/")) {
      if (session?.isPrivApp !== true) {
        throw new KernelError("EACCES", "Absolute filesystem paths require a privileged application session");
      }
      if (relative !== "/" && (relative.endsWith("/") || relative.includes("//"))) {
        throw new KernelError("EINVAL", "Absolute filesystem paths must be normalized");
      }
      const absoluteParts = relative === "/" ? [] : relative.slice(1).split("/");
      if (absoluteParts.some(part => part === "." || part === ".." ||
          !SEGMENT.test(part) || part.length > 128)) {
        throw new KernelError("EACCES", "Filesystem traversal or invalid path segment rejected");
      }
      return relative;
    }
    // CodeSpace state remains a separate narrowly-scoped system service mount.
    if (relative === "/state/codespaces/index.json" ||
        /^\/state\/codespaces\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.json$/.test(relative)) {
      return relative;
    }
    if (relative === "" && allowRoot) {
      return this.#kernel.resolveAppDataPath(session, session.appId);
    }
    const parts = relative.split("/");
    if (parts.some(part => part === "." || part === ".." || !SEGMENT.test(part) || part.length > 128)) {
      throw new KernelError("EACCES", "Filesystem traversal or invalid path segment rejected");
    }
    if (parts[0] === "home") {
      return "/users/" + (session.userUid || session.uid) + "/home" + (parts.length > 1 ? "/" + parts.slice(1).join("/") : "");
    }
    if (parts[0] === "app") {
      let targetAppId = parts[1] || "";
      let targetIdentity = null;
      let suffix = parts.slice(2);
      if (["system", "user"].includes(parts[1])) {
        const distribution = parts[1];
        const ownerUid = parts[2] || "";
        targetAppId = parts[3] || "";
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(ownerUid) ||
            (distribution === "system" && ownerUid !== "system") ||
            (distribution === "user" && ownerUid === "system")) {
          throw new KernelError("EINVAL", "App filesystem path requires a valid target owner identity");
        }
        targetIdentity = { distribution, ownerUid };
        suffix = parts.slice(4);
      }
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(targetAppId)) {
        throw new KernelError("EINVAL", "App filesystem path requires an exact target app ID");
      }
      const root = this.#kernel.resolveAppDataPath(session, targetAppId, targetIdentity);
      return suffix.length ? root + "/" + suffix.join("/") : root;
    }
    if (!relative || relative.startsWith("/") || relative.endsWith("/") || relative.includes("//")) {
      throw new KernelError("EINVAL", "Filesystem paths must be relative and contain no empty segments");
    }
    return this.#kernel.resolveAppDataPath(session, session.appId) + "/" + parts.join("/");
  }

  readFile(session, path) { return this.#kernel.readFile(session, this.#path(session, path)); }
  writeFile(session, path, value, expectedSha256 = null, expectedVersionId = null) {
    return this.#kernel.writeFile(session, this.#path(session, path), value, expectedSha256, expectedVersionId);
  }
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

const ROUTER_FILESYSTEM_ACTIONS = Object.freeze({
  readFile: (filesystem, session, args) => filesystem.readFile(session, args[0]),
  writeFile: (filesystem, session, args) => filesystem.writeFile(session, args[0], args[1]),
  unlink: (filesystem, session, args) => filesystem.unlink(session, args[0]),
  rename: (filesystem, session, args) => filesystem.rename(session, args[0], args[1]),
  list: (filesystem, session, args) => filesystem.list(session, args[0] ?? ""),
  stat: (filesystem, session, args) => filesystem.stat(session, args[0] ?? ""),
  lstat: (filesystem, session, args) => filesystem.lstat(session, args[0] ?? ""),
  mkdir: (filesystem, session, args) => filesystem.mkdir(session, args[0], args[1] || {}),
  rmdir: (filesystem, session, args) => filesystem.rmdir(session, args[0]),
  symlink: (filesystem, session, args) => filesystem.symlink(session, args[0], args[1]),
  readlink: (filesystem, session, args) => filesystem.readlink(session, args[0]),
  mkfifo: (filesystem, session, args) => filesystem.mkfifo(session, args[0]),
  fsync: (filesystem, session, args) => filesystem.fsync(session, args[0] ?? "")
});

const TRANSFER_CHUNK_BYTES = 12 * 1024;
const TRANSFER_MAX_FILE_BYTES = 16 * 1024 * 1024;
const TRANSFER_MAX_HANDLES_PER_SESSION = 8;
const TRANSFER_MAX_BUFFERED_BYTES = 32 * 1024 * 1024;
const TRANSFER_TTL_MS = 60_000;

function filesystemError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function transferBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === "string") return new TextEncoder().encode(value);
  throw filesystemError("EINVAL", "Filesystem transfer data must be bytes or a string");
}

function sameSession(a, b) {
  return a === b && a?.sessionEpoch === b?.sessionEpoch;
}

/** Kernel-owned Router provider. Large file bodies stay in this supervisor-side
 * provider and cross IPC only as bounded chunks. Opaque handles are bound to the
 * exact authenticated session and expire; write data is committed atomically. */
export function createKernelFilesystemRouterHandler(filesystem) {
  if (!filesystem || Object.keys(ROUTER_FILESYSTEM_ACTIONS).some(name =>
    typeof filesystem[name] !== "function")) {
    throw new TypeError("Kernel filesystem Router provider requires the complete filesystem facade");
  }
  const transfers = new Map();
  let bufferedBytes = 0;

  const sweep = () => {
    const now = Date.now();
    for (const [id, transfer] of transfers) {
      if (transfer.expiresAt > now) continue;
      bufferedBytes -= transfer.buffer.byteLength;
      transfers.delete(id);
    }
  };
  const createHandle = (session, mode, path, buffer, expectedSha256 = null) => {
    sweep();
    const owned = [...transfers.values()].filter(item => sameSession(item.session, session)).length;
    if (owned >= TRANSFER_MAX_HANDLES_PER_SESSION) throw filesystemError("EMFILE", "Too many active filesystem transfers");
    if (buffer.byteLength > TRANSFER_MAX_FILE_BYTES || bufferedBytes + buffer.byteLength > TRANSFER_MAX_BUFFERED_BYTES) {
      throw filesystemError("ENOSPC", "Filesystem transfer staging budget is exhausted");
    }
    if (typeof globalThis.crypto?.randomUUID !== "function") throw filesystemError("ENOSYS", "Secure transfer handles are unavailable");
    const id = globalThis.crypto.randomUUID();
    const transfer = { id, session, mode, path, buffer, expectedSha256, offset: 0, expiresAt: Date.now() + TRANSFER_TTL_MS };
    transfers.set(id, transfer);
    bufferedBytes += buffer.byteLength;
    return transfer;
  };
  const getHandle = (session, id, mode) => {
    sweep();
    const transfer = transfers.get(id);
    if (!transfer || !sameSession(transfer.session, session) || transfer.mode !== mode) {
      throw filesystemError("ESTALE", "Filesystem transfer handle is invalid, expired or belongs to another session");
    }
    transfer.expiresAt = Date.now() + TRANSFER_TTL_MS;
    return transfer;
  };
  const release = transfer => {
    if (transfers.delete(transfer.id)) bufferedBytes -= transfer.buffer.byteLength;
  };

  const actions = {
    ...ROUTER_FILESYSTEM_ACTIONS,
    // Prevent accidental whole-file payloads from bypassing the handle protocol.
    readFile() { throw filesystemError("EOPNOTSUPP", "Use beginRead/readChunk for filesystem data"); },
    writeFile() { throw filesystemError("EOPNOTSUPP", "Use beginWrite/writeChunk/commitWrite for filesystem data"); },
    async beginRead(_filesystem, session, args) {
      const path = args[0];
      const data = transferBytes(await filesystem.readFile(session, path));
      if (data.byteLength > TRANSFER_MAX_FILE_BYTES) throw filesystemError("EFBIG", "User file exceeds 16 MiB");
      const transfer = createHandle(session, "read", path, data.slice());
      return { handle: transfer.id, size: transfer.buffer.byteLength, chunkBytes: TRANSFER_CHUNK_BYTES };
    },
    async readChunk(_filesystem, session, args) {
      const transfer = getHandle(session, args[0], "read");
      const offset = args[1];
      const length = args[2] ?? TRANSFER_CHUNK_BYTES;
      if (!Number.isSafeInteger(offset) || offset !== transfer.offset ||
          !Number.isInteger(length) || length < 1 || length > TRANSFER_CHUNK_BYTES) {
        throw filesystemError("EINVAL", "Invalid or out-of-order filesystem read chunk");
      }
      // Re-authorize every chunk against current Kernel grants and path scope.
      await filesystem.stat(session, transfer.path);
      const end = Math.min(transfer.buffer.byteLength, offset + length);
      const data = transfer.buffer.slice(offset, end);
      transfer.offset = end;
      const eof = end >= transfer.buffer.byteLength;
      if (eof) release(transfer);
      return { data, offset, nextOffset: end, eof };
    },
    async closeRead(_filesystem, session, args) {
      const transfer = getHandle(session, args[0], "read");
      release(transfer);
      return { closed: true };
    },
    beginWrite(_filesystem, session, args) {
      const path = args[0];
      const size = args[1];
      if (!Number.isSafeInteger(size) || size < 0 || size > TRANSFER_MAX_FILE_BYTES) {
        throw filesystemError(size > TRANSFER_MAX_FILE_BYTES ? "EFBIG" : "EINVAL", "Invalid filesystem write size (maximum 16 MiB)");
      }
      const expectedSha256 = args[2] ?? null;
      const expectedVersionId = args[3] ?? null;
      if ((expectedSha256 === null) !== (expectedVersionId === null) ||
          (expectedSha256 !== null && (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expectedSha256)))) {
        throw filesystemError("EINVAL", "Conditional filesystem writes require both SHA-256 and object version");
      }
      if (expectedVersionId !== null && (typeof expectedVersionId !== "string" || !/^v1:[a-f0-9]{64}$/i.test(expectedVersionId))) {
        throw filesystemError("EINVAL", "Conditional filesystem write requires an opaque file object version");
      }
      const transfer = createHandle(session, "write", path, new Uint8Array(size), expectedSha256);
      transfer.expectedVersionId = expectedVersionId;
      return { handle: transfer.id, size, chunkBytes: TRANSFER_CHUNK_BYTES };
    },
    writeChunk(_filesystem, session, args) {
      const transfer = getHandle(session, args[0], "write");
      const offset = args[1];
      const data = transferBytes(args[2]);
      if (!Number.isSafeInteger(offset) || offset !== transfer.offset ||
          data.byteLength < 1 || data.byteLength > TRANSFER_CHUNK_BYTES ||
          offset + data.byteLength > transfer.buffer.byteLength) {
        throw filesystemError("EINVAL", "Invalid or out-of-order filesystem write chunk");
      }
      transfer.buffer.set(data, offset);
      transfer.offset += data.byteLength;
      return { bytesWritten: data.byteLength, nextOffset: transfer.offset };
    },
    async commitWrite(_filesystem, session, args) {
      const transfer = getHandle(session, args[0], "write");
      if (transfer.offset !== transfer.buffer.byteLength) {
        throw filesystemError("ENODATA", "Filesystem write is incomplete; file was not changed");
      }
      // One Kernel write syscall performs the existing atomic/durable commit.
      const result = await filesystem.writeFile(session, transfer.path, transfer.buffer,
        transfer.expectedSha256, transfer.expectedVersionId ?? null);
      release(transfer);
      return result;
    },
    abortWrite(_filesystem, session, args) {
      const transfer = getHandle(session, args[0], "write");
      release(transfer);
      return { aborted: true };
    }
  };

  return Object.freeze({
    stateless: true,
    async process(request, context) {
      const session = context?.session;
      if (!session) throw filesystemError("EACCES", "Filesystem Router request has no authenticated session");
      const action = request?.action;
      const invoke = actions[action];
      if (!invoke) throw filesystemError("ENOSYS", "Unknown Kernel filesystem API operation");
      const args = Array.isArray(request.args) ? request.args : (() => {
        switch (action) {
          case "writeFile": return [request.path, request.data ?? request.value];
          case "rename": return [request.from, request.to];
          case "symlink": return [request.target, request.linkPath];
          case "mkdir": return [request.path, request.options || {}];
          case "list": case "stat": case "lstat": case "fsync":
            return [request.path ?? ""];
          default: return [request.path];
        }
      })();
      return invoke(filesystem, session, args);
    }
  });
}

/** App-facing filesystem facade. Every operation crosses the Kernel Router;
 * authorization and namespace checks remain in the Kernel filesystem syscall. */
export class RouterFilesystemApi {
  #router;
  #ready;

  constructor(router, ready = Promise.resolve()) {
    if (!router || typeof router.process !== "function") {
      throw new TypeError("RouterFilesystemApi requires Kernel Router API");
    }
    this.#router = router;
    this.#ready = Promise.resolve(ready);
  }

  async #call(session, action, args) {
    await this.#ready;
    return this.#router.process(session, "system.filesystem", { action, args });
  }

  beginRead(session, path) { return this.#call(session, "beginRead", [path]); }
  readChunk(session, handle, offset, length = TRANSFER_CHUNK_BYTES) {
    return this.#call(session, "readChunk", [handle, offset, length]);
  }
  closeRead(session, handle) { return this.#call(session, "closeRead", [handle]); }
  beginWrite(session, path, size, expectedSha256 = null, expectedVersionId = null) {
    return this.#call(session, "beginWrite", [path, size, expectedSha256, expectedVersionId]);
  }
  writeChunk(session, handle, offset, data) {
    return this.#call(session, "writeChunk", [handle, offset, data]);
  }
  commitWrite(session, handle) { return this.#call(session, "commitWrite", [handle]); }
  abortWrite(session, handle) { return this.#call(session, "abortWrite", [handle]); }

  async readFile(session, path) {
    const transfer = await this.beginRead(session, path);
    const output = new Uint8Array(transfer.size);
    let offset = 0;
    try {
      while (offset < transfer.size) {
        const part = await this.readChunk(session, transfer.handle, offset, transfer.chunkBytes);
        if (!(part.data instanceof Uint8Array) || part.offset !== offset || part.nextOffset <= offset ||
            part.nextOffset > transfer.size) throw filesystemError("EIO", "Invalid filesystem read chunk response");
        output.set(part.data, offset);
        offset = part.nextOffset;
        if (part.eof !== (offset === transfer.size)) throw filesystemError("EIO", "Filesystem read transfer ended unexpectedly");
      }
      if (transfer.size === 0) await this.closeRead(session, transfer.handle);
      return output;
    } catch (error) {
      await this.closeRead(session, transfer.handle).catch(() => {});
      throw error;
    }
  }

  async writeFile(session, path, value, expectedSha256 = null, expectedVersionId = null) {
    const data = transferBytes(value);
    const transfer = await this.beginWrite(session, path, data.byteLength, expectedSha256, expectedVersionId);
    let offset = 0;
    try {
      while (offset < data.byteLength) {
        const end = Math.min(data.byteLength, offset + transfer.chunkBytes);
        const part = data.slice(offset, end);
        const result = await this.writeChunk(session, transfer.handle, offset, part);
        if (result.nextOffset !== end) throw filesystemError("EIO", "Filesystem write chunk acknowledgement mismatch");
        offset = end;
      }
      return await this.commitWrite(session, transfer.handle);
    } catch (error) {
      await this.abortWrite(session, transfer.handle).catch(() => {});
      throw error;
    }
  }
  unlink(session, path) { return this.#call(session, "unlink", [path]); }
  rename(session, from, to) { return this.#call(session, "rename", [from, to]); }
  list(session, path = "") { return this.#call(session, "list", [path]); }
  stat(session, path = "") { return this.#call(session, "stat", [path]); }
  lstat(session, path = "") { return this.#call(session, "lstat", [path]); }
  mkdir(session, path, options = {}) { return this.#call(session, "mkdir", [path, options]); }
  rmdir(session, path) { return this.#call(session, "rmdir", [path]); }
  symlink(session, target, linkPath) { return this.#call(session, "symlink", [target, linkPath]); }
  readlink(session, path) { return this.#call(session, "readlink", [path]); }
  mkfifo(session, path) { return this.#call(session, "mkfifo", [path]); }
  fsync(session, path = "") { return this.#call(session, "fsync", [path]); }
}
