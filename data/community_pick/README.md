# Community pick input (Season 2)

One file per weekly COMMUNITY PICK exhibition: `data/community_pick/<YYYY-MM-DD>.json`, where the date is
a planned community-pick special in `service/content_plan.js` `specials()` (2026-12-02, -09, -16, -23).
Core's planner reads it when that run key fires (`service/server.js` `readCommunityPick`): it validates it
again, fixes the matchup (and the arena / abilities when given), and tags the video COMMUNITY PICK.
Community picks are exhibitions: they never count for the official standings.

## Entering the result (a person types it; comments are never scraped or interpreted)

```
node main.js community-pick --date 2026-12-02 --scenario sword_vs_bow --arena open \
  --abilities-a flame_slash --abilities-b piercing_arrow \
  --votes-note "pinned comment poll 1 Dec: 41 votes, 23 for sword vs bow in open" --dry-run
```

- `--dry-run` only validates and prints; drop it to write the file. An existing file is never replaced
  without `--force`.
- Checks (the same as the planner's): `service/validate.js validatePlan` against the registry
  (scenario, arena allowed for that matchup, each ability registered and allowed for that weapon, ability
  count), the date must be a planned community-pick date, `votes_note` is required (max 300 chars), and an
  exhibition-only fighter (flail, spear) needs `--allow-new-fighters`.
- Errors name the field and exit with code 2, e.g.
  `community_pick.arena: unknown arena "moon"; allowed: center_block, open, ...`.

## File format

```json
{
  "scenario_id": "sword_vs_bow",
  "arena": "open",
  "abilities": { "fighter_a": ["flame_slash"], "fighter_b": ["piercing_arrow"] },
  "allow_new_fighters": false,
  "votes_note": "pinned comment poll 1 Dec: 41 votes, 23 for sword vs bow in open",
  "entered_at": "2026-12-01T18:00:00.000Z"
}
```

`arena`, `abilities` and `allow_new_fighters` are optional (absent = the planner chooses / no abilities /
official fighters only). `example.json` in this folder is a sample only; it is never read by the planner.
