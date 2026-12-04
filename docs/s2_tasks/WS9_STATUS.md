# WS9 status (ops / server readiness)

Updated: 2026-11-30 03:30 IST (resume round)

## Done
- Round 1 (28 Nov 23:03-23:38): drafted scripts/server/* (bash -n ok), monitor smoke-tested.
- Round 2 inventory (30 Nov 03:20 IST, read-only): engine pid 17756 + n8n pid 20324 started 29 Nov 19:03/19:04
  by the logon tasks (both Running); ports 127.0.0.1:3810, 0.0.0.0/[::]:5678, 127.0.0.1:5679; C: 86 GB free,
  D: 316 GB free; ~/.n8n 302 MB, ~/.n8n-files 6 KB; node v24.18.1, npm 11.16.0, n8n 2.38.6, ffmpeg 8.1.2;
  /health ok (86 complete, 0 failed, YT public on, IG on, LB on); n8n /healthz 200.
  Catch-up keep-awake (pid 16752, 29 Nov 20:46) + spaced_publish.sh (pid 3868, 30 Nov 01:35) running again.
- Evidence of the last 48 h: reboot 29 Nov 19:02:58 (Kernel-Power 109 "Reboot, Kernel API", clean, no 1074);
  ENOTFOUND at Check plan for pbs-2026-11-29-1600 (16:04/16:24/16:49) and pbs-2026-11-30-0000 (00:04/00:24/00:49);
  pbs-lb-2026-11-29 "upload outcome uncertain" 18:00 (no connection); all recovered manually
  (20:47/20:48 IST 29 Nov, 01:37 IST 30 Nov). PC slept 27 Nov 23:34 -> 28 Nov 20:25 IST.
- Oracle: no ~/.ssh/oracle_pbs*, ~/.ssh/config has only an unrelated host, no ~/.oci -> not provisioned; no connection made.
- YouTube: 65 uploaded jobs (23 Oct-29 Nov): thumbnail OK 1 (23 Oct, first), 403 "doesn't have permissions to
  upload and set custom video thumbnails" 61 (every one from 25 Oct on), network error 2, none 1.
  n8n YouTubeOAuth2Api default scopes = youtube, youtubepartner, youtube.force-ssl, youtube.upload,
  youtubepartner-channel-audit: NO yt-analytics scope.

- Resume (30 Nov ~13:30 IST): scratch ws9/test_cutover.sh (fake n8n/systemctl/sudo/ss/curl; FAKE_W fix for
  native node) -> lib/quiet-mode/go-live/rollback pass=26 fail=0. Verified n8n 2.38.6 CLI has
  publish:workflow/unpublish:workflow --id and list:workflow logs "id|name"; live .env OUTPUT_DIR/ENGINE_URL empty
  (defaults, no Windows paths travel); pending-runs path is rebuilt by n8n-setup.js from the server's homedir.

- Resume #2 (30 Nov 13:15-13:23, died on outage): scratch ws9/test_sync.sh -> sync pass=14 fail=0 (sync now
  overlays scripts/server from the sync script's folder); rewrite-job-dirs dry run on rw2/ (83 jobs: 80 to
  rewrite, 3 target folders missing, 171 historical Windows paths left as text); pbs-monitor smoke (OK / ALERT
  engine+n8n down / ALERT slot without success record) all behave. Resume #3 (13:4x): all .js node --check OK,
  all .sh bash -n OK; shellcheck not installed.
- Resume #3: setup.sh (guard /etc/os-release) -> ws9/test_setup.sh pass=12 fail=0 (units filled, nothing
  enabled/started, swap+IST, n8n pinned only on version mismatch, --project npm ci + playwright, root refused).
  verify-on-server.sh: PBS_VERIFY_DIR override, missing .env = fail with a hint, HP compare by whole token
  (6hp no longer matches 26hp); ws9/test_verify.sh replays live battle_20261128_575859193 in the dev copy:
  MATCH (hammer KO 36.1 s, 0/26 hp, 35 s on the PC); doctored result.json -> MISMATCH. lib.sh get_flag quiet
  on a missing .env; test_cutover still 26/26.
- verify-on-server.sh --ig-check (instagram-cli.js check, read-only) added + run offline (fails cleanly without
  .env). Monitor re-smoked 14:22 IST on live (OK; fake engine -> ALERT; --notify w/o secrets -> "not configured").
- PC power evidence (14:20 IST): Balanced; sleep AC/DC never; hibernate AC never; laptop (1 battery);
  WU active hours 11-03; keep-awake pid 16752 still running, spaced_publish 3868 finished; both tasks Running.
  runs.jsonl: lb-2026-11-29 20:47, 29-1600 20:48, 30-0000 01:37, catch-ups 26-1600 04:02 + 28-0000 08:03 IST.
- SERVER_GUIDE.md rewritten (exact console fields, budget, what sync copies, Part B = real script names).
- OPS_S2.md written (state + evidence, 7 user actions in order, protected windows, power, outage resilience +
  PROPOSAL +90/+180 min, move/rollback summary).
- Full suite 14:25 (dev copy): tests 200, pass 189, fail 11 - all 11 files fail to LOAD on a SyntaxError at
  engine/battle.js:1639 (WS1's file, modified 14:25:43 mid-run); re-run 14:29 after it parsed again:
  tests 315, pass 314, fail 1 = "tempo is one global clock rule ..." (WS1's tempo work in progress, not WS9).
- Skill reference server-hosting.md: status block now lists the ready scripts + order.

## Done (WS9 complete, 30 Nov ~14:35 IST)

## Open
- tempo test failure belongs to WS1; shellcheck not available (bash -n + rigs only).
- Untestable offline: real Oracle console, apt/NodeSource/npm on ARM, playwright install-deps on 24.04,
  n8n start with the copied DB, go-live on a real host -> first run on the server is the real test.
