// Season report, engine side (read-only): season windows, the official slot list, and every job
// record of a project root (battles, extras, leaderboards, challenges, run log). Never writes.
'use strict';

const fs = require('fs');
const path = require('path');

const IST_MS = 330 * 60 * 1000;
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const CODE_ROOT = path.resolve(__dirname, '..');

const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const istHM = (ms) => new Date(ms + IST_MS).toISOString().slice(11, 16);
const SLOT_RE = /^pbs-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})$/;
const slotMs = (rk) => { const m = SLOT_RE.exec(rk || ''); return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:00+05:30`) : null; };

/** Kind of post from its run key. Only 'slot' keys can be official battles. */
function kindOf(runKey) {
  const k = String(runKey || '');
  if (SLOT_RE.test(k)) return 'slot';
  if (/^pbs-exh-/.test(k)) return 'exhibition';
  if (/^pbs-cp-/.test(k)) return 'community_pick';
  if (/^pbs-ko-/.test(k)) return 'bracket';
  if (/^pbs-ch-/.test(k)) return 'challenge';
  if (/^pbs-lb-/.test(k)) return 'leaderboard';
  return 'other';
}

/** Read a file from the data root first, then from this code's project (rules live with the code). */
function firstJson(...files) { for (const f of files) { const o = rd(f); if (o) return { data: o, file: f }; } return { data: null, file: null }; }

function readEnvStart(root) {
  const v = String(process.env.LEADERBOARD_SEASON_START || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  try {
    for (const raw of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*LEADERBOARD_SEASON_START\s*=\s*["']?(\d{4}-\d{2}-\d{2})["']?\s*$/.exec(raw);
      if (m) return m[1];
    }
  } catch (_) { /* no .env */ }
  return null;
}

/**
 * Season definition: window, official slots (manifest > rules > inferred), targets flag.
 * Season 2 reads data/season2/{manifest,rules}.json (data root first, then this project).
 */
function seasonDef({ root, season, jobs = [], runs = [], nowMs = Date.now() }) {
  const n = Number(season);
  if (n === 2) {
    const rules = firstJson(path.join(root, 'data/season2/rules.json'), path.join(CODE_ROOT, 'data/season2/rules.json'));
    const man = firstJson(path.join(root, 'data/season2/manifest.json'), path.join(CODE_ROOT, 'data/season2/manifest.json'));
    const r = rules.data || {};
    const start = Date.parse(r.start_ist || '2026-11-29T18:00:00+05:30');
    const end = Date.parse(r.end_ist || '2026-12-27T18:00:00+05:30');
    let slots = null; let slotSource;
    const ms = man.data && (Array.isArray(man.data) ? man.data : man.data.slots);
    if (Array.isArray(ms) && ms.length) {
      slots = ms.map((s, i) => ({
        slot_id: s.slot_id || `S2-B${String(i + 1).padStart(3, '0')}`, battle: s.battle || i + 1, run_key: s.run_key,
        slot_ms: slotMs(s.run_key) || Date.parse(`${s.ist_date}T${s.ist_time}:00+05:30`), scenario_id: s.scenario_id || null,
        arena: s.arena || null,
      })).filter((s) => s.run_key && Number.isFinite(s.slot_ms));
      slotSource = `manifest ${path.relative(root, man.file) || man.file}`;
    }
    if (!slots || !slots.length) {
      const times = (r.slots && r.slots.daily_times_ist) || ['00:00', '16:00'];
      const first = Date.parse((r.slots && r.slots.first_ist) || '2026-11-30T00:00:00+05:30');
      const last = Date.parse((r.slots && r.slots.last_ist) || '2026-12-27T16:00:00+05:30');
      slots = [];
      for (let d = first - (first + IST_MS) % DAY; d <= last; d += DAY) {
        const date = istDate(d);
        for (const t of times) {
          const ms2 = Date.parse(`${date}T${t}:00+05:30`);
          if (ms2 < first || ms2 > last) continue;
          slots.push({ slot_id: `S2-B${String(slots.length + 1).padStart(3, '0')}`, battle: slots.length + 1, run_key: `pbs-${date}-${t.replace(':', '')}`, slot_ms: ms2, scenario_id: null });
        }
      }
      slotSource = 'rule (00:00 + 16:00 IST, 30 Nov - 27 Dec; manifest not found)';
    }
    return { season: 2, start_ms: start, end_ms: end, slots, slot_source: slotSource, targets: true, rules_file: rules.file };
  }
  // Season 1 (or any other numbered season): the 4-week window from service/season.js; the slot
  // schedule changed during the season, so the slot list is inferred from the recorded run keys.
  const { seasonClock, DEFAULT_START } = require('./season');
  const clock = seasonClock(readEnvStart(root) || DEFAULT_START);
  const start = clock.startOf(n || 1), end = clock.endOf(n || 1);
  // Only run keys that have a job: the failure workflow can record ghost keys (e.g. -2100 on a
  // 00:00/16:00 schedule), so run-log-only keys are not treated as slots.
  const keys = new Set();
  for (const j of jobs) if (j.run_key && j.type === 'battle') keys.add(j.run_key);
  const slots = [...keys].map((k) => ({ run_key: k, slot_ms: slotMs(k) }))
    .filter((s) => s.slot_ms && s.slot_ms > start && s.slot_ms <= end)
    .sort((a, b) => a.slot_ms - b.slot_ms)
    .map((s, i) => Object.assign(s, { slot_id: `S${n || 1}-B${String(i + 1).padStart(3, '0')}`, battle: i + 1, scenario_id: null }));
  return { season: n || 1, start_ms: start, end_ms: end, slots, slot_source: 'inferred from recorded run keys (no manifest; the slot schedule changed during this season)', targets: false };
}

/** Season number containing `nowMs` (season 2 from rules.json, earlier ones from service/season.js). */
function currentSeason({ root, nowMs = Date.now() }) {
  const d2 = seasonDef({ root, season: 2 });
  if (nowMs > d2.start_ms) return 2;
  return 1;
}

function loadExclude(root) {
  const ids = new Set();
  const o = rd(path.join(root, 'service/leaderboard_exclude.json')) || rd(path.join(CODE_ROOT, 'service/leaderboard_exclude.json'));
  for (const id of (o && o.video_ids) || []) ids.add(id);
  for (const id of String(process.env.LEADERBOARD_EXCLUDE_VIDEO_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)) ids.add(id);
  return ids;
}

/** First confirmed damage, seconds after FIGHT: result.json field if present, else events.json. */
function firstDamage(dir, res) {
  const r = res || {};
  const direct = [r.first_damage_s, r.summary && r.summary.first_damage_s, r.first_hit && r.first_hit.damage_s].find((v) => Number.isFinite(v));
  if (Number.isFinite(direct)) return { s: direct, src: 'result.json' };
  const ev = rd(path.join(dir, 'events.json'));
  if (!Array.isArray(ev)) return { s: null, src: null };
  const fight = ev.find((e) => e.type === 'FIGHT');
  const t0 = fight ? (Number.isFinite(fight.simT) ? fight.simT : fight.t) : 0;
  const hit = ev.find((e) => (e.type === 'HIT' || e.type === 'CRITICAL_HIT' || e.type === 'HAZARD_HIT' || (e.type === 'ABILITY_HIT' && e.direct)) && Number(e.amount) > 0);
  if (!hit) return { s: null, src: null };
  const t = Number.isFinite(hit.simT) ? hit.simT : hit.t;
  return { s: Math.max(0, Math.round((t - t0) * 100) / 100), src: 'events.json' };
}

function abilityShape(ab) {
  if (!ab) return { a: 0, b: 0, label: '0 abilities', list: [] };
  const a = (ab.fighter_a || []).length, b = (ab.fighter_b || []).length;
  const label = a === 0 && b === 0 ? '0 abilities' : a === b ? `${a} per fighter` : `mixed (${Math.min(a, b)}+${Math.max(a, b)})`;
  return { a, b, label, list: [...(ab.fighter_a || []), ...(ab.fighter_b || [])] };
}

/**
 * Season 2 creative factors from battle.json `content` (service/server.js s2Content: planned =
 * manifest slot, actual = what the engine really rendered). Null when the job has no content
 * block (every Season 1 job). `deviations` lists the planned fields the render did not follow.
 */
function contentFactors(c, plan) {
  if (!c || typeof c !== 'object') return null;
  const P = c.planned || {}, A = c.actual || {};
  const p = plan || {};
  const ac = A.ability_count || {};
  const actualCount = Number.isFinite(ac.fighter_a) || Number.isFinite(ac.fighter_b) ? Math.max(ac.fighter_a || 0, ac.fighter_b || 0) : null;
  const deviations = [];
  if (P.scenario_id && A.scenario_id && P.scenario_id !== A.scenario_id) deviations.push('scenario_id');
  if (P.arena && A.arena && P.arena !== A.arena) deviations.push('arena');
  if (Number.isFinite(P.ability_count) && actualCount != null && P.ability_count !== actualCount) deviations.push('ability_count');
  if (typeof P.swap_sides === 'boolean' && typeof A.swap_sides === 'boolean' && P.swap_sides !== A.swap_sides) deviations.push('swap_sides');
  if (P.cold_open_pref && A.cold_open && P.cold_open_pref !== A.cold_open) deviations.push('cold_open');
  return {
    slot_id: c.slot_id || null, battle: Number.isFinite(c.battle) ? c.battle : null,
    ruleset: A.ruleset || p.ruleset || 's1', swap_sides: typeof A.swap_sides === 'boolean' ? A.swap_sides : !!p.swap_sides,
    arena_event: A.arena_event || p.arena_event || null, vote_prompt: A.vote_prompt || null,
    cold_open: A.cold_open || null, opening_backdrop: !!A.opening_backdrop,
    planned_ability_count: Number.isFinite(P.ability_count) ? P.ability_count : null, actual_ability_count: actualCount,
    deviations,
  };
}

const posted = (rec) => rec && rec.status === 'uploaded';

/** One record per job dir (battles and leaderboards). */
function readJobs(root, { exclude = loadExclude(root), withEvents = true } = {}) {
  const out = path.join(root, 'output');
  const jobs = [];
  if (!isDir(out)) return jobs;
  for (const d of fs.readdirSync(out).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort()) {
    for (const j of fs.readdirSync(path.join(out, d))) {
      const dir = path.join(out, d, j);
      if (!/^battle_/.test(j) || !isDir(dir)) continue;
      const b = rd(path.join(dir, 'battle.json')) || {};
      const res = rd(path.join(dir, 'result.json')) || {};
      const meta = rd(path.join(dir, 'metadata.json')) || {};
      const up = rd(path.join(dir, 'upload.json'));
      const ig = rd(path.join(dir, 'instagram.json'));
      const p = b.plan || {};
      const pres = b.presentation || null;
      const runKey = b.source || (up && up.run_key) || (ig && ig.run_key) || '';
      const fd = withEvents && (posted(up) || posted(ig)) ? firstDamage(dir, res) : { s: null, src: null };
      const abil = abilityShape(p.abilities);
      jobs.push({
        type: 'battle', job_id: b.job_id || j, dir_date: d, created_at: b.created_at || null, run_key: runKey, kind: kindOf(runKey),
        scenario_id: p.scenario_id || res.scenario_id || null, fighters: p.fighters || null, arena: p.arena || res.arena || null,
        abilities: abil.list, ability_shape: abil.label, ability_counts: [abil.a, abil.b],
        cold_open: (pres && pres.cold_open && pres.cold_open.type) || (b.content && b.content.actual && b.content.actual.cold_open) || null, presentation: pres,
        content: contentFactors(b.content, p),
        title: meta.title || null, winner: res.winner || null, decision: res.decision || null,
        fight_s: Number.isFinite(res.duration) ? res.duration : null, video_s: Number.isFinite(res.video_seconds) ? res.video_seconds : null,
        first_damage_s: fd.s, first_damage_src: fd.src,
        yt: up ? { status: up.status, video_id: up.video_id || null, uploaded_at: up.uploaded_at || null, deleted: !!(up.video_id && exclude.has(up.video_id)) } : null,
        ig: ig ? { status: ig.status, media_id: ig.media_id || null, uploaded_at: ig.uploaded_at || null, permalink: ig.permalink || null } : null,
      });
    }
  }
  const lbRoot = path.join(out, 'leaderboards');
  if (isDir(lbRoot)) {
    for (const d of fs.readdirSync(lbRoot).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort()) {
      const dir = path.join(lbRoot, d);
      const up = rd(path.join(dir, 'upload.json')); const ig = rd(path.join(dir, 'instagram.json'));
      const meta = rd(path.join(dir, 'metadata.json')) || {};
      jobs.push({
        type: 'leaderboard', job_id: 'lb_' + d.replace(/-/g, ''), dir_date: d, created_at: null, run_key: 'pbs-lb-' + d, kind: 'leaderboard',
        title: meta.title || null, leaderboard_file: path.join(dir, 'leaderboard.json'),
        yt: up ? { status: up.status, video_id: up.video_id || null, uploaded_at: up.uploaded_at || null, deleted: !!(up.video_id && exclude.has(up.video_id)) } : null,
        ig: ig ? { status: ig.status, media_id: ig.media_id || null, uploaded_at: ig.uploaded_at || null, permalink: ig.permalink || null } : null,
      });
    }
  }
  return jobs;
}

/** Weekly challenge outputs (output/challenges/**): any JSON record with a run key / objective. */
function readChallenges(root) {
  const base = path.join(root, 'output', 'challenges');
  const out = [];
  if (!isDir(base)) return out;
  const walk = (dir, depth) => {
    if (depth > 3) return;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (isDir(p)) { walk(p, depth + 1); continue; }
      if (!/\.json$/.test(f) || /events|qa\.json$/.test(f)) continue;
      const o = rd(p);
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
      if (!(o.run_key || o.challenge_id || o.objective)) continue;
      const up = rd(path.join(dir, 'upload.json')); const ig = rd(path.join(dir, 'instagram.json'));
      out.push({
        type: 'challenge', kind: 'challenge', file: path.relative(root, p), run_key: o.run_key || null, challenge_id: o.challenge_id || o.id || null,
        objective: typeof o.objective === 'string' ? o.objective : (o.objective && (o.objective.text || o.objective.id)) || null,
        result: o.result && typeof o.result === 'object' ? (o.result.text || o.result.summary || (o.result.success != null ? (o.result.success ? 'success' : 'not achieved') : null)) : (o.result || null),
        created_at: o.created_at || null,
        yt: up ? { status: up.status, video_id: up.video_id || null, uploaded_at: up.uploaded_at || null, deleted: false } : null,
        ig: ig ? { status: ig.status, media_id: ig.media_id || null, uploaded_at: ig.uploaded_at || null } : null,
      });
    }
  };
  walk(base, 0);
  return out;
}

function readRuns(root) {
  try {
    return fs.readFileSync(path.join(root, 'output', 'runs.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}

/** Earliest public post time of a record (ms) or null. Deleted YouTube videos still count as posted. */
function postedMs(j) {
  const t = [];
  if (j.yt && posted(j.yt) && j.yt.uploaded_at) t.push(Date.parse(j.yt.uploaded_at));
  if (j.ig && posted(j.ig) && j.ig.uploaded_at) t.push(Date.parse(j.ig.uploaded_at));
  const ok = t.filter(Number.isFinite);
  return ok.length ? Math.min(...ok) : null;
}
const isPublished = (j) => !!((j.yt && posted(j.yt)) || (j.ig && posted(j.ig)));

/**
 * The job that represents a run key: the NEWEST with a YouTube upload that isn't excluded
 * (rules.json "official_battle"), else the newest published one, else the newest.
 */
function pickJob(list) {
  const newest = (a) => a.slice().sort((x, y) => String(y.created_at || y.job_id).localeCompare(String(x.created_at || x.job_id)))[0];
  const ytLive = list.filter((j) => j.yt && posted(j.yt) && !j.yt.deleted);
  if (ytLive.length) return newest(ytLive);
  const pub = list.filter(isPublished);
  if (pub.length) return newest(pub);
  return list.length ? newest(list) : null;
}

module.exports = {
  IST_MS, HOUR, DAY, SLOT_RE, CODE_ROOT, rd, istDate, istHM, slotMs, kindOf, seasonDef, currentSeason, loadExclude,
  firstDamage, abilityShape, contentFactors, readJobs, readChallenges, readRuns, postedMs, isPublished, pickJob,
};
