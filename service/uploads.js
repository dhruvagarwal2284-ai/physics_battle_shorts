// Upload records and run log: the durable state n8n needs for idempotent uploads.
//
//   <job dir>/upload.json   one record per job: status none|uploading|uploaded|failed|skipped,
//                           attempts, YouTube video id, visibility, thumbnail status.
//   <job dir>/run.json      the latest automation run that touched the job (run key, plan, ...)
//   <output>/runs.jsonl     append-only log of every automation run (success or failure,
//                           including runs that failed before a job existed)
//   <pending dir>/*.json    failure records the n8n error workflow wrote to disk because the
//                           engine was unreachable; ingested into runs.jsonl on the next
//                           engine start or /runs call (then moved to <pending dir>/ingested/)
//
// The rules that make uploads idempotent live HERE (not in the workflow), so a
// retried or crashed n8n execution can never produce a second upload:
//   - once a job is `uploaded` with a video id, it can never go back to `uploading`
//   - an `uploading` record that never reported back is an UNCERTAIN outcome: the video may
//     already exist on YouTube. It blocks every automatic transition (uploading again,
//     skipped) until a human reconciles it with {status:'uploaded', video_id, reconciled:true}
//     (found on the channel) or {status:'failed', reconciled:true} (not on the channel).
//   - at most MAX_UPLOAD_ATTEMPTS upload attempts per job
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_UPLOAD_ATTEMPTS = 3;
const STATUSES = ['uploading', 'uploaded', 'failed', 'skipped'];
const VISIBILITIES = ['private', 'unlisted', 'public'];
const THUMB = ['uploaded', 'failed', 'skipped'];
const LOCALIZATIONS = ['set', 'failed', 'skipped'];
const RUN_KEY_RE = /^[\w.:#@-]{1,64}$/;

/**
 * rename() that rides out Windows' transient locks: an antivirus / search indexer briefly holding
 * the target makes rename fail with EPERM / EBUSY / EACCES. Retried up to ~2 s, then thrown.
 */
function renameRetry(from, to, tries = 10) {
  for (let i = 1; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * i); // sync sleep 25..225 ms
    }
  }
}
const writeJsonAtomic = (file, obj) => {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  renameRetry(tmp, file);
};
const short = (v, n) => (v == null ? null : String(v).slice(0, n));

function readUpload(dir, jobId) {
  const f = path.join(dir, 'upload.json');
  if (!fs.existsSync(f)) return { job_id: jobId, status: 'none', attempts: 0, video_id: null };
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    // Never guess: an unreadable record blocks automatic uploads until a human looks at it.
    return { job_id: jobId, status: 'unreadable', attempts: null, video_id: null, error: `upload.json could not be parsed: ${e.message}` };
  }
}

/**
 * Apply one upload-state transition. Returns {ok, status, body}.
 * body: { status, video_id?, visibility?, error?, run_key?, thumbnail?, thumbnail_error?,
 *         resume_interrupted?, reconciled? }
 */
function updateUpload(dir, jobId, body) {
  const cur = readUpload(dir, jobId);
  const now = new Date().toISOString();
  const b = body || {};
  if (cur.status === 'unreadable') return { ok: false, status: 409, body: { error: `${cur.error}; check the channel, then fix or remove the file by hand`, upload: cur } };
  // Localization-only update (after a successful upload): did the per-language titles land?
  if (b.status === undefined && b.thumbnail === undefined && b.localizations !== undefined) {
    if (!LOCALIZATIONS.includes(b.localizations)) return { ok: false, status: 422, body: { error: `localizations must be one of ${LOCALIZATIONS.join(', ')}` } };
    if (cur.status !== 'uploaded') return { ok: false, status: 409, body: { error: 'localizations can only be recorded after the video is uploaded', upload: cur } };
    const langs = Array.isArray(b.languages) ? b.languages.filter((l) => /^[a-z]{2}(-[A-Z]{2})?$/.test(l)).slice(0, 30) : [];
    const next = Object.assign({}, cur, { localizations: b.localizations, localization_languages: langs, localizations_error: b.localizations === 'failed' ? short(b.localizations_error, 300) : null, localizations_at: now, updated_at: now });
    writeJsonAtomic(path.join(dir, 'upload.json'), next);
    return { ok: true, status: 200, body: next };
  }
  // Thumbnail-only update (after a successful upload).
  if (b.status === undefined && b.thumbnail !== undefined) {
    if (!THUMB.includes(b.thumbnail)) return { ok: false, status: 422, body: { error: `thumbnail must be one of ${THUMB.join(', ')}` } };
    if (cur.status !== 'uploaded') return { ok: false, status: 409, body: { error: 'thumbnail status can only be set after the video is uploaded', upload: cur } };
    const next = Object.assign({}, cur, { thumbnail: b.thumbnail, thumbnail_error: b.thumbnail === 'failed' ? short(b.thumbnail_error, 300) : null, thumbnail_at: now, updated_at: now });
    writeJsonAtomic(path.join(dir, 'upload.json'), next);
    return { ok: true, status: 200, body: next };
  }
  if (!STATUSES.includes(b.status)) return { ok: false, status: 422, body: { error: `status must be one of ${STATUSES.join(', ')}` } };
  if (b.visibility != null && !VISIBILITIES.includes(b.visibility)) return { ok: false, status: 422, body: { error: `visibility must be one of ${VISIBILITIES.join(', ')}` } };
  if (b.video_id != null && !/^[A-Za-z0-9_-]{6,20}$/.test(b.video_id)) return { ok: false, status: 422, body: { error: 'video_id is not a YouTube video id' } };
  if (b.run_key != null && !RUN_KEY_RE.test(String(b.run_key))) return { ok: false, status: 422, body: { error: 'run_key must be a short identifier' } };
  // Idempotency: an uploaded job stays uploaded.
  if (cur.status === 'uploaded') {
    if (b.status === 'uploaded' && b.video_id === cur.video_id) return { ok: true, status: 200, body: cur };
    return { ok: false, status: 409, body: { error: `already uploaded as ${cur.video_id}; refusing to change it`, upload: cur } };
  }
  // An unreported attempt is an uncertain outcome; only an explicit reconciliation may resolve it.
  if (cur.status === 'uploading' && b.status === 'skipped') {
    return { ok: false, status: 409, body: { error: `a previous upload attempt (${cur.attempt_started_at}) did not report back; reconcile it before skipping`, interrupted: true, upload: cur } };
  }
  const next = Object.assign({}, cur, { updated_at: now });
  if (b.run_key != null) next.run_key = short(b.run_key, 64);
  if (b.visibility != null) next.visibility = b.visibility;
  if (b.status === 'uploading') {
    // A previous attempt that never reported back (n8n crashed/was stopped mid-upload)
    // may already exist on YouTube. Never start another one automatically; a human
    // checks the channel and then resumes with {status:'uploading', resume_interrupted:true}
    // (or records the found video with {status:'uploaded', video_id, reconciled:true}).
    if (cur.status === 'uploading' && b.resume_interrupted !== true) {
      return { ok: false, status: 409, body: { error: `a previous upload attempt (${cur.attempt_started_at}) did not report back; check the channel for this job before retrying`, interrupted: true, upload: cur } };
    }
    if ((cur.attempts || 0) >= MAX_UPLOAD_ATTEMPTS) return { ok: false, status: 409, body: { error: `upload attempts exhausted (${cur.attempts}/${MAX_UPLOAD_ATTEMPTS})`, upload: cur } };
    if (b.visibility == null) return { ok: false, status: 422, body: { error: 'visibility is required when starting an upload' } };
    next.attempts = (cur.attempts || 0) + 1;
    next.attempt_started_at = now;
    next.error = null;
  }
  if (b.status === 'uploaded') {
    if (!b.video_id) return { ok: false, status: 422, body: { error: 'video_id is required for status uploaded' } };
    next.video_id = b.video_id;
    next.uploaded_at = now;
    next.url = `https://www.youtube.com/shorts/${b.video_id}`;
    next.error = null;
    if (b.reconciled) next.reconciled = true; // found on the channel after an interrupted attempt
  }
  if (b.status === 'failed' || b.status === 'skipped') {
    next.error = short(b.error, 500);
    if (b.status === 'failed' && b.reconciled) next.reconciled = true; // checked: not on the channel
  }
  next.status = b.status;
  writeJsonAtomic(path.join(dir, 'upload.json'), next);
  return { ok: true, status: 200, body: next };
}

// ---------------------------------------------------------------- Instagram Reels
// <job dir>/instagram.json follows the same rules as upload.json (uploaded is final, an
// unreported attempt is uncertain and blocks until reconciled, max 3 attempts), with the
// Instagram media id instead of a YouTube video id. The container id of the current attempt
// is recorded as soon as Instagram returns it, so an uncertain attempt can be checked.
const IG_MEDIA_RE = /^\d{5,30}$/;

function readInstagram(dir, jobId) {
  const f = path.join(dir, 'instagram.json');
  if (!fs.existsSync(f)) return { job_id: jobId, status: 'none', attempts: 0, media_id: null };
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    return { job_id: jobId, status: 'unreadable', attempts: null, media_id: null, error: `instagram.json could not be parsed: ${e.message}` };
  }
}

/**
 * body: { status?, media_id?, permalink?, container_id?, error?, run_key?, resume_interrupted?, reconciled? }
 * A body with only container_id records the container of the running attempt.
 */
function updateInstagram(dir, jobId, body) {
  const cur = readInstagram(dir, jobId);
  const now = new Date().toISOString();
  const b = body || {};
  const save = (next) => { writeJsonAtomic(path.join(dir, 'instagram.json'), next); return { ok: true, status: 200, body: next }; };
  if (cur.status === 'unreadable') return { ok: false, status: 409, body: { error: `${cur.error}; check the Instagram account, then fix or remove the file by hand`, instagram: cur } };
  if (b.container_id != null && !IG_MEDIA_RE.test(String(b.container_id))) return { ok: false, status: 422, body: { error: 'container_id is not an Instagram id' } };
  if (b.status === undefined && b.container_id != null) {
    if (cur.status !== 'uploading') return { ok: false, status: 409, body: { error: 'a container can only be recorded while an attempt is running', instagram: cur } };
    return save(Object.assign({}, cur, { container_id: String(b.container_id), updated_at: now }));
  }
  if (!STATUSES.includes(b.status)) return { ok: false, status: 422, body: { error: `status must be one of ${STATUSES.join(', ')}` } };
  if (b.media_id != null && !IG_MEDIA_RE.test(String(b.media_id))) return { ok: false, status: 422, body: { error: 'media_id is not an Instagram media id' } };
  if (b.permalink != null && !/^https:\/\/(www\.)?instagram\.com\/[\w/.-]{1,200}$/.test(String(b.permalink))) return { ok: false, status: 422, body: { error: 'permalink must be an instagram.com URL' } };
  if (b.run_key != null && !RUN_KEY_RE.test(String(b.run_key))) return { ok: false, status: 422, body: { error: 'run_key must be a short identifier' } };
  if (cur.status === 'uploaded') {
    if (b.status === 'uploaded' && String(b.media_id) === String(cur.media_id)) return { ok: true, status: 200, body: cur };
    return { ok: false, status: 409, body: { error: `already posted to Instagram as ${cur.media_id}; refusing to change it`, instagram: cur } };
  }
  if (cur.status === 'uploading' && b.status === 'skipped') {
    return { ok: false, status: 409, body: { error: `a previous Instagram attempt (${cur.attempt_started_at}) did not report back; reconcile it before skipping`, interrupted: true, instagram: cur } };
  }
  const next = Object.assign({}, cur, { updated_at: now });
  if (b.run_key != null) next.run_key = short(b.run_key, 64);
  if (b.status === 'uploading') {
    if (cur.status === 'uploading' && b.resume_interrupted !== true) {
      return { ok: false, status: 409, body: { error: `a previous Instagram attempt (${cur.attempt_started_at}) did not report back; check the account for this Reel before retrying`, interrupted: true, instagram: cur } };
    }
    if ((cur.attempts || 0) >= MAX_UPLOAD_ATTEMPTS) return { ok: false, status: 409, body: { error: `Instagram attempts exhausted (${cur.attempts}/${MAX_UPLOAD_ATTEMPTS})`, instagram: cur } };
    next.attempts = (cur.attempts || 0) + 1;
    next.attempt_started_at = now;
    next.container_id = null;
    next.error = null;
  }
  if (b.status === 'uploaded') {
    if (!b.media_id) return { ok: false, status: 422, body: { error: 'media_id is required for status uploaded' } };
    next.media_id = String(b.media_id);
    next.permalink = b.permalink ? String(b.permalink) : null;
    next.uploaded_at = now;
    next.error = null;
    if (b.reconciled) next.reconciled = true;
  }
  if (b.status === 'failed' || b.status === 'skipped') {
    next.error = short(b.error, 500);
    if (b.status === 'failed' && b.reconciled) next.reconciled = true;
  }
  next.status = b.status;
  return save(next);
}

/** Normalise and validate one run record. Returns {ok, status, body}. */
function normaliseRun(rec, engineVersion) {
  const r = rec || {};
  if (typeof r.run_key !== 'string' || !RUN_KEY_RE.test(r.run_key)) return { ok: false, status: 422, body: { error: 'run_key must be a short identifier' } };
  if (!['success', 'failed'].includes(r.status)) return { ok: false, status: 422, body: { error: 'status must be success or failed' } };
  if (r.visibility != null && !VISIBILITIES.includes(r.visibility)) return { ok: false, status: 422, body: { error: `visibility must be one of ${VISIBILITIES.join(', ')}` } };
  let plan = r.groq_plan == null ? null : r.groq_plan;
  if (plan != null && JSON.stringify(plan).length > 16000) plan = { truncated: true };
  return {
    ok: true, status: 200,
    body: {
      at: typeof r.at === 'string' && !Number.isNaN(Date.parse(r.at)) ? new Date(r.at).toISOString() : new Date().toISOString(),
      run_key: r.run_key, status: r.status,
      stage: short(r.stage, 60), error: short(r.error, 800),
      job_id: short(r.job_id, 80), job_reused: typeof r.job_reused === 'boolean' ? r.job_reused : null,
      scenario_id: short(r.scenario_id, 60), seed: Number.isInteger(r.seed) ? r.seed : null,
      winner: short(r.winner, 20),
      upload_status: short(r.upload_status, 20), youtube_video_id: short(r.youtube_video_id, 20), visibility: short(r.visibility, 10),
      thumbnail: short(r.thumbnail, 20), uncertain_upload: r.uncertain_upload === true,
      instagram_status: short(r.instagram_status, 20), instagram_media_id: r.instagram_media_id != null && IG_MEDIA_RE.test(String(r.instagram_media_id)) ? String(r.instagram_media_id) : null,
      instagram_error: short(r.instagram_error, 300),
      job_dir: null, engine_version: engineVersion, execution_id: short(r.execution_id, 40), execution_url: short(r.execution_url, 300),
      workflow: short(r.workflow, 120), recorded_via: short(r.recorded_via, 40),
      groq_model: short(r.groq_model, 80), groq_attempts: Number.isInteger(r.groq_attempts) ? r.groq_attempts : null, groq_plan: plan,
    },
  };
}

/** Append one automation-run record; also stored as run.json in the job folder when there is one. */
function appendRun(outputDir, jobDir, rec, engineVersion) {
  const n = normaliseRun(rec, engineVersion);
  if (!n.ok) return n;
  const out = n.body;
  out.job_dir = jobDir || null;
  fs.mkdirSync(outputDir, { recursive: true });
  fs.appendFileSync(path.join(outputDir, 'runs.jsonl'), JSON.stringify(out) + '\n');
  if (jobDir && fs.existsSync(jobDir)) writeJsonAtomic(path.join(jobDir, 'run.json'), out);
  return { ok: true, status: 200, body: out };
}

function readRuns(outputDir, n) {
  const f = path.join(outputDir, 'runs.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean).slice(-n);
}

/**
 * Move failure records that n8n wrote to <pendingDir> (because the engine was down) into
 * runs.jsonl. `jobDirFor(job_id)` maps a job id to its folder (or null). Returns the count.
 * Invalid files are moved to <pendingDir>/rejected/ so they are never retried forever.
 */
function ingestPendingRuns(outputDir, pendingDir, jobDirFor, engineVersion, log = () => {}) {
  if (!pendingDir || !fs.existsSync(pendingDir)) return 0;
  let count = 0;
  for (const f of fs.readdirSync(pendingDir).filter((x) => x.endsWith('.json')).sort()) {
    const src = path.join(pendingDir, f);
    let rec = null, why = 'not valid JSON';
    try { rec = JSON.parse(fs.readFileSync(src, 'utf8')); } catch (_) { rec = null; }
    let r = null;
    if (rec && typeof rec === 'object') {
      rec.recorded_via = 'pending-file';
      r = appendRun(outputDir, rec.job_id ? jobDirFor(String(rec.job_id)) : null, rec, engineVersion);
      if (!r.ok) why = r.body.error;
    }
    const ok = !!(r && r.ok);
    const dest = path.join(pendingDir, ok ? 'ingested' : 'rejected');
    fs.mkdirSync(dest, { recursive: true });
    fs.renameSync(src, path.join(dest, f));
    if (ok) { count++; log(`ingested pending run record ${f} (${rec.run_key}: ${rec.status})`); } else log(`rejected pending run record ${f}: ${why}`);
  }
  return count;
}

module.exports = { MAX_UPLOAD_ATTEMPTS, VISIBILITIES, renameRetry, readUpload, updateUpload, readInstagram, updateInstagram, appendRun, readRuns, normaliseRun, ingestPendingRuns };
