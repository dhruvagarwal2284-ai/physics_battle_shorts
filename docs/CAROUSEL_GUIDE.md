# Instagram carousel guide (weekly weapon leaderboard)

Every **Sunday at 18:00 IST** the channel posts the Season leaderboard twice:
- a YouTube Short (~12 s video of the table), and
- an Instagram **carousel** (swipeable still images), right after the Short.

The battle Reels need nothing extra. The carousel needs ONE thing set up once: a place on the
internet where its images can live, because Instagram only accepts images by public link (you can't
upload the files directly). We use the GitHub Pages site of the **code0r-ops** account for that.
That keeps channel files off your main GitHub (dhruvagarwal2284-ai).

---

## 1. What gets posted

**Slides** (1080x1350 JPEG, portrait, 1–10 per post):
1. **Standings**: the table (rank, W-L record, win %, avg damage, top hit).
2. **Champion card**: only in the Week 4 finale.
3. **Head-to-head grid**: every weapon's record against every other weapon.
4. **Highlight cards**: the season's best moments (max 2 per weapon).

**Caption** (generated, no spoilers beyond the published results):
```
Weapon Leaderboard 🏆 Season 1 · Week 2
4 weapons. Every weapon has fought every other weapon 2 times this season. Swipe for head-to-head ➡️
Who wins Season 1? Comment your pick 👇

#leaderboard #satisfying #animation #physics #battle
```

**When it posts and when it skips:**
| situation | what happens |
|---|---|
| normal Sunday | YouTube Short first, then the carousel |
| no complete round yet (every matchup published once this season) | nothing is posted that week (QA stops it) |
| the YouTube Short failed or upload is switched off | carousel is NOT posted (it always follows the Short) |
| `PAGES_GITHUB_TOKEN` missing | Short is posted, carousel skipped |
| `INSTAGRAM_UPLOAD_ENABLED=false` | Short is posted, carousel skipped |

## 2. One-time setup (about 5 minutes)

The website part already works: `https://code0r-ops.github.io` is live and the repo
`code0r-ops/code0r-ops.github.io` exists. The only missing piece is a **token**, a password-like key
that lets the engine save the slide images into that repo.

### Step 1: make the token on GitHub
1. Sign in to GitHub as **code0r-ops** (not your main account).
2. Click your avatar (top right), then **Settings**, then **Developer settings** (bottom of the left menu), then
   **Personal access tokens**, then **Fine-grained tokens**, then **Generate new token**.
3. Fill in:
   - **Token name:** `pbs-carousel`
   - **Expiration:** the longest it offers (e.g. 1 year). Put a reminder in your calendar a week before it expires.
   - **Resource owner:** `code0r-ops`
   - **Repository access:** **Only select repositories**, then pick `code0r-ops/code0r-ops.github.io`
   - **Permissions**, then **Repository permissions**, then **Contents**: **Read and write**
     (leave everything else as it is; "Metadata: Read-only" turns on by itself)
4. Click **Generate token** and copy it (it starts with `github_pat_`). GitHub shows it only once.

The token can only change files in that one website repo: nothing else on that account, and
nothing at all on your main account.

### Step 2: put it in `.env`
Open `physics_battle_shorts/.env` in a text editor and add this line (paste your token after the `=`,
no spaces or quotes):
```
PAGES_GITHUB_TOKEN=github_pat_xxxxxxxxxxxxxxxx
```
Save the file. **Don't paste the token in chat**, a commit or a screenshot. `.env` is git-ignored.

### Step 3: restart the engine
The engine reads `.env` only when it starts. Don't restart it while a battle is rendering
(23:55–00:30 and 15:55–16:30) or during the Sunday leaderboard (17:55–18:30).
Either tell me "token added" and I'll restart and check it, or run this in git-bash:
```
netstat -ano | grep "127.0.0.1:3810 .*LISTENING"     # last number = PID
taskkill -F -T -PID <PID>                            # the supervisor restarts it in ~30 s
```

### Step 4: check it
```
npm run pages:check
```
You want four `PASS` lines and `OK: the Sunday carousel can be hosted.` The check:
- confirms the token works and can see the repo,
- writes one small test file (`leaderboard/pages-check/check.txt`) into the website repo,
- waits until the website serves it (usually 30–90 s).

It never posts anything to Instagram or YouTube. If you only want to test the token without writing,
use `npm run pages:check -- --no-write`.

If a line says `FAIL`, it tells you what to fix:
| FAIL message | fix |
|---|---|
| `PAGES_GITHUB_TOKEN is empty` | Step 2 wasn't saved, or the engine wasn't restarted |
| `refused the token (401)` | the token is wrong, expired or deleted: make a new one |
| `cannot see ... (404)` | Repository access isn't set to the website repo |
| `can read but not write (403)` | Contents permission isn't "Read and write" |
| `did not serve it within ...` | in the repo, open Settings, then Pages: the source must be the `main` branch |

## 3. What happens on Sunday (nothing for you to do)
1. 18:00: n8n starts the weekly run and the engine builds this week's snapshot (table, video, slides).
2. QA checks it (complete rounds, video, 1–10 slides of exactly 1080x1350).
3. The Short is uploaded to YouTube.
4. The slides are saved to `code0r-ops.github.io/leaderboard/<date>/1.jpg, 2.jpg ...`, then posted as one carousel.
5. Telegram gets the summary (YouTube link + Instagram result).

Each week has its own run key (`pbs-lb-<Sunday date>`), so a retry in the same week never posts a
second leaderboard.

## 4. If something goes wrong
- **Carousel `failed`** (e.g. GitHub or Instagram refused): open n8n, workflow **PBS weekly — Weapon
  Leaderboard Sun 18:00 IST**, and click **Execute workflow** any time before next Sunday. The Short
  isn't uploaded again (it's already recorded); only the carousel is retried (max 3 attempts).
- **Carousel `uploading` (uncertain)**: Instagram timed out right at the moment of publishing, so the post
  may or may not exist. Retries are blocked on purpose. Check the Instagram profile, then tell me
  "it's there" or "it's not there" and I'll record it (it stays blocked until then).
- **Token expired**: the Short still posts; the carousel fails with `401`. Make a new token (Step 1),
  replace the line in `.env`, restart, and run `npm run pages:check`.
- **Change the posting time**: it's the `LB_SCHEDULE` in `scripts/build-n8n-workflows.js`. Ask me;
  it needs a rebuild and re-import of the workflow.

## 5. Making carousels work (Instagram tips)
- **Carousels are the follow post.** Reels bring strangers; a carousel tells them there's a running
  story (a season, a table, rivalries). Pin the latest leaderboard carousel to the profile
  (open the post, tap the three dots, then **Pin to your profile**) so new visitors see the season first.
- **Slide 1 decides the swipe.** It's the standings table with a clear #1 question. Don't change it into
  a plain title card.
- **Instagram may re-show a carousel** with slide 2 first to people who skipped it. That's why the
  head-to-head grid is slide 2: it works as a second cover.
- **Answer comments in the first hour** on Sunday; comments in the first hour push the post further.
- **Bio line that matches:** "Daily weapon battles · Season 1 tournament · new leaderboard every Sunday".
- Optional later: the leaderboard caption still uses `Comment your pick` and `#physics #battle`. The battle Reels
  switched to an emoji vote and `#fantasy`; say if you want the leaderboard to match.

## 6. Where things live
| what | where |
|---|---|
| slides + video + records | `output/leaderboards/<date>/` (`slides/`, `instagram.json`, `pages.json`) |
| hosted images | `https://code0r-ops.github.io/leaderboard/<date>/<n>.jpg` |
| settings | `.env`: `LEADERBOARD_ENABLED`, `PAGES_GITHUB_TOKEN`, `PAGES_GITHUB_REPO`, `PAGES_BASE_URL`, `INSTAGRAM_UPLOAD_ENABLED` |
| code | `service/leaderboard_instagram.js` (hosting + posting), `video/leaderboard_render.js` (slides) |
| full technical notes | `docs/LEADERBOARD.md` |
