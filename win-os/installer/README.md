# WIN OS Installer — Electron app

The WIN OS setup wizard as a real desktop installer. The wizard UI is the
same one from the web (`renderer/index.html` — the exported wizard, plus a
small native shim). The difference is the backend: instead of downloading a
script for the user to run by hand, the app runs the real installer itself,
with the user's permission.

## What it does

1. **Analyzes this machine.** On launch the app measures the host —
   OS and version, CPU model and cores, total and free RAM, free disk
   space at the install location, Docker and Git presence, and (on
   Windows) the WSL version — then recommends the edition and software
   that fit: WIN OS Pro with forecasting, Copilot and monitoring on a
   healthy machine; Core only when RAM is under 4 GB or free disk under
   20 GB; and it refuses to start the install below 10 GB free, with a
   plain-language reason. The recommendation appears as a "Your machine"
   panel on the Customise step, pre-selects the edition and switches,
   and fills the drive bar with real numbers. The user can still change
   anything — the recommendation is a starting point, not a lock.
   The rules live in `machine.js` (`recommend()` is pure, so it is
   unit-tested with plain `node` and needs no Electron to verify).
2. **Asks first.** Pressing "Run installer now" opens a consent dialog that
   names exactly what will be installed. Nothing runs without that click.
3. **Installs the tools.** Runs the bundled auto-install script
   (`resources/install-win-os.sh` on Mac/Linux,
   `resources/install-win-os.ps1` on Windows): Git and Docker if missing,
   clone of `win-os/initial-platform`, `.env` from the example, preflight,
   WIN Core deploy, and the same 6-check verification CI runs. The
   profiles the user selected in the wizard reach the script through
   `WIN_OS_PROFILES` (e.g. `core intelligence monitoring`), so the
   install is customized to the machine — not just the UI. Running a
   script by hand installs Core only unless that variable is set.
4. **Elevates properly.** Steps needing admin rights go through the OS:
   UAC on Windows (the installer relaunches elevated), PolicyKit (`pkexec`)
   on Linux, and no elevation is needed on macOS (Homebrew handles Docker
   Desktop). If no graphical prompt exists on Linux, the installer opens in
   the user's terminal so `sudo` can ask for a password there.
5. **Streams the log.** Installer output appears live in the wizard's log,
   and the finish step checks `http://127.0.0.1:8080/health/live`.

WIN OS deploys as services on top of the host operating system; the
installer never replaces the OS. "Customized per machine" means the
deployment (edition, profiles, resources) and the native package
format (.exe / .dmg / .AppImage), not a different operating system.
A bootable OS image is a separate project — see
`win-os/os-image/` for the profile notes.

The scripts are plain text, bundled in `resources/` and linked from the
wizard — read them before running. No secrets are collected: `.env` is
created from `win-os/.env.example` with development defaults, and the
scripts warn the user to replace the placeholders before production use.

## Run it (development)

```bash
cd win-os/installer
npm install
npm start
```

Smoke test (loads the window headless and checks the native bridge):

```bash
npm run smoke            # on Linux: xvfb-run -a npm run smoke
```

## Build distributables

```bash
npm run dist:linux   # .AppImage + .deb  (build on Linux)
npm run dist:mac     # .dmg             (build on macOS)
npm run dist:win     # NSIS .exe        (build on Windows)
```

Build each distributable on its own OS — `.dmg` requires macOS and the
Windows installer requires Windows (or Wine). The natural place to build
all three on every release is CI: `win-os/ci/win-os-installer-ci.yml`
(builds on ubuntu-24.04, windows-2025 and macos-15, smoke-tests each
one, uploads the three installers as artifacts). That file is
copy-ready; Stephen pastes it into `.github/workflows/` by hand, since
the GitHub App cannot write that directory.

VM quirk: an AppImage extracts ~500 MB into `/tmp` at launch. This
VM's `/tmp` is a 512 MB tmpfs, so a leftover manual extraction starves
the next launch (the binary then fails silently). Keep `/tmp` clear of
old `appimage_extracted_*` / `squashfs-root` directories before running
a packaged build here.

## Code signing (before public distribution)

Unsigned installers trigger SmartScreen (Windows) and Gatekeeper (macOS)
warnings. Signing needs a certificate — Apple Developer Program ($99/yr)
for macOS, a code-signing certificate (a few hundred $/yr) for Windows —
which is a purchase decision for Stephen, not something to buy silently.
Until then, distribute unsigned and tell users to expect the warning, or
sign in CI once certificates exist. See `electron-builder.yml` for where
the signing configuration goes (`mac.identity`, `win.certificateFile`).

## Layout

```
win-os/installer/
  package.json            Electron + electron-builder, npm scripts
  electron-builder.yml    per-OS distributable targets + the explicit
                          `files` list (see the packaging note below)
  main.js                 window, IPC, consent dialog, elevation, log streaming
  machine.js              machine analysis + per-machine recommendations
  preload.js              the only bridge the wizard gets (no generic exec)
  renderer/index.html     the wizard UI + a native shim (no-op on the web)
  resources/              the real installer scripts, byte-identical to the
                          copies in the WIN OS goal files
```

## Packaging note (a trap)

electron-builder's default file set only auto-discovers `main.js`,
`preload.js`, `renderer/` and `resources/` — a new top-level module
is silently left out of the package and the app crashes at startup
with `Cannot find module`. That is what happened to `machine.js`:
the dev run passed, the packaged AppImage died. Every file the app
needs is therefore listed explicitly in `electron-builder.yml`
(`files:`). **If you add another module, add it to that list, then
re-verify the packaged app — never the dev run alone.**

## Security notes

- `preload.js` exposes exactly six calls; there is no generic "run a
  command" channel, so a compromised renderer cannot execute arbitrary
  code on the machine.
- `contextIsolation` and `sandbox` are on; `nodeIntegration` is off.
- The main process only ever executes the two bundled scripts — never
  anything downloaded at runtime, never a URL.
