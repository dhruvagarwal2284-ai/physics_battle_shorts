// Season 2 weekly leaderboard (docs/LEADERBOARD.md, "Season 2"): built from the official Season 2
// table in service/season2.js (snapshot({sourceDir, asOfIso}) + bracketState()), never from
// typed-in numbers. One animated 1080x1920 video for YouTube Shorts AND Instagram Reels (the
// Instagram post is a Reel through service/instagram.js publishReel, not the Season 1 carousel).
//
// Season 1 snapshots keep using service/leaderboard.js unchanged; service/leaderboard_worker.js
// sends a snapshot here only when its date falls in season >= 2 (useSeason2()).
//
// Snapshot folder (<OUTPUT_DIR>/leaderboards/<date>/): request.json, status.json, leaderboard.json
// (kind 'season2': standings + cards + bracket + replay pick), snapshot.json (the raw
// season2.snapshot() archive), metadata.json (instagram.type 'reel'), video.mp4, thumbnail.png,
// qa.json, upload.json, instagram.json. No slides.
'use strict';

const fs = require('fs');
const path = require('path');
const Season = require('./season');
const S2 = require('./season2');
const L = require('./leaderboard');

const DMG = new Set(['HIT', 'CRITICAL_HIT']);
const WEEK_MS = 7 * 864e5;
const NAME = (w) => String(w || '').toUpperCase();
const tryJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** '2026-12-24T20:00:00+05:30' -> 'DEC 24' (the IST date written in the rules). */
const istDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : ''; };

/** True when the snapshot for `date` belongs to season 2 or later (the Reel path). */
function useSeason2(date, seasonStart = Season.DEFAULT_START, until = null) {
  try { return Season.seasonClock(seasonStart || Season.DEFAULT_START).forSnapshot(date, until).n >= 2; } catch (_) { return false; }
}

/** The season's biggest counted hit with its video frame (official battles only), or null. */
function replayPickS2(sourceDir, { exclude = new Set(), until = null } = {}) {
  let best = null;
  const runs = S2.collectRuns(sourceDir, { exclude, until }).filter((r) => r.published && r.result && S2.isRosterPair(r.plan.fighters));
  for (const r of runs.sort((a, b) => String(a.folder).localeCompare(String(b.folder)))) {
    let ev = tryJson(path.join(r.dir, 'events.json'));
    if (ev && !Array.isArray(ev)) ev = Array.isArray(ev.events) ? ev.events : null;
    if (!ev) continue;
    const b = tryJson(path.join(r.dir, 'battle.json')) || {};
    const fps = (b.render && Number(b.render.fps)) || 60;
    for (const e of ev) {
      if (!DMG.has(e.type) || !(Number(e.amount) > 0) || !Number.isFinite(e.frame)) continue;
      if (!best || Number(e.amount) > best.amount) {
        best = { folder: r.folder, job_id: r.job_id, run_key: r.run_key, fps, frame: e.frame, t: +(e.frame / fps).toFixed(3),
          attacker: e.attacker, target: e.target, amount: Number(e.amount), crit: e.type === 'CRITICAL_HIT' };
      }
    }
  }
  return best;
}

/** Knockout bracket for the graphic: seeds, the three matches (pair, winner, date), champion. */
function buildBracket({ sourceDir, asOfIso = null, exclude = new Set(), catalog = L.weaponCatalog() }) {
  const st = S2.bracketState(sourceDir, { exclude, until: asOfIso });
  const rules = S2.load().rules.bracket;
  const when = Object.fromEntries(rules.matches.map((m) => [m.id, m.ist]));
  const info = (w) => (w ? Object.assign({ weapon: w }, (({ displayName, color }) => ({ displayName, color }))(catalog[w] || { displayName: NAME(w), color: '#f2f2f0' })) : null);
  const seedOf = (w) => st.seeding.seeds.indexOf(w) + 1;
  const seeded = st.seeding.counted > 0;
  const match = (id, label, pair, res) => {
    const fighters = res ? res.fighters : pair;
    const a = fighters ? info(fighters[0]) : null, b = fighters ? info(fighters[1]) : null;
    if (a) a.seed = seedOf(a.weapon) || null;
    if (b) b.seed = seedOf(b.weapon) || null;
    // the higher seed is listed first
    const ordered = a && b && a.seed && b.seed && b.seed < a.seed ? [b, a] : [a, b];
    return { id, label, date_text: istDay(when[id]), ist: when[id] || null, a: ordered[0], b: ordered[1], winner: res ? res.winner : null, played: !!res, job_id: res ? res.job_id : null };
  };
  const sf1 = match('sf1', 'SEMIFINAL 1', seeded ? st.seeding.matches.sf1 : null, st.sf1);
  const sf2 = match('sf2', 'SEMIFINAL 2', seeded ? st.seeding.matches.sf2 : null, st.sf2);
  const fin = match('final', 'FINAL', st.final_pair, st.final);
  return {
    seeds: seeded ? st.seeding.seeds.map((w, i) => Object.assign(info(w), { seed: i + 1 })) : [],
    seeded, counted: st.seeding.counted, through_battle: st.seeding.through_battle,
    // seeds freeze with rules.bracket.seed_through_battle; before that they are a projection
    projected: st.seeding.through_battle < rules.seed_through_battle,
    matches: { sf1, sf2, final: fin }, champion: st.champion ? info(st.champion) : null,
  };
}

/** Weekly W-L per weapon (battles uploaded after the previous week's cut; week 1 = all). */
function weekRecords(snap) {
  const prevCut = snap.prev_cut !== undefined ? (snap.prev_cut ? Date.parse(snap.prev_cut) : -Infinity) : Date.parse(snap.as_of) - WEEK_MS;
  const out = {};
  for (const b of snap.battles || []) {
    if (b.uploaded_at && Date.parse(b.uploaded_at) <= prevCut) continue;
    for (const f of b.fighters) {
      const r = (out[f] = out[f] || { wins: 0, losses: 0, played: 0 });
      r.played++;
      if (b.winner === f) r.wins++; else if (b.winner) r.losses++;
    }
  }
  return out;
}

/** The story beats under the table, in order (all from real records; absent facts = no card). */
function buildCards({ snap, standings, week, finale, bracket, catalog }) {
  const info = (w) => catalog[w] || { displayName: NAME(w), color: '#f2f2f0' };
  const byW = Object.fromEntries(standings.map((s) => [s.weapon, s]));
  const wk = weekRecords(snap);
  const cards = [];
  const leader = standings[0];
  if (finale) {
    if (leader && leader.played) cards.push({ key: 'regular_no1', label: 'REGULAR-SEASON NO. 1', weapon: leader.weapon, color: leader.color, value: `${leader.displayName} ${leader.points} PTS`, detail: `${leader.record} IN ${leader.played} BATTLES - TOP SEED` });
    return cards;
  }
  if (snap.rise) {
    const w = snap.rise.weapon, r = wk[w] || { wins: 0, losses: 0 };
    cards.push({ key: 'rise', label: 'BIGGEST RISE THIS WEEK', weapon: w, color: info(w).color, value: `${info(w).displayName} CLIMBS TO #${snap.rise.rank}`, detail: `UP FROM #${snap.rise.prev_rank} - ${r.wins}-${r.losses} THIS WEEK` });
  }
  if (snap.fall) {
    const w = snap.fall.weapon, r = wk[w] || { wins: 0, losses: 0 };
    cards.push({ key: 'fall', label: 'BIGGEST FALL THIS WEEK', weapon: w, color: info(w).color, value: `${info(w).displayName} DROPS TO #${snap.fall.rank}`, detail: `DOWN FROM #${snap.fall.prev_rank} - ${r.wins}-${r.losses} THIS WEEK` });
  }
  const cur = snap.current_streak, lon = snap.longest_streak;
  if (cur && cur.wins >= 2) {
    const best = lon && (lon.wins > cur.wins || (lon.wins === cur.wins && lon.weapon !== cur.weapon)) ? `SEASON BEST: ${info(lon.weapon).displayName} ${lon.wins} IN A ROW` : 'LONGEST STREAK OF THE SEASON';
    cards.push({ key: 'streak', label: 'HOTTEST STREAK', weapon: cur.weapon, color: info(cur.weapon).color, value: `${info(cur.weapon).displayName} ${cur.wins} WINS IN A ROW`, detail: best });
  } else if (lon && lon.wins >= 2) {
    cards.push({ key: 'streak', label: 'LONGEST WIN STREAK', weapon: lon.weapon, color: info(lon.weapon).color, value: `${info(lon.weapon).displayName} ${lon.wins} WINS IN A ROW`, detail: 'SEASON BEST SO FAR' });
  }
  if (snap.weapon_of_week) {
    const w = snap.weapon_of_week.weapon, r = wk[w] || { wins: snap.weapon_of_week.wins, losses: snap.weapon_of_week.played - snap.weapon_of_week.wins };
    const pts = r.wins * S2.load().rules.scoring.win;
    cards.push({ key: 'weapon_of_week', label: 'WEAPON OF THE WEEK', weapon: w, color: info(w).color, value: `${info(w).displayName} ${r.wins}-${r.losses} THIS WEEK`, detail: `+${pts} ${pts === 1 ? 'POINT' : 'POINTS'}${byW[w] ? ` - NOW #${byW[w].rank}` : ''}` });
  }
  // outlook / remaining battles
  if (leader && leader.played) {
    const left = snap.remaining_battles;
    const chasers = (snap.outlook || []).filter((o) => o.weapon !== leader.weapon && o.max_points >= leader.points).length;
    const second = standings[1];
    const gap = second ? leader.points - second.points : leader.points;
    let value, detail;
    if (snap.leader_clinched) { value = `${leader.displayName} CLINCHED #1`; detail = `${left} ${left === 1 ? 'BATTLE' : 'BATTLES'} LEFT - TOP SEED FOR THE KNOCKOUT`; }
    else {
      value = `${left} ${left === 1 ? 'BATTLE' : 'BATTLES'} LEFT`;
      detail = week >= 3 && bracket && bracket.matches ? `KNOCKOUT FROM ${bracket.matches.sf1.date_text}: #1 V #4, #2 V #3`
        : gap > 0 ? `${leader.displayName} LEADS BY ${gap} - ${chasers} ${chasers === 1 ? 'WEAPON CAN' : 'WEAPONS CAN'} STILL CATCH IT`
          : `${leader.displayName} LEADS ON THE TIE-BREAK - ${chasers} CAN CATCH IT`;
    }
    cards.push({ key: 'outlook', label: 'TITLE RACE', weapon: leader.weapon, color: leader.color, value, detail });
  }
  return cards;
}

/**
 * Leaderboard data for one Season 2 snapshot date (pure data; reads the battle folders only).
 * @param o.sourceDir  battle output folder (read only)
 * @param o.date       YYYY-MM-DD (the Sunday of the post, India date)
 * @param o.until      ISO cut-off (default now; never later than that Sunday 18:00 IST)
 */
function buildLeaderboardS2({ sourceDir, date, exclude = new Set(), until = new Date().toISOString(), seasonStart = Season.DEFAULT_START, catalog = L.weaponCatalog() }) {
  const clock = Season.seasonClock(seasonStart || Season.DEFAULT_START);
  const si = clock.forSnapshot(date, until);
  const base = { id: L.snapshotId(date), date, kind: 'season2', week: si.week, generated_at: new Date().toISOString(), cutoff: si.cutoff };
  if (si.n !== 2) {
    // A later season needs its own frozen rules + manifest (like data/season2/); refuse honestly.
    return Object.assign(base, { season: { n: si.n, week: si.week, weeks: si.weeks, finale: !!si.finale, cutoff: si.cutoff, champion: null }, unsupported: `no rules/manifest for season ${si.n}`, standings: [], cards: [], total_battles: 0 });
  }
  const snap = S2.snapshot({ sourceDir, asOfIso: si.cutoff, exclude });
  const bracket = buildBracket({ sourceDir, asOfIso: si.cutoff, exclude, catalog });
  const info = (w) => catalog[w] || { displayName: NAME(w), color: '#f2f2f0' };
  const moves = {};
  if (snap.rise) moves[snap.rise.weapon] = snap.rise;
  const prevRank = {};
  // prev ranks for every weapon (season2.snapshot reports only the biggest rise/fall; recompute all)
  const prevCut = snap.prev_cut;
  const prevBattles = prevCut ? (snap.battles || []).filter((b) => b.uploaded_at && b.uploaded_at <= prevCut) : [];
  if (prevBattles.length) for (const r of S2.standings(prevBattles).rows) prevRank[r.weapon] = r.rank;
  const standings = snap.standings.map((r) => {
    const p = prevBattles.length ? prevRank[r.weapon] : null;
    return Object.assign({}, r, {
      displayName: info(r.weapon).displayName, color: info(r.weapon).color,
      win_pct: r.played ? Math.round((1000 * r.wins) / r.played) / 10 : 0,
      prev_rank: p || null, move: p ? p - r.rank : 0, change: p ? (p > r.rank ? 'up' : p < r.rank ? 'down' : 'same') : null,
      champion: false, defending: false,
    });
  });
  const finale = !!si.finale;
  const champion = finale && bracket.champion ? bracket.champion.weapon : null;
  for (const s of standings) s.champion = s.weapon === champion;
  const played = S2.load().manifest.slots.filter((s) => Date.parse(s.utc) <= Date.parse(si.cutoff)).length;
  const lb = Object.assign(base, {
    season: {
      n: 2, week: si.week, weeks: si.weeks, finale, start: si.start, end: si.end, cutoff: si.cutoff,
      scheduled: snap.scheduled, slots_due: played, counted: snap.counted, remaining: snap.remaining_battles,
      // champion = the knockout final's winner (rules.bracket.champion); it wears the crown next season
      champion, regular_season_no1: finale && standings[0] && standings[0].played ? standings[0].weapon : null,
      leader: snap.leader, leader_clinched: snap.leader_clinched, missing_slots: snap.missing_slots,
      scoring: S2.load().rules.scoring,
    },
    ranking_rule: 'Season 2 points table (win 3, loss 0, draw 1), tie-breakers: head-to-head points, head-to-head win difference, median KO duration, sha256 (data/season2/rules.json)',
    total_battles: snap.counted,
    standings,
    cards: buildCards({ snap, standings, week: si.week, finale, bracket, catalog }),
    bracket: finale || si.week >= 4 ? bracket : Object.assign({}, bracket, { shown: false }),
    replay: replayPickS2(sourceDir, { exclude, until: si.cutoff }),
    battles: snap.battles,
    snapshot_file: 'snapshot.json',
  });
  lb.highlights = lb.cards; // the music/blip timeline reads `highlights` like Season 1
  return { lb, snap };
}

// ------------------------------------------------------------------ packaging (honest)
function buildPackagingS2(lb) {
  const S = lb.season;
  const title = S.finale ? `Weapon Leaderboard 🏆 Season ${S.n} Finale` : `Weapon Leaderboard 🏆 Season ${S.n} · Week ${S.week}`;
  const format = `${lb.standings.length} weapons, ${S.scheduled} official battles, a win is worth 3 points. ${S.counted} of ${S.scheduled} battles counted so far.`;
  const { EMOJI } = require('./packaging');
  const emojis = lb.standings.map((s) => EMOJI[s.weapon]).filter(Boolean).join(' ');
  const vote = emojis ? `Vote with an emoji ${emojis} 👇` : 'Comment your pick 👇';
  const prompt = S.finale ? `Who takes Season ${S.n + 1}? ${vote}` : `Who wins Season ${S.n}? ${vote}`;
  const missing = (S.missing_slots || []).length ? `Not counted (not published): ${S.missing_slots.join(', ')}.` : '';
  const description = [title, format, missing, prompt, '', L.HASHTAGS.join(' ')].filter((x, i) => x !== '' || i === 4).join('\n');
  const caption = [title, format, prompt, '', L.HASHTAGS.join(' ')].join('\n');
  const tags = [...new Set(['weapon leaderboard', 'weapon tier list', 'who would win', 'weapon battle', 'season', 'satisfying', 'animation', 'shorts', ...lb.standings.map((s) => s.weapon)])];
  return { title, description, tags, hashtags: L.HASHTAGS, instagram_caption: caption };
}

function buildMetadataS2(lb, { createdAt = new Date().toISOString(), thumbOffsetMs = null } = {}) {
  const pkg = buildPackagingS2(lb);
  return {
    id: lb.id, kind: 'weapon_leaderboard', week: lb.week, season: lb.season.n, finale: !!lb.season.finale, date: lb.date,
    title: pkg.title, description: pkg.description, tags: pkg.tags,
    category_id: '24', privacy_status: 'private', made_for_kids: false,
    // Season >= 2: the same video.mp4 is posted as a Reel (service/instagram.js publishReel).
    // thumb_offset_ms = the finished table, so the Reel cover is the standings, not the replay.
    instagram: Object.assign({ caption: pkg.instagram_caption, type: 'reel', share_to_feed: true }, Number.isFinite(thumbOffsetMs) ? { thumb_offset_ms: thumbOffsetMs } : {}),
    packaging: { hashtags: pkg.hashtags, problems: L.leaderboardPackagingProblems(pkg) },
    created_at: createdAt,
  };
}

// ------------------------------------------------------------------ QA (no slides; a Reel)
const MIN_SECONDS = 7, MAX_SECONDS = 20;
function runQaS2({ dir, lb, metadata, validation, render, totalFrames }) {
  const checks = [];
  const add = (group, name, pass, detail) => checks.push({ group, name, pass: !!pass, detail });
  const S = lb.season || {};
  add('data', 'season 2 rules', S.n === 2 && !lb.unsupported, lb.unsupported || `season ${S.n} week ${S.week}`);
  add('data', 'counted battles', lb.total_battles >= 1, `${lb.total_battles || 0} official battles counted`);
  add('data', 'standings', Array.isArray(lb.standings) && lb.standings.length >= 2, `${(lb.standings || []).length} weapons ranked`);
  const probs = (metadata && metadata.packaging && metadata.packaging.problems) || ['metadata missing'];
  add('data', 'honest packaging', metadata && metadata.title && probs.length === 0, probs.join('; ') || metadata.title);
  add('data', 'instagram reel', metadata && metadata.instagram && metadata.instagram.type === 'reel', metadata && metadata.instagram ? metadata.instagram.type : 'missing');
  for (const f of ['leaderboard.json', 'snapshot.json', 'metadata.json', 'video.mp4', 'thumbnail.png']) {
    const p = path.join(dir, f);
    add('file', f, fs.existsSync(p) && fs.statSync(p).size > 0, fs.existsSync(p) ? `${fs.statSync(p).size} bytes` : 'missing');
  }
  if (!validation) add('video', 'rendered', false, 'no validation result');
  else {
    const info = validation.info || {};
    add('video', 'valid file', validation.problems.length === 0, validation.problems.join('; ') || 'ffprobe + full decode clean');
    add('video', 'dimensions', info.width === render.width && info.height === render.height, `${info.width}x${info.height}`);
    add('video', 'fps', Math.abs((info.fps || 0) - render.fps) < 0.01, `${info.fps}`);
    add('video', 'frame count', info.frames === totalFrames, `${info.frames} (expected ${totalFrames})`);
    add('video', 'duration', info.duration >= MIN_SECONDS && info.duration <= MAX_SECONDS, `${info.duration != null ? info.duration.toFixed(2) : '?'} s (allowed ${MIN_SECONDS}-${MAX_SECONDS})`);
    add('video', 'audio track', info.audio && info.audio.codec === 'aac', info.audio ? info.audio.codec : 'missing');
  }
  const failed = checks.filter((c) => !c.pass);
  return { passed: failed.length === 0, checks, failed: failed.map((c) => `${c.name}: ${c.detail}`) };
}

// ------------------------------------------------------------------ snapshot build (worker)
async function buildSnapshotS2(snapDir, { emit = () => {}, req = null } = {}) {
  const logFile = path.join(snapDir, 'logs', 'job.log');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = (message) => { fs.appendFileSync(logFile, `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${message}\n`); emit({ type: 'log', message }); };
  const writeJson = (name, obj) => { const f = path.join(snapDir, name), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n'); fs.renameSync(tmp, f); };
  req = req || JSON.parse(fs.readFileSync(path.join(snapDir, 'request.json'), 'utf8'));
  const render = Object.assign({ width: 1080, height: 1920, fps: 60 }, req.render || {});
  emit({ type: 'status', status: 'aggregating' });
  const { lb, snap } = (() => {
    const o = { sourceDir: req.source_dir, date: req.date, exclude: new Set(req.exclude || []), until: req.until, seasonStart: req.season_start || undefined };
    const r = buildLeaderboardS2(o);
    return r.lb ? r : { lb: r, snap: null };
  })();
  lb.run_key = req.run_key || null;
  if (snap) writeJson('snapshot.json', snap);
  writeJson('leaderboard.json', lb);
  let metadata = buildMetadataS2(lb, { createdAt: req.created_at });
  writeJson('metadata.json', metadata);
  log(`season ${lb.season.n} week ${lb.season.week}${lb.season.finale ? ' (finale)' : ''}: ${lb.total_battles} official battles counted, ${(lb.season.missing_slots || []).length} missing slots -> ${lb.standings.map((s) => `${s.rank}.${s.weapon} ${s.points}pts ${s.record}`).join(' ')}`);
  const video = path.join(snapDir, 'video.mp4');
  for (const f of ['video.mp4', 'rejected_video.mp4', 'thumbnail.png', 'bracket.png']) fs.rmSync(path.join(snapDir, f), { force: true });
  let r = null;
  if (lb.season.n === 2 && lb.total_battles >= 1) {
    emit({ type: 'status', status: 'rendering' });
    const R = require('../video/leaderboard_s2_render');
    r = await R.renderS2Video({ lb, out: video, width: render.width, height: render.height, fps: render.fps, workers: req.workers, sourceDir: req.source_dir, log,
      onProgress: (f) => emit({ type: 'progress', progress: Math.floor(5 + 85 * f) }) });
    log(`video rendered (${r.totalFrames} frames, ${r.duration.toFixed(2)} s${r.replay ? `, opens on a ${r.replay.length.toFixed(1)} s replay of ${r.replay.folder}` : ', no replay intro'})${r.ok ? '' : ': INVALID ' + r.validation.problems.join('; ')}`);
    if (r.replay) lb.replay_clip = r.replay;
    lb.timeline = r.timeline;
    writeJson('leaderboard.json', lb);
    const src = r.ok ? video : r.invalidFile;
    if (src && fs.existsSync(src)) {
      const ff = require('../video/ffmpeg');
      const { spawnSync } = require('child_process');
      const at = Math.max(0, r.duration - 0.1);
      const s = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at.toFixed(3), '-i', src, '-frames:v', '1', '-update', '1', path.join(snapDir, 'thumbnail.png')], { encoding: 'utf8' });
      if (s.status !== 0) log(`thumbnail failed: ${s.stderr}`);
      // the Reel cover = the finished table (same frame as the YouTube thumbnail)
      metadata = buildMetadataS2(lb, { createdAt: req.created_at, thumbOffsetMs: Math.round(at * 1000) });
      writeJson('metadata.json', metadata);
    }
    emit({ type: 'progress', progress: 95 });
    // the bracket graphic (finished vertical bracket, PNG) rides along every Season 2 snapshot
    if (lb.bracket && lb.bracket.seeded) {
      try { await R.renderBracketStill({ lb, out: path.join(snapDir, 'bracket.png') }); log('bracket graphic rendered (bracket.png)'); } catch (e) { log(`bracket graphic failed: ${String(e.message).split('\n')[0].slice(0, 200)}`); }
    }
  } else log(lb.unsupported ? `nothing to render: ${lb.unsupported}` : 'no official Season 2 battle counted yet: nothing to render');
  emit({ type: 'status', status: 'validating' });
  const qa = runQaS2({ dir: snapDir, lb, metadata, validation: r ? r.validation : null, render, totalFrames: r ? r.totalFrames : 0 });
  writeJson('qa.json', qa);
  if (!qa.passed) {
    if (fs.existsSync(video)) fs.renameSync(video, path.join(snapDir, 'rejected_video.mp4'));
    if (r && r.invalidFile && fs.existsSync(r.invalidFile)) fs.renameSync(r.invalidFile, path.join(snapDir, 'rejected_video.mp4'));
    log(`QA FAILED: ${qa.failed.join(' | ')}`);
    return { ok: false, qa, error: `QA failed: ${qa.failed.join('; ')}`, stage: 'qa' };
  }
  log(`QA passed (${qa.checks.length} checks)`);
  return { ok: true, qa, summary: { season: 2, week: lb.week, finale: lb.season.finale, total_battles: lb.total_battles, standings: lb.standings.map((s) => ({ rank: s.rank, weapon: s.weapon, points: s.points, wins: s.wins, losses: s.losses, win_pct: s.win_pct })) } };
}

// ------------------------------------------------------------------ knockout bracket Short (+ graphic)
/** Data for the bracket Short / graphic (same shape the painter reads: season, standings, bracket). */
function buildBracketData({ sourceDir, date, exclude = new Set(), until = new Date().toISOString(), seasonStart = Season.DEFAULT_START, catalog = L.weaponCatalog() }) {
  const { lb } = buildLeaderboardS2({ sourceDir, date, exclude, until, seasonStart, catalog });
  const id = `ko_${String(date).replace(/-/g, '')}`;
  return Object.assign({}, lb, { id, kind: 'season2_bracket', cards: [], highlights: [], bracket: Object.assign({}, lb.bracket, { shown: true }), replay: null });
}
function buildBracketMetadata(bd, { createdAt = new Date().toISOString(), thumbOffsetMs = null } = {}) {
  const S = bd.season, B = bd.bracket;
  const title = B.champion ? `${B.champion.displayName} Wins the Season ${S.n} Knockout 🏆` : `Season ${S.n} Knockout Bracket 🏆 Who Takes the Crown?`;
  const seeds = (B.seeds || []).map((s) => `${s.seed}. ${s.displayName}`).join(', '); // no '#1': reads as a hashtag
  const how = `${B.projected ? 'Seeds if the table ended now' : 'Seeded from the official table'}: ${seeds}. Semifinals 1 v 4 and 2 v 3, then the final.`;
  const prompt = B.champion ? `Who takes Season ${S.n + 1}? Comment your pick 👇` : 'Who wins the knockout? Comment your pick 👇';
  const description = [title, how, prompt, '', L.HASHTAGS.join(' ')].join('\n');
  const pkg = { title, description, tags: ['weapon bracket', 'knockout', 'who would win', 'weapon battle', 'season', 'shorts', ...(B.seeds || []).map((s) => s.weapon)], hashtags: L.HASHTAGS, instagram_caption: description };
  return {
    id: bd.id, kind: 'weapon_bracket', season: S.n, date: bd.date, title, description, tags: pkg.tags,
    category_id: '24', privacy_status: 'private', made_for_kids: false,
    instagram: Object.assign({ caption: description, type: 'reel', share_to_feed: true }, Number.isFinite(thumbOffsetMs) ? { thumb_offset_ms: thumbOffsetMs } : {}),
    packaging: { hashtags: L.HASHTAGS, problems: L.leaderboardPackagingProblems(pkg) }, created_at: createdAt,
  };
}
/**
 * Render the knockout bracket Short + graphic into outDir (bracket.json, metadata.json, video.mp4,
 * bracket.png, thumbnail.png, qa.json). Local/manual only: nothing here uploads.
 */
async function buildBracketS2(outDir, { sourceDir, date, exclude = new Set(), until, seasonStart, workers, log = () => {} }) {
  fs.mkdirSync(outDir, { recursive: true });
  const writeJson = (name, obj) => fs.writeFileSync(path.join(outDir, name), JSON.stringify(obj, null, 2) + '\n');
  const bd = buildBracketData({ sourceDir, date, exclude, until, seasonStart });
  writeJson('bracket.json', bd);
  const R = require('../video/leaderboard_s2_render');
  if (!bd.bracket.seeded) { const qa = { passed: false, checks: [], failed: ['bracket: no official Season 2 battle counted yet (no seeds)'] }; writeJson('qa.json', qa); return { ok: false, qa }; }
  await R.renderBracketStill({ lb: bd, out: path.join(outDir, 'bracket.png') });
  const video = path.join(outDir, 'video.mp4');
  const r = await R.renderS2Video({ lb: bd, mode: 'bracket', out: video, workers, log });
  const at = Math.max(0, r.duration - 0.1);
  fs.copyFileSync(path.join(outDir, 'bracket.png'), path.join(outDir, 'thumbnail.png'));
  const metadata = buildBracketMetadata(bd, { thumbOffsetMs: Math.round(at * 1000) });
  writeJson('metadata.json', metadata);
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail });
  add('valid video', r.ok, r.ok ? `${r.duration.toFixed(2)} s, ${r.totalFrames} frames` : r.validation.problems.join('; '));
  add('instagram reel', metadata.instagram.type === 'reel', metadata.instagram.type);
  add('honest packaging', metadata.packaging.problems.length === 0, metadata.packaging.problems.join('; ') || metadata.title);
  for (const f of ['bracket.json', 'metadata.json', 'video.mp4', 'bracket.png']) add(f, fs.existsSync(path.join(outDir, f)), f);
  const failed = checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`);
  const qa = { passed: failed.length === 0, checks, failed };
  writeJson('qa.json', qa);
  log(`bracket Short ${qa.passed ? 'QA passed' : 'QA FAILED: ' + failed.join('; ')} (${r.duration.toFixed(2)} s)`);
  return { ok: qa.passed, qa, render: r, data: bd, metadata };
}

module.exports = {
  useSeason2, buildLeaderboardS2, buildBracket, buildCards, weekRecords, replayPickS2, buildPackagingS2, buildMetadataS2,
  runQaS2, buildSnapshotS2, istDay, MIN_SECONDS, MAX_SECONDS, buildBracketData, buildBracketMetadata, buildBracketS2,
};
