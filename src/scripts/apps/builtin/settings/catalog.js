export const settingsCategories = [
  {
    id: 'display',
    label: 'Экран и оформление',
    icon: 'display_settings',
    group: 'Оформление',
    description: 'Яркость, масштаб, тема и фон Baklava',
    keywords: 'яркость тема обои акцент цвет масштаб'
  },
  {
    id: 'accessibility',
    label: 'Специальные возможности',
    icon: 'accessibility_new',
    group: 'Оформление',
    description: 'Контраст, размер текста и движение интерфейса',
    keywords: 'контраст движение шрифт интерфейс доступность'
  },
  {
    id: 'apps',
    label: 'Приложения',
    icon: 'apps',
    group: 'Управление',
    description: 'Установленные приложения и состояние их загрузки',
    keywords: 'установленные приложения запуск модули'
  },
  {
    id: 'notifications',
    label: 'Уведомления',
    icon: 'notifications',
    group: 'Система',
    description: 'Уведомления Baklava и режим «Не беспокоить»',
    keywords: 'не беспокоить уведомления'
  },
  {
    id: 'storage',
    label: 'Хранилище',
    icon: 'database',
    group: 'Данные',
    description: 'Данные Baklava и управление локальным хранилищем',
    keywords: 'место данные экспорт резервная копия память'
  },
  {
    id: 'system',
    label: 'О системе',
    icon: 'settings_suggest',
    group: 'Система',
    description: 'Версия, состояние модулей, ошибки и обслуживание',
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
