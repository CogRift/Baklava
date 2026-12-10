import { ensureSystemPermissions } from "../../modules/system-permissions.js";

const node = (component, props = {}, children = []) => ({ kind: "component", component, props, children });
const Column = children => node("Column", { className: "volume-panel" }, children);
const Row = (className, children) => node("Row", { className }, children);
const Card = (title, subtitle, body, children = []) => node("Card", { title, subtitle, body }, children);
const Text = value => node("Text", { value, size: "body", tone: "normal" });
const VerticalSlider = (label, fieldKey, value) =>
  node("VerticalSlider", { label, fieldKey, value, min: 0, max: 1, step: 0.01, showLabel: false });

export async function mountVolumePanel(root, { core, session }) {
  if (session?.appId !== "com.system.volume") {
    throw Object.assign(new Error("Volume panel must run as a trusted system activity"), { code: "EACCES" });
  }
  await ensureSystemPermissions(core, session, ["ui.design", "system.localization"]);
  let disposed = false;
  let snapshot = { channels: { media: 1, notification: 1, alarm: 1 }, applications: [] };
  let refreshPromise = null;

  async function call(request) {
    return core.kernel.router.process(session, "system.audio-mixer", request);
  }

  async function render() {
    if (disposed) return;
    const channelLabels = { media: "Медиа", notification: "Уведомления", alarm: "Будильник" };
    const channelCards = Object.entries(channelLabels).map(([id, label]) => Card(
      label, Math.round((snapshot.channels?.[id] ?? 1) * 100) + "%", "",
      [VerticalSlider(label + " громкость", "audio-channel:" + id, snapshot.channels?.[id] ?? 1)]
    ));
    const appCards = (snapshot.applications || []).map(item => Card(
      item.appId,
      "Активно ещё " + Math.ceil(item.remainingMs / 1000) + " с",
      "",
      [VerticalSlider("Громкость " + item.appId, "audio-app:" + item.appId, item.volume)]
    ));
    const tree = Column([
      node("TopAppBar", { title: "Громкость" }),
      Text("Общая громкость каналов"),
      node("Row", { className: "volume-panel-channels" }, channelCards),
      Text("Медиа приложений"),
      ...(appCards.length ? appCards : [Card("Нет активных медиапотоков", "", "Здесь появятся приложения, воспроизводившие медиа за последнюю минуту.")])
    ]);
    if (root.ownerDocument.activeElement?.type === "range") return;
    await core.design.render(tree, root, session);
  }

  async function refresh() {
    if (disposed || refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      snapshot = await call({ action: "snapshot" });
      await render();
    })();
    try { await refreshPromise; }
    finally { refreshPromise = null; }
  }

  const onChange = event => {
    const key = String(event.detail?.fieldKey || "");
    const value = Number(event.detail?.value);
    if (!Number.isFinite(value)) return;
    if (key.startsWith("audio-channel:")) {
      void call({ action: "set-channel-volume", category: key.slice(14), volume: value })
        .then(refresh).catch(error => console.error("Audio channel volume update failed", error));
    } else if (key.startsWith("audio-app:")) {
      void call({ action: "set-app-volume", appId: key.slice(10), volume: value })
        .then(refresh).catch(error => console.error("Application volume update failed", error));
    }
  };
  root.addEventListener("baklava:design-change", onChange);
  root.addEventListener("focusout", () => { void refresh().catch(error => console.error("Audio mixer refresh failed", error)); });
  await refresh();
  const timer = setInterval(() => { void refresh().catch(error => console.error("Audio mixer refresh failed", error)); }, 1000);
  return () => {
    disposed = true;
    clearInterval(timer);
    root.removeEventListener("baklava:design-change", onChange);
  };
}
