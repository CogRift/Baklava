# Public API — prototype 0.8.0

All public calls are exposed through createCore({kernel, modules}).

## Network API

| API | Contract | Example |
|---|---|---|
| core.policy.request(session, "audio.out.speaker", {path, mode?, io?}) | Request a grant scoped to one exact Router path. The permission UI must approve it. | core.policy.request(session, "audio.out.speaker", {path:"audio.out.speaker"}) |
| core.policy.request(session, "network.egress", {origin, methods}) | Request an exact HTTPS-origin and HTTP-method grant. The permission UI must approve it. | core.policy.request(session, "network.egress", {origin:"https://example.com", methods:["GET"]}) |
| core.policy.request(session, "network.configure") | Request permission to attach or detach global network middleware. | core.policy.request(session, "network.configure") |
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
| core.installer.list() | Список установленных .bap с текущим namespace (/apps или /priv-app). | core.installer.list() |
| core.installer.move(appId, target, confirmed) | Перемещение пакета между apps и priv-app. Для перехода в priv-app требуется confirmed=true; при перемещении старые сессии приложения инвалидируются. | await core.installer.move("example.app", "priv-app", true) |
| core.installer.uninstall(appId) | Удаление пакета, его scope-данных и грантов с инвалидированием активных сессий. | await core.installer.uninstall("example.app") |

Перенос в /priv-app меняет namespace пакета и создаёт новую сессию с isPrivApp=true. Он **не выдаёт root или системные capabilities автоматически**; sandbox остаётся включённым, пока отдельная доверенная политика не разрешит иное.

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
| layout | compute(items, options) | No session |
| animation | getSharedElementTransform(from, to), springKeyframes(options) | No session |
| vdom | publish(nodeId, descriptor), read(nodeId) | Broker injects the bound session |
| cache | digest(value), put(key, value), get(key), status() | App-prefixed logical namespace; 4 MiB quota |
| router | list(), status(), detach(pathId, handlerId?), process(pathId, frame), processMap(pathId, frame), visualGraphRead(), visualGraphCommit(graph, expectedGeneration), unregisterGraphHandler(handlerId), detachPipelineNode(pathId, handlerId), executeGraph(graph?, inputs?, options?) | Broker injects the bound session for session-owned operations |
| policy | request(capability, scope?), check(capability, scope?), revoke(capability) | Broker injects the bound session |
| network | request(url, options?), status(), detachHandler(handlerId) | Broker injects the bound session when required |
| scopedStore | writeTemp(name, value), readTemp(name), writeCache(name, value), readCache(name) | Broker injects the bound session |
| kernel.router | Same safe Router methods as router | Broker injects the bound session for session-owned operations |
| kernel.objects | get(scope, name, scopeId?), set(scope, name, value, scopeId?), delete(scope, name, scopeId?) | Broker injects the bound session |

Each exposed method has a declared argument schema. The broker fails closed when an API shape contains a method without a schema. It validates exact argument count, required/optional properties, unknown properties, primitive types, enum/pattern/range constraints, recursive payload depth, plain-object prototypes, dense arrays, cycles, and a 1 MiB structured payload limit. Global RPC limits are 120 requests per second and 32 arguments per call.

Callback-bearing APIs (for example network.attachHandler, Router handler registration and Window Manager registration) are not serialized as fake function names and are not exposed through this standard RPC facade. They require a separate reverse-callback contract before they can cross the sandbox boundary.

## Kernel RTOS Router (0.8.0)

Trusted system services may manage the Kernel-owned RTOS runtime via Router APIs:

| Method | Contract | Example |
|---|---|---|
| core.kernel.router.startRtosPath(session, routePath, options?) | Compile/load a signed WASM dispatcher artifact and start the route Worker. Requires system-api.dynarouter.edit and the route capability. | await core.kernel.router.startRtosPath(session, "ui.design") |
| core.kernel.router.dispatchRtosPath(session, routePath, payload, options?) | Dispatch through the active Worker/WASM generation after checking the caller session capability. | await core.kernel.router.dispatchRtosPath(session, "ui.design", {component:"Card"}) |
| core.kernel.router.stopRtosPath(session, routePath) | Stop the route Worker through the trusted RTOS owner and drain the pinned graph. | core.kernel.router.stopRtosPath(session, "ui.design") |
| core.kernel.router.rtosStatus(session) | Read active/staged/retired Worker status and route ABI metadata. | core.kernel.router.rtosStatus(session) |

Ordinary process, processMap and NetworkService.request calls automatically use the active RTOS Worker when the runtime is attached. Internal supervisor dispatch marks the request as fromRtos to avoid recursion. Applications continue to call the normal Router/Network APIs.

The current WASM code is a dispatch trampoline only; handler bodies are still executed by Kernel supervisor JavaScript. Deterministic scheduling, arbitrary graph-bytecode compilation, bypass, state transfer/reconnect and hard real-time guarantees are not part of this prototype API.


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
| core.fs.readFile(session, path) | Read an app-private file. Requires files.user.read scoped to {path:"app-data",mode:"read"}. |
| core.fs.writeFile(session, path, value) | Atomically persist file contents. Requires files.user.write scoped to {path:"app-data",mode:"write"}. |
| core.fs.unlink(session, path) / rename(session, from, to) | Remove or atomically rename a file/tree within this app's data root. Requires write capability. |
| core.fs.list(session, path?) / stat(session, path?) / lstat(session, path?) | Enumerate or inspect nodes. Requires read capability. |
| core.fs.mkdir(session, path, {recursive?}) / rmdir(session, path) | Create or remove empty directories. Requires write capability. |
| core.fs.symlink(session, target, linkPath) / readlink(session, path) | Create or inspect a symlink; resolution is bounded to the app data root. Create requires write; readlink requires read. |
| core.fs.mkfifo(session, path) | Create a FIFO node. The node metadata persists; queue/open descriptors are runtime-only. Requires write. |
| core.fs.fsync(session, path?) | Report the active adapter's persistence state; never claims disk durability for the memory fallback. |

The browser-backed filesystem uses SHA-256 content hashes and HMAC-sealed metadata, IndexedDB atomic commit, quarantine on recovery failure, 16 MiB/file, 64 MiB/user-app and 1024-node quotas. files.user.read and files.user.write are independent, deny-by-default permissions. The app RPC facade exposes only app-relative paths and declares a schema for every method. This implementation is not a native POSIX VFS/mount.

## Permission prompts and mock device data

Applications request device access through the normal capability API:
`core.policy.request(session, "device.location")` or
`core.policy.request(session, "device.camera")`. A pending request appears in the
system permission dialog; installation or a request alone never grants access.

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
