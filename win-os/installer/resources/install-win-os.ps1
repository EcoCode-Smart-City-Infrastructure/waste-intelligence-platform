# WIN OS Auto Installer — Windows (PowerShell)
# Installs everything WIN OS needs and deploys WIN Core on this machine.
#
# What it does:
#   1. Checks for Git, Docker Desktop (WSL2 backend) and the Compose plugin
#      (installs them via winget if missing)
#   2. Clones the WIN OS branch of waste-intelligence-platform
#   3. Creates .env from win-os/.env.example (dev defaults — replace the
#      secrets before any production use)
#   4. Runs the shipped PowerShell preflight checks, then deploys WIN Core
#   5. Runs verify-deployment.ps1 (the same 6 checks CI runs)
#
# Profiles: $env:WIN_OS_PROFILES controls which Compose profiles are
# deployed (space-separated, default "core"). The Electron installer sets
# it from the machine analysis (e.g. "core intelligence monitoring");
# running the script by hand installs Core only unless you set it, e.g.:
#   $env:WIN_OS_PROFILES="core intelligence monitoring"; .\install-win-os.ps1
#
# Usage (run PowerShell as Administrator the first time):
#   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
#   .\install-win-os.ps1
#   .\install-win-os.ps1 -InstallDir C:\win-os
#
# Notes: Docker Desktop needs the WSL2 backend (this script enables WSL2;
# a reboot may be required — it will say so). Ansible control nodes are not
# supported on Windows; run Ansible from inside WSL2 if you need it.
# This script never stores or prints any secret. Nothing here is sent
# anywhere; all installs come from winget's official sources. Review it
# before running — it is yours to read.
param(
    [string]$InstallDir = "$env:USERPROFILE\win-os"
)

$ErrorActionPreference = 'Stop'
$Repo   = 'https://github.com/EcoCode-Smart-City-Infrastructure/waste-intelligence-platform.git'
$Branch = 'win-os/initial-platform'
$Profiles = if ($env:WIN_OS_PROFILES) { $env:WIN_OS_PROFILES } else { 'core' }

function Say  { param([string]$m) Write-Host "`n==> $m" -ForegroundColor Cyan }
function Ok   { param([string]$m) Write-Host "    [ok] $m" -ForegroundColor Green }
function Warn { param([string]$m) Write-Host "    [!] $m" -ForegroundColor Yellow }
function Die  { param([string]$m) Write-Host "`n[ERROR] $m" -ForegroundColor Red; exit 1 }

Say 'WIN OS Auto Installer — Windows'
Write-Host "This will install Git and Docker Desktop (if missing), clone WIN OS into"
Write-Host "  $InstallDir"
Write-Host 'and deploy WIN Core there. Press Enter to continue, or Ctrl-C to stop.'
Read-Host | Out-Null

# --- winget ----------------------------------------------------------------
if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Die 'winget is required (Windows 10 1809+ / Windows 11 with App Installer). Install "App Installer" from the Microsoft Store, then re-run this script.'
}
Ok 'winget found.'

# --- WSL2 (required backend for Docker Desktop) ---------------------------
$wsl = (wsl --status 2>$null) -join "`n"
if ($wsl -notmatch 'Default Version: 2') {
    Say 'Enabling WSL2 (required by Docker Desktop)…'
    wsl --install --no-distribution
    Warn 'WSL2 was enabled. A reboot is usually required before Docker Desktop'
    Warn 'can start. Reboot, then re-run this script.'
    Die 'WSL2 needs a reboot first.'
}
Ok 'WSL2 is the default version.'

# --- Git -------------------------------------------------------------------
if (Get-Command git -ErrorAction SilentlyContinue) { Ok "Git found: $(git --version)" }
else {
    Say 'Installing Git via winget…'
    winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements
    $env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Die 'Git installed but is not on PATH yet. Close this window, open a new PowerShell, and re-run the script.' }
    Ok 'Git installed.'
}

# --- Docker Desktop --------------------------------------------------------
if ((Get-Command docker -ErrorAction SilentlyContinue) -and (docker compose version 2>$null)) {
    Ok "Docker + Compose found: $(docker --version)"
} else {
    Say 'Installing Docker Desktop via winget…'
    winget install --id Docker.DockerDesktop -e --accept-source-agreements --accept-package-agreements
    Warn 'Docker Desktop is installed. Launch it once and wait until it says'
    Warn '"Engine running", then re-run this script.'
    Start-Process 'C:\Program Files\Docker\Docker\Docker Desktop.exe' -ErrorAction SilentlyContinue
    Die 'Docker Desktop needs its first launch. Start it, wait until it is running, then run this script again.'
}

# --- Wait for the Docker daemon -------------------------------------------
Say 'Waiting for the Docker daemon…'
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
    if (docker info 2>$null) { $ready = $true; break }
    Start-Sleep -Seconds 2
}
if (-not $ready) { Die 'Docker is installed but its daemon is not running. Start Docker Desktop and re-run this script.' }
Ok 'Docker daemon is running.'

# --- Clone WIN OS ----------------------------------------------------------
if (Test-Path "$InstallDir\.git") {
    Say "WIN OS checkout already exists at $InstallDir — updating it."
    git -C $InstallDir fetch origin $Branch
    git -C $InstallDir checkout $Branch
    git -C $InstallDir pull --ff-only origin $Branch
} else {
    Say "Cloning WIN OS ($Branch)…"
    git clone --branch $Branch --depth 1 $Repo $InstallDir
}
Set-Location $InstallDir

# --- Configure -------------------------------------------------------------
if (-not (Test-Path .env)) {
    Copy-Item win-os\.env.example .env
    Ok 'Created .env from win-os/.env.example (development defaults).'
    Warn 'For anything beyond a local install, edit .env and replace every'
    Warn 'placeholder secret before continuing.'
} else {
    Ok '.env already exists — leaving it untouched.'
}

# --- Preflight + deploy ----------------------------------------------------
Say 'Running preflight checks…'
& .\win-os\infrastructure\deployment\preflight.ps1
Ok 'Preflight passed.'

Say "Deploying WIN OS (profiles: $Profiles — this builds the images, first run takes a few minutes)…"
$profileArgs = @()
foreach ($p in ($Profiles -split '\s+' | Where-Object { $_ })) { $profileArgs += '--profile'; $profileArgs += $p }
# Both files: compose.yaml defines every service; compose.prod.yaml is the
# production overlay (localhost-only API port, production environment).
docker compose @profileArgs -f win-os/compose.yaml -f win-os/compose.prod.yaml up -d --build

Say 'Verifying the deployment…'
& .\win-os\infrastructure\deployment\verify-deployment.ps1

Say 'WIN OS is installed and verified.'
Write-Host ''
Write-Host "  Profiles:    $Profiles"
Write-Host '  API health:  http://127.0.0.1:8080/health/live'
Write-Host '  API docs:    http://127.0.0.1:8080/docs'
Write-Host "  Install dir: $InstallDir"
Write-Host ''
Write-Host "More profiles later (run from $InstallDir):"
Write-Host '  $env:WIN_OS_PROFILES="core intelligence monitoring"; .\install-win-os.ps1'
Write-Host 'Stop everything:'
Write-Host '  docker compose --profile core --profile intelligence --profile edge --profile monitoring -f win-os/compose.yaml -f win-os/compose.prod.yaml down'
