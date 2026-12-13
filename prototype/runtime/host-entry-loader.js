/* Minimal classic-script bootstrap; the terminal UI exists before any runtime module is fetched. */
(() => {
  const scriptURL = document.currentScript?.src || new URL("./host-entry-loader.js", location.href).href;
  const root = document.getElementById("baklava-root");
  window.BaklavaBootPrelude = Array.isArray(window.BaklavaBootPrelude) ? window.BaklavaBootPrelude : [];

  function recordStatus(status) {
    const message = String(status ?? "").trim();
    if (!message) return;
    if (window.BaklavaBootPrelude.length < 64) {
      window.BaklavaBootPrelude.push({ message, level: "info" });
    }
    const node = root?.querySelector("#entry-loading");
    if (node) node.textContent = message;
  }

  function appendFallbackLog(message, level = "info") {
    const feed = root?.querySelector("#first-boot-console-feed");
    if (!feed) return;
    const row = document.createElement("div");
    row.className = "first-boot-log-line first-boot-log-" + level;
    const time = document.createElement("time");
    time.textContent = new Date().toLocaleTimeString("ru-RU", { hour12: false });
    const marker = document.createElement("span");
    marker.className = "first-boot-log-marker";
    marker.textContent = level === "error" ? "ERR" : "INF";
    const content = document.createElement("span");
    content.className = "first-boot-log-message";
    content.textContent = String(message);
    row.append(time, marker, content);
    feed.append(row);
    feed.scrollTop = feed.scrollHeight;
    const count = root.querySelector("#first-boot-console-count");
    if (count) count.textContent = feed.childElementCount + " EVENTS";
  }

  function showFailure(title, description, error = null) {
    if (!root) return;
    const normalized = error instanceof Error ? error : new Error(description || title);
    if (window.BaklavaBoot?.fail && error) {
      window.BaklavaBoot.fail(normalized);
      return;
    }

    recordStatus("boot failed");
    appendFallbackLog("[BOOT] " + title, "error");
    appendFallbackLog(description, "error");
    const panel = root.querySelector("#first-boot-error") || document.createElement("section");
    panel.id = "first-boot-error";
    panel.className = "boot-terminal-error";
    panel.setAttribute("role", "alert");
    panel.hidden = false;
    if (!panel.querySelector("p")) {
      const message = document.createElement("p");
      panel.append(message);
    }
    panel.querySelector("p").textContent = title + " · " + description;
    let details = panel.querySelector("pre");
    if (!details) {
      const disclosure = document.createElement("details");
      disclosure.open = true;
      const summary = document.createElement("summary");
      summary.textContent = "Technical diagnostics";
      details = document.createElement("pre");
      disclosure.append(summary, details);
      panel.append(disclosure);
    }
    details.textContent = normalized.stack || normalized.message || String(normalized);

    let actions = panel.querySelector(".boot-terminal-error-actions");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "boot-terminal-error-actions";
      panel.append(actions);
    }
    if (!actions.querySelector("#first-boot-retry")) {
      const retry = document.createElement("button");
      retry.id = "first-boot-retry";
      retry.type = "button";
      retry.textContent = "Retry boot";
      retry.addEventListener("click", () => location.reload());
      actions.append(retry);
    }
    if (!actions.querySelector("#first-boot-copy")) {
      const copy = document.createElement("button");
      copy.id = "first-boot-copy";
      copy.type = "button";
      copy.textContent = "Copy diagnostics";
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(details.textContent);
          const status = panel.querySelector("#first-boot-error-status");
          if (status) status.textContent = "Diagnostics copied.";
        } catch {
          const status = panel.querySelector("#first-boot-error-status");
          if (status) status.textContent = "Clipboard unavailable.";
        }
      });
      actions.append(copy);
    }
    if (!panel.querySelector("#first-boot-error-status")) {
      const status = document.createElement("p");
      status.id = "first-boot-error-status";
      panel.append(status);
    }
    root.querySelector("#first-boot-screen")?.append(panel);
    if (root.getAttribute("aria-busy") !== null) root.setAttribute("aria-busy", "false");
  }

  async function prepareOfflineCache(appBaseURL) {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
    try {
      await navigator.serviceWorker.register(
        new URL("service-worker.js", appBaseURL),
        { scope: appBaseURL.pathname }
      );
    } catch (error) {
      console.warn("Baklava offline module cache is unavailable:", error);
    }
  }

  async function start() {
    if (!root) throw new Error("Missing #baklava-root entrypoint.");
    recordStatus("[BOOT] host entry loader initialized");
    if (location.protocol === "file:") {
      showFailure(
        "Open Baklava through its server",
        "File mode cannot load runtime modules. Run: cd prototype && ./run.sh"
      );
      return;
    }

    // Offline caching is opportunistic and must never gate the critical boot path.
    void prepareOfflineCache(new URL("../../", scriptURL));
    const loaderURL = new URL("./module-loader.js?v=0.1.1", scriptURL);
    const { initializeRuntimeModules } = await import(loaderURL.href);
    await initializeRuntimeModules({ root, onStatus: recordStatus });
  }

  start().catch(error => {
    console.error("Baklava bootstrap failed:", error);
    showFailure(
      "Unable to load system modules",
      "Boot stopped in a safe state. Check the server connection and retry.",
      error
    );
  });
})();
