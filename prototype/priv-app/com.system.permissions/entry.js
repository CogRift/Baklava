import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";
import { APP_PERMISSION_CATALOG } from "../../modules/permissions-catalog.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = (label, action, appId = "", variant = "tonal") =>
  node("Button", { label, action, appId, variant });
const Switch = (label, appId, capability, checked, disabled = false) =>
  node("Switch", { label, appId, permission: capability, checked, disabled });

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
  for (const capability of ["system.permissions", "ui.design", "system.localization"]) {
    const permission = await core.policy.ensure(session, capability);
    if (permission.status !== "granted") throw Object.assign(new Error("Permission denied: " + capability), { code: "EACCES" });
  }
  const i18n = await resolveLocalizer(core, session, { ru, en });
  const t = key => i18n.t(key);
  let snapshot = { apps: [], grants: [], activity: [] };
  let selectedAppId = null;
  let busy = false;
  let errorMessage = "";
  let disposed = false;

  function appGrants(appId) {
    return snapshot.grants.filter(grant => grant.appId === appId);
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
    const children = [
      node("TopAppBar", { title: t("title") }),
      Card(
        t("subtitle"),
        t("scopeNote"),
        errorMessage || t("denyByDefault")
      )
    ];

    if (!selectedAppId) {
      children.push(Card(t("applications"), "", snapshot.apps.length ? t("chooseApp") : t("emptyApps")));
      for (const app of snapshot.apps) {
        children.push(Card(
          app.name,
          app.id + " · " + t("version") + " " + app.version,
          (app.namespace === "priv-app" ? "/priv-app/" : "/apps/") + app.id,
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
      (app.namespace === "priv-app" ? "/priv-app/" : "/apps/") + app.id,
      [
        Button(t("allApps"), "all-apps", "", "text"),
        Button(t("refresh"), "refresh", "", "tonal")
      ]
    ));

    const grants = appGrants(app.id);
    for (const permission of APP_PERMISSION_CATALOG) {
      const requested = app.requested.includes(permission.id);
      const matching = grants.filter(grant => grant.capability === permission.id);
      const enabled = matching.length > 0;
      const events = permissionActivity(app.id, permission.id);
      const description = permission.description[i18n.locale] || permission.description.en;
      const label = permission.label[i18n.locale] || permission.label.en;
      const scopeText = permission.scoped && matching.length
        ? matching.map(grant => grant.scope?.origin || grant.scope?.path).filter(Boolean).join(", ")
        : "";
      const subtitle = [
        permission.id,
        requested ? t("requested") : t("notRequested"),
        enabled ? t("enabled") : t("disabled")
      ].join(" · ");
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
        permission.id,
        enabled,
        busy || !requested || !permission.managed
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

  async function setPermission(appId, capability, enabled) {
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
        action: "set", appId, capability, enabled, scope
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
        toggle.dataset.permission,
        toggle.getAttribute("aria-checked") !== "true"
      ).catch(error => {
        errorMessage = t("error", { error: error?.message || error });
        render().catch(() => {});
      });
      return;
    }
    const button = event.target.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains(button) || busy) return;
    if (button.dataset.action === "select-app") {
      selectedAppId = button.dataset.appId;
      errorMessage = "";
      render().catch(showError);
    } else if (button.dataset.action === "all-apps") {
      selectedAppId = null;
      render().catch(showError);
    } else if (button.dataset.action === "refresh") {
      render().catch(showError);
    }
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
  const unsubscribe = i18n.subscribe(() => render().catch(showError));
  await render().catch(showError);
  return () => {
    disposed = true;
    unsubscribe();
    root.removeEventListener("click", handleClick);
  };
}
