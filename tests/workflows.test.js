// Production n8n workflows: structure (what can reach what) and the decision logic of every
// Code node, executed with a stubbed n8n context. No n8n, network or engine needed.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const gen = require('../scripts/build-n8n-workflows');
const C = gen.CODE;

const prod = gen.buildProductionWorkflow();
const errWf = gen.buildErrorWorkflow();
const byName = (wf, n) => wf.nodes.find((x) => x.name === n);
const edges = (wf) => {
  const out = {};
  for (const [from, c] of Object.entries(wf.connections)) out[from] = (c.main || []).flatMap((o, i) => (o || []).map((l) => ({ to: l.node, out: i })));
  return out;
};
/** Every simple path from `from` to `to` (cycles cut). */
function paths(wf, from, to) {
  const E = edges(wf), res = [];
  const walk = (n, seen) => {
    if (n === to) { res.push(seen); return; }
    for (const e of E[n] || []) if (!seen.includes(e.to)) walk(e.to, seen.concat(e.to));
  };
  walk(from, [from]);
  return res;
}
const reachable = (wf, from) => {
  const E = edges(wf), seen = new Set([from]), q = [from];
  while (q.length) for (const e of E[q.shift()] || []) if (!seen.has(e.to)) { seen.add(e.to); q.push(e.to); }
  return seen;
};

// ---- run a Code node's JS with a fake n8n context
function run(js, { json = {}, nodes = {}, runIndex = 0, input = null, now } = {}) {
  const $ = (name) => {
    if (!(name in nodes)) throw new Error(`Referenced node is unexecuted: ${name}`);
    const v = nodes[name];
    const item = v && v.__item ? v.__item : { json: v };
    return { first: () => item, last: () => item, all: () => [item] };
  };
  const realNow = Date.now;
  if (now) Date.now = () => now;
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('$json', '$', '$runIndex', '$execution', '$workflow', '$input', js);
    return fn(json, $, runIndex, { id: '4711' }, { name: 'PBS production — Shorts 21:00 + 23:00 IST' }, { first: () => input || { json } });
  } finally { Date.now = realNow; }
}
const CTX = { run_key: 'pbs-2026-10-11-2100', run_date_ist: '2026-10-11', run_slot_ist: '21:00', engine_url: 'http://127.0.0.1:3810', execution_id: '4711', started_at: '2026-10-11T12:30:00.000Z', health_wait_seconds: 15, health_max_checks: 8, poll_seconds: 15, max_polls: 120, max_failed_jobs_per_run: 3 };

// ================================================================= structure
test('production workflow: manual + daily 00:00 and 16:00 triggers in Asia/Kolkata, failure workflow attached, imported inactive', () => {
  assert.equal(prod.active, false);
  assert.equal(prod.settings.timezone, 'Asia/Kolkata');
  assert.equal(prod.settings.errorWorkflow, errWf.id);
  const sched = prod.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger');
  assert.deepEqual(sched.parameters.rule.interval, [
    { field: 'days', daysInterval: 1, triggerAtHour: 0, triggerAtMinute: 0 },
    { field: 'days', daysInterval: 1, triggerAtHour: 16, triggerAtMinute: 0 },
  ]);
  assert.ok(prod.nodes.find((n) => n.type === 'n8n-nodes-base.manualTrigger'));
  assert.equal(prod.nodes.indexOf(byName(prod, 'Manual trigger')), 0, 'manual trigger first (n8n CLI starts at the first starting node)');
  const names = new Set(prod.nodes.map((n) => n.name));
  assert.equal(names.size, prod.nodes.length, 'unique node names');
  for (const wf of [prod, errWf]) for (const [from, c] of Object.entries(wf.connections)) {
    assert.ok(wf.nodes.find((n) => n.name === from), from);
    for (const o of c.main) for (const l of o) assert.ok(wf.nodes.find((n) => n.name === l.node), `${from} -> ${l.node}`);
  }
  assert.equal(errWf.settings.errorWorkflow, undefined, 'the failure workflow never calls itself');
  assert.ok(errWf.nodes[0].type === 'n8n-nodes-base.errorTrigger');
});

test('production workflow: YouTube can only be reached after QA, the upload switch, the download and the recorded "uploading" state', () => {
  for (const trigger of ['Manual trigger', 'Daily 00:00 + 16:00 IST']) {
    const ps = paths(prod, trigger, 'YouTube upload');
    assert.ok(ps.length > 0, 'YouTube is reachable');
    for (const p of ps) {
      for (const must of ['Engine healthy?', 'Get automation config', 'Decide job', 'Job ref', 'QA gate', 'Get upload record', 'Upload decision', 'Upload enabled?', 'Check download', 'Mark uploading', 'Check uploading']) {
        assert.ok(p.includes(must), `${must} on every path to YouTube: ${p.join(' > ')}`);
      }
      assert.ok(p.indexOf('QA gate') < p.indexOf('Mark uploading') && p.indexOf('Mark uploading') < p.indexOf('YouTube upload'));
    }
  }
  // the switch's TRUE output leads to the upload; FALSE to Mark skipped
  const E = edges(prod);
  assert.deepEqual(E['Upload enabled?'], [{ to: 'Download video', out: 0 }, { to: 'Mark skipped', out: 1 }]);
  assert.match(byName(prod, 'Upload enabled?').parameters.conditions.conditions[0].leftValue, /action === 'upload'/);
  // an already-uploaded job never reaches YouTube again
  for (const p of paths(prod, 'Already uploaded?', 'YouTube upload')) assert.ok(p[1] !== 'Final upload record', 'already-uploaded branch bypasses upload');
  assert.deepEqual(E['Already uploaded?'][0], { to: 'Final upload record', out: 0 });
});

test('production workflow: the video id is recorded right after the upload, before thumbnail, run record and Telegram', () => {
  const E = edges(prod);
  assert.deepEqual(E['YouTube upload'], [{ to: 'Check upload response', out: 0 }, { to: 'Classify upload error', out: 1 }]);
  assert.deepEqual(E['Check upload response'], [{ to: 'Record uploaded', out: 0 }]);
  assert.deepEqual(E['Record uploaded'], [{ to: 'Check recorded upload', out: 0 }]);
  const p = paths(prod, 'Record uploaded', 'Telegram success')[0];
  assert.ok(p.indexOf('Set thumbnail') > 0 && p.indexOf('Record run') > p.indexOf('Set thumbnail') && p.indexOf('Telegram success') > p.indexOf('Record run'));
  // the YouTube upload sends the configured visibility, never a constant
  const yt = byName(prod, 'YouTube upload');
  assert.equal(yt.onError, 'continueErrorOutput');
  assert.equal(yt.disabled, undefined, 'no disabled node that would silently pass items through');
  assert.equal(yt.parameters.options.privacyStatus, "={{ $('Check config').first().json.youtube_visibility }}");
  assert.equal(yt.parameters.categoryId, "={{ $('QA gate').first().json.category_id }}", 'category comes from metadata.json, not a constant');
});

test('production workflow: notifications and thumbnails are best-effort and can never fail the run', () => {
  for (const n of ['Telegram success', 'Download thumbnail', 'Set thumbnail', 'Record thumbnail']) assert.equal(byName(prod, n).onError, 'continueRegularOutput', n);
  for (const t of [byName(prod, 'Telegram success'), byName(errWf, 'Telegram failure')]) assert.deepEqual([t.retryOnFail, t.maxTries], [true, 3], `${t.name}: transient Telegram timeouts are retried`);
  assert.deepEqual(edges(prod)['Telegram success'] || [], [], 'nothing runs after the notification');
  for (const rec of ['Record run', 'Record uploaded', 'Record thumbnail', 'Mark uploading']) {
    assert.equal(reachable(prod, 'Telegram success').has(rec), false, `Telegram cannot influence ${rec}`);
  }
  const tgErr = byName(errWf, 'Telegram failure');
  assert.equal(tgErr.onError, 'continueRegularOutput');
  for (const n of ['Pending record file', 'Write pending record']) assert.equal(byName(errWf, n).onError, 'continueRegularOutput', n);
});

test('production workflow: every loop is bounded (health wait and job polling only)', () => {
  const E = edges(prod);
  const back = [];
  for (const [from, list] of Object.entries(E)) for (const e of list) if (reachable(prod, e.to).has(from)) back.push(`${from}->${e.to}`);
  // the only cycles: health wait loop and job poll loop
  const cycleNodes = new Set(back.flatMap((s) => s.split('->')));
  for (const n of cycleNodes) assert.ok(['Engine health', 'Health check', 'Engine healthy?', 'Wait for engine', 'Job status', 'Job state', 'Job finished?', 'Wait for job'].includes(n), `unexpected loop through ${n}`);
  // and the code that drives each loop throws at its limit
  assert.throws(() => run(C.HEALTH_CHECK, { json: { error: { message: 'ECONNREFUSED' } }, nodes: { 'Run context': CTX }, runIndex: 7 }), /not healthy after 8 checks/);
  assert.throws(() => run(C.JOB_STATE, { json: { statusCode: 200, body: { job_id: 'j', status: 'rendering' } }, nodes: { 'Run context': CTX, 'Job ref': { job_id: 'j' } }, runIndex: 119 }), /Timed out after 120 polls/);
  assert.throws(() => run(C.JOB_STATE, { json: { error: { message: 'ECONNREFUSED' } }, nodes: { 'Run context': CTX, 'Job ref': { job_id: 'j' } }, runIndex: 119 }), /unreachable while polling/);
  for (const w of ['Wait for engine', 'Wait for job']) assert.equal(byName(prod, w).parameters.unit, 'seconds');
  assert.ok(byName(prod, 'Plan battle').parameters.options.timeout <= 300000);
});

test('production workflow: configuration comes from /automation/config only (no copied switches)', () => {
  const txt = JSON.stringify(prod);
  assert.doesNotMatch(txt, /youtube_upload_enabled:\s*(true|false)/, 'no hard-coded upload switch');
  assert.doesNotMatch(txt, /privacyStatus":\s*"(private|public|unlisted)"/, 'no hard-coded visibility');
  assert.match(byName(prod, 'Get automation config').parameters.url, /\/automation\/config$/);
  assert.equal(byName(prod, 'Get automation config').credentials.httpHeaderAuth.name, 'Physics Engine API');
  for (const n of ['Plan battle', 'Validate plan', 'Create job', 'Mark skipped', 'Mark uploading', 'Record uploaded', 'Record upload failed', 'Record thumbnail', 'Record run']) {
    assert.equal(byName(prod, n).credentials.httpHeaderAuth.name, 'Physics Engine API', n);
  }
  assert.equal(prod.nodes.some((n) => n.credentials && n.credentials.httpHeaderAuth && n.credentials.httpHeaderAuth.name === 'Groq API'), false, 'Groq is called by the engine, not by n8n');
  assert.match(byName(prod, 'Plan battle').parameters.url, /\/planner\/plan$/);
});

test('generated workflow files are up to date and contain no secrets', () => {
  const all = gen.buildAll();
  for (const [f, wf] of Object.entries(all)) {
    const onDisk = fs.readFileSync(path.join(ROOT, 'n8n', f), 'utf8');
    assert.equal(onDisk, JSON.stringify(wf, null, 2) + '\n', `n8n/${f} is stale: run node scripts/build-n8n-workflows.js`);
    assert.doesNotMatch(onDisk, /gsk_[A-Za-z0-9]{10,}|Bearer [A-Za-z0-9]{16,}/, `${f}: no secrets`);
  }
  const e = fs.readFileSync(path.join(ROOT, 'n8n', 'production_error_alert.json'), 'utf8');
  assert.match(e, /__TELEGRAM_CHAT_ID__/); assert.match(e, /__PENDING_RUNS_DIR__/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'n8n', 'production_daily.json'), 'utf8'), /__TELEGRAM_CHAT_ID__|\b\d{8,12}\b"/, 'no chat id in the production workflow');
});

// ================================================================= node logic
test('run context: run key is India date + upload slot (stable within a slot, new key per slot)', () => {
  const ctx = (iso) => run(C.RUN_CONTEXT, { now: Date.parse(iso) })[0].json;
  const at = (iso) => ctx(iso).run_key;
  assert.equal(at('2026-10-10T18:30:00Z'), 'pbs-2026-10-11-0000');      // 00:00 IST (midnight slot, dated the new day)
  assert.equal(at('2026-10-11T04:30:00Z'), 'pbs-2026-10-11-0000');      // 10:00 IST manual run = retry of the midnight slot
  assert.equal(at('2026-10-11T10:29:59Z'), 'pbs-2026-10-11-0000');      // 15:59:59 IST
  assert.equal(at('2026-10-11T10:30:00Z'), 'pbs-2026-10-11-1600');      // 16:00 IST
  assert.equal(at('2026-10-11T18:29:59Z'), 'pbs-2026-10-11-1600');      // 23:59:59 IST: a retry of the 16:00 slot
  assert.equal(at('2026-10-11T18:30:00Z'), 'pbs-2026-10-12-0000');      // 00:00 IST next day
  assert.deepEqual([ctx('2026-10-11T10:30:00Z').run_date_ist, ctx('2026-10-11T10:30:00Z').run_slot_ist], ['2026-10-11', '16:00']);
  assert.notEqual(at('2026-10-10T18:30:00Z'), at('2026-10-11T10:30:00Z'), 'the two daily slots never share a run key (else the second upload is skipped)');
  assert.equal(run(C.RUN_CONTEXT)[0].json.execution_id, '4711');
});

test('health check: healthy passes, unhealthy waits, the limit throws', () => {
  const ok = run(C.HEALTH_CHECK, { json: { statusCode: 200, body: { status: 'ok', version: '1.0.0' } }, nodes: { 'Run context': CTX } });
  assert.equal(ok[0].json.healthy, true);
  const degraded = run(C.HEALTH_CHECK, { json: { statusCode: 503, body: { status: 'degraded' } }, nodes: { 'Run context': CTX }, runIndex: 2 });
  assert.equal(degraded[0].json.healthy, false);
});

test('config check: refuses missing switch or invalid visibility; empty Telegram target is allowed', () => {
  const base = { 'Run context': CTX };
  assert.throws(() => run(C.CHECK_CONFIG, { json: { statusCode: 401, body: { error: 'x' } }, nodes: base }), /automation\/config/);
  assert.throws(() => run(C.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: 'true', youtube_visibility: 'private' } }, nodes: base }), /boolean/);
  assert.throws(() => run(C.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: false, youtube_visibility: 'secret' } }, nodes: base }), /visibility/);
  const c = run(C.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: false, youtube_visibility: 'private', telegram_configured: false, telegram_chat_id: null } }, nodes: base })[0].json;
  assert.deepEqual([c.youtube_upload_enabled, c.youtube_visibility, c.telegram_chat_id], [false, 'private', '']);
});

test('decide job: reuse any live job of the run key, generate only after failures, and stop after 3 failures', () => {
  const list = (jobs) => ({ statusCode: 200, body: { jobs } });
  // reads the jobs from 'Find run jobs' ($json is the retry gate's output)
  const dj = (resp) => run(C.DECIDE_JOB, { json: { go: true }, nodes: { 'Run context': CTX, 'Find run jobs': resp } });
  let r = dj(list([{ job_id: 'b', status: 'complete', seed: 5 }, { job_id: 'a', status: 'failed' }]))[0].json;
  assert.deepEqual([r.action, r.job_id, r.reused], ['reuse', 'b', true]);
  r = dj(list([{ job_id: 'c', status: 'rendering' }]))[0].json;
  assert.equal(r.action, 'reuse', 'a job still rendering is followed, not duplicated');
  assert.equal(dj(list([]))[0].json.action, 'generate');
  assert.equal(dj(list([{ job_id: 'a', status: 'failed' }, { job_id: 'b', status: 'failed' }]))[0].json.action, 'generate');
  assert.throws(() => dj(list([{ status: 'failed' }, { status: 'failed' }, { status: 'failed' }])), /3 failed jobs/);
  assert.throws(() => dj({ error: { message: 'ECONNREFUSED' } }), /Could not list the jobs/);
});

test('retry passes: 20 and 45 min after each slot, same run key, and they only redo a failed slot or a failed Instagram post', () => {
  const W = require('../scripts/build-n8n-workflows');
  assert.deepEqual(W.RETRY_TIMES, ['00:20', '00:45', '16:20', '16:45']);
  const trig = byName(prod, 'Retry passes');
  assert.equal(trig.type, 'n8n-nodes-base.scheduleTrigger');
  assert.deepEqual(trig.parameters.rule.interval.map((i) => [i.triggerAtHour, i.triggerAtMinute]), [[0, 20], [0, 45], [16, 20], [16, 45]]);
  // a retry pass goes through the same checks as the slot, and the gate sits before Decide job
  const ps = paths(prod, 'Retry passes', 'YouTube upload');
  assert.ok(ps.length > 0);
  for (const p of ps) for (const must of ['Run context', 'Engine healthy?', 'Retry gate', 'Run this pass?', 'Decide job', 'QA gate', 'Mark uploading']) assert.ok(p.includes(must), `${must}: ${p.join(' > ')}`);
  assert.deepEqual(edges(prod)['Run this pass?'], [{ to: 'Decide job', out: 0 }], 'FALSE ends the pass quietly');
  const ctx = (o) => Object.assign({}, CTX, { retry: true, minutes_since_slot: 45 }, o);
  const runs = (list) => ({ statusCode: 200, body: { runs: list } });
  const jobs = (list) => ({ statusCode: 200, body: { jobs: list } });
  const gate = (c, rs, js = []) => run(C.RETRY_GATE, { json: runs(rs), nodes: { 'Run context': c, 'Find run jobs': jobs(js) } })[0].json;
  const k = CTX.run_key;
  // the slot itself and manual runs always go
  assert.equal(gate(Object.assign({}, CTX, { retry: false }), []).go, true);
  // done slot: quiet
  assert.equal(gate(ctx(), [{ run_key: k, status: 'success', upload_status: 'uploaded', instagram_status: 'uploaded' }]).go, false);
  // another slot's failure is not ours
  assert.equal(gate(ctx(), [{ run_key: 'pbs-2026-10-10-2100', status: 'failed' }, { run_key: k, status: 'success', instagram_status: 'uploaded' }]).go, false);
  // failed slot (e.g. no DNS at slot time): redo
  let g = gate(ctx(), [{ run_key: k, status: 'failed', stage: 'Check plan', error: 'Groq request failed: ENOTFOUND' }]);
  assert.equal(g.go, true); assert.match(g.why, /ENOTFOUND/);
  // the NEWEST record counts (runs are newest first): failed then a later success = done
  assert.equal(gate(ctx(), [{ run_key: k, status: 'success', instagram_status: 'already_uploaded' }, { run_key: k, status: 'failed' }]).go, false);
  // uncertain YouTube upload: never retried automatically
  assert.equal(gate(ctx(), [{ run_key: k, status: 'failed', uncertain_upload: true }]).go, false);
  // YouTube fine, Instagram failed / engine call timed out: redo (YouTube is reused, never uploaded again)
  assert.equal(gate(ctx(), [{ run_key: k, status: 'success', instagram_status: 'failed' }]).go, true);
  assert.equal(gate(ctx(), [{ run_key: k, status: 'success', instagram_status: 'error' }]).go, true);
  assert.equal(gate(ctx(), [{ run_key: k, status: 'success', instagram_status: 'uncertain' }]).go, false, 'uncertain Instagram needs a human');
  // no record: still running (a job exists) -> leave it; nothing at all after 40 min -> the slot never ran
  assert.equal(gate(ctx(), [], [{ job_id: 'x', status: 'complete' }]).go, false);
  assert.equal(gate(ctx({ minutes_since_slot: 20 }), []).go, false);
  assert.equal(gate(ctx({ minutes_since_slot: 45 }), []).go, true);
  assert.equal(gate(ctx(), [], [{ job_id: 'x', status: 'failed' }]).go, true);
  assert.throws(() => run(C.RETRY_GATE, { json: { error: { message: 'ECONNREFUSED' } }, nodes: { 'Run context': ctx(), 'Find run jobs': jobs([]) } }), /could not read \/runs/);
  // run context marks retry passes and knows how long ago the slot started
  const rc = run(C.RUN_CONTEXT, { json: { retry: true }, now: Date.parse('2026-10-11T10:50:00.000Z') })[0].json;   // 16:20 IST
  assert.deepEqual([rc.run_key, rc.retry, rc.minutes_since_slot], ['pbs-2026-10-11-1600', true, 20]);
  assert.equal(run(C.RUN_CONTEXT, { json: {}, now: Date.parse('2026-10-11T10:30:00.000Z') })[0].json.retry, false);
});

test('planner / validation / job creation checks stop on every failure mode', () => {
  const base = { 'Run context': CTX };
  assert.throws(() => run(C.CHECK_PLAN, { json: { statusCode: 502, body: { error: 'Groq did not produce a valid plan after 3 attempts' } }, nodes: base }), /Planner failed \(HTTP 502\)/);
  assert.throws(() => run(C.CHECK_PLAN, { json: { statusCode: 200, body: { seed: 5, plan: { seed: 6 } } }, nodes: base }), /seed/);
  const p = run(C.CHECK_PLAN, { json: { statusCode: 200, body: { seed: 5, seed_basis: 'x', plan: { scenario_id: 'sword_vs_bow', seed: 5 }, attempts: [{}, {}], model: 'm', groq_raw: { arena: 'open' } } }, nodes: base })[0].json;
  assert.deepEqual(p.request, { scenario: { scenario_id: 'sword_vs_bow', seed: 5 }, source: 'pbs-2026-10-11-2100' }, 'the job is tagged with the run key');
  assert.equal(p.groq_attempts, 2);
  const withPlan = Object.assign({ 'Check plan': p }, base);
  assert.throws(() => run(C.CHECK_VALID, { json: { statusCode: 422, body: { details: [{ path: 'scenario.arena', message: 'unknown' }] } }, nodes: withPlan }), /scenario.arena: unknown/);
  assert.deepEqual(run(C.CHECK_VALID, { json: { statusCode: 200, body: { valid: true } }, nodes: withPlan })[0].json.request, p.request);
  assert.throws(() => run(C.CHECK_JOB, { json: { statusCode: 409, body: { existing_job_id: 'j' } }, nodes: base }), /Duplicate battle/);
  assert.equal(run(C.CHECK_JOB, { json: { statusCode: 202, body: { job_id: 'j', seed: 5 } }, nodes: base })[0].json.reused, false);
});

test('QA gate: only a complete, QA-passed job with every deliverable continues', () => {
  const nodes = { 'Run context': CTX, 'Job ref': { job_id: 'j' } };
  const files = Object.fromEntries(['video.mp4', 'thumbnail.png', 'metadata.json', 'result.json', 'qa.json', 'battle.json', 'events.json'].map((f) => [f, true]));
  const good = { job_id: 'j', status: 'complete', files, qa: { passed: true, checks: [1, 2] }, result: { seed: 5, winner: 'bow', decision: 'ko', duration: 40 }, metadata: { title: 'T', tags: ['a'] } };
  assert.equal(run(C.QA_GATE, { json: { statusCode: 200, body: good }, nodes })[0].json.title, 'T');
  assert.equal(run(C.QA_GATE, { json: { statusCode: 200, body: good }, nodes })[0].json.category_id, '24', 'missing/invalid category falls back to Entertainment');
  assert.equal(run(C.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { metadata: Object.assign({}, good.metadata, { category_id: '20' }) }) }, nodes })[0].json.category_id, '20');
  assert.throws(() => run(C.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { status: 'failed', error: 'QA failed', qa: { passed: false, failed: ['fps'] } }) }, nodes }), /did not complete .*QA: fps/);
  assert.throws(() => run(C.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { qa: { passed: false, failed: ['x'] } }) }, nodes }), /QA did not pass/);
  assert.throws(() => run(C.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { files: Object.assign({}, files, { 'thumbnail.png': false }) }) }, nodes }), /Missing deliverables .*thumbnail.png/);
  assert.throws(() => run(C.QA_GATE, { json: { statusCode: 404, body: {} }, nodes }), /Could not fetch/);
});

test('upload decision: uploaded -> never again; uploading -> stop for reconciliation; switch off -> skip', () => {
  const nodes = (enabled) => ({ 'Run context': CTX, 'Check config': { youtube_upload_enabled: enabled, youtube_visibility: 'private' }, 'QA gate': { job_id: 'j' } });
  const rec = (u) => ({ statusCode: 200, body: u });
  assert.equal(run(C.UPLOAD_DECISION, { json: rec({ status: 'uploaded', video_id: 'VID_123456' }), nodes: nodes(true) })[0].json.action, 'already_uploaded');
  assert.equal(run(C.UPLOAD_DECISION, { json: rec({ status: 'uploaded', video_id: 'VID_123456' }), nodes: nodes(false) })[0].json.action, 'already_uploaded');
  assert.throws(() => run(C.UPLOAD_DECISION, { json: rec({ status: 'uploading', attempt_started_at: 't' }), nodes: nodes(true) }), /UPLOAD OUTCOME UNCERTAIN/);
  assert.throws(() => run(C.UPLOAD_DECISION, { json: rec({ status: 'uploading' }), nodes: nodes(false) }), /UPLOAD OUTCOME UNCERTAIN/, 'even with uploads switched off');
  assert.throws(() => run(C.UPLOAD_DECISION, { json: rec({ status: 'unreadable', error: 'bad json' }), nodes: nodes(true) }), /reconcile manually/);
  for (const s of ['none', 'skipped', 'failed']) {
    assert.equal(run(C.UPLOAD_DECISION, { json: rec({ status: s, attempts: 1 }), nodes: nodes(false) })[0].json.action, 'skip', s);
    assert.equal(run(C.UPLOAD_DECISION, { json: rec({ status: s, attempts: 1 }), nodes: nodes(true) })[0].json.action, 'upload', s);
  }
  assert.throws(() => run(C.UPLOAD_DECISION, { json: rec({ status: 'failed', attempts: 3 }), nodes: nodes(true) }), /exhausted/);
});

test('upload outcome: a missing video id or an unclear error is UNCERTAIN; only clear refusals are definite failures', () => {
  const nodes = { 'Run context': CTX, 'QA gate': { job_id: 'j' } };
  assert.equal(run(C.CHECK_UPLOAD_RESPONSE, { json: { uploadId: 'dQw4w9WgXcQ' }, nodes })[0].json.video_id, 'dQw4w9WgXcQ');
  assert.throws(() => run(C.CHECK_UPLOAD_RESPONSE, { json: { kind: 'youtube#video' }, nodes }), /UPLOAD OUTCOME UNCERTAIN/);
  const cls = (error) => run(C.CLASSIFY_UPLOAD_ERROR, { json: { error } })[0].json.definite;
  assert.equal(cls('Authorization failed - please check your credentials'), true);
  assert.equal(cls('Forbidden - perhaps check your credentials?'), true);
  assert.equal(cls('The request cannot be completed because you have exceeded your quota.'), true);
  assert.equal(cls('invalid_grant'), true);
  assert.equal(cls('The credential "YouTube account" needs to be reconnected.'), true, 'token refresh fails before any upload request');
  assert.equal(cls('Request failed with status code 401'), true);
  assert.equal(cls('Request failed with status code 503'), false);
  assert.equal(cls('socket hang up'), false);
  assert.equal(cls('ETIMEDOUT'), false);
  assert.equal(cls('The service was not able to process your request'), false);
  assert.equal(cls(''), false);
  assert.throws(() => run(C.STOP_UPLOAD_UNCERTAIN, { json: { message: 'socket hang up' }, nodes }), /UPLOAD OUTCOME UNCERTAIN .*stays "uploading"/);
  assert.throws(() => run(C.STOP_UPLOAD_FAILED, { json: { statusCode: 200 }, nodes: Object.assign({ 'Classify upload error': { message: 'quota' } }, nodes) }), /recorded as failed/);
});

test('upload records: a failed "uploading" mark stops before YouTube; a lost video-id record is flagged', () => {
  const nodes = { 'Run context': CTX, 'QA gate': { job_id: 'j' }, 'Check download': { __item: { json: {}, binary: { data: { mimeType: 'video/mp4' } } } } };
  assert.throws(() => run(C.CHECK_MARK_UPLOADING, { json: { statusCode: 409, body: { error: 'did not report back', interrupted: true } }, nodes }), /UPLOAD OUTCOME UNCERTAIN/);
  assert.throws(() => run(C.CHECK_MARK_UPLOADING, { json: { statusCode: 409, body: { error: 'upload attempts exhausted (3/3)' } }, nodes }), /Could not start the upload .*exhausted/);
  const ok = run(C.CHECK_MARK_UPLOADING, { json: { statusCode: 200, body: { status: 'uploading' } }, nodes });
  assert.equal(ok[0].binary.data.mimeType, 'video/mp4', 'the video travels on to the YouTube node');
  const n2 = Object.assign({ 'Check upload response': { video_id: 'dQw4w9WgXcQ' } }, nodes);
  assert.throws(() => run(C.CHECK_RECORDED_UPLOAD, { json: { statusCode: 500, body: {} }, nodes: n2 }), /UPLOAD RECORD MISSING: video dQw4w9WgXcQ IS on YouTube/);
  assert.throws(() => run(C.CHECK_DOWNLOAD, { json: {}, input: { json: {}, binary: {} }, nodes }), /did not return the video/);
});

test('thumbnail outcome is recorded either way and never throws', () => {
  assert.deepEqual(run(C.THUMB_OUTCOME, { json: { statusCode: 200, body: {} } })[0].json, { thumbnail: 'uploaded', thumbnail_error: null });
  const f = run(C.THUMB_OUTCOME, { json: { statusCode: 403, body: { error: { message: 'The authenticated user does not have permissions to upload and set custom video thumbnails.' } } } })[0].json;
  assert.equal(f.thumbnail, 'failed'); assert.match(f.thumbnail_error, /permissions/);
  assert.equal(run(C.THUMB_OUTCOME, { json: { error: { message: 'No binary data' } } })[0].json.thumbnail, 'failed');
});

test('localizations: one videos.update after the thumbnail, snippet resent exactly as uploaded, best effort', () => {
  const E = edges(prod);
  assert.deepEqual(E['Record thumbnail'], [{ to: 'Localization body', out: 0 }]);
  assert.deepEqual(E['Localization body'], [{ to: 'Set localizations', out: 0 }]);
  assert.deepEqual(E['Set localizations'], [{ to: 'Localization outcome', out: 0 }]);
  assert.deepEqual(E['Localization outcome'], [{ to: 'Record localizations', out: 0 }]);
  assert.deepEqual(E['Record localizations'], [{ to: 'Final upload record', out: 0 }]);
  for (const n of ['Localization body', 'Set localizations', 'Localization outcome', 'Record localizations']) assert.equal(byName(prod, n).onError, 'continueRegularOutput', n);
  const put = byName(prod, 'Set localizations');
  assert.equal(put.parameters.method, 'PUT');
  assert.equal(put.parameters.nodeCredentialType, 'youTubeOAuth2Api');
  assert.match(put.parameters.url, /part=snippet,localizations/);
  // it only runs after the video id is recorded, and it is not on any path to the upload node
  assert.ok(paths(prod, 'Record uploaded', 'Set localizations').length > 0);
  assert.equal(reachable(prod, 'Set localizations').has('YouTube upload'), false);
  // body: the QA gate's text, the recorded video id, the localizations
  const qa = { title: 'Sword ⚔️ VS 🏹 Bow', description: 'd', tags: ['sword vs bow'], category_id: '24', default_language: 'en', localizations: { es: { title: 'Espada ⚔️ VS 🏹 Arco', description: 'x' } } };
  const b = run(C.LOCALIZATION_BODY, { nodes: { 'QA gate': qa, 'Check recorded upload': { video_id: 'VID_123456' } } })[0].json;
  assert.deepEqual(b.body, { id: 'VID_123456', snippet: { title: qa.title, description: 'd', tags: ['sword vs bow'], categoryId: '24', defaultLanguage: 'en', defaultAudioLanguage: 'en' }, localizations: qa.localizations });
  assert.equal(b.skip, false); assert.deepEqual(b.languages, ['es']);
  assert.equal(run(C.LOCALIZATION_BODY, { nodes: { 'QA gate': Object.assign({}, qa, { localizations: {} }), 'Check recorded upload': { video_id: 'VID_123456' } } })[0].json.skip, true);
  // outcome: set / failed / skipped, never throws
  const prep = { 'Localization body': { skip: false, languages: ['es', 'pt'] } };
  assert.deepEqual(run(C.LOCALIZATION_OUTCOME, { json: { statusCode: 200, body: {} }, nodes: prep })[0].json, { localizations: 'set', languages: ['es', 'pt'], localizations_error: null });
  const f = run(C.LOCALIZATION_OUTCOME, { json: { statusCode: 400, body: { error: { message: 'Invalid localization' } } }, nodes: prep })[0].json;
  assert.equal(f.localizations, 'failed'); assert.match(f.localizations_error, /Invalid localization/);
  assert.equal(run(C.LOCALIZATION_OUTCOME, { json: { statusCode: 400 }, nodes: { 'Localization body': { skip: true, languages: [] } } })[0].json.localizations, 'skipped');
  // the QA gate passes the metadata's localizations through
  const files = Object.fromEntries(['video.mp4', 'thumbnail.png', 'metadata.json', 'result.json', 'qa.json', 'battle.json', 'events.json'].map((x) => [x, true]));
  const good = { job_id: 'j', status: 'complete', files, qa: { passed: true, checks: [1] }, result: { seed: 5 }, metadata: { title: 'T', tags: [], default_language: 'en', localizations: qa.localizations } };
  const g = run(C.QA_GATE, { json: { statusCode: 200, body: good }, nodes: { 'Run context': CTX, 'Job ref': { job_id: 'j' } } })[0].json;
  assert.deepEqual([g.default_language, g.localizations], ['en', qa.localizations]);
});

test('run summary: success record carries job, seed, video id, visibility and thumbnail; reused jobs have no planner data', () => {
  const base = { 'Run context': CTX, 'QA gate': { job_id: 'j', scenario_id: 'sword_vs_bow', seed: 5, winner: 'bow', decision: 'ko', duration: 40 }, 'Job ref': { job_id: 'j', reused: true } };
  const summary = (final, nodes = base) => run(C.RUN_SUMMARY, { nodes: Object.assign({ 'Final upload record': { statusCode: 200, body: final } }, nodes) })[0].json;
  const up = summary({ status: 'uploaded', video_id: 'dQw4w9WgXcQ', visibility: 'private', url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ', thumbnail: 'failed', uploaded_at: '2026-10-11T12:40:00.000Z' });
  for (const [k, v] of Object.entries({ run_key: 'pbs-2026-10-11-2100', status: 'success', job_id: 'j', job_reused: true, seed: 5, upload_status: 'uploaded', youtube_video_id: 'dQw4w9WgXcQ', visibility: 'private', thumbnail: 'failed', execution_id: '4711', groq_plan: null })) assert.deepEqual(up.record[k], v, k);
  assert.match(up.message, /Upload: uploaded · private · https:\/\/www.youtube.com\/shorts\/dQw4w9WgXcQ/);
  assert.match(up.message, /— 2026-10-11 21:00 IST/, 'the message names the slot');
  const earlier = summary({ status: 'uploaded', video_id: 'dQw4w9WgXcQ', visibility: 'private', url: 'u', uploaded_at: '2026-10-11T08:00:00.000Z' });
  assert.match(earlier.message, /already uploaded earlier \(not uploaded again\)/);
  const sk = summary({ status: 'skipped' }, Object.assign({ 'Check plan': { groq_model: 'm', groq_attempts: 1, groq_plan: { a: 1 } } }, base, { 'Job ref': { job_id: 'j', reused: false } }));
  assert.equal(sk.record.upload_status, 'skipped'); assert.equal(sk.record.youtube_video_id, null); assert.deepEqual(sk.record.groq_plan, { a: 1 });
  assert.match(sk.message, /skipped \(YOUTUBE_UPLOAD_ENABLED is false\)/);
  assert.throws(() => summary({ status: 'uploading' }), /Unexpected final upload state/);
});

test('instagram: the outcome node never throws, and the run summary reports every outcome', () => {
  const out = (json) => run(C.INSTAGRAM_OUTCOME, { json })[0].json.instagram;
  assert.deepEqual(out({ statusCode: 200, body: { status: 'uploaded', media_id: '17900000000000001', permalink: 'https://www.instagram.com/reel/abc/' } }), { status: 'uploaded', media_id: '17900000000000001', permalink: 'https://www.instagram.com/reel/abc/', error: null, container_id: null });
  assert.equal(out({ statusCode: 200, body: { status: 'not_attempted', reason: 'INSTAGRAM_UPLOAD_ENABLED is false' } }).error, 'INSTAGRAM_UPLOAD_ENABLED is false');
  for (const bad of [{ error: { message: 'ECONNREFUSED' } }, { statusCode: 500, body: { error: 'x' } }, { statusCode: 200, body: 'garbage' }, {}, null]) assert.equal(out(bad).status, 'error');
  const base = { 'Run context': CTX, 'QA gate': { job_id: 'j', scenario_id: 'sword_vs_bow', seed: 5, winner: 'bow', decision: 'ko', duration: 40 }, 'Job ref': { job_id: 'j', reused: true }, 'Final upload record': { statusCode: 200, body: { status: 'uploaded', video_id: 'dQw4w9WgXcQ', visibility: 'public', url: 'u', uploaded_at: '2026-10-11T12:40:00.000Z' } } };
  const msg = (ig) => run(C.RUN_SUMMARY, { nodes: Object.assign({ 'Instagram outcome': { instagram: ig } }, base) })[0].json;
  const ok = msg({ status: 'uploaded', media_id: '17900000000000001', permalink: 'https://www.instagram.com/reel/abc/' });
  assert.match(ok.message, /Instagram: posted · https:\/\/www.instagram.com\/reel\/abc\//);
  assert.deepEqual([ok.record.instagram_status, ok.record.instagram_media_id], ['uploaded', '17900000000000001']);
  assert.match(msg({ status: 'failed', error: 'Invalid token' }).message, /⚠️ Instagram FAILED: Invalid token \(YouTube unaffected/);
  assert.match(msg({ status: 'uncertain', error: 'timed out' }).message, /⚠️ INSTAGRAM UNCERTAIN: timed out/);
  assert.match(msg({ status: 'not_attempted', error: 'INSTAGRAM_UPLOAD_ENABLED is false' }).message, /Instagram: not posted \(INSTAGRAM_UPLOAD_ENABLED is false\)/);
  assert.match(msg({ status: 'error', error: 'engine call failed: ECONNREFUSED' }).message, /⚠️ Instagram step: error - engine call failed/);
  assert.equal(msg({ status: 'failed', error: 'x' }).record.status, 'success', 'an Instagram problem never fails the run');
});

test('production workflow: Instagram runs after the YouTube outcome is final, cannot fail the run, and cannot reach YouTube', () => {
  const E = edges(prod);
  assert.deepEqual(E['Final upload record'], [{ to: 'Post to Instagram', out: 0 }]);
  assert.deepEqual(E['Post to Instagram'], [{ to: 'Instagram outcome', out: 0 }]);
  assert.deepEqual(E['Instagram outcome'], [{ to: 'Run summary', out: 0 }]);
  for (const n of ['Post to Instagram', 'Instagram outcome']) assert.equal(byName(prod, n).onError, 'continueRegularOutput', n);
  const ig = byName(prod, 'Post to Instagram');
  assert.match(ig.parameters.url, /\/instagram\/publish$/);
  assert.equal(ig.credentials.httpHeaderAuth.name, 'Physics Engine API');
  assert.ok(ig.parameters.options.timeout >= 1800000 && ig.parameters.options.timeout <= 2700000, 'covers 5 slow upload tries (engine keeps going after an n8n timeout)');
  for (const yt of ['YouTube upload', 'Mark uploading', 'Record uploaded']) assert.equal(reachable(prod, 'Post to Instagram').has(yt), false, `Instagram cannot lead back to ${yt}`);
  // every path from a trigger to Instagram passes the final YouTube record
  for (const t of ['Manual trigger', 'Daily 00:00 + 16:00 IST']) for (const p of paths(prod, t, 'Post to Instagram')) assert.ok(p.includes('QA gate') && p.includes('Final upload record'));
  assert.doesNotMatch(JSON.stringify(prod), /graph\.facebook\.com|rupload|INSTAGRAM_ACCESS_TOKEN/, 'no Instagram endpoint or token in the workflow');
});

// ================================================================= failure workflow
test('failure workflow: scrubs secrets, keeps the run key, flags uncertain uploads, records via engine or pending file', () => {
  const ctx = run(C.FAILURE_CONTEXT, { json: { execution: { id: 88, url: 'http://localhost:5678/x', lastNodeExecuted: 'Check uploading', error: { message: '[pbs-2026-10-09] UPLOAD OUTCOME UNCERTAIN for j: Bearer abcdefghijklmnop0123 gsk_ABCDEFGHIJKLMNOPQRSTUVWX' } }, workflow: { id: 'w', name: 'PBS production' } } })[0].json;
  assert.equal(ctx.run_key, 'pbs-2026-10-09', 'run key taken from the error, not today');
  assert.equal(ctx.uncertain_upload, true);
  assert.equal(ctx.stage, 'Check uploading');
  assert.doesNotMatch(ctx.error, /abcdefghijklmnop0123|gsk_ABCDEF/);
  const noJob = run(C.FAILED_RUN_RECORD, { json: { error: { message: 'ECONNREFUSED' } }, nodes: { 'Failure context': ctx } })[0].json.record;
  assert.equal(noJob.job_id, null, 'engine down: no job, but still a record');
  assert.equal(noJob.status, 'failed'); assert.equal(noJob.recorded_via, 'n8n-error-workflow');
  const withJob = run(C.FAILED_RUN_RECORD, { json: { statusCode: 200, body: { jobs: [{ job_id: 'battle_1', seed: 9 }] } }, nodes: { 'Failure context': ctx } })[0].json.record;
  assert.deepEqual([withJob.job_id, withJob.seed], ['battle_1', 9]);
  const pend = run(C.PENDING_RECORD, { nodes: { 'Record outcome': { recorded: false, record: noJob } } })[0].json;
  assert.equal(pend.recorded_via, 'pending-file'); assert.equal(pend.run_key, 'pbs-2026-10-09');
  // message: engine recorded / pending file written / nothing written
  const msg = (nodes) => run(C.FAILURE_MESSAGE.replace('__TELEGRAM_CHAT_ID__', '123456789'), { nodes: Object.assign({ 'Failure context': ctx }, nodes) })[0].json;
  assert.match(msg({ 'Record outcome': { recorded: true } }).text, /saved by the engine/);
  assert.match(msg({ 'Record outcome': { recorded: false }, 'Write pending record': { fileName: 'x' } }).text, /saved to a pending file/);
  assert.match(msg({ 'Record outcome': { recorded: false }, 'Write pending record': { error: 'EACCES' } }).text, /NOT saved/);
  assert.match(msg({ 'Record outcome': { recorded: true } }).text, /UPLOAD NEEDS RECONCILIATION/);
  assert.equal(msg({ 'Record outcome': { recorded: true } }).telegram_configured, true);
  assert.equal(run(C.FAILURE_MESSAGE, { nodes: { 'Failure context': ctx, 'Record outcome': { recorded: true } } })[0].json.telegram_configured, false, 'unfilled placeholder = no Telegram');
});

test('failure workflow: a failure before the run context existed still gets a slot run key', () => {
  const ctx = run(C.FAILURE_CONTEXT, { json: { execution: { id: 1, lastNodeExecuted: 'Engine health', error: { message: 'boom' } } }, now: Date.parse('2026-10-11T17:31:00Z') })[0].json;
  assert.equal(ctx.run_key, 'pbs-2026-10-11-1600');
  assert.equal(ctx.uncertain_upload, false);
  const slotErr = run(C.FAILURE_CONTEXT, { json: { execution: { id: 2, lastNodeExecuted: 'Check plan', error: { message: '[pbs-2026-10-11-2100] Planner failed' } } }, now: Date.parse('2026-10-11T17:31:00Z') })[0].json;
  assert.equal(slotErr.run_key, 'pbs-2026-10-11-2100', 'slot run key taken from the error');
});

// ================================================================= ops: read-only YouTube check
test('ops YouTube check: manual only, never published, GET requests only, no upload node', () => {
  const ops = gen.buildOpsWorkflow();
  assert.equal(ops.active, false);
  assert.deepEqual(ops.nodes.filter((n) => /Trigger$/.test(n.type)).map((n) => n.type), ['n8n-nodes-base.manualTrigger']);
  assert.equal(ops.nodes.some((n) => n.type === 'n8n-nodes-base.youTube'), false, 'no YouTube node (it could upload or delete)');
  for (const n of ops.nodes.filter((q) => q.type === 'n8n-nodes-base.httpRequest')) {
    assert.ok(!n.parameters.method || n.parameters.method === 'GET', `${n.name} is a GET`);
    assert.equal(n.parameters.sendBody, undefined, `${n.name} sends no body`);
    assert.equal(n.onError, 'continueRegularOutput');
  }
  assert.equal(ops.settings.errorWorkflow, undefined, 'a failed check never raises a production alert');
});

test('ops YouTube check: reports the credential state and the status of every recorded video', () => {
  const ids = run(C.OPS_RECORDED_IDS, { json: { statusCode: 200, body: { runs: [{ youtube_video_id: 'abcDEF12345' }, { youtube_video_id: null }, { youtube_video_id: 'abcDEF12345' }, { youtube_video_id: 'bad id!' }] } } })[0].json;
  assert.deepEqual(ids.recorded_ids, ['abcDEF12345']);
  const bad = run(C.OPS_CHANNEL, { json: { statusCode: 401, body: { error: { message: 'Invalid Credentials' } } } })[0].json;
  assert.equal(bad.credential_ok, false); assert.match(bad.error, /HTTP 401: "Invalid Credentials"/);
  const ch = run(C.OPS_CHANNEL, { json: { statusCode: 200, body: { items: [{ id: 'UC1', snippet: { title: 'My channel' }, contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] } } })[0].json;
  assert.deepEqual([ch.credential_ok, ch.channel_title, ch.uploads_playlist], [true, 'My channel', 'UU1']);
  const col = run(C.OPS_COLLECT_IDS, { json: { statusCode: 200, body: { items: [{ contentDetails: { videoId: 'zzzZZZ11111' } }, { contentDetails: { videoId: 'abcDEF12345' } }] } }, nodes: { 'Recorded video ids': ids } })[0].json;
  assert.equal(col.ids, 'abcDEF12345,zzzZZZ11111');
  const rep = run(C.OPS_REPORT, { json: { statusCode: 200, body: { items: [{ id: 'abcDEF12345', snippet: { title: 'T' }, status: { privacyStatus: 'public', uploadStatus: 'processed' } }] } }, nodes: { Channel: ch, 'Collect video ids': col } })[0].json;
  assert.equal(rep.videos[0].privacy_status, 'public');
  assert.equal(rep.videos[0].recorded_by_engine, true);
  assert.deepEqual(rep.recorded_ids_not_found, []);
});

// ================================================================= Windows startup supervisors
test('Windows startup tasks: supervisors run in a headless console and stop-services stops them before the services', () => {
  const W = (f) => fs.readFileSync(path.join(ROOT, 'scripts', 'windows', f), 'utf8');
  const install = W('install-startup-tasks.ps1');
  assert.match(install, /conhost\.exe/);
  assert.match(install, /'--headless powershell\.exe /, 'no visible (closable) terminal window for the supervisors');
  assert.match(install, /MultipleInstances IgnoreNew/);
  for (const f of ['start-engine.ps1', 'start-n8n.ps1']) {
    const s = W(f);
    assert.doesNotMatch(s, /exit 0/, `${f}: a supervisor keeps watching instead of exiting when the port is busy`);
    assert.match(s, /Start-Sleep -Seconds 30/);
    assert.match(s, /\$restarts -gt \$MaxRestarts/, `${f}: bounded restarts`);
    assert.match(s, /--dns-result-order=ipv4first/, `${f}: IPv4 first (the IPv6 route to Google times out on this PC)`);
  }
  const stop = W('stop-services.ps1');
  assert.ok(stop.indexOf('start-engine') > 0 && stop.indexOf('start-engine') < stop.indexOf('Get-NetTCPConnection'), 'supervisors are stopped before the listeners');
});

// ================================================================= weekly weapon leaderboard
const lbWf = gen.buildLeaderboardWorkflow();
const LBC = gen.CODE_LB;
const LB_SCHED = 'Weekly Sun 18:00 IST';
const LBCTX = { run_key: 'pbs-lb-2026-11-01', run_date_ist: '2026-11-01', engine_url: 'http://127.0.0.1:3810', execution_id: '4711', started_at: '2026-11-01T12:30:00.000Z', health_wait_seconds: 15, health_max_checks: 8, poll_seconds: 10, max_polls: 90 };

test('leaderboard workflow: manual + Sunday 18:00 Asia/Kolkata, failure workflow attached, imported inactive, clear of the daily slots', () => {
  assert.equal(lbWf.active, false);
  assert.equal(lbWf.id, gen.LEADERBOARD_ID);
  assert.equal(lbWf.settings.timezone, 'Asia/Kolkata');
  assert.equal(lbWf.settings.errorWorkflow, errWf.id);
  assert.equal(lbWf.nodes.indexOf(byName(lbWf, 'Manual trigger')), 0, 'manual trigger first');
  const sched = byName(lbWf, LB_SCHED);
  assert.deepEqual(sched.parameters.rule.interval, [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [0], triggerAtHour: 18, triggerAtMinute: 0 }]);
  // an EXTRA post: at least 2 h away from every daily battle slot (before or after), never on a slot
  const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  for (const s of gen.SCHEDULE.slots) {
    const d = Math.abs(mins(s) - mins(gen.LB_SCHEDULE.time));
    assert.ok(Math.min(d, 1440 - d) >= 120, `leaderboard clear of the ${s} slot`);
  }
  assert.equal(new Set(lbWf.nodes.map((n) => n.name)).size, lbWf.nodes.length, 'unique node names');
  for (const [from, c] of Object.entries(lbWf.connections)) for (const o of c.main) for (const l of o) assert.ok(byName(lbWf, l.node), `${from} -> ${l.node}`);
  assert.notEqual(lbWf.id, prod.id);
});

test('leaderboard workflow: YouTube only after QA gate, the switches, the download and "Mark uploading"', () => {
  const MUST = ['Engine healthy?', 'Get automation config', 'Leaderboard enabled?', 'Snapshot ref', 'QA gate', 'Get upload record', 'Upload decision', 'Upload enabled?', 'Check download', 'Mark uploading', 'Check uploading'];
  const check = (wf) => {
    for (const trigger of ['Manual trigger', LB_SCHED]) {
      const ps = paths(wf, trigger, 'YouTube upload');
      assert.ok(ps.length > 0, 'YouTube is reachable');
      for (const p of ps) {
        for (const must of MUST) assert.ok(p.includes(must), `${must} on every path to YouTube: ${p.join(' > ')}`);
        assert.ok(p.indexOf('QA gate') < p.indexOf('Mark uploading') && p.indexOf('Mark uploading') < p.indexOf('YouTube upload'));
      }
    }
  };
  check(lbWf);
  const E = edges(lbWf);
  assert.deepEqual(E['Leaderboard enabled?'], [{ to: 'Generate leaderboard', out: 0 }, { to: 'Leaderboard disabled', out: 1 }]);
  assert.deepEqual(E['Leaderboard disabled'] || [], [], 'switch off: the run just ends');
  assert.deepEqual(E['Upload enabled?'], [{ to: 'Download video', out: 0 }, { to: 'Mark skipped', out: 1 }]);
  assert.deepEqual(E['Already uploaded?'][0], { to: 'Final upload record', out: 0 });
  // the rule bites: a shortcut around the QA gate or "Mark uploading" is caught
  for (const [from, to] of [['Get snapshot', 'Get upload record'], ['Check download', 'Check uploading']]) {
    const bad = JSON.parse(JSON.stringify(lbWf));
    bad.connections[from].main[0].push({ node: to, type: 'main', index: 0 });
    assert.throws(() => check(bad), /on every path to YouTube/);
  }
});

test('leaderboard workflow: video id recorded right after upload; thumbnail, Instagram and Telegram are best effort; loops bounded', () => {
  const E = edges(lbWf);
  assert.deepEqual(E['YouTube upload'], [{ to: 'Check upload response', out: 0 }, { to: 'Classify upload error', out: 1 }]);
  assert.deepEqual(E['Check upload response'], [{ to: 'Record uploaded', out: 0 }]);
  assert.deepEqual(E['Final upload record'], [{ to: 'Post carousel to Instagram', out: 0 }]);
  const yt = byName(lbWf, 'YouTube upload');
  assert.equal(yt.onError, 'continueErrorOutput'); assert.equal(yt.disabled, undefined);
  assert.equal(yt.parameters.options.privacyStatus, "={{ $('Check config').first().json.youtube_visibility }}");
  assert.equal(yt.parameters.categoryId, "={{ $('QA gate').first().json.category_id }}");
  for (const n of ['Telegram success', 'Download thumbnail', 'Set thumbnail', 'Record thumbnail', 'Post carousel to Instagram', 'Instagram outcome']) assert.equal(byName(lbWf, n).onError, 'continueRegularOutput', n);
  assert.deepEqual([byName(lbWf, 'Telegram success').retryOnFail, byName(lbWf, 'Telegram success').maxTries], [true, 3]);
  for (const rec of ['Record run', 'Record uploaded', 'Mark uploading', 'YouTube upload']) {
    assert.equal(reachable(lbWf, 'Telegram success').has(rec), false);
    if (rec !== 'Record run') assert.equal(reachable(lbWf, 'Post carousel to Instagram').has(rec), false, `Instagram cannot lead back to ${rec}`);
  }
  const ig = byName(lbWf, 'Post carousel to Instagram');
  assert.match(ig.parameters.url, /\/leaderboard\/\{\{ \$\('Snapshot ref'\)\.first\(\)\.json\.id \}\}\/instagram\/publish$/);
  // Covers the 5 min Pages wait (S1 carousel) and a Reel's rupload retries (S2+), like the battle Reel's 40 min.
  assert.ok(ig.parameters.options.timeout >= 360000 && ig.parameters.options.timeout <= 2400000, 'covers the Pages wait and Reel retries');
  const back = [];
  for (const [from, list] of Object.entries(E)) for (const e of list) if (reachable(lbWf, e.to).has(from)) back.push(from, e.to);
  for (const n of new Set(back)) assert.ok(['Engine health', 'Health check', 'Engine healthy?', 'Wait for engine', 'Snapshot status', 'Snapshot state', 'Snapshot finished?', 'Wait for snapshot'].includes(n), `unexpected loop through ${n}`);
  assert.throws(() => run(LBC.SNAPSHOT_STATE, { json: { statusCode: 200, body: { status: 'rendering' } }, nodes: { 'Run context': LBCTX, 'Snapshot ref': { id: 'lb_20261101' } }, runIndex: 89 }), /Timed out after 90 polls/);
  for (const w of ['Wait for engine', 'Wait for snapshot']) assert.equal(byName(lbWf, w).parameters.unit, 'seconds');
  const txt = JSON.stringify(lbWf);
  assert.doesNotMatch(txt, /graph\.facebook\.com|api\.github\.com|PAGES_GITHUB_TOKEN|INSTAGRAM_ACCESS_TOKEN|youtube_upload_enabled:\s*(true|false)/);
  for (const n of ['Get automation config', 'Generate leaderboard', 'Mark skipped', 'Mark uploading', 'Record uploaded', 'Record upload failed', 'Record thumbnail', 'Post carousel to Instagram', 'Record run']) assert.equal(byName(lbWf, n).credentials.httpHeaderAuth.name, 'Physics Engine API', n);
  for (const n of lbWf.nodes.filter((q) => q.type === 'n8n-nodes-base.httpRequest' && /Mark|Record|Generate|Post/.test(q.name))) assert.match(n.parameters.url, /\/(leaderboard|runs)/, `${n.name} talks to the leaderboard endpoints, never /jobs`);
});

test('leaderboard run context: one run key per week (the Sunday, India time)', () => {
  const at = (iso) => run(LBC.RUN_CONTEXT, { now: Date.parse(iso) })[0].json.run_key;
  assert.equal(at('2026-11-01T12:30:00Z'), 'pbs-lb-2026-11-01');   // Sun 18:00 IST
  assert.equal(at('2026-11-01T18:29:59Z'), 'pbs-lb-2026-11-01');   // Sun 23:59:59 IST
  assert.equal(at('2026-11-04T05:00:00Z'), 'pbs-lb-2026-11-01');   // Wed: a manual rerun reuses this week's snapshot
  assert.equal(at('2026-11-07T18:29:59Z'), 'pbs-lb-2026-11-01');   // Sat 23:59:59 IST
  assert.equal(at('2026-11-07T18:30:00Z'), 'pbs-lb-2026-11-08');   // next Sunday 00:00 IST
  assert.match(at('2026-11-01T12:30:00Z'), require('../service/leaderboard').RUN_KEY_RE, 'the engine maps this key to the snapshot date');
});

test('leaderboard nodes: config, generate, QA gate and summary stop or report correctly', () => {
  const base = { 'Run context': LBCTX };
  assert.throws(() => run(LBC.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: false, youtube_visibility: 'private' } }, nodes: base }), /leaderboard_enabled/);
  const c = run(LBC.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: false, youtube_visibility: 'private', leaderboard_enabled: false } }, nodes: base })[0].json;
  assert.equal(c.leaderboard_enabled, false);
  assert.equal(run(LBC.DISABLED, { nodes: Object.assign({ 'Check config': c }, base) })[0].json.skipped, true);
  // a Sunday that ends no season week: enabled but not due -> the same quiet skip, with the reason
  const nd = run(LBC.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: true, youtube_visibility: 'public', leaderboard_enabled: true, leaderboard_due: false } }, nodes: base })[0].json;
  assert.equal(nd.leaderboard_enabled, false);
  assert.match(run(LBC.DISABLED, { nodes: Object.assign({ 'Check config': nd }, base) })[0].json.reason, /no leaderboard this Sunday/);
  assert.equal(run(LBC.CHECK_CONFIG, { json: { statusCode: 200, body: { youtube_upload_enabled: true, youtube_visibility: 'public', leaderboard_enabled: true } }, nodes: base })[0].json.leaderboard_enabled, true, 'an older engine without leaderboard_due still runs');
  assert.throws(() => run(LBC.CHECK_GENERATE, { json: { statusCode: 409, body: { error: 'leaderboard lb_20261101 failed 3 times' } }, nodes: base }), /not generated: .*failed 3 times/);
  assert.throws(() => run(LBC.CHECK_GENERATE, { json: { error: { message: 'ECONNREFUSED' } }, nodes: base }), /unreachable/);
  assert.throws(() => run(LBC.CHECK_GENERATE, { json: { statusCode: 200, body: { id: '../x' } }, nodes: base }), /request failed/);
  assert.deepEqual(run(LBC.CHECK_GENERATE, { json: { statusCode: 200, body: { id: 'lb_20261101', reused: true, status: 'complete' } }, nodes: base })[0].json, { id: 'lb_20261101', reused: true, status: 'complete' });
  const nodes = { 'Run context': LBCTX, 'Snapshot ref': { id: 'lb_20261101' } };
  const files = Object.fromEntries(['leaderboard.json', 'metadata.json', 'video.mp4', 'thumbnail.png', 'qa.json'].map((f) => [f, true]));
  const good = { id: 'lb_20261101', status: 'complete', week: 2, total_battles: 9, files, slides: [{ exists: true }, { exists: true }], qa: { passed: true, checks: [1] }, metadata: { title: 'Weapon Leaderboard 🏆 Week 2', tags: ['a'], category_id: '24' }, standings: [{ rank: 1, weapon: 'sword', win_pct: 66.7 }] };
  const g = run(LBC.QA_GATE, { json: { statusCode: 200, body: good }, nodes })[0].json;
  assert.deepEqual([g.job_id, g.title, g.category_id, g.slides, g.standings], ['lb_20261101', 'Weapon Leaderboard 🏆 Week 2', '24', 2, '1. SWORD 67%']);
  assert.throws(() => run(LBC.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { status: 'failed', error: 'QA failed', qa: { passed: false, failed: ['slide 2: not a JPEG'] } }) }, nodes }), /did not complete .*not a JPEG/);
  assert.throws(() => run(LBC.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { slides: [{ exists: true }, { exists: false }] }) }, nodes }), /Missing deliverables .*slides/);
  assert.throws(() => run(LBC.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { files: Object.assign({}, files, { 'video.mp4': false }) }) }, nodes }), /Missing deliverables .*video.mp4/);
  assert.throws(() => run(LBC.QA_GATE, { json: { statusCode: 200, body: Object.assign({}, good, { slides: new Array(11).fill({ exists: true }) }) }, nodes }), /slides/);
  // the shared upload decision works on the snapshot (QA gate exposes job_id = snapshot id)
  assert.throws(() => run(C.UPLOAD_DECISION, { json: { statusCode: 200, body: { status: 'uploading', attempt_started_at: 't' } }, nodes: { 'Run context': LBCTX, 'Check config': { youtube_upload_enabled: true, youtube_visibility: 'private' }, 'QA gate': g } }), /UPLOAD OUTCOME UNCERTAIN for lb_20261101/);
  assert.throws(() => run(LBC.CHECK_RECORDED_UPLOAD, { json: { statusCode: 500, body: {} }, nodes: { 'Run context': LBCTX, 'QA gate': g, 'Check upload response': { video_id: 'dQw4w9WgXcQ' } } }), /POST \/leaderboard\/lb_20261101\/upload/);
  const sumNodes = (final, ig) => Object.assign({ 'Run context': LBCTX, 'QA gate': g, 'Snapshot ref': { id: 'lb_20261101', reused: false }, 'Final upload record': { statusCode: 200, body: final } }, ig ? { 'Instagram outcome': { instagram: ig } } : {});
  const s = run(LBC.RUN_SUMMARY, { nodes: sumNodes({ status: 'uploaded', video_id: 'dQw4w9WgXcQ', visibility: 'public', url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ', uploaded_at: '2026-11-01T12:40:00.000Z' }, { status: 'uploaded', media_id: '17900000000000555', permalink: 'https://www.instagram.com/p/x/' }) })[0].json;
  assert.match(s.message, /🏆 Weapon Leaderboard — Week 2 \(2026-11-01\)/);
  assert.match(s.message, /Standings: 1\. SWORD 67%/);
  assert.match(s.message, /Instagram carousel: posted/);
  for (const [k, v] of Object.entries({ run_key: 'pbs-lb-2026-11-01', status: 'success', job_id: 'lb_20261101', upload_status: 'uploaded', youtube_video_id: 'dQw4w9WgXcQ', instagram_status: 'uploaded' })) assert.equal(s.record[k], v, k);
  assert.match(run(LBC.RUN_SUMMARY, { nodes: sumNodes({ status: 'skipped' }) })[0].json.message, /skipped \(YOUTUBE_UPLOAD_ENABLED is false\)[\s\S]*Instagram carousel: not posted/);
  assert.equal(run(LBC.RUN_SUMMARY, { nodes: sumNodes({ status: 'uploaded', video_id: 'dQw4w9WgXcQ', uploaded_at: '2026-11-01T12:40:00.000Z' }, { status: 'failed', error: 'x' }) })[0].json.record.status, 'success', 'an Instagram problem never fails the run');
  assert.throws(() => run(LBC.RUN_SUMMARY, { nodes: sumNodes({ status: 'uploading' }) }), /Unexpected final upload state/);
});

test('failure workflow: keeps a leaderboard run key and names the leaderboard in the alert', () => {
  const ctx = run(C.FAILURE_CONTEXT, { json: { execution: { id: 9, lastNodeExecuted: 'QA gate', error: { message: '[pbs-lb-2026-11-01] QA did not pass for lb_20261101' } } }, now: Date.parse('2026-11-01T13:00:00Z') })[0].json;
  assert.equal(ctx.run_key, 'pbs-lb-2026-11-01', 'not mistaken for a battle slot');
  const msg = run(C.FAILURE_MESSAGE.replace('__TELEGRAM_CHAT_ID__', '123456789'), { nodes: { 'Failure context': ctx, 'Record outcome': { recorded: true } } })[0].json;
  assert.match(msg.text, /❌ Weapon Leaderboard FAILED — pbs-lb-2026-11-01/);
});

test('n8n setup imports the leaderboard workflow INACTIVE and never publishes it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'n8n-setup.js'), 'utf8');
  assert.match(src, /WORKFLOW_FILES = \[[^\]]*'leaderboard_weekly\.json'/);
  assert.match(src, /wf\.active = false/);
  assert.doesNotMatch(src, /publish:workflow', `--id=\$\{gen\.(LEADERBOARD_ID|PRODUCTION_ID)/);
  assert.ok(gen.buildAll()['leaderboard_weekly.json'], 'generated with the other workflows (stale check above covers the file)');
});

// ================================================================= Sunday season report (WS5)
test('leaderboard workflow: the weekly report tail is isolated after the last leaderboard step', () => {
  const TAIL = LBC.REPORT_NODES;
  assert.deepEqual(TAIL, ['Weekly report summary', 'Report summary text', 'Telegram weekly report']);
  const E = edges(lbWf);
  const into = Object.entries(E).flatMap(([from, l]) => l.filter((e) => TAIL.includes(e.to) && !TAIL.includes(from)).map((e) => [from, e.to]));
  assert.deepEqual(into, [['Telegram success', 'Weekly report summary']], 'entered only after the leaderboard Telegram');
  for (const n of TAIL) {
    for (const e of E[n] || []) assert.ok(TAIL.includes(e.to), `${n} -> ${e.to} leaves the tail`);
    const node = byName(lbWf, n);
    assert.equal(node.onError, 'continueRegularOutput', `${n} continues on failure (execution never fails here)`);
    assert.equal(node.disabled, undefined);
  }
  assert.deepEqual([...reachable(lbWf, 'Weekly report summary')].sort(), TAIL.slice().sort());
  // the run is recorded (and its Telegram sent) before the tail; nothing leads back
  assert.ok(paths(lbWf, 'Record run', 'Weekly report summary').length >= 1);
  for (const n of ['Record run', 'Check run recorded', 'Telegram success', 'YouTube upload', 'Post carousel to Instagram']) assert.equal(reachable(lbWf, 'Weekly report summary').has(n), false, n);
  const h = byName(lbWf, 'Weekly report summary');
  assert.equal(h.type, 'n8n-nodes-base.httpRequest');
  assert.equal(h.parameters.method, undefined, 'GET (default): it cannot write any record');
  assert.equal(h.parameters.sendBody, undefined);
  assert.match(h.parameters.url, /\/report\/weekly-summary$/);
  assert.equal(h.credentials.httpHeaderAuth.name, 'Physics Engine API');
  assert.ok(h.parameters.options.timeout >= 110000 && h.parameters.options.timeout <= 180000, 'outlasts the engine\'s 100 s deadline');
  assert.equal(h.parameters.options.response.response.neverError, true);
  const t = byName(lbWf, 'Telegram weekly report');
  assert.equal(t.parameters.text, '={{ $json.text }}');
  assert.equal(t.parameters.chatId, byName(lbWf, 'Telegram success').parameters.chatId);
  // no leaderboard node refers to a tail node
  for (const n of lbWf.nodes.filter((q) => !TAIL.includes(q.name))) {
    const src = JSON.stringify(n.parameters);
    for (const tn of TAIL) assert.equal(src.includes(`$('${tn}')`), false, `${n.name} references ${tn}`);
  }
  // only the leaderboard workflow carries the tail
  for (const wf of [prod, errWf, gen.buildOpsWorkflow()]) for (const tn of TAIL) assert.equal(byName(wf, tn), undefined, `${tn} only in the leaderboard workflow`);
});

test('weekly report text node: never throws; engine text or a redacted "unavailable" line', () => {
  const ok = run(LBC.REPORT_TEXT, { json: { statusCode: 200, body: { ok: true, text: '  AZattle Lab · Season 2 week 1 report\nPosts 2/2  ' } } })[0].json;
  assert.equal(ok.text, 'AZattle Lab · Season 2 week 1 report\nPosts 2/2');
  const fromString = run(LBC.REPORT_TEXT, { json: { statusCode: 200, body: JSON.stringify({ ok: false, text: 'AZattle Lab weekly report unavailable (x).' }) } })[0].json;
  assert.match(fromString.text, /unavailable \(x\)/);
  const bad = [
    { error: { message: 'connect ECONNREFUSED 127.0.0.1:3810' } },
    { statusCode: 401, body: { error: 'unauthorized' } },
    { statusCode: 500, body: '<html>oops' },
    { statusCode: 200, body: '{not json' },
    { statusCode: 200, body: { ok: true } },
    { error: { message: 'Authorization: Bearer abc.DEF-123 rejected' } },
    {},
    null,
  ];
  for (const j of bad) {
    const out = run(LBC.REPORT_TEXT, { json: j });
    assert.equal(out.length, 1);
    assert.match(out[0].json.text, /^AZattle Lab weekly report unavailable \(.*\)\. The leaderboard and publishing are not affected\.$/, JSON.stringify(j));
    assert.equal(out[0].json.text.includes('abc.DEF-123'), false, 'bearer value redacted');
  }
  const long = run(LBC.REPORT_TEXT, { json: { statusCode: 200, body: { text: 'x'.repeat(5000) } } })[0].json;
  assert.equal(long.text.length, 1000, 'Telegram-safe length');
});

// ================================================================= Season 2 specials workflow
test('specials workflow: 12:00 + 20:00 IST triggers (+20/+45 retries), the engine says which special is due, then the production pipeline', () => {
  const sp = gen.buildSpecialsWorkflow();
  assert.equal(sp.id, gen.SPECIALS_ID); assert.equal(sp.active, false);
  assert.equal(sp.settings.timezone, 'Asia/Kolkata'); assert.equal(sp.settings.errorWorkflow, errWf.id);
  const hours = (n) => byName(sp, n).parameters.rule.interval.map((i) => `${String(i.triggerAtHour).padStart(2, '0')}:${String(i.triggerAtMinute).padStart(2, '0')}`);
  assert.deepEqual(hours('Specials 12:00 + 20:00 IST'), ['12:00', '20:00']);
  assert.deepEqual(hours('Retry passes'), ['12:20', '12:45', '20:20', '20:45']);
  for (const t of ['Manual trigger', 'Specials 12:00 + 20:00 IST', 'Retry pass']) assert.deepEqual(edges(sp)[t], [{ to: 'Special due', out: 0 }], t);
  assert.deepEqual(edges(sp)['Special due'], [{ to: 'Run context', out: 0 }]);
  assert.match(byName(sp, 'Special due').parameters.url, /\/season2\/special-due$/);
  // same pipeline after Run context: no upload before the QA gate, same node set as production
  const prodNames = prod.nodes.map((n) => n.name).filter((n) => !/^Daily /.test(n)).sort();
  assert.deepEqual(sp.nodes.map((n) => n.name).filter((n) => !/^Specials |^Special due$/.test(n)).sort(), prodNames);
  for (const p2 of paths(sp, 'Run context', 'YouTube upload')) assert.ok(p2.includes('QA gate'), p2.join(' > '));
  // distinct node ids and Wait webhooks from production (both are imported into one n8n)
  assert.equal(new Set(sp.nodes.map((n) => n.id)).size, sp.nodes.length);
  const prodIds = new Set(prod.nodes.map((n) => n.id)), prodHooks = new Set(prod.nodes.map((n) => n.webhookId).filter(Boolean));
  for (const n of sp.nodes) { assert.ok(!prodIds.has(n.id), n.name); if (n.webhookId) assert.ok(!prodHooks.has(n.webhookId), n.name); }
  // the file on disk is the generator output
  assert.equal(fs.readFileSync(path.join(ROOT, 'n8n', 'specials_season2.json'), 'utf8'), JSON.stringify(sp, null, 2) + '\n');
});

test('specials run context: nothing due = quiet end; not ready = one alert (retries stay quiet); due = the special run key', () => {
  const js = gen.CODE.SPECIAL_RUN_CONTEXT;
  const due = (body, retry) => run(js, { json: { statusCode: 200, body }, nodes: retry ? { 'Retry pass': { retry: true } } : {}, now: Date.parse('2026-12-12T06:40:00.000Z') });
  assert.deepEqual(due({ due: false }), []);
  assert.deepEqual(due({ due: false }, true), []);
  const notReady = { due: true, ready: false, reason: 'community pick input data/community_pick/2026-12-09.json missing or invalid JSON', run_key: 'pbs-cp-2026-12-09', kind: 'community_pick', special: { id: 'cp-w1', ist: '2026-12-09T20:00:00+05:30' } };
  assert.throws(() => due(notReady), /\[pbs-cp-2026-12-09\] Special cp-w1 \(community_pick\) is not ready: community pick input/);
  assert.deepEqual(due(notReady, true), []);
  const ok = due({ due: true, ready: true, run_key: 'pbs-ch-2026-12-12', kind: 'challenge', special: { id: 'ch-w1', ist: '2026-12-12T12:00:00+05:30' } })[0].json;
  assert.equal(ok.run_key, 'pbs-ch-2026-12-12'); assert.equal(ok.run_date_ist, '2026-12-12'); assert.equal(ok.run_slot_ist, '12:00 challenge');
  assert.equal(ok.minutes_since_slot, 10); assert.equal(ok.retry, false); assert.equal(ok.max_failed_jobs_per_run, 3);
  assert.throws(() => run(js, { json: { error: { message: 'ECONNREFUSED' } } }), /Engine unreachable/);
});
