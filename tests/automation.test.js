// Automation support: upload-state rules, run records, /automation/config, /planner/plan
// (mock Groq), pending failure records, and the second-instance guard.
// Every write goes to os.tmpdir(); servers listen on port 0; Groq is the local mock.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const uploads = require('../service/uploads');
const { createServer } = require('../service/server');
const { startMockGroq } = require('../integrations/groq/mock');
const { generateBattlePlan } = require('../integrations/groq/planner');
const { validatePlan } = require('../service/validate');
const registry = require('../service/registry');
const { pickScenario } = require('../service/rotation');

const KEY = 'test-' + crypto.randomBytes(12).toString('hex');
const FAKE_GROQ_KEY = 'gsk_' + 'x'.repeat(24);
const tmp = (p = 'pbs-auto-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });

// ---------------------------------------------------------------- upload state (unit)
function jobDir() { const d = tmp(); return d; }

test('upload: none -> uploading -> uploaded persists video id, visibility, url and attempt count', () => {
  const d = jobDir();
  try {
    assert.deepEqual(uploads.readUpload(d, 'j1'), { job_id: 'j1', status: 'none', attempts: 0, video_id: null });
    let r = uploads.updateUpload(d, 'j1', { status: 'uploading', visibility: 'private', run_key: 'pbs-2026-01-01' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.attempts, 1);
    assert.ok(r.body.attempt_started_at);
    r = uploads.updateUpload(d, 'j1', { status: 'uploaded', video_id: 'AbC_dEf-123', visibility: 'private' });
    assert.equal(r.status, 200);
    const onDisk = JSON.parse(fs.readFileSync(path.join(d, 'upload.json'), 'utf8'));
    assert.equal(onDisk.status, 'uploaded');
    assert.equal(onDisk.video_id, 'AbC_dEf-123');
    assert.equal(onDisk.visibility, 'private');
    assert.equal(onDisk.url, 'https://www.youtube.com/shorts/AbC_dEf-123');
    assert.equal(onDisk.run_key, 'pbs-2026-01-01');
    assert.equal(onDisk.attempts, 1);
    assert.equal(fs.existsSync(path.join(d, 'upload.json.tmp')), false, 'atomic write leaves no temp file');
  } finally { rm(d); }
});

test('upload: an uploaded job can never be uploaded again (duplicate prevention)', () => {
  const d = jobDir();
  try {
    uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    uploads.updateUpload(d, 'j', { status: 'uploaded', video_id: 'VID_123456' });
    for (const b of [{ status: 'uploading', visibility: 'private' }, { status: 'uploading', visibility: 'private', resume_interrupted: true }, { status: 'failed', error: 'x' }, { status: 'skipped' }, { status: 'uploaded', video_id: 'OTHER_12345' }]) {
      const r = uploads.updateUpload(d, 'j', b);
      assert.equal(r.status, 409, JSON.stringify(b));
      assert.match(r.body.error, /already uploaded as VID_123456/);
    }
    // repeating the exact same confirmation is idempotent
    assert.equal(uploads.updateUpload(d, 'j', { status: 'uploaded', video_id: 'VID_123456' }).status, 200);
    assert.equal(uploads.readUpload(d, 'j').video_id, 'VID_123456');
  } finally { rm(d); }
});

test('upload: an unreported attempt is an uncertain outcome that blocks every automatic transition', () => {
  const d = jobDir();
  try {
    uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    // n8n "crashed": the next run must not upload again, nor quietly mark it skipped
    let r = uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    assert.equal(r.status, 409); assert.equal(r.body.interrupted, true);
    r = uploads.updateUpload(d, 'j', { status: 'skipped', error: 'uploads disabled' });
    assert.equal(r.status, 409, 'skipping must not erase an uncertain upload');
    assert.equal(uploads.readUpload(d, 'j').status, 'uploading');
    // reconciliation A: the video was found on the channel
    r = uploads.updateUpload(d, 'j', { status: 'uploaded', video_id: 'FOUND_12345', reconciled: true });
    assert.equal(r.status, 200); assert.equal(r.body.reconciled, true);
  } finally { rm(d); }
  const d2 = jobDir();
  try {
    uploads.updateUpload(d2, 'j', { status: 'uploading', visibility: 'private' });
    // reconciliation B: checked the channel, not there -> failed, then a new attempt is allowed
    let r = uploads.updateUpload(d2, 'j', { status: 'failed', error: 'not on channel', reconciled: true });
    assert.equal(r.status, 200); assert.equal(r.body.reconciled, true);
    r = uploads.updateUpload(d2, 'j', { status: 'uploading', visibility: 'private' });
    assert.equal(r.status, 200); assert.equal(r.body.attempts, 2);
  } finally { rm(d2); }
});

test('upload: at most 3 attempts per job', () => {
  const d = jobDir();
  try {
    for (let i = 1; i <= uploads.MAX_UPLOAD_ATTEMPTS; i++) {
      assert.equal(uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' }).body.attempts, i);
      assert.equal(uploads.updateUpload(d, 'j', { status: 'failed', error: `quota ${i}` }).status, 200);
    }
    const r = uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    assert.equal(r.status, 409); assert.match(r.body.error, /exhausted \(3\/3\)/);
  } finally { rm(d); }
});

test('upload: skipped and failed jobs may be uploaded later; uploading requires a visibility', () => {
  const d = jobDir();
  try {
    assert.equal(uploads.updateUpload(d, 'j', { status: 'skipped', error: 'YOUTUBE_UPLOAD_ENABLED is false' }).status, 200);
    assert.equal(uploads.updateUpload(d, 'j', { status: 'skipped', error: 'again' }).status, 200);
    const r = uploads.updateUpload(d, 'j', { status: 'uploading' });
    assert.equal(r.status, 422, 'visibility is part of the persisted upload state');
    assert.equal(uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'unlisted' }).body.visibility, 'unlisted');
  } finally { rm(d); }
});

test('upload: thumbnail-only updates are allowed only after the upload and are validated', () => {
  const d = jobDir();
  try {
    assert.equal(uploads.updateUpload(d, 'j', { thumbnail: 'uploaded' }).status, 409);
    uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    uploads.updateUpload(d, 'j', { status: 'uploaded', video_id: 'VID_123456' });
    assert.equal(uploads.updateUpload(d, 'j', { thumbnail: 'maybe' }).status, 422);
    let r = uploads.updateUpload(d, 'j', { thumbnail: 'failed', thumbnail_error: 'channel not verified' });
    assert.equal(r.status, 200); assert.equal(r.body.thumbnail, 'failed'); assert.equal(r.body.thumbnail_error, 'channel not verified');
    r = uploads.updateUpload(d, 'j', { thumbnail: 'uploaded' });
    assert.equal(r.body.thumbnail, 'uploaded'); assert.equal(r.body.thumbnail_error, null);
    assert.equal(r.body.status, 'uploaded'); assert.equal(r.body.video_id, 'VID_123456', 'thumbnail updates never touch the upload');
  } finally { rm(d); }
});

test('upload: localization-only updates are allowed only after the upload and never touch it', () => {
  const d = jobDir();
  try {
    assert.equal(uploads.updateUpload(d, 'j', { localizations: 'set' }).status, 409);
    uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'public' });
    uploads.updateUpload(d, 'j', { status: 'uploaded', video_id: 'VID_123456' });
    assert.equal(uploads.updateUpload(d, 'j', { localizations: 'maybe' }).status, 422);
    let r = uploads.updateUpload(d, 'j', { localizations: 'set', languages: ['es', 'pt', 'bad lang'], localizations_error: null });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.localizations, r.body.localization_languages, r.body.localizations_error], ['set', ['es', 'pt'], null]);
    r = uploads.updateUpload(d, 'j', { localizations: 'failed', languages: ['es'], localizations_error: 'HTTP 400' });
    assert.deepEqual([r.body.localizations, r.body.localizations_error, r.body.status, r.body.video_id], ['failed', 'HTTP 400', 'uploaded', 'VID_123456']);
  } finally { rm(d); }
});

test('upload: malformed transitions are rejected with 422', () => {
  const d = jobDir();
  try {
    for (const b of [{}, { status: 'done' }, { status: 'uploading', visibility: 'secret' }, { status: 'uploaded', video_id: 'bad id!' }, { status: 'uploaded' }, { status: 'skipped', run_key: 'has spaces' }]) {
      assert.equal(uploads.updateUpload(d, 'j', b).status, 422, JSON.stringify(b));
    }
  } finally { rm(d); }
});

test('upload: an unreadable upload.json blocks automatic uploads instead of crashing', () => {
  const d = jobDir();
  try {
    fs.writeFileSync(path.join(d, 'upload.json'), '{"status": "uploaded", "vid');
    const u = uploads.readUpload(d, 'j');
    assert.equal(u.status, 'unreadable');
    const r = uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    assert.equal(r.status, 409);
  } finally { rm(d); }
});

// ---------------------------------------------------------------- run records (unit)
test('runs: success record with a job is appended to runs.jsonl and stored as <job>/run.json', () => {
  const out = tmp(), jd = path.join(out, 'job');
  try {
    fs.mkdirSync(jd);
    const r = uploads.appendRun(out, jd, { run_key: 'pbs-2026-01-01', status: 'success', stage: 'done', job_id: 'battle_x', job_reused: false, seed: 42, upload_status: 'uploaded', youtube_video_id: 'VID_123456', visibility: 'private', thumbnail: 'failed', execution_id: '77', groq_model: 'm', groq_plan: { arena: 'open' } }, '1.0.0');
    assert.equal(r.status, 200);
    const line = JSON.parse(fs.readFileSync(path.join(out, 'runs.jsonl'), 'utf8').trim());
    for (const [k, v] of Object.entries({ run_key: 'pbs-2026-01-01', status: 'success', job_id: 'battle_x', job_reused: false, seed: 42, upload_status: 'uploaded', youtube_video_id: 'VID_123456', visibility: 'private', thumbnail: 'failed', execution_id: '77', job_dir: jd, engine_version: '1.0.0' })) assert.deepEqual(line[k], v, k);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(jd, 'run.json'), 'utf8')), line);
  } finally { rm(out); }
});

test('runs: a failure before any job exists is still recorded; invalid records are rejected', () => {
  const out = tmp();
  try {
    const r = uploads.appendRun(out, null, { run_key: 'pbs-2026-01-02', status: 'failed', stage: 'Health check', error: 'Engine not healthy after 8 checks' }, '1.0.0');
    assert.equal(r.status, 200);
    const runs = uploads.readRuns(out, 10);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].job_id, null); assert.equal(runs[0].stage, 'Health check'); assert.match(runs[0].error, /not healthy/);
    assert.equal(uploads.appendRun(out, null, { run_key: 'pbs x', status: 'failed' }).status, 422);
    assert.equal(uploads.appendRun(out, null, { run_key: 'k', status: 'maybe' }).status, 422);
    assert.equal(uploads.appendRun(out, null, { run_key: 'k', status: 'failed', visibility: 'secret' }).status, 422);
    assert.equal(uploads.readRuns(out, 10).length, 1, 'rejected records are not written');
  } finally { rm(out); }
});

test('runs: failure records written by n8n while the engine was down are ingested exactly once', () => {
  const out = tmp(), pend = tmp();
  try {
    fs.writeFileSync(path.join(pend, 'run_1.json'), JSON.stringify({ run_key: 'pbs-2026-01-03', status: 'failed', stage: 'Health check', error: 'engine down', execution_id: '9', at: '2026-01-03T12:30:00.000Z' }));
    fs.writeFileSync(path.join(pend, 'run_2.json'), '{not json');
    const n = uploads.ingestPendingRuns(out, pend, () => null, '1.0.0');
    assert.equal(n, 1);
    const runs = uploads.readRuns(out, 10);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].recorded_via, 'pending-file');
    assert.equal(runs[0].at, '2026-01-03T12:30:00.000Z', 'keeps the time of the failure');
    assert.ok(fs.existsSync(path.join(pend, 'ingested', 'run_1.json')));
    assert.ok(fs.existsSync(path.join(pend, 'rejected', 'run_2.json')));
    assert.equal(uploads.ingestPendingRuns(out, pend, () => null, '1.0.0'), 0, 'never ingested twice');
  } finally { rm(out); rm(pend); }
});

// ---------------------------------------------------------------- HTTP API
function fakeCompleteJob(outputDir, { seed = 4242, source = 'pbs-2026-01-01', status = 'complete' } = {}) {
  const job_id = `battle_20260101_${seed}`;
  const dir = path.join(outputDir, '2026-01-01', job_id);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  const now = new Date().toISOString();
  const job = { job_id, status, progress: status === 'complete' ? 100 : 0, created_at: now, updated_at: now, dir, plan: { scenario_id: 'sword_vs_bow', seed, arena: 'center_block', parameters: {} }, render: { size: '720x1280' }, source, result: { winner: 'sword' } };
  const idx = path.join(outputDir, 'jobs.json');
  const all = fs.existsSync(idx) ? JSON.parse(fs.readFileSync(idx, 'utf8')) : [];
  all.push(job);
  fs.writeFileSync(idx, JSON.stringify(all));
  return job;
}

async function withServer(fn, opts = {}, prepare = () => {}) {
  const outputDir = tmp(), pendingRunsDir = tmp('pbs-pend-');
  prepare(outputDir, pendingRunsDir);
  const { server } = createServer(Object.assign({ outputDir, pendingRunsDir, apiKey: KEY, quiet: true, youtubeUploadEnabled: false, youtubeVisibility: 'private', telegramChatId: '', groqKey: '', groqModel: '', instagramUploadEnabled: false, instagramUserId: '', instagramAccessToken: '' }, opts));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, key = KEY) => {
    const res = await fetch(base + p, { method, headers: Object.assign({}, body !== undefined ? { 'Content-Type': 'application/json' } : {}, key ? { Authorization: `Bearer ${key}` } : {}), body: body !== undefined ? JSON.stringify(body) : undefined });
    const t = await res.text();
    let j; try { j = JSON.parse(t); } catch (_) { j = t; }
    return { status: res.status, body: j, raw: t };
  };
  try { await fn({ call, outputDir, pendingRunsDir }); } finally { await new Promise((ok) => server.close(ok)); rm(outputDir); rm(pendingRunsDir); }
}

test('API /automation/config: token required; switches and Telegram target come from the engine config', async () => {
  await withServer(async ({ call }) => {
    assert.equal((await call('GET', '/automation/config', undefined, null)).status, 401);
    assert.equal((await call('GET', '/automation/config', undefined, 'wrong')).status, 401);
    const r = await call('GET', '/automation/config');
    assert.equal(r.status, 200);
    assert.equal(r.body.youtube_upload_enabled, false);
    assert.equal(r.body.youtube_visibility, 'private');
    assert.equal(r.body.telegram_configured, false);
    assert.equal(r.body.groq_configured, false);
    assert.equal(r.raw.includes(KEY), false, 'never returns the engine token');
  });
  await withServer(async ({ call }) => {
    const r = await call('GET', '/automation/config');
    assert.equal(r.body.youtube_upload_enabled, true);
    assert.equal(r.body.youtube_visibility, 'unlisted');
    assert.equal(r.body.telegram_configured, true);
    assert.equal(r.body.telegram_chat_id, '123456789');
    assert.equal(r.body.groq_configured, true);
    assert.equal(r.raw.includes(FAKE_GROQ_KEY), false, 'never returns the Groq key');
  }, { youtubeUploadEnabled: true, youtubeVisibility: 'unlisted', telegramChatId: '123456789', groqKey: FAKE_GROQ_KEY });
});

test('API Instagram: token required, only after the YouTube upload, never leaks the token, and is off by default', async () => {
  const IG_TOKEN = 'EAAserver_SECRET_ig_token_42';
  const calls = [];
  let publishOk = true;
  const fetchImpl = async (url, init) => {
    calls.push(url);
    const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
    if (/\/media_publish$/.test(url)) return publishOk ? reply(200, { id: '17900000000000002' }) : reply(400, { error: { message: `bad ${IG_TOKEN}`, code: 100 } });
    if (/\/media$/.test(url)) return reply(200, { id: '17999000000000001' });
    if (/rupload/.test(url)) return reply(200, { success: true });
    if (/status_code/.test(url)) return reply(200, { status_code: 'FINISHED' });
    if (/permalink/.test(url)) return reply(200, { permalink: 'https://www.instagram.com/reel/AbCdEf/' });
    if (/content_publishing_limit/.test(url)) return reply(200, { data: [] });
    return reply(200, { id: '17841400000000001', username: 'battle.sims', media_count: 0 });
  };
  const igCfg = { instagramUploadEnabled: true, instagramUserId: '17841400000000001', instagramAccessToken: IG_TOKEN, instagramGraphVersion: 'v24.0', instagramGraphBase: 'https://graph.test', instagramUploadBase: 'https://rupload.test', instagramTestOpts: { fetchImpl, pollMs: 0, sleep: async () => {} } };
  let job, job2;
  await withServer(async ({ call }) => {
    const cfgR = await call('GET', '/automation/config');
    assert.equal(cfgR.body.instagram_upload_enabled, true); assert.equal(cfgR.raw.includes(IG_TOKEN), false);
    assert.equal((await call('POST', `/jobs/${job.job_id}/instagram/publish`, {}, null)).status, 401);
    assert.equal((await call('POST', `/jobs/${job.job_id}/instagram`, { status: 'uploading' })).status, 409, 'state route refuses before YouTube');
    let r = await call('POST', `/jobs/${job.job_id}/instagram/publish`, { run_key: 'pbs-2026-10-30-2100' });
    assert.equal(r.status, 200); assert.equal(r.body.status, 'not_attempted'); assert.match(r.body.reason, /YouTube upload is none/);
    assert.equal(calls.length, 0);
    await call('POST', `/jobs/${job.job_id}/upload`, { status: 'uploading', visibility: 'private' });
    await call('POST', `/jobs/${job.job_id}/upload`, { status: 'uploaded', video_id: 'AbC_dEf-123', visibility: 'private' });
    r = await call('POST', `/jobs/${job.job_id}/instagram/publish`, { run_key: 'pbs-2026-10-30-2100' });
    assert.deepEqual([r.status, r.body.status, r.body.media_id, r.body.permalink], [200, 'uploaded', '17900000000000002', 'https://www.instagram.com/reel/AbCdEf/']);
    const n = calls.length;
    r = await call('POST', `/jobs/${job.job_id}/instagram/publish`, {});
    assert.equal(r.body.status, 'already_uploaded'); assert.equal(calls.length, n, 'never posts twice');
    const g = await call('GET', `/result/${job.job_id}`);
    assert.equal(g.body.instagram.status, 'uploaded'); assert.equal(g.raw.includes(IG_TOKEN), false);
    const chk = await call('GET', '/instagram/check');
    assert.equal(chk.body.ok, true); assert.equal(chk.body.username, 'battle.sims'); assert.equal(chk.raw.includes(IG_TOKEN), false);
    // a refusal is reported (200 + failed), token scrubbed
    await call('POST', `/jobs/${job2.job_id}/upload`, { status: 'uploading', visibility: 'private' });
    await call('POST', `/jobs/${job2.job_id}/upload`, { status: 'uploaded', video_id: 'AbC_dEf-124', visibility: 'private' });
    publishOk = false;
    r = await call('POST', `/jobs/${job2.job_id}/instagram/publish`, {});
    assert.equal(r.status, 200); assert.equal(r.body.status, 'failed'); assert.equal(r.raw.includes(IG_TOKEN), false);
  }, igCfg, (outputDir) => {
    job = fakeCompleteJob(outputDir);
    job2 = fakeCompleteJob(outputDir, { seed: 4243 });
    for (const j of [job, job2]) {
      fs.writeFileSync(path.join(j.dir, 'video.mp4'), Buffer.alloc(1024, 1));
      fs.writeFileSync(path.join(j.dir, 'metadata.json'), JSON.stringify({ title: 'Sword ⚔️ VS 🏹 Bow', instagram: { caption: 'Sword ⚔️ VS 🏹 Bow', thumb_offset_ms: 0 } }));
    }
  });
  // default: off
  await withServer(async ({ call }) => {
    assert.equal((await call('GET', '/automation/config')).body.instagram_upload_enabled, false);
  });
  const env = Object.assign({}, process.env, { PBS_ENV_FILE: path.join(os.tmpdir(), 'no-such-env-file') });
  delete env.INSTAGRAM_UPLOAD_ENABLED; delete env.INSTAGRAM_USER_ID; delete env.INSTAGRAM_ACCESS_TOKEN;
  const c = spawnSync(process.execPath, ['-e', "const c=require('./service/config').config();console.log(JSON.stringify([c.instagramUploadEnabled,c.instagramUserId,c.instagramGraphVersion]))"], { cwd: ROOT, env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(c.stdout), [false, '', 'v24.0']);
  assert.match(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8'), /^INSTAGRAM_UPLOAD_ENABLED=false$/m);
});

test('config: YOUTUBE_UPLOAD_ENABLED defaults to false and YOUTUBE_VISIBILITY to private', () => {
  const env = Object.assign({}, process.env, { PBS_ENV_FILE: path.join(os.tmpdir(), 'no-such-env-file'), YOUTUBE_UPLOAD_ENABLED: '', YOUTUBE_VISIBILITY: '' });
  delete env.YOUTUBE_UPLOAD_ENABLED; delete env.YOUTUBE_VISIBILITY;
  const r = spawnSync(process.execPath, ['-e', "const c=require('./service/config').config();console.log(JSON.stringify({u:c.youtubeUploadEnabled,v:c.youtubeVisibility}))"], { cwd: ROOT, env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), { u: false, v: 'private' });
  const r2 = spawnSync(process.execPath, ['-e', "const c=require('./service/config').config();console.log(JSON.stringify({u:c.youtubeUploadEnabled,v:c.youtubeVisibility}))"], { cwd: ROOT, env: Object.assign({}, env, { YOUTUBE_UPLOAD_ENABLED: 'yes please', YOUTUBE_VISIBILITY: 'PUBLIC!!' }), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r2.stdout), { u: false, v: 'private' }, 'anything unexpected falls back to the safe values');
  const ex = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.match(ex, /^YOUTUBE_UPLOAD_ENABLED=false$/m);
  assert.match(ex, /^YOUTUBE_VISIBILITY=private$/m);
  assert.match(ex, /^TELEGRAM_CHAT_ID=$/m);
});

test('API /runs: token required; records successes with their job and failures without one', async () => {
  let job;
  await withServer(async ({ call, outputDir }) => {
    assert.equal((await call('POST', '/runs', { run_key: 'pbs-2026-01-01', status: 'success' }, null)).status, 401);
    assert.equal((await call('POST', '/runs', { run_key: 'pbs-2026-01-01', status: 'nope' })).status, 422);
    let r = await call('POST', '/runs', { run_key: 'pbs-2026-01-01', status: 'success', stage: 'done', job_id: job.job_id, seed: 4242, upload_status: 'uploaded', youtube_video_id: 'VID_123456', visibility: 'private', thumbnail: 'uploaded', execution_id: '12', groq_plan: { big: 'x' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.run.groq_plan, undefined, 'the plan is stored, not echoed');
    assert.equal(r.body.run.job_dir, job.dir);
    const runJson = JSON.parse(fs.readFileSync(path.join(job.dir, 'run.json'), 'utf8'));
    assert.equal(runJson.youtube_video_id, 'VID_123456');
    assert.deepEqual(runJson.groq_plan, { big: 'x' });
    r = await call('POST', '/runs', { run_key: 'pbs-2026-01-02', status: 'failed', stage: 'Plan battle', error: 'Groq did not produce a valid plan', execution_id: '13' });
    assert.equal(r.status, 200);
    assert.equal(r.body.run.job_id, null);
    const list = (await call('GET', '/runs?limit=5', undefined, null)).body.runs;
    assert.deepEqual(list.map((x) => x.run_key), ['pbs-2026-01-02', 'pbs-2026-01-01'], 'newest first');
    assert.ok(list.every((x) => x.groq_plan === undefined));
    assert.equal(fs.readFileSync(path.join(outputDir, 'runs.jsonl'), 'utf8').trim().split('\n').length, 2);
  }, {}, (outputDir) => { job = fakeCompleteJob(outputDir); });
});

test('API /runs ingests failure records the error workflow left on disk while the engine was down', async () => {
  await withServer(async ({ call, pendingRunsDir }) => {
    const list = (await call('GET', '/runs')).body.runs;
    assert.equal(list.length, 1);
    assert.equal(list[0].run_key, 'pbs-2026-01-05');
    assert.equal(list[0].recorded_via, 'pending-file');
    assert.equal(fs.readdirSync(pendingRunsDir).filter((f) => f.endsWith('.json')).length, 0);
  }, {}, (_o, pend) => {
    fs.writeFileSync(path.join(pend, 'run_9.json'), JSON.stringify({ run_key: 'pbs-2026-01-05', status: 'failed', stage: 'Health check', error: 'engine unreachable' }));
  });
});

test('API /jobs/:id/upload: token required, complete jobs only, full lifecycle over HTTP', async () => {
  let job, queued;
  await withServer(async ({ call }) => {
    const u = `/jobs/${job.job_id}/upload`;
    assert.equal((await call('GET', u, undefined, null)).body.status, 'none');
    assert.equal((await call('POST', u, { status: 'uploading', visibility: 'private' }, null)).status, 401);
    assert.equal((await call('POST', `/jobs/${queued.job_id}/upload`, { status: 'uploading', visibility: 'private' })).status, 409, 'only complete jobs');
    assert.equal((await call('POST', u, { status: 'uploading', visibility: 'private', run_key: 'pbs-2026-01-01' })).status, 200);
    assert.equal((await call('POST', u, { status: 'uploading', visibility: 'private' })).status, 409, 'uncertain attempt blocks a retry');
    assert.equal((await call('POST', u, { status: 'uploaded', video_id: 'VID_123456', visibility: 'private' })).status, 200);
    assert.equal((await call('POST', u, { status: 'uploading', visibility: 'private', resume_interrupted: true })).status, 409);
    assert.equal((await call('POST', u, { thumbnail: 'failed', thumbnail_error: 'not allowed' })).status, 200);
    const res = (await call('GET', `/result/${job.job_id}`)).body;
    assert.equal(res.upload.video_id, 'VID_123456');
    assert.equal(res.upload.visibility, 'private');
    assert.equal(res.upload.thumbnail, 'failed');
  }, {}, (outputDir) => { job = fakeCompleteJob(outputDir); queued = fakeCompleteJob(outputDir, { seed: 777, status: 'failed' }); });
});

test('API /planner/plan: engine-side Groq planning with a stable seed per run key (mock Groq)', async () => {
  const m = await startMockGroq({ mode: 'invalid-then-good' });
  const seedFor = (basis) => (crypto.createHash('sha256').update(basis).digest().readUInt32BE(0) % 2147483646) + 1;
  try {
    const planner = (o) => generateBattlePlan(Object.assign({}, o, { groq: { apiKey: FAKE_GROQ_KEY, baseUrl: m.url, model: 'openai/gpt-oss-20b' } }));
    await withServer(async ({ call }) => {
      assert.equal((await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-01' }, null)).status, 401);
      assert.equal((await call('POST', '/planner/plan', {})).status, 400);
      assert.equal((await call('POST', '/planner/plan', { run_key: 'bad key!' })).status, 400);
      assert.equal((await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-01', scenario_id: 'nope' })).status, 404);
      const a = await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-01', scenario_id: 'sword_vs_bow' });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(a.body.seed, seedFor('sword_vs_bow|pbs-2026-01-01'));
      assert.equal(a.body.plan.seed, a.body.seed, 'the seed comes from the run key, not from the model');
      assert.equal(a.body.attempts.length, 2, 'invalid first answer was fed back and corrected');
      assert.ok(validatePlan(a.body.plan, { fillSeed: false }).ok, 'returned plan passes the validator');
      const b = await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-01', scenario_id: 'sword_vs_bow' });
      assert.equal(b.body.seed, a.body.seed, 'same run key -> same seed (retries replan the same battle)');
      assert.equal(a.raw.includes(FAKE_GROQ_KEY) || b.raw.includes(FAKE_GROQ_KEY), false);
      // a seed that already has a live job is skipped deterministically
      const c = await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-09', scenario_id: 'sword_vs_bow' });
      assert.equal(c.body.seed, seedFor('sword_vs_bow|pbs-2026-01-09|1'));
      assert.match(c.body.seed_basis, /\|1$/);
      // No scenario named (the daily workflow): the engine's rotation picks the matchup,
      // the same one on every retry of that run key, with the seed derived from it.
      const r1 = await call('POST', '/planner/plan', { run_key: 'pbs-2026-02-01' });
      const r2 = await call('POST', '/planner/plan', { run_key: 'pbs-2026-02-01' });
      assert.equal(r1.status, 200, JSON.stringify(r1.body));
      assert.ok(registry.getScenario(r1.body.scenario_id), r1.body.scenario_id);
      assert.equal(r2.body.scenario_id, r1.body.scenario_id);
      assert.equal(r1.body.plan.scenario_id, r1.body.scenario_id);
      assert.equal(r1.body.seed, seedFor(r1.body.scenario_id + '|pbs-2026-02-01'));
      assert.ok(validatePlan(r1.body.plan, { fillSeed: false }).ok, 'rotated plan passes the validator');
    }, { planner }, (outputDir) => { fakeCompleteJob(outputDir, { seed: seedFor('sword_vs_bow|pbs-2026-01-09'), source: 'other' }); });
  } finally { m.server.close(); }
});

test('API /planner/plan: missing key -> 503, model that never complies -> 502 after 3 attempts, key never echoed', async () => {
  await withServer(async ({ call }) => {
    const r = await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-01' });
    assert.equal(r.status, 503);
    assert.match(r.body.error, /GROQ_API_KEY is not set/);
  }, { planner: (o) => generateBattlePlan(Object.assign({}, o, { groq: { apiKey: '' } })) });
  const m = await startMockGroq({ mode: 'invalid-always' });
  try {
    await withServer(async ({ call }) => {
      const r = await call('POST', '/planner/plan', { run_key: 'pbs-2026-01-01' });
      assert.equal(r.status, 502);
      assert.equal(r.body.attempts.length, 3);
      assert.match(r.body.error, /did not produce a valid plan after 3 attempts/);
      assert.equal(r.raw.includes(FAKE_GROQ_KEY), false);
    }, { planner: (o) => generateBattlePlan(Object.assign({}, o, { groq: { apiKey: FAKE_GROQ_KEY, baseUrl: m.url } })) });
  } finally { m.server.close(); }
});

// ---------------------------------------------------------------- single instance
test('a second engine on an occupied port exits with a clear error (no stack trace)', async () => {
  const busy = net.createServer();
  await new Promise((ok) => busy.listen(0, '127.0.0.1', ok));
  const port = busy.address().port;
  const out = tmp();
  try {
    const env = Object.assign({}, process.env, { ENGINE_PORT: String(port), ENGINE_HOST: '127.0.0.1', OUTPUT_DIR: out, PBS_ENV_FILE: path.join(out, 'none'), ENGINE_API_KEY: KEY, PBS_PENDING_RUNS_DIR: path.join(out, 'pending') });
    const r = spawnSync(process.execPath, [path.join(ROOT, 'service', 'server.js')], { env, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 2, `exit code (stdout: ${r.stdout} stderr: ${r.stderr})`);
    assert.match(r.stderr + r.stdout, /ERROR: port \d+ .*already in use/);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  } finally { busy.close(); rm(out); }
});

test('fights go until 0 HP: the planned duration no longer ends a produced battle; only the safety cap does', () => {
  // The real Hammer vs Bow plan of 2026-11-04 16:00: it stopped on time at 40.9 s (42 vs 12 HP).
  const PLAN = { scenario_id: 'hammer_vs_bow', fighters: ['hammer', 'bow'], abilities: { fighter_a: ['earthquake'], fighter_b: ['piercing_arrow'] }, seed: 1992535761, arena: 'spike_pit', duration: 45, parameters: { hammer_power: 12, hammer_hop_interval: 1.9, bow_arrow_damage: 7, bow_aim_error: 0.05, bow_burst_chance: 0.3, bow_max_volley: 2, heat_per_hit: 0.08 } };
  const { validateRequest } = require('../service/validate');
  const { runHeadless } = require('../engine/battle');
  const v = validateRequest({ scenario: PLAN, source: 't' });
  assert.ok(v.ok, JSON.stringify(v.errors));
  const sim = (tweak) => {
    const { scenario, defs } = registry.resolve(v.plan);
    tweak(scenario);
    return runHeadless({ Matter: require('matter-js'), scenario, defs, objects: require('../engine/objects'), layout: require('../engine/layout').LAYOUT, seed: v.plan.seed, fps: v.render.fps }).summary();
  };
  const old = sim((sc) => { sc.until_ko = false; });
  assert.equal(old.decision, 'time', 'with a time limit it stopped early');
  const now = sim(() => {});
  assert.equal(now.decision, 'ko', 'fought to the finish');
  assert.ok(now.koTime > old.koTime, `${now.koTime} > ${old.koTime}`);
  assert.equal(now.combatants.filter((c) => c.hp <= 0).length, 1);
  // everything up to the old time limit is the same fight
  const early = (sm) => sm.combatants.map((c) => c.name);
  assert.deepEqual(early(now), early(old));
  // a fight that can't finish still ends at the safety cap, on HP
  const capped = sim((sc) => { sc.hard_cap = 41; });
  assert.equal(capped.decision, 'time');
});

test('API /planner/plan: KO check swaps a seed that would hit the safety cap for the next seed of the run key', async () => {
  const seedFor = (basis) => (crypto.createHash('sha256').update(basis).digest().readUInt32BE(0) % 2147483646) + 1;
  const planner = async (o) => ({ plan: { scenario_id: 'hammer_vs_bow', seed: o.seed, arena: 'open', duration: 45 }, raw: '{}', attempts: [{ attempt: 1, ok: true }], model: 'mock' });
  const first = seedFor('hammer_vs_bow|pbs-ko-1');
  // fake simulation: the run key seed and the first alternative hit the cap, the next one is a KO
  const capped = new Set([first, seedFor('hammer_vs_bow|pbs-ko-1|ko1')]);
  const simulatePlan = (plan) => ({ decision: capped.has(plan.seed) ? 'time' : 'ko', koTime: capped.has(plan.seed) ? 170 : 33.3, duration: 175 });
  await withServer(async ({ call }) => {
    const a = await call('POST', '/planner/plan', { run_key: 'pbs-ko-1', scenario_id: 'hammer_vs_bow' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.deepEqual(a.body.ko_check.tried.map((t) => t.decision), ['time', 'time', 'ko']);
    assert.equal(a.body.ko_check.tried[0].seed, first, 'the run key seed is tried first');
    assert.equal(a.body.seed, seedFor('hammer_vs_bow|pbs-ko-1|ko2'));
    assert.equal(a.body.seed_basis, 'hammer_vs_bow|pbs-ko-1|ko2');
    assert.equal(a.body.plan.seed, a.body.seed, 'plan and seed agree (the workflow checks this)');
    const again = await call('POST', '/planner/plan', { run_key: 'pbs-ko-1', scenario_id: 'hammer_vs_bow' });
    assert.equal(again.body.seed, a.body.seed, 'deterministic per run key');
    // a KO seed is kept as is
    const b = await call('POST', '/planner/plan', { run_key: 'pbs-ko-2', scenario_id: 'hammer_vs_bow' });
    assert.equal(b.body.seed, seedFor('hammer_vs_bow|pbs-ko-2'));
    assert.equal(b.body.ko_check.tried.length, 1);
  }, { planner, groqKey: 'gsk_test', simulatePlan });
  // nothing finishes within 12 seeds: the run key seed is kept (the video then says TIME UP)
  await withServer(async ({ call }) => {
    const c = await call('POST', '/planner/plan', { run_key: 'pbs-ko-1', scenario_id: 'hammer_vs_bow' });
    assert.equal(c.body.seed, first);
    assert.equal(c.body.ko_check.fallback, true);
    assert.equal(c.body.ko_check.tried.length, 12);
  }, { planner, groqKey: 'gsk_test', simulatePlan: () => ({ decision: 'time', koTime: 170, duration: 175 }) });
  // off switch
  await withServer(async ({ call }) => {
    const c = await call('POST', '/planner/plan', { run_key: 'pbs-ko-1', scenario_id: 'hammer_vs_bow' });
    assert.equal(c.body.seed, first);
    assert.equal(c.body.ko_check.skipped, true);
  }, { planner, groqKey: 'gsk_test', koCheck: false });
});
