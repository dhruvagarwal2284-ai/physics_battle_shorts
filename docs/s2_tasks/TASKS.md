# Workstream task briefs (Season 2). Each agent: read docs/SEASON_2_IMPLEMENTATION.md (contract,
# ownership, global rules) and docs/SEASON_2_BRIEF.md first, then your section below.

## Resume protocol (all workstreams)
A first round of agents worked on these tasks for ~35 min on 28 Nov 23:00–23:38 IST and then all
stopped on an API rate limit, leaving PARTIAL edits in the dev copy. Before you change anything:
1. Read the tail (last ~300 lines) of your predecessor's transcript:
   C:\Users\agarw\AppData\Local\hermes\cache\delegation\live\deleg_0dc79592\task-<N>.log
   (WS1 = task-0, WS2 = task-1, WS3 = task-2, WS4 = task-3, WS5 = task-4, WS9 = task-5) and its scratch dir
   C:\Users\agarw\AppData\Local\hermes\cache\scratch\pbs_s2\ws<N>\ (baselines, probes, results).
2. Diff your owned files against the live copy (`diff <live>/<file> <dev>/<file>`) to see what is already done.
3. Continue from there; don't redo finished work, don't revert other workstreams' edits.
4. Write/refresh `docs/s2_tasks/WS<N>_STATUS.md` in the dev copy at each milestone (done / in progress / open /
   numbers measured), so a later agent can resume if you are interrupted too.
5. Keep your token use lean: no huge file dumps; grep and read ranges.

Core (the parent agent) has already built: data/season2/{rules,manifest,content_config}.json, service/season2.js
(standings, records, presentation per slot, bracket, snapshot), service/content_plan.js, server.js wiring
(slot fixes matchup/arena/ability count; `ruleset`/`swap_sides`/`arena_event` added to official plans only when
data/season2/content_config.json enables them AND validatePlan accepts them), tests/season2.test.js.

## WS1 gameplay (tempo, first hit, swap sides, balance)
Own: engine/battle.js (tempo/spawn regions), engine/scenario.js, scenarios/*.json, registry/scenarios/*.json,
registry/arenas/*.json (balance fields), service/registry.js (resolve), service/validate.js (plan fields),
tests/tempo*.test.js; small patches in engine/renderer.js for HUD side mapping only.
1. validatePlan: `ruleset` ('s1'|'s2', default 's1') and `swap_sides` (bool, default false); field-named errors;
   omitted from the normalised plan when default (old plans hash identically); never in service/schema.js.
2. Combat tempo for ruleset 's2' only: reusable elapsed-time phases (start 0-7 / 7-15 / 15+ s, tune), may change
   decision frequency, engagement, movement commitment, attack readiness, passive intervals; identical for both
   fighters; never reads HP/lead, no weaker-fighter targeting, no hidden damage, no forced KO, no timer ending.
   Damage stays collision-based (extend the existing formula test for s2).
3. First hit (s2): median first CLEAR hit <= 1.0 s, p90 <= 1.5 s per matchup x arena via spawn geometry, distance,
   facing, first-move timing, engagement delay; no scripted hit; no side advantage. Record first visible action and
   first confirmed damage (e.g. summary.first_action_s / first_damage_s) without changing s1 hashes (gate to s2 if needed).
4. swap_sides: fighter_a starts on the right (mirror start/launch in world x); HUD/header/stats follow the actual
   side (minimal renderer patch); prove mirror fairness.
5. s2 rendered video duration (cold open + fight + result hold): median 20-32 s, p90 < 40 s on UNSEEN seeds; KO-only;
   count cap hits (~0); never hard-cut.
6. Balance all 6 matchups x 8 arenas, ruleset s2: tune seeds 1-120, holdout 121-240, BOTH swap_sides false/true;
   fighter_a 40-60% on holdout per cell (balance_by_scenario_s2; fitted-line method; no per-weapon damage hacks for
   arena problems). Report per cell: median/p90 duration, first-hit median/p90, KO rate, hazard share, arena deaths,
   passive time (>3 s no-hit stretches), softlocks (>5 s stuck), QA failures. steep_ramps: fix its slow first hit
   under s2 (geometry/spawn).
7. S1 bit-identity: keep `identical N/N` with the skill's bit_identity_hash.js (all 8 arenas) vs your saved baseline;
   Node vs Chromium identity test gets an s2 case.
8. Tests: new fields validation; s1 unchanged; s2 determinism; tempo never reads HP (structural/behavioural proof);
   swap fairness; first-hit stats present; duration windows as invariants. Full suite at the end.
Final report: files, tempo design + final params, 6x8 holdout table (both sides, n), exceptions, duration median/p90,
first-hit median/p90 (worst cells + overall), KO rate, passive/softlock stats, bit-identity, suite counts, open items.

## WS2 new weapons (Flail + Spear), exhibition only
Own: engine/objects/flail.js, spear.js, engine/objects/index.js, data/objects.json (new entries), data/abilities.json
(allowed_weapons for the new fighters only), new scenarios/registry scenario files for flail/spear matchups (with
"exhibition_only": true), tests/new_weapons.test.js; small patches in engine/battle.js (weapon-type branches),
engine/renderer.js (sprites), video/audio.js (SFX cues).
Flail: real chain (Matter constraints handle-links-head), momentum swinging/rotation, reach from swing geometry,
head-speed impact damage, purple, distinct sprite. Spear: thrust impulse along the shaft with recovery, long reach,
spacing-dependent (strong mid range), tip strikes, simple physical piercing, teal, distinct sprite. Each: registry id,
collider aligned to sprite, AI, damage model, animation, VFX, SFX, validation, abilities only where they can trigger.
Must NOT join the official roster/rotation (core filters exhibition_only; registry.listScenarios already passes the
flag). Tests that hard-code 6 scenarios must derive counts from the registry or filter exhibition_only (don't weaken).
Balance each new weapon vs the 4 existing ones in a baseline arena: 120 tune + 120 unseen holdout, both sides if
plan.swap_sides exists, target 40-60%; then 8-arena compatibility (~40 seeds each: no crashes, hubs inside arena, no
softlocks > 5 s, KO rate, durations; flag cells outside 35-65%). Old content bit-identical (bit_identity_hash.js).
Review 2 renders per weapon (720p, ALWAYS --output to scratch) with crops; Node vs Chromium identity for one new battle.
Final report: files, weapon designs, balance tables, compatibility table, frames reviewed, bit-identity, suite, open items.

## WS3 presentation
Own: engine/layout.js, engine/glyphs.js, engine/renderer.js, engine/fx.js, web/*, tests/presentation_s2.test.js;
small patch in engine/battle.js only for end timing behind presentation.loop if truly needed.
Draw ONLY when the field exists (S1 battle.json renders pixel-identically; prove with frame hashes):
cold_open.text replaces the hook (fit long texts with one shared scale rule); episode.text 'SEASON 2 · BATTLE 014'
(middle-dot glyph; replaces the plain SEASON n tag when present); records.fighter_a/b.text pre-fight tags (~first 2 s,
then fade; not over the fighters at spawn); badges (max 2 per fighter); vote_prompt.text small, inside the safe zone
during the cold open; tag kinds exhibition / community_pick / new (pixel NEW beside the new fighter's header name;
new_fighters) / bracket (SEMIFINAL 1/2, FINAL) — also `tag_secondary` (e.g. EXHIBITION next to NEW) if present;
loop true = loop-friendly ending inside the result hold (result readable >= ~1.2 s, then a 0.3-0.5 s transition toward
the frame-0 composition; no hidden winner, no fight replay, adds <= ~0.5 s, prefer 0). Safe zones: nothing new at
y > 1555, top 120 px, or x > 930 for y > 960 (assert bounding boxes in tests). Render 3 representative test videos
from crafted battle.json presentations (`node.exe main.js generate --plan <file> --output <scratch>`) and review frames
(0, 0.8, 1.6, 2.2 s, mid, KO, last 0.5 s) at full res with crops. Full suite at the end.

## WS4 audio loudness
Own: video/ffmpeg.js, video/produce.js, video/audio.js (mix balance only if needed), service/qa.js,
tests/loudness.test.js; small patches in service/validate.js (render.loudness, default true for NEW requests),
service/worker.js, main.js (battle.json without render.loudness = legacy false). Two-pass loudnorm I=-14, TP=-1.0,
linear when possible (report dynamic fallback), final audio step, video stream copied, .partial then rename.
Keep clarity (impacts vs music relative levels), TP <= -1.0, no clipping. QA: integrated -14 +-1 LU, TP <= -0.5,
no clipped samples, values in qa.json; legacy jobs skip. Deterministic bytes. Tests fast (short clip). Measure 3 real
renders before/after (ALWAYS --output to scratch). Full suite at the end.

## WS5 report + Sunday Telegram summary
Own: scripts/report/**, service/report*.js, scripts/build-n8n-workflows.js, n8n/*.json (regenerated in dev only),
package.json scripts, tests/report*.test.js, additions to tests/workflows.test.js. NEVER run n8n commands.
`npm run report [-- --root <root> --season 2 --out <dir> --offline]`: markdown + JSON snapshot; metrics from brief §15
with n + seeded-bootstrap intervals + 'not conclusive' flags; YouTube Analytics metrics = unavailable (never invent);
offline = no network. Use service/season2.js (snapshot/standings, content block in battle.json: content.planned /
content.actual, presentation.cold_open.type, result first_damage_s when present) for Season 2 factors; Season 1 mode
works from history. Summary builder (<= ~900 chars) + route handler module for GET /report/weekly-summary that never
throws (returns 'report unavailable' with 200 on errors) — report the one-line server.js wiring for core. Builder: an
ISOLATED branch after the leaderboard's final step (HTTP GET summary, continueOnFail -> Telegram, continueOnFail);
tests prove isolation. Real run once against the LIVE root, season 1, compare with docs/SEASON_1_REPORT.md; never print
the token. Full suite at the end.

## WS9 ops / server readiness (read-only on live)
Finish: inventory (processes, scheduled tasks, ports, disk, n8n data dir size, versions, /health), Oracle server
existence check (no key creation, no connections unless a key+host exist), YouTube checks from files (verification =
thumbnail 403 on every upload; OAuth publishing status = only the user can see; Analytics scope from n8n's
credential definition source), scripts/server/* (setup.sh, systemd units, monitor, sync, go-live, rollback — already
drafted: review and finish), docs/SERVER_GUIDE.md corrections and docs/OPS_S2.md (state with evidence, exact user
actions in order, protected windows, power settings recommendation). Never print secrets.

## WS7 leaderboard Reel + bracket graphic (later wave)
Own: video/leaderboard_*.js, service/leaderboard*.js, tests/leaderboard*.test.js. Season 2 weekly leaderboard from
service/season2.js snapshot({sourceDir, asOfIso}) (standings, rise, fall, current/longest streak, weapon_of_week,
remaining_battles, outlook, leader_clinched, missing_slots); animated 1080x1920 pixel-style video (standings, biggest
rise, biggest fall, longest streak, weapon of the week, remaining battles / outlook), same file for Reels + Shorts;
archive snapshot JSON + render. Instagram: post the leaderboard as a REEL (reuse the battle Reel publisher in
service/instagram.js) instead of the carousel for season >= 2 (Season 1 path unchanged). Bracket: vertical bracket
graphic + Reel/Short from service/season2.js bracketState(). Season 1 snapshots must still build identically.

## WS8 challenge mode + community pick input (later wave)
Own: engine/challenge*.js, registry/challenges/**, service/challenge*.js, data/community_pick/**,
tests/challenge*.test.js; small hooks in engine/renderer.js and main.js. Reusable deterministic challenge framework
(no opponent AI): definitions for damage_1000_60s, break_10_structures, survive_hazards, champion_vs_s1_best (objective,
rules, seed, weapon, arena, limit, actual result, best recorded, QA record); outputs under output/challenges/; CLI.
Community pick: an admin CLI that writes data/community_pick/<date>.json {scenario_id, arena?, abilities?,
allow_new_fighters?, votes_note} after validating it with service/validate.js validatePlan (core's planner reads it).

## WS6 arena events: rising spikes (later wave, after WS1)
Own: engine/arena_events.js, registry/events/**, tests/arena_events.test.js; hooks in engine/battle.js, engine/arena.js,
engine/renderer.js. plan.arena_event 'rising_spikes' (validated; default null = bit-identical): deterministic schedule,
visible warning before activation, active window, cooldown, collision/force effect with capped damage, QA checks,
mirror-fair, no spawn deaths/permanent traps; fairness sweeps on all 6 matchups in the arenas it allows.
