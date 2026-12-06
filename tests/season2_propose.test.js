'use strict';
// Season window from its start date (service/content_plan.js seasonFrom) and the proposal generator
// (scripts/season2_propose.js): the active calendar is exactly the 11 Dec one, and a proposal from any
// other Friday recalculates every date consistently without touching the active files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const CP = require('../service/content_plan');

const ROOT = path.resolve(__dirname, '..');
const sha = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('active season window = the 11 Dec 2026 calendar; specials derived from it = the manifest', () => {
  assert.deepEqual(CP.SEASON, {
    start_ist: '2026-12-11T18:00:00+05:30', end_ist: '2027-01-10T18:00:00+05:30', first_slot_ist: '2026-12-12T00:00:00+05:30',
    days: 30, daily_times_ist: ['00:00', '16:00'],
    week_ends_ist: ['2026-12-20T18:00:00+05:30', '2026-12-27T18:00:00+05:30', '2027-01-03T18:00:00+05:30', '2027-01-10T18:00:00+05:30'],
    opening_week_end_ist: '2026-12-18T18:00:00+05:30', two_ability_battles: 10, bracket_seed_through: 54, event_from_week: 2,
  });
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'season2', 'manifest.json'), 'utf8'));
  assert.deepEqual(CP.specials(), man.specials);
});

test('seasonFrom: only a Friday 18:00 IST', () => {
  assert.throws(() => CP.seasonFrom('2026-12-10T18:00:00+05:30'), /Friday/);
  assert.throws(() => CP.seasonFrom('2026-12-11T17:00:00+05:30'), /18:00/);
  const s = CP.seasonFrom('2026-12-11T18:00:00+05:30');
  assert.equal(s.end_ist, '2027-01-10T18:00:00+05:30');
  assert.deepEqual(s.week_ends_ist.map((e) => e.slice(0, 10)), ['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10']);
});

test('proposal: every date recalculated, content per battle unchanged, checks pass, active files untouched', () => {
  const active = ['data/season2/manifest.json', 'data/season2/rules.json', 'docs/SEASON_2_SCHEDULE.md', 'service/season.js'].map((f) => [f, sha(path.join(ROOT, f))]);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-propose-'));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'season2_propose.js'), '--start', '2027-02-05', '--out', out, '--generated-at', '2027-01-20T00:00:00.000Z'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /FAIL/);
  for (const f of ['manifest.json', 'rules.json', 'season_js_entry.json', 'SEASON_2_SCHEDULE.md', 'CHECKS.md', 'ACTIVATION.md']) assert.ok(fs.existsSync(path.join(out, f)), f);
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(m.slots[0].run_key, 'pbs-2027-02-06-0000');
  assert.equal(m.slots[59].run_key, 'pbs-2027-03-07-1600');
  assert.equal(m.proposal.status, 'PROPOSED - NOT ACTIVE');
  const rules = JSON.parse(fs.readFileSync(path.join(out, 'rules.json'), 'utf8'));
  assert.equal(rules.weeks[3].leaderboard_run_key, 'pbs-lb-2027-03-07');
  assert.equal(rules.bracket.matches[0].run_key, 'pbs-ko-sf1-2027-03-04');
  for (const [f, h] of active) assert.equal(sha(path.join(ROOT, f)), h, `${f} untouched`);
  // refuses the active folders and non-Fridays
  assert.notEqual(spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'season2_propose.js'), '--start', '2027-02-05', '--out', path.join(ROOT, 'data', 'season2')], { encoding: 'utf8' }).status, 0);
  assert.notEqual(spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'season2_propose.js'), '--start', '2027-02-04', '--out', out], { encoding: 'utf8' }).status, 0);
});
