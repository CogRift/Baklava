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

The prototype may mock the Kernel, but the mock must enforce the public contracts being demonstrated. Priv-app patch-code and RTOS execution remain explicit fail-closed stubs.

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
Dynarouter exposes builtin path `ui.design`. The prototype uses a typed map path to permit parallel design branches; a line definition may be used where the pipeline is strictly 1-in/1-out. The semantic tree is routed into the rendering/WASM design engine.

### 28.3. MD3 handler
`com.system.md3` is a mutator on `ui.design`: it resolves semantic token references into generated MD3 theme tokens and styled VDOM metadata.

### 28.4. Effects
Additional handlers can be attached without coupling them to the MD3 handler. The map pipeline uses an explicit splitter; effects may run as independent mutator branches or as read-only observers according to their declared role and IO contract.

### 28.5. Fallback
Without a theme handler, the renderer displays the raw semantic tree for debugging. `com.system.bare` is the explicit raw fallback implementation.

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
