# Weekly weapon leaderboard (seasons)

An extra weekly post: a YouTube Short (1080x1920, 60 fps, ~12 s) and an Instagram **carousel** of
still JPEG slides (1080x1350), every **Sunday 18:00 IST**. The two daily battle slots (21:00 and
23:00 IST) keep running unchanged. Off by default (`LEADERBOARD_ENABLED=false`).
The leaderboard exists to win followers, not views: every post is built so that someone who has
never seen the channel still gets action (the replay) and understands the table in one line.

## Seasons and rounds (`service/season.js`)

- **Season** = 4 weeks. Boundaries are Sunday 18:00 IST. Season 1 starts at
  `LEADERBOARD_SEASON_START` (a Sunday, default `2026-11-01`). Weekly posts are "Season N · Week
  1..4"; week 4 is the **finale**, after which every weapon is back to 0.
- **Roster** = the matchups registered when the season is first used, frozen in
  `<OUTPUT_DIR>/leaderboards/seasons/season_<n>.json`. A weapon added mid-season joins at the next
  season (its battles are listed as skipped until then).
- **Round** = every roster matchup published once (4 weapons → 6 battles, 3 per weapon).
- **Only complete rounds count.** Each matchup contributes its first *k* published battles of the
  season, where *k* = complete rounds. Every weapon therefore has the same number of battles and
  has met every rival equally often. Later battles are **pending** ("NEXT ROUND: 4 OF 6 BATTLES
  DONE") and count once the round completes; a deleted video holds its round back until that
  matchup is fought again.
- **Rotation** (`service/rotation.js`): the daily matchup pick first takes the roster matchup with
  the **fewest battles published this season**, then the least recently completed, then a
  run-key hash. Skipped uploads, deleted videos and QA renders are refilled automatically, so
  rounds complete evenly. Before season 1 (or without counts) it is the old least-recent rule.

## What it counts

- Only battles that were **published on YouTube**: job folders `<source>/YYYY-MM-DD/<job_id>/`
  whose `upload.json` says `status: "uploaded"` with a video id, uploaded inside the season and
  before the snapshot's cut-off (that Sunday 18:00 IST). `<source>` is
  `LEADERBOARD_SOURCE_DIR` (default `OUTPUT_DIR`); it is only ever read.
- Minus the exclude list: `service/leaderboard_exclude.json` (ships with `VEMin6GhPMY`, the
  2026-10-23 Sword vs Bow that was deleted from the channel) plus `LEADERBOARD_EXCLUDE_VIDEO_IDS`.
- Minus mirror matches (same weapon on both sides).
- A **weapon** is the fighter base type. Abilities and arenas are ignored.

**Ranking:** points (win 1, draw ½), then **head-to-head** points among the tied weapons, then
damage dealt minus damage taken, then KO wins, then name. A time-limit decision **with** a winner
counts as a win/loss; only a time limit without a winner is a draw.

**Week-over-week:** arrows compare with the latest earlier snapshot **of the same season** whose
YouTube upload is `uploaded`. Week 1 of every season shows no arrows.

**Champion + crown:** #1 of a finale whose YouTube upload is `uploaded` is the season champion.
During the next season that weapon wears a pixel **crown** above its HP bar in every battle it
fights (decided when the job is created, stored in `battle.json` as `presentation`, so re-renders
look the same; the simulation never reads it). The **Hall of Champions** adds a crown + `×N`
title count next to the weapon's name on later tables.

## What it renders

`video/leaderboard_draw.js` (browser painter) + `video/leaderboard_render.js` (Playwright canvas
capture → FFmpeg → music → ffprobe validation):

- **Replay intro (~2.6 s):** the real battle video around the season's biggest counted hit
  (`lb.replay`, cut on frame boundaries, with its own sound) under a one-line pixel banner
  ("SEASON 1 - BIGGEST HIT SO FAR"). Action on frame 0 for new viewers. Without a usable battle
  video the Short is the table alone.
- **Table:** `WEAPON LEADERBOARD`, `SEASON N - WEEK W OF 4`, and the plain explainer `EVERY WEAPON
  FOUGHT EVERY WEAPON K TIMES`. Rows reveal bottom-up under the `WHO IS #1?` hook; each row shows
  the W-L record (big), win %, avg damage and top hit. The next-round progress line sits under the
  board, then three highlight lines.
- **Finale:** hook `WHO WON THE SEASON?`, the crown drops onto #1, then `SWORD WINS SEASON 1`
  and `SEASON 2 STARTS NOW - EVERY WEAPON BACK TO 0`.
- **Carousel:** standings → (finale) champion card → **head-to-head grid** (row vs column W-L) →
  highlight cards (max 10 slides, at most 2 cards per weapon). JPEG only.
- **Watermark** `@PHYSICSBATTLELAB` (`LAYOUT.watermark`): dim pixel type inside the board, the
  same handle that is burned into every battle video (arena top-right corner, under the fighters).
- Sound: the procedural chiptune bed `video/music.js` + reveal blips (unchanged).

Packaging (`service/leaderboard.js`): title `Weapon Leaderboard 🏆 Season N · Week W` /
`Weapon Leaderboard 🏆 Season N Finale` (the champion is never in the title or description),
the format line `4 weapons. Every weapon has fought every other weapon K times this season.`,
one comment prompt, hashtags `#leaderboard #satisfying #animation #physics #battle`, category 24,
private by default. The overclaim gate (`packaging.OVERCLAIMS`) must pass.

## Snapshot folder

`<OUTPUT_DIR>/leaderboards/<YYYY-MM-DD>/` (the India date of that week's Sunday):

| file | |
|---|---|
| `request.json` | inputs (source dir, exclude ids, cut-off, render size) |
| `status.json` | queued / running / aggregating / rendering / slides / validating / complete / failed, attempts |
| `leaderboard.json` | season (n, week, rounds, champion...), standings, head-to-head, hall, highlights, replay pick, counted + pending battle ids, skipped battles, slide list |
| `metadata.json` | title, description, tags, category 24, Instagram caption, packaging gate |
| `video.mp4`, `thumbnail.png` | the Short (+ its last frame as the custom thumbnail) |
| `slides/<n>.jpg` | carousel slides |
| `qa.json` | the QA gate (see below) |
| `upload.json` | YouTube record (same rules as battle jobs, `service/uploads.js`) |
| `instagram.json`, `pages.json` | Instagram record; hosted slide URLs + carousel child ids |

**QA gate** (`service/leaderboard_qa.js`): a running season with >= 1 complete round, honest packaging,
all files present, ffprobe-valid video (h264, size, 60 fps, exact frame count, 7-17 s, AAC, clean decode,
non-blank), 1-10 slides that are JPEG and exactly 1080x1350, <= 8 MB each.

## Engine API (token = `ENGINE_API_KEY`, like the others)

| | |
|---|---|
| `GET /leaderboard` | snapshots + switch |
| `POST /leaderboard/generate` (token) | `{run_key: "pbs-lb-YYYY-MM-DD", render_size?: "1080x1920"/"720x1280"}` -> 202 queued / 200 reused / 409 (switch off, or failed 3 times). Idempotent per date: a queued/running/complete snapshot is reused; a snapshot whose upload is `uploaded`/`uploading` is never rendered again; a failed one is retried (max 3) |
| `GET /leaderboard/:id` | status, progress, files, slides, qa, standings, upload + Instagram records (+ metadata when complete) |
| `GET /leaderboard/:id/video`, `/thumbnail`, `/slides/:n.jpg` | only for complete, QA-passed snapshots |
| `GET/POST /leaderboard/:id/upload` | YouTube upload state (uploaded is final, `uploading` blocks until reconciled, max 3 attempts) |
| `GET /leaderboard/:id/instagram` | carousel record; `POST` (token) = manual reconciliation of an uncertain post |
| `POST /leaderboard/:id/instagram/publish` (token) | host + post the carousel; **always 200** + outcome |

Rendering runs in a child process (`service/leaderboard_worker.js`), one snapshot at a time; a
snapshot in flight when the engine stops is marked failed at the next start. `/automation/config`
exposes `leaderboard_enabled` and `leaderboard_pages_configured`; `/health` shows
`leaderboard_enabled`. `POST /runs` with `job_id: "lb_YYYYMMDD"` also stores `run.json` in the
snapshot folder.

## Instagram carousel (still images)

Instagram image posts only take a **public `image_url`**, so `service/leaderboard_instagram.js`:

1. records `uploading` in `instagram.json` (refused if posted, uncertain, 3 attempts used, or the
   snapshot's YouTube upload isn't `uploaded`; off unless `LEADERBOARD_ENABLED` and
   `INSTAGRAM_UPLOAD_ENABLED` and the Pages hosting is configured)
2. commits `slides/<n>.jpg` to `PAGES_GITHUB_REPO` at `leaderboard/<date>/<n>.jpg` via
   `PUT /repos/{repo}/contents/{path}` (skipped when the same bytes are already there)
3. polls `PAGES_BASE_URL/leaderboard/<date>/<n>.jpg?v=<sha>` until every slide answers 200 with
   `image/*` (max 5 min; the `?v=` avoids a cached 404 from before the commit)
4. one child container per slide (`image_url`, `is_carousel_item: true`) -> `CAROUSEL` container
   (`children`, caption; recorded at once) -> poll `FINISHED` -> `media_publish` -> permalink.
   A single slide is posted as a plain image.

Every failure before `media_publish`, and a clear 4xx there, is **definite** (`failed`, a rerun
this week may try again). A timeout / network error / 5xx / missing id at `media_publish` is
**uncertain**: the record stays `uploading` with the container id and every retry is refused until
a human checks the account and reconciles with `POST /leaderboard/:id/instagram` (token):
`{"status":"uploaded","media_id":"...","reconciled":true}` (found on the account) or
`{"status":"failed","reconciled":true}` (not there). Both tokens are scrubbed from every error and never
logged, recorded or returned. The Graph client is the battle Reels' `graphClient`.

## n8n workflow `n8n/leaderboard_weekly.json` (generated, imported INACTIVE)

`scripts/build-n8n-workflows.js` -> id `pbsLbWeekly00001`, name `PBS weekly — Weapon Leaderboard
Sun 18:00 IST`, `settings.timezone: Asia/Kolkata`, `errorWorkflow: pbsProdFailAlert1`:

Manual / Weekly Sunday 18:00 -> Run context (`pbs-lb-<this week's Sunday, IST>`: every retry or
manual run that week reuses the same snapshot) -> engine health (bounded) -> `/automation/config`
-> Leaderboard enabled? (off: ends quietly) -> `POST /leaderboard/generate` -> poll (10 s x 90)
-> QA gate -> upload record (uploaded: report only; uploading: STOP uncertain; switch off: mark
skipped) -> download -> **mark uploading** -> YouTube -> record video id at once -> thumbnail
(best effort) / classified errors -> final record -> Instagram carousel via the engine (continue on
error) -> `POST /runs` -> Telegram (continue on error, 3 tries).

The failure workflow now recognises `pbs-lb-...` run keys and says "Weapon Leaderboard FAILED".

## Go live (checklist)

1. `.env` (live): `LEADERBOARD_ENABLED=true` (optional `LEADERBOARD_SEASON_START`, default 2026-11-01); `PAGES_GITHUB_TOKEN=` a fine-grained token of the
   **code0r-ops** account with *Contents: read & write* on `code0r-ops/code0r-ops.github.io` only;
   check `PAGES_GITHUB_REPO` / `PAGES_BASE_URL` / `PAGES_GITHUB_BRANCH`.
2. Restart the engine between slots (it reads `.env` once; never while a battle slot renders).
   Check `/health` -> `leaderboard_enabled: true`, `/automation/config` ->
   `leaderboard_pages_configured: true`.
3. Dry run with uploads OFF: `npm run leaderboard:stats`; `npm run leaderboard:preview -- --out
   <scratch>`; look at the video and the slides.
4. Import (n8n stopped): `node scripts/n8n-setup.js --only=production_error_alert.json,leaderboard_weekly.json`
   (re-imports the failure workflow with the `pbs-lb-` fix and publishes it; leaves the daily
   battle workflow alone — a full `n8n:setup` would re-import it INACTIVE). Start n8n, wait for
   "Activated workflow".
5. Manual run in n8n with `YOUTUBE_UPLOAD_ENABLED=false` -> expect `skipped`, Telegram message.
   Then one PRIVATE upload; then the carousel (public at once on Instagram: there is no private
   post). Only then publish `pbsLbWeekly00001` (`n8n publish:workflow --id=pbsLbWeekly00001`).

## CLI

```
npm run leaderboard:stats   -- [--source DIR] [--date YYYY-MM-DD]          # read-only standings
npm run leaderboard:preview -- --out DIR [--source DIR] [--date ...] [--size 720x1280]
```
