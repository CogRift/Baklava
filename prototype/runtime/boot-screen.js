/* First-boot progress, diagnostics and degraded-start lifecycle. */
export function initializeBootScreen() {
  const boot = document.getElementById("first-boot-screen");
  const step = document.getElementById("first-boot-step");
  const detail = document.getElementById("first-boot-detail");
  const label = document.getElementById("first-boot-progress-label");
  const value = document.getElementById("first-boot-progress-value");
  const track = document.getElementById("first-boot-progress-track");
  const fill = document.getElementById("first-boot-progress-fill");
  const errorBox = document.getElementById("first-boot-error");
  const errorDetails = document.getElementById("first-boot-error-details");
  const errorStatus = document.getElementById("first-boot-error-status");
  const logFeed = document.getElementById("first-boot-console-feed");
  const logCount = document.getElementById("first-boot-console-count");
  const stageOrder = ["kernel", "packages", "services", "desktop"];
  const phaseLabels = {
    kernel: "Запуск ядра",
    packages: "Подготовка системных пакетов",
    services: "Системные службы",
    desktop: "Рабочий стол"
  };
  let active = true;
  let lastPercent = 1;
  let lastError = null;
  const warnings = [];
  const maxLogLines = 240;
  let lastProgressLog = "";
  let logSequence = 0;
  const packageRows = new Map();
  const packageStageLabels = Object.freeze({
    checking: "checking",
    downloading: "downloading",
    verifying: "verifying",
    installing: "installing",
    complete: "installed",
    failed: "failed"
  });

  function log(message, level = "info") {
    if (!logFeed) return;
    const follow = logFeed.scrollHeight - logFeed.scrollTop - logFeed.clientHeight < 48;
    const row = document.createElement("div");
    row.className = "first-boot-log-line first-boot-log-" + ( ["info", "success", "warn", "error"].includes(level) ? level : "info");
    const time = document.createElement("time");
    time.textContent = new Date().toLocaleTimeString("ru-RU", { hour12: false });
    const marker = document.createElement("span");
    marker.className = "first-boot-log-marker";
    marker.textContent = level === "error" ? "ERR" : level === "warn" ? "WRN" : level === "success" ? "OK" : "INF";
    const content = document.createElement("span");
    content.className = "first-boot-log-message";
    content.textContent = String(message ?? "").slice(0, 1800);
    row.append(time, marker, content);
    logFeed.append(row);
    while (logFeed.childElementCount > maxLogLines) logFeed.firstElementChild?.remove();
    logSequence += 1;
    if (logCount) logCount.textContent = logSequence + " EVENTS";
    if (follow) logFeed.scrollTop = logFeed.scrollHeight;
  }

  function logPackage(progress) {
    const id = typeof progress.packageId === "string" ? progress.packageId : "";
    const stage = packageStageLabels[progress.packageStage];
    if (!id || !stage || !logFeed) return false;

    let entry = packageRows.get(id);
    if (!entry) {
      const row = document.createElement("div");
      row.dataset.packageId = id;
      row.className = "first-boot-log-line first-boot-log-info";
      const time = document.createElement("time");
      time.textContent = new Date().toLocaleTimeString("ru-RU", { hour12: false });
      const marker = document.createElement("span");
      marker.className = "first-boot-log-marker";
      const content = document.createElement("span");
      content.className = "first-boot-log-message";
      row.append(time, marker, content);
      logFeed.append(row);
      entry = { row, marker, content };
      packageRows.set(id, entry);
      while (logFeed.childElementCount > maxLogLines) {
        const removed = logFeed.firstElementChild;
        const removedId = removed?.dataset?.packageId;
        if (removedId) packageRows.delete(removedId);
        removed?.remove();
      }
      logSequence += 1;
      if (logCount) logCount.textContent = logSequence + " EVENTS";
    }

    const level = stage === "failed" ? "error" : stage === "complete" ? "success" : "info";
    entry.row.className = "first-boot-log-line first-boot-log-" + level;
    entry.marker.textContent = stage === "failed" ? "ERR" : stage === "complete" ? "OK" : "PKG";
    const version = typeof progress.packageVersion === "string" ? "@" + progress.packageVersion : "";
    const extra = stage === "failed" && typeof progress.packageError === "string"
      ? ": " + progress.packageError.slice(0, 900)
      : "";
    entry.content.textContent = "pacman -S " + id + version + " [" + stage + "]" + extra;
    logFeed.scrollTop = logFeed.scrollHeight;
    return true;
  }

  function describeConsoleValue(value) {
    if (value instanceof Error) return value.stack || value.message;
    if (typeof value === "string") return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }

  function update(progress = {}) {
    if (!active || boot.dataset.state === "error") return;
    const phase = stageOrder.includes(progress.phase) ? progress.phase : "kernel";
    const ceiling = progress.complete === true ? 100 : 99;
    const percent = Math.max(lastPercent, Math.min(ceiling, Math.max(0, Number(progress.percent) || 0)));
    lastPercent = percent;
    boot.dataset.phase = phase;
    boot.dataset.state = "loading";
    if (step) step.textContent = phaseLabels[phase];
    if (detail) detail.textContent = progress.detail || progress.progressLabel || progress.packageName || "";
    const packageProgress = phase === "packages" && logPackage(progress);
    const operation = [progress.title, progress.progressLabel, progress.packageName, progress.detail]
      .filter(value => typeof value === "string" && value.trim())
      .join(" · ");
    const signature = phase + "|" + operation;
    if (!packageProgress && operation && signature !== lastProgressLog) {
      lastProgressLog = signature;
      log(operation.startsWith("[BOOT]") ? operation : phaseLabels[phase] + " — " + operation, "info");
    }
    if (label) label.textContent = progress.title || progress.progressLabel || phaseLabels[phase];
    if (value) value.textContent = Math.round(percent) + "%";
    if (fill) fill.style.width = percent + "%";
    track?.setAttribute("aria-valuenow", String(Math.round(percent)));
    for (const [index, name] of stageOrder.entries()) {
      const item = boot.querySelector('[data-boot-stage="' + name + '"]');
      if (!item) continue;
      item.dataset.state = index < stageOrder.indexOf(phase)
        ? "complete" : index === stageOrder.indexOf(phase) ? "active" : "pending";
    }
  }

  function emitDegradedNotice() {
    if (!warnings.length) return;
    window.dispatchEvent(new CustomEvent("baklava:boot-degraded", {
      detail: { warnings: warnings.map(item => ({ ...item })) }
    }));
  }

  function complete() {
    if (!active || boot.dataset.state === "error") return;
    const warningDetail = warnings.length
      ? "Рабочий стол запущен с ограничениями. Не инициализировано: " + warnings.map(item => item.id).join(", ")
      : "Рабочий стол Baklava запущен";
    update({ phase: "desktop", percent: 100, complete: true, title: warnings.length ? "Система запущена с ошибками" : "Система готова", detail: warningDetail });
    boot.dataset.state = warnings.length ? "degraded" : "complete";
    active = false;
    for (const item of boot.querySelectorAll("[data-boot-stage]")) item.dataset.state = "complete";
    log(warnings.length ? "Рабочий стол запущен с предупреждениями" : "Загрузка завершена успешно", warnings.length ? "warn" : "success");
    boot.classList.add("is-exiting");
    boot.hidden = true;
    boot.setAttribute("aria-hidden", "true");
    emitDegradedNotice();
    window.dispatchEvent(new CustomEvent("baklava:boot-complete", {
      detail: { degraded: warnings.length > 0, warningCount: warnings.length }
    }));
  }

  function fail(error) {
    if (!active) return false;
    const normalized = error instanceof Error ? error : new Error(String(error ?? "Неизвестная ошибка"));
    lastError = normalized;
    log("Загрузка остановлена: " + (normalized.stack || normalized.message || String(normalized)), "error");
    boot.dataset.state = "error";
    if (step) step.textContent = "Не удалось запустить систему";
    if (detail) detail.textContent = normalized.message || "Системная ошибка";
    if (label) label.textContent = "Запуск остановлен";
    if (value) value.textContent = Math.round(lastPercent) + "%";
    if (fill) fill.style.width = lastPercent + "%";
    if (errorDetails) errorDetails.textContent = normalized.stack || normalized.message || String(normalized);
    if (errorBox) errorBox.hidden = false;
    const spinner = boot.querySelector(".first-boot-spinner");
    if (spinner) spinner.hidden = true;
    return true;
  }

  function warn(items) {
    for (const item of Array.isArray(items) ? items : [items]) {
      if (!item) continue;
      const id = String(item.id || "unknown");
      if (!warnings.some(existing => existing.id === id)) {
        const message = String(item.message || "Не удалось инициализировать компонент");
        warnings.push({ id, message, stack: typeof item.stack === "string" ? item.stack.slice(0, 12000) : "" });
        log("Компонент " + id + ": " + message, "warn");
      }
    }
    if (warnings.length && active) {
      if (detail) detail.textContent = "Продолжается восстановительный запуск. Ошибки: " + warnings.map(item => item.id).join(", ");
    }
    if (warnings.length) {
      let notice = document.getElementById("boot-degraded-notice");
      if (!notice) {
        notice = document.createElement("div");
        notice.id = "boot-degraded-notice";
        notice.className = "boot-degraded-notice";
        notice.setAttribute("role", "status");
        const text = document.createElement("span");
        text.dataset.bootWarningText = "true";
        const detailsButton = document.createElement("button");
        detailsButton.type = "button";
        detailsButton.textContent = "Подробнее";
        detailsButton.addEventListener("click", emitDegradedNotice);
        notice.append(text, detailsButton);
        document.querySelector(".system-status-bar")?.append(notice);
      }
      const warningText = notice.querySelector("[data-boot-warning-text]");
      if (warningText) warningText.textContent = "Ошибки инициализации: " + warnings.map(item => item.id).join(", ");
      notice.title = warnings.map(item => item.id + ": " + item.message).join("\n");
      if (!active) emitDegradedNotice();
    }
    return warnings.length;
  }

  function degrade(error, id = "startup", message = "Компонент не удалось инициализировать. Система продолжает работу.") {
    const normalized = error instanceof Error ? error : new Error(String(error ?? message));
    warn([{ id, message: message + " " + String(normalized.message || normalized), stack: normalized.stack || "" }]);
    complete();
    return true;
  }

  window.BaklavaBoot = Object.freeze({ update, complete, fail, warn, degrade, log, isActive: () => active });
  log("Запуск Baklava: журнал активирован", "success");
  for (const method of ["warn", "error"]) {
    const original = console[method]?.bind(console);
    if (!original) continue;
    console[method] = (...args) => {
      original(...args);
      if (active) log(args.map(describeConsoleValue).filter(Boolean).join(" "), method === "error" ? "error" : "warn");
    };
  }
  document.getElementById("first-boot-retry")?.addEventListener("click", () => location.reload());
  document.getElementById("first-boot-copy")?.addEventListener("click", async () => {
    const diagnostic = [
      "Baklava first boot failure",
      "Time: " + new Date().toISOString(),
      "Page: " + location.href,
      lastError?.stack || lastError?.message || "Unknown error"
    ].join("\n");
    try {
      await navigator.clipboard.writeText(diagnostic);
      if (errorStatus) errorStatus.textContent = "Диагностика скопирована.";
    } catch {
      if (errorStatus) errorStatus.textContent = "Буфер обмена недоступен. Скопируйте текст из технических подробностей.";
    }
  });
  update({ phase: "kernel", percent: 1, title: "[BOOT] kernel", detail: "" });
  return window.BaklavaBoot;
}
