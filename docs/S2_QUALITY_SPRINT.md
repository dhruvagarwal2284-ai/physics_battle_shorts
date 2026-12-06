# Season 2 demo: quality-correction sprint (4 Dec 2026)

Status: correction sprint, built in `physics_battle_shorts_dev` only. Live posting has been PAUSED since
4 Dec ~17:05 IST (n8n stopped, its scheduled task disabled) until this gate passes and the user sets the
real Season 2 start date. Nothing was uploaded and no git operation was done.

Evidence folder (outside the live outputs): `output/review/s2_quality_sprint_20261204/`
- `before/<case>/sheet.png` + full-res `frame_NN_*.png` + crops `before/c_*.png`: the demo as reviewed
- `after/<case>/...`: the same five cases re-rendered with the fixes, plus the stress cases
- `REVIEW_compilation.mp4` + `review.md`: the new five-demo review compilation (slates between clips; the
  clips themselves are unaltered copies)

## 1. The five demo segments (source records)

All five were rendered by a scratch end-to-end script through the real engine API (`/planner/plan` with a
stand-in planner, `/validate`, `/generate`, worker render + QA) into a scratch folder. Job folders hold
battle.json, events.json, result.json, metadata.json, qa.json, logs/job.log.

| # | Segment | Run key | Job (seed) | Arena | Notes |
|---|---|---|---|---|---|
| 1 | Shield vs Sword (Battle 01) | pbs-2026-12-05-0000 | battle_20261204_1815300587 | open | swap_sides (shield left), 1 ability each |
| 2 | Shield vs Hammer (Battle 04) | pbs-2026-12-06-1600 | battle_20261204_1270789300 | open | 2 abilities each, hammer crowned |
| 3 | Bow vs Hammer (Battle 26) | pbs-2026-12-17-1600 | battle_20261204_1543240370 | center_block | rising spikes event |
| 4 | Bow 1,000-damage challenge | pbs-ch-2026-12-12 | battle_20261204_884917129 | ice_rink | challenge job (service/challenge.js) |
| 5 | Flail vs Hammer exhibition | pbs-exh-2026-12-21 | battle_20261204_1705606934 | ice_rink | NEW + EXHIBITION tags, no episode |

## 2. Defects, root causes, fixes

| # | Defect (where seen) | Origin | Root cause | Fix |
|---|---|---|---|---|
| D1 | `2ND WIND ×1 READY` rows collide at the centre (exh 1.75 s+); right row runs past the arena edge (b04) | UI layout | `drawAbilityRow` sized each row as icon+name+meter but drew READY (155 px) in a 124 px meter slot; rows were only pinned to the arena edges with no centre bound | `engine/overlay.js abilityHud`: two bounded regions with a 28 px gutter, fixed icon / name / status columns (status = max(meter, READY)), one shared pixel scale (5 for one row, 4 for two), shortened labels only if a row still cannot fit (never across the centre) |
| D2 | Two ability rows per side crowd the header (b04) | UI layout | two rows at scale 5 with 6 px gaps under a header shifted to y 126 | two-row HUD uses scale 4, 36 px rows, 8 px gap, aligned columns |
| D3 | `SECOND WIND!` / `THUNDERCLAP!` / `EARTHQUAKE!` + `MISS` drawn over HP circles, bars, crowns and damage numbers (exh 21.07 s, b04 4.28 s, b26 21.5 s) | event notifications | ability tags were always placed 120 px above the hub, with only a sideways clamp; nothing knew where the HP stacks or numbers were | `engine/fx.js` places every label in the first clean candidate spot (above the HP stack, higher, right, left, diagonals, below), avoiding all HP circles / bars / crowns, damage numbers, other labels and the K.O. call, inside the arena under its top row; a new label that has no clean spot waits up to 0.6 s; a shown label with no clean spot steps out for that frame |
| D4 | Damage numbers cover HP circles (b01 1.98 s, b04 1.75 s, exh 3.80 s: audit counted up to 178 frames per battle) | event notifications | numbers were placed once at the hit and then drifted up while fighters moved into them | numbers are re-placed every frame around their TARGET (they follow it), same clean-spot rule, hysteresis so they do not hop |
| D5 | K.O. call collides with the final damage number (b26 23.2 s) and sits on top of fighters; the result band covers fighters | event notifications | fixed `A.y + 0.33 A.h` call and `0.36` band | `fx.bannerAt`: the band (and its call) goes to the first height (0.36 / 0.2 / 0.56 / 0.72 of the arena) clear of both fighters' footprints; a number under the call gives way |
| D6 | Cold-open line (`SEASON 2 OPENER`, `REMATCH!`, `WHO WINS?`) drawn over the fighters on frame 0 = the thumbnail / Reel cover (b01, b26) | video composition | hook drawn after the fighters at a fixed height where the spawn positions are | hook height chosen clear of the fighters' frame-0 footprints (`fx.spawnBoxes`, identical in every render worker) and drawn UNDER everything that moves |
| D7 | HP bar / crown cut off by the arena top when a fighter is at the ceiling (b26 21.5 s) | UI layout | bar + crown always above the circle | `hpGeom` flips the bar + crown below the circle when there is no room; the renderer and the placement code use the same boxes |
| D8 | Flail reads as a mace (header icon, slack chain) | sprite rendering | chain drawn as 5 small solid links only at the physics link bodies (gaps, low contrast); header icon chain 6 px straight, fitted down to 2x | chain drawn as alternating open ring / edge-on links every 22 px along the REAL chain path (eye -> links -> ball surface); header icon with 4 interlocking links sagging to a hanging ball, at 3x |
| D9 | Challenge result card readable for only ~0.6 s; looked faded in the last frames (ch 61.0 s) | challenge config + composition | result shown 0.9 s after TIME! + 0.25 s fade, but the video ended 1.8 s after TIME! | challenge result in at 0.5 s (0.2 s fade) and held >= 3.2 s (`CHALLENGE_RESULT_HOLD`); band placed clear of the weapon / dummy |
| D10 | Challenge objective unclear: `1000 IN 60 S?`, `BOW vs 1000 DMG`, `0/1000 DMG` | challenge config | terse registry ui strings | two-line hook `CAN BOW DEAL / 1,000 DAMAGE?` ({WEAPON} filled), header `1,000 DMG`, unit `DAMAGE`, longer/taller bar, larger clock; pixel font gained `,` (it rendered `1?000`) |
| D11 | Battle result card readable only ~0.95 s on S2 (loop) jobs | composition | loop band delay 0.55 s + extra hold 0.3 s | band delay 0.35 s, extra hold 0.5 s (the existing <= 0.5 s cap): ~1.35 s fully readable |
| D12 | `DEMO 1/5 - BATTLE 01 (5 Dec midnight)` burned into the compilation | demo-compilation script | my scratch `demo.sh` used ffmpeg drawtext on the clips it joined (the individual job videos were never touched) | `scripts/review-compilation.js`: slates BETWEEN clips, clips copied unaltered, refuses an output folder in or around a job folder, checks input hashes; regression test bans drawtext / demo labels in all publishing code |
| D13 | REMATCH could be awarded on a rerun by the slot's own earlier attempt; meetings published after the slot time counted | season metadata | `lastMeeting(beforeIso: now)` without excluding the slot's run key | meetings must be published before the SLOT time and from another run key |

Checked and correct (no change): `SEASON 2 OPENER` only on manifest battle 1; episode numbers come from the
manifest slot (reruns keep them); the exhibition has no episode / season and carries EXHIBITION + NEW;
CHAMPION = hammer, the #1 of the published Season 1 finale. Dates: the manifest still has Battle 01 = 5 Dec;
the real start date is open (user decision) and will be set by regenerating the manifest.

Investigated, no change made (data):
- Composition / vertical space: over 252 battles (6 matchups x 7 arenas x 6 seeds) the higher fighter's
  median height is 44 % down the arena and both fighters are in the lower half only 45 % of fight frames
  (pendulum 42 %, twin_ledges 34 %). The action uses the whole height, so a zooming camera would crop it
  about half of the time; the arena (= physics world) was left as is.
- Sprite boundaries: colour pixels of fighter sprites pass the visible arena edge by <= 10 px (one sprite
  pixel, the outline half-pixel around the colliders) in 2.6 % of fighter-frames, 3 frames by 10-20 px:
  colliders and walls agree; nothing to fix without changing physics.

## 3. 1,000-damage challenge: achievability (60 seeds each, headless)

| weapon / arena | success | damage p10 / p50 / p90 |
|---|---|---|
| bow / ice_rink (the scheduled one) | 40 % | 676 / 917 / 1000 |
| bow / open | 13 % | 640 / 802 / 1000 |
| bow / bounce_pads | 10 % | 590 / 775 / 980 |
| bow / twin_ledges | 3 % | 17 / 182 / 819 |
| sword, hammer, shield / ice_rink | 0 % | ~170 / ~260 / ~370 |

The demo's 983/1000 FAILED is honest and typical. Keep 1,000 for bow on ice_rink (40 %: real suspense).
Recommendation: drop twin_ledges (3 %) from this challenge's allowed arenas, and if a melee weapon is ever
scheduled use ~300 (its p50 is ~260). The countdown (ceil seconds from release) and the 20-segment bar
(floor of the fraction) match the counter; the result card shows the engine's own numbers.

## 4. Visual QA system

- `scripts/visual-review.js <job dir>`: contact sheet of 10 moments picked from the job's own events
  (opening, end of overlay, first hit, ability charging, activation, hit/miss, damage popup, densest
  second, K.O., result) + optional extra times; full-res frames kept for crops.
- `engine/layout_audit.js`: replays the battle headlessly and checks every frame's overlay boxes. Runs in
  the worker after every battle render as QA group `layout`; critical overlaps lasting >= 0.1 s fail the job.

## 5. Tests added

`tests/overlay.test.js` (10 tests): HUD bounds for every scenario x every 1- and 2-ability loadout x both
sides; the 2ND WIND collision case; hpGeom flip; placement rules; layout audit across a 10-case x 3-seed
matrix (1/2 abilities, crowded arenas, flail); no drawtext / demo labels in publishing code; the review
compilation guards; flail chain sampling + ring link; REMATCH history rule; pixel-font coverage of every
on-screen string. Updated: challenge hook/unit expectations, loop timing readability.

## 6. Results

- Full suite in dev: 346 / 346 pass (was 336 before the sprint; +10 overlay tests).
- Physics unchanged: 144 / 144 seed x arena fight hashes identical to the pre-sprint engine; the five demo
  battles re-rendered with the same winners and durations (sword 20.9 s, shield 19.9 s, hammer 22.9 s,
  challenge FAILED 983 / 1000, hammer 22.8 s).
- Layout audit on the re-renders: no critical overlap (b01 1394, b04 1335, b26 1514, exh 1506 frames; crowded
  and ceiling stress cases 1167 / 954 frames). Over 84 headless battles, ability labels are visible >= 97 % of
  their life at p10 (none lost) and damage numbers step aside in 0.3 % of frames.

## 7. Open items

- Ability battles: the header (shifted up for the HUD) still starts ~75 px from the top, inside the
  platforms' top overlay zone (pre-existing; unchanged by this sprint).
- Labels avoid HP stacks, numbers and each other, not weapon sprites: a label can touch a blade briefly.
- The result band is placed at the K.O. moment; a fighter that slides under it afterwards is covered (dimmed).
- Challenge jobs keep their own QA; the per-frame layout audit runs on battle jobs only.
- The Season 2 start date (manifest dates, rules.json window) is still to be decided.
