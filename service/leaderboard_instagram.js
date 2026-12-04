// Instagram CAROUSEL post of a weekly leaderboard snapshot (still images, not a Reel).
//
// Instagram image posts take a PUBLIC image_url only (no file upload), so the JPEG slides are
// first hosted on the GitHub Pages repo (PAGES_GITHUB_REPO) through the GitHub REST contents
// API, then the public URLs are polled until they answer 200 with an image content type.
//
//   1. record "uploading" in <snapshot>/instagram.json (same rules as the battle Reels:
//      refused if already posted, if an earlier attempt never reported back, after 3 attempts,
//      or when the snapshot's YouTube upload is not recorded as uploaded)
//   2. PUT {github}/repos/{repo}/contents/leaderboard/<date>/<n>.jpg   (skipped when the file is
//      already there with the same bytes; git blob sha compared locally)
//   3. GET {PAGES_BASE_URL}/leaderboard/<date>/<n>.jpg?v=<sha>  until 200 + image/* (bounded)
//   4. POST {graph}/{ig_user}/media {image_url, is_carousel_item:true}   one child per slide
//   5. POST {graph}/{ig_user}/media {media_type:CAROUSEL, children, caption} -> container (recorded)
//      (a single slide is posted as a plain image post instead)
//   6. GET  {graph}/{container}?fields=status_code   until FINISHED (bounded)
//   7. POST {graph}/{ig_user}/media_publish {creation_id} -> media id
//   8. GET  {graph}/{media}?fields=permalink (best effort) and record "uploaded"
// Every failure before step 7, and a clear 4xx refusal in step 7, cannot have produced a post:
// recorded "failed". A timeout / network error / 5xx / missing id in step 7 MIGHT have
// published: the record stays "uploading" (uncertain) and blocks retries until a human checks.
// Neither the Instagram token nor the GitHub token is ever logged, recorded or returned.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const uploads = require('./uploads');
const { graphClient, GraphError } = require('./instagram');

class HostError extends Error {}

/** Minimal GitHub REST client (contents API) with token scrubbing. */
function githubClient(cfg, { fetchImpl = globalThis.fetch, timeoutMs = 60000 } = {}) {
  const token = cfg.pagesGithubToken;
  const scrub = (s) => (token ? String(s).split(token).join('[REDACTED]') : String(s));
  async function call(method, url, json) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: Object.assign({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'physics-battle-shorts-leaderboard' }, json ? { 'Content-Type': 'application/json' } : {}),
        body: json ? JSON.stringify(json) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new HostError(scrub(`GitHub ${method} ${url.replace(cfg.githubApiBase, '')}: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`));
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text.slice(0, 200) }; }
    return { status: res.status, ok: res.ok, data, err: res.ok ? null : scrub(`GitHub ${method} ${url.replace(cfg.githubApiBase, '').replace(/\?.*$/, '')}: HTTP ${res.status} ${(data && data.message) || ''}`.trim()) };
  }
  return { call, scrub };
}

const gitBlobSha = (buf) => crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest('hex');

/**
 * Commit the slides to the Pages repo (idempotent: same bytes = no new commit).
 * @returns [{n, path, sha, url}]  url = public URL with a cache-busting ?v=<sha>
 */
async function hostSlides({ dir, date, slides, cfg, fetchImpl, log = () => {} }) {
  const gh = githubClient(cfg, { fetchImpl });
  const out = [];
  for (const s of slides) {
    const bytes = fs.readFileSync(path.join(dir, s.file));
    const repoPath = `leaderboard/${date}/${s.n}.jpg`;
    const sha = gitBlobSha(bytes);
    const api = `${cfg.githubApiBase}/repos/${cfg.pagesGithubRepo}/contents/${repoPath}`;
    const ref = cfg.pagesGithubBranch ? `?ref=${encodeURIComponent(cfg.pagesGithubBranch)}` : '';
    const cur = await gh.call('GET', api + ref);
    if (cur.status !== 200 && cur.status !== 404) throw new HostError(cur.err);
    const existing = cur.status === 200 && cur.data && cur.data.sha ? cur.data.sha : null;
    if (existing !== sha) {
      const body = { message: `leaderboard ${date}: slide ${s.n}`, content: bytes.toString('base64') };
      if (existing) body.sha = existing;
      if (cfg.pagesGithubBranch) body.branch = cfg.pagesGithubBranch;
      const put = await gh.call('PUT', api, body);
      if (!put.ok) throw new HostError(put.err);
      log(`hosted ${repoPath} (${(bytes.length / 1024).toFixed(0)} KB)`);
    }
    out.push({ n: s.n, path: repoPath, sha, url: `${cfg.pagesBaseUrl}/${repoPath}?v=${sha.slice(0, 12)}` });
  }
  return out;
}

/** Poll every public URL until it answers 200 with image/*; bounded by maxWaitMs. */
async function waitPublic(urls, { fetchImpl = globalThis.fetch, pollMs = 10000, maxWaitMs = 5 * 60 * 1000, sleep, now = Date.now }) {
  const start = now();
  const pending = new Set(urls);
  let last = '';
  for (;;) {
    for (const u of [...pending]) {
      try {
        const r = await fetchImpl(u, { method: 'GET', signal: AbortSignal.timeout(30000) });
        const type = (r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-type') : '') || '';
        if (r.status === 200 && /^image\//i.test(type)) pending.delete(u);
        else last = `${u.replace(/\?.*$/, '')}: HTTP ${r.status} ${type}`;
        if (r.body && typeof r.body.cancel === 'function') { try { await r.body.cancel(); } catch (_) { /* ignore */ } }
      } catch (e) { last = `${u.replace(/\?.*$/, '')}: ${e.message}`; }
    }
    if (!pending.size) return { ok: true, waited_ms: now() - start };
    if (now() - start >= maxWaitMs) return { ok: false, error: `${pending.size} slide URL(s) not public after ${Math.round(maxWaitMs / 1000)} s (${last})` };
    await sleep(pollMs);
  }
}

/**
 * Post a snapshot's slides as an Instagram carousel. Never throws for Instagram/GitHub problems:
 * returns { status: 'uploaded'|'failed'|'uncertain'|'not_attempted'|'already_uploaded', ... }.
 */
async function publishCarousel({ dir, id, cfg, runKey = null, log = () => {}, fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 5000, maxPolls = 60, pagesPollMs = 10000, pagesMaxWaitMs = 5 * 60 * 1000, now = Date.now }) {
  const cur = uploads.readInstagram(dir, id);
  if (cur.status === 'uploaded') return { status: 'already_uploaded', media_id: cur.media_id, permalink: cur.permalink || null };
  if (cur.status === 'uploading') return { status: 'uncertain', container_id: cur.container_id || null, error: `an earlier Instagram attempt (${cur.attempt_started_at}) never reported back; check the account and reconcile (docs/LEADERBOARD.md)` };
  if (cur.status === 'unreadable') return { status: 'uncertain', error: cur.error };
  if (cfg.leaderboardEnabled !== true) return { status: 'not_attempted', reason: 'LEADERBOARD_ENABLED is false' };
  if (!cfg.instagramUploadEnabled) return { status: 'not_attempted', reason: 'INSTAGRAM_UPLOAD_ENABLED is false' };
  if (!cfg.instagramUserId || !cfg.instagramAccessToken) return { status: 'not_attempted', reason: 'INSTAGRAM_USER_ID / INSTAGRAM_ACCESS_TOKEN not configured' };
  if (!cfg.pagesGithubToken || !cfg.pagesGithubRepo || !cfg.pagesBaseUrl) return { status: 'not_attempted', reason: 'PAGES_GITHUB_TOKEN / PAGES_GITHUB_REPO / PAGES_BASE_URL not configured (slide hosting)' };
  const yt = uploads.readUpload(dir, id);
  if (yt.status !== 'uploaded') return { status: 'not_attempted', reason: `the YouTube upload is ${yt.status}; Instagram only follows a successful YouTube upload` };
  let lb, meta;
  try { lb = JSON.parse(fs.readFileSync(path.join(dir, 'leaderboard.json'), 'utf8')); meta = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8')); } catch (e) { return { status: 'not_attempted', reason: `leaderboard.json / metadata.json unreadable: ${e.message}` }; }
  const slides = (Array.isArray(lb.slides) ? lb.slides : []).filter((s) => /^slides\/\d{1,2}\.jpg$/.test(s.file) && Number.isInteger(s.n)).slice(0, 10);
  if (!slides.length || slides.some((s) => !fs.existsSync(path.join(dir, s.file)))) return { status: 'not_attempted', reason: 'slides missing' };
  const caption = String((meta.instagram && meta.instagram.caption) || meta.title || '').slice(0, 2200);

  const start = uploads.updateInstagram(dir, id, { status: 'uploading', run_key: runKey });
  if (!start.ok) return { status: start.status === 409 && start.body.interrupted ? 'uncertain' : 'failed', error: start.body.error, recorded: false };
  const c = graphClient(cfg, { fetchImpl });
  const scrubAll = (s) => { let t = c.scrub(s); if (cfg.pagesGithubToken) t = t.split(cfg.pagesGithubToken).join('[REDACTED]'); return t; };
  const fail = (msg) => {
    const m = scrubAll(msg);
    const r = uploads.updateInstagram(dir, id, { status: 'failed', error: m, run_key: runKey });
    log(`${id} instagram: failed: ${m}`);
    return { status: 'failed', error: m, recorded: r.ok };
  };
  const writeHosting = (o) => { try { fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify(o, null, 2) + '\n'); } catch (_) { /* informational only */ } };
  let containerId;
  try {
    // 2 + 3. host the slides and wait until GitHub Pages serves them
    const hosted = await hostSlides({ dir, date: lb.date, slides, cfg, fetchImpl, log: (m) => log(`${id} ${m}`) });
    writeHosting({ repo: cfg.pagesGithubRepo, hosted, at: new Date().toISOString() });
    const pub = await waitPublic(hosted.map((h) => h.url), { fetchImpl, pollMs: pagesPollMs, maxWaitMs: pagesMaxWaitMs, sleep, now });
    if (!pub.ok) return fail(`slide hosting: ${pub.error}`);
    // 4 + 5. children, then the carousel container (a single slide = a plain image post)
    if (hosted.length === 1) {
      const one = await c.call('POST', `${c.graph}/${cfg.instagramUserId}/media`, { json: { image_url: hosted[0].url, caption } });
      containerId = String(one.id || '');
    } else {
      const children = [];
      for (const h of hosted) {
        const ch = await c.call('POST', `${c.graph}/${cfg.instagramUserId}/media`, { json: { image_url: h.url, is_carousel_item: true } });
        const cid = String(ch.id || '');
        if (!/^\d{5,30}$/.test(cid)) return fail(`no carousel item id returned for slide ${h.n} (${JSON.stringify(ch).slice(0, 200)})`);
        children.push(cid);
      }
      writeHosting({ repo: cfg.pagesGithubRepo, hosted, children, at: new Date().toISOString() });
      const car = await c.call('POST', `${c.graph}/${cfg.instagramUserId}/media`, { json: { media_type: 'CAROUSEL', children: children.join(','), caption } });
      containerId = String(car.id || '');
    }
    if (!/^\d{5,30}$/.test(containerId)) return fail(`no container id returned`);
    uploads.updateInstagram(dir, id, { container_id: containerId });
    // 6. wait for the container
    let state = null;
    for (let i = 0; i < maxPolls; i++) {
      const s = await c.call('GET', `${c.graph}/${containerId}?fields=status_code,status`);
      state = s.status_code;
      if (state === 'FINISHED') break;
      if (state === 'ERROR' || state === 'EXPIRED') return fail(`Instagram could not process the carousel (${state}${s.status ? ': ' + s.status : ''})`);
      await sleep(pollMs);
    }
    if (state !== 'FINISHED') return fail(`carousel still ${state || 'unknown'} after ${maxPolls} checks; not published`);
  } catch (e) {
    // Nothing is published before media_publish: every error up to here is definite.
    return fail(e.message);
  }
  // 7. publish (the only step whose failure can be uncertain)
  let mediaId;
  try {
    const pub = await c.call('POST', `${c.graph}/${cfg.instagramUserId}/media_publish`, { json: { creation_id: containerId } });
    mediaId = String(pub.id || '');
    if (!/^\d{5,30}$/.test(mediaId)) throw new GraphError(`media_publish returned no media id (${JSON.stringify(pub).slice(0, 200)})`, { network: true });
  } catch (e) {
    const definite = !e.network && e.status != null && e.status >= 400 && e.status < 500;
    if (definite) return fail(e.message);
    log(`${id} instagram: UNCERTAIN publish of container ${containerId}: ${scrubAll(e.message)}`);
    return { status: 'uncertain', container_id: containerId, error: `${scrubAll(e.message)} - the post may or may not be live; check the account, then reconcile (docs/LEADERBOARD.md)` };
  }
  // 8. permalink (best effort) + record
  let permalink = null;
  try { permalink = (await c.call('GET', `${c.graph}/${mediaId}?fields=permalink`)).permalink || null; } catch (_) { permalink = null; }
  if (permalink && !/^https:\/\/(www\.)?instagram\.com\/[\w/.-]{1,200}$/.test(permalink)) permalink = null;
  const rec = uploads.updateInstagram(dir, id, { status: 'uploaded', media_id: mediaId, permalink, run_key: runKey });
  log(`${id} instagram: uploaded ${mediaId}${permalink ? ' ' + permalink : ''}`);
  if (!rec.ok) return { status: 'uncertain', media_id: mediaId, permalink, error: `posted as ${mediaId} but the record was not stored: ${rec.body.error}` };
  return { status: 'uploaded', media_id: mediaId, permalink, slides: slides.length };
}

// ------------------------------------------------------------------ season routing
/** True for a Season >= 2 snapshot (metadata.instagram.type 'reel' or metadata.season >= 2). */
function isReelSnapshot(dir) {
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8')); } catch (_) { return false; }
  return !!(meta && ((meta.instagram && meta.instagram.type === 'reel') || Number(meta.season) >= 2));
}

/**
 * The weekly leaderboard's Instagram post. Season 1 snapshots: the carousel (publishCarousel,
 * unchanged). Season >= 2: video.mp4 as a REEL through the battle Reel publisher
 * (service/instagram.js publishReel), with the same idempotent <snapshot>/instagram.json.
 */
async function publishLeaderboard(o) {
  if (!isReelSnapshot(o.dir)) return publishCarousel(o);
  const cur = uploads.readInstagram(o.dir, o.id);
  if (cur.status === 'unreadable') return { status: 'uncertain', error: cur.error };
  if (!['uploaded', 'uploading'].includes(cur.status) && (!o.cfg || o.cfg.leaderboardEnabled !== true)) return { status: 'not_attempted', reason: 'LEADERBOARD_ENABLED is false' };
  const { publishReel } = require('./instagram');
  const out = await publishReel(Object.assign({}, o, { jobDir: o.dir, jobId: o.id }));
  return Object.assign({ type: 'reel' }, out);
}

module.exports = { publishCarousel, publishLeaderboard, isReelSnapshot, hostSlides, waitPublic, githubClient, gitBlobSha };
