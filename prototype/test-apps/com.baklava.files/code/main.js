const APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const NAME_PATTERN = /^[^/\\\x00-\x1f\x7f]+$/u;
const FILE_MANAGER_APP_ID = "com.baklava.files";
const MAX_EDIT_BYTES = 16 * 1024 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TREE_ITEMS = 1024;
const MAX_TREE_DEPTH = 32;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const bytesOf = value => value instanceof Uint8Array ? value :
  value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || 0);
const joinPath = (base, name) => base === "/" ? "/" + name : base ? base + "/" + name : name;
const formatSize = value => {
  const size = Number(value) || 0;
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KiB";
  return (size / 1024 / 1024).toFixed(2) + " MiB";
};

export async function mount(root, { core, session }) {
  let uxLayout = null;
  let appRoot = root;
  if (typeof core.ux?.createLayout === "function") {
    uxLayout = await core.ux.createLayout({
      template: "split.horizontal",
      ratio: 0.62,
      minPaneSize: 240,
      breakpoint: 900,
      gap: 10,
      slots: { start: null, end: null }
    });
    appRoot = uxLayout.slot("start");
  }
  let disposed = false;
  let currentLocation = "home";
  let currentPath = "home";
  let currentTargetAppId = "";
  let appInventory = [];
  let inventoryLoaded = false;
  let entries = [];
  let selectedPath = "";
  let selectedItem = null;
  let viewMode = "list";
  let sortMode = "name";
  let filterValue = "";
  let clipboard = null;
  let busy = false;
  let lastError = "";
  let toastTimer = null;
  let localeUnsubscribe = () => {};
  let activeSystemDialog = null;
  let previewObjectUrl = "";
  let activeEditorActivity = null;
  let activeDocumentId = null;
  let documentWatchTimer = null;
  let documentWatchGeneration = 0;
  let editorClosePending = false;
  let queuedNavigation = null;
  let sessionInvalidated = false;
  let mobileReturnButton = null;
  const editorSlot = uxLayout?.slot("end") || null;
  editorSlot?.classList.add("files-editor-slot");
  if (uxLayout?.element) {
    uxLayout.element.classList.add("files-ux-layout");
    mobileReturnButton = document.createElement("button");
    mobileReturnButton.type = "button";
    mobileReturnButton.className = "files-mobile-return";
    mobileReturnButton.textContent = "‹ " + (core.i18n?.t?.("activity.filesTitle") || "Файлы");
    mobileReturnButton.setAttribute("aria-label", core.i18n?.t?.("activity.backToFiles") || "Вернуться к файлам");
    mobileReturnButton.hidden = true;
    mobileReturnButton.addEventListener("click", () => {
      void confirmEmbeddedEditorClose().catch(showError);
    });
    uxLayout.element.append(mobileReturnButton);
  }

  const t = key => core.i18n?.t?.(key) || key;
  const semantic = (component, props = {}, children = []) => ({
    kind: "component", component, props, children
  });
  const semanticText = value => semantic("Text", { value: String(value ?? "") });
  const semanticButton = (label, action, variant = "filled") =>
    semantic("Button", { label, action, variant });
  const semanticField = (label, value, fieldKey) =>
    semantic("TextField", { label, value, fieldKey, inputType: "text" });
  const semanticRow = children => semantic("Row", {}, children);
  const semanticDialog = (title, message, children, dismissOnEscape = true) =>
    semantic("Dialog", {
      title, body: message, alert: !children.some(child => child.component === "TextField"),
      dismissOnEscape, dismissOnOutside: false
    }, children);
  const ui = {};
  appRoot.innerHTML = `
    <main class="files-shell">
      <header class="files-header">
        <div class="files-brand">
          <div class="files-logo" aria-hidden="true">▤</div>
          <div><h1 data-ui="title"></h1><p data-ui="subtitle"></p></div>
        </div>
        <div class="files-header-actions">
          <button class="files-icon-button" data-action="refresh" title="Refresh" aria-label="Refresh">↻</button>
          <span class="files-header-divider"></span>
          <span class="files-storage-label" data-ui="storageMode">VFS / USER</span>
        </div>
      </header>
      <div class="files-session-banner" data-ui="sessionBanner" role="alert" hidden></div>
      <div class="files-workspace">
        <aside class="files-sidebar">
          <div class="files-side-label" data-ui="locationsLabel"></div>
          <button class="files-location is-active" data-location="home"><span class="files-location-icon">⌂</span><span data-ui="homeLocation"></span></button>
          <button class="files-location" data-location="own"><span class="files-location-icon">▣</span><span data-ui="ownLocation"></span></button>
          <button class="files-location" data-location="system"><span class="files-location-icon">/</span><span data-ui="systemLocation"></span></button>
          <div class="files-side-divider"></div>
          <div class="files-side-label" data-ui="otherLocation"></div>
          <form class="files-target-form" data-action="target-form">
            <select data-ui="targetSelect" aria-label="Installed applications"><option value=""></option></select>
            <div class="files-target-actions">
              <button type="button" data-action="load-apps" data-ui="appsReload"></button>
              <button type="submit" data-ui="targetOpen"></button>
            </div>
          </form>
          <div class="files-sidebar-note" data-ui="isolationNote"></div>
        </aside>
        <section class="files-main">
          <div class="files-toolbar">
            <div class="files-toolbar-primary">
              <button class="files-button files-button-primary" data-action="new-folder"><span>＋</span><span data-ui="newFolder"></span></button>
              <button class="files-button" data-action="new-file"><span>＋</span><span data-ui="newFile"></span></button>
              <button class="files-button" data-action="upload"><span>↑</span><span data-ui="upload"></span></button>
            </div>
            <div class="files-toolbar-secondary">
              <button class="files-icon-button" data-action="download" title="Download" aria-label="Download" disabled>↓</button>
              <button class="files-icon-button" data-action="rename" title="Rename" aria-label="Rename" disabled>✎</button>
              <button class="files-icon-button" data-action="copy" title="Copy" aria-label="Copy" disabled>▢</button>
              <button class="files-icon-button" data-action="cut" title="Cut" aria-label="Cut" disabled>✂</button>
              <button class="files-icon-button" data-action="paste" title="Paste" aria-label="Paste" disabled>▣</button>
              <button class="files-icon-button files-danger" data-action="delete" title="Delete" aria-label="Delete" disabled>⌫</button>
            </div>
          </div>
          <div class="files-pathbar">
            <nav class="files-breadcrumbs" aria-label="Breadcrumbs" data-ui="breadcrumbs"></nav>
            <div class="files-search-sort">
              <input data-ui="search" type="search" autocomplete="off">
              <select data-ui="sort" aria-label="Sort">
                <option value="name"></option><option value="type"></option><option value="size"></option>
              </select>
              <div class="files-view-toggle">
                <button data-action="view-list" class="is-active" aria-label="List">☷</button>
                <button data-action="view-grid" aria-label="Grid">▦</button>
              </div>
            </div>
          </div>
          <div class="files-content">
            <div class="files-browser">
              <div class="files-list-head"><span data-ui="columnName"></span><span data-ui="columnType"></span><span data-ui="columnSize"></span></div>
              <div class="files-entry-list" data-ui="entries" role="list"></div>
              <div class="files-empty" data-ui="empty" hidden></div>
            </div>
            <aside class="files-preview" data-ui="preview">
              <div class="files-preview-empty"><div class="files-preview-symbol">⌕</div><p data-ui="selectHint"></p></div>
            </aside>
          </div>
          <footer class="files-statusbar"><span data-ui="statusCount"></span><span data-ui="statusLocation"></span><span data-ui="documentStatus" role="status" aria-live="polite"></span></footer>
        </section>
      </div>
      <div class="files-toast" data-ui="toast" role="status" aria-live="polite"></div>
      <input data-ui="filePicker" type="file" multiple hidden>
    </main>`;

  const q = selector => appRoot.querySelector(selector);
  for (const [key, selector] of Object.entries({
    title:'[data-ui="title"]', subtitle:'[data-ui="subtitle"]', sessionBanner:'[data-ui="sessionBanner"]',
    locationsLabel:'[data-ui="locationsLabel"]', storageMode:'[data-ui="storageMode"]',
    isolationNote:'[data-ui="isolationNote"]', columnName:'[data-ui="columnName"]',
    columnType:'[data-ui="columnType"]', columnSize:'[data-ui="columnSize"]',
    homeLocation:'[data-ui="homeLocation"]',
    ownLocation:'[data-ui="ownLocation"]', systemLocation:'[data-ui="systemLocation"]',
    otherLocation:'[data-ui="otherLocation"]', targetSelect:'[data-ui="targetSelect"]',
    appsReload:'[data-ui="appsReload"]', targetOpen:'[data-ui="targetOpen"]',
    newFolder:'[data-ui="newFolder"]', newFile:'[data-ui="newFile"]', upload:'[data-ui="upload"]',
    search:'[data-ui="search"]', sort:'[data-ui="sort"]', breadcrumbs:'[data-ui="breadcrumbs"]',
    entries:'[data-ui="entries"]', empty:'[data-ui="empty"]', preview:'[data-ui="preview"]',
    selectHint:'[data-ui="selectHint"]', statusCount:'[data-ui="statusCount"]',
    statusLocation:'[data-ui="statusLocation"]', documentStatus:'[data-ui="documentStatus"]', toast:'[data-ui="toast"]',
    filePicker:'[data-ui="filePicker"]'
  })) ui[key] = q(selector);

  function localize() {
    ui.title.textContent = t("app.title");
    ui.subtitle.textContent = t("app.subtitle");
    appRoot.dataset.dropLabel = t("drop.prompt");
    ui.locationsLabel.textContent = t("location.section");
    ui.isolationNote.textContent = t("location.isolation");
    ui.columnName.textContent = t("columns.name");
    ui.columnType.textContent = t("columns.type");
    ui.columnSize.textContent = t("columns.size");
    ui.homeLocation.textContent = t("location.home");
    ui.ownLocation.textContent = t("location.own");
    ui.systemLocation.textContent = t("location.system");
    syncSystemLocationVisibility();
    ui.otherLocation.textContent = t("location.other");
    ui.appsReload.textContent = t("other.reload");
    ui.targetOpen.textContent = t("other.open");
    if (!ui.targetSelect.options.length) {
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = t("other.chooseApp");
      ui.targetSelect.append(placeholder);
    } else {
      ui.targetSelect.options[0].textContent = t("other.chooseApp");
    }
    ui.newFolder.textContent = t("toolbar.newFolder");
    ui.newFile.textContent = t("toolbar.newFile");
    ui.upload.textContent = t("toolbar.upload");
    ui.search.placeholder = t("search.placeholder");
    ui.sort.options[0].textContent = t("sort.name");
    ui.sort.options[1].textContent = t("sort.type");
    ui.sort.options[2].textContent = t("sort.size");
    ui.selectHint.textContent = t("status.select");
    for (const [action, label] of [
      ["refresh","toolbar.refresh"],["download","toolbar.download"],["rename","toolbar.rename"],
      ["copy","toolbar.copy"],["cut","toolbar.cut"],["paste","toolbar.paste"],
      ["delete","toolbar.delete"],["view-list","toolbar.list"],["view-grid","toolbar.grid"]
    ]) {
      const button = q('[data-action="'+action+'"]');
      if (button) { button.title = t(label); button.setAttribute("aria-label",t(label)); }
    }
    drawEntries();
  }

  function locationRoot(location, targetAppId = currentTargetAppId) {
    if (location === "home") return "home";
    if (location === "own") return "";
    if (location === "system") return "/";
    if (location === "other" && targetAppId) return "app/" + targetAppId;
    throw Object.assign(new Error(t("error.invalidName")), { code:"EINVAL" });
  }

  function assertUsable() {
    if (disposed) throw Object.assign(new Error("Application view has been disposed"), { code:"ABORT_ERR" });
    if (sessionInvalidated) throw Object.assign(new Error(t("error.sessionInvalidated")), { code:"ESTALE" });
  }

  function isInvalidatedSession(error) {
    return error?.code === "ESTALE" && /process or session has been invalidated/i.test(String(error?.message || ""));
  }

  function releasePreviewObjectUrl() {
    if (!previewObjectUrl) return;
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = "";
  }

  function stopDocumentWatch() {
    documentWatchGeneration++;
    if (documentWatchTimer !== null) clearTimeout(documentWatchTimer);
    documentWatchTimer = null;
    if (ui.documentStatus) ui.documentStatus.textContent = "";
  }

  function startDocumentWatch() {
    stopDocumentWatch();
    const documentId = activeDocumentId;
    if (!documentId || typeof core.documents?.status !== "function") return;
    const generation = documentWatchGeneration;
    const poll = async () => {
      if (disposed || generation !== documentWatchGeneration || activeDocumentId !== documentId) return;
      try {
        const state = await core.documents.status(documentId);
        if (disposed || generation !== documentWatchGeneration || activeDocumentId !== documentId) return;
        if (ui.documentStatus) ui.documentStatus.textContent = state.dirty
          ? t("activity.documentDirty")
          : t("activity.documentSaved");
      } catch (error) {
        if (disposed || generation !== documentWatchGeneration || activeDocumentId !== documentId) return;
        if (ui.documentStatus) ui.documentStatus.textContent =
          error?.code === "ESTALE" ? t("activity.documentExpired") : t("error.generic");
        if (error?.code === "ESTALE") return;
      }
      if (!disposed && generation === documentWatchGeneration && activeDocumentId === documentId) {
        documentWatchTimer = setTimeout(poll, 450);
      }
    };
    void poll();
  }

  function renderEditorSlotPlaceholder() {
    if (!editorSlot) return;
    uxLayout?.element?.classList.remove("is-editor-active");
    if (mobileReturnButton) mobileReturnButton.hidden = true;
    const empty = document.createElement("div");
    empty.className = "files-editor-slot-empty";
    const icon = document.createElement("div");
    icon.className = "files-editor-slot-icon";
    icon.textContent = "▤";
    const title = document.createElement("strong");
    title.textContent = t("editor.slotTitle");
    const message = document.createElement("p");
    message.textContent = t("editor.slotHint");
    empty.append(icon, title, message);
    editorSlot.replaceChildren(empty);
  }

  async function confirmEmbeddedEditorClose() {
    if (!activeEditorActivity) return true;
    if (disposed || sessionInvalidated || editorClosePending) return false;
    editorClosePending = true;
    try {
      const documentId = activeDocumentId;
      let dirty = true;
      try {
        const state = documentId ? await core.documents?.status?.(documentId) : null;
        dirty = state?.dirty !== false;
      } catch {
        // If the broker cannot confirm a clean state, never silently discard the session.
        dirty = true;
      }
      if (dirty) {
        const confirmation = await dialog({
          title:t("dialog.closeEditor"),
          message:t("dialog.unsavedEditor"),
          hideInput:true,
          confirm:t("editor.discard")
        });
        assertUsable();
        if (!confirmation.ok) return false;
        if (documentId) await core.documents?.reset?.(documentId);
      }
      const handle = activeEditorActivity;
      activeEditorActivity = null;
      activeDocumentId = null;
      stopDocumentWatch();
      try { await handle.dispose(); }
      finally { if (documentId) await core.documents?.close?.(documentId).catch(() => {}); }
      renderEditorSlotPlaceholder();
      return true;
    } finally {
      editorClosePending = false;
    }
  }

  async function mapLimited(items, limit, mapper) {
    const output = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        output[index] = await mapper(items[index], index);
      }
    });
    await Promise.all(workers);
    return output;
  }

  async function readBytes(path, maximum = MAX_FILE_BYTES) {
    assertUsable();
    const transfer = await core.fs.beginRead(path);
    if (!transfer || typeof transfer.handle !== "string" ||
        !Number.isSafeInteger(transfer.size) || transfer.size < 0 || transfer.size > MAX_FILE_BYTES ||
        !Number.isInteger(transfer.chunkBytes) || transfer.chunkBytes < 1 || transfer.chunkBytes > 12 * 1024) {
      await core.fs.closeRead(transfer?.handle).catch(() => {});
      throw Object.assign(new Error(t("error.invalidTransfer")), { code:"EIO" });
    }
    if (transfer.size > maximum) {
      await core.fs.closeRead(transfer.handle).catch(() => {});
      throw Object.assign(new Error(t("error.fileTooLarge")), { code:"EFBIG" });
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
          throw Object.assign(new Error(t("error.invalidTransfer")), { code:"EIO" });
        }
        output.set(data, offset);
        offset = part.nextOffset;
      }
      if (transfer.size === 0) await core.fs.closeRead(transfer.handle);
      return output;
    } catch (error) {
      if (!disposed && !isInvalidatedSession(error)) await core.fs.closeRead(transfer.handle).catch(() => {});
      throw error;
    }
  }

  async function writeBytes(path, value) {
    assertUsable();
    const data = bytesOf(value);
    if (data.byteLength > MAX_FILE_BYTES) {
      throw Object.assign(new Error(t("error.fileTooLarge")), { code:"EFBIG" });
    }
    const transfer = await core.fs.beginWrite(path, data.byteLength);
    if (!transfer || typeof transfer.handle !== "string" ||
        transfer.size !== data.byteLength || !Number.isInteger(transfer.chunkBytes) ||
        transfer.chunkBytes < 1 || transfer.chunkBytes > 12 * 1024) {
      await core.fs.abortWrite(transfer?.handle).catch(() => {});
      throw Object.assign(new Error(t("error.invalidTransfer")), { code:"EIO" });
    }
    let offset = 0;
    try {
      while (offset < data.byteLength) {
        assertUsable();
        const end = Math.min(data.byteLength, offset + transfer.chunkBytes);
        const result = await core.fs.writeChunk(transfer.handle, offset, data.slice(offset, end));
        if (result?.nextOffset !== end) {
          throw Object.assign(new Error(t("error.invalidTransfer")), { code:"EIO" });
        }
        offset = end;
      }
      return await core.fs.commitWrite(transfer.handle);
    } catch (error) {
      if (!disposed && !isInvalidatedSession(error)) await core.fs.abortWrite(transfer.handle).catch(() => {});
      throw error;
    }
  }

  let systemReadGranted = false;
  let systemWriteGranted = false;
  let rootFilesystemAccess = false;

  function syncSystemLocationVisibility() {
    const button = ui.systemLocation?.closest("button");
    if (button) button.hidden = !(systemReadGranted || rootFilesystemAccess);
  }

  function systemRootWritable() {
    return rootFilesystemAccess && systemWriteGranted;
  }

  async function refreshSystemWritePermission() {
    try {
      const [readGranted, writeGranted] = await Promise.all([
        Promise.resolve().then(() => core.policy?.check?.("files.system.read", {})).catch(() => false),
        Promise.resolve().then(() => core.policy?.check?.("files.system.write", {})).catch(() => false)
      ]);
      systemReadGranted = readGranted === true;
      systemWriteGranted = writeGranted === true;
      // Kernel exposes files.system.write only to a confirmed Root profile.
      // Keep that grant as the single source of truth for full VFS authority.
      rootFilesystemAccess = systemWriteGranted;
      // Root includes the system read view even if a future profile omits the
      // separate read grant from its effective permission set.
      systemReadGranted = systemReadGranted || rootFilesystemAccess;
      if (ui.storageMode) ui.storageMode.textContent = rootFilesystemAccess ? "VFS / ROOT" : "VFS / USER";
    } catch {
      systemReadGranted = false;
      systemWriteGranted = false;
      rootFilesystemAccess = false;
      if (ui.storageMode) ui.storageMode.textContent = "VFS / USER";
    }
    if (!disposed) {
      syncSystemLocationVisibility();
      updateActions();
      setBusy(busy);
    }
  }

  function permissionFor(path, mode) {
    // Root authority is verified by Kernel-backed grants before navigation.
    // The syscall remains the final authority; the UI must not ask for scoped
    // home/app/system grants when the caller already has full Root VFS access.
    if (rootFilesystemAccess) return null;
    if (path === "/" || path.startsWith("/")) {
      if (mode === "write" && !systemRootWritable()) {
        throw Object.assign(new Error(t("error.systemRootRequired")), { code:"EACCES" });
      }
      return { capability:mode === "write" ? "files.system.write" : "files.system.read", scope:{} };
    }
    if (path === "home" || path.startsWith("home/")) {
      return { capability:"files.home." + mode, scope:{ path:"home", mode } };
    }
    if (path === "" || !path.startsWith("app/")) return null;
    const parts = path.split("/");
    let targetDistribution = "user";
    let targetOwnerUid = core.session?.userUid || core.session?.uid || "local";
    let targetAppId = parts[1] || "";
    if (["system", "user"].includes(parts[1])) {
      targetDistribution = parts[1];
      targetOwnerUid = parts[2] || "";
      targetAppId = parts[3] || "";
    }
    if (!APP_ID_PATTERN.test(targetAppId) || !APP_ID_PATTERN.test(targetOwnerUid) ||
        (targetDistribution === "system" && targetOwnerUid !== "system") ||
        (targetDistribution === "user" && targetOwnerUid === "system")) {
      throw Object.assign(new Error(t("error.invalidName")), { code:"EINVAL" });
    }
    if (targetAppId === FILE_MANAGER_APP_ID && targetDistribution === "system" && targetOwnerUid === "system") return null;
    return { capability:"files.app." + mode,
      scope:{ targetAppId, targetDistribution, targetOwnerUid, mode } };
  }

  async function authorize(path, mode) {
    assertUsable();
    await refreshSystemWritePermission();
    assertUsable();
    const request = permissionFor(path, mode);
    if (!request) return;
    const result = await core.policy.ensure(request.capability, request.scope, {
      timeoutMs: 300000, pollMs: 250
    });
    assertUsable();
    if (result?.status !== "granted") {
      const error = new Error(result?.status === "denied" ? t("status.denied") : t("error.permission"));
      error.code = result?.status || "EACCES";
      throw error;
    }
  }

  function flushQueuedNavigation() {
    if (disposed || busy || sessionInvalidated || !queuedNavigation) return;
    const next = queuedNavigation;
    queuedNavigation = null;
    queueMicrotask(() => {
      if (!disposed && !busy) void navigate(next.path, next.changeLocation);
    });
  }

  function setBusy(value) {
    if (disposed) return;
    busy = value;
    appRoot.classList.toggle("is-busy",busy);
    for (const button of appRoot.querySelectorAll("button[data-action]")) {
      if (!sessionInvalidated && (button.dataset.action === "view-list" || button.dataset.action === "view-grid")) continue;
      const readOnlyAction = currentLocation === "system" && !systemRootWritable() &&
        ["new-folder", "new-file", "upload", "rename", "copy", "cut", "paste", "delete"].includes(button.dataset.action);
      button.disabled = busy || sessionInvalidated || readOnlyAction || button.dataset.keepDisabled === "true" || button.dataset.requiresSelection === "true" && !selectedItem;
    }
    if (!busy) flushQueuedNavigation();
  }

  function notify(message, error = false) {
    if (disposed) return;
    ui.toast.textContent = message;
    ui.toast.classList.toggle("is-error",error);
    ui.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(()=>ui.toast.classList.remove("is-visible"),3200);
  }

  function showError(error) {
    if (disposed || error?.code === "ABORT_ERR") return;
    if (isInvalidatedSession(error)) {
      sessionInvalidated = true;
      queuedNavigation = null;
      error = Object.assign(new Error(t("error.sessionInvalidated")), { code:"ESTALE" });
      appRoot.classList.add("is-session-invalid");
    }
    lastError = String(error?.message || t("error.generic"));
    if (sessionInvalidated) {
      ui.sessionBanner.textContent = lastError;
      ui.sessionBanner.hidden = false;
      for (const control of appRoot.querySelectorAll("button,input,select,textarea")) control.disabled = true;
    }
    notify(lastError,true);
    ui.empty.hidden = false;
    ui.empty.textContent = lastError;
  }

  async function setSelection(item) {
    if (disposed || busy || sessionInvalidated || editorClosePending) return;
    if (!await confirmEmbeddedEditorClose()) return;
    releasePreviewObjectUrl();
    selectedItem = item || null;
    selectedPath = item?.path || "";
    drawEntries();
    updateActions();
    drawPreviewPlaceholder();
  }

  function updateActions() {
    const has = Boolean(selectedItem);
    const locked = busy || sessionInvalidated;
    const readOnly = currentLocation === "system" && !systemRootWritable();
    for (const action of ["download","rename","copy","cut","delete"]) {
      const button = q('[data-action="'+action+'"]');
      button.disabled = locked || (readOnly && action !== "download") || !has || (action === "download" && selectedItem.type === "directory");
    }
    q('[data-action="paste"]').disabled = locked || readOnly || !clipboard;
    q('[data-action="new-folder"]').disabled = locked || readOnly;
    q('[data-action="new-file"]').disabled = locked || readOnly;
    q('[data-action="upload"]').disabled = locked || readOnly;
  }

  function drawBreadcrumbs() {
    ui.breadcrumbs.replaceChildren();
    const parts = currentPath ? currentPath.split("/").filter(Boolean) : [];
    const rootLabel = currentLocation === "home" ? t("location.home") :
      currentLocation === "own" ? t("location.own") :
      currentLocation === "system" ? t("location.system") : t("location.other") + " · " + currentTargetAppId;
    const rootButton = document.createElement("button");
    rootButton.type="button"; rootButton.textContent=rootLabel;
    rootButton.addEventListener("click",()=>navigate(locationRoot(currentLocation),false));
    ui.breadcrumbs.append(rootButton);
    let accumulated = currentLocation === "home" ? "home" : currentLocation === "own" ? "" :
      currentLocation === "system" ? "/" : "app/" + currentTargetAppId;
    const pathParts = currentLocation === "home" ? parts.slice(1) :
      currentLocation === "own" ? parts : currentLocation === "system" ? parts : parts.slice(2);
    for (const part of pathParts) {
      accumulated = joinPath(accumulated,part);
      const separator = document.createElement("span"); separator.className="files-crumb-separator"; separator.textContent="/";
      const button = document.createElement("button"); button.type="button"; button.textContent=part;
      const target = accumulated;
      button.addEventListener("click",()=>navigate(target,false));
      ui.breadcrumbs.append(separator,button);
    }
  }

  function filteredEntries() {
    const query = filterValue.trim().toLocaleLowerCase();
    const result = entries.filter(item=>!query || item.name.toLocaleLowerCase().includes(query));
    result.sort((a,b)=>{
      if(sortMode === "type") return a.type.localeCompare(b.type) || a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"});
      if(sortMode === "size") return (a.size||0)-(b.size||0) || a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"});
      return (a.type === "directory" ? -1 : 1) - (b.type === "directory" ? -1 : 1) ||
        a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"});
    });
    return result;
  }

  function drawEntries() {
    if (!ui.entries) return;
    const items = filteredEntries();
    ui.entries.replaceChildren();
    ui.entries.classList.toggle("is-grid",viewMode === "grid");
    q('[data-action="view-list"]').classList.toggle("is-active",viewMode === "list");
    q('[data-action="view-grid"]').classList.toggle("is-active",viewMode === "grid");
    for (const item of items) {
      const row = document.createElement("button");
      row.type="button"; row.className="files-entry"; row.dataset.path=item.path;
      row.classList.toggle("is-selected",item.path===selectedPath);
      row.setAttribute("role","listitem");
      const icon = document.createElement("span"); icon.className="files-entry-icon";
      icon.textContent = item.type === "directory" ? "▰" : iconFor(item.name);
      const name = document.createElement("span"); name.className="files-entry-name"; name.textContent=item.name;
      const type = document.createElement("span"); type.className="files-entry-type";
      type.textContent=item.type === "directory" ? t("status.directory") : t("status.file");
      const size = document.createElement("span"); size.className="files-entry-size";
      size.textContent=item.type === "directory" || item.metadataError ? "—" : formatSize(item.size||0);
      row.append(icon,name,type,size);
      row.addEventListener("click",()=>void setSelection(item).catch(showError));
      row.addEventListener("dblclick",()=>item.type === "directory" ? navigate(item.path,false) : openFile(item));
      ui.entries.append(row);
    }
    ui.empty.hidden = items.length > 0;
    if (!items.length) ui.empty.textContent = lastError || t("status.empty");
    ui.statusCount.textContent = t("status.showing") + ": " + items.length + (filterValue ? " / " + entries.length : "");
    ui.statusLocation.textContent = currentLocation === "home" ? t("location.homeShort") :
      currentLocation === "own" ? t("location.ownShort") :
      currentLocation === "system" ? t("location.systemShort") : t("location.otherShort") + " / " + currentTargetAppId;
    drawBreadcrumbs();
    updateActions();
  }

  function iconFor(name) {
    const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    if (["png","jpg","jpeg","gif","webp","svg"].includes(ext)) return "▧";
    if (["mp3","wav","ogg","flac"].includes(ext)) return "♫";
    if (["zip","gz","tar","7z","bap"].includes(ext)) return "▤";
    if (["js","json","css","html","xml","md","txt","csv","log"].includes(ext)) return "≡";
    return "◇";
  }

  function drawPreviewPlaceholder() {
    releasePreviewObjectUrl();
    ui.preview.replaceChildren();
    const empty = document.createElement("div"); empty.className="files-preview-empty";
    const symbol = document.createElement("div"); symbol.className="files-preview-symbol";
    symbol.textContent = selectedItem?.type === "directory" ? "▰" : selectedItem ? iconFor(selectedItem.name) : "⌕";
    const note = document.createElement("p");
    note.textContent = selectedItem ? selectedItem.name : t("status.select");
    empty.append(symbol,note);
    if (selectedItem) {
      const details = document.createElement("div"); details.className="files-selection-details";
      const type = selectedItem.type === "directory" ? t("status.directory") :
        selectedItem.type === "symlink" ? t("status.link") : selectedItem.type === "fifo" ? "FIFO" : t("status.file");
      const metadata = document.createElement("div"); metadata.className="files-preview-meta";
      metadata.textContent = type + (selectedItem.type === "directory" ? "" : " · " +
        (selectedItem.metadataError ? "—" : formatSize(selectedItem.size)));
      const path = document.createElement("code"); path.className="files-preview-path"; path.textContent=selectedItem.path;
      const actions = document.createElement("div"); actions.className="files-preview-actions";
      const open = document.createElement("button"); open.type="button"; open.className="files-button files-button-primary";
      open.textContent = selectedItem.type === "directory" ? t("preview.openFolder") : t("preview.openFile");
      open.addEventListener("click",()=>selectedItem?.type === "directory" ? void navigate(selectedItem.path,false) : void openFile(selectedItem));
      actions.append(open);
      if (selectedItem.type !== "directory") {
        const download = document.createElement("button"); download.type="button"; download.className="files-button";
        download.textContent=t("toolbar.download"); download.addEventListener("click",()=>void downloadFile(selectedItem).catch(showError));
        actions.append(download);
      }
      empty.append(metadata,path,actions);
    }
    ui.preview.append(empty);
  }

  async function loadDirectory(path) {
    assertUsable();
    lastError = "";
    ui.entries.replaceChildren();
    ui.empty.hidden = false; ui.empty.textContent=t("status.loading");
    await authorize(path,"read");
    const listed = await core.fs.list(path);
    if (disposed) return;
    // The Kernel has already applied the caller's VFS permissions. Never
    // silently truncate a directory here: Root trees can legitimately exceed
    // the old UI-only 1024-entry limit.
    const visibleItems = Array.isArray(listed) ? listed : [];
    const safeItems = visibleItems.filter(item =>
      item && validateName(item.name) && ["file","directory","symlink","fifo"].includes(item.type));
    const stats = await mapLimited(safeItems,8,async item=>{
      const itemPath=joinPath(path,item.name);
      try {
        const meta=item.type === "symlink" ? await core.fs.lstat(itemPath) : await core.fs.stat(itemPath);
        return { name:item.name,type:item.type,path:itemPath,size:meta.size||0 };
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        // A metadata failure for one entry must not hide every sibling in the
        // directory. Keep the listed node visible and mark its size unknown.
        return { name:item.name,type:item.type,path:itemPath,size:0,metadataError:error?.code || "EIO" };
      }
    });
    if (disposed) return;
    entries=stats.filter(Boolean);
    selectedItem=null; selectedPath="";
    drawEntries(); drawPreviewPlaceholder();
  }

  function syncLocationButtons() {
    appRoot.querySelectorAll("[data-location]").forEach(button =>
      button.classList.toggle("is-active",button.dataset.location===currentLocation));
  }

  async function navigate(path, changeLocation = true) {
    if (disposed || sessionInvalidated) return;
    if (busy) {
      queuedNavigation = { path, changeLocation };
      return;
    }
    if (typeof path === "string" && path.startsWith("/")) {
      await refreshSystemWritePermission();
      assertUsable();
    }
    if (!await confirmEmbeddedEditorClose()) return;
    assertUsable();
    if (changeLocation) {
      if (path === "home") currentLocation="home";
      else if (path === "") currentLocation="own";
      else if (path === "/") currentLocation="system";
      else if (path.startsWith("app/")) { currentLocation="other"; currentTargetAppId=path.split("/").slice(1,4).join("/"); }
    }
    currentPath=path;
    syncLocationButtons();
    setBusy(true);
    try {
      await loadDirectory(path);
      if (disposed) return;
      drawEntries();
    } catch (error) {
      if (disposed) return;
      entries=[]; selectedItem=null; selectedPath="";
      showError(error);
      drawBreadcrumbs(); updateActions(); drawPreviewPlaceholder();
    } finally { setBusy(false); }
  }

  function finishSystemDialog(pending, ok, { closePopup = true } = {}) {
    if (!pending || pending.settled) return false;
    pending.settled = true;
    if (activeSystemDialog === pending) activeSystemDialog = null;
    const popup = pending.popup;
    pending.popup = null;
    // During process teardown the Design service owns popup cleanup. Calling
    // back into the Kernel with a session that is being invalidated is unsafe.
    if (closePopup && !disposed && !sessionInvalidated) {
      Promise.resolve(popup?.close?.()).catch(error => {
        if (!isInvalidatedSession(error)) console.warn("Files dialog close failed", error);
      });
    }
    pending.resolve({ ok: ok === true, value: pending.value });
    return true;
  }

  function handleDesignEvent(event) {
    const pending = activeSystemDialog;
    if (!pending || event?.trusted !== true) return;
    if (event.type === "baklava:design-change" && event.fieldKey === "files-dialog-value") {
      pending.value = String(event.value ?? "").slice(0, 128);
      return;
    }
    if (event.type === "baklava:design-dismiss") {
      if (pending.popup?.id && event.popupId && event.popupId !== pending.popup.id) return;
      finishSystemDialog(pending, false);
      return;
    }
    if (event.type !== "baklava:design-action") return;
    if (event.action === "files-dialog-ok") finishSystemDialog(pending, true);
    else if (event.action === "files-dialog-cancel") finishSystemDialog(pending, false);
  }

  async function dialog({title,message="",value="",label=t("dialog.name"),confirm=t("dialog.ok"),hideInput=false}={}) {
    assertUsable();
    const designPermission = await core.policy.ensure("ui.design", {}, {
      timeoutMs: 300000, pollMs: 250
    });
    assertUsable();
    if (designPermission?.status !== "granted") {
      throw Object.assign(new Error("Не предоставлено системное разрешение на диалоги ui.design"), {
        code: designPermission?.status || "EACCES"
      });
    }
    if (!core.ux?.openDialog || typeof core.ux.onEvent !== "function") {
      throw Object.assign(new Error("Системный UX dialog service is unavailable"), { code: "ENOSYS" });
    }
    if (activeSystemDialog) throw Object.assign(new Error("Другой диалог уже открыт"), { code: "EBUSY" });
    let resolveResult;
    const result = new Promise(resolve => { resolveResult = resolve; });
    const pending = { value: String(value ?? "").slice(0, 128), popup: null, resolve: resolveResult, settled: false };
    activeSystemDialog = pending;
    const children = [];
    if (!hideInput) children.push(semanticField(label, pending.value, "files-dialog-value"));
    children.push(semanticRow([
      semanticButton(t("dialog.cancel"), "files-dialog-cancel", "tonal"),
      semanticButton(confirm, "files-dialog-ok", "filled")
    ]));
    try {
      pending.popup = await core.ux.openDialog(
        semanticDialog(title, message, children, true),
        { dismissOnEscape: true, dismissOnOutside: false }
      );
      if (pending.settled) {
        if (!disposed && !sessionInvalidated) await pending.popup.close().catch(() => {});
        pending.popup = null;
      }
    } catch (error) {
      if (activeSystemDialog === pending) activeSystemDialog = null;
      if (!pending.settled) {
        pending.settled = true;
        throw error;
      }
    }
    return result;
  }

  function validateName(name) {
    return typeof name === "string" && name.length > 0 && name.length <= 128 &&
      name !== "." && name !== ".." && NAME_PATTERN.test(name) &&
      !/%(?:2f|5c)/i.test(name);
  }

  async function createItem(type) {
    if (currentPath === "") await authorize(currentPath,"write");
    const result=await dialog({title:type==="directory"?t("dialog.createFolder"):t("dialog.createFile")});
    assertUsable();
    if(!result.ok) return;
    const name=result.value.trim();
    if(!validateName(name)) throw Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"});
    const path=joinPath(currentPath,name);
    await authorize(path,"write");
    if(type==="directory") await core.fs.mkdir(path);
    else await writeBytes(path,new Uint8Array());
    notify(t("toast.created")); await loadDirectory(currentPath);
  }

  function mediaDescriptor(name) {
    const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    const images = { png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp",svg:"image/svg+xml",avif:"image/avif" };
    const audio = { mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg",oga:"audio/ogg",flac:"audio/flac",m4a:"audio/mp4",aac:"audio/aac" };
    const video = { mp4:"video/mp4",webm:"video/webm",ogv:"video/ogg",mov:"video/quicktime",m4v:"video/mp4" };
    if (images[ext]) return { kind:"image", mime:images[ext] };
    if (audio[ext]) return { kind:"audio", mime:audio[ext] };
    if (video[ext]) return { kind:"video", mime:video[ext] };
    return null;
  }

  async function mountEmbeddedEditor(item, stat, { binary = false } = {}) {
    if (!uxLayout || !editorSlot || typeof uxLayout.embedActivity !== "function") {
      throw Object.assign(new Error("UX Activity slot is unavailable"), { code:"ENOSYS" });
    }
    const target = await core.defaults?.get?.("text-editor");
    if (!target?.appId || !target?.activityId) {
      throw Object.assign(new Error("Не выбрано приложение по умолчанию для роли text-editor"), { code:"ENOENT" });
    }
    if (target.appId !== FILE_MANAGER_APP_ID) {
      const grant = await core.policy.ensure("application.screen.embed", {
        targetAppId: target.appId,
        targetDistribution: target.distribution,
        targetOwnerUid: target.ownerUid,
        activityId: target.activityId
      }, { timeoutMs: 300000, pollMs: 250 });
      if (grant?.status !== "granted") {
        throw Object.assign(new Error("Не предоставлено разрешение на встраивание выбранного редактора"), { code:grant?.status || "EACCES" });
      }
    }
    if (typeof core.documents?.open !== "function") {
      throw Object.assign(new Error("UX Document Broker API is unavailable"), { code:"ENOSYS" });
    }
    let editorReadOnly = currentLocation === "system" && !systemRootWritable();
    if (!editorReadOnly) {
      try { await authorize(item.path, "write"); }
      catch (error) {
        if (isInvalidatedSession(error)) throw error;
        if (!["denied", "expired", "EACCES", "pending"].includes(error?.code)) throw error;
        editorReadOnly = true;
      }
    }
    editorSlot.replaceChildren();
    let documentId = null;
    try {
      const document = await core.documents.open(item.path, {
        appId: target.appId,
        activityId: target.activityId,
        distribution: target.distribution,
        ownerUid: target.ownerUid
      });
      documentId = document?.documentId;
      if (typeof documentId !== "string" || document.size !== stat.size) {
        throw Object.assign(new Error("UX Document Broker returned an invalid working copy"), { code:"EIO" });
      }
      activeDocumentId = documentId;
      activeEditorActivity = await uxLayout.embedActivity("end", {
        appId: target.appId,
        activityId: target.activityId,
        data: {
          documentId, name: item.name, size: document.size,
          readOnly: editorReadOnly || document.readOnly === true,
          ...(binary ? { binary:true } : {})
        }
      });
      uxLayout.element.classList.add("is-editor-active");
      if (mobileReturnButton) mobileReturnButton.hidden = false;
      startDocumentWatch();
    } catch (error) {
      activeDocumentId = null;
      stopDocumentWatch();
      if (documentId) await core.documents.close(documentId).catch(() => {});
      renderEditorSlotPlaceholder();
      throw error;
    }
  }

  async function openBinaryEditor(item, stat, body, controls) {
    if (busy || disposed || sessionInvalidated || editorClosePending) return;
    if (!await confirmEmbeddedEditorClose()) return;
    setBusy(true);
    releasePreviewObjectUrl();
    try {
      await authorize(item.path, "read");
      await mountEmbeddedEditor(item, stat, { binary:true });
      const close=document.createElement("button"); close.type="button"; close.className="files-button";
      close.textContent=t("editor.close");
      close.addEventListener("click",()=>void confirmEmbeddedEditorClose().then(ok=>{if(ok)drawPreviewPlaceholder();}).catch(showError));
      controls.append(close);
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }

  async function openFile(item) {
    if (!item || item.type === "directory" || busy || disposed || sessionInvalidated || editorClosePending) return;
    if (!await confirmEmbeddedEditorClose()) return;
    setBusy(true);
    releasePreviewObjectUrl();
    try {
      await authorize(item.path,"read");
      const stat=await core.fs.stat(item.path);
      const header=document.createElement("div"); header.className="files-preview-head";
      const heading=document.createElement("div"); heading.className="files-preview-title"; heading.textContent=item.name;
      const meta=document.createElement("div"); meta.className="files-preview-meta";
      meta.textContent=formatSize(stat.size)+" · "+(item.type === "symlink" ? t("status.link") : t("status.file"));
      header.append(heading,meta);
      const controls=document.createElement("div"); controls.className="files-preview-actions";
      const download=document.createElement("button"); download.type="button"; download.className="files-button";
      download.textContent=t("toolbar.download");
      controls.append(download); header.append(controls);
      const body=document.createElement("div"); body.className="files-preview-body";
      const media=mediaDescriptor(item.name);
      const note=document.createElement("div"); note.className="files-preview-note";
      let editorHost=null;

      if (stat.size > MAX_FILE_BYTES) {
        note.textContent=t("editor.overLimit"); body.append(note);
      } else if (media) {
        const editBytes=document.createElement("button"); editBytes.type="button"; editBytes.className="files-button";
        editBytes.textContent=t("editor.editHex");
        editBytes.addEventListener("click",()=>void openBinaryEditor(item,stat,body,controls));
        controls.append(editBytes);
        const data=await readBytes(item.path,MAX_FILE_BYTES);
        const blob=new Blob([data],{type:media.mime});
        previewObjectUrl=URL.createObjectURL(blob);
        if (media.kind === "image") {
          const image=document.createElement("img"); image.className="files-media-image";
          image.alt=item.name; image.src=previewObjectUrl; body.append(image);
        } else if (media.kind === "audio") {
          const audio=document.createElement("audio"); audio.className="files-media-audio";
          audio.controls=true; audio.preload="metadata"; audio.src=previewObjectUrl; body.append(audio);
        } else {
          const video=document.createElement("video"); video.className="files-media-video";
          video.controls=true; video.playsInline=true; video.preload="metadata";
          video.src=previewObjectUrl; body.append(video);
        }
      } else if (stat.size > MAX_EDIT_BYTES) {
        note.textContent=t("editor.large"); body.append(note);
      } else {
        editorHost=document.createElement("div");
        editorHost.className="files-editor-host";
        editorHost.dataset.editorActivity="pending";
        const editorMessage=document.createElement("div");
        editorMessage.className="files-preview-note";
        editorMessage.textContent=t("editor.openedInPane");
        body.append(editorMessage);
        const close=document.createElement("button"); close.type="button"; close.className="files-button";
        close.textContent=t("editor.close"); close.addEventListener("click",()=>void confirmEmbeddedEditorClose().then(ok=>{if(ok)drawPreviewPlaceholder();}).catch(showError));
        controls.append(close);
      }

      download.addEventListener("click",()=>void downloadFile(item).catch(showError));
      ui.preview.replaceChildren(header,body);
      ui.preview.dataset.binary="false";
      selectedItem=item; selectedPath=item.path; drawEntries(); updateActions();

      if (editorHost) await mountEmbeddedEditor(item, stat);
    } catch(error){showError(error);} finally{setBusy(false);}
  }

  async function downloadFile(item=selectedItem) {
    if(!item||item.type==="directory") throw Object.assign(new Error(t("error.directoryAction")),{code:"EISDIR"});
    await authorize(item.path,"read");
    const bytes=await readBytes(item.path,MAX_FILE_BYTES);
    const blob=new Blob([bytes],{type:"application/octet-stream"});
    const url=URL.createObjectURL(blob);
    try {
      const anchor=document.createElement("a"); anchor.href=url; anchor.download=item.name;
      anchor.style.display="none"; appRoot.append(anchor); anchor.click(); anchor.remove();
    } finally { setTimeout(()=>URL.revokeObjectURL(url),1000); }
  }

  async function renameSelected() {
    if(!selectedItem) throw Object.assign(new Error(t("error.noSelection")),{code:"EINVAL"});
    const result=await dialog({title:t("dialog.rename"),value:selectedItem.name});
    assertUsable();
    if(!result.ok)return;
    const name=result.value.trim();
    if(!validateName(name)) throw Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"});
    const destination=joinPath(currentPath,name);
    await authorize(selectedItem.path,"write");
    await authorize(destination,"write");
    await core.fs.rename(selectedItem.path,destination);
    notify(t("toast.saved")); await loadDirectory(currentPath);
  }

  async function deleteTree(path,type,context={nodes:0},depth=0) {
    assertUsable();
    if (!rootFilesystemAccess && (depth > MAX_TREE_DEPTH || ++context.nodes > MAX_TREE_ITEMS)) {
      throw Object.assign(new Error(t("error.treeLimit")), { code:"EDQUOT" });
    }
    if(type!=="directory") { await core.fs.unlink(path); return; }
    const children=await core.fs.list(path);
    for(const child of children){
      if (!child || !validateName(child.name)) continue;
      await deleteTree(joinPath(path,child.name),child.type,context,depth+1);
    }
    await core.fs.rmdir(path);
  }

  function ownerOf(path) {
    if(path === "home" || path.startsWith("home/")) return "home";
    if(path.startsWith("app/")) return "app:" + (path.split("/")[1] || "");
    return "app:" + FILE_MANAGER_APP_ID;
  }

  async function copyTree(source,destination,type,context={nodes:0},depth=0) {
    assertUsable();
    if (!rootFilesystemAccess && (depth > MAX_TREE_DEPTH || ++context.nodes > MAX_TREE_ITEMS)) {
      throw Object.assign(new Error(t("error.treeLimit")), { code:"EDQUOT" });
    }
    if (type === "symlink" || type === "fifo") {
      throw Object.assign(new Error(t("error.unsupportedCopy")), { code:"EOPNOTSUPP" });
    }
    if(type === "directory") {
      await authorize(source,"read");
      await authorize(destination,"write");
      await core.fs.mkdir(destination);
      try {
        const children=await core.fs.list(source);
        for(const child of children) {
          if (!child || !validateName(child.name)) throw Object.assign(new Error(t("error.invalidName")), { code:"EINVAL" });
          await copyTree(joinPath(source,child.name),joinPath(destination,child.name),child.type,context,depth+1);
        }
      } catch (error) {
        // A cross-namespace move never removes its source unless the whole copy
        // succeeded. Remove the partial destination on failure.
        await deleteTree(destination,"directory").catch(() => {});
        throw error;
      }
      return;
    }
    await authorize(source,"read");
    await authorize(destination,"write");
    const data=await readBytes(source,MAX_FILE_BYTES);
    await writeBytes(destination,data);
  }

  async function deleteSelected() {
    if(!selectedItem) throw Object.assign(new Error(t("error.noSelection")),{code:"EINVAL"});
    const result=await dialog({title:t("toolbar.delete"),message:t("dialog.confirmDelete"),hideInput:true,confirm:t("toolbar.delete")});
    assertUsable();
    if(!result.ok)return;
    await authorize(selectedItem.path,"write");
    await deleteTree(selectedItem.path,selectedItem.type);
    notify(t("toast.deleted")); selectedItem=null; selectedPath="";
    await loadDirectory(currentPath);
  }

  async function copySelected(cut=false) {
    if(!selectedItem) throw Object.assign(new Error(t("error.noSelection")),{code:"EINVAL"});
    if(cut) await authorize(selectedItem.path,"write");
    else await authorize(selectedItem.path,"read");
    clipboard={path:selectedItem.path,name:selectedItem.name,type:selectedItem.type,cut};
    q('[data-action="paste"]').disabled=false;
    notify(t("toast.copied"));
  }

  async function pasteClipboard() {
    if(!clipboard) return;
    const destination=joinPath(currentPath,clipboard.name);
    if(destination === clipboard.path) { clipboard=null; updateActions(); return; }
    await authorize(destination,"write");
    let destinationExists=false;
    try { await core.fs.lstat(destination); destinationExists=true; }
    catch(error) { if(error.code!=="ENOENT") throw error; }
    if(destinationExists) {
      const confirmation=await dialog({title:clipboard.name,message:t("dialog.confirmReplace"),hideInput:true,confirm:t("dialog.ok")});
      assertUsable();
      if(!confirmation.ok) return;
      const destinationMeta=await core.fs.lstat(destination);
      await authorize(destination,"write");
      await deleteTree(destination,destinationMeta.type);
    }
    if(clipboard.cut && ownerOf(clipboard.path) === ownerOf(destination)) {
      await authorize(clipboard.path,"write");
      await core.fs.rename(clipboard.path,destination);
    } else {
      await copyTree(clipboard.path,destination,clipboard.type);
      if(clipboard.cut) {
        await authorize(clipboard.path,"write");
        await deleteTree(clipboard.path,clipboard.type);
      }
    }
    clipboard=null; notify(t("toast.pasted")); await loadDirectory(currentPath);
  }

  async function uploadFiles(files) {
    for(const file of files){
      if(!validateName(file.name)) throw Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"});
      const path=joinPath(currentPath,file.name);
      await authorize(path,"write");
      if (file.size > MAX_FILE_BYTES) throw Object.assign(new Error(t("error.fileTooLarge")),{code:"EFBIG"});
      let existing=null;
      try{existing=await core.fs.lstat(path);}catch(error){if(error.code!=="ENOENT")throw error;}
      if(existing){
        if(existing.type === "directory") throw Object.assign(new Error(t("error.directoryAction")),{code:"EISDIR"});
        const result=await dialog({title:file.name,message:t("dialog.confirmReplace"),hideInput:true,confirm:t("dialog.ok")});
        assertUsable();
        if(!result.ok)continue;
      }
      await writeBytes(path,new Uint8Array(await file.arrayBuffer()));
    }
    notify(t("toast.uploaded")); await loadDirectory(currentPath);
  }

  async function runOperation(operation, { closeEditor = false } = {}) {
    if (busy || disposed || sessionInvalidated || editorClosePending) return;
    if (closeEditor && !await confirmEmbeddedEditorClose()) return;
    assertUsable();
    setBusy(true);
    try { await operation(); }
    catch(error) { showError(error); }
    finally { setBusy(false); }
  }

  async function runAction(action) {
    const closeEditor = ["new-folder","new-file","rename","paste","delete","refresh","upload"].includes(action);
    await runOperation(async()=>{
      if(action==="new-folder") await createItem("directory");
      else if(action==="new-file") await createItem("file");
      else if(action==="download") await downloadFile();
      else if(action==="rename") await renameSelected();
      else if(action==="copy") await copySelected(false);
      else if(action==="cut") await copySelected(true);
      else if(action==="paste") await pasteClipboard();
      else if(action==="delete") await deleteSelected();
      else if(action==="refresh") await loadDirectory(currentPath);
      else if(action==="upload") ui.filePicker.click();
    }, { closeEditor });
  }

  appRoot.addEventListener("click",event=>{
    const location=event.target.closest("[data-location]");
    if(location){
      const value=location.dataset.location;
      void navigate(locationRoot(value),true);
      return;
    }
    const action=event.target.closest("button[data-action]")?.dataset.action;
    if(action==="view-list"||action==="view-grid"){
      viewMode=action==="view-grid"?"grid":"list"; drawEntries(); return;
    }
    if(action==="load-apps") { void loadAppInventory().catch(showError); return; }
    if(action) void runAction(action);
  });

  async function loadAppInventory() {
    assertUsable();
    const permission = await core.policy.ensure("system.app-inventory.read", {}, {
      timeoutMs: 300000, pollMs: 250
    });
    assertUsable();
    if (permission?.status !== "granted") {
      throw Object.assign(new Error(t("error.inventoryPermission")), { code: permission?.status || "EACCES" });
    }
    const items = [];
    let offset = 0;
    let total = null;
    do {
      const page = await core.apps.list({ offset, limit: 48 });
      if (!page || !Array.isArray(page.items) || page.offset !== offset ||
          !Number.isSafeInteger(page.nextOffset) || page.nextOffset < offset ||
          page.nextOffset > page.total || page.nextOffset === offset && page.total > offset) {
        throw Object.assign(new Error(t("error.inventoryInvalid")), { code:"EIO" });
      }
      if (!Number.isSafeInteger(page.total) || page.total < 0 || (total !== null && page.total !== total)) {
        throw Object.assign(new Error(t("error.inventoryInvalid")), { code:"EIO" });
      }
      total = page.total;
      items.push(...page.items);
      offset = page.nextOffset;
      if (offset > total || items.length > 4096 || (offset < total && page.items.length < 1)) {
        throw Object.assign(new Error(t("error.inventoryInvalid")), { code:"EIO" });
      }
    } while (offset < total);
    appInventory = items.filter(item => {
      if (!item || !APP_ID_PATTERN.test(item.id) || typeof item.name !== "string" ||
          typeof item.synthetic !== "boolean") return false;
      if (item.synthetic) {
        return /^mock\.[a-z0-9][a-z0-9._-]{0,55}$/i.test(item.id) &&
          item.distribution === "synthetic" && item.ownerUid === null;
      }
      return ["system", "user"].includes(item.distribution) && APP_ID_PATTERN.test(item.ownerUid || "");
    });
    ui.targetSelect.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("other.chooseApp");
    ui.targetSelect.append(placeholder);
    for (const item of appInventory) {
      const option = document.createElement("option");
      option.value = item.synthetic
        ? "synthetic/mock/" + item.id
        : item.distribution + "/" + item.ownerUid + "/" + item.id;
      option.textContent = item.name + " · " + item.id + " · " +
        (item.synthetic ? t("other.syntheticTag") :
          item.distribution === "system" ? t("location.systemShort") : item.ownerUid);
      option.dataset.synthetic = item.synthetic ? "true" : "false";
      option.disabled = item.synthetic;
      ui.targetSelect.append(option);
    }
    inventoryLoaded = true;
    notify(t("other.loaded") + ": " + appInventory.length);
  }

  q('[data-action="target-form"]').addEventListener("submit",event=>{
    event.preventDefault();
    const option = ui.targetSelect.selectedOptions?.[0] || ui.targetSelect.options[ui.targetSelect.selectedIndex];
    if (option?.dataset?.synthetic === "true") {
      notify(t("other.syntheticOnly"), true);
      return;
    }
    const packageRef = String(ui.targetSelect.value || "").trim();
    const refParts = packageRef.split("/");
    if (refParts.length !== 3 || !["system", "user"].includes(refParts[0]) ||
        !APP_ID_PATTERN.test(refParts[1]) || !APP_ID_PATTERN.test(refParts[2]) ||
        (refParts[0] === "system" && refParts[1] !== "system") ||
        (refParts[0] === "user" && refParts[1] === "system")) {
      showError(Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"}));
      return;
    }
    void navigate("app/"+packageRef,true);
  });
  ui.search.addEventListener("input",()=>{filterValue=ui.search.value;drawEntries();});
  ui.sort.addEventListener("change",()=>{sortMode=ui.sort.value;drawEntries();});
  ui.filePicker.addEventListener("change",()=>{
    const files=[...ui.filePicker.files]; ui.filePicker.value="";
    if(files.length) void runOperation(()=>uploadFiles(files),{closeEditor:true});
  });

  appRoot.addEventListener("dragover",event=>{
    if (Array.from(event.dataTransfer?.types || []).includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect="copy";
      appRoot.classList.add("is-drop-target");
    }
  });
  appRoot.addEventListener("dragleave",event=>{
    if (!appRoot.contains(event.relatedTarget)) appRoot.classList.remove("is-drop-target");
  });
  appRoot.addEventListener("drop",event=>{
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    appRoot.classList.remove("is-drop-target");
    const files=[...event.dataTransfer.files];
    void runOperation(()=>uploadFiles(files),{closeEditor:true});
  });

  appRoot.addEventListener("keydown",event=>{
    const modifier=event.ctrlKey||event.metaKey;
    const editable=event.target?.closest?.("input,textarea,select,[contenteditable='true']");
    if(modifier&&event.key.toLowerCase()==="s"){
      const save=ui.preview.querySelector("button.files-editor-save");
      if(save&&!save.disabled){event.preventDefault();save.click();}
      return;
    }
    if(editable) return;
    if(event.key==="Delete"){event.preventDefault();void runAction("delete");return;}
    if(event.key==="F2"){event.preventDefault();void runAction("rename");return;}
    if(event.key==="F5"){event.preventDefault();void runAction("refresh");return;}
    if(event.key==="Enter"&&selectedItem){
      event.preventDefault();
      if(selectedItem.type==="directory") void navigate(selectedItem.path,false);
      else void openFile(selectedItem);
      return;
    }
    if(event.key==="Escape"&&selectedItem){setSelection(null);return;}
    if(modifier&&event.shiftKey&&event.key.toLowerCase()==="n"){event.preventDefault();void runAction("new-folder");return;}
    if(modifier&&event.key.toLowerCase()==="n"){event.preventDefault();void runAction("new-file");return;}
    if(modifier&&event.key.toLowerCase()==="c"){event.preventDefault();void runAction("copy");return;}
    if(modifier&&event.key.toLowerCase()==="x"){event.preventDefault();void runAction("cut");return;}
    if(modifier&&event.key.toLowerCase()==="v"){event.preventDefault();void runAction("paste");return;}
    if(event.key==="Backspace"){
      const parts=currentPath.split("/").filter(Boolean);
      if((currentLocation==="home"&&parts.length>1) || (currentLocation==="own"&&parts.length>0) ||
          (currentLocation==="other"&&parts.length>2) || (currentLocation==="system"&&parts.length>0)){
        event.preventDefault();
        const parent = parts.slice(0,-1).join("/");
        void navigate(currentLocation === "system" ? (parent ? "/" + parent : "/") : parent,false);
      }
    }
  });

  const unsubscribeDesign = core.ux?.onEvent?.(handleDesignEvent) || (()=>{});
  localize();
  renderEditorSlotPlaceholder();
  localeUnsubscribe=core.i18n?.subscribe?.(localize)||(()=>{});
  // Mount the file UI before waiting for a user permission decision. The
  // policy prompt can remain open while the app window is already responsive;
  // the sandbox mount handshake must never be blocked by user interaction.
  // Detect Root before the first path decision. Keep this asynchronous so the
  // sandbox MOUNTED handshake is never blocked by permission or storage work.
  void refreshSystemWritePermission().then(() => {
    if (!disposed) void navigate(systemReadGranted || rootFilesystemAccess ? "/" : "home", true);
  }).catch(showError);
  return async ()=>{
    disposed=true;
    queuedNavigation = null;
    if (activeSystemDialog) finishSystemDialog(activeSystemDialog, false, { closePopup:false });
    clearTimeout(toastTimer);
    releasePreviewObjectUrl();
    // ActivityManager owns recursive child-surface teardown when the parent
    // process exits. Never call back into it from an invalidated session.
    activeEditorActivity = null;
    stopDocumentWatch();
    if (activeDocumentId) await core.documents?.close?.(activeDocumentId).catch(() => {});
    activeDocumentId = null;
    localeUnsubscribe();
    unsubscribeDesign();
    if (uxLayout) await uxLayout.dispose().catch(() => {});
    root.replaceChildren();
  };
}
