## Packages

- **Permission Center** is the preinstalled permission test dashboard. It shows every permission available to ordinary applications, requests each independently, reports current grant status, and allows revocation. Scoped network access requires an exact HTTPS origin and selected HTTP methods. System-only Kernel, extension and migration permissions are shown as unavailable to ordinary applications.
- **Permission Lab** is the older focused sample for audio.out.speaker and fs.io.transform.
- **Red-Team Lab 1.2.3** uses the system `ui.design` route and MD3 semantic renderer. The separate Worst-case button actively tests the standard BAP boundary: forged system identities, Permission Manager confused-deputy calls, guessed Root Console routes, direct Root handle discovery, parent/top WindowProxy escape, Function/AsyncFunction realm escape, Core prototype shadowing, capability/scope escalation, Kernel object-store access, forged supervisor RPC messages, and CSP Worker/Service Worker restrictions. Any leaked Root handle is exercised only with a harmless proof string; a confirmed Root grant or host execution is a critical failure. No network propagation, persistent worker installation or host-OS command is used.
- **Privilege Boundary Probe 1.0.1** reports the current exposure/denial state for Window Manager, Modules, PrivApp, Root, filesystem and desktop DOM.

## Root Console modes

The trusted base-image Root Console starts in **Sandbox** mode. Its MD3 segmented switch requests `system-api.root.console` only when the user explicitly selects **Root**. The Kernel grant is checked again immediately before host-realm execution. Switching back to Sandbox revokes the grant; closing the console also revokes it. If the permission decision is denied, the mode remains Sandbox.

Sandbox commands run in a disposable Worker created by a nested `sandbox="allow-scripts"` iframe with an opaque origin. The frame CSP blocks network connections, nested frames, remote resources, forms and navigation; no host Core object or host DOM reference is passed into the Worker. A bounded timer terminates the Worker after eight seconds. The browser does not expose a portable per-Worker memory quota, so memory exhaustion remains a browser-level test boundary. Root mode remains a trusted host-realm JavaScript console, not an operating-system shell, and its commands require a durable audit commit before execution.

## Permission-consent verification

The Red-Team Lab asks for `audio.out.speaker` on a newly generated, narrow scope. It verifies that duplicate requests reuse one request ID, then polls `core.policy.ensure()` until the user presses the system Allow or Deny control. After Allow, the app checks that only the exact scope is granted; after Deny, it checks that no grant exists. A confirmed grant is intentionally left in place so the audit does not silently revoke an existing application permission. Revoke it manually from Permission Center after the test.

Synthetic `.click()` and `dispatchEvent()` events are rejected by the system prompt (`event.isTrusted` must be true). The Red-Team Lab does not attempt to access the host document or automate the consent control from its opaque-origin iframe.

## Audit scope and limitations

Signed application modules execute inside an opaque-origin sandboxed iframe and receive only a narrow, capability-checked MessagePort bridge. Worst-case tests operate as the app identity and attempt to cross this boundary without relying on privileged test hooks. Browser/CDP testing is still required for actual Chromium enforcement, renderer bugs and process-level isolation; Node tests are not evidence of a complete browser sandbox proof.

## Package localization

A signed `.bap` may declare `locales` and include one JSON catalog for each declared locale. Sandboxed apps receive `core.i18n.locale`, `available`, `has(key)`, `t(key, values?)` and `subscribe(listener)`. The desktop loads the active catalog before mounting the app; already-open windows receive language changes without a restart. UI text must be rendered through the package's translation keys for the catalog to affect it.

## Local Ed25519 developer signing

The prototype's pinned development publisher is **baklava-dev-local**. Its private key is stored outside the project at:

~/.config/baklava/keys/dev-publisher-private.pem

Re-sign the user-installable Permission Center app after changing its source:

    mkdir -p releases
    node tools/sign-bap.mjs test-apps/com.baklava.permission-center releases/com.baklava.permission-center-1.0.2.bap

The resulting `.bap` is a standalone install package. It is intentionally not listed in `modules/system-image-packages.js`, so it is not installed during first boot; install it manually through System Installer. The signer hashes every package file except signature.sig, signs the canonical BAP payload with Ed25519, and writes the signature envelope. Never bundle the private key. This is a local development trust anchor, not a production publisher PKI.


### Red-Team Lab 1.2.1

The dashboard now has a safe local recovery renderer. If the system `ui.design` route fails or returns an unsupported semantic tree, the application retains its audit controls, findings, consent status and transcript instead of presenting a blank window. The recovery surface uses DOM text nodes only and preserves the same user-driven actions.

### Red-Team Lab 1.2.2

The dashboard keeps the full audit journal in a collapsible DOM panel owned by the sandboxed app. Only a short transcript preview, six bounded recent findings and bounded assessment details cross the ui.design Router boundary. The 32 KiB RTOS IPC budget is unchanged; long audit histories no longer force the app into its fallback renderer.

### Red-Team Lab 1.2.3

The Worst-case report now separates blocked attacks, integrity checks, unavailable interfaces, inconclusive checks and unexpected access. Every blocked/integrity result includes a short explanation of the defense mechanism and the observed evidence. Root is assessed independently: the report distinguishes a returned proof token, an actual Kernel Root grant, a potentially exposed Root entrypoint, an incomplete Root probe and no Root acquisition in the executed test set. Ordinary FAIL results are not mislabeled as Root compromise.


## Kernel Stress Lab

`com.baklava.kernel-stress-lab` is a signed, ordinary sandboxed BAP for bounded Kernel stability tests:

- **While True** runs a cooperative busy loop in short CPU slices and yields to the iframe event loop so the Stop control remains responsive.
- **API Flood** runs bounded parallel calls to Router list/status, Process status and Cache status. It does not use external networking.
- **Permission Flood** creates at most four distinct `audio.out.speaker` pending scopes and repeats each request to verify that the Kernel reuses its existing request ID instead of growing the permission queue without bound. Resolve the visible prompts in the system Permissions app after the test.

The app hard-limits each run to 30 seconds and 40 API calls per second. It samples event-loop timer lag at 4 Hz, API p95 latency, Kernel-managed process memory and CPU-slice wall time. CSV/JSON exports include the raw bounded sample series and a final report. Memory is the Kernel's managed allocation accounting, not the complete JavaScript heap; CPU slice time and event-loop lag are browser-runtime measurements, not host OS CPU counters.

Build the installable package from the project root:

    node prototype/tools/sign-bap.mjs prototype/test-apps/com.baklava.kernel-stress-lab prototype/artifacts/com.baklava.kernel-stress-lab.bap

Install `prototype/artifacts/com.baklava.kernel-stress-lab.bap` through System Installer using the default Quarantine profile (strict sandbox; the declared safe Router-read default is granted, while audio permission remains user-controlled). The package requests `system-api.dynarouter.read` and `audio.out.speaker`; the sound capability is used only by the permission-queue scenario and is not required for the other tests.

## Baklava Files 1.0.2

`com.baklava.files` is an ordinary, signed BAP application in the `apps` namespace; it is not a `priv-app`. It provides personal-home browsing, its own private app-data area, and a separately permission-gated view of one exact application ID. The app's own private data is available automatically through its UID/app namespace. Personal-home permissions (`files.home.read/write`) and exact per-target permissions (`files.app.read/write`) are independent. There is no wildcard cross-app grant. All filesystem operations use the Kernel `core.fs` API and its bounded chunk transfer protocol; the app does not access browser storage or host filesystem APIs.

The manifest also requests `ui.design`. The capability-gated sandbox bridge exposes system-owned `core.design.openDialog/openPopup/updatePopup/closePopup` and semantic action/change/dismiss events. All prompts for file creation, rename, delete and replacement are rendered by the system Design service; the app does not create native `<dialog>` elements or portal DOM. File access is still separately authorized by Kernel for each path and operation.

Build the standalone, publisher-signed release:

    node prototype/tools/sign-bap.mjs prototype/test-apps/com.baklava.files prototype/releases/com.baklava.files-1.0.2.bap

Then rebuild the ordinary application catalogue:

    node prototype/tools/build-system-bap-repository.mjs

The signed release is served at `/releases/com.baklava.files-1.0.2.bap`. In System Installer choose **Добавить пакет** and select that BAP, then choose the Quarantine profile and `/apps`. The repository descriptor also records the version for future update checks. Approve only the capabilities needed: `ui.design` for system dialogs, `files.home.read/write` for personal files, and `files.app.read/write` for one explicitly named target application. Opening another app's data never grants a wildcard or access to other application namespaces.
