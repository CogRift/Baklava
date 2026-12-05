export const APP_PERMISSION_CATALOG = Object.freeze([
  Object.freeze({
    id: "input.events",
    category: "interface",
    dangerous: true,
    requiresExplicitConsent: true,
    label: { ru: "Системный ввод и касания", en: "System input and touch events" },
    description: {
      ru: "Доступ к глобальному потоку указателя: мышь, касания, свайпы, жесты и колесо. Требует отдельного подтверждения пользователя; не выдаётся профилем установки или системным bootstrap.",
      en: "Access to the global pointer stream: mouse, touch, swipes, gestures and wheel. Requires explicit user approval; installation profiles and system bootstrap cannot grant it."
    },
    managed: true,
    scoped: false
  }),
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
    id: "process.memory.grow",
    category: "resources",
    label: { ru: "Дополнительная память", en: "Additional process memory" },
    description: {
      ru: "Разрешение процессу увеличить собственный лимит управляемой памяти.",
      en: "Allow the process to increase its managed memory quota."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "process.detached.multiple",
    category: "resources",
    dangerous: true,
    label: { ru: "Несколько независимых процессов", en: "Multiple independent processes" },
    description: {
      ru: "Разрешает приложению запускать более одного независимого процесса. Такие процессы продолжают работать после закрытия процесса, который их запустил.",
      en: "Allows the application to run more than one independent process. These processes continue running after the process that launched them closes."
    },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "audio.out.speaker",
    category: "media",
    label: { ru: "Вывод звука", en: "Audio output" },
    description: {
      ru: "Воспроизведение звука через системный аудиомикшер с категорией и индивидуальной громкостью приложения.",
      en: "Play audio through the system mixer with category and per-app volume controls."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "audio.out.notification",
    category: "media",
    label: { ru: "Звуковые уведомления", en: "Audio notifications" },
    description: {
      ru: "Вывод звуков уведомлений через отдельный системный канал.",
      en: "Output notification sounds through the dedicated system channel."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "audio.out.alarm",
    category: "media",
    label: { ru: "Звуковые будильники", en: "Audio alarms" },
    description: {
      ru: "Вывод сигналов будильника через отдельный системный канал.",
      en: "Output alarm sounds through the dedicated system channel."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "audio.fx.process",
    category: "media",
    label: { ru: "Обработка аудиосигнала", en: "Audio signal processing" },
    description: {
      ru: "Передача аудиобуферов системному DSP-маршруту. Не предоставляет прямого доступа к аудиоустройству.",
      en: "Send audio buffers through the system DSP route. Does not grant direct access to an audio device."
    },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "files.user.read",
    category: "files",
    label: { ru: "Собственные данные приложения (совместимость)", en: "App-owned data (compatibility)" },
    description: {
      ru: "Устаревший идентификатор совместимости. Собственные данные приложения доступны по его UID/app namespace без запроса разрешения; этот scope не открывает домашнюю папку или другие приложения.",
      en: "Legacy compatibility identifier. An app's own data is available through its UID/app namespace without a permission prompt; this scope does not expose home or other apps."
    },
    managed: true,
    scoped: true,
    deprecated: true
  }),
  Object.freeze({
    id: "files.user.write",
    category: "files",
    label: { ru: "Собственные данные приложения (совместимость)", en: "App-owned data (compatibility)" },
    description: {
      ru: "Устаревший идентификатор совместимости. Собственные данные приложения доступны по его UID/app namespace без запроса разрешения; этот scope не открывает домашнюю папку или другие приложения.",
      en: "Legacy compatibility identifier. An app's own data is available through its UID/app namespace without a permission prompt; this scope does not expose home or other apps."
    },
    managed: true,
    scoped: true,
    deprecated: true
  }),
  Object.freeze({
    id: "files.home.read",
    category: "files",
    label: { ru: "Чтение личных файлов", en: "Read personal files" },
    description: {
      ru: "Чтение пользовательских файлов в домашней папке. Данные приложений и системные разделы не включены.",
      en: "Read user files in the home folder. Application data and system mounts are excluded."
    },
    managed: true,
    scoped: true
  }),
  Object.freeze({
    id: "files.home.write",
    category: "files",
    label: { ru: "Изменение личных файлов", en: "Modify personal files" },
    description: {
      ru: "Создание, изменение, переименование и удаление пользовательских файлов в домашней папке.",
      en: "Create, modify, rename and delete user files in the home folder."
    },
    managed: true,
    scoped: true,
    dangerous: true
  }),
  Object.freeze({
    id: "files.app.read",
    category: "files",
    label: { ru: "Чтение данных другого приложения", en: "Read another app's data" },
    description: {
      ru: "Чтение данных только одного приложения, выбранного пользователем в точном запросе разрешения.",
      en: "Read data from only one application selected in the exact permission request."
    },
    managed: true,
    scoped: true,
    dangerous: true
  }),
  Object.freeze({
    id: "files.app.write",
    category: "files",
    label: { ru: "Изменение данных другого приложения", en: "Modify another app's data" },
    description: {
      ru: "Изменение данных только одного приложения, выбранного пользователем в точном запросе разрешения.",
      en: "Modify data belonging to only one application selected in the exact permission request."
    },
    managed: true,
    scoped: true,
    dangerous: true
  }),
  Object.freeze({
    id: "files.system.read",
    privAppOnly: true,
    category: "files",
    label: { ru: "Просмотр системной файловой системы", en: "Browse the system filesystem" },
    description: {
      ru: "Чтение файловой системы /. В подтверждённом Root-профиле доступ распространяется на все смонтированные пользовательские, системные, VDOM, временные и cache-каталоги без отдельных разрешений home/app.",
      en: "Read access to the / filesystem. In a confirmed Root profile this includes all mounted user, system, VDOM, temporary and cache paths without separate home/app grants."
    },
    managed: true,
    scoped: false,
    dangerous: true
  }),
  Object.freeze({
    id: "files.system.write",
    privAppOnly: true,
    category: "dangerous",
    label: { ru: "Изменение системных файлов (Root)", en: "Modify system files (Root)" },
    description: {
      ru: "Полный просмотр и изменение всех смонтированных путей VFS, включая домашние каталоги, данные приложений, системные разделы, VDOM и временные/cache-каталоги. Только для подтверждённого Root-профиля; внутренняя база безопасности и подписанные package blobs остаются отдельными защищёнными хранилищами.",
      en: "Full read and write access to all mounted VFS paths, including home directories, app data, system mounts, VDOM and temporary/cache paths. Confirmed Root profile only; the Kernel security store and signed package blobs remain separate protected stores."
    },
    managed: true,
    scoped: false,
    dangerous: true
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
    id: "application.screen.embed",
    category: "interface",
    label: { ru: "Встраивание экранов приложений", en: "Embed application screens" },
    description: {
      ru: "Разрешает встраивать конкретный опубликованный экран другого приложения в интерфейс этого приложения.",
      en: "Allows embedding one explicitly published screen from another application into this application's interface."
    },
    managed: true,
    scoped: true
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
    id: "network.configure",
    category: "network",
    label: { ru: "Настройка сетевой обработки приложения", en: "Configure application network middleware" },
    description: {
      ru: "Разрешает приложению добавлять и удалять собственные проверяемые обработчики общего системного HTTPS-конвейера. Не предоставляет прямого доступа к сетевому транспорту.",
      en: "Allows an application to add and remove its own validated handlers in the shared system HTTPS pipeline. It does not grant direct transport access."
    },
    managed: true,
    scoped: false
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
    id: "system.app-inventory.read",
    category: "system",
    dangerous: false,
    label: { ru: "Список приложений", en: "Application list" },
    description: {
      ru: "Чтение списка приложений и общедоступных метаданных. В запросе можно выбрать реальные или фиктивные данные; разрешение не даёт права управлять приложениями.",
      en: "Read application names and public metadata. The permission prompt lets the user choose real or mock data; it does not grant application-management powers."
    },
    managed: true,
    scoped: false,
    mockable: true,
    mockIds: ["apps.sample", "apps.development", "apps.empty"]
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
    id: "system.processes",
    privAppOnly: true,
    category: "system",
    dangerous: false,
    label: { ru: "Монитор процессов", en: "Process monitor" },
    description: { ru: "Просмотр системного списка процессов и агрегированных показателей ресурсов.", en: "Read the system process inventory and aggregated resource metrics." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.localization",
    category: "system",
    dangerous: false,
    label: { ru: "Системная локализация", en: "System localization" },
    description: { ru: "Чтение и изменение системного языка.", en: "Read and change the system locale." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system.default-apps",
    category: "system-api",
    label: { ru: "Приложения по умолчанию", en: "Default applications" },
    description: {
      ru: "Системная служба хранит выбранные пользователем приложения для системных ролей.",
      en: "System service stores user-selected applications for supported system roles."
    },
    managed: true,
    scoped: false,
    privAppOnly: true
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
    category: "system",
    dangerous: false,
    label: { ru: "Чтение Router", en: "Read Router graph" },
    description: { ru: "Чтение графа и состояния системного Router.", en: "Read the system Router graph and state." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.dynarouter.node.register",
    category: "system",
    dangerous: false,
    label: { ru: "Регистрация нод", en: "Toolbox node registration" },
    description: { ru: "Добавление объявленных узлов приложения в Toolbox редактора Router. Не даёт права изменять системный граф.", en: "Add declared application nodes to the Router editor toolbox. Does not grant permission to edit the system graph." },
    managed: true,
    scoped: false
  }),
  Object.freeze({
    id: "system-api.dynarouter.nodes.bulk-register",
    category: "system",
    dangerous: true,
    label: { ru: "Массовая регистрация нод", en: "Bulk toolbox registration" },
    description: { ru: "Разрешает зарегистрировать более 10 нод в Toolbox одним пакетом.", en: "Allows registering more than 10 Toolbox nodes in one batch." },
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
    id: "system.desktop",
    category: "system-api",
    label: { ru: "Управление рабочим столом", en: "Desktop management" },
    description: {
      ru: "Системная служба выбора подписанного приложения рабочего стола и сохранения его пользовательской раскладки.",
      en: "System service for selecting a signed desktop provider and persisting the user's desktop layout."
    },
    managed: true,
    scoped: false,
    privAppOnly: true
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

export const DEFAULT_INSTALL_PERMISSION_IDS = Object.freeze([
  "system-api.dynarouter.read",
  "system-api.dynarouter.node.register",
  "ui.design",
  "system.localization"
]);

export const APP_PERMISSION_IDS = Object.freeze(
  APP_PERMISSION_CATALOG.filter(item =>
    item.managed && item.systemOnly !== true && item.privAppOnly !== true
  ).map(item => item.id)
);

export const PRIVILEGED_PERMISSION_IDS = Object.freeze(
  APP_PERMISSION_CATALOG.filter(item => item.managed && item.privAppOnly === true).map(item => item.id)
);

export const REQUESTABLE_PERMISSION_IDS = Object.freeze([
  ...APP_PERMISSION_IDS,
  ...PRIVILEGED_PERMISSION_IDS
]);

export function findAppPermission(id) {
  return APP_PERMISSION_CATALOG.find(item => item.id === id) || null;
}