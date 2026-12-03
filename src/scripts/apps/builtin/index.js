export function createBuiltinApps(ctx) {
  const preferredSizes = {
    settings: { width: 1040, height: 720 }, downloads: { width: 760, height: 560 },
    accent: { width: 620, height: 620 }, calculator: { width: 360, height: 560 },
    clock: { width: 460, height: 340 }, screenshot: { width: 560, height: 380 },
    screenrecord: { width: 620, height: 480 }
  };
  const lazy = (id, name, icon, loader) => ({
    id, name, icon, hidden: false, isBuiltin: true,
    preferredSize: preferredSizes[id] || { width: 720, height: 520 },
    load: async () => loader(ctx)
  });
  const system = (id, name, icon, loader) => ({
    id, name, icon, hidden: true, isBuiltin: true,
    load: async () => loader(ctx)
  });
  return [
    system('desktop', 'Рабочий стол', 'grid_view', async c => (await import('./home.js')).createHomeApp(c)),
    lazy('downloads', 'Загрузки', 'download', async c => (await import('./downloads.js')).createDownloadsApp(c)),
    lazy('accent', 'Цвета', 'palette', async c => (await import('./accent.js')).createAccentApp(c)),
    lazy('settings', 'Настройки', 'settings', async c => (await import('./settings.js')).createSettingsApp(c)),
    lazy('calculator', 'Калькулятор', 'calculate', async c => (await import('./calculator.js')).createCalculatorApp(c)),
    lazy('clock', 'Часы', 'schedule', async c => (await import('./clock.js')).createClockApp(c)),
    system('core-theme', 'Тема', 'dark_mode', async c => (await import('./core-theme.js')).createCoreThemeApp(c)),
    system('core-dnd', 'Не беспокоить', 'do_not_disturb_on', async c => (await import('./core-dnd.js')).createCoreDndApp(c)),
    system('core-flashlight', 'Фонарик', 'flashlight_on', async c => (await import('./core-flashlight.js')).createCoreFlashlightApp(c)),
    system('core-location', 'Геолокация', 'location_on', async c => (await import('./core-location.js')).createCoreLocationApp(c)),
    system('core-screenshot', 'Плитка скриншота', 'photo_camera', async c => (await import('./core-screenshot.js')).createCoreScreenshotApp(c)),
    system('core-screenrecord', 'Плитка записи экрана', 'videocam', async c => (await import('./core-screenrecord.js')).createCoreScreenrecordApp(c)),
    system('screenshot', 'Скриншот', 'photo_camera', async c => (await import('./screenshot.js')).createScreenshotApp(c)),
    system('screenrecord', 'Запись экрана', 'screen_record', async c => (await import('./screenrecord.js')).createScreenrecordApp(c))
  ];
}
