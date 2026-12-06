// Seasons for the weapon leaderboard (docs/LEADERBOARD.md).
//
//   season   4 weeks. Boundaries are Sunday 18:00 IST (12:30 UTC), the weekly leaderboard
//            slot. Season 1 starts at LEADERBOARD_SEASON_START (a Sunday; default 2026-11-01).
//            Week 4's post is the finale; the table then resets.
//   roster   the matchups registered when the season is first used, frozen in
//            <lbRoot>/seasons/season_<n>.json. A weapon added mid-season joins next season.
//   round    every roster matchup published once. The table counts COMPLETE rounds only:
//            each matchup contributes its first k published battles of the season (k = the
//            number of complete rounds), so every weapon has fought the same number of
//            battles AND met every rival equally often. Later battles are "pending".
//   champion #1 of a published (uploaded) finale snapshot; it wears a crown in its battles
//            during the next season and adds a title to the Hall of Champions.
//
// Everything here is read-only on the battle folders; the only file written is the roster.
'use strict';

const fs = require('fs');
const path = require('path');

const DAY = 86400000;
const WEEK = 7 * DAY;
const WEEKS = 4;
const SEASON_MS = WEEKS * WEEK;
const CUT = 'T12:30:00.000Z'; // Sunday 18:00 IST
const DEFAULT_START = '2026-11-01';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OPENING_MS = WEEK;                     // opening week: the season's first 7 days
const OPENING_BACKDROP = 'season_opening';

// Seasons that leave the 4-week Sunday grid (keyed by the Season 1 anchor they extend). Season 2
// runs Fri 11 Dec 2026 18:00 IST to Sun 10 Jan 2027 18:00 IST (its 29 Nov start was voided and the
// 4 Dec restart never posted: docs/SEASON_2_RULES.md); its weeks end on the listed Sundays (week 1 =
// 9 days), so a Sunday that is not a week end (13 Dec) has no leaderboard. The gap 29 Nov 18:00 - 11 Dec 18:00
// belongs to season 2 for seasonAt() but lies before its start, so nothing in it counts. Seasons
// after the last explicit one continue on the 4-week grid from its end.
const EXPLICIT_SEASONS = {
  '2026-11-01': [
    { n: 2, start: '2026-12-11T12:30:00.000Z', end: '2027-01-10T12:30:00.000Z',
      weekEnds: ['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10'] },
  ],
};

/** Season calendar anchored at `start` (YYYY-MM-DD, a Sunday). */
function seasonClock(start = DEFAULT_START) {
  if (!DATE_RE.test(String(start))) throw new Error(`season start must be YYYY-MM-DD, got "${start}"`);
  const t0 = Date.parse(start + CUT);
  if (!Number.isFinite(t0) || new Date(t0).getUTCDay() !== 0) throw new Error(`season start ${start} must be a Sunday`);
  const explicit = EXPLICIT_SEASONS[start] || [];
  const ex = (n) => explicit.find((e) => e.n === n) || null;
  const lastEx = explicit.length ? explicit[explicit.length - 1] : null;
  const startOf = (n) => {
    const e = ex(n);
    if (e) return Date.parse(e.start);
    if (lastEx && n > lastEx.n) return Date.parse(lastEx.end) + (n - lastEx.n - 1) * SEASON_MS;
    return t0 + (n - 1) * SEASON_MS;
  };
  const endOf = (n) => { const e = ex(n); return e ? Date.parse(e.end) : startOf(n) + SEASON_MS; };
  const weeksOf = (n) => { const e = ex(n); return e ? e.weekEnds.length : WEEKS; };
  const iso = (ms) => new Date(ms).toISOString();
  /** Season containing the instant `ms` (end inclusive); 0 = before season 1. */
  const seasonAt = (ms) => {
    if (ms <= t0) return 0;
    let n = 1;
    while (endOf(n) < ms) n++;
    return n;
  };
  function info(n) { return { n, start: iso(startOf(n)), end: iso(endOf(n)), weeks: weeksOf(n) }; }
  /**
   * The snapshot for `date` (the Sunday of the post, India date): its season, week 1..weeks and
   * the cut-off (that Sunday 18:00 IST, or `until` if earlier). Season 0 = pre-season. `due` is
   * false when that Sunday has no leaderboard (week 0: before the season's first week end).
   */
  function forSnapshot(date, until = null) {
    if (!DATE_RE.test(String(date))) throw new Error(`snapshot date must be YYYY-MM-DD, got "${date}"`);
    const sunday = Date.parse(date + CUT);
    const cut = until != null && Number.isFinite(Date.parse(until)) ? Math.min(sunday, Date.parse(until)) : sunday;
    const n = seasonAt(sunday);
    if (n === 0) return { n: 0, week: 0, finale: false, due: false, cutoff: iso(cut), start: null, end: iso(t0), weeks: WEEKS };
    const e = ex(n);
    const week = e ? e.weekEnds.indexOf(date) + 1 : Math.min(WEEKS, Math.max(1, Math.ceil((sunday - startOf(n)) / WEEK)));
    return Object.assign(info(n), { week, finale: week > 0 && week === weeksOf(n), due: week > 0, cutoff: iso(cut) });
  }
  return { start, t0, seasonAt, startOf, endOf, info, forSnapshot, iso };
}

const pairKey = (fighters) => fighters.slice().sort().join('|');

// ------------------------------------------------------------------ roster
const rosterFile = (lbRoot, n) => path.join(lbRoot, 'seasons', `season_${n}.json`);

/**
 * The season's frozen roster ([{scenario_id, fighters}]). Created from `registered` on first
 * use (when lbRoot is writable); afterwards always read back, so later registry changes wait
 * for the next season.
 */
function seasonRoster({ lbRoot, n, registered, clock, now = new Date().toISOString() }) {
  if (!n) return registered.slice();
  const f = rosterFile(lbRoot, n);
  try {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (Array.isArray(s.roster) && s.roster.length) return s.roster;
  } catch (_) { /* not frozen yet */ }
  const roster = registered.filter((m) => m.fighters && m.fighters.length === 2 && m.fighters[0] !== m.fighters[1])
    .map((m) => ({ scenario_id: m.scenario_id, fighters: m.fighters.slice() }))
    .sort((a, b) => a.scenario_id.localeCompare(b.scenario_id));
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.assign({ season: n }, clock ? clock.info(n) : {}, { roster, frozen_at: now }), null, 2) + '\n');
    fs.renameSync(tmp, f);
  } catch (_) { /* read-only root (preview): use it unfrozen */ }
  return roster;
}

/** Registered matchups from the registry (scenario id + its two fighters); exhibition-only ones never join a roster. */
function registeredMatchups() {
  return require('./registry').listScenarios().filter((s) => !s.exhibition_only).map((s) => ({ scenario_id: s.scenario_id, fighters: s.fighters.slice() }));
}

// ------------------------------------------------------------------ rounds
/**
 * Split a season's published battles (oldest first) into complete rounds.
 * @returns {{rounds, counted, pending, offRoster, perMatchup: [{scenario_id, fighters, published, counted}], nextRound: {fought, of}}}
 */
function splitRounds(battles, roster) {
  const lists = new Map(roster.map((m) => [pairKey(m.fighters), []]));
  const offRoster = [];
  for (const b of battles) {
    const l = lists.get(pairKey(b.fighters));
    if (l) l.push(b); else offRoster.push(b);
  }
  const rounds = roster.length ? Math.min(...[...lists.values()].map((l) => l.length)) : 0;
  const order = (a, b) => String(a.uploaded_at || a.date).localeCompare(String(b.uploaded_at || b.date));
  const counted = [], pending = [];
  for (const l of lists.values()) { counted.push(...l.slice(0, rounds)); pending.push(...l.slice(rounds)); }
  counted.sort(order); pending.sort(order);
  const perMatchup = roster.map((m) => { const l = lists.get(pairKey(m.fighters)); return { scenario_id: m.scenario_id, fighters: m.fighters, published: l.length, counted: rounds }; });
  return { rounds, counted, pending, offRoster, perMatchup, nextRound: { fought: perMatchup.filter((p) => p.published > rounds).length, of: roster.length } };
}

// ------------------------------------------------------------------ standings
/**
 * Season standings from the counted battles (every weapon has the same schedule).
 * rows: aggregate() rows + points, damage_taken, diff, h2h. Rank: points (win = 1, draw = 1/2),
 * then head-to-head points among the tied weapons, then damage difference, then KO wins, then name.
 */
function seasonStandings(counted, aggregateFn) {
  const rows = aggregateFn(counted);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  const h2h = {};
  const cell = (a, b) => ((h2h[a] = h2h[a] || {})[b] = (h2h[a] || {})[b] || { w: 0, l: 0, d: 0 });
  for (const r of rows) Object.assign(r, { damage_taken: 0, points: 0 });
  for (const b of counted) {
    const [x, y] = b.fighters;
    if (by[x]) by[x].damage_taken += Number(b.damage_by[y]) || 0;
    if (by[y]) by[y].damage_taken += Number(b.damage_by[x]) || 0;
    if (!b.winner) { cell(x, y).d++; cell(y, x).d++; } else { const loser = b.winner === x ? y : x; cell(b.winner, loser).w++; cell(loser, b.winner).l++; }
  }
  for (const r of rows) Object.assign(r, { points: r.wins + 0.5 * r.draws, diff: r.damage - r.damage_taken });
  const miniPoints = (name, group) => group.reduce((s, o) => { const c = (h2h[name] || {})[o]; return s + (c ? c.w + 0.5 * c.d : 0); }, 0);
  const tail = (a, b) => (b.diff - a.diff) || (b.ko_wins - a.ko_wins) || a.name.localeCompare(b.name);
  const sorted = rows.slice().sort((a, b) => (b.points - a.points) || tail(a, b));
  const out = [];
  for (let i = 0; i < sorted.length;) {
    let j = i; while (j < sorted.length && sorted[j].points === sorted[i].points) j++;
    const group = sorted.slice(i, j);
    if (group.length > 1) {
      const names = group.map((g) => g.name);
      for (const g of group) g.h2h_points = miniPoints(g.name, names.filter((n) => n !== g.name));
      group.sort((a, b) => (b.h2h_points - a.h2h_points) || tail(a, b));
    }
    out.push(...group); i = j;
  }
  out.forEach((r, i) => { r.rank = i + 1; });
  return { rows: out, h2h };
}

// ------------------------------------------------------------------ champions
/** Published finale snapshots, oldest first: [{season, champion, date}] (from <lbRoot>/<date>/). */
function publishedFinales(lbRoot) {
  let ds = [];
  try { ds = fs.readdirSync(lbRoot).filter((d) => DATE_RE.test(d)).sort(); } catch (_) { return []; }
  const out = [];
  for (const d of ds) {
    let lb = null, up = null;
    try { lb = JSON.parse(fs.readFileSync(path.join(lbRoot, d, 'leaderboard.json'), 'utf8')); } catch (_) { continue; }
    try { up = JSON.parse(fs.readFileSync(path.join(lbRoot, d, 'upload.json'), 'utf8')); } catch (_) { continue; }
    const s = lb && lb.season;
    if (!s || !s.finale || !s.champion || !up || up.status !== 'uploaded') continue;
    out.push({ season: s.n, champion: s.champion, date: d });
  }
  // one champion per season (a re-run finale can't add a second title)
  const seen = new Set();
  return out.filter((f) => (seen.has(f.season) ? false : (seen.add(f.season), true)));
}

/** Titles per weapon from finales of seasons before `n`. */
function hallOfChampions(lbRoot, n) {
  const titles = {};
  for (const f of publishedFinales(lbRoot)) if (f.season < n) titles[f.champion] = (titles[f.champion] || 0) + 1;
  return titles;
}

/** The champion defending a title during season `n` (#1 of season n-1's published finale), or null. */
function defendingChampion(lbRoot, n) {
  const f = publishedFinales(lbRoot).filter((x) => x.season === n - 1);
  return f.length ? f[f.length - 1].champion : null;
}

// ------------------------------------------------------------------ rotation + job presentation
/**
 * Published battles per roster matchup in the season running at `nowIso`, for the rotation.
 * @returns {{season, counts: {scenario_id: n}, roster} | null}  null before season 1
 */
function seasonCounts({ sourceDir, lbRoot, exclude = new Set(), clock, registered, nowIso = new Date().toISOString() }) {
  const n = clock.seasonAt(Date.parse(nowIso));
  if (!n) return null;
  const roster = seasonRoster({ lbRoot, n, registered, clock, now: nowIso });
  const { collectBattles } = require('./leaderboard');
  const start = clock.startOf(n);
  const battles = collectBattles(sourceDir, { exclude, until: nowIso }).battles.filter((b) => Date.parse(b.uploaded_at || b.date + CUT) > start);
  const counts = Object.fromEntries(roster.map((m) => [m.scenario_id, 0]));
  const keyToId = new Map(roster.map((m) => [pairKey(m.fighters), m.scenario_id]));
  for (const b of battles) { const id = keyToId.get(pairKey(b.fighters)); if (id) counts[id]++; }
  return { season: n, counts, roster };
}

/**
 * Per-job presentation extras (stored in battle.json): the season the battle counts for (drawn
 * as the "S<n>" tag under the stats) and the defending champion's crown. `season` is null when
 * the matchup is not on that season's frozen roster (it will not count in the table).
 * During a season's opening week (its first 7 days) every battle also gets the
 * `season_opening` backdrop (engine/backdrops.js), overriding the arena's own one.
 */
function presentationFor({ lbRoot, clock, plan, fighters, nowIso = new Date().toISOString() }) {
  const nowMs = Date.parse(nowIso);
  const n = clock.seasonAt(nowMs);
  const opening = n > 0 && nowMs <= clock.startOf(n) + OPENING_MS;
  const champ = n ? defendingChampion(lbRoot, n) : null;
  const fs2 = fighters || (plan && plan.fighters) || [];
  let onRoster = true;
  if (n) {
    try {
      const r = JSON.parse(fs.readFileSync(rosterFile(lbRoot, n), 'utf8')).roster;
      if (Array.isArray(r) && r.length) onRoster = r.some((m) => pairKey(m.fighters) === pairKey(fs2));
    } catch (_) { /* roster not frozen yet: every registered matchup joins it */ }
  }
  const out = { season: n && onRoster ? n : null, crown: champ && fs2.includes(champ) ? champ : null };
  // Season 2 onwards (docs/SEASON_2_RULES.md): only manifest slots count (service/season2.js
  // decides their presentation), so any other battle gets no season tag; the opening backdrop is
  // used on the open arena only (D5). Season 1 keeps its original behaviour.
  if (n >= 2) {
    out.season = null;
    if (opening && plan && plan.arena === 'open') out.backdrop = OPENING_BACKDROP;
    return out;
  }
  if (opening) out.backdrop = OPENING_BACKDROP;
  return out;
}

module.exports = {
  seasonClock, seasonRoster, registeredMatchups, splitRounds, seasonStandings, publishedFinales, hallOfChampions,
  defendingChampion, seasonCounts, presentationFor, pairKey, rosterFile, WEEKS, CUT, DEFAULT_START,
  OPENING_MS, OPENING_BACKDROP,
};
