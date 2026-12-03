export const APP_PERMISSION_CATALOG = Object.freeze([
  Object.freeze({
    id: "device.location",
    category: "device",
    label: { ru: "Геолокация", en: "Location" },
    description: {
      ru: "Доступ к данным о местоположении устройства.",
      en: "Access device location data."
    },
    managed: true,
    scoped: false,
    mockable: true,
    mockIds: ["location.city-center", "location.coast", "location.null-island"]
  }),
  Object.freeze({
    id: "device.camera",
    category: "device",
    label: { ru: "Камера", en: "Camera" },
    description: {
      ru: "Получение изображения с камеры устройства.",
      en: "Capture images from the device camera."
    },
    managed: true,
    scoped: false,
    mockable: true,
    mockIds: ["camera.color-bars", "camera.black-frame", "camera.checkerboard"]
  }),
  Object.freeze({
    id: "audio.out.speaker",
    category: "media",
    label: { ru: "Вывод звука", en: "Audio output" },
    description: {
      ru: "Воспроизведение звука через системный аудиовыход.",
      en: "Play audio through the system output."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "files.user.read",
    category: "files",
    label: { ru: "Чтение данных приложения", en: "Read app data" },
    description: {
      ru: "Чтение файлов только в собственном хранилище приложения.",
      en: "Read files only inside this application's private data store."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "files.user.write",
    category: "files",
    label: { ru: "Изменение данных приложения", en: "Write app data" },
    description: {
      ru: "Создание, изменение и удаление файлов только в собственном хранилище приложения.",
      en: "Create, modify and delete files only inside this application's private data store."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "fs.io.transform",
    category: "files",
    label: { ru: "Преобразование файлов", en: "File transformation" },
    description: {
      ru: "Передача данных обработчику преобразования файлов через защищённый маршрут.",
      en: "Send data to a file transformation handler through the protected route."
    },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "ui.design",
    category: "interface",
    label: { ru: "Обработка интерфейса", en: "Interface processing" },
    description: {
      ru: "Подключение обработчика к маршруту оформления интерфейса.",
      en: "Attach a handler to the interface design route."
    },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "network.egress",
    category: "network",
    label: { ru: "Исходящие сетевые запросы", en: "Outgoing network requests" },
    description: {
      ru: "Подключение только к указанному HTTPS-домену и разрешённым HTTP-методам.",
      en: "Connect only to the specified HTTPS origin and allowed HTTP methods."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "system.app-manager",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Управление приложениями", en: "Application management" },
    description: { ru: "Установка, обновление, перенос и удаление приложений через системный менеджер.", en: "Install, update, move and remove applications through the system manager." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.permissions",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Центр разрешений", en: "Permission Center" },
    description: { ru: "Просмотр и изменение разрешений приложений и системных компонентов.", en: "View and change permissions for applications and system components." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.network",
    privAppOnly: true,
    category: "network",
    dangerous: false,
    label: { ru: "Сетевой системный сервис", en: "System network service" },
    description: { ru: "Управление системным сетевым маршрутом и его обработчиками.", en: "Manage the system network route and its handlers." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.cache",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Системный кэш", en: "System cache" },
    description: { ru: "Доступ к операциям системного кэша.", en: "Access system cache operations." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.localization",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Системная локализация", en: "System localization" },
    description: { ru: "Чтение и изменение системного языка.", en: "Read and change the system locale." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.window-manager",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Управление окнами", en: "Window management" },
    description: { ru: "Создание, изменение и управление системными окнами.", en: "Create and manage system windows." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.ui-design",
    privAppOnly: true,
    category: "interface",
    dangerous: false,
    label: { ru: "Управление оформлением", en: "UI design control" },
    description: { ru: "Изменение системной темы и визуальных эффектов.", en: "Change the system theme and visual effects." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.dynarouter.read",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Чтение Router", en: "Read Router graph" },
    description: { ru: "Чтение графа и состояния системного Router.", en: "Read the system Router graph and state." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.dynarouter.edit",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Изменение Router", en: "Edit Router graph" },
    description: { ru: "Регистрация исполняемых нод и изменение графа Router.", en: "Register executable nodes and modify the Router graph." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.root.console",
    privAppOnly: true,
    category: "dangerous",
    dangerous: true,
    label: { ru: "Root JS console", en: "Root JavaScript console" },
    description: { ru: "Критически опасный доступ к привилегированной JS-консоли без изоляции. Разрешайте только доверенным системным приложениям.", en: "Critical access to a privileged JavaScript console without isolation. Grant only to trusted system applications." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.execution.unsandboxed",
    privAppOnly: true,
    category: "dangerous",
    dangerous: true,
    label: { ru: "Исполнение без песочницы", en: "Unsandboxed execution" },
    description: { ru: "Критически опасное выполнение кода вне изоляции приложения. Даёт коду доступ к контексту главного процесса.", en: "Critical execution outside application isolation. Gives code access to the host process context." },
    managed: true,
    scoped: false
  }),

  Object.freeze({
    id: "system-api.kernel.modules.install",
    systemOnly: true,
    label: "Install Kernel modules",
    description: "Trusted Kernel module lifecycle operation",
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.kernel.modules.manage",
    systemOnly: true,
    label: "Manage Kernel modules",
    description: "Trusted Kernel module lifecycle operation",
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.extensions.install",
    systemOnly: true,
    category: "system",
    label: { ru: "Установка системных расширений", en: "Install system extensions" },
    description: { ru: "Установка подписанных системных расширений.", en: "Install signed system extensions." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.extensions.manage",
    systemOnly: true,
    category: "system",
    label: { ru: "Управление системными расширениями", en: "Manage system extensions" },
    description: { ru: "Включение, отключение, удаление и откат системных расширений.", en: "Enable, disable, uninstall and roll back system extensions." },
    managed: true,
    scoped: false
  }),

  Object.freeze({
    id: "system-api.publishers.manage",
    systemOnly: true,
    category: "system",
    label: { ru: "Доверие к издателям", en: "Manage publisher trust" },
    description: {
      ru: "Регистрация, отзыв и ротация ключей издателей системных модулей и приложений.",
      en: "Enroll, revoke and rotate publisher keys for system extensions and applications."
    },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.migrations.manage",
    systemOnly: true,
    category: "system",
    label: { ru: "Управление миграциями", en: "Manage schema migrations" },
    description: { ru: "Регистрация и запуск подписанных миграций схемы системных корней.", en: "Register and run signed schema migrations for system roots." },
    managed: true,
    scoped: false
  }),
]);

export const APP_PERMISSION_IDS = Object.freeze(
  APP_PERMISSION_CATALOG.filter(item =>
    item.managed && item.systemOnly !== true && item.privAppOnly !== true
  ).map(item => item.id)
);

export const PRIV_APP_PERMISSION_IDS = Object.freeze(
  APP_PERMISSION_CATALOG.filter(item => item.managed && item.privAppOnly === true).map(item => item.id)
);

export const REQUESTABLE_PERMISSION_IDS = Object.freeze([
  ...APP_PERMISSION_IDS,
  ...PRIV_APP_PERMISSION_IDS
]);

export function findAppPermission(id) {
  return APP_PERMISSION_CATALOG.find(item => item.id === id) || null;
}
