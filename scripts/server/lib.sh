# Shared helpers for the server scripts (source it; never prints secret values).
APP_DIR="${APP_DIR:-$HOME/physics_battle_shorts}"
ENV_FILE="$APP_DIR/.env"
QUIET_DIR="$HOME/.pbs-quiet"                  # remembers the pre-quiet state (0700)
SCHEDULED_WFS="pbsProdDaily0001 pbsLbWeekly00001"   # the two workflows with schedule triggers
ERROR_WF="pbsProdFailAlert1"
UPLOAD_FLAGS="YOUTUBE_UPLOAD_ENABLED INSTAGRAM_UPLOAD_ENABLED LEADERBOARD_ENABLED"
ENGINE_URL_LOCAL="${ENGINE_URL_LOCAL:-http://127.0.0.1:3810}"

die() { echo "ERROR: $*" >&2; exit 1; }
say() { printf '== %s\n' "$*"; }
port_listening() { ss -ltn "sport = :$1" 2>/dev/null | grep -q LISTEN; }
n8n_stopped_or_die() {
  systemctl is-active --quiet pbs-n8n && die "pbs-n8n is running: sudo systemctl stop pbs-n8n (CLI changes are only read at start)"
  port_listening 5678 && die "something listens on :5678 (a hand-started n8n?); stop it first"
  return 0
}
# "id|name" lines of the ACTIVE workflows. n8n's CLI logger may write to stdout or stderr: read both,
# keep only lines that look like "<id>|<name>".
active_wfs() { n8n list:workflow --active=true 2>&1 | grep -E '^[A-Za-z0-9]{8,}\|' || true; }
# set KEY=VALUE in .env without printing anything else (VALUE must be a plain word like true/false)
set_flag() {
  local key="$1" val="$2"
  [[ "$val" =~ ^[A-Za-z0-9_.-]+$ ]] || die "set_flag: refusing non-plain value for $key"
  if grep -q "^${key}=" "$ENV_FILE"; then sed -i "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
  else printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"; fi
}
# value of a NON-secret flag (only used for the upload/leaderboard switches)
get_flag() { local f="${2:-$ENV_FILE}"; grep -E "^$1=" "$f" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' ; }
show_flags() { for k in $UPLOAD_FLAGS; do printf '   %s=%s\n' "$k" "$(get_flag "$k")"; done; }
# "HH MM W" in India time (W: 0 = Sunday), independent of the system timezone. PBS_NOW_IST overrides (tests).
ist_now() { if [ -n "${PBS_NOW_IST:-}" ]; then echo "$PBS_NOW_IST"; else TZ=Asia/Kolkata date '+%H %M %w'; fi; }
# Protected windows (agreed with the user): no cut-over, restart or rollback-by-choice inside them.
#   daily 23:55-00:30 and 15:55-16:30, Sunday 17:55-18:30 (slot start -5 min .. render + YouTube + Reel).
in_protected_window() {
  read -r H M W < <(ist_now); local t=$((10#$H * 60 + 10#$M))
  if (( t >= 23*60+55 || t < 30 )); then echo "23:55-00:30 IST (00:00 slot)"; return 0; fi
  if (( t >= 15*60+55 && t < 16*60+30 )); then echo "15:55-16:30 IST (16:00 slot)"; return 0; fi
  if (( W == 0 && t >= 17*60+55 && t < 18*60+30 )); then echo "Sunday 17:55-18:30 IST (leaderboard)"; return 0; fi
  return 1
}
# Retry tails after the protected windows: the self-healing passes run at +20/+45 min and a Reel can
# still be uploading. Allowed there only when nothing is in flight (see engine_idle_or_why).
in_retry_tail() {
  read -r H M W < <(ist_now); local t=$((10#$H * 60 + 10#$M))
  if (( t >= 30 && t < 90 )); then echo "00:30-01:30 IST (00:00 retry passes)"; return 0; fi
  if (( t >= 16*60+30 && t < 17*60+30 )); then echo "16:30-17:30 IST (16:00 retry passes)"; return 0; fi
  if (( W == 0 && t >= 18*60+30 && t < 19*60+30 )); then echo "Sunday 18:30-19:30 IST (leaderboard tail)"; return 0; fi
  return 1
}
# prints nothing and returns 0 when the engine has no active/queued job and no upload record is
# at "uploading"; otherwise prints the reason and returns 1
engine_idle_or_why() {
  local h; h="$(curl -sS -m 20 "$ENGINE_URL_LOCAL/health" 2>/dev/null)" || { echo "engine /health unreachable"; return 1; }
  local busy; busy="$(printf '%s' "$h" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const j=(JSON.parse(s).jobs)||{};process.stdout.write((j.active||0)+(j.queued||0)>0?'active '+(j.active||0)+' queued '+(j.queued||0):'')}catch(e){process.stdout.write('unparsable /health')}})")"
  [ -n "$busy" ] && { echo "engine busy: $busy"; return 1; }
  local up; up="$(grep -l -E '"status": *"uploading"' "$APP_DIR"/output/20*/*/upload.json "$APP_DIR"/output/20*/*/instagram.json 2>/dev/null | head -3 | tr '\n' ' ')"
  [ -n "$up" ] && { echo "upload in flight: $up"; return 1; }
  return 0
}
# refuse inside a protected window; inside a retry tail only when something is in flight
cutover_guard() {
  local w why
  if w="$(in_protected_window)"; then die "inside the protected window $w - cut over between slots"; fi
  if w="$(in_retry_tail)"; then
    why="$(engine_idle_or_why)" || die "inside $w and $why - wait until it is done"
    echo "   note: inside $w, but nothing is in flight"
  fi
  return 0
}
