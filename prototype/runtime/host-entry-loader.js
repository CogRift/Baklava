/* Minimal classic-script bootstrap; the actual runtime remains modular ESM. */
(() => {
  const scriptURL = document.currentScript?.src || new URL("./host-entry-loader.js", location.href).href;
  const root = document.getElementById("baklava-root");

  function showFailure(title, description, error = null) {
    if (!root) return;
    const panel = document.createElement("section");
    panel.className = "entry-state";
    panel.setAttribute("role", "alert");
    const heading = document.createElement("h1");
    heading.textContent = title;
    const message = document.createElement("p");
    message.textContent = description;
    panel.append(heading, message);
    if (error) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Технические подробности";
      const output = document.createElement("pre");
      output.textContent = error.stack || error.message || String(error);
      details.append(summary, output);
      panel.append(details);
    }
    root.replaceChildren(panel);
    root.setAttribute("aria-busy", "false");
  }

  async function prepareOfflineCache(appBaseURL) {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
    try {
      await navigator.serviceWorker.register(
        new URL("service-worker.js", appBaseURL),
        { scope: appBaseURL.pathname }
      );
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise(resolve => setTimeout(resolve, 6000))
      ]);
      if (!navigator.serviceWorker.controller) {
        await Promise.race([
          new Promise(resolve => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
          new Promise(resolve => setTimeout(resolve, 2500))
        ]);
      }
    } catch (error) {
      // Network loading still works when Service Workers are unavailable.
      console.warn("Baklava offline module cache is unavailable:", error);
    }
  }

  async function start() {
    if (!root) throw new Error("Missing #baklava-root entrypoint.");
    if (location.protocol === "file:") {
      showFailure(
        "Откройте Baklava через сервер",
        "Локальный файловый режим не поддерживает сетевую загрузку модулей. Запустите сервер из корня репозитория командой: cd prototype && ./run.sh"
      );
      return;
    }

    await prepareOfflineCache(new URL("../../", scriptURL));
    const loaderURL = new URL("./module-loader.js?v=0.1.0", scriptURL);
    const { initializeRuntimeModules } = await import(loaderURL.href);
    await initializeRuntimeModules({
      root,
      onStatus: status => {
        const node = root.querySelector("#entry-loading");
        if (node) node.textContent = status;
      }
    });
  }

  start().catch(error => {
    console.error("Baklava bootstrap failed:", error);
    showFailure(
      "Не удалось загрузить системные модули",
      "Запуск остановлен в безопасном состоянии. Проверьте соединение с сервером и повторите загрузку.",
      error
    );
  });
})();
