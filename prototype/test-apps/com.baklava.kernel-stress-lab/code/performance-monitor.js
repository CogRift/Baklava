const MAX_SAMPLES = 1800;

const finiteOrNull = value => Number.isFinite(value) ? Number(value) : null;

export class PerformanceRecorder {
  #samples = [];

  record(sample) {
    const row = Object.freeze({
      atMs: finiteOrNull(sample.atMs) ?? 0,
      scenario: String(sample.scenario || "unknown"),
      eventLoopLagMs: finiteOrNull(sample.eventLoopLagMs),
      apiLatencyP95Ms: finiteOrNull(sample.apiLatencyP95Ms),
      cpuSliceP95Ms: finiteOrNull(sample.cpuSliceP95Ms),
      memoryUsedBytes: finiteOrNull(sample.memoryUsedBytes),
      memoryLimitBytes: finiteOrNull(sample.memoryLimitBytes),
      workCount: finiteOrNull(sample.workCount) ?? 0,
      successCount: finiteOrNull(sample.successCount) ?? 0,
      errorCount: finiteOrNull(sample.errorCount) ?? 0
    });
    this.#samples.push(row);
    if (this.#samples.length > MAX_SAMPLES) this.#samples.splice(0, this.#samples.length - MAX_SAMPLES);
    return row;
  }

  get samples() {
    return this.#samples.slice();
  }

  get length() {
    return this.#samples.length;
  }

  toJSON(metadata = {}) {
    return {
      format: "baklava-kernel-stress-log-v1",
      exportedAt: new Date().toISOString(),
      metadata: { ...metadata },
      samples: this.samples
    };
  }

  toCSV() {
    const columns = [
      "at_ms", "scenario", "event_loop_lag_ms", "api_latency_p95_ms",
      "cpu_slice_p95_ms", "memory_used_bytes", "memory_limit_bytes",
      "work_count", "success_count", "error_count"
    ];
    const quote = value => {
      const text = value === null || value === undefined ? "" : String(value);
      return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    };
    const rows = this.#samples.map(row => [
      row.atMs, row.scenario, row.eventLoopLagMs, row.apiLatencyP95Ms,
      row.cpuSliceP95Ms, row.memoryUsedBytes, row.memoryLimitBytes,
      row.workCount, row.successCount, row.errorCount
    ].map(quote).join(","));
    return [columns.join(","), ...rows].join("\r\n") + "\r\n";
  }
}

function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(280, Math.floor(rect.width || canvas.clientWidth || 600));
  const height = Math.max(140, Math.floor(rect.height || canvas.clientHeight || 190));
  const ratio = Math.max(1, Math.min(2, globalThis.devicePixelRatio || 1));
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width, height };
}

function drawAxes(context, width, height, maxValue, suffix) {
  const left = 44, right = 12, top = 12, bottom = 28;
  context.strokeStyle = "#303746";
  context.lineWidth = 1;
  context.fillStyle = "#929daf";
  context.font = "10px ui-monospace, monospace";
  context.textAlign = "right";
  context.textBaseline = "middle";
  for (let index = 0; index <= 4; index++) {
    const y = top + (height - top - bottom) * index / 4;
    const value = maxValue * (4 - index) / 4;
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(width - right, y);
    context.stroke();
    context.fillText(value.toFixed(maxValue < 10 ? 1 : 0) + suffix, left - 7, y);
  }
  return { left, right, top, bottom, plotWidth: width - left - right, plotHeight: height - top - bottom };
}

function drawSeries(context, points, bounds, key, color, maxValue) {
  const valid = points.filter(point => Number.isFinite(point[key]));
  if (!valid.length) return;
  const firstAt = points[0]?.atMs ?? 0;
  const lastAt = Math.max(firstAt + 1, points[points.length - 1]?.atMs ?? firstAt + 1);
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.lineJoin = "round";
  context.lineCap = "round";
  context.beginPath();
  let started = false;
  for (const point of points) {
    const value = point[key];
    if (!Number.isFinite(value)) { started = false; continue; }
    const x = bounds.left + ((point.atMs - firstAt) / (lastAt - firstAt)) * bounds.plotWidth;
    const y = bounds.top + (1 - Math.min(maxValue, Math.max(0, value)) / maxValue) * bounds.plotHeight;
    if (!started) { context.moveTo(x, y); started = true; }
    else context.lineTo(x, y);
  }
  context.stroke();
}

function drawLegend(context, width, height, items) {
  let x = 48;
  context.font = "10px system-ui, sans-serif";
  context.textAlign = "left";
  context.textBaseline = "middle";
  for (const item of items) {
    context.fillStyle = item.color;
    context.fillRect(x, height - 12, 12, 3);
    context.fillStyle = "#aeb7c5";
    context.fillText(item.label, x + 17, height - 10);
    x += 17 + context.measureText(item.label).width + 20;
  }
}

function drawEmpty(context, width, height, message) {
  context.fillStyle = "#929daf";
  context.font = "12px system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(message, width / 2, height / 2);
}

export function drawLatencyChart(canvas, samples, emptyLabel = "Waiting for samples…") {
  const { context: ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = "#141821";
  ctx.fillRect(0, 0, width, height);
  if (!samples.length) return drawEmpty(ctx, width, height, emptyLabel);
  const values = samples.flatMap(point =>
    [point.eventLoopLagMs, point.apiLatencyP95Ms, point.cpuSliceP95Ms].filter(Number.isFinite)
  );
  if (!values.length) return drawEmpty(ctx, width, height, emptyLabel);
  const maxValue = Math.max(10, Math.ceil(Math.max(...values) / 10) * 10);
  const bounds = drawAxes(ctx, width, height, maxValue, "ms");
  drawSeries(ctx, samples, bounds, "eventLoopLagMs", "#d9e66c", maxValue);
  drawSeries(ctx, samples, bounds, "apiLatencyP95Ms", "#77c7e8", maxValue);
  drawSeries(ctx, samples, bounds, "cpuSliceP95Ms", "#ffb86b", maxValue);
  drawLegend(ctx, width, height, [
    { label: "Event loop lag", color: "#d9e66c" },
    { label: "API p95", color: "#77c7e8" },
    { label: "CPU slice p95", color: "#ffb86b" }
  ]);
}

export function drawMemoryChart(canvas, samples, emptyLabel = "Waiting for samples…") {
  const { context: ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = "#141821";
  ctx.fillRect(0, 0, width, height);
  const valid = samples.filter(point => Number.isFinite(point.memoryUsedBytes));
  if (!valid.length) return drawEmpty(ctx, width, height, emptyLabel);
  const values = valid.map(point => point.memoryUsedBytes / 1048576);
  const maxValue = Math.max(1, Math.ceil(Math.max(...values) * 1.2));
  const bounds = drawAxes(ctx, width, height, maxValue, "M");
  // Keep the chart data immutable; create a tiny render-only projection.
  const projected = valid.map(point => ({ ...point, memoryUsedMiB: point.memoryUsedBytes / 1048576 }));
  drawSeries(ctx, projected, bounds, "memoryUsedMiB", "#b89cff", maxValue);
  drawLegend(ctx, width, height, [{ label: "Managed memory", color: "#b89cff" }]);
}

export function drawPerformanceCharts(latencyCanvas, memoryCanvas, samples, emptyLabel) {
  drawLatencyChart(latencyCanvas, samples, emptyLabel);
  drawMemoryChart(memoryCanvas, samples, emptyLabel);
}
