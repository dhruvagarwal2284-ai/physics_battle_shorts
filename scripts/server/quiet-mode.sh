#!/usr/bin/env bash
# Server: make the copied setup UNABLE to post, before n8n is ever started on this machine.
# The copied ~/.n8n has pbsProdDaily0001 + pbsLbWeekly00001 ACTIVE (as on the PC), so a plain first
# `systemctl start pbs-n8n` would run the real schedule here while the PC runs it too = double posts.
#
#   bash scripts/server/quiet-mode.sh
#
# 1. records which workflows are active (~/.pbs-quiet/active-before.txt, first run only)
# 2. unpublishes the two scheduled workflows (CLI, n8n stopped)
# 3. re-imports + publishes the failure-alert workflow with THIS machine's pending-runs path
#    (the PC copy has C:/Users/agarw/.n8n-files/... baked in) via scripts/n8n-setup.js --only=...
# 4. backs up .env to ~/.pbs-quiet/env.pre-quiet (0600) and sets the upload + leaderboard switches false
# Idempotent. Undo with go-live.sh (after the PC is off) - never by hand. Guide: docs/OPS_S2.md.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ -f "$ENV_FILE" ] || die "$ENV_FILE missing: copy it first (sync-to-server.sh <host> secrets)"
[ -f "$HOME/.n8n/config" ] || die "~/.n8n/config missing: copy ~/.n8n first (sync-to-server.sh <host> secrets)"
n8n_stopped_or_die
umask 077; mkdir -p "$QUIET_DIR"

say "1. active workflows before quiet mode"
if [ ! -s "$QUIET_DIR/active-before.txt" ]; then active_wfs > "$QUIET_DIR/active-before.txt"; fi
sed 's/^/   /' "$QUIET_DIR/active-before.txt"
for id in $SCHEDULED_WFS; do
  grep -q "^$id|" "$QUIET_DIR/active-before.txt" || echo "   WARNING: $id was not active in the copied database: go-live.sh will leave it unpublished"
done

say "2. unpublish the scheduled workflows"
for id in $SCHEDULED_WFS; do n8n unpublish:workflow --id="$id" 2>&1 | grep -v -i -E 'deprecat|^\s*$' | tail -2 | sed 's/^/   /'; done

say "3. failure-alert workflow with this machine's pending-runs dir"
( cd "$APP_DIR" && node scripts/n8n-setup.js --only=production_error_alert.json ) || die "n8n-setup failed (see above); fix before continuing"

say "4. upload + leaderboard switches off"
[ -f "$QUIET_DIR/env.pre-quiet" ] || cp -p "$ENV_FILE" "$QUIET_DIR/env.pre-quiet"
chmod 600 "$QUIET_DIR/env.pre-quiet" "$ENV_FILE"
for k in $UPLOAD_FLAGS; do set_flag "$k" false; done
show_flags

say "now active (expect only $ERROR_WF):"
now="$(active_wfs)"; [ -n "$now" ] && printf '%s\n' "$now" | sed 's/^/   /' || echo "   (none)"
for id in $SCHEDULED_WFS; do printf '%s\n' "$now" | grep -q "^$id|" && die "$id is still active - do NOT start pbs-n8n"; done
echo "Quiet mode on. Safe to: sudo systemctl start pbs-engine pbs-n8n  (start, NOT enable), then verify-on-server.sh"
