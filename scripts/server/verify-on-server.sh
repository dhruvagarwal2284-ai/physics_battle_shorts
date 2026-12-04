#!/usr/bin/env bash
# Server: prove the copy works BEFORE it may post (run in quiet mode; nothing here uploads).
#
#   bash scripts/server/verify-on-server.sh [JOB_DIR] [--skip-tests] [--yt-check] [--ig-check]
#
#  1. versions + Playwright Chromium present
#  2. .env: key NAMES present + upload/leaderboard switches (must be false until go-live)
#  3. active n8n workflows (expect only the failure alert while quiet)
#  4. full test suite -> /tmp/pbs-verify/test.log (summary only; PBS_VERIFY_DIR overrides the folder)
#  5. engine /health (engine must be running: sudo systemctl start pbs-engine)
#  6. reproducibility: re-render a published job's battle.json to /tmp and compare winner / decision /
#     KO time / both HP values with its result.json (ARM Linux vs Windows: compare the simulation, not bytes)
#  7. --yt-check: run the read-only workflow pbsOpsYtCheck001 (GET channels/playlist/videos only) and print
#     just the channel title + how many recorded ids YouTube knows (needs n8n's DB; uses broker port 5689)
#  8. --ig-check: node scripts/instagram-cli.js check (read-only: token valid, account, quota)
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
T="${PBS_VERIFY_DIR:-/tmp/pbs-verify}"; mkdir -p "$T"; fail=0
JOB=""; SKIP_TESTS=0; YT=0; IG=0
for a in "$@"; do case "$a" in --skip-tests) SKIP_TESTS=1;; --yt-check) YT=1;; --ig-check) IG=1;; *) JOB="$a";; esac; done
cd "$APP_DIR" || die "no $APP_DIR"

say "1. versions"
echo "   node $(node --version)  npm $(npm --version)  n8n $(n8n --version 2>/dev/null | tail -1)  $(ffmpeg -version | head -1 | cut -d' ' -f1-3)  $(uname -m)  TZ=$(timedatectl show -p Timezone --value 2>/dev/null)"
node -e "const p=require('playwright').chromium.executablePath();console.log('   playwright', require('playwright/package.json').version, 'chromium present:', require('fs').existsSync(p))" || fail=1

say "2. .env (names only) + switches"
if [ -f .env ]; then
  node -e "const t=require('fs').readFileSync('.env','utf8');console.log('   keys:', t.split(/\r?\n/).filter(l=>/^[A-Z0-9_]+=/.test(l)).map(l=>l.split('=')[0]).join(' '))"
else echo "   no .env here: copy it from the PC (sync-to-server.sh <host> secrets)"; fail=1; fi
show_flags
for k in $UPLOAD_FLAGS; do [ "$(get_flag "$k")" = true ] && { echo "   NOTE: $k=true (expected false before go-live)"; }; done

say "3. active workflows"
act="$(active_wfs)"; [ -n "$act" ] && printf '%s\n' "$act" | sed 's/^/   /' || echo "   (none)"
for id in $SCHEDULED_WFS; do printf '%s\n' "$act" | grep -q "^$id|" && echo "   NOTE: $id is ACTIVE (expected unpublished before go-live)"; done

if [ "$SKIP_TESTS" = 0 ]; then
  say "4. test suite (takes a few minutes)"
  npm test > "$T/test.log" 2>&1; echo "   exit=$?"
  grep -E '^ℹ (tests|pass|fail)' "$T/test.log" | sed 's/^/   /'; grep -E '^✖' "$T/test.log" | head -10 | sed 's/^/   /'
  grep -qE '^ℹ fail 0' "$T/test.log" || fail=1
fi

say "5. engine /health"
curl -sS -m 60 http://127.0.0.1:3810/health > "$T/health.json" || { echo "   engine not reachable (sudo systemctl start pbs-engine)"; fail=1; }
[ -s "$T/health.json" ] && node -e "const h=require('$T/health.json');console.log('   status',h.status,'ffmpeg',h.ffmpeg,'physics',h.physics,'browser',h.browser,'auth',h.auth_configured,'jobs',JSON.stringify(h.jobs))"

say "6. reproducibility"
if [ -z "$JOB" ]; then JOB="$(ls -d output/20*/battle_* 2>/dev/null | while read -r d; do grep -q '"status": *"uploaded"' "$d/upload.json" 2>/dev/null && echo "$d"; done | tail -1)"; fi
if [ -n "$JOB" ] && [ -f "$JOB/battle.json" ]; then
  echo "   job: $JOB"
  node main.js generate --plan "$JOB/battle.json" --output "$T/repro.mp4" > "$T/repro.log" 2>&1 < /dev/null; echo "   render exit=$?"
  node - "$JOB/result.json" "$T/repro.log" <<'EOF' || fail=1
const fs = require('fs');
const r = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const line = (fs.readFileSync(process.argv[3], 'utf8').match(/Result:\s+(.*)/) || [])[1] || '';
console.log('   original:', r.winner, r.decision, r.duration + 's', Object.keys(r).filter((k) => /_hp$/.test(k)).map((k) => `${k}=${r[k]}`).join(' '));
console.log('   repro   :', line);
const want = [`${String(r.winner).toUpperCase()} WINS (${r.decision === 'ko' ? 'KO' : 'time'})`];
// KO time is printed for KOs; a time decision may print "at ?s"
if (r.decision === 'ko' || !/ at \?s/.test(line)) want.push(`at ${Number(r.duration).toFixed(1)}s`);
const tokens = line.split(/[\s,]+/); // whole tokens: 6hp must not match 26hp
const hp = Object.keys(r).filter((k) => /_hp$/.test(k)).map((k) => `${Number(r[k])}hp`);
const ok = line && want.every((w) => line.includes(w)) && hp.every((h) => tokens.includes(h));
console.log(ok ? '   MATCH' : '   MISMATCH: do not go live; compare engine_version and the Node/ffmpeg versions');
process.exitCode = ok ? 0 : 1;
EOF
else echo "   no uploaded job found to replay"; fail=1; fi

if [ "$YT" = 1 ]; then
  say "7. read-only YouTube check (pbsOpsYtCheck001)"
  NODE_OPTIONS=--dns-result-order=ipv4first N8N_RUNNERS_BROKER_PORT=5689 timeout 300 n8n execute --id=pbsOpsYtCheck001 --rawOutput > "$T/ytcheck.out" 2> "$T/ytcheck.err" < /dev/null; echo "   exit=$?"
  grep -o -E '"message": *"[^"]{0,160}' "$T/ytcheck.out" "$T/ytcheck.err" | head -3 | sed 's/^/   /'
  grep -o -E '"title": *"[^"]{0,80}"' "$T/ytcheck.out" | head -1 | sed 's/^/   channel /'
  grep -o -c -E '"privacyStatus"' "$T/ytcheck.out" | sed 's/^/   videos with a privacyStatus: /'
  rm -f "$T/ytcheck.out" "$T/ytcheck.err"
fi
if [ "$IG" = 1 ]; then
  say "8. read-only Instagram check"
  timeout 120 node scripts/instagram-cli.js check < /dev/null 2>&1 | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || fail=1
fi
echo; [ "$fail" = 0 ] && echo "VERIFY: all checks passed" || echo "VERIFY: something failed (see above); do not go live"
exit "$fail"
