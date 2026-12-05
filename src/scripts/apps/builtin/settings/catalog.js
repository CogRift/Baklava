export const settingsCategories = [
  {
    id: 'display',
    label: 'Экран и оформление',
    icon: 'display_settings',
    group: 'Оформление',
    keywords: 'яркость тема обои акцент цвет масштаб'
  },
  {
    id: 'accessibility',
    label: 'Специальные возможности',
    icon: 'accessibility_new',
    group: 'Оформление',
    keywords: 'контраст движение шрифт интерфейс доступность'
  },
  {
    id: 'apps',
    label: 'Приложения',
    icon: 'apps',
    group: 'Управление',
    keywords: 'установленные приложения запуск модули'
  },
  {
    id: 'notifications',
    label: 'Уведомления',
    icon: 'notifications',
    group: 'Система',
    keywords: 'не беспокоить уведомления'
  },
  {
    id: 'storage',
    label: 'Хранилище',
    icon: 'database',
    group: 'Данные',
    keywords: 'место данные экспорт резервная копия память'
  },
  {
    id: 'system',
    label: 'О системе',
    icon: 'settings_suggest',
    group: 'Система',
    keywords: 'версия состояние модули ошибки сброс диагностика'
  }
];

const pages = {
  display: () => import('./pages/display.js'),
  accessibility: () => import('./pages/accessibility.js'),
  apps: () => import('./pages/applications.js'),
  notifications: () => import('./pages/notifications.js'),
  storage: () => import('./pages/storage.js'),
  system: () => import('./pages/system.js')
};

export function loadSettingsPage(id) {
  const loader = pages[id];
  if (!loader) return Promise.reject(new Error('Раздел настроек не найден: ' + id));
  return loader();
}
