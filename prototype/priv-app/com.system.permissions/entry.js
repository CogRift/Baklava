import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";
import { ensureSystemPermissions } from "../../modules/system-permissions.js";
import { APP_PERMISSION_CATALOG } from "../../modules/permissions-catalog.js";
import { Dialog, NSwitch } from "../../modules/semantic-components.js";

const node = (component, props = {}, children = []) => ({
  kind: "component",
  component,
  props: Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined)),
  children
});

export function permissionCatalogText(value, locale = "ru") {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const localized = value[locale] ?? value.en ?? value.ru;
  return typeof localized === "string" ? localized : "";
}
const Column = children => node("Column", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = (label, action, appId = "", variant = "tonal", disabled = false) =>
  node("Button", { label, action, appId, variant, disabled });
const Switch = (label, appId, uid, capability, checked, disabled = false) =>
  node("Switch", { label, appId, uid, permission: capability, checked, disabled });

function formatTime(timestamp, locale) {
  if (!timestamp) return "";
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" })
      .format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export async function mountPermissions(root, { core, session }) {
  await ensureSystemPermissions(core, session, [
    "system.permissions", "ui.design", "system.localization"
  ]);
  const i18n = await resolveLocalizer(core, session, { ru, en });
  const t = (key, values = {}) => i18n.t(key, values);
  let snapshot = { apps: [], grants: [], activity: [] };
  let selectedAppId = null;
  let busy = false;
  let errorMessage = "";
  let statusMessage = "";
  let pendingSecurityMode = null;
  let securityPopup = null;
  let disposed = false;
  const SECURITY_MODES = Object.freeze(["quarantine", "isolation", "elevated", "root", "system"]);
  const securityModeLabel = mode => t("mode." + mode);

  function appGrants(app) {
    const uid = app.ownerUid || "local";
    return snapshot.grants.filter(grant => grant.appId === app.id && grant.uid === uid &&
      (grant.distribution === null || grant.distribution === app.distribution));
  }

  function appLocationLabel(app) {
    return app.distribution === "system"
      ? t("systemDistribution")
      : t("userDistribution", { uid: app.ownerUid || "local" });
  }

  function securityModeUnavailable(app, mode) {
    if (mode === "elevated") return app.privilegeLevel === "normal";
    if (mode === "root") return app.privilegeLevel !== "root";
    if (mode === "system") return app.privilegeLevel !== "root" || app.distribution !== "system";
    return false;
  }

  function permissionActivity(appId, capability) {
    return snapshot.activity.filter(event =>
      event.appId === appId && event.detail?.capability === capability
    );
  }

  function activityLabel(events) {
    if (!events.length) return t("noActivity");
    const uses = events.filter(event => event.type === "permission.use").length;
    const latest = events[0];
    const eventKey = "eventTypes." + latest.type;
    const action = i18n.has(eventKey) ? t(eventKey) : latest.type;
    const time = formatTime(latest.timestamp, i18n.locale);
    return t("activitySummary", { uses, action, time });
  }

  async function loadSnapshot() {
    snapshot = await core.kernel.router.process(session, "system.permissions", { action: "snapshot" });
    if (selectedAppId && !snapshot.apps.some(app => app.id === selectedAppId)) {
      selectedAppId = null;
    }
  }

  function buildTree() {
    const children = [node("TopAppBar", { title: t("title") })];
    if (errorMessage) children.push(Card("", "", errorMessage));

    if (!selectedAppId) {
      children.push(Card(t("applications"), "", snapshot.apps.length ? "" : t("emptyApps")));
      for (const app of snapshot.apps) {
        children.push(Card(
          app.name,
          app.id + " · " + t("version") + " " + app.version,
          appLocationLabel(app) + " · " + app.id,
          [Button(t("manage"), "select-app", app.id, "filled")]
        ));
      }
      children.push(Button(t("refresh"), "refresh", "", "tonal"));
      return Column(children);
    }

    const app = snapshot.apps.find(item => item.id === selectedAppId);
    if (!app) return Column(children);
    children.push(Card(
      app.name,
      app.id + " · " + t("version") + " " + app.version,
      appLocationLabel(app) + " · " + app.id,
      [
        Button(t("allApps"), "all-apps", "", "text"),
        Button(t("refresh"), "refresh", "", "tonal")
      ]
    ));

    const installMode = SECURITY_MODES.includes(app.installMode) ? app.installMode : "quarantine";
    const immutableSystemApp = app.baseImage === true || app.systemPackage === true;
    children.push(Card(
      t("securityLevel"),
      immutableSystemApp ? t("securityLevelManagedBySystem") : t("securityLevelSubtitle"),
      t("modeDescription." + installMode),
      [NSwitch({
        label: t("securityLevel"),
        value: installMode,
        fieldKey: "security-mode",
        appId: app.id,
        disabled: busy || immutableSystemApp,
        options: SECURITY_MODES.map(mode => ({
          value: mode,
          label: securityModeLabel(mode),
          disabled: securityModeUnavailable(app, mode)
        }))
      })]
    ));
    if (statusMessage) children.push(node("Text", { value: statusMessage, tone: "success", size: "small" }));

    const grants = appGrants(app);
    const visiblePermissions = APP_PERMISSION_CATALOG.filter(permission =>
      permission.privAppOnly !== true || ["privileged", "root"].includes(app.privilegeLevel)
    );
    for (const permission of visiblePermissions) {
      const requested = app.requested.includes(permission.id);
      const matching = grants.filter(grant => grant.capability === permission.id);
      const enabled = matching.length > 0;
      const events = permissionActivity(app.id, permission.id);
      const description = permissionCatalogText(permission.description, i18n.locale);
      const label = permissionCatalogText(permission.label, i18n.locale);
      const scopeText = permission.scoped && matching.length
        ? matching.map(grant => grant.scope?.origin || grant.scope?.path).filter(Boolean).join(", ")
        : "";
      const subtitle = [
        permission.id,
        permission.privAppOnly ? t("privilegedPermission") : "",
        app.bootstrapCapabilities?.includes(permission.id) ? t("bootstrap") : "",
        requested ? t("requested") : t("notRequested"),
        enabled ? t("enabled") : t("disabled")
      ].filter(Boolean).join(" · ");
      const body = description + "\n" + activityLabel(events) +
        (scopeText ? "\n" + t("scope") + ": " + scopeText : "");
      const rowChildren = [];
      if (permission.scoped) {
        const networkScope = permission.id === "network.egress";
        rowChildren.push(node("TextField", {
          label: networkScope ? t("httpsOrigin") : t("permissionPath"),
          value: networkScope
            ? (matching[0]?.scope?.origin || "")
            : (matching[0]?.scope?.path || ""),
          inputType: "text",
          fieldKey: networkScope ? "network-origin" : "permission-path"
        }));
      }
      rowChildren.push(Switch(
        enabled ? t("allowed") : t("blocked"),
        app.id,
        app.ownerUid || "local",
        permission.id,
        enabled,
        busy || !requested || !permission.managed ||
          app.bootstrapCapabilities?.includes(permission.id)
      ));
      children.push(Card(label, subtitle, body, rowChildren));
    }

    const recent = snapshot.activity.filter(event => event.appId === app.id).slice(0, 8);
    children.push(Card(
      t("recentActivity"),
      t("eventCount", { count: recent.length }),
      recent.length ? recent.map(event => {
        const eventKey = "eventTypes." + event.type;
        const action = i18n.has(eventKey) ? t(eventKey) : event.type;
        const capability = event.detail?.capability || event.detail?.operation || "";
        return formatTime(event.timestamp, i18n.locale) + " · " + action +
          (capability ? " · " + capability : "");
      }).join("\n") : t("emptyActivity")
    ));
    return Column(children);
  }

  async function render() {
    if (disposed) return;
    await loadSnapshot();
    if (disposed) return;
    await core.design.render(buildTree(), root, session);
  }

  async function applySecurityMode(installMode, privilegeConfirmed = false) {
    if (busy || !selectedAppId || !SECURITY_MODES.includes(installMode)) return;
    const app = snapshot.apps.find(item => item.id === selectedAppId);
    if (!app || app.baseImage === true || app.systemPackage === true) return;
    busy = true;
    pendingSecurityMode = null;
    const popup = securityPopup;
    securityPopup = null;
    try { if (popup) await core.ux.closePopup(popup); } catch {}
    errorMessage = "";
    statusMessage = "";
    try {
      const result = await core.kernel.router.process(session, "system.permissions", {
        action: "security-mode",
        appId: app.id,
        ownerUid: app.ownerUid || "local",
        distribution: app.distribution || "user",
        installMode,
        privilegeConfirmed
      });
      statusMessage = t("securityModeChanged", {
        mode: securityModeLabel(result.installMode)
      });
      if (result.sessionsInvalidated) statusMessage += " " + t("securitySessionsRestarted");
    } catch (error) {
      errorMessage = t("error", { error: error?.message || error });
    } finally {
      busy = false;
      await render();
    }
  }

  async function closeSecurityPopup() {
    const popup = securityPopup;
    securityPopup = null;
    pendingSecurityMode = null;
    if (popup) {
      try { await core.ux.closePopup(popup); } catch {}
    }
  }

  async function selectSecurityMode(appId, installMode) {
    if (busy || appId !== selectedAppId || !SECURITY_MODES.includes(installMode)) return;
    const app = snapshot.apps.find(item => item.id === appId);
    if (!app || app.baseImage === true || app.systemPackage === true ||
        securityModeUnavailable(app, installMode)) return;
    if (installMode === (app.installMode || "quarantine")) return;
    statusMessage = "";
    if (["elevated", "root", "system"].includes(installMode)) {
      await closeSecurityPopup();
      pendingSecurityMode = installMode;
      const warningKey = "securityWarning." + installMode;
      const tree = Dialog({
        title: t("securityChangeTitle"),
        body: t(warningKey, { name: app.name, mode: securityModeLabel(installMode) }),
        alert: true,
        dismissOnEscape: true,
        dismissOnOutside: false
      }, [node("Row", {}, [
        Button(t("cancel"), "cancel-security-mode", app.id, "text"),
        Button(t("confirmSecurityMode"), "confirm-security-mode", app.id, "filled")
      ])]);
      securityPopup = await core.ux.openDialog(tree, {
        dismissOnEscape: true,
        dismissOnOutside: false
      });
      return;
    }
    await closeSecurityPopup();
    await applySecurityMode(installMode, false);
  }

  async function setPermission(appId, uid, capability, enabled) {
    if (busy) return;
    busy = true;
    try {
      let scope = {};
      if (enabled && capability === "network.egress") {
        const input = root.querySelector('[data-graph-field="network-origin"]');
        const origin = input?.value?.trim() || "";
        if (!origin) throw new Error(t("originRequired"));
        scope = { origin, methods: ["GET"] };
      } else if (enabled && APP_PERMISSION_CATALOG.find(item => item.id === capability)?.scoped) {
        const input = root.querySelector('[data-graph-field="permission-path"]');
        const path = input?.value?.trim() || "";
        if (!path) throw new Error(t("pathRequired"));
        scope = { path };
      }
      await core.kernel.router.process(session, "system.permissions", {
        action: "set", appId, uid, capability, enabled, scope
      });
      errorMessage = "";
    } catch (error) {
      errorMessage = t("error", { error: error?.message || error });
    } finally {
      busy = false;
      await render();
    }
  }

  const handleClick = event => {
    const toggle = event.target.closest?.("[data-permission-toggle]");
    if (toggle && root.contains(toggle)) {
      setPermission(
        toggle.dataset.appId,
        toggle.dataset.uid || "local",
        toggle.dataset.permission,
        toggle.getAttribute("aria-checked") !== "true"
      ).catch(error => {
        errorMessage = t("error", { error: error?.message || error });
        render().catch(() => {});
      });
    }
  };

  const handleDesignNSwitch = event => {
    const detail = event.detail || {};
    if (detail.fieldKey !== "security-mode") return;
    selectSecurityMode(detail.appId, detail.value).catch(showError);
  };

  const handleDesignAction = event => {
    const { action, appId, originalEvent } = event.detail || {};
    if (!action || busy) return;
    if (action === "confirm-security-mode") {
      // Elevated/Root/System transitions require an actual user click, not a
      // synthetic event manufactured by application script.
      if (originalEvent?.isTrusted !== true) {
        errorMessage = t("untrustedSecurityConfirmation");
        showError(new Error(errorMessage));
        return;
      }
      const mode = pendingSecurityMode;
      if (mode && appId === selectedAppId) applySecurityMode(mode, true).catch(showError);
    } else if (action === "cancel-security-mode") {
      closeSecurityPopup().catch(showError);
    } else if (action === "select-app") {
      closeSecurityPopup().catch(showError);
      selectedAppId = appId;
      errorMessage = "";
      statusMessage = "";
      render().catch(showError);
    } else if (action === "all-apps") {
      closeSecurityPopup().catch(showError);
      selectedAppId = null;
      errorMessage = "";
      statusMessage = "";
      render().catch(showError);
    } else if (action === "refresh") {
      render().catch(showError);
    }
  };

  const handleDesignDismiss = event => {
    if (event.detail?.popupId !== securityPopup?.id) return;
    securityPopup = null;
    pendingSecurityMode = null;
  };


  function showError(error) {
    errorMessage = t("error", { error: error?.message || error });
    render().catch(() => {
      root.replaceChildren();
      const message = root.ownerDocument.createElement("p");
      message.className = "system-error";
      message.textContent = errorMessage;
      root.append(message);
    });
  }

  // Event delegation survives each semantic VDOM re-render.
  root.addEventListener("click", handleClick);
  root.addEventListener("baklava:design-nswitch", handleDesignNSwitch);
  root.addEventListener("baklava:design-action", handleDesignAction);
  root.addEventListener("baklava:design-dismiss", handleDesignDismiss);
  const unsubscribe = i18n.subscribe(() => render().catch(showError));
  await render().catch(showError);
  return () => {
    disposed = true;
    unsubscribe();
    void closeSecurityPopup();
    root.removeEventListener("click", handleClick);
    root.removeEventListener("baklava:design-nswitch", handleDesignNSwitch);
    root.removeEventListener("baklava:design-action", handleDesignAction);
    root.removeEventListener("baklava:design-dismiss", handleDesignDismiss);
  };
}
