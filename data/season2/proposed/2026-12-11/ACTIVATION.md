# Proposed Season 2 restart from 11 Dec 2026 18:00 IST: NOT ACTIVE

Nothing here is live or scheduled. Activation is a separate, approved step (dev first, then the usual backed-up live install).

## Calendar

| | active (not posted) | proposed |
|---|---|---|
| season start | 4 Dec 2026 18:00 IST | 11 Dec 2026 18:00 IST |
| Battle 01 | S2-B001 pbs-2026-12-05-0000 | S2-B001 pbs-2026-12-12-0000 |
| Battle 60 | S2-B060 pbs-2027-01-03-1600 | S2-B060 pbs-2027-01-10-1600 |
| opening week ends | 11 Dec 2026 18:00 IST | 18 Dec 2026 18:00 IST |
| week 1 ends / leaderboard | 13 Dec 2026 18:00 IST | 20 Dec 2026 18:00 IST |
| week 2 ends / leaderboard | 20 Dec 2026 18:00 IST | 27 Dec 2026 18:00 IST |
| week 3 ends / leaderboard | 27 Dec 2026 18:00 IST | 3 Jan 2027 18:00 IST |
| week 4 ends / leaderboard (finale) | 3 Jan 2027 18:00 IST | 10 Jan 2027 18:00 IST |
| bracket sf1 | 31 Dec 2026 20:00 IST | 7 Jan 2027 20:00 IST |
| bracket sf2 | 1 Jan 2027 20:00 IST | 8 Jan 2027 20:00 IST |
| bracket final | 2 Jan 2027 20:00 IST | 9 Jan 2027 20:00 IST |
| bracket seeding through | battle 54 (pbs-2026-12-31-1600) | battle 54 (pbs-2027-01-07-1600) |
| season end | 3 Jan 2027 18:00 IST | 10 Jan 2027 18:00 IST |

## What activation would change (not done)

1. service/content_plan.js: `ACTIVE_START = '2026-12-11T18:00:00+05:30'` (every slot, week, special and the bracket follow from it).
2. `node scripts/season2_manifest.js` rewrites data/season2/manifest.json + docs/SEASON_2_SCHEDULE.md (identical to the files here except `proposal`).
3. data/season2/rules.json <- rules.json here (set `frozen_at` when frozen); update RULES_SHA in tests/season2.test.js.
4. service/season.js EXPLICIT_SEASONS['2026-11-01'][0] <- season_js_entry.json (2026-12-11T12:30:00.000Z to 2027-01-10T12:30:00.000Z).
5. Tests that pin the 4 Dec calendar (tests/season2*.test.js and the content plan tests) move to the new dates.
6. n8n: no workflow change (the specials workflow asks the engine which special is due); re-import only with the normal install.

## Checks

26/26 PASS (CHECKS.md).

sha256 manifest.json 2d5af1c62f437e37a6d08bddcfb63aa5d22148bcec6822490baf2dce2a60e7e0
