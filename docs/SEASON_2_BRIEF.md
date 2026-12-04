# Season 2 implementation brief (from Dhruv, 28 Nov 2026) — verbatim requirements, condensed formatting

Read with docs/SEASON_2_IMPLEMENTATION.md (ownership + contracts).

## 0. Non-negotiable constraints
1. No Git operations (no commits, pushes or any source-control action).
2. Do not modify the live production copy during development.
3. Work in `physics_battle_shorts_dev` (secrets, credentials, caches and generated output excluded).
4. Back up affected dev files before changes.
5. Never publish test posts or videos.
6. Never activate a new production schedule automatically.
7. Never expose secrets, API keys, tokens, OAuth info or `.env` contents.
8. Preserve all working Season 1 functionality.
9. Preserve deterministic simulations and reproducible renders.
10. Don't redesign the pixel-art visual identity.
11. No unnecessary dependencies.
12. Don't weaken existing QA checks or tests.
13. Don't change the daily workflow's schedule while a production job runs.
14. Merges/cutovers only outside protected publishing windows.
The first Season 2 battle must not be generated or published before its scheduled slot.

## 1. Season 2 definition
29 Nov 2026 18:00 IST → 27 Dec 2026 18:00 IST. Roster: the same 4 weapons (sword, bow, hammer, shield),
frozen for the official table. 56 official battles. Daily core slots 00:00 + 16:00 Asia/Kolkata. Four Sunday
leaderboards: 6, 13, 20, 27 Dec. The Season 1 champion gets the crown at the S1 finale and wears it in its S2
battles. Battle 01 = 30 Nov 00:00 IST (29 Nov 18:00 is the S1 finale/transition, not a battle). Stable
logical slot ids for dates, episode numbers and slots; recovery/reruns never change a battle number.

## 2. Official standings
2.1 Six matchups; 56 battles = two DISJOINT matchups × 10 + four × 9 (each weapon 27–28 appearances). The two
extra matchups chosen deterministically and documented. The planner must not oversample. Schedule accounts
for arena selection, starting-side balance, ability configuration, previous matchups, recent arena exposure.
2.2 Scoring: win 3, loss 0, draw 1 only if a validated draw condition is ever introduced (KO-only now: no
draws). Tie-breakers: 1) head-to-head record, 2) head-to-head win difference, 3) median KO duration. Freeze
before Battle 01; never alter after seeing results.
2.3 Maintain regular-season standings, official W/L records, win streaks, head-to-head records, the S1
champion crown, the current regular-season leader. All four weapons qualify for the finale knockout
bracket, seeded 1v4 and 2v3. Regular-season leader gets a "regular-season No. 1" recognition; the bracket
winner becomes Season 2 champion and gets the crown. Keep achievements distinct.

## 3. Planner and packaging
3.1 One ability per fighter normally (compatible with the weapon); two per fighter ~1 battle in 6. Ability
count must not be predictable from a weapon. Record per battle: abilities per fighter, actual activations,
ability damage, arena, matchup, result.
3.2 Arena weighting (soft, from S1): higher open, bounce_pads, spike_pit; normal/reduced pendulum,
twin_ledges; lower ice_rink, center_block, steep_ramps. Avoid the last two arenas used. Never eliminate an
arena; guarantee minimum exposure for every eligible arena; track exact exposure counts; re-evaluate weights at
Sunday reviews; six examples are not certainty; don't optimise only for IG views. steep_ramps low exposure
until its first-hit latency is fixed.
3.3 Freshness (deterministic): avoid repeating the full combination (matchup, arena, ability configuration,
cold-open type) within recent history; no consecutive identical matchups; an arena in at most 2 of the last 6
battles unless unavoidable; keep the official matchup schedule; freshness must not break balanced exposure.

## 4. Retention: faster but fairer
Authorised sim change with rigorous balancing. Rendered video duration: median 20–32 s, p90 < 40 s. KO-only
endings; no time-based winner selection.
4.1 Reusable elapsed-time combat tempo system (start: opening 0–7 s, escalation 7–15 s, high intensity 15 s+;
tune from sims). May affect decision frequency, engagement willingness, movement commitment, attack readiness,
passive/disengaged intervals. Must NOT inspect who leads, target the lower-HP fighter, rubber-band, give a
hidden damage bonus, create an artificial KO, or force an ending on a timer. Same global elapsed-time rules
for both fighters. Keep weapon properties and existing physics.
4.2 First-hit latency: median first clear hit ≤ 1 s, p90 ≤ 1.5 s, every arena × matchup. Improve spawn
geometry, initial distance, facing, initial movement timing, AI engagement delay. No guaranteed hit, no
starting-side advantage. Record first visible action and first confirmed damage separately.
4.3 Balancing: all 6 matchups × all 8 arenas, ≥120 deterministic seeds per config, separate tuning and holdout
seeds, swapped starting positions. Target 40–60% per side on unseen seeds (subject to sample size); report
exceptions; no arbitrary per-weapon damage bonuses to fix arena problems. Report median/p90 duration,
first-hit latency, KO completion rate, damage distribution, arena deaths, passive time, softlocks, QA
failures. Must pass reproducibility tests. Never hard-cut a battle to meet the duration target.

## 5. Cold open, episode identity, follow hooks
Pixel-art, restrained. Rotate contextual cold-open messages: WHO WINS?, REMATCH! (only if the matchup has a
previous recorded meeting), SEASON 2 OPENER (Battle 01 only), CHAMPION FIGHTS (only if the reigning champion
fights). Small episode marker `SEASON 2 · BATTLE 014`. Pre-fight record tags from real season data
`SWORD 6-2 THIS SEASON`; optional badges REMATCH, 3 WIN STREAK, CHAMPION. Records computed before the
current battle; never leak the current winner. Restrained vote prompt inside the safe zone, rotating:
COMMENT YOUR PICK / WHO TAKES IT? / PICK A WINNER. Text must not obstruct combat.

## 6. Season-opening backdrop
Only on the open arena during opening week (through 6 Dec 18:00 IST). Other arenas keep their normal
backgrounds. Record whether it was used. Never permanently alter arena visuals.

## 7. Seamless video loop
Loop-friendly ending: result card stays readable, then transition into an opening-compatible composition so a
replay feels natural. Don't hide the winner, remove the result, replay the fight, mislead, or extend the video
unnecessarily. Test on representative outputs.

## 8. Audio
Loudness normalisation to -14 LUFS integrated, true peak ~-1 dBTP, for battle renders. Preserve the procedural
chiptune music, SFX identity and relative clarity of impacts/abilities/music (no wall of sound). Measure real
output; add a QA check/report for loudness and clipping.

## 9. Weekly arena events
Reusable arena-event system inside the existing physics (no parallel engine). First: ONE validated event —
rising spikes — with deterministic scheduling, a warning indicator, active duration, cooldown, a collision or
force effect, QA validation. Later ideas: closing walls, seesaw, wind. No simultaneous effects unless tested.
Warning before activation. Events never select a winner. Avoid instant spawn deaths, permanent
immobilisation, unbounded damage, invisible hazards, non-reproducible randomness. New moments without
overwhelming normal combat.

## 10. New weapons: Flail and Spear (dev only, NOT on the official S2 roster)
Flail: momentum-dependent swinging, rotational movement, reach depends on swing geometry, credible collision
response, distinct pixel sprite/silhouette. Spear: thrust attack, long reach, spacing-dependent attacks,
piercing interactions where appropriate, distinct sprite/silhouette. Each: registered weapon id, physics and
collision, AI, damage model, animation, VFX, audio, compatibility validation, registry-based planner exposure.
Test both vs all four existing weapons in the baseline arena, then compatibility/regression across the 8
arenas; multi-seed balance testing. Not in official records. Debut (week 3): clearly labelled exhibition
battles, pixel NEW tag, tie to the reigning champion storyline where appropriate; exhibition data separate;
exhibitions never change standings, crown or bracket qualification.

## 11. Weekly arena challenge (separate deterministic mode, no opponent AI needed)
W1: can a weapon deal 1,000 damage in 60 s? W2: destroy 10 breakable structures? W3: survive a progressively
hazardous arena? W4: can the reigning champion beat the best recorded Season 1 performance? Each challenge:
objective, rules, seed, weapon, arena, time/attempt limit, actual result, best recorded performance, QA record.
Never invent or exaggerate results. Outputs saved separately from battles. A reusable framework, not four
one-off scripts.

## 12. Viewer participation
One weekly COMMUNITY PICK exhibition: viewers vote (matchup/arena/compatible abilities); the choice is entered
via a controlled config file or admin input; the planner validates it against the registry; the engine
generates it; labelled COMMUNITY PICK. No scraping/auto-interpreting comments. No bypassing schema validation.
Outside official standings.

## 13. Finale knockout bracket
Seeds: regular-season rank 1 vs 4, 2 vs 3. Posts: 24 Dec semifinal 1, 25 Dec semifinal 2, 26 Dec final,
27 Dec final S2 leaderboard + champion announcement. Bracket results separate from the points table. Vertical
bracket graphic + Reel/Short. Final winner gets the S2 crown.

## 14. Leaderboard content (Reels instead of carousels)
Reusable animated leaderboard video every Sunday from real stats: current standings, biggest rise of the week,
biggest fall, longest win streak, weapon of the week, remaining battles / championship outlook. Pixel style,
1080x1920, consistent type, short readable transitions, real records only. Same video for Reels and Shorts.
Archive the JSON statistics snapshot and the render. No manually typed standings.

## 15. Analytics and Sunday reporting
`npm run report` → Season 2 report from real platform + engine data: posts scheduled/published, on-time %,
missed slots, IG median views, IG percentiles, IG avg watch time and %, Reels > 10k, followers gained,
followers/10k views, comments/10k, shares and saves, YT median views, YT Shorts > 2k, YT comments, matchup /
arena / ability-count performance, video duration, first-hit latency, cold-open type, standings. Include
uncertainty and sample sizes; small differences aren't conclusive. Missing YouTube Analytics permission =
mark metrics unavailable, never fabricate. Concise Sunday Telegram summary after the weekly leaderboard.
Report/notification failures never affect publishing. Weekly reviews change NEXT week only; never rewrite past
results or silently alter scheduled battles.

## 16. Targets (stretch) and experimentation
On-time ≥95%, zero empty days, 56 battles, IG median 3.5–4.5k, ≥11 Reels > 10k, IG avg watch ≥50%, IG total
350–450k, IG followers 150–300, IG comments ≥50, YT median ≥1,500, ≥5 Shorts > 2k, YT subs ≥100, YT comments
≥60 (followers/comments are stretch outcomes, not predictions). Track followers/comments/shares/saves per 10k
views. Record exact creative factors for every battle. Don't change every variable at once and then claim
causation; use identifiable tests where practical.

## 17. Operational reliability
Server move is a primary priority: inspect docs/SERVER_GUIDE.md, any Oracle deployment, engine/n8n startup,
health monitoring, retry/recovery tooling, network/storage dependencies. Don't assume the server exists; give
precise manual instructions. If cutover can't be done safely, keep the current pipeline and prepare (not
activate) the deployment. Keep retries and catch-up rules, ≥2 h spacing, no uncontrolled bursts. Check YouTube
verification, OAuth app production status, Analytics read permission; report missing user actions.

## 18. Rollout stages
1 (before S2): protect the S1 finale; no risky deploys right before it; confirm roster, champion/crown, stable
slot manifest, frozen scoring rules, first scheduled S2 battle; back up live outputs.
2 (opening week, dev): ability-count rule, soft arena weighting, episode marker, vote prompt, cold-open rotation,
open-arena-only opening backdrop, Reel leaderboard, audio normalisation, loop ending, Sunday report. Full suite
after each batch; production only when tests pass.
3: combat tempo, first-hit, per matchup/arena balance, loop validation, rising-spikes event (unseen seeds).
4: Flail, Spear, exhibition format, separate exhibition records.
5: weekly challenge, community pick, four-weapon bracket, finale Reel and standings.
6: full suite, multi-seed balance, reproducibility, render review, upload metadata validation, workflow
structural tests, schedule collision tests, archive/report validation.

## 19–20. Acceptance + final report
(see the brief's checklist; report implemented / files / tests / balance / unseen seeds / first-hit and duration
stats / new weapon validation / leaderboard and report validation / deployment readiness / manual actions /
deployment and rollback procedure. Don't claim completion for implemented-but-unverified work.)
