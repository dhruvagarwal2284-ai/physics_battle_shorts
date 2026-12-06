# Season 2: damage tally on the result card, pre-fight card placement (dev, 5 Dec 2026)

Presentation-only changes in `physics_battle_shorts_dev`, plus one service fix (challenge job isolation).
The simulation is unchanged: 144/144 physics reproducibility hashes are identical to the live baseline.

## 1. No running damage tally under the board

- Before: each fighter's `Damage: N` counter (+ its `+N` pops, the dim `DMG ~X` line and the bow's
  `Arrows: N`) sat at y 1648-1750, inside the platforms' bottom caption zone (`safe.bottom` 1555).
- Now battles draw nothing below the board (`engine/renderer.js drawStats` only draws the challenge HUD;
  `LAYOUT.stats` removed). The floating damage numbers at each hit are unchanged.
- The result card gets one row per fighter, in screen order and team colour: `<NAME> DAMAGE <total>`
  (`fx.dmg`, summed from the real damage events, = summary `damageDealt` = result.json `damage_by`).
  Rows: HP LEFT / HITS (time-out: TIME UP / HP LEFT), both damage rows, ABILITIES USED with abilities.
- The card is one row taller (fx `bandSize` down 230, 280 with abilities). Its top margin is 136 px above the
  centre (was 150; `RESULT_UP` in the renderer = fx `bandSize.up`), so a card at the top of the board ends
  14 px higher and no longer rests on the winner's HP bar (Battle 01: 87 of 124 frames touching by up to
  5 px before, 0 after). The post-K.O. pre-pass still picks the card height that keeps the winner clear.

## 2. Pre-fight card placement

- The card (records, badges, vote prompt) shows for the first 2.2 s, drawn under the action.
- The produce pre-pass (`engine/fx.js applyPrePass`, used by `video/produce.js` and the layout audit) records
  every frame from frame 0 to 2.2 s: fighter footprints (body + chain + HP stack), rotated weapon chunks,
  every arrow on screen (flying, stuck, loose, embedded), HP circles / bars / crowns, damage numbers, ability
  labels, and the arena scenery (fixed obstacles, pendulum logs and chains).
- A card height is clear when none of those touches any drawn card piece (+6 px) at any frame. Candidates:
  the usual spot first, then a 12 px grid over the board, nearest first. Every candidate lies inside the
  board, so the platform safe zones are respected.
- The cold-open line has priority (applyPrePass): among the clear card heights the first one that still
  leaves the line a height with no covered frame is used; if none does, the card is not shown (or keeps the
  first clear height when hiding it would not help the line). With no clear height at all the card is not
  shown (`prefight_slot = -1`). The card is never forced into an unsafe position.
- QA: critical audit check `card_crossed` (a single frame fails the job).

### Measured show rate (384 audited battles: 8 matchups incl. Flail / Spear x 8 arenas x 2 seeds x 3 card variants)

| card content | shown | suppressed |
|---|---|---|
| records + badges + vote prompt (mid-season) | 37 % (47/128) | 63 % |
| badges + vote prompt | 52 % (67/128) | 48 % |
| vote prompt only | 66 % (85/128) | 34 % |

When shown, the card sits at its usual spot in 102 of 199 cases (median shift 0 px, 90th percentile 141 px).
It is suppressed because both fighters drop from their mid-board spawn to the floor through the centre in
the first 2 s (and bow fights leave arrows in walls and the floor), so every full-width height gets crossed.

## 3. Cold-open line and the arena scenery

- Fixed scenery (ledges, blocks, spike strips) is drawn in the static layer UNDER the cold-open line, so it
  never hides it. Keeping the line off the scenery is a preference: it crosses scenery only when every other
  height would be covered by something that moves (fighters, weapons, arrows, pendulums, HP stacks).
- The audit reports a crossing as `hook_on_scenery` (flagged, not failing). An intermediate version banned
  such heights outright; that left 10 of 192 audited challenges (champion_vs_s1_best on center_block) with an
  objective covered by the fighters (`hook_covered`): a real readability failure in place of a cosmetic one.

## 4. Challenge jobs: one workspace per job

- Before: every challenge job rendered into the shared `<code>/output/challenges/<id>/<date>/`, whatever
  output folder the engine was given; two jobs for the same challenge and date shared `video.mp4` and the
  render temporaries (`.video.wav`, ...). Two concurrent review renders collided (EPERM, failed job).
- Now (`service/challenge_job.js`): each job renders in `<jobDir>/challenge/` inside the requested output
  folder. After QA passes, only its record (plan.json, result.json + job_id) is published to
  `<output>/challenges/<id>/<date>/` by atomic rename of a job-unique temporary file. The job then removes its
  own workspace's duplicate video and temporaries, nothing else. "Best recorded" reads the same output folder.

## Tests

- `tests/tally_prefight.test.js`: no pixels below the board; team-coloured damage rows inside the band; card
  choice clear at every frame or suppressed; resting arrows count; drawn pieces = placed pieces; scenery
  preference for the line (crossing flagged, not failed); audit fails a forced crossed card.
- `tests/prefight_hook_priority.test.js`: the card yields to the line (3 regression battles); a challenge
  objective crosses the centre block only when every other height would be covered, audit passes; the
  Battle 01 result card no longer touches the winner.
- `tests/challenge_isolation.test.js`: two real worker processes render the same challenge + date in parallel
  into one output folder; both complete with QA passed, own workspaces, one published record, a foreign
  temporary file untouched (fails on the previous code: one job exits 1); cleanup touches only its own files.
- `tests/season2_propose.test.js`: the season window derived from its start date; proposal tooling.
