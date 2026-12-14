import { ensureSystemPermissions } from "../../modules/system-permissions.js";
import { Button, Card, Column, Row, Text, TopAppBar } from "../../modules/semantic-components.js";

/** Privileged system Activity for the destructive Reset operation. */
export async function mountRootResetDialog(root, { core, session, finishActivity }) {
  if (!root || !core?.design || !core?.rootConsole ||
      typeof finishActivity !== "function" || !session) {
    throw new TypeError("Reset requires the trusted system Core, Design API, dialog lifecycle and session");
  }
  await ensureSystemPermissions(core, session, ["ui.design"]);

  const state = { busy: false, error: "" };
  const buildTree = () => Column([
    TopAppBar({ title: "Reset" }),
    Card({
      title: "Reset",
      subtitle: "Полная очистка Baklava",
      body: "Будут удалены все пользовательские файлы и данные Baklava, приложения, состояние ядра, ключи, разрешения, настройки и локальные данные сайта в браузере: IndexedDB, Local/Session Storage, Cache Storage, Service Workers, OPFS и доступные сайту cookies. Серверные файлы сайта и подписанный базовый образ сохраняются, чтобы система могла загрузиться заново. После очистки произойдёт немедленный перезапуск в состояние первого запуска."
    }, [
      Text({
        value: "Все локальные данные будут удалены без возможности восстановления. Продолжить?",
        tone: "warning",
        size: "small"
      }),
      Row([
        Button({
          label: state.busy ? "Resetting…" : "Reset",
          action: "reset",
          variant: "filled",
          colorToken: "md.sys.color.error",
          onColorToken: "md.sys.color.onError",
          disabled: state.busy
        }),
        Button({
          label: "Отказ",
          action: "cancel",
          variant: "tonal",
          disabled: state.busy
        })
      ]),
      ...(state.error ? [Text({ value: state.error, tone: "error", size: "small" })] : [])
    ])
  ]);

  let disposed = false;
  const render = async () => {
    if (disposed) return;
    await core.design.render(buildTree(), root, session);
    root.classList?.add("root-reset-system-ui");
  };
  const onClick = async event => {
    const button = event.target?.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains?.(button) || state.busy) return;
    if (button.dataset.action === "cancel") {
      await finishActivity(null);
      return;
    }
    if (button.dataset.action !== "reset") return;
    state.busy = true;
    state.error = "";
    await render();
    try {
      await core.rootConsole.reset(session, { confirmed: true });
    } catch (error) {
      state.busy = false;
      state.error = "Reset не выполнен: " + String(error?.message || error);
      await render();
    }
  };
  root.addEventListener("click", onClick);
  await render();

  return () => {
    disposed = true;
    root.removeEventListener("click", onClick);
    root.replaceChildren();
  };
}
