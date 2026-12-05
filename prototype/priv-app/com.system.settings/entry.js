import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";
import { ensureSystemPermissions } from "../../modules/system-permissions.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = (label, variant = "tonal") => node("Button", { label, variant });
const Select = props => node("Select", props);

export async function mountSettings(root, { core, session }) {
  await ensureSystemPermissions(core, session, [
    "system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"
  ]);
  const catalogs = { ru, en };
  const i18n = await resolveLocalizer(core, session, catalogs);
  const t = (key, values = {}) => i18n.t(key, values);
  let dark = document.documentElement.dataset.theme !== "light";
  let disposed = false;

  async function render() {
    if (disposed) return;
    const [windows, defaultApps] = await Promise.all([
      core.kernel.router.process(session, "system.window-manager", { action: "list" }),
      core.kernel.router.process(session, "system.default-apps", { action: "snapshot" })
    ]);
    if (disposed) return;
    const defaultSections = defaultApps.roles.map(role => {
      const desktopRole = role.role === "desktop";
      const selected = role.selectedAppId || "";
      const options = [
        { value: "", label: t("selectDefaultApplication") },
        ...role.choices.map(item => ({ value: item.id, label: item.name }))
      ];
      return Card(
        desktopRole ? t("desktop") : role.role,
        role.choices.find(item => item.id === selected)?.name || "",
        "",
        [Select({
          label: desktopRole ? t("desktopApplication") : t("defaultApplication"),
          fieldKey: "default-apps:" + role.role,
          value: selected,
          options,
          disabled: role.choices.length === 0 || (Boolean(role.selectedAppId) && role.choices.length < 2)
        })]
      );
    });
    const tree = Column([
      node("TopAppBar", { title: t("title") }),
      Card(t("design"), "", "", [
        Button(t("theme"))
      ]),
      Card(t("language"), i18n.locale.toUpperCase(), "", [
        Button(t("russian")),
        Button(t("english"))
      ]),
      Card(t("defaultApps"), t("defaultAppsDescription"), ""),
      ...defaultSections,
      Card(t("windows"), t("openWindows", { count: windows.length }), "")
    ]);
    await core.design.render(tree, root, session);
    const buttons = [...root.querySelectorAll('button[data-component="Button"]')];
    buttons[0]?.addEventListener("click", async () => {
      dark = !dark;
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      try {
        await core.design.setMD3Enabled(true, session);
        await render();
      } catch (error) {
        showError(error);
      }
    });
    buttons[1]?.addEventListener("click", () => changeLocale("ru"));
    buttons[2]?.addEventListener("click", () => changeLocale("en"));
  }

  async function changeLocale(locale) {
    try {
      await core.i18n.setLocale(session, locale);
    } catch (error) {
      showError(error);
    }
  }

  function showError(error) {
    const message = document.createElement("p");
    message.className = "system-error";
    message.textContent = t("saveError", { error: error?.message || error });
    root.append(message);
  }

  const onDesignChange = async event => {
    const fieldKey = event.detail?.fieldKey || "";
    if (!fieldKey.startsWith("default-apps:")) return;
    const role = fieldKey.slice("default-apps:".length);
    try {
      await core.kernel.router.process(session, "system.default-apps", {
        action: "set", role, appId: event.detail.value
      });
      await render();
    } catch (error) {
      showError(error);
    }
  };
  root.addEventListener("baklava:design-change", onDesignChange);
  const unsubscribe = i18n.subscribe(() => render().catch(showError));
  await render().catch(showError);
  return () => {
    disposed = true;
    unsubscribe();
    root.removeEventListener("baklava:design-change", onDesignChange);
  };
}