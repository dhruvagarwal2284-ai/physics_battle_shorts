// Weekly weapon leaderboard: aggregation from published battles, ranking, week-over-week
// change, exclusions, honest packaging, the QA gate, the soundtrack, and one small real render
// (Playwright + FFmpeg) of the whole snapshot. Fixture job folders only; no network.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const L = require('../service/leaderboard');
const { runLeaderboardQa } = require('../service/leaderboard_qa');
const R = require('../video/leaderboard_render');
const A = require('../video/leaderboard_audio');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lb-'));
const CATALOG = {
  sword: { name: 'sword', displayName: 'SWORD', color: '#e8615a' },
  bow: { name: 'bow', displayName: 'BOW', color: '#e8c14a' },
  hammer: { name: 'hammer', displayName: 'HAMMER', color: '#7fb2e5' },
  shield: { name: 'shield', displayName: 'SHIELD', color: '#6cc28a' },
};

/**
 * Write a battle job folder. b: {day, id, a, b, winner, decision, duration, hp:{}, dmg:{}, hits:[[attacker, amount, crit]], upload:'uploaded'|..., video}
 */
function addBattle(src, b) {
  const dir = path.join(src, b.day, b.id);
  fs.mkdirSync(dir, { recursive: true });
  const fighters = [b.a, b.b];
  const result = { job_id: b.id, scenario_id: `${b.a}_vs_${b.b}`, arena: 'open', winner: b.winner, decision: b.decision || 'ko', duration: b.duration || 30,
    hits_by: {}, damage_by: b.dmg || { [b.a]: 50, [b.b]: 40 } };
  for (const f of fighters) result[`${f}_hp`] = (b.hp || {})[f] != null ? b.hp[f] : (f === b.winner ? 40 : 0);
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  fs.writeFileSync(path.join(dir, 'battle.json'), JSON.stringify({ job_id: b.id, plan: { scenario_id: result.scenario_id, fighters } }));
  const events = [{ type: 'FIGHT', frame: 1 }].concat((b.hits || []).map(([att, amt, crit], i) => ({ type: crit ? 'CRITICAL_HIT' : 'HIT', frame: 10 + i, attacker: att, target: fighters.find((f) => f !== att), amount: amt })));
  events.push({ type: 'ABILITY_HIT', frame: 99, by: b.a, target: b.b, amount: 50, direct: true }); // never a "biggest hit"
  fs.writeFileSync(path.join(dir, 'events.json'), JSON.stringify(events));
  if (b.upload !== null) fs.writeFileSync(path.join(dir, 'upload.json'), JSON.stringify({ job_id: b.id, status: b.upload || 'uploaded', video_id: b.video || `vid${b.id.slice(-8)}`, uploaded_at: `${b.day}T16:00:00.000Z` }));
  return dir;
}

function fixture() {
  const src = tmp();
  addBattle(src, { day: '2026-10-25', id: 'battle_1', a: 'sword', b: 'shield', winner: 'sword', duration: 36.9, hp: { sword: 30 }, dmg: { sword: 100, shield: 70 }, hits: [['sword', 20], ['shield', 33, true], ['sword', 12]], video: 'AAAAAAAAAA1' });
  addBattle(src, { day: '2026-10-27', id: 'battle_2', a: 'hammer', b: 'bow', winner: 'hammer', duration: 39, hp: { hammer: 4 }, dmg: { hammer: 100, bow: 96 }, hits: [['hammer', 27, true], ['bow', 14]], video: 'AAAAAAAAAA2' });
  addBattle(src, { day: '2026-10-29', id: 'battle_3', a: 'sword', b: 'bow', winner: 'sword', duration: 40.4, hp: { sword: 50 }, dmg: { sword: 100, bow: 50 }, hits: [['sword', 30]], video: 'AAAAAAAAAA3' });
  addBattle(src, { day: '2026-10-30', id: 'battle_4', a: 'shield', b: 'bow', winner: 'shield', duration: 20.6, hp: { shield: 10 }, dmg: { shield: 100, bow: 61 }, hits: [['shield', 18]], video: 'AAAAAAAAAA4' });
  addBattle(src, { day: '2026-10-30', id: 'battle_5', a: 'sword', b: 'hammer', winner: null, decision: 'time', duration: 48, hp: { sword: 50, hammer: 50 }, dmg: { sword: 50, hammer: 50 }, hits: [['hammer', 9]], video: 'AAAAAAAAAA5' });
  // not counted:
  addBattle(src, { day: '2026-10-23', id: 'battle_deleted', a: 'sword', b: 'bow', winner: 'bow', video: 'VEMin6GhPMY' });
  addBattle(src, { day: '2026-10-24', id: 'battle_skipped', a: 'sword', b: 'bow', winner: 'bow', upload: 'skipped' });
  addBattle(src, { day: '2026-10-24', id: 'battle_uploading', a: 'sword', b: 'bow', winner: 'bow', upload: 'uploading' });
  addBattle(src, { day: '2026-10-24', id: 'battle_none', a: 'sword', b: 'bow', winner: 'bow', upload: null });
  addBattle(src, { day: '2026-10-26', id: 'battle_mirror', a: 'sword', b: 'sword', winner: 'sword', video: 'AAAAAAAAAA9' });
  return src;
}
const build = (src, lbRoot, o = {}) => L.buildLeaderboard(Object.assign({ sourceDir: src, lbRoot: lbRoot || tmp(), date: '2026-11-01', exclude: new Set(['VEMin6GhPMY']), catalog: CATALOG }, o));

test('only battles published on YouTube count; excluded ids, mirror matches and late uploads are left out', () => {
  const src = fixture();
  const lb = build(src);
  assert.equal(lb.total_battles, 5);
  assert.deepEqual(lb.battles.map((b) => b.job_id), ['battle_1', 'battle_2', 'battle_3', 'battle_4', 'battle_5']);
  const why = Object.fromEntries(lb.skipped.map((s) => [s.job_id, s.reason]));
  assert.match(why.battle_deleted, /excluded/);
  assert.match(why.battle_mirror, /mirror/);
  assert.equal(why.battle_skipped, undefined, 'never-uploaded jobs are simply not published battles');
  const early = build(src, null, { until: '2026-10-28T00:00:00.000Z' });
  assert.equal(early.total_battles, 2, 'battles uploaded after the cut-off wait for next week');
  // the exclude list file ships with the deleted 2026-10-23 video
  assert.ok(L.loadExclude().has('VEMin6GhPMY'));
  assert.ok(L.loadExclude({ extra: 'abc123XYZ00, def' }).has('def'));
});

test('per-weapon stats come from result.json + events.json (biggest hit and crits per attacker)', () => {
  const lb = build(fixture());
  const s = Object.fromEntries(lb.standings.map((r) => [r.weapon, r]));
  assert.deepEqual([s.sword.battles, s.sword.wins, s.sword.losses, s.sword.draws, s.sword.ko_wins], [3, 2, 0, 1, 2]);
  assert.equal(s.sword.win_pct, 66.7);
  assert.equal(s.sword.damage, 250); assert.equal(s.sword.avg_damage, 83);
  assert.equal(s.sword.best_hit, 30, 'the direct ability damage (50) is not a weapon hit');
  assert.equal(s.shield.best_hit, 33); assert.equal(s.shield.crits, 1); assert.equal(s.shield.best_hit_ref.crit, true);
  assert.equal(s.shield.fastest_ko, 20.6); assert.equal(s.shield.fastest_ko_ref.vs, 'bow');
  assert.equal(s.hammer.avg_hp_left_in_wins, 4);
  assert.equal(s.bow.wins, 0); assert.equal(s.bow.fastest_ko, null); assert.equal(s.bow.avg_hp_left_in_wins, null);
  assert.equal(s.sword.draws, 1, 'a time limit without a winner is a draw');
});

test('ranking: win %, then wins, then damage; a time decision with a winner counts as a win', () => {
  const lb = build(fixture());
  assert.deepEqual(lb.standings.map((r) => r.weapon), ['sword', 'shield', 'hammer', 'bow']);
  // shield 1W-1L (50 %) vs hammer 1W-1D (50 %): equal win % and wins -> more damage first
  const s = Object.fromEntries(lb.standings.map((r) => [r.weapon, r]));
  assert.equal(s.shield.win_pct, s.hammer.win_pct);
  assert.ok(s.shield.damage > s.hammer.damage);
  const rows = L.rankWeapons([
    { name: 'a', win_pct: 50, wins: 1, damage: 10 }, { name: 'b', win_pct: 50, wins: 2, damage: 5 }, { name: 'c', win_pct: 100, wins: 1, damage: 1 }, { name: 'd', win_pct: 50, wins: 2, damage: 5 },
  ]);
  assert.deepEqual(rows.map((r) => r.name), ['c', 'b', 'd', 'a'], 'few-battle weapons are still ranked; name breaks exact ties');
  const src = tmp();
  addBattle(src, { day: '2026-10-25', id: 'battle_t', a: 'sword', b: 'bow', winner: 'bow', decision: 'time', hp: { sword: 10, bow: 20 } });
  const t = build(src);
  assert.deepEqual(t.standings.map((r) => [r.weapon, r.wins, r.losses, r.draws, r.ko_wins, r.time_wins]), [['bow', 1, 0, 0, 0, 1], ['sword', 0, 1, 0, 0, 0]]);
});

test('week number and arrows compare against the previous PUBLISHED snapshot only', () => {
  const src = fixture();
  const root = tmp();
  const first = build(src, root, { date: '2026-10-25', until: '2026-10-28T00:00:00.000Z' });
  assert.equal(first.week, 1); assert.equal(first.previous, null);
  assert.ok(first.standings.every((r) => r.change === null), 'week 1: no arrows');
  const dir = path.join(root, '2026-10-25');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'leaderboard.json'), JSON.stringify(first));
  // an unpublished snapshot is not a base
  assert.equal(build(src, root).week, 1);
  fs.writeFileSync(path.join(dir, 'upload.json'), JSON.stringify({ status: 'uploaded', video_id: 'LBVIDEO0001' }));
  const second = build(src, root);
  assert.equal(second.week, 2);
  assert.equal(second.previous.id, 'lb_20261025');
  assert.equal(second.battles_this_week, 3);
  const s = Object.fromEntries(second.standings.map((r) => [r.weapon, r]));
  assert.equal(first.standings.find((r) => r.weapon === 'hammer').rank, 1);
  assert.equal(s.hammer.change, 'down');
  assert.equal(s.sword.change, 'up'); assert.equal(s.sword.wins_this_week, 1);
  assert.equal(s.shield.change, 'up');
  assert.equal(s.bow.change, 'down');
  const rows = L.compareWithPrevious([{ name: 'axe', rank: 1, wins: 2, battles: 2 }], { standings: [{ weapon: 'sword', rank: 1, wins: 1, battles: 1 }] });
  assert.deepEqual([rows[0].change, rows[0].wins_this_week], ['new', 2]);
});

test('highlights: true facts, at most 2 cards per weapon, biggest climb first when there is one', () => {
  const lb = build(fixture());
  const keys = lb.highlights.map((h) => h.key);
  assert.equal(keys[0], 'biggest_hit');
  assert.equal(lb.highlights[0].weapon, 'shield'); assert.equal(lb.highlights[0].value, '33'); assert.match(lb.highlights[0].detail, /VS SWORD - OCT 25 - CRIT/);
  const per = {};
  for (const h of lb.highlights) per[h.weapon] = (per[h.weapon] || 0) + 1;
  assert.ok(Object.values(per).every((n) => n <= 2));
  const climbing = L.buildHighlights([{ rank: 1, name: 'bow', displayName: 'BOW', color: '#fff', change: 'up', prev_rank: 4, wins_this_week: 2, best_hit: 3, damage: 1, battles: 1 }]);
  assert.equal(climbing[1].key, 'climber'); assert.equal(climbing[1].value, '#1'); assert.equal(climbing[1].unit, 'UP 3');
});

test('packaging: genre-native title, category 24, honest text, max 5 hashtags', () => {
  const lb = build(fixture());
  const m = L.buildLeaderboardMetadata(lb);
  assert.equal(m.title, 'Weapon Leaderboard 🏆 Week 1');
  assert.equal(m.category_id, '24'); assert.equal(m.privacy_status, 'private'); assert.equal(m.made_for_kids, false);
  assert.deepEqual(m.packaging.problems, []);
  const text = `${m.title}\n${m.description}\n${m.instagram.caption}\n${m.tags.join(' ')}`;
  assert.doesNotMatch(text, /real physics|physics battle|unscripted|physics-based/i);
  assert.ok((m.instagram.caption.match(/#\w+/g) || []).length <= 5);
  assert.match(m.description, /5 battles/);
  assert.deepEqual(L.leaderboardPackagingProblems({ title: 'Real physics leaderboard', description: '', tags: [], instagram_caption: '' }).length, 1);
});

test('run key -> snapshot date (pbs-lb-YYYY-MM-DD), else the India date', () => {
  assert.equal(L.dateForRunKey('pbs-lb-2026-11-01'), '2026-11-01');
  assert.equal(L.dateForRunKey('manual', Date.parse('2026-10-31T19:00:00Z')), '2026-11-01');
  assert.equal(L.snapshotId('2026-11-01'), 'lb_20261101');
  assert.equal(L.dateOfId('lb_20261101'), '2026-11-01');
});

test('timeline: rows reveal bottom-up with #1 last, highlights after, 8-12 s at 60 fps', () => {
  const lb = build(fixture());
  const T = R.timeline(lb, 60);
  assert.ok(T.rows[3] < T.rows[2] && T.rows[2] < T.rows[1] && T.rows[1] < T.rows[0]);
  assert.ok(T.hookOut < T.rows[0]);
  assert.ok(T.highlights[0] > T.rows[0]);
  assert.ok(T.duration >= 8 && T.duration <= 12); assert.equal(T.totalFrames, Math.round(T.duration * 60));
  const many = R.timeline({ standings: new Array(8).fill(0).map((_, i) => ({ rank: i + 1 })), highlights: [1, 2, 3] }, 60);
  assert.ok(many.duration <= 12);
});

test('soundtrack: the existing music bed + blips, deterministic, no dead air, exact length', () => {
  const T = R.timeline(build(fixture()), 60);
  const a = A.synthesizeLeaderboard(T, { seed: 7 });
  const b = A.synthesizeLeaderboard(T, { seed: 7 });
  assert.equal(a.length, Math.round(T.duration * A.SR));
  assert.deepEqual(Buffer.from(a.buffer), Buffer.from(b.buffer), 'deterministic per seed');
  const rms = (t0, t1) => { let s = 0; const i0 = Math.floor(t0 * A.SR), i1 = Math.floor(t1 * A.SR); for (let i = i0; i < i1; i++) s += a[i] * a[i]; return Math.sqrt(s / (i1 - i0)); };
  for (let t = 0; t + 0.4 <= T.musicEnd; t += 0.2) assert.ok(rms(t, t + 0.4) > Math.pow(10, -45 / 20), `music at ${t.toFixed(1)} s`);
  let peak = 0; for (const v of a) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= 0.9);
  const ev = A.musicEvents(T, 60);
  assert.deepEqual(ev.map((e) => e.type), ['HIT', 'HIT', 'TIME_UP'], 'only the arrangement is driven by synthetic events');
});

test('jpegSize reads JPEG dimensions and rejects PNG', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  assert.equal(R.jpegSize(png), null);
  // minimal SOI + SOF0 header
  const sof = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x05, 0x46, 0x04, 0x38, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  assert.deepEqual(R.jpegSize(sof), { width: 1080, height: 1350 });
});

test('QA gate refuses empty data, missing files, PNG or wrong-size slides', () => {
  const dir = tmp();
  const qa = runLeaderboardQa({ dir, lb: { total_battles: 0, standings: [] }, metadata: null, validation: null, render: { width: 1080, height: 1920, fps: 60 }, totalFrames: 0, slides: [] });
  assert.equal(qa.passed, false);
  for (const k of ['published battles counted', 'standings', 'honest packaging', 'video.mp4', 'rendered', 'slide count']) assert.ok(qa.failed.some((f) => f.startsWith(k)), k);
  fs.mkdirSync(path.join(dir, 'slides'));
  fs.writeFileSync(path.join(dir, 'slides', '1.jpg'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const q2 = runLeaderboardQa({ dir, lb: { total_battles: 1, standings: [{}] }, metadata: { title: 't', packaging: { problems: [] } }, validation: null, render: { width: 1080, height: 1920, fps: 60 }, totalFrames: 0, slides: ['slides/1.jpg'] });
  assert.ok(q2.failed.some((f) => /slide 1: not a JPEG/.test(f)));
});

test('end to end: a real snapshot render (small video size) passes the QA gate with 1080x1350 JPEG slides', { timeout: 240000 }, async () => {
  const { buildSnapshot } = require('../service/leaderboard_worker');
  const src = fixture();
  const root = tmp();
  const dir = path.join(root, '2026-11-01');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ id: 'lb_20261101', date: '2026-11-01', run_key: 'pbs-lb-2026-11-01', created_at: '2026-11-01T12:30:00.000Z', until: '2026-11-01T12:30:00.000Z',
    source_dir: src, lb_root: root, exclude: ['VEMin6GhPMY'], render: { width: 360, height: 640, fps: 60 }, workers: 2 }));
  const msgs = [];
  const out = await buildSnapshot(dir, { emit: (m) => msgs.push(m) });
  assert.equal(out.ok, true, out.error);
  const qa = JSON.parse(fs.readFileSync(path.join(dir, 'qa.json'), 'utf8'));
  assert.equal(qa.passed, true, qa.failed.join('; '));
  const lb = JSON.parse(fs.readFileSync(path.join(dir, 'leaderboard.json'), 'utf8'));
  assert.ok(lb.slides.length >= 2 && lb.slides.length <= 10);
  for (const s of lb.slides) assert.deepEqual(R.jpegSize(fs.readFileSync(path.join(dir, s.file))), { width: 1080, height: 1350 });
  assert.ok(fs.statSync(path.join(dir, 'thumbnail.png')).size > 1000);
  assert.ok(msgs.some((m) => m.type === 'status' && m.status === 'rendering'));
  // the source folder was only read
  assert.equal(fs.existsSync(path.join(src, 'leaderboards')), false);
});
