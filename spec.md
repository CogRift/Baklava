# SPEC.md — Baklava Micro-OS & Framework Architecture (v1.0)

## СОДЕРЖАНИЕ
1. Роль и миссия
2. Приоритеты
3. Архитектура API
4. Движок рендеринга (WASM-first)
5. Модульность и рекурсия
6. UI/UX
7. Интеграция с ядром FS
8. Дерево ФС
9. Инварианты ФС
10. Версионирование и миграции
11. Модель разрешений (Capabilities)
12. Защищённое хранилище разрешений
13. Менеджер приложений
14. priv-app: patch-code и RTOS
15. Панели разрешений (UI)
16. API разрешений для приложений
17. Изоляция Ядра
18. Песочница приложений
19. Поток установки и запуска
20. Критерии приёмки (Безопасность)
21. Dynarouter (Маршрутизация)
22. Независимость от CDN
23. Red-team аудит
24. Формат результата
25. Стиль ответа
26. Maintainability (Поддерживаемость)
27. Дизайн-система (MD3 Expressive)
28. UI Pipeline в Dynarouter
29. Формат приложений (.bap) и Установщик
30. Микроядро и Системные Сервисы (Архитектура)

---

## §1. Роль и миссия
Спроектировать и реализовать API-фреймворк и микро-ОС для создания приложений с минимальными усилиями. Фокус на адаптивность UI, модульность, рекурсивное переиспользование API, WASM-движок, многоуровневые разрешения и динамическую маршрутизацию.

## §2. Приоритеты (в порядке важности)
1. Безопасность и изоляция (Deny-by-default, capability).
2. Модульность и структуризация.
3. UI/UX как часть ядра.
4. Количество и качество API с рекурсивным переиспользованием.
5. Адаптивность и перетекание (flow layout).
6. Процедурная генерация.
7. Независимость от CDN.
8. Производительность на ультраслабых устройствах (WASM).

## §3. Архитектура API
- **Декларативность:** Дерево компонентов + императивные escape-hatches.
- **Слоты:** Вложенность произвольной глубины, любой компонент вкладывается без адаптеров.
- **Popup-переходы:** Blur + fade + shared element transition. Обратимые, с корректным прерыванием.
- **Контейнер анимации:** Таймлайн, группировка, приоритеты, синхронизация.

## §4. Движок рендеринга (WASM-first)
- Ядро (layout, анимации, диффинг) на WASM с чётким ABI.
- Тонкий JS-слой (мост + fallback).
- Минимум аллокаций, пакетные обновления для слабых устройств.

## §5. Модульность и рекурсия
- Модули: `core`, `layout`, `animation`, `components`, `theming`, `fs-bridge`, `router`, `security`, `preloader`, `loader`, `devtools`.
- **Рекурсия:** Списки, popup, темы собираются из атомарных элементов.
- **Процедурная генерация:** Иконки, паттерны, тени — кодом, без внешних SVG.

## §6. UI/UX
- Состояния: `idle`, `hover`, `focus`, `active`, `disabled`, `loading`, `error`.
- Анимации: плавные, отключаемые (`prefers-reduced-motion`).
- Доступность (a11y): автоматическая генерация семантики и ARIA.

## §7. Интеграция с ядром FS
- Все операции с данными — только через Ядро. Запрет `localStorage`, `IndexedDB`, `fetch` напрямую.
- Сменный адаптер `/sys/fs/bridge.js` с in-memory mock для тестов.
- Семантика: `rename` атомарен, `fsync` гарантирует запись, `symlink`, `FIFO`.

## §8. Дерево ФС
- `/boot/`: IMMUTABLE (A/B слоты, проверка build-key).
- `/sys/`: IMMUTABLE (движок, миграции, политики).
- `/security/`: PROTECTED (журнал грантов, аудит, ключи).
- `/state/`: MUTABLE (compiled, snapshots, graph, intent).
- `/vdom/`: LIVE (nodes, events, mounts).
- `/apps/`: MUTABLE (code/ read-only, data/ read-only).
- `/users/<uid>/scoped/<app-id>/`: Единственное место пользовательских данных.
- `/tmp/`: EPHEMERAL (TTL + LRU).

## §9. Инварианты ФС
- `boot.json` подписан build-key. Проверка слотов при старте.
- `graph.json` (роутер) — производное от `intent.json` + grants.
- Snapshots: подписаны build-key, retention 10 обычных / 90 дней критических.
- Миграции: `in_progress/{from,to,step}`, при краше повтор с шага (идемпотентность).

## §10. Версионирование и миграции
- `schema_version` в каждом корне.
- `/sys/migrations/N_to_N+1.{js,wasm}` — детерминированные подписанные скрипты.
- Перед миграцией — HMAC-проверяемый снапшот `pre-migration`; rollback допустим только для текущей schema generation или соответствующего незавершённого журнала.
- Журнал `in_progress/{from,to,step}` фиксируется атомарно вместе с каждым шагом; повтор после аварии продолжает с подтверждённого шага.
- Миграция одного корня сериализуется между runtime-инстансами через durable lease с fencing token; потерявший lease исполнитель не может продолжить commit.

## §11. Модель разрешений (Capabilities)
- Разрешение — кортеж `(uid, app-id, capability, path, mode, io, position)`.
- Категории: `internet`, `files`, `isolation`, `console`, `root`, `system-api`, `app-api`, `audio.*`, `network.*`.
- Deny-by-default. `perms.check(cap, {path, io})` проверяет границы.

## §12. Защищённое хранилище разрешений
- Append-only журнал + периодический snapshot (HMAC master-key).
- Компакция: при N=8 сегментов, K=7.
- Master-key вне ФС (аппаратный секрет / KDF Argon2id).
- Merkle seal покрывает весь `/security/`, кроме самого `seal`.
- Audit: append-only, ротация 8MB, retention 30 дней, anchor `audit.hmac`.

## §13. Менеджер приложений
- Install: валидация подписи, `requested`, размещение в `/apps/` или staging.
- Delete: атомарная транзакция (отзыв грантов -> очистка данных -> аудит).
- Move `apps ⇄ priv-app`: требует `root` + подтверждение.
- `threadgen.js`: генерация main-thread кода с HMAC-проверкой (M5-1).

## §14. priv-app: patch-code и RTOS
- **Patch-code:** `priv/patch/manifest.json`. Режимы `inject_at`, `find_by_edges`. Идемпотентность. Только свой `/priv-app/<id>/code/`.
- **RTOS OD:** Задачи в отдельном Worker. `execution_model: worker`. Watchdog убивает при превышении бюджета.

## §15. Панели разрешений (UI)
- `/priv-app/com.system.permissions/`.
- Панель приложения (список прав, переключатели).
- Диалог запроса (Разрешить / Один раз / Запретить).
- Панель аудита (только root).

## §16. API разрешений для приложений
- await perms.request(cap, {path, io}) создаёт запрос и возвращает granted или pending с requestId.
- await perms.ensure(cap, scope, {timeoutMs, pollMs}) ожидает решение пользователя и возвращает granted, denied, expired или pending.
- perms.check(), perms.list(), perms.revoke(), perms.registerApi().
- Все вызовы аудируются. Обычный сетевой доступ требует network.egress с точным HTTPS origin и HTTP methods.
- Kernel имеет отдельный внутренний principal, не являющийся приложением и не имеющий app manifest. Его boot capabilities выдаются только через Kernel bootstrap authority; приложение не может создать такой principal или вызвать этот API.
- Применяется и к /priv-app: встроенное происхождение не является разрешением. Только узкий bootstrapCapabilities из доверенного base-image manifest выдаётся автоматически критическим компонентам; остальные capabilities проходят тот же пользовательский permission flow.
- system-api.root.console и system-api.execution.unsandboxed — отдельные опасные priv-app-only capabilities; они никогда не входят в bootstrap allowlist.

## §17. Изоляция Ядра
- Отдельный WASM-инстанс в Worker.
- Изолированная память (linear memory).
- IPC через сериализованные сообщения.
- Ядро не экспортирует master-key, внутренние структуры, драйверы.

## §18. Песочница приложений

- strict: целевой режим — отдельный WASM instance с собственным heap и ограниченным ABI. В браузерном прототипе ещё не реализован.
- standard UI: отдельный iframe с sandbox="allow-scripts" и непрозрачным origin; allow-same-origin, allow-top-navigation и allow-popups запрещены. CSP блокирует прямую сеть, Worker, дочерние frame, object и формы.
- standard headless: целевой режим — Worker с capability-проверкой. Ещё не реализован.
- off: только доверенные priv-app и отдельно утверждённые root/system capabilities; не является обычным режимом для .bap.
- UI-приложение получает только MessagePort RPC. Supervisor создаёт брокер на каждую app session; appId привязывается к реальной Kernel session, а не принимается из payload.
- RPC ограничивает allowlist методов, payload 1 MiB, 32 аргумента и 120 вызовов/сек. Аргументы дополнительно валидируются целевыми Kernel API. Единая формальная JSON Schema для каждого метода остаётся обязательной до production.
- Каждому RPC-вызову назначается уникальный ID. App может отменить собственный запрос сообщением RPC_CANCEL; supervisor связывает запрос с локальным AbortController, не передавая AbortSignal через structured clone. Закрытие session/MessagePort отменяет все принадлежащие ей in-flight операции.
- Для network.request sandbox API принимает AbortSignal в поле signal последнего options-объекта. Broker удаляет это поле из сериализуемых аргументов и передаёт supervisor-owned signal в Kernel NetworkService. Отмена распространяется через Dynarouter middleware/transport и отдельный RTOS dispatch; отменённый ответ не доставляется приложению и не публикуется в cache. Отзыв capability блокирует последующую доставку/commit; немедленное прерывание произвольного стороннего handler требует поддержки cancellation contract самим handler.
- Код пакета загружается из доверенного App Manager. Поддерживаются относительные JS imports внутри code/ через package-scoped import map; bare/external imports отклоняются. CSS загружается только из assets/style.css.
- Path jail, resource limits, no ambient. Прямые обращения к parent/top DOM, transport и supervisor объектам запрещены. Браузерная iframe-изоляция не эквивалентна отдельному процессу ОС.

## §19. Поток установки и запуска

1. Пакет .bap передаётся System Installer и App Manager.
2. Kernel проверяет ZIP layout, manifest, подпись, hash, path traversal, file count и expanded-size limits.
3. Пакет помещается в staging; grants создаются deny-by-default; публикация файлов и записи реестра выполняется атомарно.
4. App Manager публикует только проверенный package namespace и manifest.
5. При запуске supervisor читает список code/*.js и assets/style.css через доверенный system.app-manager Router endpoint.
6. Для UI .bap создаётся opaque-origin sandbox iframe и отдельный MessagePort broker; application Core не передаётся напрямую. Session-bound операции получают session от supervisor.
7. Относительные импорты разрешаются только внутри code/; внешние/bare imports блокируются.
8. Hot-update требует повторной проверки подписи, staging, атомарного переключения generation и drain старого экземпляра.
9. Worker/headless и strict WASM execution modes остаются отдельными этапами реализации.

## §20. Критерии приёмки (Безопасность)
- Без гранта — отказ + аудит.
- Подмена seal/audit — boot fail.
- priv-mover без root — отказ.
- RTOS worker — watchdog-kill.
- Миграция идемпотентна.

## §21. Dynarouter (Маршрутизация)
- Пути `line` (1-в-1) и `map` (N-в-M).
- Роли: `mutator`, `observer` (read-only, нужен `path-tap`), `splitter`.
- Hot-swap: `stateless`, `reconnect`, `state-transfer` (до 1MB, E_STATE_TOO_LARGE).
- Изоляция: входы `map` анонимизированы. `path-peek` отсутствует.
- Падение handler'а -> `bypass` (если безопасно) или `fail-closed`.

## §22. Независимость от CDN
- Никаких внешних шрифтов, иконок, библиотек. Всё генерируется или вендорится.

## §23. Red-team аудит (56 сценариев)

- Целевой набор: 36 базовых + 20 собственных сценариев (RT-01…RT-37, RT-X01…RT-X20).
- Текущий прототип: 13 автоматизированных SEC MUST_FAIL сценариев, дополнительные network/cache/Router negative tests и ручная browser-проверка фактического подписанного Red-Team .bap.
- Browser-проверка подтвердила opaque-origin iframe, запрет доступа к parent document, успешный запуск через RPC broker и отсутствие JS-исключений при mount.
- Полный набор из 56 сценариев и автоматизированная adversarial browser suite ещё не завершены.
- Критерий: 0 unauthorized commit, 0 grant resurrection, 0 sandbox escape.

## §24. Формат результата
- Код, тесты, документация, отчёт red-team.

## §25. Стиль ответа
- Без воды, без резюме, только требования и код. Плотность информации.

## §26. Maintainability (Поддерживаемость)
- **Semver:** API `0.x.y`. Minor — обратно совместимо. Breaking — только в major.
- **Deprecation:** Живёт 1 minor-цикл.
- **Breaking Change:** Только с `CHANGELOG.md` и migration guide.
- **Модульная заменяемость:** Замена модуля не требует правок `core`.
- **Docs as DoD:** Минимум 1 строка документации и пример на каждый API.
- **Regression-тесты:** На каждый исправленный баг.
- **Experimental:** Пометка `@experimental`.

## §27. Дизайн-система (MD3 Expressive)
- **Токены:** `md.sys.color.primary`, `md.sys.shape.corner`. Хардкод запрещен.
- **Динамическая тема:** Генерация палитры из seed-цвета (Material You) процедурно в WASM.
- **Физика:** Spring-based motion (пружинная физика).
- **Компоненты:** Button, Card, Dialog, TopAppBar. Squircle-формы.
- **Переходы:** Blur + shared element.

## §28. UI Pipeline в Dynarouter
- Компоненты выдают абстрактное семантическое дерево (VDOM с токенами).
- В Dynarouter есть путь `ui.design`.
- `com.system.md3` — обработчик (mutator), превращающий токены в стили.
- Параллельно можно ставить `effects.grayscale` или `theme.dark`.
- Без обработчиков рендерится "сырое" дерево (для отладки).

## §29. Формат приложений (.bap) и Установщик
- **Формат:** ZIP с расширением `.bap` (`manifest.json`, `code/`, `assets/`, `signature.sig`).
- **Манифест:** необязательное `desktop: boolean` управляет наличием ярлыка рабочего стола; отсутствие поля означает `true`. Ярлык независим от namespace (`/apps` или `/priv-app`) и наличия файла `icon`. Пакет без ярлыка остаётся видимым в Package Manager и может быть запущен системным механизмом.
- **Безопасность:** Защита от Zip Slip (отсечение `..`) и Zip Bomb (лимит 50MB / 1000 файлов).
- **Ядро (`kernel.app-manager`):** Низкоуровневая распаковка в `staging/` и атомарный `rename`. API .bap provisioning отделён от полного инвентаря Package Manager, включающего base-image priv-app.
- **Установщик (`/priv-app/com.system.installer/`):** UI для показа прав и вызова API Ядра; всегда показывает обычные и привилегированные пакеты независимо от ярлыков. Неизменяемые base-image пакеты доступны для просмотра, но не для удаления/переноса.
- **Без CDN:** `DecompressionStream('deflate-raw')`.

## §30. Микроядро и Системные Сервисы
- **Микроядро (`kernel.wasm`):** `policy`, `crypto`, `fs`. Не выносится наружу.
- **Root-модули (RTOS-сервисы):** `sys.app-manager`, `sys.dynarouter`, `sys.watchdog`, `sys.boot-verifier`. Работают в RTOS-треде, без UI, общаются с ядром через IPC.
- **Priv-app (UI):** `com.system.installer`, `com.system.permissions`, `com.system.router`. Изолированы в песочницах.
- **Взаимодействие:** Ядро загружается -> запускает Root-модули -> Root-модули инициализируют ФС и проверяют целостность -> Запускают UI.


# Архитектурное дополнение v1.1 — сетевой граф и Router Settings

Это дополнение имеет приоритет над противоречащими формулировками §7, §11, §16, §17, §20, §21, §22 и §30. Остальные разделы SPEC остаются действующими.

## §31. Network Core & Object Cache

- Все сетевые операции приложений проходят через core.network.request(). Прямые fetch, XMLHttpRequest, WebSocket и navigator.sendBeacon из app-кода запрещены.
- network.egress grant ограничен точным HTTPS origin и HTTP methods. network.configure выдаётся отдельно и разрешает подключать системные pipeline handlers.
- Путь network.egress является типом pipeline Dynarouter: Permissions Gate → ordered middleware → Kernel Network Driver → Checksum Cache.
- Kernel Network Driver: HTTPS-only, запрет URL credentials, запрет automatic redirects, credentials omit, request body ≤1 MiB, bounded response body, allowlist методов и заголовков.
- Network Middleware получает типизированный request/response payload. Request handlers выполняются в порядке order, response handlers — в обратном порядке. Одна graph generation фиксируется на весь round-trip.
- Handler может реализовать VPN tunnel, proxy, request signing, DNS/policy transform или response filter. Любое изменение URL/method проходит повторную проверку capability scope.
- Kernel pipeline принимает supervisor-owned AbortSignal и передаёт его middleware и transport. Отмена освобождает in-flight graph/Worker bookkeeping, не затрагивая соседние запросы и сам route thread; до cache commit и response delivery выполняется повторная проверка отмены и grant.
- Checksum Cache: content-addressed SHA-256 objects; logical request key → object hash; checksum проверяется при каждом cache read.
- Кэш имеет жёсткую byte quota. LRU вытесняет наименее недавно использованные записи; удаление index и object выполняется согласованно. Объект больше quota отклоняется с EFBIG.
- Ответы кэшируются только для GET и успешных 2xx ответов; запросы с Authorization не кэшируются. Cache hit всё равно требует действующий network grant.
- Mock-прототип использует in-memory FS/cache. Durable cache, background revalidation, ETag/If-None-Match и production transport остаются отдельными этапами.

## §32. Типы Dynarouter Graph

- line — один вход / один выход, одиночный обработчик.
- map — N-в-M, только через явный splitter; observer получает read-only копию.
- pipeline — упорядоченная последовательность mutator-узлов; request идёт по порядку, response — в обратном порядке.
- network.egress — системный pipeline Dynarouter. Установка middleware требует network.configure; сетевой запрос — отдельный scoped grant network.egress.
- VisualGraph — исходная редактируемая схема. ExecutionGraph — производная схема оптимизатора; оптимизатор никогда не изменяет VisualGraph.
- Композиторы соединены строго последовательно. Каждый получает ссылку на базовый RenderTree или текущий FrameBuffer, мутирует тот же объект кадра и передаёт ту же ссылку дальше.
- Каждый compositor получает ровно один OverlayLayer на соответствующей стадии; выход — один FrameBuffer.
- MegaCompositor может объединить последовательные compositor stages, сохраняя один базовый RenderTree, все входные OverlayLayer и один финальный FrameBuffer.
- Форматы портов объявляются явно; несовместимые типы соединений запрещены. Передача NodePayload по ссылке не сериализует и не копирует кадр.

## §33. Graph Editor и локальные зависимости

- Router Settings использует локально вендоренный Drawflow (MIT); никакого CDN и runtime download.
- VisualGraph, ExecutionGraph и NetworkGraph создаются из декларативных graph definitions и загружаются в редактор как графовые данные.
- VisualGraph редактируется: пользователь может перемещать узлы, соединять совместимые порты и удалять связи. ExecutionGraph — read-only производная оптимизатора; NetworkGraph — read-only представление защищённого pipeline, который меняется только через network.configure API.
- Рабочая область графа занимает доступное пространство окна через minmax(0,1fr); жёсткая ширина canvas, приводящая к обрезанию справа, запрещена. Все grid/flex children обязаны иметь min-width:0.
- На узких viewport palette становится выдвижной панелью, а граф сохраняет доступную ширину. Окна Window Manager ограничивают размеры и координаты viewport; resize окна не должен создавать недоступную правую область.
- Inspector отображает ID, role, graph, input/output ports и настройки выбранного узла; если приложение не экспортирует renderRouterSettings(), используется безопасный JSON fallback.
- Вендорные файлы хранятся в prototype/vendor/. Для каждой библиотеки фиксируются версия, upstream, лицензия и SHA-256.
- Получение/обновление библиотек выполняется доверенным системным процессом через core.network и network.egress; приложение не скачивает и не подключает удалённый код.

## §34. Системные сервисы и права

- Root-модули целевой архитектуры включают sys.dynarouter, sys.network и sys.cache. Network Driver и cache implementation не экспортируются в app namespace.
- Priv-app UI Router Settings размещается в /priv-app/com.system.dynarouter.ui/; системный UI не получает неограниченный сетевой доступ автоматически.
- network.egress grants хранят exact origin + methods. Grant одного origin/method не распространяется на другой origin или method. Redirect и изменение назначения middleware повторно проверяются по grant.
- network.configure — отдельное право на изменение системного middleware graph; каждый attach/detach аудируется.

## §35. VisualGraph, повторяемые контейнеры и оконная подсистема (v1.2)

Это дополнение имеет приоритет над противоречащими положениями §32–§34. NetworkGraph не является независимым графом: это именованное представление/выделение участка единого VisualGraph. Сетевые узлы имеют те же типы, порты, правила соединения и сериализацию, что и остальные узлы исходной схемы. Изменение сетевого участка — изменение VisualGraph с проверкой capability; отдельная копия схемы не создаётся.

- VisualGraph — единственный исходный граф системы. Подграфы являются областями/контейнерами внутри него. ExecutionGraph — read-only производная оптимизатора.
- repeat-container объявляет multiplicity: each | ordered | keyed, входную коллекцию, ключ элемента, вложенные узлы и типизированный выход. each инстанцирует вложенный фрагмент для каждого элемента входного массива; ordered выполняет вложенные узлы последовательно; keyed индексирует результаты по ключу.
- Выход повторяемого контейнера — массив объектов key-value с устойчивым ключом (key, value); ссылки на объекты сохраняются там, где это допускает тип payload. Контейнер не сериализует объекты неявно.
- array-input и порты с cardinality many принимают несколько значений/массивов совместимого типа. Сборка массива — явная операция; типы элементов проверяются до исполнения.
- Рендер содержимого окон располагается внутри repeat-container по коллекции Window. Каждый Window создаёт собственный RenderTree/Surface; выходом является KeyValueObject[], индексированный window.id. Compositor принимает массив поверхностей и отдельные OverlayLayer.
- Оконная подсистема — системный Window Manager + Window Layer + Taskbar. Window Manager отвечает за создание, фокус, z-order, перемещение, resize, minimize, maximize и close. Каждое приложение монтируется в отдельный window surface и получает только разрешённый app API.
- Системные интерфейсы реализуются как priv-app: com.system.dynarouter.ui, com.system.permissions, com.system.settings, com.system.installer. UI запускается через Window Manager, а не встраивается статической страницей в Desktop.
- Все системные приложения используют общие MD3 Expressive tokens/components. Запрещены дублирующие самодельные панели, декоративные статусы и текст-заполнители без системного смысла.
- Прямые обращения app-кода к DOM-слою чужого окна, transport, kernel driver и внутренним graph records запрещены. Оконные операции проходят через core.windows; изменение VisualGraph — через защищённый системный API Dynarouter.

## §36. Kernel-owned Router, мультивыполнение и объектные узлы (v1.3)

Настоящий раздел имеет приоритет над противоречащими положениями §21, §30 и §32–§35. Все остальные требования SPEC сохраняются.

### 36.1. Router является подсистемой Kernel

- Единственный экземпляр Router создаётся при boot Kernel, хранится внутри Kernel и уничтожается вместе с ним. Отдельный root-сервис или независимый экземпляр Dynarouter запрещён.
- Публичный API Router доступен через `core.kernel.router`. В 0.x допускается совместимый алиас `core.router`, который не создаёт второго экземпляра и обращается к тому же Kernel-owned Router.
- Router отвечает за регистрацию путей, проверку capability, admission, line/map/pipeline dispatch, generations, graph handler registry и выполнение применённого Graph.
- Root-службы не владеют Router и не обходят его. Системные priv-app используют только публичный Kernel Router API.
- VisualGraph остаётся исходной схемой. Commit сохраняет её атомарно; Kernel компилирует производный ExecutionGraph и публикует новую generation Router. Текущие in-flight вызовы завершаются на закреплённой generation; новый трафик использует следующую.
- Ошибка компиляции или публикации не заменяет последнюю работающую generation. Ошибка отдельного handler изолируется правилами §21: безопасный bypass либо fail-closed для его пути.

### 36.2. Каналы данных и выполнения

- Каждый обычный промежуточный узел имеет независимые data-порты и отдельный канал `ExecutionSignal`: вход активации и выход активации. Сигнал не является значением данных, не окрашивается как обычный data type и не может соединяться с data-портом.
- Узел-источник имеет только выход активации; конечный узел — только вход активации. Константа — исключение: только data output, без входа и выхода ExecutionSignal; чтение константы не активирует цепочку.
- Ветвящий узел может иметь несколько именованных execution outputs. Ветка выбирается только значением логического data input; сигнал следует исключительно по соответствующему execution output.
- Data-порт содержит type и cardinality. `one` принимает одно соединение; `many` принимает несколько соединений. Массив значений и кардинальность соединений — разные свойства.

### 36.3. Multi-execution container

- `multi-execution` — самостоятельный контейнер с отдельным редактируемым вложенным полем Graph. Внешняя схема не содержит копии внутренних узлов.
- Контейнер имеет два входа: data input коллекции `KeyValueObject[]` и execution input; и два выхода: data output результатов `KeyValueObject[]` и execution output завершения.
- Вложенная схема получает текущий элемент коллекции через boundary input и возвращает один `KeyValueObject` через boundary output.
- Контейнер поддерживает режимы `each` (независимое выполнение для каждого элемента), `ordered` (последовательное выполнение в исходном порядке) и `keyed` (результаты индексируются устойчивым ключом).
- Результат каждого элемента сохраняет пару `{key, value}`; дублирование ключей в keyed-режиме отклоняется. Ошибка одной итерации не должна повреждать состояние других итераций или Kernel.
- Каждый запуск имеет собственный local scope; вложенные контейнеры формируют дочерний scope. Время/число операций ограничиваются Execution Budget и максимальной глубиной рекурсии.

### 36.4. Kernel node и внутренний Router

- VisualGraph содержит один системный блок `kernel-core`, представляющий границу Kernel. Он имеет несколько типизированных входов и выходов с cardinality `many`: Router requests/responses, Filesystem requests/results, capability checks/results, Crypto requests/results, App Manager requests/results, Network requests/responses и Graph execution requests/results.
- Router не является отдельным соседним сервисом или независимым блоком вне Kernel. На уровне модели он обозначается внутренней подсистемой `kernel-core` (`routerEmbedded: true`, `routeOwnership: kernel`).
- Узлы API передают сообщения через соответствующие порты Kernel. Прямой вызов внутренних FS, Crypto, Policy, Network Driver или Router implementation из app namespace запрещён.
- Блок kernel-core не означает выдачу root. Каждый порт и операция остаются capability-checked, namespace-scoped и audit-recorded.

### 36.5. Object variables, constants и handlers

- `global-variable` и `local-variable` хранят только KeyValueObject. Глобальное хранилище принадлежит Kernel и требует отдельных `system-api.objects.global.read` и `system-api.objects.global.write`. Локальное хранилище изолировано tuple `(uid, app-id, scopeId, variableName)`.
- Local scope создаётся для запуска графа/итерации и не пересекается с local scope другого приложения, окна или итерации.
- `constant` — неизменяемый источник типизированного значения. Значение сериализуемо и включается в VisualGraph; произвольный JS source не допускается.
- `handler` содержит стабильный `handlerId`, input/output type и вызывает только зарегистрированную реализацию через Kernel Router API. Код не исполняется из label, JSON-поля или текстового выражения.
- Регистрация/удаление graph handler требует `system-api.dynarouter.edit`, фиксируется в append-only audit и закрепляется за app-id владельца. Другие приложения не могут вызвать чужой handler без системного разрешения.
- Нет зарегистрированного handler — узел возвращает контролируемую ошибку `ENOENT`; это не приводит к падению общего Runtime.

### 36.6. Требования к редактору и Runtime

- Редактор предоставляет palette и inspector для multi-execution, kernel-core, global/local variable, constant и handler. Карточка контейнера постоянно показывает миниатюры настоящих вложенных блоков с названиями и портами; отдельный экран и отдельная камера не создаются. Кнопка раскрывает поле непосредственно из owning node.
- Раскрытое поле является частью того же Drawflow camera plane и остаётся привязанным к координатам узла при pan/zoom. Для читаемости поле компенсирует масштаб внешней камеры, но не создаёт независимую камеру/систему координат. Размер рассчитывается по фактическим габаритам дочерних блоков и ограничивается видимой областью графа; при переполнении прокручивается собственный viewport. Колесо и drag-панорамирование фона принадлежат вложенному viewport и не двигают внешний граф.
- Ctrl+Z и Ctrl+Y/Ctrl+Shift+Z работают для основного VisualGraph и вложенных графов через общую историю. История изменяет draft; только Apply публикует generation Kernel.
- Удаление, отключение и изменение узла не должны автоматически восстанавливать системный узел. Reset to defaults — отдельная явная команда.
- Подключение несовместимых типов/каналов и превышение cardinality одного порта отклоняется на уровне соединения. Неполная схема допустима как черновик и не должна останавливать Kernel; недоступным становится только затронутый маршрут/операция.
- Runtime не использует `eval`, `Function`, inline source или исполнение кода из значений VisualGraph. Все исполняемые расширения регистрируются как handler через Kernel Router API.
- Regression tests обязательны для каждого вида узла, вложенного выполнения, scope isolation, capability denial, hot-swap, history и восстановления после ошибки handler.


## §37. Встроенные поля контейнеров и типизированные формы данных (v1.4)

- Вложенный Graph контейнера — логическая область данных внутри самого узла. В карточке показываются миниатюры настоящих дочерних блоков (заголовки, типы и порты), а не схематические прямоугольники или второй список блоков. Редактирование происходит в закреплённом popover того же редактора. Дочерние узлы принадлежат childrenGraph контейнера и сериализуются вместе с VisualGraph.
- Контейнер рендера окон использует тот же тип узла и ту же модель вложенного поля: раскрывается только его поле, привязанное к owning node и текущей camera plane. Отдельная камера, отдельный экран и независимый portal в document.body не создаются.
- Размер вложенного поля определяется фактическими bounding boxes дочерних блоков, нормализует отрицательные/смещённые координаты и ограничивается видимой областью камеры. Переполнение обрабатывается внутренним viewport, а не обрезанием графа.
- Вложенная область использует тот же редактор узлов и соединений, но не создаёт независимую камеру и не открывает отдельный экран. В свёрнутом состоянии карточка контейнера показывает миниатюры реальных внутренних блоков (заголовок, тип и порты) и счётчик остальных. По явной кнопке поле раскрывается непосредственно из owning node внутри той же камеры; отдельный portal в document.body запрещён.
- Раскрытое поле следует за владельцем при pan/zoom и остаётся читаемым благодаря обратному масштабированию overlay относительно текущего zoom камеры. Его целевой размер рассчитывается по фактическим bounding box дочерних узлов и ограничивается видимой областью камеры. При превышении предела содержимое прокручивается внутри поля. Открытие/закрытие имеет короткий плавный переход; карточка не дублирует ниже список внутренних блоков.
- Popover перехватывает wheel и pointer/drag события. Колесо прокручивает его собственный viewport; Shift+wheel прокручивает горизонтально. Перетаскивание пустого фона панорамирует содержимое viewport, перетаскивание узла меняет только его локальные координаты. Ни одно из этих действий не передаётся внешней камере/рабочему графу.
- Изменение вложенной схемы обновляет draft родительского VisualGraph и попадает в общую историю Undo/Redo, включая рекурсивно вложенные контейнеры. Закрытие родительского popover закрывает его открытые дочерние popover. Только Apply публикует новую Router generation.
- Порты обязаны хранить рекурсивный тип данных. Value<T> — единичное значение типа T; Key<T> — тип ключа; KeyValueObject<Key<K>,Value<V>> — объект/пара ключ-значение; Array<T> — упорядоченная коллекция элементов типа T. Эти формы несовместимы друг с другом, кроме явного Any.
- cardinality: one|many описывает число соединений порта, а не форму payload. Array<T> может передаваться одним соединением; many может принимать несколько отдельных соединений. UI окрашивает порт по типу вложенного payload и отображает форму массива отдельным заполненным маркером, скаляр — незаполненным.
- Единичный output, object output и array output — разные boundary-узлы. Компилятор проверяет совпадение полного рекурсивного типа на каждой границе.

## §38. Router paths как WASM RTOS threads (v1.5)

**Статус реализации: PARTIAL, runnable prototype.** Browser Worker + WASM dispatcher, Kernel IPC, per-path lifecycle, watchdog, HMAC-backed Threadgen cache, generation staging/rollback and drain are implemented and covered by Node and manual Chrome tests. Full graph-to-WASM compilation, deterministic RTOS scheduling, state migration and OS-grade real-time guarantees are not implemented. This section must not be reported as production-complete.

- Все системные и прикладные сервисные API представлены Router-узлами в VisualGraph. Единственный владелец маршрутизации — Kernel Router; системные приложения используют публичный core.kernel.router contract и не создают собственные реализации сервисного транспорта.
- Router node имеет единый contract: routePath, входные/выходные типы, execution channel, capability requirement, failure policy, scheduling class и state policy. Эти поля включаются в signed Threadgen manifest и baklava.route custom section.
- Текущий WASM compiler генерирует bounded dispatcher module с единственным импортом kernel.ipc(i32,i32)->i32, one-page memory и exports memory/run. WASM-модуль валидирует и отправляет сериализованный route-bound envelope; фактический graph handler пока исполняется Kernel Router/supervisor после повторной capability-проверки. Компиляция произвольных VisualGraph handlers в нативный WASM bytecode остаётся открытой задачей.
- RTOS thread выполняется в отдельном Worker и отдельном WASM instance. Прототип ограничивает память одной 64 KiB WASM page, IPC payload 32 KiB, boot watchdog и per-call watchdog (15 секунд по умолчанию, конфигурируется для тестов/профилей). Watchdog завершает Worker, не останавливая Kernel и соседние пути. Это browser Worker/WASM isolation, а не отдельный процесс ОС и не hard real-time scheduler.
- Административное решение по разрешению должно выполняться через штатный Router/RTOS IPC и повторно проверять актуальность установленного приложения. Если HMAC-sealed registry descriptor совпадает с descriptor, уже проверенным текущим Kernel runtime, разрешено использовать его in-memory manifest snapshot без повторного чтения всего `.bap` file tree. При изменении descriptor (включая update/move из другой вкладки/runtime) выполняется полная проверка package files, publisher signature и manifest до решения; отсутствие descriptor означает удаление приложения и блокирует выдачу grant.
- Перекомпиляция выполняется транзакционно по generation: новый graph помещается в staging, все уже активные и остающиеся в candidate graph пути компилируются и поднимают candidate Workers, затем Kernel capability-gated commit атомарно переключает graph и worker map. Удалённые из нового graph пути сразу перестают принимать новые dispatch и завершаются после drain in-flight calls. При ошибке staging/boot commit отклоняется, candidate Workers завершаются, старая generation остаётся активной. In-flight вызовы продолжают работу на закреплённом старом graph; старый Worker/graph уничтожается после drain.
- Сериализуемый IPC сохраняет bounded plain objects, arrays, undefined, BigInt, ArrayBuffer и typed arrays; циклы, exotic objects, unsafe property names и payload за бюджетом отклоняются.
- Поддерживаемые политики прототипа: fail-closed и stateless. Остальные значения (bypass, reconnect, state-transfer) отвергаются до запуска, пока не реализованы соответствующие supervisor/migration handlers.
- Per-call cancellation не является аварией RTOS thread: отменяется только соответствующий pending dispatch и его Kernel IPC controller; watchdog и закрытие route сохраняют отдельную политику жизненного цикла. Worker получает CANCEL с callId и прекращает только ожидающий вызов.
- Scheduling class (realtime, interactive, normal, background) входит в ABI metadata и status, но браузерный Worker не гарантирует priority/deterministic scheduling. ОС scheduler и resource accounting остаются открытой задачей.
- HMAC-проверка compiled artifacts выполняется ThreadgenCache до запуска cached WASM. Ключ cache включает app/route, descriptor, compiler/ABI и source manifest; изменение route metadata приводит к перестроению артефакта.
- Системные и прикладные Router paths используют один RTOS runtime и lifecycle; различия задаются capability, namespace и scheduling metadata.


## §39. Модульное ядро и система расширений

**Статус реализации: PARTIAL, runnable prototype.** Kernel Nucleus, Kernel Module Manager/Module Bus, System Extension Manager, declarative Patches, Overlays, Safe Mode, lifecycle rollback и persistent registry/recovery реализованы как прототип. Это не означает завершённую production-модель доверия или готовую систему установки расширений.

Контракты этого раздела нормативны. Текущая реализация покрывает только явно перечисленные возможности; недостающие механизмы остаются техническим долгом и не должны имитироваться заглушками.

### 39.1. Немонолитное модульное ядро

- **Проблема:** §30 задаёт состав Kernel и Root-модулей на высоком уровне, но не определяет полноценные границы внутренних подсистем, их независимый жизненный цикл и восстановление после отказов. Нельзя допускать превращения Kernel в один монолитный WASM/JS-компонент.
- **Целевое устройство:** минимальное доверенное Kernel Nucleus отвечает за bootstrap, идентичность субъектов, проверку capability на границе IPC, загрузку/реестр модулей и базовую супервизию. Остальная функциональность Kernel разделяется на независимо управляемые Kernel Modules с версионированными контрактами.
- Kernel Modules должны иметь декларативные descriptors: стабильный ID, version, ABI version, entry point, runtime, зависимости, экспортируемые контракты, запрашиваемые capabilities, лимиты ресурсов и политику восстановления. Уровень доверия назначается загрузчиком на основании политики подписи и происхождения, а не заявляется самим модулем.
- Зависимости модулей объявляются явно и образуют проверяемый DAG. Загрузка должна обнаруживать циклы, отсутствующие зависимости и несовместимость ABI до активации модуля.
- Взаимодействие между модулями выполняется через внутренний Kernel IPC/Module Bus с проверкой идентичности вызывающей стороны, схем сообщений, capability, размера payload, частоты вызовов, таймаутов и отмены. Прямой доступ к внутренним объектам, общей изменяемой памяти и неописанным implementation imports запрещён.
- Каждый модуль имеет независимые состояния lifecycle и health: обнаружен, проверяется, загружается, готов, деградировал, отказал, перезапускается, остановлен. Сбой, зависание или превышение resource budget одного некритического модуля не должны останавливать Kernel и соседние модули.
- Nucleus или отдельный доверенный bootstrap-supervisor контролирует watchdog, перезапуск, quarantine и rollback. Если недоступен критический security-модуль, система действует fail-closed; необязательные возможности могут переходить в degraded mode.
- Обновление модуля выполняется через staging: проверка подписи, ABI, зависимостей и миграций → запуск кандидата → health/smoke checks → атомарное переключение generation → удаление старой версии после drain. При неуспехе активная версия сохраняется или восстанавливается.
- Для браузерной платформы runtime-изоляция должна быть описана честно: Worker/WASM instance дают отдельные контексты исполнения и ограниченный ABI, но сами по себе не эквивалентны отдельным процессам ОС. Сильные границы безопасности обеспечиваются узкими импортами, IPC и моделью браузерной изоляции; платформенные ограничения должны быть отражены в threat model.
- **Критерии готовности:** можно независимо загрузить, заменить, остановить и восстановить модуль без изменения Nucleus; несовместимый модуль не активируется; отказ одного некритического модуля не нарушает работу остальных; отзыв capability и закрытие IPC немедленно прекращают последующие операции; тесты покрывают crash, hang, timeout, dependency cycle, ABI mismatch, повреждённое состояние и rollback.

### 39.2. Устанавливаемые System Modules, patches и overlays (Magisk-like extensibility)

- **Проблема:** сейчас спецификация описывает приложения .bap, priv-app, patch-code и Kernel/Root-модули, но не задаёт целостную модель пользовательских системных расширений, которые можно устанавливать, отключать, обновлять и удалять независимо от базовой системы.
- Необходимо разделить четыре сущности, не смешивая полномочия и жизненные циклы:
  - **Kernel Modules** — внутренние доверенные компоненты ядра из §39.1. Они не являются обычными пользовательскими приложениями или произвольными .bap и проходят отдельную политику подписи/загрузки.
  - **System Modules** — устанавливаемые расширения системной среды по модели Magisk Modules: могут добавлять системные службы, приложения, ресурсы, конфигурации и зарегистрированные расширения публичных API. Сам факт установки System Module не выдаёт root или доступ к внутренним объектам Kernel.
  - **Patches** — версионированные изменения поведения существующих компонентов через явно объявленные extension points, API, Router handlers или декларативные операции над ресурсами/конфигурацией. Патч не должен произвольно редактировать оригинальные системные файлы или внедрять код в привилегированный realm.
  - **Overlays** — отдельный механизм переопределения/дополнения ресурсов: темы, токены дизайна, иконки, локализации и конфигурационные значения. Overlay не получает права исполнять код только из-за возможности менять ресурсы.
- Формат пакетов, manifest schema и менеджер установки для System Modules/Patches/Overlays должны быть определены отдельно от формата приложения .bap (§29). Нельзя считать .bap автоматически подходящим контейнером для системных модификаций. Формат должен описывать ID, версию, тип расширения, целевые компоненты и диапазоны их версий, зависимости, конфликты, capabilities, точки подключения, файлы и подпись издателя.
- Прототипный формат .bsm — ZIP с extension.json, payload.json, необязательными ресурсами files/** и signature.json. Подпись Ed25519 покрывает SHA-256 digest нормализованных descriptor + payload; envelope связывает digest с publisher ID и key ID. ZIP parser применяет ограничения §29: максимум 50 MiB expanded size / 1000 файлов, без symlinks, Zip Slip и неожиданных корневых путей. .bsm не является исполняемым .bap: файлы становятся declarative resources/loader input, а выполнение System Module всё равно идёт через доверенный loader.
- System Extension Manager предоставляет preview без активации и install только с явным confirmed=true. Подпись проверяется через Publisher Trust Store; отсутствие доверенного издателя означает deny. CLI signer tools/sign-system-extension.mjs создаёт пакет из extension.json, payload.json и files/**; private key не хранится в репозитории.
- Установка проходит через staging и проверку подписи, целостности, схемы manifest, совместимости, зависимостей, конфликтов и запрашиваемых полномочий. Изменения становятся активными только после явного решения пользователя там, где оно требуется, и атомарного commit.
- Patches обязаны объявлять точную целевую версию/диапазон, preconditions, ожидаемую структуру или hash цели, порядок применения и обратную операцию. Несовпадение цели, неоднозначное совпадение или конфликт патчей блокирует активацию; молчаливое применение к неизвестной версии запрещено.
- Overlays имеют явные namespace, приоритет и детерминированные правила объединения. Конфликтующие значения разрешаются предсказуемо и отображаются пользователю; удаление/отключение overlay восстанавливает базовый ресурс и состояние предыдущего слоя.
- Жизненный цикл System Module и его расширений независим от приложений: install → validate → stage → activate → health check → update/disable/uninstall. Отключение или удаление должно снимать зарегистрированные handlers/services, отзывать выданные модулю leases/capabilities, закрывать IPC, удалять временные mounts/overlays и сохранять только явно заявленные пользовательские данные.
- Сбой модуля или патча не должен оставлять частично изменённую систему. Нужны Safe Mode/восстановление с отключением последнего активированного набора изменений, журнал происхождения модификаций, обратимое обновление и проверяемый rollback к последней рабочей конфигурации.
- Миграция приложения между /apps/ и /priv-app/ не должна автоматически превращать его в System Module или Kernel Module. Эти типы расширений имеют отдельные manifest, trust policy, runtime и lifecycle; повышение уровня доверия требует отдельной процедуры и явного решения пользователя.
- **Критерии готовности:** конфликт патчей обнаруживается до активации; отключение/удаление полностью возвращает базовое поведение; повреждённый или несовместимый пакет не меняет активную систему; отсутствие требуемой зависимости не приводит к частичной установке; Safe Mode может отключить неисправное расширение без его исполнения; обычный System Module не получает Kernel/root полномочия без отдельного grant и доверенной политики.



### 39.3. Текущее состояние реализации

- **Kernel Nucleus:** доверенный bootstrap facade, readiness/recovery state, degraded mode и управляемое завершение. Внутренние менеджеры не экспортируются в app Core facade.
- **Kernel Modules / Module Bus:** descriptors с ABI/semver/dependency DAG, export/method allowlists, capability на каждый вызов, bounded structured payload, watchdog, health check, staged publication, in-flight drain, update/restart/rollback и quarantine повреждённых записей. Реестр сохраняется через общий Durable State Store и перепроверяется при восстановлении.
- **App Manager / grants:** signed `.bap` file tree and registry metadata persist in one transaction; publisher signature and Kernel HMAC seal are checked on recovery. App permission grants are durable, scoped, HMAC-sealed, restored only for installed/requesting apps, and removed on revoke/uninstall. Новые permissions при BAP update автоматически не выдаются; устаревшие grants отзываются атомарно вместе с публикацией пакета.
- **User-scoped filesystem / audit:** пользовательские данные приложений сохраняются в Durable State Store; file contents проверяются SHA-256, node metadata защищены HMAC. App-relative `core.fs` повторно проверяет read/write capabilities и выполняет операции под app+user-FS durable fencing leases с обновлением package/grants. Append-only audit journal хранит HMAC-linked события и восстанавливает/проверяет цепочку при старте. Это browser-backed IndexedDB реализация, не native POSIX mount.
- **System Extensions:** отдельные manifest-типы `system-module`, `patch`, `overlay`; отдельный .bsm ZIP parser (extension.json, payload.json, files/**, signature.json); digest verification; Ed25519 signature envelope с publisher/key ID; preview без активации; install после явного подтверждения через staged lifecycle. Target/version/extension-point preconditions; декларативные обратимые patches; детерминированное объединение overlays; dependencies/conflicts; Safe Mode и rollback; persistent registry/recovery.
- **Durable State Store:** атомарные IndexedDB read/write transactions со strict durability, bounded structured-clone records и non-extractable HMAC CryptoKey в отдельном object store. Между runtime-инстансами доступен lease API с атомарным acquire/renew/release и fencing token. In-memory adapter предназначен только для тестов/сред, где IndexedDB отсутствует; он не обеспечивает устойчивость к перезапуску.
- **Migrations / BAP updates:** signed N→N+1 descriptors, source SHA-256, double execution для проверки детерминизма, pre-migration snapshot с HMAC, per-step journal commits, resume и explicit rollback. Одновременные миграции одного корня сериализуются локальным mutex и durable lease; rollback отвергает stale snapshot. BAP updates используют staging, anti-downgrade, точные migration source/target versions и fenced atomic commit package/grants/data.
- **Ограничения:** Publisher Trust Store backend для .bap и .bsm реализован (HMAC-sealed records, usage scopes, enroll/revoke/rotate/list, fenced commits), но административный UI, root/bootstrap enrollment ceremony, независимый offline recovery, pinning/rotation trust root и production governance отсутствуют. Отдельного процесса или полноценного WASM runtime для Kernel Modules, полноценного пользовательского UI установщика расширений, native filesystem mounts/OS ACL, hardware-backed master key, Argon2id/KDF, Merkle seal и audit retention/rotation также нет. Подпись и loader проверяются доверенным bootstrap-кодом; отсутствие enrolled key означает deny. Migrations scripts в текущем прототипе передаются bootstrap как trusted descriptors; произвольный код из хранилища не исполняется автоматически.
- **Publisher Trust Store:** persistent registry of Ed25519 public keys; system-only enroll/revoke/rotate/list API; usage-scoped key resolution for .bap and .bsm; HMAC-sealed records and fenced rotation/revocation. Revoked keys are denied immediately. Administrative UI, bootstrap/root enrollment ceremony, offline recovery and production trust-anchor governance remain unimplemented.
- **Проверка:** Node unit/integration tests покрывают lifecycle, rollback, persistence recovery, corruption quarantine, lease contention, migration replay and stale rollback. Chrome + IndexedDB smoke проверяет persistence across page reload, CryptoKey non-extractability, cross-instance lease exclusion, HMAC snapshot rollback, signed BAP recovery/update, grant refresh/revoke, user-FS recovery/uninstall cleanup и отсутствие browser runtime exceptions. Это не заменяет полную adversarial browser suite и 56-сценарный red-team набор.

### 39.4. Критерии завершения

Раздел не считается production-complete, пока не реализованы publisher trust UI и проверяемая bootstrap/root enrollment ceremony, независимое offline recovery/rotation trust root, production-ready UI установщика расширений и доверенный loader, isolated module runtime, persistent filesystem mounts/recovery, hardware/KDF-backed key custody, Merkle seal, audit retention/rotation и automated multi-tab/browser crash-recovery suite. Backend Publisher Trust Store, .bsm parser/preview/confirmed-install, CLI signer и динамическая проверка .bap publisher keys уже реализованы; это не доказывает production governance и не превращает прототип в полноценную ОС.

## §40. Durable Kernel State и crash recovery (v1.6)

- Durable State Store — единственный persistence adapter для Kernel-owned registries, подписанных `.bap` package files, per-app permission grants и миграционных journals. Его API: `get`, `list`, atomic `commit`, `getOrCreateCryptoKey`, `acquireLease`, `clear`, `close`.
- Browser implementation использует IndexedDB с отдельными object stores для records, protected CryptoKeys и leases. Writes используют `readwrite` transaction с `durability: strict`; значения валидируются и структурно ограничиваются до commit.
- `MemoryDurableStateStore` является тестовым/development fallback. При его использовании статус должен отражать `persistent: false`; успешный commit не означает сохранность после перезапуска. В HTTP-контексте без native WebCrypto bootstrap обязан выбрать этот fallback, а не сериализовать extractable fallback key в IndexedDB; durable recovery доступен на localhost/HTTPS при наличии native WebCrypto.
- Lease содержит случайный fencing token и expiry. Acquire/renew/release выполняются транзакционно; истёкший или чужой lease нельзя продлить/освободить. Потеря lease блокирует следующий migration commit.
- Snapshot HMAC key хранится как non-extractable CryptoKey отдельно от обычных records. Это browser-origin protected key, но не hardware-backed master key; требования §12 о hardware secret/KDF и Merkle seal остаются обязательными для production.
- Commit нескольких records атомарен. Установка `.bap` записывает package files и registry descriptor одной транзакцией до публикации app в runtime; descriptor HMAC-sealed, package signature перепроверяется при boot. Во время работы runtime permission manager сверяет durable descriptor с HMAC seal проверенного in-memory snapshot: неизменившийся пакет не перечитывается файл-за-файлом при каждом решении, а изменившийся descriptor запускает полную package/signature recovery. Повреждённые package records и grants помещаются в quarantine и не публикуются. Namespace move обновляет sealed metadata до изменения live tree; uninstall удаляет package и grant records durable commit.
- Per-app permission grants хранятся по `uid/appId/capability`, scope и timestamp защищены HMAC; boot восстанавливает только grants для существующего приложения и capability, объявленной в его подписанном manifest. Revoke удаляет durable grant до изменения runtime map. System-only management capabilities не входят в app-requestable permission set. 
- User-scoped filesystem records хранятся в Durable State Store по UID/appId/path. Regular file content защищён SHA-256, metadata file/directory/symlink/FIFO подписана отдельным HMAC-ключом; recovery проверяет identity/path/key/quota/seal/hash и помещает повреждённые или orphaned records в quarantine. Удаление приложения удаляет package, grants и все пользовательские FS records одной durable transaction.
- App filesystem API — core.fs, пути только относительные к /users/<uid>/scoped/<app-id>/data. Sandbox RPC не принимает физические namespace paths; session инжектируется broker-ом. Kernel повторно проверяет namespace, traversal, UID/app identity и capabilities на каждой операции.
- files.user.read и files.user.write — независимые deny-by-default permissions со scope {path:"app-data", mode:"read"|"write"}. Чтение/list/stat/readlink/fsync требуют read; write/mkdir/rmdir/unlink/rename/symlink/mkfifo требуют write. Revoke блокирует следующие syscall.
- Browser FS semantics включают атомарный rename одного файла/дерева, каталоги с durable metadata, ограниченные app-root symlinks и FIFO node metadata. FIFO queue/open descriptors — volatile и не восстанавливаются после reboot. Quotas: 16 MiB/file, 64 MiB/user+app, 1024 nodes. Это IndexedDB-backed browser filesystem model, не host POSIX mount.
- Schema version и migration journal обновляются в одной транзакции с результатом шага; snapshot публикуется до начала изменения данных.
- Startup не объявляет Nucleus ready до выполнения migration/recovery pipeline. Ошибка доверия или integrity не должна молча продолжать boot как healthy; recovery может вернуть degraded state с quarantine диагностикой.
