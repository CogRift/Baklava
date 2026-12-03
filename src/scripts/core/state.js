function safeRead(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function safeString(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; }
  catch { return fallback; }
}

function readSystemPreferences() {
  const stored = safeRead('baklava-system-preferences', {});
  const source = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const preferences = {
    displayScale: Number(source.displayScale ?? 100),
    reducedMotion: Boolean(source.reducedMotion ?? false),
    highContrast: Boolean(source.highContrast ?? false),
    textScale: Number(source.textScale ?? 100)
  };

  if (!Number.isFinite(preferences.displayScale)) preferences.displayScale = 100;
  if (!Number.isFinite(preferences.textScale)) preferences.textScale = 100;

  try {
    localStorage.setItem('baklava-system-preferences', JSON.stringify(preferences));
  } catch {}
  return preferences;
}

export function createInitialState() {
  const savedTiles = safeRead('tiles', null);
  const savedMap = safeRead('appTilesMap', []);

  return {
    theme: safeString('android16-theme', 'light'),
    notificationsEnabled: safeRead('notifications-enabled', true) !== false,
    accentColor: safeString('accent', '#6750A4'),
    wallpaper: safeString('wallpaper', 'grad1'),
    brightness: Number(safeRead('brightness', 80)),
    windows: new Map(),
    nextZIndex: 100,
    tiles: Array.isArray(savedTiles) ? savedTiles : [
      { id: 'theme_toggle', label: 'Тёмная тема', icon: 'dark_mode', active: false, width: 'normal' },
      { id: 'dnd', label: 'Не беспокоить', icon: 'do_not_disturb_on', active: false, width: 'normal' }
    ],
    installedApps: new Map(),
    widgets: new Map(),
    widgetInstances: new Map(),
    notifications: [],
    appTilesMap: new Map(Array.isArray(savedMap) ? savedMap : []),
    settings: safeRead('baklava-settings', {}),
    systemPreferences: readSystemPreferences()
  };
}
