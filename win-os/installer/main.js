// WIN OS Installer — Electron main process.
//
// The wizard UI (renderer/index.html) is the web wizard, reused as-is.
// This process is the part a web page can never be: it runs the real
// auto-install scripts (resources/install-win-os.sh / .ps1) on the user's
// machine, with their explicit consent and through the operating system's
// own elevation prompts (UAC on Windows, PolicyKit/sudo on Linux;
// macOS needs no elevation for this install).
//
// Security model, in one paragraph: nothing runs without the user pressing
// "Run installer" in the wizard and confirming the consent dialog. The
// scripts are plain text, bundled next to this file, and the wizard links
// to them so the user can read every step first. Secrets are never
// collected here — .env is created from win-os/.env.example with
// development defaults, and the scripts warn the user to replace the
// placeholders before any production use.
'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const machine = require('./machine');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const INSTALL_DIR = path.join(os.homedir(), 'win-os');
const API_HEALTH_URL = 'http://127.0.0.1:8080/health/live';

let mainWindow = null;
let currentInstall = null; // { child, logPath, watcher } while an install runs

function scriptPath() {
  const name = isWin ? 'install-win-os.ps1' : 'install-win-os.sh';
  // Packaged app: resources live under process.resourcesPath. Dev: ./resources.
  const packaged = path.join(process.resourcesPath, 'resources', name);
  if (fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, 'resources', name);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    title: 'WIN OS Installer',
    backgroundColor: '#0e2a23',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // Smoke-test mode: `electron . --smoke-test` loads the window, checks
  // the native bridge is present, prints SMOKE OK and quits. Used by CI
  // and by headless verification (xvfb-run on Linux).
  if (process.argv.includes('--smoke-test')) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const hasBridge = await mainWindow.webContents.executeJavaScript(
          '!!window.winOS && typeof window.winOS.runInstaller === "function"'
        );
        // The native shim must have added the "Run installer now" button
        // to the install step, and the prereq check must answer.
        const hasRunButton = await mainWindow.webContents.executeJavaScript(
          '[...document.querySelectorAll("button")].some(b => b.textContent.includes("Run installer now"))'
        );
        const prereqs = await mainWindow.webContents.executeJavaScript(
          'window.winOS.checkPrereqs().then(r => JSON.stringify({ git: r.git.present, docker: r.docker.present, compose: r.compose.present }))'
        );
        // Machine analysis must return a recommendation for this host.
        const analysis = await mainWindow.webContents.executeJavaScript(
          'window.winOS.analyzeMachine().then(a => JSON.stringify({ edition: a.recommendation.edition, profiles: a.recommendation.profiles, diskFreeGB: a.machine.diskFreeGB }))'
        );
        // The machine panel is injected asynchronously after analysis —
        // give it a moment, then check it rendered with a recommendation.
        await new Promise((r) => setTimeout(r, 3000));
        const machinePanel = await mainWindow.webContents.executeJavaScript(
          '!!document.querySelector(".machine-panel") && document.querySelector(".machine-panel").textContent.includes("Recommended for this machine")'
        );
        // eslint-disable-next-line no-console
        console.log(`SMOKE ${hasBridge && hasRunButton && machinePanel ? 'OK' : 'FAIL'}: bridge=${hasBridge} runButton=${hasRunButton} prereqs=${prereqs} analysis=${analysis} machinePanel=${machinePanel}`);
        process.exit(hasBridge && hasRunButton && machinePanel ? 0 : 1);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('SMOKE FAIL:', err.message);
        process.exit(1);
      }
    });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function runCommand(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15000 }, (err, stdout) => {
      resolve({ ok: !err, out: (stdout || '').trim() });
    });
  });
}

async function commandExists(cmd) {
  if (isWin) {
    const r = await runCommand('where', [cmd]);
    return r.ok;
  }
  const r = await runCommand('command', ['-v', cmd]);
  return r.ok && r.out.length > 0;
}

// ---------------------------------------------------------------------------
// IPC: platform + prerequisites
// ---------------------------------------------------------------------------

ipcMain.handle('winos:get-platform', () => ({
  platform: process.platform, // 'win32' | 'darwin' | 'linux'
  arch: process.arch,
  homedir: os.homedir(),
  installDir: INSTALL_DIR,
  totalMemGB: +(os.totalmem() / 1024 ** 3).toFixed(1),
  freeMemGB: +(os.freemem() / 1024 ** 3).toFixed(1),
  cpus: os.cpus().length,
}));

ipcMain.handle('winos:check-prereqs', async () => {
  const [git, docker, compose] = await Promise.all([
    runCommand('git', ['--version']),
    runCommand('docker', ['--version']),
    runCommand('docker', ['compose', 'version']),
  ]);
  return {
    git: { present: git.ok, version: git.out },
    docker: { present: docker.ok, version: docker.out },
    compose: { present: compose.ok, version: compose.out },
  };
});

// Full machine analysis + the customized install plan for this machine.
ipcMain.handle('winos:analyze-machine', async () => {
  const m = await machine.analyze();
  return { machine: m, recommendation: machine.recommend(m) };
});

ipcMain.handle('winos:check-health', () => new Promise((resolve) => {
  const req = http.get(API_HEALTH_URL, { timeout: 5000 }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ ok: res.statusCode === 200, status: res.statusCode, body }));
  });
  req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, body: 'timeout' }); });
  req.on('error', (err) => resolve({ ok: false, status: 0, body: err.message }));
}));

ipcMain.handle('winos:open-install-dir', async () => {
  if (fs.existsSync(INSTALL_DIR)) {
    await shell.openPath(INSTALL_DIR);
    return true;
  }
  return false;
});

// ---------------------------------------------------------------------------
// IPC: run the real installer
// ---------------------------------------------------------------------------

function streamChild(child, done) {
  child.stdout.on('data', (d) => send('winos:install-log', { stream: 'stdout', text: d.toString() }));
  child.stderr.on('data', (d) => send('winos:install-log', { stream: 'stderr', text: d.toString() }));
  child.on('error', (err) => done(-1, `Failed to start installer: ${err.message}`));
  child.on('close', (code) => done(code === null ? -1 : code, null));
}

ipcMain.handle('winos:run-installer', async (_event, opts = {}) => {
  if (currentInstall) return { started: false, reason: 'An install is already running.' };

  // Profiles chosen in the wizard (Customise step). Only known profile
  // names reach the script, as WIN_OS_PROFILES. Defaults to core.
  const KNOWN = ['core', 'intelligence', 'monitoring', 'edge'];
  const profiles = Array.isArray(opts.profiles)
    ? opts.profiles.filter((p) => KNOWN.includes(p))
    : [];
  if (!profiles.includes('core')) profiles.unshift('core');
  const profilesEnv = profiles.join(' ');

  const script = scriptPath();
  if (!fs.existsSync(script)) {
    return { started: false, reason: `Installer script not found: ${script}` };
  }

  // 1. Consent — nothing runs without this. The dialog names exactly what
  //    will be installed, and the scripts are plain text the user can read
  //    from the wizard before pressing Run.
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Cancel', 'Run installer'],
    defaultId: 1,
    cancelId: 0,
    title: 'Install WIN OS?',
    message: 'Allow WIN OS Installer to set up WIN OS on this computer?',
    detail: 'It will install Git and Docker if they are missing, clone WIN OS '
      + `into ${INSTALL_DIR}, create its configuration, deploy WIN Core and `
      + 'verify the result. Steps that need administrator rights will ask '
      + 'through your operating system (UAC on Windows, a system password '
      + 'prompt on Mac/Linux) — the installer never bypasses that.',
  });
  if (response !== 1) return { started: false, reason: 'Cancelled by user.' };

  send('winos:install-log', { stream: 'stdout', text: `WIN OS Installer — running ${path.basename(script)} (profiles: ${profilesEnv})\n` });

  if (isWin) return runWindowsInstaller(script, profilesEnv);
  if (isMac) return runMacInstaller(script, profilesEnv);
  return runLinuxInstaller(script, profilesEnv);
});

function finishInstall(code, errorText) {
  currentInstall = null;
  send('winos:install-done', { code, error: errorText || null });
  return { started: true };
}

// --- Windows ---------------------------------------------------------------
// Runs elevated through UAC. The elevated process cannot stream its output
// back to this process directly, so it tees everything to a temp log file
// that we tail and forward to the wizard.
async function runWindowsInstaller(script, profilesEnv) {
  const logPath = path.join(os.tmpdir(), `win-os-install-${Date.now()}.log`);
  const isAdmin = (await runCommand('net', ['session'])).ok;

  // The profile list has to be set inside the (possibly elevated)
  // PowerShell session, since elevation starts a fresh environment.
  const envSet = `$env:WIN_OS_PROFILES='${profilesEnv}'; `;
  const psCommand = isAdmin
    ? `${envSet}& '${script}' *>&1 | Tee-Object -FilePath '${logPath}'`
    : `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-Command',"${envSet}& '${script}' *>&1 | Tee-Object -FilePath '${logPath}'" -Wait`;

  const launcher = spawn('powershell', ['-NoProfile', '-Command', psCommand], {
    windowsHide: true,
  });
  currentInstall = { child: launcher, logPath };

  // Tail the log file into the wizard.
  let offset = 0;
  const tailTimer = setInterval(() => {
    try {
      if (!fs.existsSync(logPath)) return;
      const buf = fs.readFileSync(logPath);
      if (buf.length > offset) {
        send('winos:install-log', { stream: 'stdout', text: buf.slice(offset).toString() });
        offset = buf.length;
      }
    } catch { /* log not ready yet */ }
  }, 400);

  launcher.on('error', (err) => {
    clearInterval(tailTimer);
    finishInstall(-1, `Failed to start installer: ${err.message}`);
  });
  launcher.on('close', (code) => {
    clearInterval(tailTimer);
    // Flush any remaining log output, then report.
    try {
      if (fs.existsSync(logPath)) {
        const buf = fs.readFileSync(logPath);
        if (buf.length > offset) {
          send('winos:install-log', { stream: 'stdout', text: buf.slice(offset).toString() });
        }
      }
    } catch { /* ignore */ }
    finishInstall(code === null ? -1 : code, null);
  });
  return { started: true, elevated: !isAdmin };
}

// --- macOS -----------------------------------------------------------------
// The macOS script needs no sudo (Homebrew installs Docker Desktop without
// it), so it runs directly with its output streamed. Docker Desktop still
// needs its first manual launch — the script tells the user and stops.
function runMacInstaller(script, profilesEnv) {
  const child = spawn('bash', [script], {
    env: { ...process.env, WIN_OS_PROFILES: profilesEnv },
  });
  currentInstall = { child };
  streamChild(child, (code, err) => finishInstall(code, err));
  return { started: true, elevated: false };
}

// --- Linux -----------------------------------------------------------------
// Docker's install path needs root. Prefer PolicyKit (graphical password
// prompt, output still streams). Fall back to a non-interactive sudo check,
// then to running the script in the user's terminal so sudo can ask for a
// password there.
async function runLinuxInstaller(script, profilesEnv) {
  const hasPkexec = await commandExists('pkexec');
  const hasDocker = (await runCommand('docker', ['--version'])).ok;

  if (hasDocker || !hasPkexec) {
    if (!hasDocker && !hasPkexec) {
      const sudoOk = (await runCommand('sudo', ['-n', 'true'])).ok;
      if (!sudoOk) {
        return runInTerminal(script, profilesEnv);
      }
    }
    const child = spawn('bash', [script], {
      env: { ...process.env, WIN_OS_PROFILES: profilesEnv },
    });
    currentInstall = { child };
    streamChild(child, (code, err) => finishInstall(code, err));
    return { started: true, elevated: false };
  }

  // pkexec scrubs the environment, so pass the profiles through env(1).
  const child = spawn('pkexec', ['env', `WIN_OS_PROFILES=${profilesEnv}`, 'bash', script], {
    env: { ...process.env },
  });
  currentInstall = { child };
  streamChild(child, (code, err) => finishInstall(code, err));
  return { started: true, elevated: true };
}

async function runInTerminal(script, profilesEnv) {
  // No graphical elevation available and sudo needs a password: hand the
  // script to the user's terminal emulator, where sudo can prompt normally.
  const runCmd = `WIN_OS_PROFILES='${profilesEnv}' bash ${script}`;
  const terminals = [
    ['x-terminal-emulator', ['-e', `${runCmd}; echo; read -p "Press Enter to close…"`]],
    ['gnome-terminal', ['--', 'bash', '-c', `${runCmd}; echo; read -p "Press Enter to close…"`]],
    ['konsole', ['-e', `${runCmd}; echo; read -p "Press Enter to close…"`]],
    ['xfce4-terminal', ['-e', `${runCmd}; echo; read -p "Press Enter to close…"`]],
    ['xterm', ['-e', `${runCmd}; echo; read -p "Press Enter to close…"`]],
  ];
  for (const [cmd, args] of terminals) {
    if (await commandExists(cmd)) {
      spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
      send('winos:install-log', {
        stream: 'stdout',
        text: `No graphical admin prompt is available, so the installer opened in ${cmd} — follow its prompts there (it will ask for your sudo password).\n`,
      });
      send('winos:install-done', { code: null, error: null, inTerminal: true });
      currentInstall = null;
      return { started: true, inTerminal: true };
    }
  }
  return {
    started: false,
    reason: 'Docker is missing and this machine has no graphical admin prompt (pkexec) or terminal emulator for the sudo password. Install Docker first (https://docs.docker.com/engine/install), then run this installer again.',
  };
}
