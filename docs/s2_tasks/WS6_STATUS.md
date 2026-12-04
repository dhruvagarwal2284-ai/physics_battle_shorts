# WS6 status (arena event: rising_spikes)

Updated: 2026-11-30 03:30 IST (first run)
Scratch: C:\Users\agarw\AppData\Local\hermes\cache\scratch\pbs_s2\ws6\
Backup (first touch): backups\pbs_dev_s2_ws6_20261130_032215\ (engine/battle.js, arena.js, renderer.js,
service/validate.js, qa.js, registry.js, web/index.html)

## Baselines (saved BEFORE any change)
- s2 (no arena_event): scratch ws6/s2_base.json, 288 hashes (6 official sids x 8 arenas x 3 seeds x both sides, kits).
  Compare: `node.exe s2_hash.js "<dev root>" compare s2_base.json`.
- s1: ws1/bit_identity_hash.js with ARENAS=<all 8> vs ws1/base_live8.json ext (pre-change result in ws6/bi_pre.log).
- s2 fight length (KO clock after release, 4 stone arenas, 40 seeds): p10 16.2, p25 18.4, p50 21.6, p90 29.4 s
  -> first warning must come at ~9-10 s, or most fights end before the event (a 20-25 s start would reach < half).

## Plan
- engine/arena_events.js (UMD): registry validation, per-arena resolve, schedule (fight clock), runtime (static
  bodies moved kinematically with Body.setPosition(updateVelocity), hazard armed only while rising/active).
- registry/events/rising_spikes.json: allowed arenas open, center_block, steep_ramps, twin_ledges (plain stone).
  Excluded: spike_pit, pendulum (already a hazard), ice_rink, bounce_pads (already a material mechanic):
  ARENAS_RESEARCH rule "one new idea per arena", brief "no simultaneous effects unless tested".
- Hooks: battle.js (HZ on for events, substep, summary.arena_event, HAZARD_HIT event tag), registry.js resolve
  (scenario.arena_event), validate.js (plan.arena_event), renderer.js (draw), qa.js (event checks),
  web/index.html (script tag).

## Done
- run 1 (died 03:48 on API 429): registry/events/rising_spikes.json, engine/arena_events.js, battle.js hooks
  (factory arg, HZ on for events, AEV create, state.arenaEvent, HAZARD_HIT `event` tag, substep, summary.arena_event),
  registry.js (loadEvents, resolve -> scenario.arena_event).
- run 2 (12:40 IST): FIX arena_events.js: Body.create deep-copies `plugin` -> spikes were never armed (0 hits in 960);
  now re-points body.plugin.surface. registry.js listEvents/getEvent; validate.js plan.arena_event (needs ruleset s2,
  allowed arena; absent = no field); renderer.js drawArenaEvent (slot plate, clipped rising row, blinking "!");
  web/index.html script tag. Hazard params tuned: min_speed 250, ref 900, damage 6, max 8, cd 0.7, knockback 200
  (spike_pit's 400/1100/4 gave 1.4% share, mostly 1-dmg hits). Tune sweep seeds 1-20: A 51.8%, KO 100%, ev share 2.7%.
- scratch tools: sweep.js (jsonl per battle), agg.js (by sid|arena|sid_arena), probe.js/probe2.js (contacts).
- 13:00 IST FINAL: qa.js event group (ran / warning before every rise / damage capped+timed, share <= 20%);
  tests/arena_events.test.js 8/8. Sweeps (ruleset s2, plain kits, both sides, 4 arenas, n=120 per matchup):
  tune seeds 1-15: A 51.7/51.7/44.2/55.0/58.3/55.8 (hb/hsh/sb/swb/swh/sws), ALL 52.8%, KO 100%, fight p50 21.5 s,
  event share 2.5%, hits in 72% of fights, 53% credited.
  holdout seeds 70001-70015: A 39.2/60.0/45.8/54.2/41.7/53.3, ALL 49.0% (L 52 R 46), KO 100%, p50 21.5 s (p10 16.0,
  p90 28.8), event share 2.6% (max 3.6%/matchup), max hit 8. Same seeds without event: 55.0/50.0/44.2/52.5/47.5/43.3.
  hammer_vs_bow 39.2% is noise: seeds 100-159 (n=480) give 54.8% with event vs 49.6% without (hsh 52.9 vs 55.8,
  swh 50.2 vs 51.9). trappedTime max 12.4 s (no-event 13.3 s); no spawn hits (first warning >= 9 s, damage only
  after the first rise).
- Identity: s1 ext identical 144/144; s2 (no arena_event) identical 288/288. Renders (720p, scratch ws6/render):
  r1 hammer_vs_bow open seed 4, r2 hammer_vs_shield twin_ledges seed 11: both QA/browser==Node (no divergence).
  Frames reviewed: warning (tips + blinking "!"), rise, uncredited grey hit, credited white hit, both KOs.
- npm test: 315 tests, 314 pass; 1 fail = workflows.test.js leaderboard Instagram timeout (WS7's n8n file, changed
  12:52 by WS7; not WS6).
