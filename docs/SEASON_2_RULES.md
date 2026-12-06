# Season 2 rules (frozen before Battle 01)

Source of truth: `data/season2/rules.json` (rules v3, sha256 pinned in `tests/season2.test.js`) and the slot
manifest `data/season2/manifest.json` (built by `node scripts/season2_manifest.js` from `service/content_plan.js`;
the readable table is `docs/SEASON_2_SCHEDULE.md`). Code: `service/season2.js`, calendar: `service/season.js`.

## Restart (4 Dec 2026)
Season 2 first started on 29 Nov 2026 (rules v1). Its two posts (29 Nov 16:00, 30 Nov 00:00) were made by the old
engine, so the season was voided and restarted on Fri 4 Dec 18:00 IST with the finished Season 2 engine. Both posts
were deleted from YouTube (VzyKPXT50uY, ez7msi0d5oM, also in `service/leaderboard_exclude.json`) and are removed from Instagram by hand and their run keys
are not manifest slots, so nothing from 29 Nov - 4 Dec counts. The 4 Dec 16:00 slot was skipped.


## Second restart (11 Dec 2026)
The 4 Dec restart never posted an official battle: live posting was paused on 4 Dec ~17:05 IST for the quality
gate (docs/S2_QUALITY_SPRINT.md), before Battle 01. The same rules (v3: only dates and run keys changed; matchups,
arenas, events, abilities and scoring per battle number are identical) now run from Fri 11 Dec 18:00 IST. Nothing
from the 4 Dec window counts.
## Season
- Fri 11 Dec 2026 18:00 IST -> Sun 10 Jan 2027 18:00 IST. Weeks end on Sundays 18:00: 20 Dec (week 1 = 9 days),
  27 Dec, 3 Jan, 10 Jan (week 4 = finale). No leaderboard on Sun 13 Dec. Season 3 starts 10 Jan 18:00 and follows the
  normal 4-week Sunday grid.
- The S1 champion (hammer, #1 of the published 29 Nov finale) wears the crown in Season 2.
- Roster frozen: sword, bow, hammer, shield (6 matchups). Exhibition-only scenarios (`"exhibition_only": true`,
  Flail/Spear) never join the roster, the rotation or the table.
- 60 official battles at 00:00 and 16:00 IST from 12 Dec 00:00 (Battle 01, slot `S2-B001`, run key
  `pbs-2026-12-12-0000`) to 10 Jan 16:00 (Battle 60). Battle number, slot id and run key are fixed per slot:
  reruns and recoveries of a slot keep them.
- An official battle counts when the NEWEST job of its slot run key has a YouTube upload `uploaded` whose video id is
  not in `service/leaderboard_exclude.json`. Battles of other run keys (S1 catch-ups, the voided v1 posts, QA renders,
  exhibitions `pbs-exh-*`, community picks `pbs-cp-*`, bracket `pbs-ko-*`, challenges `pbs-ch-*`) never count.

## Matchup schedule and gameplay
- 10 battles per matchup, so every weapon plays 30. Never the same matchup twice in a row; 2-4 per matchup per week.
- Two abilities per fighter in 10 battles (every weapon exactly 5); one per fighter otherwise.
- Ruleset `s2` for every official battle: faster neutral escalation and a first hit within about 1 s
  (median first clear hit 0.47 s, video median ~23 s on unseen seeds). KO-only, as before.
- Starting side: each matchup alternates which fighter starts on the left (`swap_sides`).
- Rising spikes (arena event) in 7 battles from week 2: one-ability battles on open / center_block / steep_ramps /
  twin_ledges only. Hazard damage ~2-3% of all damage; split and length unchanged vs no event (60-seed sweep).
- Switches live in `data/season2/content_config.json` (ruleset s2, swap_sides on, arena_event on).

## Scoring and tie-breakers (frozen)
- Win 3, loss 0, draw 1 (KO-only battles do not draw; a 170 s safety-cap finish is decided on HP and scores as a
  win/loss).
- Ties on points, in order: (1) head-to-head points among the tied weapons, (2) head-to-head wins minus losses among
  them, (3) median fight duration of the weapon's KO wins (shorter first; no KO win = last), (4) sha256 of
  `pbs-season-2|<weapon>` ascending.

## Records, badges, cold open (decided at job creation, stored in battle.json `presentation`)
- Record tag: official W-L from LOWER-numbered battles already published when the job was created; never the current
  battle. 0-0 is not shown.
- Badges (max 2 per fighter): CHAMPION (S1 champion), `<n> WIN STREAK` (n >= 3 consecutive official wins), REMATCH
  (the fighter that lost the previous published meeting of the two weapons, any season).
- Cold open from facts: SEASON 2 OPENER on Battle 01 only; CHAMPION FIGHTS only when the champion fights; REMATCH! only
  when the two weapons met before (published); otherwise WHO WINS?. The manifest gives a rotating preference; an
  inapplicable preference falls back to WHO WINS?.
- Episode marker `SEASON 2 · BATTLE 014`; vote prompt rotates COMMENT YOUR PICK / WHO TAKES IT? / PICK A WINNER.
- Season-opening backdrop: open arena only, slots before Fri 18 Dec 18:00 IST (`opening_backdrop_used`).
- Loop-friendly ending (the last frame dissolves into frame 0).

## Planner (per official slot)
- The slot fixes the matchup, the arena, the ability count and the event. Groq only picks which abilities, the
  parameters and the title, through the strict schema.
- Arenas: weights v1 open 3, bounce_pads 3, spike_pit 3, pendulum 2, twin_ledges 2, ice_rink 1.25,
  center_block 1.25, steep_ramps 0.5 (from battle 33 = week 3); minimum exposure 3 (steep_ramps 2); never one of the
  last 2 arenas; at most 2 in any 6; the full (matchup, arena, ability count, cold-open) combination never repeats
  within 12 battles.
- Sunday reviews may change weights for weeks that have NOT started (new manifest version; every slot up to
  `frozen_through_battle` stays byte-identical) and the switches in `data/season2/content_config.json`
  with a `from_battle` in the next week. Past battles are never rewritten.
  Command: `node scripts/season2_manifest.js --reweight <weights.json> --freeze-through <last battle of the started
  week> --note "<why>"`; `--check` and tests/season2.test.js verify it.
- Guards: an official slot or special cannot be planned or generated more than 10 min before its time (HTTP 409);
  `/generate` rejects a plan whose matchup differs from its slot.
- Every official job's battle.json `content` block records planned vs actual factors for the Sunday report.

## Knockout bracket (separate from the points table)
- All four weapons qualify; seeds from the official standings through Battle 54 (the last slot before the semifinal):
  SF1 seed 1 v seed 4 (Thu 7 Jan 20:00, `pbs-ko-sf1-2027-01-07`), SF2 seed 2 v seed 3 (Fri 8 Jan 20:00,
  `pbs-ko-sf2-2027-01-08`), final (Sat 9 Jan 20:00, `pbs-ko-final-2027-01-09`). Open arena, s2 ruleset, the higher
  seed starts on the left.
- Final winner = Season 2 champion (crown in Season 3). #1 after Battle 60 = Regular-season No. 1 (a separate honour).

## Specials (never official; posted by the `PBS specials` n8n workflow, 12:00 + 20:00 IST)
| what | when (IST) | run keys |
|---|---|---|
| weekly challenge | Sat 19 / 26 Dec, Sat 2 / 9 Jan 12:00 | `pbs-ch-<date>`: 1000 damage in 60 s, break 10 structures, survive the hazards, champion vs its S1 best |
| community pick | Wed 16 / 23 / 30 Dec, Wed 6 Jan 20:00 | `pbs-cp-<date>`; needs `data/community_pick/<date>.json` (see below) |
| Flail exhibition | Mon 28 Dec 20:00 | `pbs-exh-2026-12-28` (vs the champion, a recommended arena, NEW + EXHIBITION tags) |
| Spear exhibition | Thu 31 Dec 20:00 | `pbs-exh-2026-12-31` |
| bracket | 7 Jan, 8 Jan, 9 Jan 20:00 | see above |

- Challenges need no LLM: the registry definition fixes weapon, arena and rules; the seed comes from the run key.
  The video is rendered by `service/challenge.js` inside a normal engine job (QA, YouTube, Reel as a battle).
- Community pick: read the votes in the comments, then write the input before Wednesday 20:00:
  `node main.js community-pick --date 2026-12-16 --scenario sword_vs_bow [--arena open] --votes-note "..."`.
  Without the file the special is skipped and Telegram says so once.
- A special is "due" for 90 min after its time (`GET /season2/special-due`); the workflow's retry passes
  (+20 / +45 min) only redo a failed special, like the daily slots.

## Read-only endpoints
`GET /season2/rules`, `/season2/manifest`, `/season2/slot/<run_key>`, `/season2/snapshot?as_of=<ISO>`,
`/season2/bracket`, `/season2/specials`, `/season2/special-due[?at=<ISO>]`.
