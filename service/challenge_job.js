// A Season 2 weekly challenge rendered as a normal engine job (battle.json plan.challenge), so the
// specials workflow can QA-gate, upload and cross-post it exactly like a battle. The challenge
// itself (simulation, render, challenge QA) is service/challenge.js. This module only maps the
// result onto the job files the pipeline expects: video.mp4, thumbnail.png, result.json, qa.json,
// events.json, metadata.json (pre-fight facts only).
//
// Isolation: every job renders in its OWN workspace, <jobDir>/challenge/ (inside the requested output
// folder), so two jobs for the same challenge and date never share a file, a temporary render file or a
// cleanup. Only after the job's QA passes is its record (plan.json + result.json, no video) published to
// <output>/challenges/<id>/<date>/ for "best recorded" and the reports, by an atomic rename of a
// job-unique temporary file. The job then removes only its own workspace's duplicate video and temporaries.
'use strict';

const fs = require('fs');
const path = require('path');

const HASHTAGS = ['#shorts', '#weaponchallenge', '#weaponbattle', '#satisfying', '#animation'];

/** Upload metadata for a challenge plan (service/challenge.js buildPlan): pre-fight facts only. */
function challengeMetadata(cplan, { jobId, createdAt, thumbOffsetMs = 0 }) {
  const title = String(cplan.packaging.title).slice(0, 95);
  const description = [cplan.packaging.description, '', 'Comment your guess before it ends 👇', '', HASHTAGS.join(' ')].join('\n');
  const tags = [...new Set(['weapon challenge', `${cplan.weapon} challenge`, cplan.weapon, cplan.name, 'weapon battle', 'satisfying', 'animation', 'shorts'])].map((t) => String(t).slice(0, 60));
  return {
    job_id: jobId, kind: 'challenge', challenge_id: cplan.challenge_id,
    title, description, tags, category_id: '24', default_language: 'en', localizations: {},
    privacy_status: 'private', made_for_kids: false,
    instagram: { caption: `${title}\nComment your guess before it ends 👇\n\n${HASHTAGS.join(' ')}`, thumb_offset_ms: thumbOffsetMs, share_to_feed: true },
    reproduce: { challenge_id: cplan.challenge_id, weapon: cplan.weapon, arena: cplan.arena, seed: cplan.seed, date: cplan.date },
    created_at: createdAt,
  };
}

/**
 * Run the challenge job in `jobDir`. Returns { ok, result, qa, seconds } (qa in the battle QA shape:
 * {passed, failed[], checks[{group,name,pass,detail}]}).
 */
async function runChallengeJob({ jobDir, job, log, send }) {
  const C = require('./challenge');
  const { plan } = job;
  const t0 = Date.now();
  const def = C.getChallenge(plan.challenge.id);
  const cplan = C.buildPlan(def, { weapon: plan.challenge.weapon, arena: plan.arena, seed: plan.seed, date: plan.challenge.date });
  log(`challenge job: ${cplan.challenge_id} ${cplan.weapon} arena ${cplan.arena} seed ${cplan.seed}`);
  const W = { simulating: [0, 5], rendering: [5, 88], encoding: [88, 92], validating: [92, 97] };
  let lastPct = -1;
  // <output>/<date>/<job id>/ (service/jobs.js) -> the requested output root.
  const outputRoot = path.resolve(jobDir, '..', '..');
  const recordsRoot = path.join(outputRoot, 'challenges');
  const workDir = path.join(jobDir, 'challenge');
  const recordDir = C.outDirFor(cplan, recordsRoot);
  const { outDir, result: cres, run } = await C.runChallenge(cplan, {
    outDir: workDir, outRoot: recordsRoot, recordDir,
    size: { width: job.render.width, height: job.render.height },
    onPhase: (p) => { if (W[p]) send({ type: 'status', status: p }); },
    onProgress: (p, f) => { const [a, b] = W[p] || [0, 0]; const pct = Math.floor(a + (b - a) * f); if (pct !== lastPct) { lastPct = pct; send({ type: 'progress', progress: pct }); } },
  });
  const video = path.join(jobDir, 'video.mp4');
  const checks = cres.qa.checks.map((c) => ({ group: 'challenge', name: c.id, pass: !!c.ok, detail: c.detail }));
  const src = cres.video && cres.video.file ? path.join(outDir, cres.video.file) : null;
  if (src && fs.existsSync(src)) fs.copyFileSync(src, video);
  checks.push({ group: 'file', name: 'video', pass: fs.existsSync(video), detail: fs.existsSync(video) ? 'video.mp4' : 'missing' });
  // thumbnail = frame 0 (the challenge cover: goal + weapon, never the outcome)
  const thumb = path.join(jobDir, 'thumbnail.png');
  if (fs.existsSync(video)) {
    const ff = require('../video/ffmpeg');
    const { spawnSync } = require('child_process');
    spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '0', '-i', video, '-frames:v', '1', '-update', '1', thumb], { encoding: 'utf8' });
  }
  checks.push({ group: 'file', name: 'thumbnail', pass: fs.existsSync(thumb), detail: fs.existsSync(thumb) ? 'frame 0' : 'could not be extracted' });
  const failed = checks.filter((c) => !c.pass).map((c) => `${c.group}: ${c.name} (${c.detail})`);
  // This job's workspace only: drop the duplicate video (the job keeps video.mp4) and any render temporaries.
  cleanWorkspace(workDir);
  if (!failed.length) publishRecord(workDir, recordDir, job.job_id);
  const qa = { passed: !failed.length, failed, checks, challenge: { workspace: path.relative(jobDir, outDir), record_dir: failed.length ? null : path.relative(outputRoot, recordDir) } };
  const a = cres.actual || {};
  const result = {
    job_id: job.job_id, kind: 'challenge', challenge_id: cplan.challenge_id, scenario_id: plan.scenario_id, seed: plan.seed, arena: plan.arena,
    weapon: cplan.weapon, winner: null, decision: a.success ? 'complete' : 'failed', success: !!a.success,
    duration: cres.video && cres.video.info ? +Number(cres.video.info.duration).toFixed(2) : a.end_s,
    challenge: a, best_recorded: cres.best_recorded, qa: { passed: qa.passed, failed },
  };
  fs.writeFileSync(path.join(jobDir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  fs.writeFileSync(path.join(jobDir, 'qa.json'), JSON.stringify(qa, null, 2) + '\n');
  fs.writeFileSync(path.join(jobDir, 'events.json'), JSON.stringify(run.battle.state.events, null, 2) + '\n');
  fs.writeFileSync(path.join(jobDir, 'metadata.json'), JSON.stringify(challengeMetadata(cplan, { jobId: job.job_id, createdAt: job.created_at }), null, 2) + '\n');
  return { ok: qa.passed, result, qa, seconds: +((Date.now() - t0) / 1000).toFixed(1) };
}

/** Remove the render's leftovers from THIS job's own workspace (never touches another folder). */
function cleanWorkspace(workDir) {
  if (!fs.existsSync(workDir)) return;
  for (const f of fs.readdirSync(workDir)) {
    if (f === 'video.mp4' || f.startsWith('.')) fs.rmSync(path.join(workDir, f), { force: true });
  }
}

/**
 * Publish the job's challenge record (plan.json, result.json) to the shared dated folder. Each file is
 * written under a job-unique temporary name and renamed into place, so parallel jobs never see (or remove)
 * each other's partial files; the last finished job's record wins, as a rerun of the same slot should.
 */
function publishRecord(workDir, recordDir, jobId) {
  fs.mkdirSync(recordDir, { recursive: true });
  const tag = `${jobId}.${process.pid}.${Date.now()}`;
  for (const name of ['plan.json', 'result.json']) {
    const src = path.join(workDir, name);
    if (!fs.existsSync(src)) continue;
    let body = fs.readFileSync(src, 'utf8');
    if (name === 'result.json') { const r = JSON.parse(body); r.job_id = jobId; body = JSON.stringify(r, null, 2); }
    const tmp = path.join(recordDir, `.${name}.${tag}.tmp`);
    fs.writeFileSync(tmp, body);
    try { require('./uploads').renameRetry(tmp, path.join(recordDir, name)); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  }
}

module.exports = { runChallengeJob, challengeMetadata, HASHTAGS, cleanWorkspace, publishRecord };
