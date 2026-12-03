# Changelog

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
- Full regression result is recorded in SPEC-COMPLIANCE.md after the release verification run.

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
- See SPEC-COMPLIANCE.md for current partial/complete boundaries and remaining blockers.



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
