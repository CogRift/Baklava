import { createGroup, createToggle, createRange, createNote, persistPreferences } from '../controls.js';
export function renderPage(ctx, root) {
  const prefs = ctx.state.systemPreferences;
  const visuals = createGroup(root, 'Отображение');
  createToggle(visuals, 'Повышенный контраст', 'Усилить различимость границ и текста', prefs.highContrast ?? false, value => {
    prefs.highContrast = value;
    document.documentElement.classList.toggle('high-contrast', value);
    persistPreferences(ctx);
  });
  createRange(visuals, 'Размер текста', 'Масштаб текста в интерфейсе', prefs.textScale ?? 100, 90, 140, value => {
    prefs.textScale = value;
    document.documentElement.style.setProperty('--text-scale', value / 100);
    persistPreferences(ctx);
  });
  const motion = createGroup(root, 'Движение');
  createToggle(motion, 'Уменьшить движение', 'Сократить анимации и переходы', prefs.reducedMotion ?? false, value => {
    prefs.reducedMotion = value;
    document.documentElement.classList.toggle('reduced-motion', value);
    persistPreferences(ctx);
  });
  createNote(root, 'Системные настройки доступности устройства остаются под управлением операционной системы.', 'info');
}
