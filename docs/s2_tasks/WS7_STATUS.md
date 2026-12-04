# WS7 status (leaderboard Reel + bracket graphic)

Updated 2026-11-30 03:25 IST (first run). Backup of pre-touch files:
../backups/pbs_dev_s2_ws7_20261130_032237/ (service/, scripts/, tests/, n8n/, video/).
Scratch: C:\Users\agarw\AppData\Local\hermes\cache\scratch\pbs_s2\ws7\

## Plan
- New, owned: service/leaderboard_s2.js (data from service/season2.js snapshot + bracketState, cards,
  replay pick, packaging/metadata with instagram.type 'reel', S2 QA, buildSnapshotS2),
  video/leaderboard_s2_draw.js (painter: standings + cards + bracket, safe zones, shared row sizes),
  video/leaderboard_s2_render.js (render S2 Short + bracket Short/graphic; reuses leaderboard_render's
  replay compose + ffmpeg), tests/leaderboard_s2.test.js.
- Season 1 files untouched except dispatch hunks: leaderboard_worker.js (season >= 2 -> S2 builder),
  leaderboard_instagram.js (season >= 2 / metadata.instagram.type 'reel' -> instagram.publishReel).
- Workflow (scripts/build-n8n-workflows.js, leaderboard only): QA gate accepts a Reel snapshot without
  slides; Instagram call timeout covers a Reel; summary says Reel/carousel. production_daily.json unchanged.

## Done (resume #1, 2026-11-30 13:20 IST; first run died 03:48 on HTTP 429)
- New: service/leaderboard_s2.js (data, cards, bracket, packaging, QA, buildSnapshotS2 + bracket.png,
  buildBracketS2), video/leaderboard_s2_draw.js, video/leaderboard_s2_render.js (timelineS2,
  renderS2Video, renderBracketStill, probeBoxes), service/leaderboard_s2_demo.js (MADE-UP results
  for previews/tests only).
- Hunks: leaderboard_worker.js dispatch; leaderboard_cli.js `bracket` + `--demo`; leaderboard_jobs.js
  standings[].points; leaderboard_instagram.publishLeaderboard (S1 carousel / S2+ publishReel);
  server.js one call (publishCarousel -> publishLeaderboard).
- Demo renders: output/previews/leaderboard_s2_demo/ (2026-12-13 week 2, 2026-12-27 finale, bracket_*).
- Visual review round 1: fixed WIN tag overlapping long names in the bracket, loser double-dim;
  bracket metadata '#1' counted as a hashtag -> '1. Sword'.
- Workflow: QA gate (reel -> no slides), IG timeout 600000 -> 2400000, Reel/carousel wording, pts for
  reels. Regenerated: only leaderboard_weekly.json changed (3 nodes: QA gate, Post carousel to
  Instagram options, Run summary); connections identical; WS5 tail intact; production_daily.json
  byte-identical to live (scratch wfdiff.js).
- S1 identity: scratch s1id.js — 4 live S1 snapshots route to S1; dev code == live code on same inputs.
- Fixes after review: AAC overhang (alignAac: table length chosen so the audio track overhangs the
  last video frame by <= 8 ms; otherwise ffmpeg.validate's last-frame sample fails, seen on real data).
  IG timeout reverted to 600000 (tests/workflows.test.js asserts <= 600000; not weakened).
- Previews (never posted): output/previews/leaderboard_s2_demo/{2026-12-13, 2026-12-27,
  bracket_2026-12-20, bracket_2026-12-27} (MADE-UP results, demo_source/), output/previews/
  leaderboard_s2_real/2026-12-06 (real live data, 1 battle). All QA passed; reviewed (tiles + full res).
- tests/leaderboard_s2.test.js 11/11. Full suite 2026-11-30 13:55: 315/315 pass.

## Open (for core / parent)
- Bracket Short is render-only (CLI `bracket`, buildBracketS2 -> metadata.instagram.type 'reel');
  no upload route/workflow posts it yet.
- n8n leaderboard IG timeout stays 10 min; a Reel needing all 5 rupload retries can outlast it (the
  engine still finishes + records; Telegram would say uncertain). Raising it needs the
  workflows.test.js bound changed (WS5/core call).
- docs/LEADERBOARD.md has no Season 2 section yet (not WS7-owned).
