## 2026-12-15 — Root VFS legacy data projection and mount cleanup

### Fixed
- Root directory projection now includes legacy `user-file-v1` records for home and package-data trees instead of showing the containing directories as empty until the owning app first opens them. Each record is checked for its full package identity, inline byte length, SHA-256, HMAC seal and canonical durable key before its path becomes visible; normal owner access still performs the fenced migration to blob-backed `user-file-v2`.
- Removed the obsolete global `/apps` mount. Installed package trees remain at `/system/apps/<appId>/` and `/users/<uid>/apps/<appId>/`; the corrected scoped data path includes distribution and owner UID, and the legacy `/apps` and `/priv-app` package namespaces are documented as non-mounts.
- Added Root filesystem regression coverage for legacy System-package data projection, visibility of the parent `data/` directory, file read and v1-to-v2 migration. Root mount tests now assert that `/apps` is absent.

### Verification
- Full repository `npm test`: **755/755 passed** across **95 test files**. Focused Root/user filesystem suite: **17/17 passed**.
- `npm run check`: **passed**. `git diff --check`: **passed**.
- The standard `npm run verify:packages` wrapper initially aborted with exit **134** under the host's default thread pressure. Re-running `node tools/verify-bap-packages.mjs` with single-CPU affinity and `UV_THREADPOOL_SIZE=1` verified **70/70 Ed25519-signed BAP archives**.
- Browser smoke and page screenshots remain blocked on this host: Chromium cannot create a thread (`pthread_create EAGAIN`) and Firefox headless exits **11** before producing an image. No desktop screenshot was used.

## 2026-12-15 — Root-writable installed package projection

### Fixed
- Removed the unconditional read-only denial that ran before Root authorization for `/system/apps/<appId>/` and `/users/<ownerUid>/apps/<appId>/`.
- Added a persistent, Kernel-authenticated copy-on-write overlay for installed package paths. Root file writes/creation, unlink and file rename are reflected by Root VFS projection and runtime package reads, while original publisher-signed content-addressed BAP blobs remain immutable.
- Kept package trust and authority metadata sealed: local overrides do not alter package identity, signer, distribution, requested capabilities, grants or privilege level. Non-Root write boundaries remain unchanged.
- App Manager inventory now exposes `locallyModified` and `localOverrideCount`; System Installer visibly marks Root-modified packages separately from their signed base image.
- Root package overlay entries are removed atomically with package uninstall so a later reinstall of the same app ID cannot inherit stale Root modifications.
- User/System distribution moves now rebase and HMAC-reseal Root overlay records under the target canonical path in the same fenced transaction; modified modules, Root-created files and tombstones remain part of the installed projection.
- Bumped the signed System App Manager package to **0.2.10** and Installer to **0.2.17**, ensuring installations see code changes as new releases instead of same-version archive replacement.
- Updated SPEC §65 and the first-party app filesystem contract to distinguish immutable signed base blobs from the Root-writable installed VFS projection and its inventory trust indicator.

### Verification
- Root filesystem regression suite: **17/17 passed**, including System and User package edits, new files, file rename/unlink, directory listing, runtime module reads, durable Kernel reconstruction and tombstone recovery.
- Package distribution relocation suite: **7/7 passed**, including User/System overlay rebase and HMAC reseal.
- Installer UI suite: **12/12 passed**, including App Manager inventory and the visible Root-modified marker. System BAP bootstrap suite: **8/8 passed**.
- Final full repository `npm test`: **passed** (exit code 0). `npm run check`: **passed**. `git diff --check`: **passed**.
- `npm run build` rebuilt App Manager **0.2.10** and Installer **0.2.17**, updated the signed package indexes and verified **70/70 Ed25519-signed BAP archives**.

## 2026-12-14 — complete site-origin Reset

### Fixed
- Renamed the signed `com.system.root` recovery application and destructive action to **Reset**; the action identifier is `reset`.
- Expanded reset from Kernel durable-state and package-cache cleanup to all browser-managed site-origin stores: Local/Session Storage, every enumerable IndexedDB database, Cache Storage, Service Worker registrations, OPFS entries and accessible cookies. Cleanup is fail-closed; a blocked or failed store prevents the reboot.
- After successful cleanup, immediately replace the current URL with a cache-busted site entry URL and start clean first-boot provisioning. Deployment-hosted files and signed base-image sources remain trusted bootstrap inputs and are fetched again.
- Added targeted tests for origin cleanup, blocked IndexedDB and immediate cache-busted navigation; added a signed Reset package catalogue regression assertion.

### Verification
- Origin reset regression tests: **3/3 passed**, including blocked IndexedDB and immediate cache-busted navigation.
- `npm run check` passed; System BAP bootstrap suite: **8/8 passed**; Root/System authorization suite: **4/4 passed**.
- `npm run build:system` rebuilt and signed `com.system.root` **0.1.1**; `npm run verify:packages` verified **67/67 Ed25519-signed BAP archives**; `git diff --check` passed.

## 2026-12-13 — hierarchical CPU reservations and soft Worker scheduling

### Fixed
- Replaced ancestor CPU-usage summation with partitioned reservations. Each child receives an explicit/default CPU slice from its budget parent; the parent retains only its unreserved remainder. A child's measured execution never consumes its parent's or sibling's CPU usage a second time. Grandchildren reserve from their own parent allocation. The resource-budget parent is tracked separately from lifecycle parentage so `startIndependent()` cannot escape its caller's budget.
- Applied the same CPU reservation path to Normal, Privileged and Root processes. Root no longer bypasses a parent container's allocated slice.
- Separated `beginCpuWork`/`finishCpuWork` wall-clock work tickets from CPU accounting. Router, IPC, I/O and Animation waits no longer appear as CPU consumption.
- Removed quota-triggered process/Worker termination. Dedicated Worker callbacks use a private START/GRANT/END scheduler handshake: an over-budget callback may finish, while the next callback waits for the PID's next CPU window. PID, Worker state, session and parent/child relationship remain intact.
- Kept app-window iframe accounting explicitly post-callback-only because iframe JavaScript shares the renderer main thread and cannot be preempted by a separate Kernel timer.
- Made RTOS Worker disposal await Node's asynchronous thread termination; test cleanup now drains workers before subsequent test files allocate more native threads. The stale multi-route publication test uses a deterministic mock because it verifies supervisor atomicity, not WASM execution.
- Moved Root Console Root-mode source execution out of the renderer main thread into a Kernel-managed child Dedicated Worker. Its CPU slice is reserved from the Root Console parent allocation; it cannot add quota above its container.
- Added a bounded reverse Core RPC for the Root command Worker. It receives public Core modules only; process/session management and nested unmanaged Worker creation are not exposed. The System BAP now ships a signed Worker entry and Root Console version `0.2.6`.
- Root Console now treats any child PID exit before `ROOT_CONSOLE_RESULT` as `EWORKER`, including exit code 0; the result is audited immediately and both message/signal subscriptions are detached without waiting for the 120-second command watchdog.
- Stabilized `npm test` at both repository and prototype roots by invoking each test file in its own isolated Node test-runner process. The previous single multi-file runner could remain indefinitely pending on the first test file in this environment despite that file passing independently; the per-file runner completes the full suite and preserves fail-fast behavior.
- Added the mandatory Git commit completion rule to SPEC §26: validated logical changes must be committed with their tests, documentation and versioned artifacts, while push remains governed by the release workflow or explicit request.
- Added the dangerous `ui.dialog.fullscreen` permission to Permission Center's own signed manifest and UI catalogue so its ordinary-permission inventory matches the canonical permission catalogue; rebuilt Permission Center as `1.0.10`.
- Fixed Permissions UI to close opaque UX popup handles through `core.ux.closePopup(handle)` before re-rendering the refreshed application permissions view; advanced the signed Permissions system BAP to `0.2.11`.

### Verification
- Process Manager regression suite: **16/16 passed**, including nested Root reservations, sibling independence, reservation return on exit, no ECPU termination and Worker resume after CPU-window renewal.
- Root/System authorization and Root Console audit/Worker-boundary suite: **4/4 passed**; Root Console UI and signed Worker package integration: **15/15 passed**.
- RTOS Router regression suite: **31/31 passed**. Full prototype test suite: **733/733 passed**, including process hierarchy, soft CPU throttling, Root Console isolation and Worker cleanup.
- `npm run check` passed; `npm run verify:packages` verified **65/65** Ed25519-signed BAP archives.

## 2026-12-13 — system services no longer fail on an undefined documentRef

### Fixed
- Fixed the common Desktop service-start context: it referenced an undeclared `documentRef` while constructing the argument object passed to every system service. Because that object was evaluated before any service export ran, Localization, Animation, Defaults, Design and Permissions all failed with the same `ReferenceError`.
- The service context is now assembled without browser-only extras. The Animation host bridge is created only for `com.system.animation` and uses `document.defaultView` for `requestAnimationFrame`, cancellation and `prefers-reduced-motion`; unrelated services never evaluate or receive that capability.
- Advanced the Desktop runtime cache key to `0.9.98` and added a regression check for the undefined-reference path and service-specific host injection.

### Verification
- Focused boot/service/runtime regression suite: **35/35 passed**; `npm --prefix prototype run check` and `git diff --check` passed.

## 2026-12-12 — Installer navigation through optional UX screen state

### Fixed
- Installer no longer calls `startActivity()` when switching among Manager, Store and Details. These surfaces are nested UX `single` layouts inside one `createScreenSequence()` container and the current Activity/window. Navigation atomically updates `activeScreen` and its `data` payload, then renders into that screen’s UX slot; Details receives the selected `packageId` through state.
- UX sequence state remains opt-in: apps may use one semantic render tree or their own Activity navigation. Sequence descriptors accept Activity, nested layout and divider nodes, horizontal/vertical ordering, active/all modes, named layout slots and validated state updates. `active` mounts only the selected Activity; `all` is capped at four simultaneous Activity surfaces per process.
- Screen transitions now create tracks through the independent Animation application and attach `animationId` metadata to the semantic render tree. The Animation Service publishes tick values; Design applies only trusted numeric values in its post-render compositor/RenderObject path. UX does not imperatively write animation frames to DOM styles.
- Advanced the signed Application Installer BAP to `0.2.16` and UX Service BAP to `0.1.8`.

### Verification
- Focused Activity/UX/Installer/Animation/Design pipeline suite: **86/86 passed**. JavaScript syntax checks and `git diff --check` passed.
- `npm --prefix prototype run check` passed. `npm --prefix prototype run build:system` regenerated the system/repository catalogues (19 system packages / 27 repository entries); `npm --prefix prototype run verify:packages` verified all **65 Ed25519-signed BAP archives**.

## 2026-12-12 — UX Activity screens and standalone Animation Service

### Added
- Added the separately signed `com.system.animation` system app and `system.animation` Router endpoint. The Animation Service owns process-scoped tracks, bounded tween/spring physics, persistent geometry/velocity variables, reduced-motion handling, per-tick snapshots and cleanup; Core only exposes a replaceable API facade.
- Added Animation API methods `create/update/read/readAll/remove` and `onFrame(callback)`. The Design compositor requests compact Animation Service tick metadata after Renderer + Compositor Add and before Display Effects; Design keeps the large RenderObject local, strips app-authored lookalike values, applies trusted animation values to matched semantic nodes and renders bounded geometry before Display Effects.
- Added UX `embedBackgroundScreen(slot, intent)` with same-package manifest validation (`screen`, `background`, `exported`, `embeddable`, `embeddableTo`), `createScreenSequence()` for active/all sibling Activity screens with typed state, rollback and Design/Animation transitions, and `createFab()` using Design motion profiles plus Animation physics tracks.

### Fixed
- `singleTask` navigation initiated by a live Activity now pushes into the existing Window Activity stack instead of creating another top-level window. Installer continues to call `core.activities.startActivity()`; no local screen router or DOM-only Activity switching is used. Independent desktop launches retain singleton-window behavior.
- Installer BAP is rebuilt as `0.2.15` with the Activity Manager navigation path; Design BAP is rebuilt as `0.2.8` with screen motion profiles.
- Animation frame leases are process-bound and release all tracks on Activity disposal. Design rerenders only surfaces belonging to processes whose animation variables ticked.

### Verification
- Added regression tests for same-window `singleTask`, background-screen allowlist, FAB/Design motion profile, tween and spring tick values, velocity-preserving retargeting, process isolation, compositor metadata and Animation Service lifecycle.
- Focused changed-area suite: 132/132 tests passed. `npm --prefix prototype run check` passed. `npm --prefix prototype run build:system` generated 19 signed system BAPs and 27 repository catalogue entries. `npm --prefix prototype run verify:packages` verified all 65 Ed25519-signed BAP archives. `git diff --check` passed.

## 2026-12-12 — Package URLs under GitHub Pages project-site paths

### Fixed
- Starter Files and Tone Player packages now resolve below the deployment base at `prototype/packages/releases/`; first-run provisioning no longer requests origin-root `/packages/releases/...` URLs.
- System package bootstrap fetches `prototype/packages/repository/index.json` relative to the application base. System and user BAP links in generated catalogues are relative to their catalogue document, and URL validation constrains them to the same-origin `prototype/packages/{system,releases}/` directories.
- System Installer resolves its repository from the embedding page's deployment base, validates catalogue package paths within the package root, and remains signature-enforcing. Its signed BAP was advanced to `0.2.14`.
- Updated system/repository catalogues, both package builders, system-image package descriptors and developer documentation.

### Verification
- Project-site integration coverage now exercises all 18 signed system BAP downloads and both starter BAP downloads below `/Baklava/`.
- Focused package/Installer regression tests: 55/55 passed; JavaScript syntax check passed; all 63 BAP signatures verified; `git diff --check` passed.

## 2026-12-12 — GitHub Pages project-site path support

### Fixed
- Changed the root entrypoint and favicon references to deployment-relative URLs so the same repository works at the origin root and under a project path such as `/Baklava/`.
- Derived Service Worker registration URL and scope from the classic loader location; the worker now pre-caches assets relative to its registration scope and only handles same-origin requests inside that scope.
- Advanced the static-cache generation to v2 so root-scoped cache entries from the previous deployment are not reused by the project-site worker.

### Verification
- Added regression coverage for root deployment and a repository project-site subpath, including scope isolation and base-relative shell precaching. `npm --prefix prototype run check`, focused module-loader/Service Worker tests (11/11), and `git diff --check` passed.

## 2026-12-11 — Canonical specification and documentation reconciliation

- Merged the Phase 6 addendum into `docs/architecture/spec.md`; removed the second active `docs/architecture/SPEC.md` so there is one normative specification.
- Reorganized section numbering and generated a complete linked contents index; retained the detailed acceptance criteria, package/security contracts, RTOS budgets, lazy loading, degraded boot, UX and document-broker requirements.
- Reconciled documented RTOS defaults (128 KiB, route-specific smaller limits, 261,120-byte hard ceiling), offline completed-image boot policy, Ed25519 package signatures, app-window-only `input.events` baseline grant and the invariant browser iframe sandbox across all Kernel security profiles against implementation/tests.
- Updated README, documentation index, runtime guide, API contract, first-party app notes and compliance status to remove stale/contradictory references.
- Fixed the application RPC schema for `process.spawn` and `process.startIndependent`: the public descriptor's required field is `entryPath`, matching package-relative resolution and the Kernel's private Blob URL creation. Added a regression test for both methods.
- Corrected Permissions Center EN/RU System-profile explanations: the Kernel profile does not remove ordinary BAP iframe/CSP isolation; only verified signed base-image `system.uiExport` packages use the separate trusted Desktop Host mount. Advanced the signed Permissions BAP to `0.2.10`.
- The monolithic `prototype/web/index.html` refactor is tracked separately in GitHub issue #1; it is intentionally not duplicated in the technical-debt Markdown file.

## 2026-12-11 — Maintainability cleanup

- Consolidated four copies of the cycle-safe `deepFreeze` helper into `prototype/modules/deep-freeze.js`; graph compilation and migration now share one implementation.
- Consolidated four identical Router in-flight generation-release blocks into `KernelRouter.#releaseGraph()`.
- Removed the unreferenced 190-line experimental `prototype/modules/installer-view.js`. Repository-wide reference search found no importer or call site; the active Installer is `prototype/priv-app/com.system.installer/`.
- Added regression coverage for nested/shared references and cyclic objects in the shared immutable-data helper. No tests were removed or skipped; intentional fail-closed prototype stubs remain explicit.
- Verification: `npm run check`, `npm run build`, and `npm run verify` passed; 701/701 tests and 63/63 BAP signatures are valid. Browser/CDP smoke was not run because no Chrome DevTools listener was available on port 9226.

## 2026-12-11 — Repository layout (refactor)

- Centralized project documentation under `docs/`, grouped into architecture, status and development references.
- Moved the browser entrypoint and public assets into `prototype/web/`; the development server still serves `web/index.html` at `/` and `/index.html`.
- Moved boot and desktop entry modules into `prototype/runtime/` and updated imports and test references.
- Consolidated signed system packages, ordinary app releases and repository indexes under `prototype/packages/`; updated catalogue URLs, package builders, signature verification, installer allowlists and boot validation.
- Kept `modules/`, `priv-app/` and `test-apps/` as distinct source/security boundaries; BAP archive-internal paths and signed application source layouts were not flattened or merged.
- Verification: `npm run build` verified 63 signed BAP archives; `npm test` passed 698/698; HTTP route smoke verified `/`, `/index.html`, runtime, web assets, vendor, catalogue and representative system/user BAP URLs.

## 2026-12-10 — инкрементальная сборка и единая структура репозитория

### Added
- Добавлен `tools/build-apps.mjs`: обнаруживает изменения в `test-apps/`, сохраняет неизменяемость опубликованных версий, автоматически повышает patch при изменении исходников без bump версии, подписывает Ed25519 и проверяет архив после записи.
- Добавлены `tools/build-all.mjs` и `tools/verify-bap-packages.mjs`; команда `build` запускает обе стадии и завершается только после проверки всех подписей. Команды npm `build`, `build:apps`, `build:system` и `verify:packages` доступны из корня проекта.
- Системный BAP builder теперь находит корень относительно собственного файла, выполняет атомарную запись и не меняет неизменённые пакеты/каталоги.

### Changed
- `prototype/` — единственный активный runtime. Корневые команды разработки делегируют ему; README и §72 `docs/architecture/spec.md` описывают каноническое дерево.
- Старый standalone shell, его `src/`, `dist/`, `tools/`, исторические snapshots и локальные debug artifacts удалены после полной резервной копии вне репозитория.

### Verification
- Ordinary app builder: 8/8 приложений совпали с актуальными подписанными релизами и были пропущены.
- System builder: 18/18 системных BAP и оба индекса неизменны.
- Isolated build smoke test: изменённый Tone Player получил новую patch-версию, подписанный архив собран и проверен.
- `verify:packages`: 63 подписанных BAP успешно проверены.

## Unreleased — восстановление высоты интерфейса приложений

### Fixed
- Sandbox теперь задаёт `height: 100%` корневому `#baklava-app-root`, а не только `min-height`. Дочерние UX layout с `height: 100%` получают фактическую высоту окна и не схлопываются в невидимую область.
- Обновлены cache keys Application Sandbox и Desktop.
- Добавлена регрессия на определённую высоту корневого контейнера.

### Verification
- Application Sandbox / RTOS Router focused tests — 55/55 passed.
- `npm run verify:browser --prefix prototype` — 698/698 tests passed; migration, rasterization, Activity and Files/editor browser smoke tests passed with zero runtime exceptions.
- Chromium narrow-window regression: Files UX layout and shell both occupy the full 269 px iframe height instead of collapsing to 0 px.

## Unreleased — диагностика сбоев RTOS Worker

### Fixed
- RTOS Router больше не сводит непрозрачный `Worker error` к одной общей строке: в сообщение об ошибке передаются маршрут, URL скрипта и строка/столбец из браузерного `ErrorEvent`. Ошибки по-прежнему завершают неисправный поток; fail-closed поведение не ослаблено.
- Добавлена регрессия для браузерного Worker `error` event без `event.error` и `event.message`.
- Обновлены cache keys RTOS Router, Bootstrap и Desktop.

### Verification
- RTOS Router и Application Sandbox — 55/55 passed.
- `npm test --prefix prototype` — 698/698 passed.
- `npm run check --prefix prototype` и `git diff --check` — passed.

## Unreleased — восстановление загрузки системных пакетов

### Fixed
- System Package Runtime теперь запрашивает инвентарь и исходники строго из глобального `system/system` namespace, не полагаясь на неявное разрешение совпадающих идентификаторов пакетов.
- Обновлены cache keys Kernel, Bootstrap и Desktop: браузер больше не сможет повторно использовать старый Kernel facade после изменений системного package API.
- Добавлена регрессия, проверяющая точную область чтения системных пакетов.

### Verification
- `node --test prototype/tests/system-package-runtime.test.js` — 11/11 passed.
- `npm run check --prefix prototype` — passed.
- `git diff --check` — passed.

## Unreleased — Files privileged-root navigation visibility

### Fixed
- Passed the Kernel-derived `isPrivApp` bit as informational immutable metadata in the sandbox Activity mount session. It does not grant capabilities or alter Kernel authorization.
- Baklava Files now hides the absolute VFS `/` navigation entry for Normal-profile sessions. Privileged and Root profiles retain the System location; `files.system.read` and Root write checks remain enforced by the Kernel.
- Rebuilt and signed Baklava Files as 1.0.16 and updated the ordinary repository and starter-app update descriptor.

### Verification
- `npm run check --prefix prototype`
- Application sandbox, Files, starter provisioning, user filesystem and UX service tests — 55/55 passed.
- `node prototype/tools/file-manager-browser-smoke.mjs` — passed; embedded editor, document commit, Root system editing and stale-session handling verified.

## Unreleased — Activity intent propagation to mounted screens

### Fixed
- Fixed WindowManager dropping validated Activity `args` before calling the registered mount callback. Both first-window launch and `pushActivity` now pass the exact argument object to the Activity mount context, preserving `intent.data` such as the selected package ID.
- Added a regression covering the main Activity launch and a pushed details Activity; the latter verifies that `packageId` reaches its mount callback.

### Verification
- Installer UI, Activity Manager and WindowManager tests: 35/35 passed.
- `node --test --test-concurrency=1 prototype/tests/*.test.js` — 687/687 passed.
- The first default-parallel run exposed two transient failures in unrelated test files; both files passed independently and the complete sequential run passed.

## Unreleased — System Router registration race and direct package privilege controls

### Fixed
- Serialized Kernel Router route-table mutations from snapshot through generation publication. Concurrent service/provider registrations can no longer overwrite one another's handlers; VisualGraph restore/commit and route replacement/detach use the same publication queue. Attach/replace operations recheck their capability while holding the queue immediately before publishing.
- Added regression coverage that starts several signed system providers concurrently and verifies every route remains registered and dispatchable. This prevents transient `No handler attached` failures in Window Manager and Localization routes during system startup.
- Added a direct Normal / Privileged / Root selector to each eligible installed User-app card in Application Installer. It invokes the dedicated App Manager `security-profile` action without requiring a selected package file, reinstall or private-data migration.
- Privilege increases and entry into Elevated/Root require an anchored confirmation attached to the selector. Root-to-Privileged, Root-to-Normal and Privileged-to-Normal downgrades apply directly.
- Kernel security-profile transactions now require confirmation for an increase in privilege or entry into an elevated execution profile, rather than blocking a downgrade merely because its destination remains Elevated.
- Rebuilt and re-signed Application Installer as 0.2.13 and refreshed system/repository catalogues. Existing durable images at 0.2.12 will pick up the newer signed package during the next version-aware system package reconciliation.

### Verification
- Router/Installer/profile/UI/BAP bootstrap focused suites passed.
- `node --test --test-concurrency=1 prototype/tests/*.test.js` — 695/695 passed.
- `npm run check --prefix prototype` and `git diff --check` passed.

## Unreleased — RTOS render payload optimization and bounded large-ui transport

### Implemented
- Raised the default RTOS Worker/WASM envelope from 32 KiB to 128 KiB. Compiled WASM memory is sized from signed route ABI metadata (up to four fixed 64 KiB pages; 261,120-byte maximum payload with a 1 KiB reserved offset); changed compiler ABI/version forces Threadgen rebuild.
- Added a lossless semantic render transport optimizer before `ui.design`: identical subtrees are interned, repeated component/property shapes share templates, and each instance sends only its changed properties and child references. The optimizer measures the encoded representation and keeps the original tree when the compact form is not smaller enough.
- Design Service expands the compact payload before running the actual VisualGraph Renderer. Component order, properties, children and interaction semantics are preserved.
- Added a bounded, call/thread/generation-bound supervisor request reference for `ui.design` trees that still exceed 128 KiB after compression. The original payload stays outside WASM memory (8 MiB per call / 64 MiB aggregate); other oversized request routes remain fail-closed. Request memory releases on success, error, abort, timeout and Worker teardown.
- Added viewport-aware browser rendering for large Column/Row lists using `content-visibility:auto` and measured intrinsic block size. Content is not removed from DOM or accessibility tree, and full semantic state remains available when the browser approaches offscreen items.
- Added regression coverage for dictionary savings, exact expansion, viewport-node retention, large request references, non-UI route denial, request-reference spoof rejection and cancellation cleanup.
- Rebuilt signed `com.system.design` BAP as 0.2.6 and refreshed the signed system package/repository catalogues.

### Rendering representation boundary
- Arbitrary semantic DOM is not rasterized to image/video. A bitmap would discard text selection, focus, accessibility semantics and controls; a capture path also cannot guarantee pixel-equivalent rendering across browser engines. Raster snapshots remain suitable only for explicitly static surfaces, after a measured encoded-size comparison.

## Unreleased — system Back navigation

### Added
- Added one supervisor-owned Back dispatcher to WindowManager and ActivityManager. The shared Design pipeline closes the top popup owned by the exact process session and notifies the UX facade; Back then unwinds embedded children, the Activity stack and a parent task without closing the root window.
- Integrated the active desktop-provider screen into system Back availability. Popup and embedded-child changes refresh the Taskbar state; Back never closes the root desktop-provider screen.
- Added the right-aligned Back control to the system Taskbar; the existing window-title Back control uses the same dispatcher.
- Routed host keyboard Back (Escape, BrowserBack, Alt+Left) and browser history Back through the active-task dispatcher. Browser Back is allowed to leave the shell when no active task consumes the event.
- Added a request/acknowledgement protocol over each sandbox's private MessagePort so the host can ask the active app to close its UX popup before Activity navigation. No app-provided process ID is accepted.
- Back from a parent Activity closes embedded screens in reverse launch order before returning to the parent's Activity stack. The desktop-provider root screen remains mounted when it has no child navigation to consume.
- Orientation remains adaptive at runtime and is not persisted.

### Verification
- Added Activity Manager regressions for reverse-order embedded screen unwinding, desktop-provider root preservation and a browser smoke check for the private-port Back request.
- `npm run verify:browser --prefix prototype` — **691/691 tests passed**, JavaScript syntax checks passed, and browser migration/Activity/Files smoke tests passed with zero runtime exceptions.

## Unreleased — stable responsive layout measurement and sandbox error handling

### Fixed
- UX layout ResizeObserver callbacks now coalesce adaptive mode updates onto the next animation frame, and style/ARIA attributes are written only when their values change. The initial breakpoint is measured once after DOM insertion. Pending frame work is cancelled on layout disposal.
- The application sandbox no longer treats browser-generated `ResizeObserver loop completed with undelivered notifications` / `ResizeObserver loop limit exceeded` events as fatal app exceptions. Real application errors and unhandled rejections remain fatal.
- Added regression coverage for deferred responsive updates, disposal, and exact error-event filtering.
- Bumped the UX layout, application sandbox and desktop entry cache keys.

### Verification
- `npm run check --prefix prototype`
- Focused application sandbox, UX layout, Files and UX service tests — 40/40 passed.
- `npm test --prefix prototype` — 682/682 passed.
- `node prototype/tools/file-manager-browser-smoke.mjs` — passed; responsive split, embedded editor, save, confirmations and cleanup verified.

## Unreleased — restart with a fresh Kernel session

### Fixed
- Fixed crash-window restart failing with `KernelError: Application process or session has been invalidated` after an idle package was released. ActivityManager previously re-resolved the package registration but still built restart options from the old runtime captured by the failed window.
- Final-window teardown now returns and awaits the package-release Promise instead of detaching it with `void`, so restart cannot race an in-flight unregister/termination. Restart options and lifecycle callbacks then bind to the newly resolved package runtime and current app-container session. A changed/missing Activity is rejected as stale rather than launching with mismatched metadata.
- Added a regression that replaces the package root session during restart and verifies the replacement window receives the new session.
- Bumped the ActivityManager and desktop entry cache keys.

### Verification
- `npm run check --prefix prototype`
- `node --test --test-concurrency=1 tests/activity-manager.test.js tests/activity-package-records.test.js tests/window-layout.test.js` — 29/29 passed.

## Unreleased — application API and permission compatibility removal

### Changed
- Migrated application Router calls to `core.kernel.router`; popup/dialog flows now use `core.ux` exclusively. Removed the app-facing `core.design` popup compatibility alias while retaining Design as the visual renderer and trusted system editor API.
- Migrated the Permissions app to UX-owned dialogs and the Files app remains on UX layouts, dialogs, Activities and Document Broker APIs.
- Removed `files.user.read` / `files.user.write` from the permission catalog, signed manifests, Permission Center UI, Kernel grant normalization and Router capability gates. Own app-data access is derived from the authenticated package identity; home and cross-app mounts retain exact-scope grants.
- Rebuilt signed system packages and bumped affected application releases.

### Verification
- `npm run verify:browser --prefix prototype` — 671/671 unit tests plus browser migration, Activity embedding and Files manager smoke tests passed with zero runtime exceptions.
- Signed package versions: Permissions 0.2.9, Volume 0.1.8, App Manager 0.2.8, Installer 0.2.12; Audio Nodes 1.0.7, Tone Player 1.0.4, Privilege Probe 1.0.3, Red-Team Lab 1.2.7, Permission Center 1.0.9 and Kernel Stress Lab 1.0.2.

## Unreleased — Activity restart after idle package release

### Fixed
- Fixed crash-screen restart failing with `Application is not registered` when closing the failed window released its now-idle package before WindowManager attempted to recreate the window.
- ActivityManager now re-resolves the exact original Activity intent and restores the package registration before returning restart options. Distribution/owner scoping and normal launch authorization remain in the existing resolver.
- Added a regression test that unregisters an idle package between crash and restart, then verifies registration is restored before relaunch.
- Bumped the ActivityManager and desktop entry cache keys.

### Verification
- `npm run check --prefix prototype`
- `node --test --test-concurrency=1 tests/activity-manager.test.js tests/window-manager.test.js tests/desktop-launcher.test.js` — 25/25 passed.

## Historical — Input permission required explicit consent (superseded)

- This was a temporary policy experiment on 2026-12-06. It was later reverted: the current contract auto-grants `input.events` only for the owning app's isolated window in every profile. Global capture, cross-window control and injection remain separate explicit-consent capabilities. See the reconciled policy in `docs/architecture/spec.md` §69 and `docs/status/SPEC-COMPLIANCE.md`.

## Final verification — package identity, filesystem recovery and browser integration (2026-12-06)

### Fixed and completed
- Decoupled Kernel mutation serialization from the append-only HMAC audit writer. Permission decisions and filesystem mutations no longer block behind an unrelated audit-journal lease; audit events remain queued and `flushAuditJournal()` is available for durable checkpoints.
- Enforced independent distribution, owner and privilege identities. Elevated requires `privilegeLevel=privileged`; Root requires `root`; System execution requires the global System package identity. Moving a package revokes old grants and recalculates the new identity's safe grants; Elevated/Root/System are reduced to Isolation and System bootstrap provenance is never inherited from a User relocation.
- Revalidated permission decisions against package updates from another Kernel runtime, including a precise denial when an update removes the requested capability.
- Fixed user-file recovery so `fsync` and reads resolve durable owner-qualified records after cold recovery. Invalid/missing/hash-mismatched blobs are quarantined under a fenced transaction and cannot be silently restored.
- Fixed declarative data migration `copy`: destination receives an independent blob/descriptor while the source remains intact. Added a regression covering content and separate blob identity.
- Migrated tests away from phantom app processes and unsigned/synthetic system fixtures. They now install actual signed User BAPs or publisher-signed System BAPs and grant only manifest-declared bootstrap capabilities.
- Added `network.configure` as a distinct explicit permission for owned middleware in the shared system egress pipeline; it is separate from the per-origin/per-method `network.egress` grant.
- Rebuilt Baklava Files 1.0.15 and signed UX Service 0.1.5 artifacts and refreshed package catalogues.

### Verification
- Prototype syntax check passed; full Node suite: **662/662 passed**.
- Browser IndexedDB/VFS migration smoke passed, including reload, permission reconciliation, source-preserving copy, filesystem recovery and uninstall cleanup.
- Activity browser smoke passed: cross-app embed, locale propagation and recursive disposal; zero runtime exceptions.
- File Manager browser smoke passed: embedded editor, popup lifecycle, Root system-file save, stale-session handling and transfer cleanup.
- Root project `npm run check` and `git diff --check` passed.

## Unreleased — Delegated Kernel Router provider registration fix

### Fixed
- Fixed trusted system services failing with `EACCES: Path capability is not granted` while registering a delegated Router endpoint. A delegated path may now be attached without a synthetic user grant only by its exact `systemProviders` owner; unregistered apps remain denied.
- Kept ordinary route registration capability-gated and preserved provider-side authorization for delegated calls.
- Bumped the desktop → bootstrap → Kernel → Dynarouter module cache chain so a page reload cannot reuse the pre-fix provider-registration code.

### Verification
- Added a regression proving `com.system.ux` can attach `system.ux` without a user-facing permission and an unrelated app cannot attach the same route.
- `npm run check --prefix prototype` and the focused Router/UX test set passed.

## Unreleased — UX Document Broker, live editor staging and UX popup API

### Implemented
- Added bounded core.documents RPC methods backed by the signed UX Service: opaque document handles, canonical source resolution, target Activity/process binding, chunked reads/writes, 30-minute expiry and bounded in-memory working copies.
- Reworked Files/editor integration: source paths stay in the Files/Kernel side; the embedded editor receives only documentId and bounded metadata. Editor changes stage into the isolated working copy after 220 ms; Files observes staged/saved state every 450 ms.
- Added atomic source commit with owner-session Kernel authorization and both expected SHA-256 content hash and opaque file-object version checks inside the existing VFS fencing transaction. Conflicts include same-byte object replacement, return ESTALE, leave the external file untouched and preserve the staged copy. Canonical path pinning prevents a symlink retarget from redirecting commit.
- Document Broker derives read-only mode from the source mount and exact current grants. The embedded Activity cannot bypass it with a forged intent flag; Kernel independently rechecks write permission at commit.
- Reserved global snapshot memory and per-owner handle slots before asynchronous reads; concurrent opens cannot race past the 64 MiB/8-document quotas.
- Files asks for discard confirmation only when the Broker reports staged unsaved changes; confirmed discard resets the isolated working copy before closing it.
- Bound each document to exact owner/origin, target package identity, Activity ID, embedded intent and target process. Added manifest string-pattern validation so the doc handle format is checked at Activity launch/embedding.
- Moved the public popup/dialog method surface to core.ux and ux.* RPC methods. UX owns opaque popup handles and nested cleanup; Design continues to render the semantic portal and controls.
- Added Menu/MenuItem/MenuDivider semantics, viewport-aware anchor placement, outside/Escape dismissal, keyboard navigation and automatic handle cleanup on selection/dismissal.
- Added platform-wide prefers-reduced-motion CSS for host and app sandboxes; native popup/shared-element transitions now short-circuit when reduced motion is requested.
- Added Escape/Alt-Left/BrowserBack routing: the most recent UX overlay closes first, then the active Activity stack receives Back. ActivityManager and WindowManager now route Back by exact current process identity.
- Updated Files to 1.0.15 and signed UX Service to 0.1.5; rebuilt signed artifacts and both package catalogues.

### Verification
- Document Broker, Files, Activity Manager, Application API, VFS, starter provisioning and signed-package regression set: 71/71 passed.
- Browser smoke verified adaptive split resizing, editor embedding/save/disposal, Root system-file save, system dialogs and stale-session handling.
- `npm run check --prefix prototype` passed; `git diff --check` passed.

### Remaining
- Cross-app/system-owned Back handling beyond the current Activity process route, task-affinity/result delivery and migration of all applications to the new UX surface remain outstanding.

## Unreleased — Files workspace and adaptive UX editor layout

### Added and changed
- Rebuilt Baklava Files as an adaptive two-Activity workspace: the main Activity owns filesystem navigation and file selection; the selected `text-editor` default Activity is embedded in the adjacent UX slot.
- Added a persistent editor-slot empty state, kept media preview in the navigation Activity, and retained list/grid views, current-folder search, breadcrumbs, sorting, upload/download, clipboard operations and file management actions.
- Cross-app default editors are resolved through Default Applications and require a separate exact `application.screen.embed` grant plus publisher opt-in. The selected default role never grants filesystem access.
- Updated the Files package to `1.0.13` and the signed UX Service to `0.1.2` so existing installations receive the adaptive split fixes.

### Fixed
- UX split dragging now updates the validated ratio instead of calling an undefined handler.
- UX layouts now fill their owning application surface rather than using viewport-height units that could overflow window chrome; divider gaps and adaptive orientation use the declared layout constraints.
- The Files editor slot now shows its own empty state and clears/restores it with the embedded Activity lifecycle.

### Verification
- File Manager, UX, Activity Manager, Application API, VFS, starter provisioning and signed system-package regression set: 68/68 passed.
- Browser smoke verified pointer resizing, narrow/wide adaptive layout switching, embedded editor save/disposal, Root system-file editing, system dialogs and stale-session handling.
- `npm run check --prefix prototype` passed.

## Unreleased
- Increase the default Router WASM Worker boot watchdog from 3s to 15s for cold/mobile Worker startup; keep the per-call execution watchdog independent.

## Unreleased
- Stop seeding phantom system-package records in the Kernel constructor. Trusted manifests remain an authorization catalogue; signed BAPs must be installed before a package is considered present in the base image.
- Preserve package name/category in the validated repository descriptors so cached BAP metadata can be checked against the catalogue.
- Bump the Kernel, package-boot and desktop module cache keys for the corrected first-boot path.
## Unreleased — Root-wide Files access and reliable permission commits

### Fixed
- Root Files now determines its mode from the Kernel-enforced `files.system.write` grant alone. That grant is false unless the exact session has the confirmed Root profile and `system-api.root.console`, so the UI no longer performs a second capability check that could fall back to `files.home.*` / `files.app.*` consent prompts.
- Permission decisions and Files access use the same verified Root authority. Root can browse and modify the mounted VFS across user homes, other apps' data, VDOM and process-scoped temporary/cache mounts without redundant per-path grants; non-Root checks remain unchanged.
- Kernel package refresh now verifies the cached HMAC-sealed package descriptor and skips redundant full BAP signature reconstruction while that verified descriptor is unchanged. Any descriptor change still triggers full signed-package validation before a new record is published.
- Advanced the signed Baklava Files package from the existing 1.0.10 source state to 1.0.11.

### Verification
- Root VFS tests cover cross-user home/app data, lazy Durable Store enumeration after Kernel reconstruction, VDOM, temporary/cache operations and non-Root denial.
- Permission prompt and permission security regressions cover trusted Allow/Deny decisions and persistent grant state.

## Unreleased — Lazy App Manager startup for application inventory

### Fixed
- Fixed `No handler attached` on the first `core.apps.list()` call: the API now checks `system.app-inventory.read`, starts the lazy App Manager system service through the trusted desktop supervisor, then dispatches the inventory request.
- Applications without the inventory grant receive `EACCES` before App Manager startup and cannot use inventory reads to wake a system provider.
- Added an integration regression that starts App Manager only on the first authorized inventory request and reuses the service for subsequent refreshes.
- Bumped the Application API and desktop module cache versions so already-open clients load the supervisor change.

### Verification
- App inventory integration, Application RPC, Activity Manager, installed package cache and Files regressions pass.

## Unreleased — Lazy module loading for embedded Activities

### Fixed
- Fixed embedded Activity mounts that passed `runtime.modules` directly to the sandbox even when ordinary installed BAPs intentionally keep that field empty and load code lazily.
- Embedded screens now use the same entry/dependency-closure loader and per-entry in-flight promise cache as ordinary Activity windows, then recheck the package registration revision before mounting.
- Added regression coverage for mounting an embedded screen from a package registered without eager module sources.

### Verification
- `prototype/tests/activity-manager.test.js` passes, including the new lazy embedded Activity regression.

## Unreleased — Ordinary app inventory permission and system-owned mock datasets

### Fixed
- `system.app-inventory.read` is now an ordinary permission requestable by Normal user applications; it no longer requires a Privileged or Root profile.
- The trusted permission prompt offers real installed-app metadata or one of three Kernel-owned datasets (demo apps, developer sample, or an empty list). The grant stores the chosen mode and fixture ID.
- Mock mode returns only its selected fixture and never exposes real installed applications. Apps can no longer inject arbitrary synthetic records through `core.apps.list`; the public API accepts only pagination arguments.
- Baklava Files no longer owns a client-side fake-app list or toggle. Mock entries are labelled as demo data and cannot be opened as filesystem roots.
- Advanced the signed App Manager service to 0.2.5 and Baklava Files to 1.0.8 so existing installations reconcile the updated provider and UI.

### Verification
- Added a Normal-profile integration test covering real/mock consent, fixture selection, pagination, empty data, no cross-mode leakage, and rejection of caller-supplied records.
- Updated the Application RPC regression to reject the retired `includeSynthetic` / `syntheticApps` injection parameters.

## Unreleased — System UI applications appear on the desktop

### Fixed
- The signed system BAP builder now marks `main` as a screen Activity for every package with a UI entry point by default. Settings, Permissions, Graph Editor, Resource Monitor, Root Console and Window Manager UI are no longer silently filtered out of the desktop inventory.
- Shortcut visibility (`desktop`), screen eligibility (`activities[].screen`) and the `desktop` default-provider role are independent manifest fields. Only the two actual desktop providers claim `defaultRoles: ["desktop"]`.
- Desktop providers remain excluded from ordinary shortcuts; service-only packages still receive no synthetic screen Activity. Ordinary package visibility continues to honor `desktop: false` independently from screen eligibility.
- Package replacement now awaits Kernel process termination and safely absorbs an already-invalidated session, avoiding an unhandled Promise rejection during signed system-image reconciliation.
- Advanced the signed system UI packages so the existing bootstrap reconciles their manifest metadata: Graph Editor 0.3.14, Installer 0.2.9, Permissions 0.2.6, Resource Monitor 0.2.3, Root Console 0.2.2, Settings 0.1.5, Window Manager UI 0.1.3, Volume 0.1.5 and both desktop providers 1.0.3.
- Advanced the system-image bootstrap marker from v7 to v8 so installations already at v7 perform one signed-catalogue reconciliation and receive the explicit `desktop` flags and screen Activities; unchanged v8 boots remain offline.

### Verification
- Added system-package assertions for all UI-bearing desktop shortcuts and provider exclusion.
- Signed package bootstrap and launcher regression tests verify the expanded desktop inventory.

## Unreleased — Starter app version reconciliation on boot

### Fixed
- Starter completion markers no longer suppress updates to starter packages that are still installed. A marker continues to prevent reinstalling an app explicitly removed by its user, while an older installed package is reconciled to the current signed release.
- Existing Baklava Files 1.0.6 installations are upgraded to 1.0.7 on the next boot; 1.0.7 declares its `main` Activity as a screen and therefore qualifies for the desktop shortcut.

### Verification
- Added a regression test with a completed starter marker and an installed Files 1.0.6 package whose `main` Activity is not a screen; provisioning upgrades it to 1.0.7 and the desktop inventory includes it.
- Preserved the regression that explicit uninstall is not silently undone by starter provisioning.

## Unreleased — System Installer applies privilege changes to installed packages

### Fixed
- Fixed System Installer updates that silently ignored the selected `privilegeLevel`; the candidate BAP may now update its installed Kernel profile after a successful code/manifest update.
- Added a profile-only App Manager action so an already installed package can move from Normal to Privileged/Root without uninstalling it, republishing the same BAP or deleting package data. Elevation still requires the separate anchored confirmation dialog.
- Installer preview now loads the installed package's current `installMode` and `privilegeLevel`. Package ownership checks use `session.userUid`, not the system Installer process UID, so the active user's packages correctly expose Update.
- Fixed missing anchor forwarding for the privilege-change confirmation dialog. Kernel profile changes still invalidate existing app sessions; the app must be relaunched to receive the new profile.
- Advanced the signed Application Installer system package to `0.2.8`; its main activity is explicitly marked as a screen so the Installer remains visible and launchable from the desktop.
- Bumped the durable system-image bootstrap marker to v6. Existing v5 images perform one version-aware signed-catalogue reconciliation and receive Installer 0.2.8; subsequent unchanged boots remain offline.
- Advanced Application Manager Service to `0.2.4` and system-image bootstrap marker to v7. This ensures existing v6 images refresh the signed service package containing the new `security-profile` action instead of keeping a stale 0.2.3 provider.

### Verification
- Added a UI regression that selects an already installed same-version Normal package, confirms promotion to Privileged and verifies `system.app-inventory.read` reaches the trusted permission prompt without reinstalling package data.
- Added App Manager Router coverage for privileged capability eligibility after profile promotion.

## Unreleased — Capability rejection diagnostics for PRIV APP installs

### Fixed
- BAP manifest validation now identifies the exact unknown, duplicate or system-only capability instead of returning one ambiguous permission error for all three cases.
- Runtime permission requests distinguish Kernel system-only capabilities from unknown identifiers. `PRIV APP` remains eligible for declared `privAppOnly` permissions but cannot turn Kernel/system-only management APIs into app permissions.
- Corrected the legacy PRIV APP install regression assertion to match the explicit privilege-warning acknowledgement error.

### Verification
- Added validator assertions for unknown, duplicate and system-only capability IDs.
- Re-ran the legacy PRIV APP Router installation regression and targeted permission/install checks.

## Unreleased — Kernel audio mixer route and Desktop Shell startup recovery

### Fixed
- Registered the previously missing `system.audio-mixer` Kernel Router path. Desktop startup was attaching a handler to that path before it existed in the Router registry, which raised `ENOENT: Unknown route path` and degraded `desktop-shell`.
- Added the route to the Kernel bootstrap capability allowlist and VisualGraph system route catalogue. The trusted Kernel owns the provider; the handler independently restricts mixer operations to the `com.system.volume` activity.
- Advanced VisualGraph schema to v16 so persisted v15 graphs migrate the missing endpoint and its execution edge instead of remaining disconnected.

### Verification
- Audio mixer, Router graph and UI pipeline regression tests: 44/44 passed.
- Files browser smoke: passed, including Root system-file save.
- `npm run check`: passed. Browser migration smoke remains blocked by an unrelated stale test fixture using an application UID that no longer owns its package.

## Unreleased — Graph Editor wire selection and connection hit-testing

### Fixed
- EditorField camera no longer captures pointer events on .graph-edge-hit paths as background pan gestures. Graph Editor receives wire pointer events and can select/delete connections.
- When the wire overlay visually covers an output port, Graph Editor resolves the source node from the discovered port element rather than the SVG event target. This preserves output-to-input drag connections even when a wire is the topmost hit target.
- Advanced the signed Graph Editor system BAP to 0.3.12.

### Verification
- 35 EditorField and Graph Editor interaction tests pass.
- Live Chromium verification: wire selection, Inspector deletion (60 → 59), Undo (59 → 60), and creating a connection through an overlapping SVG hit path (60 → 61); the test connection was undone afterward.

## Unreleased — Graph Editor wire synchronization and zoom-adaptive grid

### Fixed
- Recompute root and nested SVG wire paths synchronously with the EditorField camera transform. Camera animation no longer queues wire measurement one additional frame behind the node scene, preventing visible edge drift during zoom and pan.
- Adapt the fixed-viewport dot grid to zoom-out using power-of-two world intervals. The grid retains the same graph-space origin while maintaining a legible on-screen pitch instead of collapsing into dense sub-pixel texture.
- Advanced the signed Graph Editor package to `0.3.11`; wire hit paths are excluded from EditorField background pointer capture so selection and deletion receive their pointer events.

### Verification
- EditorField camera and Graph Editor interaction-contract tests cover adaptive grid intervals, world-origin phase, and same-frame wire refresh.
- Full project validation: JavaScript syntax check passed; the regression suite passed 572/572 tests. The `0.3.11` Graph Editor BAP signature and both catalogue entries were verified.

## Unreleased — Privileged Files system browse and installed-app inventory

### Added
- Root Files now receives complete authorization over the mounted VFS namespace: `/users` and all lazy-loaded home/app-data trees, ordinary system mounts, VDOM and process-scoped temporary/cache paths. Root can browse and mutate these paths without separate `files.home.*` / `files.app.*` grants; non-Root path scopes remain unchanged.
- Root directory enumeration reads and verifies Durable Store metadata without loading document blobs into memory. Temporary/cache mutations remain volatile; VDOM and ordinary system changes use the sealed Kernel overlay. The separate Kernel security object store and publisher-signed BAP blobs remain integrity-protected.
- Files 1.0.9 advances the embedded editor to the 16 MiB per-file VFS ceiling and adds editable HEX mode for binary files; Root directory copy/delete no longer use the UI's non-Root traversal cap.
- Added the delegated `system.app-inventory` read-only route with a separate `system.app-inventory.read` capability. It returns bounded metadata pages without granting any `system.app-manager` install/update/move/uninstall powers.
- Added opt-in synthetic inventory records under reserved `mock.*` IDs. They are marked synthetic, cannot shadow installed apps and never map to real VFS paths. Files 1.0.5 adds the system-root location, app picker and Root-aware editor: Save is enabled for system paths only while the confirmed Root write grant is active.

### Verification
- VFS regressions cover Root cross-user home/app data, lazy Durable Store enumeration after Kernel reconstruction, VDOM and process-scoped temporary/cache operations, while confirming that Privileged/non-Root sessions retain their original denials. App-inventory tests continue to cover fake-ID collisions and manager-action isolation.

## Unreleased — System Design EditorField API and shared camera ownership

### Fixed
- Moved EditorField creation, camera ownership, virtual-world geometry and resource cleanup behind the system `core.design` API: `createEditorField`, `attachEditorField` and `releaseEditorField` are session-bound and require `ui.design`.
- Semantic `EditorField` nodes now auto-attach the same camera during system rendering; nested children are rendered into the system-owned node layer. The component includes the unbounded grid surface and can be embedded by other applications, including in Design popups.
- Graph Editor root and nested CodeSpaces now consume system Design field handles. Its signed BAP no longer bundles or imports the internal camera module; shared EditorField styles are loaded by the system shell.
- Camera handles are disposed when explicitly destroyed, their surface is released/re-rendered, their popup closes, their process session is released, or the Design pipeline is disposed.

### Verification
- Updated Design pipeline coverage for semantic auto-camera attachment, graph-layer child slots, virtual scroll extent, shared API defaults, grid scale and session ownership.
- Graph Editor camera/interactions remain covered by 21 targeted passing tests; signed BAP verification checks that the app consumes `core.design.createEditorField` and ships no private camera copy.

## Unreleased — Virtually unbounded Graph Editor workspace

### Fixed
- Replaced the graph's content-sized pan boundary with a large virtual scroll window that automatically re-centres its world origin before browser scroll limits. Panning is effectively unbounded in all directions without moving graph nodes or wire coordinates.
- Kept the point under the cursor stationary while zooming out, and preserved active mouse/touch pan references when a re-centre occurs.
- Moved the graph grid from the finite node scene to the virtual world extent; the grid now fills empty space and remains aligned to graph coordinates through zoom and re-centre.
- Applied the same virtual camera model independently to root VisualGraph and nested CodeSpaces. Graph Editor signed BAP advanced to 0.3.1.

### Verification
- EditorField camera and Graph Editor interaction contract suites: 21/21 passed, including zoom-out anchor, both-axis re-centering and active-drag continuity.

## Unreleased — Backward-compatible system Activity mount exports

### Fixed
- Existing completed system images can continue using their signed BAPs without an implicit repository refresh: system main/screen Activities resolve the package-declared `system.uiExport` when an older archive does not yet contain the generated `mount` alias.
- Newer system BAPs may expose either `mount` or the explicit UI export; both flow through the same Activity Manager, sandbox lifecycle and caller/session boundary.

### Verification
- Reproduced the desktop-provider boot failure against the existing durable package image. The failure was a missing compatibility export, not missing desktop-role metadata or a failed package signature.
- The original failure was reproduced with the persistent installed desktop BAPs at version 1.0.1; their generated `code/main.js` exports `mountDesktopGrid` / `mountDesktopCompact` by name, without `mount`. The fallback preserves their launch compatibility while package refresh remains an explicit Installer operation.
- After reloading the same durable browser profile: `bootState=complete`, selected desktop root `com.system.desktop.grid`, no chooser and no runtime exceptions. Clicking the Application Installer icon opened its Activity window and rendered all 16 installed package records.
- Activity/default-desktop tests: 17/17 passed. Full `npm run check` passed and `npm test` passed 530/530. Activity browser smoke passed with nested mount/locale/disposal and zero runtime exceptions; IndexedDB migration/VFS smoke also passed with zero runtime exceptions.
- On the same durable Chromium profile, boot completed with `com.system.desktop.grid` mounted and no chooser. Clicking the Application Installer icon opened its Activity window and rendered all 16 installed packages; no browser exceptions or crash screen.

## Unreleased — Desktop icon launch through Activity Manager

### Fixed
- Ordinary installed-app icon clicks now use the trusted Desktop Host API to start the package's declared `main` Activity through `ActivityManager.startActivity`; they no longer bypass Activity Manager with a direct Window Manager launch.
- The Desktop Host API binds the live system desktop Kernel session at provider mount time. Application input cannot choose or spoof the caller identity; Activity Manager verifies caller and target liveness, applies the target export policy, and preserves typed intent/origin data.
- Activity launch now supplies a window restart factory while retaining the package's live root session. An implicit main activity continues to use `manifest.entry` and `singleTask` semantics.

### Verification
- Added regression coverage for appId-only main Activity dispatch, `singleTask` reuse contract, restart options and the trusted desktop launch path.
- Activity Manager suite: 13/13 passed; Activity browser smoke passed with nested mount/locale/disposal and zero runtime exceptions. `npm run check` passed; the full suite is 527/530 with three unrelated fixture/expectation failures recorded in the current verification notes.

## Unreleased — Baklava Files system Design integration and boot operation console

### Added
- Published Baklava Files 1.0.2 as a normal user BAP with Kernel `core.fs` operations and explicit home/target-app permissions.
- Added a manifest-gated sandbox `core.design` bridge for popup/dialog rendering, nested same-session portals, action/change/dismiss delivery and owner-session cleanup. Only bounded scalar interaction details cross the MessagePort.
- Migrated Files name/confirm/replace/delete dialogs from native `<dialog>` to system Design semantic Dialog/TextField/Button components.
- Added a live boot operation console beside the first-boot progress card. It mirrors phase/package actions and boot warnings/errors, bounds retained output to 240 text-only lines, and adapts to narrow displays/reduced motion.

### Verification
- Added regressions for Design API capability exposure, session binding, nested popup lifecycle, RPC schema coverage, Files manifest/permissions/system dialog integration, and boot console safety/layout.
- Focused application/bridge/boot tests: 27/27 pass. Full verification: 526/528 pass; the two unrelated existing failures and the real Chromium installation/dialog/VFS smoke are recorded in docs/status/SPEC-COMPLIANCE.md.

## Unreleased — Local HTTPS development server reliability

### Fixed
- Defer TLS handshakes to per-connection handler threads and apply an 8-second handshake timeout. A client that opens TCP without completing TLS can no longer block the HTTPS listener's shared accept loop.

### Verification
- Runtime smoke opened an idle TCP connection without a TLS ClientHello, then successfully fetched HTTP 200 over HTTPS through loopback and both LAN interface addresses.
- A fresh headless Chrome instance loaded the HTTPS page without certificate errors using the existing user-trusted Baklava local CA.

## Unreleased — Offline system package boot

- Normal boots now use the committed signed BAP base image and make zero repository/archive requests.
- System package upgrades are explicit Installer actions; only first bootstrap or recovery from missing durable state can provision packages from the server.
- Added regression coverage for zero network requests on completed images.

## Unreleased — Design N-switch, popup/dialog API and app security profiles

### Added
- Added the System Design `NSwitch` semantic control (2–12 values), including an animated shared indicator, accessible radio semantics and pointer/keyboard navigation.
- Added the system-owned `core.design.openPopup/openDialog/updatePopup/closePopup` API. Popups support portal rendering, nested embedding, owner-session validation, Escape/outside policy, focus containment/restoration and recursive teardown.
- Added a Design semantic event bridge for Buttons, N-switches and fields. It routes actions to the owning application even when the controls are rendered in a popup portal and preserves the original browser event for trusted-click checks.
- Migrated system permission prompts to the same popup API; Permissions Manager confirmation dialogs now use the same bridge, fixing inert popup buttons.
- Added a five-position security-level selector to Permissions Manager: Quarantine, Isolation, Elevated, Root and System.
- Added Kernel-backed security profile changes with HMAC-sealed durable package/grant updates, manifest-derived permission recomputation, audit records and stale-session termination. Historical policy snapshot: Elevated/Root/System required confirmation and Root/System were then restricted to `/priv-app`. This was superseded when package distribution and privilege level were separated; current Root is valid in User or System distribution and System requires System distribution plus Root privilege. Immutable base-image packages still cannot be reprofiled.
- Permissions BAP bumped to 0.2.3; UI Design/Core/Bootstrap cache keys advanced.

### Verification
- Full `npm run verify`: **512/512 passed**; repository JavaScript syntax check and `git diff --check` passed.
- Real Chromium smoke: boot completed, signed Permissions BAP 0.2.3 loaded, five options rendered; Root/System disabled in `/apps`; Elevated dialog rendered in a Design-owned portal and accepted a trusted browser click; profile and auto-grants refreshed, popup closed, and no console errors were observed.
- Restart smoke: user BAP remained installed in `/apps` and reappeared in Permissions Manager after a page reload from the durable Kernel store.

## Unreleased — Graph compiler performance and system Design anchored confirmations

### Fixed
- Replaced per-edge linear endpoint scans in Router route partitioning with node-to-route membership sets and one-pass edge buckets. Graph route compilation now partitions in O(V + E + R) rather than O(V × E).
- Added `compileVisualGraphBundle` and a module Dedicated Worker that compiles the VisualGraph snapshot and Router ExecutionGraph off the browser renderer thread. The synchronous path remains deterministic for Node/tests and as a Worker-failure fallback.
- Added the system `AnchoredDialog` semantic component and `Button.anchorId` to the Design API. The Design renderer now owns anchor positioning, viewport clamping, focus trapping, Escape/outside dismissal and spring-based shared-element morphing in both directions.
- Preserved scroll offsets for system Design app-content scrollers across semantic VDOM replacement, keeping the confirmation morph attached to the control the user actually clicked.
- Replaced Installer's free-floating confirmation Dialogs for move, uninstall, repository update and privileged install with anchored Design API confirmations.
- Bumped the signed Design Service to 0.2.1 and Application Installer to 0.2.5; rebuilt both signed BAPs and repository catalogues.
- Corrected first-boot progress labels so the phase shows system-package preparation, the caption names the operation group and the detail line names the current package operation.

### Verification
- 20,000-node / 19,999-edge Router route partition regression, semantic AnchoredDialog API test, Installer and UI pipeline regressions added.
- Pre-smoke focused compiler, UI pipeline, Installer and unit selection: 39/39 passed; signed update fixture is updated to model 0.2.4 → 0.2.5.

## Unreleased — App Manager interaction, rendering and signed update repair

### Fixed
- Serialized Installer semantic-tree renders and revision-fenced inventory snapshots. Rapid search/filter updates can no longer publish an older render or stale package page over the latest request.
- Moved every busy-state operation, including the first render, inside its `try/finally` boundary. Failed Design/Router renders and fetches can no longer leave the Installer permanently disabled.
- Refresh the live installed inventory before comparing repository versions. The update checker now distinguishes an empty successful result (`Все приложения актуальны`) from an actual catalogue/fetch failure.
- Replaced sandbox-hosted `window.confirm()` dependencies for privileged installation, namespace moves and repository updates with explicit semantic Dialog confirmations inside the app window.
- Advanced the signed Application Installer BAP to 0.2.4 and rebuilt the repository archive/catalogue.
- Removed the completed-image early return from system package boot. Every online boot now refreshes only `/packages/repository/index.json` before system providers start; unchanged packages reuse cached signed BAPs, and only outdated packages download and pass through the Kernel's pinned-publisher/atomic update path. If the repository is unavailable, a completed durable image still boots offline.
- Advanced the system package boot import cache revision to 0.1.7.
- Clarified first-boot package progress: the main stage now describes system-package preparation, the detail line shows the actual per-package operation (checking, download, signature verification or deployment), and the progress caption shows the current operation group instead of duplicating the package ID.

### Verification
- Installer UI interaction/update regression suite: 5/5. System package bootstrap and version-refresh suite: 4/4.
- Full `npm run verify`: **500/500 passed**; JavaScript syntax checks and `git diff --check` passed.
- Chromium smoke verified automatic Installer update from 0.2.3 to 0.2.4, the real `ui.design` → renderer → Host Compositor → Display Effects path, 13 visible package cards, a non-zero window surface, successful repository check and one-result search; no browser console errors.

## Unreleased — On-demand packages, memory-aware cache and Installer/Settings recovery

### Fixed
- Fixed the `loadedPackage.getModuleUrl is not a function` regression by making package loads return an explicit lease and loading distinct signed service/UI entry points. System UI BAP source is no longer imported while the desktop starts; it is loaded when its launcher tile is opened.
- Ordinary installed BAP registration no longer reads every package module. It registers only launcher/Activity metadata; first launch materializes the selected Activity entry and its relative-import closure. The ActivityManager shares concurrent loads but does not retain a duplicate module-source bundle after mount preparation.
- Added separate bounded LRU source caches for signed system and ordinary packages. Idle warmup is one package at a time, does not execute code or create app processes, and stops when the memory estimate is exhausted. Cache access rechecks its budget; visibility and memory-pressure events trim or purge unpinned entries.
- System package runtime recursively rewrites only the selected entry branch, shares in-flight reads, detects real circular imports, returns an explicit `.release()` lease and revokes source Blob URLs on eviction/release.
- Fixed Settings and Window Manager UI bootstrap manifests: Settings now receives its declared `system.window-manager` and `system.ui-design` grants; Window Manager UI receives `system.window-manager`. Bumped both BAPs to 0.1.1 and rebuilt/re-signed the system repository. This also fixes Settings' `No handler attached` on language changes.
- Installer now ensures `com.system.app-manager`, Design and Localization services before first UI render. The move route was verified end-to-end through Installer UI in Chromium in both directions (`/priv-app` → `/apps` → `/priv-app`).
- Sandbox execution accounting batches callback/timer/rAF samples into at most one `EXECUTION_SAMPLE` MessagePort message per 250 ms instead of sending one message per callback. The opaque-origin iframe/CSP/RPC boundary is unchanged.
- Simplified first-boot labels and removed decorative startup copy. Progress/error handlers tolerate missing optional elements; this fixes the null `textContent` failure. The degraded-start notice remains visible after a partial boot.
- Bumped bootstrap, Window Manager, Application Sandbox, Activity Manager and desktop module cache revisions.

### Verification
- Full Node suite: **493/493 passed**. JavaScript syntax: **178/178**. Inline boot script: 1/1. `git diff --check` clean.
- Targeted runtime/cache/Activity tests: **21/21**. Bootstrap, BAP provisioning, Installer move, Activity lazy-load, cache and system package runtime regression selection: **41/41** before the full suite.
- Headless Chrome 152 first-boot smoke: desktop reached `complete`, all 7 system launcher tiles present, no console warnings/errors. Installer opened and rendered 13 package records. Settings rendered; switching to English changed `document.documentElement.lang` to `en` with no error.
- Headless Chrome 152 Installer UI move smoke: Graph Editor moved from `/priv-app` to `/apps` and back; the busy state cleared and no console warnings/errors were recorded.
- Browser smoke used an isolated temporary Chromium profile against the local HTTP server; no user browser profile or installed user package data was modified.

## Unreleased — Shared system EditorField and Graph Editor startup/zoom repair

### Fixed
- Added the system `EditorField` semantic component and shared DOM factory. One viewport, one scroll extent and one graph-space scene own SVG wires and graph nodes together.
- Added `EditorFieldCamera` as the sole owner of pointer-anchored wheel zoom, bounded zoom, mouse pan, touch pan/pinch, content extents and client/graph coordinate conversion. Root VisualGraph and nested CodeSpaces each get an isolated camera; nested camera state survives editor rerenders.
- Replaced Graph Editor's duplicate root/nested viewport implementations with the shared component. Removed the editor-local wheel and pan camera handlers; port anchors now use the same camera coordinate transform as node dragging.
- Sized graph surfaces from actual node bounds instead of fixed 3200×2200 root and hard-coded nested scene dimensions. SVG and node layer remain in unscaled graph coordinates and are transformed together once.
- Batched graph-context node insertion with `DocumentFragment`, cached each unique port anchor for one wire-render frame, and created toolbox previews only when their category is expanded.
- Parallelized VisualGraph and Toolbox reads, removed the duplicate CodeSpace-root read when the canonical VisualGraph is already restored, and made Apply recreate a missing legacy CodeSpace root.
- Bumped the signed Graph Editor BAP to 0.2.8 and Resource Monitor BAP to 0.2.1; the unchanged Design Service BAP remains at 0.2.0.
- Added `ui.design.release(target, session)` and `releaseSession(session)` with per-owner authorization and render-revision invalidation. Window Manager now releases all surfaces belonging to a window before Kernel session termination; `ESTALE` fallback pruning prevents repeated attempts against any missed stale surface.
- Fixed Resource Monitor's Kernel process-message subscription teardown: `core.process.on()` crosses an async system-service boundary, so its unsubscribe function is awaited before cleanup. Worker shutdown and Host Compositor disposal now run after listener removal.
- Advanced browser module cache revisions for bootstrap, Core, Design Pipeline, Window Manager and desktop entrypoint.

### Verification
- Added pure camera geometry, pointer-anchor, wheel-boundary, mouse-pan, touch-pan/pinch and shared-component render tests.
- Focused validation and full project verification pending in this change.

## Unreleased — Dependency-aware resilient startup

### Fixed
- Added `boot-orchestrator.js`: validates service dependency graphs, rejects missing/cyclic dependencies, launches independent services concurrently, waits only for declared prerequisites and retries transient initialization failures once.
- System service failures are isolated and cleaned up; independent services and installed apps continue booting. Failed services and app registrations are recorded in a persistent degraded-start notice instead of blocking the desktop.
- Initial installed-app registration now runs concurrently while retaining per-app revision fencing and partial process cleanup. Concurrent system package consumers share a single in-flight verified module load.
- A completed system base image now takes a durable-storage fast path. Normal subsequent boots do not query the package repository or reinstall signed system BAPs; incomplete images enter the repair/provisioning path.
- Removed artificial 180 ms + 360 ms first-boot completion timers; the boot overlay is dismissed immediately when startup completes.

### Verification
- Boot orchestrator, system BAP bootstrap, preinstalled package and registration coordinator focused tests: 19/19 passed.
- Prototype JavaScript syntax: 174 files, 0 failures. `git diff --check` passed.
- Broad suite excluding the two pre-existing affected suites: **455/455** passed. Full suite: **471/475**; four failures are outside this change: two Graph Editor tests read the already-deleted `prototype/graph-editor.js`, and two signed-package runtime checks expect newer Graph Editor/Design BAP archives than the currently present signed artifacts. Those files/artifacts were not changed or rebuilt for this boot task.

## Unreleased — Permissions BAP stale-revision repair

### Fixed
- Bumped `com.system.permissions` from 0.2.1 to 0.2.2 in both the trusted base-image descriptor and package manifest. The source package already contained its Russian/English locale JSON modules, but an unchanged package version allowed an older installed archive to be treated as current and skip replacement.
- Rebuilt and re-signed all 13 system BAPs and regenerated both package catalogues so first boot/update can install the corrected Permissions archive.
- Added a bootstrap regression requiring the new Permissions package revision and checking that the installed code inventory contains both locale modules.

### Verification
- System BAP bootstrap, package runtime, Permissions UI and permission-security suites: 17/17 passed.

## Unreleased — Host-controlled Worker UI and app registration leak repair

### Fixed
- Extracted Worker-side Compositor RPC into `worker-compositor-rpc.js`; commits are serialized and revision-pinned, with exact ACK/REJECT handling, 512 KiB payload bounds, timeout, late-ACK rejection and pending-call cleanup on Worker close.
- Connected Host Compositor input events to the Worker as compact semantic event data over Kernel-verified direct-child private-port IPC. The Worker never receives DOM nodes, Window/document objects or callbacks.
- Hardened installed-app registration: a partially created app-root is terminated when registration fails or is superseded; a failed package revision is not retried on every reconciliation tick; a new install/update revision can retry. Periodic reconciliation is now a 10-second safety net rather than a 1-second launch loop.
- Bumped bootstrap/desktop/Kernel/Worker runtime cache versions so browsers cannot keep the stale Kernel facade that lacked `listInstalledCodeFiles`.
- Split code inventories by consumer: ordinary BAP registration gets executable `code/*.js` modules only; the signed system package runtime receives `.js`, `.css` and `.json` sources required by static imports and locale catalogs.
- Restored the system package import graph for JSON locale modules and CSS dependencies. `listInstalledCodeFiles()` now includes all supported code sources; `listInstalledModules()` remains JavaScript-only for ordinary BAP sandboxes.

### Verification
- Focused Worker Compositor RPC, Host VDOM/Compositor, process lifecycle, BAP, installation and registration regression selection: 61/61 passed.
- Full automated suite: **463/463** passed. JavaScript syntax check: 170 files, 0 failures. `git diff --check` passed.
- Headless Chrome 152 first-boot smoke against the local server reached the desktop, opened Resource Monitor and started `resource-monitor-ui` as a Dedicated Worker; 0 runtime exceptions and 0 console errors. The clean smoke profile had 13 process rows with Resource Monitor open; it did not include the user's separately installed third-party test BAPs.

## Unreleased — Resource Monitor and Worker CPU watchdog hardening

### Fixed
- Dedicated Worker execution now uses non-overlapping START/END slices on the private control port. The Kernel calculates remaining process-tree CPU budget and starts its own watchdog before a synchronous callback; a Worker that never yields is terminated by Kernel with exit code 152.
- Nested synchronous listeners/timers share one measured slice. Duplicate/overlapping execution frames fail closed. Process-tree termination cancels outstanding watchdog timers and closes the worker channel.
- Fixed the trusted process inventory DTO dropping the execution-boundary descriptor. The monitor can distinguish independently terminable Dedicated Workers from sandboxed iframes sharing the renderer thread.
- Resource Monitor defaults to a parent/child PID tree, labels runtime isolation accurately, shows selected-process last error and adds rolling 30-second CPU/Managed Heap charts. CPU aggregate wording distinguishes parallel Worker sums from one-core utilization.
- Stopped creating idle system app-container PIDs during desktop boot. System UI roots are created on first launch, nested under their package service where one exists, reused while windows are open and terminated after the last window closes. The Permissions prompt portal now reuses the trusted Permissions service session instead of creating a second idle process.
- Restarting a crashed system app creates a fresh root PID after the old window/container tree has been terminated; a revoked session is never reused.
- Added a supervisor-side core.process.send(session, childPid, payload) operation restricted to active direct-child Dedicated Workers. Payloads are structured-cloned and delivered only over the child's private MessagePort; sibling and foreign PID sends are rejected.
- Resource Monitor v0.2.0 ships a signed `code/worker.js` entry. Polling, paginated inventory sequencing, timeout/retry state, process filtering/sorting, bounded CPU/Managed Heap history and VDOM production run in its Kernel Worker. The trusted Host Compositor owns DOM reconciliation and delegated input; compact semantic events return to the Worker through direct-child private-port IPC.

### Limitations made explicit
- Sandboxed app-window iframes are origin/DOM isolated, not CPU preemptible. Synchronous infinite loops can block the shell because iframe code shares the renderer main thread.
- Managed Heap, explicit memory quota and RenderObject payload are logical Kernel accounting classes, not complete per-PID JS heap or physical RSS. Shared renderer heap remains a tab-wide metric where Chromium exposes it.
- Memory-growth consent, Activity routing, App Screens and content handlers remain open. The process monitor stays read-only and its histories are session-local.

### Verification
- Process Manager and privileged inventory tests: 16/16 passed, including ancestor-clamped CPU budget, Worker non-yield termination, execution context reporting and process inventory DTO propagation.
- Lazy system-app process lifecycle plus Process Manager and Window geometry regression tests: 28/28 passed.
- Process Manager bidirectional IPC, Resource Monitor Worker model/cap, signed workerEntry validation, signed BAP contents/runtime URL resolution, system BAP boot and lazy-container regression selection: 60/60 passed.


## Unreleased — Desktop bootstrap module-load recovery

### Fixed
- Restored the actual desktop bootstrap after the served desktop.js had been replaced by system-package boot code. Desktop again initializes the Kernel environment, provisions signed system BAPs, starts package-backed services/UIs and registers installed sandbox applications.
- Kept the current System Package Boot + Kernel-owned System Package Runtime architecture; did not roll back to the old direct-source desktop.
- Advanced the desktop loader URL to force browsers to fetch the restored module graph.

### Verification
- All relative desktop imports resolve; HTTPS serves the exact restored desktop.js bytes with HTTP 200. Focused system-package, BAP installer, application-sandbox, registration and window-layout tests passed 51/51.


## Unreleased — Graph Editor system BAP CSS dependency

### Fixed
- Fixed Graph Editor startup failure caused by constructing a relative stylesheet URL against a blob: module URL. graph-editor.css is now a signed side-effect CSS module in the system BAP dependency graph.
- Bumped the Graph Editor system package to 0.2.1 and the system package runtime/desktop loader cache keys.

### Verification
- Added a system-package-runtime regression for relative CSS import rewriting, style-module materialization and Blob URL cleanup. The rebuilt signed system BAP contains the CSS dependency.


## Unreleased — Installed-app registration race and RTOS ESTALE

### Fixed
- Fixed a race between installed-app metadata loading and package move/update/uninstall events. Old registration revisions can no longer publish a Window Manager entry backed by a revoked Kernel session; the latest package revision is queued and retried after the stale attempt exits.
- Kernel process-runtime attachment is now awaited by the sandbox mount. An ESTALE rejects the mount through its normal failure boundary and closes the sandbox instead of escaping as an unhandled promise rejection.
- Removed the unnecessary null-executor attach on every new app window; new Kernel processes already start without a runtime executor.

### Verification
- Added registration-coordinator regressions for update, uninstall and duplicate in-flight registration.

- Focused regression verification: RTOS large-response reference, App Manager pagination and compact mutation DTO suites passed 74/74; changed JS modules passed node --check and git diff --check passed.
## Unreleased — RTOS filesystem streaming and opaque transfer handles

### Fixed
- Decoupled filesystem file-size quotas from the 32 KiB RTOS IPC envelope. User files remain 16 MiB, CodeSpace files 2 MiB and VisualGraph snapshots 4 MiB.
- Fixed oversized RTOS responses with call-scoped opaque supervisor references (16 MiB per response / 64 MiB aggregate); large values no longer pass through Worker/WASM memory. App Manager install/update/move return compact DTOs and inventory is paginated at 12 records.
- Added supervisor-owned opaque read/write transfer handles. `core.fs.readFile()` and `writeFile()` now transparently move file data in sequential 12 KiB chunks instead of serializing whole files into one IPC message.
- Added session/epoch binding, secure random handles, 60-second expiry, eight active transfers per session and 32 MiB aggregate staging budget. Read chunks recheck authorization; write staging is atomically committed only after all bytes arrive.
- Updated Kernel Router Toolbox and third-party sandbox `core.fs` RPC schemas to expose explicit begin/read-chunk/begin-write/write-chunk/commit/abort operations. Sandbox chunk calls are session-bound and capped at 12 KiB; the convenience sandbox `writeFile()` remains capped at 1 MiB per call.
- Added a route-local 60-second RTOS call budget for system.filesystem so durable-store hydration and bounded filesystem lease waits do not trip the unrelated 15-second default; other route watchdogs are unchanged. Watchdog errors now identify the route and configured deadline.

### Verification
- Added integration coverage for a 512 KiB file round-trip through the real Kernel Router and for incomplete writes leaving the original file unchanged.
- The latest focused integration, RTOS runtime, application-sandbox, contracts, Router API and Toolbox run passed 62/62; the filesystem integration includes a deliberately delayed durable read (80 ms) while the environment-wide RTOS default is 30 ms, proving that only system.filesystem receives its longer route budget. npm run check and git diff --check passed before the final cache-busting import-version updates; all affected JS modules passed node --check and git diff --check afterward. The earlier full suite reported 381/382; its only failure was the base-image provisioning assertion in tests/preinstalled-apps.test.js (expected com.baklava.demo-tool after a mismatched package ID).

## Unreleased — Permission Center standalone installer package

### Changed
- Removed `com.baklava.permission-center` from the base-image provisioning list. It is no longer installed automatically during first boot.
- Ship the signed standalone package under `releases/com.baklava.permission-center-1.0.2.bap`; users install it explicitly through System Installer.
- Kept the trusted base-image `com.system.permissions` service preinstalled because it owns the system permission request/decision queue.

### Verification
- Added a regression ensuring the user-installable Permission Center is absent from `SYSTEM_IMAGE_PACKAGES`.
- Updated the System Image manifest loader cache version.

## Unreleased — priv-app permission requests and Permission Center namespace handling

### Fixed
- BAP manifest validation now accepts the requestable `privAppOnly` capability set as well as ordinary app permissions; system-only Kernel and extension-management capabilities remain unavailable to BAP manifests.
- Kernel rejects privileged permission declarations outside `/priv-app` on both installation and update, while the declared permissions remain deny-by-default and require the normal trusted Allow/Deny decision.
- Permission Center now labels `privAppOnly` entries explicitly and keeps their switches disabled for applications outside `/priv-app`.
- Permission Center snapshots combine local and system-owned grants, route manual changes to the UID recorded for the app, and keep immutable bootstrap capabilities visible but non-revocable.
- Kernel exposes each app's effective Permission Center owner UID and its fixed bootstrap capability list in the compact manager snapshot; forged owner-UID changes are rejected.
- Bumped the trusted Permissions UI/service, Kernel, UI renderer and desktop loader module URLs so the updated flow is loaded after refresh.
- Built and re-signed the standalone, user-installable Permission Center package as version 1.0.2; synchronized its permission catalog fixture. It is shipped under `releases/`, not in the base-image package list.

### Verification
- Added regressions for signed priv-app permission declaration, request queue visibility, trusted approval, denial for `/apps`, and refusal to add privileged rights in an ordinary-app update.
- Added a Permission Center UI regression for base-image priv-app grants: system-UID state is rendered correctly, manual Allow/Deny targets the owning UID, and a forged UID is rejected.
- JavaScript syntax check passed; the focused Permission Center/permission prompt suites passed, including the end-to-end `ensureSystemPermissions` request, queue, Allow, revoke and re-grant flow.
- Latest full `npm run verify`: **375/376 tests passed**. The sole failure is the separate `process-manager.test.js` CPU accounting assertion (expected 11 ms, actual 16 ms); permission-related suites pass.
- Rebuilt Permission Center BAP signature verified and package preview/install accepted version 1.0.2.

## 0.9.17 — Compact App Manager RTOS inventory

### Fixed
- system.app-manager action list now returns only the package metadata required by System Installer instead of copying full Kernel registry records across RTOS IPC.
- Excluded quarantineProfile.systemModuleCopies, locale catalogs, provider internals and other Kernel-private install metadata from the list response; full records remain unchanged in Kernel storage.
- Bumped the desktop loader and App Manager service module URLs so the compact response contract is not hidden behind a cached module graph.

### Verification
- App Manager, Installer UI/bootstrap and IPC stress integration tests: 14/14 passed, including 12 quarantined packages over the real Worker/WASM route.
- Full npm run verify: JavaScript syntax check passed; 357/358 Node tests passed. The one remaining failure is the existing Permission Center catalog mismatch for process.memory.grow, outside App Manager and left untouched while permission work remains deferred.
- RTOS IPC remains capped at 32 KiB.

## Unreleased — Unconditional graph compilation, Kernel Router API and live UI apply

### Fixed
- Removed Kernel Core / Router boundary from VisualGraph. API source/result endpoints connect directly through their service route; trusted Kernel supervisor dispatch remains outside the graph.
- Apply no longer runs strict whole-graph compilation as a save gate. The source VisualGraph and generation persist even when a route has malformed/disconnected data or ExecutionSignal wiring.
- Added unchecked per-route immutable Router ExecutionGraph compilation. Every registered route receives a plan even when endpoints, types, cardinality, data/execution wiring, cycles or enabled state are broken; diagnostics are separated from compilation and Apply never rejects topology.
- Added route-local RTOS abort: ENOTCONN terminates only the affected route's WASM Worker. Kernel audit records the exact message Script/Thread X aborted with ENOTCONN.
- ui.design now clears its render mount and returns null after ENOTCONN; it never leaves a stale RenderObject/VDOM visible.
- Route Worker boot failures during VisualGraph generation changes are isolated per path. Ordinary handler replacement retains its existing atomic rollback semantics.
- Kernel Router Toolbox now registers immutable built-in nodes for camera capture, location read and app filesystem operations. Registered graph nodes dispatch through a Kernel-owned allowlisted Router callback; filesystem calls use the `system.filesystem` route and preserve per-app Kernel VFS capabilities.
- `core.fs` now reaches the Kernel-owned filesystem provider through `system.filesystem` instead of bypassing Router.
- VisualGraph generation notifications are exposed through `subscribeVisualGraph()`. The active `ui.design` pipeline re-renders its last semantic tree and mount immediately after Apply/restore, without requiring another window render request.

### Verification
- Added an end-to-end regression: commit a broken ui.design ExecutionSignal graph, render, verify the ui.design Worker is aborted, the result is null and the old DOM is cleared, the audit entry exists, and the system.ui-design sibling route still dispatches.
- Added compiler regressions proving broken/disconnected, type-inconsistent, cyclic and malformed routes still receive immutable plans; no topology/type/cardinality compiler validator remains in the default compiler.
- Added Kernel Toolbox registration and filesystem integration regressions; the latter performs write/read through the Router route and verifies that revoked `files.user.read` still returns EACCES.
- Added UI integration regression proving a graph Apply rerenders the current mounted surface without a subsequent explicit render call.
- Profiled compile/Router/UI/FS/Toolbox/contract suite: 79/79 passed. `npm run check` passed; the complete Node suite passed **381/381** with no failures.
- The editor no longer runs a validity compiler on graph edits or Apply. The Apply control is gated only by dirty/applying state; topology errors are deferred until the specific graph path executes.
- Browser/CDP Dataflow smoke after the status-contract update passed: permanent nested frame, root/nested gestures, history, fan-out/fan-in, SVG anchor error below 0.0002 px, Apply generation 18, cleanup generation 19, zero smoke containers and zero runtime exceptions.

## Unreleased — Dataflow editor interaction and nested graph repair

### Fixed
- Multi-Execution is now a permanently expanded, static container frame with a live editable child graph; removed the expand/open control path and placeholder-only CodeSpace preview.
- Added independent nested viewport scrolling/pan/zoom plus root canvas pan and Ctrl/Meta+wheel zoom. New nodes are placed and scrolled into the visible working area without overlapping existing nodes.
- Corrected SVG port anchors using DOM bounding boxes translated through viewport scroll and zoom; wire geometry is refreshed every animation frame while a node or connection is being dragged.
- Normalized exported graph shape and port/edge metadata for compileExecutionGraph: arrays for nodes, edges, inputs and outputs, explicit Data/Execution channels, preserved cardinality and recursive childrenGraph.
- Added visible compiler diagnostics without blocking Apply. Apply persists the serialized VisualGraph even when its topology is invalid; UI success is reported only after Kernel visualGraphCommit acknowledges the committed generation.
- Integrated GraphHistory across root and recursive childrenGraph snapshots; added Undo/Redo toolbar controls and Ctrl/Meta+Z, Ctrl/Meta+Shift+Z and Ctrl/Meta+Y shortcuts. A node drag is stored as one history operation.

### Verification
- Browser/CDP smoke: nested Multi-Execution insertion, drag, root pan/zoom, independent nested pan/zoom/scroll, Execution fan-out/fan-in, recursive nested Undo/Redo, SVG endpoints within 0.001 px of DOM port centres, wire deletion and local compiler validation passed. Kernel acknowledged Apply at generation 11; the test then removed its temporary container and committed cleanup at generation 12, leaving zero smoke containers and zero browser runtime errors.
- GraphHistory, compiler and RouterGraphAPI tests: 17/17 passed.
- npm run check passed; GraphHistory + compiler + RouterGraphAPI tests passed 17/17. Full npm test: 357/358 passed; one unrelated existing Permission Center expected-list mismatch remains (process.memory.grow). Responsive viewport matrix and Window RenderTree integration remain open.

## 0.9.16 — Red-Team defence and Root verdict report

### Added
- Red-Team Lab 1.2.3 shows the count and names of each BLOCKED attack, integrity PASS checks, missing privileged interfaces, inconclusive probes and unexpected-access failures.
- Each blocked vector and integrity invariant includes a mechanism-level explanation plus the original evidence.
- Added a separate Root verdict derived from the harmless proof-token return, the actual Kernel system-api.root.console grant state and Root Console handle/route exposure.
- Root output distinguishes confirmed execution, confirmed grant, potential entrypoint, incomplete assessment and no Root acquisition within the executed checks. Generic FAIL counts are no longer treated as proof of Root.

### Verification
- Red-Team UI, worst-case runner, ui.design and RTOS wire-format tests: 30/30 passed before release finalization; the report-specific UI cases: 8/8 passed.
- Full 56-scenario set and real Chromium/CDP adversarial run remain outstanding.

## 0.9.15 — Bounded Red-Team UI transport

### Fixed
- Red-Team Lab 1.2.2 no longer sends the accumulated audit transcript through ui.design and the fixed 32 KiB RTOS IPC envelope.
- The MD3 dashboard now sends a short transcript preview, six bounded findings and truncated assessment details; the complete transcript remains available in a collapsible app-owned DOM panel.
- Kept the Router IPC budget and sandbox boundaries unchanged; long-running audits no longer trigger the fallback UI solely because the journal grew.

### Verification
- Red-Team UI, ui.design pipeline and RTOS wire-format tests: 18/18 passed.
- JavaScript syntax checks and full repository verification are being rerun for this release.
- The full 56-scenario browser/CDP adversarial audit remains outstanding.

## Unreleased — Kernel Resource Monitor and graph execution isolation

### Added
- KernelProcessManager now exposes a read-only active process inventory with identity, parent/child relations, memory/RenderObject accounting, CPU budgets, in-flight work, process age and last failure.
- Added the privileged system.processes Router path and built-in com.system.process-monitor desktop application. The monitor refreshes live process metrics, supports search/sorting, selected-process history and last-error inspection.
- Process inventory is projected to a compact maximum of 32 records and remains below the fixed 32 KiB RTOS IPC payload budget in a 50-process stress test.
- Added per-process CPU work tickets for isolated graph handler execution, with one-core utilization separated from per-process budget utilization. The monitor also displays aggregate browser JS heap only where performance.memory is available.

### Fixed
- Graph handler and transform-node bodies no longer execute synchronously in the Kernel supervisor. Each body runs in a disposable Dedicated Worker with a 1200 ms watchdog and concurrency cap of eight.
- A synchronous infinite loop now terminates only its Worker; the main event loop remains responsive and later graph executions continue.
- Failed handler executions are recorded against the owning process without terminating unrelated processes.
- CPU accounting tracks in-flight work and correctly rolls over long-running work across one-second windows.
- Periodic process-monitor snapshots no longer create a durable permission-audit journal entry on every refresh.

### Verification
- Graph Worker infinite-loop regression verifies watchdog termination, main-event-loop heartbeat and successful subsequent execution.
- Process Manager and privileged inventory tests cover active CPU tickets, resource faults, capability denial and 32 KiB IPC bound.
- Focused Graph, Process Manager, compiler and RTOS tests: 42/42 passed.
- Full `npm run verify`: all JavaScript syntax checks passed; 363/364 tests passed. The sole failure is the existing deferred Permission Center catalog expectation for `process.memory.grow`, unrelated to process monitoring and Worker isolation.
- Root Console Root mode remains an explicitly privileged host-realm exception; arbitrary OS-level CPU and per-app JavaScript heap counters remain unavailable in browser runtime.

# Changelog


## Unreleased — Red-Team sandbox CSP probe and session-expiry handling

### Fixed

- The Red-Team Worker check now inspects the effective sandbox CSP instead of constructing a Blob Worker; the strict worker-src 'none' policy is preserved and expected Chromium CSP console violations are avoided.
- A Worker policy that permits sources is reported as FAIL; a missing policy is INCONCLUSIVE.
- The first RTOS ESTALE terminates session-bound attack probes and makes the audit INCONCLUSIVE; the UI catches render failures caused by an expired app session rather than emitting an unhandled rejection.
- Bumped the desktop → bootstrap → Kernel → Dynarouter → RTOS cache keys to prevent loading the older runtime modules seen in browser logs; rebuilt and re-signed the system Red-Team BAP as version 1.2.4.

### Verification
- Added regressions for denied/permitted/missing CSP directives, no Worker construction, and stop-on-first-ESTALE.
- Focused Red-Team/sandbox/RTOS run: 49/49 passed; signed BAP, provisioning and install regressions: 39/39 passed. Red-Team system package and archive are version 1.2.4.

## 0.9.14 — Native Dataflow graph editor

- Replaced the Drawflow graph editor with the native Dataflow DOM/SVG canvas.
- Added a schema-level toolbox, typed Data/Execution ports, SVG Bezier connections, node dragging, edge deletion and dynamic Switch/Sequence ports.
- Added the Multi-Execution CodeSpace inner-canvas preview.
- Removed Drawflow runtime bundles, styles, standalone editor, camera/validation adapters and the obsolete Drawflow smoke page.

## 0.9.5 — Root Console modes and active worst-case Red-Team

### Added
- Red-Team Lab 1.2.0: system ui.design/MD3 dashboard and a separate active worst-case assessment of BAP → RPC broker → Router/Permission Manager → Kernel → Root Console boundaries.
- Added attack probes for forged system identities, Permission Manager confused-deputy calls, guessed Root routes, direct Root handle discovery, parent/top WindowProxy escape, Function/AsyncFunction realm escape, Core prototype shadowing, capability/scope escalation, Kernel object-store reads, forged supervisor RPC messages and CSP Worker/Service Worker boundaries.
- Root Console now starts in Sandbox mode and uses an MD3 segmented Sandbox/Root selector. Root activation requires an explicit system-api.root.console Kernel grant; switching back or closing the console revokes it.
- Sandbox commands execute in a disposable Worker inside a nested opaque-origin iframe with a restrictive CSP, private result MessagePort and an eight-second termination watchdog.
- Added 3 worst-case exploit-runner tests and 8 Root Console tests; the system renderer now supports SegmentedControl and CodeBlock.

### Security
- Red-Team reports critical failure only when a privileged facade/Root handle is exposed or the Root proof reaches host execution; expected denials and missing endpoints are distinguished.
- Root Console checks the Root capability immediately before every host-realm command. Sandbox mode does not receive a host Core object or desktop DOM reference.
- Worker result delivery uses a private MessageChannel, not the Worker's ambient self.postMessage channel.

### Verification
- Targeted permission, Root Console, Red-Team and UI pipeline tests: 35/35 passed; `git diff --check` passed.
- Full `npm run verify`: 345/346 tests passed and JavaScript syntax check passed. The one remaining failure is the existing Permission Center manifest/catalog mismatch for `process.memory.grow`; it is outside this release's Root Console/Red-Team changes.
- The signed Red-Team Lab 1.2.0 package contains 8 entries and passes ZIP integrity validation.
- Browser/CDP execution of the new worst-case suite and the complete 56-scenario set remain outstanding; no Chromium binary or CDP endpoint was available on the target machine.

## 0.9.4 — Trusted binary package transfer across the Router boundary

### Fixed
- System Installer `.bap` preview/install/update keeps the native browser File/Blob in the trusted Kernel supervisor instead of trying to serialize package bytes through the 32 KiB RTOS IPC envelope.
- The narrow local-binary path is restricted to the base-image `com.system.installer` session, the trusted `com.system.app-manager` provider, the `system.app-manager` route and preview/install/update actions. Router capability, provider and compiled ExecutionGraph checks remain active.
- The compiled ExecutionGraph preserves the native File/Blob reference only for this exact trusted transfer; all other payload values continue to use normal structured cloning.
- Ordinary `system.app-manager` metadata operations continue to use the RTOS Worker/WASM route.
- Compiled Router graph execution now acquires and releases its CPU accounting ticket symmetrically, including failure paths.
- Bumped the desktop/bootstrap/Kernel Router module URLs so existing browser caches cannot retain the previous dispatch logic.

### Verification
- Worker/WASM integration: package inventory remains on RTOS; native `.bap` preview takes the trusted ExecutionGraph path without serializing the package body.
- Headless Chrome CDP selected a real 16,806-byte `.bap`; Installer rendered the Red-Team Lab 1.0.6 preview (7 files, 16,038 uncompressed bytes) with no UI error.
- Targeted Router/RTOS, Permissions, Installer and UI tests: 43/43 passed; Root Console tests: 8/8 passed.
- `npm run check`: passed.
- Full Node suite: 335/338 passed. Remaining failures are in unrelated Process Manager render-memory isolation and Worst-case Red-Team expectations; one process-descriptor assertion was intermittent and passed when the affected files were rerun separately.
- `git diff --check`: passed.

## Unreleased — Executable system Router Graph

### Added
- Added a typed immutable ExecutionGraph compiler with separate data/ExecutionSignal indexes, cardinality/type/cycle checks, bounded nested plans and per-route compiled source → Kernel → result subgraphs.
- Connected generic line/map Router calls and FS transform operations to the active graph generation and real registered Kernel handlers. Disconnected/disabled routes fail with ENOTCONN; unsupported active nodes fail with ENOSYS instead of pass-through.
- Replaced decorative UI graph layers with an executable SemanticVDOM → Renderer → optional Effects → Compositor Add pipeline.
- Replaced descriptive network child placeholders with explicit permission splitter, cache lookup, optional middleware, Kernel transport, cache commit and response stages; runtime behaviour follows the active compiled stages.
- Updated VisualGraph schema to version 10 and documented pending process-resource, Activities, App Screens and content/URI resolver work as not implemented.

### Verification
- `npm run verify`: 326/326 Node tests passed; the JavaScript syntax check passed.
- `git diff --check`: passed.

## 0.9.3 — Bounded UI rendering and compact RTOS wire format

### Fixed
- MD3 now applies its generated color palette through the root CSS theme instead of duplicating the full token map in every VDOM node.
- The system design service keeps the compositor's RenderObject internal and sends only the application-facing RenderedVDOM fields over RTOS IPC.
- Plain JSON objects and arrays now use native JSON representation in the RTOS wire format; explicit tagged values remain for undefined, BigInt, ArrayBuffer and typed arrays. Caller-supplied reserved marker objects are escaped.
- Permission Center activity snapshots include only the latest 32 display-ready audit events. The authoritative HMAC-linked append-only audit journal is unchanged.
- RTOS size errors now include the request/response direction, route and measured byte count for diagnosis; the configured 32 KiB IPC budget remains unchanged.

### Verification
- `npm run check`: passed.
- `node --test prototype/tests/*.test.js`: 313 Node tests passed.
- `git diff --check`: passed.
- Headless Chrome CDP visual smoke: Permission Center rendered its 14-package list; System Installer rendered the .bap picker, security profile/destination selectors and installed package inventory. Neither window displayed an RTOS IPC error.

## 0.9.2 — Red-Team permission boundary audit

### Added
- Rebuilt Red-Team Lab as 1.0.6: Kernel/Router boundary probes, undeclared-capability checks, Permission Manager identity probes, scoped-store traversal checks and a user-driven Allow/Deny verification flow.
- Added seven permission-security integration tests covering signed-manifest declaration, pending queue limits/expiry, exact Router scope checks, manager-session binding, trusted Allow/Deny events and uninstall cancellation.

### Security
- Kernel now rejects permission requests not declared by the installed signed manifest before creating a pending UI item.
- Permission requests are deduplicated by app/capability/scope, expire after five minutes, retain terminal state for ten minutes, and are bounded to eight pending requests per app/UID and 256 globally.
- Permission prompt decisions require a trusted browser click event; synthetic click dispatch cannot grant or deny a permission.
- Router stateless handler replacement rechecks the exact scoped capability instead of accepting an unrelated grant for the same capability ID.

### Verification
- `npm run verify`: 307 Node tests passed; JavaScript syntax check passed.
- Browser CDP test for a physical UI click and the full 56-scenario adversarial suite remain outstanding.


## 0.9.1 — Safe bootstrap defaults, installation profiles and Toolbox registration

### Added
- Added explicit `.bap` installation profiles: quarantine, isolation, elevated, root and system, with session/apps/priv-app targets and privilege-warning confirmation for elevated modes.
- Added a fixed safe install-default permission set and a separate, user-approved bulk Toolbox registration grant above ten nodes.
- Added regression tests for the exact ten-node threshold, pending bulk approval, root/system install confirmation, same-UID authorization, strict UI bootstrap grants and Root Console audit-before-execute behavior.

### Fixed
- Allowed only the fixed safe bootstrap set for trusted base-image UI roles, resolving the runtime startup failure while keeping Router graph editing, bulk registration, root console and unsandboxed execution outside automatic bootstrap.
- Added matching `kernel.router` RPC schemas and session binding for Toolbox node APIs.
- Refused explicit root/off session requests unless the installed package uses the corresponding confirmed root/system profile.
- Root Console now runs only as a dedicated trusted desktop UI; `rootConsole.execute` is absent from the `.bap` Core facade and RPC schema. It commits SHA-256 command metadata before execution and audits the result; it fails closed if durable pre-execution audit is unavailable and never stores command source text.

### Fixed
- Permission Allow/Deny now closes the overlay immediately; the requested capability is displayed in a larger primary-accent label.
- Permission Center and Installer now forward interpolation arguments to the localizer, so errors display their actual cause instead of literal error placeholders.
- Permission grant/revoke uses a short per-app durable lease instead of waiting on the global Kernel gate and unrelated audit flushes. Known audit-journal integrity/write failures still fail closed.
- The System Installer now receives its system.app-manager capability before first render through a Kernel identity-bound bootstrap exception scoped to com.system.installer; its UI no longer waits on a permission prompt before showing the package picker.
- System Installer select controls now receive shared MD3 styling.

### Verification
- npm run check: passed.
- node --test prototype/tests/*.test.js: 300 Node tests passed.


## 0.9.0 — Abortable sandbox RPC, System Extension archives and Publisher Trust

### Added
- Added RPC_CANCEL and per-request supervisor AbortControllers. Closing an app RPC broker aborts every active request.

### Fixed
- Permission grants and denials no longer re-read every file in an already boot-verified `.bap` package. The Kernel checks its HMAC-sealed registry descriptor and reuses the trusted in-memory manifest only while the descriptor remains identical; a cross-tab update, move or uninstall still forces full package/signature validation before a decision.
- Raised the default Router per-call watchdog from 5 to 15 seconds to tolerate slower mobile IndexedDB and WebCrypto operations while retaining a bounded fail-closed timeout.
- IndexedDB prefix listing now uses a primary-key range instead of cloning every record in the database for each namespace recovery query.
- Propagated AbortSignal through the sandbox network facade, Dynarouter middleware/transport and RTOS per-call dispatch. A single cancelled RTOS call no longer terminates its route Worker.
- Added a separate .bsm System Extension ZIP format with extension.json, payload.json, optional files/** resources and an Ed25519 publisher signature envelope.
- Added System Extension archive preview and explicitly confirmed staged installation APIs, plus tools/sign-system-extension.mjs for offline package signing.
- Added a durable Publisher Trust Store for Ed25519 SPKI keys, usage-scoped enrollment, revocation, atomic key rotation and listing. HMAC-sealed trust records use fenced per-publisher commits and fail closed on tampering.
- Connected dynamic publisher trust to both .bsm System Extension verification and .bap application installation; revoking a key immediately rejects subsequent package installs.
- Added a dedicated system-only system-api.publishers.manage capability, separate from ordinary extension lifecycle permissions.

### Security
- AbortSignal objects never cross structured-clone IPC; the broker strips signal from app arguments and forwards only a supervisor-owned signal.
- Cancelled network responses are not returned to the app or published to the checksum cache. Capability checks remain enforced before delivery/commit.
- .bsm archives are bounded to 50 MiB expanded content / 1000 files, reject symlinks, path traversal and unexpected paths, and require an injected publisher trust verifier. The default verifier remains deny-by-default.
- Publisher private keys are read from user configuration or an explicit environment variable and are not stored in the repository.

### Verification
- Added RPC cancellation/session-close, network transport cancellation/cache prevention and per-call RTOS cancellation regression tests.
- Added .bsm package parser, digest/signature, preview, confirmation and tamper-rejection tests; trust registry enrollment/revocation/rotation/HMAC tests; and dynamic .bap publisher revocation integration coverage.
- Full regression result is recorded in docs/status/SPEC-COMPLIANCE.md after the release verification run.

## 0.8.0 — Durable user-scoped filesystem, audit journal and atomic BAP updates

### Added
- Kernel-owned core.fs API with app-relative paths, explicit directories, regular files, symlinks, FIFO nodes, stat/lstat, list, unlink, rename and fsync.
- IndexedDB-backed user/app filesystem records with SHA-256 content integrity, separate HMAC seals, boot recovery and quarantine.
- Atomic durable file/tree rename, recursive parent-node creation, app uninstall cleanup, per-user/app quotas (16 MiB/file, 64 MiB total, 1024 nodes).
- files.user.read and files.user.write capabilities, separately scoped to the app data root and verified at every Kernel filesystem syscall.
- Narrow app-relative fs.* RPC surface with exact argument schemas and broker-bound session injection.
- Browser reload smoke coverage for file content, directory metadata, symlink resolution, FIFO metadata, fsync persistence, grants and uninstall cleanup.
- HMAC-linked append-only security audit journal with durable sequence/head, chain verification and fail-closed recovery.
- Cross-runtime app+user-FS fenced leases with durable grant refresh before each filesystem operation.
- Strict shared BAP manifest validation on install/update/boot recovery; staged signed updates with anti-downgrade, atomic grant reconciliation and declarative data migration.
- Signed first-party Permission Center package, listing app-requestable capabilities separately from system-only permissions.

### Security
- App code cannot provide physical /users/... paths, traverse outside its data namespace, use encoded separators, cross UID/app boundaries or follow symlinks outside its own data root.
- Read and write are independent capabilities. Missing/revoked grants deny the corresponding operation before file existence is disclosed.
- FIFO metadata persists, but buffered data and open descriptors are intentionally ephemeral across restart.
- Documentation explicitly distinguishes the browser IndexedDB filesystem model from a native mounted POSIX VFS.

### Verification
- npm run verify: 247 Node tests passed; npm run check passed.
- Chrome IndexedDB reload smoke passed: data and non-extractable CryptoKeys survived reload; lease contention returned EBUSY; BAP update 1.0.0 → 2.0.0 and data migration committed; grants restored/revoked correctly; FS recovery and uninstall cleanup passed; audit chain integrity verified; zero browser runtime exceptions.
- See docs/status/SPEC-COMPLIANCE.md for current partial/complete boundaries and remaining blockers.



## 0.2.0 — 2026-12-02

### Added
- Dynarouter network.egress pipeline with ordered request middleware and reverse-order response middleware.
- Pipeline graph generation is pinned across the full network round-trip.
- Scoped network.egress grants bind exact HTTPS origin and HTTP methods; network.configure protects middleware graph changes.
- Trusted system NetworkService with HTTPS-only transport, redirect denial, omitted ambient credentials, bounded bodies and transport-controlled header rejection.
- SHA-256 content-addressed network response caching and byte-quota LRU eviction.
- NetworkGraph view and editable Drawflow-based VisualGraph, ExecutionGraph and NetworkGraph.
- Drawflow 0.0.60 vendored locally with MIT license and SHA-256 provenance.
- Dynamic Node Inspector populated from selected Drawflow node metadata.
- SPEC v1.1 network and graph architecture addendum and point-by-point compliance audit.

### Security
- Application code has no direct network transport API; requests go through Core, Permissions and Dynarouter.
- Middleware URL/method changes are revalidated against the caller's original capability scope.
- Network response size and request body size are bounded.

### Tests
- Added network scope, deny-by-default, middleware order, redirect escape, checksum cache and LRU quota tests.

## 0.1.0 — 2026-12-02

### feature
- Initial independent browser prototype with an injected-module core and in-memory mock-kernel.
- Added .bap ZIP installer flow, in-memory manifest preview, HMAC-SHA-256 package verification, Zip Slip and archive-size limits, staging and atomic publication, installed-app listing and scoped-data uninstall.
- Added Dynarouter ui.design map pipeline with com.system.md3, com.system.bare and parallel effects.grayscale.
- Added MD3 semantic component tree, WASM seed-palette generation, spring shared-element popup and multi-user scoping.

### fix
- Kernel package verification is repeated after the untrusted installer preview; preview metadata is never trusted for installation.
- Invalid package paths, signatures, expanded archive size and file count fail closed.
- Uninstall removes application files, per-user scoped data and app-scoped grants.

### breaking
- Initial public API baseline: 0.1.0. No previous prototype API is supported.

## 0.3.0 — Window Layer & unified VisualGraph

- Replaced the static Router Settings page with a priv-app mounted through the Window Manager.
- Added Window Layer, focus/z-order, taskbar entries, drag, resize, minimize, maximize and close handling.
- Moved graph editing into com.system.dynarouter.ui; Drawflow remains locally vendored.
- NetworkGraph is now a focus/filter of the network region inside VisualGraph, not a second source graph.
- Added repeat-container and array input contracts. Window rendering expands per Window and emits keyed KeyValueObject[] surfaces.
- Added system priv-apps for window management, permissions and settings.
- Replaced decorative graph-page labels and fake status chrome with runtime-backed graph state.
- Added regression coverage for repeated graph expansion and array inputs.


- Added a protocol guard and a local HTTP launcher: direct file:// opening now explains why the module runtime cannot start; run.sh / npm run dev launch loopback HTTP and open the browser.

## 0.3.1 — Application isolation and bounded RPC

### Security
- Standard installed UI .bap apps now mount in opaque-origin iframes with sandbox="allow-scripts" only and a restrictive Content Security Policy.
- Application code receives a per-window MessagePort RPC client instead of a direct Core object. The supervisor binds the real session and injects it into session-owned API calls.
- Added a complete argument schema registry for every method exported by the sandbox API. A broker-side shape gate refuses undocumented methods.
- Added per-method RPC schemas and strict argument-count, required/optional property, pattern/range, depth, cycle, dense-array, prototype-key, typed-array, size and call-rate checks before Kernel dispatch.
- Removed callback-bearing Router stateless replacement from the sandbox API; callback methods are not implicitly serialized across realms.
- Added an app-bound VDOM bridge and scoped-store session injection; cache facade remains isolated to an app-specific prefix with a 4 MiB quota.

### UI and runtime
- Package-local relative JS imports are resolved through package-scoped import-map aliases; bare/external imports remain denied.
- Window Manager geometry is clamped to the available viewport, including portrait and landscape surfaces.
- Graph editor workspace and system shell use explicit minmax tracks to prevent implicit grid overflow. Short landscape windows use compact title/toolbars, a usable graph viewport and an expandable node palette.

### Tests
- Added schema validation, malformed RPC denial, undocumented API shape denial, nesting/cycle/sparse-array/prototype-key checks and sandbox callback boundary tests.
- Manually verified signed Red-Team Lab (17 checks), Privilege Boundary Probe and Permission Lab in opaque-origin iframes. Automated suite: 108 tests.

## 0.4.0 — Kernel-owned RTOS Router workers

### Runtime
- Added a valid WASM dispatcher compiler with a single kernel.ipc import, bounded one-page memory, route metadata, run(ptr,len) export and explicit typed route/scheduling/failure/state policy metadata.
- Added per-route dedicated Worker/WASM lifecycle, capability-bound IPC, typed-array/binary-safe wire envelope, boot and call watchdogs, HMAC Threadgen caching, and session-bound Kernel dispatch.
- Normal Router process/processMap and NetworkService requests automatically use the active RTOS route Worker when attached.
- Added route generation staging: candidate graph and Workers prepare before commit; a boot/compile failure rolls back the candidate; previous generation remains available until in-flight workers drain.
- Implemented fail-closed/stateless only; unsupported bypass/state-transfer policies are rejected, not silently simulated.

### UI and system lifecycle
- Router publication and VisualGraph commit are asynchronous and wait for RTOS generation preparation before exposing the new generation.
- Window Manager close/dispose awaits asynchronous app teardown; system service detach operations use async cleanup.
- Added responsive short-landscape graph editor compact mode and kept the node palette accessible through a drawer.

### Verification
- 126 automated tests passed before the final timer-binding change; rerun the full suite before release.
- Manual Chrome E2E created an environment in the browser, started the ui.design Worker/WASM route and returned a handler result through Kernel IPC with Worker status ready.
- Full Graph-to-WASM compilation, deterministic Worker scheduling, strict WASM app execution and versioned state migration remain technical debt.


## 0.5.0 — Kernel Modules and System Extensions

### Added
- Added trusted Kernel Nucleus facade and Kernel Module Manager with versioned ABI descriptors, dependency checks, per-method Module Bus capabilities, lifecycle watchdogs, health checks, staged publication, in-flight drain, rollback and recovery quarantine.
- Added System Extension Manager with separate system-module/patch/overlay descriptors, signed package digest checks, declarative reversible patches, extension-point preconditions, deterministic overlays, dependency/conflict checks, Safe Mode and rollback.
- Persisted Kernel Module and System Extension registries through the shared durable-state adapter.

### Security limits
- Publisher verification and module loaders are injected trust boundaries; defaults deny or return ENOSYS.
- No production publisher enrollment/revocation/rotation, isolated module runtime or signed extension installer is claimed.

## 0.6.0 — Durable Kernel State and schema migrations

### Added
- Added bounded Durable State Store with atomic IndexedDB transactions and strict durability, plus an explicitly non-persistent in-memory test/development adapter.
- Added separate non-extractable HMAC CryptoKey storage for pre-migration snapshots.
- Added transactional cross-runtime leases with random fencing tokens, renewal, expiry and safe release.
- Added signed N→N+1 migration descriptors, SHA-256 source verification, deterministic replay, HMAC pre-migration snapshots, per-step journals, crash resume and explicit rollback.
- Added per-root serialization, stale rollback denial and authorization-before-journal-read checks.

### Verification
- Migration and durable-state tests cover concurrent callers, lease loss, unauthorized resume, deterministic replay, recovery and stale snapshot rollback.
- Manual Chrome E2E confirmed IndexedDB data and non-extractable CryptoKey survive page reload; a second store instance is denied while a lease is held; HMAC rollback restores the pre-migration state.
- The full browser persistence check is currently manual; multi-tab crash-recovery automation remains technical debt.


## 0.7.0 — Persistent .bap registry and permission grants

### Added
- Persisted signed `.bap` package files and registry metadata in one Durable State Store transaction before runtime publication.
- Added Kernel HMAC seal over app registry metadata, including namespace, signed manifest envelope and exact file path set.
- Added startup package recovery: revalidate the publisher signature and registry seal; quarantine damaged or incomplete packages instead of exposing them.
- Made namespace moves update sealed durable metadata before changing the live package tree; uninstall atomically removes package and grant records.
- Persisted per-user/per-app permission grants with HMAC seals, scope and timestamp; boot restores only grants for an installed app and a capability requested by its signed manifest.
- Made grant revoke durable and quarantined tampered/invalid grants.
- Marked Kernel/extension/migration management capabilities as system-only so third-party `.bap` manifests cannot request them.

### Verification
- Added reconstruction tests for signed package recovery, namespace move, uninstall, damaged package quarantine, durable grant restore/revoke, grant HMAC tampering and install commit failure.
- Extended Chrome smoke to install a demo `.bap`, persist an app grant, reload the page, verify restored metadata/entry/grant, revoke the grant, uninstall the app and confirm cleanup.

### Remaining
- User-scoped filesystem content, append-only permission/audit history, publisher trust lifecycle and hardware-backed key custody remain open.


### Red-Team Lab 1.2.1 — UI recovery and probe isolation

- Isolated opaque-origin `navigator.serviceWorker` getter failures as a local `BLOCKED` result so the remaining worst-case probes continue.
- Added a tested local dashboard recovery surface for system Design route failures; audit controls, findings, consent status and transcript remain available.
- Red-Team Lab targeted tests: 13/13 passed; JavaScript syntax check passed.


## 0.10.0 — Kernel process tree and parameterized process launch

- Added process hierarchy semantics: Kernel PID, application root/container, per-window child process and Dedicated Worker child processes.
- Added structured-clone startup `args` to `Kernel.createSession()` and `process.spawn()`, with a 1 MiB cap, typed-array/ArrayBuffer support and rejection of cycles/accessors.
- Added process Worker API, signal handling, child messages, exit and tree cleanup. Child identity and resource limits inherit from the parent.
- Added explicit managed JavaScript heap accounting with process/ancestor quotas and peak/allocation metrics.
- Separated measured synchronous JavaScript CPU from asynchronous in-flight work.
- Resource Monitor inventory now paginates at 32 records per RTOS IPC response to preserve the 32 KiB transport cap.
- Verification: focused process and sandbox suites, 27/27 tests passing at this revision. Full engine heap and OS-level per-process CPU remain unavailable in browser runtime.


## 0.10.1 — Private Worker control plane and close lifecycle

- Replaced post-bootstrap Worker global messaging with a transferred per-process MessagePort for signals, RPC, execution samples, child messages and lifecycle frames.
- Public Worker `self.postMessage()` events are no longer consumed as Kernel control frames; the native port sender is captured before application module import.
- Direct `self.close()` is normalized into a Kernel process exit and cleanup.
- Window process launch options now carry structured-cloneable `args` into the child window session, exposed to the application as `process.args`.
- Verification: focused process/sandbox tests and real Chromium Worker integration cover typed startup args, SIGTERM/SIGCHLD, forged public control frames and implicit close.


## 0.10.2 — Unified Kernel process start path

- Added a synchronous, trusted Kernel `processStart` entry point for the desktop supervisor.
- Migrated all desktop-owned launches (system services, built-in app roots, installed app roots, authorization sessions and app-window children) away from direct `kernel.createSession()` calls.
- App code continues to use `core.process.spawn()` for child Workers; the Kernel PID remains a unique bootstrap-owned process.
- Added tests for root/child process start, startup arguments, inherited identity and Kernel PID protection.


## 0.10.3 — Move every mutable application between namespaces

- Added move actions to every mutable installed package, including Elevated, Root, System and session-scoped installs; base-image components remain immutable.
- Moving a package to /apps revalidates the requested permissions, revokes namespace-incompatible and install-profile auto-grants, and downgrades Elevated/Root/System to Isolation.
- Durable namespace, install mode, requested capabilities, auto-grants and grant revocation commit together before live paths move; old process sessions are invalidated.
- Session-scoped packages can switch between /apps and /priv-app without being persisted.
- Installer UI now shows the actual namespace for session-scoped packages and asks for confirmation in both move directions.
- Verification covers both namespaces, all privileged profiles, stale session revocation, durable grant cleanup and UI actions.

## 0.10.4 — Resource accounting accuracy and enforcement

- Removed the experimental DOM-size estimate; it no longer participates in the process inventory or resource limits.
- Resource Monitor distinguishes exact Kernel-owned ArrayBuffer heap, explicit memory-quota usage, RenderObject serialized payload quota, and Chromium's shared V8 renderer heap when the browser exposes it.
- Shared renderer heap is never allocated to individual logical process IDs; unsupported browser metrics show N/D rather than a false zero.
- Measured synchronous JavaScript CPU samples now enforce process and ancestor budgets. Window processes are terminated through Kernel on quota violation; Worker violations use the private control channel.
- Added regression coverage for ancestor CPU budget enforcement.


## 0.10.4 — Signed system packages and boot recovery

- Replaced the production hard-coded system app bootstrap with 13 individual Ed25519-signed .bap packages served from the local repository.
- First boot installs each verified system package into /priv-app. A durable bootstrap marker prevents later boots from downloading the repository or package archives again.
- System roles, boot order, exported service/UI entry points and bootstrap capabilities are declared inside the signed BAP manifest and revalidated by Kernel.
- Desktop service/UI registration now loads each package's code and relative dependencies from Kernel-owned package storage; no direct system-app source imports remain in desktop.js.
- Added per-app repository update checking, semantic-version comparison, signature preview and atomic Kernel updates. Installer package advanced to 0.2.1.
- All installed packages, including system packages, can be moved individually between /apps and /priv-app while retaining verified identity.
- VFS startup now defers app-data recovery to first access per (uid, appId). Owner records are validated and invalid entries quarantined under the fenced owner lease.
- Hardened optional notification controls so a missing button cannot abort the inline loader before desktop.js starts.


## 0.10.5 — Graph Editor responsive UI and system design integration

- Graph Editor obtains MD3 theme tokens through the system ui.design pipeline and follows active theme changes.
- Reworked phone layout around a full-viewport pannable canvas with toolbox and inspector overlay sheets.
- Added reachable mobile zoom controls, larger touch targets and automatic inspector access after node selection.
- Bumped Graph Editor package manifest to 0.2.2; rebuild and re-sign the system BAP repository before deployment.


## Unreleased — Package Manager transaction safety and UX

### Fixed
- Prevented the running Installer from moving, updating or removing its own App Manager/Design/Localization service providers, the Installer itself or the Permissions Manager. The restriction is enforced in the privileged App Manager service (`EPERM`), not only by hiding UI controls.
- Protected system components are visibly identified and no longer display destructive actions that would invalidate the live management stack. Ordinary and non-critical system UI packages retain individual management actions. The boot supervisor refreshes the repository catalogue on startup and applies newer signed system packages before starting providers, so protected services still receive updates safely.
- Inventory refresh now preserves the last complete package list until the replacement inventory has been fetched and validated. Refresh errors are shown without blanking the inventory or hiding a completed package operation.
- Increased compact inventory pages from 12 to 48 summaries, reducing multi-page races for normal system installations; renamed namespace filters to user-facing labels and clarified package counts.

### Verification
- Added regression coverage for protected service update/move/uninstall rejection, protected inventory metadata and catalogue-only checks on subsequent boots.
- Application Installer bumped to 0.2.3; App Manager Service bumped to 0.2.2.


### 0.10.6 — исправление проверки кэша системных пакетов
- Загрузчик больше не доверяет только версии в метаданных записи IndexedDB: он разбирает manifest каждого кэшированного BAP и сверяет id, версию и наличие подписи с каталогом.
- Несовпадающий кэш автоматически обходится загрузкой свежего архива с `no-store`; свежие байты проверяются до записи в кэш.
- Ошибка метаданных теперь сообщает ожидаемые и фактические id/версии.
- Обновлены cache-busting версии загрузчика и desktop entry.


### 0.10.7 — экран начальной загрузки и прогресс развёртывания
- Добавлен независимый ранний экран Baklava, отображающий фактический прогресс подготовки ядра, системных пакетов, служб и рабочего стола.
- Установщик передаёт этапы проверки, загрузки, проверки подписи и установки каждого системного BAP.
- При ошибке экран сохраняется с техническими подробностями, повторным запуском и копированием диагностики.
- Предварительная проверка архива теперь читает ZIP и манифест напрямую, а не через интерфейс File preview; несовпадающий кэшированный пакет заменяется свежим из репозитория.


### 0.10.8 — Graph Editor interaction and toolbox nodes
- Node dragging now starts from the node surface rather than only its header; ports and controls retain their own actions. Pointer capture and pointer-id ownership prevent interrupted/out-of-range drags from snapping back.
- Node geometry is no longer remeasured on every pointer movement, and wire rendering no longer runs an idle animation loop.
- Toolbox entries now render miniature graph nodes through the editor's node renderer, showing real port rows and a nested CodeSpace preview instead of generic decorative cards.
- Drag/drop uses the viewport coordinate transform and explicit nested-graph target, and reacquires the current nested context after graph rendering.
- Graph Editor package bumped to 0.2.3.


### 0.10.9 — Graph Toolbox preview surface
- Removed the decorative toolbox card wrapped around each node preview.
- The rendered graph node itself is now the sole visible toolbox item, uses the full available width and is not scaled down into a nested miniature.
- Preview ports, title and nested CodeSpace hint remain part of the node surface; redundant outer labels, padding and borders are gone.
- Graph Editor package bumped to 0.2.4.


### 0.10.10 — Graph Editor wire zoom and selection persistence
- Root and nested wire SVG viewports now keep their intrinsic graph-space dimensions before applying the shared zoom transform; this prevents the SVG from receiving the zoom factor twice while the node layer receives it once.
- Node selection is no longer cleared by the synthetic click that Pointer Capture can retarget to the canvas after pointerup. Blank-canvas deselection remains on pointerdown.
- Added regression assertions for root/nested wire dimensions and click selection behavior.
- Graph Editor package bumped to 0.2.5.


### 0.10.11 — Graph Editor wheel zoom
- Wheel over the root or nested graph viewport now zooms around the pointer without requiring Ctrl/Meta.
- Browser page scrolling is prevented only while the pointer is over a graph viewport; toolbox, inspector and the rest of the page keep normal scrolling.
- Nested CodeSpace retains independent wheel zoom; the capture listener prevents duplicate zoom during bubbling.
- Graph Editor package bumped to 0.2.6.


### 0.10.12 — Real UI graph and post-compositor Display Effects
- Replaced the old Renderer → Effects → Compositor ordering with a connected VisualGraph: SemanticVDOM → Renderer → Compositor Add → system Display Effects → Screen Output.
- Compositor Add now reads its base RenderObject from the actual connected constant node; it no longer synthesizes the base independently of the graph.
- The mandatory Display Effects system node consumes the completed RenderObject and emits a typed DisplayFrame. Individual visual filters can be disabled without bypassing the system stage.
- Grayscale now validates the composited RenderObject and produces a DisplayFrame; the trusted host applies the registered CSS filter to the detached final surface before attaching it to the screen mount.
- Added runtime checks for real data/execution paths, stage order, compositor input wiring, and port types; removed the former metadata-only effect test.
- VisualGraph schema bumped to 13. Design Service BAP bumped to 0.2.0 and Graph Editor BAP to 0.2.7, forcing the next signed-package boot cycle to migrate both sides together.


## 2026-12-05 — Process lifetime and activity launch

- Removed the per-parent child-process count quota. Ordinary `process.spawn()` descendants remain recursively owned by their parent process tree; global PID-table and maximum nesting guards remain in force.
- Added `core.process.startIndependent()` for app-owned process roots that survive closure of their launcher. One active independent process per app/user is free; additional concurrent or subsequent starts require the on-demand `process.detached.multiple` permission.
- The Kernel reserves independent-start slots before waiting for a permission decision, preventing concurrent launches from bypassing the first-process allowance. Independent processes remain bound to the app package and are terminated on uninstall/update.
- Added independent-process anti-fork-bomb guards: 8 active/pending per app/user, maximum independent launch lineage depth 8 (inherited through ordinary descendant workers), and 8 independent start attempts per rolling minute. These do not limit ordinary descendants or Activities.


## 1.0.3 — Baklava Files

- Hardened application teardown: pending system dialogs are no longer closed through session-bound RPC after the Kernel process starts invalidating the app session; stale asynchronous work no longer updates a disposed view.
- Added serialized latest-navigation handling so location changes made during a file operation are queued instead of silently dropped.
- Switched file reads/writes, copies, downloads and uploads to explicit 12 KiB transfer handles; enforced the 16 MiB VFS file limit and bounded recursive folder operations.
- Added list metadata actions, image/audio/video previews, drag-and-drop upload, localized status labels and keyboard shortcuts.
- Added a second private editor screen Activity embedded into the main preview pane through Activity Manager; its strict input schema and same-app allowlist prevent other applications from embedding it. Switching files or directories now prompts before discarding unsaved editor changes.
- Folder copy is supported; cross-namespace copies reject symlinks/FIFOs and clean partial destination trees on failure.
- Verification includes stale-session teardown, bounded transfer usage and file-manager feature regression checks.


## 2026-12-05 — User-installable audio apps, background Activities and Graph Editor wires

- Added ordinary signed BAP com.baklava.tone-player (1.0.0): requests the exact audio.out.speaker capability and plays one 440 Hz sine tone for one second after consent and a user gesture.
- Added ordinary signed BAP com.baklava.audio-nodes (1.0.2): no icon asset or desktop shortcut; a non-exported background screen Activity starts in an off-screen inert host, returns MOUNTED immediately, then waits for the user's registration permission asynchronously and registers six app-owned audio-processing Toolbox nodes. Update/uninstall removes only its registrations and Activity.
- The bounded DSP implementation is a capability-gated built-in audio.fx.process Router primitive. Audio Nodes is not a system package or service.
- Added the ordinary-BAP background Activity supervisor; it uses the app's normal sandbox, process identity and declared grants. The hidden host stays rendered off-screen (not display:none) so Chromium boots the sandbox iframe.
- Graph Editor 0.3.8 refreshes contributed Toolbox definitions on focus/visibility return without recreating the graph or losing search/expanded-category state. It supports selecting connections, deleting with Delete/Backspace or Inspector, and draws wide wire hit targets above node surfaces while preserving port connections.
- Kernel scoped temporary filesystem writes for /tmp/scoped, /cache/scoped and /tmp/dom remain owner-scoped and non-durable; the Root-profile system filesystem path handling remains separate from protected user/Kernel mounts.
- Repository generation includes Tone Player 1.0.0, Audio Nodes 1.0.2 and Baklava Files 1.0.4 as ordinary signed packages; the base image remains at 16 system packages.

## 2026-12-05 — System EditorField camera and gestures

- Replaced the finite graph canvas with an effectively unbounded virtual camera window that recentres independently on both axes before browser scroll limits; graph coordinates and active pointer drags remain stable during rebasing.
- Moved the dot grid to the fixed viewport and derives its phase from the graph-space coordinate at the visible origin, keeping it aligned during scrolling, proportional zoom and rebasing. Native scrollbars are hidden.
- Standardized gestures for root and nested fields: wheel scrolls vertically, Shift + wheel scrolls horizontally, Ctrl/Meta + wheel performs interpolated multiplicative zoom anchored to the pointer, and primary-button drag on empty background pans the active camera. Middle-button drag and touch pan/pinch remain supported.
- Kept EditorField camera ownership in the system Design runtime. Graph Editor uses system-owned camera handles; sandboxed BAPs can construct a serializable semantic EditorField and open it through the system Design surface without receiving DOM or camera objects over RPC.
- Graph Editor signed system package `0.3.8` contains no private camera implementation. Live Chromium verification confirmed a ~2-million-pixel virtual workspace, hidden scrollbars, normal/Shift/Ctrl wheel behavior, pointer-anchored multiplicative zoom, blank-background drag, and graph-coordinate preservation during camera rebasing.


## 2026-12-05 — Graph port hit-testing

- Fixed node/port clicks being swallowed by the SVG overlay: the EditorField SVG root is now pointer-events:none; only edge hit paths opt back in with pointer-events:stroke.
- Graph Editor advanced to 0.3.10. Wire paths stay on top visually, but output/input ports and node surfaces receive their own pointer events.


### 2026-12-05 — strict application capability boundary and routed audio
- BAP sandboxing is now invariant across profiles, including Root/System and legacy `sandboxMode: off` hints. Browser-native audio/media, network transports, device, Worker, notification, file-picker and storage APIs are denied before app code; CSP blocks media, network and worker resource channels.
- Moved audio output and DSP behind distinct managed `audio.out.speaker` / `audio.fx.process` grants and Kernel-owned Router providers. Removed the early DSP fallback that bypassed the applied graph. A broken route now fails closed with `ENOTCONN`.
- Tone Player now streams bounded sample frames through the session-bound Router instead of creating its own AudioContext. Audio Toolbox declarations separately require DSP/output permissions at execution time.\n
## 2026-12-05 — System audio mixer and Volume activity

- Added one Kernel-owned audio mixer on the existing speaker Router route, with media/notification/alarm categories, separate grants for notification and alarm, per-app media gain, and persistent system volume settings.
- Added the signed Volume system activity 0.1.4 and the System Design API VerticalSlider component; desktop exposes the activity as a system app.
- Application iframes receive mediated AudioContext/Audio facades for oscillator, gain, buffer-source and PCM WAV data URL playback. Frames are validated and forwarded through the authenticated speaker Router. Native destinations and direct media elements remain blocked; Worker audio globals remain absent.
- Tone Player package advanced to 1.0.2 and labels its test output as media; Permission Center advanced to 1.0.7 and lists the separate audio permissions.

- Volume layout refined: media, notifications and alarm are now three equal horizontal channel cards; narrow screens keep the channel row horizontally scrollable. VerticalSlider now uses a custom System Design track/fill/thumb with an invisible accessible native range input; value updates continuously while dragging.\n- Volume package 0.1.2 now declares its main screen as a desktop Activity, so it is launched through the ordinary Activity Manager contract rather than a bare system UI export.\n
- Fixed the missing Desktop Host inventory imports; trusted system UI packages with a screen-bearing main Activity (including Volume) now appear as desktop shortcuts and resolve through the Activity Manager.


## Unreleased — Independent desktop shortcut flag

- Restored the optional signed BAP `manifest.desktop` boolean (default `true`) as a package-level desktop-shortcut visibility control.
- Kept `activities[].screen` as an independent property of an Activity. A visible desktop shortcut requires both `desktop !== false` and a screen-bearing `main` Activity.
- `desktop: false` hides only the shortcut; package installation, background Activities, Package Manager inventory and programmatic launch remain available.
- Kernel desktop-layout validation and recovery now apply the same two independent checks as the desktop inventory.\n- Audit journal append now uses a prefix count and authenticated tail read instead of loading and cloning every historical audit record on each permission decision.\n
- BAP data migrations now stage copied file blobs until the final package/data commit, clean up source blobs only when no migrated descriptor retains them, and avoid premature durable writes during legacy inline-record conversion. Rename/delete do not read file payloads; copy reads and verifies only its declared sources. Regression tests cover copy+delete, blob reclamation, owner isolation and failed multi-lease commit atomicity.

- Graph Editor 0.3.18: wire endpoints now derive horizontal insets from each rendered port radius and the SVG X-axis screen scale; EditorField retains zoom interpolation with a shorter, lighter easing curve for touch responsiveness. Added per-window `core.input` (pointer snapshots, swipe, wheel, multi-touch pinch/rotation) guarded by `input.events`; all install profiles except quarantine receive the grant automatically.


## Unreleased — UX architecture requirements

- Specified a dedicated UX Service separate from the existing UI/Design renderer, including migration of popup/dialog orchestration, declarative nested adaptive layouts and mandatory horizontal/vertical split templates.
- Specified default `text-editor` resolution and Activity-based editor embedding into a UX layout, including exact-scope embedding consent and a Kernel-brokered isolated live working-document option with atomic authorized commit.
- Layout runtime, default editor workflow and isolated Document Broker are implemented. Remaining UX work is listed in the newer Document Broker entry above.

## Unreleased — UX Service implementation slice

- Added the signed `com.system.ux` system service and `system.ux` route for a validated, bounded, nestable layout-template catalogue.
- Added app-facing UX layout composition with named slots, split dividers, keyboard adjustment, resize observation and adaptive horizontal/vertical modes. The public popup/dialog methods use the core.ux facade and ux.* RPC namespace; Design remains the semantic visual renderer.
- Added `core.defaults.get(role)` and a `text-editor` default role on Baklava Files' editor Activity. Files now mounts its navigation Activity in one pane and embeds the selected default editor Activity in the adjacent pane.
- Cross-app default editors still require exact-scope embedding consent and target manifest opt-in; same-app editor embedding remains within the app's Activity policy.


## Unreleased — Router generation publication races

- Serialized signed Threadgen artifact read/verify/rebuild/sign/write transactions per cache slot so overlapping generations cannot delete or publish each other’s WASM artifact.
- Prevented a late READY from an older Router Worker generation from replacing a newer active generation; stale workers are terminated and the stale publication is rejected.
- Limited staged generation startup to two concurrent replacement Workers, avoiding bursts while old-generation Workers are still active.
- Kept the original 3-second boot watchdog; correctness no longer depends on extending startup timeouts.
- Serialized VisualGraph durable-lease acquisition through the Kernel retry helper, so concurrent commits wait for the lease handoff and then receive `ESTALE` after re-reading the committed generation instead of leaking a transient `EBUSY`.
- Verified ten-route staging and repeated actual Graph Editor Apply in Chromium; ten consecutive updates succeeded in 104–206 ms each and the isolated test graph was restored afterwards.

- Corrected `core.input` policy: `input.events` is the baseline capability for the owning application iframe and is available without a permission prompt in every install profile. The API remains window-scoped; system-wide input capture, injection and cross-app control are not exposed and must use separate explicit-consent capabilities. Added recovery/profile/relocation/update regression coverage.


## Unreleased — Adaptive WebP render surfaces

- Added a post-theme raster presentation pass for dense semantic subtrees. It compares the real tagged RTOS subtree size with the captured WebP byte size and replaces visual paint only when the image is at least 18% and 512 bytes smaller.
- Retains the full original DOM underneath the image, so browser hit-testing, focus, accessibility, field controls and app event forwarding keep their original elements and coordinates.
- Refreshes the frame on DOM changes, input, click, pointer movement, scroll, focus, resize, CSS animation, active canvas drawing and video playback. Canvas, SVG and same-origin/CORS-enabled images can be painted; unsupported or tainted subtrees stay on the normal DOM renderer. Focused text inputs and active selections return to live DOM paint for native caret/selection visibility. If a later frame stops winning the size comparison, live DOM paint is restored rather than retaining stale pixels.
- Added a Chromium smoke test covering actual WebP capture, byte comparison, interactive click delivery, dynamic frame refresh and clean fallback/teardown.


## Files 1.0.17
- Removed the silent 1024-entry directory listing cap; the Kernel remains responsible for filtering entries by the active session's VFS authority.
- A single failed metadata lookup no longer aborts a directory listing or hides readable siblings; the listed entry remains visible with unknown size.


## Files 1.0.18
- Replaced the cramped mobile files/editor split with full-screen destination switching; the editor has an explicit return-to-files control. Desktop retains the resizable side-by-side layout.


## 2026-12-12 — Modular browser entrypoint (Issue #1)

- Replaced the hand-maintained browser HTML monolith with a thin 21-line `prototype/web/index.html` manifest and independently owned first-boot, desktop-shell, window-template, system-overlay and runtime-notice fragments.
- Added deterministic offline assembly to ignored `prototype/.build/web/index.html`. Include traversal/cycles, unresolved directives, duplicate DOM IDs and inline executable scripts are rejected. The server serves the assembled document without browser-side fragment fetches.
- Extracted boot progress/degraded-start handling and runtime error/diagnostics UI into named runtime modules; `host-entry-loader.js` preserves the `file://` instruction before ESM startup; `host-entry.js` defines and tests the initialization order before desktop import.
- Added `npm run build:web`; dev startup and `prototype/run.sh` assemble before serving. Documented source ownership, generated output and workflow.

## 2026-12-12 — Root entrypoint and on-demand module loading

- Added permanent repository-root `index.html`; it is the browser's real document and is never generated or overwritten by a build.
- Added root-scoped `service-worker.js` with network-first revalidation and Cache Storage fallback for already downloaded same-origin HTML/CSS/JS/WASM/custom files. Actual 4xx/404 responses are preserved; signed BAP archives remain under the package cache.
- Added `prototype/runtime/module-loader.js` to fetch every HTML fragment and stylesheet independently, load local vendor dependencies, and expose same-origin custom-file/module loading.
- Updated the development server to serve the root entrypoint and Service Worker while preserving the single runtime under `prototype/`; removed HTML assembly from run, dev, build and verify commands.
