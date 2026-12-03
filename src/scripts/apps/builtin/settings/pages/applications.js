import { createGroup, createNote } from '../controls.js';
export function renderPage(ctx, root) {
  const group = createGroup(root, 'Установленные приложения', 'Запуск и состояние приложений Baklava');
  const apps = [...ctx.state.installedApps.values()].filter(app => !app.hidden);
  apps.forEach(app => {
    const row = document.createElement('div');
    row.className = 'settings-row settings-app-row';
    const copy = document.createElement('div');
    copy.className = 'settings-row-copy';
    const title = document.createElement('div');
    title.className = 'settings-row-title';
    title.textContent = app.name;
    const desc = document.createElement('div');
    desc.className = 'settings-row-description';
    desc.textContent = app.isUserInstalled ? 'Пользовательское приложение' : (app.createWindow ? 'Готово к запуску' : 'Загружается по требованию');
    copy.append(title, desc);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'button button-secondary';
    open.textContent = 'Открыть';
    open.addEventListener('click', () => ctx.focusOrCreate(app.id));
    row.append(copy, open);
    group.appendChild(row);
  });
  const errors = [...(ctx.appErrors?.entries?.() || [])];
  if (errors.length) {
    const failed = createGroup(root, 'Приложения с ошибками');
    errors.forEach(([id, error]) => {
      const row = document.createElement('div');
      row.className = 'settings-row';
      const text = document.createElement('div');
      text.className = 'settings-row-copy';
      const title = document.createElement('div');
      title.className = 'settings-row-title';
      title.textContent = id;
      const desc = document.createElement('div');
      desc.className = 'settings-row-description';
      desc.textContent = error.message;
      text.append(title, desc);
      row.appendChild(text);
      failed.appendChild(row);
    });
  }
  createNote(root, 'Приложения загружаются по требованию. Ошибка отдельного приложения не должна блокировать рабочий стол или остальные разделы.', 'info');
}
