import { createDemoBap } from "./system-installer.js";

/**
 * @experimental
 * Mount the trusted System Installer UI for .bap packages.
 * Example: mountInstallerApp({root, installer: core.installer, systemServices, onInstalled}).
 */
export function mountInstallerApp({ root, installer, systemServices, onInstalled = () => {}, onUninstalled = () => {} }) {
  if (!root || !installer || !systemServices) throw new TypeError("Installer root and API are required");
  const documentRef = root.ownerDocument;
  let selectedFile = null;
  let selectedPreview = null;
  let selectedAction = "install";
  let busy = false;

  const create = (tag, className, text = "") => {
    const element = documentRef.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  const button = (label, className, action) => {
    const element = create("button", "button " + (className || ""), label);
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  };

  root.replaceChildren();
  const dropZone = create("div", "installer-dropzone");
  dropZone.tabIndex = 0;
  dropZone.setAttribute("role", "region");
  dropZone.setAttribute("aria-label", "Drop a .bap application package here");
  const dropTitle = create("strong", "", "Drop an application package here");
  const dropHint = create("small", "", "or select a .bap ZIP archive");
  const input = create("input", "installer-file-input");
  input.type = "file";
  input.accept = ".bap,application/vnd.baklava.app+zip";
  input.setAttribute("aria-label", "Choose .bap package");
  const choose = button("Choose .bap file", "primary", () => input.click());
  dropZone.append(dropTitle, dropHint, choose, input);

  const demo = button("Generate signed demo .bap", "", async () => {
    if (busy) return;
    try {
      const file = await createDemoBap(systemServices);
      await loadFile(file);
    } catch (error) { setMessage("Demo archive error: " + (error.code || error.message)); }
  });

  const message = create("output", "output installer-message", "No package selected.");
  const preview = create("div", "installer-preview");
  preview.hidden = true;
  const title = create("h3", "", "Package confirmation");
  const name = create("div", "installer-package-name");
  const metadata = create("div", "installer-package-meta");
  const rightsTitle = create("strong", "", "Application requests these permissions");
  const rights = create("ul", "installer-rights");
  const actions = create("div", "action-row");
  const cancel = button("Cancel", "quiet", () => {
    selectedFile = null;
    selectedPreview = null;
    selectedAction = "install";
    install.textContent = "Install package";
    preview.hidden = true;
    setMessage("Package selection cancelled.");
  });
  const install = button("Install package", "primary", installSelected);
  install.disabled = true;
  actions.append(cancel, install);
  preview.append(title, name, metadata, rightsTitle, rights, actions);

  const installedTitle = create("h3", "installer-list-title", "Installed applications");
  const installedList = create("div", "installer-installed-list");

  dropZone.addEventListener("dragover", event => {
    event.preventDefault();
    dropZone.classList.add("is-dragging");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("is-dragging"));
  dropZone.addEventListener("drop", event => {
    event.preventDefault();
    dropZone.classList.remove("is-dragging");
    const file = [...(event.dataTransfer?.files || [])].find(item => item.name.toLowerCase().endsWith(".bap"));
    if (file) loadFile(file);
    else setMessage("Only .bap archives are accepted.");
  });
  dropZone.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") input.click();
  });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) loadFile(file);
  });

  function setMessage(value) { message.textContent = value; }
  function setBusy(value) {
    busy = value;
    install.disabled = value || !selectedPreview;
    choose.disabled = value;
    demo.disabled = value;
    dropZone.classList.toggle("is-busy", value);
  }

  async function loadFile(file) {
    setBusy(true);
    try {
      const details = await installer.preview(file);
      selectedFile = file;
      selectedPreview = details;
      const installed = installer.list().find(app => app.id === details.id);
      selectedAction = installed ? "update" : "install";
      install.textContent = installed ? "Update package" : "Install package";
      name.textContent = details.name + " · " + details.id;
      metadata.textContent = "Version " + details.version + " · " +
        details.fileCount + " files · " + details.totalUncompressedBytes + " bytes · signature preview: unverified";
      rights.replaceChildren();
      for (const capability of details.requested) rights.append(create("li", "", capability));
      if (!details.requested.length) rights.append(create("li", "", "No requested permissions"));
      preview.hidden = false;
      install.disabled = false;
      setMessage(installed
        ? "Candidate update for " + installed.version + ". Kernel will enforce anti-downgrade and atomically migrate data and grants."
        : "Manifest read in memory. Signature, file paths and archive limits will be revalidated by Kernel at install.");
    } catch (error) {
      selectedFile = null;
      selectedPreview = null;
      selectedAction = "install";
      install.textContent = "Install package";
      preview.hidden = true;
      setMessage((error.code || "PACKAGE_ERROR") + ": " + error.message);
    } finally { setBusy(false); }
  }

  async function installSelected() {
    if (!selectedFile || !selectedPreview || busy) return;
    const action = selectedAction;
    setBusy(true);
    setMessage((action === "update" ? "Updating " : "Installing ") + selectedPreview.name + "…");
    try {
      const result = action === "update"
        ? await installer.update(selectedFile, true)
        : await installer.install(selectedFile, true);
      selectedFile = null;
      selectedPreview = null;
      selectedAction = "install";
      install.textContent = "Install package";
      preview.hidden = true;
      input.value = "";
      setMessage(action === "update"
        ? "Updated " + result.name + " to " + result.version + ". Data migration committed; obsolete grants revoked; new permissions remain ungranted."
        : "Installed " + result.name + " " + result.version + ". Permissions remain deny-by-default.");
      await refreshInstalled();
      await onInstalled(result);
    } catch (error) {
      setMessage((error.code || (action === "update" ? "UPDATE_ERROR" : "INSTALL_ERROR")) + ": " + error.message);
    } finally { setBusy(false); }
  }

  async function refreshInstalled() {
    const records = installer.list();
    installedList.replaceChildren();
    if (!records.length) {
      installedList.append(create("p", "inline-note", "No applications installed."));
      return records;
    }
    for (const app of records) {
      const row = create("div", "installer-installed-row");
      const identity = create("div", "installer-installed-identity");
      identity.append(
        create("strong", "", app.name),
        create("small", "", app.id + " · " + app.version)
      );
      const remove = button("Uninstall", "quiet", async () => {
        remove.disabled = true;
        try {
          await installer.uninstall(app.id);
          setMessage("Uninstalled " + app.id + "; Kernel removed app files and scoped user data.");
          await refreshInstalled();
          await onUninstalled(app);
        } catch (error) {
          setMessage((error.code || "UNINSTALL_ERROR") + ": " + error.message);
          remove.disabled = false;
        }
      });
      row.append(identity, remove);
      installedList.append(row);
    }
    return records;
  }

  root.append(dropZone, demo, message, preview, installedTitle, installedList);
  refreshInstalled();
  return Object.freeze({ refresh: refreshInstalled });
}
