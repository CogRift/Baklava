## Packages

- **Permission Center** is the preinstalled permission test dashboard. It shows every permission available to ordinary applications, requests each independently, reports current grant status, and allows revocation. Scoped network access requires an exact HTTPS origin and selected HTTP methods. System-only Kernel, extension and migration permissions are shown as unavailable to ordinary applications.
- **Permission Lab** is the older focused sample for audio.out.speaker and fs.io.transform.
- **Red-Team Lab 1.2.5** uses the system `ui.design` route and MD3 semantic renderer. The separate Worst-case button actively tests the standard BAP boundary: forged system identities, Permission Manager confused-deputy calls, guessed Root Console routes, direct Root handle discovery, parent/top WindowProxy escape, Function/AsyncFunction realm escape, Core prototype shadowing, capability/scope escalation, Kernel object-store access, forged supervisor RPC messages, and CSP Worker/Service Worker restrictions. Any leaked Root handle is exercised only with a harmless proof string; a confirmed Root grant or host execution is a critical failure. No network propagation, persistent worker installation or host-OS command is used.
- **Privilege Boundary Probe 1.0.1** reports the current exposure/denial state for Window Manager, Modules, PrivApp, Root, filesystem and desktop DOM.

## Root Console modes

The trusted base-image Root Console starts in **Kernel Root** mode under its signed system identity. The MD3 segmented switch selects whether a command is executed with the Root session or in **Sandbox** mode; it does not mint or revoke Kernel Root authority. Closing the window does not revoke the signed system package's Root authority. Before each Root command, Kernel validates the exact trusted Root Console session and authority. The command source is SHA-256 hashed and durably audited before a child Worker is spawned; completion or failure is audited afterward. If the pre-execution audit barrier cannot commit, the command is not run.

Root commands run in a Kernel-managed Dedicated Worker that is a direct child of the Root Console UI PID. Its CPU allocation is reserved from the parent's unallocated slice, so the command cannot add budget above its Root container. The Worker receives a bounded reverse RPC proxy for public Core modules; process/session management and Root Console internals are not exposed, and unmanaged nested Workers plus `importScripts` are disabled. Worker CPU scheduling is cooperative: a synchronous callback can overshoot its slice, while the next callback waits for the next CPU window; Promise continuations and engine microtasks are not fully observable. Root mode is privileged browser JavaScript, not an operating-system shell or hard real-time process.\n\nSandbox commands run in a disposable Worker hosted by a nested `sandbox="allow-scripts"` iframe with an opaque origin. The frame CSP blocks network connections, nested frames, remote resources, forms and navigation; no host Core object or host DOM reference is passed into the Worker. A bounded timer terminates the Worker after eight seconds. The browser does not expose a portable per-Worker memory quota, so memory exhaustion remains a browser-level test boundary.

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

    npm run build:apps
    # Output: prototype/packages/releases/com.baklava.permission-center-<version>.bap

The generated `.bap` is a standalone install package. It is intentionally not listed in `prototype/modules/system-image-packages.js`, so it is not installed during first boot; install it manually through System Installer. The signer hashes every package file except signature.sig, signs the canonical BAP payload with Ed25519, and writes the signature envelope. Never bundle the private key. This is a local development trust anchor, not a production publisher PKI.


### Red-Team Lab 1.2.1

The dashboard now has a safe local recovery renderer. If the system `ui.design` route fails or returns an unsupported semantic tree, the application retains its audit controls, findings, consent status and transcript instead of presenting a blank window. The recovery surface uses DOM text nodes only and preserves the same user-driven actions.

### Red-Team Lab 1.2.2

The dashboard keeps the full audit journal in a collapsible DOM panel owned by the sandboxed app. Only a short transcript preview, six bounded recent findings and bounded assessment details cross the ui.design Router boundary. The Red-Team semantic UI DTO stays within its route-specific 32 KiB budget; the general RTOS envelope defaults to 128 KiB. Long audit histories remain local to the app and do not cross the UI route.

### Red-Team Lab 1.2.5

The Worst-case report now separates blocked attacks, integrity checks, unavailable interfaces, inconclusive checks and unexpected access. Every blocked/integrity result includes a short explanation of the defense mechanism and the observed evidence. Root is assessed independently: the report distinguishes a returned proof token, an actual Kernel Root grant, a potentially exposed Root entrypoint, an incomplete Root probe and no Root acquisition in the executed test set. Ordinary FAIL results are not mislabeled as Root compromise.


## Kernel Stress Lab

`com.baklava.kernel-stress-lab` is a signed, ordinary sandboxed BAP for bounded Kernel stability tests:

- **While True** runs a cooperative busy loop in short CPU slices and yields to the iframe event loop so the Stop control remains responsive.
- **API Flood** runs bounded parallel calls to Router list/status, Process status and Cache status. It does not use external networking.
- **Permission Flood** creates at most four distinct `audio.out.speaker` pending scopes and repeats each request to verify that the Kernel reuses its existing request ID instead of growing the permission queue without bound. Resolve the visible prompts in the system Permissions app after the test.

The app hard-limits each run to 30 seconds and 40 API calls per second. It samples event-loop timer lag at 4 Hz, API p95 latency, Kernel-managed process memory and CPU-slice wall time. CSV/JSON exports include the raw bounded sample series and a final report. Memory is the Kernel's managed allocation accounting, not the complete JavaScript heap; CPU slice time and event-loop lag are browser-runtime measurements, not host OS CPU counters.

Build the installable package from the project root:

    npm run build:apps

Install the generated `prototype/packages/releases/com.baklava.kernel-stress-lab-<version>.bap` through System Installer using the default Quarantine profile (strict sandbox; the declared safe Router-read default is granted, while audio permission remains user-controlled). The package requests `system-api.dynarouter.read` and `audio.out.speaker`; the sound capability is used only by the permission-queue scenario and is not required for the other tests.

## Baklava Files 1.0.11 — full Root VFS editor and application inventory

`com.baklava.files` is a signed, user-installable BAP. Normal and Privileged sessions keep separate home/app-data consent and exact target scopes. It exposes the VFS root `/` and a read-only installed-app inventory through `core.apps.list({offset, limit})`. The ordinary `system.app-inventory.read` permission can be granted for real metadata or for one predefined mock dataset selected in the system permission prompt. Mock entries are read-only and never map to real filesystem paths.

**The package installs in the ordinary User distribution with the default Normal privilege level.** `files.system.read` and `files.system.write` remain privileged-only and are suppressed from the Normal profile's effective request set. `system.app-inventory.read` is an ordinary permission, so Files can request it without privilege elevation. The permission prompt lets the user choose the real installed-app list or a predefined mock dataset; it never grants app-management operations.

To browse the full mounted filesystem, select **Root** privilege level and the **Root** security profile, then confirm the Root warning. Kernel requires the exact Root install/runtime profile and live `system-api.root.console` + `files.system.write` grants; package placement alone never grants Root. In Root mode Files opens `/` directly and can enumerate `/users`, browse other users' home directories and all installed apps' `scoped/.../data` trees, and read/write/create/rename/delete VFS entries in ordinary system mounts, VDOM and process-scoped temporary/cache areas. It does not request separate `files.home.*` or `files.app.*` permissions in Root mode. Kernel rechecks the authenticated Root session on every operation; non-Root profiles retain the original independent consent and exact UID/app scopes. System-file operations are audited by Kernel.

The embedded editor supports UTF-8 text and editable HEX mode for binary files. Images/audio/video can still be previewed and opened in HEX for byte-level changes. Reads/writes use the 12 KiB transfer-handle API and support files up to the 16 MiB per-file VFS ceiling; the file body is never sent as one sandbox RPC. The editor is a private Activity embedded into the main preview pane and is not exported to other apps. Directory copy/delete limits are lifted for Root; other profiles retain bounded traversal. Symbolic links are not followed outside their owner namespace; cross-namespace copy refuses symlinks/FIFOs instead of dereferencing them. All VFS operations use Kernel `core.fs`; the app does not access browser storage or host filesystem APIs.

The Root boundary is the mounted VFS, not every internal object store: Kernel security records and the original publisher-signed BAP blobs remain in protected integrity-checked storage and are not raw writable VFS mounts. The installed package paths are nevertheless writable to a confirmed Root session through a Kernel-authenticated persistent copy-on-write overlay. Root edits, creates, deletes and file renames are visible to VFS reads and runtime package module/asset/locale loading; the original signed blobs stay unchanged. Local overrides do not rewrite the sealed package registry or grant metadata, and editing a projected `manifest.json` cannot change the installed package identity, privilege level or capabilities. App Manager inventory exposes the Root-modified state and local override count; System Installer marks the locally modified package separately from its signed base image. Uninstall atomically clears that package's overlay, while User/System distribution moves rekey and re-seal overlay records with the package under its new canonical VFS path. A new publisher-trusted release still requires building and signing a new BAP. Existing data/storage budgets (including per-user/app quotas) remain enforced independently of Root authorization.

The manifest also requests `ui.design`. The capability-gated sandbox bridge exposes system-owned `core.ux.openDialog/openPopup/updatePopup/closePopup` and semantic action/change/dismiss events. All prompts for file creation, rename, delete and replacement are rendered by the system Design service. Installed-app inventory is a separate read-only service and does not grant `system.app-manager` install/uninstall operations.

Build the standalone, publisher-signed release:

    npm run build:apps

For a one-off manual package, `prototype/tools/sign-bap.mjs` accepts a source directory and output archive path; the incremental builder is preferred for normal development.

The signed release is served below the deployment base at `prototype/packages/releases/com.baklava.files-1.0.11.bap` (for GitHub Pages this is `/Baklava/prototype/packages/releases/com.baklava.files-1.0.11.bap`). The ordinary repository descriptor points to 1.0.11 with the relative URL `../releases/com.baklava.files-1.0.11.bap`. In System Installer choose **Добавить пакет** and select that BAP. Choose the privilege level separately. Normal installation suppresses privileged-only requests. For full filesystem access choose **Root** privilege level and **Root** security profile and confirm the warning. Package updates do not silently auto-grant newly requested capabilities; confirm the profile and review new grants explicitly.

## Audio applications

- **Tone Player** (`com.baklava.tone-player`) is a regular installable BAP with a desktop icon. It requests the exact `audio.out.speaker` permission, generates bounded Float32 sample frames and sends them through the session-bound Kernel Router and the applied VisualGraph. It generates bounded Float32 sample frames and routes them through the Kernel-owned speaker path. App iframes also receive a mediated AudioContext facade (oscillator, gain and buffer-source nodes) plus a WAV-data Audio facade; their PCM frames are forwarded through the same authenticated Router route. The facade never exposes the browser's native audio destination.
- Audio Processing Nodes (com.baklava.audio-nodes) is a normal installable BAP 1.0.4 with `desktop: false` and no icon asset. Its background main Activity remains a screen-capable activity, demonstrating that `desktop` shortcut visibility and `activities[].screen` are independent. Its non-exported background screen Activity starts automatically in an off-screen inert host after installation and during boot. It returns its mount handshake immediately, then asynchronously requests system-api.dynarouter.node.register and registers six app-owned audio-processing templates after approval. Update/uninstall tears down the Activity and removes only its own registrations. It is not a system package or boot service.


Audio security boundary: Quarantine/Isolation/Elevated/Root/System profiles never remove the BAP iframe sandbox or CSP. Native AudioContext/media destinations, direct HTMLMediaElement playback, device capture, network transports, native file pickers and browser storage are unavailable to application code. The iframe's AudioContext and Audio globals are mediated compatibility facades; Workers have no audio globals. The Audio facade currently supports PCM WAV data URLs, and the Web Audio facade supports oscillator, gain and buffer-source nodes; unsupported node types fail closed. `audio.out.speaker` and `audio.fx.process` are distinct managed grants; only the Kernel can attach their Router providers. Applications cannot attach/replace those providers. Calls are rejected if the grant is absent or the applied graph is disconnected.

Audio Nodes 1.0.5 adds a dedicated audio.output Toolbox node. It sends Float32Array PCM to the Kernel-owned audio.out.speaker route; the consuming application must declare and receive the exact audio.out.speaker permission. DSP nodes continue to use audio.fx.process.

## UX background screens, FAB and Animation API

Use the UX layout API to place an Activity in an explicitly named slot. A background screen must be declared in its signed BAP manifest as `screen: true`, `background: true`, `exported: false`, `embeddable: true`, with `embeddableTo` allowing its own app ID. UX resolves the declaration before Activity Manager mounts the child process:

```js
const layout = await core.ux.createLayout({
  template: "single",
  slots: { content: null }
});
const background = await layout.embedBackgroundScreen("content", {
  appId: "com.example.editor",
  activityId: "preview-background",
  data: { documentId }
});
```

For a multi-screen workflow, register sibling Activities as a UX sequence. `active` mode mounts only the selected screen and releases the previous child; `all` mode keeps all declared Activities mounted in their slots. Screen changes remain inside the current parent Activity window:

```js
const screens = await core.ux.createScreenSequence({
  orientation: "horizontal",
  mode: "active",
  state: { activeScreen: "manager" },
  screens: [
    { id: "manager", type: "activity", intent: { appId: session.appId, activityId: "manager" } },
    { id: "store", type: "activity", intent: { appId: session.appId, activityId: "store" } },
    { id: "details", type: "activity", intent: {
      appId: session.appId, activityId: "details", data: { packageId: selectedPackageId }
    } }
  ]
});
await screens.setActiveScreen("details", { packageId: selectedPackageId });
const unsubscribe = screens.subscribe(state => updateNavigationState(state));
// Activity dispose: unsubscribe(); await screens.dispose();
```

UX validates and normalizes the sequence; Activity Manager owns each child process, typed intent, slot geometry, Back and cleanup. Design provides the screen transition physics profile, while Animation Service evaluates the transition values.

A FAB is a UX-owned surface. UX gets the motion profile from Design and registers geometry with the separate Animation Service:

```js
const fab = await core.ux.createFab({
  label: "Save",
  icon: "✓",
  onClick: () => saveDocument()
});
await fab.setBounds({ x: 24, y: 24, width: 56, height: 56 });
```

Applications can also register their own numeric animation variables. The Animation Service publishes process-scoped values on every active tick; the Design compositor attaches those values and the track metadata to RenderObject after Compositor Add and before Display Effects:

```js
const track = await core.animation.create({
  id: "save-button-motion",
  targetId: "save-button",
  from: { x: 24, y: 24, width: 56, height: 56, opacity: 0 },
  to: { x: 24, y: 12, width: 56, height: 56, opacity: 1 },
  physics: { stiffness: 280, damping: 30, mass: 1 }
});
const unsubscribe = core.animation.onFrame(frame => {
  const current = frame.tracks.find(item => item.id === track.id);
  if (current) updateSemanticState(current.values);
});
// Activity dispose: unsubscribe(); await core.animation.remove(track.id);
```

`update(id, {to})` retargets from the current position while preserving velocity. Persistent spring tracks run until they settle; Animation tracks and frame subscriptions are released with their Activity process. `core.animation` is a client facade only: timeline, physics and quotas live in the separately signed `com.system.animation` system app, not in Core.
