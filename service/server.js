#!/usr/bin/env node
// Physics Battle engine service: a small local HTTP API around the existing
// engine. No framework: Node's built-in http module.
//
//   GET  /health                  engine alive? ffmpeg / physics / browser available?
//   GET  /scenarios               registered scenarios + their allowed configuration
//   GET  /objects                 registered fighters / projectiles
//   GET  /arenas                  registered arenas
//   GET  /schema/:scenario_id     JSON Schema of a battle plan for that scenario
//   POST /generate                (token) validate -> create job -> return immediately
//   GET  /jobs                    recent jobs
//   GET  /jobs/:job_id            status + progress (+ paths when complete, error when failed)
//   GET  /result/:job_id          result.json + metadata.json + qa.json of a complete job
//   GET  /jobs/:job_id/video      the MP4 (only for complete, QA-passed jobs)
//   GET  /jobs/:job_id/thumbnail  the PNG
//   GET  /history                 recent completed plans (duplicate avoidance / planner context)
//   POST /validate                (token) dry-run validation of a plan; nothing is generated
//
// Automation (n8n production workflow):
//   GET  /planner/groq-request?run_key=K   deterministic seed for run K + the Groq request
//   POST /planner/plan            (token) {run_key, scenario_id?, note?} -> Groq plan (max 3 attempts, validated)
//   GET  /jobs?source=K           the job(s) a run already created (retries resume, never re-generate)
//   GET  /jobs/:job_id/upload     upload record (none|uploading|uploaded|failed|skipped + video id)
//   POST /jobs/:job_id/upload     (token) upload-state transition; an uploaded job can never be re-uploaded
//   GET  /jobs/:job_id/instagram  Instagram Reel record (same states + media id, container id, permalink)
//   POST /jobs/:job_id/instagram  (token) Reel-state transition; only after the YouTube upload is recorded
//   POST /jobs/:job_id/instagram/publish  (token) post the Reel now (always 200 + outcome)
//   GET  /instagram/check         (token) read-only token/account check (no post)
//   POST /runs                    (token) append the run record to output/runs.jsonl (+ <job>/run.json)
//   GET  /runs                    recent run records
//
// Weekly weapon leaderboard (docs/LEADERBOARD.md; off unless LEADERBOARD_ENABLED=true):
//   GET  /leaderboard                       snapshots (newest last)
//   POST /leaderboard/generate              (token) {run_key:'pbs-lb-YYYY-MM-DD'} -> snapshot id (idempotent per date)
//   GET  /leaderboard/:id                   status + progress + files + qa (+ metadata when complete)
//   GET  /leaderboard/:id/video             the MP4 (only complete, QA-passed snapshots)
//   GET  /leaderboard/:id/thumbnail         the PNG;  GET /leaderboard/:id/slides/:n  a carousel JPEG
//   GET/POST /leaderboard/:id/upload        YouTube upload record (same rules as battle jobs)
//   GET  /leaderboard/:id/instagram         Instagram carousel record
//   POST /leaderboard/:id/instagram/publish (token) host slides on GitHub Pages + post the carousel (always 200 + outcome)
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { config } = require('./config');
const registry = require('./registry');
const { validateRequest } = require('./validate');
const { createJobStore, TERMINAL } = require('./jobs');
const { planJsonSchema } = require('./schema');
const uploads = require('./uploads');
const { pickScenario } = require('./rotation');
const season = require('./season');
const { createLeaderboardStore } = require('./leaderboard_jobs');

const VERSION = require('../package.json').version;
const MAX_BODY = 64 * 1024;

function createServer(opts = {}) {
  const cfg = Object.assign(config(), opts);
  // An outputDir given in code (tests, scratch engines) moves the leaderboard folders with it.
  if (opts.outputDir && !opts.leaderboardDir) cfg.leaderboardDir = path.join(cfg.outputDir, 'leaderboards');
  if (opts.outputDir && !opts.leaderboardSourceDir) cfg.leaderboardSourceDir = cfg.outputDir;
  const logFile = path.join(cfg.outputDir, 'engine.log');
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  const log = (msg) => {
    const line = `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${msg}`;
    if (!cfg.quiet) console.log(line);
    fs.appendFileSync(logFile, line + '\n');
  };
  const store = createJobStore({ outputDir: cfg.outputDir, log, jobTimeoutMs: cfg.jobTimeoutMs });
  const lbStore = createLeaderboardStore({ cfg, log, runner: opts.leaderboardRunner || null });
  const lbDirFor = (id) => { const s = lbStore.get(id); return s ? s.dir : null; };

  // Deterministic, collision-free seed for an automation run: sha256("<scenario>|<run_key>[|k]")
  // -> 1..2^31-1; k counts up while that scenario+seed already exists (existing duplicate guard).
  function seedForRunKey(scenarioId, runKey) {
    for (let k = 0; k < 50; k++) {
      const basis = k ? `${scenarioId}|${runKey}|${k}` : `${scenarioId}|${runKey}`;
      const seed = (crypto.createHash('sha256').update(basis).digest().readUInt32BE(0) % 2147483646) + 1;
      if (!store.findDuplicate({ scenario_id: scenarioId, seed })) return { seed, basis };
    }
    return null;
  }

  // KO check: battles are fought until someone reaches 0 HP (registry.resolve sets until_ko); only
  // the 170 s safety cap (YouTube Shorts max 3 min) can still end one on HP, which viewers read
  // as a broken ending. The plan is simulated headlessly (~50 ms, the exact battle the worker
  // will render); if it would hit the cap, the next unused seed of this run key is tried (same
  // weapons, arena, abilities), deterministic per plan. Fallback: the first seed (the video then
  // shows TIME! and "WON ON HP"). opts.koCheck === false turns it off; opts.simulatePlan (tests).
  const simulatePlan = opts.simulatePlan || function simulatePlan(plan, runKey) {
    const v = validateRequest({ scenario: plan, source: runKey });
    if (!v.ok) return null;
    const { scenario, defs } = registry.resolve(v.plan);
    const { runHeadless } = require('../engine/battle');
    return runHeadless({ Matter: require('matter-js'), scenario, defs, objects: require('../engine/objects'), layout: require('../engine/layout').LAYOUT, seed: v.plan.seed, fps: v.render.fps }).summary();
  };
  function koSeed(plan, scenarioId, runKey, first, maxTries = 12) {
    const tried = [];
    let n = 0; // basis counter for the alternative seeds: <scenario>|<run_key>|ko1, ko2, ...
    const nextSeed = () => {
      while (n < 200) {
        const basis = `${scenarioId}|${runKey}|ko${++n}`;
        const seed = (crypto.createHash('sha256').update(basis).digest().readUInt32BE(0) % 2147483646) + 1;
        if (!store.findDuplicate({ scenario_id: scenarioId, seed })) return { seed, basis };
      }
      return null;
    };
    for (let cand = first; cand && tried.length < maxTries; cand = nextSeed()) {
      let sm = null;
      try { sm = simulatePlan(Object.assign({}, plan, { seed: cand.seed }), runKey); } catch (e) { log(`planner ${runKey}: KO check could not simulate seed ${cand.seed}: ${e.message}`); }
      if (!sm) return { seed: first.seed, basis: first.basis, tried, skipped: true };
      tried.push({ seed: cand.seed, decision: sm.decision, seconds: Math.round((sm.koTime != null ? sm.koTime : sm.duration) * 10) / 10 });
      if (sm.decision === 'ko') return { seed: cand.seed, basis: cand.basis, tried };
    }
    return { seed: first.seed, basis: first.basis, tried, fallback: true };
  }

  // Which matchup a planner request is for: the one named by the caller, else (for an
  // automated run with a run key) the rotation pick, else the original matchup.
  function chooseScenario(explicit, runKey) {
    if (explicit) return explicit;
    if (runKey == null) return 'sword_vs_bow';
    return pickScenario({ runKey, scenarioIds: registry.listScenarios().map((x) => x.scenario_id), history: store.readHistory(), published: seasonPublished() });
  }
  // Season leaderboard (service/season.js): battles published per roster matchup this season
  // (rotation fills the emptiest matchup first), and the per-job crown of the defending champion.
  const clock = season.seasonClock(cfg.leaderboardSeasonStart || season.DEFAULT_START);
  function seasonPublished() {
    try {
      const sc = season.seasonCounts({ sourceDir: cfg.leaderboardSourceDir, lbRoot: cfg.leaderboardDir, exclude: cfg.leaderboardExclude || new Set(), clock, registered: season.registeredMatchups() });
      return sc ? sc.counts : null;
    } catch (e) { log(`season counts unavailable (${e.message}); rotation falls back to least-recent`); return null; }
  }
  function jobPresentation(plan) {
    try { return season.presentationFor({ lbRoot: cfg.leaderboardDir, clock, plan }); } catch (e) { log(`presentation unavailable: ${e.message}`); return null; }
  }
  // Recent completed plans of the same matchup (parameter names differ between matchups).
  const historyFor = (scenarioId) => store.recentCombos(200).last.filter((h) => h.scenario_id === scenarioId).slice(-8);
  // Channel-wide arena variety: the arenas of the latest AVOID_LAST published uploads are taken
  // out of the planner's choices, and the per-arena counts steer it toward unused arenas.
  const AVOID_LAST = 2;
  function arenaVariety() {
    try {
      const pub = require('./packaging').publishedHistory(store.outputDir).filter((h) => h.arena);
      const arenaUsage = {};
      for (const h of pub) arenaUsage[h.arena] = (arenaUsage[h.arena] || 0) + 1;
      return { avoidArenas: [...new Set(pub.slice(-AVOID_LAST).map((h) => h.arena))], arenaUsage };
    } catch (e) { log(`arena history unavailable (${e.message})`); return { avoidArenas: [], arenaUsage: null }; }
  }

  const rel = (p) => path.relative(cfg.root, p).split(path.sep).join('/');
  function jobView(j) {
    const v = { job_id: j.job_id, status: j.status, progress: j.progress, created_at: j.created_at, updated_at: j.updated_at,
      scenario_id: j.plan.scenario_id, seed: j.plan.seed, arena: j.plan.arena };
    if (j.status === 'complete') {
      Object.assign(v, {
        progress: 100,
        video_path: rel(path.join(j.dir, 'video.mp4')),
        thumbnail_path: rel(path.join(j.dir, 'thumbnail.png')),
        metadata_path: rel(path.join(j.dir, 'metadata.json')),
        result_path: rel(path.join(j.dir, 'result.json')),
        battle_path: rel(path.join(j.dir, 'battle.json')),
        video_abs_path: path.join(j.dir, 'video.mp4'),
        qa_passed: true,
        result: j.result,
        render_seconds: j.seconds,
      });
    }
    if (j.status === 'failed') Object.assign(v, { error: j.error, stage: j.stage || null, qa: j.qa || null, job_dir: rel(j.dir) });
    return v;
  }

  // ---- helpers ----
  function send(res, status, body, headers = {}) {
    const data = JSON.stringify(body, null, 2);
    res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data), 'Cache-Control': 'no-store' }, headers));
    res.end(data);
  }
  function sendFile(res, file, type) {
    if (!fs.existsSync(file)) return send(res, 404, { error: 'file not found' });
    const st = fs.statSync(file);
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Content-Disposition': `inline; filename="${path.basename(file)}"` });
    fs.createReadStream(file).pipe(res);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('request body too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
  function authorized(req) {
    if (!cfg.apiKey) return { ok: false, status: 503, error: 'ENGINE_API_KEY is not configured on the engine; job creation is disabled' };
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : (req.headers['x-api-key'] || '').trim();
    const a = Buffer.from(token), b = Buffer.from(cfg.apiKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, status: 401, error: 'missing or invalid API token (use "Authorization: Bearer <ENGINE_API_KEY>")' };
    return { ok: true };
  }

  function health() {
    const ff = require('../video/ffmpeg');
    let ffmpeg = false, ffprobe = false, physics = false, browser = false;
    try { ff.findFfmpeg(); ffmpeg = true; } catch (_) { /* reported below */ }
    try { ff.findFfprobe(); ffprobe = true; } catch (_) { /* reported below */ }
    try {
      // A real 1-second headless simulation: proves Matter.js + the engine load and step.
      const Matter = require('matter-js');
      const { createBattle } = require('../engine/battle');
      const objects = require('../engine/objects');
      const { LAYOUT } = require('../engine/layout');
      const { scenario, defs } = registry.resolve({ scenario_id: 'sword_vs_bow', seed: 1, arena: 'center_block', duration: 40, parameters: {} });
      const b = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 1, fps: 60 });
      for (let i = 0; i < 60; i++) b.step();
      physics = b.state.frame === 60;
    } catch (_) { physics = false; }
    try { browser = fs.existsSync(require('playwright').chromium.executablePath()); } catch (_) { browser = false; }
    const ok = ffmpeg && ffprobe && physics && browser;
    return {
      status: ok ? 'ok' : 'degraded', engine: 'physics-battle-factory', version: VERSION,
      ffmpeg: ffmpeg && ffprobe, physics, browser,
      auth_configured: !!cfg.apiKey,
      scenarios: registry.listScenarios().map((s) => s.scenario_id),
      jobs: store.stats(),
      youtube_upload_enabled: cfg.youtubeUploadEnabled,
      youtube_visibility: cfg.youtubeVisibility,
      instagram_upload_enabled: cfg.instagramUploadEnabled === true && !!cfg.instagramUserId && !!cfg.instagramAccessToken,
      leaderboard_enabled: cfg.leaderboardEnabled === true,
      time: new Date().toISOString(),
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    const m = req.method;
    let mm;

    if (m === 'GET' && (p === '/health' || p === '/')) { const h = health(); return send(res, h.status === 'ok' ? 200 : 503, h); }
    if (m === 'GET' && p === '/scenarios') return send(res, 200, { scenarios: registry.listScenarios() });
    if (m === 'GET' && p === '/objects') return send(res, 200, { objects: registry.listObjects() });
    if (m === 'GET' && p === '/arenas') return send(res, 200, { arenas: registry.listArenas() });
    if (m === 'GET' && p === '/abilities') return send(res, 200, { abilities: registry.listAbilities(), caps: require('../engine/abilities').CAPS });
    // Everything a planner may choose, in one place (the capability endpoint for Groq / n8n).
    if (m === 'GET' && p === '/capabilities') {
      return send(res, 200, { scenarios: registry.listScenarios(), objects: registry.listObjects(), arenas: registry.listArenas(), abilities: registry.listAbilities() });
    }
    if (m === 'GET' && (mm = /^\/schema\/([a-z0-9_]+)$/.exec(p))) {
      const spec = registry.getScenario(mm[1]);
      return spec ? send(res, 200, planJsonSchema(spec)) : send(res, 404, { error: `unknown scenario ${mm[1]}` });
    }
    if (m === 'GET' && p === '/history') {
      const n = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      return send(res, 200, store.recentCombos(n));
    }
    // Ready-made Groq request (prompt + strict JSON schema from the registry + recent
    // history for variety) and an application-generated seed. The caller (n8n) sends
    // `groq_request` to Groq with its OWN credential; the engine never needs the Groq key.
    if (m === 'GET' && p === '/planner/groq-request') {
      const { buildPlannerRequest } = require('../integrations/groq/planner');
      const { randomSeed } = require('./validate');
      const runKeyParam = url.searchParams.get('run_key');
      if (runKeyParam != null && !/^[\w.:#@-]{1,64}$/.test(runKeyParam)) return send(res, 400, { error: 'invalid run_key' });
      const scenarioId = chooseScenario(url.searchParams.get('scenario_id'), runKeyParam);
      if (!registry.getScenario(scenarioId)) return send(res, 404, { error: `unknown scenario ${scenarioId}` });
      const model = url.searchParams.get('model') || undefined;
      if (model && !/^[\w.\/:-]{1,80}$/.test(model)) return send(res, 400, { error: 'invalid model name' });
      const note = (url.searchParams.get('note') || '').slice(0, 300) || undefined;
      const history = historyFor(scenarioId);
      let seed;
      // Deterministic seed for automated runs: ?run_key=<schedule date + run id> always
      // maps to the same seed (sha256 -> 1..2^31-1); if that scenario+seed was already
      // generated, a counter is appended until an unused seed is found (logged in seed_basis).
      const runKey = url.searchParams.get('run_key');
      let seedBasis = null;
      if (runKey != null) {
        if (!/^[\w.:#@-]{1,64}$/.test(runKey)) return send(res, 400, { error: 'invalid run_key' });
        const s = seedForRunKey(scenarioId, runKey);
        if (!s) return send(res, 409, { error: `no unused seed found for run_key ${runKey}` });
        seed = s.seed; seedBasis = s.basis;
      } else {
        for (let i = 0; i < 20; i++) { seed = randomSeed(); if (!store.findDuplicate({ scenario_id: scenarioId, seed })) break; }
      }
      return send(res, 200, Object.assign({ scenario_id: scenarioId, seed, groq_request: buildPlannerRequest({ scenarioId, history, note, model }) }, seedBasis ? { run_key: runKey, seed_basis: seedBasis } : {}));
    }

    // Engine-side planner for the automation: Groq picks a plan (existing planner:
    // registry-derived strict schema, validator feedback, max 3 attempts, 60 s timeout
    // per call); the seed is derived from run_key by the engine, never by the model.
    // Uses GROQ_API_KEY / GROQ_MODEL from the engine's .env; the key is never returned.
    if (m === 'POST' && p === '/planner/plan') {
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      let body;
      try { body = JSON.parse(await readBody(req) || '{}'); } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      if (typeof body.run_key !== 'string' || !/^[\w.:#@-]{1,64}$/.test(body.run_key)) return send(res, 400, { error: 'run_key is required (short identifier)' });
      const scenarioId = chooseScenario(body.scenario_id, body.run_key);
      if (!registry.getScenario(scenarioId)) return send(res, 404, { error: `unknown scenario ${scenarioId}` });
      const s = seedForRunKey(scenarioId, body.run_key);
      if (!s) return send(res, 409, { error: `no unused seed found for run_key ${body.run_key}` });
      const { generateBattlePlan } = require('../integrations/groq/planner');
      const note = typeof body.note === 'string' ? body.note.slice(0, 300) : undefined;
      try {
        const variety = arenaVariety();
        const r = await (opts.planner || generateBattlePlan)({ scenarioId, seed: s.seed, history: historyFor(scenarioId), note, maxAttempts: 3, avoidArenas: variety.avoidArenas, arenaUsage: variety.arenaUsage });
        const ko = opts.koCheck === false ? { seed: s.seed, basis: s.basis, tried: [], skipped: true } : koSeed(r.plan, scenarioId, body.run_key, s);
        const plan = Object.assign({}, r.plan, { seed: ko.seed });
        const koNote = ko.skipped ? '' : ko.fallback ? `, KO check: no KO in ${ko.tried.length} seeds (time-out kept)` : ko.tried.length > 1 ? `, KO check: ${ko.tried.length - 1} time-out seed(s) skipped` : ', KO check ok';
        log(`planner ${body.run_key}: ${scenarioId}${body.scenario_id ? '' : ' (rotation)'}, seed ${ko.seed} (${ko.basis}), arena ${plan.arena} (avoid ${variety.avoidArenas.join('+') || '-'}), ${r.attempts.length} attempt(s), model ${r.model}${koNote}`);
        return send(res, 200, { scenario_id: scenarioId, run_key: body.run_key, seed: ko.seed, seed_basis: ko.basis, plan, groq_raw: r.raw, attempts: r.attempts, model: r.model, ko_check: { tried: ko.tried, fallback: !!ko.fallback, skipped: !!ko.skipped } });
      } catch (e) {
        const scrub = (t) => String(t || '').replace(/gsk_[A-Za-z0-9]+/g, '[REDACTED]').slice(0, 600);
        log(`planner ${body.run_key}: failed: ${scrub(e.message)}`);
        return send(res, /GROQ_API_KEY is not set/.test(e.message) ? 503 : 502, { error: scrub(e.message), attempts: (e.attempts || []).map((a) => ({ attempt: a.attempt, error: scrub(a.error) })), seed: s.seed });
      }
    }

    if (m === 'POST' && (p === '/generate' || p === '/validate')) {
      const auth = authorized(req);
      if (!auth.ok) { log(`rejected ${p}: ${auth.error}`); return send(res, auth.status, { error: auth.error }); }
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'Content-Type must be application/json' });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : `invalid JSON: ${e.message}` }); }
      const v = validateRequest(body);
      if (!v.ok) { log(`validation failed: ${v.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`); return send(res, 422, { error: 'validation failed', details: v.errors }); }
      if (p === '/validate') return send(res, 200, { valid: true, plan: v.plan, render: v.render });
      const dup = store.findDuplicate(v.plan);
      if (dup && !v.allowDuplicate) {
        return send(res, 409, { error: `duplicate: ${v.plan.scenario_id} seed ${v.plan.seed} was already generated or is in progress`, existing_job_id: dup.job_id, existing_status: dup.status });
      }
      let job;
      try { job = store.create({ plan: v.plan, render: v.render, source: v.source, presentation: jobPresentation(v.plan) }); } catch (e) {
        if (e.code === 'QUEUE_FULL') return send(res, 429, { error: e.message });
        throw e;
      }
      return send(res, 202, { job_id: job.job_id, status: job.status, seed: job.plan.seed, plan: job.plan, status_url: `/jobs/${job.job_id}` }, { Location: `/jobs/${job.job_id}` });
    }

    if (m === 'GET' && p === '/jobs') {
      const n = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      // ?source=<run_key>: the automation looks up the job it already created for a run
      // (a retried run resumes that job instead of generating a second battle).
      const src = url.searchParams.get('source');
      const all = src ? store.list().filter((j) => j.source === src) : store.list();
      return send(res, 200, { jobs: all.slice(-n).reverse().map(jobView), stats: store.stats() });
    }
    if (m === 'GET' && (mm = /^\/jobs\/([A-Za-z0-9_]+)$/.exec(p))) {
      const j = store.get(mm[1]);
      return j ? send(res, 200, jobView(j)) : send(res, 404, { error: `unknown job ${mm[1]}` });
    }
    if (m === 'GET' && (mm = /^\/jobs\/([A-Za-z0-9_]+)\/(video|thumbnail)$/.exec(p))) {
      const j = store.get(mm[1]);
      if (!j) return send(res, 404, { error: `unknown job ${mm[1]}` });
      if (j.status !== 'complete') return send(res, 409, { error: `job is ${j.status}; files are only served for complete, QA-passed jobs` });
      return mm[2] === 'video' ? sendFile(res, path.join(j.dir, 'video.mp4'), 'video/mp4') : sendFile(res, path.join(j.dir, 'thumbnail.png'), 'image/png');
    }
    if (m === 'GET' && (mm = /^\/result\/([A-Za-z0-9_]+)$/.exec(p))) {
      const j = store.get(mm[1]);
      if (!j) return send(res, 404, { error: `unknown job ${mm[1]}` });
      if (!TERMINAL.has(j.status)) return send(res, 409, { error: `job is still ${j.status}`, status: j.status, progress: j.progress });
      const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(j.dir, f), 'utf8')); } catch (_) { return null; } };
      // Which deliverables actually exist on disk (the n8n QA gate refuses to upload without all of them).
      const files = Object.fromEntries(['video.mp4', 'thumbnail.png', 'metadata.json', 'result.json', 'qa.json', 'battle.json', 'events.json'].map((f) => {
        const fp = path.join(j.dir, f); return [f, fs.existsSync(fp) && fs.statSync(fp).size > 0];
      }));
      return send(res, 200, { job_id: j.job_id, status: j.status, error: j.error || null, job_dir: rel(j.dir), files, result: read('result.json'), metadata: j.status === 'complete' ? read('metadata.json') : null, qa: read('qa.json'), battle: read('battle.json'), upload: uploads.readUpload(j.dir, j.job_id), instagram: uploads.readInstagram(j.dir, j.job_id) });
    }

    // ---- Instagram Reel state (same idempotency rules as YouTube; see service/uploads.js).
    // A Reel attempt can only start once the job's YouTube upload is recorded as uploaded.
    // POST /jobs/:id/instagram/publish posts the Reel (service/instagram.js) and always answers
    // 200 with the outcome, so an Instagram problem can never fail the n8n run.
    if (m === 'POST' && (mm = /^\/jobs\/([A-Za-z0-9_]+)\/instagram\/publish$/.exec(p))) {
      const j = store.get(mm[1]);
      if (!j) return send(res, 404, { error: `unknown job ${mm[1]}` });
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      if (j.status !== 'complete') return send(res, 409, { error: `job is ${j.status}; only complete, QA-passed jobs can be posted` });
      let body = {};
      try { const t = await readBody(req); body = t ? JSON.parse(t) : {}; } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      const runKey = body && typeof body.run_key === 'string' && /^[\w.:#@-]{1,64}$/.test(body.run_key) ? body.run_key : null;
      const out = await require('./instagram').publishReel(Object.assign({ jobDir: j.dir, jobId: j.job_id, cfg, runKey, log }, cfg.instagramTestOpts || {}));
      log(`${j.job_id} instagram publish: ${out.status}${out.media_id ? ' ' + out.media_id : ''}${out.reason ? ' (' + out.reason + ')' : ''}${out.error ? ' - ' + out.error : ''}`);
      return send(res, 200, Object.assign({ job_id: j.job_id }, out));
    }
    if (m === 'GET' && p === '/instagram/check') {
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      const r = await require('./instagram').checkAccount(cfg, cfg.instagramTestOpts || {});
      return send(res, 200, Object.assign({ enabled: cfg.instagramUploadEnabled === true }, r));
    }
    if ((mm = /^\/jobs\/([A-Za-z0-9_]+)\/instagram$/.exec(p)) && (m === 'GET' || m === 'POST')) {
      const j = store.get(mm[1]);
      if (!j) return send(res, 404, { error: `unknown job ${mm[1]}` });
      if (m === 'GET') return send(res, 200, uploads.readInstagram(j.dir, j.job_id));
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      if (j.status !== 'complete') return send(res, 409, { error: `job is ${j.status}; only complete, QA-passed jobs can be posted` });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      if (body && body.status === 'uploading' && uploads.readUpload(j.dir, j.job_id).status !== 'uploaded') {
        return send(res, 409, { error: 'the YouTube upload of this job is not recorded as uploaded; Instagram only follows a successful YouTube upload' });
      }
      const r = uploads.updateInstagram(j.dir, j.job_id, body);
      if (r.ok) log(`${j.job_id} instagram: ${r.body.status}${r.body.media_id ? ' ' + r.body.media_id : ''}${body && body.container_id ? ' container ' + body.container_id : ''}`);
      return send(res, r.status, r.body);
    }

    // ---- upload state (idempotency for the YouTube step; rules in service/uploads.js)
    if ((mm = /^\/jobs\/([A-Za-z0-9_]+)\/upload$/.exec(p)) && (m === 'GET' || m === 'POST')) {
      const j = store.get(mm[1]);
      if (!j) return send(res, 404, { error: `unknown job ${mm[1]}` });
      if (m === 'GET') return send(res, 200, uploads.readUpload(j.dir, j.job_id));
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      if (j.status !== 'complete') return send(res, 409, { error: `job is ${j.status}; only complete, QA-passed jobs can be uploaded` });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      const r = uploads.updateUpload(j.dir, j.job_id, body);
      if (r.ok) log(`${j.job_id} upload: ${r.body.status}${r.body.video_id ? ' ' + r.body.video_id : ''}${body.thumbnail ? ' thumbnail ' + body.thumbnail : ''}`);
      return send(res, r.status, r.body);
    }

    // ---- automation run log (every n8n run, success or failure)
    // Failure records the error workflow wrote to disk while the engine was down are
    // folded in first, so /runs always shows them.
    const ingestPending = () => {
      try {
        return uploads.ingestPendingRuns(cfg.outputDir, cfg.pendingRunsDir, (id) => { const j = store.get(id); return j ? j.dir : null; }, VERSION, log);
      } catch (e) { log(`could not ingest pending run records from ${cfg.pendingRunsDir}: ${e.message}`); return 0; }
    };
    if (m === 'POST' && p === '/runs') {
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      ingestPending();
      const j = body && body.job_id ? store.get(String(body.job_id)) : null;
      const r = uploads.appendRun(cfg.outputDir, j ? j.dir : (body && body.job_id ? lbDirFor(String(body.job_id)) : null), body, VERSION);
      if (r.ok) log(`run ${r.body.run_key}: ${r.body.status}${r.body.stage ? ' at ' + r.body.stage : ''}${r.body.job_id ? ' (' + r.body.job_id + ')' : ''}${r.body.youtube_video_id ? ' video ' + r.body.youtube_video_id : ''}`);
      return send(res, r.status, r.ok ? { ok: true, run: Object.assign({}, r.body, { groq_plan: undefined }) } : r.body);
    }
    if (m === 'GET' && p === '/runs') {
      ingestPending();
      const n = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      return send(res, 200, { runs: uploads.readRuns(cfg.outputDir, n).reverse().map((r) => Object.assign({}, r, { groq_plan: undefined })) });
    }

    // ---- weekly weapon leaderboard (rendering runs in a child process; see leaderboard_jobs.js)
    if (m === 'GET' && p === '/leaderboard') return send(res, 200, { enabled: cfg.leaderboardEnabled === true, snapshots: lbStore.list(), stats: lbStore.stats() });
    if (m === 'POST' && p === '/leaderboard/generate') {
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      let body;
      try { const t = await readBody(req); body = t ? JSON.parse(t) : {}; } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      body = body && typeof body === 'object' ? body : {};
      if (body.run_key != null && (typeof body.run_key !== 'string' || !/^[\w.:#@-]{1,64}$/.test(body.run_key))) return send(res, 400, { error: 'run_key must be a short identifier' });
      if (body.date != null && (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date))) return send(res, 422, { error: 'date must be YYYY-MM-DD' });
      const sizes = { '1080x1920': { width: 1080, height: 1920 }, '720x1280': { width: 720, height: 1280 } };
      if (body.render_size != null && !sizes[body.render_size]) return send(res, 422, { error: `render_size must be one of ${Object.keys(sizes).join(', ')}` });
      const r = lbStore.generate({ runKey: body.run_key || null, date: body.date || null, render: Object.assign({ fps: 60 }, sizes[body.render_size || '1080x1920']) });
      return send(res, r.status, r.body);
    }
    if (m === 'GET' && (mm = /^\/leaderboard\/(lb_\d{8})$/.exec(p))) {
      const v = lbStore.view(mm[1]);
      return v ? send(res, 200, v) : send(res, 404, { error: `unknown leaderboard ${mm[1]}` });
    }
    if (m === 'GET' && (mm = /^\/leaderboard\/(lb_\d{8})\/(video|thumbnail|slides\/(\d{1,2})(?:\.jpg)?)$/.exec(p))) {
      const s = lbStore.get(mm[1]);
      if (!s) return send(res, 404, { error: `unknown leaderboard ${mm[1]}` });
      if (s.status !== 'complete') return send(res, 409, { error: `leaderboard is ${s.status}; files are only served for complete, QA-passed snapshots` });
      if (mm[2] === 'video') return sendFile(res, path.join(s.dir, 'video.mp4'), 'video/mp4');
      if (mm[2] === 'thumbnail') return sendFile(res, path.join(s.dir, 'thumbnail.png'), 'image/png');
      return sendFile(res, path.join(s.dir, 'slides', `${Number(mm[3])}.jpg`), 'image/jpeg');
    }
    if ((mm = /^\/leaderboard\/(lb_\d{8})\/upload$/.exec(p)) && (m === 'GET' || m === 'POST')) {
      const s = lbStore.get(mm[1]);
      if (!s) return send(res, 404, { error: `unknown leaderboard ${mm[1]}` });
      if (m === 'GET') return send(res, 200, uploads.readUpload(s.dir, s.id));
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      if (s.status !== 'complete') return send(res, 409, { error: `leaderboard is ${s.status}; only complete, QA-passed snapshots can be uploaded` });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      const r = uploads.updateUpload(s.dir, s.id, body);
      if (r.ok) log(`${s.id} upload: ${r.body.status}${r.body.video_id ? ' ' + r.body.video_id : ''}${body.thumbnail ? ' thumbnail ' + body.thumbnail : ''}`);
      return send(res, r.status, r.body);
    }
    if ((mm = /^\/leaderboard\/(lb_\d{8})\/instagram$/.exec(p)) && (m === 'GET' || m === 'POST')) {
      const s = lbStore.get(mm[1]);
      if (!s) return send(res, 404, { error: `unknown leaderboard ${mm[1]}` });
      if (m === 'GET') return send(res, 200, uploads.readInstagram(s.dir, s.id));
      // Manual reconciliation of the carousel record (same rules as the battle Reels).
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      if (s.status !== 'complete') return send(res, 409, { error: `leaderboard is ${s.status}; only complete, QA-passed snapshots can be posted` });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      if (body && body.status === 'uploading' && uploads.readUpload(s.dir, s.id).status !== 'uploaded') {
        return send(res, 409, { error: 'the YouTube upload of this leaderboard is not recorded as uploaded; Instagram only follows a successful YouTube upload' });
      }
      const r = uploads.updateInstagram(s.dir, s.id, body);
      if (r.ok) log(`${s.id} instagram: ${r.body.status}${r.body.media_id ? ' ' + r.body.media_id : ''}`);
      return send(res, r.status, r.body);
    }
    if (m === 'POST' && (mm = /^\/leaderboard\/(lb_\d{8})\/instagram\/publish$/.exec(p))) {
      const s = lbStore.get(mm[1]);
      if (!s) return send(res, 404, { error: `unknown leaderboard ${mm[1]}` });
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      if (s.status !== 'complete') return send(res, 409, { error: `leaderboard is ${s.status}; only complete, QA-passed snapshots can be posted` });
      let body = {};
      try { const t = await readBody(req); body = t ? JSON.parse(t) : {}; } catch (e) { return send(res, 400, { error: `invalid JSON: ${e.message}` }); }
      const runKey = body && typeof body.run_key === 'string' && /^[\w.:#@-]{1,64}$/.test(body.run_key) ? body.run_key : null;
      const out = await require('./leaderboard_instagram').publishCarousel(Object.assign({ dir: s.dir, id: s.id, cfg, runKey, log }, cfg.leaderboardInstagramTestOpts || {}));
      log(`${s.id} instagram carousel: ${out.status}${out.media_id ? ' ' + out.media_id : ''}${out.reason ? ' (' + out.reason + ')' : ''}${out.error ? ' - ' + out.error : ''}`);
      return send(res, 200, Object.assign({ id: s.id }, out));
    }

    // ---- publishing switches for the n8n workflow (from .env; token required).
    // Visibility / upload switch / Telegram target live in ONE place (.env), not inside the workflow.
    if (m === 'GET' && p === '/automation/config') {
      const auth = authorized(req);
      if (!auth.ok) return send(res, auth.status, { error: auth.error });
      return send(res, 200, {
        engine_version: VERSION,
        youtube_upload_enabled: cfg.youtubeUploadEnabled === true,
        youtube_visibility: cfg.youtubeVisibility,
        telegram_configured: !!cfg.telegramChatId,
        telegram_chat_id: cfg.telegramChatId || null,
        // Instagram is ON only when the switch is on AND the account id + token are set.
        instagram_upload_enabled: cfg.instagramUploadEnabled === true && !!cfg.instagramUserId && !!cfg.instagramAccessToken,
        instagram_configured: !!cfg.instagramUserId && !!cfg.instagramAccessToken,
        groq_configured: !!cfg.groqKey,
        groq_model: cfg.groqModel || 'openai/gpt-oss-20b',
        // Weekly leaderboard: its own switch; the carousel also needs INSTAGRAM_UPLOAD_ENABLED
        // and the GitHub Pages slide hosting (token never returned).
        leaderboard_enabled: cfg.leaderboardEnabled === true,
        leaderboard_pages_configured: !!cfg.pagesGithubToken && !!cfg.pagesGithubRepo && !!cfg.pagesBaseUrl,
      });
    }
    return send(res, 404, { error: `no route ${m} ${p}` });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`ERROR ${req.method} ${req.url}: ${e.stack || e}`);
      if (!res.headersSent) send(res, 500, { error: 'internal error', detail: String(e.message || e) });
      else res.destroy();
    });
  });
  return { server, store, cfg, log, ingestPending: () => uploads.ingestPendingRuns(cfg.outputDir, cfg.pendingRunsDir, (id) => { const j = store.get(id); return j ? j.dir : null; }, VERSION, log) };
}

if (require.main === module) {
  const { server, cfg, log, ingestPending } = createServer();
  // A second instance must not crash with a stack trace (or touch the running one's state).
  server.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') {
      console.error(`ERROR: port ${cfg.port} on ${cfg.host} is already in use — another engine instance is probably running (check: npm run health). Not starting a second one.`);
      process.exit(2);
    }
    console.error(`ERROR: the engine could not listen on ${cfg.host}:${cfg.port}: ${e && e.message}`);
    process.exit(1);
  });
  server.listen(cfg.port, cfg.host, () => {
    log(`physics-battle-factory engine v${VERSION} listening on http://${cfg.host}:${cfg.port}`);
    log(`output: ${cfg.outputDir}`);
    if (!cfg.apiKey) log('WARNING: ENGINE_API_KEY is not set — POST /generate will refuse all requests until it is configured (.env or environment).');
    try {
      fs.mkdirSync(cfg.pendingRunsDir, { recursive: true });
      const n = ingestPending();
      if (n) log(`ingested ${n} pending run record(s) from ${cfg.pendingRunsDir}`);
    } catch (e) { log(`WARNING: pending run records folder ${cfg.pendingRunsDir} is not usable: ${e.message}`); }
  });
  const stop = () => { log('shutting down'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createServer };
