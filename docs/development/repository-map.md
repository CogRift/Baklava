# Карта репозитория Baklava

Актуально для активного дерева проекта на 2026-12-14. Документ помогает ориентироваться в исходниках и сборке; нормативные архитектурные правила остаются только в `docs/architecture/spec.md`.

## Корень репозитория

| Путь | Назначение | Статус |
|---|---|---|
| `.gitignore` | Игнорирование локальных сертификатов/ключей, временных файлов, кэшей и build scratch. | Активен |
| `README.md` | Входная документация: запуск, назначение проекта, ссылки на подробные документы. | Активен |
| `index.html` | Постоянная минимальная браузерная точка входа; не содержит Kernel, загрузчика пакетов или монолитной ОС. | Активен |
| `package.json` | Команды репозитория, маршрутизирующие build/test/check в `prototype/`. | Активен |
| `service-worker.js` | Same-origin offline cache для shell и generated runtime asset manifest. Не является package installer и не заменяет проверку BAP. | Активен |
| `docs/` | Архитектурная спецификация, developer docs и фактические статусы реализации. | Активен |
| `prototype/` | Единственный исполняемый контур прототипа. | Активен |

## Документация: `docs/`

| Каталог / файл | Назначение |
|---|---|
| `docs/README.md` | Навигация по документации. |
| `docs/architecture/spec.md` | Единственный нормативный SPEC. Любое изменение архитектуры сначала отражается здесь. |
| `docs/architecture/API.md` | Справочник публичных API, типов и контрактов; не альтернативная спецификация архитектуры. |
| `docs/development/CHANGELOG.md` | История реализованных изменений и релизных решений. |
| `docs/development/first-party-apps.md` | Поддержка, сборка и поведение first-party приложений. |
| `docs/development/runtime-guide.md` | Практический путь от entrypoint до Kernel, process, app и UI runtime. |
| `docs/development/repository-map.md` | Эта карта директорий и решения по реорганизации. |
| `docs/status/SPEC-COMPLIANCE.md` | Матрица реализации SPEC и доказательства проверок; не задаёт новые требования. |
| `docs/status/TECHNICAL_DEBT.md` | Известные ограничения, дефекты, риски и критерии закрытия. |

## Исполняемый контур: `prototype/`

| Каталог / файл | Назначение | Почему сохраняется |
|---|---|---|
| `prototype/certs/` | Локальные TLS сертификаты и материалы для dev HTTPS. | Нужен локальному серверу/браузерной проверке; приватные ключи не публикуются. |
| `prototype/modules/` | Kernel mock, системные API, permissions, filesystem, durable state, package manager, Router/RTOS, process manager, UX, localization, rendering/runtime support. | Основной модульный слой. Не сводится к старой monolithic architecture. |
| `prototype/modules/dom/` | DOM/VDOM subsystem: source/live bridge, Host Compositor, Worker Compositor RPC. | Новая тематическая граница; сюда перемещены три уже используемых модуля, импорты обновлены. |
| `prototype/packages/system/` | Подписанные системные BAP/base-image артефакты. | Источник bootstrap-пакетов и доверенная база установки. |
| `prototype/packages/releases/` | Неизменяемые версии обычных подписанных BAP-релизов. | История версий и откат/проверка; старые версии не считаются мусором и не перезаписываются. |
| `prototype/packages/repository/` | Каталоги и индексы package repository. | Locator-метаданные для Installer/bootstrap; не источник доверия вместо подписи. |
| `prototype/priv-app/` | Исходники подписанных системных приложений/сервисов (Installer, Design, Permissions, UX, Window Manager и др.). | Исходники системного уровня и сборки system BAP. Название каталога не является разрешением или security boundary. |
| `prototype/runtime/` | Host entry, boot orchestration, bootstrap, core facade, desktop shell, module loader, boot screen и runtime notice. | Реальный путь старта системы. |
| `prototype/runtime/offline-assets.json` | Детерминированный список статических runtime-файлов для Service Worker. Генерируется из runtime/modules/web/vendor. | Обеспечивает предварительное сохранение исполняемых модулей и fragments. |
| `prototype/test-apps/` | Исходники обычных first-party/test BAP-приложений, например Baklava Files и stress/security labs. | Тестирует публичный app API и не получает доверие от пути исходников. |
| `prototype/tests/` | Unit, integration, filesystem, security, package, service-worker и regression tests. | Контрактная проверка каждого слоя. |
| `prototype/tools/` | Сборка, подпись, repository generation, offline asset generation, verify и browser smoke. | Инструменты разработчика, не runtime Kernel. |
| `prototype/vendor/` | Зафиксированные локальные сторонние библиотеки с известными версиями/лицензиями. | Исключает CDN/network dependency для vendor runtime. |
| `prototype/web/` | Favicon и независимые HTML fragments системной оболочки. | Отдельно кэшируемые ресурсы UI; не встраиваются в monolithic HTML. |
| `prototype/package.json` | Команды разработки, тестов, сборки и проверки прототипа. | Единый набор воспроизводимых сценариев. |
| `prototype/run.sh` | Короткий локальный запуск prototype server. | Канонический launcher для разработки. |
| `prototype/serve.py` | Same-origin static server для корневого entrypoint и `prototype/*`. | Не является частью гостевой VFS или production Kernel. |

## Границы хранения и офлайн-запуска

- Исходники обычных и системных приложений остаются в своих source-папках, но исполняются из установленных подписанных BAP. Source directory не является установленным package tree.
- Подписанные BAP releases остаются неизменяемыми; новое содержимое создаёт новую версию. Не удалять старые релизы только из-за того, что они не являются текущей версией.
- Service Worker кэширует shell и generated list из `runtime/offline-assets.json`. BAP archives не дублируются в Cache Storage: они находятся в Durable Package Cache, а при восстановлении заново проверяются Ed25519 signature, identity и signed entry index.
- После завершённого signed system image обычный boot не обращается к repository. Для полностью первого запуска всё ещё требуется получить и проверить base image хотя бы один раз; пустой браузерный профиль без сохранённых пакетов и без сети не может магически восстановить отсутствующие байты.
- Semantic DOM хранится в Kernel VFS по контракту §8 SPEC; при запуске Host Compositor восстанавливает браузерное DOM из проверенного tree. Реальные DOM Node/JS listener references не сериализуются.

## Проверенное удаление и политика дальнейшей очистки

- `prototype/modules/priv-app-stubs.js` удалён: в активном коде не найдено импортов или runtime references; это был изолированный неиспользуемый stub. Удаление выполняется Git change, а не перемещением в ещё одну папку.
- DOM/Compositor модули перенесены в `prototype/modules/dom/`; пути import в Kernel, runtime, Process Monitor и tests обновлены.
- Активные root `src/`, `dist/`, standalone legacy shell и старый монолитный Kernel/loader не обнаружены в текущем дереве и не должны восстанавливаться.
- `.worktrees/`, если присутствует в локальном checkout, — локальный Git worktree/scratch state, не часть канонического дерева и не объект этой реорганизации. Он намеренно не удаляется и не включается в коммиты.
- Неиспользуемость не определяется только именем или отсутствием прямого static import. Перед удалением проверяются dynamic imports, manifests, build scripts, tests, service-worker asset lists, package dependency collection и документация. Signed BAP history и generated indexes не удаляются как якобы старые исходники.

## Команды сборки и проверки

- `npm run build:offline` — генерация `prototype/runtime/offline-assets.json`.
- `npm run build:apps` — build обычных app BAP; неизменённые packages пропускаются, опубликованные версии не перезаписываются.
- `npm run build:system` — сборка подписанных system BAP и repository indexes.
- `npm run build` — offline manifest → app packages → system packages → package verification.
- `npm test` / `npm run verify` — тесты и package integrity checks.
