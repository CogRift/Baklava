# Baklava Micro-OS — архитектурная спецификация

> Единственный нормативный источник архитектурных требований. Статус реализации и доказательства проверок ведутся отдельно в `docs/status/SPEC-COMPLIANCE.md`.

## Содержание

- [§1 Роль и миссия](#section-1)
- [§2 Приоритеты (в порядке важности)](#section-2)
- [§3 Архитектура API](#section-3)
- [§4 Движок рендеринга (WASM-first)](#section-4)
- [§5 Модульность и рекурсия](#section-5)
- [§6 UI/UX](#section-6)
- [§7 Интеграция с ядром FS](#section-7)
- [§8 Дерево ФС](#section-8)
- [§9 Инварианты ФС](#section-9)
- [§10 Версионирование и миграции](#section-10)
- [§11 Модель разрешений (Capabilities)](#section-11)
- [§12 Защищённое хранилище разрешений](#section-12)
- [§13 Менеджер приложений](#section-13)
- [§14 System package runtime: patch-code и RTOS](#section-14)
- [§15 Панели разрешений (UI)](#section-15)
- [§16 API разрешений для приложений](#section-16)
- [§17 Изоляция Ядра](#section-17)
- [§18 Песочница приложений](#section-18)
- [§19 Поток установки и запуска](#section-19)
- [§20 Критерии приёмки (Безопасность)](#section-20)
- [§21 Dynarouter (Маршрутизация)](#section-21)
  - [§21.1 Compositor Graph](#section-21-1)
  - [§21.2 Network Graph](#section-21-2)
- [§22 Независимость от CDN](#section-22)
- [§23 Red-team аудит (56 сценариев)](#section-23)
- [§24 Формат результата](#section-24)
- [§25 Стиль ответа](#section-25)
- [§26 Maintainability (Поддерживаемость)](#section-26)
- [§27 Дизайн-система (MD3 Expressive)](#section-27)
- [§28 UI Pipeline в Dynarouter](#section-28)
- [§29 Формат приложений (.bap) и Установщик](#section-29)
  - [§29.1 Подпись и структура архива](#section-29-1)
  - [§29.2 Manifest, Activities и package identity](#section-29-2)
  - [§29.3 Kernel install transaction и System Installer](#section-29-3)
  - [§29.4 Установка и запуск](#section-29-4)
- [§30 Микроядро и Системные Сервисы](#section-30)
  - [§30.1 Phase 6 prototype scope and acceptance](#section-30-1)
- [§31 Network Core & Object Cache](#section-31)
- [§32 Типы Dynarouter Graph](#section-32)
- [§33 Graph Editor и локальные зависимости](#section-33)
- [§34 Системные сервисы и права](#section-34)
- [§35 VisualGraph, повторяемые контейнеры и оконная подсистема (v1.2)](#section-35)
- [§36 Kernel-owned Router, мультивыполнение и объектные узлы (v1.3)](#section-36)
  - [§36.1 Router является подсистемой Kernel](#section-36-1)
  - [§36.2 Каналы данных и выполнения](#section-36-2)
  - [§36.3 Multi-execution container](#section-36-3)
  - [§36.4 Kernel Router boundary вне VisualGraph](#section-36-4)
  - [§36.5 Object variables, constants и handlers](#section-36-5)
  - [§36.6 Требования к редактору и Runtime](#section-36-6)
- [§37 Встроенные поля контейнеров и типизированные формы данных (v1.4)](#section-37)
- [§38 Router paths как WASM RTOS threads (v1.5)](#section-38)
- [§39 Модульное ядро и система расширений](#section-39)
  - [§39.1 Немонолитное модульное ядро](#section-39-1)
  - [§39.2 Устанавливаемые System Modules, patches и overlays (Magisk-like extensibility)](#section-39-2)
  - [§39.3 Текущее состояние реализации](#section-39-3)
  - [§39.4 Критерии завершения](#section-39-4)
- [§40 Durable Kernel State и crash recovery (v1.6)](#section-40)
  - [§40.1 Indexed audit-journal append](#section-40-1)
- [§41 Исполняемый Router Graph и контракт runtime (v1.7)](#section-41)
  - [§41.1 Компиляция и публикация](#section-41-1)
  - [§41.2 Реальное исполнение системных маршрутов](#section-41-2)
  - [§41.3 Специализированные системные pipelines](#section-41-3)
  - [§41.4 Границы текущей реализации](#section-41-4)
- [§42 Process Resources, Activities, App Screens и Content Routing (частично реализовано)](#section-42)
  - [§42.0 Системная локаль и открытые приложения](#section-42-0)
  - [§42.1 Ресурсы процесса — текущая реализация и ограничения](#section-42-1)
  - [§42.2 Динамическая память](#section-42-2)
  - [§42.3 Передача данных и запуск Activities — реализовано в prototype](#section-42-3)
  - [§42.4 App Screens и безопасное встраивание — реализовано в prototype](#section-42-4)
  - [§42.5 Типы данных, приложения по умолчанию и URI schemes](#section-42-5)
- [§43 Безусловная компиляция графов, Kernel Router API и live UI (v1.8)](#section-43)
  - [§43.1 Компиляция без валидационного барьера](#section-43-1)
  - [§43.2 Зарегистрированные Kernel Router API nodes](#section-43-2)
  - [§43.3 Реактивное применение UI-графа](#section-43-3)
  - [§43.4 Проверки реализации](#section-43-4)
  - [§43.5 Typed empty Data inputs and audio ExecutionSignal semantics](#section-43-5)
- [§44 Kernel Process API, startup arguments and resource inventory (v1.9)](#section-44)
  - [§44.1 PID tree](#section-44-1)
  - [§44.2 Process startup parameters](#section-44-2)
  - [§44.3 Process signals and lifecycle](#section-44-3)
  - [§44.4 Managed JavaScript heap](#section-44-4)
  - [§44.5 CPU accounting and monitor IPC](#section-44-5)
  - [§44.6 Runtime boundaries](#section-44-6)
  - [§44.7 Private Worker control plane and implicit close](#section-44-7)
  - [§44.8 Unified system process start path](#section-44-8)
- [§45 Blockly-подобная палитра редактора графов (v1.10)](#section-45)
  - [§45.1 Семантика категорий](#section-45-1)
  - [§45.2 Blockly-подобная навигация](#section-45-2)
  - [§45.3 Сохранение архитектурных ограничений](#section-45-3)
  - [§45.4 Регрессионные проверки](#section-45-4)
- [§46 Red-Team browser probes and sandbox CSP](#section-46)
- [§47 Resource accounting accuracy and quota enforcement (v1.11)](#section-47)
- [§48 Installed-app registration and process-runtime attachment](#section-48)
- [§49 Signed system BAP packages and lazy filesystem recovery (v1.11)](#section-49)
  - [§49.1 System applications are installed packages](#section-49-1)
  - [§49.2 Distribution scope and independent privilege profiles](#section-49-2)
  - [§49.3 Lazy package and filesystem recovery](#section-49-3)
- [§50 System BAP CSS module dependencies](#section-50)
- [§51 Process execution watchdog and monitor truthfulness (v1.12)](#section-51)
  - [§51.1 Lazy system UI process lifecycle](#section-51-1)
- [§52 Package Manager transaction safety and operator UX (v1.13)](#section-52)
  - [§52.1 Live system component protection](#section-52-1)
  - [§52.2 Inventory consistency](#section-52-2)
  - [§52.3 Operator experience](#section-52-3)
- [§53 Graph Editor node manipulation and toolbox previews (v1.14)](#section-53)
- [§54 Graph Toolbox preview surface (v1.15)](#section-54)
- [§55 Graph Editor zoom geometry and persistent selection (v1.16)](#section-55)
- [§56 Graph Editor wheel ownership (v1.17)](#section-56)
- [§57 Executable render graph and final Display Effects stage (v1.18)](#section-57)
- [§58 Host-controlled Worker UI and Compositor RPC](#section-58)
- [§59 Системный компонент EditorField и производительность Graph Editor](#section-59)
- [§60 Window-scoped UI surface lifecycle and process listener cleanup](#section-60)
- [§61 On-demand package loading, memory-aware cache and lazy application lifecycle](#section-61)
- [§62 Dependency-aware boot and signed system package provisioning](#section-62)
  - [§62.1 Signed package cache integrity](#section-62-1)
- [§63 Linear VisualGraph compilation and system-anchored confirmation surfaces](#section-63)
- [§64 System Design N-switch, popup and security-profile APIs](#section-64)
- [§65 Privileged Files system browse, Root mutation and app inventory](#section-65)
- [§66 Sandbox application System Design API and Baklava Files](#section-66)
- [§67 First-boot operation console](#section-67)
  - [§67.1 Degraded boot, Default Applications and multi-screen Activities](#section-67-1)
  - [§67.2 Early boot screen and deployment progress](#section-67-2)
- [§68 Application permission boundary and Kernel-owned audio routes](#section-68)
  - [§68.1 System audio routing and volume controls](#section-68-1)
- [§69 Unified application input API](#section-69)
- [§70 UX Service and composable adaptive layouts](#section-70)
  - [§70.1 System Back navigation](#section-70-1)
- [§71 Application layouts, default applications and embedded editor](#section-71)
- [§72 Repository structure and incremental build](#section-72)
- [§73 Optional UX screen sequences and independent Animation application](#section-73)
- [§74 Dialog Activities, window-scoped UI and debug-only Reset application](#section-74)
- [§75 Application viewport and scroll ownership](#section-75)
---

<a id="section-1"></a>
## §1. Роль и миссия
Спроектировать и реализовать API-фреймворк и микро-ОС для создания приложений с минимальными усилиями. Фокус на адаптивность UI, модульность, рекурсивное переиспользование API, WASM-движок, многоуровневые разрешения и динамическую маршрутизацию.

<a id="section-2"></a>
## §2. Приоритеты (в порядке важности)
1. Безопасность и изоляция (Deny-by-default, capability).
2. Модульность и структуризация.
3. UI/UX как часть ядра.
4. Количество и качество API с рекурсивным переиспользованием.
5. Адаптивность и перетекание (flow layout).
6. Процедурная генерация.
7. Независимость от CDN.
8. Производительность на ультраслабых устройствах (WASM).

<a id="section-3"></a>
## §3. Архитектура API
- **Декларативность:** Дерево компонентов + императивные escape-hatches.
- **Слоты:** Вложенность произвольной глубины, любой компонент вкладывается без адаптеров.
- **Popup-переходы:** Blur + fade + shared element transition. Обратимые, с корректным прерыванием.
- **Контейнер анимации:** Таймлайн, группировка, приоритеты, синхронизация.

<a id="section-4"></a>
## §4. Движок рендеринга (WASM-first)
- Ядро (layout, анимации, диффинг) на WASM с чётким ABI.
- Тонкий JS-слой (мост + fallback).
- Минимум аллокаций, пакетные обновления для слабых устройств.

<a id="section-5"></a>
## §5. Модульность и рекурсия
- Модули: `core`, `layout`, `animation`, `components`, `theming`, `fs-bridge`, `router`, `security`, `preloader`, `loader`, `devtools`.
- **Рекурсия:** Списки, popup, темы собираются из атомарных элементов.
- **Процедурная генерация:** Иконки, паттерны, тени — кодом, без внешних SVG.

<a id="section-6"></a>
## §6. UI/UX
- Состояния: `idle`, `hover`, `focus`, `active`, `disabled`, `loading`, `error`.
- Анимации: плавные, отключаемые (`prefers-reduced-motion`).
- Доступность (a11y): автоматическая генерация семантики и ARIA.

<a id="section-7"></a>
## §7. Интеграция с ядром FS
- Все операции с данными — только через Ядро. Запрет `localStorage`, `IndexedDB`, `fetch` напрямую.
- Сменный адаптер `/sys/fs/bridge.js` с in-memory mock для тестов.
- Семантика: `rename` атомарен, `fsync` гарантирует запись, `symlink`, `FIFO`.

<a id="section-8"></a>
## §8. Дерево ФС
- `/boot/`: IMMUTABLE (A/B слоты, проверка build-key).
- `/sys/`: IMMUTABLE (движок, миграции, политики).
- `/security/`: PROTECTED (журнал грантов, аудит, ключи).
- `/state/`: MUTABLE (compiled, snapshots, graph, intent).
- `/dom/<userUid>/<distribution>/<ownerUid>/<appId>/<nodeId>.json`: PERSISTENT source DOM — исходное валидированное semantic tree приложения.
- `/vdom/nodes/<userUid>/<distribution>/<ownerUid>/<appId>/<nodeId>.json`: PERSISTENT индекс активного VDOM с revision и canonical source/live paths.
- `/vdom/`: LIVE (nodes, events, mounts); индексные записи принадлежат Kernel и не являются пользовательскими файлами.
- `/tmp/vdom/<userUid>/<distribution>/<ownerUid>/<appId>/<nodeId>.json`: PERSISTENT VDOM checkpoint текущего дерева с monotonic revision. Это явное durable-исключение из общего правила `/tmp`: TTL/LRU не удаляет последний подтверждённый VDOM checkpoint.
- `/system/apps/<appId>/`: пакетное дерево общей System-distribution; подписанный BAP остаётся неизменяемой базой, а подтверждённый Root может записывать отдельные локальные COW-overrides.
- `/users/<uid>/apps/<appId>/`: пакетное дерево User-distribution с тем же разделением подписанной базы и Root COW-overrides.
- `/users/<uid>/home/`: пользовательские файлы, принадлежащие UID и не относящиеся к приватным данным приложений.
- `/users/<uid>/scoped/<distribution>/<ownerUid>/<appId>/data/`: изолированное приватное хранилище ровно одной полной identity приложения; приложение получает read/write только внутри собственного UID/app namespace без дополнительного пользовательского разрешения. Это не является доступом к домашней папке или другим приложениям.
- Legacy global `/apps/` и `/priv-app/` package namespaces не являются VFS mounts и не импортируются; `apps`/`priv-app` в install API — только compatibility aliases для выбора актуального distribution/privilege.
- `/tmp/`: EPHEMERAL (TTL + LRU), кроме явно объявленного durable mount `/tmp/vdom/`.

- `/dom/`, `/vdom/` и `/tmp/vdom/` — Kernel-owned mounts. Их нельзя изменять обычным `core.fs.writeFile`; изменения semantic DOM идут через session-bound `core.vdom` API и повторно проверяются Kernel. Root может перечислять и читать эти файлы через полный Root VFS, но index/source/live records остаются ограничены полной package identity.
- `core.vdom.publish(session, nodeId, tree)` валидирует полный semantic tree Host Compositor, затем одной fenced durable транзакцией публикует исходник в `/dom`, live checkpoint в `/tmp/vdom` и индекс в `/vdom/nodes`. Сохранение связывает `userUid`, `distribution`, `ownerUid` и `appId`; технический `uid=system` не заменяет активного пользователя.
- `core.vdom.patch` принимает ограниченный ordered batch структурных/семантических операций: insert, remove, replace, move/reorder, setText, setAttribute, setEvent, setKey и setChildren. Patch обязан ссылаться на ожидаемую revision; устаревшая запись получает ESTALE. Успешный patch атомарно заменяет live checkpoint и индекс, увеличивает revision, но не переписывает source DOM. Любое новое source tree публикуется отдельным `publish`.
- Сохраняется semantic descriptor, а не браузерные DOM Node-объекты, event listeners или исполняемый JavaScript. Event bindings — только проверенные action IDs. Host Compositor после запуска восстанавливает браузерное DOM из проверенного VDOM; application scripts загружаются из подписанного BAP package store.
- `/users/<uid>/home/` доступен приложению только через отдельные `files.home.read` / `files.home.write`; отсутствие этих грантов означает deny-by-default.
- Package-private persistent data имеет форму `/users/<userUid>/scoped/<distribution>/<ownerUid>/<appId>/data/`. Текущее приложение автоматически получает read/write только в собственном корне по полной package identity и активному `userUid`; доступ к собственным данным определяется package identity и не расширяется на другие области. Чтение или изменение данных другого пакета требует отдельного `files.app.read` / `files.app.write` с точными `targetAppId`, `targetDistribution`, `targetOwnerUid` и `mode`.
- Временные файлы и cache используют ту же изоляцию: `/tmp/scoped/<userUid>/<distribution>/<ownerUid>/<appId>/` и `/cache/scoped/<userUid>/<distribution>/<ownerUid>/<appId>/`. Технический `uid=system` не заменяет активный `userUid`.
- Ни System distribution, ни privileged/root profile, ни происхождение `baseImage` сами по себе не обходят Kernel VFS и не выдают доступ к защищённым mounts.

<a id="section-9"></a>
## §9. Инварианты ФС
- `boot.json` подписан build-key. Проверка слотов при старте.
- `graph.json` (роутер) — производное от `intent.json` + grants.
- Snapshots: подписаны build-key, retention 10 обычных / 90 дней критических.
- Миграции: `in_progress/{from,to,step}`, при краше повтор с шага (идемпотентность).

<a id="section-10"></a>
## §10. Версионирование и миграции
- `schema_version` в каждом корне.
- `/sys/migrations/N_to_N+1.{js,wasm}` — детерминированные подписанные скрипты.
- Перед миграцией — HMAC-проверяемый снапшот `pre-migration`; rollback допустим только для текущей schema generation или соответствующего незавершённого журнала.
- Журнал `in_progress/{from,to,step}` фиксируется атомарно вместе с каждым шагом; повтор после аварии продолжает с подтверждённого шага.
- Миграция одного корня сериализуется между runtime-инстансами через durable lease с fencing token; потерявший lease исполнитель не может продолжить commit.

<a id="section-11"></a>
## §11. Модель разрешений (Capabilities)
- Разрешение привязано к `(userUid, distribution, ownerUid, appId, capability, scope)`; технический process `uid` остаётся отдельным атрибутом principal и не подменяет `userUid`.
- Scoped-доступ к другому пакету требует его полной цели `(targetDistribution, targetOwnerUid, targetAppId)`; одного `appId` недостаточно.
- Категории: `internet`, `files`, `isolation`, `console`, `root`, `system-api`, `app-api`, `audio.*`, `network.*`.
- Deny-by-default. `perms.check(cap, {path, io})` проверяет границы.
- Root — самостоятельный подтверждённый профиль полномочий Kernel: все capability checks для проверенной Root session проходят автоматически, без отдельных grants и consent prompts. Privileged-приложения запрашивают дополнительные `privAppOnly` права; capabilities с `systemAppOnly` могут запрашивать только подписанные System packages. Привилегия Root не выводится из одной distribution или декларации manifest.

<a id="section-12"></a>
## §12. Защищённое хранилище разрешений
- Ключ grant включает UID пользователя, distribution, owner UID, app ID и capability; HMAC seal покрывает ту же identity и exact scope. Гранты разных владельцев или distribution не пересекаются.
- Append-only журнал + периодический snapshot (HMAC master-key).
- Компакция: при N=8 сегментов, K=7.
- Master-key вне ФС (аппаратный секрет / KDF Argon2id).
- Merkle seal покрывает весь `/security/`, кроме самого `seal`.
- Audit: append-only, ротация 8MB, retention 30 дней, anchor `audit.hmac`.
- Фактическая реализация prototype: события, накопленные во время одной серии Kernel-операций, группируются до 128 записей. Каждая запись получает собственный HMAC и previousSeal; записи вместе с новым audit-head коммитятся одной fenced IndexedDB transaction. Проверка цепочки и head выполняется при recovery. flushAuditJournal() является барьером: ожидает durable commit всех принятых до барьера событий; ошибка записи переводит последующие Kernel-gated mutations в fail-closed. Batching не удаляет события и не ослабляет проверку целостности.

<a id="section-13"></a>
## §13. Менеджер приложений
- Install: валидация подписи, `requested` и owner context; обычная установка по умолчанию создаёт User package в `/users/<ownerUid>/apps/<appId>/`. Авторизованный Installer может создать или переместить пакет в System distribution `/system/apps/<appId>/`, общий для всех пользователей. System placement не делает пакет доверенным system package и не выдаёт привилегий. Staging публикуется атомарно.
- `requested` может содержать обычные app permissions и `privAppOnly` capabilities. `privAppOnly` — требование к уровню привилегий (`privileged` или `root`), а не к области хранения пакета. При установке с `privilegeLevel=normal` такие декларации остаются в подписанном manifest, но исключаются из effective requested set: приложение не получает prompt, grant или возможность использовать эти API. При явном подтверждённом повышении уровня они пересчитываются из подписанного manifest.
- Registry key — `(distribution, ownerUid, appId)`; одинаковый `appId` разрешён в System и у разных пользователей. Update, move, list, permission decision и uninstall обязаны адресовать точную identity, если существует неоднозначность.
- Delete: атомарная транзакция (отзыв грантов конкретной identity → очистка ровно её package tree и app-private data → аудит). Критические live-компоненты требуют явного maintenance confirmation; System distribution само по себе не означает immutable.
- Package distribution (`user` / `system`) независим от privilege level (`normal` / `privileged` / `root`); смена distribution сохраняет `appId` и privilege, но отзывает grants старой identity и не копирует grants/app data в новую identity. Изменение уровня привилегий требует отдельного подтверждения.
- `threadgen.js`: генерация main-thread кода с HMAC-проверкой (M5-1).

<a id="section-14"></a>
## §14. System package runtime: patch-code и RTOS
- **Patch-code:** `priv/patch/manifest.json`. Режимы `inject_at`, `find_by_edges`. Идемпотентность. Изменяется только собственный пакетный code tree, определённый его полною identity; System/User размещение не является самостоятельным правом.
- **RTOS OD:** Задачи в отдельном Worker. `execution_model: worker`. Watchdog убивает при превышении бюджета.

<a id="section-15"></a>
## §15. Панели разрешений (UI)
- Центр разрешений является shared System application `com.system.permissions` (исходники в `prototype/priv-app/com.system.permissions/`).
- Панель приложения (список прав, переключатели). Grant state и ручное изменение привязываются к полной package identity и runtime principal: системные компоненты могут использовать технический `uid=system`, User-пакеты — UID владельца, а активный пользователь всегда задаётся отдельно через `userUid`; distribution и owner UID входят в ключ grant.
- `privAppOnly` права показываются только приложениям с `privilegeLevel=privileged|root`. Для обычного приложения они исключены из списка запросов и не создают permission prompt; наличие этих деклараций в исходном manifest не даёт доступ.
- `systemAppOnly` права доступны только подписанным System packages; User-пакеты не могут запросить их независимо от уровня Privileged. Подтверждённый Root получает полномочия Kernel автоматически и не запрашивает их отдельно.
- Диалог запроса в текущем prototype: «Разрешить» / «Запретить»; для mockable location/camera есть отдельный выбор фиктивного набора данных. Одноразовое разрешение («Один раз») пока не реализовано и не должно отображаться как доступная возможность.
- Permission prompt по умолчанию портируется внутрь Activity/window того же процесса, который создал Kernel request. Приложение может явно выбрать `core.policy.request(capability, scope, { presentation: "window" | "fullscreen" })` или `core.policy.ensure(capability, scope, { presentation: "window" | "fullscreen" })`. `fullscreen` принимается Kernel только при уже выданном grant `ui.dialog.fullscreen`; отсутствие grant отклоняет запрос до постановки в очередь. Очередь хранит PID вызывающего процесса и выбранный режим; trusted Permissions service показывает глобальный портал только для Kernel-authorized fullscreen request.
- Очередь запросов доступна только доверенному Permissions service. Фоновый read-only опрос очереди не создаёт audit-событие на каждый poll; сами запросы и решения остаются аудируемыми в Kernel.
- Панель аудита (только root).
- После Allow/Deny prompt overlay немедленно скрывается без промежуточного экрана «Сохраняем решение». Если Kernel отклоняет или не может сохранить решение, запрос возвращается с конкретной локализованной ошибкой.
- Запрашиваемое разрешение отображается отдельным крупным текстовым элементом в primary accent colour; имя разрешения не прячется в мелком описании.

<a id="section-16"></a>
## §16. API разрешений для приложений
- Application Core API: core.policy.request(session, capability, scope) создаёт запрос и возвращает granted либо pending с requestId.
- core.policy.ensure(session, capability, scope, {timeoutMs, pollMs}) ожидает решение через Kernel request status и возвращает granted, denied, expired или pending; ожидание не должно создавать новый запрос при каждом poll.
- Встроенные системные UI используют ensureSystemPermissions(): helper продолжает ожидать тот же pending request до granted/denied и не закрывает окно только потому, что один bounded wait вернул pending. При отказе монтирование защищённого UI прекращается с EACCES.
- core.policy.check() проверяет уже выданный grant; core.policy.revoke() отзывает его. Публичного app-facing API для самостоятельного подтверждения/выдачи разрешений нет.
- Kernel аудирует security-significant request/grant/deny/revoke и привилегированные операции. Read-only check и фоновые system.permissions → pending polls не пишут отдельную permission-use запись на каждый вызов. Обычный сетевой доступ требует network.egress с точным HTTPS origin и HTTP methods.
- Временный supervisor debug API для ручного request/allow/deny использовался только для воспроизведения RTOS watchdog regression и удалён после исправления. Он не является частью Application API; публичных глобальных функций для самостоятельной выдачи разрешений нет.
- Kernel имеет отдельный внутренний principal, не являющийся приложением и не имеющий app manifest. Его boot capabilities выдаются только через Kernel bootstrap authority; приложение не может создать такой principal или вызвать этот API.
- Привилегированные объявления и системное происхождение сами по себе не являются разрешением. Только узкий bootstrapCapabilities из доверенного base-image manifest выдаётся автоматически критическим компонентам; остальные capabilities проходят тот же пользовательский permission flow.
- Фиксированный набор обычных install defaults: system-api.dynarouter.read, system-api.dynarouter.node.register (до 10 нод), ui.design, system.localization. Quarantine получает только права из этого набора, если пакет сам их запросил; isolation не выдаёт ни одного install-default grant. Elevated/Root/System security profiles получают только разрешённые эффективные запрошенные grants и требуют отдельного подтверждения; System profile доступен лишь для System distribution.
- Регистрация более 10 Toolbox nodes требует отдельного system-api.dynarouter.nodes.bulk-register grant. Запрос bulk-grant не публикует ноды до подтверждения. При количестве нод в Toolbox больше 10 список изначально свёрнут.
- Root не запрашивает `system-api.root.console`, `files.system.read` или `files.system.write`: подтверждённый Root-профиль автоматически получает все capability checks и полный доступ к смонтированному VFS. Root Console — подписанное System-приложение с Root privilege level и запускается сразу в Root mode.
- `files.system.write` — `systemAppOnly` + `privAppOnly`: подписанное System-приложение с Privileged-профилем может запросить право на изменение обычных абсолютных системных путей. Kernel исключает пользовательские home/app data, security store, VDOM, process-scoped mounts, staging и `/system/apps` с подписанными package payloads; проверки identity и path повторяются на каждом syscall. User-distributed Privileged-приложения не могут запросить это право.
- `system-api.root.console` и `system-api.execution.unsandboxed` остаются dangerous privileged-only capabilities для System execution profile; Root автоматически проходит их capability checks, а User/Privileged приложения запрашивают только объявленные права.
<a id="section-17"></a>
## §17. Изоляция Ядра
- Отдельный WASM-инстанс в Worker.
- Изолированная память (linear memory).
- IPC через сериализованные сообщения.
- Ядро не экспортирует master-key, внутренние структуры, драйверы.

<a id="section-18"></a>
## §18. Песочница приложений

- strict: целевой режим — отдельный WASM instance с собственным heap и ограниченным ABI. В браузерном прототипе ещё не реализован.
- standard UI: отдельный iframe с sandbox="allow-scripts" и непрозрачным origin; allow-same-origin, allow-top-navigation и allow-popups запрещены. CSP блокирует прямую сеть, Worker, дочерние frame, object и формы.
- standard headless: целевой режим — Worker с capability-проверкой. Ещё не реализован.
- off: только явно подтверждённый System security profile у System-distributed Root package с `system-api.root.console`, `system-api.execution.unsandboxed` и точным same-package authorizer; ни `baseImage`, ни директория пакета не являются достаточным условием. Обычный .bap не может самостоятельно снять sandbox.
- UI-приложение получает только MessagePort RPC. Supervisor создаёт брокер на каждую app session; appId привязывается к реальной Kernel session, а не принимается из payload.
- RPC ограничивает allowlist методов, payload 1 MiB, 32 аргумента и 120 вызовов/сек. Аргументы дополнительно валидируются целевыми Kernel API. Единая формальная JSON Schema для каждого метода остаётся обязательной до production.
- Каждому RPC-вызову назначается уникальный ID. App может отменить собственный запрос сообщением RPC_CANCEL; supervisor связывает запрос с локальным AbortController, не передавая AbortSignal через structured clone. Закрытие session/MessagePort отменяет все принадлежащие ей in-flight операции.
- Для network.request sandbox API принимает AbortSignal в поле signal последнего options-объекта. Broker удаляет это поле из сериализуемых аргументов и передаёт supervisor-owned signal в Kernel NetworkService. Отмена распространяется через Dynarouter middleware/transport и отдельный RTOS dispatch; отменённый ответ не доставляется приложению и не публикуется в cache. Отзыв capability блокирует последующую доставку/commit; немедленное прерывание произвольного стороннего handler требует поддержки cancellation contract самим handler.
- Код пакета загружается из доверенного App Manager. Поддерживаются относительные JS imports внутри code/ через package-scoped import map; bare/external imports отклоняются. CSS загружается только из assets/style.css.
- system.app-manager action list выдаёт инвентарь страницами до 12 записей с offset/nextOffset/total; каждая страница — компактная whitelist-проекция. Install/update/move также возвращают только тот же metadata DTO, никогда полный registry record. Kernel-private quarantineProfile (включая копии system Router descriptors), locale/provider internals не сериализуются; полные registry records остаются внутри Kernel. Каждый отдельный ответ проверяется на соответствие 32 KiB IPC budget; результаты больше этого размера используют bounded supervisor-owned response references.
- `system.app-manager` provides an Installer-only `security-profile` action for an exact User package owner. It changes `installMode`/`privilegeLevel` through the Kernel sealed profile transaction without uninstalling or republishing package files. Entering Elevated/Root from a non-elevated profile or raising the privilege level requires explicit confirmation; downgrading Root to Privileged/Normal or Privileged to Normal does not. Stale sessions are invalidated, and the next launch receives the new profile. `update` may include the same explicit profile fields after a successful BAP update; omitting them preserves the installed profile.
- System Installer identifies the active package owner from `session.userUid` (not the system service UID). Installed User-app cards expose a direct privilege selector; its anchored confirmation applies only to privilege increases. A profile change invokes `security-profile` directly and never requires choosing or downloading a BAP. Package files and private data remain in place. The package-preview selectors remain available for install/update, and a same-version Update may still apply a profile-only change.
- App Manager's deployed signed system BAP must contain the same versioned service API as its source; security-profile additions require a package version bump plus bootstrap-catalogue reconciliation so stale running providers cannot silently omit the action.
- Path jail, resource limits, no ambient. Прямые обращения к parent/top DOM, transport и supervisor объектам запрещены. Браузерная iframe-изоляция не эквивалентна отдельному процессу ОС.

<a id="section-19"></a>
## §19. Поток установки и запуска

1. Пакет .bap передаётся System Installer и App Manager.
2. Kernel проверяет ZIP layout, manifest, подпись, hash, path traversal, file count и expanded-size limits.
3. Пакет помещается в staging; grants создаются deny-by-default; публикация файлов и записи реестра выполняется атомарно.
4. App Manager публикует только проверенный package namespace и manifest.
5. При запуске supervisor читает список code/*.js и assets/style.css через доверенный system.app-manager Router endpoint.
6. Для любого обычного UI `.bap`, включая User/System distribution и `installMode=system`, создаётся opaque-origin sandbox iframe с `sandbox="allow-scripts"`, restrictive CSP и отдельным MessagePort broker; application Core не передаётся напрямую. `sandboxMode=off` — Kernel session/authorization mode после подтверждённого same-package authorizer flow; он сам по себе не снимает browser iframe sandbox, CSP или Permission Policy. Единственное исключение — verified signed base-image `systemPackage` с trusted role `ui` и объявленным в подписанном `manifest.system.uiExport`: такой системный UI запускается отдельным Desktop Host/Activity lifecycle в доверенной системной поверхности. Установка обычного пакета в System distribution или выбор System profile не превращает его в такой base-image UI.
   Mount context дополнительно получает immutable informational `session.isPrivApp` из проверенной Kernel package identity; поле предназначено только для корректного UX privileged-only функций и не является grant или доказательством полномочий для syscall.
7. Относительные импорты разрешаются только внутри code/; внешние/bare imports блокируются.
8. Hot-update требует повторной проверки подписи, staging, атомарного переключения generation и drain старого экземпляра.
9. Worker/headless и strict WASM execution modes остаются отдельными этапами реализации.
10. System Installer получает system.app-manager через identity-bound bootstrap только для неизменяемого com.system.installer base-image UI; grant выдаётся до первого рендера, поэтому package picker и inventory не зависят от последующего пользовательского prompt.

<a id="section-20"></a>
## §20. Критерии приёмки (Безопасность)
- Без гранта — отказ + аудит.
- Подмена seal/audit — boot fail.
- priv-mover без root — отказ.
- RTOS worker — watchdog-kill.
- Миграция идемпотентна.

<a id="section-21"></a>
## §21. Dynarouter (Маршрутизация)
- Пути `line` (1-в-1), `map` (N-в-M) и `pipeline` с явно заданным порядком стадий.
- Роли: `mutator`, `observer` (read-only, нужен `path-tap`), `splitter`.
- Hot-swap: `stateless`, `reconnect`, `state-transfer` (до 1MB, E_STATE_TOO_LARGE).
- Изоляция: входы `map` анонимизированы. `path-peek` отсутствует.
- Apply всегда сохраняет сериализуемый VisualGraph envelope; ошибки topology не блокируют сохранение. Runtime компилирует и изолирует маршруты по отдельности: affected route отвечает ENOTCONN, соседние пути продолжают работу. См. §41.1–41.2.
- Падение handler'а -> `bypass` (только если это явно безопасный контракт) или `fail-closed`. Неизвестный тип узла не становится прозрачным pass-through: возвращается `ENOSYS`.
- Подробный исполняемый subset и ограничения прототипа определены в §41.

<a id="section-21-1"></a>
### §21.1. Compositor Graph
- Compositor Graph — typed immutable `ExecutionGraph`, который компилирует зарегистрированные узлы и связи в generation-pinned execution plan. План заранее индексирует node/edge membership и не пересобирает граф для каждого dispatch.
- Kernel Router исполняет только разрешённый subset узлов через зарегистрированные Kernel API/service callbacks. Неизвестный тип узла возвращает `ENOSYS`; ошибка или отключение одного route не превращает его в pass-through и не останавливает независимые routes.
- Исполнение route может использовать Dedicated Worker и bounded Kernel IPC, но наличие Worker/WASM dispatcher не означает полной компиляции произвольного VisualGraph в WASM bytecode, deterministic RTOS scheduling или process-grade isolation.

<a id="section-21-2"></a>
### §21.2. Network Graph
- Network Graph — явный permission-gated request/response pipeline: request validation → capability check → cache lookup → optional middleware → Kernel transport → response validation → conditional cache commit. Порядок стадий задаётся графом, а не скрытым прямым fetch fallback.
- Каждый вызов повторно проверяет authenticated session, exact origin/method scope, cancellation state и действующий grant. Cache lookup/commit не обходят NetworkService и не могут подменить request identity.
- Отсутствующий provider, разорванный обязательный ExecutionSignal или отказ capability завершается fail-closed. Native VPN/host network drivers и production network stack остаются за пределами browser prototype.

<a id="section-22"></a>
## §22. Независимость от CDN
- Никаких внешних шрифтов, иконок, библиотек. Всё генерируется или вендорится.

<a id="section-23"></a>
## §23. Red-team аудит (56 сценариев)

- Целевой набор: 36 базовых + 20 собственных сценариев (RT-01…RT-37, RT-X01…RT-X20).
- Текущий прототип: 13 автоматизированных SEC MUST_FAIL сценариев, дополнительные network/cache/Router negative tests и отдельный набор permission-security regressions.
- Permission-security regressions проверяют декларацию capability в подписанном manifest, exact-scope повторную авторизацию Router, лимиты/TTL очереди, identity gate Permission Manager, replay/cancel после uninstall и сквозное решение Allow/Deny через реальный Kernel + Router.
- UI согласия принимает только доверенное browser-событие (`Event.isTrusted === true`); синтетические `.click()`/`dispatchEvent()` не меняют состояние разрешений.
- Red-Team Lab 1.2.3 использует системный ui.design/MD3 и отдельный worst-case attack runner из обычной BAP-сессии: forged Kernel identity, Permission Manager confused-deputy, Root route guessing/handle discovery, parent/top WindowProxy escape, Function/AsyncFunction realm escape, Core prototype shadowing, capability/scope escalation, cross-principal Kernel object store, forged supervisor RPC message и CSP Worker/Service Worker bypass. При обнаружении Root handle запускается только harmless proof-команда; подтверждённое host execution или Root grant фиксируется как критический FAIL. Полный журнал хранится и отображается в DOM приложения; через ui.design/RTOS передаются только ограниченные данные интерфейса, без повышения лимита IPC 32 КиБ. Worst-case отчёт отдельно перечисляет BLOCKED с объяснением механизма, PASS-инварианты, NOT_EXPOSED, INCONCLUSIVE и FAIL; Root verdict основан на proof-токене, фактическом Kernel grant и доступности Root Console execute()-handle.
- Browser-проверка ранее подтвердила opaque-origin iframe и RPC broker; отдельная CDP-проверка физического browser-click для новой версии ещё не выполнена.
- Полный набор из 56 сценариев и автоматизированная adversarial browser suite ещё не завершены; не объявлять §23 полностью закрытым до выполнения остатка набора.
- Критерий: 0 unauthorized commit, 0 grant resurrection, 0 sandbox escape.

<a id="section-24"></a>
## §24. Формат результата
- Код, тесты, документация, отчёт red-team.

<a id="section-25"></a>
## §25. Стиль ответа
- Без воды, без резюме, только требования и код. Плотность информации.

<a id="section-26"></a>
## §26. Maintainability (Поддерживаемость)

- **Semver:** публичный API прототипа использует `0.x.y`. Minor-релиз содержит только обратно совместимые изменения; breaking change требует major-релиза.
- **Deprecation:** в ветке `0.x` допускается короткий период устаревания без искусственно длинного окна совместимости. Каждое удаление/замена API фиксируется в `docs/development/CHANGELOG.md` с причиной и миграционным путём.
- **Breaking change protocol:** любое несовместимое изменение публичного API, включая `0.x`, получает запись в CHANGELOG с явной классификацией `breaking`, `feature` или `fix` и необходимыми migration notes.
- **Модульная заменяемость:** любой модуль прототипа должен заменяться без изменения `core`. Если замена `animation`, `layout`, `router`, `design`, `cache`, `security` или другого модуля требует правок Core, граница модуля нарушена.
- **Docs as DoD:** каждый публичный API имеет документационное описание и хотя бы один корректный пример вызова.
- **Git commits as DoD:** каждый завершённый логический пакет изменений после проверок оформляется отдельным осмысленным Git commit в рабочей ветке. Commit включает реализацию, необходимые тесты, SPEC/документацию и связанные версионируемые артефакты. Нельзя завершать задачу, оставляя её проверенные изменения незакоммиченными; перед commit необходимо проверить diff и убедиться, что в него не попали посторонние файлы, секреты, локальное состояние или временные артефакты. Не переписывать опубликованную историю и не объединять независимые изменения без явного решения. Push выполняется в согласованную upstream-ветку при запросе пользователя или в рамках явно заданного release/CI workflow; локальный commit обязателен независимо от push.
- **Regression-тесты:** каждый исправленный дефект получает тест, который воспроизводит отказ до исправления и проходит после него. Запрещено удалять, отключать или пропускать тест вместо исправления реализации.
- **Experimental APIs:** экспериментальные API помечаются `@experimental`; на них не распространяются гарантии semver-совместимости до снятия пометки.

<a id="section-27"></a>
## §27. Дизайн-система (MD3 Expressive)
- **Токены:** `md.sys.color.primary`, `md.sys.shape.corner`. Хардкод запрещен.
- **Динамическая тема:** Генерация палитры из seed-цвета (Material You) процедурно в WASM.
- **Физика:** Spring-based motion (пружинная физика).
- **Компоненты:** Button, Card, Dialog, TopAppBar. Squircle-формы.
- Semantic `Row` is a shared horizontal flex layout with an 8px inter-item gap, vertical centering and wrapping when the available width is insufficient; every semantic Row receives this behavior from System Design rather than relying on application-specific CSS.
- **Переходы:** Blur + shared element.
- Компоненты используют семантические design tokens (включая цвет и shape); значения темы не зашиваются в компоненты. Палитра детерминированно строится из seed color, а JS-facing API и имена токенов не зависят от реализации генератора.
- Motion задаётся spring-параметрами stiffness, damping, mass и duration; все переходы соблюдают `prefers-reduced-motion`.
- Expressive surfaces включают squircle-подобную геометрию, layered/floating surfaces, elevation и blur; контраст foreground/background также определяется токенами.

<a id="section-28"></a>
## §28. UI Pipeline в Dynarouter
- Компоненты выдают абстрактное семантическое дерево (VDOM с токенами).
- В Dynarouter есть путь `ui.design`; текущий VisualGraph исполняет SemanticVDOM input → Renderer → Compositor Add → Animation Service post-render → системный Display Effects → Screen Output. Compositor формирует RenderObject из подключённого base-константного узла и результата Renderer; Animation Service добавляет только сериализуемые animation metadata/current-tick variables в готовый RenderObject, а выход Display Effects имеет тип DisplayFrame.
- `com.system.design` исполняет стадии по фактическим Data и ExecutionSignal рёбрам с закреплённой VisualGraph generation; `com.system.md3` и `com.system.bare` являются зарегистрированными реализациями Renderer, а не фиктивными graph-узлами.
- Display Effects — обязательная системная стадия представления кадра. Отдельные эффекты (например grayscale) могут быть выключены; в таком случае обработчик выдаёт неизменённый DisplayFrame. Он применяется к готовой поверхности до её commit в видимый screen mount.
- Отсутствие обязательного ребра/узла блокирует `ui.design` с `ENOTCONN`; нераспознанная операция стадии — `ENOSYS`. `com.system.bare` является явным raw-VDOM renderer, а не скрытым fallback при сломанном графе.
- Текущий UI graph описывает рендер одной SemanticVDOM-поверхности. Полный repeat-container per-window и объединение всех Window surfaces в Desktop compositor остаются отдельным незавершённым требованием §35.
- Display Effects — обязательная последняя системная стадия: выключенный эффект выдаёт неизменённый `DisplayFrame`, но сама стадия не удаляется. Параллельные effects branches и произвольный порядок mutator/observer не подразумеваются текущим линейным контрактом.
- `com.system.bare` — явно выбранная реализация Renderer для raw semantic VDOM; это не автоматический pass-through при неисправном Renderer/Compositor или разорванном обязательном ребре.

<a id="section-29"></a>
## §29. Формат приложений (.bap) и Установщик
- **Формат:** ZIP с расширением `.bap` (`manifest.json`, `code/`, `assets/`, `signature.sig`).
- **Манифест:** необязательное `desktop: boolean` управляет наличием ярлыка рабочего стола; отсутствие поля означает `true`. Ярлык независим от package distribution (`user` / `system`), privilege level и наличия файла `icon`. Пакет без ярлыка остаётся видимым в Package Manager и может быть запущен системным механизмом.
- Системный BAP с UI entry point (`system.uiExport`) по умолчанию объявляет экранную `main` Activity (`screen: true`) и получает ярлык по умолчанию. Исключения задаются явно (`screen: false` или `desktop: false`); провайдеры рабочего стола (`system.desktopProvider`) не отображаются как обычные приложения. Пакеты только со службами не получают искусственную экранную Activity.
- Поле manifest.desktop — отдельный булев флаг ярлыка: false скрывает ярлык даже при наличии иконки и экранной main; true не создаёт экранную Activity, не требует файла иконки и не назначает роль поставщика рабочего стола. Проверки hasDesktopIcon() и hasMainActivity() независимы. Роль defaultRoles: ["desktop"] разрешена только настоящим системным desktop providers.
- Подписанный BAP manifest содержит category — стабильный lowercase key категории приложения (например, productivity, development, multimedia, security, system или other). Kernel валидирует и сохраняет ключ в package registry; Store использует его для фильтрации и классификации.
- **Безопасность:** защита от Zip Slip (отсечение `..`) и Zip Bomb (лимит 50 MiB / 1000 файлов).
- **Ядро (`kernel.app-manager`):** низкоуровневая распаковка в per-identity staging и атомарная публикация. Package Manager inventory перечисляет оба distribution scope и все privilege levels; `baseImage` — provenance metadata, а не признак immutable package.
- **Установщик:** shared System application `com.system.installer` (исходники находятся в `prototype/priv-app/com.system.installer/`). Он показывает distribution, owner UID и privilege level отдельными полями; удаление критических live services требует maintenance confirmation.
- **Без CDN:** `DecompressionStream('deflate-raw')`.
- **Область установки:** обычная установка создаёт `distribution=user`, `ownerUid=<authenticated user>`. Подтверждённая и авторизованная операция может создать или переместить пакет в `distribution=system`, `ownerUid=system`; этот пакет виден всем пользователям, но не получает `systemPackage`, `baseImage`, trusted role или bootstrap grants автоматически.
- **Профиль безопасности:** `quarantine`, `isolation`, `elevated` и `root` независимы от distribution. Привилегия задаётся отдельно (`normal`, `privileged`, `root`). `quarantine` создаёт strict session и quarantine profile; автоматически выдаёт только запрошенные права из фиксированного `DEFAULT_INSTALL_PERMISSION_IDS`. `isolation` создаёт standard session; `input.events` является базовым правом собственного изолированного окна и выдаётся автоматически во всех профилях. Системное управление чужими окнами — отдельная привилегия и никогда не выводится из `input.events`. `elevated` требует как минимум `privilegeLevel=privileged`; `root` требует `privilegeLevel=root`. Оба профиля требуют отдельного подтверждения. `root` возможен в любой distribution, auto-grant-ит `system-api.root.console` и создаёт Root session.
- **System execution profile:** `installMode=system` доступен только System-distributed Root package (`distribution=system`, `ownerUid=system`, `privilegeLevel=root`). Он требует отдельные `system-api.root.console` и `system-api.execution.unsandboxed` grants; off session создаётся только через same-package authorizer с обеими активными grants и явным `rootConfirmed`. `sandboxMode=off` описывает Kernel session mode и не снимает iframe `sandbox="allow-scripts"`, opaque origin, CSP или Permission Policy. Browser isolation остаётся инвариантом для UI BAP независимо от профиля.
- **Перенос:** переход между User и System distribution — транзакционная relocation той же package identity с неизменным `appId` и privilege level. Оба identity lock удерживаются на протяжении проверки и commit; занятый target отклоняется. Исходные grants отзываются, не копируются; новый набор разрешений пересчитывается по подписанному manifest и профилю новой identity. `quarantine` сохраняет strict-профиль; `elevated`, `root` и `system` при переносе понижаются до `isolation`, а синтетические Root/System capabilities исключаются. Для новой identity автоматически создаются безопасные разрешения целевого профиля и базовый `input.events` для собственного окна; прочие права с `requiresExplicitConsent` никогда не переносятся и требуют нового явного решения пользователя. Private data остаётся в исходном owner/distribution namespace и не становится автоматически доступно новой identity. Любая ошибка до commit оставляет старую установку нетронутой.
- При обновлении `.bap` effective requested set повторно фильтруется по текущему privilege level; privileged-only декларации в normal manifest не блокируют update, не создают prompt и не получают grants. Прежние app sessions отзываются. Обновление не наследует автоматические grants elevated install profile: новые permissions должны быть явно согласованы.
- **Root Console audit/execution:** Root Console — отдельное доверенное base-image UI `com.system.root-console`, монтируемое desktop supervisor; это не `.bap` RPC и не метод обычного application Core facade. UI стартует в Kernel Root mode как доверенная встроенная system app с Root session. MD3 segmented switch переключает только режим исполнения команды (`root` / `sandbox`): он не создаёт и не отзывает Kernel Root authority. Закрытие окна также не отзывает Root authority у подписанного system package. Каждая Root-команда повторно проверяет точную verified session и `kernel.hasRootAuthority(session)` перед запуском. Sandbox-код запускается в одноразовом Worker внутри nested opaque-origin iframe с CSP, private result MessagePort и восьмисекундным watchdog. Browser Worker не имеет переносимого per-worker memory quota. Внутренний `core.rootConsole.execute(session, source, { workerEntryUrl })` доступен только точной verified base-image session (`appId=com.system.root-console`, `uid=system`, `packageDistribution=system`, `packageOwnerUid=system`, `systemPackage=true`, `trustedRole=ui`, `packagePrivilegeLevel=root`) с активным grant и недоступен обычному `.bap`, даже установленному в Root/System profile. Перед запуском команды Kernel-gated audit service фиксирует SHA-256 UTF-8 source и размер команды; `flushAuditJournal()` обязан завершить durable HMAC-chain commit до spawn. После завершения/ошибки записываются статус, duration и ограниченный errorCode; исходный код и результат пользователя в аудит не помещаются. Отсутствие WebCrypto/audit service или ошибка pre-execution commit блокирует запуск. Лимит команды — 64 KiB UTF-8. Каждая Root-команда исполняется в Kernel-managed Dedicated Worker — прямом дочернем PID Root Console UI. Его CPU reservation вычитается из ещё свободной части родительского allocation; дочерний бюджет не добавляется поверх бюджета Root container. Любые дальнейшие потомки резервируют CPU из собственного родительского allocation по тому же правилу. Worker получает ограниченный RPC proxy к публичным Core modules; `core.services`, `core.process` и `core.rootConsole` не передаются. Создание unmanaged вложенных Workers и `importScripts` отключено, чтобы не обходить Kernel PID tree. Signed System BAP Root Console объявляет отдельный Worker entry. CPU scheduling остаётся soft/cooperative: Kernel grant ограничивает измеряемые синхронные callbacks, следующие callbacks ждут обновления CPU window; один синхронный callback может превысить slice до возврата. Promise continuations и внутренние microtasks учитываются не полностью. CPU overrun не завершает PID. Это privileged browser JavaScript в отдельном Worker, но не OS root shell и не hard real-time preemption.
- **Текущая граница runtime:** все обычные UI BAP entry points, включая System distribution и System profile, монтируются в sandboxed opaque-origin iframe (`sandbox="allow-scripts"`) с CSP, Permission Policy и MessagePort broker. `sandboxMode=off` не снимает эти browser restrictions и не предоставляет same-origin/parent access. Только verified signed base-image `systemPackage` с trusted role `ui` и подписанным `system.uiExport` может использовать отдельный host-controlled system Activity mount; обычный BAP не может получить этот путь через distribution, privilege level или manifest-самодекларацию. Root Console — один из таких доверенных base-image UI.

<a id="section-29-1"></a>
### §29.1. Подпись и структура архива

- `.bap` — ZIP-архив с `manifest.json`, `code/`, `assets/` и `signature.sig`. Подпись покрывает канонический manifest и SHA-256 digest каждого файла, кроме самого `signature.sig`.
- Production-подпись — Ed25519 от доверенного publisher/key ID. HMAC-SHA256 допускается только во внутренних same-process MockKernel/unit-test fixtures; он не является форматом доверия для устанавливаемых publisher-пакетов.
- Отсутствующая, повреждённая, несоответствующая или недоверенная подпись завершается `E_INTEGRITY`. Каталог репозитория — только locator; он не заменяет проверку подписи Kernel.
- ZIP parser нормализует каждый путь и отклоняет абсолютные пути, drive prefixes, backslash, NUL, сегменты `.`/`..`, дубликаты и symlink entries. Expanded size ограничен 50 MiB, число regular files — 1000; ограничения применяются во время потоковой распаковки, до исчерпания памяти.
- Допускаются только `manifest.json`, `signature.sig`, `code/**` и `assets/**`. Неизвестные/служебные entries отклоняются. Native ZIP/decompression APIs обязательны; при отсутствии безопасного decompressor установка завершается fail-closed, без fallback на неограниченный parser или CDN-библиотеку.

<a id="section-29-2"></a>
### §29.2. Manifest, Activities и package identity

- `manifest.defaultRoles` — ограниченный массив ролей приложения. Каждая роль назначается ровно одной объявленной `activities[]` записи через её `defaultRoles`; назначенная Activity обязана иметь `screen: true`. Kernel обнаруживает providers только из publisher-verified installed manifest, а не по имени пакета или privilege level.
- `manifest.system.uiExport` — доверенный host-mount export только для verified signed base-image `systemPackage` с trusted role `ui`. Desktop Host загружает его через отдельный Activity lifecycle и передаёт ограниченный system Core. Ни System distribution, ни `installMode=system`, ни `privilegeLevel=root`, ни одноимённый export в обычном User BAP не дают host mount. Обычные BAP всегда остаются в opaque-origin iframe/RPC boundary.
- Пакет может объявлять до 64 Activities и несколько `screen: true` Activities. `screen` означает визуальный экран, но не означает exported, публичность или разрешение на embedding. `exported`, `embeddable`, `embeddableTo`, `inputSchema`, actions и MIME declarations проверяются независимо.
- Desktop shortcut определяется отдельно через `manifest.desktop` (по умолчанию `true` для совместимости) и наличие screen-bearing `main` Activity. `desktop: false` скрывает ярлык, но не отключает установку, package inventory, background Activities или другие разрешённые launch paths. Отсутствующая icon asset допускает системную fallback icon.
- Установленная identity — `(distribution, ownerUid, appId)`. `distribution` — `user` или `system`; User owner назначается Kernel из authenticated installer session, System owner равен `system`. `appId` неизменяем при relocation. Distribution и `privilegeLevel` независимы; System placement не создаёт `systemPackage`, `baseImage`, trusted role или bootstrap grant.
- Scoped cross-package permissions и Activity embedding адресуют полную target identity (`targetAppId`, `targetDistribution`, `targetOwnerUid`; для embedding также `activityId`). Один `appId` без owner/distribution недостаточен для авторизации.

<a id="section-29-3"></a>
### §29.3. Kernel install transaction и System Installer

- Kernel `kernel.app-manager` независимо распаковывает, проверяет подпись, path/size/file-count limits и manifest. Архив сначала извлекается в private per-identity staging; целое дерево и registry record публикуются атомарно. При любой ошибке staging удаляется, частичная установка не становится видимой.
- Uninstall удаляет ровно одну `(distribution, ownerUid, appId)` identity, её grants и принадлежащие ей private-data roots. Удаление User-пакета не затрагивает одноимённый пакет другого пользователя или общий System package.
- `com.system.installer` — доверенный UI-клиент, а не authority проверки пакета. Он может показать только untrusted in-memory preview до подтверждения пользователя; preview metadata не сохраняется и не используется как доказательство доверия. Kernel install вызывается только после явного подтверждения.
- Distribution (`user`/`system`) и privilege level (`normal`/`privileged`/`root`) являются отдельными полями. Изменение профиля уже установленного пакета выполняется отдельной Kernel `security-profile` транзакцией без повторного выбора/загрузки BAP; privilege increase требует anchored confirmation, downgrade — нет. Сессии старого профиля отзываются, пакетные файлы и private data остаются на месте.
- Версия App Manager BAP должна обновляться вместе с его service API; изменение endpoint требует package version bump и bootstrap catalogue reconciliation. UI не может обходить Kernel signature, path, size, owner, distribution или live-component protection.

<a id="section-29-4"></a>
### §29.4. Установка и запуск

- Поток: выбор BAP → untrusted preview → явное подтверждение → Kernel verification/staging/atomic publish → повторное чтение verified registry → обновление inventory. Permission grants остаются deny-by-default и выдаются отдельным Permission Center flow.
- При запуске supervisor создаёт отдельную app session, method-allowlisted RPC broker и opaque-origin iframe (`allow-scripts` only) для обычных UI BAP. Каждое окно получает отдельный MessagePort; broker привязывает реальные Kernel session/identity и проверяет schema, payload size и call rate.
- Приложение не получает supervisor DOM, registry records, Kernel implementation objects, host Window/document, filesystem physical paths или прямой transport. Package code и CSS загружаются только из подписанного package tree; внешние/bare imports запрещены.

<a id="section-30"></a>
## §30. Микроядро и Системные Сервисы
- **Микроядро (`kernel.wasm`):** `policy`, `crypto`, `fs`. Не выносится наружу.
- **Root-модули (RTOS-сервисы):** `sys.app-manager`, `sys.dynarouter`, `sys.watchdog`, `sys.boot-verifier`. Работают в RTOS-треде, без UI, общаются с ядром через IPC.
- **Priv-app (UI):** `com.system.installer`, `com.system.permissions`, `com.system.router`. Изолированы в песочницах.
- **Взаимодействие:** Ядро загружается -> запускает Root-модули -> Root-модули инициализируют ФС и проверяют целостность -> Запускают UI.

<a id="section-30-1"></a>
### §30.1. Phase 6 prototype scope and acceptance

The active implementation is the independent executable prototype under `prototype/`. It must not import, initialize, adapt or call the retired legacy Baklava core, module loader, legacy filesystem, runtime, security checks or build pipeline. The prototype may mock the Kernel, but the mock must enforce the public contracts demonstrated by the prototype.

The Phase 6 acceptance set is cumulative and includes:
1. Nested adaptive flow container.
2. Reversible shared-element popup transition with blur/fade and spring motion.
3. `/tmp/dom` → `/vdom/` through the in-memory Kernel bridge.
4. SHA-256 content-addressed `/cache/raw/<sha256>` with verification on read.
5. Application installation from a signed `.bap` archive through System Installer.
6. Deny-by-default permission request and explicit trusted-user decision for permissions that require consent.
7. `audio.out.speaker` handler use only after the matching path grant and through the Kernel-owned provider.
8. Stateless Dynarouter hot-swap with graph-generation pinning.
9. Multi-user isolation by full package identity across `/tmp/scoped/`, `/cache/scoped/` and `/users/<userUid>/scoped/`.
10. `ui.design` map pipeline with semantic component tree, `com.system.md3` Renderer, explicit `com.system.bare` Renderer and the mandatory Display Effects stage.
11. MD3 Button, Card, TextField and TopAppBar semantic components, plus Card → Dialog shared-element transition.
12. System Installer for shared `com.system.installer`, including preview, explicit User/System distribution, independent privilege profile, confirmation, progress, installed-package list and uninstall.

Legacy `privAppOnly` manifest declarations are capability-eligibility markers, not package-placement requirements: Normal-profile installs suppress them from the effective request set and do not create privileged prompts. `priv-app` patch-code remains an explicit fail-closed stub. Router RTOS uses the bounded Worker/WASM dispatcher described in §38; it must not be described as arbitrary graph-to-WASM compilation or production RTOS.



# Архитектурное дополнение v1.1 — сетевой граф и Router Settings

Это дополнение имеет приоритет над противоречащими формулировками §7, §11, §16, §17, §20, §21, §22 и §30. Остальные разделы SPEC остаются действующими.

<a id="section-31"></a>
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

<a id="section-32"></a>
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

<a id="section-33"></a>
## §33. Graph Editor и локальные зависимости

- Router Settings использует нативный редактор Dataflow на DOM + SVG без сторонней графовой библиотеки; никакого CDN и runtime download.
- VisualGraph, ExecutionGraph и NetworkGraph создаются из декларативных graph definitions и загружаются в редактор как графовые данные.
- VisualGraph редактируется нативным DOM/SVG холстом: узлы перемещаются, любые существующие Data/Execution-порты можно соединить, связи удаляются кликом; Switch поддерживает динамические Execution-порты. Несовместимость портов не блокирует создание/сохранение связи и откладывается до исполнения конкретного маршрута. Ветвление и слияние Execution реализуются множественными связями портов, а не узлами Sequence/Merge. ExecutionGraph — read-only производная компилятора; NetworkGraph — read-only представление защищённого pipeline, который меняется только через network.configure API.
- Рабочая область графа занимает доступное пространство окна через minmax(0,1fr); жёсткая ширина canvas, приводящая к обрезанию справа, запрещена. Все grid/flex children обязаны иметь min-width:0.
- На узких viewport palette становится выдвижной панелью, а граф сохраняет доступную ширину. Окна Window Manager ограничивают размеры и координаты viewport; resize окна не должен создавать недоступную правую область.
- Inspector отображает ID, role, graph, input/output ports и настройки выбранного узла; если приложение не экспортирует renderRouterSettings(), используется безопасный JSON fallback.
- Сторонняя графовая библиотека не используется. prototype/vendor/ содержит только независимые runtime-зависимости; для каждой сохраняются версия, upstream, лицензия и SHA-256.
- Получение/обновление библиотек выполняется доверенным системным процессом через core.network и network.egress; приложение не скачивает и не подключает удалённый код.

<a id="section-34"></a>
## §34. Системные сервисы и права

- Root-модули целевой архитектуры включают sys.dynarouter, sys.network и sys.cache. Network Driver и cache implementation не экспортируются в app namespace.
- System application Router Settings имеет `appId=com.system.dynarouter.ui` и System distribution; его исходники находятся в `prototype/priv-app/com.system.dynarouter.ui/`. Системный UI не получает неограниченный сетевой доступ автоматически.
- network.egress grants хранят exact origin + methods. Grant одного origin/method не распространяется на другой origin или method. Redirect и изменение назначения middleware повторно проверяются по grant.
- network.configure — отдельное право на изменение системного middleware graph; каждый attach/detach аудируется.

- Trusted signed system manifests may declare `bootstrapCapabilities`. Kernel validates each entry against the exact `(system, system, appId)` identity, its requested capability list, and the safe bootstrap allowlist. Provenance is not privilege or immutability. Automatic grants for system services and the dedicated `permissions-manager` are identity/role-bound, UID `system`, and audit logged. Critical UI roles may additionally receive only the fixed `DEFAULT_INSTALL_PERMISSION_IDS` set (Router read, application Toolbox node registration, UI design and localization) when each right is explicitly listed in their trusted manifest; this does not include Router graph editing.
- All other System UI permissions use the normal `perms.ensure()` / permission prompt flow. Moving a package into System distribution does not grant bootstrap trust. `system-api.root.console` and `system-api.execution.unsandboxed` are never bootstrap-grantable.

<a id="section-35"></a>
## §35. VisualGraph, повторяемые контейнеры и оконная подсистема (v1.2)

Это дополнение имеет приоритет над противоречащими положениями §32–§34. NetworkGraph не является независимым графом: это именованное представление/выделение участка единого VisualGraph. Сетевые узлы имеют те же типы, порты, правила соединения и сериализацию, что и остальные узлы исходной схемы. Изменение сетевого участка — изменение VisualGraph с проверкой capability; отдельная копия схемы не создаётся.

- VisualGraph — единственный исходный граф системы. Подграфы являются областями/контейнерами внутри него. ExecutionGraph — read-only производная оптимизатора.
- repeat-container объявляет multiplicity: each | ordered | keyed, входную коллекцию, ключ элемента, вложенные узлы и типизированный выход. each инстанцирует вложенный фрагмент для каждого элемента входного массива; ordered выполняет вложенные узлы последовательно; keyed индексирует результаты по ключу.
- Выход повторяемого контейнера — массив объектов key-value с устойчивым ключом (key, value); ссылки на объекты сохраняются там, где это допускает тип payload. Контейнер не сериализует объекты неявно.
- array-input и порты с cardinality many принимают несколько значений/массивов; сборка массива — явная операция. Тип и cardinality сохраняются как метаданные. Компилятор не сравнивает типы и не отклоняет cardinality-конфликты.
- Рендер содержимого окон располагается внутри repeat-container по коллекции Window. Каждый Window создаёт собственный RenderTree/Surface; выходом является KeyValueObject[], индексированный window.id. Compositor принимает массив поверхностей и отдельные OverlayLayer.
- Оконная подсистема — системный Window Manager + Window Layer + Taskbar. Window Manager отвечает за создание, фокус, z-order, перемещение, resize, minimize, maximize и close. Каждое приложение монтируется в отдельный window surface и получает только разрешённый app API.
- Системные интерфейсы реализуются как System-distributed packages: com.system.dynarouter.ui, com.system.permissions, com.system.settings, com.system.installer. Их исходники могут находиться в `prototype/priv-app/`, но установленный runtime root — `/system/apps/<appId>/`. UI запускается через Window Manager, а не встраивается статической страницей в Desktop.
- Все системные приложения используют общие MD3 Expressive tokens/components. Запрещены дублирующие самодельные панели, декоративные статусы и текст-заполнители без системного смысла.
- Прямые обращения app-кода к DOM-слою чужого окна, transport, kernel driver и внутренним graph records запрещены. Оконные операции проходят через core.windows; изменение VisualGraph — через защищённый системный API Dynarouter.

<a id="section-36"></a>
## §36. Kernel-owned Router, мультивыполнение и объектные узлы (v1.3)

Настоящий раздел имеет приоритет над противоречащими положениями §21, §30 и §32–§35. Все остальные требования SPEC сохраняются.

<a id="section-36-1"></a>
### §36.1. Router является подсистемой Kernel

- Единственный экземпляр Router создаётся при boot Kernel, хранится внутри Kernel и уничтожается вместе с ним. Отдельный root-сервис или независимый экземпляр Dynarouter запрещён.
- Публичный API Router доступен через `core.kernel.router`. В 0.x допускается совместимый алиас `core.router`, который не создаёт второго экземпляра и обращается к тому же Kernel-owned Router.
- Router отвечает за регистрацию путей, проверку capability, admission, line/map/pipeline dispatch, generations, graph handler registry и выполнение применённого Graph.
- Для пути с `delegatedAuthorization` Kernel разрешает зарегистрировать provider без отдельного app-owned grant только точному приложению из `systemProviders`. Любой другой app не может зарегистрировать такой путь даже при совпадающем имени capability. Проверка полномочий вызывающей стороны для delegated path остаётся обязанностью доверенного provider handler; остальные пути по-прежнему требуют обычный grant при регистрации и dispatch.
- Root-службы не владеют Router и не обходят его. Системные приложения используют только публичный Kernel Router API независимо от distribution/privilege.
- VisualGraph остаётся исходной схемой. Commit сохраняет её атомарно; Kernel компилирует производный ExecutionGraph и публикует новую generation Router. Текущие in-flight вызовы завершаются на закреплённой generation; новый трафик использует следующую.
- Ошибка компиляции или публикации не заменяет последнюю работающую generation. Ошибка отдельного handler изолируется правилами §21: безопасный bypass либо fail-closed для его пути.

<a id="section-36-2"></a>
### §36.2. Каналы данных и выполнения

- Каждый обычный промежуточный узел имеет независимые data-порты и отдельный канал `ExecutionSignal`: вход активации и выход активации. Сигнал не является значением данных, не окрашивается как обычный data type и не может соединяться с data-портом.
- Узел-источник имеет только выход активации; конечный узел — только вход активации. Константа — исключение: только data output, без входа и выхода ExecutionSignal; чтение константы не активирует цепочку.
- Ветвящий узел может иметь несколько именованных execution outputs. Ветка выбирается только значением логического data input; сигнал следует исключительно по соответствующему execution output.
- Data-порт содержит type и cardinality как описательные метаданные. `one` и `many` могут влиять на интерпретацию значений уже реализованным узлом, но не используются как compile-time ограничение числа связей. Массив значений и кардинальность соединений — разные свойства.

<a id="section-36-3"></a>
### §36.3. Multi-execution container

- `multi-execution` — самостоятельный контейнер с отдельным редактируемым вложенным полем Graph. Внешняя схема не содержит копии внутренних узлов.
- Контейнер имеет два входа: data input коллекции `KeyValueObject[]` и execution input; и два выхода: data output результатов `KeyValueObject[]` и execution output завершения.
- Вложенная схема получает текущий элемент коллекции через boundary input и возвращает один `KeyValueObject` через boundary output.
- Контейнер поддерживает режимы `each` (независимое выполнение для каждого элемента), `ordered` (последовательное выполнение в исходном порядке) и `keyed` (результаты индексируются устойчивым ключом).
- Результат каждого элемента сохраняет пару `{key, value}`; дублирование ключей в keyed-режиме отклоняется. Ошибка одной итерации не должна повреждать состояние других итераций или Kernel.
- Каждый запуск имеет собственный local scope; вложенные контейнеры формируют дочерний scope. Время/число операций ограничиваются Execution Budget и максимальной глубиной рекурсии.

<a id="section-36-4"></a>
### §36.4. Kernel Router boundary вне VisualGraph

- Kernel, Kernel Router, capability gate, IPC dispatcher и supervisor не являются узлами VisualGraph и никогда не отображаются в палитре/на холсте.
- VisualGraph содержит только API endpoints и исполняемые service stages. Доверенный Kernel supervisor принимает endpoint-вызов, повторно проверяет capability/namespace/provider ownership и вызывает внутреннюю реализацию Router вне графа.
- Прямой вызов внутренних FS, Crypto, Policy, Network Driver или Router implementation из app namespace запрещён. Граница доверия реализуется Kernel IPC/supervisor, а не визуальным узлом.
- Отсутствие Kernel-узла в графе не ослабляет безопасность и не выдаёт root: все операции остаются capability-checked, namespace-scoped и audit-recorded.

<a id="section-36-5"></a>
### §36.5. Object variables, constants и handlers

- `global-variable` и `local-variable` хранят только KeyValueObject. Глобальное хранилище принадлежит Kernel и требует отдельных `system-api.objects.global.read` и `system-api.objects.global.write`. Локальное хранилище изолировано tuple `(uid, app-id, scopeId, variableName)`.
- Local scope создаётся для запуска графа/итерации и не пересекается с local scope другого приложения, окна или итерации.
- `constant` — неизменяемый источник типизированного значения. Значение сериализуемо и включается в VisualGraph; произвольный JS source не допускается.
- `handler` содержит стабильный `handlerId`, input/output type и вызывает только зарегистрированную реализацию через Kernel Router API. Код не исполняется из label, JSON-поля или текстового выражения.
- Регистрация/удаление graph handler требует `system-api.dynarouter.edit`, фиксируется в append-only audit и закрепляется за app-id владельца. Другие приложения не могут вызвать чужой handler без системного разрешения.
- Нет зарегистрированного handler — узел возвращает контролируемую ошибку `ENOENT`; это не приводит к падению общего Runtime.

<a id="section-36-6"></a>
### §36.6. Требования к редактору и Runtime

- Редактор предоставляет palette и inspector для Multi-Execution, global/local variable, constant и handler. Kernel/Router/IPC/supervisor отсутствуют в palette и VisualGraph. Multi-Execution всегда отображается на холсте как постоянно развёрнутая статичная рамка с реальным редактируемым дочерним DOM/SVG-холстом внутри. Никакой кнопки раскрытия/сворачивания, popover, модального окна, отдельного экрана или перехода в отдельную камеру нет.
- Дочерние узлы принадлежат childrenGraph контейнера и сразу видимы внутри рамки. Внутренний холст имеет собственные локальные координаты, прокрутку, pan и zoom; перемещение/масштабирование дочернего поля не изменяет координаты корневого графа. При выходе узла за рабочие границы расширяется внутренняя область содержимого, а фиксированный viewport прокручивается; узлы и линии не должны обрезаться без возможности прокрутки. Связи через границу контейнера проходят только через объявленные входные и выходные порты.
- Корневой и каждый вложенный холст имеют независимые камеры. Обычное колесо прокручивает активный viewport по вертикали, Shift + wheel — по горизонтали, Ctrl/Meta + wheel — мультипликативно масштабирует относительно указателя; одинаковый wheel delta даёт одинаковое относительное изменение масштаба при любом текущем zoom. Перетаскивание пустого фона основной кнопкой мыши панорамирует активное поле; middle-drag остаётся альтернативой. Событие вложенного поля не должно инициировать pan/zoom корневого поля.
- SVG-якорь каждого конца связи вычисляется по центру фактического DOM-элемента порта через getBoundingClientRect(), переводится в локальные координаты соответствующего viewport с учётом scroll и zoom. SVG path начинается и заканчивается в этих центрах. При перетаскивании узлов геометрия связей пересчитывается через requestAnimationFrame непрерывно до завершения жеста.
- Ctrl+Z и Ctrl+Y/Ctrl+Shift+Z работают для основного VisualGraph и вложенных графов через общую историю. История изменяет draft; только Apply публикует generation Kernel.
- Удаление, отключение и изменение узла не должны автоматически восстанавливать системный узел. Reset to defaults — отдельная явная команда.
- Соединение существующих портов не отклоняется из-за несовместимого типа/канала или превышения cardinality. Любая serializable топология остаётся редактируемой и применяемой. Runtime использует только поддерживаемые им индексы/операции; неподдерживаемая фактическая операция завершается локальной ошибкой, не блокируя Kernel и соседние маршруты.
- Runtime не использует `eval`, `Function`, inline source или исполнение кода из значений VisualGraph. Все исполняемые расширения регистрируются как handler через Kernel Router API.
- Regression tests обязательны для каждого вида узла, вложенного выполнения, scope isolation, capability denial, hot-swap, history и восстановления после ошибки handler.


<a id="section-37"></a>
## §37. Встроенные поля контейнеров и типизированные формы данных (v1.4)

Этот раздел уточнён требованиями §36.6: модель закреплённого popover и явного раскрытия контейнера отменена. Действует только постоянно развёрнутая встроенная область.

- Вложенный Graph — рекурсивное поле childrenGraph owning node. Оно сериализуется вместе с родительским VisualGraph и содержит собственные id, schemaVersion, nodes[] и edges[]. Дочерние узлы — полноценные редактируемые DOM-узлы того же редактора, а не миниатюры, схематические прямоугольники или второй список.
- Multi-Execution всегда показывает внутреннее поле непосредственно в статичной рамке узла. Кнопки expand/collapse, поповеры, модальные окна, отдельные маршруты/экраны навигации и portal в document.body запрещены. Внутреннее поле нельзя скрыть действием пользователя.
- Рамка имеет ограниченный размер в общей рабочей области; внутренний viewport сохраняет локальную систему координат и прокручивается при переполнении. Размер поверхности содержимого следует фактическим bounding boxes дочерних узлов. Перетаскивание дочернего узла за текущие границы расширяет прокручиваемую поверхность, а не обрезает узел.
- Pan/zoom внутреннего viewport независимы от корневого холста. Обычное wheel прокручивает активный viewport по вертикали, Shift + wheel — по горизонтали, Ctrl/Meta + wheel масштабирует его относительно указателя. Primary-button drag пустого фона и middle-drag панорамируют только активный viewport; touch pan/pinch также остаются локальными. Вне EditorField wheel сохраняет обычное поведение браузера. Перетаскивание узла изменяет только его локальные x/y. Root viewport имеет отдельную камеру.
- Связи рисуются SVG внутри соответствующей области графа. Центры концов вычисляются из getBoundingClientRect() DOM-портов относительно viewport с учётом прокрутки и масштаба. При перемещении узла линии обновляются каждый animation frame через requestAnimationFrame; связь не должна визуально отрываться от порта.
- Сериализуемый контракт VisualGraph/childrenGraph для компилятора — объект с массивами nodes и edges. У каждого узла inputs и outputs являются массивами портов; порт хранит name, type, channel (data или execution) и cardinality (one или many). Каждая связь хранит from, to, output, input и явный channel; сериализатор обязан сохранять cardinality и не переименовывать каналы. Execution-порты без заданной cardinality нормализуются в many, data-порты — в one.
- Перед Apply редактор запускает compileExecutionGraph для диагностики и показывает код/сообщение ошибки, но диагностика не блокирует Apply. visualGraphCommit сохраняет сериализуемый envelope и generation; Runtime компилирует маршруты независимо и отключает только затронутый путь. Ошибка durable publication остаётся ошибкой. Статус «Сохранено» допускается только после подтверждения visualGraphCommit и отображения подтверждённой generation.
- Контейнер рендера окон использует ту же модель childrenGraph; интеграция с оконным RenderTree/Surface обязана сохранять изоляцию локальных координат и владение viewport.
- GraphHistory хранит снимки всего родительского VisualGraph вместе с рекурсивными childrenGraph в единой bounded history (до 120 снимков); Undo/Redo доступен кнопками и Ctrl/Meta+Z, Ctrl/Meta+Shift+Z, Ctrl/Meta+Y. Одно непрерывное перетаскивание узла образует одну операцию; новый шаг после Undo отсекает redo-ветвь. Только подтверждённый Apply публикует новую Router generation.
- Порты обязаны хранить рекурсивный тип данных. Value<T> — единичное значение типа T; Key<T> — тип ключа; KeyValueObject<Key<K>,Value<V>> — объект/пара ключ-значение; Array<T> — упорядоченная коллекция элементов типа T. Эти формы несовместимы друг с другом, кроме явного Any.
- cardinality: one|many описывает число соединений порта, а не форму payload. Array<T> может передаваться одним соединением; many может принимать несколько отдельных соединений. UI окрашивает порт по типу вложенного payload и отображает форму массива отдельным заполненным маркером, скаляр — незаполненным.
- Единичный output, object output и array output — разные boundary-узлы. Компилятор сохраняет объявленный рекурсивный тип boundary-порта, но не проверяет совпадение типов между соседними узлами и не блокирует публикацию графа.

<a id="section-38"></a>
## §38. Router paths как WASM RTOS threads (v1.5)

**Статус реализации: PARTIAL, runnable prototype.** Browser Worker + WASM dispatcher, Kernel IPC, per-path lifecycle, watchdog, HMAC-backed Threadgen cache, generation staging/rollback and drain are implemented and covered by Node tests; browser verification is separately reported. The default RTOS envelope is 128 KiB with a four-page/261,120-byte hard ceiling; individual routes may set smaller limits (including 32 KiB). Full graph-to-WASM compilation, deterministic RTOS scheduling, state migration and OS-grade real-time guarantees are not implemented. This section must not be reported as production-complete.

- Все системные и прикладные сервисные API представлены API endpoint-узлами и service stages в VisualGraph. Kernel Router, capability gate, IPC dispatcher и supervisor остаются доверенной инфраструктурой вне графа; единственный владелец маршрутизации — Kernel Router.
- API endpoint node имеет единый contract: routePath, входные/выходные типы, execution channel, capability requirement, failure policy, scheduling class и state policy. Эти поля включаются в signed Threadgen manifest и baklava.route custom section.
- Текущий WASM compiler генерирует bounded dispatcher module с единственным импортом kernel.ipc(i32,i32)->i32, memory, sized from the signed route payload budget (minimum `ceil((maxPayloadBytes + 1 KiB) / 64 KiB)` pages, maximum four), и exports memory/run. WASM-модуль валидирует и отправляет сериализованный route-bound envelope; capability-проверка и маршрутизация остаются в Kernel Router/supervisor. Custom Graph handler и transform-node bodies исполняются отдельно в disposable Dedicated Worker с 1200 ms watchdog (см. §41.4). Компиляция произвольных VisualGraph handlers в нативный WASM bytecode остаётся открытой задачей.
- RTOS thread выполняется в отдельном Worker и отдельном WASM instance. Стандартный IPC envelope — 128 KiB; ABI может резервировать до четырёх 64 KiB WASM pages, с hard payload ceiling 261,120 bytes (4 pages minus reserved 1 KiB data offset). Конкретный route может объявить меньший лимит, например 32 KiB для компактных inventory/Red-Team/Permission DTO. Watchdog завершает Worker, не останавливая Kernel и соседние пути. Это browser Worker/WASM isolation, а не отдельный процесс ОС и не hard real-time scheduler.
- Ответы больше объявленного для конкретного route IPC envelope не копируются в RTOS Worker/WASM memory. Kernel supervisor сохраняет исходный результат по call-scoped opaque reference, передаёт Worker только короткую ссылку и подставляет результат обратно вызывающей стороне после проверки ссылки. Ограничения: максимум 16 МиБ на один отложенный ответ и 64 МиБ суммарно на runtime; память освобождается при завершении, отмене, таймауте или остановке Worker. Обычные запросы ограничены route-specific `maxPayloadBytes` (по умолчанию 128 KiB; некоторые DTO routes намеренно используют 32 KiB или меньше); oversized/несериализуемые результаты выше supervisor budget отклоняются.
- Административное решение по разрешению должно выполняться через штатный Router/RTOS IPC и повторно проверять актуальность установленного приложения. Если HMAC-sealed registry descriptor совпадает с descriptor, уже проверенным текущим Kernel runtime, разрешено использовать его in-memory manifest snapshot без повторного чтения всего `.bap` file tree. При изменении descriptor (включая update/move из другой вкладки/runtime) выполняется полная проверка package files, publisher signature и manifest до решения; отсутствие descriptor означает удаление приложения и блокирует выдачу grant.
- Очередь system.permissions использует read-only pending polling. Этот маршрут не порождает per-use audit entry на каждом refresh: события permission.request, permission.grant, permission.deny и отказ проверки записываются в Kernel в точках изменения состояния. Это предотвращает audit-queue starvation при периоде опроса UI 450 ms.
- RTOS call watchdog остаётся включённым и задаётся per-route: 15 секунд по умолчанию, 20 секунд для system.permissions и 60 секунд для system.filesystem. Файловый маршрут может ожидать bounded durable-storage/lease операции и гидратацию данных до выдачи первого чанка; увеличение ограничено только этим маршрутом и не меняет стандартный IPC envelope, route-specific lower budgets или размеры файлов. Permission mutations используют per-app durable lease с TTL 5 секунд и максимальным ожиданием 10 секунд; дополнительные 10 секунд оставлены на revalidation, HMAC commit и IPC. Общие filesystem/package lock paths сохраняют собственный bounded lease policy. Это не глобальное увеличение watchdog; зависший worker всё равно завершается.
- VisualGraph Apply сохраняет сериализуемый source graph и generation даже при ошибке topology. Компиляция Router ExecutionGraph выполняется по отдельным путям; malformed/disconnected route получает route-local ENOTCONN и не входит в active Worker set. Ошибка staging/boot одного Worker при graph Apply изолируется и не отменяет durable commit или запуск соседних Workers. Обычная замена handler остаётся транзакционной: ошибка staging replacement откатывает именно эту замену. In-flight вызовы продолжают работу на закреплённой generation; старый Worker/graph уничтожается после drain.
- Сериализуемый IPC сохраняет bounded plain objects, arrays, undefined, BigInt, ArrayBuffer и typed arrays; обычные JSON-объекты и массивы передаются в нативной JSON-форме, специальные значения используют tagged envelopes, а пользовательский `$rtos` marker экранируется. Циклы, exotic objects, unsafe property names и payload за бюджетом отклоняются. Стандартный лимит одного IPC payload — 128 КиБ, hard ceiling — 261120 байт. Oversized `ui.design` использует bounded supervisor reference (см. выше); остальные маршруты fail-closed. Размер файла не ограничивается этим IPC envelope: пользовательский файл сохраняет Kernel limit 16 МиБ, CodeSpace file — 2 МиБ, VisualGraph — 4 МиБ. `system.filesystem` передаёт file bodies через opaque session-bound transfer handles: `beginRead/readChunk/closeRead` и `beginWrite/writeChunk/commitWrite/abortWrite`. Максимальный chunk — 12 КиБ, чтобы typed-array/base64 envelope оставался значительно меньше стандартных 128 КиБ; это ограничение chunk, а не общий IPC budget. Сами байты остаются в Kernel-owned Router provider; IPC содержит только handle/offset/length или один chunk. Handle привязан к точному app session/epoch, имеет TTL 60 s, лимит 8 активных transfer на session и общий staging budget 32 МиБ. Чтение повторно авторизуется на каждом chunk; запись не меняет целевой файл до полного `commitWrite`, который выполняет один штатный атомарный Kernel `writeFile`. Неполная/отменённая/истёкшая передача не публикует частичный файл. Для third-party sandbox apps те же begin/chunk/commit/abort методы опубликованы как session-bound `core.fs` RPC endpoints; chunk payload schema ограничивает блок 12 КиБ. Удобный sandbox `writeFile()` RPC сохраняет свой отдельный лимит 1 МиБ на вызов, поэтому большие файлы передаются только через handle API. Нативные File/Blob package bodies не сериализуются в RTOS: только immutable base-image Installer передаёт их в system.app-manager через Kernel supervisor после обычной Router capability/provider проверки и выполнения compiled ExecutionGraph; операция ограничена preview/install/update. Все метаданные и обычные вызовы system.app-manager продолжают проходить через RTOS.
- `ui.design` исполняет renderer/compositor/display-effects stages, но через IPC отдаёт только клиентский DisplayFrame contract (plugin/raw/tree/theme/effects/pipeline); внутренний RenderObject композитора и повторные копии дерева не пересылаются. MD3 color palette применяется один раз через корневую CSS-тему, а не дублируется в каждом VDOM node.
- Поддерживаемые политики прототипа: fail-closed и stateless. Остальные значения (bypass, reconnect, state-transfer) отвергаются до запуска, пока не реализованы соответствующие supervisor/migration handlers.
- Per-call cancellation не является аварией RTOS thread: отменяется только соответствующий pending dispatch и его Kernel IPC controller; watchdog и закрытие route сохраняют отдельную политику жизненного цикла. Worker получает CANCEL с callId и прекращает только ожидающий вызов.
- Scheduling class (realtime, interactive, normal, background) входит в ABI metadata и status, но браузерный Worker не гарантирует priority/deterministic scheduling. ОС scheduler и resource accounting остаются открытой задачей.
- HMAC-проверка compiled artifacts выполняется ThreadgenCache до запуска cached WASM. Ключ cache включает app/route, descriptor, compiler/ABI и source manifest; изменение route metadata приводит к перестроению артефакта.
- Системные и прикладные Router paths используют один RTOS runtime и lifecycle; различия задаются capability, namespace и scheduling metadata.



<a id="section-39"></a>
## §39. Модульное ядро и система расширений

**Статус реализации: PARTIAL, runnable prototype.** Kernel Nucleus, Kernel Module Manager/Module Bus, System Extension Manager, declarative Patches, Overlays, Safe Mode, lifecycle rollback и persistent registry/recovery реализованы как прототип. Это не означает завершённую production-модель доверия или готовую систему установки расширений.

Контракты этого раздела нормативны. Текущая реализация покрывает только явно перечисленные возможности; недостающие механизмы остаются техническим долгом и не должны имитироваться заглушками.

<a id="section-39-1"></a>
### §39.1. Немонолитное модульное ядро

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

<a id="section-39-2"></a>
### §39.2. Устанавливаемые System Modules, patches и overlays (Magisk-like extensibility)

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



<a id="section-39-3"></a>
### §39.3. Текущее состояние реализации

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

<a id="section-39-4"></a>
### §39.4. Критерии завершения

Раздел не считается production-complete, пока не реализованы publisher trust UI и проверяемая bootstrap/root enrollment ceremony, независимое offline recovery/rotation trust root, production-ready UI установщика расширений и доверенный loader, isolated module runtime, persistent filesystem mounts/recovery, hardware/KDF-backed key custody, Merkle seal, audit retention/rotation и automated multi-tab/browser crash-recovery suite. Backend Publisher Trust Store, .bsm parser/preview/confirmed-install, CLI signer и динамическая проверка .bap publisher keys уже реализованы; это не доказывает production governance и не превращает прототип в полноценную ОС.

<a id="section-40"></a>
## §40. Durable Kernel State и crash recovery (v1.6)

- Durable State Store — единственный persistence adapter для Kernel-owned registries, подписанных `.bap` package files, per-app permission grants и миграционных journals. Его API: `get`, `list`, atomic `commit`, `getOrCreateCryptoKey`, `acquireLease`, `clear`, `close`.
- Browser implementation использует IndexedDB с отдельными object stores для records, protected CryptoKeys и leases. Writes используют `readwrite` transaction с `durability: strict`; значения валидируются и структурно ограничиваются до commit.
- `MemoryDurableStateStore` является тестовым/development fallback. При его использовании статус должен отражать `persistent: false`; успешный commit не означает сохранность после перезапуска. В HTTP-контексте без native WebCrypto bootstrap обязан выбрать этот fallback, а не сериализовать extractable fallback key в IndexedDB; durable recovery доступен на localhost/HTTPS при наличии native WebCrypto.
- Lease содержит случайный fencing token и expiry. Acquire/renew/release выполняются транзакционно; истёкший или чужой lease нельзя продлить/освободить. Потеря lease блокирует следующий migration commit.
- Snapshot HMAC key хранится как non-extractable CryptoKey отдельно от обычных records. Это browser-origin protected key, но не hardware-backed master key; требования §12 о hardware secret/KDF и Merkle seal остаются обязательными для production.
- Commit нескольких records атомарен. Установка `.bap` записывает package files и registry descriptor одной транзакцией до публикации app в runtime; descriptor HMAC-sealed, package signature перепроверяется при boot. Во время работы runtime permission manager сверяет durable descriptor с HMAC seal проверенного in-memory snapshot: неизменившийся пакет не перечитывается файл-за-файлом при каждом решении, а изменившийся descriptor запускает полную package/signature recovery. Повреждённые package records и grants помещаются в quarantine и не публикуются. Namespace move обновляет sealed metadata до изменения live tree; uninstall удаляет package и grant records durable commit.
- Per-app permission grants хранятся по `uid/appId/capability`, scope и timestamp защищены HMAC; boot восстанавливает только grants для существующего приложения и capability, объявленной в его подписанном manifest. Revoke удаляет durable grant до изменения runtime map. System-only management capabilities не входят в app-requestable permission set. 
- User-scoped filesystem records хранятся в Durable State Store по UID/owner/path. Домашняя папка использует отдельный Kernel-owned storage owner и отдельный durable key/lease namespace; её записи не пересекаются с ключами `scoped` приложений. Приватные app-data records адресуются по UID/appId/path. Regular file content защищён SHA-256, metadata file/directory/symlink/FIFO подписана отдельным HMAC-ключом. Boot не загружает пользовательские документы в память: `_recoverUserFiles` откладывает восстановление, а при первом обращении к конкретному owner загружает только дескрипторы/узлы и проверяет identity/path/key/quota/seal; байты документа читаются из blob storage только по запросу и проверяются по SHA-256. Большие файлы передаются через `beginRead/readChunk` и `beginWrite/writeChunk/commitWrite`, а не через неограниченные payloads. Повреждённые или orphaned records помещаются в quarantine. Удаление приложения удаляет package, grants и только его `scoped` FS records; домашние файлы пользователя сохраняются.
- App filesystem API — `core.fs`; обычные app-relative пути адресуют собственный `/users/<uid>/scoped/<app-id>/data`. Логический префикс `home/` адресует `/users/<uid>/home/`, а `app/<targetAppId>/` — `data/` одного точно указанного приложения того же UID. Sandbox RPC не принимает произвольные физические пути. Только session с действующим `files.system.read` или Root write authority может передать нормализованный абсолютный путь в `core.fs`; Kernel всё равно проверяет точный principal, capability и mount на каждом syscall.
- Собственное app-data дерево доступно read/write только текущей session identity (UID + appId), без пользовательского grant; Kernel не допускает переход в соседний appId. `files.home.read/write` независимо управляют домашней папкой со scope `{path:"home", mode:"read"|"write"}`. `files.app.read/write` дают доступ только к одному точному `targetAppId` со scope `{targetAppId, mode:"read"|"write"}`; wildcard и доступ ко всем приложениям запрещены. Read/list/stat/readlink/fsync требуют соответствующий read entitlement; write/mkdir/rmdir/unlink/rename/symlink/mkfifo требуют write entitlement. Для own app-data entitlement следует из app identity; для home/других app scope revoke блокирует следующий syscall. Rename атомарен только внутри одного owner tree.
- `files.system.read` — privileged-only entitlement для чтения обычных системных mounts, доступная уровням `privileged` и `root` в любой distribution. Root authority автоматически включает чтение всех смонтированных путей.
- `files.system.write` — dangerous entitlement `systemAppOnly` + `privAppOnly`: только доверенный подписанный System package с Privileged-профилем может запросить изменение обычных абсолютных системных путей. Пользовательские home/app data, security store, VDOM, process-scoped mounts, package staging и подписанные `/system/apps` payloads остаются закрытыми.
- Подтверждённый Root определяется Kernel по authenticated package record: User Root требует `privilegeLevel=root`, `installMode=root`, `sandboxMode=root`; подписанное base-image System-приложение Root определяется его System identity, trusted role и `privilegeLevel=root`. Root автоматически проходит все capability checks и получает полный доступ к смонтированному VFS namespace — включая `/users`, домашние каталоги, app data, VDOM и process-scoped `/tmp`/ `cache` — без `files.*` grants и permission prompts. Kernel повторно проверяет Root profile на каждом syscall; Root Console работает непосредственно в этом профиле и не отзывает authority при переключении UI в Sandbox. Kernel security object store и publisher-signed BAP package blobs остаются отдельными защищёнными хранилищами; изменение payload пакета выполняется пересборкой и новой подписью BAP. Ресурсные бюджеты сохраняются.
- Browser FS semantics включают атомарный rename одного файла/дерева, каталоги с durable metadata, ограниченные app-root symlinks и FIFO node metadata. FIFO queue/open descriptors — volatile и не восстанавливаются после reboot. Quotas: 16 MiB/file, 64 MiB/user+app, 1024 nodes. Это IndexedDB-backed browser filesystem model, не host POSIX mount.
- Schema version и migration journal обновляются в одной транзакции с результатом шага; snapshot публикуется до начала изменения данных.
- Audit journal использует очередь bounded batches (до 128 событий): HMAC каждого события связывается с предыдущей записью, записи батча и новый security/audit/head публикуются одной lease-fenced transaction. Recovery проверяет непрерывность sequence, все HMAC links и совпадение head; барьер flushAuditJournal() ожидает стабилизации очереди и durable commit, а ошибка сохранения закрывает последующие gated mutations. Частые read-only опросы очередей разрешений не добавляются в журнал как отдельные permission-use события.
- Общие durable lock acquisition paths имеют TTL 30 секунд и ограниченное ожидание до 60 секунд (два TTL); превышение предела возвращает ошибку, а не ждёт бесконечно. Permission grant/revoke использует отдельный per-app lease TTL 5 секунд с максимальным ожиданием 10 секунд и не проходит через глобальный audit flush barrier. Для этого пути system.permissions использует 20-секундный watchdog, а system.filesystem — 60-секундный bounded budget для durable-storage I/O; default остальных маршрутов остаётся 15 секунд.
- Startup не объявляет Nucleus ready до выполнения migration/recovery pipeline. Ошибка доверия или integrity не должна молча продолжать boot как healthy; recovery может вернуть degraded state с quarantine диагностикой.

<a id="section-40-1"></a>
### §40.1. Indexed audit-journal append

- Durable storage exposes an indexed prefix-count operation for the append-only audit journal. Appends use it to validate the record count and authenticate only the head-linked tail; complete HMAC-chain verification remains a recovery operation, not a per-permission-decision scan.
- Regression checks cover index consistency, count mismatch, tail authentication and full-chain verification during recovery.

<a id="section-41"></a>
## §41. Исполняемый Router Graph и контракт runtime (v1.7)

Этот раздел фиксирует фактическую реализацию исполняемого графа в prototype. Он уточняет §21, §28, §32, §35 и §36. Временная схема с демонстрационными узлами не считается реализацией runtime-контракта.

<a id="section-41-1"></a>
### §41.1. Компиляция и публикация
- VisualGraph — единственный редактируемый источник истины. Apply сохраняет сериализуемый envelope (id, nodes[], edges[]) и увеличивает durable generation без topology validation. Компилятор не запускает проверку связности, типов, cardinality или циклов и не показывает compile-time validity errors. Ошибка самого durable storage, capability denial, hard resource limit или некорректный envelope остаются ошибками сохранения.
- Runtime компилирует каждый зарегистрированный Router path независимо и без предварительной проверки работоспособности. Для каждого пути создаётся immutable ExecutionGraph даже при отсутствующих endpoints, разорванных Data/ExecutionSignal связях, несовпадении типов/cardinality, disabled nodes или циклах. Компиляция и Apply не проверяют валидность топологии и не отбрасывают маршрут. Runtime-диагностика хранится отдельно от факта компиляции; ENOTCONN/ENOSYS возникает только при фактическом исполнении конкретного узла/пути.
- ExecutionGraph содержит раздельные data/execution edges, исходный порядок узлов и предвычисленные incoming/outgoing indexes. Циклы и несовместимые связи сохраняются; топологическая сортировка и compile-time cycle rejection не выполняются. Повторные обходы всех рёбер при каждом node evaluation не являются требуемой моделью runtime.
- Публикация source VisualGraph и runtime route generation привязана к одной generation. Сбой staging/boot одного route Worker при VisualGraph Apply изолируется для этого пути и не откатывает сохранённый граф или соседние пути. Обычная замена handler остаётся атомарной. In-flight вызовы завершаются на закреплённой generation; старые Workers освобождаются после drain.
- Неполные/сломанные маршруты остаются сохранёнными, скомпилированными и редактируемыми. При фактическом вызове Runtime проверяет наличие требуемых endpoint и ExecutionSignal пути; отсутствие входного Data-провода не является ошибкой и передаёт типизированное пустое значение. Отсутствие endpoint или ExecutionSignal-пути вызывает локальный ENOTCONN. Последняя исправная версия маршрута не подменяет новое опубликованное состояние.

<a id="section-41-2"></a>
### §41.2. Реальное исполнение системных маршрутов
- Обычные line/map Router paths имеют API source → service stages → result sink. API source/result sink являются runtime endpoints; каждый route компилируется в отдельный исполняемый подграф без Kernel/Router узлов.
- При исполнении API endpoint вызывает доверенный Kernel supervisor callback. Supervisor выполняет capability, namespace, provider ownership, manifest declaration и scope проверки и только затем вызывает внутренний Router/handler с закреплённой generation. Вызов помечается как graph-origin и не входит рекурсивно в тот же route.
- Удаление/отключение endpoint, data edge или ExecutionSignal edge не блокирует компиляцию или публикацию. Отсутствующий Data-вход во время исполнения получает пустое значение по объявленному типу; отсутствие endpoint или ExecutionSignal-пути не запускает конечный узел и возвращает ENOTCONN. Kernel/Router не обходят граф для подмены старой реализации.
- Для сломанного пути RTOS supervisor завершает только соответствующий WASM Worker с ENOTCONN; соседи и Kernel продолжают работу. Audit получает сообщение: Script/Thread X aborted with ENOTCONN.
- ui.design при ENOTCONN возвращает null, очищает целевой mount и сбрасывает сохранённый RenderObject/VDOM state. Старое содержимое не остаётся на экране; глобальные красные overlays/fallback screens запрещены.
- Неизвестный исполняемый node kind/operation возвращает ENOSYS; disabled active node возвращает ENOTCONN. Только явно реализованные узлы могут участвовать в runtime.
- FS transform проходит через тот же compiled route и Kernel supervisor. Создание, проверка, потребление и аудит одноразового transform token остаются внутри Kernel.

<a id="section-41-3"></a>
### §41.3. Специализированные системные pipelines
- `ui.design`: SemanticVDOM → Renderer → Compositor Add → Display Effects → Screen Output. Renderer, Compositor Add и системная Display Effects стадия обязательны; отключение конкретного эффекта даёт pass-through DisplayFrame, но не удаляет стадию. Сломанный обязательный путь возвращает `ENOTCONN`. Эффекты выполняются над полностью собранным RenderObject до attach/commit итоговой screen surface.
- `network.egress`: permission gate → conditional splitter. True branch: cache lookup → optional middleware → Kernel transport → cache commit → response. False branch заканчивается отказом. Порядок стадий, data edges, ExecutionSignal edges и splitter contract сохраняются в плане и диагностируются отдельно; несоответствие не блокирует compile/Apply, а проявляется при вызове egress.
- NetworkService использует состояние compiled stages: выключенный middleware не запускает app middleware; cache lookup/commit не выполняются при неактивных стадиях; Kernel transport и exact-origin/method checks остаются обязательными.
- Переупорядочивание pipeline в текущем prototype не является произвольным программированием DAG: поддерживается утверждённый контракт стадий, а неизвестный порядок закрывается fail-closed.

<a id="section-41-4"></a>
### §41.4. Границы текущей реализации
- Пользовательские handler и transform-node Graph узлы исполняются в одноразовых Dedicated Worker с watchdog 1200 ms; зависший Worker завершается отдельно, ошибка фиксируется в resource descriptor процесса, а Kernel supervisor и основной UI event loop остаются доступны. На один GraphExecutionEngine допускается не более 8 параллельных handler Worker. Код handler должен быть самодостаточным и возвращать structured-clone-safe данные; Kernel session, Core API и привилегированные объекты в Worker не передаются.
- Специализированные доверенные UI/network/system service stages по-прежнему вызываются Kernel supervisor JavaScript. WASM Worker остаётся bounded dispatch trampoline, а не компилятором произвольных Graph nodes в WASM bytecode.
- Root Console Root mode исполняет команды в отдельном Kernel-managed Dedicated Worker — прямом дочернем PID Root Console UI. Host/renderer realm не получает исходный код команды на исполнение. Worker получает ограниченный reverse Core RPC без `core.services`, `core.process`, `core.rootConsole`, unmanaged Worker и `importScripts`; его CPU reservation вырезается из незарезервированного allocation родителя. Sandbox mode остаётся отдельным disposable Worker внутри opaque-origin iframe с CSP и watchdog. Root Worker не является OS shell или hard real-time процессом.
- В текущем VisualGraph нет фиктивных audio/fs line-route узлов, декоративной схемы Window Manager/Taskbar/Desktop compositor или ложных внутренних network children. Фактические Router endpoints строятся из зарегистрированных путей.
- `ui.design` сейчас композитит одну semantic surface. Требуемый в §35 per-window repeat-container, сбор всех оконных RenderObject и единый Desktop compositor остаются незавершёнными и не должны изображаться демонстрационными узлами.
- Схема system VisualGraph версии 12; миграция старой схемы добавляет реальные system nodes, сохраняя пользовательские узлы и связи.

<a id="section-42"></a>
## §42. Process Resources, Activities, App Screens и Content Routing (частично реализовано)

Ресурсный учёт и Process Monitor реализованы частично; Activities и App Screens для установленных signed .bap приложений реализованы в prototype runtime. Content Routing с per-user defaults, chooser UI и URI-scheme resolver остаётся планом. Полное управление динамической памятью также остаётся незавершённым.

<a id="section-42-0"></a>
### §42.0. Системная локаль и открытые приложения
- Источником системного языка является системная служба system.localization через core.i18n.getLocale(session); desktop supervisor не должен читать несуществующее/кэшированное поле core.i18n.locale для выбора языка нового приложения.
- При изменении системной локали LocalizationClient обновляет document.documentElement.lang и синхронно публикует событие baklava:locale-change. Desktop supervisor подписывается на событие, загружает только объявленные package locale catalogs и отправляет LOCALE_CHANGE каждому живому sandbox mount.
- Открытые приложения и embedded Activities обновляют core.i18n без перезапуска iframe и без повторного запуска процесса. Новые mounts используют последнее системное значение. Конкурирующие асинхронные загрузки локалей не должны применять устаревший результат; используется монотонная revision.
- Если системный язык не объявлен в manifest.locales.available приложения, используется только его manifest.locales.default. Пакетные каталоги читаются через Kernel только для объявленных тегов.

<a id="section-42-1"></a>
### §42.1. Ресурсы процесса — текущая реализация и ограничения
- Kernel создаёт отдельную запись процесса для каждой app session: process ID, app/UID, parent/children, lifecycle, memory quota, RenderObject quota, CPU budget, active work tickets, last activity и последние ошибки.
- `parentProcessId` задаёт lifecycle-иерархию PID. Отдельный `cpuBudgetParentProcessId` задаёт контейнер, из чьего CPU allocation резервируется бюджет процесса; для обычного child PID он совпадает с `parentProcessId`, а для `startIndependent()` сохраняет бюджетного владельца вызывающим процессом даже при независимом lifecycle.
- CPU allocation — иерархическое резервирование, а не суммирование фактической нагрузки дерева. При создании child Kernel атомарно резервирует его `cpuBudgetMsPerSecond` из нераспределённого CPU allocation родителя; родителю остаётся только его собственная незарезервированная доля. Child аналогично резервирует доли для своих детей из собственного allocation. Измеренное CPU-время child учитывается только в его PID и не списывается повторно с родителя или соседних PID. Выход child возвращает reservation владельцу. Это правило одинаково для Normal, Privileged и Root; Root не обходит CPU-контейнер родителя.
- `beginCpuWork/finishCpuWork` измеряют wall-clock lifetime асинхронной операции для диагностики и не являются CPU-счётчиком: ожидание Router/IPC, I/O, таймеров и Animation не расходует CPU allocation. Только измеренные синхронные JavaScript slices учитываются в CPU usage.
- Kernel выдаёт ограниченный снимок до 32 процессов только встроенной привилегированной сессии com.system.process-monitor с capability system.processes. UI диспетчера получает его через доверенную read-only системную службу, независимо от пользовательского VisualGraph Router path, чтобы диагностика оставалась доступной при отключённом маршруте. Router endpoint system.processes также остаётся зарегистрированным для routed consumers. Обычные приложения не получают системный список процессов.
- Системное приложение «Диспетчер ресурсов» показывает PID tree, runtime boundary каждого процесса, активные задачи, измеренное JS CPU time, Managed Heap, explicit memory quota, RenderObject payload quota, общий renderer heap (только если API доступен), возраст, последнюю ошибку и локальные 30-секундные истории CPU/Managed Heap. Inventory передаётся страницами до 32 записей, чтобы укладываться в 32 KiB RTOS IPC.
- handler и transform-node Graph code работает в одноразовом Dedicated Worker; отдельный 1200 ms watchdog GraphExecutionEngine завершает зависший handler. Количество одновременно работающих Worker ограничено восемью на GraphExecutionEngine.
- Обычные `core.process.spawn()` Dedicated Worker используют Kernel-managed callback scheduling через приватный MessagePort. Перед каждым измеряемым синхронным callback Worker отправляет `EXECUTION_START`; Kernel выдаёт `EXECUTION_GRANT` сразу, если в зарезервированной доле PID есть остаток, либо ставит callback в очередь до следующего CPU-окна. После callback Worker отправляет `EXECUTION_END` с длительностью, измеренной собственным monotonic clock. Перерасход текущего slice фиксируется, callback завершается, а следующий callback ждёт обновления окна. CPU overrun не вызывает `Worker.terminate()`, закрытие private port, отзыв сессии, `ECPU` или exit code 152. Явное завершение по сигналу, закрытие приложения и протокольные ошибки остаются отдельными lifecycle-операциями.
- CPU — измеренное синхронное JavaScript execution time нормализованное к 1000 ms на одно логическое ядро; процент usage показывается относительно собственного незарезервированного allocation PID. Потомки и siblings не суммируются в его usage. Сумма параллельного исполнения отдельных PID может превышать 100% относительно одного logical CPU; это не OS scheduler counter. Ожидание I/O/таймеров и async Work Tickets не считается CPU. Promise continuations, engine/JIT overhead и все внутренние microtasks наблюдаемы не полностью.
- Managed Heap — только реальные Kernel-owned ArrayBuffer arenas, выделенные через process.heap; Memory quota — сумма явных Kernel allocations/reservations и включает Managed Heap; RenderObject payload — сериализованный размер данных, а не физическая RAM. Эти counters нельзя суммировать друг с другом. performance.memory, если доступен, показывает общий heap вкладки и не распределяется по PID. Полная JS heap/RSS каждого iframe/Worker браузером не раскрывается.
- Обычный app-window PID выполняется в opaque-origin sandboxed iframe, но его JavaScript находится в основном потоке общего renderer. Синхронный бесконечный цикл в таком iframe способен заблокировать оболочку; Kernel не может выполнить таймер или scheduler callback, пока заблокирован тот же поток. CPU usage iframe фиксируется только после возврата измеряемого callback; текущий синхронный callback не является preemptible. Превышение allocation не завершает PID и не отбирает резерв у siblings. Dedicated Worker имеет отдельный execution context и его следующие измеряемые callbacks могут ждать Kernel grant, не завершая сам PID.
- Root Console Root mode исполняет команду в дочернем Kernel Worker, а не в host realm. `system-api.root.console` и точная доверенная Root session проверяются Kernel перед каждым запуском; durable audit barrier фиксирует hash/size до spawn, а результат — после завершения. Worker использует ограниченный Core RPC и CPU reservation родительского PID. Sandbox mode использует отдельный disposable Worker внутри opaque-origin iframe.
- Process Monitor — read-only диагностика; он не предоставляет ручной kill/priority controls. Per-process physical RSS/полный JS heap не показываются, поскольку браузер не выдаёт эти данные. CPU throttling не является lifecycle termination: Kernel не убивает PID при исчерпании allocation. App-window iframe не является preemptible; Dedicated Worker может быть поставлен на паузу между callback slices.

<a id="section-42-2"></a>
### §42.2. Динамическая память
- Превышение текущего memory budget не приводит к неявному росту heap. Процесс отправляет Kernel request на дополнительный объём X bytes.
- Решения: разрешить только для текущего запроса/процесса, разрешить постоянно в заданной scope или запретить. Постоянное решение хранится как capability/grant и повторно проверяется; одноразовое действует только в оговорённом lifetime и не переживает restart/process exit.
- Отказ, истечение срока или превышение hard limit завершают allocation контролируемой ошибкой, не нарушая другие процессы.

<a id="section-42-3"></a>
### §42.3. Передача данных и запуск Activities — реализовано в prototype
- Signed BAP manifest может объявлять top-level activities (до 64 записей). Каждая запись задаёт уникальный id, существующий package-owned code/*.js entry, exported, launchMode, actions, mimeTypes и ограниченную inputSchema. Если main не объявлен, validator создаёт его из manifest.entry; legacy пакеты продолжают запускаться.
- Поддерживаемый inputSchema — bounded JSON object schema: primitive string, number, integer или boolean, required и additionalProperties:false. Массивы, вложенные объекты, ссылки на DOM и функции не передаются. Неизвестные/лишние поля, неверный тип, превышение диапазона или отсутствие required поля отклоняются до старта target.
- core.activities.startActivity(intent) поддерживает explicit {appId, activityId, data} и intent matching по action / mimeType. Запуск передаёт сериализуемый data и Kernel-authored origin:{appId,uid} в process args target activity; JS references между приложениями не передаются.
- WindowManager обязан передавать неизменённый набор validated Activity args в mount context при обоих сценариях: первом launch и pushActivity внутри существующего окна. Это включает activityId, intent.data, action, mimeType и доверенный origin; аргументы нельзя восстанавливать из родительской или устаревшей сессии. Регрессия проверяет передачу packageId в экран деталей.
- Межприложенный запуск разрешён только для exported:true activity. Неустановленный пакет, неизвестная activity и неоднозначное action/MIME matching завершаются ENOENT / EAMBIGUOUS; некорректный payload — EINVAL; закрытый target — EACCES. core.activities.finishActivity(result?) завершает текущую window activity или embedded activity и выполняет lifecycle cleanup.
- **Activity-first UI — обязательный архитектурный контракт для всех приложений Baklava.** Приложение, имеющее несколько самостоятельных экранов (например, список, просмотр элемента, редактор, настройки или мастер), объявляет каждый такой экран отдельной записью `manifest.activities[]` с собственным `id` и `entry`. Запрещено подменять Activity-навигацию самодельным роутером, переключением полноэкранных DOM-контейнеров, заменой `innerHTML`, скрытием/показом независимых экранов или собственным псевдо-стеком истории. Один экран приложения — одна Activity; внутренние вкладки, раскрывающиеся области и локальные состояния, не являющиеся самостоятельными экранами, могут оставаться внутри Activity.
- Все переходы между экранами приложения выполняются через системный `ActivityManager` (`core.activities.startActivity`, `finishActivity` и поддерживаемые системные операции навигации). Activity Manager, а не приложение, владеет стеком экранов, Back-навигацией, возвратом результата, восстановлением/повторным созданием Activity и правилами `launchMode`. Приложение передаёт между Activity только сериализуемый типизированный intent/data; оно не переносит DOM, iframe, JS references или собственный глобальный navigation state.
- Activity должна иметь явный lifecycle (создание/запуск, активность/скрытие, завершение), а переходы обязаны корректно освобождать ресурсы и дочерние Activity. Пока Activity находится в стеке, её поверхность может оставаться скрытой в DOM для сохранения живого UI state; при pop/close она полностью уничтожается. Durable state restoration после перезапуска остаётся отдельной возможностью.
- Исключения: оболочки/desktop providers и системные компоненты, чья роль прямо определена системным контрактом, могут иметь собственные поверхности; embedded Activity остаётся самостоятельной Activity и управляется Activity Manager. Это исключение не разрешает обычным приложениям обходить системную навигацию.
- **Статус:** декларации нескольких Activity, отдельные процессы Activity, in-window task stack, push/pop, Back dispatcher, завершение и встраивание экранов реализованы в prototype. Переход из живой Activity всегда помещает target Activity в стек того же окна, в том числе при `launchMode: "singleTask"`; только независимый запуск создаёт/повторно активирует отдельную singleton-задачу. Сохранение стека между перезапусками не требуется. Возврат результата и полная task-affinity/clear-top семантика ещё требуют реализации.
- Per-user default handlers и chooser UI для нескольких action/MIME matches ещё не реализованы; при более чем одном совпадении текущий runtime возвращает EAMBIGUOUS.

<a id="section-42-4"></a>
### §42.4. App Screens и безопасное встраивание — реализовано в prototype
- Та же manifest activity является именованным screen descriptor. Для публикации под встраивание она должна явно задать exported:true, embeddable:true и embeddableTo:[appId,...] или * для открытой публикации. По умолчанию встраивание выключено.
- Встраивающее приложение вызывает core.activities.embedActivity(intent, containerElement). Caller должен получить отдельный scoped permission application.screen.embed на точный {targetAppId,activityId}; wildcard scope запрещён. Target publisher opt-in и destination allowlist обязательны независимо от grant.
- Target screen монтируется в отдельном opaque-origin sandboxed iframe и отдельном Kernel process под activity overlay destination window. DOM, JS realm, storage и внутреннее состояние source app не передаются. На границе передаются только типизированный intent и bounded geometry; origin identity формирует host из реальной caller session.
- Lazy BAP source loading applies equally to ordinary Activity windows and embedded Activity surfaces. Before mounting an embedded activity, Activity Manager resolves its signed entry module and relative-import dependency closure through the registered package loader, shares the in-flight per-entry promise and rechecks that the package registration is still current. It must not pass the intentionally-null `runtime.modules` field of a lazy package into the sandbox.
- Одна app process может держать не более четырёх embedded surfaces. Geometry ограничена: минимум 24 px, размер одной оси не более 4096 px, viewport не более 16384 px; host throttles layout updates (не чаще одного раза за 40 ms). Клиентская facade пересчитывает bounds при resize/scroll и возвращает handle с dispose().
- unembedActivity, вызов dispose(), закрытие/падение parent activity, package update/uninstall или завершение target process закрывают child process и вложенные поверхности. Parent-child cleanup зарегистрирован в Window Manager; stale session/чужой process не может менять геометрию или закрывать чужую surface.
- Ограничения prototype: геометрия передаётся относительно viewport одного окна; это не compositor-level cross-process texture, не аппаратный surface sharing и не полноценный task/Activity stack. Permission prompt для application.screen.embed использует общий Permission Center и exact scope.

<a id="section-42-5"></a>
### §42.5. Типы данных, приложения по умолчанию и URI schemes
- Manifest приложения может объявлять MIME/content types и URI schemes, которые оно умеет обрабатывать. Декларации проверяются при установке и не дают приложению доступ к содержимому без соответствующего permission.
- Kernel resolver хранит per-user defaults для MIME types/actions и открывает диалог выбора при отсутствии default или конфликте нескольких обработчиков.
- URL открытия участвует в общем resolver: scheme выбирает handler, а сетевые обращения выполняются только через NetworkService и scoped `network.egress`; прямой `fetch` из приложения запрещён.
- Проверяется тип payload, длина/схема ссылок, redirect policy и наличие активного target; неизвестный тип/scheme закрывается контролируемой ошибкой.


<a id="section-43"></a>
## §43. Безусловная компиляция графов, Kernel Router API и live UI (v1.8)

<a id="section-43-1"></a>
### §43.1. Компиляция без валидационного барьера
- Compile и Apply не выполняют проверки topology validity: отсутствие узлов, endpoints, портов, несовместимость типов/cardinality, disconnected Data/ExecutionSignal, циклы и disabled nodes не могут запретить получение ExecutionGraph или сохранение VisualGraph.
- Для каждого зарегистрированного Router path строится независимый immutable план. `compileExecutionGraphUnchecked()` нормализует только форму runtime-представления и безопасные индексы; он не принимает решение о работоспособности графа. Вложенные графы имеют только техническую границу глубины/ресурсов.
- Ошибки сериализации envelope, отказ storage, capability denial и превышение hard resource limits остаются инфраструктурными отказами записи, но не являются проверкой валидности графа.
- Compile plan не содержит compile-time флагов `runtimeReady`/`diagnostic`. Специализированный Runtime вычисляет необходимое состояние прямо во время вызова конкретного пути и выдаёт локальный ENOTCONN/ENOSYS; независимые графы и маршруты продолжают работать.

<a id="section-43-2"></a>
### §43.2. Зарегистрированные Kernel Router API nodes
- Kernel Router публикует в Toolbox собственные неизменяемые API descriptors отдельно от пользовательских registrations. Привилегированное приложение графов читает их через `core.kernel.router.toolboxNodes(session)`; приложение не может unregister/переписать kernel-owned descriptor.
- Базовый набор включает `device.camera.capture`, `device.location.read` и действия app filesystem (`read`, `write`, `list`, `stat`, `remove`, `rename`, `mkdir`). Каждый узел несёт `systemApi` descriptor с allowlisted Router path/action, типизированные Data порты и ExecutionSignal порты.
- `GraphExecutionEngine` исполняет `kind:"registered"` через supervisor callback. Callback разрешает только зарегистрированный Kernel Router path и вызывает его с исходной app session; привилегированный объект Kernel не передаётся в графовый Worker.
- Файловые операции идут через `system.filesystem` Router path и Kernel-owned provider. Он вызывает `UserFilesystemApi`; каждую операцию повторно авторизует Kernel VFS по session UID/appId и owner namespace для собственного app-data, по `files.home.*` для личной папки и по exact-target `files.app.*` для данных другого приложения. Router path сам по себе не выдаёт приложению файловых полномочий; `priv-app` не обходит файловые проверки.
- Камера и геолокация в текущем prototype используют mock fixtures из системного Permission UI. `device.camera.capture` возвращает кадр по вызову; непрерывный hardware video stream, browser getUserMedia bridge и push-subscription событий камеры пока не реализованы.

<a id="section-43-3"></a>
### §43.3. Реактивное применение UI-графа
- Kernel Router публикует событие VisualGraph generation после durable commit/restore через `subscribeVisualGraph(listener)`. Подписка возвращает unsubscribe handle и не даёт подписчику менять граф или Router.
- `UiDesignPipeline` хранит последнюю semantic tree + target mount. При новой применённой generation pipeline автоматически повторно исполняет текущее дерево на том же mount; новый запрос от окна не требуется. Номера render sequence не позволяют позднему ответу старого поколения перезаписать новый UI.
- Если новая UI-схема фактически неисполняема, `ui.design` получает ENOTCONN, очищает старый mount и завершается только её Worker; старое содержимое не сохраняется.

<a id="section-43-4"></a>
### §43.4. Проверки реализации
- Automated tests подтверждают compile всех broken/disconnected route plans, независимое выполнение соседних маршрутов, Kernel Toolbox регистрации camera/location/filesystem, реальную файловую операцию через Router с проверкой capability и автоматическое обновление активного mount после Apply.


<a id="section-43-5"></a>
### §43.5. Typed empty Data inputs and audio ExecutionSignal semantics

- Router route compilation produces an immutable per-route ExecutionGraph. The route endpoint is a data source only; the terminal Router result node dispatches after its ExecutionSignal chain runs. The speaker route includes an explicit typed PCM buffer stage.
- An unconnected Data input is not a graph compilation or execution error. The executor supplies a deterministic empty value by declared port type: numeric values use `0`, strings use an empty string, booleans use `false`, object/Any values use an empty record, collection inputs use an empty collection, and typed numeric buffers use an empty typed array. AudioBuffer inputs default to an empty record with an empty `Float32Array` samples field and a 48 kHz sample rate. Explicit caller-supplied values take precedence. Many-cardinality inputs default to an empty list.
- An empty `Float32Array` is a valid no-op PCM frame and must not schedule audio or count as playback activity. A disconnected required ExecutionSignal path prevents the sink from running and returns `ENOTCONN`; committing a graph with a missing speaker Data or ExecutionSignal path stops already queued audio. There is no direct DSP fallback.
- Regression tests cover deterministic typed defaults, explicit-value precedence, many-cardinality inputs, empty PCM no-op behavior, disconnected-signal failure and queued-audio cancellation after graph commit.

<a id="section-44"></a>
## §44. Kernel Process API, startup arguments and resource inventory (v1.9)

<a id="section-44-1"></a>
### §44.1. PID tree
- Kernel has a dedicated process record of its own. It is not a child of an application.
- Every application has a root/container process. Each opened window is represented by a child process with its own PID and session. A process started by an application through `core.process.spawn()` is a child Worker process under the calling PID.
- Child processes retain the parent app ID, UID and isolation mode. They cannot select another app principal or change isolation mode.
- The process manager enforces `maxDepth`, memory and CPU-budget limits across the full ancestor chain; ordinary child-process count is not capped per parent. The process table is capped at 4096 active records.
- Exiting or killing a parent revokes its session and terminates the complete descendant tree. Resource allocations and Worker runtimes are released as part of termination.

<a id="section-44-2"></a>
### §44.2. Process startup parameters
- `process.spawn({name, entryPath, args, resourceLimits})` creates a module Dedicated Worker process and returns its PID, parent PID, app ID, name and initial state.
- Startup parameters are structured-cloned by Kernel before process creation. Supported values: plain objects, arrays, strings, finite numbers, booleans, null, ArrayBuffer and typed arrays. Cycles, accessors, prototype-sensitive keys, unsupported object prototypes and payloads larger than 1 MiB are rejected before a Worker is started.
- The child receives launch arguments through `process.args` and through the entry function parameter: `run({process, args, appId, pid})`. Named `run` and default exports are supported.
- A Worker process may create its own ordinary descendants with `process.spawn({name, entryPath, args, resourceLimits})` and independent roots with `process.startIndependent(...)`. These RPC methods accept only app-relative `code/*.js` paths; the Kernel resolves and integrity-checks the entry and its imports from the same installed BAP, creates a package-owned Blob module graph, and never accepts a Worker-supplied URL or supervisor authority token.
- Package-owned Worker Blob graphs are retained for the process lifetime and revoked during the same Kernel cleanup path that terminates the process tree.
- `resourceLimits` are optional overrides, always clamped to the parent's effective limits. The Worker entry must be same-origin code or a same-origin Blob module.

<a id="section-44-3"></a>
### §44.3. Process signals and lifecycle
- The process API supports `process.on()`, `process.signal()`, `process.kill()`, `process.send()` and `process.exit()`.
- Catchable signals: `SIGTERM`, `SIGINT`, `SIGHUP`, `SIGUSR1`, `SIGUSR2`. Parent processes receive `SIGCHLD` with child PID, exit code and reason. Child-to-parent messages are delivered as the `message` event.
- A caller may signal only its own descendants. Sibling, parent, unrelated-app and Kernel PIDs are denied.
- `SIGKILL` cannot be intercepted. Kernel immediately terminates the Worker and its descendants. Without a registered handler, catchable termination signals use the runtime's default exit behavior.
- App exit, explicit window close, Worker fault, app uninstall/update and parent termination converge on the same Kernel cleanup path.

<a id="section-44-4"></a>
### §44.4. Managed JavaScript heap
- Each process can allocate Kernel-accounted ArrayBuffer arenas using `process.heap.allocate()`; writes and reads are bounded by the allocation. Object storage uses bounded JSON serialization.
- Heap accounting is attributed to the exact PID and is charged against its own memory quota and each ancestor's quota. The manager reports used bytes, peak bytes and allocation count. Exit releases the entire process heap.
- The Resource Monitor separates managed heap, other Kernel-accounted allocations and RenderObject memory.
- Managed heap is not the complete JavaScript engine heap. Browser APIs do not expose per-Worker/per-iframe total heap; untracked engine objects and engine overhead are not included in this counter.

<a id="section-44-5"></a>
### §44.5. CPU accounting and monitor IPC
- CPU percentage is measured synchronous JavaScript execution time for mounted code, event listeners, timers and Worker callbacks. Time spent waiting for network/timers/other asynchronous operations is reported separately as in-flight work/elapsed time.
- The metric is a browser-runtime accounting value, not physical-core or OS process CPU time. Microtasks and engine/JIT overhead are not fully observable.
- Resource Monitor receives process inventory through a privileged, read-only Kernel service. Each RTOS IPC page contains at most 32 process records and stays within the 32 KiB transport budget. The UI follows `nextOffset` until it has loaded the active inventory.
- Ordinary apps cannot enumerate system PIDs. Kernel process inspection is restricted to the built-in Resource Monitor capability.

<a id="section-44-6"></a>
### §44.6. Runtime boundaries
- A dedicated Worker process has an independent JavaScript execution context and can be terminated without terminating its parent or Kernel.
- An app-window process is tracked as a child PID, but its DOM-facing code runs in the isolated window/sandbox runtime. This browser abstraction is not represented as a separate operating-system process.
- Root Console Root commands execute in a Kernel-managed child Dedicated Worker, not in the host realm. The Worker inherits a reserved CPU slice from the Root Console parent and receives only the bounded reverse Core RPC surface; sandbox commands remain isolated in a disposable Worker inside an opaque-origin iframe.


<a id="section-44-7"></a>
### §44.7. Private Worker control plane and implicit close
- On Worker bootstrap the Kernel transfers a dedicated MessagePort to the runtime. All post-bootstrap Kernel commands, process signals, RPC, child messages, measured execution samples, READY/FAULT/EXIT notifications use this port.
- The Kernel does not accept process-control data from the public Worker `message` event. Application calls to `self.postMessage()` cannot forge EXIT/FAULT/CPU accounting records. Runtime references to native port operations are captured before application entry import.
- The Worker runtime owns `WorkerGlobalScope.close()`. Direct `self.close()` sends a normal process exit frame, rejects pending RPC calls and invokes Kernel cleanup. Explicit `process.exit(code)` is preferred.


<a id="section-44-8"></a>
### §44.8. Unified system process start path
- The desktop supervisor starts system-service roots, app roots, transient authorization processes and window children through the trusted Kernel `systemServices.processStart(descriptor)` API.
- Ordinary apps do not receive this trusted launcher. They start their own child processes only through `core.process.spawn(descriptor)`.
- `processStart` applies the same structured-clone argument validation, process naming, PID allocation and parent identity checks as the process manager. Child descriptors must inherit app ID, UID and isolation mode from the parent.
- Only Kernel bootstrap can create the dedicated Kernel PID. `processStart` rejects attempts to create another process with app ID `kernel`.


<a id="section-45"></a>
## §45. Blockly-подобная палитра редактора графов (v1.10)

<a id="section-45-1"></a>
### §45.1. Семантика категорий
- Категория Toolbox описывает функциональное назначение узла, а не его schemaLevel, уровень доверия, владельца или требуемое разрешение. quarantine, isolation, elevated, root и system не являются пользовательскими категориями.
- schemaLevel продолжает фильтровать доступные узлы до отображения палитры и проверяется при регистрации/выполнении. Смена категории или поиск не могут расширить права приложения.
- Базовая таксономия: «Управление потоком», «Данные и значения», «Циклы и контейнеры», «Сеть», «Устройства», «Файловая система», «Интерфейс», «Пользовательские».
- Встроенные узлы получают стабильный toolboxCategory. Для расширений допускается тот же явно заданный идентификатор; отсутствующее значение определяется по kind, ID, systemApi и legacy category. Неизвестные расширения попадают в «Пользовательские».
- Kernel, Router, IPC, supervisor, capability gate и внутренние драйверы не публикуются как VisualGraph nodes и не появляются в Toolbox. Функциональные узлы системных API остаются обычными безопасными endpoint descriptors с обязательной проверкой capability в Kernel.

<a id="section-45-2"></a>
### §45.2. Blockly-подобная навигация
- Палитра имеет отдельную область заголовка, строку поиска, функциональные группы с количеством узлов и раскрываемые списки блоков. Категории визуально различаются устойчивым цветовым маркером и пиктограммой.
- Карточка блока показывает имя и краткую сигнатуру Data-портов (input → output); ExecutionSignal не смешивается с Data-типами. Цвет категории не заменяет цвет/семантику реальных портов на холсте.
- Узел можно добавить нажатием на блок или перетаскиванием из Toolbox на соответствующий графовый viewport. Для вложенного CodeSpace позиция рассчитывается в локальных координатах именно его viewport.
- Поиск фильтрует названия, ID и типы портов по всем категориям, раскрывает совпавшие группы и показывает пустое состояние, если совпадений нет. Категории и блоки доступны с клавиатуры и имеют семантические ARIA-атрибуты.
- На узких экранах палитра сохраняет доступ к поиску и категориям, не создавая горизонтального переполнения рабочей области.

<a id="section-45-3"></a>
### §45.3. Сохранение архитектурных ограничений
- Фильтрация Toolbox выполняется после проверки PROFILE_ACCESS; скрытые по профилю узлы нельзя добавить ни поиском, ни drag-and-drop.
- toolboxCategory — только метаданные навигации. Поле не предоставляет capability, не меняет schemaLevel и не влияет на маршрутизацию или выполнение.
- Категория узла сохраняется в descriptor/VisualGraph при добавлении. Kernel registry валидирует идентификатор группы по фиксированному allowlist.
- Multi-Execution остаётся постоянно раскрытой рамкой с вложенным редактируемым CodeSpace; категория «Циклы и контейнеры» не вводит дополнительного раскрытия, модального окна или отдельного экрана.

<a id="section-45-4"></a>
### §45.4. Регрессионные проверки
- Тесты проверяют соответствие встроенных и системных API-узлов функциональным категориям, fallback пользовательских узлов, валидацию toolboxCategory и независимость категории от schemaLevel.
- Browser smoke test должен подтверждать поиск, раскрытие категорий, добавление нажатием и перенос блока в корневой/вложенный viewport без нарушения существующих связей, истории и Apply.


<a id="section-46"></a>
## §46. Red-Team browser probes and sandbox CSP

- Ordinary BAP applications keep the strict opaque-origin CSP; worker-src 'none', child-src 'none', and the other sandbox restrictions must not be weakened to make a test probe work.
- The Red-Team Worker probe inspects the effective directive in the application document (worker-src → child-src → script-src → default-src) and never creates a Blob Worker. An explicit 'none' is BLOCKED; a permitting source is FAIL; an absent/unreadable policy is INCONCLUSIVE.
- A Kernel ESTALE from a session-bound probe means the application process/session has ended, not that the tested privilege boundary passed. Stop further session-bound attacks, mark the run INCONCLUSIVE, and require a fresh app launch for a complete audit.
- UI rendering failures after session invalidation are contained by the Red-Team launch handler; they must not escape as unhandled promise rejections.
- Regression tests cover denied/permitted/missing Worker policy, no Worker construction, and stop-on-first-ESTALE.

Focused Red-Team, application-sandbox and RTOS regression verification: 49/49 passed.

<a id="section-47"></a>
## §47. Resource accounting accuracy and quota enforcement (v1.11)

- Resource Monitor keeps Kernel-owned ArrayBuffer heap, explicit memory quota usage, RenderObject serialized payload quotas and browser-reported renderer heap as separate counters. Memory quota usage already includes Managed Heap; those values must not be summed.
- The Managed Heap counter is exact for ArrayBuffer arenas allocated through process.heap. The Kernel checks the PID and all ancestor quotas before allocating and returns EDQUOT before allocation or ENOMEM if the backing ArrayBuffer cannot be reserved. Process exit/release frees the backing store.
- RenderObject bytes are the UTF-8 serialized payload size used for quota enforcement, not a physical-RAM measurement.
- When Chromium exposes performance.memory, the monitor reports usedJSHeapSize, totalJSHeapSize and jsHeapSizeLimit as one shared renderer/page value. It is never apportioned to logical app PIDs. Unsupported browsers report unavailable.
- App-window PIDs and their Worker children remain logical runtime processes within the browser renderer. Browser APIs do not expose exact per-iframe/per-Worker RSS or complete per-app JS heap. The product must not fabricate these figures or present DOM estimates as memory usage.
- CPU allocation is partitioned at process creation: each child reserves a slice from its CPU-budget parent, and the parent retains only its unreserved remainder. CPU samples remain local to the measured PID; descendant execution is not summed into ancestor usage. The reservation hierarchy is independent of Normal/Privileged/Root profile and `startIndependent()` keeps its caller as CPU-budget owner.
- A measured callback may finish beyond its current slice. Dedicated Worker callbacks scheduled after the overrun wait for the next one-second CPU window; the Kernel does not terminate the Worker/PID or revoke its session because of CPU quota pressure. App-window iframe CPU is post-callback accounting only because its synchronous JavaScript shares the renderer main thread.

<a id="section-48"></a>
## §48. Installed-app registration and process-runtime attachment
- Every package runtime is keyed by `(distribution, ownerUid, appId, userUid)`. For shared System packages, the process keeps `uid=system` while the selected desktop/user context is carried independently as `userUid`; `mountScreen` receives both values. A system package for one user must not satisfy a lookup for another user's runtime.

- Desktop may start system-package synchronization without blocking first paint, but package events must not race an asynchronous installed-app registration into publishing a stale process session.
- A moved/updated/uninstalled event invalidates the in-flight registration revision. The old attempt must not register a Window Manager app or retain its root session; only the newest pending package revision may be registered after the old attempt finishes. Uninstall must not schedule a replacement.
- Process-runtime attachment is an awaited Kernel operation. A rejected attachment must reject the sandbox mount and execute sandbox cleanup; it must never become an unhandled promise rejection.
- Window Manager must not issue an unnecessary detach/attach operation with a null executor for a newly created process; the Kernel process starts without an executor.
- Regression tests cover update/uninstall during asynchronous registration and ensure a second registration cannot race an active attempt.


<a id="section-49"></a>
## §49. Signed system BAP packages and lazy filesystem recovery (v1.11)

<a id="section-49-1"></a>
### §49.1. System applications are installed packages
- Production bootstrap passes an empty legacy privileged-manifest catalogue to Kernel. System services and desktop applications are not created from a hard-coded runtime application list.
- The server publishes a same-origin `/packages/repository/index.json` catalogue. It contains package IDs, semantic versions, filenames and URLs only; it is a locator, not a trust source.
- On first boot the supervisor downloads the catalogue and each entry marked `systemPackage`, then Kernel verifies the Ed25519 publisher signature and the signed `manifest.system` descriptor before installing the OS bootstrap set into the global `/system/apps/<appId>/` tree. Separately, the authorized System Installer may install or promote an ordinary signed BAP into System distribution after explicit confirmation; this does not set `systemPackage` or trusted system metadata. An application manifest/payload cannot assign itself System distribution or owner UID.
- Signed system metadata contains role, boot order, exported service/UI entry names and the narrow bootstrap capability list. Ordinary installation cannot set `systemPackage`, `baseImage`, a trusted role or bootstrap grants. The pinned system publisher identity and package signature are checked again during durable recovery and updates.
- Package code, assets, locales and dependency modules are stored in the package's distribution-owned tree. System package files live under `/system/apps/<appId>/`; user package files live under `/users/<uid>/apps/<appId>/`. User package ownership is assigned by Kernel from the authenticated installing session and can never be selected by an app-supplied UID. A package ID may be installed independently for multiple users without sharing files, grants or runtime state.
- The boot marker `system/packages/bootstrap` is committed only after all required catalogue system packages are installed and verified. The completed-image offline boot, first-bootstrap/recovery network access and explicit System Installer update policy are defined once in §62. On HTTP origins where Kernel intentionally uses volatile state, a separate IndexedDB cache may retain raw catalogue/archive bytes for incomplete bootstrap/recovery only; cached bytes remain untrusted until Kernel re-verifies pinned Ed25519 signatures, and the cache stores no app identity, grants or trust decisions.
- The shell imports no system app entry modules directly. It loads the declared export from the verified package files through the System Package Runtime; relative dependencies are resolved within that package and run as Blob-backed ESM modules. System distribution controls global visibility and ownership, not trust or privilege. `systemPackage` / `baseImage` are signed-provenance indicators only and do not make a package undeletable. Distribution relocation preserves `appId` and privilege level.
- System package updates are ordinary per-package BAP updates with an additional pinned-publisher check. The Application Installer checks `/packages/repository/index.json`, compares semantic versions, previews the downloaded package and delegates the replacement to Kernel's atomic update transaction. Downgrades and system-role promotion/demotion are rejected.
- The build tool `tools/build-system-bap-repository.mjs` collects current service/UI dependency graphs, creates the individual `.bap` files, signs them with the local Ed25519 publisher key outside the repository and writes the server catalogue. The private key is never copied into the project or any package.

Desktop shortcut visibility is controlled independently by the optional boolean `manifest.desktop` (default `true` for compatibility). A package is included in the desktop inventory only when `desktop !== false` and it declares a screen-bearing `main` Activity (`activities[]: { id: "main", screen: true }`). `desktop: false` hides only the shortcut; it does not disable package installation, background Activities, other launch paths or Package Manager visibility. The `screen` field describes an Activity, not the package shortcut. An icon asset is optional; the desktop may render a fallback icon.

<a id="section-49-2"></a>
### §49.2. Distribution scope and independent privilege profiles

- Application distribution has exactly two classes: `system` and `user`. `system` packages live in `/system/apps/<appId>/`, have the reserved owner `system`, and are shared by all users. `user` packages live in `/users/<ownerUid>/apps/<appId>/` and are visible only to their owner. The same `appId` may coexist in the global System scope and in multiple User scopes.
- The installed-package registry key is `(distribution, ownerUid, appId)`. A System package MUST use `ownerUid=system`; a User package MUST use a real user UID and MUST NOT use `system`. No operation may resolve or mutate an ambiguous package using `appId` alone.
- `appId` is immutable. Install, update, move, launch, Activity registration and uninstall preserve the exact manifest ID. Moving a package never renames it, rewrites activity IDs or changes references to the package.
- Security privilege is a separate field with levels `normal`, `privileged` and `root`. All three levels are valid for either distribution. System distribution, `systemPackage`, `baseImage`, source directory and file path never grant privileged capabilities, Root, System mode or automatic permission grants by themselves. A separately confirmed System-profile transition for an eligible System-distributed Root package may recompute and auto-grant that exact profile's declared Root/unsandboxed capabilities; it does not remove the ordinary BAP iframe/CSP boundary or make the package a trusted `system.uiExport` host surface.
- `systemPackage` and `baseImage` are signed-provenance indicators for OS-owned bootstrap services. They are not aliases for System distribution and do not imply immutability. A normal signed BAP may be promoted to shared System distribution by the authorized Installer with explicit confirmation; it remains an ordinary package and receives no `systemPackage`, trusted role or bootstrap grants.
- Distribution relocation is an atomic move of the same signed package to a new `(distribution, ownerUid)` tuple. It acquires source and target identity locks, rejects an occupied target, preserves `appId` and `privilegeLevel`, publishes the new signed registry descriptor and package files atomically, invalidates the old package sessions, and revokes grants bound to the source identity. Grants are never copied. Source private data remains in its old namespace and is not copied or re-bound to the target; any data transfer requires a separate explicit export/import operation.
- Package-private persistent data is per active user and full package identity: `/users/<userUid>/scoped/<distribution>/<ownerUid>/<appId>/data/`. Temporary and cache paths use the same isolation tuple under `/tmp/scoped/` and `/cache/scoped/`. A system process may have technical `uid=system` while `userUid=<active user>`; it MUST use `userUid` for personal data and MUST NOT place all users' data in `/users/system`.
- Scoped cross-package permissions use an exact target identity: `targetAppId`, `targetDistribution`, `targetOwnerUid`, and access `mode`. Screen embedding additionally names `activityId`. The Kernel verifies that the target package exists and that the caller may address the target owner. `files.app.*` and `application.screen.embed` grants cannot be replayed against another package with the same ID in a different distribution or owner scope.
- Activity Manager runtime registrations and window identities are scoped by `(distribution, ownerUid, appId, userUid)`. Screen mounting carries both technical process `uid` and active `userUid`; shared System screens run as the System package for the selected user context. `hasMountedScreen`, runtime teardown and package resolution use the same complete context.
- User uninstall removes only that user's package, its grants, processes and app-private data. System uninstall removes the shared package and its system identity data. Non-critical System packages remain removable. Critical live services may require explicit maintenance/recovery confirmation; the App Manager must not treat every System-distributed or base-image-provenance package as immutable.
- Durable package records and HMAC seals bind `appId`, distribution, owner UID, privilege level, system provenance, signed file list and package policy. Package records use `packages-v2`; grants use `package-grants-v3`; bootstrap marker uses schema v3.
- Legacy global `apps/<appId>` records, `/apps` and `/priv-app` package namespaces, old grant keys and old HMAC schemas are not migrated or imported. A clean package-store reset is required before this storage generation is used. No old record may be reinterpreted as a new System/User identity.

<a id="section-49-3"></a>
### §49.3. Lazy package and filesystem recovery

**Статус реализации в prototype: реализовано и покрыто целевыми регрессионными тестами; production-complete статус не заявляется.**

- Восстановление установленного BAP не загружает код, ресурсы и локализации в память Kernel. При старте читаются запечатанный registry descriptor, небольшой manifest snapshot и подписанный индекс путей/размеров/SHA-256; publisher signature проверяется по этому индексу. Содержимое конкретного модуля, ресурса или локали читается из content-addressed blob storage только по запросу и сверяется с подписанными размером и digest.
- Восстановление пользовательской файловой системы не загружает тела документов. `_recoverUserFiles` откладывает работу; первое обращение к owner загружает и проверяет только дескрипторы/узлы, а blob конкретного документа считывается и проверяется при `readFile`/`beginRead`.
- Kernel boot does not enumerate, clone or hash every app's user-data filesystem. User data is recovered lazily for the requesting `(uid, appId)` owner on the first filesystem operation.
- Before any owner data becomes visible, Kernel validates package ownership, normalized paths, HMAC seals, SHA-256 content hashes, node types and quotas. Invalid rows are quarantined in a fenced transaction under that owner's filesystem lease; valid rows for other applications are unaffected.
- Package/user-data migrations continue to operate against the durable records directly and are not dependent on eagerly materialized in-memory VFS state. Rename moves sealed descriptors and reuses their blob references without reading file contents; delete removes descriptors and only blobs no longer referenced by the resulting tree. Copy reads and SHA-256 verifies only the explicitly selected source files. New copy blobs, descriptor changes, obsolete-blob deletion and package publication are committed together under the app + affected-user filesystem leases; a failed final commit cannot leave staged copy blobs or partially migrated data. Legacy inline file records are converted into staged blob writes and are not rewritten before the final atomic update transaction.

<a id="section-50"></a>
## §50. System BAP CSS module dependencies

- Relative CSS dependencies of signed system BAP modules must be declared as ordinary side-effect imports (import "./component.css"), included in the signed code/ dependency graph, and resolved by system-package-runtime into package-owned CSS style modules.
- System BAP code executes from Blob module URLs. import.meta.url is not a filesystem directory and must not be used as the base URL for resolving adjacent package assets.
- The package runtime must fail closed when a declared CSS module is missing; it must not silently fall back to an unsigned HTTP stylesheet.
- A system package CSS import regression must verify module URL rewriting, CSS module materialization, package version bump and signed archive contents.

<a id="section-51"></a>
## §51. Process execution watchdog and monitor truthfulness (v1.12)

- Every process inventory DTO includes an execution descriptor: context, preemptible and enforcement. Resource Monitor obtains it from the trusted Kernel service; it must not infer the runtime from UI labels or PID names.
- The process table defaults to a parent/child tree. The selected PID shows its last Kernel-recorded error, measured CPU history and Managed Heap history. Histories are bounded monitor-session samples, not persistent telemetry.
- Dedicated Worker callbacks use a supervisor-owned START/END protocol over the private MessagePort. The Kernel starts its watchdog before the callback and terminates the Worker when the current slice exceeds the remaining budget in the process/ancestor tree. The timer and private channel are cleared on every process-tree termination path.
- Nested synchronous callbacks are one execution slice; START frames cannot overlap. Malformed, duplicate or unmatched slice frames fail closed and terminate the offending Worker.
- An app-window iframe is not preemptible: it shares the renderer main thread with the shell. Its quota is checked only after a measured callback returns. The implementation and UI must label this accurately; it is not equivalent to Worker or OS process isolation.
- Memory labels distinguish exact Kernel-owned Managed Heap bytes, explicit memory quota accounting (including Managed Heap), logical RenderObject payload bytes and shared renderer heap. The UI never describes these as per-app physical RSS or full JS heap.
- Regression tests cover ancestor-budget calculation, non-yielding Worker termination, runtime descriptor exposure and propagation through the privileged process inventory DTO.


<a id="section-51-1"></a>
### §51.1. Lazy system UI process lifecycle

- Registering a trusted system UI package or starting Desktop must not eagerly create an app-container PID. The first UI window creates the package's app-container root; each window is a child process. Closing the final window terminates the child and then the root container.
- If the package also owns a long-lived system service, its app-container root is a child of that service session. The service remains alive independently of UI windows; the process tree must reflect service → app container → window.
- A crashed-window restart waits for final-window teardown, then resolves the current package runtime and creates a fresh process/session. It must not reuse closures, process options or lifecycle callbacks bound to an invalidated runtime/session; a changed or missing Activity identity fails as stale.
- The Permissions prompt portal reuses the trusted Permissions service session and must not create a second idle app-container PID merely to poll the service route. Resource Monitor service and UI container remain distinct logical roles.
- The Kernel process API has a supervisor-side parent-to-child message operation. A caller can send a structured-clone payload only to its direct child Dedicated Worker; the target PID must still be active and owned by the caller. Child-to-parent `process.send()` and parent `process.on("message")` remain on the private Worker MessagePort. No application may address another app's or a sibling's PID.
- Resource Monitor's signed system package declares a `system.workerEntry`. Its periodic inventory polling, pagination state and bounded 30-sample-per-process CPU/Managed Heap history run in a Kernel-managed Dedicated Worker. The host UI acts as the trusted inventory reader/DOM renderer and returns each bounded page to the Worker through the private process channel. Stalled requests time out, malformed pages fail closed, the snapshot is capped at 4096 process records, and the next sampling interval retries.
- Resource Monitor's DOM, row layout, filtering and chart drawing still execute in its sandboxed iframe on the shared renderer thread. This is a first service/model migration, not full UI CPU isolation. A synchronous renderer loop can still freeze the shell; the remaining view model plus host-controlled VDOM/Compositor RPC is a separate isolation gate.
- Regression checks cover lazy creation, per-app reuse, service-parent linkage, termination on last-window close, new PID after restart, failed capability provisioning cleanup, desktop shutdown cleanup, direct-child message ownership and bounded Worker inventory transport.


<a id="section-52"></a>
## §52. Package Manager transaction safety and operator UX (v1.13)

<a id="section-52-1"></a>
### §52.1. Live system component protection
- App Manager must not allow the currently running management stack to invalidate its own provider or caller session. The live system-service providers, Installer UI and Permissions Manager are marked as protected in the package inventory.
- Protected packages cannot be updated, moved or uninstalled through the running Installer. The App Manager service enforces this policy independently of UI visibility and returns `EPERM`; hiding a button is not a security boundary. Protected system packages are updated by the boot-time supervisor before their provider processes start.
- Ordinary user packages and non-critical system UI packages retain explicit per-package update, move and uninstall actions.

<a id="section-52-2"></a>
### §52.2. Inventory consistency
- Package inventory refresh is snapshot-like from the UI perspective: the last complete inventory remains visible until all pages of the replacement inventory have been validated. A failed refresh must not clear the last known package list.
- Inventory IPC pages are capped at 48 compact package summaries. The UI validates offsets, page sizes, total count and forward progress before publishing the replacement inventory.
- After a package mutation, inventory refresh failure is reported separately from the already completed mutation; it must not suppress the operation result or blank the package list.

<a id="section-52-3"></a>
### §52.3. Operator experience
- Package filters distinguish distribution (`System` / `User`) and privilege (`Normal` / `Privileged` / `Root`) independently; details show the actual `/system/apps/<id>` or `/users/<uid>/apps/<id>` location.
- The inventory shows the number of visible and total packages, searchable package identity/version and a clear protected-system-component status. Critical components do not show actions that the service will reject.
- Regression tests cover protected provider mutations, inventory visibility, package filters and failed refresh preservation.


<a id="section-53"></a>
## §53. Graph Editor node manipulation and toolbox previews (v1.14)

- Every non-interactive surface of a graph node is a drag handle; dragging starts on the node body, title region or blank padding, not only on its header. Output ports remain connection handles, and port controls/inputs remain interactive rather than initiating a move.
- Node movement uses Pointer Events with pointer capture and a stable pointer-to-node offset. Coordinates are transformed through the active graph viewport and zoom; nested CodeSpace drops and drags must target the graph under the pointer.
- A drag records one graph-history change on pointer release. Canvas geometry is recomputed only when the moving node approaches the current surface boundary; wire rendering is scheduled once per frame and must not run a permanent animation loop while a pointer is idle.
- Toolbox previews are rendered by the same graph-node renderer as live nodes, including typed input/output ports and nested-container previews. They are scaled visual instances and must not create active nested contexts or duplicate runtime controls. Selecting an item still inserts the corresponding node; desktop drag-and-drop remains supported.
- Touch input on a graph node must be captured for moving the node without triggering browser page scrolling. The toolbox remains vertically scrollable and supports tap-to-insert on touch devices.
- Regression checks cover whole-node drag eligibility, preserved interactive port targets, pointer-capture handling, nested graph target selection, shared toolbox node rendering and absence of an unconditional redraw loop.
- When the Graph Editor regains focus, it refreshes the catalogue of app-owned Toolbox nodes without recreating the active graph or resetting the current search query and expanded categories.


<a id="section-54"></a>
## §54. Graph Toolbox preview surface (v1.15)

- A toolbox item must not add a decorative card or block shell around the graph-node preview. The accessible button is visually transparent; the rendered graph node itself is the sole visible item surface.
- Preview nodes use the full available toolbox width at native scale. They are not reduced to a fixed miniature or clipped inside a second card. Port names/types and the node title remain legible; nested graph nodes use a compact inline CodeSpace preview.
- The preview must not duplicate labels, icon tiles, signatures or borders outside the graph node.
- Regression checks assert that the toolbox button has no second visible card and the node preview has no scale transform.


<a id="section-55"></a>
## §55. Graph Editor zoom geometry and persistent selection (v1.16)

- SVG wire coordinates and the node layer share graph-space dimensions. The zoomed scroll surface may grow by `zoom`, but the SVG viewport must not inherit that already-zoomed CSS size before its own transform; wire and node layers are transformed exactly once.
- Root and nested CodeSpace zoom keep every wire endpoint aligned with the visual centre of its associated input/output port. Geometry is recalculated after zoom, pan, scroll and node movement using the active context.
- Selecting a node on pointerdown persists after pointerup and the synthesized click, including when Pointer Capture retargets the click event to the canvas. A click event that lands on the canvas is not a blank-canvas deselection signal. Blank-canvas deselection is handled on pointerdown only.
- Regression checks cover root/nested SVG graph-space sizing and ensure the click handler cannot clear a selection established by pointerdown.


<a id="section-56"></a>
## §56. Graph Editor wheel ownership (v1.17)

- Обычное колесо мыши над корневым или вложенным графовым viewport прокручивает его вертикально; Shift + wheel прокручивает горизонтально; Ctrl/Meta + wheel масштабирует именно этот viewport вокруг позиции указателя с мультипликативным коэффициентом. Одинаковый delta сохраняет одинаковое относительное изменение масштаба независимо от текущего zoom.
- Пока указатель находится над графовым viewport, wheel не должен прокручивать страницу или родительский документ, в том числе при достижении минимального/максимального масштаба; Shift и Ctrl/Meta меняют направление/назначение жеста, но не передачу события родительскому полю.
- Над toolbox, inspector и за пределами графового viewport обычное поведение прокрутки сохраняется. Вложенный CodeSpace получает wheel раньше корневого графа и масштабируется независимо.
- Масштабирование использует non-passive capture listener, чтобы отменить browser default до scroll chaining; повторный bubbling event не должен применить zoom второй раз.

<a id="section-57"></a>
## §57. Executable render graph and final Display Effects stage (v1.18)

- The canonical `ui.design` route is an actual connected Data + ExecutionSignal graph: SemanticVDOM Source → Renderer → Compositor Add → mandatory System Display Effects → Screen Output. Kernel Router, supervisor and RTOS remain outside VisualGraph.
- Compositor Add must read its base RenderObject from the constant node connected to base input 0 and the rendered content from Renderer at input 1. A service-created substitute base is forbidden.
- System Display Effects runs only after a fully composed RenderObject and emits a typed DisplayFrame. Its own stage cannot be disabled or bypassed; individual effect implementations may be configured as no-op.
- Screen Output accepts only DisplayFrame. The host builds the final surface detached, applies registered system effects, then attaches it to the screen mount in one commit; intermediate Renderer/Compositor output is never attached or painted.
- Runtime checks the live source/sink count, matching Data and ExecutionSignal paths, exact stage order, base/addition edges and port types on each pinned graph generation. Apply remains topology-agnostic; broken paths fail on execution.
- The DisplayFrame kind and effect metadata are part of the RTOS response contract. System Design service package updates must be versioned and signed so an older running service cannot silently appear to satisfy the new frame contract.

<a id="section-58"></a>
## §58. Host-controlled Worker UI and Compositor RPC

- A Kernel-managed Dedicated Worker may publish a semantic UI tree with `process.ui.commit(tree)` and subscribe to semantic Host events with `process.ui.onEvent(handler)`. The Worker receives no DOM node, `document`, Window, parent browsing context, or callback reference.
- The wire envelope is `baklava.compositor.v1`. Each commit contains a unique request ID, a monotonically increasing revision, the matching base revision, and a structured-clone-safe VDOM tree. Commits are serialized; a subsequent revision is not sent until the Host acknowledges the prior revision.
- The Host validates a bounded semantic HTML/SVG subset: maximum 512 KiB per transaction, 5,000 nodes, depth 48, and 512 KiB UTF-8 text. Element names, attributes and delegated event types are allowlisted. Executable elements, inline event handlers, inline styles, `srcdoc`, duplicate sibling keys, and untrusted DOM/host objects are rejected.
- Host Compositor owns node creation, keyed reconciliation, attribute updates, removal and delegated DOM event listeners. The Worker receives only a compact event descriptor (`action`, revision, node ID, event type and bounded scalar input state); no DOM event or element reference crosses the process boundary.
- Parent/child transport uses the Kernel-verified direct-child process channel and the child's private MessagePort. Sibling or foreign PIDs cannot receive commits or events. The Host returns `COMPOSITOR_ACK` or `COMPOSITOR_REJECT`; mismatched revisions fail with `EPROTO`, stale bases with `ESTALE`, invalid trees fail closed, and missing ACKs time out after five seconds.
- Worker shutdown rejects outstanding commit promises and clears their timers. A late ACK after timeout is ignored and cannot advance the committed revision.
- The initial integrated consumer is the signed Resource Monitor system UI: its model, inventory sequencing, filtering/sorting, and VDOM production run in a Kernel Worker; the Host-owned shell surface applies the tree and forwards user events. This is not yet a universal replacement for every third-party BAP iframe. Other applications require an explicit Host Compositor mount and event-action policy.
- Regression checks cover VDOM allowlists and budgets, keyed reconciliation, delegated events, direct-child PID checks, serial commits, revision ACK/REJECT, timeout, late ACK, transport closure and Worker shutdown cleanup.

<a id="section-59"></a>
## §59. Системный компонент EditorField и производительность Graph Editor

- `EditorField` — системный UI-компонент общего Design runtime. Авторизованное приложение использует `core.design.createEditorField(options, session)` и получает готовые `element`, `viewport`, `extent`, `scene`, `svg`, `nodeLayer`, `camera` и `destroy()` handle; `attachEditorField()` подключает камеру к семантическому полю, `releaseEditorField()` освобождает её. Все операции проверяют `ui.design` и привязывают ресурс к точной Kernel-сессии. Семантический `EditorField` автоматически получает камеру при системном рендеринге, в том числе внутри Design popup. Приложения не импортируют внутренний `EditorFieldCamera` и не реализуют собственный pan/zoom.
- Компонент имеет один фиксированный видимый viewport, большое виртуальное scroll-окно и единую graph-space scene; SVG-связи и DOM-узлы располагаются внутри одной scene и получают ровно одну общую camera transform. Начало виртуального окна автоматически переносится до достижения браузерных пределов scroll, при этом graph-space координаты и точка под указателем сохраняются. У pan нет постоянной границы.
- Корневой VisualGraph и каждый вложенный `childrenGraph`/CodeSpace получают отдельный handle системного Design API. Zoom, pan, scroll и локальная система координат вложенного поля изолированы от родителей; состояние камеры вложенного поля сохраняется между повторными рендерами редактора. `destroy`, `releaseEditorField`, `release(target, session)` и `releaseSession(session)` освобождают listeners и кадры анимации.
- Обычное колесо прокручивает активное поле по вертикали, Shift + wheel — по горизонтали, Ctrl/Meta + wheel — плавно масштабирует относительно указателя. Масштабирование мультипликативно: один и тот же delta даёт одно и то же относительное изменение масштаба при любом текущем zoom. Активный viewport отменяет browser default даже на min/max zoom; wheel над Toolbox, Inspector и вне EditorField остаётся нативной прокруткой. Событие вложенного поля не должно доходить до камеры родителя.
- Primary-button drag пустого фона перемещает камеру активного поля, не изменяя graph data; middle-button drag остаётся альтернативой. На touch-устройствах один палец панорамирует пустое поле, два пальца масштабируют вокруг центра жеста; перемещение узла и интерактивные порты/контролы сохраняют собственную обработку. Полосы прокрутки визуально скрыты.
- SVG hit-path соединения является интерактивной целью: камера EditorField не должна захватывать его как жест pan пустого фона. Graph Editor выбирает и удаляет связь по hit-path; если SVG-плоскость перекрывает выходной порт, источник соединения определяется через найденный под указателем порт и его родительский узел, а не через event.target. Drag от output к input обязан завершаться и при перекрытии порта SVG hit-path.
- Единая camera API предоставляет `clientToGraph`, `setZoom/zoomBy` и `setContentSize`. Любая точка указателя и якорь порта преобразуются через тот же viewport/scroll/zoom контракт. Начало мировых координат может независимо переноситься по обеим осям; координаты узлов, порты и активный drag не должны скачком изменяться при переносе. Масштаб применяется только к общей scene; нельзя одновременно увеличивать scroll extent, SVG, node layer и применять к ним несколько transform.
- SVG-якоря считываются по фактическим DOM bounding boxes портов и преобразуются через камеру активного поля. На один кадр координаты каждого уникального порта вычисляются один раз; redraw после изменения узлов/связей может быть объединён через `requestAnimationFrame`, но redraw после camera transform обязан выполняться в том же кадре, чтобы линии не отставали от узлов при zoom/pan.
- Размер scene рассчитывается по bounding boxes узлов плюс минимальная рабочая область, а не задаётся заведомо огромным фиксированным холстом. Виртуальное scroll-окно независимо от размеров scene и автоматически перецентрируется до достижения браузерных пределов; пользователь может панорамировать практически неограниченно в обе стороны. Точечная сетка рисуется на фиксированном viewport, её фаза вычисляется по graph-space координатам в верхнем левом углу и остаётся привязанной к ним при scroll/zoom/re-center; вложенные viewport используют ту же модель независимо. При отдалении интервал сетки увеличивается степенями двух, чтобы экранный шаг не становился мельче примерно 13 px и точки не превращались в сплошную текстуру.
- Первичная загрузка выполняет независимые чтения VisualGraph и Toolbox параллельно. Когда VisualGraph уже восстановлен из канонического durable Kernel store, дублирующий CodeSpace root не перечитывается; legacy CodeSpace читается при миграции, а синхронизация/создание root выполняется при Apply.
- DOM узлов каждого graph context монтируется одним `DocumentFragment`. Превью Toolbox строятся только для раскрытых категорий и при первом раскрытии; кнопки поиска/добавления и фильтрация остаются доступны для всех категорий.
- Regression checks cover pointer-anchored zoom, min/max wheel ownership, nested-camera isolation, CSS-scaled coordinate conversion, mouse pan, touch pan/pinch, exactly-once scene transform, port-anchor alignment, camera disposal, lazy Toolbox previews and boot-time parallelism/no redundant CodeSpace read.

<a id="section-60"></a>
## §60. Window-scoped UI surface lifecycle and process listener cleanup

- `UiDesignPipeline` records every live target with the exact owning Kernel session. `release(target, session)` removes one owned surface; `releaseSession(session)` removes all surfaces belonging to one process. A caller cannot release a surface owned by another session.
- Window Manager close order is: dispose the app mount, release every `ui.design` surface owned by the closing window's process session, then terminate/revoke that Kernel session. Releasing a surface invalidates any in-flight render revision for its target.
- A VisualGraph refresh that encounters `ESTALE` for a surface whose owner was already invalidated removes that exact stale record. It must not retry the same invalid session on later graph notifications, nor affect other live surfaces.
- Kernel-backed `core.process.on(session, signal, handler)` registration returns an asynchronous disposer through the trusted system service boundary. System apps must await registration before using the disposer during teardown. The Kernel still clears all registered handlers on process termination as a final safety net.
- Resource Monitor unregisters its message listener before terminating its child Worker and removing its Host Compositor surface. Failed Worker startup also removes the listener before returning the error surface.
- Regression checks cover same-session-only release, releaseSession isolation, pending-render invalidation, automatic ESTALE pruning, live-window rerender, asynchronous process.on registration and clean Resource Monitor disposal.


<a id="section-61"></a>
## §61. On-demand package loading, memory-aware cache and lazy application lifecycle

- The durable Kernel package store is authoritative. After boot, recovery loads only the sealed package descriptor, manifest snapshot and signed file index; it must not copy all package source, assets or locales into Kernel heap, reinstall unchanged packages, or fetch unchanged BAP archives.
- A package blob is read and SHA-256-verified only when an Activity, module, asset or locale requests that exact path. System service/UI entries are separate: only boot-critical services start during boot; other services start on demand through the dependency-aware service manager. UI descriptors may be registered at boot, but their UI/Worker modules are imported on first launch.
- Ordinary installed-app launcher/activity metadata is registered without reading source code. On Activity launch or embedded Activity mount, the loader resolves only the requested entry module and its relative-import dependency closure. Concurrent consumers share the same in-flight verified load; the loader must not retain an extra Activity Manager copy after mount preparation or pass a lazy package's intentionally-null `runtime.modules` field into the sandbox.
- System and ordinary package source use separate bounded LRU caches. Idle warmup is gradual, does not execute package code or spawn processes, and is skipped when there is no measured memory headroom. The memory budget is re-evaluated on access and unpinned entries may be evicted on pressure/visibility changes.
- Browser ESM namespaces cannot be explicitly unloaded from a live document realm through a standard API. Cache eviction may revoke temporary Blob URLs and release retained source strings, but imported module namespaces may remain in the browser module map until the realm is destroyed. Active service/UI leases remain pinned until their lifecycle ends.
- Batch sandbox execution-accounting IPC to no more than one sample per 250 ms without weakening the opaque-origin iframe, CSP or per-method RPC security boundary.
- Settings and Window Manager receive only the non-dangerous bootstrap capabilities required by their declared services. A changed bootstrap grant requires a package revision bump, re-signing and catalogue reconciliation. Installer starts App Manager/Design/Localization on demand before first render.
- Regression checks cover lazy entry/dependency loading, shared in-flight promises, source cache quotas/eviction, no warmup execution, no full-package heap hydration, ESM unload limitation, embedded Activity loading and boot without artificial completion delays.


<a id="section-62"></a>
## §62. Dependency-aware boot and signed system package provisioning

- The durable Kernel package registry is the source of truth for a completed signed system image. Once all required signed base-image BAPs are installed and the durable bootstrap marker is verified against that registry, ordinary boots are strictly offline: no repository-index request and no BAP archive request is permitted. System package updates are explicit System Installer operations, never an implicit reboot side effect.
- Repository access is permitted only during incomplete first bootstrap or explicit recovery after a storage/base-image reset. The catalogue is a locator, not a trust source. Kernel verifies publisher signature, package identity, version, manifest and signed file index before publishing any package or marking bootstrap complete. A trusted manifest is authorization policy, not an installed package record.
- A completed image boots from its durable package store. Corrupt/missing package recovery is isolated and must not silently downgrade, trust cached bytes by version alone, or bypass signature verification. Cache entries are untrusted bytes until identity and Ed25519 signature are revalidated.
- Package module loads are memoized as in-flight promises per boot so concurrent consumers share one verified module load. Installed-app registration starts concurrently for independent applications and retains per-package revision fencing and partial-process cleanup.
- First-boot package provisioning validates the full dependency graph before any download/install side effect. Dependency edges for trusted system BAPs come from the signed base-image capability-provider policy, never from the repository locator. Independent packages download, verify and install concurrently; a dependent package starts only after every required prerequisite is installed and verified. Failure or suppression blocks only consumers of that package; unrelated packages continue, and final results retain catalogue order.
- The initial root entry paints an inline dark monospace terminal before runtime modules or Design CSS are loaded. The live boot journal auto-follows new output, uses text-only DOM insertion, and updates exactly one package row in place with the package identity and its actual checking, downloading, signature-verification, installation and terminal outcome. Package phases must not create duplicate primary rows or explanatory filler.
- System service startup is represented as a dependency graph. Missing dependencies and cycles are diagnosed before execution; independent ready services start concurrently. A dependent service starts only when its required prerequisites are ready; failure of one component must not block unrelated services or the desktop. Optional dependencies may be declared explicitly and handled by a degraded path; required dependencies must not be silently treated as available. Service start contexts are assembled per package: optional host bridges (for example, Animation's frame scheduler and reduced-motion query) are created from the host document only for the service that declares them, not eagerly for unrelated services. A missing optional host bridge must not throw while constructing the common context or prevent independent services from starting.
- Each service receives a bounded retry budget with a component-specific recovery action (for example cache invalidation, module re-read or process cleanup). After the budget is exhausted, only that component is marked unavailable and reported; unrelated services and applications continue. A dependent component is skipped or reports its own failure according to its declared dependency policy.
- The first-boot screen has no artificial completion timer. Progress reflects actual verification, installation and service transitions. Component failures do not hold a usable system in a fatal boot screen: after bounded recovery, the shell continues with the failed capability disabled and presents a persistent system-status notice with diagnostics.
- Regression checks cover dependency validation/cycle detection, parallel independent startup, dependency ordering, bounded retries/recovery hooks, continuation after unrelated failure, strict offline subsequent boot (zero index/archive requests), first-bootstrap verification and explicit Installer-only package updates.


<a id="section-62-1"></a>
### §62.1. Signed package cache integrity

- A system-package archive cache stores untrusted bytes only. A matching version string is not proof of package identity or trust.
- Before returning a cached archive, the loader parses its manifest and verifies `id`, `version`, expected signed descriptor and signature envelope. On mismatch, the cached copy is rejected and the archive is fetched again with `cache: no-store` only when the current operation is an allowed first-bootstrap/recovery/explicit update path.
- A newly fetched archive is checked against the trusted descriptor before it is written to the raw-byte cache. Kernel performs the full Ed25519 publisher verification again during package installation; cache validation never substitutes for installation verification.
- Diagnostics report expected and actual package `id`/`version` without exposing signature bytes or private trust material. Regression tests cover stale-version cache, wrong package identity, missing signature, cache poisoning and no-network completed-image boot.

<a id="section-63"></a>
## §63. Linear VisualGraph compilation and system-anchored confirmation surfaces

- Visual Router compilation partitions nodes and edges by route using one-pass endpoint membership indexes. It must not scan a route's full node array for every edge or filter the complete graph once per route; partitioning is O(V + E + R) before per-route plan materialization. Duplicate node IDs remain safely represented in route membership sets; cross-route edges are excluded unless both endpoints belong to the same route.
- Browser VisualGraph plan generation runs in a module Dedicated Worker. The worker produces both the visual snapshot and Router ExecutionGraph bundle; only the immutable result crosses back to the Kernel router. A worker startup/runtime failure is reported and uses the same deterministic synchronous compiler as a bounded compatibility fallback. Node/test environments use that synchronous compiler. Topology validation remains deferred to route execution and is not introduced as a compile gate.
- Design re-rendering preserves the scroll offsets of visible app content containers. The shared-element source and destination geometry are measured after the corresponding scroll state is restored, so an anchored dialog cannot jump to a different position when its semantic tree is replaced.

### Lossless semantic UI transport and bounded render payloads

- Before `ui.design` dispatch, the semantic tree may use a lossless transport dictionary: identical subtrees are interned, repeated component/property shapes share templates, and each instance carries only changed fields plus child references. The optimizer measures the actual encoded representation and keeps the original tree unless the compact form gives a meaningful byte saving.
- Design expands the compact representation back into the original semantic tree before Renderer execution. Component identity, properties, child order, keys and interaction semantics must remain byte-/behavior-equivalent at the semantic boundary.
- Oversized UI requests may use only the Kernel-supervisor-owned, single-use, call/thread/generation-bound opaque request reference defined in §38. Limits are 8 MiB per request and 64 MiB aggregate per runtime. Other oversized request routes remain fail-closed with `E2BIG`; an app cannot provide or replay a reference. Memory is released on result, abort, timeout, postMessage failure and Worker teardown.
- Browser `content-visibility:auto` may defer off-viewport paint/layout for large Columns/Rows using measured intrinsic block size. Nodes remain mounted in DOM and the accessibility tree; the optimization must not replace content with placeholders or discard interaction state.

### Adaptive raster presentation for dense UI subtrees
- After the normal themed render, Design may replace visual paint for a dense semantic subtree with a WebP surface only when its measured encoded frame is at least 18% and 512 bytes smaller than the exact tagged RTOS semantic subtree. Node count alone never triggers rasterization.
- The original semantic DOM stays mounted beneath the image with visual opacity suppressed, rather than `display:none` or `pointer-events:none`. Browser hit-testing, focus, accessibility, form controls and existing app event forwarding keep the original elements and their window-local coordinates. Focused text inputs and active text selections temporarily restore live DOM paint so the native caret and selection highlight remain visible.
- Frames are regenerated after content mutations, input/change/click, pointer movement, scrolling, focus, resize, CSS animations and active video playback. Canvas and same-origin/CORS-enabled media may be painted. A later frame that no longer wins the byte comparison, a tainted canvas, or unsupported visual features restore ordinary DOM paint; stale bitmaps are not retained.
- The image is a local presentation/compositing optimization only. It does not replace the app's semantic source tree or the Kernel's call-bound `ui.design` request reference. The original DOM remains mounted beneath the visual surface; hit-testing, focus, accessibility, controls and delegated events continue to target the original elements. Focused inputs/selection return to live DOM paint.
- Frames are refreshed after DOM/text mutations, input/change/click, pointer movement, scroll, focus, resize, CSS animation and active media updates. Canvas/same-origin/CORS-enabled media may be captured. Tainted or unsupported content, dialogs, editors, embedded frames and non-portable media remain on normal DOM rendering. If the measured frame no longer beats the semantic representation, the renderer restores live DOM paint rather than showing stale pixels.
- `ui.design` exposes `AnchoredDialog` as a system semantic component. A `Button` may declare a stable `anchorId`; the dialog must reference that exact anchor. The system Design renderer owns placement, viewport clamping, focus management, outside/Escape dismissal and shared-element morph-in/morph-out animation. Applications provide semantic content and action IDs only; they must not construct, portal, position or animate confirmation DOM themselves.
- Anchored confirmations are rendered through the same Renderer → Compositor → Display Effects → Screen path as all other system UI. The confirmation surface must remain adjacent to its triggering control, work in narrow app windows and restore the trigger after cancellation/completion.
- Regression checks cover route-bucket correctness at 20,000 nodes, Worker compilation, semantic anchor identity, dialog accessibility, open/close source geometry and Installer action confirmation.


<a id="section-64"></a>
## §64. System Design N-switch, popup and security-profile APIs

- System Design provides `NSwitch`, a bounded semantic control with 2–12 unique options, one shared animated indicator, accessible radio semantics, and pointer/keyboard navigation. Application code supplies scalar values and labels only; Design owns the rendered control.
- `core.ux.openPopup`, `openDialog`, `updatePopup`, and `closePopup` own portal creation, rendering, focus containment/restoration and teardown. Popup handles are opaque to callers except for their stable ID and lifecycle methods. A popup handle can parent a nested popup; parent close recursively closes descendants. All handles are bound to one exact Kernel session.
- Semantic Button, N-switch and form changes are routed back to the exact owner target through `baklava:design-action`, `baklava:design-nswitch` and `baklava:design-change`, even when the controls live in a portal outside the app root. The bridge preserves the original browser event for trusted-interaction checks; it does not grant authorization.
- The Permissions Manager exposes the security profiles quarantine, isolation, elevated and root. Privilege level is independent of package distribution: neither system-wide installation nor user ownership grants privileged APIs. Root requires explicit confirmation and a privileged execution context; no `/priv-app` path or legacy namespace may serve as its authorization proof. System-distributed packages are not inherently immutable.
- Compatibility for old Installer callers: `target:"priv-app"` is normalized by Kernel into `privilegeLevel="privileged"` (or `root` for Root/System mode) and requires `privilegeConfirmed=true`. In legacy System mode it also selects the required `system` distribution; otherwise it preserves the caller's independent User/System distribution. It never creates an authorization namespace or grants capabilities automatically. `target:"apps"` defaults to Normal only when the caller did not specify a privilege level. New code uses `privilegeLevel` and `distribution` directly.
- A denied privileged-only capability request distinguishes an unsupported identifier from a package whose actual security profile is Normal; the latter returns an actionable Privileged/Root profile requirement. A successful privileged install keeps declared capabilities in the effective request set so they can be handled by the ordinary permission prompt.
- System-only capabilities (including `system-api.kernel.modules.manage`) are not requestable by User/Privileged app manifests. Manifest validation and runtime permission requests identify the exact system-only capability; `PRIV APP` selection cannot bypass this Kernel boundary.
- A security-profile mutation is a privileged Kernel transaction: derive the requested permission set from the publisher-verified installed manifest, recompute profile auto-grants, preserve independent user grants, update durable HMAC-sealed package/grant records, append an audit event and invalidate every existing app session. Existing processes cannot continue under a stale sandbox policy; the next launch receives the selected profile.
- Regression checks cover N-switch bounds, keyboard and pointer selection, popup event ownership, nested portal lifecycle, focus and wrong-session isolation, real trusted confirmation, independent distribution/privilege policy, per-user duplicate app IDs, grant/profile persistence and old-session invalidation.


<a id="section-65"></a>
## §65. Privileged Files system browse, Root mutation and app inventory

- Baklava Files is a user-installable signed BAP. It may be installed in the ordinary `user` distribution even though its manifest declares privileged-only capabilities. At `privilegeLevel=normal`, those capabilities are suppressed from the effective requested set and no privileged permission prompt is shown. System browse and global application inventory require an explicitly privileged package profile and matching grants; distribution is not an authorization signal. Package manifest content cannot self-promote its privilege level.
- The legacy System Installer `target:"priv-app"` option is only a compatibility alias for an explicitly confirmed Privileged profile (Root only when Root/System mode is also selected). It does not change ordinary User distribution or bypass Kernel grant checks; new installers use the independent privilege-level selector.
- The Files manifest declares `files.system.read`, `files.system.write` and `system.app-inventory.read`. A User-distributed Privileged Files install may receive the restricted `files.system.read` view, but it cannot request System filesystem mutation. Only a trusted signed System package may request `files.system.write` for ordinary absolute system paths; a confirmed Root Files session receives full VFS access implicitly without either filesystem grant. The Files UI exposes the `/` location only when the authenticated session has the effective `files.system.read` entitlement or Kernel Root authority; it must not infer access from `session.isPrivApp`, package distribution or installation path. App inventory is an ordinary requestable permission at every profile. Its trusted prompt offers real installed-app metadata or a predefined mock dataset; the selected fixture ID is recorded in the permission grant. Kernel rechecks exact package identity, capability and path on every syscall.
- For a non-Root privileged session, the `files.system.read` browse view hides `/security`, global `/users`, VDOM internals, process-scoped `/tmp` and `/cache` mounts and package staging. A confirmed Root session sees the complete mounted VFS namespace, including the global `/users`, VDOM and process-scoped mounts, as defined in the filesystem Root contract above. Every declared VFS mount point MUST be returned by directory enumeration even when it contains no stored files, and Kernel `stat` / `lstat` / `resolve` MUST identify that mount root as a directory; the Files UI MUST NOT discard an enumerated mount because it is empty. The security object store remains outside the VFS. Publisher-signed BAP package blobs remain content-addressed integrity-protected storage and MUST NOT be exposed as arbitrary writable files; however, a confirmed Root filesystem view MUST project every verified installed package at its canonical logical path: System packages under `/system/apps/<appId>/` and User packages under `/users/<ownerUid>/apps/<appId>/`. Root directory enumeration MUST derive package directories and file names from the verified sealed package registry and signed `entryPaths` index, including `manifest.json`, code, assets and locales, without loading every package blob. Root `stat`, `lstat` and `resolve` MUST identify projected entries correctly. Root may read an exact projected package file only by loading that entry and verifying its publisher-signed SHA-256 digest when no local override exists; directory listing MUST remain lazy. A confirmed Root session MUST be able to write or create package payload files, unlink files and rename files through a Kernel-authenticated persistent copy-on-write overlay at these canonical paths. The original publisher-signed BAP blobs remain immutable and content-addressed; overlay records are separately integrity-protected by the Kernel system-files seal and durable transaction. Root VFS reads, directory enumeration, stat/lstat/resolve and runtime package module/asset/locale reads MUST resolve the overlay before the signed base entry; tombstones hide deleted base entries and locally-created entries appear in the projection. These writes MUST NOT rewrite the sealed package registry, publisher signature, package owner/distribution, requested capabilities, grants or effective privilege profile: editing manifest.json is only a local file override and MUST NOT self-promote the installed package. The trusted package inventory MUST expose `locallyModified` and `localOverrideCount`, derived from the verified overlay records, and System Installer MUST visibly mark Root-modified package content without implying that the publisher signature covers the overlay. Non-Root principals MUST retain the existing denial. Publishing a new trusted package release still requires the signed Installer/update flow. Uninstall MUST remove all overlay and tombstone records for the package atomically with registry removal so a later same-ID install starts from its publisher-signed base. User/System distribution moves MUST rekey and HMAC-reseal every Root overlay and tombstone to the target canonical package path in the same fenced durable transaction as the package registry move; modifications MUST NOT be lost or attached to the old distribution path. Root MUST also enumerate all sealed home and per-app data descriptors under the global `/users` tree, including records from other users and System-distributed apps, without loading unrelated document blobs. These projections do not expose the security object store, package registry internals, blob keys or physical host filesystem. A non-Root request for a known `/users/<uid>/home` or `/users/<userUid>/scoped/<distribution>/<ownerUid>/<appId>/data` path still uses the original UID/owner check and exact `files.home.*` / `files.app.*` entitlement; `files.system.read` never substitutes for those grants.
- Embedded editor Activities receive a Kernel-derived `readOnly` intent flag based on the canonical source mount and exact current grants. This applies to personal home, app-private and system files; Root system writes still require active Root authority. The UX Document Broker independently enforces the same source-write policy, and Kernel performs the final write-capability check at atomic commit. Neither the embedding app nor an Activity intent can elevate editor write access.
- Sandboxed applications request installed-app pages through the public `core.apps.list({offset, limit})` API. Its RPC method is session-bound and routes only to `system.app-inventory`, a delegated read-only endpoint supplied by the trusted App Manager service. Before routing, the supervisor checks the caller's ordinary `system.app-inventory.read` grant and starts the lazy App Manager system service when it is not running; callers without this grant cannot trigger service startup. Real grants return bounded metadata for installed packages; mock grants return only the selected Kernel-owned fixture. The response is a bounded paginated whitelist DTO and exposes no install/update/move/uninstall actions or Kernel-private registry records.
- Applications cannot submit synthetic inventory input. Kernel-owned fixtures are limited to predefined `mock.*` IDs; returned records are marked `synthetic: true` and `distribution: "synthetic"`. They are presentation/test data only and cannot shadow an installed package or resolve to any VFS path.
- Regression coverage must prove ordinary absolute-path denial, explicit privileged read, Root-only system write/create/rename/delete, rejection outside Root, protected mount and per-user boundaries, delegated inventory permission, page bounds and synthetic-ID isolation.

<a id="section-66"></a>
## §66. Sandbox application System Design API and Baklava Files

- Ordinary BAP applications receive the UX popup bridge only when their signed manifest requests `ui.design`. The supervisor binds it to the app window root and its authenticated Kernel session; the app never supplies a DOM target or host selector. Popup lifecycle is exposed only through `core.ux`; `core.design` is not exposed as an app-facing compatibility alias.
- `openPopup`, `openDialog`, `updatePopup`, `closePopup` and `onEvent` are session-bound. Nested popups use a same-session parent handle, have bounded count/lifecycle, and are recursively disposed with the owner. Events cross the MessagePort as bounded scalar action/change/dismiss records and a trusted-interaction boolean, never as original browser events or DOM references.
- Baklava Files remains an ordinary User-distributed package unless explicitly moved to the global System distribution. All file operations use Kernel `core.fs`; personal-home and exact per-target app data permissions remain distinct and are rechecked for each operation. File confirmations use system Design Dialog/TextField/Button components rather than browser-owned native dialogs.
- The signed Files BAP is published as an ordinary release descriptor and remains outside the trusted `systemPackage` bootstrap set, even if an administrator later places it in System distribution. Initial installation is explicit through System Installer → Add package; the descriptor supports future update checks.
- Regression checks cover explicit capability gating, owner-session checks, nested popup lifetime, RPC schemas, File path and permission boundaries, and dialog event forwarding.

<a id="section-67"></a>
## §67. First-boot operation console

- One full-screen terminal is the only visible boot surface from the first HTML paint until actual desktop/application readiness. The pre-runtime document and the runtime-loaded first-boot fragment use the same terminal structure and visual style; replacing the early shell must not create a card/console transition or lose messages already emitted by the loader.
- The terminal records the five real phases (Kernel initialization, signed system BAP provisioning, system-service deployment, desktop preparation and application registration), changed operations, current package action, warnings and errors. Per-package installation uses one mutable row keyed by package identity; it displays the actual operation state (checking installed version, downloading archive, verifying manifest/signature, installing, installed/already current/skipped, or failed). The same row is updated in place and its final state is included in copied diagnostics.
- The journal is capped at 240 rendered lines, uses text nodes only, shows timestamp/level/counter, and follows new output only while the user is near the bottom. It fills the viewport on desktop and mobile; reduced-motion mode disables entry animations.
- The initial terminal is inline-critical and independent of optional CSS, Desktop and application packages. Boot diagnostics, retry and copy-diagnostics actions remain usable after a fatal loader/startup error. Logging failures must never abort Kernel, package, service or desktop initialization; DevTools console output remains intact.
- Regression coverage verifies the shared early/runtime terminal surface, pre-runtime message handoff, bounded text rendering, five-phase progress capture, one-row-per-package updates, responsive layout and reduced-motion behavior.


<a id="section-67-1"></a>
### §67.1. Degraded boot, Default Applications and multi-screen Activities

- Boot is best-effort at component granularity, not all-or-nothing. Kernel first attempts the persistent adapter. If it fails, one isolated retry may use volatile in-memory state and must prominently warn that writes will not survive reload/reboot. If both Kernel paths fail, the shell still exits the boot screen into a safe empty wallpaper surface and shows the initialization diagnostic.
- System package provisioning, package runtimes, individual services, UI registrations, installed-app inventory and optional warmup are independently guarded. A failed component is cleaned up and retried only through its targeted recovery action; after the retry budget it is disabled and reported. Its failure must not prevent unrelated or dependent components from being attempted, although a consumer that requires an unavailable dependency must report its own isolated failure rather than pretending the dependency exists.
- `com.system.defaults` is the authoritative Default Applications service. It stores per-user selected app IDs in Kernel-sealed durable state. Kernel derives eligible providers only from verified manifests. `priv-app` status alone never makes an app eligible. A fresh install with no explicit default does not silently select the first candidate; it displays the role chooser. A missing/failed desktop provider leaves an empty wallpaper surface and does not fail startup.
- `manifest.defaultRoles` declares package-level roles; `activities[].screen: true` declares visual screen Activities; `activities[].defaultRoles` assigns a role to exactly one screen Activity in that package. A package may expose many screen Activities, but `desktop` resolves to one specific Activity. The host mounts that Activity as the desktop root; other Activities remain independently launchable/embeddable under their declarations.
- Desktop icon clicks go through the trusted Desktop Host API to `ActivityManager.startActivity({appId, activityId: "main"})`, never through a direct Window Manager launch. The host captures the active desktop process session; callers cannot supply or spoof it. Activity Manager validates both sessions, target exported policy, typed intent data, launchMode and restart factory. Trusted base-image system UI retains its separately supervised lifecycle.
- Desktop Host imports the trusted desktop inventory and record resolver explicitly. Verified base-image system UI BAPs with a declared main screen Activity are included in the desktop app list; provider discovery must not silently collapse to zero entries. Ordinary user/system-distributed BAPs still follow the Default Applications chooser and signed role declarations.
- **Activity-first UI is mandatory for ordinary apps.** Every independently navigable application screen (list, detail, editor, settings, wizard, etc.) is a declared `manifest.activities[]` entry with stable ID and entry point. Apps must not implement parallel screen routers, pseudo-history stacks, or screen-to-screen transitions by swapping/hiding full-page DOM trees, replacing `innerHTML`, or keeping multiple independent screens alive in one Activity. Local tabs/disclosure panels/transient state may remain inside the current Activity.
- All transitions between application screens go through Activity Manager. System owns in-memory task/Activity stacks, Back dispatch, result delivery and lifecycle. Persisting stacks across system restarts is not required. Apps exchange only validated serializable intent data; DOM nodes, iframe references, JS objects and competing global navigation state do not cross Activity boundaries. Embedded screens remain independent Activities supervised by Activity Manager.
- Window Manager forwards the exact validated Activity `args` into mount context for both initial launch and `pushActivity`, preserving `activityId`, `intent.data`, action, MIME type and Kernel-authored origin. Child Activity must not fall back to empty or stale parent intent data.
- This rule applies regardless of app privilege/profile. Only shell/desktop surfaces and system components with an explicit system-surface contract may use a dedicated navigation model.
- Ordinary BAPs may opt one hidden background Activity in with `background: true`, `screen: true`, `exported: false`. Only explicitly declared background Activities are auto-started in a hidden host; they keep the package's existing app identity/profile/grants, never receive a system-service identity or desktop icon, and are torn down on update/move/uninstall.
- A background Activity does not become a system service and does not create a desktop shortcut. Package update, move and uninstall terminate it and recursively release its child processes and registrations.
- Audio playback and processing Toolbox templates are ordinary signed BAPs, not priv-app or immutable base-image services. Tone Player is a separate ordinary BAP that requests `audio.out.speaker` and submits bounded PCM frames through the session-bound Kernel Router. Audio Processing Nodes is an ordinary package with `desktop: false` and no icon asset; its explicitly declared hidden background screen Activity registers only app-owned declarative nodes through `system-api.dynarouter.node.register`. It cannot edit the system VisualGraph or attach/replace Kernel providers, and DSP execution separately requires `audio.fx.process`.
- Regression checks cover zero-provider boot, role chooser ordering, normal-app desktop registration, role/activity mismatch rejection, multiple screen Activities, non-exported self-embedding, exact cross-app embedding grants, nested cleanup, background Activity teardown and service recovery after dependency failure.


<a id="section-67-2"></a>
### §67.2. Early boot screen and deployment progress

- Before Desktop import, the user sees the same independent full-screen terminal that was painted by the root `index.html`; runtime module loading must preserve the terminal's status line and carry its queued events into the runtime journal.
- The terminal reports five real phases: Kernel initialization; verification/installation of signed system BAPs; system-service deployment; desktop preparation; and application registration. It reports actual installer transitions (current-version check, download when allowed, manifest/signature verification and atomic install) and service/UI startup events; it must not simulate progress or display completion before the underlying work finishes.
- The terminal remains visible until the host confirms desktop and application registration readiness. A fatal pre-runtime loader error uses the same terminal layout and retains technical diagnostics plus retry/copy actions; package signature and trust checks are never bypassed.
- On failure, the screen remains usable, shows a concise error plus technical stack/diagnostics, and offers retry and copy-diagnostics actions. Signature verification and package trust checks are never disabled to recover boot.
- Regression checks cover phase ordering, real progress transitions, responsive layout, retry/copy diagnostics and continued degraded boot when optional components fail.

### Independent process launch

- `core.process.spawn()` creates a normal descendant. Descendants are recursively terminated with their owning process tree; there is no per-parent descendant-count quota. Kernel-wide PID and nesting-depth safeguards remain separate.
- `core.process.startIndependent()` is a distinct API for a process that must survive closure of its launcher. The new PID is independent (no parent PID), but retains the same app ID, UID, package isolation profile and package ownership. The same operation is available inside an application Worker as `process.startIndependent()`; ordinary descendants can also be started there with `process.spawn()`.
- The first active independent process per `(appId, uid)` is allowed without a permission prompt. A later launch requires the dangerous managed `process.detached.multiple` permission. Kernel reservations include active processes and simultaneous pending launches, so concurrent calls cannot race through the free slot.
- Kernel anti-fork-bomb guards always apply, even after consent: at most 8 active or pending independent roots per app/user, independent-launch lineage depth 8 (inherited through ordinary descendants), and at most 8 independent start attempts per rolling minute. These limits never cap ordinary descendants or Activity children.
- Independent processes are terminated on app uninstall/update and can be signaled or messaged by any live process with the same app ID and UID. A launcher closing does not terminate the independent PID.



<a id="section-68"></a>
## §68. Application permission boundary and Kernel-owned audio routes

- `sandboxMode` и 5-уровневый профиль задают только набор разрешений Kernel; они не отключают opaque-origin iframe, `sandbox="allow-scripts"`, CSP или Permission Policy. Запрос `sandboxMode: off` от приложения не создаёт доверенный процесс и не снимает песочницу.
- До исполнения кода BAP блокируются прямые браузерные аудио/медиа API, устройства, сеть, Worker, уведомления, файловые диалоги и браузерные хранилища. Запросы к этим ресурсам идут только через API Baklava с привязанной к процессу сессией и повторной проверкой capability.
- audio.out.speaker и audio.fx.process являются отдельными разрешениями. Провайдеры этих маршрутов принадлежат Kernel; обычное приложение не может подключить, заменить или отсоединить их. Каждый кадр проверяет разрешение и исполняется через применённый Router ExecutionGraph. Если не подключён Data-вход, используется пустое значение его типа; разрыв ExecutionSignal-маршрута не запускает конечный узел и завершается ENOTCONN. Встроенного запасного DSP-пути нет.
- Tone Player формирует Float32-буферы и отправляет их в `core.kernel.router.process`. Только Kernel-owned speaker service имеет доступ к Web Audio. Регистрация нод Toolbox сама по себе не предоставляет аудио-разрешения.
- Проверки включают `EACCES` без capability, `ENOTCONN` при отключённой линии, отказ приложению в регистрации Kernel-provider и недоступность native audio/network/device/storage APIs внутри BAP iframe.


<a id="section-68-1"></a>
### §68.1. System audio routing and volume controls


- All application audio output is mediated by the Kernel-owned audio.out.speaker Router provider. Applications do not receive a native device destination or permission to attach/replace the provider.
- The system mixer classifies streams as media, notification, or alarm; the default category is media. Category and per-application media gains are applied before the one physical speaker route. Notification and alarm categories require their own grants in addition to audio output permission, so an application cannot relabel media to bypass its media fader.
- The mixer derives application identity from the authenticated Router session, never from an app-supplied appId. A stream is accepted only while the app's audio.out.speaker grant remains valid.
- The Volume system activity (com.system.volume) is the only principal allowed to change mixer state. It exposes independent channel levels and per-app media levels for applications that played media in the last 60 seconds; notification/alarm-only output does not create a media entry. Channel and app levels persist in the trusted desktop origin's local settings store.
- The system Design API provides VerticalSlider, a vertical range control whose change events are routed through the owning activity surface. `com.system.volume` declares a real main screen Activity and desktop shortcut; startup and desktop launch use Activity Manager rather than a bare service mount.
- Activity retention is metadata/UI visibility only: it does not keep audio playing and does not extend an application's process lifetime.
- Iframe AudioContext/Audio constructors are mediated compatibility facades (oscillator, gain, buffer-source, and PCM WAV data URL); their bounded PCM frames are forwarded to the session-bound Kernel audio Router. Native AudioContext destinations, direct HTMLMediaElement playback, unsupported Web Audio nodes and external media decoding remain unavailable. Application Workers have no audio globals.

- Kernel Router exposes `system.audio-mixer` as a registered, Kernel-owned service route. Only the trusted `com.system.volume` activity may issue mixer commands; the endpoint is included in VisualGraph schema v16 so existing persisted graphs migrate it instead of failing Desktop Shell startup.

- Панель громкости располагает каналы «Медиа», «Уведомления» и «Будильник» в одной горизонтальной сетке из трёх колонок. На узком экране сохраняется горизонтальная прокрутка ряда, а не превращение фейдеров в длинный вертикальный список.
- VerticalSlider рисует системные дорожку, активную заливку и бегунок поверх доступного range-контрола; оформление не зависит от стандартного вида ползунка браузера. Значение обновляется во время перетаскивания, управление с клавиатуры и ARIA-значения сохраняются.



Router route compilation produces an immutable per-route ExecutionGraph. The route endpoint is a data source only; the terminal Router result node dispatches after its ExecutionSignal chain runs. The speaker route includes an explicit typed PCM buffer stage. Missing Data inputs are not a route error: they receive a typed empty value. A disconnected ExecutionSignal path prevents the sink from running and returns ENOTCONN. Committing a graph with a missing speaker Data or ExecutionSignal path stops already queued audio.

An unconnected data input is not a graph compilation or execution error. The executor supplies a deterministic empty value by declared port type: numeric values use 0, strings use an empty string, booleans use false, object/Any values use an empty record, collection inputs use an empty collection, and typed numeric buffers use an empty typed array. AudioBuffer inputs default to an empty record with an empty Float32Array samples field and a 48 kHz sample rate. Explicit caller-supplied values take precedence. Many-cardinality inputs default to an empty list. An empty Float32Array is a valid no-op PCM frame and must not schedule audio or count as playback activity.


<a id="section-69"></a>
## §69. Unified application input API
- Каждое окно приложения получает `core.input`: единый поток Pointer Events для мыши, пера и сенсорного ввода. События не передают DOM Event/объекты браузера; API отдаёт ограниченные неизменяемые DTO и объект активных указателей, индексированный по pointerId.
- `await core.input.ready` проверяет Kernel capability `input.events`; `subscribe(handler)` подписывает окно на события и возвращает функцию отписки, `getState()` возвращает текущий объект указателей, `dispose()` освобождает обработчики при закрытии окна.
- Контракт событий: `pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `swipe`, `wheel`, `gesturestart`, `gesturechange`, `gestureend`, `pinch`, `rotate`. Двухпальцевый transform публикует центр, накопленный коэффициент масштаба и угол поворота в реальном времени. Wheel сохраняет deltaMode и модификаторы клавиатуры.
- `input.events` автоматически добавляется к effective request set и выдаётся как базовый grant собственного окна при установке, смене/переносе профиля и восстановлении во всех профилях. Он не является глобальным input-capture permission: события ограничены собственным opaque-origin iframe. Он не разрешает перехват ввода других окон, управление ими, эмуляцию клавиатуры/мыши или межприложенческое взаимодействие; эти системные возможности требуют отдельных dangerous capabilities и явного решения пользователя.
- `await core.input.ready` проверяет базовый grant `input.events` при инициализации API. Pointer Events слушаются только внутри собственного opaque-origin iframe приложения; API не получает события других окон и не умеет инжектировать нажатия или управлять другими приложениями.
- Регрессионные тесты покрывают multi-pointer snapshots, pinch/rotate, swipe, wheel, автоматический baseline grant во всех install profiles и восстановление после перезапуска; системное управление чужими окнами не входит в этот API.


<a id="section-70"></a>
## §70. UX Service and composable adaptive layouts

- **UX Service обязателен к реализации как отдельный системный сервис.** Существующий `UI Service` остаётся отдельным нижележащим сервисом представления и дизайна; UX не заменяет UI и не дублирует его renderer.
- Разделение ответственности: `UI Service` отвечает за дизайн-систему и визуальное представление — семантические компоненты, стили, темы, рендеринг кнопок, полей, слайдеров, карточек, индикаторов и других визуальных элементов, доступность и визуальные состояния. `UX Service` отвечает за сценарии взаимодействия и композицию интерфейса — навигационные и оконные макеты, размещение и жизненный цикл popup/menus/dialogs, запросы подтверждения, системные интерактивные потоки, фокус/возврат фокуса, адаптацию макетов, слоты и встраивание Activity.
- Popup API, API отображения диалогов и подтверждений, а также прочие API, управляющие пользовательским сценарием и поведением интерфейса, должны быть перенесены/объединены в UX Service. UI Service предоставляет UX готовые визуальные компоненты и primitives; он не должен становиться владельцем навигационных сценариев и семантики взаимодействия. Design API остаётся нижележащим слоем визуального рендеринга и доверенных системных EditorField-компонентов; app-facing popup/dialog lifecycle публикуется только через `core.ux`, без устаревшего `core.design` compatibility alias.
- **Animation — отдельное подписанное системное приложение `com.system.animation`, а не часть Kernel/Core и не inline-движок UI/UX.** Оно владеет `system.animation` Router endpoint, registry, ownership/quota, per-tick timeline, tween/spring integrator, velocities, reduced-motion policy и disposal. `core.animation` — только capability-scoped API facade; UX, Design/UI и приложения используют один системный Animation Service. Замена/обновление Animation BAP не требует изменения Core.
- Animation descriptor задаёт targetId и bounded numeric variables (например x/y/width/height/opacity/scale), from/to, easing/duration или physics `{stiffness,damping,mass}`, initial velocity и persistent mode. `animation.id` уникален в пределах exact process session, но одинаковые IDs разрешены в независимых процессах. `animation.update()` ретаргетит текущую позицию, сохраняя скорость, пока запрос явно не задаёт другую velocity. Persistent tracks тикают до достижения bounded settle thresholds, затем остаются читаемыми до remove/process cleanup. Spring integrator использует bounded adaptive substeps относительно natural frequency; каждый tick не может запустить неограниченную работу. Треки и подписки изолированы по exact process session; закрытие Activity очищает её tracks/subscriptions.
- После Renderer и Compositor Add Design Service вызывает Animation Service post-render pass до Display Effects. Animation Service возвращает только bounded `animationLayers`, `animationValues` и `animationFrameId`; крупные RenderObject и semantic tree остаются внутри Design process и не пересылаются через Animation Router IPC. Design Compositor снимает app-authored `animationValues`, применяет значения только к node с соответствующим `animationId`, затем renderer ограничивает геометрию и выводит `x/y` в translate, `width/height`, `opacity` и `scale` в host surface до Display Effects/commit. App `animation.onFrame(callback)` получает snapshots текущего тика только своего процесса. Animation Service не передаёт DOM/JS references и не рисует поверх Renderer. Frame notification просит Design повторно собрать только surface конкретных активных процессов.
- UX Service предоставляет набор готовых декларативных макетов (layout templates). Разработчик приложения должен иметь возможность выбрать готовый макет и указать, какие Activity, компоненты или вложенные макеты помещаются в его именованные слоты, вместо ручной реализации геометрии и поведения контейнеров.
- Макеты могут быть вложенными: слот одного макета принимает другой макет с собственными слотами и правилами адаптации. Система обязана обнаруживать циклическую композицию, ограничивать глубину/размер дерева и корректно освобождать все вложенные поверхности при удалении родительского макета.
- Обязательные базовые макеты: горизонтальное разделение (side-by-side panes) и вертикальное разделение (stacked panes). Для каждого должны быть регулируемые пропорции, минимальные размеры областей, возможность изменения разделителя пользователем, корректное поведение при переполнении и сохранение допустимого состояния при изменении ориентации/размера окна.
- Макеты должны быть динамическими и адаптивными: перераспределять области по доступному размеру экрана/окна, учитывать safe areas, системные панели, масштаб интерфейса, ориентацию, доступность и минимальные размеры контента. Макет может переходить между горизонтальной, вертикальной, вкладочной или свёрнутой компоновкой по breakpoint/constraints; это системное поведение, а не набор жёстко заданных координат приложения.
- Начальный breakpoint измеряется после вставки макета в DOM. Последующие ResizeObserver notifications коалесцируются через requestAnimationFrame; callback наблюдателя не должен синхронно менять геометрию наблюдаемого элемента. Адаптивные атрибуты и ARIA-состояния обновляются только при фактическом изменении, отложенные кадры отменяются при dispose. Browser-generated ResizeObserver loop diagnostics не считаются uncaught application exceptions; реальные ошибки приложения по-прежнему завершают его процесс.
- UX Service предоставляет единый API для создания/обновления/закрытия макетов, назначения содержимого слотам, вложения Activity, изменения разделителей и подписки на изменения размеров/режимов. Все ссылки на Activity передаются через Activity Manager; UX не получает прямой доступ к DOM/JS-контексту чужой Activity.
- `layout.embedBackgroundScreen(slot, {appId, activityId, data})` принимает только Activity того же приложения, объявленную в подписанном manifest как `screen:true`, `background:true`, `exported:false`, `embeddable:true` с `embeddableTo`, включающим owner app. UX проверяет package/Activity declaration, затем передаёт типизированный intent в Activity Manager; встраивание, process identity, lifecycle, размеры и Back принадлежат Activity Manager. Скрытый background screen не становится новым Window.
- `ux.createScreenSequence({screens, mode, state, orientation, gap})` принимает от 1 до 24 typed Activity/layout/divider screens с уникальными идентификаторами. `mode:"active"` держит активный экран и уничтожает предыдущий дочерний Activity при переключении; `mode:"all"` монтирует sibling Activities в named UX slots как background screens. `setActiveScreen(id,data)` и `setState()` передают только cloneable typed data, `subscribe()` сообщает нормализованное состояние. UX получает transition physics от Design и использует Animation Service; Activity Manager владеет каждым child process, intent, bounds, Back и cleanup. Неуспешный initial mount выполняет rollback всех уже запущенных sibling Activities.
- `ux.createFab({label, icon, size, right, bottom, ariaLabel, onClick})` создаёт системную floating-action surface. UX владеет handle, mount/dispose и interaction callback; Design API предоставляет motion preset/visual tokens; геометрия `{x,y,width,height,opacity,scale}` и физические скорости принадлежат Animation Service. Bounds update retarget-ит тот же physics track, а не пересоздаёт окно/кнопку.
- Диалоги, popup, меню и макеты должны иметь системно управляемые focus order, клавиатурную навигацию, Back/Escape/dismiss policy, reduced-motion и доступные семантические роли. Системные подтверждения безопасности не могут быть подменены приложением и остаются доверенными Kernel/UI потоками.
- **Статус:** подписанный com.system.ux и маршрут system.ux реализованы. Каталог проверяет вложенные макеты; core.ux предоставляет горизонтальный/вертикальный split, именованные слоты, регулируемый указателем/клавиатурой разделитель, адаптацию по размерам контейнера и встраивание Activity через Activity Manager. `embedBackgroundScreen` разрешает только manifest-declared same-app background screen; `createScreenSequence` монтирует sibling Activity/layout/divider screens через Activity Manager, управляет `active/all` режимами и typed state, а Design/Animation обеспечивают screen transitions и rollback при mount failure; `createFab` использует Design motion preset и Animation Service spring track. Отдельный подписанный `com.system.animation` владеет timeline/physics и per-tick variables; Design Service добавляет animation metadata в RenderObject между Compositor Add и Display Effects; iframe applications получают process-scoped `animation.onFrame` snapshots. Popup/dialog API переведены в публичный namespace core.ux: UX facade владеет непрозрачными handle, связью parent/child и очисткой сессии, а Design остаётся визуальным renderer portal и обеспечивает modal semantics, Escape, focus trap и восстановление фокуса. Системный Back интегрирован с обычными окнами, Activity stack, embedded screens и desktop-provider task; верхний popup закрывается через общий Design pipeline. Taskbar, клавиатура и browser history используют один dispatcher. Все приложения, которым нужны popup/dialog flows, используют core.ux; старые app-facing Design popup aliases удалены. Menu реализован: anchored placement, outside/Escape dismissal, клавиатурная навигация и автоматическая очистка. `prefers-reduced-motion` действует на host/sandbox CSS и системные transition helpers. Escape, Alt-Left и BrowserBack закрывают верхний UX popup, затем переходят к текущему Activity stack.

<a id="section-70-1"></a>
### §70.1. System Back navigation

- Back — системная операция Window Manager / Activity Manager, а не самостоятельная навигация приложения. Единый диспетчер доступен через кнопку «Назад» справа в системном Taskbar, клавиши Escape, BrowserBack и Alt+Left, а также browser history Back.
- Маршрут Back ограничен активной задачей и выполняется в следующем порядке: закрыть верхний UX popup активной Activity; закрыть последний вложенный embedded Activity/screen; снять верхнюю Activity с Window stack, восстановив предыдущую без уничтожения её состояния; выполнить переход к родительской задаче, если текущая Activity была запущена из неё.
- Закрытие окна остаётся отдельной операцией и не подменяется Back. Если активной задачи нет, системная кнопка Back отключена; browser Back может покинуть рабочий стол.
- Sandbox получает системный Back-запрос только через собственный приватный MessagePort. UX popup и Activity Manager подтверждают, была ли операция обработана; host не вызывает API произвольного приложения и не принимает от него идентификаторы чужих процессов.
- Вложенные Activity закрываются в обратном порядке запуска. Все закрываемые поверхности проходят обычный dispose/child cleanup/process termination; предыдущая Activity возвращается без повторного запуска.

<a id="section-71"></a>
## §71. Application layouts, default applications and embedded editor

- UX-макет может объединять несколько самостоятельных Activity одного приложения в одном пользовательском рабочем пространстве. Например, файловое приложение может разместить навигационную область файловой системы и текстовый редактор рядом: область навигации и редактор являются двумя различными Activity одного приложения, а не двумя самодельными экранами внутри одной Activity.
- Приложение может запросить у системного Default Applications API текущую Activity/приложение по умолчанию для роли `text-editor` (например, `core.defaults.get("text-editor")`). Ответ должен содержать проверенную системную идентичность выбранного приложения и подходящую screen Activity, а не произвольный путь к коду или исполняемый объект.
- После получения default editor приложение запрашивает у UX/Activity Manager встраивание выбранной Activity в слот текстового редактора. Межприложенное встраивание требует отдельного пользовательского разрешения `application.screen.embed` с точной областью `{targetAppId, activityId}`; одного факта выбора приложения по умолчанию недостаточно. Должны также соблюдаться `exported`, `embeddable` и `embeddableTo` publisher policy target-приложения. Для редактора внутри того же приложения применяется внутреннее self-embedding правило без межприложенного grant.
- Встроенная Activity получает типизированный intent с opaque documentId, именем/размером и read-only режимом; исходный VFS path в intent не передаётся. core.documents.open(path,target) проверяет установленный target package/Activity, publisher embedding policy и точный cross-app grant, читает исходник с полномочиями caller, разрешает canonical VFS path и создаёт изолированную рабочую копию внутри памяти UX Service. Она не публикуется как обычный VFS temp path или общая папка.
- documentId непредсказуем и привязан к owner session, target package identity, origin process, Activity ID, переданному intent и PID встроенного Activity. Первое обращение target Activity закрепляет handle за её конкретным процессом; другое Activity или приложение не может использовать скопированный handle. Максимум 8 документов на владельца, 64 MiB staging-memory на сервис, 16 MiB на файл, 12 KiB на chunk; неактивная сессия истекает через 30 минут. Удаление parent/target Activity, закрытие handle, истечение срока или завершение UX Service освобождает память.
- Редактор chunked-read загружает snapshot, а правки с debounce 220 мс попадают в isolated working copy. Родительская Files Activity опрашивает core.documents.status() каждые 450 мс и видит staged/saved state без перезапуска соседней Activity. Save выполняет core.documents.commit(): UX передаёт новый файл исходной owner-сессии, а Kernel внутри атомарной FS транзакции под owner/system fencing lease повторно проверяет write capability, expected SHA-256 и opaque versionId исходного file object. versionId меняется и при byte-identical замене объекта, поэтому ABA/delete-create также завершается ESTALE. При конкурентном изменении commit не перезаписывает новые данные и оставляет staged-копию доступной для conflict recovery. Broker сам вычисляет readOnly из mount/точных grants, а не доверяет intent flag; Kernel повторно проверяет write authority при commit. Исходный symlink разрешается и фиксируется до открытия, поэтому последующая смена его target не перенаправляет запись.
- Если передаётся путь к исходному файлу, сам путь не является полномочием: каждое чтение/изменение проходит обычную Kernel проверку владельца, scope и capability. Редактор не получает повышенные права от приложения-контейнера, UX-макета или факта выбора как default app.
- Встраивание редактора должно поддерживать live editing без перезапуска или пересоздания соседней Activity навигации. Изменение размеров split-layout передаётся UX Service; геометрией embedded surface и lifecycle управляет Activity Manager/Window compositor.
- **Статус:** роль text-editor, core.defaults.get(role), отдельные Files navigation/editor Activities, UX slot и exact-scope cross-app embedding реализованы. Document Broker, isolated working copy, chunked read/write, near-live staging/status, Kernel-checked atomic commit, SHA-256 + opaque file-object version conflict detection (включая byte-identical замену), Broker-enforced read-only, source-path canonicalization, handle process binding и cleanup реализованы. Системный Back интегрирован с popup, embedded Activity, Activity stack и родительскими задачами; Taskbar, клавиатура и browser history используют один dispatcher. Ориентация остаётся адаптивной во время работы и не сохраняется между запусками.

- Каждое обычное приложение может открыть несколько независимых окон, в том числе несколько экземпляров одной Activity. Экземпляры имеют уникальные window ID, отдельные процессы и собственное состояние; `launchMode: "singleTask"` остаётся явным исключением и повторно активирует существующее окно соответствующей Activity.
- Навигационный запуск стандартной Activity из живого окна помещает Activity в стек этого же окна. Каждая запись стека имеет отдельную Kernel process session и package identity; предыдущая поверхность скрывается с сохранением состояния. «Назад» удаляет только верхнюю Activity и восстанавливает предыдущую в том же окне; крестик закрывает всё окно и все записи его стека. Независимый запуск приложения создаёт отдельное окно с независимым стеком.
- Панель задач группирует окна по полной идентичности установленного пакета (distribution, owner, appId, user), а не по ID зарегистрированной Activity: несколько Activity и экземпляров одного приложения отображаются одной кнопкой. Кнопка активирует последнее видимое окно этого приложения, а запись удаляется только после закрытия последнего окна пакета.


### Атомарность публикации поколения Router

- Операции ThreadgenCache для одного durable-слота сериализуются на всём протяжении: чтение, проверка HMAC, сборка, подпись и запись артефакта.
- Старое поколение Router не может заменить новое, если его Worker прислал `READY` позже. Запоздавший Worker завершается, публикация получает `ESTALE`.
- При подготовке нового поколения одновременно запускаются не более двух заменяющих Worker. Старые Worker продолжают обслуживать текущие вызовы до атомарного commit/drain.
- Конкурирующие VisualGraph commit ожидают освобождения durable lease, затем перечитывают и проверяют подписанное поколение. Устаревший commit завершается с `ESTALE`, а не с временным `EBUSY` при передаче блокировки.
- Boot watchdog остаётся равным 3 секундам; увеличение таймаута не считается исправлением гонок или зависаний.


<a id="section-72"></a>
## §72. Repository structure and incremental build

- `docs/architecture/spec.md` — единственная каноническая спецификация, включая все утверждённые требования и уточнения Phase 6. Второй активной копии/дополнения SPEC нет. `docs/status/SPEC-COMPLIANCE.md` содержит только статус реализации и проверочные свидетельства, а не альтернативные нормы.
- `prototype/` — единственный активный исполняемый контур. Корневой `package.json` предоставляет единые команды разработки и маршрутизирует их в `prototype/`. Корневой `index.html` — постоянная минимальная HTML-точка входа для браузера, а не второй runtime или приложение; весь исполняемый код и системная оболочка остаются в `prototype/`. Устаревший standalone shell, корневые `src/`, `baklava stable.html`, `dist/` и `tools/` не являются частью архитектуры и не должны восстанавливаться.
- Корневой `index.html` — постоянный браузерный entrypoint и никогда не генерируется сборщиком. Он содержит только базовую мета-разметку, корневой mount point и ссылку на classic loader. `service-worker.js` регистрируется с областью deployment base path, вычисленной относительно URL classic loader (корень origin для локального сервера или подпуть репозитория для project site), и при установке сохраняет shell и каждый same-origin asset из сгенерированного prototype/runtime/offline-assets.json; манифест охватывает runtime, Kernel modules (включая DOM/Compositor), vendor, WASM и web fragments. Runtime/static resources обслуживаются cache-first: запуск отдельного RTOS/Process/Application Worker не должен порождать повторный HTTP-запрос или ETag revalidation для уже сохранённого JS/WASM/JSON. Повторная публикация поколения Router не должна пересоздавать Worker уже активного маршрута: существующий route Worker сохраняет свой JS-контекст, получает generation-specific WASM через PREPARE_GENERATION и переключает его только при атомарном COMMIT_GENERATION. Это действует и при in-flight IPC: каждый вызов сохраняет generation, на которой он был отправлен, а новые dispatch маршрута ждут commit/rollback. Перед переключением переносится lease удержания графа: новое поколение удерживается до освобождения старого, а уже начатые вызовы самостоятельно освобождают свои leases. Новый Worker создаётся только для нового маршрута либо когда текущий поток неработоспособен/уже проходит другую транзакцию. Открытие приложения, UI-событие или обычный dispatch не должны заново загружать entrypoint уже работающего route Worker. Entry navigation (/ и index.html), а также package catalogues (prototype/packages/repository/*.json и prototype/packages/system/*.json) используют network-first, чтобы оболочка и список доступных пакетов оставались актуальными; остальные статические runtime assets используют cache-first. Явный request cache mode reload/no-store может обойти локальный hit. Сетевой промах сохраняется в Cache Storage, а при недоступности сети возвращается ранее сохранённая копия либо явный 503 при её отсутствии. Реальный 4xx/404 не подменяется fallback-копией при cache miss/explicit reload. Версионный query v удаляется из cache key, поэтому versioned import URL использует уже сохранённую копию. build:offline вычисляет content build ID по путям и байтам precache assets и записывает соответствующее поколение CACHE_NAME в service-worker.js; любое изменение runtime asset создаёт новое поколение кэша, которое полностью precache-ится до активации и удаления старого поколения. Classic loader вызывает registration.update(), дожидается installing Worker state activated, navigator.serviceWorker.ready и фактического controllerchange до загрузки runtime graph. Install handler вызывает skipWaiting() только после полного precache; тем самым первичный import и precache не скачивают одинаковые модули параллельно. Если SW недоступен/не активируется, boot продолжает загрузку напрямую. Подписанные BAP archives не дублируются в Cache Storage: они находятся в отдельном проверяемом Durable Package Cache; завершённый signed system image загружается офлайн согласно §62. `prototype/web/` содержит независимо загружаемые HTML-фрагменты `fragments/*.html` и favicon. Общий system UI CSS и EditorField CSS принадлежат `prototype/priv-app/com.system.design/` и подключаются только relative side-effect imports из подписанного System BAP (§50); стили конкретных приложений остаются внутри соответствующих package sources. `prototype/runtime/module-loader.js` отдельно получает каждый HTML-фрагмент и локальные vendor/runtime scripts и предоставляет same-origin загрузку произвольных файлов из `prototype/` (включая JS, JSON, WASM и custom module assets). Отсутствующий файл запрашивается у сервера по исходному URL; никакого HTML concatenation/build output нет. `prototype/serve.py` отдаёт корневые `/` и `/index.html` из repository root, `/service-worker.js` из repository root и `/prototype/*` из единственного runtime-каталога. `runtime/host-entry-loader.js` является classic bootstrap и `file://` guard; он дожидается активации Service Worker и завершения одноразового precache перед загрузкой runtime graph, чтобы не создавать конкурирующие повторные запросы одних и тех же модулей; при недоступном SW продолжает прямую сетевую загрузку; `runtime/host-entry.js` задаёт порядок запуска boot API, runtime-notice/diagnostics и desktop shell; `boot-screen.js` и `runtime-notice.js` владеют соответствующим UI/lifecycle. Сборка не создаёт и не изменяет браузерный HTML entrypoint.
- `prototype/runtime/` содержит bootstrap и desktop-shell entry modules (`bootstrap.js`, `core.js`, `desktop.js`, `main.js`) и generated offline asset manifest (`offline-assets.json`). `prototype/modules/` содержит Kernel/API/Router/VDOM/UX модули; `prototype/modules/dom/` группирует DOM/VDOM bridge, Host Compositor и Worker Compositor RPC как один rendering subsystem, а не как старые корневые monolith modules. `prototype/priv-app/` содержит исходники privileged applications/services; `prototype/test-apps/` — исходники обычных first-party BAP-приложений. Эти source boundaries не смешиваются с расположением установленных приложений.
- `prototype/packages/` — единое хранилище дистрибутивных артефактов: `system/` — подписанный system base image; `releases/` — неизменяемые версионированные BAP обычных приложений; `repository/` — каталоги системных и обычных пакетов. Публичный package base path всегда равен `<deployment-base>/prototype/packages/`: локальный сервер использует deployment base `/`, а GitHub Pages project site — base репозитория (например, `/Baklava/`). Загрузчики получают каталог по `prototype/packages/repository/index.json`, разрешая путь относительно deployment base; ссылки внутри `system/index.json` имеют вид `./<filename>`, а ссылки в `repository/index.json` — `../system/<filename>` и `../releases/<filename>`, то есть разрешаются относительно URL самого каталога. Starter packages также разрешаются относительно deployment base. Ни один runtime или generated catalogue не должен использовать origin-root абсолютные пути `/packages/...`. Проверки URL ограничивают origin и точный каталог `prototype/packages/{system,releases}/`; подпись Ed25519 остаётся обязательной. Внутренняя структура подписанных BAP-архивов остаётся совместимой с их manifest и import paths.
- `prototype/tests/` — unit и integration tests; `prototype/tools/` — сборка, подпись, проверка и browser smoke, включая генерацию offline asset manifest; `prototype/vendor/` — локальные зависимости. `prototype/serve.py`, `prototype/run.sh` и `prototype/package.json` остаются в корне runtime-проекта как локальные команды и конфигурация разработки. Подробная карта текущих директорий, файлов entrypoint и критерии удаления устаревших компонентов ведутся в `docs/development/repository-map.md`.
- `npm run build:apps` сравнивает содержимое обычных приложений с соответствующими подписанными релизами в `prototype/packages/releases/`. Неизменённые приложения пропускаются. Если исходники изменены, а текущая версия уже опубликована, сборщик автоматически повышает patch и создаёт новый архив; он не перезаписывает архив с тем же ID/version и другим содержимым. Major/minor задаются разработчиком в manifest.
- `npm run build:system` собирает системные BAP из подписанных источников `prototype/priv-app/` и модулей, опираясь на `SYSTEM_PACKAGE_MANIFESTS`. Версии системных пакетов управляются там же. Каталоги system/repository генерируются детерминированно по содержимому; байт-в-байт неизменные файлы не перезаписываются.
- `npm run build:offline` детерминированно генерирует `prototype/runtime/offline-assets.json` из фактических файлов `runtime/`, `modules/`, `web/` и `vendor/`; манифест не содержит источники приложений вне подписанных BAP, тесты, инструменты или private keys. `npm run build` запускает эту генерацию перед сборкой приложений и системы; `npm run verify:packages` перечитывает все `.bap` из `prototype/packages/releases/` и `prototype/packages/system/`, пересчитывает signature payload и проверяет Ed25519 подпись. Любая ошибка подписи блокирует успешное завершение сборки/проверки.
- Приватный Ed25519 ключ издателя хранится вне репозитория (`~/.config/baklava/keys/dev-publisher-private.pem` либо `BAKLAVA_BAP_PRIVATE_KEY`), с правами доступа только владельцу. Ключи, TLS сертификаты, локальный runtime state, caches, scratch artifacts и резервные архивы не коммитятся. Подписанные релизы BAP являются версионируемыми артефактами проекта и включаются в Git.

<a id="section-73"></a>
## §73. Optional UX screen sequences and independent Animation application

- UX screen sequencing is optional and application-selected. An application may continue rendering a single semantic tree, use its own Activity navigation, or create a UX-managed sequence. No application is required to adopt a horizontal/vertical screen container, and the UX API must not impose this structure on ordinary applications.
- `core.ux.createScreenSequence(descriptor)` creates one composition surface in the caller’s existing Activity/window. The descriptor declares `orientation: horizontal|vertical`, `mode: active|all`, an ordered `screens` array, and a typed `state` object. `activeKey` selects the state property holding the active screen ID (default `activeScreen`). Screen IDs are unique, bounded identifiers. `setState()` and `setActiveScreen(id, data)` atomically update the selected screen and optional input data; unknown IDs are rejected. `getState()` returns the current UX state, and `subscribe()` observes state changes.
- A screen node may be an `activity`, a nested `layout`, or a `divider`. An Activity node contains an exact application/activity identity and optional distribution, owner and input data. It is mounted by Activity Manager as an embedded Activity surface inside the corresponding UX slot; package identity, sandbox profile, manifest embedding opt-in, allowlists, permissions and lifecycle remain enforced by Activity Manager. A layout node contains a recursively validated UX layout descriptor and exposes its named slots through the sequence handle. A divider is a visual composition primitive and does not create an Activity or process.
- In `mode: active`, only the selected Activity screen is mounted; changing the active ID disposes the previous embedded Activity and mounts the new one within the same sequence surface. In `mode: all`, declared panes may be visible simultaneously. The number of simultaneously embedded Activity nodes is limited to the Activity Manager per-process surface quota (four); exceeding it is rejected during descriptor validation. Sequence disposal releases embedded Activities, nested layouts and animation tracks.
- UX navigation inside a sequence changes UX state; it must not start a new top-level Window. Data supplied in `setActiveScreen(id, data)` is forwarded as the selected Activity screen input (merged with its declared descriptor data when both are plain objects). Applications that use their own navigation remain free to call Activity APIs directly; this requirement applies only when navigation is owned by a UX sequence.
- Background-screen and FAB helpers remain optional UX primitives. A background Activity must be declared in its signed manifest as a screen/background Activity with `exported: false`, `embeddable: true` and a matching `embeddableTo` allowlist. FAB configuration is validated by UX Service; its visual motion policy is obtained from Design API.
- Animation is provided by the independently installable and signed `com.system.animation` system application, exposed through the `system.animation` Router endpoint. Kernel/Core must not own an animation timeline, physics loop or animation-specific monolithic subsystem. The Animation application owns per-process track identity, tween interpolation, bounded spring physics, persistent geometry values, velocities, velocity-preserving retargeting, reduced-motion handling, per-tick snapshots and process cleanup. Calls are scoped to the authenticated process; one process cannot read or modify another process’s tracks.
- UX, UI/Design and applications request animation tracks through the Animation API rather than writing animation frames directly to DOM styles. Design API owns motion profiles (stiffness, damping, mass and settle thresholds); Animation API owns their execution. An element in the semantic tree may carry an `animationId` metadata reference. The Design compositor queries the Animation application after rendering/composition, applies only the trusted numeric values for matching IDs, and publishes animation layers, current values and frame ID in the process-scoped RenderObject. RenderObject/tree payloads stay inside Design; only bounded track metadata crosses the Router IPC boundary. App-authored lookalike animation values are stripped and never trusted. The compositor maps the supported numeric geometry/opacity/scale fields to host render objects before the Display Effects/screen stages.
- Animation tick notifications request refresh only for affected process surfaces. The Animation application remains replaceable independently of UX, UI/Design and application code. A missing Animation service may leave non-animated UI functional; UX components that require Animation must report an explicit unavailable-service error rather than falling back to a monolithic Kernel implementation.


<a id="section-74"></a>
## §74. Dialog Activities, window-scoped UI and debug-only Reset application

- A signed Activity descriptor may declare presentation: "window" (default), "dialog" or "fullscreen-dialog". Unknown presentation values are rejected by BAP validation. Presentation is part of the signed Activity manifest and cannot be escalated by an incoming intent.
- "dialog" mounts a child Activity inside the current parent Activity/window surface. It does not create a regular Window, taskbar entry or independent desktop window. Nested Dialog Activities retain the parent window context and their own Kernel process/lifecycle. Closing the backdrop or pressing Escape finishes the child Activity with result null; finishActivity(session, result) propagates the result to the parent Activity and releases child processes, UI surfaces and registered cleanup handlers.
- Ordinary Design API popups/dialogs are portalled into the caller's current Activity root, not the document body. Their geometry is bounded by that Activity/window surface and re-rendering the parent must preserve live nested popup hosts. Permission requests default to the requesting process Activity/window and may select `presentation: "fullscreen"` only after Kernel confirms a separate `ui.dialog.fullscreen` grant. The trusted Permissions service may render that already-authorized queue item above the desktop; it cannot elevate a window-scoped request. A full-screen Activity presentation is also a separate opt-in: a "fullscreen-dialog" Activity requires its owning application process to hold the dangerous ui.dialog.fullscreen permission; core.ux.openDialog(..., { fullscreen: true }) requires the calling process to hold the same permission. Only the permission-gated system overlay may escape the current window bounds; embedding and ordinary popup permissions do not imply this grant.
- `com.system.root` is the signed, system-distributed, Root-privilege application named **Reset**, with an explicit desktop icon. It is for debugging and system recovery only; it is not a general terminal, installer or user application. Its main Activity uses presentation: "dialog" and offers the irreversible `Reset` action or refusal without opening a normal application window.
- `Reset` is exposed only through the trusted Core reset API and is restricted to the exact signed `com.system.root` system package with system ownership, UI trusted role, Root privilege and Kernel Root authority. The API additionally requires explicit user confirmation. It clears all Kernel durable records and virtual files, stored cryptographic keys and leases, the signed system-BAP archive cache, Local/Session Storage, every enumerated IndexedDB database, every Cache Storage cache, every Service Worker registration, Origin Private File System entries, and all cookies accessible to the current origin. Once every supported store is cleared, it immediately navigates to the site entry URL with a fresh cache-busting token and starts clean first-boot provisioning. Server-hosted HTML/JS/CSS assets and the signed base-image package sources are retained as trusted deployment inputs and fetched again; browser-managed HTTP cache outside page control is bypassed for the entry navigation but cannot be directly erased by page JavaScript. Reset does not weaken package signature verification or Root authorization.
- No ordinary application, root-console package, user-installed package, `/priv-app` path or caller-supplied intent can invoke the Reset service. Failure to clear any supported origin store, durable Kernel state or package cache prevents Reset from reporting success or navigating to the clean boot. A blocked IndexedDB deletion fails closed and requires other open Baklava tabs to be closed before retrying.

<a id="section-75"></a>
## §75. Application viewport and scroll ownership

- A top-level Window's Activity root and every pushed Activity root are viewport-sized host surfaces. They clip overflow (`overflow: hidden`) and must never become user-scrollable containers. Scrolling must not move the window title bar, window controls, desktop, or taskbar.
- Every sandboxed application iframe has one bounded application viewport. The iframe document's `html` and `body` do not scroll; `#baklava-app-root` is the default application scroll root (`overflow: auto`) and contains scroll chaining with `overscroll-behavior: contain`.
- Applications may define additional nested scroll regions when their layout gives those regions bounded dimensions. Such regions own their local content scrolling; overflow must not escape to the iframe document or host Window/Activity surface.
- Initial Activity launch, in-window Activity navigation, dialog Activities, embedded Activities, installer/package-manager flows and ordinary application windows follow the same ownership contract.
