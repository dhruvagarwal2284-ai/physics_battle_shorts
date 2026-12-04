#!/usr/bin/env bash
# Server: switch the server ON as the live publisher. Run ONLY after the PC's schedule is off
# (docs/OPS_S2.md, cut-over: PC tasks disabled + PC engine/n8n stopped FIRST).
#
#   bash scripts/server/go-live.sh
#
# Refuses inside the protected windows (23:55-00:30, 15:55-16:30, Sun 17:55-18:30 IST) and in the retry
# tails after them while a job/upload is in flight; refuses without quiet mode; asks you to type PC-IS-OFF.
# Then: republishes the scheduled workflows that were active before quiet mode, restores the three
# switches from the pre-quiet .env, enables + (re)starts both units, installs the monitor cron.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"
cutover_guard
[ -f "$QUIET_DIR/env.pre-quiet" ] || die "no $QUIET_DIR/env.pre-quiet: run quiet-mode.sh first"
[ -f "$QUIET_DIR/active-before.txt" ] || die "no $QUIET_DIR/active-before.txt: run quiet-mode.sh first"
n=0; for id in $SCHEDULED_WFS; do grep -q "^$id|" "$QUIET_DIR/active-before.txt" && n=$((n+1)); done
[ "$n" -gt 0 ] || die "neither $SCHEDULED_WFS was active before quiet mode: nothing to schedule (check the copied ~/.n8n)"
read -r -p "Is the PC's schedule OFF (both PhysicsBattleShorts tasks disabled, PC engine + n8n stopped)? Type PC-IS-OFF: " ans
[ "$ans" = PC-IS-OFF ] || die "not confirmed"

say "1. republish the scheduled workflows that were active before quiet mode"
sudo systemctl stop pbs-n8n 2>/dev/null || true
n8n_stopped_or_die
for id in $SCHEDULED_WFS; do
  if grep -q "^$id|" "$QUIET_DIR/active-before.txt"; then n8n publish:workflow --id="$id" 2>&1 | grep -v -i -E 'deprecat|^\s*$' | tail -1 | sed 's/^/   /'
  else echo "   $id was not active before quiet mode: left unpublished"; fi
done

say "2. restore switches from the pre-quiet .env"
for k in $UPLOAD_FLAGS; do v="$(get_flag "$k" "$QUIET_DIR/env.pre-quiet")"; set_flag "$k" "${v:-false}"; done
show_flags

say "3. enable + start (engine restarted so it re-reads .env)"
sudo systemctl enable pbs-engine pbs-n8n
sudo systemctl restart pbs-engine
sudo systemctl start pbs-n8n
for i in $(seq 1 24); do curl -fsS -m 5 http://127.0.0.1:5678/healthz >/dev/null 2>&1 && break; sleep 5; done
curl -sS -m 30 "$ENGINE_URL_LOCAL/health" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const h=JSON.parse(s);console.log('   engine',h.status,'YT',h.youtube_upload_enabled,h.youtube_visibility,'IG',h.instagram_upload_enabled,'LB',h.leaderboard_enabled)}catch(e){console.log('   engine /health not readable yet')}})"
active_wfs | sed 's/^/   active: /'   # read-only list; fine while n8n runs

say "4. monitor cron"
sudo install -d -m 755 /etc/pbs
sed -e "s|@USER@|$(id -un)|g" -e "s|@APP_DIR@|$APP_DIR|g" -e "s|@NODE_BIN@|$(command -v node)|g" "$HERE/pbs-monitor.cron" | sudo tee /etc/cron.d/pbs-monitor >/dev/null
sudo chmod 644 /etc/cron.d/pbs-monitor
echo "LIVE. Watch the next slot end to end (docs/OPS_S2.md). Emergency stop: bash scripts/server/rollback.sh"
