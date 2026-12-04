// Season report (npm run report) + the Sunday Telegram summary route. Fixture roots under the OS
// temp dir; a fake Graph API and a fake yt-dlp runner, so no network is ever used.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const R = require('../service/report');
const D = require('../service/report_data');
const { buildSummary, MAX_CHARS } = require('../service/report_summary');
const api = require('../service/report_api');

const TOKEN = 'EAAtestTOKENabcdefghijklmnopqrstuvwxyz0123456789';
const CREDS = { userId: '1784', token: TOKEN, base: 'https://graph.example', version: 'v21.0' };
const MAN = require('../data/season2/manifest.json');
const NOW_S2 = Date.parse('2026-12-10T12:00:00Z'); // after the first 10 slots of the restarted season
const tmpRoots = [];
const mk = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpRoots.push(d); return d; };
const w = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o)); };
test.after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

/** Season 2 root: the first 10 manifest slots published, slot 4 rendered on another arena. */
function s2Root() {
  const root = mk('pbs-report-s2-');
  MAN.slots.slice(0, 10).forEach((s, i) => {
    const dir = path.join(root, 'output', s.ist_date, `battle_${s.ist_date.replace(/-/g, '')}_${i}`);
    const n = s.ability_count || 0;
    const ab = { fighter_a: Array(n).fill('x'), fighter_b: Array(n).fill('y') };
    const arena = i === 3 ? (s.arena === 'open' ? 'twin_ledges' : 'open') : s.arena;
    const at = (min) => new Date(Date.parse(s.utc) + min * 60e3).toISOString();
    w(path.join(dir, 'battle.json'), {
      job_id: path.basename(dir), source: s.run_key, created_at: at(1),
      plan: { scenario_id: s.scenario_id, fighters: s.fighters, arena, abilities: ab, ruleset: 's2', swap_sides: !!s.swap_sides },
      presentation: { cold_open: { type: i % 2 ? 'impact_tease' : 'season_opener' } },
      content: { season: 2, slot_id: s.slot_id, battle: s.battle, planned: { scenario_id: s.scenario_id, arena: s.arena, ability_count: n, swap_sides: !!s.swap_sides, cold_open_pref: null, vote_prompt: s.vote_prompt },
        actual: { scenario_id: s.scenario_id, arena, ability_count: { fighter_a: n, fighter_b: n }, ruleset: 's2', swap_sides: !!s.swap_sides, arena_event: null, cold_open: i % 2 ? 'impact_tease' : 'season_opener', vote_prompt: s.vote_prompt || null, opening_backdrop: i < 6 } },
    });
    w(path.join(dir, 'result.json'), { winner: s.fighters[i % 2], decision: 'ko', duration: 22 + i, video_seconds: 26 + i, first_damage_s: 0.6 + i * 0.1 });
    w(path.join(dir, 'upload.json'), { status: 'uploaded', video_id: `vid${String(i).padStart(8, '0')}`, uploaded_at: at(5), run_key: s.run_key });
    w(path.join(dir, 'instagram.json'), { status: 'uploaded', media_id: `m${i}`, uploaded_at: at(9), run_key: s.run_key });
  });
  return root;
}

function fakeFetch(calls) {
  return async (url) => {
    calls.push(url);
    const ok = (body) => ({ status: 200, json: async () => body });
    if (/metric=follows/.test(url)) return { status: 400, json: async () => ({ error: { message: 'unsupported metric' } }) };
    if (/\/m0\/insights/.test(url)) return { status: 400, json: async () => ({ error: { message: `bad token ${TOKEN}` } }) };
    const m = /\/m(\d+)\/insights/.exec(url);
    if (m) return ok({ data: [{ name: 'views', values: [{ value: 1000 * (Number(m[1]) + 1) }] }, { name: 'ig_reels_avg_watch_time', values: [{ value: 12000 }] }, { name: 'comments', values: [{ value: 1 }] }] });
    if (/\/media\?/.test(url)) return ok({ data: Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, media_product_type: 'REELS', timestamp: '2026-12-01T00:00:00Z' })) });
    return ok({ username: 'azattlelab', followers_count: 40, follows_count: 1, media_count: 70 });
  };
}
const fakeYt = (seen) => async (ids) => { seen.push(...ids); return ids.map((id, i) => ({ id, line: `${id}|${900 + 50 * i}|10|1|28|20261201|1764547200|30` })); };
const refuse = () => { throw new Error('network used in offline mode'); };

test('bootstrap median: seeded (same key = same interval), brackets the median, n + conclusive flag', () => {
  const v = [5, 1, 9, 3, 7, 2, 8, 4, 6, 10];
  const a = R.bootstrapMedian(v, 'k1'), b = R.bootstrapMedian(v, 'k1');
  assert.deepEqual(a, b);
  assert.equal(a.n, 10); assert.equal(a.median, 5.5); assert.ok(a.lo <= a.median && a.median <= a.hi); assert.equal(a.conclusive, true);
  const small = R.bootstrapMedian([3, 4, 5], 'k');
  assert.equal(small.n, 3); assert.equal(small.conclusive, false);
  assert.deepEqual(R.bootstrapMedian([], 'k'), { n: 0, median: null, lo: null, hi: null, conclusive: false });
  assert.deepEqual(R.bootstrapMedian([null, NaN, 'x'], 'k').n, 0, 'non-numbers are ignored');
});

test('content factors: null for Season 1 jobs, deviations list for Season 2', () => {
  assert.equal(D.contentFactors(undefined, {}), null);
  const c = D.contentFactors({ slot_id: 'S2-B004', battle: 4, planned: { scenario_id: 'a', arena: 'open', ability_count: 1, swap_sides: true, cold_open_pref: 'x' },
    actual: { scenario_id: 'a', arena: 'spikes', ability_count: { fighter_a: 1, fighter_b: 1 }, ruleset: 's2', swap_sides: true, cold_open: 'y', vote_prompt: 'comment_pick' } }, {});
  assert.deepEqual(c.deviations, ['arena', 'cold_open']);
  assert.equal(c.ruleset, 's2'); assert.equal(c.swap_sides, true); assert.equal(c.actual_ability_count, 1);
});

test('Season 2 live mode (fake APIs): official Reels only, S2 factor groups, snapshot standings, analytics unavailable, token never written', async () => {
  const root = s2Root();
  const calls = [], seen = [];
  const out = path.join(root, 'rep', 'a');
  const r = await R.buildReport({ root, season: 2, nowMs: NOW_S2, out, igCreds: CREDS, fetch: fakeFetch(calls), ytRunner: fakeYt(seen) });
  const rep = r.report;
  assert.equal(rep.season, 2);
  assert.equal(rep.reliability.published, 10);
  assert.equal(rep.instagram.n, 9, 'm0 insights failed: 9 Reels with stats');
  assert.equal(rep.instagram.median.n, 9);
  assert.ok(rep.instagram.median.lo <= rep.instagram.median.median && rep.instagram.median.median <= rep.instagram.median.hi);
  assert.equal(rep.youtube.n, 10); assert.equal(seen.length, 10);
  for (const k of ['retention', 'swipe_away', 'traffic_sources', 'subscribers_gained', 'watch_time']) assert.equal(rep.youtube.analytics[k], R.YT_ANALYTICS_UNAVAILABLE);
  const names = rep.groups.map((g) => g.name);
  for (const n of ['matchup', 'arena', 'cold-open type', 'first-hit latency bucket', 'ruleset', 'start sides', 'vote prompt', 'plan followed']) assert.ok(names.includes(n), n);
  for (const g of rep.groups) for (const row of g.rows) {
    assert.equal(typeof row.n, 'number');
    if (row.n < R.MIN_N) { assert.equal(row.conclusive, false, `${g.name}/${row.key}`); assert.ok(row.not_conclusive_because.includes(`n<${R.MIN_N}`)); }
  }
  assert.equal(rep.content.recorded, 10);
  assert.deepEqual(rep.content.deviations.map((d) => d.slot_id), [MAN.slots[3].slot_id]);
  assert.deepEqual(rep.content.deviations[0].fields, ['arena']);
  assert.match(rep.standings.source, /season2\.snapshot\(\)/);
  assert.equal(rep.standings.rows.reduce((s, x) => s + x.wins, 0), 10, 'one win per published battle');
  assert.equal(rep.first_hit.sources.result_json, 10);
  assert.ok(rep.network_calls.instagram > 0);
  const md = fs.readFileSync(r.files.markdown, 'utf8'), js = fs.readFileSync(r.files.json, 'utf8');
  for (const s of [md, js]) assert.equal(s.includes(TOKEN), false, 'token never written');
  assert.match(md, /not conclusive/); assert.match(md, /Season 2 content plan/); assert.match(md, /unavailable/);
  // seeded: a rebuild from the same data gives the same intervals
  const r2 = await R.buildReport({ root, season: 2, nowMs: NOW_S2, out: path.join(root, 'rep', 'b'), write: false, igCreds: CREDS, fetch: fakeFetch([]), ytRunner: fakeYt([]) });
  assert.deepEqual(r2.report.instagram.median, rep.instagram.median);
  assert.deepEqual(r2.report.groups, rep.groups);
  const text = buildSummary(rep);
  assert.ok(text.length <= MAX_CHARS, `summary ${text.length} chars`);
  assert.match(text, /Season 2 week \d report/); assert.match(text, /IG median/); assert.equal(text.includes(TOKEN), false);
});

test('offline mode makes no network call; uses the last cached stats, labelled', async () => {
  const root = s2Root();
  const rep = path.join(root, 'rep');
  await R.buildReport({ root, season: 2, nowMs: NOW_S2 - 3600e3, out: path.join(rep, 'first'), igCreds: CREDS, fetch: fakeFetch([]), ytRunner: fakeYt([]) });
  const r = await R.buildReport({ root, season: 2, nowMs: NOW_S2, out: path.join(rep, 'second'), offline: true, igCreds: CREDS, fetch: refuse, ytRunner: refuse });
  assert.deepEqual(r.report.network_calls, { instagram: 0, youtube: 0 });
  assert.equal(r.report.offline, true);
  assert.equal(r.report.instagram.n, 9, 'cached Instagram stats');
  const none = await R.buildReport({ root, season: 2, nowMs: NOW_S2, out: path.join(root, 'elsewhere', 'x'), offline: true, igCreds: CREDS, fetch: refuse, ytRunner: refuse });
  assert.equal(none.report.instagram.available, false);
  assert.match(none.report.unavailable.instagram, /unavailable/);
  assert.match(buildSummary(none.report), /IG stats unavailable/);
});

test('Season 1 mode: slots inferred from run keys, first hit from events.json, no content factors', async () => {
  const root = mk('pbs-report-s1-');
  const keys = ['pbs-2026-11-10-0000', 'pbs-2026-11-10-1600', 'pbs-2026-11-11-0000'];
  keys.forEach((k, i) => {
    const dir = path.join(root, 'output', '2026-11-1' + (i < 2 ? '0' : '1'), `battle_s1_${i}`);
    const slot = Date.parse(`${k.slice(4, 14)}T${k.slice(15, 17)}:${k.slice(17)}:00+05:30`);
    w(path.join(dir, 'battle.json'), { job_id: `battle_s1_${i}`, source: k, created_at: new Date(slot).toISOString(), plan: { scenario_id: 'sword_vs_bow', fighters: ['sword', 'bow'], arena: 'open' } });
    w(path.join(dir, 'result.json'), { winner: 'sword', decision: 'ko', duration: 30, video_seconds: 34 });
    if (i === 0) w(path.join(dir, 'events.json'), [{ type: 'FIGHT', t: 0, simT: 0 }, { type: 'BOUNCE', simT: 0.5 }, { type: 'HIT', simT: 1.25, amount: 6 }]);
    if (i < 2) w(path.join(dir, 'upload.json'), { status: 'uploaded', video_id: `s1vid${i}xxxxx`, uploaded_at: new Date(slot + (i ? 30 : 3) * 3600e3).toISOString() });
  });
  const r = await R.buildReport({ root, season: 1, nowMs: Date.parse('2026-11-20T00:00:00Z'), out: path.join(root, 'rep', 'x'), offline: true, igCreds: CREDS, fetch: refuse, ytRunner: refuse });
  const rep = r.report;
  assert.equal(rep.season, 1);
  assert.deepEqual([rep.reliability.published, rep.reliability.missed, rep.reliability.on_time], [2, 1, 0]);
  assert.equal(rep.first_hit.sources.events_json, 1); assert.equal(rep.first_hit.median.median, 1.25);
  assert.equal(rep.content.recorded, 0); assert.match(rep.content.note, /unavailable/);
  assert.equal(rep.groups.some((g) => g.name === 'ruleset'), false, 'no Season 2 factor tables without content blocks');
  assert.match(r.markdown, /n=1, not conclusive/);
});

test('summary: never throws, <= MAX_CHARS, "report unavailable" without data', () => {
  assert.match(buildSummary(null), /report unavailable/);
  assert.match(buildSummary({}), /report unavailable/);
  const t = buildSummary({ reliability: {}, instagram: {}, youtube: {} });
  assert.equal(typeof t, 'string'); assert.ok(t.length <= MAX_CHARS);
});

function fakeRes() { return { headersSent: false, writeHead(s) { this.status = s; this.headersSent = true; }, end(d) { this.body = JSON.parse(d); } }; }

test('GET /report/weekly-summary handler: 401 without auth; 200 "unavailable" on any error (token scrubbed); offline fallback', async () => {
  const res0 = fakeRes();
  await api.handle({ url: '/report/weekly-summary' }, res0, { authorized: () => ({ ok: false, status: 401, error: 'bad key' }) });
  assert.equal(res0.status, 401);
  const orig = R.buildReport;
  try {
    R.buildReport = async () => { throw new Error(`boom ${TOKEN}`); };
    const res = fakeRes();
    await api.handle({ url: '/report/weekly-summary' }, res, { cfg: { instagramAccessToken: TOKEN }, write: false, authorized: () => ({ ok: true }) });
    assert.equal(res.status, 200); assert.equal(res.body.ok, false);
    assert.match(res.body.text, /report unavailable/); assert.equal(JSON.stringify(res.body).includes(TOKEN), false);
    const root = s2Root();
    R.buildReport = async (o) => { if (!o.offline) throw new Error('network down'); return orig(Object.assign({}, o, { season: 2, igCreds: CREDS, fetch: refuse, ytRunner: refuse })); };
    const res2 = fakeRes();
    await api.handle({ url: '/report/weekly-summary' }, res2, { root, write: false, nowMs: NOW_S2, cfg: {} });
    assert.equal(res2.status, 200); assert.equal(res2.body.ok, true); assert.equal(res2.body.offline, true);
    assert.ok(res2.body.text.length <= MAX_CHARS); assert.match(res2.body.text, /Season 2/);
    R.buildReport = async () => { throw null; };   // eslint-disable-line no-throw-literal
    const res3 = fakeRes();
    await api.handle(null, res3, null);   // garbage in (no req, no ctx, a non-Error throw): still a 200
    assert.equal(res3.status, 200); assert.match(res3.body.text, /report unavailable/);
  } finally { R.buildReport = orig; }
});

test('package.json has the report script; the CLI rejects unknown flags with exit 2', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.scripts.report, 'node scripts/report/report.js');
  const { spawnSync } = require('child_process');
  const p = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'report', 'report.js'), '--out-dir', 'x'], { encoding: 'utf8' });
  assert.equal(p.status, 2); assert.match(p.stderr, /ERROR: unknown option --out-dir/);
});
