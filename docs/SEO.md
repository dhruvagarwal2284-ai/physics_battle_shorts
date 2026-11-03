# SEO and reach (titles, descriptions, tags, hashtags, languages)

Last update: 2026-11-03. Code: `service/packaging.js` (text) and `scripts/build-n8n-workflows.js`
(the "Set localizations" step in the production workflow).

## What the research showed
- **YouTube autocomplete (the searches people actually type):** the genre's own term is **"weapon ball"**: weapon ball fight / battle / tournament / animation / season 2 tournament. Matchup searches that show up: sword vs bow, hammer vs sword (+ "animation"), sword vs spear / axe / katana, bow vs crossbow. "physics battle" mostly brings up other topics (a physics teacher, a Roblox game).
- **Search results for those terms:** Earclacks ranks with very plain metadata: title, five hashtags `#satisfying #animation #physics #fantasy #rpg`, and five tags `satisfying, simulation, physics, fantasy, rpg`. Everything else on the results page is Minecraft, TABS or real-life sword-vs-bow videos.
- **Titles:** the plain `A ⚔️ VS 🏹 B` format stays (measured earlier: the top channels use it ~100% of the time and it's also the search phrase).
- **Shorts are found through the feed far more than through search.** Metadata mainly decides which audience a Short is tested on, plus search and other languages. The video's first seconds still decide whether it spreads.

## What every new upload now gets
| field | before | now |
|---|---|---|
| title | `Shield 🛡️ VS 🏹 Bow` | unchanged |
| description | title, comment prompt, hashtags | + one search line: `Shield vs Bow: a fantasy weapon battle animation. A new matchup every day in the weapon tournament, subscribe and pick your side.` |
| hashtags | `#shieldvsbow #satisfying #animation #physics #battle` | `#shieldvsbow #satisfying #animation #fantasy #physics` (the genre set; the first 3 show above the title) |
| tags | 9 | about 24 (≤500 chars): the matchup both ways + "animation" / "who would win", weapon battle, weapon vs weapon, weapon tournament, weapon ball battle, fantasy battle, medieval weapons, satisfying, simulation, pixel art, rpg, fantasy, the weapons, the ability names |
| languages | English only | title + description in 11 languages (es, pt, fr, de, it, ru, id, tr, hi, ja, ko), e.g. `Espada ⚔️ VS 🏹 Arco`. People whose YouTube is set to one of these see it in their language. |
| metadata language | not set (YouTube guessed Spanish audio on one video) | `en` text + `en` audio |

The no-spoiler and no-overclaim gate also checks the localized text. "weapon ball battle" appears only
in tags: our fighters aren't balls, so the term stays out of the visible title and description.

## Arena variety (from the stalled-video check)
The planner may no longer reuse the arena of either of the last 2 published uploads, and it is shown
how many videos each arena already has, so it prefers fresh ones. The engine log line shows
`arena X (avoid Y)`.

## Old videos
Only `Wi9wsNEk3Ao` (the stalled Shield VS Bow) has received the localizations so far: a live test,
with title, description and tags left unchanged. The other published videos keep their old text
unless we run the one-off update for them.
