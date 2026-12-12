/* Classic-script bridge: preserve the useful file:// launch instruction before ESM. */
(() => {
  const notice = document.getElementById("runtime-notice");
  const title = document.getElementById("runtime-notice-title");
  const message = document.getElementById("runtime-notice-message");
  const commandBox = document.getElementById("runtime-notice-command");
  const commandValue = document.getElementById("runtime-notice-command-value");
  const commandCopy = document.getElementById("runtime-notice-copy-command");
  const status = document.getElementById("runtime-notice-status");
  const details = document.getElementById("runtime-notice-details");
  const detailsValue = document.getElementById("runtime-notice-details-value");
  const dialog = notice?.querySelector(".runtime-notice-card");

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

  function showNotice({ heading, description, command = "", error = null }) {
    if (!notice) return;
    title.textContent = heading;
    message.textContent = description;
    commandBox.hidden = !command;
    commandValue.textContent = command;
    commandCopy.hidden = !command;
    details.hidden = !error;
    details.open = false;
    detailsValue.textContent = error ? (error.stack || error.message || String(error)) : "";
    status.textContent = "";
    notice.dataset.kind = command ? "launch-mode" : "runtime";
    notice.setAttribute("aria-hidden", "false");
    notice.hidden = false;
    queueMicrotask(() => (commandCopy.hidden ? dialog : commandCopy)?.focus?.());
  }

  commandCopy?.addEventListener("click", async () => {
    let copied = false;
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(commandValue.textContent);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) copied = fallbackCopy(commandValue.textContent);
    status.textContent = copied
      ? "Команда скопирована."
      : "Не удалось скопировать команду. Выделите её вручную.";
  });

  document.addEventListener("keydown", event => {
    if (notice?.hidden || event.key !== "Tab") return;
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

  if (location.protocol === "file:") {
    showNotice({
      heading: "Откройте Baklava через сервер",
      description: "Страница открыта как файл. Браузер блокирует загрузку системных модулей в этом режиме. Откройте терминал в папке prototype и выполните команду ниже.",
      command: "./run.sh"
    });
    return;
  }

  const moduleScript = document.createElement("script");
  moduleScript.type = "module";
  moduleScript.src = new URL("../runtime/host-entry.js?v=0.1.0", document.baseURI).href;
  moduleScript.addEventListener("error", event => {
    showNotice({
      heading: "Не удалось загрузить системный запуск",
      description: "Модули оболочки не загрузились. Рабочая среда оставлена в безопасном состоянии.",
      error: event.error || new Error("Unable to load runtime/host-entry.js")
    });
  }, { once: true });
  document.head.append(moduleScript);
})();
