#!/usr/bin/env bash
# One-time base setup of the Oracle Cloud server (Ubuntu 24.04, ARM / aarch64, user "ubuntu").
# Idempotent: safe to run again. It NEVER enables or starts the engine, n8n or the monitor;
# activation is a separate, deliberate step (see docs/OPS_S2.md).
#
#   bash scripts/server/setup.sh            # base packages, Node, n8n, swap, timezone, dirs, units
#   bash scripts/server/setup.sh --project  # + npm ci and Playwright Chromium in $APP_DIR (after the code is copied)
#
# Environment overrides: APP_DIR (default ~/physics_battle_shorts), N8N_VERSION (default = the PC's 2.38.6),
# NODE_MAJOR (24), SWAP_GB (4).
set -euo pipefail

N8N_VERSION="${N8N_VERSION:-2.38.6}"       # PC: `n8n --version` = 2.38.6 (checked 2026-11-28)
NODE_MAJOR="${NODE_MAJOR:-24}"             # PC: node v24.18.1 (n8n 2.38.6 requires node >= 24)
APP_DIR="${APP_DIR:-$HOME/physics_battle_shorts}"
SWAP_GB="${SWAP_GB:-4}"
RUN_USER="$(id -un)"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
step() { printf '\n== %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }

[ "$RUN_USER" = root ] && { echo "Run as the normal login user (ubuntu), not root; sudo is used where needed." >&2; exit 1; }
[ "$(uname -m)" = aarch64 ] || warn "expected aarch64 (Ampere A1), got $(uname -m)"
[ -r /etc/os-release ] && . /etc/os-release; [ "${VERSION_ID:-}" = 24.04 ] || warn "expected Ubuntu 24.04, got ${PRETTY_NAME:-unknown}"

step "1. System packages"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::=--force-confold upgrade
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  ca-certificates curl gnupg build-essential python3 git ffmpeg sqlite3 tar xz-utils unzip \
  fonts-dejavu-core cron logrotate
# ffmpeg from Ubuntu 24.04 is 6.1 (PC: 8.1.2). The engine needs libx264 + loudnorm, both present.
# MP4 bytes will differ across machines anyway; the reproducibility check compares the simulation result.

step "2. Swap (${SWAP_GB} GB) and timezone"
if ! swapon --show | grep -q .; then
  sudo fallocate -l "${SWAP_GB}G" /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
else echo "swap already present"; fi
# IST system clock: logs, `date` in the catch-up scripts (spaced_publish.sh compares local HHMM) and cron
# all read in India time. The workflows carry settings.timezone=Asia/Kolkata themselves; the units also
# set GENERIC_TIMEZONE/TZ, so the schedule does not depend on this line.
sudo timedatectl set-timezone Asia/Kolkata
timedatectl | grep -E 'Time zone|synchronized' || true

step "3. Node.js ${NODE_MAJOR}"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node --version; npm --version

step "4. n8n ${N8N_VERSION} (same version as the PC, so the copied ~/.n8n database needs no migration)"
if [ "$(n8n --version 2>/dev/null | tail -1)" != "$N8N_VERSION" ]; then
  sudo npm install -g --omit=dev "n8n@${N8N_VERSION}"
fi
n8n --version | tail -1

step "5. Folders"
mkdir -p "$HOME/.n8n-files/physics_battle_shorts/pending_runs/ingested" "$APP_DIR/output/service-logs"
chmod 700 "$HOME/.n8n-files" || true
[ -d "$HOME/.n8n" ] && chmod 700 "$HOME/.n8n" || true

if [ "${1:-}" = --project ]; then
  step "6. Project dependencies in $APP_DIR"
  [ -f "$APP_DIR/package.json" ] || { echo "no $APP_DIR/package.json: copy the code first (sync-to-server.sh code)" >&2; exit 1; }
  cd "$APP_DIR"
  npm ci --no-audit --no-fund
  sudo npx --yes playwright install-deps chromium      # system libraries (needs root)
  npx --yes playwright install chromium                # browser into ~/.cache/ms-playwright for this user
  node -e "const p=require('playwright').chromium.executablePath(); console.log('chromium:', p, require('fs').existsSync(p))"
  cd - >/dev/null
fi

step "7. systemd units (installed, NOT enabled, NOT started)"
NODE_BIN="$(command -v node)"; N8N_BIN="$(command -v n8n)"
for u in pbs-engine pbs-n8n; do
  sed -e "s|@USER@|$RUN_USER|g" -e "s|@HOME@|$HOME|g" -e "s|@APP_DIR@|$APP_DIR|g" \
      -e "s|@NODE_BIN@|$NODE_BIN|g" -e "s|@N8N_BIN@|$N8N_BIN|g" "$HERE/systemd/$u.service" \
    | sudo tee "/etc/systemd/system/$u.service" >/dev/null
done
sudo systemctl daemon-reload
systemctl is-enabled pbs-engine pbs-n8n 2>/dev/null || true   # expect "disabled" twice

step "8. Log rotation for the monitor log (the monitor cron itself is installed by go-live.sh)"
sed -e "s|@APP_DIR@|$APP_DIR|g" -e "s|@USER@|$RUN_USER|g" "$HERE/logrotate.pbs" | sudo tee /etc/logrotate.d/pbs >/dev/null

step "9. Unattended upgrades: security updates yes, automatic reboot no (a reboot in a slot window loses the slot)"
if [ -f /etc/apt/apt.conf.d/50unattended-upgrades ]; then
  grep -E '^\s*Unattended-Upgrade::Automatic-Reboot ' /etc/apt/apt.conf.d/50unattended-upgrades || echo 'Automatic-Reboot not set (default false)'
fi

step "Done"
cat <<EOF
Versions: node $(node --version), n8n $(n8n --version | tail -1), $(ffmpeg -version | head -1 | cut -d' ' -f1-3)
Nothing is running yet. Next (docs/OPS_S2.md):
  1. from the PC: scripts/server/sync-to-server.sh <host> code / output / secrets
  2. here:        bash scripts/server/setup.sh --project
  3. here:        bash scripts/server/quiet-mode.sh   (BEFORE the first n8n start: unpublish schedules, uploads off)
EOF
