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
  APP_PERMISSION_CATALOG.filter(item => item.managed && item.systemOnly !== true).map(item => item.id)
);

export function findAppPermission(id) {
  return APP_PERMISSION_CATALOG.find(item => item.id === id) || null;
}
