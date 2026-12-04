// Season 2 slot manifest: the deterministic schedule of the 60 official battles
// (docs/SEASON_2_RULES.md). Pure functions; `scripts/season2_manifest.js` writes the result to
// data/season2/manifest.json, and tests check that file equals buildManifest() for its version.
//
// Per slot it fixes: battle number + slot id + run key (never change on reruns), matchup
// (10 each; with a slot count not divisible by 6 two disjoint matchups get the extra appearance),
// planned starting side, ability count per fighter (1 normally, 2 in ~1 of 6 battles, spread
// over the weapons), arena (soft weights + minimum exposure + freshness), the arena event,
// cold-open preference and vote prompt.
// Weekly reviews may rebuild FUTURE weeks with new weights (a new version, `frozen_through`
// keeps every started week unchanged); nothing here reads results.
'use strict';

const crypto = require('crypto');

const H = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const IST_MS = 330 * 60 * 1000;

// Season 2 window. The first Season 2 start (29 Nov 2026) was voided on 4 Dec: its two posts
// came from the old engine and were deleted. The season restarted Fri 4 Dec 18:00 IST and runs
// to Sun 3 Jan 2027 18:00 IST: 30 days x 2 slots = 60 battles. Week 1 is 9 days (to Sun 13 Dec),
// so every weekly leaderboard stays on a Sunday at 18:00.
const SEASON = {
  start_ist: '2026-12-04T18:00:00+05:30',
  end_ist: '2027-01-03T18:00:00+05:30',
  first_slot_ist: '2026-12-05T00:00:00+05:30',
  days: 30,
  daily_times_ist: ['00:00', '16:00'],
  week_ends_ist: ['2026-12-13T18:00:00+05:30', '2026-12-20T18:00:00+05:30', '2026-12-27T18:00:00+05:30', '2027-01-03T18:00:00+05:30'],
  opening_week_end_ist: '2026-12-11T18:00:00+05:30', // the season's first 7 days
  two_ability_battles: 10,                           // ~1 in 6
  bracket_seed_through: 54,                          // the last slot before the semifinal (31 Dec 16:00)
  event_from_week: 2,                                // rising spikes join from week 2
};
const SLOTS = SEASON.days * SEASON.daily_times_ist.length;
/** Season week (1-based) of an instant: week k ends at week_ends_ist[k-1]. */
function weekOf(ms) {
  const i = SEASON.week_ends_ist.findIndex((e) => ms <= Date.parse(e));
  return i < 0 ? SEASON.week_ends_ist.length : i + 1;
}
const EVENT = { id: 'rising_spikes', arenas: ['open', 'center_block', 'steep_ramps', 'twin_ledges'] };

const ROSTER = ['hammer_vs_bow', 'hammer_vs_shield', 'shield_vs_bow', 'sword_vs_bow', 'sword_vs_hammer', 'sword_vs_shield'];
const FIGHTERS = {
  hammer_vs_bow: ['hammer', 'bow'], hammer_vs_shield: ['hammer', 'shield'], shield_vs_bow: ['shield', 'bow'],
  sword_vs_bow: ['sword', 'bow'], sword_vs_hammer: ['sword', 'hammer'], sword_vs_shield: ['sword', 'shield'],
};
const ARENAS = ['bounce_pads', 'center_block', 'ice_rink', 'open', 'pendulum', 'spike_pit', 'steep_ramps', 'twin_ledges'];

// v1 weights from the Season 1 report (soft evidence, n=6 per arena): higher open / bounce_pads /
// spike_pit, normal pendulum / twin_ledges, lower ice_rink / center_block, lowest steep_ramps
// (slow first hit, 3.5 s) and only from week 3 so its spawn fix can land first.
const WEIGHTS_V1 = {
  version: 1,
  weights: { open: 3, bounce_pads: 3, spike_pit: 3, pendulum: 2, twin_ledges: 2, ice_rink: 1.25, center_block: 1.25, steep_ramps: 0.5 },
  min_exposure: { default: 3, steep_ramps: 2 },
  not_before_battle: { steep_ramps: 33 }, // from week 3
};
const COLD_CYCLE = ['rematch', 'who_wins', 'champion_fights'];
const VOTE_CYCLE = ['comment_pick', 'who_takes', 'pick_winner'];
const FRESH = { lastArenas: 2, windowArenas: 6, maxInWindow: 2, comboWindow: 12 };

function pad3(n) { return String(n).padStart(3, '0'); }
function istParts(ms) { const d = new Date(ms + IST_MS).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; }

/** The official slots (no content yet). */
function baseSlots() {
  const first = Date.parse(SEASON.first_slot_ist);
  const out = [];
  for (let d = 0; d < SEASON.days; d++) {
    SEASON.daily_times_ist.forEach((hhmm, k) => {
      const ms = first + d * 864e5 + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))) * 60e3;
      const p = istParts(ms);
      const battle = SEASON.daily_times_ist.length * d + k + 1;
      out.push({
        battle, slot_id: `S2-B${pad3(battle)}`, run_key: `pbs-${p.date}-${hhmm.replace(':', '')}`,
        ist_date: p.date, ist_time: hhmm, utc: new Date(ms).toISOString(),
        week: weekOf(ms),
      });
    });
  }
  return out;
}

/** The three ways to split the 6 matchups into 3 disjoint pairs; the chosen pair gets 10 appearances. */
function disjointPairings() {
  const pairs = [];
  for (let i = 0; i < ROSTER.length; i++) for (let j = i + 1; j < ROSTER.length; j++) {
    const a = FIGHTERS[ROSTER[i]], b = FIGHTERS[ROSTER[j]];
    if (!a.some((w) => b.includes(w))) pairs.push([ROSTER[i], ROSTER[j]]);
  }
  return pairs.sort((x, y) => x.join('|').localeCompare(y.join('|')));
}
function extraPair() {
  const p = disjointPairings();
  return p[parseInt(H('pbs-season-2|extra-pairing').slice(0, 8), 16) % p.length];
}

/** Matchup order: each matchup spread evenly (smooth spacing), no two equal in a row. */
function matchupSequence(n = SLOTS) {
  const extra = new Set(n % ROSTER.length ? extraPair() : []);
  const base = Math.floor(n / ROSTER.length);
  const counts = Object.fromEntries(ROSTER.map((m) => [m, extra.has(m) ? base + 1 : base]));
  if (Object.values(counts).reduce((s, x) => s + x, 0) !== n) throw new Error(`matchup counts do not add up to ${n} slots`);
  const items = [];
  for (const m of ROSTER) {
    const c = counts[m], phase = (parseInt(H(`s2|phase|${m}`).slice(0, 6), 16) % 1000) / 1000;
    for (let k = 0; k < c; k++) items.push({ m, pos: (k + phase) * n / c, t: H(`s2|tie|${m}|${k}`) });
  }
  items.sort((a, b) => a.pos - b.pos || a.t.localeCompare(b.t));
  const seq = items.map((x) => x.m);
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] !== seq[i - 1]) continue;
    let j = i + 1;
    while (j < seq.length && (seq[j] === seq[i - 1] || (j + 1 < seq.length && seq[j + 1] === seq[i - 1] && false))) j++;
    if (j >= seq.length) { // swap backwards instead
      j = i - 2; while (j >= 0 && (seq[j] === seq[i] || (j > 0 && seq[j - 1] === seq[i]) || seq[j + 1] === seq[j])) j--;
      if (j >= 0) { const t = seq[j]; seq[j] = seq[i]; seq[i] = t; }
      continue;
    }
    const [x] = seq.splice(j, 1); seq.splice(i, 0, x);
  }
  return { seq, counts };
}

/**
 * Battles (1-based) whose fighters use 2 abilities each: 10 of 60 (~1 in 6). Four matchups get 2
 * of them and the two matchups of one hash-chosen disjoint pair get 1, so every weapon has exactly
 * 5 and the count never follows one weapon; picks sit near evenly spaced targets, never two in a
 * row and never Battle 01.
 */
function twoAbilityBattles(seq, k = SEASON.two_ability_battles) {
  const n = seq.length;
  const single = extraPair();
  const need = Object.fromEntries(ROSTER.map((m) => [m, single.includes(m) ? 1 : 2]));
  if (Object.values(need).reduce((s, x) => s + x, 0) !== k) throw new Error(`two-ability quota does not add up to ${k}`);
  const picks = new Set();
  // evenly spaced targets (~1 every 6.2 battles); each takes the nearest free slot whose matchup
  // still has quota, never slot 0 (Battle 01) and never next to another pick
  for (let t = 0; t < k; t++) {
    const target = Math.round(((t + 0.5) * n) / k);
    const order = [];
    for (let d = 0; d < n; d++) { for (const i of d ? [target - d, target + d] : [target]) if (i > 0 && i < n) order.push(i); }
    const i = order.find((x) => need[seq[x]] > 0 && !picks.has(x) && !picks.has(x - 1) && !picks.has(x + 1));
    picks.add(i); need[seq[i]]--;
  }
  return new Set([...picks].map((i) => i + 1));
}

/** Cold-open preference per slot: never the same as the previous slot, and rotating per matchup. */
function coldOpenPrefs(slots) {
  const used = {};
  let prev = null;
  return slots.map((s) => {
    if (s.battle === 1) { prev = 'season_opener'; return prev; }
    const u = used[s.scenario_id] = used[s.scenario_id] || {};
    const pick = COLD_CYCLE.filter((c) => c !== prev)
      .sort((a, b) => ((u[a] || 0) - (u[b] || 0)) || H(`s2|cold|${s.battle}|${a}`).localeCompare(H(`s2|cold|${s.battle}|${b}`)))[0];
    u[pick] = (u[pick] || 0) + 1; prev = pick;
    return pick;
  });
}

function quotas(weightsCfg, n = SLOTS) {
  const w = weightsCfg.weights, sum = ARENAS.reduce((s, a) => s + w[a], 0);
  const raw = ARENAS.map((a) => ({ a, v: (n * w[a]) / sum }));
  const q = Object.fromEntries(raw.map((x) => [x.a, Math.floor(x.v)]));
  let left = n - Object.values(q).reduce((s, x) => s + x, 0);
  raw.sort((x, y) => (y.v - Math.floor(y.v)) - (x.v - Math.floor(x.v)) || H(`s2|q|${x.a}`).localeCompare(H(`s2|q|${y.a}`)));
  for (const x of raw) { if (!left) break; q[x.a]++; left--; }
  const minOf = (a) => (weightsCfg.min_exposure[a] != null ? weightsCfg.min_exposure[a] : weightsCfg.min_exposure.default);
  for (const a of ARENAS) {
    while (q[a] < minOf(a)) { const donor = ARENAS.filter((b) => q[b] > minOf(b)).sort((x, y) => q[y] - q[x] || x.localeCompare(y))[0]; q[donor]--; q[a]++; }
  }
  return q;
}

/**
 * Arena per slot: weighted quotas, minimum exposure, never one of the last 2, at most 2 in any 6.
 * `prefix` = arenas of already-frozen slots (a weekly re-weight keeps them; they use up quota).
 */
function assignArenas(slots, weightsCfg, prefix = []) {
  const q = quotas(weightsCfg, slots.length);
  for (let attempt = 0; attempt < 40; attempt++) {
    const left = Object.assign({}, q), out = [], relax = [];
    let ok = true;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (i < prefix.length) { left[prefix[i]]--; out.push(prefix[i]); continue; }
      const last2 = out.slice(-FRESH.lastArenas), win = out.slice(-(FRESH.windowArenas - 1));
      const combos = new Set(slots.slice(Math.max(0, i - FRESH.comboWindow), i).map((p, k) => `${p.scenario_id}|${out[Math.max(0, i - FRESH.comboWindow) + k]}|${p.ability_count}|${p.cold_open_pref}`));
      const allowed = (a, level) => left[a] > 0
        && !(weightsCfg.not_before_battle[a] && s.battle < weightsCfg.not_before_battle[a])
        && (level >= 3 || !last2.includes(a))
        && (level >= 2 || win.filter((x) => x === a).length < FRESH.maxInWindow)
        && (level >= 1 || !combos.has(`${s.scenario_id}|${a}|${s.ability_count}|${s.cold_open_pref}`));
      let pick = null, level = 0;
      for (; level <= 3 && !pick; level++) {
        const cands = ARENAS.filter((a) => allowed(a, level));
        if (!cands.length) continue;
        // most "behind schedule" first: remaining share of quota vs remaining eligible slots
        const remainingSlots = slots.length - i;
        cands.sort((a, b) => (left[b] / remainingSlots - left[a] / remainingSlots) || (left[b] - left[a]) || H(`s2|arena|${attempt}|${s.battle}|${a}`).localeCompare(H(`s2|arena|${attempt}|${s.battle}|${b}`)));
        pick = cands[0];
      }
      if (!pick) { ok = false; break; }
      if (level - 1 > 0) relax.push({ battle: s.battle, level: level - 1 });
      left[pick]--; out.push(pick);
    }
    if (ok && !relax.length) return { arenas: out, quotas: q, relaxations: [], attempt };
    if (ok && attempt === 39) return { arenas: out, quotas: q, relaxations: relax, attempt };
  }
  throw new Error('arena assignment failed');
}

/** Planned specials (extra posts, never official). Times avoid the core slots by >= 2 h. */
function specials() {
  const cp = (d) => ({ id: `cp-${d}`, kind: 'community_pick', ist: `${d}T20:00:00+05:30`, run_key: `pbs-cp-${d}`, input: `data/community_pick/${d}.json` });
  return [
    // weekly challenge (D3), Saturdays 12:00
    { id: 'ch-w1', kind: 'challenge', challenge: 'damage_1000_60s', ist: '2026-12-12T12:00:00+05:30', run_key: 'pbs-ch-2026-12-12' },
    { id: 'ch-w2', kind: 'challenge', challenge: 'break_10_structures', ist: '2026-12-19T12:00:00+05:30', run_key: 'pbs-ch-2026-12-19' },
    { id: 'ch-w3', kind: 'challenge', challenge: 'survive_hazards', ist: '2026-12-26T12:00:00+05:30', run_key: 'pbs-ch-2026-12-26' },
    { id: 'ch-w4', kind: 'challenge', challenge: 'champion_vs_s1_best', ist: '2027-01-02T12:00:00+05:30', run_key: 'pbs-ch-2027-01-02' },
    // community pick, Wednesdays 20:00 (input written from the comments with `node main.js community-pick`)
    Object.assign(cp('2026-12-09'), { id: 'cp-w1' }), Object.assign(cp('2026-12-16'), { id: 'cp-w2' }),
    Object.assign(cp('2026-12-23'), { id: 'cp-w3' }), Object.assign(cp('2026-12-30'), { id: 'cp-w4' }),
    // new weapons debut as exhibitions vs the champion in week 3 (D2)
    { id: 'exh-flail', kind: 'exhibition', new_fighter: 'flail', opponent: 'champion', ist: '2026-12-21T20:00:00+05:30', run_key: 'pbs-exh-2026-12-21' },
    { id: 'exh-spear', kind: 'exhibition', new_fighter: 'spear', opponent: 'champion', ist: '2026-12-24T20:00:00+05:30', run_key: 'pbs-exh-2026-12-24' },
    // finale-week knockout bracket (D4)
    { id: 'ko-sf1', kind: 'bracket', match: 'sf1', ist: '2026-12-31T20:00:00+05:30', run_key: 'pbs-ko-sf1-2026-12-31' },
    { id: 'ko-sf2', kind: 'bracket', match: 'sf2', ist: '2027-01-01T20:00:00+05:30', run_key: 'pbs-ko-sf2-2027-01-01' },
    { id: 'ko-final', kind: 'bracket', match: 'final', ist: '2027-01-02T20:00:00+05:30', run_key: 'pbs-ko-final-2027-01-02' },
    // weekly leaderboards (the Sunday 18:00 workflow); week 1 is 9 days, so none on 6 Dec
    { id: 'lb-w1', kind: 'leaderboard', ist: '2026-12-13T18:00:00+05:30', run_key: 'pbs-lb-2026-12-13' },
    { id: 'lb-w2', kind: 'leaderboard', ist: '2026-12-20T18:00:00+05:30', run_key: 'pbs-lb-2026-12-20' },
    { id: 'lb-w3', kind: 'leaderboard', ist: '2026-12-27T18:00:00+05:30', run_key: 'pbs-lb-2026-12-27' },
    { id: 'lb-w4-finale', kind: 'leaderboard', ist: '2027-01-03T18:00:00+05:30', run_key: 'pbs-lb-2027-01-03' },
  ];
}

/**
 * Arena event (rising spikes) per slot: from `event_from_week`, on every other slot whose arena
 * allows it and that uses one ability per fighter (two simultaneous new mechanics are avoided).
 * Slots up to `frozenThrough` keep their value.
 */
function assignEvents(slots, frozenThrough = 0) {
  let k = parseInt(H('s2|event-parity').slice(0, 2), 16) % 2;
  slots.forEach((s, i) => {
    const eligible = s.week >= SEASON.event_from_week && EVENT.arenas.includes(s.arena) && s.ability_count === 1;
    if (i < frozenThrough) { if (eligible) k++; return; }
    s.arena_event = eligible && (k++ % 2 === 0) ? EVENT.id : null;
  });
  return slots;
}

/** The full manifest (version 1 = Season 1 report weights). */
function buildManifest({ weightsCfg = WEIGHTS_V1, generatedAt = '2026-12-04T09:00:00.000Z' } = {}) {
  const slots = baseSlots();
  const { seq, counts } = matchupSequence(slots.length);
  const two = twoAbilityBattles(seq);
  const sideIdx = {};
  slots.forEach((s, i) => {
    const m = seq[i];
    s.scenario_id = m; s.fighters = FIGHTERS[m].slice();
    const k = sideIdx[m] = (sideIdx[m] == null ? (parseInt(H(`s2|side|${m}`).slice(0, 2), 16) % 2) : sideIdx[m] + 1);
    s.swap_sides = k % 2 === 1; // planned starting side (applied when content_config enables swap_sides)
    s.ability_count = two.has(s.battle) ? 2 : 1;
    s.vote_prompt = VOTE_CYCLE[(s.battle - 1) % VOTE_CYCLE.length];
  });
  coldOpenPrefs(slots).forEach((c, i) => { slots[i].cold_open_pref = c; });
  const ar = assignArenas(slots, weightsCfg);
  slots.forEach((s, i) => { s.arena = ar.arenas[i]; });
  assignEvents(slots);
  const exposure = Object.fromEntries(ARENAS.map((a) => [a, slots.filter((s) => s.arena === a).length]));
  return {
    season: 2, manifest_version: 1, weights_version: weightsCfg.version, generated_at: generatedAt,
    frozen_through_battle: 0,
    extra_pair: slots.length % ROSTER.length ? extraPair() : [], matchup_counts: counts,
    arena_weights: weightsCfg.weights, arena_quotas: ar.quotas, arena_exposure: exposure, arena_relaxations: ar.relaxations,
    two_ability_battles: [...two].sort((a, b) => a - b),
    slots, specials: specials(),
  };
}

/**
 * Sunday review: a new manifest version with new arena weights for battles AFTER `frozenThrough`.
 * Everything else (matchups, sides, ability counts, cold-open prefs, prompts, specials) and every
 * slot up to `frozenThrough` stays exactly as in `base`; the frozen arenas use up their quota.
 */
function reweightManifest(base, { weightsCfg, frozenThrough, generatedAt, note = '' }) {
  if (!Number.isInteger(frozenThrough) || frozenThrough < (base.frozen_through_battle || 0) || frozenThrough >= base.slots.length) throw new Error(`frozenThrough must be an integer in [${base.frozen_through_battle || 0}, ${base.slots.length - 1}]`);
  if (!weightsCfg || !weightsCfg.weights || ARENAS.some((a) => !(weightsCfg.weights[a] > 0))) throw new Error('weights must give every arena a positive weight (never eliminate an arena)');
  const slots = JSON.parse(JSON.stringify(base.slots));
  const ar = assignArenas(slots, weightsCfg, slots.slice(0, frozenThrough).map((s) => s.arena));
  slots.forEach((s, i) => { s.arena = ar.arenas[i]; });
  assignEvents(slots, frozenThrough);
  const exposure = Object.fromEntries(ARENAS.map((a) => [a, slots.filter((s) => s.arena === a).length]));
  return Object.assign({}, base, {
    manifest_version: base.manifest_version + 1, weights_version: weightsCfg.version, generated_at: generatedAt,
    frozen_through_battle: frozenThrough, arena_weights: weightsCfg.weights, arena_quotas: ar.quotas, arena_exposure: exposure,
    arena_relaxations: ar.relaxations, weights_cfg: weightsCfg, slots,
    history: (base.history || []).concat([{ manifest_version: base.manifest_version + 1, generated_at: generatedAt, frozen_through_battle: frozenThrough, weights_version: weightsCfg.version, note }]),
  });
}

const COLD_TEXT = { who_wins: 'WHO WINS?', rematch: 'REMATCH!', season_opener: 'SEASON 2 OPENER', champion_fights: 'CHAMPION FIGHTS' };
const VOTE_TEXT = { comment_pick: 'COMMENT YOUR PICK', who_takes: 'WHO TAKES IT?', pick_winner: 'PICK A WINNER' };

module.exports = {
  SEASON, SLOTS, EVENT, weekOf, ROSTER, FIGHTERS, ARENAS, WEIGHTS_V1, FRESH, COLD_TEXT, VOTE_TEXT,
  baseSlots, disjointPairings, extraPair, matchupSequence, twoAbilityBattles, coldOpenPrefs, quotas, assignArenas, assignEvents, specials, buildManifest, reweightManifest,
};
