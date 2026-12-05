const DATA = Object.freeze({
  "device.location": Object.freeze([
    Object.freeze({
      id: "location.city-center",
      label: { ru: "Центр города", en: "City center" },
      value: Object.freeze({ latitude: 59.437, longitude: 24.7536, accuracy: 25, source: "mock" })
    }),
    Object.freeze({
      id: "location.coast",
      label: { ru: "Побережье", en: "Coast" },
      value: Object.freeze({ latitude: 59.469, longitude: 24.821, accuracy: 80, source: "mock" })
    }),
    Object.freeze({
      id: "location.null-island",
      label: { ru: "Нулевая точка", en: "Null Island" },
      value: Object.freeze({ latitude: 0, longitude: 0, accuracy: 1, source: "mock" })
    })
  ]),
  "device.camera": Object.freeze([
    Object.freeze({
      id: "camera.color-bars",
      label: { ru: "Цветовые полосы", en: "Color bars" },
      value: Object.freeze({ source: "mock", kind: "video-frame", width: 640, height: 480, frameRate: 30, pattern: "smpte-color-bars" })
    }),
    Object.freeze({
      id: "camera.black-frame",
      label: { ru: "Чёрный кадр", en: "Black frame" },
      value: Object.freeze({ source: "mock", kind: "video-frame", width: 640, height: 480, frameRate: 30, pattern: "black" })
    }),
    Object.freeze({
      id: "camera.checkerboard",
      label: { ru: "Шахматная сетка", en: "Checkerboard" },
      value: Object.freeze({ source: "mock", kind: "video-frame", width: 640, height: 480, frameRate: 30, pattern: "checkerboard" })
    })
  ]),
  "system.app-inventory.read": Object.freeze([
    Object.freeze({
      id: "apps.sample",
      label: { ru: "Демо-приложения", en: "Demo applications" },
      value: Object.freeze([
        Object.freeze({ id: "mock.notes", name: "Заметки", version: "1.2.0" }),
        Object.freeze({ id: "mock.gallery", name: "Галерея", version: "2.0.1" }),
        Object.freeze({ id: "mock.music", name: "Музыка", version: "0.9.4" }),
        Object.freeze({ id: "mock.weather", name: "Погода", version: "3.1.0" })
      ])
    }),
    Object.freeze({
      id: "apps.development",
      label: { ru: "Набор разработчика", en: "Developer sample" },
      value: Object.freeze([
        Object.freeze({ id: "mock.debug-console", name: "Отладочная консоль", version: "0.1.0" }),
        Object.freeze({ id: "mock.graph-studio", name: "Редактор графов", version: "0.8.0" }),
        Object.freeze({ id: "mock.permission-lab", name: "Лаборатория разрешений", version: "0.2.0" }),
        Object.freeze({ id: "mock.network-monitor", name: "Монитор сети", version: "1.0.0" })
      ])
    }),
    Object.freeze({
      id: "apps.empty",
      label: { ru: "Пустой список", en: "Empty inventory" },
      value: Object.freeze([])
    })
  ])
});

export function getPermissionMockOptions(capability, locale = "ru") {
  return (DATA[capability] || []).map(item => ({
    id: item.id,
    label: item.label[locale] || item.label.en
  }));
}

export function getPermissionMockData(capability, mockId) {
  const item = (DATA[capability] || []).find(candidate => candidate.id === mockId);
  return item ? structuredClone(item.value) : null;
}

export function isPermissionMockId(capability, mockId) {
  return (DATA[capability] || []).some(item => item.id === mockId);
}
