#!/usr/bin/env bash
# WIN OS Auto Installer — macOS and Linux
# Installs everything WIN OS needs and deploys WIN Core on this machine.
#
# What it does:
#   1. Checks for Git, Docker and the Compose plugin (installs them if missing)
#   2. Clones the WIN OS branch of waste-intelligence-platform
#   3. Creates .env from win-os/.env.example (dev defaults — replace the
#      secrets before any production use)
#   4. Runs the shipped preflight checks, then deploys WIN Core
#   5. Runs verify-deployment.sh (the same 6 checks CI runs)
#
# Profiles: WIN_OS_PROFILES controls which Compose profiles are deployed
# (space-separated, default "core"). The Electron installer sets it from
# the machine analysis (e.g. "core intelligence monitoring"); running the
# script by hand installs Core only unless you set it, e.g.:
#   WIN_OS_PROFILES="core intelligence monitoring" bash install-win-os.sh
#
# Usage:
#   bash install-win-os.sh            # installs into ~/win-os
#   bash install-win-os.sh /opt/win-os
#
# Requirements: macOS 12+ (Homebrew) or a Debian/Ubuntu/Fedora/RHEL-based
# Linux with sudo. Docker Desktop must be started once by hand on macOS
# after install (the script waits for the daemon and tells you how).
# This script never stores or prints any secret. Nothing here is sent
# anywhere; all installs come from the official Docker/Homebrew/apt/dnf
# sources. Review it before running — it is yours to read.
set -euo pipefail

REPO="https://github.com/EcoCode-Smart-City-Infrastructure/waste-intelligence-platform.git"
BRANCH="win-os/initial-platform"
INSTALL_DIR="${1:-$HOME/win-os}"
PROFILES="${WIN_OS_PROFILES:-core}"

say()  { printf '\n==> %s\n' "$*"; }
ok()   { printf '    [ok] %s\n' "$*"; }
warn() { printf '    [!] %s\n' "$*"; }
die()  { printf '\n[ERROR] %s\n' "$*" >&2; exit 1; }

OS="$(uname -s)"
[[ "$OS" == "Linux" || "$OS" == "Darwin" ]] || die "This installer supports macOS and Linux. On Windows, use install-win-os.ps1."

say "WIN OS Auto Installer — $OS"
echo "This will install Git and Docker (if missing), clone WIN OS into"
echo "  $INSTALL_DIR"
echo "and deploy WIN Core there. Press Enter to continue, or Ctrl-C to stop."
read -r _

have() { command -v "$1" >/dev/null 2>&1; }

# --- Git -----------------------------------------------------------------
if have git; then ok "Git found: $(git --version)"; else
  say "Installing Git…"
  if [[ "$OS" == "Darwin" ]]; then
    have brew || die "Homebrew is required to install Git on macOS: https://brew.sh"
    brew install git
  elif have apt-get; then sudo apt-get update && sudo apt-get install -y git
  elif have dnf; then sudo dnf install -y git
  elif have yum; then sudo yum install -y git
  else die "No supported package manager found (need apt, dnf, yum or Homebrew)."; fi
  ok "Git installed."
fi

# --- Docker ---------------------------------------------------------------
if have docker && docker compose version >/dev/null 2>&1; then
  ok "Docker + Compose found: $(docker --version)"
else
  say "Installing Docker…"
  if [[ "$OS" == "Darwin" ]]; then
    have brew || die "Homebrew is required to install Docker Desktop on macOS: https://brew.sh"
    brew install --cask docker
    warn "Docker Desktop is installed. Open it once from Applications and"
    warn "wait until the whale icon says it is running, then re-run this script."
    open -a Docker 2>/dev/null || true
    die "Docker Desktop needs its first launch. Start it, wait for it to be ready, then run this script again."
  else
    curl -fsSL https://get.docker.com | sh
    sudo usermod -aG docker "$USER" 2>/dev/null || true
    warn "Your user was added to the docker group. If 'docker ps' says"
    warn "permission denied, log out and back in, then re-run this script."
  fi
fi

# --- Wait for the Docker daemon -------------------------------------------
say "Waiting for the Docker daemon…"
for _ in $(seq 1 30); do
  docker info >/dev/null 2>&1 && break
  sleep 2
done
docker info >/dev/null 2>&1 || die "Docker is installed but its daemon is not running. Start Docker and re-run this script."
ok "Docker daemon is running."

# --- Clone WIN OS ----------------------------------------------------------
if [[ -d "$INSTALL_DIR/.git" ]]; then
  say "WIN OS checkout already exists at $INSTALL_DIR — updating it."
  git -C "$INSTALL_DIR" fetch origin "$BRANCH"
  git -C "$INSTALL_DIR" checkout "$BRANCH"
  git -C "$INSTALL_DIR" pull --ff-only origin "$BRANCH"
else
  say "Cloning WIN OS ($BRANCH)…"
  git clone --branch "$BRANCH" --depth 1 "$REPO" "$INSTALL_DIR"
fi
cd "$INSTALL_DIR"

# --- Configure -------------------------------------------------------------
if [[ ! -f .env ]]; then
  cp win-os/.env.example .env
  ok "Created .env from win-os/.env.example (development defaults)."
  warn "For anything beyond a local install, edit .env and replace every"
  warn "placeholder secret before continuing."
else
  ok ".env already exists — leaving it untouched."
fi

# --- Preflight + deploy ----------------------------------------------------
say "Running preflight checks…"
bash win-os/infrastructure/deployment/preflight.sh
ok "Preflight passed."

say "Deploying WIN OS (profiles: $PROFILES — this builds the images, first run takes a few minutes)…"
PROFILE_ARGS=""
for p in $PROFILES; do PROFILE_ARGS="$PROFILE_ARGS --profile $p"; done
# Both files: compose.yaml defines every service; compose.prod.yaml is the
# production overlay (localhost-only API port, production environment).
# shellcheck disable=SC2086
docker compose $PROFILE_ARGS -f win-os/compose.yaml -f win-os/compose.prod.yaml up -d --build

say "Verifying the deployment…"
bash win-os/infrastructure/deployment/verify-deployment.sh

say "WIN OS is installed and verified."
echo
echo "  Profiles:    $PROFILES"
echo "  API health:  http://127.0.0.1:8080/health/live"
echo "  API docs:    http://127.0.0.1:8080/docs"
echo "  Install dir: $INSTALL_DIR"
echo
echo "More profiles later (run from $INSTALL_DIR):"
echo "  WIN_OS_PROFILES=\"core intelligence monitoring\" bash install-win-os.sh"
echo "Stop everything:"
echo "  docker compose --profile core --profile intelligence --profile edge --profile monitoring -f win-os/compose.yaml -f win-os/compose.prod.yaml down"
