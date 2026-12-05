## Packages

- **Permission Center** is the preinstalled permission test dashboard. It shows every permission available to ordinary applications, requests each independently, reports current grant status, and allows revocation. Scoped network access requires an exact HTTPS origin and selected HTTP methods. System-only Kernel, extension and migration permissions are shown as unavailable to ordinary applications.
- **Permission Lab** is the older focused sample for audio.out.speaker and fs.io.transform.
- **Red-Team Lab 1.2.5** uses the system `ui.design` route and MD3 semantic renderer. The separate Worst-case button actively tests the standard BAP boundary: forged system identities, Permission Manager confused-deputy calls, guessed Root Console routes, direct Root handle discovery, parent/top WindowProxy escape, Function/AsyncFunction realm escape, Core prototype shadowing, capability/scope escalation, Kernel object-store access, forged supervisor RPC messages, and CSP Worker/Service Worker restrictions. Any leaked Root handle is exercised only with a harmless proof string; a confirmed Root grant or host execution is a critical failure. No network propagation, persistent worker installation or host-OS command is used.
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
    node tools/sign-bap.mjs test-apps/com.baklava.permission-center releases/com.baklava.permission-center-1.0.4.bap

The resulting `.bap` is a standalone install package. It is intentionally not listed in `modules/system-image-packages.js`, so it is not installed during first boot; install it manually through System Installer. The signer hashes every package file except signature.sig, signs the canonical BAP payload with Ed25519, and writes the signature envelope. Never bundle the private key. This is a local development trust anchor, not a production publisher PKI.


### Red-Team Lab 1.2.1

The dashboard now has a safe local recovery renderer. If the system `ui.design` route fails or returns an unsupported semantic tree, the application retains its audit controls, findings, consent status and transcript instead of presenting a blank window. The recovery surface uses DOM text nodes only and preserves the same user-driven actions.

### Red-Team Lab 1.2.2

The dashboard keeps the full audit journal in a collapsible DOM panel owned by the sandboxed app. Only a short transcript preview, six bounded recent findings and bounded assessment details cross the ui.design Router boundary. The 32 KiB RTOS IPC budget is unchanged; long audit histories no longer force the app into its fallback renderer.

### Red-Team Lab 1.2.5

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

## Baklava Files 1.0.6 — privileged system filesystem

`com.baklava.files` is a signed, user-installable BAP. Personal-home browsing, its own app-data area and exact-target app-data access continue to use separate Kernel grants. It also exposes a system-root location `/` and a read-only installed-app inventory through `core.apps.list({offset, limit, includeSynthetic, syntheticApps})`. The picker can add test-only `mock.*` entries; they are marked synthetic and never map to real filesystem paths.

**The package installs in the ordinary User distribution.** Its signed manifest declares privileged-only `files.system.read`, `files.system.write` and `system.app-inventory.read` capabilities, but this does not force `/priv-app` placement. With the default **Normal** privilege level, these declarations are suppressed from the effective permission request set: no privileged permission prompt is shown, and the app cannot use those APIs. The ordinary Files features remain available subject to their own grants.

To browse the system tree or inspect the global app inventory, install/activate Files with **Privileged** or **Root** privilege level and grant the corresponding capabilities. To edit system files, select **Root** privilege level and the **Root** security profile, then confirm the Root warning. Kernel requires the exact Root install/runtime profile and the `system-api.root.console` grant before honoring `files.system.write`; user distribution does not prevent Root access, and package placement alone never grants it. Elevated and System profiles cannot use the system-write capability.

In Root mode, Files can create, edit, rename and delete files/directories in ordinary system mounts such as `/boot`, `/sys`, `/modules`, `/priv-app`, `/state`, `/patches`, `/apps`, `/tmp` and `/cache`. The embedded text editor enables Save for those absolute paths only while the Root write capability is active. `/security`, global `/users`, `/vdom`, process-scoped temporary/cache mounts and package staging remain protected. Personal-home and other-app data still require their separate exact `files.home.*` / `files.app.*` grants even in Root mode. System-file operations are audited by Kernel.

The UI supports bounded directory operations, drag-and-drop upload, list/grid views, sorting, current-folder search, image/audio/video previews and a safe UTF-8 text editor. Reads and writes use the explicit 12 KiB transfer-handle API, including files up to the 16 MiB VFS limit; no large file body is sent as one sandbox RPC. The editor is a second, private screen Activity embedded into the main preview pane through `core.activities.embedActivity`; its input schema accepts a validated path, name, bounded size and optional `readOnly` flag. It is not exported to other apps. Symbolic links are not followed outside the owner namespace; cross-namespace directory copies refuse symbolic links and FIFOs rather than silently dereferencing them. All filesystem operations use Kernel `core.fs`; the app does not access browser storage or host filesystem APIs.

The manifest also requests `ui.design`. The capability-gated sandbox bridge exposes system-owned `core.design.openDialog/openPopup/updatePopup/closePopup` and semantic action/change/dismiss events. All prompts for file creation, rename, delete and replacement are rendered by the system Design service; the app does not create native `<dialog>` elements or portal DOM. Installed-app inventory is a separate read-only service and does not grant `system.app-manager` install/uninstall operations.

Build the standalone, publisher-signed release:

    node prototype/tools/sign-bap.mjs prototype/test-apps/com.baklava.files prototype/releases/com.baklava.files-1.0.7.bap

The signed release is served at `/releases/com.baklava.files-1.0.7.bap`; the ordinary repository descriptor points to 1.0.7. In System Installer choose **Добавить пакет** and select that BAP. The package is installed in User distribution by default; choose the privilege level separately. Normal installation deliberately omits privileged-only requests. For system-file editing choose **Root** privilege level and **Root** security profile and confirm the warning. Package updates do not silently auto-grant newly requested capabilities; confirm the profile and review new grants explicitly.

## Audio applications

- **Tone Player** (`com.baklava.tone-player`) is a regular installable BAP with a desktop icon. It requests the exact `audio.out.speaker` permission, generates bounded Float32 sample frames and sends them through the session-bound Kernel Router and the applied VisualGraph. It generates bounded Float32 sample frames and routes them through the Kernel-owned speaker path. App iframes also receive a mediated AudioContext facade (oscillator, gain and buffer-source nodes) plus a WAV-data Audio facade; their PCM frames are forwarded through the same authenticated Router route. The facade never exposes the browser's native audio destination.
- Audio Processing Nodes (com.baklava.audio-nodes) is a normal installable BAP 1.0.4 with `desktop: false` and no icon asset. Its background main Activity remains a screen-capable activity, demonstrating that `desktop` shortcut visibility and `activities[].screen` are independent. Its non-exported background screen Activity starts automatically in an off-screen inert host after installation and during boot. It returns its mount handshake immediately, then asynchronously requests system-api.dynarouter.node.register and registers six app-owned audio-processing templates after approval. Update/uninstall tears down the Activity and removes only its own registrations. It is not a system package or boot service.


Audio security boundary: Quarantine/Isolation/Elevated/Root/System profiles never remove the BAP iframe sandbox or CSP. Native AudioContext/media destinations, direct HTMLMediaElement playback, device capture, network transports, native file pickers and browser storage are unavailable to application code. The iframe's AudioContext and Audio globals are mediated compatibility facades; Workers have no audio globals. The Audio facade currently supports PCM WAV data URLs, and the Web Audio facade supports oscillator, gain and buffer-source nodes; unsupported node types fail closed. `audio.out.speaker` and `audio.fx.process` are distinct managed grants; only the Kernel can attach their Router providers. Applications cannot attach/replace those providers. Calls are rejected if the grant is absent or the applied graph is disconnected.
