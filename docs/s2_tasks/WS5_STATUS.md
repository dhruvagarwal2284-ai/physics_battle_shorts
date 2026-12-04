# WS5 status (report + Sunday Telegram summary)

Updated 2026-11-30 (resume #3). Backup of pre-touch files: ../backups/pbs_dev_s2_ws5_20261128_230626/

## Done
- `npm run report [-- --root <root> --season 1|2 --out <dir> --offline]` → scripts/report/report.js
  (CLI), service/report.js (build + markdown/JSON), report_data.js (job/run/slot reading, content
  factors), report_platform.js (IG Graph + yt-dlp stats, token scrub), report_summary.js (<= 900 chars).
- Seeded bootstrap 80% intervals on every median, n on every metric, "not conclusive" (n<8 or interval
  overlaps the rest). YouTube Analytics metrics = "unavailable". --offline = 0 network requests
  (cached stats from the last report.json).
- Season 2 factors: season2.snapshot() standings, battle.json content.planned/actual deviations,
  presentation.cold_open.type, first_damage_s (events.json fallback for S1).
- service/report_api.js: GET /report/weekly-summary handler, never throws (200 "report unavailable").
  server.js wiring (NOT applied, core owns server.js), inside handle() before the 404:
  `if (m === 'GET' && p === '/report/weekly-summary') return require('./report_api').handle(req, res, { cfg, send, authorized, log });`
- Workflow builder: isolated tail after 'Telegram success' in leaderboard_weekly.json
  (Weekly report summary → Report summary text → Telegram weekly report, all onError=continueRegularOutput).
  n8n/*.json regenerated in dev; only leaderboard_weekly.json differs from live (production_daily.json identical).
- Tests: tests/report.test.js (8), 2 new tests in tests/workflows.test.js; both files pass (44/44).
- Real read-only run vs LIVE root, season 1: scratch pbs_s2/ws5/live2/ (token check: not present in outputs).

- Isolation proof (scratch pbs_s2/ws5/lbdiff.js): dev leaderboard_weekly.json minus the 3 tail nodes ==
  live file exactly; the only entry edge is Telegram success -> Weekly report summary; all other n8n/*.json
  byte-identical to live; n8n/*.json == fresh builder output.
- 30 Nov re-runs (offline, current code): S1 exit 0, S2 exit 0 (1/1 slot, table HAMMER 1-0), bad flag exit 2.
- Full suite 30 Nov: 287 tests, 282 pass, 5 fail — all WS2 spear/flail in-progress content (registry
  list, packaging titles, pendulum spawn, API scenario list); none in WS5 files.

## Open
- Core: apply the server.js one-liner when merging.
- Re-run the suite after WS2 finishes its fighters.
