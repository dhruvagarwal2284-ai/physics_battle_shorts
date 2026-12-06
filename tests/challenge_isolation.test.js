'use strict';
// Challenge jobs: every job renders in its own workspace, so parallel jobs for the SAME challenge and date
// (a rerun while the first is still running, or two engines on one output folder) never share a file,
// never delete each other's files and both finish with valid output.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { validatePlan } = require('../service/validate');
const CJ = require('../service/challenge_job');

const ROOT = path.resolve(__dirname, '..');

function makeJob(outRoot, jobId) {
  const v = validatePlan({ scenario_id: 'shield_vs_bow', arena: 'ice_rink', seed: 884917129, challenge: { id: 'damage_1000_60s', weapon: 'bow', date: '2026-12-12' } }, { fillSeed: false });
  assert.ok(v.ok, JSON.stringify(v.errors));
  const dir = path.join(outRoot, '2026-12-12', jobId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'battle.json'), JSON.stringify({ job_id: jobId, created_at: '2026-12-12T06:31:00.000Z', source: 'test', plan: v.plan, render: { width: 216, height: 384, fps: 60 } }, null, 2));
  return dir;
}
function runWorker(dir) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'service', 'worker.js'), dir], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

test('challenge jobs: two parallel jobs for the same challenge + date are isolated and both complete', { timeout: 600000 }, async () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-chiso-'));
  try {
    // Another job's files already in the shared record folder: must survive untouched.
    const recordDir = path.join(outRoot, 'challenges', 'damage_1000_60s', '2026-12-12');
    fs.mkdirSync(recordDir, { recursive: true });
    const foreign = path.join(recordDir, '.result.json.battle_other.1.1.tmp');
    fs.writeFileSync(foreign, 'another job, mid-write');
    const a = makeJob(outRoot, 'battle_iso_a'), b = makeJob(outRoot, 'battle_iso_b');
    const [ra, rb] = await Promise.all([runWorker(a), runWorker(b)]);
    for (const [r, d] of [[ra, a], [rb, b]]) {
      assert.equal(r.code, 0, `${path.basename(d)} exit ${r.code}\n${r.err.slice(-2000)}\n${r.out.slice(-2000)}`);
      for (const f of ['video.mp4', 'thumbnail.png', 'result.json', 'qa.json', 'events.json', 'metadata.json']) {
        assert.ok(fs.existsSync(path.join(d, f)) && fs.statSync(path.join(d, f)).size > 0, `${path.basename(d)}/${f}`);
      }
      const qa = JSON.parse(fs.readFileSync(path.join(d, 'qa.json'), 'utf8'));
      assert.equal(qa.passed, true, qa.failed.join('; '));
      assert.equal(qa.challenge.workspace, 'challenge', 'rendered in its own workspace');
      // own workspace: the record files only; no duplicate video, no temporaries left
      assert.deepEqual(fs.readdirSync(path.join(d, 'challenge')).sort(), ['plan.json', 'result.json']);
    }
    // same simulation, same outcome
    const res = (d) => JSON.parse(fs.readFileSync(path.join(d, 'result.json'), 'utf8'));
    assert.deepEqual([res(a).decision, res(a).duration], [res(b).decision, res(b).duration]);
    // shared record folder: one complete record from one of the two jobs, no temporaries of theirs, the
    // foreign file untouched, and no render output there at all
    const rec = JSON.parse(fs.readFileSync(path.join(recordDir, 'result.json'), 'utf8'));
    assert.ok(['battle_iso_a', 'battle_iso_b'].includes(rec.job_id));
    assert.equal(rec.qa.passed, true);
    assert.equal(fs.readFileSync(foreign, 'utf8'), 'another job, mid-write');
    assert.deepEqual(fs.readdirSync(recordDir).sort(), ['.result.json.battle_other.1.1.tmp', 'plan.json', 'result.json']);
    // nothing was written to the code tree's own output/challenges by these jobs
    const shared = path.join(ROOT, 'output', 'challenges', 'damage_1000_60s', '2026-12-12');
    if (fs.existsSync(shared)) for (const f of fs.readdirSync(shared)) assert.ok(fs.statSync(path.join(shared, f)).mtimeMs < fs.statSync(path.join(a, 'battle.json')).mtimeMs, `code-tree output touched: ${f}`);
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});

test('challenge job cleanup removes only its own workspace leftovers', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-chclean-'));
  try {
    const mine = path.join(d, 'job_a', 'challenge'), other = path.join(d, 'job_b', 'challenge');
    for (const w of [mine, other]) {
      fs.mkdirSync(w, { recursive: true });
      for (const f of ['plan.json', 'result.json', 'video.mp4', '.video.wav', '.video.partial.mp4', '.video.av.mp4']) fs.writeFileSync(path.join(w, f), 'x');
    }
    CJ.cleanWorkspace(mine);
    assert.deepEqual(fs.readdirSync(mine).sort(), ['plan.json', 'result.json']);
    assert.equal(fs.readdirSync(other).length, 6, 'another job\'s workspace untouched');
    // publishing: job-unique temporary names, atomic rename, never removes other files
    const rec = path.join(d, 'challenges', 'x', '2026-12-12');
    fs.mkdirSync(rec, { recursive: true });
    fs.writeFileSync(path.join(rec, 'keep.txt'), 'keep');
    fs.writeFileSync(path.join(mine, 'result.json'), JSON.stringify({ qa: { passed: true } }));
    CJ.publishRecord(mine, rec, 'job_a');
    assert.deepEqual(fs.readdirSync(rec).sort(), ['keep.txt', 'plan.json', 'result.json']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(rec, 'result.json'), 'utf8')).job_id, 'job_a');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
