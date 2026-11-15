// Instagram Reels cross-post (Instagram Graph API, Facebook Login / Page token).
//
// Flow for one job (all state transitions go through uploads.updateInstagram, so the
// idempotency rules are the same as for YouTube):
//   1. record "uploading" (refused if already posted, if an earlier attempt never reported
//      back, after 3 attempts, or when the YouTube upload isn't recorded as uploaded)
//   2. POST {graph}/{ig_user}/media  media_type=REELS, upload_type=resumable, caption,
//      thumb_offset, share_to_feed       -> container id (recorded at once)
//   3. POST {rupload}/{container}       the local video.mp4 bytes (offset 0, file_size)
//   4. GET  {graph}/{container}?fields=status_code   until FINISHED (bounded)
//   5. POST {graph}/{ig_user}/media_publish creation_id -> media id
//   6. GET  {graph}/{media}?fields=permalink (best effort) and record "uploaded"
// Any failure in steps 2-4, or a clear refusal (4xx) in step 5, cannot have produced a post:
// the attempt is recorded as "failed". A timeout / network error / 5xx in step 5 MIGHT have
// published: the record stays "uploading" (uncertain) and blocks retries until a human
// checks the account (the container id is in instagram.json).
// The access token is never logged, recorded or returned; error text is scrubbed of it.
'use strict';

const fs = require('fs');
const path = require('path');
const uploads = require('./uploads');

class GraphError extends Error {
  constructor(message, { status = null, network = false } = {}) { super(message); this.status = status; this.network = network; }
}

function graphClient(cfg, { fetchImpl = globalThis.fetch, timeoutMs = 60000 } = {}) {
  const token = cfg.instagramAccessToken;
  const graph = `${cfg.instagramGraphBase}/${cfg.instagramGraphVersion}`;
  const upload = `${cfg.instagramUploadBase}/ig-api-upload/${cfg.instagramGraphVersion}`;
  const scrub = (s) => (token ? String(s).split(token).join('[REDACTED]') : String(s));
  async function call(method, url, { json, body, headers = {}, auth = 'Bearer', timeout = timeoutMs } = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: Object.assign({ Authorization: `${auth} ${token}` }, json ? { 'Content-Type': 'application/json' } : {}, headers),
        body: json ? JSON.stringify(json) : body,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      throw new GraphError(scrub(`${method} ${url.replace(/\?.*$/, '')}: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`), { network: true });
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text.slice(0, 300) }; }
    if (!res.ok || (data && data.error)) {
      const e = data && data.error;
      const msg = e ? `${e.message || 'error'}${e.code != null ? ` (code ${e.code}${e.error_subcode ? '/' + e.error_subcode : ''})` : ''}` : (data && data.debug_info ? JSON.stringify(data.debug_info).slice(0, 300) : `HTTP ${res.status}`);
      throw new GraphError(scrub(`${method} ${url.replace(/\?.*$/, '').replace(graph, '').replace(upload, 'upload')}: ${msg}`), { status: res.status });
    }
    return data;
  }
  return { graph, upload, call, scrub };
}

/** Read-only token/account check: GET {graph}/{ig_user}?fields=username,... (no post). */
async function checkAccount(cfg, opts = {}) {
  if (!cfg.instagramUserId || !cfg.instagramAccessToken) return { ok: false, error: 'INSTAGRAM_USER_ID and INSTAGRAM_ACCESS_TOKEN must both be set in .env' };
  const c = graphClient(cfg, opts);
  try {
    const me = await c.call('GET', `${c.graph}/${cfg.instagramUserId}?fields=id,username,media_count`);
    let limit = null;
    try {
      const l = await c.call('GET', `${c.graph}/${cfg.instagramUserId}/content_publishing_limit?fields=quota_usage,config`);
      limit = l && l.data && l.data[0] ? { used: l.data[0].quota_usage, total: l.data[0].config && l.data[0].config.quota_total } : null;
    } catch (_) { /* optional */ }
    return { ok: true, id: me.id, username: me.username, media_count: me.media_count, publishing_limit: limit };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Post one job's video as a Reel. Never throws for Instagram problems: returns
 * { status: 'uploaded'|'failed'|'uncertain'|'skipped'|'not_attempted'|'already_uploaded', ... }.
 * @param o.jobDir, o.jobId, o.cfg, o.runKey, o.log, o.fetchImpl, o.pollMs, o.maxPolls, o.uploadTries, o.uploadRetryMs
 */
async function publishReel({ jobDir, jobId, cfg, runKey = null, log = () => {}, fetchImpl, pollMs = 5000, maxPolls = 60, uploadTries = 5, uploadRetryMs = 20000, lateChecks = 6, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const cur = uploads.readInstagram(jobDir, jobId);
  if (cur.status === 'uploaded') return { status: 'already_uploaded', media_id: cur.media_id, permalink: cur.permalink || null };
  if (cur.status === 'uploading') return { status: 'uncertain', container_id: cur.container_id || null, error: `an earlier Instagram attempt (${cur.attempt_started_at}) never reported back; check the account and reconcile (docs/INSTAGRAM_SETUP.md)` };
  if (!cfg.instagramUploadEnabled) return { status: 'not_attempted', reason: 'INSTAGRAM_UPLOAD_ENABLED is false' };
  if (!cfg.instagramUserId || !cfg.instagramAccessToken) return { status: 'not_attempted', reason: 'INSTAGRAM_USER_ID / INSTAGRAM_ACCESS_TOKEN not configured' };
  const yt = uploads.readUpload(jobDir, jobId);
  if (yt.status !== 'uploaded') return { status: 'not_attempted', reason: `the YouTube upload is ${yt.status}; Instagram only follows a successful YouTube upload` };
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(jobDir, 'metadata.json'), 'utf8')); } catch (e) { return { status: 'not_attempted', reason: `metadata.json unreadable: ${e.message}` }; }
  const ig = meta.instagram || {};
  // Normally the Reel is the YouTube video.mp4. metadata.instagram.video_file may name an
  // Instagram-only re-render in the same job dir (e.g. an older Short re-rendered in the
  // current format); only a plain *.mp4 file name is accepted, never a path.
  const videoName = ig.video_file == null ? 'video.mp4' : String(ig.video_file);
  if (!/^[\w.-]{1,80}\.mp4$/.test(videoName) || videoName.startsWith('.')) return { status: 'not_attempted', reason: `metadata.instagram.video_file "${videoName.slice(0, 80)}" is not a plain .mp4 file name` };
  const video = path.join(jobDir, videoName);
  if (!fs.existsSync(video)) return { status: 'not_attempted', reason: `${videoName} missing` };
  const caption = String(ig.caption || meta.title || '').slice(0, 2200);

  const start = uploads.updateInstagram(jobDir, jobId, { status: 'uploading', run_key: runKey });
  if (!start.ok) return { status: start.status === 409 && start.body.interrupted ? 'uncertain' : 'failed', error: start.body.error, recorded: false };
  const c = graphClient(cfg, { fetchImpl });
  const fail = (msg) => {
    const r = uploads.updateInstagram(jobDir, jobId, { status: 'failed', error: msg, run_key: runKey });
    log(`${jobId} instagram: failed: ${msg}`);
    return { status: 'failed', error: msg, recorded: r.ok };
  };
  let containerId;
  try {
    // 2 + 3. container, then upload the file. rupload sometimes rejects a perfectly good file
    // (ProcessingFailedError, container left with FILE_NOT_FOUND, 0 bytes) and accepts the same
    // bytes on the next try (measured: ~1 in 3 uploads fail, in clusters). A container whose upload failed is dead, so every try creates a
    // fresh one (unpublished containers expire after 24 h). Nothing is published here, so
    // retrying is safe; a container refusal (e.g. bad token) is not retried.
    const bytes = fs.readFileSync(video);
    let lastUploadError = null;
    // A network blip or a 5xx while creating the container is transient too (the PC's line drops
    // for a minute at a time): it uses up a try instead of ending the attempt. A 4xx (bad token,
    // missing permission) is a real refusal and still ends it at once.
    const transient = (e) => e instanceof GraphError && (e.network || (e.status != null && e.status >= 500));
    // rupload can answer ProcessingFailedError (or time out) although the bytes arrived: the
    // container then reports FINISHED ("Media has been uploaded and it is ready to be
    // published"). Measured 2026-11-14: 5/5 tries "failed" at 1.4 MB/s, the 5th container was
    // FINISHED; the others stayed IN_PROGRESS forever (nothing arrived). So before a fresh
    // container, and in a few late rounds after the last try, ask the failed containers; the
    // first FINISHED one is used. Only one container is ever published.
    const failedContainers = [];
    const finishedFailed = async () => {
      for (const id of failedContainers) {
        let s;
        try { s = await c.call('GET', `${c.graph}/${id}?fields=status_code,status`); } catch (e) { if (!transient(e)) throw e; continue; }
        if (s && s.status_code === 'FINISHED') return id;
      }
      return null;
    };
    const rescue = (id) => {
      containerId = id; lastUploadError = null;
      uploads.updateInstagram(jobDir, jobId, { container_id: id });
      log(`${jobId} instagram: container ${id} FINISHED although its upload reported an error; using it`);
    };
    for (let t = 1; t <= uploadTries; t++) {
      if (failedContainers.length) { const ok = await finishedFailed(); if (ok) { rescue(ok); break; } }
      let cont;
      try {
        cont = await c.call('POST', `${c.graph}/${cfg.instagramUserId}/media`, { json: {
          media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed: ig.share_to_feed !== false,
          thumb_offset: Number.isFinite(ig.thumb_offset_ms) ? Math.max(0, Math.round(ig.thumb_offset_ms)) : 0,
        } });
      } catch (e) {
        if (!transient(e)) throw e;
        lastUploadError = e;
        log(`${jobId} instagram: container try ${t}/${uploadTries} failed: ${e.message}`);
        if (t < uploadTries) await sleep(uploadRetryMs * t);
        continue;
      }
      containerId = String(cont.id || '');
      if (!/^\d{5,30}$/.test(containerId)) return fail(`no container id returned (${JSON.stringify(cont).slice(0, 200)})`);
      uploads.updateInstagram(jobDir, jobId, { container_id: containerId });
      try {
        // Headers as in Meta's sample request: no Content-Type.
        const up = await c.call('POST', `${c.upload}/${containerId}`, { auth: 'OAuth', body: bytes, headers: { offset: '0', file_size: String(bytes.length) }, timeout: 300000 });
        if (up && up.success === false) throw new GraphError(`upload refused: ${JSON.stringify(up).slice(0, 200)}`);
        lastUploadError = null;
        break;
      } catch (e) {
        lastUploadError = e;
        failedContainers.push(containerId);
        log(`${jobId} instagram: upload try ${t}/${uploadTries} (container ${containerId}) failed: ${e.message}`);
        if (t < uploadTries) await sleep(uploadRetryMs * t); // 20, 40, 60, 80 s: failures come in clusters
      }
    }
    for (let k = 0; lastUploadError && failedContainers.length && k < lateChecks; k++) {
      await sleep(uploadRetryMs);
      const ok = await finishedFailed();
      if (ok) rescue(ok);
    }
    if (lastUploadError) return fail(`${lastUploadError.message} (after ${uploadTries} tries)`);
    // 4. wait for processing
    let state = null;
    for (let i = 0; i < maxPolls; i++) {
      let s;
      try { s = await c.call('GET', `${c.graph}/${containerId}?fields=status_code,status`); } catch (e) {
        if (!transient(e)) throw e;
        await sleep(pollMs); // a status check lost to the network: just check again
        continue;
      }
      state = s.status_code;
      if (state === 'FINISHED') break;
      if (state === 'ERROR' || state === 'EXPIRED') return fail(`Instagram could not process the video (${state}${s.status ? ': ' + s.status : ''})`);
      await sleep(pollMs);
    }
    if (state !== 'FINISHED') return fail(`video still ${state || 'unknown'} after ${maxPolls} checks; not published`);
  } catch (e) {
    // Nothing was published before media_publish: every error up to here is definite.
    return fail(e.message);
  }
  // 5. publish (the only step whose failure can be uncertain)
  let mediaId;
  try {
    const pub = await c.call('POST', `${c.graph}/${cfg.instagramUserId}/media_publish`, { json: { creation_id: containerId } });
    mediaId = String(pub.id || '');
    if (!/^\d{5,30}$/.test(mediaId)) throw new GraphError(`media_publish returned no media id (${JSON.stringify(pub).slice(0, 200)})`, { network: true });
  } catch (e) {
    const definite = !e.network && e.status != null && e.status >= 400 && e.status < 500;
    if (definite) return fail(e.message);
    log(`${jobId} instagram: UNCERTAIN publish of container ${containerId}: ${e.message}`);
    return { status: 'uncertain', container_id: containerId, error: `${e.message} - the Reel may or may not be live; check the account, then reconcile (docs/INSTAGRAM_SETUP.md)` };
  }
  // 6. permalink (best effort) + record
  let permalink = null;
  try { permalink = (await c.call('GET', `${c.graph}/${mediaId}?fields=permalink`)).permalink || null; } catch (_) { permalink = null; }
  if (permalink && !/^https:\/\/(www\.)?instagram\.com\/[\w/.-]{1,200}$/.test(permalink)) permalink = null;
  const rec = uploads.updateInstagram(jobDir, jobId, { status: 'uploaded', media_id: mediaId, permalink, run_key: runKey });
  log(`${jobId} instagram: uploaded ${mediaId}${permalink ? ' ' + permalink : ''}`);
  if (!rec.ok) return { status: 'uncertain', media_id: mediaId, permalink, error: `posted as ${mediaId} but the record was not stored: ${rec.body.error}` };
  return { status: 'uploaded', media_id: mediaId, permalink };
}

module.exports = { publishReel, checkAccount, graphClient, GraphError };
