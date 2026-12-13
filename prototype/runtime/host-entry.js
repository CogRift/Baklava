/* Stable host startup order: boot API → notice/diagnostics → desktop graph. */
import { initializeBootScreen } from "./boot-screen.js?v=0.1.2";
import { initializeRuntimeNotice } from "./runtime-notice.js";

initializeBootScreen();
const runtimeNotice = initializeRuntimeNotice();

runtimeNotice.registerRuntimeDiagnostics();
import("./desktop.js?v=0.9.99").catch(error => {
  window.BaklavaBoot?.degrade?.(
    runtimeNotice.normalizeError(error, "Ошибка импорта ./desktop.js"),
    "desktop-shell",
    "Не удалось инициализировать системную оболочку. Система оставлена в безопасном пустом режиме."
  );
});
