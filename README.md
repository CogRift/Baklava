# Baklava Micro-OS

Baklava is a browser-hosted micro-OS/runtime prototype. `prototype/` is the only active executable implementation; the retired standalone shell is not part of the project.

## Repository layout

```text
.
├── index.html          # permanent browser entrypoint; no generated HTML build
├── service-worker.js   # network-first static-module cache with offline fallback
├── docs/
│   ├── architecture/   # single canonical specification and API contract
│   ├── status/         # specification compliance and technical debt
│   └── development/    # runtime guide, changelog and app-development notes
├── prototype/          # single runnable runtime
│   ├── web/            # independent HTML fragments and browser assets
│   ├── runtime/        # module loader, bootstrapping and desktop shell entry modules
│   ├── modules/        # Kernel/API/Router/VDOM/UX implementation modules
│   ├── priv-app/       # privileged application and service sources
│   ├── test-apps/      # first-party ordinary application sources
│   ├── packages/       # signed BAP artifacts and package catalogues
│   │   ├── system/     # signed system base image
│   │   ├── releases/   # immutable signed ordinary-app releases
│   │   └── repository/ # repository catalogue
│   ├── tests/          # unit and integration tests
│   ├── tools/          # build, signing, verification and browser smoke tools
│   └── vendor/         # locally vendored runtime dependencies
├── package.json        # root developer command facade
└── README.md
```

## Source of truth

- [`docs/architecture/spec.md`](docs/architecture/spec.md) is the single canonical project specification. It contains the baseline architecture, all approved Phase 6 requirements and subsequent refinements; there is no second active SPEC file.
- [`docs/architecture/API.md`](docs/architecture/API.md) documents the prototype API surface.
- [`docs/status/SPEC-COMPLIANCE.md`](docs/status/SPEC-COMPLIANCE.md) records implementation status and verification evidence.
- [`docs/status/TECHNICAL_DEBT.md`](docs/status/TECHNICAL_DEBT.md) tracks known limitations and remaining work.
- [`docs/development/CHANGELOG.md`](docs/development/CHANGELOG.md) records changes and migration notes.

## Run

```sh
npm run dev
```

Or run `./run.sh` from `prototype/`. The server serves the permanent repository-root `/index.html` directly. That small document starts the classic loader, which derives the deployment base path from its own URL, registers the Service Worker inside that scope, and downloads the independent HTML fragments, CSS and local vendor/runtime modules from the same server. Missing module files are requested on demand; successful responses are cached for offline fallback. No HTML document is assembled or generated. Relative entrypoint URLs support both origin-root hosting and GitHub Pages project sites below paths such as `/Baklava/`. Signed system and user BAP packages and their catalogues are likewise resolved below `<deployment-base>/prototype/packages/`; catalogue links are relative to the catalogue document, never to the origin root. The server listens on HTTP port `8765` and HTTPS port `8766` by default; it is intended for trusted local-network development, not direct internet exposure.

See [`docs/development/runtime-guide.md`](docs/development/runtime-guide.md) for runtime details and browser verification requirements.

## Build and verify

The Ed25519 publisher private key must remain outside the repository at `~/.config/baklava/keys/dev-publisher-private.pem` (or be specified with `BAKLAVA_BAP_PRIVATE_KEY`). Keep it owner-only and never commit or bundle it.

```sh
npm run build:apps       # rebuild/sign changed ordinary apps
npm run build:system     # rebuild/sign system packages and update catalogues
npm run build            # run both stages and verify all signed BAP files
npm run verify:packages  # verify every release and system-package signature
npm run check            # JavaScript syntax checks
npm test                 # unit and integration suite
npm run verify           # syntax checks + tests + package verification
```

## Architectural constraints

Keep the Kernel, system services and applications in separate execution/security boundaries. Application packages remain signed `.bap` archives. No browser CDN dependencies or direct app-level network/hardware access are introduced. `prototype/` remains the only runtime; the root `index.html` is only a static transport/bootstrap document, not a second application shell.

Local certificates, private signing keys, runtime state, dependency folders, scratch artifacts and backup archives are excluded from Git. Backups belong outside the repository.
