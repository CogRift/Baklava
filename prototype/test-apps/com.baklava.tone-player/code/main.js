const AUDIO_CAPABILITY = "audio.out.speaker";
const AUDIO_SCOPE = Object.freeze({ path: AUDIO_CAPABILITY });
const SAMPLE_RATE = 48000;
const NOTE_FREQUENCY = 440;
const NOTE_DURATION_SECONDS = 1;

function makeElement(documentRef, tag, className, text) {
  const element = documentRef.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export async function mount(root, { core, session }) {
  if (!core?.policy || !core?.kernel?.router || typeof core.kernel.router.process !== "function" || !session?.processId) {
    throw new TypeError("Tone Player requires its session-bound permission and Router APIs");
  }
  const documentRef = root.ownerDocument;
  const style = makeElement(documentRef, "style");
  style.textContent = `
    .tone-player{display:grid;gap:18px;max-width:680px;margin:0 auto;padding:clamp(22px,5vw,42px);color:var(--sys-color-on-surface,#e8e7ef);font:inherit}
    .tone-player-title{margin:0;font-size:clamp(22px,3vw,30px);font-weight:650;letter-spacing:-.03em}
    .tone-player-summary,.tone-player-status{margin:0;color:var(--sys-color-on-surface-variant,#aaa9b7);line-height:1.55}
    .tone-player-meter{height:126px;display:grid;place-items:center;overflow:hidden;border:1px solid var(--sys-color-outline-variant,#454652);border-radius:20px;background:color-mix(in srgb,var(--sys-color-surface-container,#282833) 80%,transparent)}
    .tone-player-meter svg{width:100%;height:100%;padding:12px;box-sizing:border-box}
    .tone-player-meter path{fill:none;stroke:var(--sys-color-primary,#c9adff);stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
    .tone-player-permission{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
    .tone-player-state{font-size:13px;color:var(--sys-color-on-surface-variant,#aaa9b7)}
    .tone-player-state[data-granted=true]{color:#8ed8ac}
    .tone-player button{min-height:44px;padding:0 20px;border:1px solid var(--sys-color-outline,#656574);border-radius:999px;background:var(--sys-color-surface-container-high,#383844);color:inherit;font:inherit;font-weight:600;cursor:pointer}
    .tone-player .tone-player-primary{justify-self:start;background:var(--sys-color-primary,#c9adff);border-color:transparent;color:var(--sys-color-on-primary,#241d30)}
    .tone-player button:disabled{opacity:.48;cursor:default}
    .tone-player-status[data-state=success]{color:#8ed8ac}.tone-player-status[data-state=error]{color:#ffaaa6}
  `;
  const shell = makeElement(documentRef, "section", "tone-player");
  const heading = makeElement(documentRef, "h2", "tone-player-title", "Тональный генератор");
  const summary = makeElement(documentRef, "p", "tone-player-summary",
    "Одна нота · Ля первой октавы · 440 Гц · 1 секунда");
  const permissionRow = makeElement(documentRef, "div", "tone-player-permission");
  const permissionState = makeElement(documentRef, "span", "tone-player-state", "Проверка разрешения…");
  const requestButton = makeElement(documentRef, "button", "tone-player-secondary", "Разрешить вывод звука");
  requestButton.type = "button";
  const playButton = makeElement(documentRef, "button", "tone-player-primary", "Воспроизвести ноту");
  playButton.type = "button";
  playButton.disabled = true;
  const status = makeElement(documentRef, "p", "tone-player-status", "Для воспроизведения требуется разрешение на аудиовыход.");
  const meter = makeElement(documentRef, "div", "tone-player-meter");
  meter.setAttribute("role", "img");
  meter.setAttribute("aria-label", "Синусоидальная звуковая волна");
  const wave = documentRef.createElementNS("http://www.w3.org/2000/svg", "svg");
  wave.setAttribute("viewBox", "0 0 640 100");
  wave.setAttribute("aria-hidden", "true");
  const path = documentRef.createElementNS("http://www.w3.org/2000/svg", "path");
  const points = [];
  for (let x = 0; x <= 640; x += 2) {
    const y = 50 - Math.sin((x / 640) * Math.PI * 8) * 28;
    points.push((x === 0 ? "M" : "L") + x + " " + y.toFixed(2));
  }
  path.setAttribute("d", points.join(" "));
  wave.append(path);
  meter.append(wave);
  permissionRow.append(permissionState, requestButton);
  shell.append(heading, summary, meter, permissionRow, playButton, status);
  root.replaceChildren(style, shell);

  let disposed = false;
  let playing = false;
  let permissionGranted = false;
  let refreshInFlight = false;
  let requestPending = false;
  let stopRequested = false;

  const setStatus = (message, kind = "") => {
    if (disposed) return;
    status.textContent = message;
    status.dataset.state = kind;
  };

  async function refreshPermission() {
    if (disposed || refreshInFlight) return permissionGranted;
    refreshInFlight = true;
    try {
      permissionGranted = await core.policy.check(session, AUDIO_CAPABILITY, AUDIO_SCOPE);
      if (disposed) return permissionGranted;
      permissionState.textContent = permissionGranted ? "Аудиовыход разрешён" :
        requestPending ? "Ожидается решение системы" : "Разрешение не выдано";
      permissionState.dataset.granted = String(permissionGranted);
      requestButton.hidden = permissionGranted;
      playButton.disabled = !permissionGranted || playing;
      if (permissionGranted && status.dataset.state === "permission") {
        setStatus("Готово. Нажмите «Воспроизвести ноту».", "ready");
      }
      return permissionGranted;
    } catch (error) {
      setStatus("Не удалось проверить разрешение: " + (error.message || error), "error");
      return false;
    } finally {
      refreshInFlight = false;
    }
  }

  async function requestPermission() {
    requestButton.disabled = true;
    requestPending = true;
    permissionState.textContent = "Запрос отправлен…";
    try {
      const result = await core.policy.request(session, AUDIO_CAPABILITY, AUDIO_SCOPE);
      if (result?.status === "granted") {
        requestPending = false;
        await refreshPermission();
      } else {
        setStatus("Запрос отправлен в системное приложение разрешений. Подтвердите вывод звука там.", "permission");
        await refreshPermission();
      }
    } catch (error) {
      requestPending = false;
      setStatus("Не удалось запросить разрешение: " + (error.message || error), "error");
    } finally {
      requestButton.disabled = false;
    }
  }

  async function playTone() {
    if (playing || disposed) return;
    if (!await refreshPermission()) {
      setStatus("Сначала разрешите приложению вывод звука.", "permission");
      return;
    }
    playing = true;
    stopRequested = false;
    playButton.disabled = true;
    requestButton.disabled = true;
    playButton.textContent = "Воспроизведение…";
    setStatus("Воспроизведение Ля 440 Гц через системный Router…", "playing");
    try {
      const totalSamples = SAMPLE_RATE * NOTE_DURATION_SECONDS;
      const frameSize = 4096;
      for (let offset = 0; offset < totalSamples && !stopRequested && !disposed; offset += frameSize) {
        const count = Math.min(frameSize, totalSamples - offset);
        const samples = new Float32Array(count);
        for (let index = 0; index < count; index++) {
          const position = offset + index;
          const envelope = Math.min(1, position / 960, (totalSamples - position) / 960);
          samples[index] = Math.sin(2 * Math.PI * NOTE_FREQUENCY * position / SAMPLE_RATE) * 0.22 * envelope;
        }
        await core.kernel.router.process(session, "audio.out.speaker", { samples, sampleRate: SAMPLE_RATE, category: "media" });
      }
      if (!disposed && !stopRequested) setStatus("Готово: Ля 440 Гц, 1 секунда через системный аудиомаршрут.", "success");
    } catch (error) {
      setStatus("Аудиовывод отклонён системным маршрутом: " + (error.code || error.message || error), "error");
    } finally {
      playing = false;
      playButton.textContent = "Воспроизвести ноту";
      playButton.disabled = !permissionGranted;
      requestButton.disabled = false;
    }
  }

  requestButton.addEventListener("click", requestPermission);
  playButton.addEventListener("click", playTone);
  await refreshPermission();
  const permissionTimer = setInterval(() => { void refreshPermission(); }, 600);

  return () => {
    disposed = true;
    clearInterval(permissionTimer);
    stopRequested = true;
    root.replaceChildren();
  };
}
