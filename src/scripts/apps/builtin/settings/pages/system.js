import { createGroup, createValue, createAction, createNote, formatBytes } from '../controls.js';
export function renderPage(ctx, root) {
  const about = createGroup(root, 'О системе');
  createValue(about, 'Название', 'Baklava Web OS');
  createValue(about, 'Версия', '1.0.0');
  createValue(about, 'Среда', location.protocol === 'file:' ? 'Standalone HTML' : 'ES Modules');
  createValue(about, 'Ядро', window.BaklavaKernel?.phase || 'Загрузка');
  createValue(about, 'Пользовательские данные', formatBytes(ctx.fs?.getBytes?.() || 0));
  const modules = createGroup(root, 'Состояние модулей');
  const report = window.BaklavaDiagnostics?.modules || window.BaklavaKernel?.getModuleReport?.() || [];
  if (!report.length) createNote(modules, 'Отчёт о модулях пока недоступен');
  report.forEach(item => {
    const row = document.createElement('div');
    row.className = 'settings-row settings-module-row';
    const copy = document.createElement('div');
    copy.className = 'settings-row-copy';
    const name = document.createElement('div');
    name.className = 'settings-row-title';
    name.textContent = item.id;
    const state = document.createElement('div');
    state.className = 'settings-row-description';
    state.textContent = item.state + (item.error ? ' — ' + item.error : '');
    copy.append(name, state);
    const badge = document.createElement('span');
    badge.className = 'settings-state-badge settings-state-' + item.state;
    badge.textContent = item.state === 'ready' ? 'Готов' : item.state === 'skipped' ? 'Пропущен' : item.state === 'failed' ? 'Ошибка' : 'Ожидание';
    row.append(copy, badge);
    modules.appendChild(row);
  });
  const failures = window.BaklavaDiagnostics?.errors || [];
  if (failures.length) {
    const errors = createGroup(root, 'Диагностика ошибок');
    failures.forEach(failure => {
      const row = document.createElement('div');
      row.className = 'settings-row settings-module-row';
      const copy = document.createElement('div');
      copy.className = 'settings-row-copy';
      const title = document.createElement('div');
      title.className = 'settings-row-title';
      title.textContent = failure.id + ' / ' + failure.stage;
      const description = document.createElement('div');
      description.className = 'settings-row-description';
      description.textContent = failure.message;
      copy.append(title, description);
      row.appendChild(copy);
      errors.appendChild(row);
    });
  }
  const maintenance = createGroup(root, 'Обслуживание');
  createAction(maintenance, 'Перезапустить интерфейс', 'Повторно загрузить оболочку и системные модули', 'Перезапустить', () => location.reload());
  createAction(maintenance, 'Сбросить настройки Baklava', 'Сбросить тему, палитру и пользовательские параметры. Приложения и список загрузок сохранятся.', 'Сбросить настройки', () => {
    if (!confirm('Сбросить настройки Baklava?')) return;
    ['android16-theme','accent','wallpaper','brightness','baklava-system-preferences','notifications-enabled'].forEach(key => localStorage.removeItem(key));
    location.reload();
  }, { danger:true });
  createNote(root, 'Ошибки необязательных модулей отображаются здесь и не должны останавливать загрузку всей системы.', 'info');
}
