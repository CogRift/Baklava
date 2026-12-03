export function createCoreScreenshotApp(ctx) {
  return { id: 'core-screenshot', name: 'Плитка скриншота', hidden: true, tiles: [
    {
      id: 'screenshot',
      label: 'Скриншот',
      icon: 'camera_alt',
      launchApp: true,
      appId: 'screenshot',
    }
  ]};
}
