// Season 2 weekly leaderboard (points-table Reel) + knockout bracket: data shape from
// service/season2.js, Season 1 routing untouched, platform safe zones of every drawn element,
// Instagram Reel-vs-carousel routing by season (idempotent instagram.json), and the workflow's
// leaderboard QA gate for a Reel snapshot. Mocks only: no network, no posting.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const L2 = require('../service/leaderboard_s2');
const { makeDemoSource } = require('../service/leaderboard_s2_demo');
const R2 = require('../video/leaderboard_s2_render');
const uploads = require('../service/uploads');
const { publishLeaderboard, isReelSnapshot } = require('../service/leaderboard_instagram');

const tmp = (p = 'pbs-lb2-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const cut = (date) => new Date(Date.parse(`${date}T12:30:00Z`)).toISOString(); // Sunday 18:00 IST

let SRC = null;
const src = () => {
  if (!SRC) { SRC = tmp(); makeDemoSource(SRC, { through: 60, skip: [9], bracket: ['sf1', 'sf2', 'final'] }); }
  return SRC;
};
const build = (date) => L2.buildLeaderboardS2({ sourceDir: src(), date, until: cut(date) });

// ================================================================= routing / Season 1 identity
test('season routing: Season 1 dates keep the Season 1 builder, Season 2 dates take the Reel path', () => {
  for (const d of ['2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']) assert.equal(L2.useSeason2(d), false, d);
  for (const d of ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27', '2027-01-03']) assert.equal(L2.useSeason2(d), true, d);
});

test('worker: a Season 1 snapshot builds through the unchanged Season 1 path (no snapshot.json, no Reel metadata)', async () => {
  const { buildSnapshot } = require('../service/leaderboard_worker');
  const dir = tmp(), source = tmp(), lbRoot = tmp();
  fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ id: 'lb_20261115', date: '2026-11-15', until: '2026-11-15T12:30:00.000Z', source_dir: source, lb_root: lbRoot, exclude: [] }));
  const r = await buildSnapshot(dir);
  const lb = JSON.parse(fs.readFileSync(path.join(dir, 'leaderboard.json'), 'utf8'));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
  assert.equal(lb.kind, undefined);
  assert.equal(lb.season.n, 1);
  assert.equal(meta.instagram.type, 'carousel', 'Season 1 metadata stays a carousel');
  assert.equal(fs.existsSync(path.join(dir, 'snapshot.json')), false);
  assert.equal(r.ok, false); // no complete round in an empty source: QA refuses, exactly as before
});

test('worker: a Season 2 snapshot takes the Season 2 builder (snapshot.json archived, Reel metadata)', async () => {
  const { buildSnapshot } = require('../service/leaderboard_worker');
  const dir = tmp(), source = tmp();
  fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ id: 'lb_20261206', date: '2026-12-06', until: cut('2026-12-06'), source_dir: source, exclude: [] }));
  const r = await buildSnapshot(dir);
  const lb = JSON.parse(fs.readFileSync(path.join(dir, 'leaderboard.json'), 'utf8'));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
  assert.equal(lb.kind, 'season2');
  assert.equal(meta.instagram.type, 'reel');
  assert.ok(fs.existsSync(path.join(dir, 'snapshot.json')));
  assert.equal(r.ok, false); // nothing counted yet -> QA refuses honestly
  assert.ok(r.qa.failed.some((f) => /counted battles/.test(f)));
});

// ================================================================= Season 2 shape
test('Season 2 week snapshot: points table, story cards, missed slot, archive fields', () => {
  const { lb, snap } = build('2026-12-20');
  assert.equal(lb.kind, 'season2');
  assert.deepEqual([lb.season.n, lb.season.week, lb.season.finale], [2, 2, false]);
  assert.deepEqual(lb.season.missing_slots, ['S2-B009']);
  assert.equal(lb.total_battles, 31, 'battles 1-32 (to Sun 20 Dec 16:00) minus the missed B009');
  for (const k of ['standings', 'rise', 'fall', 'current_streak', 'longest_streak', 'weapon_of_week', 'remaining_battles', 'outlook', 'leader_clinched', 'missing_slots']) assert.ok(k in snap, k);
  assert.equal(lb.standings.length, 4);
  for (const s of lb.standings) {
    assert.equal(s.points, 3 * s.wins + s.draws, s.weapon);
    assert.ok(s.displayName && s.color);
  }
  assert.ok(lb.standings.every((s, i) => i === 0 || lb.standings[i - 1].points >= s.points));
  assert.equal(lb.standings.reduce((a, s) => a + s.played, 0), 2 * lb.total_battles);
  const keys = lb.cards.map((c) => c.key);
  assert.deepEqual(keys, ['rise', 'fall', 'streak', 'weapon_of_week', 'outlook'].filter((k) => keys.includes(k)));
  assert.ok(keys.includes('outlook') && keys.includes('weapon_of_week'));
  assert.equal(lb.bracket.shown, false);
  assert.equal(lb.bracket.projected, true);
  const meta = L2.buildMetadataS2(lb);
  assert.equal(meta.instagram.type, 'reel');
  assert.deepEqual(meta.packaging.problems, []);
  assert.match(meta.description, /Not counted \(not published\): S2-B009/);
});

test('Season 2 finale: regular-season No. 1 card, knockout bracket with champion', () => {
  const { lb } = build('2027-01-03');
  assert.equal(lb.season.finale, true);
  assert.deepEqual(lb.cards.map((c) => c.key), ['regular_no1']);
  assert.ok(lb.bracket.shown !== false && lb.bracket.seeded && !lb.bracket.projected);
  assert.ok(lb.bracket.matches.final.played && lb.bracket.champion);
  assert.equal(lb.season.champion, lb.bracket.champion.weapon);
  const sf1 = lb.bracket.matches.sf1;
  assert.deepEqual([sf1.a.seed, sf1.b.seed], [1, 4]);
  assert.equal(lb.standings.filter((s) => s.champion).length, 1);
});

test('timeline: Reel length 7-20 s with the replay, cards in order, bracket only in the finale', () => {
  for (const d of ['2026-12-13', '2026-12-20', '2026-12-27', '2027-01-03']) {
    const { lb } = build(d);
    const T = R2.timelineS2(lb, 60);
    const total = T.duration + 2.6;
    assert.ok(T.duration >= 8 && total <= R2.MAX_SECONDS, `${d}: ${total}`);
    assert.equal(T.cards.length, lb.cards.length);
    T.cards.forEach((c, i) => { assert.ok(c.start > T.rows[0]); if (i) assert.ok(c.start >= T.cards[i - 1].end - 1e-9); });
    assert.equal(!!T.bracket, d === '2027-01-03', d);
    if (T.bracket) assert.ok(T.bracket.foot + 1 < T.duration);
  }
  const bd = L2.buildBracketData({ sourceDir: src(), date: '2026-12-20', until: cut('2026-12-20') });
  const TB = R2.timelineS2(bd, 60, 'bracket');
  assert.ok(TB.duration >= R2.MIN_SECONDS && TB.duration <= R2.MAX_SECONDS);
  assert.equal(L2.buildBracketMetadata(bd).instagram.type, 'reel');
  assert.deepEqual(L2.buildBracketMetadata(bd).packaging.problems, []);
  // the AAC track never overhangs the last video frame by more than 8 ms (ffmpeg.validate samples it)
  for (let n = 480; n < 1200; n += 7) for (const extra of [0, 156]) {
    const k = R2.alignAac(n, 60, extra), s = Math.round(((k + extra) / 60) * 44100);
    assert.ok(k >= n && k < n + 24 && (Math.ceil(s / 1024) * 1024 - s) / 44100 <= 0.008, `${n}+${extra}`);
  }
});

// ================================================================= safe zones (real browser painter)
const SAFE = { top: 120, bottom: 1555, right: 930, rightFromY: 960 };
function assertSafe(boxes, where) {
  for (const b of boxes) {
    assert.ok(b.y0 >= SAFE.top, `${where}: ${b.kind} at y ${b.y0} < ${SAFE.top}`);
    assert.ok(b.y1 <= SAFE.bottom, `${where}: ${b.kind} reaches y ${b.y1} > ${SAFE.bottom}`);
    if (b.y1 > SAFE.rightFromY) assert.ok(b.x1 <= SAFE.right, `${where}: ${b.kind} reaches x ${b.x1} > ${SAFE.right} below y ${SAFE.rightFromY}`);
    assert.ok(b.x0 >= 0 && b.x1 <= 1080, `${where}: off-canvas ${JSON.stringify(b)}`);
  }
}
test('safe zones: every element of the week video, the finale (table + bracket), the banner and the bracket graphic', { timeout: 180000 }, async () => {
  for (const d of ['2026-12-13', '2026-12-27']) {
    const { lb } = build(d);
    const p = await R2.probeBoxes({ lb });
    assert.ok(p.frames.length > 30);
    p.frames.forEach((bx, i) => assertSafe(bx, `${d} t=${p.times[i]}`));
    assertSafe(p.still, `${d} bracket still`);
    assertSafe(p.banner, `${d} banner`);
    // one fitted size per element, shared by all rows/cards
    for (const v of [p.sizes.table.nameSize, p.sizes.table.s1, p.sizes.card.valueSize, p.sizes.card.detailS, p.sizes.bracket.nameSize]) assert.equal(typeof v, 'number');
    // text actually reaches the lower card strip (the cards are drawn)
    assert.ok(p.frames.some((bx) => bx.some((b) => b.kind === 'anton' && b.y0 > 1400)), `${d}: no card drawn`);
  }
  const bd = L2.buildBracketData({ sourceDir: src(), date: '2026-12-20', until: cut('2026-12-20') });
  const pb = await R2.probeBoxes({ lb: bd, mode: 'bracket' });
  pb.frames.forEach((bx, i) => assertSafe(bx, `bracket t=${pb.times[i]}`));
});

// ================================================================= Instagram: Reel vs carousel
const IG_USER = '17841400000000001';
const cfg = (o = {}) => Object.assign({ leaderboardEnabled: true, instagramUploadEnabled: true, instagramUserId: IG_USER, instagramAccessToken: 'EAAtest_secret', instagramGraphVersion: 'v24.0',
  instagramGraphBase: 'https://graph.test', instagramUploadBase: 'https://rupload.test', pagesGithubRepo: 'x/y', pagesGithubToken: 'gh', pagesBaseUrl: 'https://pages.test', githubApiBase: 'https://api.github.test' }, o);
function reelMock() {
  const calls = [];
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (/\/media_publish$/.test(url)) return reply({ id: '17900000000000002' });
    if (/\/media$/.test(url)) return reply({ id: '17800000000000001' });
    if (url.startsWith('https://rupload.test')) return reply({ success: true });
    if (/fields=status_code/.test(url)) return reply({ status_code: 'FINISHED' });
    if (/fields=permalink/.test(url)) return reply({ permalink: 'https://www.instagram.com/reel/AbC123/' });
    return { ok: false, status: 404, headers: { get: () => 'application/json' }, text: async () => '{}' };
  };
  return { calls, fetchImpl };
}
function snapDir({ season, id = 'lb_20261213' }) {
  const d = tmp('pbs-lb2ig-');
  const meta = season >= 2 ? { season, title: 'Weapon Leaderboard 🏆 Season 2 · Week 2', instagram: { caption: 'S2 week 2', type: 'reel', share_to_feed: true, thumb_offset_ms: 17500 } }
    : { title: 'Weapon Leaderboard 🏆 Week 2', instagram: { caption: 'S1' } };
  fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify(meta));
  fs.writeFileSync(path.join(d, 'leaderboard.json'), JSON.stringify({ id, slides: [] }));
  fs.writeFileSync(path.join(d, 'video.mp4'), Buffer.alloc(4096, 7));
  uploads.updateUpload(d, id, { status: 'uploading', visibility: 'private' });
  uploads.updateUpload(d, id, { status: 'uploaded', video_id: 'LbVid_54321', visibility: 'private' });
  return d;
}
const fast = { sleep: async () => {}, pollMs: 0, uploadRetryMs: 0 };

test('Instagram: a Season 2 snapshot posts video.mp4 as a REEL (battle publisher); instagram.json is idempotent', async () => {
  const d = snapDir({ season: 2 });
  assert.equal(isReelSnapshot(d), true);
  const m = reelMock();
  const out = await publishLeaderboard(Object.assign({ dir: d, id: 'lb_20261213', cfg: cfg(), runKey: 'pbs-lb-2026-12-13', fetchImpl: m.fetchImpl }, fast));
  assert.equal(out.status, 'uploaded');
  assert.equal(out.type, 'reel');
  const create = m.calls.find((c) => /\/media$/.test(c.url));
  const body = JSON.parse(create.body);
  assert.equal(body.media_type, 'REELS');
  assert.equal(body.thumb_offset, 17500);
  assert.ok(m.calls.some((c) => c.url.startsWith('https://rupload.test')));
  assert.ok(!m.calls.some((c) => /github|pages\.test/.test(c.url)), 'no slide hosting for a Reel');
  const rec = uploads.readInstagram(d, 'lb_20261213');
  assert.equal(rec.status, 'uploaded');
  assert.equal(rec.media_id, '17900000000000002');
  const raw = fs.readFileSync(path.join(d, 'instagram.json'), 'utf8');
  // second call: nothing posted again, record unchanged
  const m2 = reelMock();
  const again = await publishLeaderboard(Object.assign({ dir: d, id: 'lb_20261213', cfg: cfg(), fetchImpl: m2.fetchImpl }, fast));
  assert.equal(again.status, 'already_uploaded');
  assert.equal(m2.calls.length, 0);
  assert.equal(fs.readFileSync(path.join(d, 'instagram.json'), 'utf8'), raw);
});

test('Instagram: an interrupted Reel attempt blocks retries (uncertain), and LEADERBOARD_ENABLED=false posts nothing', async () => {
  const d = snapDir({ season: 2 });
  const m = reelMock();
  const off = await publishLeaderboard(Object.assign({ dir: d, id: 'lb_20261213', cfg: cfg({ leaderboardEnabled: false }), fetchImpl: m.fetchImpl }, fast));
  assert.equal(off.status, 'not_attempted');
  uploads.updateInstagram(d, 'lb_20261213', { status: 'uploading' });
  const u = await publishLeaderboard(Object.assign({ dir: d, id: 'lb_20261213', cfg: cfg(), fetchImpl: m.fetchImpl }, fast));
  assert.equal(u.status, 'uncertain');
  assert.equal(m.calls.length, 0);
});

test('Instagram: a Season 1 snapshot keeps the carousel path (never a Reel)', async () => {
  const d = snapDir({ season: 1 });
  assert.equal(isReelSnapshot(d), false);
  const m = reelMock();
  const out = await publishLeaderboard(Object.assign({ dir: d, id: 'lb_20261213', cfg: cfg(), fetchImpl: m.fetchImpl }, fast));
  assert.equal(out.type, undefined);
  assert.equal(out.status, 'not_attempted');
  assert.match(out.reason, /slides missing/); // the carousel's own check: no Reel was tried
  assert.equal(m.calls.length, 0);
});

// ================================================================= workflow QA gate
test('workflow: the leaderboard QA gate accepts a Reel snapshot without slides, still demands slides for Season 1', () => {
  const wf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'n8n', 'leaderboard_weekly.json'), 'utf8'));
  const js = wf.nodes.find((n) => n.name === 'QA gate').parameters.jsCode;
  const run = (body) => {
    const nodes = { 'Run context': { run_key: 'pbs-lb-2026-12-13' }, 'Snapshot ref': { id: 'lb_20261213' } };
    const $ = (n) => ({ first: () => ({ json: nodes[n] }) });
    // eslint-disable-next-line no-new-func
    return new Function('$json', '$', js)({ statusCode: 200, body }, $);
  };
  const files = { 'leaderboard.json': true, 'metadata.json': true, 'video.mp4': true, 'thumbnail.png': true, 'qa.json': true };
  const base = { id: 'lb_20261213', status: 'complete', week: 2, total_battles: 27, qa: { passed: true, checks: [1, 2] }, files, slides: [],
    standings: [{ rank: 1, weapon: 'sword', win_pct: 69.2, points: 27 }] };
  const out = run(Object.assign({}, base, { metadata: { title: 'S2', instagram: { type: 'reel' } } }));
  assert.equal(out[0].json.ig_type, 'reel');
  assert.match(out[0].json.standings, /1\. SWORD 27 pts/);
  assert.throws(() => run(Object.assign({}, base, { metadata: { title: 'S1', instagram: {} } })), /Missing deliverables.*slides/);
});
