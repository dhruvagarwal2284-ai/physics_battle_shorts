// Weekly WEAPON LEADERBOARD: season standings, week-over-week change and packaging.
//
// Source data = battles that were actually published on YouTube: job folders
//   <source>/YYYY-MM-DD/<job_id>/  whose upload.json says status "uploaded" (with a video id),
// minus the video ids on the exclude list (service/leaderboard_exclude.json + the
// LEADERBOARD_EXCLUDE_VIDEO_IDS env list), e.g. a video that was deleted from the channel.
// The source folder is only READ. Snapshots are written to <OUTPUT_DIR>/leaderboards/<date>/.
//
// A "weapon" is a fighter base type (sword, bow, hammer, shield, ... any future fighter).
// Abilities and arenas are ignored on purpose: the standings rank weapons, not loadouts.
//
// Seasons (service/season.js): 4 weeks; the table counts COMPLETE ROUNDS only (each matchup
// contributes its first k published battles of the season), so every weapon has fought the
// same number of battles and met every rival equally often. Ranking: points (win 1, draw 1/2),
// then head-to-head among the tied weapons, then damage dealt minus taken, then KO wins, then
// name. A time-limit decision with a winner counts as a win/loss (the video showed "X WINS");
// only a time-limit decision without a winner is a draw.
'use strict';

const fs = require('fs');
const path = require('path');
const Season = require('./season');

const DMG = new Set(['HIT', 'CRITICAL_HIT']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IST_OFFSET_MS = 330 * 60 * 1000;
const RUN_KEY_RE = /^pbs-lb-(\d{4}-\d{2}-\d{2})$/;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const tryJson = (f) => { try { return readJson(f); } catch (_) { return null; } };
const round1 = (v) => Math.round(v * 10) / 10;
const istDate = (ms = Date.now()) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const snapshotId = (date) => `lb_${date.replace(/-/g, '')}`;
const dateOfId = (id) => { const m = /^lb_(\d{4})(\d{2})(\d{2})$/.exec(id || ''); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const shortDate = (iso) => { const d = String(iso || '').slice(0, 10); return DATE_RE.test(d) ? `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}` : ''; };

/** Exclude list: file (default service/leaderboard_exclude.json) + comma-separated env list. */
function loadExclude({ file = path.join(__dirname, 'leaderboard_exclude.json'), extra = '' } = {}) {
  const ids = new Set();
  const j = fs.existsSync(file) ? tryJson(file) : null;
  for (const v of (j && Array.isArray(j.video_ids) ? j.video_ids : [])) if (typeof v === 'string' && v.trim()) ids.add(v.trim());
  for (const v of String(extra || '').split(',')) if (v.trim()) ids.add(v.trim());
  return ids;
}

/**
 * Registered weapons (fighters): {name: {name, displayName, color}} from data/objects.json +
 * engine/objects (anything that is not a projectile). Unknown names found in the data are
 * still handled (generic display name + neutral colour).
 */
function weaponCatalog() {
  const defs = require('../data/objects.json');
  let objects = {};
  try { objects = require('../engine/objects'); } catch (_) { objects = {}; }
  const out = {};
  for (const [k, d] of Object.entries(defs)) {
    const o = objects[k];
    if (o && o.kind === 'projectile') continue;
    if (!d || !d.weapon) continue;
    out[k] = { name: k, displayName: d.displayName || k.toUpperCase(), color: /^#[0-9a-f]{6}$/i.test(d.color || '') ? d.color : '#f2f2f0' };
  }
  return out;
}
const weaponInfo = (catalog, name) => catalog[name] || { name, displayName: String(name).toUpperCase(), color: '#f2f2f0' };

/** Fighters of a published battle, from battle.json (plan.fighters), else the scenario id. */
function fightersOf(battle, result) {
  const plan = battle && (battle.plan || battle);
  if (plan && Array.isArray(plan.fighters) && plan.fighters.length === 2) return plan.fighters.map(String);
  const sid = (result && result.scenario_id) || (plan && plan.scenario_id) || '';
  const m = /^([a-z0-9]+)_vs_([a-z0-9]+)$/.exec(sid);
  return m ? [m[1], m[2]] : null;
}

/**
 * Every published battle in `sourceDir`, oldest first.
 * @returns {{battles: object[], skipped: {job_id, reason}[]}}
 */
function collectBattles(sourceDir, { exclude = new Set(), until = null } = {}) {
  const battles = [], skipped = [];
  let days = [];
  try { days = fs.readdirSync(sourceDir).filter((d) => DATE_RE.test(d)).sort(); } catch (_) { return { battles, skipped }; }
  for (const d of days) {
    let jobs = [];
    try { jobs = fs.readdirSync(path.join(sourceDir, d)).sort(); } catch (_) { continue; }
    for (const j of jobs) {
      const dir = path.join(sourceDir, d, j);
      const up = tryJson(path.join(dir, 'upload.json'));
      if (!up || up.status !== 'uploaded' || !up.video_id) continue;
      if (exclude.has(up.video_id)) { skipped.push({ job_id: j, video_id: up.video_id, reason: 'excluded video id' }); continue; }
      const uploadedAt = up.uploaded_at || up.updated_at || null;
      if (until && uploadedAt && uploadedAt > until) { skipped.push({ job_id: j, video_id: up.video_id, reason: 'uploaded after the snapshot cut-off' }); continue; }
      const result = tryJson(path.join(dir, 'result.json'));
      const battle = tryJson(path.join(dir, 'battle.json'));
      if (!result) { skipped.push({ job_id: j, video_id: up.video_id, reason: 'result.json missing' }); continue; }
      const fighters = fightersOf(battle, result);
      if (!fighters) { skipped.push({ job_id: j, video_id: up.video_id, reason: 'fighters unknown' }); continue; }
      if (fighters[0] === fighters[1]) { skipped.push({ job_id: j, video_id: up.video_id, reason: 'mirror match (same weapon on both sides)' }); continue; }
      let events = tryJson(path.join(dir, 'events.json'));
      if (events && !Array.isArray(events)) events = Array.isArray(events.events) ? events.events : null;
      battles.push({
        job_id: result.job_id || j, video_id: up.video_id, uploaded_at: uploadedAt, date: d, folder: `${d}/${j}`,
        fps: (battle && battle.render && Number(battle.render.fps)) || 60,
        scenario_id: result.scenario_id || null, arena: result.arena || null, fighters,
        winner: result.winner || null, decision: result.decision || null, duration: Number(result.duration) || null,
        hp: Object.fromEntries(fighters.map((f) => [f, Number(result[`${f}_hp`])])),
        damage_by: result.damage_by || {}, hits_by: result.hits_by || {},
        events: events ? events.filter((e) => DMG.has(e.type)).map((e) => ({ type: e.type, attacker: e.attacker, target: e.target, amount: Number(e.amount) || 0, frame: Number.isFinite(e.frame) ? e.frame : null })) : null,
      });
    }
  }
  battles.sort((a, b) => String(a.uploaded_at || a.date).localeCompare(String(b.uploaded_at || b.date)));
  return { battles, skipped };
}

/** Per-weapon statistics from the battle list. */
function aggregate(battles, catalog = weaponCatalog()) {
  const W = {};
  const get = (name) => (W[name] = W[name] || Object.assign({}, weaponInfo(catalog, name), {
    battles: 0, wins: 0, losses: 0, draws: 0, ko_wins: 0, time_wins: 0, damage: 0, hits: 0, crits: 0,
    best_hit: 0, best_hit_ref: null, fastest_ko: null, fastest_ko_ref: null, hp_left_in_wins: [], job_ids: [],
  }));
  for (const b of battles) {
    for (const f of b.fighters) {
      const w = get(f);
      const foe = b.fighters.find((x) => x !== f);
      w.battles += 1; w.job_ids.push(b.job_id);
      if (!b.winner) w.draws += 1;
      else if (b.winner === f) {
        w.wins += 1;
        if (b.decision === 'ko') {
          w.ko_wins += 1;
          if (b.duration != null && (w.fastest_ko == null || b.duration < w.fastest_ko)) { w.fastest_ko = b.duration; w.fastest_ko_ref = { job_id: b.job_id, vs: foe, date: b.date }; }
        } else w.time_wins += 1;
        if (Number.isFinite(b.hp[f])) w.hp_left_in_wins.push(b.hp[f]);
      } else w.losses += 1;
      w.damage += Number(b.damage_by[f]) || 0;
      if (b.events) {
        for (const e of b.events) {
          if (e.attacker !== f || !(e.amount > 0)) continue;
          w.hits += 1;
          if (e.type === 'CRITICAL_HIT') w.crits += 1;
          if (e.amount > w.best_hit) { w.best_hit = e.amount; w.best_hit_ref = { job_id: b.job_id, vs: foe, date: b.date, crit: e.type === 'CRITICAL_HIT' }; }
        }
      } else {
        w.hits += Number(b.hits_by[f]) || 0;
      }
    }
  }
  return Object.values(W).map((w) => Object.assign(w, {
    win_pct: w.battles ? round1((100 * w.wins) / w.battles) : 0,
    avg_damage: w.battles ? Math.round(w.damage / w.battles) : 0,
    avg_hp_left_in_wins: w.hp_left_in_wins.length ? Math.round(w.hp_left_in_wins.reduce((s, v) => s + v, 0) / w.hp_left_in_wins.length) : null,
  }));
}

/** Win % desc, then wins desc, then total damage desc, then name (stable, documented). */
function rankWeapons(stats) {
  const rows = stats.slice().sort((a, b) => (b.win_pct - a.win_pct) || (b.wins - a.wins) || (b.damage - a.damage) || a.name.localeCompare(b.name));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

/** Rank arrows + wins/battles added since the previous published snapshot (null = first week). */
function compareWithPrevious(rows, prev) {
  if (!prev || !Array.isArray(prev.standings)) {
    for (const r of rows) Object.assign(r, { change: null, prev_rank: null, wins_this_week: null, battles_this_week: null });
    return rows;
  }
  const before = Object.fromEntries(prev.standings.map((s) => [s.weapon, s]));
  for (const r of rows) {
    const p = before[r.name];
    if (!p) { Object.assign(r, { change: 'new', prev_rank: null, wins_this_week: r.wins, battles_this_week: r.battles }); continue; }
    Object.assign(r, {
      change: r.rank < p.rank ? 'up' : r.rank > p.rank ? 'down' : 'same', prev_rank: p.rank,
      wins_this_week: Math.max(0, r.wins - (p.wins || 0)), battles_this_week: Math.max(0, r.battles - (p.battles || 0)),
    });
  }
  return rows;
}

// ------------------------------------------------------------------ snapshots
const snapshotDir = (lbRoot, date) => path.join(lbRoot, date);

/** Snapshot folders, oldest first: [{date, id, dir, leaderboard, upload}] */
function listSnapshots(lbRoot) {
  let ds = [];
  try { ds = fs.readdirSync(lbRoot).filter((d) => DATE_RE.test(d)).sort(); } catch (_) { return []; }
  return ds.map((date) => {
    const dir = snapshotDir(lbRoot, date);
    return { date, id: snapshotId(date), dir, leaderboard: tryJson(path.join(dir, 'leaderboard.json')), upload: tryJson(path.join(dir, 'upload.json')) };
  });
}

/** The latest snapshot BEFORE `date` of season `seasonN` that was published on YouTube (the arrows' base). */
function previousPublished(lbRoot, date, seasonN = null) {
  const prev = listSnapshots(lbRoot).filter((s) => s.date < date && s.upload && s.upload.status === 'uploaded' && s.leaderboard
    && (seasonN == null || (s.leaderboard.season && s.leaderboard.season.n === seasonN)));
  return prev.length ? prev[prev.length - 1] : null;
}

/** Highlight cards (slides 2..n, and the three lines under the video table). */
function buildHighlights(rows) {
  const out = [];
  const best = (key, cmp) => rows.filter((r) => r[key] != null && r[key] !== 0).sort(cmp)[0] || null;
  const name = (w) => (w ? w.displayName : '');
  const vs = (ref) => (ref && ref.vs ? `VS ${String(ref.vs).toUpperCase()}` : '');
  const hit = best('best_hit', (a, b) => b.best_hit - a.best_hit || a.rank - b.rank);
  if (hit) out.push({ key: 'biggest_hit', label: 'BIGGEST HIT', weapon: hit.name, name: name(hit), color: hit.color, value: String(hit.best_hit), unit: 'DMG', detail: [vs(hit.best_hit_ref), shortDate(hit.best_hit_ref && hit.best_hit_ref.date), hit.best_hit_ref && hit.best_hit_ref.crit ? 'CRIT' : ''].filter(Boolean).join(' - ') });
  const ko = best('fastest_ko', (a, b) => a.fastest_ko - b.fastest_ko || a.rank - b.rank);
  if (ko) out.push({ key: 'fastest_ko', label: 'FASTEST KO', weapon: ko.name, name: name(ko), color: ko.color, value: ko.fastest_ko.toFixed(1), unit: 'SEC', detail: [vs(ko.fastest_ko_ref), shortDate(ko.fastest_ko_ref && ko.fastest_ko_ref.date)].filter(Boolean).join(' - ') });
  const dmg = best('damage', (a, b) => b.damage - a.damage || a.rank - b.rank);
  if (dmg) out.push({ key: 'most_damage', label: 'MOST DAMAGE', weapon: dmg.name, name: name(dmg), color: dmg.color, value: String(dmg.damage), unit: 'DMG', detail: `IN ${dmg.battles} ${dmg.battles === 1 ? 'BATTLE' : 'BATTLES'}` });
  const crit = best('crits', (a, b) => b.crits - a.crits || a.rank - b.rank);
  if (crit) out.push({ key: 'most_crits', label: 'MOST CRITS', weapon: crit.name, name: name(crit), color: crit.color, value: String(crit.crits), unit: crit.crits === 1 ? 'CRIT' : 'CRITS', detail: `IN ${crit.battles} ${crit.battles === 1 ? 'BATTLE' : 'BATTLES'}` });
  const hp = best('avg_hp_left_in_wins', (a, b) => b.avg_hp_left_in_wins - a.avg_hp_left_in_wins || a.rank - b.rank);
  if (hp) out.push({ key: 'cleanest_wins', label: 'CLEANEST WINS', weapon: hp.name, name: name(hp), color: hp.color, value: String(hp.avg_hp_left_in_wins), unit: 'HP LEFT', detail: `AVERAGE OVER ${hp.wins} ${hp.wins === 1 ? 'WIN' : 'WINS'}` });
  const climb = rows.filter((r) => r.change === 'up').sort((a, b) => (b.prev_rank - b.rank) - (a.prev_rank - a.rank) || a.rank - b.rank)[0];
  if (climb) out.push({ key: 'climber', label: 'BIGGEST CLIMB', weapon: climb.name, name: name(climb), color: climb.color, value: `#${climb.rank}`, unit: `UP ${climb.prev_rank - climb.rank}`, detail: `FROM #${climb.prev_rank} - +${climb.wins_this_week} ${climb.wins_this_week === 1 ? 'WIN' : 'WINS'} THIS WEEK` });
  // Variety: at most 2 cards per weapon (in this priority order); every card stays true.
  const order = ['biggest_hit', 'climber', 'fastest_ko', 'most_damage', 'most_crits', 'cleanest_wins'];
  out.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const per = {};
  return out.filter((h) => (per[h.weapon] = (per[h.weapon] || 0) + 1) <= 2);
}

/** The season's biggest weapon hit (counted battles) with its video frame: the Short opens on it. */
function replayPick(counted) {
  let best = null;
  for (const b of counted) {
    for (const e of b.events || []) {
      if (!(e.amount > 0) || e.frame == null) continue;
      if (!best || e.amount > best.amount) {
        best = { folder: b.folder, job_id: b.job_id, date: b.date, fps: b.fps, frame: e.frame, t: +(e.frame / b.fps).toFixed(3),
          attacker: e.attacker, target: e.target, amount: e.amount, crit: e.type === 'CRITICAL_HIT' };
      }
    }
  }
  return best;
}

/**
 * Build the leaderboard data for one snapshot date. Pure data, no rendering (the only write
 * is the season roster, frozen on first use; see service/season.js).
 * @param o.sourceDir    battle output folder (read only)
 * @param o.lbRoot       <OUTPUT_DIR>/leaderboards (previous snapshots, season rosters)
 * @param o.date         YYYY-MM-DD (the Sunday of the post, India date)
 * @param o.exclude      Set of YouTube video ids to leave out
 * @param o.until        ISO time cut-off for uploads (default now; never later than that Sunday 18:00 IST)
 * @param o.seasonStart  season 1 start (YYYY-MM-DD, a Sunday)
 * @param o.registered   matchups [{scenario_id, fighters}] for a new season's roster (default: the registry)
 */
function buildLeaderboard({ sourceDir, lbRoot, date, exclude = new Set(), until = new Date().toISOString(), catalog = weaponCatalog(), seasonStart = Season.DEFAULT_START, registered = null }) {
  const clock = Season.seasonClock(seasonStart);
  const snap = clock.forSnapshot(date, until);
  const { battles, skipped } = collectBattles(sourceDir, { exclude, until: snap.cutoff });
  const startMs = snap.start ? Date.parse(snap.start) : Infinity;
  const inSeason = battles.filter((b) => Date.parse(b.uploaded_at || `${b.date}${Season.CUT}`) > startMs);
  const roster = snap.n ? Season.seasonRoster({ lbRoot, n: snap.n, registered: registered || Season.registeredMatchups(), clock }) : [];
  const R = Season.splitRounds(inSeason, roster);
  for (const b of R.offRoster) skipped.push({ job_id: b.job_id, video_id: b.video_id, reason: "matchup not on this season's roster (joins next season)" });
  const { rows, h2h } = Season.seasonStandings(R.counted, (list) => aggregate(list, catalog));
  const prev = snap.n ? previousPublished(lbRoot, date, snap.n) : null;
  compareWithPrevious(rows, prev && prev.leaderboard);
  const titles = snap.n ? Season.hallOfChampions(lbRoot, snap.n) : {};
  const defending = snap.n ? Season.defendingChampion(lbRoot, snap.n) : null;
  const champion = snap.finale && R.rounds >= 1 && rows.length ? rows[0].name : null;
  const rosterWeapons = [...new Set(roster.flatMap((m) => m.fighters))].sort();
  const unranked = rosterWeapons.filter((w) => !rows.some((r) => r.name === w)).map((w) => { const i = weaponInfo(catalog, w); return { weapon: w, displayName: i.displayName, color: i.color, battles: 0 }; });
  const standings = rows.map((r) => ({
    rank: r.rank, weapon: r.name, displayName: r.displayName, color: r.color,
    battles: r.battles, wins: r.wins, losses: r.losses, draws: r.draws, win_pct: r.win_pct, points: r.points,
    ko_wins: r.ko_wins, time_wins: r.time_wins, damage: r.damage, damage_taken: r.damage_taken, diff: r.diff, avg_damage: r.avg_damage, hits: r.hits,
    best_hit: r.best_hit, best_hit_ref: r.best_hit_ref, crits: r.crits,
    fastest_ko: r.fastest_ko, fastest_ko_ref: r.fastest_ko_ref, avg_hp_left_in_wins: r.avg_hp_left_in_wins,
    h2h_points: r.h2h_points != null ? r.h2h_points : null,
    titles: titles[r.name] || 0, defending: r.name === defending, champion: r.name === champion,
    change: r.change, prev_rank: r.prev_rank, wins_this_week: r.wins_this_week, battles_this_week: r.battles_this_week,
  }));
  const slim = (b) => ({ job_id: b.job_id, video_id: b.video_id, uploaded_at: b.uploaded_at, scenario_id: b.scenario_id, winner: b.winner, decision: b.decision, duration: b.duration });
  return {
    id: snapshotId(date), date, week: snap.week, generated_at: new Date().toISOString(), cutoff: snap.cutoff,
    season: {
      n: snap.n, week: snap.week, weeks: Season.WEEKS, finale: !!snap.finale, start: snap.start, end: snap.end, cutoff: snap.cutoff,
      rounds: R.rounds, battles_per_weapon: standings.length ? standings[0].battles : 0, weapons: rosterWeapons.length,
      next_round: R.nextRound, pending: R.pending.length, champion, defending_champion: defending,
      roster: roster.map((m) => m.scenario_id),
    },
    ranking_rule: 'complete rounds only (every weapon fought every rival equally often); points (win 1, draw 1/2), then head-to-head among the tied weapons, then damage dealt minus taken, then KO wins, then name',
    total_battles: R.counted.length,
    previous: prev ? { id: prev.id, date: prev.date, week: prev.leaderboard.week || null, total_battles: prev.leaderboard.total_battles || null } : null,
    battles_this_week: prev && prev.leaderboard ? Math.max(0, R.counted.length - (prev.leaderboard.total_battles || 0)) : null,
    standings, unranked,
    h2h: { weapons: standings.map((s) => s.weapon), cells: h2h },
    hall: titles,
    highlights: buildHighlights(rows),
    replay: replayPick(R.counted),
    battles: R.counted.map(slim),
    pending: R.pending.map(slim),
    skipped,
  };
}

// ------------------------------------------------------------------ packaging (honest, genre-native)
// Same genre set as the battle Shorts (docs/SEO.md), with #leaderboard in front.
const HASHTAGS = ['#leaderboard', '#satisfying', '#animation', '#fantasy', '#physics'];
function buildLeaderboardPackaging(lb) {
  const S = lb.season || { n: 0, week: lb.week, rounds: 0, weapons: 0 };
  const title = S.finale ? `Weapon Leaderboard 🏆 Season ${S.n} Finale` : `Weapon Leaderboard 🏆 Season ${S.n} · Week ${S.week}`;
  const times = S.rounds === 1 ? 'once' : `${S.rounds} times`;
  const format = `${S.weapons || lb.standings.length} weapons. Every weapon has fought every other weapon ${times} this season.`;
  // One-tap emoji vote (like the battle Shorts): the weapons' emojis, in table order.
  const { EMOJI } = require('./packaging');
  const emojis = lb.standings.map((s) => EMOJI[s.weapon]).filter(Boolean).join(' ');
  const vote = emojis ? `Vote with an emoji ${emojis} 👇` : 'Comment your pick 👇';
  const prompt = S.finale ? `Who takes Season ${S.n + 1}? ${vote}` : `Who wins Season ${S.n}? ${vote}`;
  const description = [title, format, prompt, '', HASHTAGS.join(' ')].join('\n');
  const caption = [title, `${format} Swipe for head-to-head ➡️`, prompt, '', HASHTAGS.join(' ')].join('\n');
  const tags = [...new Set(['weapon leaderboard', 'weapon tier list', 'who would win', 'weapon battle', 'season', 'satisfying', 'animation', 'shorts', ...lb.standings.map((s) => s.weapon)])];
  return { title, description, tags, hashtags: HASHTAGS, instagram_caption: caption };
}

/** Honesty gate (same overclaim rules as the battle Shorts). Returns problems (empty = fine). */
function leaderboardPackagingProblems(pkg) {
  const { OVERCLAIMS } = require('./packaging');
  const p = [];
  const text = `${pkg.title}\n${pkg.description}\n${pkg.tags.join(',')}\n${pkg.instagram_caption}`;
  if (OVERCLAIMS.test(text)) p.push('claims more than the engine does (real physics / unscripted)');
  if (pkg.title.length > 60) p.push('title over 60 chars');
  if (pkg.instagram_caption.length > 2200) p.push('Instagram caption over 2200 chars');
  if ((pkg.instagram_caption.match(/#\w+/g) || []).length > 5) p.push('more than 5 hashtags');
  return p;
}

function buildLeaderboardMetadata(lb, { createdAt = new Date().toISOString() } = {}) {
  const pkg = buildLeaderboardPackaging(lb);
  return {
    id: lb.id, kind: 'weapon_leaderboard', week: lb.week, season: lb.season ? lb.season.n : null, finale: !!(lb.season && lb.season.finale), date: lb.date,
    title: pkg.title, description: pkg.description, tags: pkg.tags,
    category_id: '24', privacy_status: 'private', made_for_kids: false,
    instagram: { caption: pkg.instagram_caption, type: 'carousel' },
    packaging: { hashtags: pkg.hashtags, problems: leaderboardPackagingProblems(pkg) },
    created_at: createdAt,
  };
}

/** run_key 'pbs-lb-YYYY-MM-DD' -> date; anything else -> today's India date. */
function dateForRunKey(runKey, now = Date.now()) {
  const m = RUN_KEY_RE.exec(runKey || '');
  return m ? m[1] : istDate(now);
}

module.exports = {
  loadExclude, weaponCatalog, collectBattles, aggregate, rankWeapons, compareWithPrevious, buildHighlights,
  listSnapshots, previousPublished, replayPick, buildLeaderboard, buildLeaderboardPackaging, leaderboardPackagingProblems,
  buildLeaderboardMetadata, dateForRunKey, istDate, snapshotId, dateOfId, shortDate, RUN_KEY_RE, HASHTAGS,
};
