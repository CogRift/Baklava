import { createGroup, createRange, createToggle, createAction, createSelect, createValue, persistPreferences, persistValue } from '../controls.js';
function setTheme(ctx, dark) {
  ctx.state.theme = dark ? 'dark' : 'light';
  document.body.classList.toggle('dark-theme', dark);
  persistValue('android16-theme', ctx.state.theme);
  ctx.applyWallpaper?.();
  ctx.applyAccentColor?.(ctx.state.accentColor);
}
export function renderPage(ctx, root) {
  const prefs = ctx.state.systemPreferences;
  const brightness = createGroup(root, 'Яркость и масштаб');
  createRange(brightness, 'Яркость интерфейса', 'Изменяет затемнение рабочего пространства Baklava', ctx.state.brightness ?? 80, 10, 100, value => {
    ctx.state.brightness = value;
    persistValue('brightness', value);
    const overlay = document.getElementById('brightness-overlay');
    if (overlay) overlay.style.opacity = String((100 - value) / 100 * 0.6);
  });
  createSelect(brightness, 'Масштаб интерфейса', 'Изменяет масштаб текста и основных компонентов', String(prefs.displayScale ?? 100), [
    { value:'90', label:'Компактный — 90%' }, { value:'100', label:'Стандартный — 100%' }, { value:'110', label:'Увеличенный — 110%' }, { value:'125', label:'Крупный — 125%' }
  ], value => { prefs.displayScale = Number(value); persistPreferences(ctx); document.documentElement.style.setProperty('--ui-scale', value / 100); });
  const appearance = createGroup(root, 'Оформление');
  createToggle(appearance, 'Тёмная тема', 'Использовать тёмную палитру интерфейса', document.body.classList.contains('dark-theme'), value => setTheme(ctx, value));
  const wallpaperRow = document.createElement('div');
  wallpaperRow.className = 'settings-choice-grid';
  [{id:'grad1',label:'Лиловый градиент'},{id:'grad2',label:'Холодный градиент'}].forEach(wallpaper => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-choice';
    button.classList.toggle('selected', ctx.state.wallpaper === wallpaper.id);
    button.textContent = wallpaper.label;
    button.addEventListener('click', () => {
      ctx.state.wallpaper = wallpaper.id;
      persistValue('wallpaper', wallpaper.id);
      ctx.applyWallpaper?.();
      wallpaperRow.querySelectorAll('.settings-choice').forEach(el => el.classList.toggle('selected', el === button));
    });
    wallpaperRow.appendChild(button);
  });
  appearance.appendChild(wallpaperRow);
  createAction(appearance, 'Акцентный цвет', 'Цвет кнопок, переключателей и выделения', 'Выбрать цвет', () => ctx.focusOrCreate('accent'));
  createValue(appearance, 'Текущий акцент', ctx.state.accentColor);
}
