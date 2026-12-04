#!/usr/bin/env node
// Leaderboard worker: builds ONE weekly snapshot in its own process (spawned by the engine
// service, like service/worker.js for battles), so rendering never blocks the HTTP server.
// Reads <dir>/request.json, writes leaderboard.json, metadata.json, video.mp4, thumbnail.png,
// slides/<n>.jpg and qa.json next to it, and reports to the parent as JSON lines on stdout:
//   {"type":"status"|"progress"|"log"|"done"|"error", ...}
//
// By hand (writes only into <dir>):   node service/leaderboard_worker.js <dir>
'use strict';

const fs = require('fs');
const path = require('path');

const dir = path.resolve(process.argv[2] || '');
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function buildSnapshot(snapDir, { emit = () => {} } = {}) {
  const logFile = path.join(snapDir, 'logs', 'job.log');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = (message) => { fs.appendFileSync(logFile, `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${message}\n`); emit({ type: 'log', message }); };
  const writeJson = (name, obj) => { const f = path.join(snapDir, name), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n'); fs.renameSync(tmp, f); };
  const req = JSON.parse(fs.readFileSync(path.join(snapDir, 'request.json'), 'utf8'));
  // Season >= 2: the points-table Reel (service/leaderboard_s2.js). Season 1 continues below unchanged.
  const L2 = require('./leaderboard_s2');
  if (L2.useSeason2(req.date, req.season_start || undefined)) return L2.buildSnapshotS2(snapDir, { emit, req });
  const L = require('./leaderboard');
  const R = require('../video/leaderboard_render');
  const { runLeaderboardQa } = require('./leaderboard_qa');
  const render = Object.assign({ width: 1080, height: 1920, fps: 60 }, req.render || {});

  emit({ type: 'status', status: 'aggregating' });
  const lb = L.buildLeaderboard({ sourceDir: req.source_dir, lbRoot: req.lb_root, date: req.date, exclude: new Set(req.exclude || []), until: req.until, seasonStart: req.season_start || undefined });
  lb.run_key = req.run_key || null;
  writeJson('leaderboard.json', lb);
  const metadata = L.buildLeaderboardMetadata(lb, { createdAt: req.created_at });
  writeJson('metadata.json', metadata);
  const S = lb.season;
  log(`season ${S.n} week ${S.week}${S.finale ? ' (finale)' : ''}: ${S.rounds} complete rounds = ${lb.total_battles} counted battles, ${S.pending} pending (${lb.skipped.length} skipped) -> ${lb.standings.map((s) => `${s.rank}.${s.weapon} ${s.wins}-${s.losses}`).join(' ')}`);

  const video = path.join(snapDir, 'video.mp4');
  for (const f of ['video.mp4', 'rejected_video.mp4', 'thumbnail.png']) fs.rmSync(path.join(snapDir, f), { force: true });
  fs.rmSync(path.join(snapDir, 'slides'), { recursive: true, force: true });
  let r = null;
  if (lb.season.rounds >= 1) {
    emit({ type: 'status', status: 'rendering' });
    r = await R.renderLeaderboardVideo({ lb, out: video, width: render.width, height: render.height, fps: render.fps, workers: req.workers, sourceDir: req.source_dir,
      log,
      onProgress: (f) => emit({ type: 'progress', progress: Math.floor(5 + 75 * f) }) });
    log(`video rendered (${r.totalFrames} frames, ${r.duration.toFixed(2)} s${r.replay ? `, opens on a ${r.replay.length.toFixed(1)} s replay of ${r.replay.folder}` : ', no replay intro'})${r.ok ? '' : ': INVALID ' + r.validation.problems.join('; ')}`);
    if (r.replay) { lb.replay_clip = r.replay; writeJson('leaderboard.json', lb); }
    // Thumbnail = the finished table (last frame).
    const src = r.ok ? video : r.invalidFile;
    if (src && fs.existsSync(src)) {
      const ff = require('../video/ffmpeg');
      const { spawnSync } = require('child_process');
      const s = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', Math.max(0, r.duration - 0.1).toFixed(3), '-i', src, '-frames:v', '1', '-update', '1', path.join(snapDir, 'thumbnail.png')], { encoding: 'utf8' });
      if (s.status !== 0) log(`thumbnail failed: ${s.stderr}`);
    }
    emit({ type: 'status', status: 'slides' });
    const slides = await R.renderSlides({ lb, outDir: path.join(snapDir, 'slides') });
    lb.slides = slides.map((s, i) => ({ n: i + 1, file: `slides/${i + 1}.jpg`, kind: s.kind }));
    writeJson('leaderboard.json', lb);
    emit({ type: 'progress', progress: 95 });
  } else log(S.n ? 'no complete round yet this season: nothing to render' : 'season 1 has not started: nothing to render');

  emit({ type: 'status', status: 'validating' });
  const qa = runLeaderboardQa({ dir: snapDir, lb, metadata, validation: r ? r.validation : null, render, totalFrames: r ? r.totalFrames : 0, slides: (lb.slides || []).map((s) => s.file) });
  writeJson('qa.json', qa);
  if (!qa.passed) {
    if (fs.existsSync(video)) fs.renameSync(video, path.join(snapDir, 'rejected_video.mp4'));
    if (r && r.invalidFile && fs.existsSync(r.invalidFile)) fs.renameSync(r.invalidFile, path.join(snapDir, 'rejected_video.mp4'));
    log(`QA FAILED: ${qa.failed.join(' | ')}`);
    return { ok: false, qa, error: `QA failed: ${qa.failed.join('; ')}`, stage: 'qa' };
  }
  log(`QA passed (${qa.checks.length} checks)`);
  return { ok: true, qa, summary: { season: S.n, week: lb.week, finale: S.finale, rounds: S.rounds, total_battles: lb.total_battles, standings: lb.standings.map((s) => ({ rank: s.rank, weapon: s.weapon, wins: s.wins, losses: s.losses, win_pct: s.win_pct })) } };
}

if (require.main === module) {
  buildSnapshot(dir, { emit: send }).then((out) => {
    if (out.ok) send({ type: 'done', summary: out.summary, qa: { passed: true, failed: [] } });
    else send({ type: 'error', error: out.error, stage: out.stage, qa: { passed: false, failed: out.qa.failed } });
    process.exitCode = out.ok ? 0 : 3;
  }, (e) => {
    try { fs.appendFileSync(path.join(dir, 'logs', 'job.log'), `ERROR ${e && e.stack ? e.stack : e}\n`); } catch (_) { /* no dir */ }
    const msg = String(e && e.message ? e.message : e);
    send({ type: 'error', error: msg.split('\n')[0].slice(0, 500), stage: /ffmpeg|ffprobe/i.test(msg) ? 'encoding' : /playwright|chromium|browser/i.test(msg) ? 'rendering' : 'engine' });
    process.exitCode = 1;
  });
}

module.exports = { buildSnapshot };
