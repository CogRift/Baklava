# SPEC Compliance Audit — 2026-12-03

Scope: executable prototype against SPEC.md v1.0, spec.md §§1–40 and the v1.1–v1.6 follow-ups. Status describes implemented code, not target architecture.

## Executive status

The browser prototype has working Router/VisualGraph foundations, opaque-origin app isolation and RPC broker, a bounded RTOS Worker/WASM dispatcher, Kernel Nucleus/Module and System Extension managers, IndexedDB-backed registries and user-scoped application data, an HMAC-linked append-only audit journal, fenced cross-runtime transactions, strict .bap manifest validation and atomic signed package updates with data migration. It is not a completed micro-OS. Full graph-to-WASM compilation, deterministic RTOS scheduling, strict WASM app execution, native POSIX VFS/ACL, production publisher trust, hardware-backed key custody, audit retention/rotation, full adversarial browser automation and the complete 56-scenario red-team suite remain open.

| Requirement | Status | Executable evidence / remaining work |
|---|---|---|
| §1 Mission | Partial | Independent desktop/runtime prototype exists; not a complete micro-OS. |
| §2 Priorities | Partial | Capability checks, modularity and local dependencies exist; WASM-first and production isolation remain incomplete. |
| §3 API architecture | Partial | Core facade, semantic descriptors and animation API exist; full recursive component slots and transitions remain incomplete. |
| §4 WASM renderer | Partial | WASM palette generation exists; layout, animation and diff engine are still JavaScript. |
| §5 Modularity | Partial | Core modules are replaceable; full recursive runtime and target module lifecycle are incomplete. |
| §6 UI/UX | Partial | MD3 states, dark theme and responsive surfaces exist; full component/ARIA/motion coverage remains. |
| §7 Kernel FS / I/O | Partial | Kernel-owned core.fs app-relative bridge and IndexedDB-backed user data records exist, including atomic rename, directory metadata, bounded symlinks/FIFO nodes, fsync reporting and independent read/write checks refreshed under app+user-FS fencing leases on each operation. Not a native POSIX mount; /tmp/cache and system roots have separate semantics. |
| §8 FS tree | Partial | /users/<uid>/scoped/<app-id>/data persists through Durable State Store with HMAC-sealed node metadata, SHA-256 file records, quarantine and app-uninstall cleanup. Cross-runtime operations take app and user-FS fencing leases and refresh package/grants before access. Browser IndexedDB model only; no native mounted OS filesystem. |
| §9 FS invariants | Partial | Boot metadata and content hashes are modelled; signed A/B boot slots and snapshot retention are absent. |
| §10 Migrations | Partial | Signed N→N+1 descriptors, source SHA-256, deterministic replay, HMAC pre-migration snapshots, per-step journal, resume, stale rollback denial and durable per-root leases; browser reload smoke is automated. Hardware-backed key custody and crash/fault matrix remain. |
| §11 Capabilities | Partial | Deny-by-default grants, exact network origin/method, route scopes and independent files.user.read/files.user.write app-data scopes are enforced at Kernel syscall boundaries. User-FS operations re-read durable grants while holding app+FS locks; cross-runtime revoke/re-grant regression is covered. Full path/mode/io/position matrix remains. |
| §12 Protected permission store | Partial | Per-user/app grants persist as HMAC-sealed records; a separate append-only audit journal stores numbered HMAC-linked events, including permission grant/revoke and filesystem authorization outcomes. Non-extractable CryptoKeys persist in IndexedDB. Merkle seal, rotation/retention and hardware/KDF master key are absent. |
| §13 App Manager | Partial | Strict shared manifest validation is applied at install, update and boot recovery. Signed .bap update stages a candidate, enforces anti-downgrade and exact migration versions, then atomically publishes package + obsolete-grant revocation + optional user-data migration under fenced leases. New permissions are never auto-granted. Publisher trust enrollment/revocation remains. |
| §14 priv-app / RTOS | Partial | Per-route Worker/WASM dispatcher lifecycle and watchdog implemented; deterministic scheduler/priority, graph-bytecode compilation and state migration remain. Patch-code remains ENOSYS. |
| §15 Permissions UI | Partial | Trusted permission decision interface exists; full standalone permissions application and audit UI remain. |
| §16 App permission API | Partial | request/check/revoke and scoped grants exist; all categories, modes and result states are incomplete. |
| §17 Kernel isolation | Missing | No isolated kernel.wasm instance or production IPC boundary. |
| §18 App sandbox | Partial | Standard UI .bap uses opaque-origin iframe + CSP + per-app MessagePort RPC with per-method schemas and pre-dispatch validation. Headless Worker and strict WASM modes remain. |
| §19 Install/launch | Partial | Signed .bap package files/registry recover across Kernel reconstruction; durable move/uninstall, staged atomic update, anti-downgrade, migration rollback on failed publish, HMAC-sealed grants and boot cleanup of inactive staging are tested. Full process-grade Worker launch and exhaustive crash-point matrix remain. |
| §20 Security acceptance | Partial | 251 automated Node tests cover implemented contracts; Chrome + IndexedDB smoke covers persistence/reload, cross-instance lease contention, HMAC snapshot verification/rollback, app registry, atomic BAP update/data migration, grant refresh/revoke, filesystem file/directory/symlink/FIFO recovery, uninstall cleanup and zero runtime exceptions. Full adversarial browser suite and 56-scenario set remain. |
| §21 Dynarouter | Partial | line/map/pipeline contracts exist; full observer taps, state transfer and failover semantics remain. |
| §21.1 Compositor Graph | Partial | VisualGraph is editable and sequential; ExecutionGraph is read-only. Production optimizer/runtime integration remains. |
| §21.2 Network Graph | Partial | Scoped network.egress pipeline, middleware, HTTPS driver policy, checksum cache and LRU quota exist in mock prototype; production VPN driver is absent. |
| §22 CDN independence | Pass for prototype UI | Drawflow and CSS are local vendor files; no runtime CDN dependency. |
| §23 Red-team audit | Partial | 13 automated SEC MUST_FAIL cases plus Router/network/cache negative tests and manual signed .bap tests for Red-Team Lab (17 checks) and Privilege Boundary Probe; 56-scenario suite and browser automation are not complete. |
| §24 Result artifacts | Partial | Source, tests, API docs, changelog, vendor provenance and this audit exist; complete release artifacts remain. |
| §25 Response format | N/A | Response-format requirement, not a runtime feature. |
| §26 Maintainability | Partial | Core contracts, replacement tests, changelog and docs exist; full semver/migration policy and browser E2E automation remain. |
| §27 MD3 | Partial | Semantic tokens, palette generation and shared components exist; complete MD3 Expressive component set/motion remains. |
| §28 UI Pipeline | Partial | ui.design map, theme handler and effects branches are implemented/tested; full VDOM renderer remains a prototype. |
| §29 .bap Installer | Partial | ZIP parsing, signature verification, Zip Slip/Zip Bomb bounds, staging, atomic publication and sandboxed UI launch exist; publisher trust lifecycle and remote install remain. |
| §30 Microkernel / services | Partial | MockKernel, system service facades, per-route RTOS Worker/WASM runtime, Kernel Nucleus and supervised module lifecycle prototype exist; no production kernel.wasm or complete OS boot lifecycle. |
| §31 Network Core | Partial | Scoped egress, middleware pipeline, HTTPS driver policy, bounded responses, SHA-256 cache and LRU quota exist; cache is in-memory and transport is browser/Node fetch-backed system code. |
| §32 Graph Editor | Partial | Local Drawflow editor, typed graph definitions, node movement, compatible-port connections, delete, inspector and nested-field popup exist; no right-edge overflow at desktop/mobile/landscape probes; durable graph persistence remains. |
| §33 Vendor dependencies | Pass for Drawflow | Version, MIT license, upstream and SHA-256 recorded. |
| §34 Network permissions | Partial | Exact origin/method scopes and middleware checks exist; per-app grants persist with HMAC seals and restore only for installed/requesting apps. HMAC-linked append-only audit events cover grant/revoke decisions; complete permission history UI and full capability matrix remain. |
| §35 Single VisualGraph / containers | Partial | Network is a VisualGraph section; nested child graphs and typed collection outputs exist. Full scheduler/runtime integration remains. |
| §36 Router/graph contract | Partial | ExecutionSignal, scalar/object/array types, data-only constants and typed multi-execution boundaries are covered by tests; full WASM runtime is absent. |
| §36.6 Nested graph editor | Implemented in prototype | Nested field is a node-anchored popup in the owning camera plane; compact preview renders real child nodes; inner viewport captures wheel/pan/drag and auto-sizes within bounds. |
| §37 Embedded containers | Partial | Recursive childGraph serialization and real-node preview exist; specialized render-window camera integration still requires full runtime validation. |
| §38 WASM RTOS Router threads | Partial | Runnable WASM dispatcher + dedicated Worker per active Router path, one-page memory, bounded IPC, call/boot watchdog, Threadgen HMAC cache, route capability rechecks, staging/atomic generation commit/rollback/drain. Handler graph logic remains in Kernel supervisor JS, not compiled user graph bytecode; browser Worker priority and state migration are absent. |
| §39 Modular Kernel / System Modules | Partial | Kernel Nucleus, Kernel Module Manager/Module Bus, System Extension Manager, declarative patches, overlays, Safe Mode, rollback and persistent registry recovery are implemented as a prototype. Isolated module runtime, package installer and publisher trust lifecycle remain. |
| §40 Durable Kernel State | Partial | In secure contexts with native WebCrypto, IndexedDB strict transactions persist signed .bap files/registry, HMAC-sealed per-app grants, Kernel module/extension registries, migration snapshots, user-scoped filesystem records and the HMAC-linked append-only audit chain. Browser FS has app-root read/write capabilities, app+FS fencing leases, atomic rename, quarantine and uninstall cleanup. Without native WebCrypto (HTTP LAN fallback), runtime deliberately uses non-persistent memory storage. Hardware-backed key custody, Merkle seal, audit retention/rotation and native VFS remain. |

## Current verification

- Latest verified automated run: **251/251 tests passed**; `npm run check` passed. Reverified in `~/Проекты/Baklava/prototype` on 2026-12-03.
- Automated Chrome + IndexedDB smoke passed: IndexedDB records and separate non-extractable CryptoKeys survived page reload; a second store instance received EBUSY while a lease was held; HMAC snapshot rollback restored pre-migration state; signed .bap registry and entry bytes recovered; package 1.0.0 updated to 2.0.0 with declarative user-data migration; removed grants stayed revoked and newly requested grants were not auto-created; user file/directory/symlink/FIFO metadata recovered; fsync reported persistent:true; uninstall removed package, grants and all user/app filesystem records; zero browser runtime exceptions.
- Browser manual check: signed Red-Team .bap installed through System Installer and launched in Chrome.
- Verified at runtime: iframe sandbox attribute is exactly allow-scripts; iframe origin is null; parent.document access throws SecurityError; the app reaches mounted and uses the MessagePort RPC bridge.
- Signed Red-Team Lab .bap reports 17 checks: 4 denied Router capability attempts, 3 contained DOM/sandbox checks, 8 absent privileged APIs/endpoints and 2 observations. The privilege probe also completes with a contained host DOM result and denied Window Manager route.
- Permission Lab reports audio.out.speaker grant requests as pending, not granted, and uses async policy.check/request/revoke calls.
- Window/graph geometry was checked at 1600×900, 390×844 and 844×390 CSS viewports. Landscape now has a compact header and expandable node palette; graph canvas measured 132px high and remained inside the 844px viewport.
- Earlier nested-graph browser checks covered inline child editing, popup open/close, recursive nesting and undo/redo.
- Browser RTOS check: created a browser-hosted prototype environment, attached the ui.design route and called ordinary Router.process(). Result returned from the Kernel handler through a dedicated Worker/WASM module; status reported ready, one active thread, pinned generation, SemanticVDOM → RenderedVDOM, ExecutionSignal, interactive, fail-closed, stateless. This is a manual CDP check, not an automated browser test.

## Security boundary

The standard UI .bap sandbox is a browser iframe boundary, not an OS process boundary. It blocks direct parent DOM access and direct network connections; privileged operations go through a per-app RPC broker with an allowlist and a Kernel-bound session. RPC enforces method allowlists, exact argument counts, required/optional and extra-property rules, primitive/object schemas, string patterns, numeric bounds, recursion depth, acyclic plain-data checks, dense arrays, typed-array limits, a 1 MiB payload cap and a 120-call/sec rate limit before dispatch. The complete sandbox API shape is rejected at broker construction if any exposed method lacks a registered schema. Target Kernel APIs still perform capability and operation-level validation. Revocation of an in-flight call and a committed automated browser adversarial suite remain open.

The application cache facade uses an app-specific logical-key prefix and a 4 MiB per-app quota. Package code modules and CSS assets are read by the trusted App Manager; applications do not receive direct filesystem handles. Callback-based APIs that cannot cross structured-clone RPC are intentionally omitted from the app facade.

## Open blockers

1. Automated browser adversarial tests and cancellation/revocation semantics for in-flight RPC.
2. Native VFS/OS ACL adapter, exhaustive filesystem crash/fault matrix and full adversarial browser automation; browser user-scoped FS data, cross-runtime fencing and append-only HMAC audit chain are implemented and covered by the current automated smoke.
3. Worker execution for headless applications and strict WASM app runtime.
4. Complete VisualGraph-handler-to-WASM bytecode compiler, deterministic scheduling/resource accounting and versioned state migration (§38).
5. Complete the partial Kernel Nucleus/Module Bus/System Extension implementation: isolated module runtime, signed extension installer and production trust lifecycle (§39).
6. Finish Durable Kernel State: hardware/KDF key custody, Merkle seal, audit retention/rotation and native mounted VFS adapter with OS ACL enforcement (§40).
7. Complete the 56-scenario Red-Team suite and automated browser adversarial regression suite.
