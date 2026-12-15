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

export async function mountInstaller(root, { core, session, activity = null, intent = null }) {
  await ensureSystemPermissions(core, session, [
    "system.app-manager", "ui.design", "system.localization"
  ]);
  const i18n = await resolveLocalizer(core, session, { ru, en });
  const t = (key, values = {}) => i18n.t(key, values);
  const packageRef = app => [app.distribution, app.ownerUid, app.id].join("|");
  const activeOwnerUid = session.userUid || (session.uid === "system" ? "local" : session.uid);
  let activeActivityId = activity?.id || "main";
  let activeActivityData = intent?.data && typeof intent.data === "object" ? { ...intent.data } : {};
  let screenSequence = null;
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
  let repositoryCatalogue = [];
  let repositoryCatalogueReady = false;
  let storeSearchQuery = "";
  let storeCategoryFilter = "all";

  const categoryLabels = {
    productivity: "categoryProductivity",
    development: "categoryDevelopment",
    multimedia: "categoryMultimedia",
    security: "categorySecurity",
    system: "categorySystem",
    utilities: "categoryUtilities",
    education: "categoryEducation",
    games: "categoryGames",
    communication: "categoryCommunication",
    other: "categoryOther"
  };
  const categoryOptions = ["all", "productivity", "development", "multimedia", "security", "system", "utilities", "other"];
  const deploymentBase = (() => {
    for (const candidate of [documentRef.baseURI, documentRef.referrer, documentRef.defaultView?.location?.href]) {
      try {
        const url = new URL(candidate);
        if (url.protocol === "http:" || url.protocol === "https:") return new URL("./", url);
      } catch {}
    }
    return new URL("http://localhost/");
  })();
  const repositoryUrl = new URL("prototype/packages/repository/index.json", deploymentBase);

  function getFetcher() {
    const view = documentRef.defaultView;
    const fetcher = typeof view?.fetch === "function" ? view.fetch.bind(view) : globalThis.fetch;
    if (typeof fetcher !== "function") throw new Error("Network fetch is unavailable");
    return fetcher;
  }

  function packageUrlFromDescriptor(item) {
    const url = new URL(item.url, repositoryUrl);
    const packagesRootPath = new URL("../", repositoryUrl).pathname;
    const relativePackagePath = url.pathname.startsWith(packagesRootPath)
      ? url.pathname.slice(packagesRootPath.length)
      : "";
    if (url.origin !== repositoryUrl.origin ||
        !/^(?:system|releases)\/[a-z0-9._/-]+\.bap$/i.test(relativePackagePath) ||
        relativePackagePath.split("/").some(part => part === ".." || part === ".")) {
      throw new Error("Repository package URL is outside the trusted package directories");
    }
    if (item.systemPackage === true && !relativePackagePath.startsWith("system/")) {
      throw new Error("A System package must be hosted in the signed system package directory");
    }
    return url;
  }

  function findInstalledCatalogPackage(item) {
    if (item.systemPackage === true) {
      return installed.find(app => app.id === item.id && app.distribution === "system" &&
        app.ownerUid === "system") || null;
    }
    return installed.find(app => app.id === item.id && app.distribution === "user" &&
      app.ownerUid === activeOwnerUid) || installed.find(app => app.id === item.id &&
        app.distribution === "system" && app.ownerUid === "system" && app.systemPackage !== true) || null;
  }

  function rebuildRepositoryUpdates() {
    const next = new Map();
    for (const item of repositoryCatalogue) {
      const current = findInstalledCatalogPackage(item);
      if (!current || current.protected === true || compareBapVersions(item.version, current.version) <= 0) continue;
      const url = packageUrlFromDescriptor(item);
      next.set(packageRef(current), {
        id: item.id, name: item.name, category: item.category,
        version: item.version, filename: item.filename, url: url.href,
        distribution: current.distribution, ownerUid: current.ownerUid,
        systemPackage: item.systemPackage === true
      });
    }
    repositoryUpdates = next;
    return next;
  }

  async function loadRepositoryCatalogue() {
    const response = await getFetcher()(repositoryUrl.href, { cache: "no-store" });
    if (!response?.ok) throw new Error("Repository returned HTTP " + (response?.status || "error"));
    const payload = await response.json();
    if (payload?.schema !== "baklava-bap-repository-v1" ||
        !Array.isArray(payload.packages) || payload.packages.length > 512) {
      throw new Error("Invalid BAP repository catalogue");
    }
    const seen = new Set();
    const normalized = [];
    for (const item of payload.packages) {
      if (!item || typeof item.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.id) ||
          typeof item.name !== "string" || !item.name.trim() || item.name.length > 120 ||
          typeof item.description !== "string" || item.description.length > 2048 ||
          typeof item.category !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(item.category) ||
          typeof item.version !== "string" || typeof item.url !== "string" ||
          typeof item.filename !== "string" || !item.filename.endsWith(".bap") ||
          typeof item.systemPackage !== "boolean" || seen.has(item.id)) {
        throw new Error("Invalid or duplicated repository package descriptor");
      }
      compareBapVersions(item.version, item.version);
      const url = packageUrlFromDescriptor(item);
      seen.add(item.id);
      normalized.push(Object.freeze({
        id: item.id, name: item.name, description: item.description,
        category: item.category, version: item.version,
        filename: item.filename, url: url.href,
        systemPackage: item.systemPackage
      }));
    }
    repositoryCatalogue = normalized;
    repositoryCatalogueReady = true;
    rebuildRepositoryUpdates();
    return repositoryCatalogue;
  }

  async function openActivity(targetActivityId, data = {}) {
    if (!["main", "store", "details"].includes(targetActivityId)) {
      message = t("activityNavigationUnavailable");
      await render();
      return;
    }
    const nextData = data && typeof data === "object" && !Array.isArray(data) ? { ...data } : {};
    const previousActivityId = activeActivityId;
    const previousData = activeActivityData;
    activeActivityId = targetActivityId;
    activeActivityData = nextData;
    try {
      if (screenSequence) await screenSequence.setActiveScreen(targetActivityId, nextData);
      await render();
    } catch (error) {
      activeActivityId = previousActivityId;
      activeActivityData = previousData;
      throw error;
    }
  }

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
      await loadRepositoryCatalogue();
      repositoryChecked = true;
      message = repositoryUpdates.size
        ? t("updatesAvailable", { count: repositoryUpdates.size })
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
          preview.category !== update.category || Boolean(preview.system) !== update.systemPackage ||
          !preview.signaturePresent || !preview.signature) {
        throw new Error("Downloaded package identity, category, version or signature does not match the repository");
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

  async function installFromStore(packageId) {
    if (busy || repositoryBusy) return;
    const item = repositoryCatalogue.find(entry => entry.id === packageId);
    if (!item) {
      message = t("storePackageMissing");
      await render();
      return;
    }
    const existing = findInstalledCatalogPackage(item);
    if (existing) {
      const update = repositoryUpdates.get(packageRef(existing));
      if (update) {
        await updateFromRepository(packageRef(existing));
      } else {
        message = t("storeAlreadyInstalled", { name: existing.name, version: existing.version });
        await render();
      }
      return;
    }
    busy = true;
    message = t("storeDownloading", { name: item.name, version: item.version });
    try {
      await render();
      const response = await getFetcher()(item.url, { cache: "no-store" });
      if (!response?.ok) throw new Error("Package download failed: HTTP " + (response?.status || "error"));
      const blob = await response.blob();
      const FileCtor = documentRef.defaultView?.File || globalThis.File;
      const file = typeof FileCtor === "function"
        ? new FileCtor([blob], item.filename, { type: "application/octet-stream" })
        : Object.assign(blob, { name: item.filename });
      const preview = await core.kernel.router.process(session, "system.app-manager", {
        action: "preview", file
      });
      if (preview.id !== item.id || preview.name !== item.name || preview.version !== item.version ||
          preview.category !== item.category || Boolean(preview.system) !== item.systemPackage ||
          !preview.signaturePresent || !preview.signature) {
        throw new Error("Downloaded package identity, category, version or signature does not match the catalogue");
      }
      const result = await core.kernel.router.process(session, "system.app-manager", item.systemPackage
        ? { action: "install-system", file, confirmed: true }
        : { action: "install", file, confirmed: true, mode: "quarantine", privilegeLevel: "normal" });
      message = item.systemPackage
        ? t("storeInstalledSystem", { name: result.name, version: result.version })
        : t("storeInstalled", { name: result.name, version: result.version,
            destination: t("userDistribution") });
      await loadInventory(true);
      if (repositoryCatalogueReady) rebuildRepositoryUpdates();
    } catch (error) {
      message = t("storeInstallError", { error: error?.message || error });
    } finally {
      busy = false;
      await render().catch(showError);
    }
  }

  function requestStoreInstall(item, anchorId = "") {
    if (busy || repositoryBusy || !item) return;
    pendingAction = {
      type: "store-install", packageId: item.id, name: item.name,
      version: item.version, systemPackage: item.systemPackage, anchorId
    };
    render().catch(showError);
  }

  async function showPackageDetails(packageId) {
    const item = repositoryCatalogue.find(entry => entry.id === packageId);
    if (!item) {
      message = t("storePackageMissing");
      await render();
      return;
    }
    try {
      await openActivity("details", { packageId: item.id });
    } catch (error) {
      message = t("activityOpenError", { error: error?.message || error });
      await render();
    }
  }

  async function ensureStoreCatalogue() {
    if (repositoryCatalogueReady || repositoryBusy) return;
    repositoryBusy = true;
    try {
      await loadRepositoryCatalogue();
      repositoryError = "";
    } catch (error) {
      repositoryError = error?.message || String(error);
      message = t("updateCheckError", { error: repositoryError });
    } finally {
      repositoryBusy = false;
    }
  }

  function makeStoreCard(item, detailsOnly = false) {
    const current = findInstalledCatalogPackage(item);
    const currentRef = current ? packageRef(current) : "";
    const update = currentRef ? repositoryUpdates.get(currentRef) : null;
    const category = t(categoryLabels[item.category] || "categoryOther");
    const packageType = item.systemPackage ? t("systemPackage") : t("userPackage");
    const body = [category, packageType, item.description,
      current ? t("storeInstalledVersion", { version: current.version }) : t("storeNotInstalled")]
      .filter(Boolean).join(" · ");
    const actions = [];
    if (!detailsOnly) actions.push(Button(t("storeDetails"), "view-app", item.id, "text", busy || repositoryBusy));
    if (!current) {
      actions.push(Button(t("storeInstall"), "store-install", item.id, "filled", busy || repositoryBusy,
        "store-install:" + item.id));
    } else if (update && current.protected !== true) {
      actions.push(Button(t("updateTo", { version: update.version }), "update-repository", currentRef,
        "filled", busy || repositoryBusy, "store-update:" + item.id));
    } else if (current.protected === true) {
      actions.push(Button(t("storeManagedBySystem"), "store-installed", item.id, "tonal", true));
    } else {
      actions.push(Button(t("storeInstalledButton"), "store-installed", item.id, "tonal", true));
    }
    return Card(item.name, item.id + " · " + item.version, body, actions);
  }

  function bottomNavigation() {
    const current = activeActivityId === "main" ? "manager" : "store";
    return Card("", "", "", [Row([
      Button(t("managerTab"), "navigate-manager", "", current === "manager" ? "filled" : "tonal", busy),
      Button(t("storeTab"), "navigate-store", "", current === "store" ? "filled" : "tonal", busy)
    ])]);
  }

  function pendingActionDialog() {
    if (!pendingAction) return null;
    return AnchoredDialog({
      anchorId: pendingAction.anchorId,
      title: t(["privileged-install", "privileged-update", "app-profile"].includes(pendingAction.type) ? "privilegedInstallTitle" : "confirmActionTitle"),
      body: pendingAction.type === "store-install"
        ? t("storeInstallWarning", { name: pendingAction.name, version: pendingAction.version,
            destination: t(pendingAction.systemPackage ? "systemDistribution" : "userDistribution") })
        : pendingAction.type === "privileged-install"
          ? t("privilegedInstallWarning", { mode: t("mode" + pendingAction.mode[0].toUpperCase() + pendingAction.mode.slice(1)) })
        : pendingAction.type === "privileged-update"
          ? t("privilegedProfileChangeWarning", { mode: t("mode" + pendingAction.mode[0].toUpperCase() + pendingAction.mode.slice(1)), privilege: t("privilege" + privilegeLevel[0].toUpperCase() + privilegeLevel.slice(1)) })
        : pendingAction.type === "app-profile"
          ? t("privilegedProfileChangeWarning", {
              mode: t("mode" + pendingAction.mode[0].toUpperCase() + pendingAction.mode.slice(1)),
              privilege: t("privilege" + pendingAction.privilegeLevel[0].toUpperCase() + pendingAction.privilegeLevel.slice(1))
            })
        : pendingAction.type === "move"
          ? (pendingAction.targetDistribution === "system"
            ? t("moveToSystemWarning", { name: pendingAction.name })
            : t("moveToUserWarning", { name: pendingAction.name }))
          : t("updateWarning", { name: pendingAction.name, version: pendingAction.version }),
      placement: "auto"
    }, [Row([
      Button(t("cancel"), "cancel-action", "", "text"),
      Button(t("confirmAction"), "confirm-action", pendingAction.appRef || "", "filled", busy)
    ])]);
  }

  async function renderSurface(children, targetRoot = root) {
    const activeElement = documentRef.activeElement;
    const activeField = activeElement?.dataset?.graphField;
    const preserveSearch = activeField === "package-search" || activeField === "store-search";
    const selectionStart = preserveSearch ? activeElement.selectionStart : null;
    const selectionEnd = preserveSearch ? activeElement.selectionEnd : null;
    const animationId = screenSequence?.animationId?.();
    const tree = Column(children);
    if (animationId) tree.props = { animationId };
    await core.design.render(tree, targetRoot, session);
    if (!fileInput.isConnected) root.append(fileInput);
    if (preserveSearch) {
      const nextSearch = targetRoot.querySelector('[data-graph-field="' + activeField + '"]');
      if (nextSearch) {
        nextSearch.focus();
        if (typeof nextSearch.setSelectionRange === "function" &&
            Number.isInteger(selectionStart) && Number.isInteger(selectionEnd)) {
          nextSearch.setSelectionRange(selectionStart, selectionEnd);
        }
      }
    }
  }

  async function renderStoreScreen() {
    if (!repositoryCatalogueReady && !repositoryBusy) await ensureStoreCatalogue();
    const normalizedQuery = storeSearchQuery.trim().toLocaleLowerCase();
    const visible = repositoryCatalogue.filter(item =>
      (storeCategoryFilter === "all" || item.category === storeCategoryFilter) &&
      (!normalizedQuery || [item.name, item.id, item.description, item.category].some(value =>
        String(value || "").toLocaleLowerCase().includes(normalizedQuery)))
    ).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const children = [
      node("TopAppBar", { title: t("storeTitle") }),
      Row([Button(repositoryBusy ? t("checkingUpdates") : t("refreshStore"), "refresh-store", "", "tonal", repositoryBusy || busy)]),
      ...(message && message !== t("noSelection") ? [Card("", "", message)] : []),
      ...(pendingAction ? [pendingActionDialog()] : []),
      node("TextField", { label: t("storeSearch"), value: storeSearchQuery, fieldKey: "store-search" }),
      node("SegmentedControl", {
        label: t("storeCategory"), value: storeCategoryFilter, fieldKey: "store-category-filter",
        options: categoryOptions.map(key => ({ value: key, label: key === "all" ? t("categoryAll") : t(categoryLabels[key]) }))
      }),
      node("Text", { value: t("storePackageCount", { visible: visible.length, total: repositoryCatalogue.length }), tone: "muted", size: "small" }),
      ...(repositoryError && !repositoryCatalogue.length ? [Card(t("storeUnavailable"), "", repositoryError,
        [Button(t("refreshStore"), "refresh-store", "", "tonal", repositoryBusy || busy)])] : []),
      ...(visible.length ? visible.map(item => makeStoreCard(item)) : [Card(t("noMatches"), "", "")]),
      bottomNavigation()
    ];
    await renderSurface(children, screenSequence?.slot(activeActivityId, "content") || root);
  }

  async function renderDetailsScreen() {
    if (!repositoryCatalogueReady && !repositoryBusy) await ensureStoreCatalogue();
    const packageId = typeof activeActivityData?.packageId === "string" ? activeActivityData.packageId : "";
    const item = repositoryCatalogue.find(entry => entry.id === packageId);
    const children = [
      node("TopAppBar", { title: t("storeDetailsTitle") }),
      ...(message && message !== t("noSelection") ? [Card("", "", message)] : []),
      ...(pendingAction ? [pendingActionDialog()] : []),
      ...(item ? [makeStoreCard(item, true),
        Card(t("storeAboutPackage"), item.id, t("storeVersion") + ": " + item.version + " · " +
          t(categoryLabels[item.category] || "categoryOther") + " · " +
          (item.systemPackage ? t("systemPackage") : t("userPackage")) + "\n" + item.description)]
        : [Card(t("storePackageMissing"), "", "")]),
      Row([Button(t("backToStore"), "navigate-store", "", "tonal", busy)]),
      bottomNavigation()
    ];
    await renderSurface(children, screenSequence?.slot(activeActivityId, "content") || root);
  }

  async function renderNow() {
    if (disposed) return;
    if (activeActivityId === "store") return renderStoreScreen();
    if (activeActivityId === "details") return renderDetailsScreen();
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
      const category = t(categoryLabels[app.category] || "categoryOther");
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
      const canChangeProfile = app.distribution === "user" &&
        app.ownerUid === activeOwnerUid && app.baseImage !== true &&
        app.systemPackage !== true && app.protected !== true;
      const profileControl = canChangeProfile ? [node("Select", {
        label: t("privilegeLevelLabel"),
        value: ["normal", "privileged", "root"].includes(app.privilegeLevel)
          ? app.privilegeLevel : "normal",
        fieldKey: "app-profile:" + ref,
        anchorId: "profile:" + app.id,
        disabled: busy || repositoryBusy,
        options: [
          { value: "normal", label: t("privilegeNormal") },
          { value: "privileged", label: t("privilegePrivileged") },
          { value: "root", label: t("privilegeRoot") }
        ]
      })] : [];
      return Card(
        icon.glyph + "  " + app.name,
        app.id + " · " + app.version,
        packageType + " · " + category + " · " + location + " · " + privilege + " · " + profile + fileSummary +
          (app.protected === true ? " · " + t("protectedSystemComponent") : "") +
          (app.locallyModified === true
            ? " · " + t("locallyModifiedByRoot") + (app.localOverrideCount > 0 ? " (" + app.localOverrideCount + ")" : "")
            : ""),
        [...profileControl, ...actions]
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
      ...(pendingAction ? [pendingActionDialog()] : [])
    ];
    children.push(bottomNavigation());
    await renderSurface(children, screenSequence?.slot("main", "content") || root);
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

  async function applyAppProfile(appRef, nextPrivilegeLevel, privilegeConfirmed = false) {
    if (busy) return;
    const app = getPackage(appRef);
    if (!app || app.distribution !== "user" || app.ownerUid !== activeOwnerUid ||
        app.baseImage === true || app.systemPackage === true || app.protected === true ||
        !["normal", "privileged", "root"].includes(nextPrivilegeLevel)) return;
    const nextInstallMode = nextPrivilegeLevel === "root" ? "root" :
      nextPrivilegeLevel === "privileged" ? "elevated" : "isolation";
    if (app.privilegeLevel === nextPrivilegeLevel &&
        (app.installMode || "isolation") === nextInstallMode) {
      await render();
      return;
    }

    busy = true;
    message = t("updatingProfile", { name: app.name });
    try {
      await render();
      const result = await core.kernel.router.process(session, "system.app-manager", {
        action: "security-profile",
        appId: app.id,
        distribution: "user",
        installMode: nextInstallMode,
        privilegeLevel: nextPrivilegeLevel,
        privilegeConfirmed: privilegeConfirmed === true
      });
      const privilege = t("privilege" + result.privilegeLevel[0].toUpperCase() +
        result.privilegeLevel.slice(1));
      message = t("profileUpdatedMessage", { name: result.name || app.name, privilege });
    } catch (error) {
      message = t("updateError", { error: error?.message || error });
    } finally {
      busy = false;
      await refreshInventoryAndRender().catch(showError);
    }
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
    } else if (action.type === "store-install") {
      await installFromStore(action.packageId);
    } else if (action.type === "app-profile") {
      await applyAppProfile(action.appRef, action.privilegeLevel, true);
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
    } else if (field === "store-category-filter") {
      storeCategoryFilter = categoryOptions.includes(event.target.value) ? event.target.value : "all";
      render().catch(showError);
    } else if (field === "install-mode") {
      installMode = event.target.value;
      if (installMode === "root") privilegeLevel = "root";
      render().catch(showError);
    } else if (field === "privilege-level") {
      privilegeLevel = ["normal", "privileged", "root"].includes(event.target.value)
        ? event.target.value : "normal";
      render().catch(showError);
    } else if (field?.startsWith("app-profile:")) {
      const appRef = field.slice("app-profile:".length);
      const app = getPackage(appRef);
      const nextPrivilegeLevel = ["normal", "privileged", "root"].includes(event.target.value)
        ? event.target.value : "normal";
      if (!app || app.distribution !== "user" || app.ownerUid !== activeOwnerUid ||
          app.baseImage === true || app.systemPackage === true || app.protected === true) {
        render().catch(showError);
        return;
      }
      const levels = ["normal", "privileged", "root"];
      const currentLevel = levels.includes(app.privilegeLevel) ? app.privilegeLevel : "normal";
      if (nextPrivilegeLevel === currentLevel) {
        render().catch(showError);
        return;
      }
      const nextMode = nextPrivilegeLevel === "root" ? "root" :
        nextPrivilegeLevel === "privileged" ? "elevated" : "isolation";
      if (levels.indexOf(nextPrivilegeLevel) > levels.indexOf(currentLevel)) {
        pendingAction = {
          type: "app-profile",
          appRef,
          name: app.name,
          privilegeLevel: nextPrivilegeLevel,
          mode: nextMode,
          anchorId: "profile:" + app.id
        };
        render().catch(showError);
      } else {
        applyAppProfile(appRef, nextPrivilegeLevel, false).catch(showError);
      }
    }
  };

  const handleInput = event => {
    const field = event.target?.dataset?.graphField;
    if (field === "package-search") searchQuery = String(event.target.value || "").slice(0, 256);
    else if (field === "store-search") storeSearchQuery = String(event.target.value || "").slice(0, 256);
    else return;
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
    const storeSegment = event.target.closest?.("[data-segment-field='store-category-filter'] [data-segment-value]");
    if (storeSegment && root.contains(storeSegment)) {
      const next = storeSegment.dataset.segmentValue;
      if (categoryOptions.includes(next) && next !== storeCategoryFilter) {
        storeCategoryFilter = next;
        render().catch(showError);
      }
      return;
    }
    const button = event.target.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains(button) || busy) return;
    const { action, appId, designAnchor: anchorId = "" } = button.dataset;
    if (action === "choose") fileInput.click();
    else if (action === "navigate-manager") openActivity("main").catch(showError);
    else if (action === "navigate-store") openActivity("store").catch(showError);
    else if (action === "view-app") showPackageDetails(appId).catch(showError);
    else if (action === "store-install") {
      const item = repositoryCatalogue.find(entry => entry.id === appId);
      requestStoreInstall(item, anchorId);
    } else if (action === "refresh-store") {
      repositoryBusy = true;
      render().then(() => loadInventory(true)).then(() => loadRepositoryCatalogue())
        .catch(error => { repositoryError = error?.message || String(error); message = t("updateCheckError", { error: repositoryError }); })
        .finally(() => { repositoryBusy = false; render().catch(showError); });
    } else if (action === "cancel") {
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
    if (typeof core.ux?.createScreenSequence === "function") {
      screenSequence = await core.ux.createScreenSequence({
        orientation: "horizontal",
        mode: "active",
        state: { activeScreen: activeActivityId, data: activeActivityData },
        screens: [
          { id: "main", type: "layout", layout: { template: "single", slots: { content: null }, gap: 0 } },
          { id: "store", type: "layout", layout: { template: "single", slots: { content: null }, gap: 0 } },
          { id: "details", type: "layout", layout: { template: "single", slots: { content: null }, gap: 0 } }
        ]
      });
    }
    await loadInventory(true);
    if (activeActivityId === "store" || activeActivityId === "details") await ensureStoreCatalogue();
    await render();
  } catch (error) {
    showError(error);
  }
  return async () => {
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
    await screenSequence?.dispose();
    screenSequence = null;
  };
}
