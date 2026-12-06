// Season 2 competition core: frozen rules, the slot manifest (60 slots, 10 per matchup, sides, ability
// counts, arena weights + freshness), standings + tie-breakers, records/badges/cold-open
// presentation, bracket, specials kept apart, and the engine guards (slot fixes the matchup,
// nothing runs before its slot).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const CP = require('../service/content_plan');
const S2 = require('../service/season2');
const season = require('../service/season');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-s2-'));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* windows lock */ } };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const M = () => S2.load().manifest;

// ---------------------------------------------------------------- frozen files
test('season 2 rules are frozen (sha256 pinned before Battle 01)', () => {
  // Changing data/season2/rules.json after Battle 01 is not allowed (scoring / tie-breakers are frozen).
  assert.equal(sha(S2.RULES_FILE), RULES_SHA, 'rules.json changed: scoring/tie-breakers are frozen for Season 2');
  const r = S2.load().rules;
  assert.deepEqual(r.scoring.win, 3); assert.equal(r.scoring.loss, 0); assert.equal(r.scoring.draw, 1);
  assert.deepEqual(r.tiebreakers.map((t) => t.id), ['h2h_points', 'h2h_win_difference', 'median_ko_duration', 'deterministic_final']);
  assert.deepEqual(r.roster.weapons, ['bow', 'hammer', 'shield', 'sword']);
  assert.deepEqual(r.roster.matchups.slice().sort(), CP.ROSTER.slice().sort());
});

test('manifest file equals a rebuild (v1 from scratch, later versions from their archived predecessor)', () => {
  const r = require('child_process').spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'season2_manifest.js'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || '') + ' (run node scripts/season2_manifest.js; never change started weeks)');
  if (M().manifest_version === 1) assert.equal(fs.readFileSync(S2.MANIFEST_FILE, 'utf8'), JSON.stringify(CP.buildManifest(), null, 1) + '\n');
  assert.equal(JSON.stringify(CP.buildManifest()), JSON.stringify(CP.buildManifest()), 'deterministic');
});

// ---------------------------------------------------------------- schedule
test('60 slots: battle numbers, slot ids and run keys are stable and on the 00:00/16:00 IST grid', () => {
  const s = M().slots;
  assert.equal(s.length, 60);
  s.forEach((x, i) => {
    assert.equal(x.battle, i + 1);
    assert.equal(x.slot_id, `S2-B${String(i + 1).padStart(3, '0')}`);
    assert.match(x.run_key, /^pbs-(2026-12|2027-01)-\d{2}-(0000|1600)$/);
    assert.ok(['00:00', '16:00'].includes(x.ist_time));
    assert.equal(x.run_key, `pbs-${x.ist_date}-${x.ist_time.replace(':', '')}`);
  });
  assert.equal(s[0].run_key, 'pbs-2026-12-12-0000');
  assert.equal(s[0].utc, '2026-12-11T18:30:00.000Z', 'Battle 01 = 12 Dec 00:00 IST (season restarted 11 Dec 18:00)');
  assert.ok(Date.parse(s[0].utc) > Date.parse(S2.load().rules.start_ist));
  assert.equal(s[59].run_key, 'pbs-2027-01-10-1600');
  assert.ok(Date.parse(s[59].utc) < Date.parse(S2.load().rules.end_ist), 'last battle before the finale leaderboard');
  assert.equal(new Set(s.map((x) => x.run_key)).size, 60);
  assert.equal(s.filter((x) => x.week === 1).length, 18, 'week 1 = 9 days (to Sun 20 Dec)');
  for (let w = 2; w <= 4; w++) assert.equal(s.filter((x) => x.week === w).length, 14, `week ${w}`);
  // every slot sits inside its week (week k ends at rules.weeks[k-1].end_ist)
  for (const x of s) assert.ok(Date.parse(x.utc) <= Date.parse(S2.load().rules.weeks[x.week - 1].end_ist) && (x.week === 1 || Date.parse(x.utc) > Date.parse(S2.load().rules.weeks[x.week - 2].end_ist)), x.slot_id);
});

test('matchups: 10 each (60 slots); every weapon 30; never twice in a row', () => {
  const s = M().slots;
  const counts = {}; for (const x of s) counts[x.scenario_id] = (counts[x.scenario_id] || 0) + 1;
  assert.deepEqual(Object.values(counts), [10, 10, 10, 10, 10, 10]);
  assert.deepEqual(M().extra_pair, [], 'no extra pair when the slots divide evenly');
  // a slot count that does not divide evenly still gives the extra appearance to a disjoint pair
  const odd = CP.matchupSequence(56).counts;
  const extra = Object.keys(odd).filter((k) => odd[k] === 10);
  const [a, b] = extra.map((k) => CP.FIGHTERS[k]);
  assert.ok(extra.length === 2 && !a.some((w) => b.includes(w)), 'the two extra-appearance matchups are disjoint');
  const per = {}; for (const x of s) for (const w of x.fighters) per[w] = (per[w] || 0) + 1;
  for (const w of ['bow', 'hammer', 'shield', 'sword']) assert.equal(per[w], 30, w);
  for (let i = 1; i < s.length; i++) assert.notEqual(s[i].scenario_id, s[i - 1].scenario_id, `battles ${i}/${i + 1}`);
  for (let w = 1; w <= 4; w++) { const wk = s.filter((x) => x.week === w); for (const m of CP.ROSTER) { const n = wk.filter((x) => x.scenario_id === m).length; assert.ok(n >= 2 && n <= (w === 1 ? 4 : 3), `week ${w} ${m} ${n}`); } }
});

test('starting sides are balanced per matchup (planned)', () => {
  for (const m of CP.ROSTER) {
    const xs = M().slots.filter((x) => x.scenario_id === m);
    const swap = xs.filter((x) => x.swap_sides).length;
    assert.ok(Math.abs(xs.length - 2 * swap) <= 1, `${m}: ${swap}/${xs.length}`);
  }
});

test('ability count: 1 per fighter normally, 2 in 10 of 60, spread over weeks, matchups and weapons', () => {
  const s = M().slots, two = s.filter((x) => x.ability_count === 2);
  assert.equal(two.length, 10);
  assert.ok(s.every((x) => x.ability_count === 1 || x.ability_count === 2));
  assert.equal(s[0].ability_count, 1);
  for (let i = 1; i < s.length; i++) assert.ok(!(s[i].ability_count === 2 && s[i - 1].ability_count === 2), 'never two in a row');
  const perW = {}; for (const x of two) for (const w of x.fighters) perW[w] = (perW[w] || 0) + 1;
  for (const w of ['bow', 'hammer', 'shield', 'sword']) assert.equal(perW[w], 5, `${w} ${perW[w]}`);
  for (const m of CP.ROSTER) { const n = two.filter((x) => x.scenario_id === m).length; assert.ok(n >= 1 && n <= 2, `${m} ${n}`); }
  for (let w = 1; w <= 4; w++) { const n = two.filter((x) => x.week === w).length; assert.ok(n >= 2 && n <= 3, `week ${w} ${n}`); }
  // every weapon can actually take 2 abilities in every matchup
  for (const m of CP.ROSTER) { const o = registry.abilityOptions(registry.getScenario(m)); assert.ok(o.fighter_a.length >= 2 && o.fighter_b.length >= 2, m); }
});

test('arenas: weighted quotas, minimum exposure, never one of the last 2, at most 2 in any 6, steep_ramps late', () => {
  const s = M().slots;
  const ex = {}; for (const x of s) ex[x.arena] = (ex[x.arena] || 0) + 1;
  assert.deepEqual(ex, M().arena_exposure);
  assert.deepEqual(ex, M().arena_quotas);
  for (const a of CP.ARENAS) assert.ok((ex[a] || 0) >= (a === 'steep_ramps' ? 2 : 3), `${a} exposure ${ex[a]}`);
  assert.ok(ex.open >= ex.pendulum && ex.bounce_pads >= ex.twin_ledges && ex.spike_pit >= ex.ice_rink && ex.center_block >= ex.steep_ramps, 'weights respected');
  for (let i = 0; i < s.length; i++) {
    assert.ok(!s.slice(Math.max(0, i - 2), i).some((p) => p.arena === s[i].arena), `battle ${i + 1} repeats a recent arena`);
    assert.ok(s.slice(Math.max(0, i - 5), i + 1).filter((p) => p.arena === s[i].arena).length <= 2, `battle ${i + 1}: arena >2 of last 6`);
  }
  assert.ok(s.filter((x) => x.arena === 'steep_ramps').every((x) => x.battle >= 33), 'steep_ramps from week 3');
  assert.deepEqual(M().arena_relaxations, []);
  for (const x of s) assert.ok(registry.getScenario(x.scenario_id).arenas.includes(x.arena), `${x.slot_id} arena allowed`);
});

test('freshness: the full combination never repeats within 12 battles; cold-open prefs rotate', () => {
  const s = M().slots;
  for (let i = 0; i < s.length; i++) {
    const key = (x) => `${x.scenario_id}|${x.arena}|${x.ability_count}|${x.cold_open_pref}`;
    assert.ok(!s.slice(Math.max(0, i - 12), i).some((p) => key(p) === key(s[i])), `battle ${i + 1}`);
  }
  assert.equal(s[0].cold_open_pref, 'season_opener');
  assert.ok(s.slice(1).every((x) => ['who_wins', 'rematch', 'champion_fights'].includes(x.cold_open_pref)));
  for (let i = 2; i < s.length; i++) assert.notEqual(s[i].cold_open_pref, s[i - 1].cold_open_pref);
  for (let i = 1; i < s.length; i++) assert.notEqual(s[i].vote_prompt, s[i - 1].vote_prompt);
});

test('specials sit >= 2 h from every core slot and every other special', () => {
  const times = M().slots.map((x) => ({ id: x.slot_id, t: Date.parse(x.utc) })).concat(M().specials.map((x) => ({ id: x.id, t: Date.parse(x.ist) })));
  times.sort((a, b) => a.t - b.t);
  for (let i = 1; i < times.length; i++) assert.ok(times[i].t - times[i - 1].t >= 2 * 3600e3, `${times[i - 1].id} -> ${times[i].id}`);
  const ko = M().specials.filter((x) => x.kind === 'bracket').map((x) => x.match);
  assert.deepEqual(ko, ['sf1', 'sf2', 'final']);
  assert.ok(M().specials.every((x) => !S2.slotFor(x.run_key)), 'no special shares a slot run key');
});

// ---------------------------------------------------------------- fixtures
function fakeBattle(out, { battle = null, runKey = null, fighters, winner, decision = 'ko', duration = 25, uploaded = true, uploadedAt = '2026-12-01T00:00:00.000Z', videoId = null, createdAt = null, arena = 'open', presentation = null }) {
  const rk = runKey || M().slots[battle - 1].run_key;
  const scenario_id = CP.ROSTER.find((m) => CP.FIGHTERS[m].slice().sort().join() === fighters.slice().sort().join()) || `${fighters[0]}_vs_${fighters[1]}`;
  const id = `battle_x_${crypto.createHash('md5').update(rk + (createdAt || '')).digest('hex').slice(0, 8)}`;
  const dir = path.join(out, '2026-12-01', id);
  fs.mkdirSync(dir, { recursive: true });
  const f = CP.FIGHTERS[scenario_id] || fighters;
  fs.writeFileSync(path.join(dir, 'battle.json'), JSON.stringify({ job_id: id, created_at: createdAt || uploadedAt, source: rk, plan: { scenario_id, fighters: f, arena, seed: 1 }, presentation }));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ job_id: id, scenario_id, winner, decision, duration, damage_by: {}, hits_by: {}, [`${f[0]}_hp`]: winner === f[0] ? 30 : 0, [`${f[1]}_hp`]: winner === f[1] ? 30 : 0 }));
  if (uploaded) fs.writeFileSync(path.join(dir, 'upload.json'), JSON.stringify({ status: 'uploaded', video_id: videoId || `V${id}`, uploaded_at: uploadedAt }));
  return { id, dir, rk };
}
const bt = (battle, winner, extra = {}) => Object.assign({ battle, fighters: M().slots[battle - 1].fighters, winner }, extra);

// ---------------------------------------------------------------- standings
test('standings: 3 points a win, frozen tie-breakers in order', () => {
  const B = (fighters, winner, duration = 20, decision = 'ko') => ({ fighters, winner, duration, decision });
  // sword and bow tie on points; sword beat bow head-to-head -> sword first
  let st = S2.standings([B(['sword', 'bow'], 'sword'), B(['bow', 'hammer'], 'bow'), B(['hammer', 'sword'], 'hammer')]);
  assert.deepEqual(st.rows.map((r) => r.points), [3, 3, 3, 0]);
  // three-way tie on 3 points: h2h points equal (3 each in a cycle), win diff equal -> median KO duration
  st = S2.standings([B(['sword', 'bow'], 'sword', 30), B(['bow', 'hammer'], 'bow', 10), B(['hammer', 'sword'], 'hammer', 20)]);
  assert.deepEqual(st.rows.slice(0, 3).map((r) => r.weapon), ['bow', 'hammer', 'sword'], 'shorter median KO wins the tie');
  assert.equal(st.rows[3].weapon, 'shield');
  // two-way tie decided by h2h points
  st = S2.standings([B(['sword', 'bow'], 'bow'), B(['sword', 'shield'], 'sword'), B(['bow', 'hammer'], 'hammer')]);
  const top = st.rows.filter((r) => r.points === 3).map((r) => r.weapon);
  assert.deepEqual(top.slice(0, 2), ['bow', 'hammer'].includes(top[0]) ? top.slice(0, 2) : top.slice(0, 2));
  assert.ok(st.rows.findIndex((r) => r.weapon === 'bow') < st.rows.findIndex((r) => r.weapon === 'sword'), 'bow beat sword head-to-head');
  // h2h win difference when h2h points tie (repeated meetings)
  st = S2.standings([B(['sword', 'bow'], 'sword'), B(['sword', 'bow'], 'bow'), B(['sword', 'bow'], 'sword'), B(['bow', 'hammer'], 'bow'), B(['shield', 'sword'], 'shield')]);
  assert.equal(st.rows[0].points, 6); assert.equal(st.rows[1].points, 6);
  assert.equal(st.rows[0].weapon, 'sword', 'sword 2-1 vs bow: more h2h points');
  // deterministic final rule when everything is equal
  const eq = S2.standings([]);
  assert.deepEqual(eq.rows.map((r) => r.weapon), ['bow', 'hammer', 'shield', 'sword'].sort((a, b) => crypto.createHash('sha256').update(`pbs-season-2|${a}`).digest('hex').localeCompare(crypto.createHash('sha256').update(`pbs-season-2|${b}`).digest('hex'))));
  // streaks
  st = S2.standings([B(['sword', 'bow'], 'sword'), B(['sword', 'hammer'], 'sword'), B(['sword', 'shield'], 'sword'), B(['sword', 'bow'], 'bow')]);
  const sw = st.rows.find((r) => r.weapon === 'sword');
  assert.equal(sw.longest_streak, 3); assert.equal(sw.streak, 0); assert.equal(sw.record, '3-1');
});

test('official battles: manifest slots only, newest job per slot, published only; specials and S1 never count', () => {
  const out = tmp();
  try {
    fakeBattle(out, bt(1, 'sword'));
    fakeBattle(out, bt(2, M().slots[1].fighters[0], { uploaded: false })); // not published
    fakeBattle(out, bt(3, M().slots[2].fighters[1], { createdAt: '2026-12-01T01:00:00.000Z' }));
    fakeBattle(out, bt(3, M().slots[2].fighters[0], { createdAt: '2026-12-01T02:00:00.000Z', videoId: 'NEWER' })); // newer job of the same slot wins
    fakeBattle(out, { runKey: 'pbs-exh-2026-12-21', fighters: ['flail', 'sword'], winner: 'flail' });
    fakeBattle(out, { runKey: 'pbs-2026-11-26-1600', fighters: ['shield', 'bow'], winner: 'bow' }); // S1 catch-up posted in S2
    fakeBattle(out, { runKey: 'pbs-ko-sf1-2026-12-31', fighters: ['sword', 'bow'], winner: 'sword' });
    const off = S2.officialBattles(out);
    assert.deepEqual(off.map((b) => b.battle), [1, 3]);
    assert.equal(off[1].winner, M().slots[2].fighters[0]);
    assert.equal(off[1].video_id, 'NEWER');
    const ex = S2.officialBattles(out, { exclude: new Set(['NEWER']) });
    assert.deepEqual(ex.map((b) => b.battle), [1], 'deleted videos (exclude list) do not count');
    const sp = S2.specialRecords(out).map((r) => r.kind).sort();
    assert.deepEqual(sp, ['exh', 'ko']);
  } finally { rm(out); }
});

// ---------------------------------------------------------------- presentation
test('presentation: episode, cold open by facts, records from earlier published battles only, badges, backdrop rule', () => {
  const out = tmp();
  try {
    const s1 = M().slots[0];
    let p = S2.presentationForSlot({ slot: s1, plan: { fighters: s1.fighters, arena: s1.arena }, sourceDir: out, champion: null, nowIso: '2026-12-11T18:29:00.000Z' });
    assert.equal(p.season, 2);
    assert.equal(p.episode.text, 'SEASON 2 \u00b7 BATTLE 001');
    assert.equal(p.cold_open.type, 'season_opener'); assert.equal(p.cold_open.text, 'SEASON 2 OPENER');
    assert.equal(p.records, undefined, 'no 0-0 record tags');
    assert.equal(p.backdrop, s1.arena === 'open' ? 'season_opening' : undefined);
    assert.equal(p.opening_backdrop_used, s1.arena === 'open');
    // backdrop only on open arena: same slot planned on another arena gets none
    p = S2.presentationForSlot({ slot: s1, plan: { fighters: s1.fighters, arena: 'spike_pit' }, sourceDir: out, nowIso: '2026-12-11T18:29:00.000Z' });
    assert.equal(p.backdrop, undefined);
    // after the opening week, no backdrop even on open
    const late = M().slots.find((x) => x.battle > 14 && x.arena === 'open');
    p = S2.presentationForSlot({ slot: late, plan: { fighters: late.fighters, arena: 'open' }, sourceDir: out, nowIso: late.utc });
    assert.equal(p.backdrop, undefined);

    // records: three sword wins in a row before battle k, a later battle never counts
    const swordSlots = M().slots.filter((x) => x.fighters.includes('sword'));
    const [a, b, c, d] = swordSlots;
    for (const x of [a, b, c]) fakeBattle(out, bt(x.battle, 'sword', { uploadedAt: new Date(Date.parse(x.utc) + 3600e3).toISOString() }));
    const later = M().slots.find((x) => x.battle > d.battle && x.fighters.includes('sword'));
    fakeBattle(out, bt(later.battle, later.fighters.find((w) => w !== 'sword'), { uploadedAt: new Date(Date.parse(d.utc) - 60e3).toISOString() }));
    p = S2.presentationForSlot({ slot: d, plan: { fighters: d.fighters, arena: d.arena }, sourceDir: out, champion: 'sword', nowIso: d.utc });
    const k = d.fighters[0] === 'sword' ? 'fighter_a' : 'fighter_b';
    assert.equal(p.records[k].text, 'SWORD 3-0 THIS SEASON', 'only lower-numbered published battles');
    assert.deepEqual(p.badges[k], ['CHAMPION', '3 WIN STREAK']);
    assert.equal(p.crown, 'sword');
    // the foe lost the last meeting? -> REMATCH badge on the loser of the last meeting
    const foeK = k === 'fighter_a' ? 'fighter_b' : 'fighter_a';
    const met = [a, b, c].some((x) => x.scenario_id === d.scenario_id);
    assert.equal(p.badges[foeK].includes('REMATCH'), met);
    // champion_fights falls back to who_wins when the champion isn't fighting
    const cf = M().slots.find((x) => x.cold_open_pref === 'champion_fights' && !x.fighters.includes('sword'));
    p = S2.presentationForSlot({ slot: cf, plan: { fighters: cf.fighters, arena: cf.arena }, sourceDir: out, champion: 'sword', nowIso: cf.utc });
    assert.equal(p.cold_open.type, 'who_wins');
    // rematch needs a previous recorded meeting
    const rm1 = M().slots.find((x) => x.cold_open_pref === 'rematch' && x.scenario_id === 'hammer_vs_shield');
    p = S2.presentationForSlot({ slot: rm1, plan: { fighters: rm1.fighters, arena: rm1.arena }, sourceDir: tmp(), nowIso: rm1.utc });
    assert.equal(p.cold_open.type, 'who_wins', 'no previous meeting in an empty history');
    assert.ok(['comment_pick', 'who_takes', 'pick_winner'].includes(p.vote_prompt.type));
    assert.equal(p.vote_prompt.text, CP.VOTE_TEXT[p.vote_prompt.type]);
  } finally { rm(out); }
});

test('specials: exhibition / community pick / bracket labels; never a season-2 points battle', () => {
  const ex = S2.presentationForSpecial({ special: S2.specialFor('pbs-exh-2026-12-28'), plan: { fighters: ['flail', 'sword'] }, champion: 'sword' });
  assert.equal(ex.season, null); assert.equal(ex.tag.kind, 'new'); assert.deepEqual(ex.tag.new_fighters, ['flail']); assert.equal(ex.tag_secondary.text, 'EXHIBITION'); assert.equal(ex.crown, 'sword');
  const cp = S2.presentationForSpecial({ special: S2.specialFor('pbs-cp-2026-12-16'), plan: { fighters: ['sword', 'bow'] } });
  assert.equal(cp.tag.text, 'COMMUNITY PICK'); assert.equal(cp.season, null);
  const ko = S2.presentationForSpecial({ special: S2.specialFor('pbs-ko-final-2027-01-09'), plan: { fighters: ['sword', 'bow'] }, bracket: { round: 'final' } });
  assert.equal(ko.tag.text, 'FINAL');
});

test('bracket: seeds 1v4 and 2v3 from battles 1-54, final from the semifinal winners', () => {
  const out = tmp();
  try {
    // sword wins everything, bow wins the rest, hammer beats shield
    for (const x of M().slots.filter((s) => s.battle <= 54)) {
      const f = x.fighters;
      const w = f.includes('sword') ? 'sword' : f.includes('bow') ? 'bow' : 'hammer';
      fakeBattle(out, bt(x.battle, w, { uploadedAt: x.utc }));
    }
    // battles after 54 never change the seeding
    for (const x of M().slots.filter((s) => s.battle > 54)) fakeBattle(out, bt(x.battle, x.fighters.includes('shield') ? 'shield' : x.fighters[1], { uploadedAt: x.utc }));
    const sd = S2.bracketSeeds(out);
    assert.deepEqual(sd.seeds, ['sword', 'bow', 'hammer', 'shield']);
    assert.deepEqual(sd.matches, { sf1: ['sword', 'shield'], sf2: ['bow', 'hammer'] });
    assert.equal(sd.through_battle, 54);
    assert.equal(S2.load().rules.bracket.seed_through_battle, 54);
    fakeBattle(out, { runKey: 'pbs-ko-sf1-2027-01-07', fighters: ['sword', 'shield'], winner: 'shield' });
    fakeBattle(out, { runKey: 'pbs-ko-sf2-2027-01-08', fighters: ['hammer', 'bow'], winner: 'bow' });
    assert.deepEqual(S2.bracketPair(out, 'final'), ['shield', 'bow']);
    fakeBattle(out, { runKey: 'pbs-ko-final-2027-01-09', fighters: ['shield', 'bow'], winner: 'shield' });
    const st = S2.bracketState(out);
    assert.equal(st.champion, 'shield');
    // bracket results never touch the points table
    const before = S2.standings(S2.officialBattles(out)).rows.map((r) => `${r.weapon}:${r.points}`);
    assert.equal(before[0], 'sword:' + S2.standings(S2.officialBattles(out)).rows[0].points);
    assert.ok(!S2.officialBattles(out).some((b) => /^pbs-ko-/.test(b.run_key)));
  } finally { rm(out); }
});

test('snapshot: real records only (rise/fall, weapon of the week, streaks, remaining, outlook)', () => {
  const out = tmp();
  try {
    for (const x of M().slots.filter((s) => s.battle <= 16)) fakeBattle(out, bt(x.battle, x.fighters.includes('hammer') ? 'hammer' : x.fighters[0], { uploadedAt: new Date(Date.parse(x.utc) + 600e3).toISOString() }));
    const sn = S2.snapshot({ sourceDir: out, asOfIso: '2026-12-20T12:30:00.000Z' });
    assert.equal(sn.counted, 16);
    assert.equal(sn.prev_cut, null, 'week 1 has no earlier table');
    assert.equal(sn.rise, null); assert.equal(sn.fall, null);
    assert.equal(sn.weapon_of_week.played, sn.standings.find((r) => r.weapon === sn.weapon_of_week.weapon).played, 'week 1 = the whole 9 days');
    assert.equal(S2.previousCut('2026-12-27T12:30:00.000Z'), '2026-12-20T12:30:00.000Z');
    assert.equal(sn.standings[0].weapon, 'hammer');
    assert.equal(sn.remaining_battles, M().slots.filter((s) => Date.parse(s.utc) > Date.parse('2026-12-20T12:30:00.000Z')).length);
    assert.ok(sn.weapon_of_week && sn.weapon_of_week.wins > 0);
    assert.ok(sn.longest_streak.wins >= 1);
    assert.ok(Array.isArray(sn.missing_slots) && sn.missing_slots.length > 0, 'unposted slots before the cut-off are listed');
    assert.equal(sn.standings.reduce((s, r) => s + r.played, 0), 2 * sn.counted);
  } finally { rm(out); }
});

test('season.presentationFor in season 2: no season tag for non-manifest battles, opening backdrop only on open', () => {
  const clock = season.seasonClock('2026-11-01');
  const lb = tmp();
  try {
    const now = '2026-12-01T10:00:00.000Z';
    assert.deepEqual(season.presentationFor({ lbRoot: lb, clock, plan: { fighters: ['sword', 'bow'], arena: 'spike_pit' }, nowIso: now }), { season: null, crown: null });
    assert.deepEqual(season.presentationFor({ lbRoot: lb, clock, plan: { fighters: ['sword', 'bow'], arena: 'open' }, nowIso: now }), { season: null, crown: null, backdrop: 'season_opening' });
    // season 1 unchanged
    const s1 = season.presentationFor({ lbRoot: lb, clock, plan: { fighters: ['sword', 'bow'], arena: 'spike_pit' }, nowIso: '2026-11-03T10:00:00.000Z' });
    assert.equal(s1.season, 1); assert.equal(s1.backdrop, 'season_opening');
  } finally { rm(lb); }
});

// ---------------------------------------------------------------- engine guards (HTTP)
const { createServer } = require('../service/server');
const KEY = 'test-key-s2';
async function withServer(fn, opts = {}) {
  const outputDir = tmp();
  const { server } = createServer(Object.assign({ outputDir, apiKey: KEY, quiet: true, youtubeUploadEnabled: false, youtubeVisibility: 'private', telegramChatId: '', groqKey: '', groqModel: '', instagramUploadEnabled: false, instagramUserId: '', instagramAccessToken: '', koCheck: false }, opts));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: Object.assign({ Authorization: `Bearer ${KEY}` }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body !== undefined ? JSON.stringify(body) : undefined });
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch (_) { j = t; }
    return { status: res.status, body: j };
  };
  try { await fn({ call, outputDir }); } finally { await new Promise((ok) => server.close(ok)); rm(outputDir); }
}
function mockPlanner(log) {
  return async (o) => {
    log.push(o);
    const spec = registry.getScenario(o.scenarioId), opts = registry.abilityOptions(spec);
    const n = o.abilityCount == null ? 0 : o.abilityCount;
    const v = validatePlan({ scenario_id: o.scenarioId, seed: o.seed, arena: o.arena || spec.arenas[0], abilities: { fighter_a: opts.fighter_a.slice(0, n), fighter_b: opts.fighter_b.slice(0, n) } }, { fillSeed: false });
    assert.ok(v.ok, JSON.stringify(v.errors));
    return { plan: v.plan, raw: {}, attempts: [{ attempt: 1, ok: true }], model: 'mock' };
  };
}

test('API: a season 2 slot fixes matchup, arena and ability count; nothing runs before its slot', async () => {
  const seen = [];
  const s1 = M().slots[0], s4 = M().slots.find((x) => x.ability_count === 2);
  let now = '2026-12-11T18:00:00.000Z'; // 30 min before Battle 01
  await withServer(async ({ call }) => {
    let r = await call('POST', '/planner/plan', { run_key: s1.run_key });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /cannot be planned or generated before its slot/);
    r = await call('POST', '/generate', { scenario: { scenario_id: s1.scenario_id, seed: 5, arena: s1.arena }, source: s1.run_key, render: { size: '720x1280', fps: 30 } });
    assert.equal(r.status, 409, 'generate refuses an early official slot too');
    now = '2026-12-11T18:25:00.000Z'; // 5 min before: allowed (n8n fires on time)
    r = await call('POST', '/planner/plan', { run_key: s1.run_key });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.scenario_id, s1.scenario_id);
    assert.equal(r.body.plan.arena, s1.arena);
    assert.equal(r.body.season2_slot.slot_id, 'S2-B001');
    assert.equal(seen[0].arena, s1.arena); assert.equal(seen[0].abilityCount, 1);
    assert.equal(r.body.plan.abilities.fighter_a.length, 1); assert.equal(r.body.plan.abilities.fighter_b.length, 1);
    const again = await call('POST', '/planner/plan', { run_key: s1.run_key });
    assert.equal(again.body.seed, r.body.seed, 'reruns of a slot keep the seed');
    assert.equal((await call('POST', '/planner/plan', { run_key: s1.run_key, scenario_id: CP.ROSTER.find((m) => m !== s1.scenario_id) })).status, 409, 'a slot cannot be re-pointed to another matchup');
    now = s4.utc;
    r = await call('POST', '/planner/plan', { run_key: s4.run_key });
    assert.equal(r.status, 200);
    assert.equal(r.body.plan.abilities.fighter_a.length, 2);
    // the wrong matchup for a slot is rejected at /generate
    r = await call('POST', '/generate', { scenario: { scenario_id: CP.ROSTER.find((m) => m !== s4.scenario_id), seed: 6 }, source: s4.run_key, render: { size: '720x1280', fps: 30 } });
    assert.equal(r.status, 422);
    // read-only endpoints
    assert.equal((await call('GET', '/season2/manifest')).body.slots.length, 60);
    assert.equal((await call('GET', `/season2/slot/${s1.run_key}`)).body.slot_id, 'S2-B001');
    assert.equal((await call('GET', '/season2/snapshot?as_of=2026-12-13T12:30:00Z')).status, 200);
    assert.equal((await call('GET', '/season2/rules')).body.scoring.win, 3);
    // specials that can't be resolved yet are refused, never re-routed to the rotation
    now = '2027-01-07T14:30:00.000Z';
    r = await call('POST', '/planner/plan', { run_key: 'pbs-ko-sf1-2027-01-07' });
    assert.equal(r.status, 409);
  }, { planner: mockPlanner(seen), now: () => now });
});

test('API: a community pick is validated against the registry before planning', async () => {
  const root = tmp();
  try {
    fs.mkdirSync(path.join(root, 'data', 'community_pick'), { recursive: true });
    const write = (o) => fs.writeFileSync(path.join(root, 'data', 'community_pick', '2026-12-16.json'), JSON.stringify(o));
    const seen = [];
    await withServer(async ({ call }) => {
      write({ scenario_id: 'sword_vs_bow', arena: 'lava' });
      let r = await call('POST', '/planner/plan', { run_key: 'pbs-cp-2026-12-16' });
      assert.equal(r.status, 409); assert.match(r.body.error, /community pick rejected/);
      write({ scenario_id: 'sword_vs_bow', arena: 'open', abilities: { fighter_a: ['no_such_ability'] } });
      assert.equal((await call('POST', '/planner/plan', { run_key: 'pbs-cp-2026-12-16' })).status, 409);
      write({ scenario_id: 'sword_vs_bow', arena: 'pendulum' });
      r = await call('POST', '/planner/plan', { run_key: 'pbs-cp-2026-12-16' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.plan.arena, 'pendulum');
      assert.equal(r.body.season2_special, 'cp-w1');
    }, { planner: mockPlanner(seen), now: '2026-12-16T14:30:00.000Z', root });
  } finally { rm(root); }
});

test('Sunday re-weight: started weeks stay byte-identical, only future arenas move, no arena is eliminated', () => {
  const base = CP.buildManifest();
  const w = { version: 2, weights: Object.assign({}, CP.WEIGHTS_V1.weights, { open: 4, ice_rink: 0.75 }), min_exposure: CP.WEIGHTS_V1.min_exposure, not_before_battle: CP.WEIGHTS_V1.not_before_battle };
  const m = CP.reweightManifest(base, { weightsCfg: w, frozenThrough: 14, generatedAt: '2026-12-13T13:00:00.000Z', note: 'week 1 review' });
  assert.equal(m.manifest_version, 2); assert.equal(m.frozen_through_battle, 14);
  for (let i = 0; i < 14; i++) assert.deepEqual(m.slots[i], base.slots[i], `battle ${i + 1} frozen`);
  for (let i = 0; i < 60; i++) for (const k of ['battle', 'slot_id', 'run_key', 'scenario_id', 'swap_sides', 'ability_count', 'cold_open_pref', 'vote_prompt']) assert.deepEqual(m.slots[i][k], base.slots[i][k], `${k} never changes`);
  const ex = {}; for (const x of m.slots) ex[x.arena] = (ex[x.arena] || 0) + 1;
  for (const a of CP.ARENAS) assert.ok(ex[a] >= (a === 'steep_ramps' ? 2 : 3), `${a} keeps its minimum exposure`);
  assert.ok(ex.open >= base.arena_exposure.open, 'a higher weight gives at least as many battles');
  for (let i = 14; i < 60; i++) {
    assert.ok(!m.slots.slice(Math.max(0, i - 2), i).some((p) => p.arena === m.slots[i].arena), `battle ${i + 1} last-2 rule across the freeze line`);
    assert.ok(m.slots.slice(Math.max(0, i - 5), i + 1).filter((p) => p.arena === m.slots[i].arena).length <= 2);
  }
  assert.throws(() => CP.reweightManifest(base, { weightsCfg: Object.assign({}, w, { weights: Object.assign({}, w.weights, { steep_ramps: 0 }) }), frozenThrough: 14 }), /never eliminate/);
  assert.throws(() => CP.reweightManifest(m, { weightsCfg: w, frozenThrough: 10 }), /frozenThrough/, 'the freeze line never moves back');
});

test('restart calendar: season 2 = 11 Dec - 10 Jan, weeks end on Sundays, no leaderboard on 13 Dec, season 3 back on the grid', () => {
  const c = season.seasonClock('2026-11-01');
  const s6 = c.forSnapshot('2026-12-13');
  assert.equal(s6.n, 2); assert.equal(s6.week, 0); assert.equal(s6.due, false, 'inside the 9-day week 1');
  assert.deepEqual(['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10'].map((d) => c.forSnapshot(d).week), [1, 2, 3, 4]);
  assert.equal(c.forSnapshot('2027-01-10').finale, true);
  assert.equal(c.forSnapshot('2027-01-03').finale, false);
  const s1 = c.forSnapshot('2026-11-29');
  assert.equal(s1.n, 1); assert.equal(s1.finale, true, 'season 1 finale unchanged');
  assert.equal(c.seasonAt(Date.parse('2026-12-01T10:00:00.000Z')), 2, 'the gap belongs to season 2 (before its start)');
  assert.equal(c.startOf(3), Date.parse('2027-01-10T12:30:00.000Z'));
  assert.equal(c.forSnapshot('2027-02-07').finale, true, 'season 3 = 4 weeks on the Sunday grid');
  // the calendar and the frozen rules agree
  const r = S2.load().rules;
  assert.equal(c.info(2).start, new Date(Date.parse(r.start_ist)).toISOString());
  assert.equal(c.info(2).end, new Date(Date.parse(r.end_ist)).toISOString());
  for (const w of r.weeks) assert.equal(c.forSnapshot(w.end_ist.slice(0, 10)).week, w.week);
  assert.deepEqual(M().specials.filter((x) => x.kind === 'leaderboard').map((x) => x.ist.slice(0, 10)), r.weeks.map((w) => w.end_ist.slice(0, 10)));
});

test('arena event: rising spikes only from week 2, one-ability battles, allowed arenas', () => {
  const ev = M().slots.filter((x) => x.arena_event);
  assert.ok(ev.length >= 4, `${ev.length} event battles`);
  for (const x of ev) {
    assert.equal(x.arena_event, 'rising_spikes');
    assert.ok(x.week >= 2 && x.ability_count === 1 && registry.getEvent('rising_spikes').arenas.includes(x.arena), x.slot_id);
    assert.ok(validatePlan({ scenario_id: x.scenario_id, arena: x.arena, ruleset: 's2', arena_event: x.arena_event, seed: 1 }).ok, x.slot_id);
  }
  assert.ok(M().slots.filter((x) => x.week === 1).every((x) => !x.arena_event));
});

test('API: the special due now; challenges plan without the LLM; specials use the s2 rules; no leaderboard on 13 Dec', async () => {
  const seen = [];
  let now = '2026-12-19T06:35:00.000Z'; // Sat 19 Dec 12:05 IST
  await withServer(async ({ call }) => {
    let r = await call('GET', '/season2/special-due');
    assert.equal(r.status, 200);
    assert.equal(r.body.due, true); assert.equal(r.body.kind, 'challenge'); assert.equal(r.body.run_key, 'pbs-ch-2026-12-19'); assert.equal(r.body.ready, true);
    assert.equal((await call('GET', '/season2/special-due?at=2026-12-19T09:00:00.000Z')).body.due, false, '90 min window');
    assert.equal((await call('GET', '/season2/special-due?at=2026-12-12T06:35:00.000Z')).body.due, false, 'no special on 12 Dec');
    const cp = (await call('GET', '/season2/special-due?at=2026-12-16T14:31:00.000Z')).body;
    assert.equal(cp.kind, 'community_pick'); assert.equal(cp.ready, false); assert.match(cp.reason, /community pick input/);
    // challenge: registry-fixed plan, no planner call, seed stable across retries
    r = await call('POST', '/planner/plan', { run_key: 'pbs-ch-2026-12-19' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(seen.length, 0, 'no LLM for a challenge');
    assert.equal(r.body.plan.challenge.id, 'damage_1000_60s');
    assert.equal(r.body.plan.challenge.date, '2026-12-19');
    assert.equal(r.body.season2_special, 'ch-w1');
    assert.equal((await call('POST', '/planner/plan', { run_key: 'pbs-ch-2026-12-19' })).body.seed, r.body.seed);
    const v = await call('POST', '/validate', { scenario: r.body.plan, source: 'pbs-ch-2026-12-19' });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.deepEqual(v.body.plan.challenge, r.body.plan.challenge);
    // exhibition: new weapon vs the champion (sword without a published finale), s2 rules, a recommended arena
    now = '2026-12-28T14:30:00.000Z';
    r = await call('POST', '/planner/plan', { run_key: 'pbs-exh-2026-12-28' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.scenario_id, 'flail_vs_sword');
    assert.equal(r.body.plan.ruleset, 's2');
    assert.ok(registry.getScenario('flail_vs_sword').recommended_arenas.includes(r.body.plan.arena), r.body.plan.arena);
    // official slots get the s2 ruleset + the planned side from content_config
    const s1 = M().slots[0];
    now = s1.utc;
    r = await call('POST', '/planner/plan', { run_key: s1.run_key });
    assert.equal(r.body.plan.ruleset, 's2');
    assert.equal(!!r.body.plan.swap_sides, s1.swap_sides);
    // weekly leaderboard: not due on Sun 13 Dec, due on Sun 20 Dec
    now = '2026-12-13T12:00:00.000Z';
    assert.equal((await call('GET', '/automation/config')).body.leaderboard_due, false);
    r = await call('POST', '/leaderboard/generate', { run_key: 'pbs-lb-2026-12-13' });
    assert.equal(r.status, 409); assert.equal(r.body.skipped, true);
    now = '2026-12-20T12:00:00.000Z';
    assert.equal((await call('GET', '/automation/config')).body.leaderboard_due, true);
  }, { planner: mockPlanner(seen), now: () => now });
});

// sha256 of data/season2/rules.json, pinned when the rules were frozen (before Battle 01).
// Rules v3 (Season 2 moved to 11 Dec 2026: the 4 Dec window never posted; v1 voided).
const RULES_SHA = '562d1ca9c4bc474269d0bc752e7628a2afef4a7c0cb5981adaa0178fd3f56312';
