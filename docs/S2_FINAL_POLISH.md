# Season 2 final visual polish (dev copy, 4 Dec 2026)

Scope: the four issues still open after the first quality sprint (docs/S2_QUALITY_SPRINT.md). Physics, seeds,
winners and K.O. times are untouched: every change is presentation (where things are drawn) or QA.
Nothing was installed into live, n8n was not touched, nothing was published, the Season 2 start date is
unchanged.

## 1. Platform UI safe zone

Zone (engine/layout.js `LAYOUT.safe`): top 220 px, bottom from y 1555, right-hand button column x > 930 from
y 960. 220 px is the most conservative of the two platforms (Instagram Reels' organic top bar and status
area reach ~200-220 px on a 1080x1920 frame; YouTube Shorts' top bar is shorter). It was 120 px.

How it is met without touching physics or moving UI into the fight:
- The physics arena (x 54, y 290, 972 x 1250 world units) is unchanged. On screen it is drawn as a *board*
  scaled by k = 10/11 (one 11-unit sprite pixel = exactly 10 screen px, so the pixel art stays crisp)
  with its bottom at y 1540 (`LAYOUT.board`, engine/overlay.js `boardRect` / `boardMap` / `screenLayout`).
  The board now starts at y 404, which frees the strip between the safe zone and the board.
- The header (FIGHTER vs FIGHTER, icons) is sized and placed per video by `OV.topLayout`: centred between
  the safe zone and the ability HUD / board, largest font <= 88 that fits (>= 56 in the worst case:
  long spear + flail icons with two ability rows; typical 64-88).
- The ability HUD (`OV.abilityHud`, `OV.hudBlockTop`) sits directly above the board; the challenge HUD
  (counter / unit / bar / timer / BEST line) likewise (`challenge_render.hudGeom`, BEST moved onto the
  clock's line so the block never reaches the board).
- Everything inside the board (episode marker, kind tag, credit, labels, numbers, result card) is laid
  out in screen space against the board; physical things (arena art, fighters, weapons, HP circles,
  effects) are drawn in world units under the board transform (engine/renderer.js `boardTx`).
- Season 2 leaderboards (video/leaderboard_s2_draw.js) use the same 220 px zone: header moved down
  (title 278, sub 362, explain 372 -> 412), standings board from y 440; the replay banner covers the battle
  header + HUD strip (0-404) and its text sits at 262 / 330. Season 1 leaderboard layouts are untouched
  (no Season 2 slot uses them).

Review visualisation (never in a published file): `node scripts/visual-review.js <job> --safe` shades the
platform zones red with a yellow line at 220 px and writes `safe_NN_<moment>.png` full-size copies next to
the normal frames. The job's video.mp4 is opened read-only; tests/overlay.test.js asserts that no file in
engine/ video/ service/ web/ contains the overlay label.

QA: the layout audit fails a job whose header, ability HUD or challenge HUD reaches into the top zone
(`safe_zone`) or whose header reaches the HUD (`hud_overlap`). Tests: every weapon pair x 0/1/2 ability
rows, header top >= 220, font >= 56, header above HUD above board.

## 2. Weapon-aware notification placement

engine/fx.js + engine/overlay.js, all in screen space:
- Obstacles. Hard (never covered): HP circles / bars / crowns, other ability labels, damage numbers, the
  K.O. / TIME! call, the opening line while it shows. Soft (avoided whenever possible): the real weapon
  sprites as rotated boxes (`weaponBoxes`: the sprite is cut into chunks along its current angle, so a
  diagonal sword or hammer yields a diagonal chain of small boxes, not one big axis-aligned box), the flail
  chain links and ball, flying arrows.
- Bounded candidates per label (15): above the HP stack, higher, beside it left/right, diagonals, below,
  lower, and as the safe external location the board's top strip (own side, other side, centre) and the
  same three along the bottom. Damage numbers have 15 spots in two rings around the target.
- `OV.placeTiered`: first a spot clean of hard and soft obstacles (keeping the previous spot while it stays
  clean); a weapon only grazing a label (<= 4 % of its area) does not count.
- Queueing: a new label with no clean spot waits up to 0.5 s; after that it takes the hard-clean spot with
  the least weapon overlap. A shown label that a weapon sweeps onto steps out after 0.25 s (its clock
  pauses) until a clean spot opens, at most 0.6 s in total; a label with no hard-clean spot steps out for up
  to 1.2 s. Labels are never dropped: their visible time only runs while shown.
- Measured over the regression set (359 ability labels): never-shown 0, visible-fraction p10 1.00;
  label frames on a weapon 0.2 % (was not measured / not avoided before); damage numbers on a weapon 6.5 %
  of number frames (27.6 % before the second ring), hidden 0.02 %.
- Label size unchanged (scale 5-6 pixel type).

## 3. Result card and K.O. presentation

Inspected sequence: K.O. call at the K.O. frame -> result card after `bandDelay` (0.35 s loop / 0.9 s) ->
hold (2.65 s+) -> loop dissolve. The simulation keeps running after the K.O. (bodies settle under gravity,
the loser ragdolls), and the card used to be placed from the positions at the K.O. moment, so the winner
could slide or bounce behind it.

Fix (no teleporting, no physics change, winner unchanged): `video/produce.js` already renders a headless
pass before capture; that pass now records every fighter's on-screen footprint for every frame after the
call (`fx.postKo`), and `fx.chooseResultBand` picks the card height (12 candidates across the board) that
keeps the winner (challenge: the weapon) out from behind it for the whole time the card is up (first: the
fewest frames the winner is > 20 % covered; then the least weighted overlap, winner 10x, loser 1x). The
choice is stored in the scenario (`result_band`) for the render pass; same seed -> same choice. The
opening line uses the same mechanism (`chooseHookSlot`, `hook_slot`, `hook_hold`): the height that stays
clear of fighters, weapons and HP stacks, never on the pre-fight card, and ending early (>= 0.75 s) if the
fight reaches it.

Challenge result: held >= 3.6 s after any end (time, goal, K.O.).

QA: `result_on_winner` (winner > 25 % behind the card for >= 0.3 s) is critical; `result_on_loser` is
reported only.

## 4. Challenge visual QA

engine/layout_audit.js now audits challenge jobs too (service/challenge.js adds `overlay_layout` to the
challenge QA, so a challenge job fails QA like a battle). Per frame:
- opening objective (2-line hook): > 5 % of a line covered by a sprite / weapon / HP stack for >= 0.2 s,
  lying on the pre-fight card, outside the board or above the safe zone;
- countdown / round calls and numbers: a number on the objective, on an HP circle, on the K.O. / TIME! call;
- counter, unit, progress bar, timer, BEST line: pairwise overlap, above the safe zone, reaching the board;
- ability labels (where a challenge has abilities) and damage popups: the battle rules;
- final result: COMPLETE / FAILED title, label and rows outside the board or above the safe zone
  (`result_clipped`), readable < 2.5 s (`result_short`), the weapon behind the card (`result_on_winner`).
Thresholds: critical when sustained >= 6 frames (0.1 s); weapon / result checks 18 frames; hook 12. Battle
checks are unchanged or stricter (nothing was relaxed).

Sweep (scratch audit_sweep.js): 8 matchups x 7 arenas x 1/2 abilities x seeds + every challenge x 4
weapons x 2 arenas x seeds, with a full Season 2 presentation (crown, records, badges, vote prompt).

## Results

See output/review/s2_final_polish_20261204/REPORT.md for the PASS/FAIL table, test logs and evidence.
