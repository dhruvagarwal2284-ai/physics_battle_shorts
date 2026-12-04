// Sunday Telegram summary of the season report: plain text, <= ~900 chars, key numbers vs the
// Season 2 targets, top/bottom battle and a next-week note. Never throws (returns a short
// "report unavailable" text instead).
'use strict';

const MAX_CHARS = 900;
const WEEK = 7 * 24 * 3600e3;
const IST_MS = 330 * 60 * 1000;

const k = (v) => (v == null || !Number.isFinite(v) ? '-' : v >= 10000 ? (v / 1000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k' : Math.round(v).toLocaleString('en-US'));
const p1 = (v) => (v == null || !Number.isFinite(v) ? '-' : (Math.round(v * 10) / 10).toString());
const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(5, 10);
const tgt = (r, id) => (r.targets || []).find((t) => t.id === id) || null;
const mark = (t) => (!t ? '' : t.status === 'met' ? ' ✓' : t.status === 'on pace' ? ' (on pace)' : '');

function unavailable(reason) {
  return short(`AZattle Lab weekly report unavailable${reason ? ' (' + reason + ')' : ''}. The leaderboard and publishing are not affected.`, 300);
}

function weekOf(r) {
  const start = Date.parse(r.window.start), now = Date.parse(r.generated_at);
  return Math.max(1, Math.min(4, Math.ceil((now - start) / WEEK)));
}

/** Weakest target vs its goal (relative gap), for the next-week focus line. */
function weakest(r) {
  let worst = null;
  for (const t of r.targets || []) {
    if (t.value == null || ['met', 'on pace', 'above'].includes(t.status)) continue;
    if (t.kind === 'level' || t.id === 'battles') continue;
    const gap = t.kind === 'max' ? (t.value - t.max) / Math.max(1, t.max + 1) : (t.min - (t.kind === 'count' ? (t.projected ?? t.value) : t.value)) / t.min;
    if (!worst || gap > worst.gap) worst = { t, gap };
  }
  return worst && worst.t;
}

function nextWeekNote(r) {
  const now = Date.parse(r.generated_at);
  const upcoming = (r.slots || []).filter((s) => s.state === 'scheduled');
  if (!upcoming.length) return 'Next: season complete.';
  const toMs = (s) => Date.parse(s.slot_ist.replace(' IST', ':00+05:30').replace(' ', 'T'));
  const week = upcoming.filter((s) => toMs(s) <= now + WEEK);
  const first = week[0] || upcoming[0], last = week[week.length - 1] || first;
  const w = r.reliability && r.reliability.published ? weakest(r) : null;   // no focus before the first post
  const range = first.slot_id === last.slot_id ? first.slot_id : `${first.slot_id}–${String(last.slot_id).replace(/^S\d+-/, '')}`;
  return `Next week: ${range} (${week.length} slots, ${istDate(toMs(first))} to ${istDate(toMs(last))}).` + (w ? ` Focus: ${w.label.toLowerCase()} ${w.unit === '%' ? p1(w.value) + '%' : k(w.value)}.` : '');
}

function line(b) { return b ? `${short(b.title || b.scenario_id, 42)} ${k(b.ig_views)} (${b.arena || '-'})` : '-'; }

/** Build the Telegram text from a report object (service/report.js buildReport().report). */
function buildSummary(r, { maxChars = MAX_CHARS } = {}) {
  try {
    if (!r || !r.reliability || !r.instagram || !r.youtube) return unavailable('no report data');
    const R = r.reliability, I = r.instagram, Y = r.youtube;
    const L = [];
    L.push(`AZattle Lab · Season ${r.season} week ${weekOf(r)} report`);
    L.push(`Posts ${R.published}/${R.due} due (${R.scheduled_total} in season) · on time ${p1(R.on_time_pct_of_due)}% (goal ≥95%) · missed ${R.missed} · empty days ${R.empty_days.length}`);
    if (I.available) {
      L.push(`IG median ${k(I.median.median)} (goal 3.5–4.5k)${mark(tgt(r, 'ig_median'))} · >10k: ${I.over_10k} (goal ≥11)${mark(tgt(r, 'ig_10k'))} · watch ${p1(I.avg_watch_pct.median)}% (goal ≥50%)`);
      L.push(`IG total ${k(I.total_views)} (goal 350–450k) · comments ${I.comments} (≥50) · per 10k: ${p1(I.per_10k.comments)} comments, ${p1(I.per_10k.shares)} shares, ${p1(I.per_10k.saves)} saves`);
    } else L.push('IG stats unavailable this week');
    const gained = typeof I.followers_gained === 'number' ? `${I.followers_gained >= 0 ? '+' : ''}${I.followers_gained} this week` : I.followers_gained === 'baseline' ? 'baseline' : 'n/a';
    L.push(`IG followers ${k(I.followers_now)} (${gained}; goal 150–300)`);
    if (Y.available) L.push(`YT median ${k(Y.median.median)} (goal ≥1,500)${mark(tgt(r, 'yt_median'))} · >2k: ${Y.over_2k} (≥5) · comments ${Y.comments} (≥60) · subs ${k(Y.subscribers_public)} (≥100)`);
    else L.push('YT stats unavailable this week');
    if (r.top && r.top.ig) L.push(`Top: ${line(r.top.ig)}`);
    if (r.top && r.top.ig_bottom && r.top.ig_bottom !== r.top.ig && r.top.ig_bottom.run_key !== (r.top.ig || {}).run_key) L.push(`Bottom: ${line(r.top.ig_bottom)}`);
    if (r.standings && r.standings.rows && r.standings.rows.length) L.push('Table: ' + r.standings.rows.slice(0, 4).map((s) => `${s.rank}.${String(s.weapon).toUpperCase()}${s.wins != null ? ' ' + s.wins + '-' + s.losses : ''}`).join(' '));
    L.push(nextWeekNote(r));
    L.push('Small groups (n<8) are not conclusive. YT retention: no Analytics permission.');
    let text = L.join('\n');
    // Trim lowest-priority lines until it fits, then hard-cut as a last resort.
    const drop = ['Small groups', 'Table: ', 'Bottom: ', 'IG total '];
    for (const d of drop) { if (text.length <= maxChars) break; text = text.split('\n').filter((l) => !l.startsWith(d)).join('\n'); }
    return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + '…';
  } catch (e) {
    return unavailable('summary error: ' + short(e.message, 80));
  }
}

module.exports = { buildSummary, unavailable, MAX_CHARS };
