// Season 2 competition: frozen rules (data/season2/rules.json), the slot manifest
// (data/season2/manifest.json, built by service/content_plan.js), official battle collection,
// standings with the frozen tie-breakers, records / streaks / head-to-head, the knockout
// bracket, per-job presentation for official slots and specials, and the weekly snapshot the
// leaderboard + report use. Read-only on battle folders. Docs: docs/SEASON_2_RULES.md.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CP = require('./content_plan');

const DATA = path.join(__dirname, '..', 'data', 'season2');
const RULES_FILE = path.join(DATA, 'rules.json');
const MANIFEST_FILE = path.join(DATA, 'manifest.json');
const CONFIG_FILE = path.join(DATA, 'content_config.json');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const H = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const tryJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const pairKey = (f) => f.slice().sort().join('|');
const median = (a) => { const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

let cache = null;
function load({ rulesFile = RULES_FILE, manifestFile = MANIFEST_FILE, configFile = CONFIG_FILE } = {}) {
  if (cache && cache.key === rulesFile + manifestFile + configFile) return cache;
  const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const config = tryJson(configFile) || {};
  const byRunKey = new Map(manifest.slots.map((s) => [s.run_key, s]));
  const specialByRunKey = new Map((manifest.specials || []).map((s) => [s.run_key, s]));
  cache = { key: rulesFile + manifestFile + configFile, rules, manifest, config, byRunKey, specialByRunKey };
  return cache;
}
function reload() { cache = null; }

const START = () => Date.parse(load().rules.start_ist);
const END = () => Date.parse(load().rules.end_ist);
const OPENING_END = () => Date.parse(load().rules.opening_week_end_ist);

/** The official slot for a run key, or null. */
function slotFor(runKey) { return load().byRunKey.get(runKey) || null; }
/** A planned special (exhibition / community pick / bracket / challenge / leaderboard) for a run key, or null. */
function specialFor(runKey) { return load().specialByRunKey.get(runKey) || null; }
const isRosterPair = (fighters) => load().rules.roster.matchups.some((m) => pairKey(CP.FIGHTERS[m]) === pairKey(fighters || []));

// ------------------------------------------------------------------ collection
/**
 * Every job of the given run keys, with its publication state. Newest job per run key wins
 * (the workflow posts the newest live job), mirroring the leaderboard's YouTube-uploaded rule.
 */
function collectRuns(sourceDir, { exclude = new Set(), until = null, match = (rk) => !!slotFor(rk) } = {}) {
  const byKey = new Map();
  let days = [];
  try { days = fs.readdirSync(sourceDir).filter((d) => DATE_RE.test(d)).sort(); } catch (_) { return []; }
  for (const d of days) {
    let jobs = [];
    try { jobs = fs.readdirSync(path.join(sourceDir, d)); } catch (_) { continue; }
    for (const j of jobs) {
      if (!j.startsWith('battle_')) continue;
      const dir = path.join(sourceDir, d, j);
      const b = tryJson(path.join(dir, 'battle.json'));
      if (!b || !b.source || !match(b.source)) continue;
      const up = tryJson(path.join(dir, 'upload.json'));
      const res = tryJson(path.join(dir, 'result.json'));
      const rec = {
        run_key: b.source, job_id: b.job_id || j, dir, folder: `${d}/${j}`, created_at: b.created_at || null,
        plan: b.plan || {}, presentation: b.presentation || null, result: res,
        published: !!(up && up.status === 'uploaded' && up.video_id && !exclude.has(up.video_id)),
        video_id: up && up.video_id, uploaded_at: up && (up.uploaded_at || up.updated_at),
      };
      if (until && rec.uploaded_at && rec.uploaded_at > until) rec.published = false;
      const prev = byKey.get(rec.run_key);
      if (!prev || String(rec.created_at || rec.folder) > String(prev.created_at || prev.folder)) byKey.set(rec.run_key, Object.assign(rec, { superseded: prev ? [prev.job_id] : [] }));
    }
  }
  return [...byKey.values()];
}

function toBattle(run) {
  const r = run.result || {};
  const fighters = (run.plan && run.plan.fighters) || [];
  const slot = slotFor(run.run_key);
  return {
    battle: slot ? slot.battle : null, slot_id: slot ? slot.slot_id : null, run_key: run.run_key, job_id: run.job_id,
    scenario_id: run.plan.scenario_id, fighters, arena: run.plan.arena, winner: r.winner || null, decision: r.decision || null,
    duration: Number(r.duration) || null, damage_by: r.damage_by || {}, hits_by: r.hits_by || {},
    video_id: run.video_id, uploaded_at: run.uploaded_at,
  };
}

/** Official Season 2 battles that count (published, roster pair), in battle-number order. */
function officialBattles(sourceDir, opts = {}) {
  return collectRuns(sourceDir, opts).filter((r) => r.published && r.result && isRosterPair(r.plan.fighters))
    .map(toBattle).sort((a, b) => a.battle - b.battle);
}

// ------------------------------------------------------------------ standings
/**
 * Points table: win 3, loss 0, draw 1 (no draws in KO-only battles). Tie-breakers (frozen):
 * head-to-head points among the tied weapons, head-to-head win difference, median KO duration of
 * KO wins (shorter first; none = last), sha256 final.
 */
function standings(battles, { rules = load().rules } = {}) {
  const S = rules.scoring;
  const rows = {};
  const row = (w) => (rows[w] = rows[w] || { weapon: w, played: 0, wins: 0, losses: 0, draws: 0, points: 0, ko_wins: 0, ko_durations: [], streak: 0, longest_streak: 0, form: [] });
  for (const w of rules.roster.weapons) row(w);
  const h2h = {};
  const cell = (a, b) => ((h2h[a] = h2h[a] || {})[b] = h2h[a][b] || { w: 0, l: 0, d: 0, points: 0 });
  for (const b of battles) {
    const [x, y] = b.fighters;
    for (const f of [x, y]) {
      const r = row(f), foe = f === x ? y : x, c = cell(f, foe);
      r.played++;
      if (!b.winner) { r.draws++; r.points += S.draw; c.d++; c.points += S.draw; r.form.push('D'); r.streak = 0; }
      else if (b.winner === f) {
        r.wins++; r.points += S.win; c.w++; c.points += S.win; r.form.push('W'); r.streak++;
        r.longest_streak = Math.max(r.longest_streak, r.streak);
        if (b.decision === 'ko' && Number.isFinite(b.duration)) { r.ko_wins++; r.ko_durations.push(b.duration); }
      } else { r.losses++; r.points += S.loss; c.l++; c.points += S.loss; r.form.push('L'); r.streak = 0; }
    }
  }
  const list = Object.values(rows).map((r) => Object.assign(r, { median_ko_s: median(r.ko_durations) }));
  list.sort((a, b) => b.points - a.points || a.weapon.localeCompare(b.weapon));
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i; while (j < list.length && list[j].points === list[i].points) j++;
    const group = list.slice(i, j);
    if (group.length > 1) {
      const names = group.map((g) => g.weapon);
      for (const g of group) {
        let p = 0, w = 0, l = 0;
        for (const o of names) if (o !== g.weapon) { const c = (h2h[g.weapon] || {})[o]; if (c) { p += c.points; w += c.w; l += c.l; } }
        g.tiebreak = { h2h_points: p, h2h_win_difference: w - l, median_ko_s: g.median_ko_s, final: H(`pbs-season-2|${g.weapon}`) };
      }
      group.sort((a, b) => (b.tiebreak.h2h_points - a.tiebreak.h2h_points)
        || (b.tiebreak.h2h_win_difference - a.tiebreak.h2h_win_difference)
        || ((a.median_ko_s == null ? Infinity : a.median_ko_s) - (b.median_ko_s == null ? Infinity : b.median_ko_s))
        || a.tiebreak.final.localeCompare(b.tiebreak.final));
    }
    out.push(...group); i = j;
  }
  out.forEach((r, i) => { r.rank = i + 1; r.record = `${r.wins}-${r.losses}${r.draws ? '-' + r.draws : ''}`; });
  return { rows: out, h2h };
}

// ------------------------------------------------------------------ records + presentation
const NAME = (w) => String(w).toUpperCase();

/** Latest previous meeting of two weapons (any season, published), from every battle folder. */
function lastMeeting(sourceDir, fighters, { beforeIso = null, excludeRunKey = null } = {}) {
  let best = null;
  let days = [];
  try { days = fs.readdirSync(sourceDir).filter((d) => DATE_RE.test(d)); } catch (_) { return null; }
  const key = pairKey(fighters);
  for (const d of days) {
    let jobs = []; try { jobs = fs.readdirSync(path.join(sourceDir, d)); } catch (_) { continue; }
    for (const j of jobs) {
      if (!j.startsWith('battle_')) continue;
      const dir = path.join(sourceDir, d, j);
      const up = tryJson(path.join(dir, 'upload.json'));
      if (!up || up.status !== 'uploaded' || !up.video_id) continue;
      const at = up.uploaded_at || up.updated_at;
      if (beforeIso && at && at >= beforeIso) continue;
      const b = tryJson(path.join(dir, 'battle.json'));
      const fs2 = b && b.plan && b.plan.fighters;
      if (!fs2 || pairKey(fs2) !== key) continue;
      if (excludeRunKey && b.source === excludeRunKey) continue; // a rerun never counts its own slot as the earlier meeting
      const res = tryJson(path.join(dir, 'result.json'));
      if (!res || !res.winner) continue;
      if (!best || String(at) > String(best.at)) best = { at, winner: res.winner, job_id: b.job_id || j };
    }
  }
  return best;
}

/**
 * presentation for an official slot's job (decided once at job creation, stored in battle.json).
 * Everything time-dependent uses the SLOT time, so a rerun of the same slot gets the same episode,
 * backdrop rule and prompt; records only use lower-numbered published battles.
 */
function presentationForSlot({ slot, plan, sourceDir, champion = null, nowIso = new Date().toISOString(), exclude = new Set(), config = load().config }) {
  const fighters = (plan && plan.fighters) || slot.fighters;
  const prior = officialBattles(sourceDir, { exclude, until: nowIso }).filter((b) => b.battle < slot.battle);
  const st = standings(prior);
  const rowOf = (w) => st.rows.find((r) => r.weapon === w);
  // REMATCH = the two weapons met in a published battle BEFORE this slot's time (a rerun / catch-up made
  // later sees exactly the same history; the slot's own earlier attempts never count).
  const slotIso = slot.utc && slot.utc < nowIso ? slot.utc : nowIso;
  const meet = lastMeeting(sourceDir, fighters, { beforeIso: slotIso, excludeRunKey: slot.run_key });
  // cold open (facts only)
  const applicable = { season_opener: slot.battle === 1, champion_fights: !!(champion && fighters.includes(champion)), rematch: !!meet, who_wins: true };
  const type = applicable[slot.cold_open_pref] ? slot.cold_open_pref : 'who_wins';
  const out = {
    season: 2, crown: champion && fighters.includes(champion) ? champion : null,
    episode: { season: 2, battle: slot.battle, slot_id: slot.slot_id, text: `SEASON 2 \u00b7 BATTLE ${String(slot.battle).padStart(3, '0')}` },
    cold_open: { type, text: CP.COLD_TEXT[type], preferred: slot.cold_open_pref },
    vote_prompt: { type: slot.vote_prompt, text: CP.VOTE_TEXT[slot.vote_prompt] },
    records: {}, badges: { fighter_a: [], fighter_b: [] },
  };
  ['fighter_a', 'fighter_b'].forEach((k, i) => {
    const w = fighters[i], r = rowOf(w);
    if (r && r.played > 0) out.records[k] = { weapon: w, w: r.wins, l: r.losses, text: `${NAME(w)} ${r.wins}-${r.losses} THIS SEASON` };
    const b = out.badges[k];
    if (champion && w === champion) b.push('CHAMPION');
    if (r && r.streak >= 3) b.push(`${r.streak} WIN STREAK`);
    if (meet && meet.winner !== w && b.length < 2) b.push('REMATCH');
    out.badges[k] = b.slice(0, 2);
  });
  if (!Object.keys(out.records).length) delete out.records;
  // Season-opening backdrop: open arena only, slots before the opening week ends (D5).
  const slotMs = Date.parse(slot.utc);
  if (plan && plan.arena === 'open' && slotMs < OPENING_END()) out.backdrop = 'season_opening';
  out.opening_backdrop_used = !!out.backdrop;
  if (!config.loop_ending || config.loop_ending.enabled !== false) out.loop = true;
  out.prior_battles_counted = prior.length;
  return out;
}

/** presentation for a special (exhibition / community pick / bracket); never official. */
function presentationForSpecial({ special, plan, champion = null, bracket = null }) {
  const fighters = (plan && plan.fighters) || [];
  const out = { season: null, crown: champion && fighters.includes(champion) ? champion : null, cold_open: { type: 'who_wins', text: 'WHO WINS?' }, loop: true };
  if (special.kind === 'exhibition') {
    out.tag = { kind: 'new', text: 'NEW', new_fighters: [special.new_fighter].filter((f) => fighters.includes(f)) };
    out.tag_secondary = { kind: 'exhibition', text: 'EXHIBITION' };
  } else if (special.kind === 'community_pick') out.tag = { kind: 'community_pick', text: 'COMMUNITY PICK' };
  else if (special.kind === 'bracket') {
    const text = special.match === 'final' ? 'FINAL' : special.match === 'sf1' ? 'SEMIFINAL 1' : 'SEMIFINAL 2';
    out.tag = { kind: 'bracket', text };
    if (bracket) out.bracket = bracket;
    out.season = 2;
  }
  return out;
}

// ------------------------------------------------------------------ bracket
/** Seeds from the official standings through rules.bracket.seed_through_battle (frozen rule). */
function bracketSeeds(sourceDir, opts = {}) {
  const through = load().rules.bracket.seed_through_battle;
  const b = officialBattles(sourceDir, opts).filter((x) => x.battle <= through);
  const st = standings(b);
  const seeds = st.rows.map((r) => r.weapon);
  return { seeds, through_battle: b.length ? b[b.length - 1].battle : 0, counted: b.length, matches: { sf1: [seeds[0], seeds[3]], sf2: [seeds[1], seeds[2]] } };
}
/** Bracket state from the published bracket jobs (pbs-ko-*). */
function bracketState(sourceDir, opts = {}) {
  const seed = bracketSeeds(sourceDir, opts);
  const runs = collectRuns(sourceDir, Object.assign({}, opts, { match: (rk) => /^pbs-ko-/.test(rk) })).filter((r) => r.published && r.result);
  const res = Object.fromEntries(runs.map((r) => [r.run_key.split('-')[2], { winner: r.result.winner, fighters: r.plan.fighters, job_id: r.job_id }]));
  const final = res.sf1 && res.sf2 ? [res.sf1.winner, res.sf2.winner] : null;
  return { seeding: seed, sf1: res.sf1 || null, sf2: res.sf2 || null, final_pair: final, final: res.final || null, champion: res.final ? res.final.winner : null };
}
/** The two fighters of a bracket match (or null when not decided yet). */
function bracketPair(sourceDir, match, opts = {}) {
  const st = bracketState(sourceDir, opts);
  if (match === 'sf1' || match === 'sf2') return st.seeding.counted ? st.seeding.matches[match] : null;
  if (match === 'final') return st.final_pair;
  return null;
}

// ------------------------------------------------------------------ snapshot (leaderboard + report)
/**
 * The previous weekly cut before `asOfIso`: the end of the season week before the one that
 * ends at (or contains) asOf, or null in week 1 (no earlier table: no rise/fall; the week = all).
 */
function previousCut(asOfIso) {
  const t = Date.parse(asOfIso);
  const ends = (load().rules.weeks || []).map((w) => Date.parse(w.end_ist)).filter((x) => x < t - 60e3);
  return ends.length ? new Date(Math.max(...ends)).toISOString() : null;
}

/**
 * Everything a weekly leaderboard needs, from real records only.
 * @param {string} asOfIso  cut-off (Sunday 18:00 IST); battles published after it are ignored
 */
function snapshot({ sourceDir, asOfIso, exclude = new Set() }) {
  const all = officialBattles(sourceDir, { exclude, until: asOfIso });
  const st = standings(all);
  const prevCut = previousCut(asOfIso);
  const prevBattles = prevCut ? all.filter((b) => b.uploaded_at && b.uploaded_at <= prevCut) : [];
  const prev = standings(prevBattles);
  const prevRank = Object.fromEntries(prev.rows.map((r) => [r.weapon, r.rank]));
  const moves = st.rows.map((r) => ({ weapon: r.weapon, rank: r.rank, prev_rank: prevBattles.length ? prevRank[r.weapon] : null, change: prevBattles.length ? prevRank[r.weapon] - r.rank : 0 }));
  const rise = moves.filter((m) => m.change > 0).sort((a, b) => b.change - a.change || a.rank - b.rank)[0] || null;
  const fall = moves.filter((m) => m.change < 0).sort((a, b) => a.change - b.change || b.rank - a.rank)[0] || null;
  const week = all.filter((b) => !prevCut || !b.uploaded_at || b.uploaded_at > prevCut);
  const wk = standings(week).rows.filter((r) => r.played > 0).sort((a, b) => b.wins - a.wins || (b.wins / b.played) - (a.wins / a.played) || a.rank - b.rank);
  const streak = st.rows.slice().sort((a, b) => b.streak - a.streak || a.rank - b.rank)[0];
  const longest = st.rows.slice().sort((a, b) => b.longest_streak - a.longest_streak || a.rank - b.rank)[0];
  const remainingSlots = load().manifest.slots.filter((s) => Date.parse(s.utc) > Date.parse(asOfIso));
  const left = {}; for (const s of remainingSlots) for (const w of s.fighters) left[w] = (left[w] || 0) + 1;
  const leader = st.rows[0];
  const outlook = st.rows.map((r) => ({ weapon: r.weapon, points: r.points, games_left: left[r.weapon] || 0, max_points: r.points + 3 * (left[r.weapon] || 0) }));
  const clinched = leader && outlook.every((o) => o.weapon === leader.weapon || o.max_points < leader.points);
  return {
    season: 2, as_of: asOfIso, prev_cut: prevCut, counted: all.length, scheduled: load().manifest.slots.length,
    missing_slots: load().manifest.slots.filter((s) => Date.parse(s.utc) <= Date.parse(asOfIso) && !all.find((b) => b.battle === s.battle)).map((s) => s.slot_id),
    standings: st.rows.map((r) => ({ rank: r.rank, weapon: r.weapon, played: r.played, wins: r.wins, losses: r.losses, draws: r.draws, points: r.points, record: r.record, streak: r.streak, longest_streak: r.longest_streak, median_ko_s: r.median_ko_s, form: r.form.slice(-5).join(''), tiebreak: r.tiebreak || null })),
    h2h: st.h2h, rise, fall,
    weapon_of_week: wk[0] ? { weapon: wk[0].weapon, wins: wk[0].wins, played: wk[0].played } : null,
    current_streak: streak && streak.streak > 0 ? { weapon: streak.weapon, wins: streak.streak } : null,
    longest_streak: longest && longest.longest_streak > 0 ? { weapon: longest.weapon, wins: longest.longest_streak } : null,
    remaining_battles: remainingSlots.length, outlook, leader: leader && leader.played ? leader.weapon : null, leader_clinched: !!(clinched && leader.played),
    battles: all.map((b) => ({ battle: b.battle, run_key: b.run_key, fighters: b.fighters, winner: b.winner, decision: b.decision, duration: b.duration, arena: b.arena, uploaded_at: b.uploaded_at })),
  };
}

/** Exhibition / community-pick / bracket records, kept apart from the official table. */
function specialRecords(sourceDir, opts = {}) {
  const runs = collectRuns(sourceDir, Object.assign({}, opts, { match: (rk) => /^pbs-(exh|cp|ko)-/.test(rk) })).filter((r) => r.published && r.result);
  return runs.map((r) => ({ run_key: r.run_key, kind: r.run_key.split('-')[1], job_id: r.job_id, fighters: r.plan.fighters, winner: r.result.winner, decision: r.result.decision, duration: r.result.duration }));
}

module.exports = {
  load, reload, slotFor, specialFor, isRosterPair, collectRuns, officialBattles, standings, lastMeeting,
  presentationForSlot, presentationForSpecial, bracketSeeds, bracketState, bracketPair, previousCut, snapshot, specialRecords,
  RULES_FILE, MANIFEST_FILE, CONFIG_FILE, START, END, OPENING_END,
};
