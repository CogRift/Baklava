const APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const NAME_PATTERN = /^[^/\\\x00-\x1f\x7f]+$/u;
const FILE_MANAGER_APP_ID = "com.baklava.files";
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const bytesOf = value => value instanceof Uint8Array ? value :
  value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || 0);
const joinPath = (base, name) => base ? base + "/" + name : name;
const formatSize = value => {
  const size = Number(value) || 0;
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KiB";
  return (size / 1024 / 1024).toFixed(2) + " MiB";
};
const fileKind = item => item.type === "directory" ? "folder" : "file";

export async function mount(root, { core }) {
  let disposed = false;
  let currentLocation = "home";
  let currentPath = "home";
  let currentTargetAppId = "";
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
  root.innerHTML = `
    <main class="files-shell">
      <header class="files-header">
        <div class="files-brand">
          <div class="files-logo" aria-hidden="true">▤</div>
          <div><h1 data-ui="title"></h1><p data-ui="subtitle"></p></div>
        </div>
        <div class="files-header-actions">
          <button class="files-icon-button" data-action="refresh" title="Refresh" aria-label="Refresh">↻</button>
          <span class="files-header-divider"></span>
          <span class="files-storage-label">VFS / USER</span>
        </div>
      </header>
      <div class="files-workspace">
        <aside class="files-sidebar">
          <div class="files-side-label">LOCATIONS</div>
          <button class="files-location is-active" data-location="home"><span class="files-location-icon">⌂</span><span data-ui="homeLocation"></span></button>
          <button class="files-location" data-location="own"><span class="files-location-icon">▣</span><span data-ui="ownLocation"></span></button>
          <div class="files-side-divider"></div>
          <div class="files-side-label" data-ui="otherLocation"></div>
          <form class="files-target-form" data-action="target-form">
            <input data-ui="targetInput" type="text" maxlength="64" autocomplete="off" spellcheck="false">
            <button type="submit" data-ui="targetOpen"></button>
          </form>
          <div class="files-sidebar-note">APP DATA ISOLATION</div>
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
              <div class="files-list-head"><span>NAME</span><span>TYPE</span><span>SIZE</span></div>
              <div class="files-entry-list" data-ui="entries" role="list"></div>
              <div class="files-empty" data-ui="empty" hidden></div>
            </div>
            <aside class="files-preview" data-ui="preview">
              <div class="files-preview-empty"><div class="files-preview-symbol">⌕</div><p data-ui="selectHint"></p></div>
            </aside>
          </div>
          <footer class="files-statusbar"><span data-ui="statusCount"></span><span data-ui="statusLocation"></span></footer>
        </section>
      </div>
      <div class="files-toast" data-ui="toast" role="status" aria-live="polite"></div>
      <input data-ui="filePicker" type="file" multiple hidden>
    </main>`;

  const q = selector => root.querySelector(selector);
  for (const [key, selector] of Object.entries({
    title:'[data-ui="title"]', subtitle:'[data-ui="subtitle"]', homeLocation:'[data-ui="homeLocation"]',
    ownLocation:'[data-ui="ownLocation"]', otherLocation:'[data-ui="otherLocation"]',
    targetInput:'[data-ui="targetInput"]', targetOpen:'[data-ui="targetOpen"]',
    newFolder:'[data-ui="newFolder"]', newFile:'[data-ui="newFile"]', upload:'[data-ui="upload"]',
    search:'[data-ui="search"]', sort:'[data-ui="sort"]', breadcrumbs:'[data-ui="breadcrumbs"]',
    entries:'[data-ui="entries"]', empty:'[data-ui="empty"]', preview:'[data-ui="preview"]',
    selectHint:'[data-ui="selectHint"]', statusCount:'[data-ui="statusCount"]',
    statusLocation:'[data-ui="statusLocation"]', toast:'[data-ui="toast"]',
    filePicker:'[data-ui="filePicker"]'
  })) ui[key] = q(selector);

  function localize() {
    ui.title.textContent = t("app.title");
    ui.subtitle.textContent = t("app.subtitle");
    ui.homeLocation.textContent = t("location.home");
    ui.ownLocation.textContent = t("location.own");
    ui.otherLocation.textContent = t("location.other");
    ui.targetInput.placeholder = t("other.placeholder");
    ui.targetOpen.textContent = t("other.open");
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
    if (location === "other" && targetAppId) return "app/" + targetAppId;
    throw Object.assign(new Error(t("error.invalidName")), { code:"EINVAL" });
  }

  function permissionFor(path, mode) {
    if (path === "home" || path.startsWith("home/")) {
      return { capability:"files.home." + mode, scope:{ path:"home", mode } };
    }
    if (path === "" || !path.startsWith("app/")) return null;
    const targetAppId = path.split("/")[1] || "";
    if (!APP_ID_PATTERN.test(targetAppId)) throw Object.assign(new Error(t("error.invalidName")), { code:"EINVAL" });
    if (targetAppId === FILE_MANAGER_APP_ID) return null;
    return { capability:"files.app." + mode, scope:{ targetAppId, mode } };
  }

  async function authorize(path, mode) {
    const request = permissionFor(path, mode);
    if (!request) return;
    const result = await core.policy.ensure(request.capability, request.scope, {
      timeoutMs: 300000, pollMs: 250
    });
    if (result?.status !== "granted") {
      const error = new Error(result?.status === "denied" ? t("status.denied") : t("error.permission"));
      error.code = result?.status || "EACCES";
      throw error;
    }
  }

  function setBusy(value) {
    busy = value;
    root.classList.toggle("is-busy",busy);
    for (const button of root.querySelectorAll("button[data-action]")) {
      if (button.dataset.action === "view-list" || button.dataset.action === "view-grid") continue;
      button.disabled = busy || button.dataset.keepDisabled === "true" || button.dataset.requiresSelection === "true" && !selectedItem;
    }
  }

  function notify(message, error = false) {
    ui.toast.textContent = message;
    ui.toast.classList.toggle("is-error",error);
    ui.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(()=>ui.toast.classList.remove("is-visible"),3200);
  }

  function showError(error) {
    lastError = String(error?.message || t("error.generic"));
    notify(lastError,true);
    ui.empty.hidden = false;
    ui.empty.textContent = lastError;
  }

  function setSelection(item) {
    selectedItem = item || null;
    selectedPath = item?.path || "";
    drawEntries();
    updateActions();
    drawPreviewPlaceholder();
  }

  function updateActions() {
    const has = Boolean(selectedItem);
    for (const action of ["download","rename","copy","cut","delete"]) {
      const button = q('[data-action="'+action+'"]');
      button.disabled = busy || !has || (action === "download" && selectedItem.type === "directory");
    }
    q('[data-action="paste"]').disabled = busy || !clipboard;
    q('[data-action="new-folder"]').disabled = busy;
    q('[data-action="new-file"]').disabled = busy;
    q('[data-action="upload"]').disabled = busy;
  }

  function drawBreadcrumbs() {
    ui.breadcrumbs.replaceChildren();
    const parts = currentPath ? currentPath.split("/").filter(Boolean) : [];
    const rootLabel = currentLocation === "home" ? t("location.home") :
      currentLocation === "own" ? t("location.own") : t("location.other") + " · " + currentTargetAppId;
    const rootButton = document.createElement("button");
    rootButton.type="button"; rootButton.textContent=rootLabel;
    rootButton.addEventListener("click",()=>navigate(locationRoot(currentLocation),false));
    ui.breadcrumbs.append(rootButton);
    let accumulated = currentLocation === "home" ? "home" : currentLocation === "own" ? "" : "app/" + currentTargetAppId;
    const pathParts = currentLocation === "home" ? parts.slice(1) :
      currentLocation === "own" ? parts : parts.slice(2);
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
      size.textContent=item.type === "directory" ? "—" : formatSize(item.size||0);
      row.append(icon,name,type,size);
      row.addEventListener("click",()=>setSelection(item));
      row.addEventListener("dblclick",()=>item.type === "directory" ? navigate(item.path,false) : openFile(item));
      row.addEventListener("keydown",event=>{
        if(event.key === "Enter") { event.preventDefault(); item.type === "directory" ? navigate(item.path,false) : openFile(item); }
      });
      ui.entries.append(row);
    }
    ui.empty.hidden = items.length > 0;
    if (!items.length) ui.empty.textContent = lastError || t("status.empty");
    ui.statusCount.textContent = t("status.items") + ": " + entries.length;
    ui.statusLocation.textContent = currentLocation === "home" ? "HOME" :
      currentLocation === "own" ? "APP DATA" : "APP / " + currentTargetAppId;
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
    ui.preview.replaceChildren();
    const empty = document.createElement("div"); empty.className="files-preview-empty";
    const symbol = document.createElement("div"); symbol.className="files-preview-symbol"; symbol.textContent="⌕";
    const note = document.createElement("p"); note.textContent=selectedItem ? selectedItem.name : t("status.select");
    empty.append(symbol,note); ui.preview.append(empty);
  }

  async function loadDirectory(path) {
    lastError = "";
    ui.entries.replaceChildren();
    ui.empty.hidden = false; ui.empty.textContent=t("status.loading");
    await authorize(path,"read");
    const listed = await core.fs.list(path);
    const safeItems = Array.isArray(listed) ? listed.slice(0,1024) : [];
    const stats = await Promise.all(safeItems.map(async item=>{
      const itemPath=joinPath(path,item.name);
      try {
        const meta=await core.fs.stat(itemPath);
        return { name:item.name,type:item.type,path:itemPath,size:meta.size||0 };
      } catch {
        return { name:item.name,type:item.type,path:itemPath,size:0 };
      }
    }));
    if (disposed) return;
    entries=stats;
    selectedItem=null; selectedPath="";
    drawEntries(); drawPreviewPlaceholder();
  }

  async function navigate(path, changeLocation = true) {
    if (busy) return;
    if (changeLocation) {
      if (path === "home") currentLocation="home";
      else if (path === "") currentLocation="own";
      else if (path.startsWith("app/")) { currentLocation="other"; currentTargetAppId=path.split("/")[1]||""; }
    }
    setBusy(true);
    try {
      await loadDirectory(path);
      currentPath=path;
      drawEntries();
    } catch (error) {
      entries=[]; selectedItem=null; selectedPath="";
      currentPath=path;
      showError(error);
      drawBreadcrumbs(); updateActions(); drawPreviewPlaceholder();
    } finally { setBusy(false); }
  }

  function finishSystemDialog(pending, ok) {
    if (!pending || pending.settled) return false;
    pending.settled = true;
    if (activeSystemDialog === pending) activeSystemDialog = null;
    const popup = pending.popup;
    pending.popup = null;
    Promise.resolve(popup?.close?.()).catch(error => console.warn("Files dialog close failed", error));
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
    const designPermission = await core.policy.ensure("ui.design", {}, {
      timeoutMs: 300000, pollMs: 250
    });
    if (designPermission?.status !== "granted") {
      throw Object.assign(new Error("Не предоставлено системное разрешение на диалоги ui.design"), {
        code: designPermission?.status || "EACCES"
      });
    }
    if (!core.design?.openDialog || typeof core.design.onEvent !== "function") {
      throw Object.assign(new Error("Системный диалог недоступен: требуется ui.design"), { code: "ENOSYS" });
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
      pending.popup = await core.design.openDialog(
        semanticDialog(title, message, children, true),
        { dismissOnEscape: true, dismissOnOutside: false }
      );
      if (pending.settled) {
        await pending.popup.close();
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
    if(!result.ok) return;
    const name=result.value.trim();
    if(!validateName(name)) throw Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"});
    const path=joinPath(currentPath,name);
    await authorize(path,"write");
    if(type==="directory") await core.fs.mkdir(path);
    else await core.fs.writeFile(path,new Uint8Array());
    notify(t("toast.created")); await loadDirectory(currentPath);
  }

  async function openFile(item) {
    if(!item || item.type==="directory") return;
    setBusy(true);
    try {
      await authorize(item.path,"read");
      const stat=await core.fs.stat(item.path);
      const actions=document.createElement("div"); actions.className="files-preview-head";
      const heading=document.createElement("div"); heading.className="files-preview-title"; heading.textContent=item.name;
      const meta=document.createElement("div"); meta.className="files-preview-meta"; meta.textContent=formatSize(stat.size)+" · "+t("status.readOnly");
      actions.append(heading,meta);
      const controls=document.createElement("div"); controls.className="files-preview-actions";
      const save=document.createElement("button"); save.type="button"; save.className="files-button files-button-primary"; save.textContent=t("editor.save"); save.disabled=true;
      const download=document.createElement("button"); download.type="button"; download.className="files-button"; download.textContent=t("toolbar.download");
      controls.append(save,download); actions.append(controls);
      const body=document.createElement("div"); body.className="files-preview-body";
      const note=document.createElement("div"); note.className="files-preview-note";
      let editor=null, original="", binary=false;
      if(stat.size>MAX_EDIT_BYTES){
        note.textContent=t("editor.large"); body.append(note);
      } else {
        const data=bytesOf(await core.fs.readFile(item.path));
        try {
          if(data.includes(0)) throw new TypeError("binary");
          original=decoder.decode(data);
          editor=document.createElement("textarea"); editor.className="files-editor";
          editor.spellcheck=false; editor.value=original;
          editor.addEventListener("input",()=>{save.disabled=editor.value===original;meta.textContent=formatSize(encoder.encode(editor.value).byteLength)+" · "+t("editor.title");});
          body.append(editor);
        } catch {
          binary=true;
          const hex=[...data.slice(0,16384)].map(byte=>byte.toString(16).padStart(2,"0")).join(" ");
          note.textContent=t("editor.binary");
          const preview=document.createElement("pre"); preview.className="files-hex"; preview.textContent=hex;
          body.append(note,preview);
        }
      }
      save.addEventListener("click",async()=>{
        if(!editor||save.disabled)return;
        save.disabled=true; setBusy(true);
        try {
          await authorize(item.path,"write");
          await core.fs.writeFile(item.path,encoder.encode(editor.value));
          original=editor.value; notify(t("toast.saved"));
          const refreshed=await core.fs.stat(item.path); meta.textContent=formatSize(refreshed.size)+" · "+t("status.readOnly");
        } catch(error){showError(error);} finally{setBusy(false);save.disabled=true;}
      });
      download.addEventListener("click",()=>downloadFile(item).catch(showError));
      ui.preview.replaceChildren(actions,body);
      ui.preview.dataset.binary=String(binary);
      selectedItem=item; selectedPath=item.path; drawEntries(); updateActions();
    } catch(error){showError(error);} finally{setBusy(false);}
  }

  async function downloadFile(item=selectedItem) {
    if(!item||item.type==="directory") throw Object.assign(new Error(t("error.directoryAction")),{code:"EISDIR"});
    await authorize(item.path,"read");
    const bytes=bytesOf(await core.fs.readFile(item.path));
    const blob=new Blob([bytes],{type:"application/octet-stream"});
    const url=URL.createObjectURL(blob);
    try {
      const anchor=document.createElement("a"); anchor.href=url; anchor.download=item.name;
      anchor.style.display="none"; root.append(anchor); anchor.click(); anchor.remove();
    } finally { setTimeout(()=>URL.revokeObjectURL(url),1000); }
  }

  async function renameSelected() {
    if(!selectedItem) throw Object.assign(new Error(t("error.noSelection")),{code:"EINVAL"});
    const result=await dialog({title:t("dialog.rename"),value:selectedItem.name});
    if(!result.ok)return;
    const name=result.value.trim();
    if(!validateName(name)) throw Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"});
    const destination=joinPath(currentPath,name);
    await authorize(selectedItem.path,"write");
    await authorize(destination,"write");
    await core.fs.rename(selectedItem.path,destination);
    notify(t("toast.saved")); await loadDirectory(currentPath);
  }

  async function deleteTree(path,type) {
    if(type!=="directory") { await core.fs.unlink(path); return; }
    const children=await core.fs.list(path);
    for(const child of children){
      const childPath=joinPath(path,child.name);
      await deleteTree(childPath,child.type);
    }
    await core.fs.rmdir(path);
  }

  function ownerOf(path) {
    if(path === "home" || path.startsWith("home/")) return "home";
    if(path.startsWith("app/")) return "app:" + (path.split("/")[1] || "");
    return "app:" + FILE_MANAGER_APP_ID;
  }

  async function copyTree(source,destination,type) {
    if(type === "directory") {
      await authorize(source,"read");
      await authorize(destination,"write");
      await core.fs.mkdir(destination);
      const children=await core.fs.list(source);
      for(const child of children) await copyTree(joinPath(source,child.name),joinPath(destination,child.name),child.type);
      return;
    }
    await authorize(source,"read");
    await authorize(destination,"write");
    const data=bytesOf(await core.fs.readFile(source));
    await core.fs.writeFile(destination,data);
  }

  async function deleteSelected() {
    if(!selectedItem) throw Object.assign(new Error(t("error.noSelection")),{code:"EINVAL"});
    const result=await dialog({title:t("toolbar.delete"),message:t("dialog.confirmDelete"),hideInput:true,confirm:t("toolbar.delete")});
    if(!result.ok)return;
    await authorize(selectedItem.path,"write");
    await deleteTree(selectedItem.path,selectedItem.type);
    notify(t("toast.deleted")); selectedItem=null; selectedPath="";
    await loadDirectory(currentPath);
  }

  async function copySelected(cut=false) {
    if(!selectedItem) throw Object.assign(new Error(t("error.noSelection")),{code:"EINVAL"});
    if(selectedItem.type==="directory"&&!cut) throw Object.assign(new Error(t("error.directoryAction")),{code:"EISDIR"});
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
    try { await core.fs.stat(destination); destinationExists=true; }
    catch(error) { if(error.code!=="ENOENT") throw error; }
    if(destinationExists) {
      const confirmation=await dialog({title:clipboard.name,message:t("dialog.confirmReplace"),hideInput:true,confirm:t("dialog.ok")});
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
      let exists=false;
      try{await core.fs.stat(path);exists=true;}catch(error){if(error.code!=="ENOENT")throw error;}
      if(exists){
        const result=await dialog({title:file.name,message:t("dialog.confirmReplace"),hideInput:true,confirm:t("dialog.ok")});
        if(!result.ok)continue;
      }
      await core.fs.writeFile(path,new Uint8Array(await file.arrayBuffer()));
    }
    notify(t("toast.uploaded")); await loadDirectory(currentPath);
  }

  async function runAction(action) {
    if(busy)return;
    setBusy(true);
    try {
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
    } catch(error){showError(error);} finally{setBusy(false);}
  }

  root.addEventListener("click",event=>{
    const location=event.target.closest("[data-location]");
    if(location){
      const value=location.dataset.location;
      navigate(locationRoot(value),true).then(()=>{
        currentLocation=value;
        root.querySelectorAll("[data-location]").forEach(button=>button.classList.toggle("is-active",button.dataset.location===value));
        drawEntries();
      });
      return;
    }
    const action=event.target.closest("[data-action]")?.dataset.action;
    if(action==="view-list"||action==="view-grid"){
      viewMode=action==="view-grid"?"grid":"list"; drawEntries(); return;
    }
    if(action) void runAction(action);
  });

  q('[data-action="target-form"]').addEventListener("submit",event=>{
    event.preventDefault();
    const appId=ui.targetInput.value.trim();
    if(!APP_ID_PATTERN.test(appId)){showError(Object.assign(new Error(t("error.invalidName")),{code:"EINVAL"}));return;}
    currentTargetAppId=appId;
    navigate("app/"+appId,true).then(()=>{
      currentLocation="other";
      root.querySelectorAll("[data-location]").forEach(button=>button.classList.toggle("is-active",button.dataset.location==="other"));
      drawEntries();
    });
  });
  ui.search.addEventListener("input",()=>{filterValue=ui.search.value;drawEntries();});
  ui.sort.addEventListener("change",()=>{sortMode=ui.sort.value;drawEntries();});
  ui.filePicker.addEventListener("change",()=>{
    const files=[...ui.filePicker.files]; ui.filePicker.value="";
    if(files.length) uploadFiles(files).catch(showError);
  });
  root.addEventListener("keydown",event=>{
    const modifier=event.ctrlKey||event.metaKey;
    if(modifier&&event.key.toLowerCase()==="s"){
      const save=ui.preview.querySelector("button.files-button-primary");
      if(save&&!save.disabled){event.preventDefault();save.click();}
    }
    if(event.key==="Delete"&&!event.target.matches("input,textarea")){event.preventDefault();void runAction("delete");}
    if(modifier&&event.key.toLowerCase()==="c"&&!event.target.matches("input,textarea")){event.preventDefault();void copySelected(false).catch(showError);}
    if(modifier&&event.key.toLowerCase()==="x"&&!event.target.matches("input,textarea")){event.preventDefault();void copySelected(true).catch(showError);}
    if(modifier&&event.key.toLowerCase()==="v"&&!event.target.matches("input,textarea")){event.preventDefault();void pasteClipboard().catch(showError);}
  });

  const unsubscribeDesign = core.design?.onEvent?.(handleDesignEvent) || (()=>{});
  localize();
  localeUnsubscribe=core.i18n?.subscribe?.(localize)||(()=>{});
  // Mount the file UI before waiting for a user permission decision. The
  // policy prompt can remain open while the app window is already responsive;
  // the sandbox mount handshake must never be blocked by user interaction.
  void navigate("home",true);
  return ()=>{
    disposed=true;
    if (activeSystemDialog) finishSystemDialog(activeSystemDialog, false);
    clearTimeout(toastTimer);
    localeUnsubscribe();
    unsubscribeDesign();
    root.replaceChildren();
  };
}
