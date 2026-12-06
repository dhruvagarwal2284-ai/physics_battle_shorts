#!/usr/bin/env node
// Job worker: runs ONE generation job in its own process (spawned by the engine
// service), so a crash, a hung browser or a heavy render never blocks the HTTP
// server. Reads <jobDir>/battle.json, writes the artifacts next to it and reports
// progress to the parent as JSON lines on stdout: {"type":"status"|"progress"|"log"|"done"|"error", ...}
//
// It can also be run by hand:   node service/worker.js <jobDir>
'use strict';

const fs = require('fs');
const path = require('path');

const jobDir = path.resolve(process.argv[2] || '');
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const logFile = path.join(jobDir, 'logs', 'job.log');
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
function log(message) {
  fs.appendFileSync(logFile, `[${stamp()}] ${message}\n`);
  send({ type: 'log', message });
}
const writeJson = (name, obj) => {
  const f = path.join(jobDir, name), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, f);
};

async function main() {
  fs.mkdirSync(path.join(jobDir, 'logs'), { recursive: true });
  const job = JSON.parse(fs.readFileSync(path.join(jobDir, 'battle.json'), 'utf8'));
  const { plan, render } = job;
  if (plan.challenge) {
    // Season 2 weekly challenge: rendered by service/challenge.js, mapped onto the job files.
    const r = await require('./challenge_job').runChallengeJob({ jobDir, job, log, send });
    if (!r.ok) {
      log(`QA FAILED: ${r.qa.failed.join(' | ')}`);
      const v = path.join(jobDir, 'video.mp4');
      if (fs.existsSync(v)) fs.renameSync(v, path.join(jobDir, 'rejected_video.mp4'));
      send({ type: 'error', error: `QA failed: ${r.qa.failed.join('; ')}`, stage: 'qa', qa: r.qa });
      return 3;
    }
    log(`QA passed (${r.qa.checks.length} checks); challenge job complete in ${r.seconds} s`);
    send({ type: 'done', result: r.result, seconds: r.seconds });
    return 0;
  }
  const registry = require('./registry');
  const { produceVideo } = require('../video/produce');
  const { runQa } = require('./qa');
  const { buildResult, buildMetadata, thumbnailTime } = require('./artifacts');

  const { scenario, defs, spec, effective } = registry.resolve(plan);
  if (job.presentation) scenario.presentation = job.presentation; // crown etc.; presentation only
  const video = path.join(jobDir, 'video.mp4');
  // Overall progress weights per phase.
  const W = { simulating: [0, 5], rendering: [5, 88], encoding: [88, 92], validating: [92, 97] };
  let lastPct = -1;
  const t0 = Date.now();
  log(`job started: ${plan.scenario_id} seed ${plan.seed} arena ${plan.arena} ${render.width}x${render.height}@${render.fps}`);

  const r = await produceVideo({
    scenario, defs, seed: plan.seed, fps: render.fps, width: render.width, height: render.height, out: video,
    audio: render.audio,
    music: render.music !== false,
    loudness: render.loudness === true && render.audio !== false, // absent (Season 1 battle.json) = legacy mix
    expect: { minDuration: 1, maxDuration: 600 }, // hard duration limits are enforced by the QA gate
    onPhase: (p, info) => {
      if (p === 'simulated') {
        const sm = info.summary;
        log(`simulation complete: ${sm.winner ? sm.winner + ' wins' : 'draw'} (${sm.decision}) at ${(sm.koTime || sm.duration).toFixed(1)} s, ${info.totalFrames} frames`);
        return;
      }
      send({ type: 'status', status: p });
      log(p === 'simulating' ? 'simulation started' : p === 'rendering' ? 'rendering started' : p === 'encoding' ? 'rendering complete; encoding audio + mux' : 'encoding complete; validating');
    },
    onProgress: (p, f) => {
      const [a, b] = W[p] || [0, 0];
      const pct = Math.floor(a + (b - a) * f);
      if (pct !== lastPct) { lastPct = pct; send({ type: 'progress', progress: pct }); }
    },
  });
  if (r.divergence) log(`WARNING ${r.divergence}`);

  // Thumbnail (and Instagram cover): the pre-fight countdown frame, from the finished video.
  const thumb = path.join(jobDir, 'thumbnail.png');
  let thumbOk = false;
  const thumbT = thumbnailTime(r.summary, r.battle.state.events, render.fps);
  if (fs.existsSync(r.ok ? video : (r.invalidFile || ''))) {
    const ff = require('../video/ffmpeg');
    const { spawnSync } = require('child_process');
    const t = thumbT;
    const s = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t.toFixed(3), '-i', r.ok ? video : r.invalidFile, '-frames:v', '1', '-update', '1', thumb], { encoding: 'utf8' });
    thumbOk = s.status === 0 && fs.existsSync(thumb);
    if (!thumbOk) log(`thumbnail failed: ${s.stderr}`);
  }

  const events = r.battle.state.events;
  const result = buildResult({ plan, summary: r.summary, events, jobId: job.job_id, effective });
  const qa = runQa({ plan, spec, summary: r.summary, events, validation: r.validation, render, totalFrames: r.totalFrames, divergence: r.divergence, fightStart: r.battle.state.fightStart, loudness: r.loudness });
  // Layout audit (engine/layout_audit.js): replays the battle headlessly and checks the overlay boxes the
  // renderer draws (bounded ability HUD, labels, damage numbers, HP stacks, the K.O. call). A critical
  // overlap fails QA like any other check; flagged ones are only reported.
  try {
    const { auditScenario } = require('../engine/layout_audit');
    const au = auditScenario({ scenario, defs, seed: plan.seed, fps: render.fps });
    const flagged = Object.keys(au.counts).filter((k) => !au.critical.some((c) => c.startsWith(k))).map((k) => `${k} ${au.counts[k]}f`);
    qa.layout = { frames: au.frames, counts: au.counts, runs: au.runs, hud: au.hud, critical: au.critical };
    qa.checks.push({ group: 'layout', name: 'overlay layout', pass: au.passed, detail: au.passed ? `no critical overlap in ${au.frames} frames${flagged.length ? `; flagged: ${flagged.join(', ')}` : ''}` : au.critical.join('; ') });
    if (!au.passed) { qa.passed = false; qa.failed.push(`overlay layout: ${au.critical.join('; ')}`); }
  } catch (e) {
    qa.checks.push({ group: 'layout', name: 'overlay layout', pass: false, detail: `audit error: ${e.message}` });
    qa.passed = false; qa.failed.push(`overlay layout: audit error: ${e.message}`);
  }
  if (!thumbOk) { qa.passed = false; qa.failed.push('thumbnail: could not be extracted'); qa.checks.push({ group: 'file', name: 'thumbnail', pass: false, detail: 'could not be extracted' }); }
  result.qa = { passed: qa.passed, failed: qa.failed };
  writeJson('result.json', result);
  writeJson('qa.json', qa);
  writeJson('events.json', events);
  // Packaging inputs, all known before the fight: the starting "DMG ~X" of each fighter
  // (a fresh, unstepped battle), and how often this matchup was already published.
  const { createBattle } = require('../engine/battle');
  const fresh = createBattle({ Matter: require('matter-js'), scenario, defs, objects: require('../engine/objects'), layout: require('../engine/layout').LAYOUT, seed: plan.seed, fps: render.fps });
  const startPower = Object.fromEntries(fresh.state.combatants.map((c) => [c.name, c.currentPower]));
  const { publishedHistory } = require('./packaging');
  const published = publishedHistory(path.resolve(jobDir, '..', '..'));
  const metadata = buildMetadata({
    plan, spec, result, jobId: job.job_id, createdAt: job.created_at, events,
    startPower, thumbTime: thumbT,
    round: 1 + published.filter((p) => p.scenario_id === plan.scenario_id && p.job_id !== job.job_id).length,
    publishedTitles: published.filter((p) => p.job_id !== job.job_id).map((p) => p.title).filter(Boolean),
    abilityName: (id) => { const a = registry.getAbility(id); return (a && a.display_name) || id; },
    arenaName: (id) => { const a = registry.load().arenas[id]; return (a && a.name) || id; },
  });
  writeJson('metadata.json', metadata);

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (!qa.passed) {
    log(`QA FAILED: ${qa.failed.join(' | ')}`);
    // Keep the failed video for inspection, but under a name nothing will pick up for upload.
    if (fs.existsSync(video)) fs.renameSync(video, path.join(jobDir, 'rejected_video.mp4'));
    if (r.invalidFile && fs.existsSync(r.invalidFile)) fs.renameSync(r.invalidFile, path.join(jobDir, 'rejected_video.mp4'));
    send({ type: 'error', error: `QA failed: ${qa.failed.join('; ')}`, stage: 'qa', qa });
    return 3;
  }
  log(`QA passed (${qa.checks.length} checks); job complete in ${secs} s`);
  send({ type: 'done', result, seconds: +secs });
  return 0;
}

main().then((code) => process.exit(code), (e) => {
  try { log(`ERROR ${e && e.stack ? e.stack : e}`); } catch (_) { /* no job dir */ }
  const msg = String(e && e.message ? e.message : e);
  const stage = /ffmpeg|ffprobe/i.test(msg) ? 'encoding' : /playwright|chromium|browser/i.test(msg) ? 'rendering' : 'engine';
  send({ type: 'error', error: msg.split('\n')[0].slice(0, 500), stage });
  process.exit(1);
});
