export function createCoreScreenrecordApp(ctx) {
  return { id: 'core-screenrecord', name: 'Плитка записи экрана', hidden: true, tiles: [
    {
      id: 'screen_record',
      label: 'Запись экрана',
      icon: 'videocam',
      launchApp: true,
      appId: 'screenrecord',
    }
  ]};
}
