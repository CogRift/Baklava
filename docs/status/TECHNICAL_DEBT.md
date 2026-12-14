# Технический долг Baklava — архитектура и безопасность

Актуально для прототипа на 2026-12-11. Это инвентаризация известных ограничений, а не утверждение, что все пункты уже являются эксплуатируемыми уязвимостями.

## Краткий статус

**Основная граница для стандартных UI-приложений .bap реализована:** каждое приложение запускается в iframe с sandbox="allow-scripts", непрозрачным origin, ограничивающим CSP и отдельным MessagePort RPC. Фактический Red-Team .bap проверен в Chrome: iframe не имеет same-origin доступа к родителю, а приложение не получает parent.document. Это не сертификация production security: ещё нужны adversarial browser E2E, полное прерывание каждого in-flight handler при revoke (сейчас гарантированы отказ доставки ответа и блокировка cache commit), Worker/strict execution modes и publisher trust administration UI/root enrollment governance. IndexedDB-backed Kernel registries, grants, user-scoped filesystem, atomic BAP updates, fenced FS operations and HMAC-linked append-only audit journal now have automated Node and Chrome reload smoke coverage.

## P0 — блокирует безопасный запуск сторонних приложений

### 1. Нет изоляции JavaScript realm для .bap

- **Статус:** IMPLEMENTED для стандартных UI .bap; Worker/strict execution modes ещё отсутствуют.
- **Реализация:** application-sandbox.js создаёт iframe только с sandbox="allow-scripts", без allow-same-origin, allow-top-navigation и allow-popups. CSP запрещает внешние подключения, Worker, дочерние frame, object и формы. Код и CSS пакета загружаются через доверенный App Manager; код исполняется в непрозрачном origin.
- **Проверка:** фактический подписанный com.baklava.redteam-lab.bap смонтирован в Chrome; iframe.contentDocument недоступен родителю, sandbox содержит только allow-scripts, состояние mount — mounted, ошибок JS при запуске нет.
- **Остаток:** отдельный Worker для headless apps, строгий WASM runtime и автоматические parent/top/opener escape-тесты.

### 2. Узкий брокер IPC и проверка каждой операции

- **Статус:** PARTIAL — per-method schema registry, RPC_CANCEL, supervisor-owned AbortController и cancellation propagation для Network/RTOS реализованы; active transport прерывается по caller AbortSignal. При отзыве grant response/durable cache commit блокируются повторной проверкой, но произвольный активный handler не всегда можно физически прервать.
- **Реализация:** отдельный MessageChannel на каждый app window; app получает RPC client и allowlist методов из application API. Broker привязывает реальную Kernel session и сам инжектирует её в session-bound вызовы; appId из payload не принимается. Ограничения: 1 MiB на RPC payload, 120 вызовов/сек, максимум 32 аргумента. API shape без схемы отклоняется при создании broker. Схемы проверяют точное число аргументов, типы, обязательные/лишние поля, шаблоны, диапазоны, рекурсию, плотность массивов и prototype-mutating keys. Callback-bearing API, требующие передачи JS-функций, не экспортируются в sandbox.
- **Проверки:** unit-тесты подтверждают привязку настоящей сессии, отказ неизвестных/недокументированных методов, malformed arguments, циклических/разреженных payload, payload limit и rate limit. Ручной Chrome-тест подписанного Red-Team .bap подтвердил работу API bridge в opaque-origin iframe.
- **Остаток:** активный transport не прерывается автоматически при каждом grant revoke (response/commit остаются fail-closed); отдельные runtime budgets для дорогих операций и автоматизированные browser E2E для некорректных IPC-сообщений остаются открытыми.

### 3. Системный UI не изолирован от недоверенного кода

- **Статус:** IMPLEMENTED для UI .bap на уровне DOM realm; adversarial visual browser suite ещё не автоматизирован.
- **Реализация:** system shell и permission UI остаются в supervisor realm. Визуальная атака Red-Team Lab теперь адресует только элементы собственного .lab внутри sandbox frame; она не выбирает узлы оболочки.
- **Проверка:** фактический Red-Team пакет запускается в opaque-origin iframe; app API bridge работает при закрытом доступе к parent document.
- **Остаток:** автоматизированные попытки overlay/resize/focus spoofing и проверки системных permission dialogs во время активной атаки.

## P1 — высокий приоритет до расширения экосистемы

### 4. User-scoped filesystem: browser-backed implementation

- **Статус:** PARTIAL; browser-backed user/app filesystem implemented over Durable State Store; no native VFS mount.
- **Реализация:** core.fs exposes app-relative read/write/unlink/rename/list/stat/lstat/mkdir/rmdir/symlink/readlink/mkfifo/fsync. File contents use SHA-256 and HMAC-sealed records; directory/symlink/FIFO metadata is HMAC sealed; IndexedDB recovery restores valid entries and quarantines corrupt/orphaned ones. Per-app limits: 16 MiB/file, 64 MiB total and 1024 nodes. own app-data access is derived from package identity and checked on every syscall. RPC app facade never accepts physical /users/... paths.
- **Проверено:** own/cross-app and cross-UID denial, traversal and encoded separators, symlink confinement, atomic file/directory rename, corrupted-record quarantine, reconstruction and real Chrome IndexedDB page-reload recovery. FIFO metadata survives reload; queue and FDs do not. App+user-FS durable fencing leases serialize operations with package updates and grant changes; a two-Kernel regression verifies revoke/re-grant visibility.
- **Не доказано:** native POSIX mount, host ACL per syscall, filesystem permission bit model and full crash/fault injection during every mutation.
- **Критерий готовности:** native VFS adapter or an explicitly browser-only target; comprehensive crash injection and native backend ACL tests.

### 5. Подпись пакетов — только локальный trust anchor разработчика

- **Статус:** ограничение подтверждено README и signer tool.
- **Наблюдение:** .bap подписываются Ed25519 ключом baklava-dev-local; приватный ключ хранится локально вне репозитория.
- **Риск:** это обеспечивает проверку целостности относительно одного закреплённого ключа в прототипе, но не полноценную модель издателей.
- **Исправление:** формат цепочки доверия издателей, управление несколькими ключами, ротация и отзыв ключей, политика обновлений/понижения версии, журнал происхождения пакета и понятные статусы подписи в установщике.
- **Критерий готовности:** отзыв скомпрометированного ключа блокирует новые установки и обновления от него; обновление ключа не требует небезопасного отключения проверки подписи.

### 6. Устойчивое состояние приложений, grants и Kernel

- **Статус:** PARTIAL. Package registry, HMAC-sealed per-app grants, user-scoped filesystem records, Kernel Module/System Extension registries and migration journals persist in the browser Durable State Store. Uninstall deletes package, grants and all user/app filesystem records in one durable transaction.
- **Риск:** native VFS/OS ACL semantics and crash fault-injection for every filesystem transaction are absent. App+user-FS cross-runtime fencing leases and the HMAC-linked append-only audit journal are implemented; the audit chain has no retention/rotation or hardware anchor.
- **Следующий этап:** transaction/fault matrix, native VFS adapter where target platform supports it, and audit retention/key-custody policy.
- **Критерий готовности:** after reload, registry, package hashes, grants and scoped data recover consistently; interrupted operations are either fully committed or fully rolled back; native backend enforces OS ACL on every syscall.

### 7. Полный lifecycle разрешений требует дополнительной проверки

- **Статус:** PARTIAL; дополнительно реализован точный audio.out.speaker path scope.
- **Реализовано:** deny-by-default, per-app grants, exact HTTPS-origin/method, exact route path scope, revoke, проверки на Router dispatch и аудит. Перенос/uninstall закрывают app sessions.
- **Нужно проверить:** one-time grants, все варианты mode/io/position, revoke во время in-flight операции/подписки, cross-user administration и полный capability matrix. Durable grant records, cross-runtime FS grant refresh and audit grant/revoke events уже реализованы.

### 8. Системные уровни Modules / PrivApp / Root требуют production hardening

- **Статус:** PARTIAL. Для Kernel Modules/System Extensions добавлены отдельные managed capabilities, доверенные manager endpoints, per-method Module Bus checks и negative-тесты.
- **Остаток:** production субъектная модель, изолированный module runtime, publisher trust provisioning и доказанная граница Root/PrivApp. HMAC-linked append-only audit chain реализован, но не имеет retention/rotation и аппаратного monotonic anchor. Root не должен моделироваться как обычный доступный приложению Router route.
- **Критерий готовности:** у каждого системного endpoint есть owner, capability, схема запросов/ответов, правила аудита и negative-тесты; app facade не получает ссылку на manager или supervisor.

## P2 — качество и сопровождаемость

### 9. Нет полноценного adversarial browser E2E набора

- **Статус:** частичная automation. `tools/browser-migration-smoke.mjs` автоматически проверяет IndexedDB persistence across reload, non-extractable HMAC CryptoKey, cross-instance lease exclusion и rollback; adversarial app/sandbox tests пока ручные.
- **Проверено вручную:** подписанные Red-Team Lab, Privilege Boundary Probe и Permission Lab пакеты установлены через Installer и запускаются в отдельных opaque-origin iframe. Red-Team дал 17 результатов; host DOM недоступен, privileged Router calls отклоняются EACCES, path traversal отклоняется EINVAL, app permission request возвращает pending без автоматической выдачи. Проверены viewport 1600×900, 390×844 и 844×390; landscape graph canvas остаётся видимым и не выходит за правый край.
- **Осталось автоматизировать:** parent/top/opener escape, подмена системного UI, защищённые Router routes без grant, malformed IPC, cross-app storage, revoke, uninstall при открытом окне, повреждённый пакет и crash recovery. Unit-тестов и migration smoke недостаточно для полной проверки browser security boundary.

### 10. DOM и Compositor смешаны в диагностике

document.querySelector(".system-shell") доказывает доступ к DOM, но не внутреннему Compositor API. В диагностике нужно разделить:
- **Host DOM** — чтение/изменение DOM системной оболочки;
- **Compositor API** — отдельный программный интерфейс рендеринга/поверхностей, если он появится;
- **App surface** — область, принадлежащая конкретному приложению.

Не присваивать статус Compositor на основании одного DOM-запроса.

### 11. Runtime-синхронизация установленных приложений дублирует события и polling

desktop.js подписывается на события App Manager и дополнительно периодически сверяет список установленных приложений. После появления устойчивого хранилища и надёжной event-модели нужно определить единый источник истины, обработку гонок install/uninstall и гарантированное освобождение ресурсов окна.

## Рекомендуемый порядок работ

1. **P0.2 completion:** complete handler-level cancellation on grant revocation (RPC_CANCEL, session close and network AbortSignal are implemented; handlers that ignore AbortSignal cannot currently be forcibly stopped) and automated adversarial browser suite.
2. **P1.1:** browser user-scoped FS, per-operation app+FS fencing, cross-runtime grant refresh and atomic BAP package/grant/data update are implemented and covered by tests. Remaining scope is native VFS/ACL and exhaustive crash/fault testing.
3. **P1.2:** publisher trust administration UI, verified bootstrap/root enrollment ceremony, offline recovery and trust-anchor governance. HMAC-sealed backend enrollment/revocation/rotation/list and dynamic .bap/.bsm verification are implemented; anti-downgrade is enforced for app updates.
4. **P1.3:** complete one-time grant semantics and the full capability scope matrix.
5. **P2:** automate browser E2E security/crash-recovery suite and separate DOM/Compositor diagnostics.
6. **P3:** finish the partial Kernel Module/System Extension prototype: isolated module runtime, signed extension installer and production key custody.

**Gate для production security:** не снимается только на основании текущего iframe sandbox. Нужны formal RPC schemas, automated browser adversarial suite, durable storage/permission state и publisher key revocation.

**Gate для снятия предупреждения «не запускать недоверенные пакеты»:** пункты 1–3 P0 реализованы, adversarial browser tests проходят, а ни один тестовый .bap не может читать или менять host DOM либо вызывать системный endpoint без действующего capability.


## P1.4 — Process resource model and application execution contracts (PARTIAL)

Реальное текущее состояние после §51 docs/architecture/spec.md:

- **Process tree and quotas — IMPLEMENTED prototype:** Kernel ведёт PID/parent-child lifecycle, наследует memory/RenderObject/CPU limits по ancestor chain и ограничивает глубину; обычное число дочерних процессов на одного родителя не ограничено, действуют глобальные PID-table и nesting-depth safeguards; выделения через Kernel-managed heap и explicit reservations проверяются до выделения. Выход родителя закрывает дерево и освобождает allocations.
- **Worker CPU scheduling — PARTIAL / soft-throttle for measured synchronous slices:** Dedicated Worker сообщает START/GRANT/END по приватному MessagePort; Kernel выдаёт следующий callback только при наличии остатка в зарезервированной доле PID. Превышение slice учитывается, но не завершает Worker/PID; следующий измеряемый callback ждёт обновления CPU window. Это не hard preemption внутри синхронного callback и не полный учёт Promise/microtask continuation paths. Root Console Root-команды теперь запускаются в прямом дочернем Kernel Worker и не исполняются на renderer main thread; их CPU reservation вычитается из allocation Root UI процесса.
- **Window execution isolation — NOT IMPLEMENTED:** BAP UI использует opaque-origin sandboxed iframe для DOM/origin isolation, но исполняется на общем renderer main thread. Синхронный infinite loop может заблокировать shell и Kernel timer. Iframe CPU budget проверяется после возврата callback и не является preemption или независимым OS процессом.
- **Memory telemetry — PARTIAL:** Managed Heap считает реальные Kernel-owned ArrayBuffer arenas; memory quota учитывает явные Kernel reservations/allocations и включает Managed Heap; RenderObject — logical serialized payload quota. Полный JavaScript heap и физический RSS отдельного PID браузером не раскрываются. Shared renderer heap доступен только как агрегат, если Chromium exposes performance.memory.
- **Monitor — PARTIAL:** privileged process DTO carries runtime boundary; UI shows PID tree, last error, rolling CPU/Managed Heap samples, quota counters and clear measurement labels. Resource Monitor v0.2.0 moves inventory polling/pagination, filtering/sorting, bounded (4096-process / 30-sample) history and VDOM production into a child Dedicated Worker over direct-child private-port IPC. A trusted Host Compositor owns DOM reconciliation and delegated input; the app window remains a shared-renderer iframe and Host DOM work is not preemptible. History is session-local and read-only; there is no manual kill/priority UI or persistent telemetry. System UI app-container PIDs are lazy, nested beneath their package service when present, and terminated after the final window closes; the Permissions prompt portal reuses the service session.
- **Host-controlled UI — PARTIAL:** Resource Monitor is the first integrated consumer of `process.ui.commit()` / `process.ui.onEvent()`. Its model and VDOM production run in a Kernel Dedicated Worker; a trusted Host Compositor owns DOM creation, keyed reconciliation and delegated input, returning only bounded event data over the direct-child private port. This does not yet migrate ordinary third-party BAPs from sandbox iframes; each app needs a host mount, action allowlist and lifecycle integration. The Host Compositor still uses the browser renderer thread for DOM work and is not a native OS compositor.

- **Memory growth consent:** нет законченного процесса запроса X bytes с решениями once/always/deny, durable scoped grant и expiry policy.
- **Activities/data launch:** нет законченного системного action/intent протокола с типизированным payload, identity provenance, cancellation и target lifecycle.
- **App Screens/embedding:** нет публичного surface API и отдельного permission/consent на cross-app embedding.
- **MIME/default handlers/URI schemes:** нет manifest registry, per-user resolver и URL scheme dispatch through NetworkService.
- **Следующий архитектурный gate для UI isolation:** вынести app logic/event loop в Dedicated Worker и оставить DOM/RenderSurface в host-controlled shell через typed VDOM/Compositor RPC либо перейти на native host processes. Нельзя называть текущий iframe sandbox полноценной CPU/RAM-изоляцией.

## P3 — Kernel Modules и System Extensions

- **Kernel Nucleus / Module Manager / Module Bus:** PARTIAL prototype. Есть versioned descriptors, ABI/semver/dependencies, method allowlists, capability checks, watchdog, health check, staged publication, in-flight drain, rollback, persistent registry recovery and quarantine. Не хватает isolated runtime/loader, trust administration UI/root enrollment ceremony и production trust governance.
- **System Modules / Patches / Overlays:** PARTIAL prototype. Есть отдельные manifest types, signature/digest gates, declarative reversible patches, extension-point preconditions, deterministic overlays, dependency/conflict checks, Safe Mode, rollback and persistent recovery. Добавлены отдельный .bsm ZIP parser, Ed25519 signature envelope, archive preview, confirmed-install backend, offline CLI signer и HMAC-sealed Publisher Trust Store. Не хватает production installer UI/loader, trust admin/root enrollment governance, filesystem mounts и изолированного module runtime.
- **Durable migrations:** PARTIAL runnable implementation. IndexedDB strict transactions, HMAC-signed pre-migration snapshots, deterministic N→N+1 steps, journal resume, stale rollback denial and durable cross-instance leases. HMAC-linked append-only Kernel audit journal is also implemented. Не хватает hardware-backed master key/KDF, Merkle seal, audit retention/rotation and automated browser crash/fault suite.
- **Статус:** это работающий прототип с тестами, не production Kernel и не завершённый installer/trust stack. Подробности и критерии: `../architecture/spec.md`, §§39–40.


## P3.1 — RTOS Worker/WASM runtime: partially implemented

- **Реализовано:** отдельный Worker + WASM instance на активный Router path; ABI с единственным kernel.ipc import; memory pages sized from route payload budget (up to four 64 KiB pages); 128 KiB default IPC envelope with smaller route-specific budgets; сериализация typed arrays/ArrayBuffer/undefined/BigInt; boot/call watchdog; HMAC Threadgen cache; session-bound capability checks; staged candidate generations; atomic router/worker switch; rollback при Worker boot failure; in-flight drain.
- **Проверено:** Node tests для line/map/network routes, cross-session isolation, watchdog, typed-array wire format, failed generation rollback; manual Chrome E2E для ui.design с состоянием Worker ready и фактическим результатом Kernel handler.
- **Не реализовано:** перевод пользовательской graph handler логики в WASM bytecode (сейчас WASM module — bounded dispatch trampoline, handler выполняется в Kernel supervisor JS); deterministic scheduler/priority; CPU instruction accounting; state migration/reconnect; process-grade isolation. bypass и non-stateless state policies отклоняются до реализации.
- **Статус:** §38 остаётся PARTIAL. Нельзя трактовать наличие Worker/WASM dispatcher как завершённую production RTOS или как полную компиляцию VisualGraph в WASM.


## P3.2 — Kernel Nucleus / Module Manager: partially implemented

- Persistent registry uses the shared Durable State Store; recovery revalidates package digest/signature and quarantines corrupt or dependency-cyclic records.
- `.bap` package files and app registry are persisted atomically; HMAC-sealed permission grants survive restart, are scoped to installed apps/requested capabilities, and are removed durably on revoke/uninstall. System-only management permissions are not app-requestable.
- Module Bus validates export/method allowlists, per-method capabilities and bounded payloads; lifecycle includes staged install/update, health check, drain, rollback and watchdog.
- Default signature verifier denies and default loader returns ENOSYS. No untrusted package can become executable merely by writing a descriptor into storage.
- Remaining: real isolated module loader/runtime, publisher trust administration UI/root enrollment governance/offline recovery and filesystem-backed module mounts.

## P3.3 — System Extensions: partially implemented

- Persistent registry and recovery for System Modules, declarative Patches and resource Overlays; digest/signature verification, target preconditions, dependency/conflict checks, Safe Mode and rollback.
- Separate .bsm package format, bounded ZIP parser, Ed25519 signature envelope, archive preview, explicit-confirmation install backend and offline CLI signer are implemented. HMAC-sealed publisher trust records support usage-scoped enroll/revoke/rotate/list and both .bap/.bsm verification consume the trust registry. No production installer UI, trust administration UI/root enrollment ceremony, arbitrary filesystem patching or code injection is provided. Patches remain restricted to registered extension points and reversible declarative operations.

## P3.4 — Durable State and Migrations: partially implemented

- IndexedDB records use atomic read/write transactions with strict durability; protected HMAC keys are non-extractable CryptoKeys in a separate store. Cross-runtime leases use random fencing tokens and transactional acquire/renew/release.
- Migration runner verifies signed descriptors/source digest, replays steps to check determinism, snapshots the root before migration, commits each step with journal progress, resumes after interruption and rejects stale rollback.
- In-memory adapter is a non-persistent fallback only. Automated Chrome smoke now exercises IndexedDB persistence across page reload, cross-instance lease contention, migration rollback, signed `.bap` recovery, grant restore/revoke and uninstall. Full multi-tab crash/fault-injection coverage remains open.
- User-scoped filesystem records persist through IndexedDB and HMAC recovery; FIFO queues and FDs remain volatile. App+user-FS fencing serializes operations against package updates and grant changes. The HMAC-linked append-only audit journal is implemented; hardware-backed master key, Argon2id/KDF, Merkle seal and retention/compaction policy are not.

## P1.1 — User-scoped filesystem: browser-backed implementation

- core.fs now provides app-relative Kernel filesystem operations; app code cannot supply /users/<uid>/... physical paths.
- Own app-data access follows the authenticated package identity. Kernel rechecks session identity, namespace and path on every operation.
- IndexedDB records contain SHA-256 file content digests and HMAC-sealed metadata; recovery validates UID/app/path/key, installed package, quota and integrity; corrupt/orphaned records are quarantined.
- Atomic rename covers files and directory trees; directory metadata, symlinks and FIFO node metadata persist. FIFO queue/open FDs are ephemeral on restart.
- Browser smoke verifies file+directory+symlink+FIFO recovery across Page.reload, fsync persistent=true, grant restore/revoke and filesystem cleanup on uninstall.
- Not a native POSIX VFS mount. App+user-FS cross-runtime fencing and grant refresh are implemented and covered by tests. Remaining: crash injection during every mutation, native permission bits/ACL and an actual host filesystem adapter.


### 12. Память и выгрузка модулей в браузере имеют ограничения ESM

- **Статус:** PARTIAL — bounded source LRU, idle prewarm, per-entry lazy dependency closure, memory-budget checks and pressure eviction are implemented for signed system BAPs and ordinary installed BAPs.
- **Ограничение:** browsers do not expose a standard API to unload an already imported ESM module from a live document realm. Eviction revokes temporary Blob URLs and releases retained source strings, but the module namespace may remain in the browser's module map until the realm is destroyed. Active service/UI leases stay pinned until their lifecycle ends.
- **Ограничение измерения:** `performance.memory` is Chromium-specific; `navigator.deviceMemory` is a coarse physical-memory tier, not a live free-RAM counter. On browsers with no usable signal, idle prewarming is disabled and demand loading remains functional. Memory-pressure events are advisory and not uniformly dispatched by browsers.
- **Остаток:** a Worker-per-system-app runtime would provide a stronger unload boundary than same-realm ESM. Browser apps still share the renderer process; batching accounting IPC reduces overhead but does not make iframe JS preemptible or provide native per-process RAM reclamation.


### 13. VisualGraph compiler scheduling and anchored Design surfaces

- **Статус:** IMPLEMENTED prototype — Visual Router route partitioning now builds node-to-route membership and edge buckets in one pass (`O(V + E + R)` before route-plan materialization). The browser compiles both VisualGraph and route execution plans in a disposable module Dedicated Worker; the source UI renderer remains responsive while the Worker runs. Node/test or Worker-unavailable environments use the same deterministic synchronous compiler.
- **Проверено:** browser Chrome 152 compiled a 20,000-node / 19,999-edge graph through `graph-compiler-worker.js` in approximately 592 ms while 26 animation frames continued to run. The regression suite checks 20,000-node same-route edge partitioning and an empty registered route.
- **Ограничения:** the input graph is structured-cloned to the Worker, which still incurs serialization/memory cost on the renderer thread. There is no incremental/delta compilation, compile cancellation or plan reuse by graph-content hash yet. When browser module Workers are unavailable or blocked, the synchronous compatibility path can still block the renderer for a sufficiently large graph.
- **Anchored confirmation surfaces — IMPLEMENTED prototype:** `ui.design` exposes `AnchoredDialog` and anchorable semantic `Button` components. System Design owns anchor geometry, viewport clamping, app-content scroll restoration, focus/dismissal and shared-element open/close motion. Installer declares content and action IDs only; it does not create or position modal DOM.
- **Проверено:** Chrome 152 first-boot, Installer launch, actual move-confirmation render from the matching button anchor, focus inside the alert dialog, completed morph, Cancel and reverse morph/cleanup; no runtime exceptions. Installer window remains the clipping boundary for the anchored surface.
- **Ограничения:** the transition uses browser DOM/WAAPI in the trusted UI renderer, not a native compositor primitive. It honors reduced-motion for the CSS backdrop but still relies on runtime animation APIs for the shared-element morph; environments without Web Animations fall back to a visible non-morphing semantic dialog.

## P1.5 — VFS data visibility, DOM/VDOM durability and offline runtime (2026-12-14)

### 14. Source DOM and live VDOM were not durable

- **Статус:** FIX IMPLEMENTED IN WORKING BRANCH; browser reload/E2E confirmation remains required.
- **Root cause:** `DomVdomBridge` staged only a flat one-element descriptor under `/tmp/dom`, while Kernel `vdomCommit` wrote the live descriptor only into the volatile `#files` Map. The operation did not persist a source/original tree or full package identity and was lost when Kernel was reconstructed. The API also could not represent a complete keyed semantic tree or all compositor mutation categories.
- **Target layout:** `/dom/<userUid>/<distribution>/<ownerUid>/<appId>/<nodeId>.json` is the published source semantic tree; `/tmp/vdom/...` is the durable current VDOM checkpoint with revision; `/vdom/nodes/...` is the active index. Browser DOM Node objects and JS listeners are not serialized; Host Compositor reconstructs DOM from the verified semantic tree.
- **Implementation in branch:** source/live/index records are committed atomically through the existing HMAC/SHA-256 system-FS overlay and a fenced lease. `core.vdom.patch` provides bounded insert/remove/replace/move, text, attribute, event, key and children changes. Revision compare-and-swap rejects stale patches with ESTALE. Patches modify the live tree but do not overwrite source DOM.
- **Verification:** integration coverage exercises all patch classes, immutable source DOM, stale revision refusal and Kernel reconstruction. Browser IndexedDB page-reload/close-reopen coverage must still be run before this item is considered production-verified.

### 15. Baklava Files reported USER while running with Root authority

- **Статус:** FIX IMPLEMENTED IN WORKING BRANCH; signed BAP rebuild and browser verification required.
- **Root cause:** the header contained a literal `VFS / USER` label; it did not read Kernel authority. The label therefore contradicted the authenticated Root session even when `files.system.write` was effectively granted.
- **Implementation in branch:** the header now derives `VFS / ROOT` versus `VFS / USER` from the Kernel-backed effective Root filesystem grant. The `docs/development/repository-map.md` and this debt entry record the screenshot finding. The app package must be rebuilt as a new immutable signed release; an already installed old BAP will not change merely because its source file changed.

### 16. Offline runtime cache was opportunistic rather than complete

- **Статус:** DETERMINISTIC PRE-CACHE IMPLEMENTED IN WORKING BRANCH; browser airplane-mode boot smoke remains required.
- **Root cause:** Service Worker registration ran in the background and network-first caching only retained modules that happened to be requested. The static shell's module-loader version also did not match the currently imported version.
- **Implementation in branch:** `build-offline-assets.mjs` generates a deterministic manifest from runtime, modules, web and vendor; Service Worker pre-caches the shell and manifest assets in bounded batches. A content-hash build ID selects a new cache generation whenever any precached byte changes. Runtime scripts use cache-first across Worker contexts; entry HTML and package repository/system catalogues remain network-first. The classic loader waits for the updated Worker to activate after the precache and for the page to become controlled before importing the runtime graph. Version query parameters share one cache key. Signed BAP archives remain in the separate verified Durable Package Cache and are not duplicated in Cache Storage. A completed signed system image must boot without repository/archive fetches (§62).
- **Remaining boundary:** a fresh browser profile with no previously saved shell, scripts or signed package image cannot boot without network; the offline guarantee begins after one successful online install/provisioning and successful Service Worker activation. Real browser offline boot still needs an automated smoke proof.


### 17. Runtime module requests repeated across isolated Worker contexts

- Status: FIX IMPLEMENTED IN WORKING BRANCH; real-browser Network-panel confirmation remains required.
- Observed trace: the supplied GitHub Pages trace contained 308 requests for 201 exact URLs (107 repeated requests). application-capability-lockdown.js appeared 14 times, worker-compositor-rpc.js 13 times, process-worker-runtime.js 12 times, rtos-wire-format.js 10 times and rtos-thread-worker.js 9 times.
- Root cause: the Service Worker previously used unconditional network-first / fetch(..., { cache: \"no-cache\" }) before looking in Cache Storage. A later trace also showed repeated RTOS entrypoint requests when graph publication recreated every active route Worker, even when that route's handler/path had not changed.
- New observation: the follow-up GitHub Pages capture contained 363 requests for 200 exact URLs; rtos-thread-worker.js?v=0.9.2 appeared 52 times and rtos-wire-format.js?v=0.9.11 53 times. RtosRouterRuntime.prepareGeneration() had staged a replacement Worker for every retained active route on each graph publication.
- Implementation in branch: runtime static assets are served cache-first with a shared version-normalized key. Runtime build hash changes create a new precache generation; the loader waits for the updated Service Worker to activate and claim the page before loading the module graph. Entry documents and package catalogues stay network-first; .bap archives remain outside Cache Storage. Active route Workers are now reused across graph generations even while they have in-flight IPC: only the generation-bound WASM module is staged and atomically swapped in the existing Worker. Existing IPC remains bound to its captured generation, new dispatches wait for the stage commit/rollback, and the graph-retention lease is transferred without releasing the old graph too early.
- Verification: Service Worker regression test makes 14 requests to the same module URL with different v values and confirms only one network fetch. RTOS generation tests prove unchanged routes retain the same Worker IDs across publication, staging is bounded, rollback works, and busy workers drain safely; 31/31 RTOS tests pass. A fresh Chrome/DevTools capture and airplane-mode browser smoke are still required to verify deployed GitHub Pages traffic.
\n## P2.1 — Repository organization audit (2026-12-14)

- **Статус:** first domain reorganization implemented; import/build/test audit recorded in `docs/development/repository-map.md`.
- DOM/VDOM bridge, Host Compositor and Worker Compositor RPC were moved under `prototype/modules/dom/`. `prototype/modules/priv-app-stubs.js` was removed after no active imports or references were found.
- The active tree has no current root-level standalone shell, `src/` or `dist/` architecture to revive. Versioned signed BAP releases are immutable deployable artifacts and must not be deleted as stale build output. Local `.worktrees/` content is not canonical repository data and was deliberately left untouched.
- Remaining module-level moves require a complete check of static/dynamic imports, BAP dependency collection, tests, service-worker manifest and docs; no additional files are deleted on filename heuristics alone.
