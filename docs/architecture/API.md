# Public API — prototype 0.9.0

All public calls are exposed through createCore({kernel, modules}).

## Network API

| API | Contract | Example |
|---|---|---|
| core.policy.request(session, "audio.out.speaker", {path, mode?, io?}) | Request a grant scoped to one exact Router path. The permission UI must approve it. | core.policy.request(session, "audio.out.speaker", {path:"audio.out.speaker"}) |
| core.policy.request(session, "network.egress", {origin, methods}) | Request an exact HTTPS-origin and HTTP-method grant. The permission UI must approve it. | core.policy.request(session, "network.egress", {origin:"https://example.com", methods:["GET"]}) |
| core.policy.request(session, "network.configure") | Request permission to attach or detach this app’s owned middleware in the shared system egress pipeline. | core.policy.request(session, "network.configure") |
| core.network.request(session, url, options) | Send an HTTPS request through Dynarouter network.egress, the Kernel transport and checksum cache. | await core.network.request(session, "https://example.com/file.bin", {maxBytes: 1048576}) |
| core.network.detachHandler(session, handlerId) | Detach a middleware node owned by the calling app. Requires owner identity. | await core.network.detachHandler(session, "vpn") |
| core.network.status() | Return NetworkGraph nodes, middleware handlers, graph generation and cache quota. | core.network.status() |
| core.cache.status() | Return object count, byte usage and configured quota. | core.cache.status() |

### Network security contract

- network.egress scope is exact origin + allowed methods. A grant for one origin or method does not authorize another.
- Only credential-free HTTPS URLs are accepted. Automatic redirects are disabled; URL changes by middleware are checked against the original permission model.
- The system driver omits ambient credentials, rejects transport-controlled headers, bounds request and response sizes, and denies unsupported methods.
- GET 2xx responses are stored by SHA-256 object hash. Authorization requests are not cached. Cache hits still require a live network grant.
- Cache reads recompute SHA-256. Quota enforcement uses least-recently-used eviction.
- Standard third-party UI .bap applications call core.network.request/status and owner-scoped detachHandler through the sandbox RPC facade. Callback-bearing attachHandler is intentionally not forwarded across the MessagePort boundary in this prototype; middleware registration remains in the trusted system Router provider until a bounded reverse-callback protocol is implemented.
- The generic createCore API used by trusted system applications is broader than the API shape exported to an untrusted .bap. Never infer that a method on a privileged module is exposed to sandboxed apps.

## Existing API

Existing APIs remain documented in prototype 0.1.0: layout, animation, VDOM, cache, app manager, Dynarouter line/map routes, permissions, scoped storage, MD3 design pipeline and System Installer. The new core.network methods are additive; router contract adds attachPipelineNode/processPipeline.

### Kernel Router provider registration

`core.kernel.router.attach(session, pathId, handler)` registers a line-route provider. Ordinary paths require the exact path capability grant. A path marked `delegatedAuthorization` may be registered without an app-owned grant only by the exact trusted provider named in that path's `systemProviders` descriptor; other applications are rejected. For such delegated routes, the provider handler is responsible for authenticating and authorizing every caller. This is used by system-owned services such as UX and does not grant applications provider-registration rights.


## Activities and embedded application screens (0.9.0)

The installed .bap runtime exposes the following host-controlled API inside the opaque-origin application iframe:

The `mount(root, { core, session, windowId })` context includes an immutable session descriptor (`appId`, `uid`, `sandboxMode`, `processId`, `args`, and informational `isPrivApp`). `isPrivApp` reports whether the signed installed package identity has `privileged` or `root` level; it is UI metadata only and never grants authority. Every privileged operation still requires its exact Kernel capability and profile checks.


| API | Contract | Example |
|---|---|---|
| core.activities.startActivity(intent) | Launch an exported activity by {appId, activityId, data} or by action / MIME match. The supervisor validates manifest declaration, typed input and target lifecycle. | await core.activities.startActivity({appId:"com.example.viewer",activityId:"details",data:{itemId:"42"}}) |
| core.activities.finishActivity(result?) | Finish the current window activity or the current embedded activity. | await core.activities.finishActivity({saved:true}) |
| core.activities.embedActivity(intent, containerElement) | Mount an explicitly embeddable target activity into a DOM container owned by the caller's iframe. Returns a surface handle. | const surface = await core.activities.embedActivity({appId:"com.example.viewer",activityId:"details",data:{itemId:"42"}}, document.querySelector("#preview")) |
| surface.update() | Request a geometry refresh after programmatic layout changes. Resize and scroll are observed automatically. | surface.update() |
| surface.dispose() | Remove the embedded surface, terminate its child process and release observers/parent ownership. | await surface.dispose() |

An activity may be declared in `manifest.activities` with `id`, `entry`, `exported`, `screen`, activity-level `defaultRoles`, `embeddable`, `embeddableTo`, `actions`, `mimeTypes`, `launchMode` and `inputSchema`. A package may declare up to 64 activities and may have many `screen: true` activities. The implicit main activity uses `manifest.entry` when no explicit `main` descriptor exists. `inputSchema` supports bounded primitive object properties only; additional properties are rejected. Cross-app launch requires `exported: true`.

**Application navigation contract:** each independently navigable screen must be a separate manifest Activity with its own stable `id` and `entry`. Apps must use `core.activities.startActivity()` / `finishActivity()` and the system Activity Manager for transitions; custom full-screen DOM routers, private screen stacks, or hiding/swapping independent screen trees inside one Activity are not permitted. Local tabs and transient panels that are not separate screens may stay within an Activity. Activity Manager is responsible for the in-memory task stack, Back navigation, lifecycle and result delivery. Persisting the stack across system restarts is not required. The prototype implements in-window push/pop and process isolation; cross-app result delivery and suspended-Activity crash recovery remain under development.
An ordinary package appears in the desktop launcher only when `manifest.desktop !== false` and it declares `activities[]` with `id: "main"` and `screen: true`. The optional `manifest.desktop` boolean defaults to `true`; setting it to `false` hides only the desktop shortcut and does not disable the package, its background Activities, Package Manager visibility or other launch mechanisms. The `screen` property describes that Activity and remains an independent requirement: `desktop: true` cannot turn a process-only main Activity into a screen. Icon asset metadata is also independent; a missing icon image uses the desktop's fallback artwork. The trusted desktop launcher dispatches an ordinary installed-app icon click through `ActivityManager.startActivity({appId, activityId: "main"})`; it does not call Window Manager directly. The desktop provider's live Kernel process session is captured by the Host API at mount time, never accepted from application input. Activity Manager validates caller/target liveness, cross-app `exported` policy and typed intent data. Trusted base-image system UI uses its separately supervised system-UI lifecycle.

Applications declare the array of roles they can provide in `manifest.defaultRoles`. Each role must be assigned to exactly one screen activity through that activity's `defaultRoles` array. For example, an app can set `manifest.defaultRoles: ["desktop"]` and declare a `home` activity with `screen: true, defaultRoles: ["desktop"]`, plus any number of other screen activities for its panels and subviews. The host mounts only the designated `home` activity as the desktop; it does not treat every screen activity as a separate desktop candidate.

Embedding is opt-in. For internal embedding, the target activity must set `screen: true`, `embeddable: true` and `embeddableTo` containing the same app ID; it may remain `exported: false`, and no cross-app embedding capability is required. For cross-app embedding the target must additionally set `exported: true`, allowlist the caller ID (or `*`), and the caller must receive `application.screen.embed` for the exact `{targetAppId, activityId}` scope. Elevated install does not auto-grant this permission globally. Each embedded screen is a separate sandboxed iframe and Kernel process; no DOM, JS object, storage or source-app state is shared. Every screen has its own content layer and child-activity layer, so embedded screens can host further screen activities. Each caller process may own at most four direct embedded surfaces. Closing a parent, unmounting a package or disposing a handle closes descendant surfaces and child processes recursively.

Action/MIME matching currently succeeds only when exactly one activity matches. Per-user default resolution is implemented for the `text-editor` role; a general action/MIME chooser, URI-scheme routing and persistent Activity/task-stack semantics remain pending. Ambiguous matching returns EAMBIGUOUS.

### Default editor, UX layouts and document sessions (required API contract)

The Default Applications service exposes a session-bound lookup through `core.defaults.get("text-editor")`. It returns a verified app/activity descriptor for the selected `text-editor` role, not executable objects or caller-controlled code paths. Selecting a default handler does not grant permission to embed it. Cross-app embedding still requires the exact `application.screen.embed` grant and target manifest opt-in.

The signed UX Service validates nested layouts and provides the app-facing core.ux composition and popup/dialog namespace. core.ux.createLayout() returns a layout handle with named slots, Activity embedding, split ratio updates, responsive mode changes and disposal. Built-ins include horizontal/vertical splits, tabs and a single-content layout. Pointer and keyboard divider adjustment and embedded-surface geometry updates are implemented. UX owns the app-scoped popup handles and parent/child cleanup; the Design renderer remains responsible for the portal's visual tree, modal semantics, focus containment/restoration and Escape behavior. The public RPC method surface uses ux.*; a legacy alias exists only inside the sandbox for older applications. `core.ux.openMenu(Menu(...), {anchorId})` adds system-owned anchored menus with outside/Escape dismissal, arrow/Home/End navigation, focus handling and selection cleanup. Escape, Alt-Left and BrowserBack close the top UX overlay before invoking the current Activity back route. `prefers-reduced-motion` is enforced at host/sandbox CSS level and by native system transition helpers.

The Files workflow uses independent navigation and editor Activities in one app window. The selected default text-editor Activity is resolved by core.defaults.get(text-editor) and embedded into the adjacent slot. Cross-app targets require a separate exact application.screen.embed grant and publisher opt-in; the selected default role itself grants no embedding or file access.

`core.documents` exposes the isolated Document Broker: `open(path, target)`, `readChunk(documentId, offset, length?)`, `status(documentId)`, `beginWrite(documentId, size)`, `writeChunk(documentId, offset, bytes)`, `abortWrite(documentId)`, `reset(documentId)`, `commit(documentId)` and `close(documentId)`. `open` resolves and pins the canonical VFS path through the caller's Kernel session and returns only an opaque document ID, size, chunk limit and Kernel-derived `readOnly` flag. The embedded editor receives no source path and cannot access the VFS by path. Handles bind owner session/origin to exact target app distribution, owner UID, Activity ID, embedded intent and target process. The Broker independently derives source write authority from the resolved mount and current exact grants; editor intent flags cannot elevate it. Documents use bounded service-owned memory, max 16 MiB/file and 12 KiB/chunk, with expiry/cleanup. Memory and per-owner document slots are reserved before asynchronous snapshot reads so concurrent opens cannot bypass quotas. Files observes staged/saved state through `status()`; text/HEX edits stage after 220 ms and status is polled by Files every 450 ms. `commit` passes the owner session, expected SHA-256 content hash and opaque VFS object-version ID into one atomic Kernel filesystem write, revalidating current write authority and both source identities under the relevant durable filesystem lease. A changed, replaced or removed source fails closed with `ESTALE`; the staged copy remains available for conflict recovery. Source symlinks are resolved before the snapshot and checked again after chunked reading to prevent path-retarget races. The owner Activity can read the working copy live without receiving the editor's DOM or runtime.

## Window Manager API (0.3.0)

| API | Contract | Example |
|---|---|---|
| core.windows.registerApp(manifest, mount) | Register a system/app window entry point. | core.windows.registerApp({id:"com.example.app",name:"Example"}, mount) |
| core.windows.launch(appId, {core,session}) | Create or focus an app window in the Window Layer. | core.windows.launch("com.system.dynarouter.ui", {core,session}) |
| core.windows.focus(windowId) | Focus a window and update z-order/taskbar state. | core.windows.focus("window-1") |
| core.windows.close(windowId) | Dispose app surface and remove its window. | core.windows.close("window-1") |
| core.windows.list() | Return current window metadata. | core.windows.list() |

## Graph data model

repeat-container with multiplicity:"each" expands an inner graph per input item and emits {key,value} entries as KeyValueObject[]. array-input accepts compatible arrays. See modules/graph-model.js and tests/graph-model.test.js.

## App Manager & Permissions UI

| API | Contract | Example |
|---|---|---|
| core.installer.install(file, userConfirmed, options?) | Доверенный System Installer устанавливает подписанный .bap после подтверждения; options = {mode, distribution, ownerUid, privilegeLevel, privilegeConfirmed}. Старый `target:"priv-app"` поддерживается как alias для подтверждённого Privileged-профиля. | await core.installer.install(file, true, {mode:"isolation", privilegeLevel:"privileged", privilegeConfirmed:true}) |
| core.installer.list() | Список запускаемых пользовательских .bap с учётом активного UID; base-image службы в этот список не входят. | core.installer.list() |
| core.installer.listPackages() | Полный инвентарь Package Manager для активного пользователя и общей System distribution. Не фильтрует по наличию ярлыка. | core.installer.listPackages() |
| core.installer.move(appId, targetDistribution, confirmed) | Перемещение пакета между User и System distribution. При перемещении старые сессии и grants отзываются; целевая identity и владелец проверяются Kernel. | await core.installer.move("example.app", "system", true) |
| core.installer.uninstall(appId) | Удаление пакета, его scope-данных и грантов с инвалидированием активных сессий. | await core.installer.uninstall("example.app") |
| `system.app-manager` action `security-profile` | Доверенный Installer может изменить `installMode` и `privilegeLevel` уже установленного пакета активного пользователя без удаления пакета/данных. Повышение привилегий требует `privilegeConfirmed:true`; Kernel атомарно обновляет sealed profile/grants и инвалидирует старые сессии. | `router.process(session, "system.app-manager", {action:"security-profile", appId:"example.app", distribution:"user", installMode:"isolation", privilegeLevel:"privileged", privilegeConfirmed:true})` |
| `system.app-manager` action `update` | Может обновить код и manifest, а при явном `installMode`/`privilegeLevel` также применить новый профиль после публикации BAP. Без этих полей действующий профиль сохраняется. | `router.process(session, "system.app-manager", {action:"update", file, confirmed:true, distribution:"user", installMode:"isolation", privilegeLevel:"privileged", privilegeConfirmed:true})` |

Поле `manifest.desktop` — необязательный boolean, по умолчанию true. `false` скрывает только ярлык рабочего стола. Для ярлыка также нужна экранная `main` Activity (`activities[].screen: true`); это независимые проверки. Флаг не отключает фоновые Activity, программный запуск или видимость пакета в Package Manager. Наличие файла `icon` не определяет доступность ярлыка: без него используется fallback-иконка.

В текущей модели package distribution (`user`/`system`) и privilege level (`normal`/`privileged`/`root`) независимы. Исторический `target:"priv-app"` принимается только как compatibility alias: он просит Privileged level, требует `privilegeConfirmed:true`, не переносит приложение в System distribution и сам по себе не выдаёт ни одной capability. В Root/System mode alias выбирает Root level; System mode дополнительно требует System distribution и тот же отдельный confirmation. `target:"apps"` без явного privilege level означает Normal. Новые клиенты должны передавать `distribution` и `privilegeLevel` явно.

Privileged level позволяет запрашивать только catalogued `privAppOnly` capabilities из подписанного manifest через обычный Permissions UI. Само расположение пакета, подпись, privilege level или manifest не заменяют grant. Root/system console и системные изменения сохраняют дополнительные ограничения installMode и точной runtime session. Только подписанные доверенные base-image манифесты могут задавать bootstrapCapabilities: для service/Permissions Manager и фиксированный безопасный набор для критического UI. Graph edit, bulk Toolbox registration, root console и unsandboxed execution не выдаются обычному UI bootstrap.

### .bap installation profiles

| Mode | Resulting Kernel session | Install-time grants | Restrictions |
|---|---|---|---|
| `quarantine` (default) | `strict` | Only requested `DEFAULT_INSTALL_PERMISSION_IDS` | Records a quarantine profile; does not create a host-realm app mount. |
| `isolation` | `standard` | None | Requested capabilities use the normal permission prompt. |
| `elevated` | `standard` | All requested capabilities | Requires separate privilege-warning confirmation. |
| `root` | `root` | Adds `system-api.root.console` | Requires `privilegeLevel=root` and explicit privilege confirmation. May be installed in User or System distribution; package placement does not grant Root. |
| `system` | Kernel session reports `off` after a confirmed same-app/same-UID authorizer flow; ordinary UI BAP iframe remains sandboxed | Adds `system-api.root.console` and `system-api.execution.unsandboxed` | Requires System distribution (`ownerUid=system`), Root profile, explicit confirmation, active grants and `rootConfirmed`. `off` is not a browser sandbox bypass; only verified base-image `systemPackage` UI with signed `system.uiExport` uses the separate trusted Desktop Host mount. |

Target `session` is volatile to the current runtime and cannot be moved into persistent storage. `apps` and `priv-app` targets publish through the durable signed-package registry when IndexedDB/WebCrypto persistence is available. Update grants are reconciled against the new signed manifest; new update permissions are not auto-granted. These are Kernel session/install-profile semantics: direct host-realm mounting of the whole application entry module is not yet implemented. Quarantine stores a per-package copy of Router module descriptors and an emulated private-FS profile; executable copies of system service code and a native independent filesystem are not implemented by this browser prototype. All ordinary UI BAPs, including System-distributed packages and System profile sessions, run in the same opaque-origin iframe with `sandbox="allow-scripts"`, restrictive CSP, Permission Policy and MessagePort broker. The Kernel session may report `sandboxMode="off"` after the trusted authorizer flow, but this does not remove browser sandbox attributes, CSP or the opaque origin. The only host-mounted UI path is a verified signed base-image `systemPackage` with trusted role `ui` and a signed `manifest.system.uiExport`; this is a separate Desktop Host/Activity lifecycle, not an installer-selectable privilege shortcut. Root Console is one such trusted base-image UI.
System Installer is a trusted base-image UI. It alone receives system.app-manager through an identity-bound critical bootstrap grant before its first render; it does not wait for a user permission prompt to construct its package picker and installed-package inventory.

The system.app-manager list action returns a metadata-only package inventory (id, name, version, lifecycle state, namespace/install target, install mode when present, desktop visibility, base-image flag, package file/byte counts and requested capabilities). Kernel-private quarantineProfile snapshots, copied Router descriptors, locale catalogs and provider internals are intentionally excluded from this RTOS response. Full records remain inside the trusted Kernel registry. Pages remain deliberately small (12 records) even though the current general RTOS envelope is 128 KiB.

Sandboxed applications use `core.apps.list({offset, limit})` to request installed-app pages. Before dispatch, the supervisor checks the caller's `system.app-inventory.read` grant and lazily starts the trusted App Manager service if it is not running; an ungranted caller cannot trigger service startup. `system.app-inventory.read` is an ordinary requestable permission and does not require a Privileged/Root profile. The system permission prompt lets the user choose real inventory or one of the Kernel-owned mock fixtures; the selected mode and fixture ID are stored in the grant scope. Real mode returns only installed-package metadata for the caller's user. Mock mode returns only a bounded, predefined `mock.*` fixture and never mixes in real package records. Applications cannot submit or alter fixture records. The RPC broker injects the authenticated app session; the facade dispatches only to `system.app-inventory`, a delegated read-only route. The endpoint exposes no package-management actions and does not require `system.app-manager`. Synthetic records are marked `synthetic:true`, use `distribution:"synthetic"`, and never become installed packages or VFS mounts.

`files.system.read` is a `privAppOnly` capability, eligible for a confirmed Privileged or Root profile regardless of User/System distribution, and authorizes `core.fs` reads on normalized absolute VFS paths. `files.system.write` authorizes file writes, directory creation/removal, unlink and rename only when the exact caller session is in confirmed Root mode (`installMode=root`, `sandboxMode=root`, `packagePrivilegeLevel=root`) and holds both `system-api.root.console` and `files.system.write`; Root installation auto-grants the latter only when declared in the signed manifest. Elevated and System profiles cannot use this permission. In that confirmed Root session, Kernel bypasses per-user and per-app path grants and exposes the complete mounted VFS tree: `/users` (including other users' home and app-data trees), ordinary system mounts, VDOM and process-scoped temporary/cache paths. These scratch paths remain volatile; VDOM and ordinary system changes use the Kernel's sealed overlay. Other profiles retain exact UID/path grant checks and the restricted system-root view. The Kernel security object store and original publisher-signed BAP package blobs are separate integrity-protected stores, not raw writable VFS mounts. A confirmed Root filesystem session receives a logical VFS projection of installed packages at `/system/apps/<appId>/` and `/users/<ownerUid>/apps/<appId>/`; directory entries come from the sealed registry and signed file index, and an exact base-file read loads and verifies only that blob. Root may write/create, unlink and rename installed package files through the Kernel-authenticated persistent copy-on-write overlay. VFS enumeration and reads plus runtime module/asset/locale loads resolve local overrides and tombstones before the immutable signed base. The sealed package registry, signature metadata and authority/grant records are never writable through the projection; editing a projected `manifest.json` cannot change installed identity, requested capabilities or privilege. App Manager exposes the local-override state and Installer visibly marks Root-modified package content. Uninstall removes that package's overlay atomically; User/System distribution moves rekey and re-seal overlay records under the target canonical path in the same fenced transaction. Root directory enumeration also includes sealed home and per-app data records across users. Non-Root writes to installed package paths remain denied. Publishing a new trusted package release still requires a newly signed package through Installer.

Router endpoint system.permissions предназначен для встроенного приложения Permissions. Действия snapshot и set доступны только сессии com.system.permissions / system:
- snapshot возвращает список установленных приложений, grants текущего пользователя и журнал активности;
- set включает/отзывает только capability, заявленную приложением в manifest;
- network.egress требует точный HTTPS origin и список разрешённых методов;
- успешные вызовы Router, NetworkService и fs.io.transform записываются как permission.use в аудит.

Обычные приложения не получают административный API менеджера разрешений через core.


## Standard UI .bap RPC facade (0.3.1)

A third-party UI app launched from an installed .bap receives a narrow application API inside an opaque-origin iframe. Calls cross a per-window MessagePort broker; app code receives no direct Kernel objects, transport implementation, Window Manager registry or host DOM reference.

| Module | Exposed methods | Session handling |
|---|---|---|
| activities | startActivity(intent), finishActivity(result?), embedActivity(intent, containerElement) → handle {surfaceId, update(), dispose()} | Broker binds caller process/session; target process and origin identity are created by the supervisor |

| layout | compute(items, options) | No session |
| animation | getSharedElementTransform(from, to), springKeyframes(options) | No session |
| vdom | publish(nodeId, descriptor), read(nodeId) | Broker injects the bound session |
| cache | digest(value), put(key, value), get(key), status() | App-prefixed logical namespace; 4 MiB quota |
| router | list(), status(), detach(pathId, handlerId?), process(pathId, frame), processMap(pathId, frame), visualGraphRead(), visualGraphCommit(graph, expectedGeneration), toolboxNodes(), registerToolboxNodes(definitions), unregisterGraphHandler(handlerId), detachPipelineNode(pathId, handlerId), executeGraph(graph?, inputs?, options?) | Broker injects the bound session for session-owned operations |
| policy | request(capability, scope?), check(capability, scope?), revoke(capability) | Broker injects the bound session |
| network | request(url, options?), status(), detachHandler(handlerId) | Broker injects the bound session when required |
| scopedStore | writeTemp(name, value), readTemp(name), writeCache(name, value), readCache(name) | Broker injects the bound session |
| kernel.router | Same safe Router methods as router, including toolboxNodes() and registerToolboxNodes(definitions) | Broker injects the bound session for session-owned operations |
| kernel.objects | get(scope, name, scopeId?), set(scope, name, value, scopeId?), delete(scope, name, scopeId?) | Broker injects the bound session |
| i18n | locale, available, has(key), t(key, values?), subscribe(listener) | Package-owned locale catalogs; follows the system language and updates open app windows live |

The `i18n` object is provided locally by the sandbox runtime and does not cross the RPC broker. On mount, the supervisor loads the installed package's signed `locales/{locale}.json` catalog and its declared default fallback. `i18n.t("section.key", values)` resolves the active catalog, `i18n.has(key)` checks the active/fallback catalogs, and `i18n.subscribe(listener)` receives live system-language changes. Locale files are read only when the language is declared by the package manifest; undeclared tags are denied. Apps should render labels through `core.i18n.t(...)` and subscribe when the UI must update while remaining open.

Each exposed method has a declared argument schema. The broker fails closed when an API shape contains a method without a schema. It validates exact argument count, required/optional properties, unknown properties, primitive types, enum/pattern/range constraints, recursive payload depth, plain-object prototypes, dense arrays, cycles, and a 1 MiB structured payload limit. Global RPC limits are 120 requests per second and 32 arguments per call.

`router.toolboxNodes()` requires `system-api.dynarouter.read`. `router.registerToolboxNodes()` requires `system-api.dynarouter.node.register`; the first ten owned nodes fit the safe install default, while additional nodes require a separate `system-api.dynarouter.nodes.bulk-register` permission request. Pending bulk approval does not commit nodes and is not logged as an operation commit.

Root Console is a separate trusted base-image UI (`com.system.root-console`), mounted by the desktop supervisor rather than through the `.bap` iframe. It starts in **Kernel Root** mode. The MD3 segmented selector switches execution between **Root** and **Sandbox**; this UI mode switch does not mint or revoke Kernel Root authority, and closing the window does not revoke the signed system package's Root authority. Each Root command revalidates the exact trusted session and Kernel Root authority immediately before calling the internal `core.rootConsole.execute(session, source, { workerEntryUrl })`. The method accepts only the exact built-in Root Console session (`appId=com.system.root-console`, `uid=system`, `packageDistribution=system`, `packageOwnerUid=system`, `systemPackage=true`, `trustedRole=ui`, `packagePrivilegeLevel=root`) with that grant; it is not in the standard application Core facade, `.bap` RPC allowlist or iframe API. The trusted Core computes SHA-256 over the UTF-8 source and waits for the HMAC-linked durable audit barrier before spawning the command Worker; it records source hash and byte count, never source text. Completion/error is audited with duration and result status. If the pre-execution audit cannot be committed, code does not run. Each Root command executes in a Kernel-managed Dedicated Worker child of the Root Console UI PID. The child's CPU reservation is carved from its parent's remaining allocation; it cannot add budget above the Root container, and nested process reservations follow the same rule. The command Worker receives a restricted RPC proxy to public Core modules, but not `core.services`, `core.process` or `core.rootConsole`; unmanaged nested Workers and `importScripts` are disabled. The signed System BAP contains the command Worker entry. Sandbox commands still run in a disposable Worker hosted by a nested opaque-origin iframe (`sandbox=allow-scripts`) with CSP denying network, nested frames, forms and remote resources; a private result MessagePort prevents user code from forging the output channel, and an eight-second watchdog terminates the Worker. Browser Worker memory is not given a portable hard quota. Worker CPU scheduling is cooperative/soft: measured synchronous callbacks receive Kernel grants, and later callbacks are delayed after a quota window is exhausted. A single synchronous callback may overshoot before it returns; Promise continuations and engine microtasks are not fully observable. CPU exhaustion does not terminate the child PID. Root mode is privileged browser JavaScript in a dedicated Worker, not an operating-system shell or a hard real-time isolated process.

Callback-bearing APIs (for example network.attachHandler, Router handler registration and Window Manager registration) are not serialized as fake function names and are not exposed through this standard RPC facade. They require a separate reverse-callback contract before they can cross the sandbox boundary.

## Kernel Process Resources and Resource Monitor (0.9.x prototype)

Every Kernel app session owns a process descriptor. The ordinary core.process API remains process-scoped: an app can inspect its own status, reserve/release managed memory, store/read/release its own RenderObjects, and bracket explicit CPU work with beginCpuWork / finishCpuWork. Resource limits are inherited through the parent-process tree and checked by Kernel.

The built-in com.system.process-monitor UI reads the bounded Kernel process inventory through its trusted, read-only system service. This keeps diagnostics available even when a user-editable VisualGraph Router path is disconnected. The system.processes Router endpoint remains registered for routed consumers. Inventory returns at most 32 compact process summaries to stay below this endpoint's route-specific 32 KiB RTOS budget; Kernel rechecks the caller identity and grant, and ordinary apps cannot call the inventory.

The monitor reports active work tickets, measured elapsed time in the current one-second accounting window (one-core percentage and separate quota utilization), Kernel-managed allocations, separate RenderObject memory, process age, parent/child count, failures and the last process error. Graph handler and transform-node bodies are serialized into disposable Dedicated Workers; the default watchdog is 1200 ms and each GraphExecutionEngine allows at most eight concurrent handler Workers. Worker results and context cross the boundary only via structured clone; Kernel/Core objects are not transferred. Handler code must therefore be self-contained rather than closing over supervisor objects.

Measurement boundary: CPU is elapsed execution time for measured synchronous callbacks and explicitly bracketed cooperative work, not a physical-core/OS CPU counter. Dedicated Worker callbacks receive Kernel grants and later callbacks are delayed after a quota window is exhausted; one synchronous callback may overshoot before it returns. Promise continuations and engine microtasks are not fully observable. Root Console Root commands run in a Kernel-managed child Dedicated Worker under the Root UI PID, with a restricted reverse Core RPC and a CPU reservation carved from the parent allocation; they do not execute in the host realm. App-window JavaScript remains on the shared renderer thread and is post-callback-accounted, not preemptible. Memory is Kernel-managed allocation and RenderObject accounting, not the complete JavaScript heap per app. Browser performance.memory, where available, is a whole-tab metric.

## Kernel RTOS Router (0.9.0)

Trusted system services may manage the Kernel-owned RTOS runtime via Router APIs:

| Method | Contract | Example |
|---|---|---|
| core.kernel.router.startRtosPath(session, routePath, options?) | Compile/load a signed WASM dispatcher artifact and start the route Worker. Requires system-api.dynarouter.edit and the route capability. | await core.kernel.router.startRtosPath(session, "ui.design") |
| core.kernel.router.dispatchRtosPath(session, routePath, payload, options?) | Dispatch through the active Worker/WASM generation after checking the caller session capability. | await core.kernel.router.dispatchRtosPath(session, "ui.design", {component:"Card"}) |
| core.kernel.router.stopRtosPath(session, routePath) | Stop the route Worker through the trusted RTOS owner and drain the pinned graph. | core.kernel.router.stopRtosPath(session, "ui.design") |
| core.kernel.router.rtosStatus(session) | Read active/staged/retired Worker status and route ABI metadata. | core.kernel.router.rtosStatus(session) |

Ordinary process, processMap and NetworkService.request calls automatically use the active RTOS Worker when the runtime is attached. Internal supervisor dispatch marks the request as fromRtos to avoid recursion. Applications continue to call the normal Router/Network APIs.

The WASM code is a dispatch trampoline only; it does not compile arbitrary VisualGraph code to WASM bytecode. Custom Graph handler and transform-node bodies are instead serialized into disposable Dedicated Workers by the Kernel Process Resources runtime, with a 1200 ms watchdog and concurrency cap of eight. Specialized trusted UI, Network and system-service stages still execute in the Kernel supervisor. Deterministic scheduling, bypass, state transfer/reconnect and hard real-time guarantees are not part of this prototype API.

The standard RTOS IPC envelope is 128 KiB, with a hard compiled maximum of 261,120 bytes across at most four 64 KiB WASM pages; this is a transport envelope limit, not a file-size limit. Ordinary user files remain limited to 16 MiB, CodeSpace files to 2 MiB, and VisualGraph snapshots to 4 MiB. `core.fs.readFile()` and `writeFile()` transparently use the Kernel-owned `system.filesystem` transfer protocol for all file sizes: `beginRead/readChunk/closeRead` and `beginWrite/writeChunk/commitWrite/abortWrite`. Chunks are capped at 12 KiB to keep filesystem transfers small and leave room for typed-array/base64 envelope overhead. File bytes stay in the trusted Router provider and never travel as one oversized IPC message; only opaque session/epoch-bound handles, offsets, lengths and bounded chunks cross IPC. Handles expire after 60 seconds, are limited to eight active transfers per session and share a 32 MiB provider staging budget. Every read chunk rechecks the current read grant; writes are staged away from the destination and become visible only after a complete atomic Kernel `writeFile` commit. An incomplete, aborted or expired write leaves the previous file unchanged. These limits are independent of the filesystem file-size quota. `ui.design` semantic requests use lossless subtree interning and shared component templates before dispatch; if the request still exceeds 128 KiB, the Kernel retains it under an exact call/thread/generation-bound reference (8 MiB per call, 64 MiB aggregate) instead of copying the tree into WASM memory. Design Service expands the compact form before rendering. Other oversized request routes remain fail-closed. Responses above the normal envelope use the existing bounded 16 MiB/call, 64 MiB aggregate supervisor reference path. Third-party sandbox apps can use the same explicit `core.fs.beginRead(path)`, `readChunk(handle, offset, length)`, `closeRead(handle)`, `beginWrite(path, totalSize, expectedSha256?, expectedVersionId?)`, `writeChunk(handle, offset, bytes)`, `commitWrite(handle)` and `abortWrite(handle)` methods; these are session-bound RPC methods with a 12 KiB chunk schema. `core.fs.stat(path)` includes an opaque `versionId` for regular files. Conditional `beginWrite` requires both the expected SHA-256 and opaque object version; Kernel compares them while holding the same owner/system filesystem fencing lease used by the commit, rejecting stale content or same-content object replacement with `ESTALE`. The convenience sandbox `core.fs.writeFile()` RPC remains limited to 1 MiB per call, and a large `readFile()` result would still be one large sandbox response; sandbox apps must use the handle API for both large reads and writes. The handle API keeps each sandbox RPC bounded as well as each RTOS IPC envelope. Ordinary JSON objects and arrays are encoded directly; `undefined`, `BigInt`, `ArrayBuffer` and typed arrays use explicit tagged values, and a caller-supplied `$rtos` property is escaped to prevent marker spoofing. Cyclic data, exotic prototypes and unsafe property names are rejected. Natively selected `.bap` File/Blob bodies are not copied into RTOS IPC: only the trusted base-image `com.system.installer` session may pass them to the trusted `com.system.app-manager` provider on the `system.app-manager` route for preview/install/update. This narrow package-data path still runs through the compiled Router ExecutionGraph and follows normal capability/provider checks; ordinary metadata calls continue through Worker/WASM RTOS. The `ui.design` service executes its VisualGraph renderer/effects/compositor stages internally but returns only the client-facing `plugin`, `raw`, `tree`, `theme`, `effects` and `pipeline` fields; the internal compositor `RenderObject` is not duplicated over IPC. Large `.design-column` / `.design-row` child lists use browser `content-visibility:auto` with measured intrinsic size so off-viewport paint/layout can be skipped without removing DOM or accessibility nodes. Complex rendered subtrees may use a measured WebP presentation surface only when the encoded frame is at least 18% and 512 bytes smaller than the actual tagged RTOS semantic subtree. The original DOM remains mounted underneath with visual opacity suppressed, preserving hit-testing, focus, accessibility and existing window-local pointer coordinates. Frames refresh on mutations, input, pointer movement, scrolling, resize, CSS animations and playing video; unsupported/tainted captures or a frame that stops winning the size comparison fall back to live DOM paint. This is a local presentation optimization, not a replacement for the semantic app tree or the Kernel's bounded `ui.design` request-reference path. MD3 color variables are applied once at the render root rather than repeated in each VDOM node.


## Compiled VisualGraph Router execution (0.9.x prototype)

The Kernel owns the only Router instance. Trusted system services may read and commit VisualGraph through `core.kernel.router.visualGraphRead(session)` and `visualGraphCommit(session, graph, expectedGeneration)`. Apply compiles and persists an independent immutable plan for every registered Router path without checking graph topology, port types, channel compatibility or cardinality. Broken paths remain compiled and published; Runtime reports ENOTCONN only when that particular path is invoked. Healthy sibling routes remain independent. Kernel/Router/IPC/supervisor are trusted infrastructure outside VisualGraph, not graph nodes.

| Runtime contract | Behaviour |
|---|---|
| Generic line/map path | Executes its compiled API source → service stages → result sink route plan; the trusted Kernel supervisor performs capability checks and invokes the registered service handler outside the graph. |
| Disabled/disconnected route | Only the affected route fails with ENOTCONN; its WASM Worker is aborted and audited. Healthy sibling routes and Kernel remain operational; no previous graph output is reused. |
| Unsupported active node | Fails with `ENOSYS`; it is never silently treated as a passthrough node. |
| `fs.io.transform` | Runs through the compiled Router path; the Kernel retains one-shot token creation, validation, consumption and audit. |
| `ui.design` | Executes SemanticVDOM → Renderer → optional Effects → Compositor Add → RenderObject; Renderer and Compositor are mandatory. |
| `network.egress` | Uses the validated permission branch and ordered cache lookup → optional middleware → Kernel transport → cache commit path. |

`router.status().executionGraph` exposes compiled generation/metrics to trusted system diagnostics. The RTOS Worker executes a bounded WASM dispatch trampoline; custom `handler` and `transform-node` bodies execute in disposable Dedicated Workers, while specialized trusted stage implementations execute in Kernel supervisor JavaScript. This is not arbitrary Graph-to-WASM compilation or deterministic scheduling.

Example: after compiling a system graph generation, a service call remains the ordinary Router API:

```js
const result = await core.kernel.router.process(session, "audio.out.speaker", frame);
```

If the route's compiled source/Kernel/result chain is removed or disabled, the same call rejects with `ENOTCONN`; it does not invoke the registered handler out of band.

## Kernel Router API nodes and graph dispatch (0.9.x prototype)

`core.kernel.router.toolboxNodes(session)` includes Kernel-owned, immutable API node descriptors in addition to app-published nodes. Current built-ins include `system.device.camera.capture`, `system.device.location.read` and filesystem nodes for handle-based read/write chunks and commit, plus list/stat/remove/rename/mkdir. Each descriptor carries a `systemApi` allowlisted route/action, typed Data ports and ExecutionSignal activation/completion ports. Kernel-owned entries are not app-owned registrations and cannot be removed by an app.

A `kind:"registered"` VisualGraph node executes through GraphExecutionEngine's supervisor callback. The callback validates the exact Kernel Router path/action and invokes `core.kernel.router.process()` with the authenticated app session. It does not expose a Kernel object or bypass Router/Kernel operation checks.

`core.fs` uses the Kernel-owned `system.filesystem` Router path. The provider invokes the app-relative UserFilesystemApi with the original session. Kernel VFS independently rechecks package identity, uid/app namespace and path traversal rules for every operation. This route does not grant filesystem access by itself.

The current camera/location provider returns permission-selected mock fixtures. `device.camera.capture` returns one fixture frame per invocation; continuous hardware video streaming and push subscriptions are not implemented yet.

## Unconditional VisualGraph compilation and live UI apply (0.9.x prototype)

`visualGraphCommit()` compiles an independent immutable runtime plan for every registered Router path without checking graph topology, port types/cardinality, connectivity, execution wires, disabled nodes or cycles. The same unchecked contract is used by `compileExecutionGraph()` for standalone/nested graphs. The editor does not run a strict validation compiler before Apply. Only an unreadable envelope, a storage failure, capability denial or hard resource limit can prevent persistence. Runtime diagnoses the particular route when it is invoked and raises ENOTCONN/ENOSYS locally; sibling routes remain independent.

`core.kernel.router.subscribeVisualGraph(listener)` subscribes to committed/restored generations and returns an unsubscribe callback. The active `UiDesignPipeline` replays every remembered semantic tree to its existing target mount after a graph Apply. A broken UI path clears the old mount and aborts only its route worker; no new window render request is needed to reflect the applied graph.

## Kernel Nucleus, Module Bus and durable migrations (0.8.0)

Trusted bootstrap code receives `env.nucleus`, `env.kernelModules`, `env.systemExtensions`, `env.migrationRunner` and `env.durableStore`. These objects are not added to the third-party application Core facade.

| API | Contract | Example |
|---|---|---|
| `nucleus.status()` | Read readiness, degraded recovery state, registered module/extension summaries and schema roots. | `nucleus.status()` |
| `kernelModules.install(actor, descriptor, packageRecord)` | Verify signature/digest, dependencies and capabilities; stage, instantiate, health-check and atomically publish a Kernel Module. | `await kernelModules.install(systemSession, descriptor, pkg)` |
| `kernelModules.call(actor, moduleId, exportName, method, args)` | Call only a declared export/method after per-method capability and payload checks. | `await kernelModules.call(systemSession, id, "service", "status", [])` |
| `systemExtensions.install(actor, descriptor, packageRecord)` | Verify and stage a System Module, declarative Patch or Overlay; enforce target/dependency/conflict policy. | `await systemExtensions.install(systemSession, descriptor, pkg)` |
| `migrationRunner.registerRoot(actor, root, options)` | Register a durable schema root and initial state. | `await migrationRunner.registerRoot(systemSession, "kernel", {schemaVersion:1})` |
| `migrationRunner.registerMigration(actor, descriptor)` | Register a trusted signed N→N+1 script descriptor after source digest and signature verification. | `await migrationRunner.registerMigration(systemSession, migration)` |
| `migrationRunner.migrate(actor, root, targetVersion)` | Apply deterministic steps with HMAC snapshot, durable journal and per-root lease. | `await migrationRunner.migrate(systemSession, "kernel", 2)` |
| `migrationRunner.resume(actor, root)` | Resume a matching interrupted migration after authorization. | `await migrationRunner.resume(systemSession, "kernel")` |
| `migrationRunner.rollback(actor, root, from, to)` | Restore a verified pre-migration snapshot only when it matches the active generation or its matching interrupted journal. | `await migrationRunner.rollback(systemSession, "kernel", 1, 2)` |

`durableStore.acquireLease(key, options)` returns a lease handle with `renew()` and `release()`. IndexedDB leases coordinate separate runtime instances; the in-memory adapter is not persistent and must not be used to claim reboot recovery.

Trust verifiers and module loaders are injected by trusted bootstrap code. Defaults are deny/ENOSYS; these management objects are not general-purpose app APIs.


## Kernel-owned user filesystem (0.8.0)

Trusted Core modules and sandboxed UI applications use the same app-relative core.fs contract. The sandbox broker injects the bound session; the app cannot choose a UID/appId or pass an absolute physical path.

| API | Contract |
|---|---|
| core.fs.readFile(session, path) | Read an app-private file. Access is derived from the authenticated package identity. |
| core.fs.writeFile(session, path, value) | Atomically persist file contents. Access is derived from the authenticated package identity. |
| core.fs.unlink(session, path) / rename(session, from, to) | Remove or atomically rename a file/tree within this app's data root. Requires write capability. |
| core.fs.list(session, path?) / stat(session, path?) / lstat(session, path?) | Enumerate or inspect nodes. Requires read capability. |
| core.fs.mkdir(session, path, {recursive?}) / rmdir(session, path) | Create or remove empty directories. Requires write capability. |
| core.fs.symlink(session, target, linkPath) / readlink(session, path) | Create or inspect a symlink; resolution is bounded to the app data root. Create requires write; readlink requires read. |
| core.fs.mkfifo(session, path) | Create a FIFO node. The node metadata persists; queue/open descriptors are runtime-only. Requires write. |
| core.fs.fsync(session, path?) | Report the active adapter's persistence state; never claims disk durability for the memory fallback. |

The browser-backed filesystem uses SHA-256 content hashes and HMAC-sealed metadata, IndexedDB atomic commit, quarantine on recovery failure, 16 MiB/file, 64 MiB/user-app and 1024-node quotas. Own app-data access follows package identity; home and cross-app access remain separate deny-by-default permissions. The app RPC facade exposes only app-relative paths and declares a schema for every method. This implementation is not a native POSIX VFS/mount.

## Permission prompts and mock device data

Applications request device access through the normal capability API:
`core.policy.request(session, "device.location")` or
`core.policy.request(session, "device.camera")`. A pending request appears in the
system permission dialog; installation or a request alone never grants access.

Callers that must wait for a user decision use core.policy.ensure(session, capability, scope, { timeoutMs, pollMs }).
It reuses the same pending request and returns granted, denied, expired or pending
when its bounded wait ends. Built-in system windows use ensureSystemPermissions()
to continue waiting on that same request; a timeout is not interpreted as a user
denial. Allow/Deny overlays close immediately without an intermediate saving screen.
The Kernel coalesces identical (app, capability, scope) requests, expires unanswered
requests after five minutes, retains terminal status for ten minutes, and caps the
queue at eight pending requests per app/UID and 256 globally. An installed app may
request only capabilities declared in its signed manifest; undeclared requests are
rejected before entering the UI queue. Permission decisions accept only trusted
browser click events (`Event.isTrusted === true`); synthetic DOM clicks are ignored.
Permission grants and revocations use a per-app fenced lease (5-second TTL, 10-second
maximum wait) and do not wait on the global audit flush barrier. The system.permissions
RTOS path has a 20-second bounded call budget; system.filesystem has a 60-second bounded
budget for durable-store hydration and filesystem lease waits; all other paths keep the
15-second default watchdog.

The system.app-manager route returns compact metadata DTOs for install/update/move and
paginates package inventory at 12 records per response; Kernel-private quarantine snapshots
never cross the 32 KiB RTOS IPC boundary. Larger serializable responses use a call-scoped
Kernel-supervisor reference (16 MiB per response, 64 MiB aggregate) instead of copying the
value through Worker/WASM memory. The standard 128 KiB request envelope remains enforced, with the separate bounded `ui.design` reference path for oversized trees.

For a deliberately selected mock fixture, the trusted Permissions UI stores the
fixture ID in the grant scope. The application reads that fixture only through
the matching permission route:

```js
const location = await core.kernel.router.process(session, "device.location", {
  mockId: "location.city-center"
});
const frame = await core.kernel.router.process(session, "device.camera", {
  mockId: "camera.color-bars"
});
```

The mock routes require the corresponding capability and a matching
`{ mode: "mock", mockId }` grant. They return deterministic test descriptors,
not a real GPS fix, camera stream or browser device handle. The administrative
`system.permissions` route remains restricted to the trusted system Permissions app.


## Request cancellation and System Extension packages (0.9.0)

### Network request cancellation

Sandboxed applications may pass a standard AbortSignal as the signal property of the final network options object. The MessagePort broker strips it from the serialized arguments, owns the corresponding AbortController and forwards only the signal to the trusted NetworkService.

```js
const controller = new AbortController();
const request = core.network.request("https://example.com/data", {
  method: "GET",
  signal: controller.signal
});
controller.abort();
await request;
```

Cancellation rejects the matching request with AbortError/ECANCELED. It propagates through the network middleware, transport and active RTOS dispatch. Cancelling one RTOS call does not terminate the route Worker. Closing the app session aborts all outstanding RPC operations. An extension handler that performs non-abortable external work must implement its own cancellation contract; the supervisor still blocks delivery/cache commit after revocation or cancellation.

### System Extension package manager

System Extension management is a trusted bootstrap API, not an ordinary application Core facade:

| API | Contract |
|---|---|
| `env.systemExtensions.previewArchive(file)` | Parse a .bsm package and return descriptor identity, digest status, publisher/key IDs and signature-trust status without activating it. |
| `env.systemExtensions.installArchive(actor, file, {confirmed:true})` | Install the package through the existing staged lifecycle after explicit confirmation and successful external trust verification. Missing confirmation returns ECANCELED. |

The .bsm ZIP layout is:

- `extension.json`: System Extension descriptor.
- `payload.json`: declarative payload / trusted loader metadata.
- `files/**`: optional package resources.
- `signature.json`: Ed25519 publisher, key ID, SHA-256 digest and signature envelope.

Build a package with `node tools/sign-system-extension.mjs <source-dir> <output.bsm>`. The signing tool reads a private Ed25519 key from `BAKLAVA_EXTENSION_PRIVATE_KEY` or `~/.config/baklava/keys/dev-publisher-private.pem`; the key is never written to the project. Set `BAKLAVA_EXTENSION_PUBLISHER` and `BAKLAVA_EXTENSION_KEY_ID` to identify the enrolled publisher key. The bootstrap trust verifier remains deny-by-default unless a trusted publisher provider is explicitly configured.


## Publisher Trust Store (0.9.0)

env.publisherTrust is a trusted bootstrap service and is never exported through the third-party application Core facade. All management methods require the system-only system-api.publishers.manage capability.

| API | Contract |
|---|---|
| publisherTrust.enroll(actor, {publisher, keyId, publicKeySpki, usages}) | Enroll an Ed25519 SPKI public key. Usages are explicitly scoped to bap, system-extension, kernel-module or migration. Key IDs are immutable and cannot be reused after revocation. |
| publisherTrust.revoke(actor, publisher, keyId, reason?) | Revoke a key immediately. New .bap and .bsm verification attempts using it are denied. |
| publisherTrust.rotate(actor, {publisher, oldKeyId, newKeyId, publicKeySpki, usages, reason?}) | Atomically revoke the active key and enroll the new key under a new ID with one fenced commit. |
| publisherTrust.list(actor, {publisher?, status?}) | List HMAC-verified public-key records and revocation state. |
| publisherTrust.resolvePublicKey(publisher, keyId, usage) | Internal trust lookup; returns SPKI only for active keys whose usage scope matches. Do not expose this method to ordinary applications. |
| publisherTrust.verifySystemExtension(packageRecord) | Verify the .bsm Ed25519 envelope against the enrolled system-extension trust key. |

The registry stores public keys only. Each record is HMAC-sealed with a non-extractable Durable State Store key; enrollment/revocation/rotation use per-publisher durable leases. A missing, revoked, usage-mismatched or modified record fails closed. BAP verification resolves dynamically enrolled keys with usage bap; the built-in release key is a separate immutable anchor.

The backend is implemented; an administrative trust UI, offline root recovery and production publisher governance are not yet implemented.


### Red-Team Lab UI recovery

Red-Team Lab 1.2.1 uses the system `ui.design` route as its primary renderer and falls back to an application-local, text-only DOM dashboard if that route is unavailable. The fallback keeps audit controls and results usable; it does not add host or Kernel privileges.


## Kernel Process API and managed heap (0.10.0)

Every application session is backed by a Kernel PID. The Kernel itself has a separate PID. An application root is a process container; each opened app window receives its own child process/session; a process created with `process.spawn()` runs in a Dedicated Worker and is another child in the same PID tree. Children inherit the parent app ID, UID and isolation mode. Resource limits are capped by every ancestor.

### Parent and Worker process messaging

The trusted Core facade exposes core.process.send(session, childProcessId, value) to send a structured-clone payload to an active direct child Dedicated Worker. Kernel verifies the caller session and parent PID, rejects siblings/other applications, and delivers the payload through the child's private MessagePort. A Worker receives it through process.on("message", handler); it sends a response to its parent with the Worker runtime's process.send(value), which is delivered to the parent session's core.process.on(session, "message", handler). This supervisor-side method is not part of the untrusted BAP application RPC surface until callback-bearing reverse RPC is specified.
 Trusted system UI package registration is lazy and does not create an idle root PID: its app container is created on first window launch, reused while windows remain open, and terminated after the final window closes. When the package owns a system service, the container is nested below that service in the PID tree.

### Host-controlled Worker UI surface

The Kernel Worker runtime exposes `process.ui` for a Worker whose parent has attached a trusted Host Compositor:

```js
await process.ui.commit({
  tag: "main",
  key: "resource-monitor",
  attrs: { class: "resource-monitor", role: "main" },
  children: ["Process inventory"]
});

process.ui.onEvent(event => {
  if (event.action === "select-process") {
    // event.payload contains bounded scalar input state, not a DOM Event.
  }
});
```

`commit(tree)` resolves only after the Host applies the transaction and acknowledges the exact next revision. `process.ui.revision` is the latest acknowledged revision. Commits are serialized and limited to 512 KiB; the Host validates a bounded safe VDOM subset before DOM mutation. The Host returns compact delegated event descriptors (`action`, `nodeId`, `eventType`, `revision`, scalar `payload`). The Worker never receives DOM nodes, `document`, Window objects or event callbacks. Errors include `EINVAL`/`EACCES` for invalid trees, `EFBIG` for oversized transactions, `EPROTO` for a mismatched ACK, `ETIMEDOUT` for a missing ACK, and `ESTALE` after process/surface shutdown. This API requires a parent Host Compositor adapter; it is not automatically attached to every Worker or ordinary BAP iframe.


### Starting a process with parameters

The application Core facade exposes process.spawn(descriptor) and process.startIndependent(descriptor). The descriptor requires name and an app-relative entryPath such as code/workers/indexer.js; args and resourceLimits are optional. The Kernel resolves the entry exclusively from that application's installed BAP, rewrites every relative static/literal dynamic import to a package-owned Blob module, and rejects arbitrary URLs, bare/external imports and computed dynamic imports. The Worker receives the same native-capability lockdown as the UI iframe before any application code is imported. The Worker runtime exposes the same two operations on its `process` object, so a Worker can create ordinary descendants or independent roots. Those RPC calls also accept only package-relative `entryPath` values; the Kernel resolves them against the caller's installed BAP, applies the same import rewriting and capability lockdown, and revokes each generated module graph when its process exits.

```js
const child = await core.process.spawn({
  name: "image-indexer",
  entryPath: "code/workers/indexer.js",
  args: {
    jobId: "job-42",
    mode: "incremental",
    sources: ["photos", "documents"],
    options: { recursive: true, batchSize: 64 },
    bytes: new Uint8Array([0, 7, 127, 255])
  },
  resourceLimits: {
    memoryBytes: 32 * 1024 * 1024,
    renderMemoryBytes: 4 * 1024 * 1024,
    cpuBudgetMsPerSecond: 100,
    maxDepth: 4
  }
});

console.log(child.processId);
```

The Kernel structured-clones the argument payload before crossing the process boundary. Plain objects, arrays, finite numbers, strings, booleans, null, ArrayBuffer and typed arrays are supported. Cycles, accessors, prototype-sensitive keys and payloads over 1 MiB are rejected before the Worker is created. The child receives the same cloned value as both `process.args` and the `args` property of its entry function:

```js
export default async function run({ process, args, appId, pid }) {
  // args.jobId === "job-42"
  // process.args is the same launch payload.
  process.on("SIGTERM", () => process.exit(143));
}
```

The Worker entry may instead export a named `run` function. The Worker runtime is module-based; entry code must be accessible from the same origin (or a same-origin Blob URL).

### Lifecycle and signals

- `process.pid`, `process.appId` and `process.args` identify the current Worker process and its startup payload.
- `process.on(signal, handler)` registers a signal handler. Supported signals are `SIGTERM`, `SIGINT`, `SIGHUP`, `SIGUSR1`, `SIGUSR2`, `SIGCHLD` and the child-message event `message`.
- `process.signal(pid, signal)` / `process.kill(pid, signal)` may target only descendants in the caller's own process tree. A process cannot signal siblings, ancestors or the Kernel.
- `SIGKILL` is uncatchable and terminates the target Worker immediately. `SIGTERM` and other catchable signals are delivered to handlers; absent a handler, the runtime applies the default exit behavior.
- `process.exit(code)` terminates the current process. The Kernel revokes its session, terminates descendants, releases tracked resources and notifies the parent with `SIGCHLD` and exit details.
- A Worker can send structured-clone-safe messages to its parent with `process.send(value)`; the parent receives them with `process.on("message", handler)`.

### Managed JavaScript heap and resource reporting

Each process owns a Kernel-accounted heap arena. The Core facade provides `process.heap.allocate/write/read/store/load/release` (and the corresponding `heapAllocate` methods). Allocations reserve actual ArrayBuffer storage and are attributed to the allocating PID. The Kernel enforces the process and ancestor memory quotas, tracks current bytes, peak bytes and allocation count, and releases allocations on process exit.

The Resource Monitor reports these managed heap allocations separately from RenderObject memory and other Kernel-accounted memory. This is not a claim that the browser exposes the complete V8/SpiderMonkey heap for each iframe or Worker; it does not. Ordinary engine objects that were not allocated through the managed heap API are not included.

CPU percentage is calculated from measured synchronous JavaScript execution segments (mount, event handlers, timers and explicit Worker callback measurements). Asynchronous in-flight work is reported separately from measured CPU. This is a runtime accounting metric, not an operating-system scheduler counter; microtask continuations and engine/JIT overhead are not fully observable per app in a browser.

### Resource Monitor inventory transport

The process inventory is restricted to the privileged Resource Monitor capability. Each Router response contains at most 32 process records so the encoded RTOS IPC payload remains below this route's 32 KiB budget. Responses contain `offset`, `nextOffset`, `total` and `truncated`; the UI fetches pages and assembles the current active process list. The process table itself is capped at 4096 active entries.

The browser process model is a Kernel-managed runtime abstraction, not a claim that each app PID is a separate operating-system process. Dedicated Worker children have their own JavaScript execution context and can be terminated independently. App-window processes use the isolated window/sandbox runtime.


### Private Worker control channel and close normalization (0.10.1)

Dedicated Worker processes receive one transferred `MessagePort` during the initial `START` bootstrap. After bootstrap, all Kernel control traffic uses that private port: signals, RPC requests/results, child messages, execution samples, READY, FAULT and EXIT. The Kernel does not consume ordinary `Worker.message` events as process-control frames. Application calls to global `postMessage()` therefore cannot forge a Kernel EXIT, FAULT or CPU sample. Native port methods used by the runtime are captured before importing application code.

The Worker runtime also owns `WorkerGlobalScope.close()`. A direct application call to `self.close()` is normalized into a process EXIT, rejects pending RPC promises and releases the process tree through the normal Kernel termination path. `process.exit(code)` remains the explicit exit API.


### Trusted operating-system process start

The desktop supervisor launches application roots, system-service roots, authorization sessions and window child processes through the Kernel-owned `systemServices.processStart(descriptor)` entry point. This is a trusted supervisor API and is not exposed to ordinary applications. Applications create ordinary descendants with `core.process.spawn(descriptor)` and independent roots with `core.process.startIndependent(descriptor)`; both public descriptors use package-relative `entryPath`, never a caller-supplied URL. These processes are owned by the caller and terminate recursively when an ancestor closes; there is no per-parent child-count quota (the Kernel still enforces a global 4096-PID ceiling and maximum nesting depth).

For work that must outlive the calling Activity/window, use the separate `core.process.startIndependent(descriptor)` API. It starts an app-owned independent process with no parent PID, so closing the caller or its app container does not terminate it. The first independent process per app/user is allowed; a subsequent launch waits for the user to grant `process.detached.multiple` in the system Permission Center. Active and in-flight launches both count while that decision is pending. The grant applies to future independent starts by that app/user. Kernel anti-fork-bomb safeguards remain in force even after the grant: at most 8 active or pending independent processes per app/user, an independent-launch chain depth of 8, and at most 8 independent start attempts per minute. These limits do not apply to ordinary child processes or Activity launches. Independent processes are still terminated when their package is uninstalled or replaced, and may be controlled by another live process belonging to the same app/user.

```js
const worker = await core.process.startIndependent({
  name: "background-indexer",
  entryPath: "code/workers/indexer.js", // resolved and integrity-checked inside the installed BAP
  args: { mode: "incremental" }
});
// Later, any live process of this same app/user can stop it:
await core.process.signal(worker.processId, "SIGTERM");
```

`entryPath` is always app-relative. The Kernel verifies the path against the installed BAP, builds the package-owned Blob module graph and keeps the resulting Blob URL private to the trusted process runtime; applications cannot supply a URL.

`processStart` applies the same argument cloning and process identity checks as `createSession`: a child must inherit app ID, UID and isolation mode from its parent; a non-Kernel caller cannot create a `kernel` PID. The Kernel PID is created only by Kernel bootstrap. The supervisor uses the returned session to bind the child runtime and its `process.args`.

### Resource Monitor accuracy and enforcement (0.10.4)

The monitor keeps distinct resource classes separate:

- Managed Heap is the exact byte length of Kernel-owned, zero-initialized ArrayBuffer arenas allocated through process.heap. The Kernel checks the current process and every ancestor quota before reserving the buffer. A quota violation returns EDQUOT before allocation; an actual ArrayBuffer allocation failure returns ENOMEM. Releasing the heap handle or exiting the process frees the backing buffer.
- Memory quota usage is the Kernel's exact accounting of explicit reservations and managed heap allocations. It is not a measurement of total process RSS and includes Managed Heap; do not add these two counters together.
- RenderObject payload is the UTF-8 serialized size used by the RenderObject quota. It is a logical data quota, not a physical-memory meter.
- The V8 renderer reading uses Chromium's performance.memory fields (usedJSHeapSize, totalJSHeapSize and jsHeapSizeLimit) when exposed. It describes the shared page/renderer heap and is deliberately not attributed to individual Kernel PIDs. Unsupported browsers show unavailable, not zero.

App windows and their Workers are logical Kernel processes inside one browser renderer. The browser does not expose exact per-iframe/per-Worker RSS or a complete engine heap per app. Therefore the monitor never divides shared renderer memory across those PIDs or invents per-process physical-memory values.

CPU allocation is a hierarchical reservation, not an aggregate usage counter. At process creation, the Kernel reserves the child's requested/default `cpuBudgetMsPerSecond` from the parent's unallocated slice. The parent keeps the remainder after all direct-child reservations; a child may reserve from its own allocation for grandchildren. Measured CPU samples are charged only to the PID that ran them: child usage is never added again to its parent or siblings. Releasing a process returns its reserved slice to the budget owner. `startIndependent()` may detach lifecycle ownership while retaining the caller as `cpuBudgetParentProcessId`. Normal, Privileged and Root processes follow the same reservation rules; Root does not bypass its budget parent.

`beginCpuWork`/`finishCpuWork` describe asynchronous work lifetime and must not be used as CPU counters: Router, IPC, I/O, timer and Animation waits do not consume measured CPU time. Only synchronous JavaScript callback samples are charged. This remains browser-runtime accounting, not an OS scheduler counter.

### Dedicated Worker callback scheduling (0.10.6)

Before each measured synchronous callback, `process-worker-runtime` emits `EXECUTION_START` with a monotonically increasing slice ID on the private Kernel MessagePort. The Kernel replies with `EXECUTION_GRANT` when that PID's own unreserved allocation is available; if the allocation is exhausted, the callback stays queued until the PID's one-second CPU window renews. The callback then runs and reports `EXECUTION_END` with its synchronous duration measured inside the Worker. A callback already granted is allowed to finish even if it overruns its slice. The overrun is recorded and delays the next callback; it does not call `Worker.terminate()`, revoke the process session or synthesize an exit code.

This is cooperative callback-boundary scheduling, not preemptive interruption of JavaScript. An app-window iframe still runs on the shared renderer main thread: its synchronous callback can only be accounted after it returns, and the Kernel cannot pause it while the renderer is blocked. Promise continuations/microtasks and engine/JIT work are not fully observable. The Resource Monitor therefore reports `execution.context`, `preemptible` and `enforcement` per PID without presenting iframe limits as hard isolation.

The inventory DTO retains this descriptor from KernelProcessManager.status(). The monitor renders a PID tree and bounded rolling CPU/Managed Heap samples; histories reset when the monitor session is disposed or the process leaves the active inventory.

### System Design API: N-position switches, dialogs and popup portals

Trusted system applications use the lower-level `core.design` renderer and editor-field APIs. Application popup/dialog lifecycle is orchestrated through `core.ux`; applications provide semantic trees from `modules/semantic-components.js`, while the system Design runtime owns DOM creation, portal placement, keyboard/focus behavior, action forwarding and cleanup. An application must not create a parallel modal root or attach one-off listeners to rendered popup buttons.

```js
import { NSwitch, Dialog, Popup, Row, Button } from "../../modules/semantic-components.js";

const level = NSwitch({
  label: "Security level",
  fieldKey: "security-mode",
  appId: "com.example.editor",
  value: "isolation",
  options: [
    { value: "quarantine", label: "Quarantine" },
    { value: "isolation", label: "Isolation" },
    { value: "elevated", label: "Elevated" },
    { value: "root", label: "Root", disabled: true },
    { value: "system", label: "System", disabled: true }
  ]
});

const dialog = Dialog({
  title: "Confirm security change",
  body: "The new profile will apply at the next launch.",
  alert: true,
  dismissOnEscape: true,
  dismissOnOutside: false
}, [Row([
  Button({ label: "Cancel", action: "security-cancel" }),
  Button({ label: "Confirm", action: "security-confirm", appId: "com.example.editor" })
])]);

const popup = await core.ux.openDialog(dialog);
// Update the same portal without losing its owner or focus scope.
await popup.update(Dialog({ title: "Confirm security change", body: "One final confirmation." }, []));
popup.close();
```

`NSwitch` accepts 2–12 unique values with non-empty labels. It renders a single moving selection indicator, exposes a `radiogroup`/`radio` accessibility tree, and supports click, Space/Enter through native buttons and Arrow/Home/End keyboard navigation. `fieldKey`, `appId` and option values are stable scalar data; no application callback or DOM object crosses the Design boundary. `SegmentedControl` remains available for conventional independent choice groups.

The UX popup API is:

- `core.ux.openPopup(tree, options)` — creates a system-owned portal and returns a handle `{ id, update(tree), close() }`. A semantic `Popup` tree can be supplied directly; other component trees are embedded inside one automatically.
- `core.ux.openDialog(dialogTree, options)` — modal specialization that requires a semantic `Dialog` tree.
- `core.ux.updatePopup(handle, tree)` and `core.ux.closePopup(handle)` — explicit handle operations, with exact owner-session validation.

A popup handle can be passed as `target` to `openPopup` to create a nested popup inside that portal. A nested popup inherits the parent's session; another session receives `EACCES`. Closing a parent closes its descendants. Escape/outside dismissal is independently configurable. Tab is trapped within the active popup and focus returns to its previous element when closed. The modal host is responsive and honors reduced-motion preferences.

The Design runtime forwards semantic UI events to the target passed to `openPopup`/`openDialog`, including when the rendered controls are portalled outside the application's DOM subtree:

- `baklava:design-action` — detail `{ action, appId, originalEvent }` for semantic Buttons.
- `baklava:design-nswitch` — detail `{ fieldKey, appId, value, originalEvent }` for N-switch options and keyboard changes.
- `baklava:design-change` — detail `{ fieldKey, value, originalEvent }` for semantic fields.
- `baklava:design-dismiss` — detail includes popup ID and dismissal reason.

`originalEvent` is the original browser event, not a synthetic replacement. Security-sensitive confirmation handlers must require `originalEvent.isTrusted === true` and independently validate the requested operation in the privileged service/Kernel route. The Design event bridge is an interaction transport, never an authorization grant. Popup close and owner-session teardown remove portal surfaces, pending render revisions, and nested descendants.

The five Permission Manager security profiles are `quarantine`, `isolation`, `elevated`, `root`, and `system`. Changing a profile uses the trusted `system.permissions` `security-mode` action. Elevated/Root/System require explicit in-app confirmation. Root requires `privilegeLevel=root` and is valid in either User or System distribution; System additionally requires System distribution (`ownerUid=system`) and Root privilege. Neither profile is authorized by a `/priv-app` path; the legacy `target:"priv-app"` is only a compatibility alias for the privileged profile. The Kernel recalculates requested and auto-granted capabilities from the installed manifest, seals the resulting package descriptor and grants, writes them atomically, records an audit event, and invalidates every process session created under the previous profile. New policy takes effect on the next launch. Base-image/system BAPs cannot be reprofiled through this user-app control.


### Application Design bridge (sandboxed BAP)

An ordinary BAP may request `ui.design` in its signed `manifest.json`. Only manifests which declare that capability receive the app-facing UX popup bridge. The supervisor binds it to the application window's host-owned content root and the exact authenticated Kernel process session; application code never receives a host DOM node, a DesignPipeline instance, or a caller-selected mount target. Kernel/Router still checks `ui.design` when a popup is rendered, and applications should use `core.policy.ensure("ui.design")` before opening a dialog.

```js
const popup = await core.ux.openDialog({
  kind: "component", component: "Dialog",
  props: { title: "Create folder", dismissOnEscape: true },
  children: [
    { kind: "component", component: "TextField", props: { label: "Name", fieldKey: "folder-name" }, children: [] },
    { kind: "component", component: "Button", props: { label: "Create", action: "confirm" }, children: [] }
  ]
});

const unsubscribe = core.ux.onEvent(event => {
  if (!event.trusted) return;
  if (event.type === "baklava:design-change" && event.fieldKey === "folder-name") {
    currentName = String(event.value ?? "");
  }
  if (event.type === "baklava:design-action" && event.action === "confirm") {
    void popup.close();
  }
  if (event.type === "baklava:design-dismiss") {
    void popup.close();
  }
});
```

The sandbox API exposes `openPopup(tree, options?)`, `openDialog(dialogTree, options?)`, `updatePopup(handleOrId, tree)`, `closePopup(handleOrId)`, and `onEvent(listener)`. Open methods return an opaque `{ id, update(tree), close() }` handle. `options.parentId` may name another popup handle owned by the same app to create an embedded/nested popup; the host resolves that ID to a real system handle, rejects stale/foreign handles, and recursively closes descendants. Placement/size/parent targets cannot be supplied as DOM selectors. Each application is limited to 32 live popup handles.

The event sideband forwards only bounded scalar fields (`action`, `appId`, `fieldKey`, `value`, `popupId`, `reason`) plus `trusted`. It does not forward the original DOM event, a DOM reference, or arbitrary event properties across the sandbox MessagePort. A `trusted` UI event is evidence of a real browser interaction, not an authorization grant: the app/service must still validate permissions and operation scope independently. Popup handles are owned by the app session and are cleaned up when the owning window closes.


## Ordinary BAP background Activity

An ordinary installed BAP may opt in one hidden, non-exported screen Activity with the manifest declaration screen: true, exported: false, background: true. The desktop supervisor mounts only explicitly opted-in activities after installation and during startup recovery, in a hidden host under the app's normal sandbox and grant set. Update, move and uninstall dispose the Activity and its descendants. This is not a system-service role and does not create a desktop icon.


### System Design EditorField (system and sandboxed applications)

`EditorField` is a reusable system Design component. A trusted system application with the `ui.design` grant can create and attach host-owned fields through `core.design.createEditorField(options, session)`, `core.design.attachEditorField(field, options, session)` and `core.design.releaseEditorField(field, session)`. The returned trusted handle contains the host DOM slots and camera; it is scoped to the exact Kernel process session and must not be passed across an application RPC boundary.

An ordinary signed BAP requesting `ui.design` uses the serializable semantic form instead:

```js
const field = core.design.editorField(
  { label: "Dataflow", minZoom: 0.1, maxZoom: 4, gridSize: 18 },
  [ /* semantic EditorField children */ ]
);
const handle = await core.design.openEditorField(
  { label: "Dataflow", minZoom: 0.1, maxZoom: 4 },
  [ /* semantic EditorField children */ ],
  { placement: "center" }
);
// Update the same host-owned surface; no DOM or camera object crosses RPC.
await handle.update(core.design.editorField({ label: "Dataflow" }, []));
await handle.close();
```

`editorField(props, children)` returns a serializable semantic `EditorField` tree. `openEditorField(props, children, options?)` mounts it in a non-modal, system-owned Design popup and returns the same opaque `{ id, update(tree), close() }` handle as the popup API. The host Design renderer owns the camera, viewport, nested-field isolation, scroll gestures and cleanup; an ordinary app receives no DOM element, camera instance, or arbitrary host mount target. Use this API when a sandboxed application needs a standalone graph workspace; trusted system apps that need direct graph/SVG slots use the session-bound host handle.
The viewport grid remains aligned to graph coordinates and increases its world-space interval by powers of two while zooming out, keeping visible dots separated instead of collapsing into sub-pixel noise. Graph clients that render SVG connections should update their paths in the same animation frame as the host camera transform.


## Input API

Every application window receives `core.input`. It normalizes mouse, pen and touch through Pointer Events and exposes immutable pointer snapshots keyed by pointer ID. `await core.input.ready` verifies the `input.events` capability; `core.input.subscribe(handler)` returns an unsubscribe function. Event types include `pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `swipe`, `wheel`, `gesturestart`, `gesturechange`, `gestureend`, `pinch` and `rotate`. Two-pointer transform events include the live center, cumulative scale and rotation; `getState()` returns the active pointers object. `input.events` is the baseline capability for the owning application's isolated window and is automatically granted in every install profile, including recovery/relocation. It exposes Pointer Events only inside that app's own opaque-origin iframe. It does not grant global input capture, cross-window control, input injection or inter-app control; each such system capability requires a separate explicit user decision.

### UX Service API

`core.ux.getTemplates()` returns the system's declarative layout-template catalogue. `core.ux.createLayout({ template, ratio, minPaneSize, gap, breakpoint, slots })` creates a responsive composition in the current Activity. The built-ins are `split.horizontal` (`start`, `end`), `split.vertical` (`top`, `bottom`), `stack.tabs` (`first`, `second`) and `single` (`content`). Layout handles expose `slot(name)`, `child(name)`, `setSlot(name, content)`, `setRatio(value)`, `update(patch)`, `getMode()`, `selectTab(name)`, `embedActivity(name, intent)`, `resize()` and `dispose()`. Split handles provide pointer and keyboard dividers. Embedded Activity geometry is measured from the actual slot and updated when the slot/window changes size. Horizontal split automatically becomes vertical below its configured width breakpoint; vertical split adapts when the available height is constrained. Nested layout descriptors are supported and bounded by the system service.

Popup/dialog orchestration is exposed only through `core.ux.openPopup`, `core.ux.openDialog`, `core.ux.updatePopup`, `core.ux.closePopup` and `core.ux.onEvent`; these delegate to the Design renderer for visual output. The app-facing `core.design` popup compatibility facade has been removed. Trusted system applications retain their narrowly scoped Design renderer/editor APIs.

`core.defaults.get("text-editor")` resolves the selected default text-editor app and its declared screen Activity. A default selection is not an embedding grant: cross-app embedding still requires the exact `application.screen.embed` scope and target Activity publisher opt-in.
