# Baklava Micro-OS

Baklava is a browser-hosted micro-OS/runtime prototype. The active implementation is maintained in `prototype/`; the retired standalone shell is not part of the executable project.

## Repository map

- `spec.md` — canonical project specification and source of truth.
- `SPEC.md` — approved Phase 6 architecture addendum.
- `SPEC-COMPLIANCE.md` — implementation status and verification evidence.
- `prototype/` — the only active runnable runtime.
  - `modules/` — Kernel-facing services, Router, VDOM, APIs and runtime modules.
  - `priv-app/` — privileged system application/service sources.
  - `system-packages/` — signed system base-image `.bap` packages and index.
  - `test-apps/` — ordinary app sources and manifests.
  - `releases/` — immutable, publisher-signed app releases.
  - `repository/` — app/system package catalogue exposed by the development server.
  - `tests/` — unit and integration tests.
  - `tools/` — package builders, signature verification and browser smoke tests.
  - `vendor/` — locally vendored dependencies; no runtime CDN dependency.

## Run

```sh
npm run dev
```

Or run `./run.sh` from `prototype/`. The development server listens on HTTP port `8765` and HTTPS port `8766` by default. It is intended for trusted local-network development, not direct internet exposure.

## Build and sign packages

The publisher's Ed25519 private key must be available outside the repository at:

```text
~/.config/baklava/keys/dev-publisher-private.pem
```

Set `BAKLAVA_BAP_PRIVATE_KEY` to use another key path. Keep the key private (mode `0600`) and never commit or bundle it.

```sh
npm run build:apps       # rebuild/sign changed ordinary apps from prototype/test-apps
npm run build:system     # rebuild/sign system packages and regenerate both indexes
npm run build            # run both stages
npm run verify:packages  # verify every release and system-package Ed25519 signature
```

The app builder compares source files with the current signed release. Unchanged apps are skipped. When source content changes while the current version already exists, the builder increments the patch version in that app's `manifest.json`, creates a new immutable `.bap` release and verifies its signature. It never silently overwrites a different package published under an existing version. Major/minor changes can be set explicitly in the manifest before building. System-package versions are controlled by `prototype/modules/system-package-manifests.js`; changed system payloads are rebuilt in place as part of the signed base image.

The system builder writes files atomically and leaves byte-identical package archives and unchanged indexes untouched. `repository/index.json` is regenerated from the signed app releases and system packages.

## Verify

```sh
npm run check
npm test
npm run verify
```

Browser smoke tests are available with `npm run verify:browser`; they require the browser session described in `prototype/README.md`.

## Project rules

The implementation must follow `spec.md` and the Phase 6 additions in `SPEC.md`. Keep the Kernel, app services and applications in their separate execution/security boundaries. Application packages remain `.bap` archives. No browser CDN or direct app-level network/hardware access is introduced.

The repository intentionally excludes local certificates, private signing keys, runtime state, dependency folders, scratch artifacts and backup archives. Backups belong outside the repository; signed BAP releases are versioned project assets and remain in Git.
