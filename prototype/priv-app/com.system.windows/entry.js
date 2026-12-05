import ru from "./locales/ru.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { resolveLocalizer } from "../../modules/localization.js";
import { ensureSystemPermissions } from "../../modules/system-permissions.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", {}, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Button = label => node("Button", { label, variant: "tonal" });

export async function mountWindows(root, { core, session }) {
  await ensureSystemPermissions(core, session, [
    "system.window-manager", "ui.design", "system.localization"
  ]);
  const i18n = await resolveLocalizer(core, session, { ru, en });
  const t = (key, values = {}) => i18n.t(key, values);
  let disposed = false;

  async function render() {
    const windows = await core.kernel.router.process(session, "system.window-manager", { action: "list" });
    if (disposed) return;
    const cards = windows.map(win => Card(
      win.appId,
      win.failed ? t("failed") : win.active ? t("active") : t("inactive"),
      "",
      [Button(t("focus")), Button(t("close"))]
    ));
    const tree = Column([
      node("TopAppBar", { title: t("title") }),
      ...(cards.length ? cards : [Card(t("title"), "", t("empty"))])
    ]);
    await core.design.render(tree, root, session);
    const cardElements = [...root.querySelectorAll(".md3-card")];
    for (let index = 0; index < windows.length; index++) {
      const buttons = cardElements[index]?.querySelectorAll('button[data-component="Button"]') || [];
      buttons[0]?.addEventListener("click", async () => {
        await core.kernel.router.process(session, "system.window-manager", {
          action: "focus", windowId: windows[index].id
        });
        await render();
      });
      buttons[1]?.addEventListener("click", async () => {
        await core.kernel.router.process(session, "system.window-manager", {
          action: "close", windowId: windows[index].id
        });
        await render();
      });
    }
  }

  function showError(error) {
    const message = document.createElement("p");
    message.className = "system-error";
    message.textContent = String(error?.message || error);
    root.append(message);
  }

  const unsubscribe = i18n.subscribe(() => render().catch(showError));
  await render().catch(showError);
  return () => { disposed = true; unsubscribe(); };
}
