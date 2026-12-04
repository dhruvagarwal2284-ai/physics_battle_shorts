// Season performance report: joins engine records (service/report_data.js) with platform stats
// (service/report_platform.js) and computes the Season 2 metrics with sample sizes and seeded
// bootstrap intervals. Writes <out>/report.md + <out>/report.json (the JSON also caches the
// platform stats for --offline and the follower baseline of the next report).
'use strict';

const fs = require('fs');
const path = require('path');
const D = require('./report_data');
const P = require('./report_platform');

const SCHEMA = 'pbs-report/1';
const YT_ANALYTICS_UNAVAILABLE = 'unavailable (no yt-analytics.readonly permission)';
const MATURE_H = 48;
const MIN_N = 8;
const BOOT = 2000;

// S2 targets (docs/SEASON_2_BRIEF.md section 16; stretch outcomes, not predictions).
const TARGETS = [
  { id: 'on_time', label: 'On-time slots', kind: 'rate', min: 95, unit: '%' },
  { id: 'empty_days', label: 'Empty days', kind: 'max', max: 0 },
  { id: 'battles', label: 'Official battles published', kind: 'count', min: 60 },
  { id: 'ig_median', label: 'IG median views', kind: 'range', min: 3500, max: 4500 },
  { id: 'ig_10k', label: 'Reels > 10k', kind: 'count', min: 11 },
  { id: 'ig_watch_pct', label: 'IG avg watch %', kind: 'rate', min: 50, unit: '%' },
  { id: 'ig_total', label: 'IG total views', kind: 'count', min: 350000, max: 450000 },
  { id: 'ig_followers', label: 'IG followers (account total)', kind: 'level', min: 150, max: 300 },
  { id: 'ig_comments', label: 'IG comments', kind: 'count', min: 50 },
  { id: 'yt_median', label: 'YT median views', kind: 'rate', min: 1500 },
  { id: 'yt_2k', label: 'Shorts > 2k', kind: 'count', min: 5 },
  { id: 'yt_subs', label: 'YT subscribers (public count)', kind: 'level', min: 100 },
  { id: 'yt_comments', label: 'YT comments', kind: 'count', min: 60 },
];
// Season 1 baselines (docs/SEASON_1_REPORT.md section 5, "baseline to beat").
const S1_BASELINES = { ig_median: 3109, ig_10k_share: 8 / 56, ig_watch_pct: 42, ig_followers_per_10k: 0.7, yt_median: 1281, yt_2k: 0, on_time_pct: 45 };

// ------------------------------------------------------------------ stats
const num = (x) => typeof x === 'number' && Number.isFinite(x);
const clean = (a) => a.filter(num).sort((x, y) => x - y);
function quantile(a, p) { const s = clean(a); if (!s.length) return null; const h = (s.length - 1) * p; const lo = Math.floor(h); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (h - lo); }
const median = (a) => quantile(a, 0.5);
const sum = (a) => a.filter(num).reduce((s, x) => s + x, 0);
const mean = (a) => { const s = a.filter(num); return s.length ? sum(s) / s.length : null; };
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** Median with a deterministic (seeded by `key`) bootstrap interval, default 80% (p10..p90). */
function bootstrapMedian(values, key, { B = BOOT, level = 0.8 } = {}) {
  const s = clean(values);
  if (!s.length) return { n: 0, median: null, lo: null, hi: null, conclusive: false };
  if (s.length === 1) return { n: 1, median: s[0], lo: s[0], hi: s[0], conclusive: false };
  const rnd = mulberry32(fnv1a(String(key)));
  const meds = new Array(B);
  const tmp = new Array(s.length);
  for (let b = 0; b < B; b++) { for (let i = 0; i < s.length; i++) tmp[i] = s[Math.floor(rnd() * s.length)]; meds[b] = median(tmp); }
  const a = (1 - level) / 2;
  return { n: s.length, median: median(s), lo: quantile(meds, a), hi: quantile(meds, 1 - a), conclusive: s.length >= MIN_N };
}
const overlap = (x, y) => x && y && x.lo != null && y.lo != null && x.lo <= y.hi && y.lo <= x.hi;
const pct = (a, b) => (b ? (100 * a) / b : null);
const per10k = (a, views) => (views ? (10000 * a) / views : null);

// ------------------------------------------------------------------ formatting
const fmt = (x, p = 0) => (x == null || !Number.isFinite(x) ? '-' : Number(x).toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p }));
const ci = (b, p = 0) => (b && b.median != null ? `${fmt(b.median, p)} [${fmt(b.lo, p)}–${fmt(b.hi, p)}]` : '-');
/** Interval + its n, flagged 'not conclusive' below MIN_N (headline metrics). */
const ciN = (b, p = 0, unit = '') => (b && b.median != null ? `${ci(b, p)}${unit} (n=${b.n}${b.n < MIN_N ? ', not conclusive' : ''})` : '- (n=0, not conclusive)');
const istStamp = (ms) => `${D.istDate(ms)} ${D.istHM(ms)} IST`;

// ------------------------------------------------------------------ snapshots / cache
function listSnapshots(reportsDir) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(reportsDir); } catch (_) { return out; }
  for (const d of dirs) {
    const f = path.join(reportsDir, d, 'report.json');
    const o = D.rd(f);
    if (o && o.schema === SCHEMA && o.generated_at) out.push({ file: f, data: o, ms: Date.parse(o.generated_at) });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

// ------------------------------------------------------------------ metrics
function bucketDuration(s) { if (!num(s)) return 'unknown'; return s < 20 ? 'a <20 s' : s < 26 ? 'b 20–26 s' : s < 32 ? 'c 26–32 s' : s < 40 ? 'd 32–40 s' : 'e 40 s+'; }
function bucketFirstHit(s) { if (!num(s)) return 'unavailable'; return s <= 1 ? 'a ≤1.0 s' : s <= 1.5 ? 'b 1.0–1.5 s' : s <= 3 ? 'c 1.5–3.0 s' : 'd >3.0 s'; }

function attachStats(item, ig, yt) {
  const m = item.ig && item.ig.status === 'uploaded' && item.ig.media_id && ig.media[item.ig.media_id];
  const v = item.yt && item.yt.status === 'uploaded' && item.yt.video_id && !item.yt.deleted && yt.videos[item.yt.video_id];
  item.igs = m && num(m.views) ? m : null;
  item.yts = v && num(v.views) ? v : null;
  item.posted_ms = D.postedMs(item);
  return item;
}

function era(items, get, key) {
  items.forEach((r, k) => {
    const nb = [];
    for (let q = Math.max(0, k - 5); q <= Math.min(items.length - 1, k + 5); q++) if (q !== k && num(get(items[q]))) nb.push(get(items[q]));
    const m = median(nb);
    r[key] = num(get(r)) && m ? get(r) / m : null;
  });
}

function groupTable(name, items, keyFn) {
  const g = {};
  for (const r of items) { const k = keyFn(r); if (k == null) continue; (g[k] = g[k] || []).push(r); }
  const rows = Object.entries(g).map(([k, a]) => {
    const rest = items.filter((r) => !a.includes(r));
    const igB = bootstrapMedian(a.map((r) => r.igs && r.igs.views), `${name}|${k}|ig`);
    const ytB = bootstrapMedian(a.map((r) => r.yts && r.yts.views), `${name}|${k}|yt`);
    const igRest = bootstrapMedian(rest.map((r) => r.igs && r.igs.views), `${name}|${k}|ig|rest`);
    const ytRest = bootstrapMedian(rest.map((r) => r.yts && r.yts.views), `${name}|${k}|yt|rest`);
    const primary = igB.n ? 'ig' : 'yt';
    const own = primary === 'ig' ? igB : ytB, other = primary === 'ig' ? igRest : ytRest;
    const reasons = [];
    if (own.n < MIN_N) reasons.push(`n<${MIN_N}`);
    if (own.n && other.n && overlap(own, other)) reasons.push('interval overlaps the rest');
    if (!own.n) reasons.push('no view data');
    return {
      key: String(k).replace(/^[a-e] /, ''), sort: String(k), n: a.length, ig: igB, yt: ytB,
      ig_era: median(a.map((r) => r.era_ig)), yt_era: median(a.map((r) => r.era_yt)),
      ig_watch_pct: median(a.map((r) => (r.igs && num(r.igs.avg_watch_s) && r.video_s ? (100 * r.igs.avg_watch_s) / r.video_s : null))),
      conclusive: reasons.length === 0, not_conclusive_because: reasons, compared_on: primary,
    };
  });
  const ordered = /bucket|latency|duration/i.test(name) ? rows.sort((a, b) => a.sort.localeCompare(b.sort)) : rows.sort((a, b) => (b.ig.median || b.yt.median || 0) - (a.ig.median || a.yt.median || 0));
  ordered.forEach((r) => delete r.sort);
  return { name, n: items.length, rows: ordered };
}

function lastRun(runs, key) { const r = runs.filter((x) => x.run_key === key); return r.length ? r[r.length - 1] : null; }

/** Standings: service/season2 (core) when it exposes a usable function, else the latest published leaderboard of the season. */
function standingsFor({ root, def, jobs, nowMs }) {
  const errs = [];
  let mod = null;
  try { mod = require('./season2'); } catch (e) { if (!/Cannot find module/.test(e.message)) errs.push('service/season2: ' + e.message.slice(0, 120)); }
  if (mod && def.season === 2 && typeof mod.snapshot === 'function') {
    try {
      const snap = mod.snapshot({ sourceDir: path.join(root, 'output'), asOfIso: new Date(nowMs).toISOString(), exclude: D.loadExclude(root) });
      if (snap && Array.isArray(snap.standings) && snap.standings.length) {
        return { source: `service/season2.snapshot() (${snap.counted} counted of ${snap.scheduled} scheduled)`, rows: snap.standings.map(normStanding),
          note: snap.missing_slots && snap.missing_slots.length ? `missing slots: ${snap.missing_slots.slice(0, 12).join(', ')}` : null,
          extra: { weapon_of_week: snap.weapon_of_week, rise: snap.rise, fall: snap.fall, longest_streak: snap.longest_streak, remaining_battles: snap.remaining_battles, leader: snap.leader, leader_clinched: snap.leader_clinched } };
      }
    } catch (e) { errs.push(`service/season2.snapshot(): ${String(e.message).slice(0, 120)}`); }
  }
  const lbs = jobs.filter((j) => j.type === 'leaderboard').map((j) => ({ j, o: D.rd(j.leaderboard_file) }))
    .filter((x) => x.o && x.o.season && Number(x.o.season.n) === def.season && Array.isArray(x.o.standings) && x.j.yt && x.j.yt.status === 'uploaded')
    .sort((a, b) => a.j.dir_date.localeCompare(b.j.dir_date));
  if (lbs.length) {
    const last = lbs[lbs.length - 1];
    return { source: `published leaderboard ${last.j.dir_date} (week ${last.o.week}, ${last.o.total_battles} counted battles, cut-off ${last.o.cutoff || '?'})`, rows: last.o.standings.map(normStanding), note: errs.join('; ') || null };
  }
  return { source: null, rows: [], note: (mod ? 'service/season2 present but no usable standings function' : 'omitted: service/season2 not present and no published leaderboard of this season yet') + (errs.length ? ' (' + errs.join('; ') + ')' : '') };
}
const normStanding = (s, i) => ({ rank: s.rank || i + 1, weapon: s.weapon || s.id || s.name, wins: s.wins ?? s.w ?? null, losses: s.losses ?? s.l ?? null, points: s.points ?? null, win_pct: s.win_pct ?? null, streak: s.streak ?? null });

function computeReport({ def, jobs, runs, challenges, ig, yt, nowMs, snapshots = [], platformNote = {} }) {
  const byKey = {};
  for (const j of jobs) if (j.type === 'battle' && j.run_key) (byKey[j.run_key] = byKey[j.run_key] || []).push(j);
  const inSeason = (ms) => num(ms) && ms > def.start_ms && ms <= def.end_ms;

  // ---- official slots
  const slots = def.slots.map((s) => {
    const job = D.pickJob(byKey[s.run_key] || []);
    const row = { slot_id: s.slot_id, battle: s.battle, run_key: s.run_key, slot_ist: istStamp(s.slot_ms), slot_ms: s.slot_ms, job_id: job ? job.job_id : null };
    const pub = job && D.isPublished(job);
    const postMs = pub ? D.postedMs(job) : null;
    if (s.slot_ms > nowMs) row.state = 'scheduled';
    else if (pub) { row.late_h = Math.round(((postMs - s.slot_ms) / D.HOUR) * 100) / 100; row.state = row.late_h <= 1 ? 'on_time' : row.late_h <= 24 ? 'late_1_24h' : 'late_24h_plus'; }
    else if (nowMs - s.slot_ms < D.HOUR) row.state = 'in_progress';
    else {
      row.state = 'missed';
      const lr = lastRun(runs, s.run_key);
      row.cause = lr ? `${lr.status}${lr.stage ? ' at ' + lr.stage : ''}${lr.error ? ': ' + String(lr.error).slice(0, 140) : ''}` : (job ? `job ${job.status || 'rendered'} but not published` : 'no job and no run record');
    }
    if (pub) row.yt_late_h = job.yt && job.yt.uploaded_at ? Math.round(((Date.parse(job.yt.uploaded_at) - s.slot_ms) / D.HOUR) * 100) / 100 : null;
    if (pub) row.ig_late_h = job.ig && job.ig.status === 'uploaded' && job.ig.uploaded_at ? Math.round(((Date.parse(job.ig.uploaded_at) - s.slot_ms) / D.HOUR) * 100) / 100 : null;
    row.item = pub ? attachStats(Object.assign({}, job, { slot_id: s.slot_id, battle: s.battle }), ig, yt) : null;
    return row;
  });
  const count = (st) => slots.filter((s) => s.state === st).length;
  const due = slots.filter((s) => ['on_time', 'late_1_24h', 'late_24h_plus', 'missed'].includes(s.state));
  const publishedSlots = slots.filter((s) => s.item);
  const official = publishedSlots.map((s) => s.item).filter((i) => !(i.yt && i.yt.deleted)).sort((a, b) => a.posted_ms - b.posted_ms);
  era(official, (r) => r.igs && r.igs.views, 'era_ig');
  era(official, (r) => r.yts && r.yts.views, 'era_yt');
  for (const r of official) r.age_h = (nowMs - r.posted_ms) / D.HOUR;

  // ---- extras (outside the table) + leaderboards in the season window
  const officialKeys = new Set(def.slots.map((s) => s.run_key));
  const extrasJobs = [];
  for (const [k, list] of Object.entries(byKey)) {
    if (officialKeys.has(k)) continue;
    const kind = D.kindOf(k);
    if (kind === 'slot' || kind === 'other') continue;   // a slot key off the manifest is not an extra
    const j = D.pickJob(list);
    if (j && D.isPublished(j) && inSeason(D.postedMs(j))) extrasJobs.push(attachStats(Object.assign({}, j), ig, yt));
  }
  const lbs = jobs.filter((j) => j.type === 'leaderboard' && D.isPublished(j) && inSeason(D.postedMs(j))).map((j) => attachStats(Object.assign({}, j), ig, yt));
  const ch = challenges.filter((c) => inSeason(Date.parse(c.created_at) || D.postedMs(c)) || (c.run_key && inSeason(D.slotMs(c.run_key))));
  const extras = {};
  for (const kind of ['exhibition', 'community_pick', 'bracket', 'challenge']) {
    const a = extrasJobs.filter((j) => j.kind === kind);
    extras[kind] = { n: a.length, ig_views: sum(a.map((r) => r.igs && r.igs.views)), yt_views: sum(a.map((r) => r.yts && r.yts.views)),
      items: a.map((r) => ({ run_key: r.run_key, job_id: r.job_id, title: r.title, scenario_id: r.scenario_id, arena: r.arena, ig_views: r.igs ? r.igs.views : null, yt_views: r.yts ? r.yts.views : null })) };
  }
  extras.challenge_records = ch.map((c) => ({ file: c.file, run_key: c.run_key, challenge_id: c.challenge_id, objective: c.objective, result: c.result }));
  extras.leaderboards = lbs.map((r) => ({ run_key: r.run_key, title: r.title, ig_views: r.igs ? r.igs.views : null, ig_type: r.igs ? r.igs.type : null, yt_views: r.yts ? r.yts.views : null }));

  // ---- reliability
  const allPosts = [...official, ...extrasJobs, ...lbs];
  const postDays = new Set(allPosts.map((r) => D.istDate(r.posted_ms)));
  // Days are counted from the first full season day (S1: 2 Nov; S2: 30 Nov) to yesterday/today.
  const firstDay = Math.max(def.slots.length ? def.slots[0].slot_ms : def.start_ms, def.start_ms + D.DAY - 1);
  const lastDay = Math.min(nowMs - D.HOUR, def.end_ms);
  const days = [];
  for (let t = firstDay; t <= lastDay; t += D.DAY) days.push(D.istDate(t));
  const emptyDays = days.filter((d) => !postDays.has(d));
  const perDay = {}; for (const r of allPosts) { const d = D.istDate(r.posted_ms); perDay[d] = (perDay[d] || 0) + 1; }
  const reliability = {
    slot_source: def.slot_source, scheduled_total: slots.length, due: due.length, published: publishedSlots.length,
    on_time: count('on_time'), late_1_24h: count('late_1_24h'), late_24h_plus: count('late_24h_plus'), missed: count('missed'),
    in_progress: count('in_progress'), still_scheduled: count('scheduled'),
    on_time_pct_of_due: pct(count('on_time'), due.length), on_time_pct_of_published: pct(count('on_time'), publishedSlots.length),
    missed_slots: slots.filter((s) => s.state === 'missed').map((s) => ({ slot_id: s.slot_id, run_key: s.run_key, slot_ist: s.slot_ist, cause: s.cause })),
    late_slots: slots.filter((s) => /^late/.test(s.state)).map((s) => ({ slot_id: s.slot_id, run_key: s.run_key, late_h: s.late_h })),
    days_counted: days.length, empty_days: emptyDays, max_posts_one_day: Object.values(perDay).length ? Math.max(...Object.values(perDay)) : 0,
    deleted_excluded: publishedSlots.filter((s) => s.item.yt && s.item.yt.deleted).map((s) => s.run_key),
  };

  // ---- Instagram (official battle Reels)
  const igItems = official.filter((r) => r.igs);
  const igViews = igItems.map((r) => r.igs.views);
  const igTot = (k) => sum(igItems.map((r) => r.igs[k]));
  const watch = igItems.filter((r) => num(r.igs.avg_watch_s));
  const prev = snapshots.filter((s) => s.ms < nowMs && s.data.platform && s.data.platform.instagram && s.data.platform.instagram.account && num(s.data.platform.instagram.account.followers_count)).pop() || null;
  const seasonBase = snapshots.filter((s) => s.ms <= def.start_ms + 12 * D.HOUR && s.data.platform && s.data.platform.instagram && s.data.platform.instagram.account && num(s.data.platform.instagram.account.followers_count)).pop() || null;
  const fNow = ig.account && num(ig.account.followers_count) ? ig.account.followers_count : null;
  const followsSum = ig.follows_metric === 'available' ? sum(igItems.map((r) => r.igs.follows)) : null;
  const seasonGained = fNow != null && seasonBase ? fNow - seasonBase.data.platform.instagram.account.followers_count : null;
  const igViewsTotal = sum(igViews);
  const instagram = {
    available: igItems.length > 0, source: platformNote.instagram || null, errors: ig.errors || [],
    n: igItems.length, total_views: igViewsTotal,
    median: bootstrapMedian(igViews, 'ig|median'),
    percentiles: { p10: quantile(igViews, 0.1), p25: quantile(igViews, 0.25), p50: quantile(igViews, 0.5), p75: quantile(igViews, 0.75), p90: quantile(igViews, 0.9) },
    max: igViews.length ? Math.max(...igViews) : null, over_10k: igViews.filter((v) => v > 10000).length,
    avg_watch_s: bootstrapMedian(watch.map((r) => r.igs.avg_watch_s), 'ig|watch_s'),
    avg_watch_pct: bootstrapMedian(watch.filter((r) => r.video_s).map((r) => (100 * r.igs.avg_watch_s) / r.video_s), 'ig|watch_pct'),
    likes: igTot('likes'), comments: igTot('comments'), shares: igTot('shares'), saves: igTot('saved'), reach: igTot('reach'),
    per_10k: { likes: per10k(igTot('likes'), igViewsTotal), comments: per10k(igTot('comments'), igViewsTotal), shares: per10k(igTot('shares'), igViewsTotal), saves: per10k(igTot('saved'), igViewsTotal) },
    followers_now: fNow,
    followers_gained: fNow == null ? 'unavailable (no Instagram account data)' : prev ? fNow - prev.data.platform.instagram.account.followers_count : 'baseline',
    followers_gained_since: prev ? prev.data.generated_at : null,
    followers_gained_season: seasonGained, season_baseline_at: seasonBase ? seasonBase.data.generated_at : null,
    per_reel_follows_sum: followsSum, follows_metric: ig.follows_metric || 'unknown',
  };
  const fBasis = seasonGained != null ? { v: seasonGained, src: `account followers since the report of ${seasonBase.data.generated_at.slice(0, 10)}` } : followsSum != null ? { v: followsSum, src: 'sum of per-Reel follows insight' } : null;
  instagram.per_10k.followers = fBasis && igViewsTotal ? per10k(fBasis.v, igViewsTotal) : null;
  instagram.per_10k.followers_basis = fBasis ? fBasis.src : 'baseline (no season-start follower snapshot and no per-Reel follows metric yet)';

  // ---- YouTube
  const ytItems = official.filter((r) => r.yts);
  const ytViews = ytItems.map((r) => r.yts.views);
  const prevYt = snapshots.filter((s) => s.ms < nowMs && s.data.platform && s.data.platform.youtube && num(s.data.platform.youtube.channel_follower_count)).pop() || null;
  const subsNow = num(yt.channel_follower_count) ? yt.channel_follower_count : null;
  const youtube = {
    available: ytItems.length > 0, source: platformNote.youtube || null, errors: yt.errors || [],
    n: ytItems.length, total_views: sum(ytViews), median: bootstrapMedian(ytViews, 'yt|median'),
    percentiles: { p10: quantile(ytViews, 0.1), p25: quantile(ytViews, 0.25), p50: quantile(ytViews, 0.5), p75: quantile(ytViews, 0.75), p90: quantile(ytViews, 0.9) },
    max: ytViews.length ? Math.max(...ytViews) : null, over_2k: ytViews.filter((v) => v > 2000).length,
    comments: sum(ytItems.map((r) => r.yts.comments)), likes: sum(ytItems.map((r) => r.yts.likes)),
    per_10k: { comments: per10k(sum(ytItems.map((r) => r.yts.comments)), sum(ytViews)), likes: per10k(sum(ytItems.map((r) => r.yts.likes)), sum(ytViews)) },
    subscribers_public: subsNow,
    subscribers_public_change: subsNow == null ? null : prevYt ? subsNow - prevYt.data.platform.youtube.channel_follower_count : 'baseline',
    analytics: { retention: YT_ANALYTICS_UNAVAILABLE, swipe_away: YT_ANALYTICS_UNAVAILABLE, traffic_sources: YT_ANALYTICS_UNAVAILABLE, subscribers_gained: YT_ANALYTICS_UNAVAILABLE, watch_time: YT_ANALYTICS_UNAVAILABLE },
  };

  // ---- groups (official battles older than 48 h, like the Season 1 report)
  const mature = official.filter((r) => r.age_h > MATURE_H);
  const fhAvail = official.filter((r) => num(r.first_damage_s)).length;
  const groups = [
    groupTable('matchup', mature, (r) => r.scenario_id),
    groupTable('arena', mature, (r) => r.arena),
    groupTable('ability count', mature, (r) => r.ability_shape),
    groupTable('video duration bucket', mature, (r) => bucketDuration(r.video_s)),
    groupTable('first-hit latency bucket', mature, (r) => bucketFirstHit(r.first_damage_s)),
    groupTable('cold-open type', mature, (r) => r.cold_open || 'not recorded'),
  ];
  // Season 2 creative factors (battle.json content.planned / content.actual); only when recorded.
  const withContent = official.filter((r) => r.content);
  if (withContent.length) {
    const cm = mature.filter((r) => r.content);
    groups.push(
      groupTable('ruleset', cm, (r) => r.content.ruleset),
      groupTable('start sides', cm, (r) => (r.content.swap_sides ? 'swapped' : 'standard')),
      groupTable('vote prompt', cm, (r) => r.content.vote_prompt || 'none'),
      groupTable('arena event', cm, (r) => r.content.arena_event || 'none'),
      groupTable('plan followed', cm, (r) => (r.content.deviations.length ? 'deviated' : 'as planned')));
  }
  const content = {
    recorded: withContent.length, of: official.length,
    as_planned: withContent.filter((r) => !r.content.deviations.length).length,
    deviations: withContent.filter((r) => r.content.deviations.length).map((r) => ({ slot_id: r.slot_id, fields: r.content.deviations })),
    note: withContent.length ? 'battle.json content block: planned = manifest slot, actual = rendered' : 'unavailable (no battle.json content block; Season 1 jobs have none)',
  };
  const firstHit = {
    available: fhAvail, of: official.length,
    sources: { result_json: official.filter((r) => r.first_damage_src === 'result.json').length, events_json: official.filter((r) => r.first_damage_src === 'events.json').length },
    median: bootstrapMedian(official.map((r) => r.first_damage_s), 'firsthit'), p90: quantile(official.map((r) => r.first_damage_s), 0.9),
    note: fhAvail ? 'first confirmed damage (s after FIGHT): result.json first_damage_s when recorded, else the first damage event in events.json' : 'unavailable (no first_damage_s in result.json and no events.json)',
  };
  const duration = { median: bootstrapMedian(official.map((r) => r.video_s), 'video_s'), p90: quantile(official.map((r) => r.video_s), 0.9), n: official.filter((r) => num(r.video_s)).length };

  // ---- top / bottom
  const ranked = igItems.filter((r) => r.age_h > 24).sort((a, b) => b.igs.views - a.igs.views);
  const brief = (r) => r && { slot_id: r.slot_id, run_key: r.run_key, title: r.title, scenario_id: r.scenario_id, arena: r.arena, abilities: r.ability_shape, video_s: r.video_s, ig_views: r.igs ? r.igs.views : null, yt_views: r.yts ? r.yts.views : null, permalink: r.igs ? r.igs.permalink : null };
  const ytRanked = ytItems.filter((r) => r.age_h > 24).sort((a, b) => b.yts.views - a.yts.views);

  // ---- channel totals (every published post since the channel started; Season 1 report method)
  const allPub = jobs.filter((j) => D.isPublished(j) && !(j.yt && j.yt.deleted)).map((j) => attachStats(Object.assign({}, j), ig, yt));
  const allIgV = allPub.map((r) => r.igs && r.igs.views).filter(num);
  const battlesAll = allPub.filter((r) => r.type === 'battle');
  const channel = {
    ig_posts_with_stats: allIgV.length, ig_views: sum(allIgV), yt_shorts_with_stats: allPub.filter((r) => r.yts).length, yt_views: sum(allPub.map((r) => r.yts && r.yts.views)),
    ig_battle_median: median(battlesAll.map((r) => r.igs && r.igs.views)), yt_battle_median: median(battlesAll.map((r) => r.yts && r.yts.views)),
    ig_battles_over_10k: battlesAll.filter((r) => r.igs && r.igs.views > 10000).length,
    ig_comments: sum(allPub.map((r) => r.igs && r.igs.comments)), yt_comments: sum(allPub.map((r) => r.yts && r.yts.comments)),
    ig_followers_per_10k_views_all_time: fNow != null && sum(allIgV) ? per10k(fNow, sum(allIgV)) : null,
    complete: Object.keys(ig.media || {}).length > 0 && allPub.filter((r) => r.ig && r.ig.status === 'uploaded').every((r) => r.igs),
  };

  // ---- targets (season 2) or baselines (other seasons)
  const elapsed = slots.length ? due.length / slots.length : 0;
  const proj = (v) => (num(v) && elapsed > 0 ? v / elapsed : null);
  const nowVal = {
    on_time: reliability.on_time_pct_of_due, empty_days: emptyDays.length, battles: publishedSlots.length, ig_median: instagram.median.median, ig_10k: instagram.over_10k,
    ig_watch_pct: instagram.avg_watch_pct.median, ig_total: instagram.total_views, ig_followers: fNow, ig_comments: instagram.comments, yt_median: youtube.median.median,
    yt_2k: youtube.over_2k, yt_subs: subsNow, yt_comments: youtube.comments,
  };
  const targets = def.targets ? TARGETS.map((t) => {
    const v = nowVal[t.id];
    const p = t.kind === 'count' ? proj(v) : null;
    let status;
    if (v == null) status = 'no data';
    else if (t.kind === 'max') status = v <= t.max ? 'met' : 'missed';
    else if (t.kind === 'count') status = v >= t.min ? 'met' : p != null && p >= t.min ? 'on pace' : 'behind';
    else if (t.kind === 'range') status = v >= t.min && v <= t.max ? 'met' : v > t.max ? 'above' : 'below';
    else status = v >= t.min ? 'met' : 'below';
    return Object.assign({}, t, { value: v, projected: p, status });
  }) : null;

  return {
    schema: SCHEMA, generated_at: new Date(nowMs).toISOString(), season: def.season,
    window: { start: new Date(def.start_ms).toISOString(), end: new Date(def.end_ms).toISOString(), start_ist: istStamp(def.start_ms), end_ist: istStamp(def.end_ms) },
    reliability, instagram, youtube, groups, content, first_hit: firstHit, video_duration: duration,
    top: { ig: brief(ranked[0]), ig_bottom: brief(ranked[ranked.length - 1]), yt: brief(ytRanked[0]), yt_bottom: brief(ytRanked[ytRanked.length - 1]) },
    top_list: ranked.slice(0, 3).map(brief), bottom_list: ranked.slice(-3).reverse().map(brief),
    extras, channel, targets, baselines_s1: S1_BASELINES, standings: null,
    items: official.map((r) => ({ slot_id: r.slot_id, run_key: r.run_key, job_id: r.job_id, posted: new Date(r.posted_ms).toISOString(), scenario_id: r.scenario_id, arena: r.arena, abilities: r.ability_shape, cold_open: r.cold_open, video_s: r.video_s, first_damage_s: r.first_damage_s, winner: r.winner, ig_views: r.igs ? r.igs.views : null, ig_avg_watch_s: r.igs ? r.igs.avg_watch_s : null, yt_views: r.yts ? r.yts.views : null, era_ig: r.era_ig, era_yt: r.era_yt, title: r.title })),
    slots: slots.map((s) => ({ slot_id: s.slot_id, run_key: s.run_key, slot_ist: s.slot_ist, state: s.state, late_h: s.late_h ?? null, job_id: s.job_id, cause: s.cause || null })),
    unavailable: {
      youtube_analytics: YT_ANALYTICS_UNAVAILABLE,
      first_hit: fhAvail ? null : firstHit.note,
      instagram: instagram.available ? null : 'unavailable (' + ((ig.errors && ig.errors[0]) || platformNote.instagram || 'no Instagram stats') + ')',
      youtube_public: youtube.available ? null : 'unavailable (' + ((yt.errors && yt.errors[0]) || platformNote.youtube || 'no YouTube stats') + ')',
    },
  };
}

// ------------------------------------------------------------------ markdown
function renderMarkdown(r) {
  const L = [];
  const p = (...a) => L.push(a.join(''));
  const R = r.reliability, I = r.instagram, Y = r.youtube;
  p(`# Season ${r.season} report`);
  p('');
  p(`Generated ${r.generated_at} · season window ${r.window.start_ist} → ${r.window.end_ist}.`);
  p(`Data: engine job records (read-only) · Instagram: ${I.source || '-'} · YouTube: ${Y.source || '-'}.`);
  p('Official battles only in sections 1–5; extra content (exhibitions, community picks, bracket, challenges, leaderboards) is in section 7.');
  p(`Intervals are medians with a seeded bootstrap 80% interval [p10–p90 of ${BOOT} resamples]. A group is **not conclusive** when n < ${MIN_N} or its interval overlaps the interval of all other battles.`);
  p('');
  if (r.targets) {
    p('## Targets (Season 2 brief §16, stretch outcomes)');
    p('');
    p('| target | goal | now | projected end of season | status |');
    p('|---|---|---|---|---|');
    for (const t of r.targets) {
      const goal = t.kind === 'max' ? `≤ ${fmt(t.max)}` : t.max != null ? `${fmt(t.min)}–${fmt(t.max)}` : `≥ ${fmt(t.min)}${t.unit || ''}`;
      p(`| ${t.label} | ${goal} | ${t.value == null ? '-' : fmt(t.value, t.unit === '%' ? 1 : 0) + (t.unit || '')} | ${t.projected == null ? '' : fmt(t.projected)} | ${t.status} |`);
    }
    p('');
    p('Projection = value ÷ share of slots already due (linear; only for counts). Followers/subscribers are account totals.');
    p('');
  }
  p('## 1. Reliability (official slots)');
  p('');
  p(`Slot list: ${R.slot_source}.`);
  p('');
  p('| | count |');
  p('|---|---|');
  p(`| scheduled (whole season) | ${R.scheduled_total} |`);
  p(`| due so far | ${R.due} |`);
  p(`| published | ${R.published} |`);
  p(`| on time (within 1 h of slot) | ${R.on_time} (${fmt(R.on_time_pct_of_due, 1)}% of due, ${fmt(R.on_time_pct_of_published, 1)}% of published) |`);
  p(`| 1–24 h late | ${R.late_1_24h} |`);
  p(`| more than a day late | ${R.late_24h_plus} |`);
  p(`| missed (due, not published) | ${R.missed} |`);
  if (R.in_progress) p(`| in progress (slot started < 1 h ago) | ${R.in_progress} |`);
  p(`| days with zero posts | ${R.empty_days.length}${R.empty_days.length ? ' (' + R.empty_days.join(', ') + ')' : ''} of ${R.days_counted} |`);
  p(`| most posts in one day | ${R.max_posts_one_day} |`);
  p('');
  if (R.missed_slots.length) {
    p('Missed slots:');
    for (const m of R.missed_slots) p(`- ${m.slot_id} ${m.run_key} (${m.slot_ist}): ${m.cause}`);
    p('');
  }
  if (R.deleted_excluded.length) { p(`Deleted from YouTube (counted for reliability, left out of view stats): ${R.deleted_excluded.join(', ')}`); p(''); }
  p('## 2. Instagram (official battle Reels)');
  p('');
  if (!I.available) { p(`Instagram stats ${r.unavailable.instagram}.`); p(''); p('| metric | value |'); p('|---|---|'); }
  else {
    p('| metric | value |');
    p('|---|---|');
    p(`| Reels with stats | ${I.n} |`);
    p(`| total views | ${fmt(I.total_views)} |`);
    p(`| median views [80% interval] | ${ciN(I.median)} |`);
    p(`| p10 / p25 / p50 / p75 / p90 | ${['p10', 'p25', 'p50', 'p75', 'p90'].map((k) => fmt(I.percentiles[k])).join(' / ')} |`);
    p(`| best | ${fmt(I.max)} |`);
    p(`| Reels > 10k | ${I.over_10k} |`);
    p(`| avg watch time, median per Reel | ${ciN(I.avg_watch_s, 1, ' s')} |`);
    p(`| avg watch %, median per Reel | ${ciN(I.avg_watch_pct, 1, ' %')} |`);
    p(`| likes / comments / shares / saves | ${fmt(I.likes)} / ${fmt(I.comments)} / ${fmt(I.shares)} / ${fmt(I.saves)} |`);
    p(`| per 10k views: comments / shares / saves / likes | ${fmt(I.per_10k.comments, 2)} / ${fmt(I.per_10k.shares, 2)} / ${fmt(I.per_10k.saves, 2)} / ${fmt(I.per_10k.likes, 1)} |`);
    p(`| followers per 10k views | ${I.per_10k.followers == null ? I.per_10k.followers_basis : fmt(I.per_10k.followers, 2) + ' (' + I.per_10k.followers_basis + ')'} |`);
  }
  p(`| account followers now | ${I.followers_now == null ? 'unavailable' : fmt(I.followers_now)} |`);
  p(`| followers gained | ${typeof I.followers_gained === 'number' ? (I.followers_gained >= 0 ? '+' : '') + I.followers_gained + ' since the report of ' + I.followers_gained_since : I.followers_gained} |`);
  if (I.followers_gained_season != null) p(`| followers gained this season | ${I.followers_gained_season} (baseline report ${I.season_baseline_at}) |`);
  p(`| per-Reel follows metric | ${I.follows_metric}${I.per_reel_follows_sum != null ? ' (sum ' + I.per_reel_follows_sum + ')' : ''} |`);
  p('');
  if (I.errors.length) { p(`Instagram notes: ${I.errors.join('; ')}`); p(''); }
  p('## 3. YouTube (official battle Shorts)');
  p('');
  if (!Y.available) { p(`YouTube public stats ${r.unavailable.youtube_public}.`); p(''); p('| metric | value |'); p('|---|---|'); }
  else {
    p('| metric | value |');
    p('|---|---|');
    p(`| Shorts with stats | ${Y.n} |`);
    p(`| total views | ${fmt(Y.total_views)} |`);
    p(`| median views [80% interval] | ${ciN(Y.median)} |`);
    p(`| p10 / p25 / p50 / p75 / p90 | ${['p10', 'p25', 'p50', 'p75', 'p90'].map((k) => fmt(Y.percentiles[k])).join(' / ')} |`);
    p(`| best | ${fmt(Y.max)} |`);
    p(`| Shorts > 2k | ${Y.over_2k} |`);
    p(`| comments / likes | ${fmt(Y.comments)} / ${fmt(Y.likes)} |`);
    p(`| per 10k views: comments / likes | ${fmt(Y.per_10k.comments, 2)} / ${fmt(Y.per_10k.likes, 1)} |`);
    p(`| subscribers (public, rounded by YouTube) | ${Y.subscribers_public == null ? '-' : fmt(Y.subscribers_public)}${typeof Y.subscribers_public_change === 'number' ? ' (' + (Y.subscribers_public_change >= 0 ? '+' : '') + Y.subscribers_public_change + ' since last report)' : Y.subscribers_public_change === 'baseline' ? ' (baseline)' : ''} |`);
  }
  for (const [k, v] of Object.entries(Y.analytics)) p(`| ${k.replace(/_/g, ' ')} | ${v} |`);
  p('');
  if (Y.errors.length) { p(`YouTube notes: ${Y.errors.join('; ')}`); p(''); }
  p('## 4. Pace and first hit (official battles)');
  p('');
  p(`- Rendered video length: median ${ciN(r.video_duration.median, 1, ' s')}, p90 ${fmt(r.video_duration.p90, 1)} s (n=${r.video_duration.n}; S2 goal median 20–32 s, p90 < 40 s).`);
  p(`- First-hit latency: ${r.first_hit.available ? `median ${ciN(r.first_hit.median, 2, ' s')}, p90 ${fmt(r.first_hit.p90, 2)} s (n=${r.first_hit.available}/${r.first_hit.of}; ${r.first_hit.sources.result_json} from result.json, ${r.first_hit.sources.events_json} from events.json; goal median ≤ 1 s, p90 ≤ 1.5 s)` : r.first_hit.note}.`);
  p('');
  p(`## 5. Performance by group (official battles posted > ${MATURE_H} h ago)`);
  p('');
  for (const g of r.groups) {
    p(`### ${g.name} (n=${g.n})`);
    p('');
    p('| group | n | IG median [80%] | IG era | IG watch % | YT median [80%] | YT era | conclusive? |');
    p('|---|---|---|---|---|---|---|---|');
    for (const x of g.rows) p(`| ${x.key} | ${x.n} | ${ci(x.ig)} | ${fmt(x.ig_era, 2)} | ${fmt(x.ig_watch_pct)} | ${ci(x.yt)} | ${fmt(x.yt_era, 2)} | ${x.conclusive ? 'yes' : 'not conclusive (' + x.not_conclusive_because.join(', ') + ')'} |`);
    if (!g.rows.length) p('| (no battles older than 48 h) | 0 | - | - | - | - | - | not conclusive |');
    p('');
  }
  p('Era = views ÷ median of the ±5 neighbouring official posts (removes account growth over time).');
  p('');
  p('## 6. Standings');
  p('');
  if (r.standings && r.standings.rows.length) {
    p(`Source: ${r.standings.source}.`);
    p('');
    p('| # | weapon | W | L | points | win % |');
    p('|---|---|---|---|---|---|');
    for (const s of r.standings.rows) p(`| ${s.rank} | ${String(s.weapon).toUpperCase()} | ${s.wins ?? '-'} | ${s.losses ?? '-'} | ${s.points ?? '-'} | ${s.win_pct == null ? '-' : fmt(s.win_pct, 1)} |`);
  } else p(`Standings ${r.standings ? r.standings.note : 'omitted'}.`);
  const X = r.standings && r.standings.extra;
  if (X) {
    p('');
    p(`Weapon of the week: ${X.weapon_of_week ? `${String(X.weapon_of_week.weapon).toUpperCase()} ${X.weapon_of_week.wins}/${X.weapon_of_week.played}` : '-'} · longest streak: ${X.longest_streak ? `${String(X.longest_streak.weapon).toUpperCase()} ${X.longest_streak.wins}` : '-'} · remaining battles: ${X.remaining_battles ?? '-'} · leader clinched: ${X.leader_clinched ? 'yes' : 'no'}.`);
  }
  if (r.standings && r.standings.note && r.standings.rows.length) { p(''); p(`Note: ${r.standings.note}.`); }
  p('');
  if (r.content) {
    p('### Season 2 content plan (battle.json content block)');
    p('');
    if (r.content.recorded) {
      p(`${r.content.recorded}/${r.content.of} official battles carry a content block; ${r.content.as_planned} rendered as planned.`);
      for (const d of r.content.deviations.slice(0, 20)) p(`- ${d.slot_id}: ${d.fields.join(', ')} differ from the plan`);
    } else p(`Content factors ${r.content.note}.`);
    p('');
  }
  p('## 7. Extra content (outside the official table)');
  p('');
  const E = r.extras;
  p('| kind | posts | IG views | YT views |');
  p('|---|---|---|---|');
  for (const k of ['exhibition', 'community_pick', 'bracket', 'challenge']) p(`| ${k.replace('_', ' ')} | ${E[k].n} | ${fmt(E[k].ig_views)} | ${fmt(E[k].yt_views)} |`);
  p(`| leaderboard | ${E.leaderboards.length} | ${fmt(sum(E.leaderboards.map((x) => x.ig_views)))} | ${fmt(sum(E.leaderboards.map((x) => x.yt_views)))} |`);
  p('');
  for (const k of ['exhibition', 'community_pick', 'bracket', 'challenge']) for (const x of E[k].items) p(`- ${k}: ${x.run_key} ${x.title || x.scenario_id || ''} · IG ${fmt(x.ig_views)} · YT ${fmt(x.yt_views)}`);
  for (const x of E.leaderboards) p(`- leaderboard: ${x.run_key} · IG ${fmt(x.ig_views)}${x.ig_type ? ' (' + x.ig_type + ')' : ''} · YT ${fmt(x.yt_views)}`);
  if (E.challenge_records.length) for (const c of E.challenge_records) p(`- challenge record ${c.file}: ${c.objective || c.challenge_id || ''} → ${c.result == null ? 'no result recorded' : c.result}`);
  p('');
  p('## 8. Top and bottom (IG views, official battles posted > 24 h ago)');
  p('');
  for (const [lab, list] of [['top', r.top_list], ['bottom', r.bottom_list]]) for (const x of list) p(`- ${lab}: ${x.slot_id} ${x.title || x.scenario_id} · ${x.arena} · ${x.abilities} · ${fmt(x.video_s)} s · IG ${fmt(x.ig_views)} · YT ${fmt(x.yt_views)}`);
  if (!r.top_list.length) p('- none yet');
  p('');
  p('## 9. Channel totals (every published post since the channel started)');
  p('');
  const C = r.channel;
  p(`- Instagram: ${C.ig_posts_with_stats} posts with stats, ${fmt(C.ig_views)} views, battle median ${fmt(C.ig_battle_median)}, battles > 10k ${C.ig_battles_over_10k}, comments ${fmt(C.ig_comments)}, followers per 10k views (all-time) ${fmt(C.ig_followers_per_10k_views_all_time, 2)}${C.complete ? '' : ' (incomplete: some posts have no stats in this run)'}.`);
  p(`- YouTube: ${C.yt_shorts_with_stats} Shorts with stats, ${fmt(C.yt_views)} views, battle median ${fmt(C.yt_battle_median)}, comments ${fmt(C.yt_comments)}.`);
  p('');
  p('## 10. Unavailable / caveats');
  p('');
  p(`- YouTube Analytics (retention, viewed vs swiped away, traffic sources, subscribers gained, watch time): ${YT_ANALYTICS_UNAVAILABLE}.`);
  for (const [k, v] of Object.entries(r.unavailable)) if (v && k !== 'youtube_analytics') p(`- ${k.replace(/_/g, ' ')}: ${v}.`);
  p('- Views of the newest posts are still growing; they are in the totals but not in the group tables (> 48 h only).');
  p(`- Season 1 baselines: IG median ${fmt(S1_BASELINES.ig_median)}, Reels > 10k 8/56, IG avg watch ${S1_BASELINES.ig_watch_pct}%, followers per 10k views ${S1_BASELINES.ig_followers_per_10k}, YT median ${fmt(S1_BASELINES.yt_median)}, Shorts > 2k ${S1_BASELINES.yt_2k}, on time ${S1_BASELINES.on_time_pct}%.`);
  p('');
  return L.join('\n');
}

// ------------------------------------------------------------------ orchestration
function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(t));
}

/**
 * Build (and by default write) the report.
 * opts: root (data root), season (number; default = current), out (dir), reportsDir (snapshot
 * folder; default dirname(out)), offline (no network), fetch, ytRunner, igCreds, cfg (engine
 * config, for creds), nowMs, write, scope ('all' | 'season'), networkTimeoutMs.
 */
async function buildReport(opts = {}) {
  const root = path.resolve(opts.root || D.CODE_ROOT);
  const nowMs = opts.nowMs || Date.now();
  const exclude = D.loadExclude(root);
  const jobs = D.readJobs(root, { exclude });
  const runs = D.readRuns(root);
  const challenges = D.readChallenges(root);
  const season = Number(opts.season) || D.currentSeason({ root, nowMs });
  const def = D.seasonDef({ root, season, jobs, runs, nowMs });
  const out = path.resolve(opts.out || path.join(root, 'output', 'reports', D.istDate(nowMs)));
  const reportsDir = path.resolve(opts.reportsDir || path.dirname(out));
  const snapshots = listSnapshots(reportsDir).filter((s) => s.ms < nowMs);
  const creds = opts.igCreds || P.instagramCreds({ cfg: opts.cfg || null, root });
  const scrub = P.makeScrub(creds.token);
  const cached = snapshots.filter((s) => s.data.platform).pop() || null;
  const fromCache = (k) => (cached && cached.data.platform[k]) || null;
  let ig = { account: null, media: {}, errors: [], calls: 0 };
  let yt = { videos: {}, errors: [], calls: 0, channel_follower_count: null };
  const note = {};
  if (opts.offline) {
    const ci2 = fromCache('instagram'), cy = fromCache('youtube');
    if (ci2) { ig = ci2; note.instagram = `cached from the report of ${cached.data.generated_at} (offline)`; } else { note.instagram = 'offline, no cached stats'; ig.errors = ['offline and no cached platform stats']; }
    if (cy) { yt = cy; note.youtube = `cached from the report of ${cached.data.generated_at} (offline)`; } else { note.youtube = 'offline, no cached stats'; yt.errors = ['offline and no cached platform stats']; }
  } else {
    const scopeSeason = opts.scope === 'season';
    const inScope = (j) => { const t = D.postedMs(j); return !scopeSeason || (t && t > def.start_ms && t <= def.end_ms); };
    const pub = jobs.filter((j) => D.isPublished(j) && inScope(j));
    const mediaIds = scopeSeason ? pub.filter((j) => j.ig && j.ig.media_id).map((j) => j.ig.media_id) : null;
    const ytIds = [...new Set(pub.filter((j) => j.yt && j.yt.status === 'uploaded' && j.yt.video_id && !j.yt.deleted).map((j) => j.yt.video_id))];
    const fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch : null);
    const ytRunner = opts.ytRunner || P.defaultYtRunner();
    const tmo = opts.networkTimeoutMs || 240000;
    const [a, b] = await Promise.all([
      withTimeout(P.collectInstagram({ creds, fetch: fetchFn, mediaIds, nowIso: new Date(nowMs).toISOString() }), tmo, 'Instagram').catch((e) => ({ account: null, media: {}, errors: [scrub(e.message)], calls: 0 })),
      withTimeout(P.collectYouTube({ ids: ytIds, ytRunner, nowIso: new Date(nowMs).toISOString() }), tmo, 'YouTube').catch((e) => ({ videos: {}, errors: [scrub(e.message)], calls: 0, channel_follower_count: null })),
    ]);
    ig = a; yt = b;
    note.instagram = `Graph API insights, fetched ${ig.fetched_at || 'now'} (${ig.calls} requests)`;
    note.youtube = `yt-dlp public stats, fetched ${yt.fetched_at || 'now'} (${ytIds.length} ids)`;
    // A platform that returned nothing falls back to the last cached stats (labelled).
    if (!ig.account && !Object.keys(ig.media).length && fromCache('instagram')) { const e = ig.errors; ig = Object.assign({}, fromCache('instagram'), { errors: e.concat(`live fetch failed; using stats cached ${cached.data.generated_at}`) }); note.instagram = `cached from the report of ${cached.data.generated_at} (live fetch failed)`; }
    if (!Object.keys(yt.videos).length && ytIds.length && fromCache('youtube')) { const e = yt.errors; yt = Object.assign({}, fromCache('youtube'), { errors: e.concat(`live fetch failed; using stats cached ${cached.data.generated_at}`) }); note.youtube = `cached from the report of ${cached.data.generated_at} (live fetch failed)`; }
  }
  ig.errors = (ig.errors || []).map(scrub); yt.errors = (yt.errors || []).map(scrub);
  ig.media = ig.media || {}; yt.videos = yt.videos || {};
  const report = computeReport({ def, jobs, runs: runs.map((r) => Object.assign({}, r, { error: r.error ? scrub(r.error) : r.error })), challenges, ig, yt, nowMs, snapshots, platformNote: note });
  report.standings = standingsFor({ root, def, jobs, nowMs });
  report.offline = !!opts.offline;
  report.root = root;
  report.platform = {
    instagram: { fetched_at: ig.fetched_at || null, account: ig.account || null, media: ig.media, follows_metric: ig.follows_metric || 'unknown', errors: ig.errors },
    youtube: { fetched_at: yt.fetched_at || null, videos: yt.videos, channel_follower_count: yt.channel_follower_count ?? null, errors: yt.errors },
  };
  report.network_calls = { instagram: ig.calls || 0, youtube: opts.offline ? 0 : yt.calls || 0 };
  const markdown = scrub(renderMarkdown(report));
  const json = scrub(JSON.stringify(report, null, 1));
  const files = {};
  if (opts.write !== false) {
    fs.mkdirSync(out, { recursive: true });
    files.markdown = path.join(out, 'report.md'); files.json = path.join(out, 'report.json');
    fs.writeFileSync(files.markdown + '.tmp', markdown); fs.renameSync(files.markdown + '.tmp', files.markdown);
    fs.writeFileSync(files.json + '.tmp', json + '\n'); fs.renameSync(files.json + '.tmp', files.json);
  }
  return { report: JSON.parse(json), markdown, out, files, scrub };
}

module.exports = { SCHEMA, TARGETS, S1_BASELINES, YT_ANALYTICS_UNAVAILABLE, MIN_N, quantile, median, bootstrapMedian, computeReport, renderMarkdown, buildReport, listSnapshots, bucketDuration, bucketFirstHit };
