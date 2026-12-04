#!/usr/bin/env bash
# Server: stop the server publishing (rollback to the PC). Keeps the editor reachable for inspection.
#
#   bash scripts/server/rollback.sh
#
# Unpublishes the scheduled workflows, sets the upload + leaderboard switches false, restarts both
# units in that quiet state (left enabled so the editor survives a reboot - quiet), removes the
# monitor cron. Not refused inside a slot window (an emergency stop must always work), but a job
# running in the engine is killed by the restart and marked failed. Afterwards: docs/OPS_S2.md "Rollback"
# (copy the server's new output/ back to the PC, THEN re-enable the PC tasks).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
if w="$(in_protected_window)"; then echo "WARNING: inside $w - a running slot will be cut off (continuing: emergency stop)"; fi
say "1. stop n8n, unpublish schedules"
sudo systemctl stop pbs-n8n || true
n8n_stopped_or_die
for id in $SCHEDULED_WFS; do n8n unpublish:workflow --id="$id" 2>&1 | grep -v -i -E 'deprecat|^\s*$' | tail -1 | sed 's/^/   /'; done
say "2. switches off"
for k in $UPLOAD_FLAGS; do set_flag "$k" false; done
show_flags
say "3. restart quiet"
sudo systemctl restart pbs-engine
sudo systemctl start pbs-n8n
sudo rm -f /etc/cron.d/pbs-monitor
active_wfs | sed 's/^/   active: /'
say "in-flight uploads (reconcile before the PC runs the same slot):"
fl="$(grep -l -E '"status": *"uploading"' "$APP_DIR"/output/20*/*/upload.json "$APP_DIR"/output/20*/*/instagram.json 2>/dev/null || true)"
[ -n "$fl" ] && printf '%s\n' "$fl" | sed 's/^/   /' || echo "   none"
echo "Server is quiet. Next, on the PC: sync-to-server.sh <host> pull-output-since \"<go-live time>\", then enable + start"
echo "the two PhysicsBattleShorts tasks (docs/OPS_S2.md 'Rollback')."
