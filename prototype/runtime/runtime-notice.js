/* Runtime error dialog, diagnostics copy and accessible focus management. */
export function initializeRuntimeNotice() {
  const notice = document.getElementById("runtime-notice");
  const title = document.getElementById("runtime-notice-title");
  const message = document.getElementById("runtime-notice-message");
  const commandBox = document.getElementById("runtime-notice-command");
  const commandValue = document.getElementById("runtime-notice-command-value");
  const commandCopy = document.getElementById("runtime-notice-copy-command");
  const dismissButton = document.getElementById("runtime-notice-dismiss");
  const diagnosticsButton = document.getElementById("runtime-notice-copy-diagnostics");
  const status = document.getElementById("runtime-notice-status");
  const details = document.getElementById("runtime-notice-details");
  const detailsValue = document.getElementById("runtime-notice-details-value");
  const dialog = notice.querySelector(".runtime-notice-card");
  let activeError = null;
  let activeKind = "runtime";
  let activeComponent = "";
  let lastFocusedElement = null;
  let dismissAllowed = true;

  function showNotice({ kind, heading, description, error, command, canDismiss = true, component = "" }) {
    if (!notice.hidden) return;
    activeKind = kind || "runtime";
    activeError = error || null;
    activeComponent = component || "";
    dismissAllowed = canDismiss;
    lastFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    title.textContent = heading;
    message.textContent = description;
    commandBox.hidden = !command;
    commandValue.textContent = command || "";
    commandCopy.hidden = !command;
    dismissButton.hidden = !canDismiss;
    details.hidden = !error;
    details.open = false;
    detailsValue.textContent = error ? (error.stack || error.message || String(error)) : "";
    status.textContent = "";
    notice.dataset.kind = activeKind;
    notice.setAttribute("aria-hidden", "false");
    notice.hidden = false;
    queueMicrotask(() => {
      const firstAction = notice.querySelector("button:not([hidden]), summary");
      (firstAction || dialog)?.focus?.();
    });
  }

  function dismissNotice() {
    if (notice.hidden || !dismissAllowed) return;
    notice.hidden = true;
    window.dispatchEvent(new CustomEvent("baklava:runtime-notice-dismissed"));
    notice.setAttribute("aria-hidden", "true");
    const restore = lastFocusedElement;
    lastFocusedElement = null;
    if (restore?.isConnected && typeof restore.focus === "function") {
      queueMicrotask(() => restore.focus());
    }
  }

  function normalizeError(value, fallback = "Неизвестная ошибка") {
    if (value instanceof Error) return value;
    const error = new Error(value == null ? fallback : String(value));
    if (value && typeof value === "object" && typeof value.stack === "string") {
      error.stack = value.stack;
    }
    return error;
  }

  function showRuntimeError(value, component = "") {
    const error = normalizeError(value);
    if (window.BaklavaBoot?.isActive?.()) {
      window.BaklavaBoot.warn?.([{
        id: component || "runtime-initialization",
        message: String(error.message || error),
        stack: error.stack || ""
      }]);
      return;
    }
    const rawMessage = error.message || String(error);
    const componentLabel = component ? String(component) : "";

    if (/Untrusted session identity/i.test(rawMessage)) {
      showNotice({
        kind: "session",
        component: componentLabel,
        heading: componentLabel ? "Компонент не запущен" : "Сбой проверки сессии",
        description: componentLabel
          ? componentLabel + " не прошёл проверку сессии и был пропущен. Остальные части системы продолжают работу."
          : "Один из системных запросов отклонён проверкой сессии. Закройте это окно, чтобы продолжить работу; остальные службы не затрагиваются.",
        error
      });
      return;
    }

    showNotice({
      kind: "runtime",
      component: componentLabel,
      heading: componentLabel ? "Компонент не запущен" : "Системная ошибка",
      description: componentLabel
        ? componentLabel + " не удалось запустить. Остальная система продолжает работу."
        : "Одна из операций завершилась ошибкой. Закройте это окно, чтобы вернуться к рабочему столу.",
      error
    });
  }

  function fallbackCopy(value) {
    const field = document.createElement("textarea");
    field.value = value;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    field.style.pointerEvents = "none";
    document.body.append(field);
    field.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    field.remove();
    return copied;
  }

  async function copyText(value) {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        // Fall back for browsers that reject clipboard access.
      }
    }
    return fallbackCopy(value);
  }

  function diagnosticsText() {
    const page = location.origin === "null" ? "local file" : location.origin + location.pathname;
    const errorText = activeError
      ? (activeError.stack || activeError.message || String(activeError))
      : "Local file launch is required.";
    return [
      "Baklava diagnostic",
      "Time: " + new Date().toISOString(),
      "Page: " + page,
      "State: " + activeKind,
      "Component: " + (activeComponent || "n/a"),
      "Message: " + message.textContent,
      "Details:",
      errorText
    ].join("\n");
  }

  window.addEventListener("baklava:boot-degraded", event => {
    const items = Array.isArray(event.detail?.warnings) ? event.detail.warnings : [];
    if (!items.length) return;
    const summary = items.map(item => item.id + ": " + item.message).join("\n");
    const stacks = items.map(item => item.id + "\n" + (item.stack || item.message || "")).join("\n\n");
    showNotice({
      kind: "boot-degraded",
      component: "Startup",
      heading: "Система запущена не полностью",
      description: "Не удалось инициализировать некоторые компоненты. Baklava продолжила загрузку; неисправные возможности отключены. Подробности доступны ниже.",
      error: { message: summary, stack: stacks }
    });
  });

  dismissButton?.addEventListener("click", dismissNotice);

  document.addEventListener("keydown", event => {
    if (notice.hidden) return;
    if (event.key === "Escape" && dismissAllowed) {
      event.preventDefault();
      dismissNotice();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...notice.querySelectorAll("button:not([hidden]):not(:disabled), summary")]
      .filter(element => element.getClientRects().length > 0);
    if (!focusable.length) {
      event.preventDefault();
      dialog?.focus?.();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  diagnosticsButton?.addEventListener("click", async () => {
    const copied = await copyText(diagnosticsText());
    status.textContent = copied
      ? "Диагностика скопирована."
      : "Не удалось скопировать. Откройте технические подробности и скопируйте текст вручную.";
  });

  commandCopy?.addEventListener("click", async () => {
    const copied = await copyText(commandValue.textContent);
    status.textContent = copied
      ? "Команда скопирована."
      : "Не удалось скопировать команду. Выделите её вручную.";
  });
  function registerRuntimeDiagnostics() {
    // Register before importing the system graph so module-evaluation and
    // top-level-await failures retain their original error details.
    window.addEventListener("baklava:runtime-error", event => {
      const detail = event.detail || {};
      showRuntimeError(detail.error || detail.message, detail.component || "");
    });
    window.addEventListener("error", event => {
      if (event.message) showRuntimeError(event.error || event.message);
    });
    window.addEventListener("unhandledrejection", event => {
      showRuntimeError(event.reason);
    });
  }

  return Object.freeze({ registerRuntimeDiagnostics, normalizeError });
}
