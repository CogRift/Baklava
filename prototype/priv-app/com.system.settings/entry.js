import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = (label, variant = "tonal") => node("Button", { label, variant });

export async function mountSettings(root, { core, session }) {
  for (const capability of ["system.window-manager", "system.ui-design", "ui.design", "system.localization"]) {
    const permission = await core.policy.ensure(session, capability);
    if (permission.status !== "granted") throw Object.assign(new Error("Permission denied: " + capability), { code: "EACCES" });
  }
  const catalogs = { ru, en };
  const i18n = await resolveLocalizer(core, session, catalogs);
  const t = key => i18n.t(key);
  let dark = document.documentElement.dataset.theme !== "light";
  let disposed = false;

  async function render() {
    if (disposed) return;
    const windows = await core.kernel.router.process(session, "system.window-manager", { action: "list" });
    if (disposed) return;
    const tree = Column([
      node("TopAppBar", { title: t("title") }),
      Card(t("design"), t("subtitle"), "MD3 Expressive", [
        Button(t("theme"))
      ]),
      Card(t("language"), i18n.locale.toUpperCase(), "", [
        Button(t("russian")),
        Button(t("english"))
      ]),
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
      await render();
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

  const unsubscribe = i18n.subscribe(() => render().catch(showError));
  await render().catch(showError);
  return () => { disposed = true; unsubscribe(); };
}
