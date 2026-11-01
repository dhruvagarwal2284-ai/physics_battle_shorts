// Weekly leaderboard engine API: switch, auth, idempotent generate per date / run key, retry
// limits, serving files only after QA, YouTube upload record, Instagram publish (always 200),
// run records, restart handling. The renderer is replaced by an in-process stub (no browser).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../service/server');

const KEY = 'test-key-0123456789abcdef';
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

/** Stub runner: writes the deliverables a real worker would, or fails. */
const okRunner = async (dir, emit) => {
  emit({ type: 'status', status: 'rendering' });
  const req = JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8'));
  fs.mkdirSync(path.join(dir, 'slides'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'slides', '1.jpg'), JPEG);
  fs.writeFileSync(path.join(dir, 'slides', '2.jpg'), JPEG);
  fs.writeFileSync(path.join(dir, 'video.mp4'), Buffer.alloc(4096, 3));
  fs.writeFileSync(path.join(dir, 'thumbnail.png'), Buffer.alloc(512, 4));
  fs.writeFileSync(path.join(dir, 'leaderboard.json'), JSON.stringify({ id: req.id, date: req.date, week: 1, total_battles: 7, standings: [{ rank: 1, weapon: 'sword', battles: 4, wins: 4, losses: 0, draws: 0, win_pct: 100, change: null }], slides: [{ n: 1, file: 'slides/1.jpg', kind: 'standings' }, { n: 2, file: 'slides/2.jpg', kind: 'biggest_hit' }] }));
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ title: 'Weapon Leaderboard 🏆 Week 1', description: 'd', tags: ['t'], category_id: '24' }));
  fs.writeFileSync(path.join(dir, 'qa.json'), JSON.stringify({ passed: true, checks: [{ pass: true }], failed: [] }));
  return { ok: true };
};
const failRunner = async (dir) => { fs.writeFileSync(path.join(dir, 'qa.json'), JSON.stringify({ passed: false, checks: [], failed: ['duration: 3 s'] })); return { ok: false, error: 'QA failed: duration: 3 s', stage: 'qa', qa: { failed: ['duration: 3 s'] } }; };

async function withServer(fn, opts = {}) {
  const outputDir = opts.outputDir || fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lbapi-'));
  const { server } = createServer(Object.assign({ outputDir, apiKey: KEY, quiet: true, youtubeUploadEnabled: false, youtubeVisibility: 'private',
    instagramUploadEnabled: false, instagramUserId: '', instagramAccessToken: '', pagesGithubToken: '', leaderboardEnabled: true, leaderboardRunner: okRunner }, opts));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, headers = H) => {
    const r = await fetch(base + p, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, type, body: /json/.test(type) ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  const waitDone = async (id) => { for (let i = 0; i < 100; i++) { const v = await call('GET', `/leaderboard/${id}`); if (['complete', 'failed'].includes(v.body.status)) return v.body; await new Promise((ok) => setTimeout(ok, 20)); } throw new Error('timeout'); };
  try { await fn({ call, waitDone, outputDir }); } finally { await new Promise((ok) => server.close(ok)); }
}

test('leaderboard API: off by default switch, token required, input validated', async () => {
  await withServer(async ({ call }) => {
    const r = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
    assert.equal(r.status, 409); assert.equal(r.body.disabled, true);
    assert.equal((await call('GET', '/automation/config')).body.leaderboard_enabled, false);
  }, { leaderboardEnabled: false });
  await withServer(async ({ call }) => {
    assert.equal((await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' }, { 'Content-Type': 'application/json' })).status, 401);
    assert.equal((await call('POST', '/leaderboard/generate', { run_key: 'bad key with spaces' })).status, 400);
    assert.equal((await call('POST', '/leaderboard/generate', { render_size: '4k' })).status, 422);
    assert.equal((await call('POST', '/leaderboard/generate', { date: '01-11-2026' })).status, 422);
    const c = (await call('GET', '/automation/config')).body;
    assert.deepEqual([c.leaderboard_enabled, c.leaderboard_pages_configured], [true, false]);
    assert.doesNotMatch(JSON.stringify(c), /pagesGithubToken|github_pat/);
  });
});

test('leaderboard API: generate is idempotent per run key / date; files are served only when complete', async () => {
  await withServer(async ({ call, waitDone, outputDir }) => {
    const g = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
    assert.equal(g.status, 202); assert.equal(g.body.id, 'lb_20261101'); assert.equal(g.body.reused, false);
    assert.ok(fs.existsSync(path.join(outputDir, 'leaderboards', '2026-11-01', 'request.json')), 'snapshots live under <OUTPUT_DIR>/leaderboards/<date>/');
    const v = await waitDone('lb_20261101');
    assert.equal(v.status, 'complete');
    assert.equal(v.qa.passed, true);
    assert.equal(v.metadata.title, 'Weapon Leaderboard 🏆 Week 1');
    assert.deepEqual(v.slides.map((s) => s.exists), [true, true]);
    assert.equal(v.upload.status, 'none'); assert.equal(v.instagram.status, 'none');
    const again = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
    assert.equal(again.status, 200); assert.equal(again.body.reused, true); assert.equal(again.body.attempts, 1);
    const vid = await call('GET', '/leaderboard/lb_20261101/video');
    assert.equal(vid.status, 200); assert.equal(vid.type, 'video/mp4');
    const sl = await call('GET', '/leaderboard/lb_20261101/slides/2.jpg');
    assert.equal(sl.status, 200); assert.equal(sl.type, 'image/jpeg');
    assert.equal((await call('GET', '/leaderboard/lb_20261101/thumbnail')).type, 'image/png');
    assert.equal((await call('GET', '/leaderboard/lb_20991231')).status, 404);
    const list = await call('GET', '/leaderboard');
    assert.equal(list.body.snapshots.length, 1);
  });
});

test('leaderboard API: YouTube upload record follows the battle rules; an uploaded snapshot is never re-rendered', async () => {
  await withServer(async ({ call, waitDone }) => {
    await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
    await waitDone('lb_20261101');
    assert.equal((await call('POST', '/leaderboard/lb_20261101/upload', { status: 'uploading' })).status, 422, 'visibility required');
    assert.equal((await call('POST', '/leaderboard/lb_20261101/upload', { status: 'uploading', visibility: 'private', run_key: 'pbs-lb-2026-11-01' })).status, 200);
    const blocked = await call('POST', '/leaderboard/lb_20261101/upload', { status: 'uploading', visibility: 'private' });
    assert.equal(blocked.status, 409); assert.equal(blocked.body.interrupted, true);
    assert.equal((await call('POST', '/leaderboard/lb_20261101/upload', { status: 'uploaded', video_id: 'LbVid_12345', visibility: 'private' })).status, 200);
    assert.equal((await call('GET', '/leaderboard/lb_20261101/upload')).body.video_id, 'LbVid_12345');
    const g = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
    assert.equal(g.status, 200); assert.match(g.body.note, /never rendered again/);
    // Instagram: always 200 + outcome (switch off here)
    const ig = await call('POST', '/leaderboard/lb_20261101/instagram/publish', { run_key: 'pbs-lb-2026-11-01' });
    assert.equal(ig.status, 200); assert.equal(ig.body.status, 'not_attempted'); assert.match(ig.body.reason, /INSTAGRAM_UPLOAD_ENABLED/);
    assert.equal((await call('GET', '/leaderboard/lb_20261101/instagram')).body.status, 'none');
    // manual reconciliation of the carousel record (token required)
    assert.equal((await call('POST', '/leaderboard/lb_20261101/instagram', { status: 'uploading' }, { 'Content-Type': 'application/json' })).status, 401);
    assert.equal((await call('POST', '/leaderboard/lb_20261101/instagram', { status: 'uploading' })).status, 200);
    assert.equal((await call('POST', '/leaderboard/lb_20261101/instagram', { status: 'uploaded', media_id: '17900000000000555', reconciled: true })).body.reconciled, true);
    assert.equal((await call('POST', '/leaderboard/lb_20261101/instagram/publish', {})).body.status, 'already_uploaded');
    // run record lands in runs.jsonl and in the snapshot folder
    const run = await call('POST', '/runs', { run_key: 'pbs-lb-2026-11-01', status: 'success', job_id: 'lb_20261101', upload_status: 'uploaded', youtube_video_id: 'LbVid_12345' });
    assert.equal(run.status, 200); assert.ok(run.body.run.job_dir && /2026-11-01$/.test(run.body.run.job_dir));
  });
});

test('leaderboard API: a failed snapshot is retried by the next call, at most 3 times; nothing is served', async () => {
  await withServer(async ({ call, waitDone }) => {
    for (let i = 1; i <= 3; i++) {
      const g = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
      assert.equal(g.status, 202, `attempt ${i}`);
      const v = await waitDone('lb_20261101');
      assert.equal(v.status, 'failed'); assert.equal(v.attempts, i); assert.equal(v.stage, 'qa');
      assert.equal((await call('GET', '/leaderboard/lb_20261101/video')).status, 409);
      assert.equal((await call('POST', '/leaderboard/lb_20261101/upload', { status: 'uploading', visibility: 'private' })).status, 409);
      assert.equal((await call('POST', '/leaderboard/lb_20261101/instagram/publish', {})).status, 409);
    }
    const g = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-11-01' });
    assert.equal(g.status, 409); assert.match(g.body.error, /failed 3 times/);
  }, { leaderboardRunner: failRunner });
});

test('leaderboard API: a snapshot in progress when the engine stopped is marked failed on restart', async () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lbapi-'));
  const dir = path.join(outputDir, 'leaderboards', '2026-11-01');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ id: 'lb_20261101', date: '2026-11-01', status: 'rendering', attempts: 1, created_at: '2026-11-01T12:30:00.000Z' }));
  await withServer(async ({ call }) => {
    const v = (await call('GET', '/leaderboard/lb_20261101')).body;
    assert.equal(v.status, 'failed'); assert.match(v.error, /engine restarted/);
    const g = await call('POST', '/leaderboard/generate', { date: '2026-11-01' });
    assert.equal(g.status, 202); assert.equal(g.body.attempts, 2);
  }, { outputDir });
});
