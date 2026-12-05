# SPEC.md — Phase 6 architecture addendum

> This checkout did not contain the supplied baseline SPEC.md. This file records the approved additive requirements §§26–29 and the Phase 6 delivery delta; it does not pretend to reproduce or replace §§0–25 of the supplied canonical SPEC.

## 24.13. Phase 6 prototype — amended acceptance

The executable prototype is an independent implementation under `prototype/`. It must not import or call the legacy Baklava core, module loader, legacy FS, runtime, security checks, or build pipeline.

Required prototype demonstrations:
1. Nested adaptive flow container.
2. Reversible shared-element popup transition with blur/fade and spring motion.
3. `/tmp/dom` → `/vdom/` through the in-memory Kernel bridge.
4. SHA-256 content-addressed `/cache/raw/<sha256>` with verification on read.
5. Application installation from a signed `.bap` archive through the System Installer.
6. Deny-by-default permission request and explicit trusted-user decision.
7. `audio.out.speaker` handler attachment only after the matching path grant.
8. Stateless Dynarouter hot-swap with graph generation pinning.
9. Multi-user `/tmp/scoped/<uid>/<app-id>/`, `/cache/scoped/<uid>/<app-id>/`, and `/users/<uid>/scoped/<app-id>/data/`.
10. `ui.design` map pipeline with a semantic component tree, `com.system.md3` handler, `com.system.bare` fallback, and a parallel `effects.grayscale` branch.
11. MD3 Button, Card, TextField and TopAppBar semantic components, plus Card → Dialog shared-element transition.
12. System Installer UI at `/priv-app/com.system.installer/`, including package preview, permission display, explicit install confirmation, progress, installed-package list and uninstall.

The prototype may mock the Kernel, but the mock must enforce the public contracts being demonstrated. Priv-app patch-code remains an explicit fail-closed stub; Router RTOS uses the bounded Worker/WASM dispatcher prototype described in spec.md §38.

## 26. Maintainability

### 26.1. Semver
The public prototype API uses `0.x.y`. A minor release may contain only backward-compatible changes. Breaking changes require a major version.

### 26.2. Deprecation
Deprecation is permitted during `0.x` without a long deprecation window, but every deprecation must be recorded in `CHANGELOG.md` with a migration path.

### 26.3. Breaking change protocol
Every public API change, including in `0.x`, must have a `CHANGELOG.md` entry classified as `breaking`, `feature`, or `fix`.

### 26.4. Replaceable modules
Any prototype module must be replaceable without modifying `core`. If replacing `animation`, `layout`, `router`, `design`, `cache`, or another module requires edits to `core`, the module boundary is violated.

### 26.5. Docs as DoD
Every public API needs at least one documentation line and one invocation example.

### 26.6. Regression tests
Every fixed prototype bug requires a regression test that fails before the fix and passes after it. Current automated suite covers nested-field geometry, window geometry, sandbox RPC allowlist/session binding/rate and payload limits, package-local module resolution, app cache isolation, Router scope and graph contracts. Latest test run: 102/102 passing. Browser checks additionally install and launch a signed Red-Team .bap, verify iframe sandbox flags/opaque origin and inspect desktop/mobile window geometry; those browser checks are currently manual, not yet automated.

### 26.7. Experimental APIs
Experimental APIs must be marked `@experimental` and are outside semver compatibility guarantees.


### 26.8. Red-Team sandbox probes

The Red-Team application must test ordinary-app Worker isolation by reading the effective CSP from its own sandbox document, not by attempting a Blob Worker that is intentionally denied. A strict 'none' policy is BLOCKED, a policy permitting Worker sources is FAIL, and an unavailable policy is INCONCLUSIVE. A stale Kernel application session (ESTALE) terminates the remaining session-bound probes and makes the overall run INCONCLUSIVE; expired sessions must never be treated as a successful security denial.


## 27. MD3 Expressive

### 27.1. Tokens
Design components emit semantic tokens such as `md.sys.color.primary`. MD3 component styling must resolve semantic tokens; hard-coded semantic colors are forbidden.

### 27.2. Dynamic theme
A seed color generates a deterministic palette procedurally in WASM. The JS-facing API and token names remain independent of the WASM implementation.

### 27.3. Components
The minimum semantic component set is Button, Card, Dialog and TopAppBar. Phase 6 additionally demonstrates TextField.

### 27.4. Motion
Expressive transitions use spring-based motion with configurable stiffness, damping, mass and duration, and respect reduced-motion preferences.

### 27.5. Expressive surfaces
The system supports squircle-like geometry, floating panels, elevation, blur and layered surfaces. Surface colors and content colors are token-driven.

## 28. UI Pipeline in Dynarouter

### 28.1. Semantic tree
Components emit only a semantic component tree (VDOM) containing component identity, semantic properties and design-token references. Components do not emit concrete theme colors or final visual styles.

### 28.2. `ui.design` path
Dynarouter exposes builtin path `ui.design`. The current executable VisualGraph contract is a line pipeline: SemanticVDOM input → Renderer → Compositor Add → mandatory system Display Effects → Screen Output. Compositor Add consumes its connected RenderObject base constant and the Renderer output. Display Effects consumes the completed RenderObject and emits a DisplayFrame; individual effects may be disabled without removing this final system stage. A disconnected or disabled required stage fails only when the UI route is invoked. Compilation and Apply do not test stage connectivity. The compiled VisualGraph plan is supplied to the trusted Design service for each pinned Router generation. A broken route aborts only its ui.design WASM Worker with ENOTCONN; the pipeline clears its mount and returns null rather than preserving stale content.

### 28.3. MD3 handler
`com.system.md3` is a registered Renderer implementation on `ui.design`: it resolves semantic token references into generated MD3 theme tokens and styled VDOM metadata. `com.system.bare` is another explicit Renderer implementation.

### 28.4. Effects
The system Display Effects stage runs after Compositor Add and immediately before Screen Output. The stage always executes; its configured effect handlers may return a no-op frame when disabled. This ordering guarantees that effects see the complete composited RenderObject and cannot be bypassed by a Renderer or Compositor implementation. Parallel effects branches and arbitrary mutator/observer ordering remain future graph contracts, not implied by the current linear implementation.

### 28.5. Fallback
There is no silent raw pass-through when a required graph stage is disconnected or unsupported. Apply persists a serializable VisualGraph envelope without topology validation; every registered route receives a compile plan and a broken route never keeps serving its previous output. `com.system.bare` is the explicit raw-semantic-VDOM renderer selected through the Design service API; it still participates in the compiled Renderer → Compositor path.

## 29. Application Package Format (.bap) & System Installer

### 29.1. Package layout
A `.bap` file is a ZIP archive containing:
- `manifest.json` — root manifest with `id`, `name`, `version`, requested permissions and `provides`.
- `code/` — JS/WASM application code.
- `assets/` — static assets such as icons and fonts.
- `signature.sig` — signature envelope covering the canonical manifest and SHA-256 digests of all package files except the signature file itself. The accepted production algorithms are a trusted HMAC scheme or build-key signature. Prototype mock uses HMAC-SHA-256.

### 29.2. Role separation
**Kernel — `kernel.app-manager`:**
- Exposes low-level `install(stream, signature)`, `uninstall(app-id)`, and installed-app listing APIs.
- Independently parses and verifies the archive and signature. Invalid, missing, mismatched or untrusted signature returns `E_INTEGRITY`.
- Prevents Zip Slip by normalizing each path and rejecting absolute paths, drive prefixes, backslashes, NUL, `.`, `..`, duplicate paths and symlink entries with `EACCES` or the appropriate structural error.
- Prevents Zip Bombs with a maximum expanded size of 50 MiB and a maximum of 1000 regular files. Exceeding either limit returns `E_STATE_TOO_LARGE`; decompression must be bounded while streaming.
- Accepts only `manifest.json`, `signature.sig`, `code/**` and `assets/**` entries.
- Validates manifest schema, application id, version, requested capabilities and provides.
- `manifest.defaultRoles` is a bounded array of application roles (for example `desktop`). Every role must be assigned to exactly one `manifest.activities[]` entry through that activity's own `defaultRoles` array. The activity must be marked `screen: true`; role candidates are discovered only from the verified installed manifest, never from package name or privilege level.
- A package may declare up to 64 independent activities and may declare multiple `screen: true` activities. `screen` means the activity renders a screen; it does not imply public/exported access or automatic embedding. An activity used as a desktop provider is the one screen activity whose `defaultRoles` contains `desktop`; the remaining screen activities may be internal panels, dialogs or subviews.
- Extracts to a private per-install staging area, then atomically publishes the complete tree under `/apps/<app-id>/`. On failure, staging is discarded and no partial live installation is visible.
- Uninstall removes `/apps/<app-id>/`, all `/users/<uid>/scoped/<app-id>/` data and app-scoped grants as one Kernel-controlled operation.

**System Installer — `/priv-app/com.system.installer/`:**
- Is a separate trusted UI application, not the package security authority.
- Accepts `.bap` via file input, file manager or drag-and-drop.
- Reads `manifest.json` in memory only for an untrusted preview; it does not persist or trust preview metadata.
- Displays app name, icon, version and requested permissions.
- Calls Kernel `app-manager.install()` only after explicit user confirmation.
- Displays progress and the installed-app list; calls Kernel `app-manager.uninstall(app-id)` for removal.
- Cannot bypass Kernel signature, path, size, manifest or namespace validation.
- Provides a narrow trusted App Manager read API for enumerating and reading package code modules and stylesheet assets; the desktop supervisor, not the application, obtains these files.

### 29.3. Install flow
1. The user selects or drops a `.bap` package into System Installer.
2. Installer parses the manifest in memory and shows app identity and requested permissions as unverified preview data.
3. The user explicitly confirms installation.
4. Installer passes the archive stream and embedded signature to Kernel `app-manager.install()`.
5. Kernel reparses, verifies, validates paths/limits/manifest, stages and atomically publishes the application.
6. Installer queries the Kernel app-manager registry and refreshes the installed-app list.
7. Requested permissions remain deny-by-default; grants require the separate permissions flow.
8. On launch, the supervisor creates a per-app session and application API allowlist, loads code modules through the trusted App Manager, and mounts the UI in an iframe sandbox with only allow-scripts enabled.
9. Each app window receives a dedicated MessagePort RPC broker. The broker binds the Kernel session, checks method allowlists, payload size and call rate, and injects the real session into session-bound APIs.
10. Closing/uninstalling the app closes the RPC channel and removes the sandbox frame. The app receives no direct access to the supervisor DOM, application registry or Kernel implementation objects.

### 29.4. No CDN and ZIP implementation
ZIP parsing and decompression use native browser APIs only, including `DecompressionStream('deflate-raw')` where supported. Third-party ZIP libraries such as JSZip are prohibited. The implementation must fail closed when a required native decompressor is unavailable; it must not fall back to an unbounded or unsafe parser.


## 30. Unchecked VisualGraph compilation and Router API registration

- Graph compilation is independent of topology validity. Apply persists a serializable VisualGraph and generates immutable per-route execution plans even when nodes, endpoints, ports, types, cardinality, Data/ExecutionSignal edges or cycles are broken. Diagnostics are not a compile gate; route failures occur only when the affected node/path executes.
- Kernel Router publishes built-in graph API nodes for camera capture, location read and app-relative filesystem operations. Registered graph nodes dispatch through a trusted Kernel callback and retain the original app session; filesystem syscalls continue to enforce per-app read/write capabilities.
- Applying a new VisualGraph generation notifies subscribers. The UI design pipeline reapplies the current semantic trees to all remembered mounted surfaces; a later graph repair automatically restores surfaces that were cleared by an earlier ENOTCONN.
- Camera data in this prototype is still a permission-selected mock frame returned per invocation. Continuous hardware camera streaming and push subscriptions remain out of scope until a real device provider and stream transport are implemented.


## 31. RTOS filesystem transfers and opaque references

- The 32 KiB RTOS limit applies to messages copied through Worker/WASM, not to the final in-process response delivered to the same caller. Larger serializable responses are retained by the Kernel supervisor under a call-scoped opaque reference; only that reference traverses Worker/WASM. The reference is validated against the pending call before the supervisor returns its original value. Limits: 16 MiB per deferred response and 64 MiB total per runtime; cancellation, timeout, completion and Worker teardown release the retained value. Requests still use the fixed 32 KiB envelope.

- The 32 KiB RTOS IPC envelope is not a filesystem file-size quota. Existing Kernel file limits remain authoritative (16 MiB user data, 2 MiB CodeSpace, 4 MiB VisualGraph).
- Large file data is not serialized into a single IPC envelope. The Kernel-owned `system.filesystem` provider owns transfer buffers and exposes opaque, unguessable handles bound to the exact authenticated app session and session epoch.
- Read protocol: `beginRead(path)` → `readChunk(handle, offset, length)` → automatic release at EOF or `closeRead(handle)`. Each chunk rechecks current read authorization.
- Write protocol: `beginWrite(path, totalSize)` → sequential `writeChunk(handle, offset, bytes)` → `commitWrite(handle)`; `abortWrite(handle)` discards staging. The target path is unchanged until all bytes arrive and the Kernel performs its normal atomic write syscall.
- Chunk size is at most 12 KiB, below the 32 KiB IPC budget after typed-array encoding overhead. Handles expire after 60 seconds; at most eight transfers per session and 32 MiB aggregate staged data are retained by one provider. The system.filesystem RTOS call watchdog is independently bounded at 60 seconds to allow durable-store hydration and filesystem lease waits; this does not change file-size or IPC limits.
- Trusted `core.fs.readFile()` and `writeFile()` preserve their byte-oriented API and perform the transfer protocol internally. Third-party sandbox apps also receive session-bound `core.fs` handle/chunk/commit/abort RPC methods with 12 KiB chunk schemas; their convenience `writeFile()` RPC remains capped at 1 MiB per call. The graph Toolbox exposes the handle/chunk/commit operations for explicit dataflow graphs.
- A handle is a capability-like reference, not a filesystem path or a transferable bearer token: every use must carry the original session, and handles cannot be reused by another app/session.

Focused Red-Team, application-sandbox and RTOS regression verification: 49/49 passed.

### 26.9. Installed-app registration race

A package update invalidates all sessions for that app. Desktop's asynchronous registration must be revision-pinned: if an update/uninstall occurs while metadata is loading, the stale attempt cannot publish its session or Window Manager entry. A newer package event is queued until the old attempt finishes; uninstall queues no replacement. Kernel process-runtime attachment is awaited and a rejected attach must clean up the sandbox instead of escaping as an unhandled promise rejection.

### 26.10. System BAP stylesheet dependencies

System BAPs execute from package-scoped Blob module URLs. Relative stylesheets are bundled as signed code/ dependencies and imported as CSS modules; an application must not construct adjacent asset URLs from import.meta.url. Missing CSS dependencies fail package loading rather than falling back to unsigned HTTP content.

### 26.11. Process Monitor and execution boundaries
- The trusted process inventory DTO carries the Kernel runtime descriptor (context, preemptible, enforcement); the monitor renders the parent/child PID tree by default.
- Selected-process diagnostics show its latest Kernel error and bounded rolling CPU/Managed Heap samples. The UI distinguishes measured JS CPU, explicit quota accounting, logical RenderObject payload and shared renderer heap.
- Dedicated Worker execution slices use a private MessagePort START/END protocol and a supervisor-owned watchdog based on the process and ancestor CPU budgets. A Worker that does not return control before its budget expires is terminated by Kernel.
- Trusted system UI app-container processes are created only when the first window opens and are terminated after the last window closes. A system UI container is nested under its own long-lived service session when one exists; the Permissions prompt portal reuses the trusted service session instead of creating an idle duplicate container.
- The built-in Resource Monitor declares a signed Worker entry and runs its polling/pagination/history model in a Kernel-managed Dedicated Worker. Parent-to-child messages are accepted only for an active direct child; payloads are structured-cloned over its private MessagePort. The host iframe remains responsible for DOM and chart rendering and is not preemptible. Process inventory and sample history are bounded to 4096 processes and 30 samples per process.
- Synchronous callbacks nested inside an already measured callback share one execution slice. Duplicate/overlapping protocol frames terminate the offending Worker.
- Sandboxed app-window iframes remain non-preemptible because they share the renderer main thread. They must be identified as such; they do not have OS process CPU/RSS isolation.

### 26.12. Host-controlled Worker UI and Compositor RPC

A Kernel Dedicated Worker may send a bounded semantic VDOM transaction to its trusted parent Host with `process.ui.commit(tree)`. The Host owns all DOM creation and mutation; DOM nodes, Window/document objects and callback references never cross the process boundary. The `baklava.compositor.v1` protocol is revision-pinned and serialized, with a matching Host ACK/REJECT, a 512 KiB transaction limit, bounded node/depth/text budgets, allowlisted tags/attributes/events and a five-second ACK timeout. Host input is returned as compact semantic event data over the authenticated direct-child private MessagePort. Stale revisions, invalid trees, mismatched ACKs and transport closure fail closed. The Resource Monitor is the first integrated consumer; universal migration of ordinary BAPs from shared-renderer iframes is not complete.


### 26.13. Dependency-aware boot and version-aware signed system package refresh

- The durable Kernel package registry remains the source of truth for a completed signed system image. Every online boot refreshes only the small `/repository/index.json` descriptor before starting system providers, compares semantic versions, and downloads only archives whose installed revision is older. An unchanged image performs one metadata request and zero BAP archive downloads. A missing/corrupt package enters recovery/provisioning. User uninstall tombstones remain authoritative.
- If the repository is unavailable, a completed image boots from its durable package store and last cached catalogue/archive bytes where available. Cached bytes remain untrusted until their BAP identity and pinned Ed25519 signature are revalidated by Kernel. An incomplete first boot still requires a usable package catalogue and signed archives.
- Package module loads are memoized as in-flight promises per boot so concurrent consumers share one verified module load.
- System service startup is represented as a dependency graph. Missing dependencies and cycles are reported before execution; independent services start concurrently. A failed prerequisite does not veto its dependents: after bounded recovery attempts, dependent components are still attempted in isolated mode and report their own failure if they require the unavailable prerequisite.
- Each service receives bounded automatic retries with a component-specific recovery hook (cache invalidation, module re-read or process cleanup) between attempts. After the retry budget is exhausted, only that component is marked unavailable; the boot coordinator continues with independent and dependent tasks and records the degraded state.
- Installed application registration starts concurrently for independent applications and retains per-package revision fencing and partial-process cleanup.
- The first-boot screen has no artificial completion timer. Component failures do not hold the OS in a fatal boot screen: after repair/retry, the shell continues with the failed capability disabled. The wallpaper surface may remain empty when no desktop provider can be initialized. A post-boot system dialog lists every failed component and its diagnostics; a persistent status control reopens the report.
- Regression checks cover dependency validation, cycle detection, parallel execution, dependency ordering, bounded retry, independent-task continuation, one catalogue refresh on an online subsequent boot, zero archive downloads when versions are unchanged, and downloading only the single stale archive when one system package advances.

### 26.14. System EditorField and Graph Editor camera contract

- `EditorField` is a reusable system UI component supplied by the common Design/UI runtime. It owns one bounded viewport, a scroll extent and one graph-space scene containing both SVG wires and graph nodes. The complete scene receives exactly one zoom transform.
- Root VisualGraph and every nested CodeSpace use the same component with independent `EditorFieldCamera` instances. Nested zoom, scroll, pan and local coordinates cannot mutate or bubble into a parent camera; nested camera state survives editor rerenders.
- Wheel without Ctrl/Meta zooms the active field around the pointer and cancels page/ancestor scrolling even at zoom limits. Outside EditorField, native scrolling remains available. Nested field wheel events are consumed before the parent camera.
- Middle-button drag and Space + primary drag pan only an empty field background. Touch supports one-finger background pan and two-finger pinch zoom; node drag and interactive controls retain pointer ownership.
- Camera owns graph/client conversion, bounded zoom and scene extent. Port anchors are read from real DOM bounding boxes and transformed through the active camera; a port's geometry is measured once per animation frame and redraw stays event-driven.
- Scene extents follow actual node bounds with a reasonable minimum workspace. Fixed huge canvas dimensions and repeated transforms of SVG/node layers are prohibited.
- Graph startup performs independent durable VisualGraph and Toolbox reads concurrently and skips the duplicate root CodeSpace read when canonical VisualGraph state is already present. Legacy CodeSpace remains supported during migration; Apply repairs a missing CodeSpace root.
- Graph context nodes mount through a single DocumentFragment. Toolbox preview nodes are created only when the relevant category is expanded.
- Regression checks cover pointer-anchored zoom, wheel ownership at min/max, nested camera isolation, coordinate conversion, pan/pinch, single scene transform, wire anchors, camera disposal, lazy previews and reduced boot I/O.

### 26.15. Window-scoped UI surface lifecycle and process listener cleanup

- Every `ui.design` target is owned by the exact process session that rendered it. The API exposes same-owner `release(target, session)` and `releaseSession(session)` operations; attempts to release another session's target fail with `EACCES`.
- Window Manager releases all `ui.design` surfaces for a closing process after the app's dispose callback and before terminating the Kernel session. Release invalidates pending render revisions so late completions cannot republish detached targets.
- If a stale surface is encountered during a graph refresh, `ESTALE` prunes that surface permanently. Future VisualGraph notifications continue updating live windows without invoking the invalidated session.
- Trusted `core.process.on(session, signal, handler)` is asynchronous across the system-service boundary and yields a disposer. A system app must await registration before invoking that disposer during teardown. Kernel termination remains the final automatic handler cleanup.
- Resource Monitor awaits message-listener registration and unregisters it before stopping its child Worker and disposing the Host Compositor.
- Regression checks cover target/session ownership, session-wide release, stale-session pruning, unaffected live surfaces, process.on disposer resolution and Resource Monitor teardown.


### 26.16. On-demand package loading, memory-aware cache and lazy app lifecycle

- The durable Kernel package store remains authoritative. Subsequent startup restores package metadata from the committed image and does not reinstall or download unchanged BAP archives.
- Separate signed system service/UI entries. Start only boot-critical services at startup; start other services through a dependency graph when needed. Register system UI descriptors at boot but import UI/Worker code only on first launch.
- Register ordinary installed BAP launcher/activity metadata without reading source code. On Activity launch, load only that entry and its relative-import dependency closure; share in-flight module reads and do not keep an extra ActivityManager copy after mount preparation.
- Maintain separate bounded LRU caches for system and ordinary package source. Idle warmup is gradual, does not execute package code or spawn processes, and is skipped without memory headroom. Re-evaluate the memory budget on access and evict unpinned entries on pressure/visibility changes.
- Do not claim that ESM module code can be unloaded from the browser realm. Eviction revokes source Blob URLs and releases source strings; reload of the realm remains the hard reclamation boundary for imported ESM modules.
- Batch sandbox execution-accounting IPC to at most one sample per 250 ms. Preserve the opaque-origin iframe, CSP and per-method RPC security boundary.
- Settings and Window Manager UI receive only explicit non-dangerous bootstrap capabilities needed by their declared services; bump and re-sign their package revisions when those grants change. Installer starts App Manager/Design/Localization on demand before first render.
- Keep the first-boot UX brief, tolerate missing optional progress elements, remove artificial completion delays and preserve a visible degraded-start report.


### 26.17. Linear graph compilation and anchored Design API dialogs

- Router route plans are partitioned with prebuilt node/route indexes in O(V + E + R); edge endpoint membership must never use a per-edge linear scan of route nodes.
- Browser VisualGraph commit and recovery compile the VisualGraph and route execution plans in a Dedicated Worker. Compilation does not perform topology validation; a Worker failure uses the same pure synchronous compiler as a compatibility fallback.
- Design re-rendering preserves the scroll offsets of visible app content containers. The shared-element source and destination geometry are measured after the corresponding scroll state is restored, so an anchored dialog cannot jump to a different position when its semantic tree is replaced.
- `AnchoredDialog` is a first-class semantic component of system `ui.design`. `Button.anchorId` and `AnchoredDialog.anchorId` establish the shared-element relationship. The system Design renderer owns anchor geometry, viewport clamping, modal focus, Escape/outside dismissal and morph transitions in both directions. An application may declare content/actions but may not implement the popup as custom DOM, a browser modal or app-owned animation.
- Installer move, uninstall, update and privileged-install confirmations must use `AnchoredDialog`; the surface must morph from the action button and return to it when dismissed.
- Regression checks cover large route partitioning, semantic anchor pairing, Renderer/Compositor routing and accessible dismissal.


### 26.18. System Design N-switch, popup lifecycle and app security profiles

- The system semantic library exposes `NSwitch` (2–12 bounded, unique labeled values), `Popup` and `Dialog`. Design renders the shared indicator, accessible radio semantics, pointer/keyboard selection, modal surface, safe-area sizing and reduced-motion behavior.
- `core.design.openPopup/openDialog/updatePopup/closePopup` create and manage host-owned portals. Popup handles are session-bound; nested portals inherit the same owner, parent close recursively closes descendants, and closing restores focus. Applications do not construct modal DOM or attach per-render button listeners.
- The Design event bridge delivers semantic Button/NSwitch/form actions to the exact owning app target even when controls are portalled. It forwards the original trusted browser event; services must not treat a synthetic event as consent or authorization.
- Permission Manager exposes quarantine, isolation, elevated, root and system profiles. Elevated/Root/System require a separate user confirmation; Root/System are unavailable outside `/priv-app`; signed base-image packages are immutable.
- Kernel derives permissions from the verified installed manifest, recomputes automatic grants, preserves separate manual grants, commits the profile and HMAC-sealed registry/grants durably, writes an audit event and invalidates all existing sessions. New sessions observe the chosen sandbox and grant set.
- Tests cover five-position keyboard/pointer behavior, nested popup embedding and cleanup, action routing from portal DOM, trusted confirmation, owner-session checks, profile persistence, Root/System constraints and stale-session revocation.


### System package boot network policy

Once the signed BAP base image and durable bootstrap marker are valid, normal boot performs no repository or archive network requests. Updating system packages is an explicit Installer action. Network provisioning is permitted only while the base image is incomplete (first install or recovery after a storage reset).


### 26.19. Application-facing System Design bridge and Baklava Files

- An ordinary sandboxed BAP receives `core.design` only when its publisher-verified manifest explicitly requests `ui.design`. The supervisor binds the API to the exact app window root and authenticated Kernel session; the app cannot provide a DOM target, selector, host object or arbitrary parent portal.
- The sandbox API supports `openPopup`, `openDialog`, `updatePopup`, `closePopup` and event subscription. It returns opaque popup handles, allows nested popup embedding only through a same-session parent handle, limits each app to 32 live handles, and cleans up descendant handles and host portals recursively.
- The Design event sideband returns bounded scalar action/change/dismiss details and a boolean derived from the native browser event's `isTrusted`. Original DOM events and DOM references never cross the sandbox boundary. A trusted interaction does not itself grant permissions.
- Baklava Files is an ordinary `apps` BAP, not a `priv-app`. It uses Kernel `core.fs` exclusively, keeps private app data implicit to its UID/app namespace, requests personal-home read/write separately, and requests cross-app data access only for one exact target app ID and operation. It must not expose wildcard cross-app access or bypass per-operation Kernel permission checks.
- File creation, rename, replacement and deletion confirmations are rendered through System Design `Dialog`/`TextField`/`Button`; app-owned native `<dialog>` and popup DOM are prohibited.
- The signed release is published in the ordinary BAP repository descriptor and remains outside the immutable base-image/system package list. Initial installation is explicit through System Installer → Add package; the repository descriptor is available for future update checks.
- Regression checks cover manifest-gated facade exposure, exact session binding, host target ownership, nested portal lifecycle, RPC method schemas/session injection, trusted scalar events, Files path/permission policy, and system-dialog usage.

### 26.20. First-boot live operation console

- The first-boot screen places a bounded terminal-style operation log to the right of the progress card on wide displays; on narrow displays it stacks below the progress card without horizontal overflow.
- `BaklavaBoot.log(message, level)` accepts text-only entries (`info`, `success`, `warn`, `error`), retains at most 240 DOM lines, preserves follow-scroll behavior, and displays event timestamps/counter. Log messages must be inserted with `textContent`, never HTML parsing.
- Phase progress reports include current task/package action names and generate journal entries when the operation changes. Boot `console.warn`/`console.error`, degraded component warnings and fatal errors are mirrored while the boot screen is active without suppressing the DevTools console.
- Reduced-motion preferences disable console entry animations. The boot console is diagnostic UI only and must not delay boot completion or make the desktop depend on optional logging elements.
- Regression checks cover the log surface/DOM structure, bounded text-only insertion, phase-to-operation logging, responsive breakpoints, and reduced-motion behavior.


### 26.21. Degraded boot, Default Applications service and multi-screen Activities

- Boot is best-effort at component granularity, not all-or-nothing. The Kernel is initialized with persistent storage first; if that adapter fails, one isolated retry uses volatile in-memory state and prominently warns that writes will not survive reboot. If both Kernel paths fail, the shell still exits its boot screen into a safe empty wallpaper surface and shows the initialization diagnostic.
- System package provisioning, package runtimes, individual services, UI registrations, installed-app inventory and optional warmup are independently guarded. A failed component is cleaned up, retried after a targeted recovery action where possible, then disabled and reported; it must not prevent unrelated or dependent components from being attempted. A disabled dependency may cause its consumer to fail, but that failure is isolated and reported rather than aborting the OS.
- `com.system.defaults` is the authoritative Default Applications service. It stores per-user selected app IDs in Kernel-sealed durable state. Kernel derives eligible providers only from verified manifests. `priv-app` status alone never makes an app eligible for a role. A fresh install with no explicit default does not silently select the first candidate; it displays the role chooser. A missing or failed desktop provider leaves an empty wallpaper surface and does not fail startup.
- `manifest.defaultRoles` is the application-level array of roles the app can provide. `activities[].screen: true` declares a visual screen activity. `activities[].defaultRoles` assigns a role to exactly one screen activity in that package. Therefore a package can expose many screen activities, but `desktop` points to one specific activity. The host mounts that activity as the desktop root; all other activities remain independently launchable/embeddable according to their declarations.
- The activity limit remains 64 per package. A screen activity may be `exported: false` and still be launched or embedded by its own package. Internal embedding requires `embeddable: true` and `embeddableTo` containing the owning app ID, but does not require the cross-app `application.screen.embed` capability. Cross-app embedding additionally requires `exported: true` and the exact `application.screen.embed` grant for `{targetAppId, activityId}`.
- A click on an ordinary installed-app desktop icon is dispatched through the trusted Desktop Host API to `ActivityManager.startActivity({appId, activityId: "main"})`, never by bypassing Activity Manager with a direct Window Manager launch. The host captures the active desktop process session when mounting the provider; callers cannot supply or spoof it. Activity Manager verifies both sessions, applies the target's exported policy, validates intent data, honors `launchMode`, and provides a restart factory for the failed Activity window. Trusted base-image system UI remains on its separately supervised host lifecycle.
- System UI Activity mounting accepts both the generated `mount` export and the package's declared `system.uiExport`. This backward-compatibility path is required because a completed durable system image must boot its already-installed signed BAPs offline; package updates remain explicit and must not be forced during ordinary startup.
- Each mounted screen root owns an activity layer. An app's primary screen may embed multiple sibling screen activities; each embedded screen receives its own content layer and child activity layer, so it may itself embed further screens. Parent teardown recursively closes descendants and child processes. Each caller process remains limited to four direct embedded surfaces.
- Regression checks cover fresh boot with zero desktop providers, chooser ordering after degraded-start diagnostics, normal-app desktop registration, role/activity mismatch rejection, four or more screen activities in one package, non-exported self-embedding, cross-app denial without exact grants, nested activity cleanup and service recovery after a failed dependency.
