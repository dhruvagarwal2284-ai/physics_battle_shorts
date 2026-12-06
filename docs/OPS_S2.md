# Season 2 operations: state, your actions, safety rules

Updated 30 Nov 2026, 14:30 IST. Plain-language companion to `docs/SERVER_GUIDE.md`.

## 00. Season 2 moved to 11 Dec 2026 (dev copy, 7 Dec; supersedes the dates in section 0)

- Live posting has been paused since 4 Dec ~17:05 IST (docs/S2_QUALITY_SPRINT.md), so the 4 Dec season never
  posted. The dev copy now runs Season 2 from Fri 11 Dec 18:00 -> Sun 10 Jan 18:00 IST: Battle 01 = Sat 12 Dec
  00:00 (`pbs-2026-12-12-0000`), leaderboards Sun 20 / 27 Dec + 3 Jan + finale 10 Jan (none on 13 Dec), bracket
  7 - 9 Jan, community picks Wed 16 / 23 / 30 Dec + 6 Jan. Same content per battle number; rules v3.
- To go live: install the dev copy with the usual backed-up script and turn n8n back on (re-enable its scheduled
  task) before Sat 12 Dec 00:00 IST. Not done yet.

## 0. Restart on 4 Dec 2026 (read this first; sections below are the 30 Nov state)

- Season 2 v1 (started 29 Nov on the old engine) was voided. Its two posts were deleted: YouTube
  VzyKPXT50uY + ez7msi0d5oM (also in `service/leaderboard_exclude.json`). The two Instagram Reels
  (instagram.com/reel/DgVIjVWKSJ_ and /reel/DgVpnWcKo6I) must be deleted by hand in the app: the API token
  is not allowed to delete media (error #10).
  Slots after 30 Nov had failed (Groq DNS errors) or never ran; the 4 Dec 16:00 slot was skipped.
- Season 2 now runs on the finished engine: Fri 4 Dec 18:00 -> Sun 3 Jan 18:00 IST, 60 battles
  (Battle 01 = Sat 5 Dec 00:00), leaderboards Sun 13 / 20 / 27 Dec + finale 3 Jan (none on 6 Dec),
  bracket 31 Dec - 2 Jan, specials 12:00 / 20:00. Rules: `docs/SEASON_2_RULES.md`; table:
  `docs/SEASON_2_SCHEDULE.md`.
- Installed 4 Dec ~16:45 IST from the dev copy: tests 336/336, fight physics bit-identical to before
  (144/144 hashes), n8n workflows re-imported; active: daily Shorts, failure alert, Sunday leaderboard
  and the new "PBS specials" workflow. Backups: `../backups/pbs_live_pre_s2_restart_20261204_163805`
  (code tar + n8n database).
- Your weekly job: before each Wednesday 20:00 community pick (9 / 16 / 23 / 30 Dec), read the votes and run
  `node main.js community-pick --date <YYYY-MM-DD> --scenario <matchup> --votes-note "..."`.
  Without it that special is skipped (Telegram tells you once).


## 1. Where things stand (with evidence)

| Item | State | Evidence |
|---|---|---|
| Missed posts | all recovered | `output/runs.jsonl` success records: Season 1 finale leaderboard 29 Nov 20:47 IST, 29 Nov 16:00 slot at 20:48, 30 Nov 00:00 slot at 01:37, catch-ups 26 Nov 16:00 at 04:02 and 28 Nov 00:00 at 08:03 (30 Nov) |
| Queue | empty | engine /health 14:22 IST: active 0, queued 0, YouTube public + Instagram + leaderboard on |
| PC services | running | scheduled tasks PhysicsBattleShorts-Engine and -n8n both Running (restarted by logon after the 29 Nov 19:02 reboot) |
| Season 2 Stage 1 | NOT installed yet | install script ready, runs tonight (below) |
| Season 2 Stage 2 | being prepared | s2 gameplay, loudness, presentation, flail/spear exhibitions, rising_spikes, report + Sunday summary, S2 leaderboard Reel |
| Oracle server | not created | no `~/.ssh/oracle_pbs` key, no Oracle config on this PC |
| YouTube thumbnails | failing | 61 of 65 uploads (every one since 25 Oct) got 403 "doesn't have permissions to upload and set custom video thumbnails" = channel not phone-verified |
| YouTube Analytics | not connected | n8n's YouTube sign-in asks for upload/manage scopes only, not `yt-analytics.readonly` |

Why posts were missed in the last week (all on this PC): the laptop slept 27 Nov 23:34 ->
28 Nov 20:25; internet name lookups failed (`ENOTFOUND` at "Check plan") at 16:04/16:24/16:49
on 29 Nov and 00:04/00:24/00:49 on 30 Nov, so every retry of those two slots failed; the
29 Nov 18:00 leaderboard upload lost its connection ("upload outcome uncertain"); a Windows
restart on 29 Nov 19:02.


## 2. Your actions, in order

1. **Tonight 18:45-21:30 IST: install Season 2 Stage 1.** In Git Bash:
   `bash "C:/Users/agarw/AppData/Local/hermes/cache/scratch/pbs_s2/core/merge_stage1.sh" --dry-run`
   then, if it ends without ABORT, the same command without `--dry-run`. It checks the engine is
   idle, backs up the live copy, restarts the engine and rolls back by itself if a check fails.
   Don't run it outside that window (the script refuses anyway).
2. **Phone-verify the YouTube channel** at https://www.youtube.com/verify (signed in as the
   channel; choose India, get the code by SMS, enter it). This lifts the ~10 uploads/day cap
   and the thumbnail 403s. Then check https://www.youtube.com/features shows
   "Custom thumbnails" as enabled (it can take up to 24 h).
3. **Check the Google sign-in app is "In production".** https://console.cloud.google.com ->
   pick the project whose OAuth client n8n's YouTube credential uses -> **Google Auth Platform**
   -> **Audience** (older screens: APIs & Services -> OAuth consent screen) -> "Publishing status".
   - "In production": nothing to do.
   - "Testing": click **Publish app** -> **Confirm**. In Testing, YouTube's sign-in dies every
     7 days, which would stop an unattended server weekly. After publishing, reconnect the
     YouTube credential once in the n8n editor (outside the protected windows below) so the new,
     long-lived sign-in replaces the 7-day one. A "Google hasn't verified this app" screen is
     normal for your own app: Advanced -> continue.
4. **Optional: YouTube Analytics** (views/watch time in the Sunday report). Skip unless you want
   it. It needs the "YouTube Analytics API" enabled in the same Google Cloud project and one
   extra sign-in with the `yt-analytics.readonly` permission, which I set up with you; you only
   click Allow in the browser. Nothing else depends on it.
5. **Season 2 Stage 2 install** when core says it is ready (same kind of evening window and
   script; core sends the exact command).
6. **Oracle Part A** (`docs/SERVER_GUIDE.md`): SSH key, account, Pay As You Go, server,
   send me the IP. Any day; it does not touch the channel. I then do Part B up to "verified,
   quiet" without any effect on the PC.
7. **Server cut-over** (with me, after Stage 2 has run at least one clean slot so the server
   gets the final code): a weekday 09:00-14:00 IST, so the 16:00 slot is the first one we
   watch on the server. Order: PC schedule OFF first, then the server ON (never both).
   Missed slots, if any, are caught up from the server afterwards, 2 h apart and 2 h clear of
   the regular slots.


## 3. Protected windows (no installs, restarts, cut-over or Windows updates)

- every day **23:55-00:30** and **15:55-16:30 IST** (slot start to YouTube + Reel done)
- Sunday **17:55-18:30 IST** (leaderboard)
- also avoid the retry tails right after them (00:30-01:30, 16:30-17:30, Sunday 18:30-19:30)
  while a job or upload is still running. The server scripts (`go-live.sh`) refuse inside these
  windows by themselves.


## 4. Power settings while the PC is still the live publisher

Checked 30 Nov 14:20 IST: power plan Balanced; sleep = Never (plugged in and on battery);
hibernate = Never when plugged in; Windows Update active hours 11:00-03:00 (covers all slots
and the 00:00 retries). Keep it that way, and:
- keep the charger plugged in; when plugged in, closing the lid should "Do nothing"
  (Control Panel -> Power Options -> Choose what closing the lid does);
- the keep-awake helper started for the catch-ups (since 29 Nov 20:46) is gone after any restart;
  the "Never sleep" setting above is what really protects the slots;
- after a restart, sign in to Windows: the engine and n8n start only at sign-in (on 29 Nov
  they came back at 19:03-19:04, one minute after the 19:02 restart). A restart without
  sign-in = no posts. The server removes this problem.


## 5. Network outages: what protects a slot today, what the server changes

Today (implemented):
- the battle planner (Groq) is retried after 15, 30, 45, 60 and 60 s, inside a 300 s budget;
- the whole slot is retried by n8n at +20 and +45 min (00:20/00:45, 16:20/16:45);
- if the engine cannot be reached, n8n leaves a record that the engine picks up on restart, and
  the Telegram failure alert fires.
- A DNS or internet outage longer than ~50 min still loses the slot (29-30 Nov: two slots).

What the server move fixes: no sleep, no restart-without-sign-in, a datacenter internet line
and DNS instead of the campus/home connection, and a 5-minute monitor that alerts when a slot
has no success record 75 min after it started. What it does not fix: outages at Groq,
YouTube or Instagram themselves, and the YouTube upload cap (fixed by step 2 above).

PROPOSAL, not implemented: two later retry passes, e.g. +90 and +180 min (01:30/03:00 and
17:30/19:00). Pros: survives a 1-3 h outage without manual catch-up. Costs: a late post gets
less audience; each pass that reaches the upload step uses one of the daily uploads (~10/day
until the channel is verified) and YouTube API quota; the 16:00 slot's +90 pass (17:30) must
finish before the Sunday 17:55 leaderboard window or be skipped on Sundays; the same
"already posted / upload in flight" checks as the existing passes are needed to avoid double
posts. Decide after the server move, when outages should already be rarer.


## 6. Server move and rollback (summary)

Full steps: `docs/SERVER_GUIDE.md` Part B. Scripts (`scripts/server/`, tested offline):
`setup.sh`, `sync-to-server.sh` (code / output / output-since / secrets / pull-output-since),
`rewrite-job-dirs.js`, `quiet-mode.sh`, `verify-on-server.sh`, `go-live.sh`, `rollback.sh`,
`pbs-monitor.js` (cron every 5 min, Telegram alerts if `/etc/pbs/monitor.env` exists).
The code copy is whatever is live on the PC at that moment, minus `output/`, `.env` and
`node_modules` (those move in their own steps or are reinstalled).
Rollback: `rollback.sh` on the server, copy its new output back to the PC, then re-enable the
PC tasks - never both publishing at once.
