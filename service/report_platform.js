// Season report, platform side (read-only network): Instagram Graph insights and YouTube public
// stats (yt-dlp). Both are injectable (fetch / ytRunner) so tests and --offline make no calls.
// The Instagram token is only ever sent in a request header; every message that leaves this
// module goes through scrub().
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const YT_FIELDS = '%(id)s|%(view_count)s|%(like_count)s|%(comment_count)s|%(duration)s|%(upload_date)s|%(timestamp)s|%(channel_follower_count)s';

function makeScrub(...secrets) {
  const list = secrets.filter((s) => typeof s === 'string' && s.length >= 6);
  return (v) => {
    let s = String(v == null ? '' : v);
    for (const t of list) s = s.split(t).join('[REDACTED]');
    return s.replace(/access_token=[^&\s"']+/gi, 'access_token=[REDACTED]').replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/g, 'Bearer [REDACTED]');
  };
}

/** Instagram credentials: from an engine config object, or the root's .env / process env. */
function instagramCreds({ cfg = null, root = null } = {}) {
  if (cfg) return { userId: cfg.instagramUserId || '', token: cfg.instagramAccessToken || '', base: cfg.instagramGraphBase || 'https://graph.facebook.com', version: cfg.instagramGraphVersion || 'v24.0' };
  const env = {};
  try {
    for (const raw of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*(INSTAGRAM_[A-Z_]+)\s*=\s*(.*)$/.exec(raw);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      env[m[1]] = v;
    }
  } catch (_) { /* no .env */ }
  const g = (k) => String(process.env[k] || env[k] || '').trim();
  return {
    userId: /^\d{5,30}$/.test(g('INSTAGRAM_USER_ID')) ? g('INSTAGRAM_USER_ID') : '',
    token: g('INSTAGRAM_ACCESS_TOKEN'),
    base: (g('INSTAGRAM_GRAPH_BASE') || 'https://graph.facebook.com').replace(/\/+$/, ''),
    version: /^v\d{2,3}\.\d$/.test(g('INSTAGRAM_GRAPH_VERSION')) ? g('INSTAGRAM_GRAPH_VERSION') : 'v24.0',
  };
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(new Array(Math.min(n, items.length) || 0).fill(0).map(async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } }));
  return out;
}

const val = (x) => (x && x.values ? x.values[0] && x.values[0].value : x && x.total_value && x.total_value.value);

/**
 * Account info + media list + per-media insights. `mediaIds` limits the insight calls (null = all
 * media on the account). Returns { account, media: {id: stats}, errors, calls, fetched_at }.
 */
async function collectInstagram({ creds, fetch: fetchFn, mediaIds = null, concurrency = 6, nowIso = new Date().toISOString() }) {
  const scrub = makeScrub(creds && creds.token);
  const res = { fetched_at: nowIso, account: null, media: {}, errors: [], calls: 0, follows_metric: 'unknown' };
  if (!creds || !creds.userId || !creds.token) { res.errors.push('Instagram not configured (INSTAGRAM_USER_ID / INSTAGRAM_ACCESS_TOKEN missing)'); return res; }
  if (typeof fetchFn !== 'function') { res.errors.push('no fetch available'); return res; }
  const base = `${creds.base}/${creds.version}`;
  const get = async (url) => {
    for (let i = 0; i < 3; i++) {
      res.calls++;
      try {
        const r = await fetchFn(url, { headers: { Authorization: `Bearer ${creds.token}` } });
        const body = await r.json().catch(() => ({}));
        if (r.status >= 500 && i < 2) { await new Promise((s) => setTimeout(s, 1000)); continue; }
        return { status: r.status, body };
      } catch (e) { if (i === 2) return { status: 0, body: { error: { message: scrub(e.message) } } }; await new Promise((s) => setTimeout(s, 1000)); }
    }
    return { status: 0, body: {} };
  };
  const errMsg = (r) => scrub((r.body && r.body.error && r.body.error.message) || `HTTP ${r.status}`).slice(0, 200);
  const acct = await get(`${base}/${creds.userId}?fields=username,followers_count,follows_count,media_count`);
  if (acct.status === 200) res.account = { username: acct.body.username || null, followers_count: acct.body.followers_count, follows_count: acct.body.follows_count, media_count: acct.body.media_count };
  else { res.errors.push('account: ' + errMsg(acct)); return res; }
  const list = [];
  let url = `${base}/${creds.userId}/media?fields=id,timestamp,media_type,media_product_type,permalink,like_count,comments_count&limit=50`;
  for (let pages = 0; url && pages < 40; pages++) {
    const r = await get(url);
    if (r.status !== 200) { res.errors.push('media list: ' + errMsg(r)); break; }
    list.push(...(r.body.data || []));
    url = r.body.paging && r.body.paging.next;
  }
  const want = mediaIds ? new Set(mediaIds) : null;
  const targets = list.filter((m) => !want || want.has(m.id));
  let followsOk = null;   // probe the per-Reel `follows` metric once; skip it if unsupported
  await pool(targets, concurrency, async (m) => {
    const reel = m.media_product_type === 'REELS';
    const metrics = reel ? 'views,reach,likes,comments,shares,saved,total_interactions,ig_reels_avg_watch_time,ig_reels_video_view_total_time' : 'views,reach,likes,comments,shares,saved,total_interactions';
    const ins = await get(`${base}/${m.id}/insights?metric=${metrics}`);
    const s = { id: m.id, timestamp: m.timestamp, type: m.media_product_type || m.media_type, permalink: m.permalink || null, like_count: m.like_count, comments_count: m.comments_count };
    if (ins.status === 200) {
      const i = Object.fromEntries((ins.body.data || []).map((x) => [x.name, val(x)]));
      Object.assign(s, { views: i.views, reach: i.reach, likes: i.likes, comments: i.comments, shares: i.shares, saved: i.saved, total_interactions: i.total_interactions,
        avg_watch_s: Number.isFinite(i.ig_reels_avg_watch_time) ? i.ig_reels_avg_watch_time / 1000 : null,
        total_watch_h: Number.isFinite(i.ig_reels_video_view_total_time) ? i.ig_reels_video_view_total_time / 3600e3 : null });
    } else s.error = errMsg(ins);
    if (reel && followsOk !== false) {
      const f = await get(`${base}/${m.id}/insights?metric=follows`);
      if (f.status === 200 && f.body.data && f.body.data[0]) { followsOk = true; s.follows = val(f.body.data[0]); } else if (followsOk === null) followsOk = false;
    }
    res.media[m.id] = s;
  });
  res.follows_metric = followsOk === true ? 'available' : followsOk === false ? 'unsupported' : 'unknown';
  const bad = Object.values(res.media).filter((m) => m.error);
  if (bad.length) res.errors.push(`insights failed for ${bad.length} media (first: ${bad[0].error})`);
  return res;
}

/** Default YouTube runner: `uvx --quiet yt-dlp ... --print` per id, `parallel` at a time. */
function defaultYtRunner({ parallel = 8, timeoutMs = 90000, cmd = process.env.PBS_YTDLP_CMD || 'uvx' } = {}) {
  const baseArgs = cmd === 'uvx' ? ['--quiet', 'yt-dlp'] : [];
  const one = (id) => new Promise((resolve) => {
    let out = '', err = '';
    let p;
    try {
      p = spawn(cmd, [...baseArgs, '--js-runtimes', 'node', '--skip-download', '--no-warnings', '--print', YT_FIELDS, `https://www.youtube.com/shorts/${id}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { resolve({ id, error: e.message }); return; }
    const t = setTimeout(() => { try { p.kill(); } catch (_) { /* gone */ } }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ id, error: e.message }); });
    p.on('close', () => { clearTimeout(t); resolve({ id, line: out.split(/\r?\n/).find((l) => l.startsWith(id + '|')) || null, error: err.split(/\r?\n/).filter((l) => /ERROR/.test(l)).join(' ').slice(0, 200) || null }); });
  });
  return async (ids) => pool(ids, parallel, one);
}

function parseYtLine(line) {
  const [id, v, lk, c, dur, date, ts, subs] = String(line).trim().split('|');
  const num = (x) => (x === undefined || x === 'NA' || x === '' || isNaN(+x) ? null : +x);
  return { id, views: num(v), likes: num(lk), comments: num(c), duration: num(dur), upload_date: date && date !== 'NA' ? date : null, timestamp: num(ts), channel_follower_count: num(subs) };
}

/** YouTube public stats for `ids`. ytRunner(ids) -> [{id, line, error}] (yt-dlp --print lines). */
async function collectYouTube({ ids, ytRunner, nowIso = new Date().toISOString() }) {
  const res = { fetched_at: nowIso, videos: {}, errors: [], calls: 0, channel_follower_count: null };
  if (!ids.length) return res;
  if (typeof ytRunner !== 'function') { res.errors.push('no YouTube runner'); return res; }
  let rows;
  try { rows = await ytRunner(ids); } catch (e) { res.errors.push('yt-dlp: ' + String(e.message).slice(0, 200)); return res; }
  res.calls = ids.length;
  const failed = [];
  for (const r of rows || []) {
    if (r && r.line) { const s = parseYtLine(r.line); res.videos[s.id] = s; if (s.channel_follower_count != null) res.channel_follower_count = Math.max(res.channel_follower_count || 0, s.channel_follower_count); } else if (r) failed.push(r);
  }
  if (failed.length) res.errors.push(`yt-dlp returned nothing for ${failed.length}/${ids.length} ids (first: ${failed[0].id}${failed[0].error ? ' - ' + failed[0].error : ''})`);
  return res;
}

module.exports = { YT_FIELDS, makeScrub, instagramCreds, collectInstagram, collectYouTube, defaultYtRunner, parseYtLine, pool };
