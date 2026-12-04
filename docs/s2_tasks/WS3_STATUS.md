# WS3 presentation — status (2026-11-29 13:45 IST)

DONE (all gated on battle.json `presentation.*`; absent field = nothing drawn):
- engine/layout.js: coldOpen, episode, tag, newTag, preFight, loop {bandDelay 0.55, fade 0.35, extraHold 0.3}, safe {120/1555/930 from 960}.
- engine/glyphs.js: middle dot '·'.
- engine/renderer.js: pure `s2Layout(pres, L, sides, headerNames)` (exported) + drawing hunks:
  cold_open.text replaces the hook (one fit rule); episode marker replaces SEASON n; tag/tag_secondary board chip
  (EXHIBITION / COMMUNITY PICK / bracket tag.text); NEW chip beside the new fighter's header name (matched by name,
  survives a swapped header); pre-fight card (records in team colour, <=2 badges, vote prompt) in the lower arena,
  fades 1.8-2.2 s; card rows in SCREEN order when state.swapSides; loop: band at KO+0.55, dissolve over the last
  0.35 s into a frame-0 snapshot (last frame == frame 0 pixel-exact; construction render wrapped in save/restore).
- engine/battle.js: result hold + loop.extraHold (0.3 s) only when presentation.loop === true.
- tests/presentation_s2.test.js (10 tests): safe-zone boxes, no-field = no piece, glyph coverage, fit rule,
  real presentationForSpecial shapes, swap order, sim untouched + loop length, rendered pixel checks.

VERIFIED: S1 identity live vs dev 28/28 decoded frames (scratch ws3/s1_live.json, s1_cmp2.txt);
3 generate renders (scratch ws3/r2/v_c1|c2|c3swap.mp4) reviewed; full suite 266/266.

OPEN: header + bottom stats are not side-swapped for swap_sides yet (WS1's renderer hunk); the S2 card already
follows the screen side.
