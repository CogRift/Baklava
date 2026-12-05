const MAX_EDIT_BYTES = 16 * 1024 * 1024;
const CHUNK_BYTES = 12 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const bytesOf = value => value instanceof Uint8Array ? value :
  value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || 0);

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
  let originalBytes = new Uint8Array(0);
  let binaryMode = args?.binary === true;
  let localeUnsubscribe = () => {};
  let stageTimer = null;
  let stageQueue = Promise.resolve();
  let stageGeneration = 0;
  const documentId = typeof args?.documentId === "string" ? args.documentId : "";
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
    pathLabel.textContent = name;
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

  async function readDocument() {
    assertUsable();
    const first = await core.documents.readChunk(documentId, 0, CHUNK_BYTES);
    if (!first || first.documentId !== documentId || first.offset !== 0 || !Number.isSafeInteger(first.size) ||
        first.size < 0 || first.size > MAX_EDIT_BYTES || first.nextOffset < 0 ||
        first.nextOffset > first.size || !(first.data instanceof Uint8Array) ||
        first.nextOffset !== first.data.byteLength ||
        first.eof !== (first.nextOffset === first.size)) {
      throw Object.assign(new Error("UX returned an invalid document snapshot"), { code: "EIO" });
    }
    const output = new Uint8Array(first.size);
    output.set(first.data, 0);
    let offset = first.nextOffset;
    while (offset < first.size) {
      assertUsable();
      const part = await core.documents.readChunk(documentId, offset, CHUNK_BYTES);
      if (!part || part.documentId !== documentId || part.offset !== offset ||
          !(part.data instanceof Uint8Array) || part.nextOffset !== offset + part.data.byteLength ||
          part.nextOffset <= offset || part.nextOffset > first.size ||
          part.eof !== (part.nextOffset === first.size)) {
        throw Object.assign(new Error("UX returned an invalid document chunk"), { code: "EIO" });
      }
      output.set(part.data, offset);
      offset = part.nextOffset;
    }
    return output;
  }

  async function stageDocument(value) {
    const data = bytesOf(value);
    if (data.byteLength > MAX_EDIT_BYTES) {
      throw Object.assign(new Error("File exceeds the 16 MiB UX document limit"), { code: "EFBIG" });
    }
    assertUsable();
    const transfer = await core.documents.beginWrite(documentId, data.byteLength);
    if (!transfer || transfer.size !== data.byteLength ||
        !Number.isInteger(transfer.chunkBytes) || transfer.chunkBytes < 1 || transfer.chunkBytes > CHUNK_BYTES) {
      throw Object.assign(new Error("UX returned an invalid document write transfer"), { code: "EIO" });
    }
    let offset = 0;
    try {
      while (offset < data.byteLength) {
        assertUsable();
        const end = Math.min(data.byteLength, offset + transfer.chunkBytes);
        const result = await core.documents.writeChunk(documentId, offset, data.slice(offset, end));
        if (result?.nextOffset !== end || result.complete !== (end === data.byteLength)) {
          throw Object.assign(new Error("Document write chunk acknowledgement mismatch"), { code: "EIO" });
        }
        offset = end;
      }
      return { size: data.byteLength };
    } catch (error) {
      await core.documents.abortWrite(documentId).catch(() => {});
      throw error;
    }
  }

  function currentContent() {
    return binaryMode ? fromHex(hex.value) : encoder.encode(editor.value);
  }

  function equalBytes(left, right) {
    if (left.byteLength !== right.byteLength) return false;
    for (let index = 0; index < left.byteLength; index++) if (left[index] !== right[index]) return false;
    return true;
  }

  async function stageCurrentContent(generation = ++stageGeneration) {
    if (stageTimer !== null) clearTimeout(stageTimer);
    stageTimer = null;
    if (disposed || sessionInvalidated || readOnly) return;
    const snapshot = currentContent();
    const operation = stageQueue.catch(() => {}).then(async () => {
      if (disposed || sessionInvalidated || generation !== stageGeneration) return;
      if (equalBytes(snapshot, originalBytes)) await core.documents.reset(documentId);
      else await stageDocument(snapshot);
      if (!disposed && generation === stageGeneration) {
        dirty = !equalBytes(snapshot, originalBytes);
        status.textContent = dirty ? t("activity.staged") : t("activity.ready");
        updateButtons();
      }
    });
    stageQueue = operation;
    return operation;
  }

  function scheduleStage() {
    if (stageTimer !== null) clearTimeout(stageTimer);
    const generation = ++stageGeneration;
    const snapshot = currentContent();
    if (equalBytes(snapshot, originalBytes)) {
      status.textContent = t("activity.staging");
    } else {
      status.textContent = t("activity.staging");
    }
    stageTimer = setTimeout(() => {
      stageTimer = null;
      void stageCurrentContent(generation).catch(error => {
        if (isStale(error)) showMessage(t("activity.sessionInvalidated"), true);
        else showMessage(String(error?.message || t("error.generic")));
      });
    }, 220);
  }

  async function load() {
    if (!/^doc-[a-f0-9]{32}$/i.test(documentId) || !name || name.length > 128 ||
        !Number.isSafeInteger(args?.size) || args.size < 0 || args.size > MAX_EDIT_BYTES ||
        typeof core.documents?.readChunk !== "function") {
      showMessage(t("activity.invalidDocument"));
      return;
    }
    busy = true;
    updateButtons();
    try {
      const bytes = await readDocument();
      originalBytes = bytes.slice();
      if (bytes.byteLength !== args.size) {
        throw Object.assign(new Error("Document size changed while opening"), { code: "ESTALE" });
      }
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
      await stageCurrentContent();
      assertUsable();
      const result = await core.documents.commit(documentId);
      if (result?.saved !== true) throw Object.assign(new Error("UX did not confirm the document save"), { code: "EIO" });
      const content = currentContent();
      originalBytes = content.slice();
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
    dirty = !equalBytes(currentContent(), originalBytes);
    status.textContent = dirty ? t("activity.staging") : t("activity.ready");
    updateButtons();
    scheduleStage();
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
  return async () => {
    disposed = true;
    if (stageTimer !== null) clearTimeout(stageTimer);
    stageTimer = null;
    stageGeneration++;
    localeUnsubscribe();
    await stageQueue.catch(() => {});
    await core.documents.close(documentId).catch(() => {});
    root.replaceChildren();
  };
}
