// WIN OS Installer — machine analysis + per-machine recommendations.
//
// Two parts:
//   analyze()    — measures this machine: OS, CPU, RAM, disk, Docker.
//   recommend(m) — pure function: turns measurements into a customized
//                  install plan (edition, profiles, on/off toggles,
//                  warnings). Pure on purpose: it is unit-tested with
//                  plain `node` and needs no Electron to verify.
//
// The rules are grounded in what the stack actually needs:
//   - ~10 GB free disk is the floor (images + volumes). Below it, refuse.
//   - < 4 GB RAM runs Core only; the full stack (Postgres, Redis, API,
//     forecasting, Copilot, Prometheus, Grafana) wants 8 GB+.
//   - All stack images publish amd64 + arm64, so ARM Macs need no special
//     build — only a note.
//   - WIN OS deploys as services on top of the host OS; nothing here
//     replaces the operating system. "Customized per machine" means the
//     deployment (edition, profiles, resources, package format), not a
//     different OS.
'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const INSTALL_DIR = path.join(os.homedir(), 'win-os');
const MIN_DISK_GB = 10;   // floor: images + volumes
const COMFY_DISK_GB = 20; // below this, Core only
const MIN_MEM_GB = 4;     // below this, Core only
const COMFY_MEM_GB = 8;   // the full stack wants this much

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15000, ...opts }, (err, stdout) => {
      resolve({ ok: !err, out: (stdout || '').trim() });
    });
  });
}

async function diskSpace(dir) {
  // Returns { freeGB, totalGB } for the drive holding `dir`, or nulls.
  // `dir` may not exist yet (the install folder is created by the
  // installer), so measure the nearest existing ancestor instead.
  try {
    let target = dir;
    while (!fs.existsSync(target)) {
      const parent = path.dirname(target);
      if (parent === target) break;
      target = parent;
    }
    if (process.platform === 'win32') {
      const drive = path.parse(dir).root.replace(/\\$/, '');
      const ps = `Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -eq '${drive}\\' } | Select-Object Free,Used | ConvertTo-Json`;
      const r = await run('powershell', ['-NoProfile', '-Command', ps]);
      if (!r.ok) return { freeGB: null, totalGB: null };
      const j = JSON.parse(r.out);
      const free = Number(j.Free);
      const total = free + Number(j.Used);
      return {
        freeGB: Number.isFinite(free) ? +(free / 1024 ** 3).toFixed(1) : null,
        totalGB: Number.isFinite(total) ? +(total / 1024 ** 3).toFixed(1) : null,
      };
    }
    // macOS + Linux: df -k <dir>
    const r = await run('df', ['-k', target]);
    if (!r.ok) return { freeGB: null, totalGB: null };
    const lines = r.out.split('\n').filter(Boolean);
    const fields = lines[lines.length - 1].trim().split(/\s+/);
    const totalKB = Number(fields[1]);
    const freeKB = Number(fields[3]);
    return {
      freeGB: Number.isFinite(freeKB) ? +(freeKB / 1024 ** 2).toFixed(1) : null,
      totalGB: Number.isFinite(totalKB) ? +(totalKB / 1024 ** 2).toFixed(1) : null,
    };
  } catch {
    return { freeGB: null, totalGB: null };
  }
}

async function wslStatus() {
  if (process.platform !== 'win32') return null;
  const r = await run('wsl', ['--status']);
  if (!r.ok) return { installed: false, defaultVersion: null };
  const m = r.out.match(/Default Version:\s*(\d+)/i);
  return { installed: true, defaultVersion: m ? Number(m[1]) : null };
}

/** Measure this machine. Never throws — unknowns come back null. */
async function analyze() {
  const [git, docker, compose, dockerInfo, disk, wsl] = await Promise.all([
    run('git', ['--version']),
    run('docker', ['--version']),
    run('docker', ['compose', 'version']),
    run('docker', ['info']),
    diskSpace(INSTALL_DIR),
    wslStatus(),
  ]);
  const cpus = os.cpus();
  return {
    platform: process.platform, // 'win32' | 'darwin' | 'linux'
    arch: process.arch,         // 'x64' | 'arm64' | ...
    osVersion: (() => { try { return os.version(); } catch { return os.release(); } })(),
    osRelease: os.release(),
    cpuModel: cpus.length ? cpus[0].model.trim() : 'unknown',
    cpuCores: cpus.length,
    totalMemGB: +(os.totalmem() / 1024 ** 3).toFixed(1),
    freeMemGB: +(os.freemem() / 1024 ** 3).toFixed(1),
    diskFreeGB: disk.freeGB,
    diskTotalGB: disk.totalGB,
    installDir: INSTALL_DIR,
    git: { present: git.ok, version: git.out || null },
    docker: { present: docker.ok, version: docker.out || null, daemonRunning: dockerInfo.ok },
    compose: { present: compose.ok, version: compose.out || null },
    wsl: wsl, // Windows only, else null
    installerFile: process.platform === 'win32' ? 'install-win-os.ps1' : 'install-win-os.sh',
  };
}

/**
 * Turn measurements into a customized install plan. Pure — no I/O.
 * Returns { ok, edition, profiles, toggles, warnings, notes } where
 * toggles map to the wizard's Customise-step switches and profiles map
 * to the Compose --profile flags the installer passes.
 */
function recommend(m) {
  const warnings = [];
  const notes = [];
  const toggles = {
    'Forecasting Engine': true,
    'AI Copilot': true,
    'Monitoring Stack': true,
    'Edge Bridge': false, // off unless the user picks the Edge edition
  };
  let edition = 'WIN OS Pro';
  let ok = true;
  let blocked = false;

  // --- disk: the hard floor -------------------------------------------------
  if (m.diskFreeGB === null) {
    warnings.push('Could not measure free disk space on this machine — the installer will re-check before downloading images.');
  } else if (m.diskFreeGB < MIN_DISK_GB) {
    ok = false;
    blocked = true;
    edition = 'WIN OS Core';
    toggles['Forecasting Engine'] = false;
    toggles['AI Copilot'] = false;
    toggles['Monitoring Stack'] = false;
    warnings.push(`Only ${m.diskFreeGB} GB free on this drive — WIN OS needs at least ${MIN_DISK_GB} GB for its images and data. Free space or pick another install location before installing.`);
  } else if (m.diskFreeGB < COMFY_DISK_GB) {
    edition = 'WIN OS Core';
    toggles['Forecasting Engine'] = false;
    toggles['AI Copilot'] = false;
    toggles['Monitoring Stack'] = false;
    warnings.push(`Only ${m.diskFreeGB} GB free — installing Core only. The full stack wants ${COMFY_DISK_GB} GB+ free.`);
  }

  // --- memory ---------------------------------------------------------------
  if (m.totalMemGB < MIN_MEM_GB) {
    edition = 'WIN OS Core';
    toggles['Forecasting Engine'] = false;
    toggles['AI Copilot'] = false;
    toggles['Monitoring Stack'] = false;
    warnings.push(`${m.totalMemGB} GB RAM is below the ${MIN_MEM_GB} GB the full stack wants — installing Core only (API + database).`);
  } else if (m.totalMemGB < COMFY_MEM_GB) {
    notes.push(`${m.totalMemGB} GB RAM — the full stack runs, but ${COMFY_MEM_GB} GB+ is recommended if you add the Edge profile later.`);
  }

  // --- architecture -----------------------------------------------------------
  if (m.arch === 'arm64') {
    notes.push('Apple Silicon / ARM64 detected — every WIN OS image publishes arm64 and amd64, so no special build is needed.');
  }

  // --- Docker -----------------------------------------------------------------
  if (!m.docker.present) {
    notes.push('Docker is not installed — the installer will install it for you.');
  } else if (!m.docker.daemonRunning) {
    notes.push('Docker is installed but its engine is not running — start Docker Desktop (Mac/Windows) or the Docker service (Linux) before installing, or let the installer try.');
  }
  if (!m.git.present) notes.push('Git is not installed — the installer will install it for you.');

  // --- Windows: WSL2 is the Docker backend ------------------------------------
  if (m.platform === 'win32' && m.wsl) {
    if (!m.wsl.installed) {
      warnings.push('WSL is not installed — Docker Desktop needs the WSL2 backend. The installer enables it; a reboot is usually required first.');
    } else if (m.wsl.defaultVersion !== 2) {
      warnings.push(`WSL default version is ${m.wsl.defaultVersion} — Docker Desktop needs WSL2. The installer sets it; a reboot may be required first.`);
    }
  }

  // --- profiles follow the toggles ----------------------------------------------
  const profiles = ['core'];
  if (toggles['Forecasting Engine'] || toggles['AI Copilot']) profiles.push('intelligence');
  if (toggles['Monitoring Stack']) profiles.push('monitoring');
  if (toggles['Edge Bridge']) profiles.push('edge');

  return { ok, blocked, edition, profiles, toggles, warnings, notes };
}

module.exports = { analyze, recommend, INSTALL_DIR, MIN_DISK_GB, COMFY_DISK_GB, MIN_MEM_GB, COMFY_MEM_GB };
