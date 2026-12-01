# WIN OS Installer — Electron app

The WIN OS setup wizard as a real desktop installer. The wizard UI is the
same one from the web (`renderer/index.html` — the exported wizard, plus a
small native shim). The difference is the backend: instead of downloading a
script for the user to run by hand, the app runs the real installer itself,
with the user's permission.

## What it does

1. **Asks first.** Pressing "Run installer now" opens a consent dialog that
   names exactly what will be installed. Nothing runs without that click.
2. **Installs the tools.** Runs the bundled auto-install script
   (`resources/install-win-os.sh` on Mac/Linux,
   `resources/install-win-os.ps1` on Windows): Git and Docker if missing,
   clone of `win-os/initial-platform`, `.env` from the example, preflight,
   WIN Core deploy, and the same 6-check verification CI runs.
3. **Elevates properly.** Steps needing admin rights go through the OS:
   UAC on Windows (the installer relaunches elevated), PolicyKit (`pkexec`)
   on Linux, and no elevation is needed on macOS (Homebrew handles Docker
   Desktop). If no graphical prompt exists on Linux, the installer opens in
   the user's terminal so `sudo` can ask for a password there.
4. **Streams the log.** Installer output appears live in the wizard's log,
   and the finish step checks `http://127.0.0.1:8080/health/live`.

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
all three on every release is CI: the repo's `win-os-xplat-ci` workflow
already runs on Ubuntu, Windows and macOS.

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
  electron-builder.yml    per-OS distributable targets
  main.js                 window, IPC, consent dialog, elevation, log streaming
  preload.js              the only bridge the wizard gets (no generic exec)
  renderer/index.html     the wizard UI + a native shim (no-op on the web)
  resources/              the real installer scripts, byte-identical to the
                          copies in the WIN OS goal files
```

## Security notes

- `preload.js` exposes exactly six calls; there is no generic "run a
  command" channel, so a compromised renderer cannot execute arbitrary
  code on the machine.
- `contextIsolation` and `sandbox` are on; `nodeIntegration` is off.
- The main process only ever executes the two bundled scripts — never
  anything downloaded at runtime, never a URL.
