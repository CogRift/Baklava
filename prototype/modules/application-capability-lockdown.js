// This function is serialized into the opaque-origin application document and
// also runs inside every application-owned Worker before importing app code.
// Keep it self-contained: it is executed in a realm with no trusted closures.
export function applyApplicationCapabilityLockdown(target = globalThis) {
  const deny = (object, name) => {
    if (!object) return;
    try {
      Object.defineProperty(object, name, {
        configurable: false,
        enumerable: false,
        get() { return undefined; },
        set() {
          throw new TypeError("Native capability is disabled; use a granted Baklava Kernel API: " + name);
        }
      });
    } catch {
      try { object[name] = undefined; } catch {}
    }
  };
  for (const name of [
    "OfflineAudioContext", "AudioWorkletNode",
    "HTMLAudioElement", "SpeechSynthesisUtterance", "speechSynthesis",
    "MediaStream", "MediaStreamTrack", "MediaRecorder", "MediaSource",
    "RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel",
    "fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "WebTransport",
    "Worker", "SharedWorker", "ServiceWorker", "importScripts", "BroadcastChannel", "eval", "Function",
    "showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker", "chooseFileSystemEntries",
    "indexedDB", "caches", "localStorage", "sessionStorage", "Notification", "open",
    "alert", "confirm", "prompt", "print"
  ]) deny(target, name);
  for (const name of [
    "mediaDevices", "geolocation", "bluetooth", "usb", "serial", "hid", "clipboard",
    "credentials", "wakeLock", "serviceWorker", "storage", "locks", "sendBeacon",
    "requestMIDIAccess", "getBattery", "share", "registerProtocolHandler", "vibrate"
  ]) deny(target.navigator, name);
  return true;
}

export function applyApplicationWorkerCapabilityLockdown(target = globalThis, baseLockdown = applyApplicationCapabilityLockdown) {
  baseLockdown(target);
  for (const name of ["AudioContext", "webkitAudioContext", "Audio", "HTMLAudioElement"]) {
    try {
      Object.defineProperty(target, name, {
        configurable: false, enumerable: false,
        get() { return undefined; },
        set() { throw new TypeError("Native audio output is unavailable in application Workers"); }
      });
    } catch { try { target[name] = undefined; } catch {} }
  }
  return true;
}

// Inline serialization is needed because an application iframe is opaque-origin.
export const APPLICATION_CAPABILITY_LOCKDOWN_SCRIPT =
  "(" + applyApplicationCapabilityLockdown.toString() + ")(globalThis);";
