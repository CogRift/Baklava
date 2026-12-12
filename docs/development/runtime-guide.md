# Baklava Prototype 0.9.0

Independent Phase 6 application/runtime prototype. It does not import, initialize, adapt, or execute the legacy Baklava core.

## Run

From the repository root:

```sh
npm run dev
```

Alternatively, run `cd prototype && ./run.sh`.

The development server listens on all network interfaces by default. Open it on this computer at the loopback URL printed at startup, or on another device connected to the same LAN at the **Baklava LAN** URL printed by the server (for example, `http://192.168.1.41:8765/`).

The server starts two listeners: HTTP on TCP 8765 and HTTPS on TCP 8766. Override them with `BAKLAVA_HTTP_PORT` and `BAKLAVA_HTTPS_PORT`; set `BAKLAVA_HOST=127.0.0.1` to disable LAN access.

This is a development server, not an internet-facing deployment. Do not forward its port on the router or expose it to untrusted networks. Devices must be on the same local network. If the machine firewall blocks incoming connections, allow TCP on the printed port for the private LAN profile.

The runtime supports both HTTP and HTTPS. On HTTP it uses the local CryptoProvider fallback: SHA-256 and HMAC-SHA-256 are implemented in JavaScript, Ed25519 package signatures are verified by the locally vendored TweetNaCl implementation, and random values still come exclusively from the browser CSPRNG (`crypto.getRandomValues`). If a cryptographically secure random source is unavailable, boot fails closed. When native WebCrypto is unavailable, the Kernel deliberately selects the non-persistent in-memory state adapter rather than storing extractable fallback key material in IndexedDB; app registry/grants/migration state therefore do not survive a reload in that mode. HTTPS and localhost use native WebCrypto and IndexedDB durable state where available. HTTP does not encrypt network traffic and is intended only for trusted local development networks; use HTTPS on untrusted networks.

## Build and sign BAP packages

From the repository root, use the unified build commands:

```sh
npm run build:apps       # compare/sign changed ordinary apps from `prototype/test-apps/`
npm run build:system     # rebuild signed system BAPs and both package indexes
npm run build            # run both build stages
npm run verify:packages  # verify Ed25519 signatures in prototype/packages/releases/ and prototype/packages/system/
```

`build:apps` skips byte-identical releases. If app sources change without a version bump and the current version is already published, it automatically increments the patch version in `manifest.json`; it never overwrites a different archive for an existing version. Major/minor upgrades should be set explicitly. `build:system` uses the versions in `prototype/modules/system-package-manifests.js` and only rewrites package/index files when their bytes or catalogue entries actually change.

The default signing key is `~/.config/baklava/keys/dev-publisher-private.pem`; override it with `BAKLAVA_BAP_PRIVATE_KEY`. The key must be Ed25519, remain outside the repository and have restrictive filesystem permissions. Post-build verification is mandatory; the builder fails if the archive cannot be re-read and its signature verified.

## Tests

```sh
npm test
npm run check
npm run verify
# Requires Baklava open in Chrome with DevTools on port 9226
npm run verify:browser
```

Runtime has no npm dependencies or runtime CDN requests. TweetNaCl is vendored locally under `prototype/vendor/`; see `prototype/vendor/README.md` and `prototype/vendor/LICENSE.tweetnacl`.

## Architecture

```
repository root/
├── index.html                     # permanent minimal browser document entrypoint
├── service-worker.js               # deployment-base-scoped network-first static-module cache
└── prototype/
    ├── web/
    │   ├── fragments/              # independently fetched boot, shell, window and notice HTML
    │   └── favicon.svg
    ├── runtime/
    │   ├── host-entry-loader.js    # classic bootstrap, offline-cache registration and file:// guard
    │   ├── module-loader.js        # on-demand HTML/CSS/JS/custom-file loader
    │   ├── host-entry.js           # ordered host startup coordinator
    │   ├── boot-screen.js          # boot progress, warnings and failure UI
    │   ├── runtime-notice.js       # runtime error dialog and diagnostics
    │   ├── desktop.js              # browser shell entry
    │   ├── bootstrap.js → Core facade
    │   ├── core.js
    │   └── main.js
    ├── modules/                    # Kernel/API/Router/VDOM/UX modules
    ├── priv-app/com.system.design/ # signed Design Service and package-owned system UI CSS
├── priv-app/                      # system app and service sources
├── test-apps/                     # ordinary first-party app sources
├── packages/
│   ├── system/                    # signed system BAPs
│   ├── releases/                  # immutable app releases
│   └── repository/                # package catalogues
├── tests/
├── tools/
└── vendor/
```

The browser entry path is the repository-root `index.html` → classic `prototype/runtime/host-entry-loader.js` → deployment-base-scoped `service-worker.js` → `prototype/runtime/module-loader.js` → `prototype/runtime/host-entry.js` → `prototype/runtime/desktop.js` → `prototype/runtime/bootstrap.js`. The root document is a permanent, hand-maintained HTML transport/bootstrap file; it is never assembled or generated. The classic loader keeps the `file://` launch instruction usable, starts Service Worker registration at the computed deployment base path in the background when the origin is a secure context; it never waits for activation/controller, so offline caching cannot delay runtime startup. The module loader fetches independent HTML fragments and the local vendor dependency concurrently before importing the host startup coordinator. Shared system UI and EditorField styles are side-effect CSS modules inside the signed Design Service BAP (§50); app-specific styles remain inside their owning signed app packages. The deployment base is derived from the loader script URL, so the same runtime also works below a repository path such as `/Baklava/` without origin-root asset URLs. HTML fragments remain independent files; scripts inside fragments and duplicate DOM IDs are rejected. The loader also exports same-origin `fetchModuleFile` and `importModule` functions for JS, JSON, WASM and custom module assets under `prototype/`. Static module requests use network-first revalidation: successful responses are cached, connection failures fall back to the last successful response, and an actual 404 is never hidden by stale data. BAP archives remain owned by the package installer/cache rather than the Service Worker. Package catalogue and archive requests are resolved below the deployment base at `prototype/packages/`; the system index uses `./<filename>`, while the repository index uses `../system/<filename>` and `../releases/<filename>`. This keeps the same signed package image usable at the local origin root and at GitHub Pages project paths such as `/Baklava/`, without root-absolute `/packages/...` links. The development server maps `/` and `/index.html` to the repository-root document, `/service-worker.js` to the root worker, and `/prototype/*` to the one runtime directory. No generated `.build/web/index.html` exists or is served.

## Network API

Applications call core.network.request(session, url, options). The API checks network.egress with an exact HTTPS origin and HTTP-method scope before any transport access. VPN/proxy middleware requires network.configure and is attached to Dynarouter's network.egress pipeline. A single graph generation is pinned across request middleware, transport and reverse response middleware.

The trusted system NetworkService owns the transport implementation. Application modules must not call fetch, XMLHttpRequest, WebSocket or navigator.sendBeacon directly.

## Cache

Network GET 2xx payloads are content-addressed by SHA-256. Reads verify the checksum. The cache enforces a configurable byte quota (32 MiB by default in the prototype) and evicts least-recently-used entries. This mock cache remains in-memory; it is not yet a durable system cache.

## Security scope

This remains an executable contract demonstrator, not a production Kernel. Strict WASM/Worker app execution, full graph-to-WASM compilation, deterministic RTOS scheduling/state migration, hardware anti-rollback, publisher key enrollment/revocation/rotation, signed boot, hardware-backed master key, Merkle seal and durable network cache are not implemented. The Kernel has an HMAC-linked append-only audit journal, but no retention/rotation or hardware monotonic anchor. User-scoped filesystem data has an IndexedDB-backed browser implementation with HMAC-sealed records, app-relative API, independently scoped read/write capabilities, app+user-FS fencing, atomic rename, bounded symlinks/FIFO metadata, quarantine and uninstall cleanup; it is still not a mounted native POSIX filesystem. Signed BAP updates validate manifests, enforce anti-downgrade, and atomically publish package, grant revocation and optional user-data migration. Kernel Nucleus/Module Manager, System Extension Manager and Durable State/Migration Runner remain partial prototypes. See [`docs/status/SPEC-COMPLIANCE.md`](../status/SPEC-COMPLIANCE.md) and [`docs/status/TECHNICAL_DEBT.md`](../status/TECHNICAL_DEBT.md) for exact boundaries.

## BAP publisher signatures (prototype)

The Kernel accepts Ed25519 publisher signatures from its pinned trust map. This checkout includes the local development publisher `baklava-dev-local`; its public key is pinned in `prototype/modules/kernel-mock.js`. The private key is stored outside the repository at `~/.config/baklava/keys/dev-publisher-private.pem` (mode 0600). Never bundle that private key. Use `node prototype/tools/sign-bap.mjs <source-dir> <output.bap>` to build and sign a local package. HMAC signing remains available only for same-process MockKernel unit tests and the in-memory demo package.

The pinned key is a local development trust anchor, not a production publisher PKI. Production must provision a trust store and define publisher enrollment, revocation and key rotation.

## Desktop shell 0.3.0

The desktop mounts system applications through core.windows and the Window Manager. `prototype/priv-app/com.system.dynarouter.ui` uses the shared system EditorField component for its root Dataflow canvas and every nested CodeSpace; one EditorFieldCamera owns pointer-anchored wheel zoom, middle/Space pan, touch pan/pinch and graph/client coordinate conversion per field. DOM nodes and SVG Bezier edges share one graph-space scene and one transform. The editor uses batched DOM mounts, per-frame port-anchor caching and lazy Toolbox previews to reduce startup and redraw work. It also provides Data/Execution channels, draggable nodes and an always-expanded Multi-Execution frame containing real editable child nodes. The nested CodeSpace has independent coordinates, scroll and pan/zoom; its childrenGraph is recursively compiled into immutable runtime indexes without topology validation and shares recursive Undo/Redo history with the root graph (toolbar and Ctrl/Meta+Z/Y shortcuts). A successful Apply is reported only after Kernel visualGraphCommit acknowledges the new generation. The editor does not run validity checks before Apply: every serializable graph is compiled into immutable per-route plans and saved even when nodes, ports, types or wires are broken. Diagnostics are evaluated only when the affected route is actually executed; one route's ENOTCONN does not prevent sibling routes from running. Kernel Router publishes built-in camera, location and filesystem nodes; `core.fs` is routed through `system.filesystem` and continues to enforce Kernel VFS capabilities. Applying a changed VisualGraph notifies subscribers, so the current ui.design mount is automatically re-rendered without another render request. A broken active UI route clears its mount and aborts only its WASM Worker. Kernel/Router/IPC/supervisor are trusted infrastructure outside VisualGraph and are not graph nodes. Node definitions are loaded from `prototype/modules/router-graph-nodes.json`. Drawflow and its adapters have been removed.

## Запуск

Не открывай `prototype/web/index.html` напрямую через `file://`: браузер блокирует ES-модули системы. Из корня репозитория запускай `npm run dev` или выполни `cd prototype && ./run.sh`. Сервер доступен на компьютере и другим устройствам той же локальной сети; точный LAN-адрес выводится при запуске.

## RTOS Router paths (prototype 0.9.0)

The Kernel Router can run a route through a dedicated Worker/WASM dispatcher. The compiled module imports only `kernel.ipc`, exposes `run(ptr,len)`, and sizes its linear memory from the signed route payload budget: 128 KiB by default, up to four 64 KiB pages (261,120-byte maximum payload after the reserved 1 KiB offset). Individual routes may declare smaller budgets, such as 32 KiB for compact DTOs. A bounded, route/generation/capability-bound IPC envelope crosses into the Kernel supervisor, which dispatches the registered handler. Worker startup is watchdog-protected; graph/worker generations stage together and commit or roll back atomically; old generations drain in-flight calls.

This is a runnable dispatcher runtime, not yet a compiler for arbitrary VisualGraph handlers. Actual handler functions still execute in the Kernel supervisor. Only fail-closed and stateless policies are supported; scheduling metadata is descriptive because browser Workers do not provide deterministic RTOS priority.


## Durable Kernel State and migrations (0.8.0)

The shared Durable State Store uses IndexedDB records with atomic `readwrite` transactions and `durability: strict`. Protected HMAC keys for Kernel master operations, app-registry seals, permission-grant seals and migration snapshots are non-extractable CryptoKeys stored in a separate object store. The lease API coordinates separate runtime instances with random fencing tokens, expiry, renewal and release. The in-memory adapter is explicitly non-persistent and is used only when IndexedDB is unavailable (tests/development).

App Manager stores signed `.bap` files and HMAC-sealed registry descriptors atomically; boot revalidates publisher signatures and quarantines corrupt packages. After the signed base image and durable bootstrap marker are verified, ordinary boots are strictly offline and do not refresh the repository index or download BAP archives. System package updates are explicit System Installer operations. Repository access is limited to incomplete first bootstrap or explicit recovery after storage reset. Per-app permission grants are HMAC-sealed and survive restart/revoke. Kernel Migration Runner supports signed, source-hash-checked N→N+1 descriptors, deterministic replay, HMAC pre-migration snapshots, per-step journals, restart resume and explicit rollback. Each root is serialized locally and through a durable IndexedDB lease. The Chrome smoke test is available as `npm run verify:browser`; it requires the app to be open in Chrome with DevTools on port 9226.

This does not provide a native mounted POSIX filesystem, hardware-backed master key, Argon2id/KDF, Merkle seal or audit retention/rotation. A HMAC-linked append-only audit journal is persisted by the Durable State Store. In an insecure HTTP context without native WebCrypto the runtime intentionally falls back to in-memory state, so persistence across reload is not available. Signed BAP updates use staged verification and one fenced multi-record commit for the package, obsolete-grant revocation and declared app-data migration.


## User-scoped filesystem (0.8.0)

The Kernel-owned core.fs facade uses app-relative paths such as profiles/settings.json. App code never supplies /users/<uid>/... physical paths. The Kernel constructs the UID/app namespace, applies path/encoded-separator/traversal checks and verifies the relevant capability at every syscall. Own app-data access follows the authenticated package identity and requires no separately requestable grant.

Regular file contents and signed node metadata are persisted via the shared Durable State Store under per-user/per-app keys. Records are SHA-256 hashed and HMAC sealed; invalid entries are quarantined. rename commits the full source/destination record set atomically before publishing the new in-memory tree. The API includes files, explicit directories, symlinks restricted to the same app data root, FIFO nodes, stat/lstat, list, unlink/rmdir and fsync. Limits are 16 MiB per file, 64 MiB total per user/app and 1024 filesystem nodes.

FIFO node metadata survives reload, while its queue and open descriptors are runtime-only and start empty after recovery. Each user-FS operation acquires the app lock before the per-user/app FS lock, refreshes the installed manifest and sealed grants, and commits through both fencing tokens. This serializes access against cross-runtime grant changes and package updates. In-memory fallback always reports persistent:false; fsync reports durability only when the configured adapter confirms IndexedDB persistence. This is a browser filesystem model, not an actual host POSIX mount or a substitute for kernel VFS/ACL enforcement on a native OS.

## Permission request UI

Pending app capability requests are shown by the system permission portal. Its
semantic dialog is rendered through the `ui.design` Router route and the
`com.system.md3` handler. Location and camera requests additionally offer a
mock-data choice. Fixture IDs are persisted in the grant scope and are read only
through the matching `device.location` or `device.camera` Router route; mock
fixtures do not grant access to native browser hardware.

## Preinstalled system test apps

The desktop boot supervisor provisions the signed first-party package from
`prototype/packages/system/com.baklava.redteam-lab.bap` into the Kernel app registry.
Provisioning verifies the BAP publisher signature, installs it on first boot,
and uses the atomic package update path for older installed versions. It never
downgrades a newer version. The Red-Team Lab package remains in the ordinary
application sandbox; the app-manager refuses its uninstall because it is a
preinstalled system test utility.

The Permissions application (`com.system.permissions`) is registered as a
built-in system application and its service is started by the desktop supervisor.
