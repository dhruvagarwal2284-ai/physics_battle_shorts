// Weekly weapon leaderboard, seasons edition: the season calendar, complete rounds only (every
// weapon has the same schedule), the ranking + tie-breaks, week-over-week arrows inside a season,
// the finale champion -> crown + Hall of Champions, the frozen roster, the season-aware rotation,
// honest packaging, the QA gate, the soundtrack, and one small real render (Playwright + FFmpeg)
// that opens on a replay of the biggest hit. Fixture job folders only; no network.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const L = require('../service/leaderboard');
const Season = require('../service/season');
const { pickScenario } = require('../service/rotation');
const { runLeaderboardQa } = require('../service/leaderboard_qa');
const R = require('../video/leaderboard_render');
const A = require('../video/leaderboard_audio');
const Draw = require('../video/leaderboard_draw');
const ff = require('../video/ffmpeg');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lb-'));
const CATALOG = {
  sword: { name: 'sword', displayName: 'SWORD', color: '#e8615a' },
  bow: { name: 'bow', displayName: 'BOW', color: '#e8c14a' },
  hammer: { name: 'hammer', displayName: 'HAMMER', color: '#7fb2e5' },
  shield: { name: 'shield', displayName: 'SHIELD', color: '#6cc28a' },
};
const ROSTER = ['sword_vs_bow', 'sword_vs_shield', 'sword_vs_hammer', 'hammer_vs_bow', 'hammer_vs_shield', 'shield_vs_bow']
  .map((id) => ({ scenario_id: id, fighters: id.split('_vs_') }));

/**
 * Write a battle job folder. b: {day, id, a, b, winner, decision, duration, hp:{}, dmg:{}, hits:[[attacker, amount, crit]], upload, video, at}
 */
function addBattle(src, b) {
  const dir = path.join(src, b.day, b.id);
  fs.mkdirSync(dir, { recursive: true });
  const fighters = [b.a, b.b];
  const result = { job_id: b.id, scenario_id: `${b.a}_vs_${b.b}`, arena: 'open', winner: b.winner, decision: b.decision || 'ko', duration: b.duration || 30,
    hits_by: {}, damage_by: b.dmg || { [b.a]: 50, [b.b]: 40 } };
  for (const f of fighters) result[`${f}_hp`] = (b.hp || {})[f] != null ? b.hp[f] : (f === b.winner ? 40 : 0);
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  fs.writeFileSync(path.join(dir, 'battle.json'), JSON.stringify({ job_id: b.id, plan: { scenario_id: result.scenario_id, fighters }, render: { fps: 60 } }));
  const events = [{ type: 'FIGHT', frame: 1 }].concat((b.hits || []).map(([att, amt, crit], i) => ({ type: crit ? 'CRITICAL_HIT' : 'HIT', frame: 10 + i, attacker: att, target: fighters.find((f) => f !== att), amount: amt })));
  events.push({ type: 'ABILITY_HIT', frame: 99, by: b.a, target: b.b, amount: 50, direct: true }); // never a "biggest hit"
  fs.writeFileSync(path.join(dir, 'events.json'), JSON.stringify(events));
  if (b.upload !== null) fs.writeFileSync(path.join(dir, 'upload.json'), JSON.stringify({ job_id: b.id, status: b.upload || 'uploaded', video_id: b.video || `vid${b.id.slice(-8)}`, uploaded_at: b.at || `${b.day}T16:00:00.000Z` }));
  return dir;
}

/** Season 1 (starts 2026-11-01 18:00 IST): one complete round + 1 pending battle + things that never count. */
function fixture() {
  const src = tmp();
  // round 1
  addBattle(src, { day: '2026-11-02', id: 'battle_1', a: 'sword', b: 'shield', winner: 'sword', duration: 36.9, hp: { sword: 30 }, dmg: { sword: 100, shield: 70 }, hits: [['sword', 20], ['shield', 33, true], ['sword', 12]], video: 'AAAAAAAAAA1' });
  addBattle(src, { day: '2026-11-02', id: 'battle_2', a: 'hammer', b: 'bow', winner: 'hammer', duration: 39, hp: { hammer: 4 }, dmg: { hammer: 100, bow: 96 }, hits: [['hammer', 27, true], ['bow', 14]], video: 'AAAAAAAAAA2', at: '2026-11-02T17:30:00.000Z' });
  addBattle(src, { day: '2026-11-03', id: 'battle_3', a: 'sword', b: 'bow', winner: 'sword', duration: 40.4, hp: { sword: 50 }, dmg: { sword: 100, bow: 50 }, hits: [['sword', 30]], video: 'AAAAAAAAAA3' });
  addBattle(src, { day: '2026-11-03', id: 'battle_4', a: 'shield', b: 'bow', winner: 'shield', duration: 20.6, hp: { shield: 10 }, dmg: { shield: 100, bow: 61 }, hits: [['shield', 18]], video: 'AAAAAAAAAA4', at: '2026-11-03T17:30:00.000Z' });
  addBattle(src, { day: '2026-11-04', id: 'battle_5', a: 'sword', b: 'hammer', winner: null, decision: 'time', duration: 48, hp: { sword: 50, hammer: 50 }, dmg: { sword: 50, hammer: 50 }, hits: [['hammer', 9]], video: 'AAAAAAAAAA5' });
  addBattle(src, { day: '2026-11-04', id: 'battle_6', a: 'hammer', b: 'shield', winner: 'hammer', duration: 31, hp: { hammer: 20 }, dmg: { hammer: 100, shield: 80 }, hits: [['hammer', 15]], video: 'AAAAAAAAAA6', at: '2026-11-04T17:30:00.000Z' });
  // round 2 has started: counted next week
  addBattle(src, { day: '2026-11-05', id: 'battle_7', a: 'sword', b: 'bow', winner: 'bow', dmg: { sword: 70, bow: 100 }, hits: [['bow', 40, true]], video: 'AAAAAAAAAA7' });
  // never counted:
  addBattle(src, { day: '2026-10-30', id: 'battle_preseason', a: 'sword', b: 'bow', winner: 'bow', video: 'AAAAAAAAAA0' });
  addBattle(src, { day: '2026-11-02', id: 'battle_deleted', a: 'sword', b: 'bow', winner: 'bow', video: 'VEMin6GhPMY' });
  addBattle(src, { day: '2026-11-02', id: 'battle_skipped', a: 'sword', b: 'bow', winner: 'bow', upload: 'skipped' });
  addBattle(src, { day: '2026-11-02', id: 'battle_uploading', a: 'sword', b: 'bow', winner: 'bow', upload: 'uploading' });
  addBattle(src, { day: '2026-11-02', id: 'battle_none', a: 'sword', b: 'bow', winner: 'bow', upload: null });
  addBattle(src, { day: '2026-11-02', id: 'battle_mirror', a: 'sword', b: 'sword', winner: 'sword', video: 'AAAAAAAAAA9' });
  return src;
}
/** Finish round 2 (everything except the already-published sword_vs_bow), all won by the first-named weapon. */
function addRound2(src, day = '2026-11-10') {
  [['sword', 'shield'], ['hammer', 'bow'], ['shield', 'bow'], ['sword', 'hammer'], ['hammer', 'shield']].forEach(([a, b], i) => {
    addBattle(src, { day, id: `battle_r2_${i}`, a, b, winner: a, dmg: { [a]: 100, [b]: 60 }, hits: [[a, 10 + i]], video: `BBBBBBBBBB${i}`, at: `${day}T${String(10 + i).padStart(2, '0')}:00:00.000Z` });
  });
}
const build = (src, lbRoot, o = {}) => L.buildLeaderboard(Object.assign({ sourceDir: src, lbRoot: lbRoot || tmp(), date: '2026-11-08', until: '2026-11-08T12:00:00.000Z', exclude: new Set(['VEMin6GhPMY']), catalog: CATALOG, registered: ROSTER }, o));
const publish = (lbRoot, lb) => {
  const dir = path.join(lbRoot, lb.date);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'leaderboard.json'), JSON.stringify(lb));
  fs.writeFileSync(path.join(dir, 'upload.json'), JSON.stringify({ status: 'uploaded', video_id: `LB${lb.date.replace(/-/g, '')}0` }));
};

// ------------------------------------------------------------------ calendar
test('season calendar: 4-week seasons from a Sunday 18:00 IST, week 4 = finale', () => {
  const c = Season.seasonClock('2026-11-01');
  assert.deepEqual([c.forSnapshot('2026-11-01').n], [0], 'the start Sunday itself is pre-season');
  const w1 = c.forSnapshot('2026-11-08');
  assert.deepEqual([w1.n, w1.week, w1.finale, w1.start, w1.cutoff], [1, 1, false, '2026-11-01T12:30:00.000Z', '2026-11-08T12:30:00.000Z']);
  assert.deepEqual([c.forSnapshot('2026-11-29').week, c.forSnapshot('2026-11-29').finale], [4, true]);
  // Season 2 was restarted on Fri 11 Dec (9-day week 1): Sun 13 Dec has no leaderboard, 20 Dec is week 1
  assert.deepEqual([c.forSnapshot('2026-12-13').n, c.forSnapshot('2026-12-13').week, c.forSnapshot('2026-12-13').due], [2, 0, false]);
  assert.deepEqual([c.forSnapshot('2026-12-20').n, c.forSnapshot('2026-12-20').week, c.forSnapshot('2026-12-20').due], [2, 1, true]);
  assert.equal(c.forSnapshot('2026-11-08', '2026-11-08T09:00:00.000Z').cutoff, '2026-11-08T09:00:00.000Z', 'an earlier run cuts off at its own time');
  assert.equal(c.seasonAt(Date.parse('2026-11-29T12:30:00.000Z')), 1, 'the finale cut-off still belongs to season 1');
  assert.equal(c.seasonAt(Date.parse('2026-11-29T12:31:00.000Z')), 2);
  assert.throws(() => Season.seasonClock('2026-11-02'), /Sunday/);
});

// ------------------------------------------------------------------ what counts
test('only published battles of this season count; excluded ids, mirrors, pre-season and late uploads are left out', () => {
  const src = fixture();
  const lb = build(src);
  assert.equal(lb.season.n, 1); assert.equal(lb.week, 1);
  assert.deepEqual(lb.battles.map((b) => b.job_id), ['battle_1', 'battle_2', 'battle_3', 'battle_4', 'battle_5', 'battle_6']);
  assert.deepEqual(lb.pending.map((b) => b.job_id), ['battle_7']);
  const why = Object.fromEntries(lb.skipped.map((s) => [s.job_id, s.reason]));
  assert.match(why.battle_deleted, /excluded/);
  assert.match(why.battle_mirror, /mirror/);
  assert.equal(why.battle_skipped, undefined, 'never-uploaded jobs are simply not published battles');
  assert.ok(!lb.battles.concat(lb.pending).some((b) => b.job_id === 'battle_preseason'), 'uploaded before season 1 started');
  const early = build(src, null, { until: '2026-11-03T00:00:00.000Z' });
  assert.equal(early.season.rounds, 0, 'battles uploaded after the cut-off wait');
  assert.equal(early.total_battles, 0);
  assert.ok(L.loadExclude().has('VEMin6GhPMY'));
  assert.ok(L.loadExclude({ extra: 'abc123XYZ00, def' }).has('def'));
});

test('complete rounds only: every weapon has the same battles and met every rival equally often', () => {
  const lb = build(fixture());
  assert.equal(lb.season.rounds, 1);
  assert.equal(lb.season.battles_per_weapon, 3);
  assert.ok(lb.standings.every((s) => s.battles === 3), JSON.stringify(lb.standings.map((s) => [s.weapon, s.battles])));
  for (const a of lb.h2h.weapons) for (const b of lb.h2h.weapons) {
    if (a === b) continue;
    const c = lb.h2h.cells[a][b];
    assert.equal(c.w + c.l + c.d, 1, `${a} vs ${b} met once`);
  }
  assert.deepEqual(lb.season.next_round, { fought: 1, of: 6 });
  assert.equal(lb.season.pending, 1);
  // a missing matchup holds the whole round back (deleted video => not complete)
  const src = tmp();
  for (const m of ROSTER.slice(0, 5)) addBattle(src, { day: '2026-11-02', id: `b_${m.scenario_id}`, a: m.fighters[0], b: m.fighters[1], winner: m.fighters[0] });
  const part = build(src);
  assert.equal(part.season.rounds, 0); assert.equal(part.standings.length, 0); assert.equal(part.pending.length, 5);
  assert.equal(Season.splitRounds([], []).rounds, 0);
});

test('ranking: points (win 1, draw 1/2), then head-to-head, then damage difference, then KO wins', () => {
  const lb = build(fixture());
  const s = Object.fromEntries(lb.standings.map((r) => [r.weapon, r]));
  // sword W W D = 2.5, hammer W D W = 2.5 (their game was a draw), shield 1, bow 0
  assert.deepEqual(lb.standings.map((r) => r.weapon), ['sword', 'hammer', 'shield', 'bow']);
  assert.deepEqual([s.sword.points, s.hammer.points], [2.5, 2.5]);
  assert.deepEqual([s.sword.h2h_points, s.hammer.h2h_points], [0.5, 0.5], 'head-to-head is level');
  assert.deepEqual([s.sword.diff, s.hammer.diff], [80, 24], 'so damage difference decides');
  assert.deepEqual([s.sword.wins, s.sword.losses, s.sword.draws], [2, 0, 1]);
  assert.equal(s.sword.best_hit, 30, 'the direct ability damage (50) is not a weapon hit');
  assert.equal(s.shield.best_hit, 33); assert.equal(s.shield.crits, 1);
  // a three-way tie whose mini table is level falls through to damage difference
  const syn = (fighters, winner, damage_by) => ({ fighters, winner, damage_by, decision: 'ko', hp: {}, hits_by: {}, events: null });
  const rows = Season.seasonStandings([
    syn(['a', 'b'], 'b', { a: 99, b: 1 }), syn(['a', 'c'], 'a', { a: 99, c: 1 }), syn(['b', 'c'], 'c', { b: 1, c: 2 }),
  ], (list) => L.aggregate(list, {})).rows;
  // all on 1 point; a beat c, b beat a, c beat b -> mini table level -> damage difference
  assert.deepEqual(rows.map((r) => r.name), ['a', 'c', 'b']);
  const two = Season.seasonStandings([
    syn(['x', 'y'], 'y', { x: 99, y: 1 }), syn(['x', 'z'], 'x', { x: 1, z: 99 }), syn(['y', 'z'], 'z', { y: 1, z: 2 }),
    syn(['x', 'y'], 'y', { x: 99, y: 1 }), syn(['x', 'z'], 'z', { x: 99, z: 1 }), syn(['y', 'z'], 'y', { y: 1, z: 99 }),
  ], (list) => L.aggregate(list, {})).rows;
  // y 3 pts; x 1 and z 2 -> plain points order
  assert.deepEqual(two.map((r) => r.name), ['y', 'z', 'x']);
  // tied on points: the head-to-head winner goes first even with a far worse damage difference
  const h2 = Season.seasonStandings([
    syn(['p', 'r'], 'p', { p: 99, r: 1 }), syn(['p', 's'], 'p', { p: 99, s: 1 }), syn(['p', 'q'], 'q', { p: 90, q: 10 }),
    syn(['q', 's'], 'q', { q: 20, s: 10 }), syn(['q', 'r'], 'r', { q: 1, r: 2 }), syn(['r', 's'], 's', { r: 5, s: 6 }),
  ], (list) => L.aggregate(list, {})).rows;
  assert.deepEqual(h2.map((r) => [r.name, r.points]), [['q', 2], ['p', 2], ['s', 1], ['r', 1]]);
  assert.ok(h2.find((r) => r.name === 'p').diff > h2.find((r) => r.name === 'q').diff);
});

test('arrows compare with the previous PUBLISHED snapshot of the same season; a new season starts clean', () => {
  const src = fixture();
  const root = tmp();
  const w1 = build(src, root);
  assert.equal(w1.previous, null);
  assert.ok(w1.standings.every((r) => r.change === null), 'week 1: no arrows');
  addRound2(src);
  assert.equal(build(src, root, { date: '2026-11-15', until: null }).previous, null, 'an unpublished snapshot is not a base');
  publish(root, w1);
  const w2 = build(src, root, { date: '2026-11-15', until: null });
  assert.equal(w2.week, 2); assert.equal(w2.season.rounds, 2);
  assert.equal(w2.previous.id, 'lb_20261108');
  assert.equal(w2.battles_this_week, 6);
  const s = Object.fromEntries(w2.standings.map((r) => [r.weapon, r]));
  assert.ok(['up', 'down', 'same'].includes(s.sword.change));
  assert.ok(w2.standings.every((r) => r.battles === 6));
  // season 2, week 1: the season-1 snapshot is not a base
  const s2 = build(src, root, { date: '2026-12-13', until: null });
  assert.equal(s2.season.n, 2); assert.equal(s2.previous, null); assert.equal(s2.season.rounds, 0, 'every weapon back to 0');
});

test('finale: #1 is the champion; once published it wears the crown next season and joins the Hall of Champions', () => {
  const src = fixture();
  const root = tmp();
  const fin = build(src, root, { date: '2026-11-29', until: null });
  assert.equal(fin.season.finale, true);
  assert.equal(fin.season.champion, 'sword');
  assert.equal(fin.standings[0].champion, true);
  // unpublished finale: no crown, no title
  assert.equal(Season.defendingChampion(root, 2), null);
  publish(root, fin);
  assert.deepEqual(Season.hallOfChampions(root, 2), { sword: 1 });
  assert.deepEqual(Season.hallOfChampions(root, 1), {}, 'a season never counts its own title');
  const clock = Season.seasonClock('2026-11-01');
  const p = Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'] }, nowIso: '2026-12-02T10:00:00.000Z' });
  // Season 2: non-manifest battles get no season tag (service/season2.js tags official slots), and the
  // opening backdrop only on the open arena (D5); the crown is unchanged.
  assert.deepEqual(p, { season: null, crown: 'sword' }, 'opening week of season 2, not a manifest slot');
  assert.deepEqual(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'], arena: 'open' }, nowIso: '2026-12-02T10:00:00.000Z' }), { season: null, crown: 'sword', backdrop: 'season_opening' });
  assert.equal(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['hammer', 'bow'] }, nowIso: '2026-12-02T10:00:00.000Z' }).crown, null);
  assert.equal(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'] }, nowIso: '2027-01-17T10:00:00.000Z' }).crown, null, 'only during the next season');
  // season 2 table shows the title and the defending flag
  for (const m of ROSTER) addBattle(src, { day: '2026-12-13', id: `s2_${m.scenario_id}`, a: m.fighters[0], b: m.fighters[1], winner: m.fighters[1] });
  const s2 = build(src, root, { date: '2026-12-20', until: null });
  const sw = s2.standings.find((r) => r.weapon === 'sword');
  assert.deepEqual([sw.titles, sw.defending], [1, true]);
  assert.equal(s2.season.defending_champion, 'sword');
  // a re-published finale for the same season can't add a second title
  publish(root, Object.assign({}, fin, { date: '2026-11-30', id: 'lb_20261130' }));
  assert.deepEqual(Season.hallOfChampions(root, 3), { sword: 1 });
});

test('roster is frozen at first use: a matchup added mid-season waits for the next season', () => {
  const src = fixture();
  const root = tmp();
  build(src, root);
  const f = Season.rosterFile(root, 1);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).roster.length, 6);
  addBattle(src, { day: '2026-11-05', id: 'battle_axe', a: 'axe', b: 'sword', winner: 'axe', video: 'CCCCCCCCCC1' });
  const lb = build(src, root, { registered: ROSTER.concat([{ scenario_id: 'axe_vs_sword', fighters: ['axe', 'sword'] }]) });
  assert.equal(lb.season.roster.length, 6);
  assert.match(lb.skipped.find((s) => s.job_id === 'battle_axe').reason, /next season/);
  assert.ok(!lb.standings.some((r) => r.weapon === 'axe'));
});

test('rotation: the matchup with the fewest published battles this season goes first, then least-recent', () => {
  const ids = ROSTER.map((m) => m.scenario_id);
  const published = Object.fromEntries(ids.map((id) => [id, 2]));
  published.hammer_vs_bow = 1;
  const h = ids.map((id) => ({ event: 'completed', scenario_id: id }));
  assert.equal(pickScenario({ runKey: 'k', scenarioIds: ids, history: h, published }), 'hammer_vs_bow', 'the hole is refilled first, even if rendered recently');
  published.hammer_vs_bow = 2;
  assert.equal(pickScenario({ runKey: 'k', scenarioIds: ids, history: h, published }), ids[0], 'level counts: least recently completed');
  assert.equal(pickScenario({ runKey: 'k', scenarioIds: ids.concat(['axe_vs_sword']), history: h, published }), ids[0], 'a matchup off the roster is not picked');
  // the counts the server feeds it come from the published battles of the running season
  const src = fixture();
  const sc = Season.seasonCounts({ sourceDir: src, lbRoot: tmp(), exclude: new Set(['VEMin6GhPMY']), clock: Season.seasonClock('2026-11-01'), registered: ROSTER, nowIso: '2026-11-06T00:00:00.000Z' });
  assert.equal(sc.season, 1);
  assert.equal(sc.counts.sword_vs_bow, 2); assert.equal(sc.counts.hammer_vs_shield, 1);
  assert.equal(Season.seasonCounts({ sourceDir: src, lbRoot: tmp(), clock: Season.seasonClock('2026-11-01'), registered: ROSTER, nowIso: '2026-10-31T00:00:00.000Z' }), null, 'pre-season: original rotation');
});

test('highlights stay true and varied; the replay picks the biggest counted hit with its frame', () => {
  const lb = build(fixture());
  assert.equal(lb.highlights[0].key, 'biggest_hit');
  assert.equal(lb.highlights[0].weapon, 'shield'); assert.equal(lb.highlights[0].value, '33');
  const per = {};
  for (const h of lb.highlights) per[h.weapon] = (per[h.weapon] || 0) + 1;
  assert.ok(Object.values(per).every((n) => n <= 2));
  assert.deepEqual([lb.replay.folder, lb.replay.frame, lb.replay.amount, lb.replay.crit], ['2026-11-02/battle_1', 11, 33, true], 'the pending 40-crit is not counted yet');
});

test('packaging: season title, plain-language format line, honest, max 5 hashtags', () => {
  const lb = build(fixture());
  const m = L.buildLeaderboardMetadata(lb);
  assert.equal(m.title, 'Weapon Leaderboard 🏆 Season 1 · Week 1');
  assert.equal(m.season, 1); assert.equal(m.finale, false);
  assert.match(m.description, /4 weapons\. Every weapon has fought every other weapon once this season\./);
  assert.match(m.description, /Who wins Season 1\?/);
  assert.equal(m.category_id, '24'); assert.equal(m.privacy_status, 'private');
  assert.deepEqual(m.packaging.problems, []);
  assert.doesNotMatch(`${m.title}\n${m.description}\n${m.instagram.caption}`, /real physics|physics battle|unscripted|physics-based/i);
  assert.ok((m.instagram.caption.match(/#\w+/g) || []).length <= 5);
  const fin = L.buildLeaderboardMetadata(build(fixture(), null, { date: '2026-11-29', until: null }));
  assert.equal(fin.title, 'Weapon Leaderboard 🏆 Season 1 Finale');
  assert.match(fin.description, /Who takes Season 2\?/);
  assert.doesNotMatch(fin.title + fin.description, /SWORD|sword/, 'the champion is not spoiled in the title/description');
  assert.equal(L.leaderboardPackagingProblems({ title: 'Real physics leaderboard', description: '', tags: [], instagram_caption: '' }).length, 1);
  const lines = Draw.seasonLines(lb);
  assert.deepEqual([lines.head, lines.explain, lines.next], ['SEASON 1 - WEEK 1 OF 4', 'EVERY WEAPON FOUGHT EVERY WEAPON ONCE', 'NEXT ROUND: 1 OF 6 BATTLES DONE']);
});

test('run key -> snapshot date (pbs-lb-YYYY-MM-DD), else the India date', () => {
  assert.equal(L.dateForRunKey('pbs-lb-2026-11-08'), '2026-11-08');
  assert.equal(L.dateForRunKey('manual', Date.parse('2026-10-31T19:00:00Z')), '2026-11-01');
  assert.equal(L.snapshotId('2026-11-08'), 'lb_20261108');
  assert.equal(L.dateOfId('lb_20261108'), '2026-11-08');
});

test('timeline: rows reveal bottom-up with #1 last; the finale drops the crown then shows the champion', () => {
  const T = R.timeline(build(fixture()), 60);
  assert.ok(T.rows[3] < T.rows[2] && T.rows[2] < T.rows[1] && T.rows[1] < T.rows[0]);
  assert.ok(T.hookOut < T.rows[0]); assert.equal(T.crown, null);
  assert.ok(T.duration >= 8 && T.duration <= 12); assert.equal(T.totalFrames, Math.round(T.duration * 60));
  const F = R.timeline(build(fixture(), null, { date: '2026-11-29', until: null }), 60);
  assert.ok(F.crown > F.rows[0] && F.highlights[0] > F.crown);
  assert.ok(F.duration <= 12);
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
});

test('jpegSize reads JPEG dimensions and rejects PNG', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  assert.equal(R.jpegSize(png), null);
  const sof = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x05, 0x46, 0x04, 0x38, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  assert.deepEqual(R.jpegSize(sof), { width: 1080, height: 1350 });
});

test('QA gate refuses pre-season, no complete round, missing files, PNG or wrong-size slides', () => {
  const dir = tmp();
  const qa = runLeaderboardQa({ dir, lb: { total_battles: 0, standings: [], season: { n: 0, rounds: 0 } }, metadata: null, validation: null, render: { width: 1080, height: 1920, fps: 60 }, totalFrames: 0, slides: [] });
  assert.equal(qa.passed, false);
  for (const k of ['season running', 'complete rounds', 'standings', 'honest packaging', 'video.mp4', 'rendered', 'slide count']) assert.ok(qa.failed.some((f) => f.startsWith(k)), k);
  const q1 = runLeaderboardQa({ dir, lb: { total_battles: 0, standings: [], season: { n: 1, week: 1, rounds: 0 } }, metadata: null, validation: null, render: { width: 1080, height: 1920, fps: 60 }, totalFrames: 0, slides: [] });
  assert.ok(!q1.failed.some((f) => f.startsWith('season running')));
  assert.ok(q1.failed.some((f) => /^complete rounds: 0 complete rounds/.test(f)));
  fs.mkdirSync(path.join(dir, 'slides'));
  fs.writeFileSync(path.join(dir, 'slides', '1.jpg'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const q2 = runLeaderboardQa({ dir, lb: { total_battles: 6, standings: [{}], season: { n: 1, rounds: 1 } }, metadata: { title: 't', packaging: { problems: [] } }, validation: null, render: { width: 1080, height: 1920, fps: 60 }, totalFrames: 0, slides: ['slides/1.jpg'] });
  assert.ok(q2.failed.some((f) => /slide 1: not a JPEG/.test(f)));
});

test('end to end: a real snapshot render opens on the replay of the biggest hit and passes the QA gate', { timeout: 300000 }, async () => {
  const { buildSnapshot } = require('../service/leaderboard_worker');
  const src = fixture();
  // a small stand-in battle video (60 fps, with sound) for the biggest-hit battle
  const vid = path.join(src, '2026-11-02', 'battle_1', 'video.mp4');
  const g = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=60:duration=5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vid], { encoding: 'utf8' });
  assert.equal(g.status, 0, g.stderr);
  const root = tmp();
  const dir = path.join(root, '2026-11-08');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ id: 'lb_20261108', date: '2026-11-08', run_key: 'pbs-lb-2026-11-08', created_at: '2026-11-08T12:30:00.000Z', until: '2026-11-08T12:30:00.000Z',
    source_dir: src, lb_root: root, exclude: ['VEMin6GhPMY'], render: { width: 360, height: 640, fps: 60 }, workers: 2, season_start: '2026-11-01' }));
  const msgs = [];
  const out = await buildSnapshot(dir, { emit: (m) => msgs.push(m) });
  assert.equal(out.ok, true, out.error);
  const qa = JSON.parse(fs.readFileSync(path.join(dir, 'qa.json'), 'utf8'));
  assert.equal(qa.passed, true, qa.failed.join('; '));
  const lb = JSON.parse(fs.readFileSync(path.join(dir, 'leaderboard.json'), 'utf8'));
  assert.equal(lb.replay_clip.folder, '2026-11-02/battle_1');
  assert.equal(lb.replay_clip.frames, Math.round(R.REPLAY.length * 60));
  const info = ff.probe(path.join(dir, 'video.mp4'));
  assert.equal(info.frames, lb.replay_clip.frames + R.timeline(lb, 60).totalFrames, 'replay + table, frame-exact');
  assert.deepEqual(lb.slides.map((s) => s.kind).slice(0, 2), ['standings', 'h2h']);
  for (const s of lb.slides) assert.deepEqual(R.jpegSize(fs.readFileSync(path.join(dir, s.file))), { width: 1080, height: 1350 });
  assert.ok(fs.statSync(path.join(dir, 'thumbnail.png')).size > 1000);
  assert.ok(msgs.some((m) => m.type === 'status' && m.status === 'rendering'));
  assert.equal(fs.existsSync(path.join(src, 'leaderboards')), false, 'the source folder was only read');
});
