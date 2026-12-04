# Season 2 implementation: shared contract (dev copy)

Work happens ONLY in `D:\mywork\projects\yt content engine of simple physics sims\physics_battle_shorts_dev`.
The live project `...\physics_battle_shorts` runs the public daily schedule. Never edit it, never
start/stop its engine (port 3810) or n8n (5678), and never run n8n commands (import/execute/publish).
Read-only access to the live `output/` is allowed for data (history, stats).

Source of truth: `docs/SEASON_1_REPORT.md`, `.hermes/plans/2026-11-28_223000-season-2-plan.md`,
`docs/SEASON_2_RESEARCH.md`, `docs/ARENAS_RESEARCH.md`, and the Season 2 implementation brief (copied
into every workstream's task).

## Global rules (every workstream)
- No git commands of any kind.
- No publishing: never call YouTube, Instagram, GitHub Pages, Telegram or Groq. The dev copy has no `.env`,
  keep it that way. Tests use mocks.
- No new npm dependencies.
- Don't weaken or delete existing tests or QA checks. Add tests for new behaviour.
- Season 1 must stay reproducible: every simulation change is OFF unless the plan opts in (`ruleset: 's2'`,
  `swap_sides`, `arena_event`, new fighters). Old plans (no such fields) must give bit-identical
  `[summary, events]`. Check with the bit-identity script (see Tools).
- Every new presentation element is drawn ONLY when its `presentation.*` field is present. Season 1
  battle.json files must render exactly as before.
- Pixel-art identity stays: flat colours, pixel font (`engine/glyphs.js`), 1-px outlines, no glow, gradients,
  big cards or particle storms. Keep new text out of the platform overlay zones: bottom ~19% (y > ~1555),
  top 120 px, right ~150 px from mid-height down.
- Shared files: edit with small, targeted `patch` calls only (never rewrite a whole shared file with
  write_file), re-read before each patch, and stay inside your owned regions.
- Heavy CPU (balance sweeps, batch renders): use at most 8 parallel processes, and pause between
  23:45–00:45 and 15:45–16:45 IST (the live machine renders the daily slots then). IST = UTC+5:30;
  get the clock with `powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd HH:mm zzz'"`.
- If you start a dev engine server, use port 3830 + your workstream number, never 3810.
- Run the FULL suite before you report (`npm test > <scratch>/x.log 2>&1; echo exit=$?`, then grep
  `^ℹ (tests|pass|fail)` and `^✖`). Read results from the log, never through a pipe.
- Scratch: `C:\Users\agarw\AppData\Local\hermes\cache\scratch\pbs_s2\<workstream>\`.
- Back up each file you are about to change (first touch only) to
  `D:\mywork\projects\yt content engine of simple physics sims\backups\pbs_dev_s2_<workstream>_<YYYYmmdd_HHMMSS>\`.

## Plan fields (validated in service/validate.js, never shown to the LLM planner)
| field | type | default | meaning | owner |
|---|---|---|---|---|
| `ruleset` | `'s1' \| 's2'` | `'s1'` | `'s2'` turns on the combat tempo + first-hit changes (registry.resolve applies them) | WS1 gameplay |
| `swap_sides` | boolean | `false` | fighter_a starts on the RIGHT (whole start layout mirrored, HUD follows the fighter) | WS1 gameplay |
| `arena_event` | `null \| 'rising_spikes'` | `null` | timed arena event (warning → active → cooldown) | WS6 arena events |

The engine's content planner (core) sets these; Groq never sees them. `validatePlan` must accept them,
reject bad values with a field-named error, and omit them from the normalised plan when they are
default (so old plans hash identically).

## Render fields
| field | default for NEW requests | legacy (battle.json without it) | owner |
|---|---|---|---|
| `render.loudness` | `true` (two-pass loudnorm, -14 LUFS integrated, -1.0 dBTP) | `false` | WS4 audio |

## presentation contract (battle.json `presentation`, decided once at job creation by core)
All fields optional; absent = not drawn. The simulation never reads any of them.
```json
{
  "season": 2,
  "crown": "sword",
  "backdrop": "season_opening",
  "episode": { "season": 2, "battle": 14, "slot_id": "S2-B014", "text": "SEASON 2 · BATTLE 014" },
  "cold_open": { "type": "rematch", "text": "REMATCH!" },
  "records": {
    "fighter_a": { "weapon": "sword", "w": 6, "l": 2, "text": "SWORD 6-2 THIS SEASON" },
    "fighter_b": { "weapon": "bow", "w": 3, "l": 5, "text": "BOW 3-5 THIS SEASON" }
  },
  "badges": { "fighter_a": ["CHAMPION", "3 WIN STREAK"], "fighter_b": [] },
  "vote_prompt": { "type": "comment_pick", "text": "COMMENT YOUR PICK" },
  "tag": { "kind": "exhibition", "text": "EXHIBITION", "new_fighters": ["flail"] },
  "bracket": { "round": "semifinal", "match": 1, "seeds": { "fighter_a": 1, "fighter_b": 4 } },
  "loop": true
}
```
- cold_open types and texts: `who_wins` WHO WINS?, `rematch` REMATCH!, `season_opener` SEASON 2 OPENER,
  `champion_fights` CHAMPION FIGHTS. Text replaces LAYOUT.hook.text for that job only.
- vote_prompt types and texts: `comment_pick` COMMENT YOUR PICK, `who_takes` WHO TAKES IT?, `pick_winner` PICK A WINNER.
- badges: at most 2 per fighter drawn; values from {`CHAMPION`, `REMATCH`, `<n> WIN STREAK`}.
- tag kinds: `exhibition` EXHIBITION, `community_pick` COMMUNITY PICK, `new` NEW (pixel NEW tag next
  to the new fighter's name), `bracket` SEMIFINAL 1 / SEMIFINAL 2 / FINAL.
- `·` (middle dot) must exist in the pixel font.
- `loop: true` = use the loop-friendly ending (WS3).
- `backdrop` is only set by core when allowed (Season 2: open arena in opening week only).

## Workstreams and file ownership
| ws | name | owns (may create/edit) | may make small patches in |
|---|---|---|---|
| core | Season 2 competition + planning (parent agent) | `service/season.js`, `service/season2*.js`, `service/content_plan.js`, `service/rotation.js`, `service/server.js`, `service/jobs.js`, `service/schema.js`, `integrations/groq/planner.js`, `data/season2/**`, `docs/SEASON_2_RULES.md`, `tests/season2*.test.js`, `tests/content_plan.test.js`, README | anything, when wiring |
| WS1 | gameplay: tempo, first hit, swap sides, balance | `engine/battle.js` (tempo/spawn regions), `engine/scenario.js`, `scenarios/*.json`, `registry/scenarios/*.json`, `registry/arenas/*.json` (balance fields), `service/registry.js` (resolve), `service/validate.js` (plan fields), `tests/tempo*.test.js` | `engine/renderer.js` (HUD side mapping only) |
| WS2 | new weapons: Flail + Spear | `engine/objects/flail.js`, `engine/objects/spear.js`, `engine/objects/index.js`, `data/objects.json` (new entries), `data/abilities.json` (allowed_weapons for new fighters only), new `scenarios/*flail*/*spear*`, new `registry/scenarios/*flail*/*spear*`, `tests/new_weapons.test.js` | `engine/battle.js` (weapon-type branches), `engine/renderer.js` (sprite drawing for the new weapons), `video/audio.js` (new SFX cues) |
| WS3 | presentation: cold open, episode marker, records, badges, vote prompt, tags, loop ending | `engine/layout.js`, `engine/glyphs.js`, `engine/renderer.js`, `engine/fx.js`, `web/*`, `tests/presentation_s2.test.js` | `engine/battle.js` (end timing only for the loop, behind presentation.loop) |
| WS4 | audio loudness + QA | `video/ffmpeg.js`, `video/produce.js`, `video/audio.js` (mix balance), `service/qa.js`, `tests/loudness.test.js` | `service/validate.js` (render.loudness), `service/worker.js`, `main.js` |
| WS5 | report + Sunday Telegram summary | `scripts/report/**`, `service/report*.js`, `scripts/build-n8n-workflows.js`, `n8n/*.json` (regenerated), `package.json` (scripts), `tests/report*.test.js`, `tests/workflows.test.js` (additions) | |
| WS6 | arena events (rising spikes) | `engine/arena_events.js`, `registry/events/**`, `tests/arena_events.test.js` | `engine/battle.js` (event hook), `engine/arena.js`, `engine/renderer.js` (event drawing hook) |
| WS7 | leaderboard Reel + bracket graphic | `video/leaderboard_*.js`, `service/leaderboard*.js`, `tests/leaderboard*.test.js` | |
| WS8 | challenge mode + community pick input | `engine/challenge*.js`, `registry/challenges/**`, `service/challenge*.js`, `data/community_pick/**`, `tests/challenge*.test.js` | `engine/renderer.js` (challenge HUD hook), `main.js` (CLI command) |
| WS9 | ops / server readiness (read-only on live) | `docs/SERVER_GUIDE.md`, `docs/OPS_S2.md`, `scripts/server/**` | |

## Tools
Skill scripts (copy into scratch if you need to modify them):
`C:\Users\agarw\AppData\Local\hermes\skills\creative\physics-sim-video\scripts\` —
`bit_identity_hash.js` (save/compare `[summary, events]` hashes over scenarios × arenas × kits),
`arena_balance_grid.js`, `ability_balance.js`, `balance_probe.js`, `nav_probe.js`, `uncertainty_sweep.js`,
`contact_sheet.sh`, `season_report_*.js`. Run node scripts as `node.exe <script> ... > out.txt 2>&1`
(plain `node` in git-bash can print only "stdin is not a tty"). Keep each foreground command under ~590 s.
