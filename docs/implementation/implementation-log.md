# WIN OS implementation log

## 2026-11-09 - win-os/initial-platform created

- Inspected the repository (all branches). Found the prior WIN work:
  Phase 1 (architecture docs, modular PostGIS DDL 01-05, Makefile) already
  merged into `init/repository-scaffold` @ 0b2dc67, and Phase 2 (reproducible
  dev environment: production/dev Compose, expanded .env.example, backup,
  Prometheus/Mosquitto config, health checks, seed/setup scripts) on
  `vibe/win-os-master-engineering-69eeb0` @ e74b33a.
- Created dedicated branch `win-os/initial-platform` from e74b33a via the
  GitHub connector (ref verified at that SHA). No existing work deleted.
- Added the `win-os/` tree: FastAPI modular-monolith API (/api/v1: assets,
  facilities, collections with idempotency, nearest-neighbour route planning
  labelled planned/derived, CSV ingestion with quarantine + idempotent
  replay, linear-trend forecast baseline with model metadata, z-score
  anomaly flags, Copilot provider status + deterministic metric summary,
  Control Center system status), RBAC (7 roles) + tenant isolation, audit
  log, correlation IDs, liveness/readiness health.
- Added profiled Compose (core/intelligence/edge/monitoring) + production
  overlay, .env.example (placeholders only), WIN Makefile, Ubuntu preflight.
- Added Alembic migration 0001 (PostGIS core schema), event contracts v1,
  source registry with explicit non-claims, data-status vocabulary.
- Added Ansible roles (validate/docker/deploy, confirmed-host guard, SSH and
  firewall changes opt-in/off by default), cloud-init profile, backup/restore
  docs + restore-check script, monitoring scrape config, MQTT config.
- Added docs: ADR-011, Ubuntu 24.04 deployment guide, runbooks, API guide,
  SECURITY.md, copy-ready CI workflow.
- Tests: 18 pytest tests - all passing locally (SQLite-backed). Defects found
  and fixed during testing: in-batch ingestion duplicates (missing flush),
  and two test-data/permission corrections (route planning is an
  operations-manager action; anomaly threshold made explicit).
- Not executed here (no Docker/Postgres/Ubuntu host in this environment):
  Compose startup, Alembic against live PostGIS, Ansible against a real
  host, restore test. Each is scripted and listed as the next verification
  step - none is claimed done.

## 2026-11-10 - v0.2: all remaining phases built out (win-os/initial-platform)

- Phase 6 (operations): vehicles/fleets, waste streams, recovery pathways
  (references validated; unknown diversion stays unavailable), environmental
  accounting (WIN-ENV-ACCT-1.0, formula stored per record, totals separated
  by data_status), data-quality summary endpoint.
- Phase 9 (edge/simulation): device registry, telemetry batch ingestion with
  store-and-forward idempotency, MQTT bridge with SQLite offline buffer,
  diversion scenarios labelled simulated and excluded from env totals.
- Phase 4/8: win-api-client.js for the existing web app (honest unavailable
  states, no silent demo fallback), Control Center /system/jobs, seed tool
  (refuses production), verify-deployment.sh.
- Phase 10 (hardening): security headers, per-key rate limiting (429),
  systemd unit, nginx TLS proxy template, WIN backup script
  (pg_dump + sha256 + retention guard).
- Migrations: 0002 (operations/edge tables), 0003 (PostGIS geom sync
  trigger - added after field verification showed geom stayed NULL).

### Verification actually executed on an Ubuntu 24.04 host (this environment)
- pytest: 30/30 passing (SQLite-backed suites v0.1 + v0.2 + edge buffer).
- PostgreSQL 16.15 + PostGIS 3.4 (apt-installed): Alembic upgrade head
  applied 0001-0003; 17 application tables; GiST geom indexes present;
  geom trigger verified (insert with lat/lon produced POINT geometry);
  PostGIS proximity query returned correct distance.
- WIN API run against that Postgres: verify-deployment.sh 6/6 PASS.
- Backup/restore: backup-win-os.sh produced a checksummed dump; pg_restore
  into a second database restored all rows (one cosmetic pg_restore comment
  warning about extension ownership). Restore test: PASSED.
- Compose: `docker compose config` validated for all four profiles. Docker
  daemon was started in the sandbox, but image pulls from Docker Hub timed
  out (sandbox network), so a full `compose up` remains unverified here.
- Ansible: syntax check passed; check-mode run against localhost (real
  Ubuntu 24.04) passed validation assertions and found two real role bugs,
  both fixed (invalid get_url 'creates' parameter; systemd-timesyncd now
  installed by the role before the service task, with a live-systemd guard).

## 2026-11-10 - CI run #1 failure diagnosed and fixed

- Stephen installed .github/workflows/win-os-ci.yml (verified on branch,
  content exact). His commits did not trigger a run (path filter win-os/**
  does not match .github/**); a README commit under win-os/ triggered run #1.
- Run #1 FAILED at the Compose validation step. Reproduced locally two ways:
  (1) v0.2's edge-bridge added a required variable WIN_EDGE_API_KEY that
  .env.example did not provide; (2) deeper: with `-f win-os/compose.yaml`,
  Compose resolves the project .env as win-os/.env, so the root .env the CI
  step creates was never read - every required variable failed.
- Fixes (no workflow change required): edge-bridge key relaxed to a default
  (the bridge itself exits clearly without a key); postgres/API-keys/Grafana
  required interpolations replaced with documented dev defaults, moving the
  fail-fast guarantee to the layers that actually run on deploy paths -
  preflight.sh (rejects placeholder secrets) and the API's production
  validation (refuses empty keys / SQLite). Copy-ready workflow updated to
  v2 (--env-file) for correctness; Makefile now passes --env-file too.

## 2026-11-20 - deploy-verify run #2 failure diagnosed and fixed

- Run #2 (44833355383, 49s) failed at the Alembic step, 1s in:
  sqlalchemy DuplicateTable: relation "organizations" already exists.
  Build (36s) and API readiness (5s) passed, so the v3 in-compose
  connection fix worked; the failure was a schema-ownership conflict:
  create_app() called create_tables() on every boot, so the API created
  the tables first and Alembic (no version row recorded) re-ran 0001.
- Fix: db.create_tables() now runs only for SQLite or when
  WIN_DB_AUTO_CREATE=1; against Postgres it skips and Alembic owns the
  schema, as the docstring always claimed. Verified: 30/30 pytest, and a
  direct check that a Postgres URL skips DDL while SQLite still creates.
- No workflow re-paste needed for run #3 (the fix is app code, not the
  workflow file); sentinel bumped to run 3.
- Run #3 (1m 9s) failed at 'Seed + smoke the v0.2 surface', 0s in:
  ModuleNotFoundError: No module named 'httpx'. The seed script runs on
  the bare runner host, which has no third-party packages. This validated
  the run #2 fix: build+up, API readiness, migrations and verify-
  deployment all passed. Fix: seed_win_os.py rewritten to stdlib urllib
  only (commit 6d52da6); the file forbids reintroducing a third-party
  HTTP dependency there.
- Run #4 (44839151565, 1m 1s) failed at 'Start intelligence + monitoring
  + edge profiles': Docker builds for forecasting and copilot failed with
  "/services/forecasting/requirements.txt": not found and
  "/copilot_service": not found / "/.env.example": not found. Everything
  before it passed: core build, readiness, Alembic, verify-deployment,
  seed + smoke, backup/restore. Root cause: both Dockerfiles assume a
  repo-root build context (the legacy root docker-compose.yml builds them
  with context: .), while win-os/compose.yaml used the service directories
  as contexts. A repo-root context is wrong for copilot: its builder
  would install the repo-root requirements.txt (the MCP server's, with
  flask/mcp) instead of copilot_service/requirements.txt, leaving
  pydantic-settings and python-dateutil missing at runtime.
- Fix: WIN OS variants of both Dockerfiles, originals untouched -
  services/forecasting/Dockerfile.win-os and
  copilot_service/Dockerfile.win-os (context-relative COPYs; copilot
  copies the package from the context root and drops the .env.example
  copy, since config comes from the Compose environment). Compose now
  pins dockerfile: Dockerfile.win-os for both services. No workflow
  re-paste needed for run #5 (the fix is app code + compose, not the
  workflow file); sentinel bumped to run 5.
- 2026-12-01: Electron installer app added at win-os/installer/ (Stephen
  asked for a wizard that installs natively, not just a web preview).
  The wizard UI is reused as the renderer; main.js runs the bundled
  auto-install scripts (resources/install-win-os.sh/.ps1, byte-identical
  to the goal files) after a consent dialog, with elevation through the
  OS (UAC relaunch on Windows, pkexec on Linux, none needed on macOS),
  and streams the log into the wizard. preload.js exposes only six named
  calls — no generic exec channel. Verified in this VM: npm install OK,
  headless smoke test passes (bridge present, "Run installer now" button
  wired, prereq check answers git present / docker absent), and the
  packaged Linux AppImage (108 MB) passes the same smoke test. Windows
  (.exe) and macOS (.dmg) distributables must be built on their own OS
  (or in win-os-xplat-ci); code signing is an unpaid decision for
  Stephen (Apple $99/yr, Windows cert a few hundred $/yr) — unsigned
  builds will show SmartScreen/Gatekeeper warnings.
- 2026-12-01: Installer optimized for per-machine customization (Stephen:
  analyze the machine and install a customized build per device, with
  the .exe/.dmg built dynamically in cross-platform CI). New
  win-os/installer/machine.js measures the host (OS, CPU, RAM, disk,
  Docker/Git, WSL on Windows) and recommends edition + Compose profiles
  (Pro + intelligence + monitoring on a healthy machine; Core only under
  4 GB RAM or 20 GB free disk; install refused under 10 GB free, with a
  plain-language reason); recommend() is pure and unit-tested with plain
  node across 7 machine shapes. The wizard's Customise step now shows a
  "Your machine" panel with real numbers, pre-selects the recommendation
  (user can still change anything), and passes the chosen profiles to the
  installer via WIN_OS_PROFILES — both scripts now deploy with
  `-f compose.yaml -f compose.prod.yaml` and the chosen --profile flags
  (previously prod overlay only, which defines just postgres+api).
  electron-builder.yml now names artifacts per OS/arch
  (WIN-OS-Installer-<ver>-<os>-<arch>). New copy-ready CI workflow
  win-os/ci/win-os-installer-ci.yml builds + smoke-tests the installer on
  ubuntu-24.04, windows-2025, macos-15 and uploads the three artifacts
  (Stephen pastes it into .github/workflows/ by hand; App cannot write
  there). TRAP FOUND: electron-builder's default file set silently
  excludes new top-level modules — machine.js was missing from the
  packaged AppImage (dev run passed, packaged app died with "Cannot
  find module"); fixed by an explicit `files:` list, and the packaged
  AppImage now passes the same smoke test. Second trap: this VM's /tmp
  is a 512 MB tmpfs and an AppImage extracts ~500 MB there — a leftover
  extraction starves the next launch; keep /tmp clear. Verified: dev
  smoke + packaged AppImage smoke both OK (bridge, Run button, prereqs,
  analysis, machine panel). Windows/macOS distributables and code
  signing still to do (signing is a purchase decision for Stephen).
