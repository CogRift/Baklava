/**
 * Whether the signed package manifest exposes a desktop shortcut.
 * This flag is independent of `manifest.icon` (the asset) and `main.screen`
 * (whether the launch Activity is a visual screen).
 */
export function hasDesktopIcon(record) {
  return record?.desktop !== false;
}

/** A launcher target must have an explicit, screen-bearing main Activity. */
export function hasMainActivity(record) {
  return Array.isArray(record?.activities) && record.activities.some(activity =>
    activity && activity.id === "main" && activity.screen === true
  );
}
