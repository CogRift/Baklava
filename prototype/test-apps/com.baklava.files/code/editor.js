const FILE_MANAGER_APP_ID = "com.baklava.files";
const MAX_EDIT_BYTES = 16 * 1024 * 1024;
const CHUNK_BYTES = 12 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const bytesOf = value => value instanceof Uint8Array ? value :
  value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || 0);

function permissionFor(path, mode, readOnly = false, rootAccess = false) {
  if (rootAccess) return null;
  if (path.startsWith("/")) {
    if (readOnly && mode !== "read") {
      throw Object.assign(new Error("System files are read-only without the Root profile"), { code: "EROFS" });
    }
    return {
      capability: mode === "write" ? "files.system.write" : "files.system.read",
      scope: {}
    };
  }
  if (path === "home" || path.startsWith("home/")) {
    return { capability: "files.home." + mode, scope: { path: "home", mode } };
  }
  if (path.startsWith("app/")) {
    const targetAppId = path.split("/")[1] || "";
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(targetAppId)) {
      throw Object.assign(new Error("Invalid target application path"), { code: "EINVAL" });
    }
    if (targetAppId !== FILE_MANAGER_APP_ID) {
      return { capability: "files.app." + mode, scope: { targetAppId, mode } };
    }
  }
  return null;
}

async function readFileBytes(core, path, assertUsable) {
  assertUsable();
  const transfer = await core.fs.beginRead(path);
  if (!transfer || typeof transfer.handle !== "string" ||
      !Number.isSafeInteger(transfer.size) || transfer.size < 0 || transfer.size > MAX_EDIT_BYTES ||
      !Number.isInteger(transfer.chunkBytes) || transfer.chunkBytes < 1 || transfer.chunkBytes > CHUNK_BYTES) {
    if (typeof transfer?.handle === "string") await core.fs.closeRead(transfer.handle).catch(() => {});
    throw Object.assign(new Error("Invalid or oversized file transfer"), { code: transfer?.size > MAX_EDIT_BYTES ? "EFBIG" : "EIO" });
  }
  const output = new Uint8Array(transfer.size);
  let offset = 0;
  try {
    while (offset < transfer.size) {
      assertUsable();
      const part = await core.fs.readChunk(transfer.handle, offset, transfer.chunkBytes);
      const data = bytesOf(part?.data);
      if (part?.offset !== offset || data.byteLength < 1 ||
          part.nextOffset !== offset + data.byteLength || part.nextOffset > transfer.size ||
          part.eof !== (part.nextOffset === transfer.size)) {
        throw Object.assign(new Error("Invalid file-transfer chunk"), { code: "EIO" });
      }
      output.set(data, offset);
      offset = part.nextOffset;
    }
    if (transfer.size === 0) await core.fs.closeRead(transfer.handle);
    return output;
  } catch (error) {
    if (!isStale(error)) await core.fs.closeRead(transfer.handle).catch(() => {});
    throw error;
  }
}

async function writeFileBytes(core, path, value, assertUsable) {
  const data = bytesOf(value);
  if (data.byteLength > MAX_EDIT_BYTES) {
    throw Object.assign(new Error("File exceeds the 16 MiB VFS editor limit"), { code: "EFBIG" });
  }
  assertUsable();
  const transfer = await core.fs.beginWrite(path, data.byteLength);
  if (!transfer || typeof transfer.handle !== "string" || transfer.size !== data.byteLength ||
      !Number.isInteger(transfer.chunkBytes) || transfer.chunkBytes < 1 || transfer.chunkBytes > CHUNK_BYTES) {
    if (typeof transfer?.handle === "string") await core.fs.abortWrite(transfer.handle).catch(() => {});
    throw Object.assign(new Error("Invalid file-write transfer"), { code: "EIO" });
  }
  let offset = 0;
  try {
    while (offset < data.byteLength) {
      assertUsable();
      const end = Math.min(data.byteLength, offset + transfer.chunkBytes);
      const result = await core.fs.writeChunk(transfer.handle, offset, data.slice(offset, end));
      if (result?.nextOffset !== end) throw Object.assign(new Error("Invalid file-write chunk"), { code: "EIO" });
      offset = end;
    }
    return await core.fs.commitWrite(transfer.handle);
  } catch (error) {
    if (!isStale(error)) await core.fs.abortWrite(transfer.handle).catch(() => {});
    throw error;
  }
}

function isStale(error) {
  return error?.code === "ESTALE" && /process or session has been invalidated/i.test(String(error?.message || ""));
}

export async function mount(root, { core }) {
  let disposed = false;
  let busy = false;
  let dirty = false;
  let sessionInvalidated = false;
  const args = core.process?.args?.intent?.data;
  let original = "";
  let originalHex = "";
  let binaryMode = args?.binary === true;
  let rootFilesystemAccess = false;
  let localeUnsubscribe = () => {};
  const path = typeof args?.path === "string" ? args.path : "";
  const name = typeof args?.name === "string" ? args.name : "";
  const readOnly = args?.readOnly === true;
  const t = key => core.i18n?.t?.(key) || key;

  function assertUsable() {
    if (disposed) throw Object.assign(new Error("Editor activity was disposed"), { code: "ABORT_ERR" });
    if (sessionInvalidated) throw Object.assign(new Error(t("activity.sessionInvalidated")), { code: "ESTALE" });
  }

  root.innerHTML = `
    <section class="files-editor-activity">
      <header class="files-editor-activity-header">
        <div class="files-editor-activity-heading">
          <div class="files-editor-activity-title" data-ui="title"></div>
          <div class="files-editor-activity-path" data-ui="path"></div>
        </div>
        <div class="files-editor-activity-actions">
          <button class="files-button files-button-primary" type="button" data-action="save" disabled></button>
        </div>
      </header>
      <div class="files-editor-activity-note" data-ui="note" hidden></div>
      <textarea class="files-editor files-editor-activity-text" data-ui="editor" spellcheck="false" hidden></textarea>
      <textarea class="files-editor files-editor-activity-text files-hex files-editor-activity-hex" data-ui="hex" spellcheck="false" autocapitalize="off" autocomplete="off" hidden></textarea>
      <footer class="files-editor-activity-status" data-ui="status" role="status" aria-live="polite"></footer>
    </section>`;

  const title = root.querySelector('[data-ui="title"]');
  const pathLabel = root.querySelector('[data-ui="path"]');
  const note = root.querySelector('[data-ui="note"]');
  const editor = root.querySelector('[data-ui="editor"]');
  const hex = root.querySelector('[data-ui="hex"]');
  const status = root.querySelector('[data-ui="status"]');
  const saveButton = root.querySelector('[data-action="save"]');

  function localize() {
    if (disposed) return;
    title.textContent = t("activity.editorTitle");
    pathLabel.textContent = path;
    saveButton.textContent = t("editor.save");
  }

  function updateButtons() {
    const activeEditor = binaryMode ? hex : editor;
    saveButton.disabled = readOnly || busy || sessionInvalidated || !dirty || activeEditor.hidden;
    saveButton.hidden = readOnly;
    editor.readOnly = readOnly;
    hex.readOnly = readOnly;
  }

  function toHex(bytes) {
    let output = "";
    for (let index = 0; index < bytes.length; index++) {
      if (index) output += index % 16 === 0 ? "\n" : " ";
      output += bytes[index].toString(16).padStart(2, "0");
    }
    return output;
  }

  function fromHex(value) {
    const compact = String(value).replace(/[\s,:_-]+/g, "");
    if (compact.length % 2 !== 0 || !/^[a-f0-9]*$/i.test(compact)) {
      throw Object.assign(new Error(t("editor.invalidHex")), { code: "EINVAL" });
    }
    const output = new Uint8Array(compact.length / 2);
    for (let index = 0; index < output.length; index++) {
      output[index] = Number.parseInt(compact.slice(index * 2, index * 2 + 2), 16);
    }
    return output;
  }

  function showBinary(bytes) {
    binaryMode = true;
    originalHex = toHex(bytes);
    hex.value = originalHex;
    hex.hidden = false;
    editor.hidden = true;
    note.hidden = false;
    note.textContent = t("editor.binary");
    status.textContent = t("activity.ready");
    updateButtons();
  }

  async function refreshRootAccess() {
    try {
      const writeGranted = await core.policy?.check?.("files.system.write", {});
      // This Kernel grant is Root-only by construction; avoid a second UI-side
      // capability check that can incorrectly fall back to home/app prompts.
      rootFilesystemAccess = writeGranted === true;
    } catch {
      rootFilesystemAccess = false;
    }
    return rootFilesystemAccess;
  }

  function showMessage(message, fatal = false) {
    if (disposed) return;
    note.hidden = false;
    note.textContent = message;
    status.textContent = fatal ? t("activity.sessionInvalidated") : "";
    if (fatal) {
      sessionInvalidated = true;
      for (const control of root.querySelectorAll("button,textarea")) control.disabled = true;
      root.classList.add("is-session-invalid");
    }
    updateButtons();
  }

  async function authorize(mode) {
    assertUsable();
    if (await refreshRootAccess()) return;
    const request = permissionFor(path, mode, readOnly, rootFilesystemAccess);
    if (!request) return;
    const result = await core.policy.ensure(request.capability, request.scope, {
      timeoutMs: 300000, pollMs: 250
    });
    assertUsable();
    if (result?.status !== "granted") {
      throw Object.assign(new Error(t("status.denied")), { code: result?.status || "EACCES" });
    }
  }

  async function load() {
    const absolute = path.startsWith("/");
    if (!path || path.length > 512 ||
        (absolute && path !== "/" && (path.endsWith("/") || path.includes("//"))) ||
        path.includes("\\") || path.includes("%2f") || path.includes("%5c") ||
        path.split("/").some(part => part === "." || part === ".." || (!absolute && !part)) ||
        /[\x00-\x1f\x7f]/.test(path) || !name || name.length > 128) {
      showMessage(t("activity.invalidPath"));
      return;
    }
    busy = true;
    updateButtons();
    try {
      await authorize("read");
      const meta = await core.fs.stat(path);
      if (meta.type === "directory") {
        showMessage(t("error.directoryAction"));
        return;
      }
      if (meta.size > MAX_EDIT_BYTES) {
        showMessage(t("editor.large"));
        return;
      }
      const bytes = await readFileBytes(core, path, assertUsable);
      if (binaryMode) {
        showBinary(bytes);
      } else {
        try {
          if (bytes.includes(0)) throw new TypeError("binary content");
          original = decoder.decode(bytes);
          editor.value = original;
          editor.hidden = false;
          note.hidden = !readOnly;
          note.textContent = readOnly ? t("activity.readOnly") : "";
          status.textContent = t("activity.ready");
          updateButtons();
        } catch {
          showBinary(bytes);
        }
      }
    } catch (error) {
      if (disposed || error?.code === "ABORT_ERR") return;
      if (isStale(error)) showMessage(t("activity.sessionInvalidated"), true);
      else showMessage(String(error?.message || t("error.generic")));
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function save() {
    const activeEditor = binaryMode ? hex : editor;
    if (readOnly || busy || !dirty || activeEditor.hidden || disposed || sessionInvalidated) return;
    busy = true;
    updateButtons();
    try {
      await authorize("write");
      const content = binaryMode ? fromHex(hex.value) : encoder.encode(editor.value);
      await writeFileBytes(core, path, content, assertUsable);
      if (binaryMode) originalHex = toHex(content);
      else original = editor.value;
      dirty = false;
      status.textContent = t("toast.saved");
    } catch (error) {
      if (disposed || error?.code === "ABORT_ERR") return;
      if (isStale(error)) showMessage(t("activity.sessionInvalidated"), true);
      else showMessage(String(error?.message || t("error.generic")));
    } finally {
      busy = false;
      updateButtons();
    }
  }



  const handleEditorInput = () => {
    dirty = binaryMode ? hex.value !== originalHex : editor.value !== original;
    status.textContent = dirty ? t("activity.unsaved") : t("activity.ready");
    updateButtons();
  };
  editor.addEventListener("input", handleEditorInput);
  hex.addEventListener("input", handleEditorInput);
  saveButton.addEventListener("click", () => void save());
  root.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save();
    }
  });

  localize();
  localeUnsubscribe = core.i18n?.subscribe?.(localize) || (() => {});
  await load();
  return () => {
    disposed = true;
    localeUnsubscribe();
    root.replaceChildren();
  };
}
