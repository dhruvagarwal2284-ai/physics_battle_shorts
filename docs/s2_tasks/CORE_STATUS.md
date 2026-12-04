# Season 2 core status (parent agent)

Updated: 2026-11-30 15:15 IST

## Workstreams
All done in this dev copy: WS1 gameplay (s2 ruleset), WS2 flail/spear (exhibition only), WS3 presentation,
WS4 loudness, WS5 report + Sunday summary, WS6 rising_spikes, WS7 S2 leaderboard Reel + bracket,
WS8 challenges + community pick CLI, WS9 server scripts + docs/OPS_S2.md. Per-workstream details: WS<n>_STATUS.md.
Core added: GET /report/weekly-summary wiring in service/server.js; leaderboard Instagram timeout 40 min
(scripts/build-n8n-workflows.js + tests/workflows.test.js; n8n/leaderboard_weekly.json regenerated).

## Verified
- Dev suite 330/330 (15:05). S1 bit-identity 144/144 (all 8 arenas, base_live8 ext).
- Staging copy scratch/pbs_s2/stage2 = live + 124 changed/new files (core/season2_files.txt, built by
  core/build_stage2.sh): suite 330/330 (core/stage2_tests.log), S1 identity 144/144, e2e S2-B001 job through the
  real worker: QA pass, presentation + content block, loudness -14.0 LUFS / -1.6 dBTP, frames reviewed.

## Install (user runs it; never automatic)
`bash C:/Users/agarw/AppData/Local/hermes/cache/scratch/pbs_s2/core/merge_season2.sh [--dry-run]`, 18:45-21:30 IST.
Supersedes merge_stage1.sh (never run). Switches stay off (content_config.json: ruleset s1, swap off, event off).

## Open
- D1: switch ruleset to 's2' (shorter fights) + swap_sides + arena_event in data/season2/content_config.json
  (needs the user's OK; WS1/WS6 gates passed except the noted first-hit/passive items).
- n8n: import n8n/leaderboard_weekly.json (S2 Reel QA gate + 40 min IG timeout + report branch) before Sun 6 Dec 18:00.
- Specials (community pick 2 Dec 20:00, challenges Sat 12:00, exhibitions, bracket): no n8n workflow posts them
  yet; server.js resolveSpecial rejects 'challenge' (wire to service/challenge.js with a per-run seed).
- Vote prompt card sits under fighters that pass through it at ~1.6 s (cosmetic).
