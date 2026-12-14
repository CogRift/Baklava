import {
  PerformanceRecorder,
  drawPerformanceCharts
} from "./performance-monitor.js";

const PERMISSION_CAPABILITY = "audio.out.speaker";
const MAX_DURATION_SECONDS = 120;
const MAX_CALLS_PER_SECOND = 256;
const MAX_PENDING_SCOPES = 64;
const SAMPLE_INTERVAL_MS = 250;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const formatBytes = value => {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1024 / 1024).toFixed(2) + " MiB";
};

export async function mount(root, { core, session }) {
  let uxLayout = null;
  if (typeof core.ux?.createLayout === "function") {
    uxLayout = await core.ux.createLayout({ template: "single", slots: { content: null } });
    root = uxLayout.slot("content");
  }
  let disposed = false;
  let running = false;
  let stopRequested = false;
  let scenario = "loop";
  let samplerTimer = null;
  let sampleStartedAt = 0;
  let expectedSampleAt = 0;
  let lastKernelSnapshotAt = 0;
  let snapshotInFlight = false;
  let latestProcess = null;
  let baselineProcess = null;
  let recorder = new PerformanceRecorder();
  let apiLatencyWindow = [];
  let cpuSliceWindow = [];
  let logLines = [];
  let workCount = 0;
  let successCount = 0;
  let errorCount = 0;
  let requestIds = new Map();
  let duplicateMatches = 0;
  let nonce = "";
  let lastReport = null;
  let testStartedAtIso = "";

  const t = key => core.i18n?.t?.(key) || key;

  root.innerHTML = `
    <main class="ksl-shell">
      <header class="ksl-header">
        <div class="ksl-mark">K</div>
        <div class="ksl-heading">
          <h1 data-i18n="app.title"></h1>
        </div>
        <span class="ksl-status" id="status"></span>
      </header>

      <section class="ksl-section">
        <h2 data-i18n="scenario.title"></h2>
        <div class="ksl-targets">
          <button class="ksl-target is-active" type="button" data-target="loop" aria-pressed="true">
            <span class="ksl-target-icon">∞</span>
            <strong>While True</strong>
            <span class="ksl-target-state" data-target-state></span>
          </button>
          <button class="ksl-target" type="button" data-target="api" aria-pressed="false">
            <span class="ksl-target-icon">↗</span>
            <strong>API Flood</strong>
            <span class="ksl-target-state" data-target-state></span>
          </button>
          <button class="ksl-target" type="button" data-target="permission" aria-pressed="false">
            <span class="ksl-target-icon">◇</span>
            <strong>Permission Flood</strong>
            <span class="ksl-target-state" data-target-state></span>
          </button>
          <button class="ksl-target" type="button" data-target="gpu" aria-pressed="false"><span class="ksl-target-icon">▦</span><strong>GPU Buffers</strong><small>RGBA8 framebuffers</small></button>
          <button class="ksl-target" type="button" data-target="render" aria-pressed="false"><span class="ksl-target-icon">▤</span><strong>Render Tree</strong><small>10,000 live DOM nodes</small></button>
        </div>
      </section>

      <section class="ksl-panel ksl-config">
        <div class="ksl-panel-title">
          <h2 data-i18n="settings.title"></h2>
          <span class="ksl-limit" data-i18n="status.hardLimit"></span>
        </div>
        <div class="ksl-config-grid">
          <label class="ksl-field">
            <span data-i18n="settings.duration"></span>
            <select id="duration">
              <option value="15">15 s</option>
              <option value="30" selected>30 s</option>
              <option value="60">60 s</option>
              <option value="120">120 s</option>
            </select>
          </label>
          <label class="ksl-field ksl-rate">
            <span><span data-i18n="settings.rate"></span><b id="rateValue">24</b></span>
            <input id="rate" type="range" min="8" max="256" step="8" value="128">
            <small data-i18n="settings.rateHelp"></small>
          </label>
        </div>
        <div class="ksl-actions">
          <button class="ksl-button ksl-button-primary" id="start" type="button" data-i18n="controls.start"></button>
          <button class="ksl-button ksl-button-stop" id="stop" type="button" disabled data-i18n="controls.stop"></button>
        </div>
      </section>

      <section class="ksl-section">
        <div class="ksl-panel-title">
          <h2 data-i18n="metrics.title"></h2>
          <span id="elapsed" class="ksl-muted">00:00</span>
        </div>
        <div class="ksl-metrics">
          <article class="ksl-metric"><span data-i18n="metrics.work"></span><strong id="metric-work">0</strong></article>
          <article class="ksl-metric"><span data-i18n="metrics.rate"></span><strong id="metric-rate">0/s</strong></article>
          <article class="ksl-metric"><span data-i18n="metrics.ok"></span><strong id="metric-ok">0</strong></article>
          <article class="ksl-metric"><span data-i18n="metrics.errors"></span><strong id="metric-errors">0</strong></article>
          <article class="ksl-metric"><span data-i18n="metrics.latency"></span><strong id="metric-latency">—</strong></article>
          <article class="ksl-metric"><span data-i18n="metrics.memory"></span><strong id="metric-memory">—</strong></article>
        </div>
      </section>

      <section class="ksl-section">
        <div class="ksl-panel-title"><h2 data-i18n="graph.title"></h2><span class="ksl-muted">4 Hz</span></div>
        <div class="ksl-charts">
          <article class="ksl-chart-card">
            <h3 data-i18n="graph.latency"></h3>
            <canvas id="latency-chart" role="img" aria-label="Event loop lag and API latency chart"></canvas>
          </article>
          <article class="ksl-chart-card ksl-chart-card--memory">
            <h3 data-i18n="graph.memory"></h3>
            <canvas id="memory-chart" role="img" aria-label="Kernel managed memory chart"></canvas>
          </article>
        </div>
      </section>

      <section class="ksl-panel ksl-report">
        <h2 data-i18n="report.title"></h2>
        <pre id="report" data-i18n="report.none"></pre>
        <div class="ksl-export">
          <button class="ksl-button ksl-button-secondary" id="export-csv" type="button" disabled data-i18n="controls.exportCsv"></button>
          <button class="ksl-button ksl-button-secondary" id="export-json" type="button" disabled data-i18n="controls.exportJson"></button>
        </div>
      </section>

      <section class="ksl-panel">
        <div class="ksl-panel-title"><h2 data-i18n="log.title"></h2><button class="ksl-clear" id="clear" type="button" data-i18n="controls.clear"></button></div>
        <pre class="ksl-log" id="log" data-i18n="log.empty"></pre>
      </section>
    </main>`;

  const $ = selector => root.querySelector(selector);
  const statusEl = $("#status");
  const reportEl = $("#report");
  const logEl = $("#log");
  const durationEl = $("#duration");
  const rateEl = $("#rate");
  const rateValueEl = $("#rateValue");
  const startButton = $("#start");
  const stopButton = $("#stop");
  const latencyChart = $("#latency-chart");
  const memoryChart = $("#memory-chart");
  const metric = key => $("#metric-" + key);

  function translate() {
    root.querySelectorAll("[data-i18n]").forEach(element => {
      element.textContent = t(element.dataset.i18n);
    });
    updateTargetCards();
    updateControls();
    drawCharts();
  }

  function updateTargetCards() {
    root.querySelectorAll("[data-target]").forEach(button => {
      const active = button.dataset.target === scenario;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
      const state = button.querySelector("[data-target-state]");
      if (state) state.textContent = active ? t("status.selected") : t("status.select");
    });
  }

  function updateControls() {
    durationEl.disabled = running;
    rateEl.disabled = running;
    root.querySelectorAll("[data-target]").forEach(button => { button.disabled = running; });
    startButton.disabled = running;
    stopButton.disabled = !running;
    rateValueEl.textContent = rateEl.value;
    statusEl.textContent = stopRequested ? t("app.stopped") : running ? t("app.running") : t("app.ready");
    statusEl.classList.toggle("is-running", running);
    $("#export-csv").disabled = recorder.length === 0;
    $("#export-json").disabled = recorder.length === 0;
  }

  function appendLog(message) {
    const stamp = new Date().toLocaleTimeString();
    logLines.push(stamp + "  " + String(message));
    if (logLines.length > 120) logLines = logLines.slice(-120);
    logEl.textContent = logLines.join("\n");
    logEl.scrollTop = logEl.scrollHeight;
  }

  function percentile(values, ratio = 0.95) {
    const valid = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!valid.length) return null;
    return valid[Math.min(valid.length - 1, Math.ceil(valid.length * ratio) - 1)];
  }

  function apiP95(now = performance.now()) {
    apiLatencyWindow = apiLatencyWindow.filter(point => now - point.at <= 5000).slice(-200);
    return percentile(apiLatencyWindow.map(point => point.value));
  }

  function pushApiLatency(value) {
    apiLatencyWindow.push({ at: performance.now(), value });
    if (apiLatencyWindow.length > 300) apiLatencyWindow.splice(0, apiLatencyWindow.length - 300);
  }

  function drawCharts() {
    drawPerformanceCharts(
      latencyChart, memoryChart, recorder.samples,
      t("graph.empty")
    );
  }

  function renderMetrics() {
    const elapsedMs = sampleStartedAt ? Math.max(1, performance.now() - sampleStartedAt) : 0;
    const rate = elapsedMs ? workCount / (elapsedMs / 1000) : 0;
    metric("work").textContent = workCount.toLocaleString();
    metric("rate").textContent = rate.toFixed(1) + "/s";
    metric("ok").textContent = successCount.toLocaleString();
    metric("errors").textContent = errorCount.toLocaleString();
    const p95 = apiP95();
    metric("latency").textContent = p95 === null ? "—" : p95.toFixed(1) + " ms";
    metric("memory").textContent = latestProcess?.memory
      ? formatBytes(latestProcess.memory.usedBytes) + " / " + formatBytes(latestProcess.memory.limitBytes)
      : "—";
    const seconds = Math.floor(elapsedMs / 1000);
    $("#elapsed").textContent = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" +
      String(seconds % 60).padStart(2, "0");
  }

  function samplePerformance() {
    if (!running || disposed) return;
    const now = performance.now();
    const eventLoopLagMs = Math.max(0, now - expectedSampleAt);
    expectedSampleAt = now + SAMPLE_INTERVAL_MS;
    const cpuSliceP95Ms = percentile(cpuSliceWindow);
    const row = recorder.record({
      atMs: now - sampleStartedAt,
      scenario,
      eventLoopLagMs,
      apiLatencyP95Ms: apiP95(now),
      cpuSliceP95Ms,
      memoryUsedBytes: latestProcess?.memory?.usedBytes ?? null,
      memoryLimitBytes: latestProcess?.memory?.limitBytes ?? null,
      workCount,
      successCount,
      errorCount
    });
    cpuSliceWindow = cpuSliceWindow.slice(-80);
    drawCharts();
    renderMetrics();
    updateControls();

    if (now - lastKernelSnapshotAt >= 1000 && !snapshotInFlight) {
      snapshotInFlight = true;
      lastKernelSnapshotAt = now;
      void core.process.status().then(value => {
        latestProcess = value;
      }).catch(error => {
        appendLog("process.status " + (error?.code || "ERROR") + ": " +
          (error?.message || String(error)));
      }).finally(() => {
        snapshotInFlight = false;
      });
    }
    samplerTimer = setTimeout(samplePerformance, SAMPLE_INTERVAL_MS);
    return row;
  }

  function startSampler() {
    sampleStartedAt = performance.now();
    expectedSampleAt = sampleStartedAt + SAMPLE_INTERVAL_MS;
    lastKernelSnapshotAt = 0;
    snapshotInFlight = false;
    appendLog(t("log.perf"));
    recorder.record({
      atMs: 0,
      scenario,
      eventLoopLagMs: 0,
      apiLatencyP95Ms: null,
      cpuSliceP95Ms: null,
      memoryUsedBytes: latestProcess?.memory?.usedBytes ?? null,
      memoryLimitBytes: latestProcess?.memory?.limitBytes ?? null,
      workCount: 0,
      successCount: 0,
      errorCount: 0
    });
    drawCharts();
    samplerTimer = setTimeout(samplePerformance, SAMPLE_INTERVAL_MS);
    void core.process.status().then(value => { latestProcess = value; }).catch(error => {
      appendLog("initial process.status " + (error?.code || "ERROR") + ": " +
        (error?.message || String(error)));
    });
  }

  function stopSampler() {
    if (samplerTimer !== null) clearTimeout(samplerTimer);
    samplerTimer = null;
  }

  function resetStats() {
    recorder = new PerformanceRecorder();
    apiLatencyWindow = [];
    cpuSliceWindow = [];
    workCount = 0;
    successCount = 0;
    errorCount = 0;
    requestIds = new Map();
    duplicateMatches = 0;
    nonce = "";
    latestProcess = null;
    baselineProcess = null;
    sampleStartedAt = 0;
    reportEl.textContent = t("report.none");
    $("#export-csv").disabled = true;
    $("#export-json").disabled = true;
    renderMetrics();
    drawCharts();
  }

  async function runWhileTrue(deadline) {
    const intensity = Number(rateEl.value);
    const sliceMs = 20 + (intensity / MAX_CALLS_PER_SECOND) * 4;
    const logicalCores = Math.max(1, Number(navigator.hardwareConcurrency) || 2);
    const workerCount = Math.min(8, Math.max(0, logicalCores - 1), Math.max(0, Math.ceil(intensity / 32) - 1));
    const workers = [];
    let checksum = 0x12345678;
    try {
      for (let index = 0; index < workerCount && !stopRequested && performance.now() < deadline; index += 1) {
        try {
          const child = await core.process.spawn(session, {
            name: "ksl-cpu-" + index,
            entryPath: "code/cpu-stress-worker.js",
            args: { durationMs: Math.max(1, Math.ceil(deadline - performance.now())) }
          });
          if (child?.processId) workers.push(child.processId);
          appendLog("CPU worker " + (index + 1) + "/" + workerCount + " pid=" + (child?.processId || "n/a"));
        } catch (error) {
          errorCount++;
          appendLog("CPU worker spawn failed: " + (error?.code || error?.message || String(error)));
          break;
        }
      }
      while (!stopRequested && !disposed && performance.now() < deadline) {
        const sliceStarted = performance.now();
        let inSlice = 0;
        while (!stopRequested && performance.now() - sliceStarted < sliceMs) {
          checksum = (Math.imul(checksum, 1664525) + 1013904223) >>> 0;
          inSlice++;
        }
        const elapsed = performance.now() - sliceStarted;
        cpuSliceWindow.push(elapsed);
        if (cpuSliceWindow.length > 100) cpuSliceWindow.shift();
        workCount += inSlice;
        successCount++;
        await sleep(0);
      }
    } finally {
      await Promise.allSettled(workers.map(pid => core.process.signal(session, pid, "SIGTERM")));
    }
    appendLog("CPU workers stopped=" + workers.length + "; checksum=0x" + checksum.toString(16));
  }

  async function runApiFlood(deadline) {
    const calls = [
      ["router.list", () => core.kernel.router.list()],
      ["router.status", () => core.kernel.router.status()],
      ["process.status", () => core.process.status()],
      ["cache.status", () => core.cache.status()],
      ["ux.templates", () => core.ux?.getTemplates?.()],
      ["ux.layout", async () => { const layout = await core.ux.createLayout({ template: "single", slots: { content: null } }); await layout.dispose(); return true; }],
      ["animation.track", async () => { const id = "ksl-api-" + crypto.randomUUID(); const track = await core.animation.create(session, { id, values: { opacity: 1 } }); await core.animation.remove(session, id); return track; }]
    ];
    const requestedRate = Math.min(MAX_CALLS_PER_SECOND, Number(rateEl.value));
    const waveDelay = (calls.length * 1000) / requestedRate;

    while (!stopRequested && !disposed && performance.now() < deadline) {
      const waveStarted = performance.now();
      const settled = await Promise.all(calls.map(async ([name, call]) => {
        const begin = performance.now();
        try {
          const value = await call();
          return { status: "fulfilled", name, latency: performance.now() - begin, value };
        } catch (reason) {
          return { status: "rejected", name, latency: performance.now() - begin, reason };
        }
      }));
      for (const result of settled) {
        completedWork();
        pushApiLatency(result.latency);
        if (result.status === "fulfilled") {
          successCount++;
          if (result.name === "process.status") latestProcess = result.value;
        } else {
          errorCount++;
          appendLog(result.name + " " + (result.reason?.code || "ERROR") +
            ": " + (result.reason?.message || String(result.reason)));
        }
      }
      renderMetrics();
      await sleep(Math.max(0, waveDelay - (performance.now() - waveStarted)));
    }
  }

  function completedWork() {
    workCount++;
  }

  async function runPermissionFlood(deadline) {
    const randomBytes = new Uint8Array(12);
    crypto.getRandomValues(randomBytes);
    nonce = Array.from(randomBytes, value => value.toString(16).padStart(2, "0")).join("");
    const scopes = Array.from({ length: MAX_PENDING_SCOPES }, (_, index) => ({
      path: "kernel-stress-lab/" + nonce + "/" + index
    }));
    appendLog(t("log.permission"));
    const requestedRate = Math.min(MAX_CALLS_PER_SECOND, Number(rateEl.value));
    const waveDelay = (MAX_PENDING_SCOPES * 1000) / requestedRate;

    async function issue(index) {
      const begin = performance.now();
      try {
        const result = await core.policy.request(PERMISSION_CAPABILITY, scopes[index]);
        pushApiLatency(performance.now() - begin);
        completedWork();
        if (result?.status === "pending" && typeof result.requestId === "string") {
          const known = requestIds.get(index);
          if (!known) requestIds.set(index, result.requestId);
          if (known === result.requestId) duplicateMatches++;
          successCount++;
        } else if (result?.status === "granted") {
          successCount++;
        } else {
          errorCount++;
          appendLog("permission.request returned " + JSON.stringify(result));
        }
      } catch (error) {
        pushApiLatency(performance.now() - begin);
        completedWork();
        throw error;
      }
    }

    const initial = await Promise.allSettled(scopes.map((_, index) => issue(index)));
    initial.forEach((result, index) => {
      if (result.status === "rejected") {
        errorCount++;
        appendLog("permission.request[" + index + "] " +
          (result.reason?.code || "ERROR") + ": " +
          (result.reason?.message || String(result.reason)));
      }
    });
    while (!stopRequested && !disposed && performance.now() < deadline) {
      const waveStarted = performance.now();
      const settled = await Promise.allSettled(scopes.map((_, index) => issue(index)));
      settled.forEach((result, index) => {
        if (result.status === "rejected") {
          errorCount++;
          appendLog("permission.request[" + index + "] " +
            (result.reason?.code || "ERROR") + ": " +
            (result.reason?.message || String(result.reason)));
        }
      });
      renderMetrics();
      await sleep(Math.max(0, waveDelay - (performance.now() - waveStarted)));
    }
    appendLog(t("log.pending") + " pending scopes=" + requestIds.size);
  }

  async function runGpuBuffers(deadline) {
    const canvas = document.createElement("canvas");
    canvas.width = 1024; canvas.height = 1024;
    canvas.style.cssText = "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none";
    root.append(canvas);
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false });
    if (!gl) throw Object.assign(new Error("WebGL2 unavailable"), { code: "ENOTSUP" });
    const buffers = [];
    try {
      for (let index = 0; index < 32 && !stopRequested && performance.now() < deadline; index++) {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Framebuffer incomplete");
        buffers.push({ texture, framebuffer });
        completedWork();
      }
      while (!stopRequested && !disposed && performance.now() < deadline) {
        for (const item of buffers) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, item.framebuffer);
          gl.clearColor(Math.random(), Math.random(), Math.random(), 1);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.finish();
          completedWork();
          const error = gl.getError();
          if (error !== gl.NO_ERROR) { errorCount++; appendLog("WebGL error " + error); }
        }
        successCount += buffers.length;
        await sleep(0);
      }
    } finally {
      for (const item of buffers) { gl.deleteFramebuffer(item.framebuffer); gl.deleteTexture(item.texture); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    }
  }

  async function runRenderTree(deadline) {
    const stage = document.createElement("div");
    stage.className = "ksl-render-stage";
    stage.setAttribute("aria-hidden", "true");
    root.append(stage);
    const fragment = document.createDocumentFragment();
    const nodes = [];
    for (let index = 0; index < 10000; index++) {
      const node = document.createElement("div");
      node.className = "ksl-render-node";
      node.style.transform = "translate3d(" + (index % 100) + "px," + (index / 100 | 0) + "px,0)";
      fragment.append(node); nodes.push(node);
    }
    stage.append(fragment);
    try {
      while (!stopRequested && !disposed && performance.now() < deadline) {
        const offset = workCount % nodes.length;
        for (let index = 0; index < nodes.length; index += 1) {
          nodes[index].style.transform = "translate3d(" + ((index + offset) % 100) + "px," + ((index / 100 | 0) + (offset % 7)) + "px,0)";
        }
        workCount += nodes.length; successCount += nodes.length;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    } finally { stage.remove(); }
  }

  function makeReport(startedTarget, durationMs) {
    const p95 = apiP95();
    return {
      appId: "com.baklava.kernel-stress-lab",
      scenario: startedTarget,
      startedAt: testStartedAtIso,
      durationMs: Math.round(durationMs),
      workCount,
      successCount,
      errorCount,
      apiLatencyP95Ms: p95,
      samples: recorder.length,
      permissionRequestIds: [...requestIds.entries()].map(([scope, id]) => ({ scope, requestId: id })),
      duplicateRequestIdMatches: duplicateMatches,
      memoryDeltaBytes: Number.isFinite(latestProcess?.memory?.usedBytes) &&
        Number.isFinite(baselineProcess?.memory?.usedBytes)
        ? latestProcess.memory.usedBytes - baselineProcess.memory.usedBytes : null,
      baselineMemoryBytes: baselineProcess?.memory?.usedBytes ?? null,
      finalMemoryBytes: latestProcess?.memory?.usedBytes ?? null,
      lastProcessStatus: latestProcess ? {
        processId: latestProcess.processId,
        memory: latestProcess.memory,
        renderMemory: latestProcess.renderMemory
      } : null,
      cpuSliceP95Ms: percentile(cpuSliceWindow)
    };
  }

  async function startTest() {
    if (running || disposed) return;
    stopRequested = false;
    running = true;
    resetStats();
    testStartedAtIso = new Date().toISOString();
    const durationSeconds = Math.min(MAX_DURATION_SECONDS, Math.max(1, Number(durationEl.value) || 10));
    const deadline = performance.now() + durationSeconds * 1000;
    const startedTarget = scenario;
    updateControls();
    appendLog(t("log.started") + ": " + startedTarget +
      "; duration=" + durationSeconds + "s; rate=" + rateEl.value + "/s");
    try {
      baselineProcess = await core.process.status();
      latestProcess = baselineProcess;
    } catch (error) {
      appendLog("baseline process.status " + (error?.code || "ERROR") + ": " +
        (error?.message || String(error)));
    }
    startSampler();

    try {
      if (startedTarget === "loop") await runWhileTrue(deadline);
      else if (startedTarget === "api") await runApiFlood(deadline);
      else if (startedTarget === "permission") await runPermissionFlood(deadline);
      else if (startedTarget === "gpu") await runGpuBuffers(deadline);
      else if (startedTarget === "render") await runRenderTree(deadline);
    } catch (error) {
      errorCount++;
      appendLog("FATAL " + (error?.code || "ERROR") + ": " +
        (error?.stack || error?.message || String(error)));
    } finally {
      stopSampler();
      await sleep(40);
      try { latestProcess = await core.process.status(); }
      catch (error) { appendLog("final process.status: " + (error?.message || String(error))); }
      const durationMs = Math.max(0, performance.now() - sampleStartedAt);
      recorder.record({
        atMs: durationMs,
        scenario: startedTarget,
        eventLoopLagMs: null,
        apiLatencyP95Ms: apiP95(),
        cpuSliceP95Ms: percentile(cpuSliceWindow),
        memoryUsedBytes: latestProcess?.memory?.usedBytes ?? null,
        memoryLimitBytes: latestProcess?.memory?.limitBytes ?? null,
        workCount,
        successCount,
        errorCount
      });
      lastReport = makeReport(startedTarget, durationMs);
      reportEl.textContent = [
        "Scenario: " + startedTarget,
        "Duration: " + (durationMs / 1000).toFixed(2) + " s",
        "Work: " + workCount,
        "Succeeded: " + successCount,
        "Errors: " + errorCount,
        "Samples: " + recorder.length,
        "API latency p95: " + (lastReport.apiLatencyP95Ms === null ? "n/a" : lastReport.apiLatencyP95Ms.toFixed(2) + " ms"),
        "Permission request IDs: " + requestIds.size,
        "Duplicate requestId matches: " + duplicateMatches
      ].join("\n");
      running = false;
      updateControls();
      statusEl.textContent = stopRequested ? t("app.stopped") : t("app.completed");
      appendLog(stopRequested ? t("log.cancelled") : t("log.finished"));
      drawCharts();
      renderMetrics();
    }
  }

  function stopTest() {
    if (!running) return;
    stopRequested = true;
    statusEl.textContent = t("app.stopped");
    appendLog(t("log.cancelled"));
  }

  function download(name, mime, body) {
    const blob = new Blob([body], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.hidden = true;
    root.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCsv() {
    if (!recorder.length) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    download("baklava-stress-" + stamp + ".csv", "text/csv;charset=utf-8", recorder.toCSV());
  }

  function exportJson() {
    if (!recorder.length) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    download("baklava-stress-" + stamp + ".json", "application/json;charset=utf-8",
      JSON.stringify(recorder.toJSON({
        report: lastReport,
        testStartedAt: testStartedAtIso,
        userAgent: navigator.userAgent
      }), null, 2));
  }

  function onClick(event) {
    const targetButton = event.target.closest?.("[data-target]");
    if (targetButton && root.contains(targetButton) && !running) {
      scenario = targetButton.dataset.target;
      updateTargetCards();
      return;
    }
    if (event.target.closest?.("#start")) void startTest();
    else if (event.target.closest?.("#stop")) stopTest();
    else if (event.target.closest?.("#export-csv")) exportCsv();
    else if (event.target.closest?.("#export-json")) exportJson();
    else if (event.target.closest?.("#clear") && !running) {
      logLines = [];
      logEl.textContent = t("log.empty");
    }
  }

  function onInput(event) {
    if (event.target === rateEl) rateValueEl.textContent = rateEl.value;
  }

  function onResize() {
    drawCharts();
  }

  let stopFab = null;
  if (typeof core.ux?.createFab === "function") {
    try { stopFab = await core.ux.createFab({ label: t("controls.stop"), icon: "■", ariaLabel: t("controls.stop"), onClick: stopTest }); }
    catch (error) { appendLog("UX FAB unavailable: " + (error?.code || error?.message || String(error))); }
  }
  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  globalThis.addEventListener?.("resize", onResize);
  const unsubscribe = core.i18n?.subscribe?.(translate) || (() => {});
  translate();
  renderMetrics();
  drawCharts();

  return async () => {
    disposed = true;
    stopRequested = true;
    stopSampler();
    unsubscribe();
    await stopFab?.dispose?.();
    await uxLayout?.dispose?.();
    root.removeEventListener("click", onClick);
    root.removeEventListener("input", onInput);
    globalThis.removeEventListener?.("resize", onResize);
    root.replaceChildren();
  };
}
