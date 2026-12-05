import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";
import { ensureSystemPermissions } from "../../modules/system-permissions.js";
import { compareBapVersions } from "../../modules/bap-manifest-validator.js";
import { getSystemAppIcon } from "../../modules/system-app-icons.js";
import { AnchoredDialog } from "../../modules/semantic-components.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", {}, children);
const Row = children => node("Row", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = (label, action, appId = "", variant = "tonal", disabled = false, anchorId = "") =>
  node("Button", { label, action, appId, variant, disabled, ...(anchorId ? { anchorId } : {}) });

export async function mountInstaller(root, { core, session }) {
  await ensureSystemPermissions(core, session, [
    "system.app-manager", "ui.design", "system.localization"
  ]);
  const i18n = await resolveLocalizer(core, session, { ru, en });
  const t = (key, values = {}) => i18n.t(key, values);
  const packageRef = app => [app.distribution, app.ownerUid, app.id].join("|");
  const activeOwnerUid = session.userUid || session.uid;
  const getPackage = ref => installed.find(app => packageRef(app) === ref) || null;
  const documentRef = root.ownerDocument;
  root.classList.add("package-manager");
  let selectedFile = null;
  let preview = null;
  let installMode = "quarantine";
  let privilegeLevel = "normal";
  let busy = false;
  let message = "";
  let disposed = false;
  let installed = [];
  let inventoryOffset = 0;
  let inventoryTotal = 0;
  let inventoryRevision = 0;
  let inventoryQueue = Promise.resolve();
  let renderRevision = 0;
  let renderQueue = Promise.resolve();
  let searchQuery = "";
  let distributionFilter = "all";
  let repositoryBusy = false;
  let repositoryChecked = false;
  let repositoryError = "";
  let repositoryUpdates = new Map();
  let pendingUninstall = null;
  let pendingAction = null;
  let privilegedInstallConfirmed = false;

  const fileInput = documentRef.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".bap,application/vnd.baklava.app+zip";
  fileInput.hidden = true;

  async function loadInventory(reset = false) {
    const revision = ++inventoryRevision;
    const previous = inventoryQueue.catch(() => {});
    const task = previous.then(async () => {
      if (disposed || revision !== inventoryRevision) return false;
      const collected = reset ? [] : installed.slice();
      let offset = reset ? 0 : inventoryOffset;
      let total = reset ? null : inventoryTotal;
      let pages = 0;
      do {
        if (++pages > 256) throw new Error("App Manager inventory pagination limit exceeded");
        const page = await core.kernel.router.process(session, "system.app-manager", {
          action: "list", offset, limit: 48
        });
        // A newer refresh supersedes this snapshot. Never publish a partial or
        // stale page set over the latest requested inventory.
        if (disposed || revision !== inventoryRevision) return false;
        if (!page || !Array.isArray(page.items) || !Number.isSafeInteger(page.total) ||
            page.offset !== offset || !Number.isSafeInteger(page.nextOffset) ||
            page.nextOffset < offset || page.nextOffset > page.total ||
            page.items.length > 48 ||
            (page.total > page.nextOffset && page.nextOffset === offset) ||
            (total !== null && page.total !== total)) {
          throw new Error("App Manager returned an invalid inventory page");
        }
        total = page.total;
        collected.push(...page.items);
        offset = page.nextOffset;
      } while (offset < total);
      if (disposed || revision !== inventoryRevision) return false;
      if (collected.length !== total) {
        throw new Error("App Manager inventory is incomplete: " + collected.length + "/" + total);
      }
      installed = collected;
      inventoryOffset = offset;
      inventoryTotal = total;
      return true;
    }).catch(error => {
      // Failures from superseded requests are not user-visible: the queued
      // latest snapshot owns the outcome and the last complete list stays live.
      if (disposed || revision !== inventoryRevision) return false;
      throw error;
    });
    inventoryQueue = task.catch(() => {});
    return task;
  }

  async function refreshInventoryAndRender() {
    try {
      await loadInventory(true);
    } catch (error) {
      message = t("inventoryRefreshError", { error: error?.message || error });
    }
    await render();
  }

  async function checkForUpdates() {
    if (busy || repositoryBusy) return;
    repositoryBusy = true;
    repositoryError = "";
    try {
      await render();
      await loadInventory(true);
      const view = documentRef.defaultView;
      const fetcher = typeof view?.fetch === "function" ? view.fetch.bind(view) : globalThis.fetch;
      if (typeof fetcher !== "function") throw new Error("Network fetch is unavailable");
      const repositoryUrl = new URL("/repository/index.json", view?.location?.href || "http://localhost/");
      const response = await fetcher(repositoryUrl.href, { cache: "no-store" });
      if (!response?.ok) throw new Error("Repository returned HTTP " + (response?.status || "error"));
      const catalogue = await response.json();
      if (catalogue?.schema !== "baklava-bap-repository-v1" ||
          !Array.isArray(catalogue.packages) || catalogue.packages.length > 512) {
        throw new Error("Invalid BAP repository catalogue");
      }
      const next = new Map();
      const seen = new Set();
      for (const item of catalogue.packages) {
        if (!item || typeof item.id !== "string" || typeof item.version !== "string" ||
            typeof item.url !== "string" || typeof item.filename !== "string" || seen.has(item.id)) {
          throw new Error("Invalid or duplicated repository package descriptor");
        }
        seen.add(item.id);
        const expectedDistribution = item.systemPackage === true ? "system" : "user";
        const installedApp = installed.find(app => app.id === item.id &&
          app.distribution === expectedDistribution &&
          (expectedDistribution === "system" || app.ownerUid === activeOwnerUid));
        if (!installedApp || installedApp.protected === true ||
            compareBapVersions(item.version, installedApp.version) <= 0) continue;
        const packageUrl = new URL(item.url, repositoryUrl);
        if (packageUrl.origin !== repositoryUrl.origin ||
            !/^\/(?:system-packages|releases)\/[a-z0-9._/-]+\.bap$/i.test(packageUrl.pathname)) {
          throw new Error("Repository package URL is outside the trusted package directories");
        }
        next.set(packageRef(installedApp), {
          id: item.id,
          version: item.version,
          filename: item.filename,
          url: packageUrl.href,
          distribution: installedApp.distribution,
          ownerUid: installedApp.ownerUid,
          systemPackage: item.systemPackage === true
        });
      }
      repositoryUpdates = next;
      repositoryChecked = true;
      message = next.size
        ? t("updatesAvailable", { count: next.size })
        : t("upToDate");
    } catch (error) {
      repositoryError = error?.message || String(error);
      message = t("updateCheckError", { error: repositoryError });
    } finally {
      repositoryBusy = false;
      await render().catch(showError);
    }
  }

  async function updateFromRepository(appRef, anchorId = "") {
    if (busy || repositoryBusy) return;
    const current = getPackage(appRef);
    const appId = current?.id;
    const update = appId ? repositoryUpdates.get(appRef) : null;
    if (!update || !current) return;
    pendingAction = { type: "repository-update", appRef, name: current.name, version: update.version, anchorId };
    await render();
  }

  async function confirmRepositoryUpdate(appRef) {
    if (busy || repositoryBusy) return;
    const current = getPackage(appRef);
    const appId = current?.id;
    const update = appId ? repositoryUpdates.get(appRef) : null;
    if (!update || !current) return;
    busy = true;
    message = t("updating", { name: current.name, version: update.version });
    try {
      await render();
      const view = documentRef.defaultView;
      const fetcher = typeof view?.fetch === "function" ? view.fetch.bind(view) : globalThis.fetch;
      const response = await fetcher(update.url, { cache: "no-store" });
      if (!response?.ok) throw new Error("Package download failed: HTTP " + (response?.status || "error"));
      const blob = await response.blob();
      const FileCtor = view?.File || globalThis.File;
      const file = typeof FileCtor === "function"
        ? new FileCtor([blob], update.filename, { type: "application/octet-stream" })
        : Object.assign(blob, { name: update.filename });
      const preview = await core.kernel.router.process(session, "system.app-manager", {
        action: "preview", file
      });
      if (preview.id !== appId || preview.version !== update.version ||
          !preview.signaturePresent || !preview.signature) {
        throw new Error("Downloaded package identity, version or signature does not match the repository");
      }
      const result = await core.kernel.router.process(session, "system.app-manager", {
        action: "update", file, confirmed: true, distribution: current.distribution
      });
      repositoryUpdates.delete(appRef);
      message = t("updatedMessage", { name: result.name, version: result.version });
    } catch (error) {
      message = t("updateError", { error: error?.message || error });
    } finally {
      busy = false;
      await refreshInventoryAndRender().catch(showError);
    }
  }

  async function renderNow() {
    if (disposed) return;
    const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
    const visiblePackages = installed.filter(app => {
      if (distributionFilter !== "all" && app.distribution !== distributionFilter) return false;
      if (!normalizedQuery) return true;
      return [app.name, app.id, app.version, app.ownerUid, app.privilegeLevel].some(value =>
        String(value || "").toLocaleLowerCase().includes(normalizedQuery)
      );
    });
    visiblePackages.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)) ||
      String(a.distribution).localeCompare(String(b.distribution)) || String(a.ownerUid).localeCompare(String(b.ownerUid)));
    const cards = visiblePackages.length ? visiblePackages.map(app => {
      const ref = packageRef(app);
      const location = app.distribution === "system"
        ? `/system/apps/${app.id}`
        : `/users/${app.ownerUid}/apps/${app.id}`;
      const moveLabel = app.distribution === "system" ? t("moveToUser") : t("moveToSystem");
      const packageType = app.distribution === "system" ? t("systemPackage") : t("userPackage");
      const update = app.protected === true ? null : repositoryUpdates.get(ref);
      const icon = getSystemAppIcon(app.id);
      const actions = [
        ...(!app.protected ? [
          Button(moveLabel, "move", ref, "tonal", busy || repositoryBusy, "move:" + ref),
          ...(update ? [Button(t("updateTo", { version: update.version }), "update-repository", ref,
            "filled", busy || repositoryBusy, "update:" + ref)] : [])
        ] : []),
        Button(t("uninstall"), "uninstall", ref, "text", busy || repositoryBusy, "uninstall:" + ref)
      ];
      const fileSummary = Number.isSafeInteger(app.fileCount) && app.fileCount > 0
        ? " · " + app.fileCount + " " + t("files") : "";
      const privilege = t("privilege" + String(app.privilegeLevel || "normal")[0].toUpperCase() +
        String(app.privilegeLevel || "normal").slice(1));
      const profile = t("mode" + String(app.installMode || "isolation")[0].toUpperCase() +
        String(app.installMode || "isolation").slice(1));
      return Card(
        icon.glyph + "  " + app.name,
        app.id + " · " + app.version,
        packageType + " · " + location + " · " + privilege + " · " + profile + fileSummary +
          (app.protected === true ? " · " + t("protectedSystemComponent") : ""),
        actions
      );
    }) : [Card(t("installed"), "", t("noPackages"))];

    const children = [
      node("TopAppBar", { title: t("title") }),
      Row([
        Button(t("choose"), "choose", "", "filled", busy),
        Button(repositoryBusy ? t("checkingUpdates") : t("checkUpdates"), "check-updates", "",
          "tonal", busy || repositoryBusy)
      ]),
      ...(message && message !== t("noSelection") ? [Card("", "", message)] : []),
      ...(preview ? [Card(
        preview.name,
        preview.id + " · " + preview.version,
        preview.fileCount + " " + t("files") + " · " +
          (preview.totalUncompressedBytes / 1024).toFixed(1) + " KB",
        [
          node("Select", {
            label: t("installModeLabel"),
            value: installMode,
            fieldKey: "install-mode",
            options: [
              { value: "quarantine", label: t("modeQuarantine") },
              { value: "isolation", label: t("modeIsolation") },
              { value: "elevated", label: t("modeElevated") },
              { value: "root", label: t("modeRoot") }
            ]
          }),
          node("Select", {
            label: t("privilegeLevelLabel"),
            value: privilegeLevel,
            fieldKey: "privilege-level",
            options: [
              { value: "normal", label: t("privilegeNormal") },
              { value: "privileged", label: t("privilegePrivileged") },
              { value: "root", label: t("privilegeRoot") }
            ]
          }),
          node("Text", { value: t("userDistributionNotice"), tone: "muted", size: "small" }),
          Row([
            Button(t("cancel"), "cancel", "", "text"),
            ...(installed.some(app => app.id === preview.id && app.distribution === "user" && app.ownerUid === activeOwnerUid)
              ? [Button(t("update"), "update-local", "", "filled", busy, "update-local:" + preview.id)]
              : [Button(t("install"), "install", "", "filled", busy, "install:" + preview.id)])
          ])
        ]
      )] : []),
      node("Text", {
        value: t("showingPackages", { visible: visiblePackages.length, total: inventoryTotal }),
        tone: "muted",
        size: "small"
      }),
      node("TextField", {
        label: t("searchPackages"),
        value: searchQuery,
        fieldKey: "package-search"
      }),
      node("SegmentedControl", {
        label: "",
        value: distributionFilter,
        fieldKey: "distribution-filter",
        options: [
          { value: "all", label: t("allLocations") },
          { value: "system", label: t("systemDistribution") },
          { value: "user", label: t("userDistribution") }
        ]
      }),
      ...(visiblePackages.length ? cards : [Card(t("noMatches"), "", "")]),
      ...(pendingUninstall ? [AnchoredDialog({
        anchorId: pendingUninstall.anchorId,
        title: t("uninstallDialogTitle"),
        body: t(pendingUninstall.protected === true ? "uninstallCriticalSystemWarning" :
          pendingUninstall.distribution === "system" ? "uninstallSystemWarning" : "uninstallWarning", {
          name: pendingUninstall.name,
          appId: pendingUninstall.id
        }),
        placement: "auto"
      }, [
        Row([
          Button(t("cancel"), "cancel-uninstall", "", "text"),
          Button(t("confirmUninstall"), "confirm-uninstall", pendingUninstall.ref, "tonal", busy)
        ])
      ])] : []),
      ...(pendingAction ? [AnchoredDialog({
        anchorId: pendingAction.anchorId,
        title: t(["privileged-install", "privileged-update"].includes(pendingAction.type) ? "privilegedInstallTitle" : "confirmActionTitle"),
        body: pendingAction.type === "privileged-install"
          ? t("privilegedInstallWarning", { mode: t("mode" + pendingAction.mode[0].toUpperCase() + pendingAction.mode.slice(1)) })
          : pendingAction.type === "privileged-update"
            ? t("privilegedProfileChangeWarning", { mode: t("mode" + pendingAction.mode[0].toUpperCase() + pendingAction.mode.slice(1)), privilege: t("privilege" + privilegeLevel[0].toUpperCase() + privilegeLevel.slice(1)) })
          : pendingAction.type === "move"
            ? (pendingAction.targetDistribution === "system"
              ? t("moveToSystemWarning", { name: pendingAction.name })
              : t("moveToUserWarning", { name: pendingAction.name }))
            : t("updateWarning", { name: pendingAction.name, version: pendingAction.version }),
        placement: "auto"
      }, [
        Row([
          Button(t("cancel"), "cancel-action", "", "text"),
          Button(t("confirmAction"), "confirm-action", pendingAction.appRef || "", "filled", busy)
        ])
      ])] : [])
    ];
    const activeElement = documentRef.activeElement;
    const preserveSearch = activeElement?.dataset?.graphField === "package-search";
    const selectionStart = preserveSearch ? activeElement.selectionStart : null;
    const selectionEnd = preserveSearch ? activeElement.selectionEnd : null;
    await core.design.render(Column(children), root, session);
    if (!fileInput.isConnected) root.append(fileInput);
    if (preserveSearch) {
      const nextSearch = root.querySelector('[data-graph-field="package-search"]');
      if (nextSearch) {
        nextSearch.focus();
        if (typeof nextSearch.setSelectionRange === "function" &&
            Number.isInteger(selectionStart) && Number.isInteger(selectionEnd)) {
          nextSearch.setSelectionRange(selectionStart, selectionEnd);
        }
      }
    }
  }

  function render() {
    if (disposed) return Promise.resolve();
    const revision = ++renderRevision;
    const previous = renderQueue.catch(() => {});
    const task = previous.then(async () => {
      if (disposed || revision !== renderRevision) return;
      await renderNow();
    });
    renderQueue = task.catch(() => {});
    return task;
  }

  function showError(error) {
    message = t("installError", { error: error?.message || error });
    render().catch(() => {});
  }

  async function chooseFile(file) {
    if (!file || busy) return;
    busy = true;
    message = t("reading");
    try {
      await render();
      preview = await core.kernel.router.process(session, "system.app-manager", {
        action: "preview",
        file
      });
      selectedFile = file;
      const current = installed.find(app => app.id === preview.id &&
        app.distribution === "user" && app.ownerUid === activeOwnerUid);
      installMode = current?.installMode || "quarantine";
      privilegeLevel = current?.privilegeLevel || "normal";
      privilegedInstallConfirmed = false;
      message = t("confirm");
    } catch (error) {
      selectedFile = null;
      preview = null;
      message = t("loadError", { error: error.message || error });
    } finally {
      busy = false;
      await render().catch(showError);
    }
  }

  async function installSelected(anchorId = "") {
    if (!selectedFile || !preview || busy) return;
    const requiresPrivilegeConfirmation = ["elevated", "root"].includes(installMode) || privilegeLevel !== "normal";
    if (requiresPrivilegeConfirmation && !privilegedInstallConfirmed) {
      pendingAction = { type: "privileged-install", mode: installMode, anchorId };
      await render();
      return;
    }
    const privilegeConfirmed = requiresPrivilegeConfirmation && privilegedInstallConfirmed;
    privilegedInstallConfirmed = false;
    busy = true;
    message = t("installing", { name: preview.name });
    try {
      await render();
      const result = await core.kernel.router.process(session, "system.app-manager", {
        action: "install",
        file: selectedFile,
        confirmed: true,
        mode: installMode,
        privilegeLevel,
        privilegeConfirmed
      });
      selectedFile = null;
      preview = null;
      fileInput.value = "";
      message = t("installedMessage", { name: result.name, version: result.version }) +
        " · " + t("installationProfile") + ": " +
        t("mode" + result.installMode[0].toUpperCase() + result.installMode.slice(1)) +
        " · " + t("userDistribution") + " · " +
        t("privilege" + result.privilegeLevel[0].toUpperCase() + result.privilegeLevel.slice(1));
    } catch (error) {
      message = t("installError", { error: error.message || error });
    } finally {
      busy = false;
      await refreshInventoryAndRender().catch(showError);
    }
  }

  async function updateSelected(anchorId = "") {
    if (!selectedFile || !preview || busy) return;
    const current = installed.find(app => app.id === preview.id &&
      app.distribution === "user" && app.ownerUid === activeOwnerUid);
    if (!current) return;
    const versionOrder = compareBapVersions(preview.version, current.version);
    const profileChanged = current.privilegeLevel !== privilegeLevel ||
      (current.installMode || "isolation") !== installMode;
    if (versionOrder <= 0 && !profileChanged) {
      message = t("alreadyCurrent", { version: current.version });
      await render();
      return;
    }
    const privilegeRaised = ["normal", "privileged", "root"].indexOf(privilegeLevel) >
      ["normal", "privileged", "root"].indexOf(current.privilegeLevel || "normal");
    const modeElevated = ["elevated", "root"].includes(installMode) && installMode !== current.installMode;
    const requiresPrivilegeConfirmation = privilegeRaised || modeElevated;
    if (requiresPrivilegeConfirmation && !privilegedInstallConfirmed) {
      pendingAction = { type: "privileged-update", mode: installMode, anchorId };
      await render();
      return;
    }
    const privilegeConfirmed = requiresPrivilegeConfirmation && privilegedInstallConfirmed;
    privilegedInstallConfirmed = false;
    busy = true;
    message = versionOrder > 0
      ? t("updating", { name: current.name, version: preview.version })
      : t("updatingProfile", { name: current.name });
    try {
      await render();
      const result = versionOrder > 0
        ? await core.kernel.router.process(session, "system.app-manager", {
            action: "update", file: selectedFile, confirmed: true, distribution: current.distribution,
            ...(profileChanged ? { installMode, privilegeLevel, privilegeConfirmed } : {})
          })
        : await core.kernel.router.process(session, "system.app-manager", {
            action: "security-profile", appId: current.id, distribution: current.distribution,
            installMode, privilegeLevel, privilegeConfirmed
          });
      selectedFile = null;
      preview = null;
      fileInput.value = "";
      message = profileChanged && versionOrder <= 0
        ? t("profileUpdatedMessage", { name: result.name, privilege: t("privilege" + result.privilegeLevel[0].toUpperCase() + result.privilegeLevel.slice(1)) })
        : t("updatedMessage", { name: result.name, version: result.version });
    } catch (error) {
      message = t("updateError", { error: error?.message || error });
    } finally {
      busy = false;
      await refreshInventoryAndRender().catch(showError);
    }
  }

  async function moveApp(appRef, anchorId = "") {
    if (busy) return;
    const app = getPackage(appRef);
    if (!app || app.protected === true) return;
    const targetDistribution = app.distribution === "system" ? "user" : "system";
    pendingAction = { type: "move", appRef, name: app.name, targetDistribution, anchorId };
    await render();
  }

  async function performMoveApp(appRef, targetDistribution) {
    if (busy) return;
    const app = getPackage(appRef);
    if (!app) return;
    const appId = app.id;
    busy = true;
    try {
      await render();
      const moved = await core.kernel.router.process(session, "system.app-manager", {
        action: "move", appId,
        sourceDistribution: app.distribution,
        targetDistribution,
        confirmed: true
      });
      message = t("moved", { name: moved.name, location: moved.location });
    } catch (error) {
      message = t("moveError", { error: error.message || error });
    } finally {
      busy = false;
      await refreshInventoryAndRender().catch(showError);
    }
  }

  async function confirmPendingAction() {
    if (!pendingAction || busy) return;
    const action = pendingAction;
    pendingAction = null;
    if (action.type === "privileged-install") {
      privilegedInstallConfirmed = true;
      await installSelected();
    } else if (action.type === "privileged-update") {
      privilegedInstallConfirmed = true;
      await updateSelected(action.anchorId || "");
    } else if (action.type === "move") {
      await performMoveApp(action.appRef, action.targetDistribution);
    } else if (action.type === "repository-update") {
      await confirmRepositoryUpdate(action.appRef);
    }
  }

  async function uninstallApp(appRef, anchorId = "") {
    if (busy) return;
    const app = getPackage(appRef);
    if (!app) return;
    pendingUninstall = { ...app, ref: appRef, anchorId };
    await render();
  }

  async function confirmUninstallApp(appRef) {
    if (busy) return;
    const app = getPackage(appRef);
    if (!app || pendingUninstall?.ref !== appRef) return;
    busy = true;
    pendingUninstall = null;
    message = t("uninstalling", { name: app.name });
    try {
      await render();
      await core.kernel.router.process(session, "system.app-manager", {
        action: "uninstall",
        appId: app.id,
        distribution: app.distribution,
        maintenanceConfirmed: true
      });
      repositoryUpdates.delete(packageRef(app));
      message = t("uninstalled", { appId: app.id });
    } catch (error) {
      message = t("uninstallError", { error: error.message || error });
    } finally {
      busy = false;
      await refreshInventoryAndRender().catch(showError);
    }
  }

  const handleChange = event => {
    const field = event.target?.dataset?.graphField;
    if (field === "distribution-filter") {
      distributionFilter = ["all", "system", "user"].includes(event.target.value)
        ? event.target.value : "all";
      render().catch(showError);
    } else if (field === "install-mode") {
      installMode = event.target.value;
      if (installMode === "root") privilegeLevel = "root";
      render().catch(showError);
    } else if (field === "privilege-level") {
      privilegeLevel = ["normal", "privileged", "root"].includes(event.target.value)
        ? event.target.value : "normal";
      render().catch(showError);
    }
  };

  const handleInput = event => {
    if (event.target?.dataset?.graphField !== "package-search") return;
    searchQuery = String(event.target.value || "").slice(0, 256);
    render().catch(showError);
  };

  const dismissConfirmation = () => {
    if (!pendingAction && !pendingUninstall) return;
    const wasPrivilegedInstall = pendingAction?.type === "privileged-install";
    pendingAction = null;
    pendingUninstall = null;
    privilegedInstallConfirmed = false;
    if (wasPrivilegedInstall) message = t("privilegedInstallCancelled");
    render().catch(showError);
  };
  const handleDesignDismiss = () => dismissConfirmation();
  const handleKeyDown = event => {
    if (event.key === "Escape" && (pendingAction || pendingUninstall)) {
      event.preventDefault?.();
      dismissConfirmation();
    }
  };

  const handleClick = event => {
    const segment = event.target.closest?.("[data-segment-field='distribution-filter'] [data-segment-value]");
    if (segment && root.contains(segment)) {
      const next = segment.dataset.segmentValue;
      if (["all", "system", "user"].includes(next) && next !== distributionFilter) {
        distributionFilter = next;
        render().catch(showError);
      }
      return;
    }
    const button = event.target.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains(button) || busy) return;
    const { action, appId, designAnchor: anchorId = "" } = button.dataset;
    if (action === "choose") fileInput.click();
    else if (action === "cancel") {
      selectedFile = null;
      preview = null;
      pendingAction = null;
      privilegedInstallConfirmed = false;
      fileInput.value = "";
      message = t("noSelection");
      render().catch(showError);
    } else if (action === "cancel-uninstall") {
      pendingUninstall = null;
      render().catch(showError);
    } else if (action === "cancel-action") {
      const wasPrivilegedInstall = pendingAction?.type === "privileged-install";
      pendingAction = null;
      privilegedInstallConfirmed = false;
      if (wasPrivilegedInstall) message = t("privilegedInstallCancelled");
      render().catch(showError);
    } else if (action === "confirm-action") {
      confirmPendingAction().catch(showError);
    } else if (action === "confirm-uninstall") {
      confirmUninstallApp(appId).catch(showError);
    } else if (action === "install") installSelected(anchorId).catch(showError);
    else if (action === "update-local") updateSelected(anchorId).catch(showError);
    else if (action === "check-updates") checkForUpdates().catch(showError);
    else if (action === "update-repository") updateFromRepository(appId, anchorId).catch(showError);
    else if (action === "move") moveApp(appId, anchorId).catch(showError);
    else if (action === "uninstall") uninstallApp(appId, anchorId).catch(showError);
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
  root.addEventListener("change", handleChange);
  root.addEventListener("keydown", handleKeyDown);
  documentRef.addEventListener?.("baklava:design-dismiss", handleDesignDismiss);
  root.addEventListener("input", handleInput);
  root.addEventListener("dragover", handleDragOver);
  root.addEventListener("drop", handleDrop);
  const unsubscribe = i18n.subscribe(() => {
    message = message === "No package selected." || message === "Пакет не выбран."
      ? t("noSelection") : message;
    render().catch(showError);
  });

  try {
    await loadInventory(true);
    await render();
  } catch (error) {
    showError(error);
  }
  return () => {
    disposed = true;
    inventoryRevision += 1;
    renderRevision += 1;
    unsubscribe();
    root.removeEventListener("click", handleClick);
    root.removeEventListener("change", handleChange);
    root.removeEventListener("keydown", handleKeyDown);
    documentRef.removeEventListener?.("baklava:design-dismiss", handleDesignDismiss);
    root.removeEventListener("input", handleInput);
    root.removeEventListener("dragover", handleDragOver);
    root.removeEventListener("drop", handleDrop);
    fileInput.remove();
    root.classList.remove("package-manager");
  };
}
