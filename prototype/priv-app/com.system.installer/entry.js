import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = (label, action, appId = "", variant = "tonal") =>
  node("Button", { label, action, appId, variant });

export async function mountInstaller(root, { core, session }) {
  for (const capability of ["system.app-manager", "ui.design", "system.localization"]) {
    const permission = await core.policy.ensure(session, capability);
    if (permission.status !== "granted") throw Object.assign(new Error("Permission denied: " + capability), { code: "EACCES" });
  }
  const i18n = await resolveLocalizer(core, session, { ru, en });
  const t = key => i18n.t(key);
  const documentRef = root.ownerDocument;
  let selectedFile = null;
  let preview = null;
  let busy = false;
  let message = t("noSelection");
  let disposed = false;

  const fileInput = documentRef.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".bap,application/vnd.baklava.app+zip";
  fileInput.hidden = true;

  async function render() {
    if (disposed) return;
    const installed = await core.kernel.router.process(session, "system.app-manager", { action: "list" });
    if (disposed) return;
    const cards = installed.length ? installed.map(app => {
      const namespace = app.namespace === "priv-app" ? "/priv-app" : "/apps";
      const moveLabel = app.namespace === "priv-app" ? t("moveToApps") : t("moveToPrivApp");
      const packageType = app.baseImage === true ? t("systemPackage") : t("userPackage");
      const desktopLabel = app.desktop === false ? t("noDesktopShortcut") : t("desktopShortcut");
      const actions = app.baseImage === true ? [] : [
        Button(moveLabel, "move", app.id),
        Button(t("uninstall"), "uninstall", app.id, "text")
      ];
      return Card(
        app.name,
        app.id + " · " + t("version") + " " + app.version,
        packageType + " · " + namespace + "/" + app.id + " · " +
          t("packageLocation") + " · " + desktopLabel,
        actions
      );
    }) : [Card(t("installed"), "", t("noPackages"))];

    const children = [
      node("TopAppBar", { title: t("title") }),
      Card(t("title"), t("subtitle"), message, [Button(t("choose"), "choose", "", "filled")]),
      ...(preview ? [Card(
        preview.name,
        preview.id + " · " + t("version") + " " + preview.version,
        preview.fileCount + " " + t("files") + " · " + preview.totalUncompressedBytes + " " + t("bytes") +
          " · " + t("signature") + ": " + t("signatureUnverified"),
        [
          Button(t("cancel"), "cancel", "", "text"),
          Button(t("install"), "install", "", "filled")
        ]
      )] : []),
      Card(t("installed"), "", t("installedHint")),
      ...cards
    ];
    await core.design.render(Column(children), root, session);
    if (!fileInput.isConnected) root.append(fileInput);
  }

  function showError(error) {
    message = t("installError", { error: error?.message || error });
    render().catch(() => {});
  }

  async function chooseFile(file) {
    if (!file || busy) return;
    busy = true;
    message = t("reading");
    await render();
    try {
      preview = await core.kernel.router.process(session, "system.app-manager", {
        action: "preview",
        file
      });
      selectedFile = file;
      message = t("confirm");
    } catch (error) {
      selectedFile = null;
      preview = null;
      message = t("loadError", { error: error.message || error });
    } finally {
      busy = false;
      await render();
    }
  }

  async function installSelected() {
    if (!selectedFile || !preview || busy) return;
    busy = true;
    message = t("installing", { name: preview.name });
    await render();
    try {
      const result = await core.kernel.router.process(session, "system.app-manager", {
        action: "install",
        file: selectedFile,
        confirmed: true
      });
      selectedFile = null;
      preview = null;
      fileInput.value = "";
      message = t("installedMessage", { name: result.name, version: result.version });
    } catch (error) {
      message = t("installError", { error: error.message || error });
    } finally {
      busy = false;
      await render();
    }
  }

  async function moveApp(appId) {
    if (busy) return;
    const app = (await core.kernel.router.process(session, "system.app-manager", { action: "list" }))
      .find(item => item.id === appId);
    if (!app) return;
    const target = app.namespace === "priv-app" ? "apps" : "priv-app";
    if (target === "priv-app") {
      const confirm = documentRef.defaultView?.confirm;
      const accepted = typeof confirm === "function" && confirm.call(
        documentRef.defaultView,
        t("moveWarning", { name: app.name })
      );
      if (!accepted) return;
    }
    busy = true;
    message = t("moving", { name: app.name });
    await render();
    try {
      const moved = await core.kernel.router.process(session, "system.app-manager", {
        action: "move",
        appId,
        target,
        confirmed: target === "priv-app"
      });
      message = t("moved", {
        name: moved.name,
        location: moved.namespace === "priv-app" ? "/priv-app" : "/apps"
      });
    } catch (error) {
      message = t("moveError", { error: error.message || error });
    } finally {
      busy = false;
      await render();
    }
  }

  async function uninstallApp(appId) {
    if (busy) return;
    const confirm = documentRef.defaultView?.confirm;
    if (typeof confirm === "function" &&
        !confirm.call(documentRef.defaultView, t("uninstallWarning", { appId }))) return;
    busy = true;
    try {
      await core.kernel.router.process(session, "system.app-manager", { action: "uninstall", appId });
      message = t("uninstalled", { appId });
    } catch (error) {
      message = t("uninstallError", { error: error.message || error });
    } finally {
      busy = false;
      await render();
    }
  }

  const handleClick = event => {
    const button = event.target.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains(button) || busy) return;
    const { action, appId } = button.dataset;
    if (action === "choose") fileInput.click();
    else if (action === "cancel") {
      selectedFile = null;
      preview = null;
      fileInput.value = "";
      message = t("noSelection");
      render().catch(showError);
    } else if (action === "install") installSelected().catch(showError);
    else if (action === "move") moveApp(appId).catch(showError);
    else if (action === "uninstall") uninstallApp(appId).catch(showError);
  };

  fileInput.addEventListener("change", () => chooseFile(fileInput.files?.[0]).catch(showError));
  const handleDragOver = event => {
    if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
  };
  const handleDrop = async event => {
    event.preventDefault();
    const file = [...(event.dataTransfer?.files || [])]
      .find(item => item.name.toLowerCase().endsWith(".bap"));
    if (file) {
      await chooseFile(file);
      return;
    }
    message = t("dropError");
    await render();
  };
  root.addEventListener("click", handleClick);
  root.addEventListener("dragover", handleDragOver);
  root.addEventListener("drop", handleDrop);
  const unsubscribe = i18n.subscribe(() => {
    message = message === "No package selected." || message === "Пакет не выбран."
      ? t("noSelection") : message;
    render().catch(showError);
  });

  await render().catch(showError);
  return () => {
    disposed = true;
    unsubscribe();
    root.removeEventListener("click", handleClick);
    root.removeEventListener("dragover", handleDragOver);
    root.removeEventListener("drop", handleDrop);
    fileInput.remove();
  };
}
