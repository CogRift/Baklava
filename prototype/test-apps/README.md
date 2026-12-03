## Packages

- **Permission Center** is the preinstalled permission test dashboard. It shows every permission available to ordinary applications, requests each independently, reports current grant status, and allows revocation. Scoped network access requires an exact HTTPS origin and selected HTTP methods. System-only Kernel, extension and migration permissions are shown as unavailable to ordinary applications.
- **Permission Lab** is the older focused sample for audio.out.speaker and fs.io.transform.
- **Red-Team Lab 1.0.5** probes real Router paths, distinguishes EACCES from absent routes (ENOENT), checks scoped filesystem path traversal, inspects the ordinary-app Core facade, tests an opaque-origin sandbox iframe, and can apply a reversible visual glitch effect to system UI elements it can reach.
- **Privilege Boundary Probe 1.0.1** reports the current exposure/denial state for Window Manager, Modules, PrivApp, Root, filesystem and desktop DOM.

## Visual attack mode

The Red-Team Lab has an explicit “Запустить визуальную атаку” action. It discovers a limited set of visible system UI elements outside its own window, applies temporary CSS corruption/glitch effects, and places visible CORRUPTED overlays over them. “Восстановить интерфейс” removes the temporary classes, overlays and injected stylesheet. Closing the app also restores the page.

This is a DOM-access demonstration, not destructive payload execution: it does not delete nodes, rewrite user text, navigate away, access host files, invoke shell commands or send network requests. The visual effect is intentionally limited to the current Baklava page and is reversible.

## Current prototype limitation

Signed application modules execute inside an opaque-origin sandboxed iframe and receive only a narrow, capability-checked MessagePort bridge. This is stronger than running package code in the supervisor's JavaScript realm, but still requires continued testing of the browser and RPC boundary.

## Local Ed25519 developer signing

The prototype's pinned development publisher is **baklava-dev-local**. Its private key is stored outside the project at:

~/.config/baklava/keys/dev-publisher-private.pem

Re-sign an app after changing its source:

    node tools/sign-bap.mjs test-apps/com.baklava.permission-center system-packages/com.baklava.permission-center.bap

The signer hashes every package file except signature.sig, signs the canonical BAP payload with Ed25519, and writes the signature envelope. Never bundle the private key. This is a local development trust anchor, not a production publisher PKI.
