/* One terminal surface owns the entire boot lifecycle, from pre-runtime through desktop readiness. */
export function initializeBootScreen() {
  const boot = document.getElementById("first-boot-screen");
  const statusLine = document.getElementById("entry-loading");
  const errorBox = document.getElementById("first-boot-error");
  const errorDetails = document.getElementById("first-boot-error-details");
  const errorStatus = document.getElementById("first-boot-error-status");
  const logFeed = document.getElementById("first-boot-console-feed");
  const logCount = document.getElementById("first-boot-console-count");
  const root = document.getElementById("baklava-root");
  const phaseOrder = ["kernel", "packages", "services", "desktop", "applications"];
  const phaseLabels = {
    kernel: "kernel initialization",
    packages: "signed system BAP provisioning",
    services: "system service deployment",
    desktop: "desktop preparation",
    applications: "application registration"
  };

  let active = true;
  let lastPhase = "";
  let lastProgressLog = "";
  let lastError = null;
  let logSequence = 0;
  const warnings = [];
  const journal = [];
  const maxLogLines = 240;
  const packageRows = new Map();
  const packageStageLabels = Object.freeze({
    checking: "checking installed version",
    downloading: "downloading archive",
    verifying: "verifying manifest and signature",
    installing: "installing",
    complete: "complete",
    failed: "failed"
  });
  const packageOutcomeLabels = Object.freeze({
    installed: "installed",
    unchanged: "already current",
    suppressed: "skipped (suppressed)"
  });

  function log(message, level = "info") {
    if (!logFeed) return;
    const safeLevel = ["info", "success", "warn", "error"].includes(level) ? level : "info";
    const text = String(message ?? "").slice(0, 1800);
    const follow = logFeed.scrollHeight - logFeed.scrollTop - logFeed.clientHeight < 48;
    const row = document.createElement("div");
    row.className = "first-boot-log-line first-boot-log-" + safeLevel;
    const time = document.createElement("time");
    time.textContent = new Date().toLocaleTimeString("ru-RU", { hour12: false });
    const marker = document.createElement("span");
    marker.className = "first-boot-log-marker";
    marker.textContent = safeLevel === "error" ? "ERR" : safeLevel === "warn" ? "WRN" : safeLevel === "success" ? "OK" : "INF";
    const content = document.createElement("span");
    content.className = "first-boot-log-message";
    content.textContent = text;
    row.append(time, marker, content);
    logFeed.append(row);
    journal.push({ time: time.textContent, level: safeLevel, message: text });
    while (logFeed.childElementCount > maxLogLines) {
      const removed = logFeed.firstElementChild;
      const removedId = removed?.dataset?.packageId;
      if (removedId) packageRows.delete(removedId);
      removed?.remove();
    }
    if (journal.length > maxLogLines) journal.shift();
    logSequence += 1;
    if (logCount) logCount.textContent = logSequence + " EVENTS";
    if (follow) logFeed.scrollTop = logFeed.scrollHeight;
  }

  function logPackage(progress) {
    const id = typeof progress.packageId === "string" ? progress.packageId : "";
    const stage = packageStageLabels[progress.packageStage];
    if (!id || !stage || !logFeed) return false;

    let entry = packageRows.get(id);
    const follow = logFeed.scrollHeight - logFeed.scrollTop - logFeed.clientHeight < 48;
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
      const journalEntry = { time: time.textContent, level: "info", message: id };
      entry = { row, marker, content, journalEntry };
      packageRows.set(id, entry);
      journal.push(journalEntry);
      while (logFeed.childElementCount > maxLogLines) {
        const removed = logFeed.firstElementChild;
        const removedId = removed?.dataset?.packageId;
        if (removedId) packageRows.delete(removedId);
        removed?.remove();
      }
      if (journal.length > maxLogLines) journal.shift();
      logSequence += 1;
      if (logCount) logCount.textContent = logSequence + " EVENTS";
    }

    const failed = progress.packageStage === "failed";
    const complete = progress.packageStage === "complete";
    const level = failed ? "error" : complete ? "success" : "info";
    entry.row.className = "first-boot-log-line first-boot-log-" + level;
    entry.marker.textContent = failed ? "ERR" : complete ? "OK" : "PKG";
    const version = typeof progress.packageVersion === "string" ? "@" + progress.packageVersion : "";
    const packageName = id + version;
    const state = complete
      ? (packageOutcomeLabels[progress.packageOutcome] || "complete")
      : stage;
    const extra = failed && typeof progress.packageError === "string"
      ? ": " + progress.packageError.slice(0, 900)
      : "";
    const message = packageName + " — " + state + extra;
    entry.content.textContent = message;
    entry.journalEntry.level = level;
    entry.journalEntry.message = message;
    if (follow) logFeed.scrollTop = logFeed.scrollHeight;
    return true;
  }

  function describeConsoleValue(value) {
    if (value instanceof Error) return value.stack || value.message;
    if (typeof value === "string") return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }

  function update(progress = {}) {
    if (!active || boot?.dataset.state === "error") return;
    const phase = phaseOrder.includes(progress.phase) ? progress.phase : (lastPhase || "kernel");
    if (phase !== lastPhase) {
      lastPhase = phase;
      log("[BOOT] " + phaseLabels[phase], "info");
    }

    const operation = [progress.title, progress.progressLabel, progress.packageName, progress.detail]
      .filter(value => typeof value === "string" && value.trim())
      .join(" · ");
    const signature = phase + "|" + operation;
    const packageProgress = phase === "packages" && logPackage(progress);
    if (!packageProgress && operation && signature !== lastProgressLog) {
      lastProgressLog = signature;
      log("[" + phase.toUpperCase() + "] " + operation, "info");
    }
    const current = progress.detail || progress.progressLabel || progress.title || phaseLabels[phase];
    if (statusLine && current) statusLine.textContent = current;
    if (boot) {
      boot.dataset.phase = phase;
      boot.dataset.state = "loading";
    }
  }

  function emitDegradedNotice() {
    if (!warnings.length) return;
    window.dispatchEvent(new CustomEvent("baklava:boot-degraded", {
      detail: { warnings: warnings.map(item => ({ ...item })) }
    }));
  }

  function complete() {
    if (!active || boot?.dataset.state === "error") return;
    const warningDetail = warnings.length
      ? "desktop ready with warnings: " + warnings.map(item => item.id).join(", ")
      : "desktop and application registry ready";
    update({ phase: "applications", title: "boot complete", detail: warningDetail });
    boot.dataset.state = warnings.length ? "degraded" : "complete";
    active = false;
    log(warnings.length ? "[BOOT] ready with warnings" : "[BOOT] startup complete", warnings.length ? "warn" : "success");
    root?.setAttribute("aria-busy", "false");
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
    const normalized = error instanceof Error ? error : new Error(String(error ?? "Unknown boot error"));
    lastError = normalized;
    log("[BOOT] FATAL " + (normalized.stack || normalized.message || String(error)), "error");
    if (boot) boot.dataset.state = "error";
    if (statusLine) statusLine.textContent = "boot failed";
    if (errorDetails) errorDetails.textContent = normalized.stack || normalized.message || String(normalized);
    if (errorBox) errorBox.hidden = false;
    active = false;
    root?.setAttribute("aria-busy", "false");
    return true;
  }

  function warn(items) {
    for (const item of Array.isArray(items) ? items : [items]) {
      if (!item) continue;
      const id = String(item.id || "unknown");
      if (!warnings.some(existing => existing.id === id)) {
        const message = String(item.message || "Component initialization failed");
        warnings.push({ id, message, stack: typeof item.stack === "string" ? item.stack.slice(0, 12000) : "" });
        log("[WARN] " + id + " — " + message, "warn");
        if (item.stack) log(String(item.stack).slice(0, 1800), "warn");
      }
    }
    if (warnings.length && !active) emitDegradedNotice();
    return warnings.length;
  }

  function degrade(error, id = "startup", message = "Component initialization failed; boot continues.") {
    const normalized = error instanceof Error ? error : new Error(String(error ?? message));
    warn([{ id, message: message + " " + String(normalized.message || normalized), stack: normalized.stack || "" }]);
    complete();
    return true;
  }

  window.BaklavaBoot = Object.freeze({ update, complete, fail, warn, degrade, log, isActive: () => active });
  const prelude = Array.isArray(window.BaklavaBootPrelude) ? window.BaklavaBootPrelude : [];
  window.BaklavaBootPrelude = [];
  for (const item of prelude) {
    if (item && typeof item === "object") log(item.message, item.level);
    else if (item) log(item);
  }
  log("[BOOT] terminal attached to runtime", "success");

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
      "Baklava boot diagnostics",
      "Time: " + new Date().toISOString(),
      "Page: " + location.href,
      lastError?.stack || lastError?.message || "No fatal error",
      "",
      ...journal.map(item => "[" + item.time + "] " + item.level.toUpperCase() + " " + item.message)
    ].join("\n");
    try {
      await navigator.clipboard.writeText(diagnostic);
      if (errorStatus) errorStatus.textContent = "Diagnostics copied.";
    } catch {
      if (errorStatus) errorStatus.textContent = "Clipboard unavailable. Copy the text from the technical details.";
    }
  });

  update({ phase: "kernel", title: "kernel runtime", detail: "system initialization" });
  return window.BaklavaBoot;
}
