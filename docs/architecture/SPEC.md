# docs/architecture/SPEC.md — Phase 6 architecture addendum

> This checkout did not contain the supplied baseline docs/architecture/SPEC.md. This file records the approved additive requirements §§26–29 and the Phase 6 delivery delta; it does not pretend to reproduce or replace §§0–25 of the supplied canonical SPEC.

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
9. Multi-user isolation by full package identity: `/tmp/scoped/<userUid>/<distribution>/<ownerUid>/<appId>/`, `/cache/scoped/<userUid>/<distribution>/<ownerUid>/<appId>/`, and `/users/<userUid>/scoped/<distribution>/<ownerUid>/<appId>/data/`.
10. `ui.design` map pipeline with a semantic component tree, `com.system.md3` handler, `com.system.bare` fallback, and a parallel `effects.grayscale` branch.
11. MD3 Button, Card, TextField and TopAppBar semantic components, plus Card → Dialog shared-element transition.
12. System Installer UI for the shared `com.system.installer` System application, including package preview, explicit `System`/`User` distribution selection, independent privilege profile, confirmation, progress, installed-package list and uninstall.

The prototype may mock the Kernel, but the mock must enforce the public contracts being demonstrated. Legacy `privAppOnly` manifest declarations are capability eligibility markers, not package-placement requirements: normal-profile installs omit them from the effective request set and do not show permission prompts. Priv-app patch-code remains an explicit fail-closed stub; Router RTOS uses the bounded Worker/WASM dispatcher prototype described in docs/architecture/spec.md §38.

## 26. Maintainability

### 26.1. Semver
The public prototype API uses `0.x.y`. A minor release may contain only backward-compatible changes. Breaking changes require a major version.

### 26.2. Deprecation
Deprecation is permitted during `0.x` without a long deprecation window, but every deprecation must be recorded in `docs/development/CHANGELOG.md` with a migration path.

### 26.3. Breaking change protocol
Every public API change, including in `0.x`, must have a `docs/development/CHANGELOG.md` entry classified as `breaking`, `feature`, or `fix`.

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
- Extracts to a private per-install staging area, then atomically publishes the complete tree to the identity-derived root: `/system/apps/<appId>/` for `distribution=system`, or `/users/<ownerUid>/apps/<appId>/` for `distribution=user`. On failure, staging is discarded and no partial live installation is visible.
- Uninstall removes exactly one `(distribution, ownerUid, appId)` package tree, its grants and its package-private data roots. A shared System package has separate data for each active user; uninstalling a User package never removes a same-ID package belonging to another user or the shared System package.

**System Installer — shared System application `com.system.installer` (source files are under `prototype/priv-app/`):**
- Is a separate trusted UI application, not the package security authority.
- Accepts `.bap` via file input, file manager or drag-and-drop.
- Reads `manifest.json` in memory only for an untrusted preview; it does not persist or trust preview metadata.
- Displays app name, icon, version and requested permissions.
- Calls Kernel `app-manager.install()` only after explicit user confirmation. Distribution (`user` or `system`) and privilege level (`normal`, `privileged`, `root`) are separate inputs and separate UI fields.
- Installed User-package cards expose a direct privilege selector for Normal, Privileged and Root. A privilege increase (or entry into an Elevated/Root execution profile) requires an anchored confirmation; downgrades apply without elevation confirmation. The selector calls the App Manager `security-profile` transaction directly, without requiring a BAP file, reinstall or data migration. Kernel invalidates old app sessions and the UI tells the user to relaunch the app. Package preview also loads the existing profile, and Update may still apply an explicit profile-only change when the BAP version is unchanged.
- The App Manager system service and Installer are independently versioned signed base-image packages. A service API change (such as `security-profile`) must advance the App Manager BAP and trigger a one-time base-image reconciliation; updating only the Installer must not leave the live provider on an older API.
- Displays progress and the installed-app list; every update/move/uninstall action addresses an exact distribution and owner, and critical live services require the maintenance confirmation path.
- Cannot bypass Kernel signature, path, size, manifest, owner-UID or distribution validation.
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

Desktop shortcut visibility is controlled independently by the optional boolean `manifest.desktop` (default `true` for compatibility). A package is included in the desktop inventory only when `desktop !== false` and it declares a screen-bearing `main` Activity (`activities[]: { id: "main", screen: true }`). `desktop: false` hides only the shortcut; it does not disable package installation, background Activities, other launch paths or Package Manager visibility. The `screen` field describes an Activity, not the package shortcut. An icon asset is optional; the desktop may render a fallback icon.

### 29.5. Package distribution, immutable identity and process context

- An installed package is identified by `(distribution, ownerUid, appId)`. `distribution` is exactly `system` or `user`; a System package has `ownerUid=system` and is shared by all users, while a User package has a real user owner and is visible only to that user. The same `appId` may exist in the System distribution and in multiple User distributions.
- `appId` is immutable. A distribution move changes only the package's distribution/owner identity; it never renames the app, rewrites its manifest or activity IDs, or creates a replacement identifier.
- `privilegeLevel` is independent of distribution and is exactly `normal`, `privileged` or `root`. System provenance, `systemPackage`, `baseImage`, package source directory and storage path never grant permissions, Root access, unsandboxed execution or immutable status.
- A move is an atomic relocation of the same signed package files to a new identity. It takes source and target identity locks, requires confirmation, rejects an occupied target, preserves `appId` and `privilegeLevel`, invalidates source sessions, and revokes source-identity grants. Quarantine remains Quarantine; Elevated, Root and System profiles are reduced to Isolation on relocation. Effective permissions are recalculated from the signed manifest and target identity, and only the target profile’s safe automatic grants are newly materialized; grants are never copied. Package-private data is never copied to the target identity. A package may move into the global System distribution without acquiring trusted system-package provenance or bootstrap capabilities.
- Package-private persistent data is stored per active user and full package identity at `/users/<userUid>/scoped/<distribution>/<ownerUid>/<appId>/data/`. Temporary files and cache use the same tuple under `/tmp/scoped/` and `/cache/scoped/`. A system process with technical `uid=system` uses its authenticated `userUid` for personal data and never stores all users' state in `/users/system`.
- Scoped `files.app.*` and `application.screen.embed` grants name the complete target identity: `targetAppId`, `targetDistribution`, `targetOwnerUid` (and `activityId` for screen embedding). A bare app ID is ambiguous and cannot authorize cross-package access.
- Activity Manager runtime keys include package identity plus active `userUid`. `mountScreen` receives technical process `uid` and active `userUid` separately. For a shared System package, a desktop process may have `uid=system`, `packageOwnerUid=system`, and `userUid=<active user>` simultaneously.
- Legacy global `apps/<appId>` registry records, `/apps` and `/priv-app` package roots, old grant keys and old HMAC schemas are not migrated or imported. A clean package-store reset is required before this storage generation is used. New package records use `packages-v2`, grants use `package-grants-v3`, and the system package bootstrap marker uses schema v3.


## 30. Unchecked VisualGraph compilation and Router API registration

- Graph compilation is independent of topology validity. Apply persists a serializable VisualGraph and generates immutable per-route execution plans even when nodes, endpoints, ports, types, cardinality, Data/ExecutionSignal edges or cycles are broken. Diagnostics are not a compile gate; route failures occur only when the affected node/path executes.
- Kernel Router publishes built-in graph API nodes for camera capture, location read and app-relative filesystem operations. Registered graph nodes dispatch through a trusted Kernel callback and retain the original app session; filesystem syscalls continue to enforce per-app read/write capabilities.
- Applying a new VisualGraph generation notifies subscribers. The UI design pipeline reapplies the current semantic trees to all remembered mounted surfaces; a later graph repair automatically restores surfaces that were cleared by an earlier ENOTCONN.
- Camera data in this prototype is still a permission-selected mock frame returned per invocation. Continuous hardware camera streaming and push subscriptions remain out of scope until a real device provider and stream transport are implemented.


## 31. RTOS filesystem transfers and opaque references

- The RTOS Worker/WASM envelope defaults to 128 KiB and is bounded by the compiled four-page WASM memory ceiling (maximum payload 261,120 bytes, with a reserved 1 KiB data offset). The ABI metadata records the exact payload budget and memory-page count; a generation rebuilds its signed Threadgen artifact when either changes. This transport limit is not a filesystem file-size quota.
- Responses larger than the normal Worker/WASM envelope are retained by the Kernel supervisor under a call-scoped opaque reference. Only that reference crosses Worker/WASM; it is checked against the exact pending call before the original result is returned. Deferred responses are limited to 16 MiB per call / 64 MiB aggregate per runtime.
- Oversized `ui.design` requests use the symmetric request-reference path: the Kernel retains the structured-clone payload and passes only a single-use call/thread/generation-bound opaque marker through WASM. The dispatcher substitutes the retained tree only after exact pending-call/reference validation. Limit: 8 MiB per request / 64 MiB aggregate per runtime. Other oversized request routes remain fail-closed with `E2BIG`; the request reference cannot be supplied by an app as a bearer token. Request memory is released on result, abort, timeout, postMessage failure and Worker teardown.
- Before dispatch, semantic UI trees use a lossless transport dictionary: identical subtrees are interned, repeated component/property shapes share templates, and each instance carries only changed fields plus child references. The optimizer measures the actual encoded size and applies the compact form only when it produces a meaningful byte saving. Design Service expands it back into the original semantic tree before the VisualGraph renderer, preserving component identity, props, order and interaction semantics.
- Large rendered Columns/Rows additionally use browser `content-visibility:auto` with the measured intrinsic block size. Nodes stay in DOM and in the accessibility tree; off-viewport paint/layout work is deferred until the browser approaches them. No rows are removed or replaced with placeholders that lose interaction state.
- After the normal themed render, the Design presentation stage can replace the *visual paint* of a complex subtree with a measured WebP surface. A subtree is eligible only when its DOM density and encoded RTOS semantic size exceed the thresholds, the renderer can faithfully paint its supported styles/content, and the actual WebP is at least 18% (and 512 bytes) smaller than the original semantic subtree. No raster is selected from a node-count heuristic alone; failed/tainted captures, unsupported effects, unsupported generated content, editors, dialogs, embedded frames or non-portable media retain ordinary DOM rendering.
- The original semantic DOM stays mounted beneath the WebP surface with visual opacity suppressed, not `display:none` or `pointer-events:none`. Browser hit-testing, focus, accessibility, form controls and existing document-level event forwarding continue to use the original elements. Pointer coordinates therefore keep the same window-local geometry; no separate coordinate remapping or approximate hit-map is introduced.
- Raster frames are refreshed after DOM/text mutations, input/change/click, pointer movement, scrolling, focus, resize and CSS animation changes. Playing same-origin/CORS-enabled video is sampled as successive WebP frames; canvas and same-origin images are drawn into the frame. If updated content no longer compresses better, the renderer restores live DOM paint rather than displaying a stale frame. The image surface is a presentation/compositing optimization inside the owning window; it does not replace the app's semantic source tree or the Kernel's call-bound oversized-request reference path.

- The RTOS IPC envelope is independent of Kernel file quotas. Existing Kernel file limits remain authoritative (16 MiB user data, 2 MiB CodeSpace, 4 MiB VisualGraph).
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

- The durable Kernel package registry remains the source of truth for a completed signed system image. Every online boot refreshes only the small `/packages/repository/index.json` descriptor before starting system providers, compares semantic versions, and downloads only archives whose installed revision is older. An unchanged image performs one metadata request and zero BAP archive downloads. A missing/corrupt package enters recovery/provisioning. User uninstall tombstones remain authoritative.
- If the repository is unavailable, a completed image boots from its durable package store and last cached catalogue/archive bytes where available. Cached bytes remain untrusted until their BAP identity and pinned Ed25519 signature are revalidated by Kernel. An incomplete first boot still requires a usable package catalogue and signed archives.
- Package module loads are memoized as in-flight promises per boot so concurrent consumers share one verified module load.
- System service startup is represented as a dependency graph. Missing dependencies and cycles are reported before execution; independent services start concurrently. A failed prerequisite does not veto its dependents: after bounded recovery attempts, dependent components are still attempted in isolated mode and report their own failure if they require the unavailable prerequisite.
- Each service receives bounded automatic retries with a component-specific recovery hook (cache invalidation, module re-read or process cleanup) between attempts. After the retry budget is exhausted, only that component is marked unavailable; the boot coordinator continues with independent and dependent tasks and records the degraded state.
- Installed application registration starts concurrently for independent applications and retains per-package revision fencing and partial-process cleanup.
- The first-boot screen has no artificial completion timer. Component failures do not hold the OS in a fatal boot screen: after repair/retry, the shell continues with the failed capability disabled. The wallpaper surface may remain empty when no desktop provider can be initialized. A post-boot system dialog lists every failed component and its diagnostics; a persistent status control reopens the report.
- Regression checks cover dependency validation, cycle detection, parallel execution, dependency ordering, bounded retry, independent-task continuation, one catalogue refresh on an online subsequent boot, zero archive downloads when versions are unchanged, and downloading only the single stale archive when one system package advances.

### 26.14. System EditorField and Graph Editor camera contract

- `EditorField` is a reusable system UI component supplied by the common Design/UI runtime. `core.design.createEditorField(options, session)` creates a field and returns its viewport, extent, scene, SVG/node layers, camera and `destroy()` lifecycle handle; `attachEditorField()` binds the same camera to a semantic `EditorField`, and `releaseEditorField()` releases it. These operations require the caller's `ui.design` grant and are owned by the exact process session. Semantic `EditorField` nodes are automatically camera-enabled by the system renderer, including when nested in a Design popup.
- Every field owns one fixed visible viewport, a large virtual scroll window and one graph-space scene containing both SVG wires and graph nodes. The camera re-centres that window before its browser scroll limits while preserving the graph point under the viewport; panning has no permanent edge. The complete scene receives exactly one zoom transform.
- Root VisualGraph and every nested CodeSpace use the same system Design API with independent camera handles. Apps do not import a private camera implementation. Nested zoom, scroll, pan and local coordinates cannot mutate or bubble into a parent camera; nested camera state survives editor rerenders. `releaseEditorField`, surface release and `releaseSession` dispose their listeners and animation frames.
- Unmodified wheel scrolls the active field vertically; Shift + wheel scrolls it horizontally. Ctrl/Meta + wheel applies multiplicative, pointer-anchored zoom, so a given delta produces the same relative scale change at any current zoom. The active field consumes wheel events (including at zoom limits) so page/ancestor scroll chaining cannot take the gesture; nested fields own their own wheel events.
- Primary-button drag on empty field background pans the active camera; middle-button drag remains an alternative. Touch supports one-finger background pan and two-finger pinch zoom; node drag and interactive controls retain pointer ownership.
- SVG wire hit paths are explicit interactive targets: the EditorField camera must not capture them as background-pan gestures. Graph Editor can select/delete a connection from its hit path, and must resolve an output node from the port found under the pointer when the SVG overlay is the actual event target. Output-to-input drag connections must still complete when the wire hit plane overlaps either port.
- Camera owns graph/client conversion, zoom and the virtual scene window. Port anchors are read from real DOM bounding boxes and transformed through the active camera; a port's geometry is measured once per animation frame and redraw stays event-driven. The world origin is virtual and may be re-based independently on both axes; node coordinates and active drags remain stable across a re-base.
- The transformed scene follows actual node bounds with a reasonable minimum workspace; the scroll window is independently large and dynamically re-centred, rather than being a fixed canvas bound. Native scrollbars are visually hidden. The dot grid is painted on the fixed viewport and its phase is derived from the graph coordinate at the viewport origin, remaining locked through scroll, zoom and world re-basing. Fixed huge scene dimensions and repeated transforms of SVG/node layers are prohibited.
- Grid spacing adapts to zoom-out by snapping the visible interval to power-of-two multiples of the base world grid. The on-screen pitch must not collapse into sub-pixel noise, and the coarser interval must remain aligned to the same graph-space origin.
- SVG wire anchors and paths are recomputed synchronously with each camera transform frame; queued follow-up frames must not leave wires visibly trailing nodes during animated zoom or pan.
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

- The durable Kernel package store remains authoritative. Subsequent startup restores only the sealed package descriptor, manifest and signed file index; it must not copy package source/assets/locales into the Kernel heap or reinstall/download unchanged BAP archives. A package blob is fetched and SHA-256-verified only when an Activity, module, asset or locale actually requests that path.
- Separate signed system service/UI entries. Start only boot-critical services at startup; start other services through a dependency graph when needed. Register system UI descriptors at boot but import UI/Worker code only on first launch.
- Register ordinary installed BAP launcher/activity metadata without reading source code. On Activity launch or embedded Activity mount, load only that entry and its relative-import dependency closure through the same lazy package loader; share in-flight module reads and do not keep an extra ActivityManager copy after mount preparation. Embedded screens must never pass the intentionally-null lazy `runtime.modules` field directly to the sandbox.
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
- `core.ux.openPopup/openDialog/updatePopup/closePopup` create and manage host-owned portals. Popup handles are session-bound; nested portals inherit the same owner, parent close recursively closes descendants, and closing restores focus. Applications do not construct modal DOM or attach per-render button listeners.
- The Design event bridge delivers semantic Button/NSwitch/form actions to the exact owning app target even when controls are portalled. It forwards the original trusted browser event; services must not treat a synthetic event as consent or authorization.
- Permission Manager exposes quarantine, isolation, elevated, root and system profiles. Entering Elevated/Root/System from a non-elevated profile and raising `privilegeLevel` require a separate user confirmation; lowering privilege does not. Elevated requires at least `privilegeLevel=privileged`, Root requires `privilegeLevel=root`, and System additionally requires a system-distributed package. Signed base-image packages are immutable.
- Legacy installer calls may still pass `target:"priv-app"`: Kernel normalizes this compatibility alias to `privilegeLevel=privileged` (or `root` for Root/System mode) and requires the separate `privilegeConfirmed` acknowledgement. For legacy System mode only, `target:"priv-app"` also selects the required System distribution. In Quarantine/Isolation/Elevated modes it does not change User/System distribution, does not create a privileged filesystem namespace and does not auto-grant requested capabilities. `target:"apps"` defaults to Normal when no privilege level is supplied. New callers must use `privilegeLevel` and `distribution` explicitly.
- A privileged-only capability requested from a Normal package is denied with an explicit `Privileged or Root profile required` reason, not reported as an unknown capability. Permission prompts are created only for capabilities retained in the effective signed-manifest request set.
- System-only capabilities (for example `system-api.kernel.modules.manage`) are not app-manifest permissions and remain unavailable to User/Privileged apps. Installer validation reports the exact unsupported capability ID rather than a generic unknown-capability error; selecting `PRIV APP` does not bypass this boundary.
- Kernel derives permissions from the verified installed manifest, recomputes automatic grants, preserves separate manual grants, commits the profile and HMAC-sealed registry/grants durably, writes an audit event and invalidates all existing sessions. New sessions observe the chosen sandbox and grant set.
- `input.events` is the baseline input stream for an application own isolated opaque-origin window. It is auto-granted in every install profile and restored after package relocation/recovery. The API observes only Pointer Events inside that app own iframe; it cannot capture other windows, inject input or control another application. Any future system-wide input capture/control API must use a separate dangerous capability with explicit user consent.
- Tests cover five-position keyboard/pointer behavior, nested popup embedding and cleanup, action routing from portal DOM, trusted confirmation, owner-session checks, profile persistence, Root/System constraints and stale-session revocation.


### System package boot network policy

Once the signed BAP base image and durable bootstrap marker are valid, normal boot performs no repository or archive network requests. Updating system packages is an explicit Installer action. Network provisioning is permitted only while the base image is incomplete (first install or recovery after a storage reset).


### 26.19. Application-facing System Design bridge and Baklava Files

- An ordinary sandboxed BAP receives the UX popup bridge only when its publisher-verified manifest explicitly requests `ui.design`. The supervisor binds it to the exact app window root and authenticated Kernel session; the app cannot provide a DOM target, selector, host object or arbitrary parent portal. Popup lifecycle is exposed only as `core.ux`; `core.design` is not an app-facing compatibility alias.
- The sandbox API supports `openPopup`, `openDialog`, `updatePopup`, `closePopup` and event subscription. It returns opaque popup handles, allows nested popup embedding only through a same-session parent handle, limits each app to 32 live handles, and cleans up descendant handles and host portals recursively.
- The Design event sideband returns bounded scalar action/change/dismiss details and a boolean derived from the native browser event's `isTrusted`. Original DOM events and DOM references never cross the sandbox boundary. A trusted interaction does not itself grant permissions.
- Baklava Files is a user-installable signed BAP, not an immutable base-image package. Its system-root browsing (`files.system.read`) and system mutation (`files.system.write`) declarations remain privileged-only and are suppressed from a Normal install's effective request set. Installed-app discovery (`system.app-inventory.read`) is an ordinary requestable, read-only permission: Normal apps may request it, and the trusted permission prompt lets the user choose real inventory or a predefined mock dataset. The selected mock fixture is persisted in the grant; the app cannot inject or edit inventory entries. Root system writes still require the confirmed Root profile and active `system-api.root.console` + `files.system.write` grants. Files uses Kernel `core.fs` exclusively, keeps private app data implicit to its exact package owner, requests personal-home read/write separately, and requests cross-app data access only for one exact target package and operation.
- The package contains multiple activities: exported `main` and a private `editor` screen activity. The editor activity is not exported, is embeddable only by `com.baklava.files`, and has a closed input schema containing a validated file path, file name, bounded file size, optional read-only flag and optional binary/HEX mode. Privileged absolute paths are accepted; the editor is read-only unless the caller has the confirmed Root profile and active `files.system.write` grant. The Kernel authorizes the actual write on every operation. The main activity embeds it through `core.activities.embedActivity`; closing/replacing the editor prompts before discarding possible unsaved changes. Parent teardown relies on Activity Manager recursive cleanup and must not issue session-bound close RPCs after process invalidation.
- File data uses bounded Kernel transfer handles and 12 KiB chunks. The Files UI and embedded text/HEX editor handle files up to the 16 MiB per-file VFS ceiling. Binary files can be inspected and edited byte-for-byte in HEX mode. Directory traversal, copy and delete are depth/item bounded; cross-namespace copy refuses symlinks/FIFOs instead of dereferencing them. Drag/drop upload, download, sorting, search and safe local image/audio/video previews remain within the app sandbox.
- File creation, rename, replacement, deletion and unsaved-editor confirmations are rendered through System Design `Dialog`/`TextField`/`Button`; app-owned native `<dialog>` and popup DOM are prohibited.
- The signed release is published in the ordinary BAP repository descriptor and remains outside the immutable base-image/system package list. Initial installation is explicit through System Installer → Add package; the repository descriptor is available for future update checks.
- Privileged Files system browsing is gated by `files.system.read`, eligible only at `privilegeLevel=privileged|root`. System mutations use the separate `files.system.write` capability, which the Kernel accepts only for a confirmed Root-profile session in either package distribution: `privilegeLevel=root`, installed `installMode=root`, runtime `sandboxMode=root`, `system-api.root.console` and `files.system.write` must all remain granted. The Root install profile auto-grants this write capability only when declared by the signed manifest; Elevated and System profiles do not.
- Root Files can be installed in the ordinary User distribution and, with `privilegeLevel=root` plus the confirmed Root profile (`installMode=root`, runtime `sandboxMode=root`, `system-api.root.console` and `files.system.write`), receives unrestricted authorization across the mounted VFS namespace. It can enumerate `/users`, browse and modify any user's `/home` and `/scoped/.../data` trees without separate `files.home.*` / `files.app.*` grants, and read/write/create/rename/delete ordinary system mounts, VDOM nodes and process-scoped `/tmp`/`cache` paths. Root checks are performed by Kernel on every syscall against the original authenticated session; the Files UI only suppresses redundant consent prompts. Non-Root path-scoping and protected-mount rules remain unchanged. Temporary/cache paths stay volatile; VDOM and ordinary system changes use the sealed Kernel overlay. The Kernel security object store and publisher-signed BAP package blobs are separate integrity-protected stores, not writable VFS mounts; package payload changes must be delivered as a newly signed BAP. Resource budgets (including the 16 MiB per-file transfer ceiling and user/app storage quotas) remain in force and are not permission restrictions.
- Installed-app discovery is exposed to sandboxed applications as `core.apps.list({offset, limit})`, backed by a separate `system.app-inventory` route and the ordinary `system.app-inventory.read` permission, not the mutating `system.app-manager` API. Before dispatch, the supervisor verifies the caller's permission and lazily starts the trusted App Manager provider if necessary; a caller without the grant cannot trigger service startup. The trusted permission prompt lets the user grant either real inventory or one Kernel-owned mock fixture; the authenticated caller session and selected grant scope determine the response. Mock mode returns only predefined `mock.*` records, marked `synthetic` and `distribution:"synthetic"`; callers cannot supply fixture records, and mock records never create or address filesystem paths.
- Regression checks cover manifest-gated facade exposure, exact session binding, host target ownership, nested portal lifecycle, RPC method schemas/session injection, trusted scalar events, Files path/permission policy, app-inventory delegation and fake-entry isolation, and system-dialog usage.

### 26.20. First-boot live operation console

- The first-boot screen places a bounded terminal-style operation log to the right of the progress card on wide displays; on narrow displays it stacks below the progress card without horizontal overflow.
- `BaklavaBoot.log(message, level)` accepts text-only entries (`info`, `success`, `warn`, `error`), retains at most 240 DOM lines, preserves follow-scroll behavior, and displays event timestamps/counter. Log messages must be inserted with `textContent`, never HTML parsing.
- Phase progress reports include current task/package action names and generate journal entries when the operation changes. Boot `console.warn`/`console.error`, degraded component warnings and fatal errors are mirrored while the boot screen is active without suppressing the DevTools console.
- Reduced-motion preferences disable console entry animations. The boot console is diagnostic UI only and must not delay boot completion or make the desktop depend on optional logging elements.
- Regression checks cover the log surface/DOM structure, bounded text-only insertion, phase-to-operation logging, responsive breakpoints, and reduced-motion behavior.


## 26.21. Degraded boot, Default Applications service and multi-screen Activities

- Boot is best-effort at component granularity, not all-or-nothing. The Kernel is initialized with persistent storage first; if that adapter fails, one isolated retry uses volatile in-memory state and prominently warns that writes will not survive reboot. If both Kernel paths fail, the shell still exits its boot screen into a safe empty wallpaper surface and shows the initialization diagnostic.
- System package provisioning, package runtimes, individual services, UI registrations, installed-app inventory and optional warmup are independently guarded. A failed component is cleaned up, retried after a targeted recovery action where possible, then disabled and reported; it must not prevent unrelated or dependent components from being attempted. A disabled dependency may cause its consumer to fail, but that failure is isolated and reported rather than aborting the OS.
- `com.system.defaults` is the authoritative Default Applications service. It stores per-user selected app IDs in Kernel-sealed durable state. Kernel derives eligible providers only from verified manifests. `priv-app` status alone never makes an app eligible for a role. A fresh install with no explicit default does not silently select the first candidate; it displays the role chooser. A missing or failed desktop provider leaves an empty wallpaper surface and does not fail startup.
- `manifest.defaultRoles` is the application-level array of roles the app can provide. `activities[].screen: true` declares a visual screen activity. `activities[].defaultRoles` assigns a role to exactly one screen activity in that package. Therefore a package can expose many screen activities, but `desktop` points to one specific activity. The host mounts that activity as the desktop root; all other activities remain independently launchable/embeddable according to their declarations.
- The activity limit remains 64 per package. A screen activity may be `exported: false` and still be launched or embedded by its own package. Internal embedding requires `embeddable: true` and `embeddableTo` containing the owning app ID, but does not require the cross-app `application.screen.embed` capability. Cross-app embedding additionally requires `exported: true` and the exact `application.screen.embed` grant for `{targetAppId, activityId}`.
- A click on an ordinary installed-app desktop icon is dispatched through the trusted Desktop Host API to `ActivityManager.startActivity({appId, activityId: "main"})`, never by bypassing Activity Manager with a direct Window Manager launch. The host captures the active desktop process session when mounting the provider; callers cannot supply or spoof it. Activity Manager verifies both sessions, applies the target's exported policy, validates intent data, honors `launchMode`, and provides a restart factory for the failed Activity window. Trusted base-image system UI remains on its separately supervised host lifecycle.
- **Activity-first application UI is mandatory.** Every independently navigable application screen (list, detail, editor, settings, wizard, etc.) must be declared as its own `manifest.activities[]` entry with a stable ID and entry point. Ordinary apps must not implement parallel screen routers, pseudo-history stacks, or screen-to-screen navigation by swapping/hiding full-page DOM trees, replacing `innerHTML`, or keeping multiple independent screens alive in one Activity. Local tabs, disclosure panels and transient state that do not represent a separate screen may remain inside the current Activity.
- All transitions between application screens must go through the system Activity Manager. The system owns the in-memory task/Activity stack, Back dispatch, result delivery and lifecycle. Persisting the Activity stack across system restarts is not required. Apps exchange only validated serializable intent data; they must not transfer DOM nodes, iframe references, JS objects or maintain a competing global navigation state. Embedded screens are still independent Activities supervised by Activity Manager.
- WindowManager must forward the exact validated Activity `args` into the mount context for both an initial window launch and `pushActivity` within an existing window. This preserves `activityId`, `intent.data`, action, MIME type and Kernel-authored origin; a child Activity must never fall back to empty or stale parent intent data.
- This rule applies regardless of app privilege/profile. Only shell/desktop surfaces and system components with an explicitly defined system-surface contract may use their dedicated navigation model; this does not create an exemption for ordinary application screens.
- **Implementation status:** multiple manifest Activities, explicit launch/finish and screen embedding exist. The in-window task stack and Back dispatcher are implemented. Cross-app navigation, result delivery and crash handling for suspended stack entries still require runtime coverage. Persisting the stack across system restarts is explicitly out of scope.
- System UI Activity mounting accepts both the generated `mount` export and the package's declared `system.uiExport`. This backward-compatibility path is required because a completed durable system image must boot its already-installed signed BAPs offline; package updates remain explicit and must not be forced during ordinary startup.
- Each mounted screen root owns an activity layer. An app's primary screen may embed multiple sibling screen activities; each embedded screen receives its own content layer and child activity layer, so it may itself embed further screens. Parent teardown recursively closes descendants and child processes. Each caller process remains limited to four direct embedded surfaces.
- Regression checks cover fresh boot with zero desktop providers, chooser ordering after degraded-start diagnostics, normal-app desktop registration, role/activity mismatch rejection, four or more screen activities in one package, non-exported self-embedding, cross-app denial without exact grants, nested activity cleanup and service recovery after a failed dependency.

### 26.21.1. Ordinary BAP background activities

- An ordinary BAP may opt one activity into background execution by declaring background=true, screen=true and exported=false.
- The desktop supervisor mounts that activity in a hidden host after installation and during startup recovery. It uses the installed app's existing process identity, install profile and declared grants; it never receives a system-service identity or a desktop icon.
- Only explicitly declared background activities are autostarted. Package update, move and uninstall tear down the hidden activity and its child process.
- Hidden activities remain owned by Activity Manager and are terminated when their package is unregistered. They cannot expose a desktop shortcut merely by declaring a background activity.

### 26.21.2. User-installable audio applications

- Audio playback and audio-processing Toolbox templates are delivered as ordinary signed BAP packages under /apps, never as priv-app or immutable base-image services.
- Tone Player declares the exact `audio.out.speaker` capability and requests it through the ordinary permission flow. It generates sample buffers and dispatches every bounded frame through the caller's session-bound Kernel Router API and the currently applied `audio.out.speaker` VisualGraph path. App iframes additionally receive mediated AudioContext/Audio compatibility facades; native browser destinations and direct media elements remain blocked.
- Audio Processing Nodes is an ordinary package with `desktop: false` and no icon asset. Its background screen activity registers app-owned declarative audio nodes through `system-api.dynarouter.node.register`; it cannot edit the system VisualGraph, attach/replace Kernel providers or claim a system provider identity. The caller also needs `audio.fx.process` to execute DSP nodes. Update/uninstall tears down the activity and removes only its own registrations.
- audio.out.speaker and audio.fx.process are Kernel-owned Router providers. Applications may submit frames only after the exact capability check and through the applied ExecutionGraph. A missing provider or disconnected ExecutionSignal route fails closed with ENOTCONN; an unconnected data input receives its declared type's empty value. There is no direct DSP fallback. Provider attachment/replacement is restricted to the Kernel principal. The speaker route applies the Kernel mixer, category gain and authenticated per-app media gain before its one physical destination.
- Application isolation is invariant across Quarantine, Isolation, Elevated, Root and System profiles. These profiles change Kernel grants, never iframe sandboxing or CSP. Ordinary BAP realms have no native AudioContext/media destination, network, Worker, device, notification, native file-picker, storage or dialog capability; iframe AudioContext/Audio constructors are mediated compatibility facades and every PCM frame is forwarded through the authenticated Kernel audio Router and grants. Workers retain no audio globals. The application iframe remains opaque-origin and sandboxed even for `sandboxMode: off` requests.

### 26.22. Independent process lifetime and admission

- `core.process.spawn(descriptor)` creates a regular descendant in the caller's PID tree. It and its descendants are terminated recursively when an ancestor exits. There is no per-parent child-count quota; global Kernel PID-table and maximum nesting-depth safeguards still apply.
- `core.process.startIndependent(descriptor)` is a separate API. It creates a new root PID with no parent PID, bound to the same application ID, UID, package security profile and install ownership. It survives closure of the Activity/window/container that launched it. Package update/uninstall still invalidates and terminates every process owned by that app.
- The first active independent process per `(appId, uid)` is allowed without a prompt. Any subsequent independent start requires the dangerous managed `process.detached.multiple` permission. Active roots and in-flight start reservations are counted together before awaiting user consent, so concurrent starts cannot bypass admission.
- Kernel anti-fork-bomb guards always apply, including after permission is granted: maximum 8 active or pending independent roots per app/user, maximum independent launch lineage depth 8, and at most 8 independent start attempts per rolling minute. The lineage is inherited through ordinary child processes but does not change their real parent PID or impose a child-count limit. Ordinary Activities and ordinary `process.spawn()` descendants do not consume independent-root slots.
- Any live process with the same app ID and UID may signal or message an independent process owned by that application. The original launcher is not required to remain alive.
- Regression tests cover launcher termination, sibling app-process control, allow/deny and concurrent permission requests, descendant-count unlimited behavior, lineage depth, active/pending caps and rolling start rate.


### 26.23. Permission boundary for browser-native capabilities and audio Router paths

- Every ordinary BAP UI executes in an opaque-origin iframe with `sandbox="allow-scripts"` and a restrictive Content Security Policy. Security profiles may expand the Kernel capability set only; they never remove the browser isolation boundary. `sandboxMode: off` is not an application-authorized escape hatch.
- Before application code executes, the sandbox replaces iframe AudioContext/Audio with mediated compatibility facades; native media destinations remain unavailable. It disables browser-native APIs that would bypass Kernel authorization, including capture/device APIs, direct network transports, Worker creation, notification, file pickers and direct browser storage. CSP denies media sources, network connections, workers, child frames, objects and forms. Permission Policy denies hardware and user-agent capabilities.
- Audio output (audio.out.speaker) and DSP (audio.fx.process) are separate managed permissions. The Kernel is the sole provider for both Router paths. User applications cannot attach, replace or detach that provider. Every call revalidates the caller's grant and traverses the applied Router ExecutionGraph. Missing data inputs receive type-specific empty values; a disconnected ExecutionSignal path does not execute the sink and fails closed.
- The Tone Player is an ordinary sample producer. It sends bounded `Float32Array` frames over `core.kernel.router.process`; only the Kernel-owned speaker service can instantiate Web Audio. Audio Toolbox node registration does not grant either audio permission.
- Regression checks must prove that a broken audio path produces `ENOTCONN`, an absent grant produces `EACCES`, the Kernel provider is not attachable by an app principal, and browser-native audio/network/device/storage APIs are unavailable in every security profile.

## Единый системный аудиомикшер

- Приложения выводят звук через единственный Kernel Router provider audio.out.speaker; приложение не получает прямой доступ к физическому audio destination и не может подменить системный provider.
- Аудиопотоки имеют категории media, notification и alarm. Для notification и alarm нужны отдельные разрешения audio.out.notification и audio.out.alarm вместе с audio.out.speaker. Это исключает обход индивидуальной громкости переименованием категории.
- Громкость media регулируется отдельно для каждого приложения. Идентификатор приложения берётся только из аутентифицированной Kernel-сессии.
- Системная активность com.system.volume показывает приложения, воспроизводившие media в течение последних 60 секунд, и предоставляет отдельные регуляторы media/notification/alarm.
- Вертикальный рычажок VerticalSlider является компонентом системного Design API и передаёт изменения через системный рендерер.
- Нативные audio destination и прямое HTMLMediaElement-воспроизведение остаются закрытыми. В iframe доступны только медиированные AudioContext (oscillator/gain/buffer-source) и Audio (PCM WAV data URL); они передают PCM-кадры через проверяемый Kernel Router. В Worker аудиоглобалы отсутствуют. Неподдерживаемые узлы и форматы завершаются отказом, а не прямым выводом.

- Kernel Router exposes `system.audio-mixer` as a registered, Kernel-owned service route. Only the trusted `com.system.volume` activity may issue mixer commands; the endpoint is included in VisualGraph schema v16 so existing persisted graphs migrate it instead of failing Desktop Shell startup.

## Системная панель громкости и миграция образа

- В системный образ добавлен подписанный пакет com.system.volume 0.1.4 с desktop shortcut и активностью mountVolumePanel.
- Ревизия bootstrap marker повышена с v3 до v4. Старая установка один раз сверяет новый каталог и устанавливает отсутствующие либо обновляет устаревшие подписанные системные пакеты; пакеты с актуальной версией повторно не скачиваются. После фиксации v4 дальнейшая загрузка снова полностью офлайн.
- Проверка миграции: 16 ранее установленных пакетов сохранены, в тестовом образе запрошены только /packages/repository/index.json и /packages/system/com.system.volume.bap; marker v4 фиксирует 17 системных пакетов. Если установленная версия системного пакета устарела, provisioner также скачивает только её обновлённый BAP.

- Панель громкости располагает каналы «Медиа», «Уведомления» и «Будильник» в одной горизонтальной сетке из трёх колонок. На узком экране сохраняется компактная сетка из трёх колонок, а не превращение фейдеров в длинный вертикальный список.
- VerticalSlider рисует системные дорожку, активную заливку и бегунок поверх доступного range-контрола; оформление не зависит от стандартного вида ползунка браузера. Значение обновляется во время перетаскивания, управление с клавиатуры и ARIA-значения сохраняются.
- Volume system package 0.1.4 declares a real main screen Activity and a desktop shortcut; startup and desktop launch use the declared Activity, not a bare service mount.

- Desktop Host explicitly imports the trusted desktop inventory and record resolver. System UI BAPs with a main screen Activity are included in the desktop app list; the provider inventory must not silently collapse to zero entries.
- Durable storage exposes an indexed prefix count operation. Audit-journal appends use it to validate the record count and authenticate only the head-linked tail; complete HMAC-chain verification remains on recovery, not on every permission decision.


- Audio Nodes exposes a dedicated audio.output node that dispatches PCM buffers to the Kernel-owned audio.out.speaker route; DSP effect nodes use only audio.fx.process. The speaker permission is checked against the graph-executing application's signed manifest and grant.



Router route compilation produces an immutable per-route ExecutionGraph. The route endpoint is a data source only; the terminal Router result node dispatches after its ExecutionSignal chain runs. The speaker route includes an explicit typed PCM buffer stage. Missing Data inputs are not a route error: they receive a typed empty value. A disconnected ExecutionSignal path prevents the sink from running and returns ENOTCONN. Committing a graph with a missing speaker Data or ExecutionSignal path stops already queued audio.

An unconnected data input is not a graph compilation or execution error. The executor supplies a deterministic empty value by declared port type: numeric values use 0, strings use an empty string, booleans use false, object/Any values use an empty record, collection inputs use an empty collection, and typed numeric buffers use an empty typed array. AudioBuffer inputs default to an empty record with an empty Float32Array samples field and a 48 kHz sample rate. Explicit caller-supplied values take precedence. Many-cardinality inputs default to an empty list. An empty Float32Array is a valid no-op PCM frame and must not schedule audio or count as playback activity.


System package first boot: trusted manifests are authorization policy, not installed package records. The Kernel must install and verify the publisher-signed BAP before marking a package as part of the base image.


## §44 — Unified application input API
- Every application window receives `core.input`, a Pointer Events stream normalizing mouse, pen and touch. Events are immutable DTOs; active pointers are exposed as an object keyed by `pointerId`.
- `await core.input.ready` checks the Kernel `input.events` capability. `subscribe(handler)` returns an unsubscribe function; `getState()` returns active pointers; `dispose()` releases listeners when the window closes.
- Event types: `pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `swipe`, `wheel`, `gesturestart`, `gesturechange`, `gestureend`, `pinch`, and `rotate`. Two-pointer transforms report center, cumulative scale and rotation in real time. Wheel events preserve delta mode and modifier keys.
- `input.events` is the baseline capability for the app own isolated window and is granted automatically in every profile. `core.input` listens only inside the app opaque-origin iframe. It does not expose global input capture, cross-window control or input injection; those require a separate explicit-consent system capability.


### 26.24. UX Service, composable layouts and adaptive split views

- A dedicated system **UX Service is required**. The existing UI/Design Service remains the visual presentation layer; UX is a separate orchestration and layout service, not a replacement renderer.
- UI Service owns the design system and visual output: semantic components, themes, styling, accessibility and rendering of buttons, fields, sliders, cards, indicators and other visual primitives. UX Service owns interaction flows and composition: navigation/window layouts, popup/menu/dialog lifecycle and placement, confirmation flows, focus restoration, adaptive layout behavior, named slots and Activity embedding.
- Popup APIs, dialog/confirmation presentation APIs and other APIs that orchestrate user-facing interaction behavior must be consolidated into or migrated behind UX Service. UI Service supplies visual components/primitives to UX and remains responsible for rendering them. Compatibility facades may be retained while applications migrate.
- UX Service must expose ready-made declarative layout templates. An app developer selects a template and assigns Activities, components or nested templates to named slots instead of implementing container geometry and behavior manually.
- Templates are composable and nestable. A slot may contain another template with its own slots and constraints. The system must detect cyclic composition, bound nesting/tree size and recursively release child surfaces when a parent layout is disposed.
- Mandatory built-in templates include **horizontal split** (side-by-side panes) and **vertical split** (stacked panes). Both provide adjustable ratios, minimum pane sizes, user-adjustable dividers, overflow handling and state preservation across orientation/window-size changes.
- Layouts are dynamic and adaptive. They respond to available screen/window size, safe areas, system chrome, UI scale, orientation, accessibility settings and content minimum sizes. A template may switch between horizontal, vertical, tabbed or collapsed arrangements based on breakpoints/constraints; fixed app-authored coordinates are not an acceptable substitute.
- UX exposes a consistent API to create/update/dispose layouts, assign slot contents, embed Activities, adjust split dividers and observe size/mode changes. Activity references are resolved by Activity Manager; UX must never receive direct DOM or JavaScript references to another app's Activity.
- Dialogs, popups, menus and layouts use system-managed focus order, keyboard navigation, Back/Escape/dismiss policy, reduced-motion behavior and accessible semantics. Security confirmations remain trusted Kernel/system flows and cannot be spoofed by an app-provided layout.
- **Status:** the signed UX service and route, nested layouts, horizontal/vertical split, pointer/keyboard dividers, adaptive resize, app-facing core.ux popup/dialog API and scoped popup handle cleanup are implemented. The Design renderer remains responsible for portal rendering, modal semantics, Escape, focus containment and restoration. System Back is dispatched by WindowManager for the active task: the shared Design pipeline first closes the top popup belonging to the exact active process session, then ActivityManager unwinds embedded child Activities, the current Activity stack and parent task. The taskbar Back control and host keyboard/browser Back use the same dispatcher. All applications using popup/dialog flows have migrated to `core.ux`; no app-facing Design popup alias remains. The Menu/Context action surface is now implemented with anchored placement, outside/Escape dismissal, keyboard navigation and selection cleanup; `prefers-reduced-motion` is enforced by global host/sandbox CSS and system transition helpers. Escape, Alt-Left and BrowserBack close the top UX popup first, then route to the current Activity back stack.

### 26.25. Default text editor integration and secure live document embedding

- A UX layout may compose multiple independent Activities belonging to one app. For example, a Files workspace can show filesystem navigation and a text editor side by side; the navigation surface and editor are two distinct Activities of the same application, not two app-authored pseudo-screens inside one Activity.
- Applications can query the Default Applications service for the current handler of the `text-editor` role (for example `core.defaults.get("text-editor")`). The result identifies a verified installed app and its eligible screen Activity; it must not return executable objects or caller-controlled code paths.
- The caller can ask UX/Activity Manager to embed that default editor Activity into the text-editor slot. Cross-app embedding requires a separate user-approved `application.screen.embed` grant scoped to the exact `{targetAppId, activityId}`. A default-app selection is not an embedding grant. Target `exported`, `embeddable` and `embeddableTo` publisher policy must also permit the operation. Same-app embedding follows the explicit internal self-embedding policy.
- The embedded Activity receives a typed intent containing only an opaque document ID, filename/size metadata and read-only state; the source VFS path is never forwarded. The Document Broker validates the installed target Activity, publisher embedding policy and exact cross-app grant, reads the source through the owner's Kernel session, resolves and pins the canonical VFS path, and creates an isolated in-memory working copy owned by the UX Service.
- The handle is unguessable and bound to the owner session, origin process, target package identity, target Activity ID, embedded intent and target Activity process. The first valid target operation pins the handle to that Activity process. A different app or process cannot reuse a copied handle. Limits are eight documents per owner, 64 MiB staging memory per service, 16 MiB per file, 12 KiB per chunk and 30 minutes idle lifetime; parent/target teardown, close, expiry and service teardown release the data.
- The editor stages changes into the isolated copy after a 220 ms debounce; Files observes staged/saved state every 450 ms. Save commits through the original owner's Kernel session. The Kernel checks write authority, the expected SHA-256 content hash and the opaque VFS file-object version inside its atomic VFS transaction under the appropriate owner/system filesystem fencing lease. Replacing the source with byte-identical content is also detected. The Broker derives the embedded Activity's read-only mode from the source mount and exact current grants rather than trusting its intent; the Kernel independently checks write authority again at commit. A concurrent modification fails with ESTALE, does not overwrite the external version and preserves the staged copy for recovery. Resolving and pinning the canonical path on open prevents a later symlink retarget from redirecting the commit.
- A direct source path is not itself authority: every read/write is checked by Kernel against owner, scope and capability. The editor cannot inherit elevated access from the embedding app, UX layout or default-app role.
- Embedded editing must remain live without restarting or recreating neighboring Activities. UX controls split-layout geometry; Activity Manager/window compositor owns the embedded surface and lifecycle.
- **Status:** the text-editor role, default-app lookup, separate Files navigation/editor Activities, UX slot, exact-scope cross-app embedding, isolated Document Broker, chunked read/write, near-live staging/status, Broker-enforced read-only, Kernel-checked atomic commit with SHA-256 and opaque object-version conflict detection (including byte-identical object replacement), canonical source-path pinning and handle cleanup are implemented. System Back is integrated with UX popups, embedded Activities, Activity stacks and parent tasks; Taskbar, keyboard and browser history share one dispatcher. Orientation remains adaptive at runtime and is not persisted.


## Activity navigation stack — implementation status

- A navigation launch from an application Activity with a live Window host pushes the target Activity onto that same Window. It does not create another top-level Window or taskbar item. Every pushed Activity receives its own Kernel process session, package identity, runtime registration, execution accounting and cleanup lifecycle; the previous Activity surface is hidden, not destroyed, so its in-memory UI state is retained while it is on the stack.
- Window Back pops only the top Activity, disposes its mount, releases its UI-design session, terminates its process, restores the previous Activity surface/title and returns focus to the same Window. The window close control closes the entire task and terminates every Activity process in its stack.
- Independently launched windows remain separate tasks with independent Activity stacks. Standard Activity launches create stack entries; `launchMode: "singleTask"` continues to use its existing top-level singleton-window behavior and is not yet a full cross-task task-affinity implementation.
- Embedded Activities remain separate embedded surfaces and are not navigation-stack entries.
- **Status:** in-window stack push/pop, process separation, state-preserving hidden previous surfaces, Back and whole-window cleanup are implemented in the prototype. Browser-level end-to-end coverage for cross-app navigation and process crashes while a non-top Activity is suspended remains outstanding. Persisted stack restoration is not a requirement.


### Router generation publication atomicity

- Threadgen cache operations for the same durable slot are serialized across cache read, signature verification, rebuild, signing and write.
- An asynchronously booting older Router generation MUST NOT replace a newer active generation when its READY event arrives late; stale workers are terminated.
- Generation staging starts at most two replacement Workers concurrently; old Workers remain active until the staged generation commits and old calls drain.
- Concurrent VisualGraph commits wait for the durable lease, then re-read and verify the signed generation. A stale writer returns `ESTALE`, not a transient `EBUSY` during lease handoff.
- The boot watchdog remains at 3 seconds. Increasing timeouts is not an acceptable substitute for fixing races or startup stalls.
