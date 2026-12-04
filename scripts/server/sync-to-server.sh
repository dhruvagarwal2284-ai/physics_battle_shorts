#!/usr/bin/env bash
# PC (git-bash): copy physics_battle_shorts to the server over SSH (tar | ssh; this PC has no rsync).
#
#   scripts/server/sync-to-server.sh <ssh-host> code                 project without node_modules/output/.env/.git/_backups
#        = whatever is LIVE on the PC at that moment (Season 2 stage installs included), plus this
#        scripts/server folder overlaid. Additive: files deleted on the PC are not deleted on the server.
#        Re-run after every later install on the PC, then restart pbs-engine outside the protected windows.
#   scripts/server/sync-to-server.sh <ssh-host> output               the whole output/ history (no service-logs)
#   scripts/server/sync-to-server.sh <ssh-host> output-since "YYYY-mm-dd HH:MM"   only files changed since then (final delta)
#   scripts/server/sync-to-server.sh <ssh-host> secrets              .env + ~/.n8n (+ ~/.n8n-files): see below
#   scripts/server/sync-to-server.sh <ssh-host> pull-output-since "YYYY-mm-dd HH:MM"   ROLLBACK only: server output/
#        files changed since then -> the PC (then, PC engine stopped: node scripts/server/rewrite-job-dirs.js --apply)
#
# SRC defaults to the LIVE project folder; REMOTE_DIR to /home/ubuntu/physics_battle_shorts.
# N8N_DIR (~/.n8n), FILES_DIR (~/.n8n-files) and SSH_CMD can be overridden (the offline tests use fakes).
# Reads the PC copy only (except pull-output-since). Never prints file contents. After every output copy,
# on the server (engine stopped):  node scripts/server/rewrite-job-dirs.js --apply
#
# secrets: copies .env, ~/.n8n/config (the encryption key for every n8n credential), the n8n database,
# ~/.n8n/storage + nodes + event logs, and ~/.n8n-files. If the PC's n8n is running (port 5678), the
# database is taken as a consistent online snapshot (node:sqlite backup) instead of copying a live file
# with its -wal. Refuses if pbs-n8n is running on the server. Files land with mode 600/700; an existing
# server ~/.n8n is kept as ~/.n8n.before-copy-<ts>. The only step that moves secrets (over SSH, never chat).
set -euo pipefail
HOST="${1:?ssh host (e.g. pbs-server)}"; WHAT="${2:?code|output|output-since|secrets|pull-output-since}"
SRC="${SRC:-/d/mywork/projects/yt content engine of simple physics sims/physics_battle_shorts}"
REMOTE_DIR="${REMOTE_DIR:-/home/ubuntu/physics_battle_shorts}"
SSH="${SSH_CMD:-ssh -o ServerAliveInterval=30}"
SCRATCH="${TMPDIR:-$LOCALAPPDATA/Temp}/pbs-sync"
N8N_DIR="${N8N_DIR:-$HOME/.n8n}"
FILES_DIR="${FILES_DIR:-$HOME/.n8n-files}"
SERVER_SCRIPTS="${SERVER_SCRIPTS:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
[ -f "$SRC/package.json" ] || { echo "SRC=$SRC is not the project" >&2; exit 1; }
rq() { printf '%q' "$1"; }

case "$WHAT" in
  code)
    tar -C "$SRC" -czf - --exclude=./node_modules --exclude='*/node_modules' --exclude=./output \
        --exclude=./.env --exclude=./.git --exclude='./.hermes/cache' --exclude=./_backups . \
      | $SSH "$HOST" "mkdir -p $(rq "$REMOTE_DIR") && tar -xzf - -C $(rq "$REMOTE_DIR") && echo code: \$(find $(rq "$REMOTE_DIR") -path '*/node_modules' -prune -o -path '*/output' -prune -o -type f -print | wc -l) files"
    # The server scripts live next to this file (the dev copy until they are merged into the live tree):
    # overlay them so the server always has the version that was tested with this sync script.
    if [ "$SERVER_SCRIPTS" != "$SRC/scripts/server" ]; then
      tar -C "$SERVER_SCRIPTS" -cf - . \
        | $SSH "$HOST" "mkdir -p $(rq "$REMOTE_DIR/scripts/server") && tar -xf - -C $(rq "$REMOTE_DIR/scripts/server") && echo scripts/server: overlaid from the sync script folder"
    fi
    ;;
  output)
    tar -C "$SRC" -cf - --exclude=./output/service-logs ./output \
      | $SSH "$HOST" "mkdir -p $(rq "$REMOTE_DIR") && tar -xf - -C $(rq "$REMOTE_DIR") && du -sh $(rq "$REMOTE_DIR/output")"
    ;;
  output-since)
    SINCE="${3:?\"YYYY-mm-dd HH:MM\" (PC local time)}"
    tar -C "$SRC" -cf - --newer-mtime="$SINCE" --exclude=./output/service-logs ./output \
      | $SSH "$HOST" "tar -xf - -C $(rq "$REMOTE_DIR") && echo delta copied"
    ;;
  secrets)
    $SSH "$HOST" "systemctl is-active --quiet pbs-n8n 2>/dev/null && { echo 'pbs-n8n is running on the server: stop it first' >&2; exit 1; } || true"
    mkdir -p "$SCRATCH"; chmod 700 "$SCRATCH"; rm -rf "$SCRATCH/n8n"; mkdir -p "$SCRATCH/n8n"
    if netstat -ano 2>/dev/null | grep -qE ':5678 .*LISTENING'; then
      echo "PC n8n is running: taking a consistent snapshot of database.sqlite"
      node -e "const s=require('node:sqlite');const db=new s.DatabaseSync(process.argv[1],{readOnly:true});s.backup(db,process.argv[2]).then(()=>{db.close();console.log('snapshot ok')})" \
        "$(cygpath -w "$N8N_DIR/database.sqlite" 2>/dev/null || echo "$N8N_DIR/database.sqlite")" \
        "$(cygpath -w "$SCRATCH/n8n/database.sqlite" 2>/dev/null || echo "$SCRATCH/n8n/database.sqlite")"
    else
      cp -p "$N8N_DIR/database.sqlite" "$SCRATCH/n8n/database.sqlite"
    fi
    cp -p "$N8N_DIR/config" "$SCRATCH/n8n/config"
    for x in storage nodes; do [ -d "$N8N_DIR/$x" ] && cp -rp "$N8N_DIR/$x" "$SCRATCH/n8n/"; done
    cp -p "$N8N_DIR"/n8nEventLog*.log "$SCRATCH/n8n/" 2>/dev/null || true
    FB="$(basename "$FILES_DIR")"
    # one stream: .env -> project, n8n -> ~/.n8n, ~/.n8n-files -> ~/.n8n-files (pending_runs structure)
    tar -cf - -C "$SRC" ./.env -C "$SCRATCH" ./n8n -C "$(dirname "$FILES_DIR")" "./$FB" \
      | $SSH "$HOST" "set -e; umask 077; T=\$(mktemp -d); tar -xf - -C \"\$T\"; mkdir -p $(rq "$REMOTE_DIR");
          install -m 600 \"\$T/.env\" $(rq "$REMOTE_DIR/.env");
          if [ -d \"\$HOME/.n8n\" ]; then mv \"\$HOME/.n8n\" \"\$HOME/.n8n.before-copy-\$(date +%Y%m%d%H%M%S)\"; fi;
          mv \"\$T/n8n\" \"\$HOME/.n8n\"; chmod 700 \"\$HOME/.n8n\"; chmod 600 \"\$HOME/.n8n/config\" \"\$HOME/.n8n/database.sqlite\";
          mkdir -p \"\$HOME/.n8n-files\"; cp -a \"\$T/$FB/.\" \"\$HOME/.n8n-files/\"; chmod 700 \"\$HOME/.n8n-files\"; rm -rf \"\$T\";
          echo secrets copied: .env mode \$(stat -c %a $(rq "$REMOTE_DIR/.env")), .n8n \$(du -sh \"\$HOME/.n8n\" | cut -f1)"
    rm -rf "$SCRATCH/n8n"
    echo "local snapshot removed. Next on the server: bash scripts/server/quiet-mode.sh (before n8n's first start)"
    ;;
  pull-output-since)
    SINCE="${3:?\"YYYY-mm-dd HH:MM\" (server time = IST)}"; DEST="${DEST:-$SRC}"
    echo "server output/ changed since $SINCE -> $DEST/output (PC engine must be stopped)"
    $SSH "$HOST" "tar -C $(rq "$REMOTE_DIR") -cf - --newer-mtime=$(rq "$SINCE") --exclude=./output/service-logs ./output" \
      | tar -xf - -C "$DEST"
    echo "now on the PC (engine stopped): node scripts/server/rewrite-job-dirs.js --root \"$DEST\" --apply"
    ;;
  *) echo "unknown: $WHAT" >&2; exit 1;;
esac
