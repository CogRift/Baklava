import { createGroup, createValue, createAction, createNote, formatBytes } from '../controls.js';
export function renderPage(ctx, root) {
  const storage = createGroup(root, 'Хранилище Baklava');
  const filesystemBytes = ctx.fs?.getBytes?.() || 0;
  let localBytes = 0;
  try {
    for (let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i);
      localBytes += (key?.length || 0) * 2 + (localStorage.getItem(key)?.length || 0) * 2;
    }
  } catch {}
  createValue(storage, 'Виртуальная файловая система', formatBytes(filesystemBytes));
  createValue(storage, 'Настройки и данные браузера', formatBytes(localBytes));
  createValue(storage, 'Установленные приложения', String(Object.keys(ctx.fs?.getApps?.() || {}).length));
  const actions = createGroup(root, 'Очистка данных');
  createAction(actions, 'История загрузок', 'Удалить только список загрузок Baklava', 'Очистить список', () => {
    if (!confirm('Удалить список загрузок?')) return;
    try { localStorage.removeItem('downloads_list'); } catch {}
    root.dispatchEvent(new CustomEvent('settings-storage-refresh', { bubbles:true }));
  }, { danger:true });
  createNote(root, 'Очищаются только данные Baklava. Данные браузера, файлы компьютера и данные других сайтов не затрагиваются.', 'info');
}
