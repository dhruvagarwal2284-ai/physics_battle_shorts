#!/usr/bin/env node
// Builds the importable n8n workflows in n8n/ from one set of node definitions.
//
// Production (use these):
//   n8n/production_daily.json        Manual + daily 21:00 & 23:00 Asia/Kolkata -> slot run key -> engine health
//                                    (bounded) -> /automation/config -> reuse job for the run key or
//                                    /planner/plan -> /validate -> /generate -> poll (bounded) -> QA gate
//                                    -> upload switch -> upload state -> YouTube -> video id -> thumbnail
//                                    (best effort) -> run record -> Telegram (best effort)
//   n8n/production_error_alert.json  Error Trigger -> run record (engine, or a pending file when the
//                                    engine is down) -> Telegram (best effort)
//   n8n/leaderboard_weekly.json      Manual + weekly Sunday 18:00 Asia/Kolkata -> run key pbs-lb-<Sunday>
//                                    -> engine health -> /automation/config (LEADERBOARD_ENABLED) ->
//                                    /leaderboard/generate -> poll -> QA gate -> upload state -> YouTube
//                                    -> video id -> thumbnail -> Instagram carousel -> run record -> Telegram
//
// Legacy test workflows (kept for reference; superseded by production_*):
//   n8n/phase1_manual_test.json     Manual -> Groq -> Engine -> poll -> QA -> result
//   n8n/phase2_scheduled.json       Schedule -> same chain -> result archived (no upload)
//   n8n/phase3_youtube_private.json Schedule -> same chain -> YouTube upload (PRIVATE; node disabled)
//
//   node scripts/build-n8n-workflows.js [--engine-url URL] [--groq-url URL] [--out DIR] [--suffix S]
//
// Credentials are referenced by name only (created once in n8n, never stored here). The ids
// below are placeholders; scripts/n8n-setup.js swaps in the real ids when it imports:
//   "Physics Engine API"  Header Auth: Authorization = Bearer <ENGINE_API_KEY>
//   "Groq API"            Header Auth (legacy phase 1-3 only)
//   "YouTube account"     YouTube OAuth2
//   "Telegram account"    Telegram bot
// The failure workflow also carries two placeholders filled at import time from .env:
//   __TELEGRAM_CHAT_ID__  and  __PENDING_RUNS_DIR__   (the engine may be down when it runs,
//   so it cannot ask the engine for them).
'use strict';

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ENGINE_URL = opt('--engine-url', 'http://127.0.0.1:3810');
const GROQ_URL = opt('--groq-url', 'https://api.groq.com/openai/v1/chat/completions');
const OUT = path.resolve(opt('--out', path.join(__dirname, '..', 'n8n')));
const SUFFIX = opt('--suffix', '');
const CRED_ENGINE = { httpHeaderAuth: { id: 'pbsEngineApiKey01', name: 'Physics Engine API' } };
const CRED_GROQ = { httpHeaderAuth: { id: 'pbsGroqApiKey0001', name: 'Groq API' } };
const CRED_YOUTUBE = { youTubeOAuth2Api: { id: 'pbsYouTubeOAuth001', name: 'YouTube account' } };
const CRED_TELEGRAM = { telegramApi: { id: 'pbsTelegramCred01', name: 'Telegram account' } };

const PRODUCTION_ID = 'pbsProdDaily0001';
const ERROR_WF_ID = 'pbsProdFailAlert1';
const OPS_WF_ID = 'pbsOpsYtCheck001';
// Upload slots, India time (HH:MM, ascending). One Short per slot; each slot has its own run key.
const SCHEDULE = { slots: ['00:00', '16:00'], timezone: 'Asia/Kolkata' };
// Self-healing: two retry passes per slot (minutes after the slot start). A pass redoes the slot
// only when it failed (e.g. no DNS at slot time) or its Instagram post failed; otherwise it ends
// quietly (Retry gate). Same run key as the slot, so it can never make a second Short.
const RETRY_AFTER_MIN = [20, 45];
const RETRY_TIMES = SCHEDULE.slots.flatMap((s) => RETRY_AFTER_MIN.map((m) => {
  const t = Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)) + m;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}));
const SLOT_LABEL = SCHEDULE.slots.join(' + ') + ' IST';

let x = 0;
const pos = () => [(x++) * 220, 300];
const id = (s) => `pbs-${s}`;

// ---------------------------------------------------------------- nodes
const code = (name, jsCode, extra = {}) => Object.assign({ id: id(name.toLowerCase().replace(/\W+/g, '-')), name, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos(), parameters: { jsCode } }, extra);
const http = (name, p, extra = {}) => Object.assign({
  id: id(name.toLowerCase().replace(/\W+/g, '-')), name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: pos(),
  // Errors are handled explicitly by the next Code node, so the message is useful.
  onError: 'continueRegularOutput',
  parameters: Object.assign({ options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 } }, p),
}, extra);
const ifTrue = (name, leftValue, extra = {}) => Object.assign({
  id: id(name.toLowerCase().replace(/\W+/g, '-')), name, type: 'n8n-nodes-base.if', typeVersion: 2.2, position: pos(),
  parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: 'c1', leftValue, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} },
}, extra);
const wait = (name, amountExpr, webhookId) => ({ id: id(name.toLowerCase().replace(/\W+/g, '-')), name, type: 'n8n-nodes-base.wait', typeVersion: 1.1, position: pos(), webhookId,
  parameters: { resume: 'timeInterval', amount: amountExpr, unit: 'seconds' } });

const CONFIG = `// ---- Edit these for your setup (no secrets here: keys live in n8n credentials) ----
const cfg = {
  engine_url: '${ENGINE_URL}',
  groq_url: '${GROQ_URL}',
  groq_model: '',            // '' = engine default (GROQ_MODEL or openai/gpt-oss-20b)
  scenario_id: 'sword_vs_bow',
  render_size: '1080x1920',   // or '720x1280' for quick tests
  note: '',                  // optional hint for the planner, e.g. 'fast and aggressive'
  poll_seconds: 15,
  max_polls: 120,            // 120 x 15 s = 30 min
  youtube_upload_enabled: false, // phase 3 only; keep false until private tests look right
};
return [{ json: cfg }];`;

const CHECK_HEALTH = `const cfg = $('Config').first().json;
const r = $json;
if (r.error) throw new Error('Engine unavailable at ' + cfg.engine_url + ': ' + (r.error.message || JSON.stringify(r.error)));
if (r.statusCode !== 200 || !r.body || r.body.status !== 'ok') throw new Error('Engine not healthy: ' + JSON.stringify(r.body));
return [{ json: { engine_version: r.body.version, jobs: r.body.jobs } }];`;

const CHECK_PLANNER = `const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('Could not get the planner request from the engine: ' + JSON.stringify(r.error || r.body));
return [{ json: r.body }];`;

const PARSE_GROQ = `// Groq returns a JSON string (structured output). Parse it and attach the
// application-generated seed. The engine validator is the real gate (next node).
const planner = $('Planner request').first().json;
const r = $json;
if (r.error) throw new Error('Groq request failed: ' + (r.error.message || JSON.stringify(r.error)));
if (r.statusCode !== 200) throw new Error('Groq API ' + r.statusCode + ': ' + JSON.stringify(r.body && r.body.error ? r.body.error : r.body));
const choice = r.body && r.body.choices && r.body.choices[0];
const content = choice && choice.message && choice.message.content;
if (!content) throw new Error('Groq returned no content (finish_reason ' + (choice && choice.finish_reason) + ')');
let plan;
try { plan = JSON.parse(content); } catch (e) { throw new Error('Groq output is not JSON: ' + content.slice(0, 300)); }
if (typeof plan !== 'object' || plan === null || Array.isArray(plan)) throw new Error('Groq output is not a JSON object');
plan.scenario_id = planner.scenario_id; // fixed by the workflow, not chosen by the model
plan.seed = planner.seed;               // generated by the application, not by the model
const cfg = $('Config').first().json;
return [{ json: { request: { scenario: plan, source: 'n8n', render: { size: cfg.render_size } }, groq_model: r.body.model, groq_usage: r.body.usage } }];`;

const CHECK_VALID = `const r = $json;
if (r.error) throw new Error('Engine unavailable during validation: ' + (r.error.message || ''));
if (r.statusCode === 422) throw new Error('Groq plan rejected by the engine validator: ' + (r.body.details || []).map(d => d.path + ': ' + d.message).join('; '));
if (r.statusCode !== 200 || !r.body.valid) throw new Error('Validation call failed (' + r.statusCode + '): ' + JSON.stringify(r.body));
return [{ json: { request: $('Parse Groq plan').first().json.request, plan: r.body.plan } }];`;

const CHECK_JOB = `const r = $json;
if (r.error) throw new Error('Engine unavailable when creating the job: ' + (r.error.message || ''));
if (r.statusCode === 409) throw new Error('Duplicate battle (' + r.body.existing_job_id + '); not generated again');
if (r.statusCode !== 202) throw new Error('Job was not created (' + r.statusCode + '): ' + JSON.stringify(r.body));
return [{ json: { job_id: r.body.job_id, seed: r.body.seed, plan: r.body.plan } }];`;

const JOB_STATE = `const cfg = $('Config').first().json;
const r = $json;
const polls = $runIndex + 1;
if (r.error || r.statusCode !== 200) {
  // Transient: keep polling, but give up if the engine stays away.
  if (polls >= cfg.max_polls) throw new Error('Engine unreachable while polling: ' + JSON.stringify(r.error || r.body));
  return [{ json: { done: false, status: 'unreachable', polls } }];
}
const j = r.body;
if (!['complete', 'failed'].includes(j.status) && polls >= cfg.max_polls) throw new Error('Timed out waiting for job ' + j.job_id + ' (last status ' + j.status + ')');
return [{ json: { done: ['complete', 'failed'].includes(j.status), status: j.status, progress: j.progress, polls, job: j } }];`;

const QA_GATE = `// Only a complete job whose QA passed may continue (to archive / upload).
const r = $json;
const job = $('Check job created').first().json;
if (r.error || r.statusCode !== 200) throw new Error('Could not fetch the result of ' + job.job_id + ': ' + JSON.stringify(r.error || r.body));
const b = r.body;
if (b.status !== 'complete') throw new Error('Job ' + job.job_id + ' failed: ' + b.error + (b.qa && b.qa.failed ? ' | QA: ' + b.qa.failed.join('; ') : ''));
if (!b.qa || !b.qa.passed) throw new Error('QA did not pass for ' + job.job_id + ': ' + JSON.stringify(b.qa && b.qa.failed));
if (!b.result || !b.metadata) throw new Error('Result/metadata missing for ' + job.job_id);
const status = $('Job status').last().json.body;
return [{ json: {
  ok: true,
  job_id: b.job_id,
  video_path: status.video_abs_path,
  thumbnail_path: status.thumbnail_path,
  metadata_path: status.metadata_path,
  seed: b.result.seed,
  scenario_id: b.result.scenario_id,
  arena: b.result.arena,
  result: b.result,
  qa_checks: b.qa.checks.length,
  title: b.metadata.title,
  description: b.metadata.description,
  tags: b.metadata.tags,
  privacy_status: 'private',
} }];`;

function chain(trigger) {
  x = 0;
  const nodes = [
    trigger,
    code('Config', CONFIG),
    http('Engine health', { url: '={{ $json.engine_url }}/health' }),
    code('Check engine', CHECK_HEALTH),
    http('Get planner request', {
      url: "={{ $('Config').first().json.engine_url }}/planner/groq-request",
      sendQuery: true,
      queryParameters: { parameters: [
        { name: 'scenario_id', value: "={{ $('Config').first().json.scenario_id }}" },
        { name: 'model', value: "={{ $('Config').first().json.groq_model }}" },
        { name: 'note', value: "={{ $('Config').first().json.note }}" },
      ] },
    }),
    code('Planner request', CHECK_PLANNER),
    http('Groq: choose battle plan', {
      method: 'POST',
      url: "={{ $('Config').first().json.groq_url }}",
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.groq_request) }}',
    }, { credentials: CRED_GROQ, retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 }),
    code('Parse Groq plan', PARSE_GROQ),
    http('Engine: validate plan', {
      method: 'POST', url: "={{ $('Config').first().json.engine_url }}/validate",
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}',
    }, { credentials: CRED_ENGINE }),
    code('Check validation', CHECK_VALID),
    http('Engine: create job', {
      method: 'POST', url: "={{ $('Config').first().json.engine_url }}/generate",
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}',
    }, { credentials: CRED_ENGINE }),
    code('Check job created', CHECK_JOB),
    { id: id('wait'), name: 'Wait', type: 'n8n-nodes-base.wait', typeVersion: 1.1, position: pos(), webhookId: '5b0f7c2e-9a41-4d3b-8e6f-1c2d3e4f5a6b',
      parameters: { resume: 'timeInterval', amount: "={{ $('Config').first().json.poll_seconds }}", unit: 'seconds' } },
    http('Job status', { url: "={{ $('Config').first().json.engine_url }}/jobs/{{ $('Check job created').first().json.job_id }}" }),
    code('Job state', JOB_STATE),
    { id: id('if-done'), name: 'Finished?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: pos(),
      parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: 'c1', leftValue: '={{ $json.done }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } },
    http('Get result', { url: "={{ $('Config').first().json.engine_url }}/result/{{ $('Check job created').first().json.job_id }}" }),
    code('QA gate', QA_GATE),
  ];
  const seq = nodes.map((n) => n.name);
  const connections = {};
  const link = (a, b, out = 0) => {
    connections[a] = connections[a] || { main: [] };
    while (connections[a].main.length <= out) connections[a].main.push([]);
    connections[a].main[out].push({ node: b, type: 'main', index: 0 });
  };
  for (let i = 0; i < seq.length - 1; i++) if (seq[i] !== 'Finished?') link(seq[i], seq[i + 1]);
  link('Finished?', 'Get result', 0);
  link('Finished?', 'Wait', 1); // not finished yet: wait and poll again
  // lay out the poll loop visibly
  const n = (name) => nodes.find((q) => q.name === name);
  n('Finished?').position = [n('Finished?').position[0], 300];
  return { nodes, connections };
}

function workflow(name, trigger, extraNodes = [], extraLinks = [], wfId) {
  const { nodes, connections } = chain(trigger);
  for (const e of extraNodes) nodes.push(e);
  for (const [a, b, out = 0] of extraLinks) {
    connections[a] = connections[a] || { main: [] };
    while (connections[a].main.length <= out) connections[a].main.push([]);
    connections[a].main[out].push({ node: b, type: 'main', index: 0 });
  }
  return {
    id: wfId, name: name + SUFFIX, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveManualExecutions: true, callerPolicy: 'workflowsFromSameOwner' },
    pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [],
  };
}

const manual = { id: id('manual'), name: 'Manual trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 300], parameters: {} };
const schedule = { id: id('schedule'), name: 'Schedule', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 300],
  parameters: { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 10 }] } } };

function buildLegacyWorkflows() {
  // ---------------------------------------------------------------- phase 1 / 2
  const p1 = workflow('PBS phase 1 — manual test (Groq → engine → QA)', manual, [], [], 'pbsPhase1Manual01');
  const p2 = workflow('PBS phase 2 — scheduled generation (no upload)', schedule, [
    code('Archive summary', `// The engine already archives everything under output/<date>/<job_id>/ and
// output/history.jsonl. This node just emits one compact line for n8n's execution log.
const r = $json;
return [{ json: { archived: true, job_id: r.job_id, seed: r.seed, scenario_id: r.scenario_id, arena: r.arena, winner: r.result.winner, video_path: r.video_path } }];`),
  ], [['QA gate', 'Archive summary']], 'pbsPhase2Sched001');

  // ---------------------------------------------------------------- phase 3 (upload prepared, disabled)
  const p3 = workflow('PBS phase 3 — YouTube PRIVATE upload (disabled)', schedule, [
    { id: id('if-upload'), name: 'Upload enabled?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [4400, 300],
      parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: 'u1', leftValue: "={{ $('Config').first().json.youtube_upload_enabled }}", rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} } },
    http('Download video', { url: "={{ $('Config').first().json.engine_url }}/jobs/{{ $json.job_id }}/video",
      options: { response: { response: { responseFormat: 'file', outputPropertyName: 'data' } }, timeout: 120000 } }, { onError: 'stopWorkflow', position: [4620, 200] }),
    { id: id('youtube'), name: 'YouTube upload (PRIVATE)', type: 'n8n-nodes-base.youTube', typeVersion: 1, position: [4840, 200], disabled: true,
      credentials: { youTubeOAuth2Api: { id: 'pbsYouTubeOAuth001', name: 'YouTube account' } },
      parameters: {
        resource: 'video', operation: 'upload',
        title: "={{ $('QA gate').first().json.title }}",
        regionCode: 'US', categoryId: '28', binaryProperty: 'data',
        options: {
          description: "={{ $('QA gate').first().json.description }}",
          tags: "={{ $('QA gate').first().json.tags.join(',') }}",
          privacyStatus: 'private', // NEVER public from automation
          selfDeclaredMadeForKids: false,
        },
      } },
    code('Skipped upload', `return [{ json: { uploaded: false, reason: 'youtube_upload_enabled is false', job_id: $('QA gate').first().json.job_id, video_path: $('QA gate').first().json.video_path } }];`, { position: [4620, 420] }),
  ], [['QA gate', 'Upload enabled?'], ['Upload enabled?', 'Download video', 0], ['Upload enabled?', 'Skipped upload', 1], ['Download video', 'YouTube upload (PRIVATE)']], 'pbsPhase3YouTube1');
  return { p1, p2, p3 };
}

// =====================================================================================
// PRODUCTION: one Short per slot (SCHEDULE.slots, Asia/Kolkata)
// =====================================================================================
// Every Code node below is plain JavaScript that tests/workflows.test.js evaluates with a
// stubbed n8n context ($json, $('Node'), $input, $runIndex, $execution, $workflow).

const P = {};

// Shared by the production and failure workflows: the slot a moment in time belongs to =
// the latest slot of that India date that has started; before the first slot, the first
// slot of the day. With a 00:00 slot every moment is inside a started slot: a manual run in the
// morning is a retry of last midnight's slot (it reuses that job; it never uploads a second Short).
const SLOT_JS = `const IST_OFFSET_MS = 330 * 60 * 1000;
const SLOTS = ${JSON.stringify(SCHEDULE.slots)};
const istNow = new Date(Date.now() + IST_OFFSET_MS).toISOString();
const day = istNow.slice(0, 10);
let slot = SLOTS[0];
for (const s of SLOTS) if (istNow.slice(11, 16) >= s) slot = s;
const slotKey = 'pbs-' + day + '-' + slot.replace(':', '');`;

P.RUN_CONTEXT = `// Stable run key = India date + upload slot (UTC+05:30, no DST), e.g. pbs-2026-10-28-2100.
// Every retry inside the same slot finds the same job and can never upload a second video
// for that slot; the next slot gets a new key and a new battle.
${SLOT_JS}
const slotStartMs = Date.parse(day + 'T' + slot + ':00.000Z') - IST_OFFSET_MS;
return [{ json: {
  run_key: slotKey,
  run_date_ist: day,
  run_slot_ist: slot,
  retry: !!($json && $json.retry === true),             // started by a retry pass, not the slot itself
  minutes_since_slot: Math.floor((Date.now() - slotStartMs) / 60000),
  engine_url: '${ENGINE_URL}',
  execution_id: String($execution.id),
  started_at: new Date().toISOString(),
  // Bounded waits (workflow wiring, not engine configuration):
  health_wait_seconds: 15, health_max_checks: 8,   // the engine gets up to ~2 min to become healthy
  poll_seconds: 15, max_polls: 120,                // one job gets up to 30 min
  max_failed_jobs_per_run: 3,                      // after 3 failed jobs in one slot, stop and alert
} }];`;

P.HEALTH_CHECK = `const ctx = $('Run context').first().json;
const r = $json;
const checks = $runIndex + 1;
const ok = !r.error && r.statusCode === 200 && r.body && r.body.status === 'ok';
if (ok) return [{ json: { healthy: true, checks, engine_version: r.body.version } }];
const why = r.error ? (r.error.message || JSON.stringify(r.error)) : ('HTTP ' + r.statusCode + ' ' + JSON.stringify(r.body).slice(0, 300));
if (checks >= ctx.health_max_checks) throw new Error('[' + ctx.run_key + '] Engine not healthy after ' + checks + ' checks (~' + (checks * ctx.health_wait_seconds) + ' s) at ' + ctx.engine_url + ': ' + why);
return [{ json: { healthy: false, checks, why } }];`;

P.CHECK_CONFIG = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not read /automation/config (' + (r.statusCode || 'no response') + '): ' + JSON.stringify(r.error || r.body).slice(0, 300));
const c = r.body || {};
if (typeof c.youtube_upload_enabled !== 'boolean') throw new Error('[' + ctx.run_key + '] /automation/config has no boolean youtube_upload_enabled');
if (!['private', 'unlisted', 'public'].includes(c.youtube_visibility)) throw new Error('[' + ctx.run_key + '] /automation/config has an invalid youtube_visibility: ' + c.youtube_visibility);
return [{ json: {
  youtube_upload_enabled: c.youtube_upload_enabled,
  youtube_visibility: c.youtube_visibility,
  telegram_chat_id: c.telegram_configured && c.telegram_chat_id ? String(c.telegram_chat_id) : '',
  engine_version: c.engine_version || null,
} }];`;

// Retry passes only: redo the slot when its newest run record says it failed (not an uncertain
// upload: that needs a human) or its Instagram post failed. No record yet = the slot's own run may
// still be working (slow uploads): wait for the later pass. Everything else ends the pass quietly.
P.RETRY_GATE = `const ctx = $('Run context').first().json;
if (!ctx.retry) return [{ json: { go: true, why: 'scheduled slot or manual run' } }];
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Retry pass could not read /runs: ' + JSON.stringify(r.error || r.body).slice(0, 300));
const runs = (Array.isArray(r.body && r.body.runs) ? r.body.runs : []).filter((x) => x && x.run_key === ctx.run_key);   // newest first
const last = runs[0];
if (!last) {
  // A job but no run record = the slot's own run is still working (slow upload): leave it alone.
  const fj = $('Find run jobs').first().json;
  const jobs = Array.isArray(fj.body && fj.body.jobs) ? fj.body.jobs : [];
  if (jobs.some((j) => j.status !== 'failed')) return [{ json: { go: false, why: 'the slot is still in progress (job ' + jobs[0].job_id + ', no run record yet)' } }];
  if (ctx.minutes_since_slot >= 40) return [{ json: { go: true, why: 'no run record ' + ctx.minutes_since_slot + ' min after the slot (the slot never ran)' } }];
  return [{ json: { go: false, why: 'no run record yet; the slot may still be starting' } }];
}
if (last.status === 'failed') {
  if (last.uncertain_upload) return [{ json: { go: false, why: 'uncertain upload: needs a human (not retried)' } }];
  return [{ json: { go: true, why: 'slot failed at ' + (last.stage || '?') + ': ' + String(last.error || '').slice(0, 120) } }];
}
if (['failed', 'error'].includes(last.instagram_status)) return [{ json: { go: true, why: 'Instagram ' + last.instagram_status + ': ' + String(last.instagram_error || '').slice(0, 120) } }];
return [{ json: { go: false, why: 'slot already done (YouTube ' + last.upload_status + ', Instagram ' + (last.instagram_status || '-') + ')' } }];`;

P.DECIDE_JOB = `// Resume, never duplicate: a run key that already has a live (queued/running/complete) job
// reuses it. Only when every earlier job of this run failed is a new one generated (bounded).
const ctx = $('Run context').first().json;
const r = $('Find run jobs').first().json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not list the jobs of this run: ' + JSON.stringify(r.error || r.body).slice(0, 300));
const jobs = Array.isArray(r.body && r.body.jobs) ? r.body.jobs : [];   // newest first
const live = jobs.find((j) => j.status !== 'failed');
if (live) return [{ json: { action: 'reuse', job_id: live.job_id, seed: live.seed, status: live.status, reused: true } }];
const failed = jobs.filter((j) => j.status === 'failed').length;
if (failed >= ctx.max_failed_jobs_per_run) throw new Error('[' + ctx.run_key + '] already has ' + failed + ' failed jobs; not generating another one automatically (see docs/SERVICE.md "Recover a failed job")');
return [{ json: { action: 'generate', failed_jobs: failed, reused: false } }];`;

P.CHECK_PLAN = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error) throw new Error('[' + ctx.run_key + '] Engine unreachable while planning: ' + (r.error.message || JSON.stringify(r.error)));
if (r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Planner failed (HTTP ' + r.statusCode + '): ' + String(r.body && r.body.error ? r.body.error : JSON.stringify(r.body)).slice(0, 500));
const b = r.body || {};
if (!b.plan || !Number.isInteger(b.seed) || b.plan.seed !== b.seed) throw new Error('[' + ctx.run_key + '] Planner returned no plan, or a seed that does not match the run key');
return [{ json: {
  request: { scenario: b.plan, source: ctx.run_key },
  seed: b.seed, seed_basis: b.seed_basis || null,
  groq_model: b.model || null, groq_attempts: Array.isArray(b.attempts) ? b.attempts.length : null, groq_plan: b.groq_raw || null,
} }];`;

P.CHECK_VALID = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error) throw new Error('[' + ctx.run_key + '] Engine unreachable during validation: ' + (r.error.message || ''));
if (r.statusCode === 422) throw new Error('[' + ctx.run_key + '] Plan rejected by the engine validator: ' + ((r.body && r.body.details) || []).map((d) => d.path + ': ' + d.message).join('; '));
if (r.statusCode !== 200 || !r.body || r.body.valid !== true) throw new Error('[' + ctx.run_key + '] Validation call failed (HTTP ' + r.statusCode + '): ' + JSON.stringify(r.body).slice(0, 300));
return [{ json: { request: $('Check plan').first().json.request } }];`;

P.CHECK_JOB = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error) throw new Error('[' + ctx.run_key + '] Engine unreachable when creating the job: ' + (r.error.message || ''));
if (r.statusCode === 409) throw new Error('[' + ctx.run_key + '] Duplicate battle (' + (r.body && r.body.existing_job_id) + '); not generated again');
if (r.statusCode !== 202 || !r.body || !r.body.job_id) throw new Error('[' + ctx.run_key + '] Job was not created (HTTP ' + r.statusCode + '): ' + JSON.stringify(r.body).slice(0, 300));
return [{ json: { job_id: r.body.job_id, seed: r.body.seed, reused: false } }];`;

P.JOB_REF = `const j = $json;
if (!j.job_id) throw new Error('No job id to follow');
return [{ json: { job_id: j.job_id, seed: j.seed == null ? null : j.seed, reused: j.reused === true } }];`;

P.JOB_STATE = `const ctx = $('Run context').first().json;
const jobId = $('Job ref').first().json.job_id;
const r = $json;
const polls = $runIndex + 1;
if (r.error || r.statusCode !== 200) {
  // Transient: keep polling, but give up if the engine stays away.
  if (polls >= ctx.max_polls) throw new Error('[' + ctx.run_key + '] Engine unreachable while polling ' + jobId + ' (' + polls + ' polls): ' + JSON.stringify(r.error || r.body).slice(0, 300));
  return [{ json: { done: false, status: 'unreachable', polls } }];
}
const j = r.body;
const done = j.status === 'complete' || j.status === 'failed';
if (!done && polls >= ctx.max_polls) throw new Error('[' + ctx.run_key + '] Timed out after ' + polls + ' polls (~' + Math.round(polls * ctx.poll_seconds / 60) + ' min) waiting for ' + jobId + ' (last status ' + j.status + ')');
return [{ json: { done, status: j.status, progress: j.progress, polls } }];`;

P.QA_GATE = `// Only a complete job whose QA passed and whose deliverables all exist may continue.
const ctx = $('Run context').first().json;
const jobId = $('Job ref').first().json.job_id;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not fetch the result of ' + jobId + ': ' + JSON.stringify(r.error || r.body).slice(0, 300));
const b = r.body || {};
if (b.status !== 'complete') throw new Error('[' + ctx.run_key + '] Job ' + jobId + ' did not complete (' + b.status + '): ' + b.error + (b.qa && b.qa.failed ? ' | QA: ' + b.qa.failed.join('; ') : ''));
if (!b.qa || b.qa.passed !== true) throw new Error('[' + ctx.run_key + '] QA did not pass for ' + jobId + ': ' + JSON.stringify(b.qa && b.qa.failed));
const REQUIRED = ['video.mp4', 'thumbnail.png', 'metadata.json', 'result.json', 'qa.json', 'battle.json', 'events.json'];
const missing = REQUIRED.filter((f) => !(b.files && b.files[f] === true));
if (missing.length) throw new Error('[' + ctx.run_key + '] Missing deliverables for ' + jobId + ': ' + missing.join(', '));
if (!b.result || !b.metadata || !b.metadata.title) throw new Error('[' + ctx.run_key + '] Result/metadata missing for ' + jobId);
return [{ json: {
  job_id: b.job_id, job_dir: b.job_dir, seed: b.result.seed, scenario_id: b.result.scenario_id, arena: b.result.arena,
  winner: b.result.winner || null, decision: b.result.decision || null, duration: b.result.duration,
  title: b.metadata.title, description: b.metadata.description || '', tags: Array.isArray(b.metadata.tags) ? b.metadata.tags : [],
  category_id: /^\\d{1,3}$/.test(String(b.metadata.category_id)) ? String(b.metadata.category_id) : '24',
  default_language: /^[a-z]{2}$/.test(String(b.metadata.default_language)) ? b.metadata.default_language : 'en',
  localizations: (b.metadata.localizations && typeof b.metadata.localizations === 'object') ? b.metadata.localizations : {},
  qa_checks: b.qa.checks.length,
} }];`;

P.UPLOAD_DECISION = `// The engine's upload record (not n8n memory) decides. An "uploading" record means an earlier
// attempt never reported back: the video may already exist, so stop and ask for reconciliation.
const ctx = $('Run context').first().json;
const cfg = $('Check config').first().json;
const job = $('QA gate').first().json;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not read the upload record of ' + job.job_id + ': ' + JSON.stringify(r.error || r.body).slice(0, 300));
const u = r.body || {};
if (u.status === 'uploaded') {
  if (!u.video_id) throw new Error('[' + ctx.run_key + '] Upload record of ' + job.job_id + ' says uploaded but has no video id; reconcile manually');
  return [{ json: { action: 'already_uploaded', video_id: u.video_id } }];
}
if (u.status === 'uploading') throw new Error('[' + ctx.run_key + '] UPLOAD OUTCOME UNCERTAIN for ' + job.job_id + ': an attempt started at ' + u.attempt_started_at + ' never reported back and may already be on YouTube. Not retrying automatically; check YouTube Studio and reconcile (docs/SERVICE.md "Recover an uncertain upload").');
if (!['none', 'skipped', 'failed'].includes(u.status)) throw new Error('[' + ctx.run_key + '] Upload record of ' + job.job_id + ' is in state "' + u.status + '"' + (u.error ? ' (' + u.error + ')' : '') + '; reconcile manually');
if (cfg.youtube_upload_enabled !== true) return [{ json: { action: 'skip' } }];
if ((u.attempts || 0) >= 3) throw new Error('[' + ctx.run_key + '] Upload attempts exhausted for ' + job.job_id + ' (' + u.attempts + '/3); last error: ' + u.error);
return [{ json: { action: 'upload', visibility: cfg.youtube_visibility } }];`;

P.CHECK_MARK_SKIPPED = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not record the skipped upload: ' + JSON.stringify(r.error || r.body).slice(0, 300));
return [{ json: { upload_status: 'skipped' } }];`;

P.CHECK_DOWNLOAD = `const ctx = $('Run context').first().json;
const item = $input.first();
if (!item.binary || !item.binary.data || !item.binary.data.mimeType || !/^video\\//.test(item.binary.data.mimeType)) throw new Error('[' + ctx.run_key + '] The engine did not return the video file for upload');
return [item];`;

P.CHECK_MARK_UPLOADING = `// The engine has now recorded "uploading" BEFORE YouTube is called. If n8n dies during the
// upload, this record stays and blocks any automatic retry (uncertain outcome).
const ctx = $('Run context').first().json;
const job = $('QA gate').first().json;
const r = $json;
if (r.error || r.statusCode !== 200) {
  const b = r.body || {};
  const prefix = b.interrupted ? 'UPLOAD OUTCOME UNCERTAIN for ' + job.job_id + ': ' : 'Could not start the upload of ' + job.job_id + ': ';
  throw new Error('[' + ctx.run_key + '] ' + prefix + String(b.error || JSON.stringify(r.error || b)).slice(0, 400));
}
return [{ binary: $('Check download').first().binary, json: { upload: r.body } }];`;

P.CHECK_UPLOAD_RESPONSE = `// The YouTube node returns { uploadId: <video id>, ... } only after the last chunk was accepted.
const ctx = $('Run context').first().json;
const job = $('QA gate').first().json;
const vid = $json.uploadId;
if (typeof vid !== 'string' || !/^[A-Za-z0-9_-]{6,20}$/.test(vid)) throw new Error('[' + ctx.run_key + '] UPLOAD OUTCOME UNCERTAIN for ' + job.job_id + ': YouTube returned no video id (' + JSON.stringify($json).slice(0, 200) + '). The record stays "uploading"; check YouTube Studio and reconcile.');
return [{ json: { video_id: vid } }];`;

P.CLASSIFY_UPLOAD_ERROR = `// 4xx-type refusals (auth, quota, bad request, missing file) happen before YouTube creates a
// video, so the attempt is a definite failure. Anything else (timeout, network, 5xx, crash
// mid-transfer) might have produced a video: treat it as uncertain and never retry it blindly.
const j = $json || {};
const e = j.error;
const msg = String(e && typeof e === 'object' ? (e.message || e.description || JSON.stringify(e)) : (e || JSON.stringify(j))).slice(0, 400);
const definite = /Authorization failed|Forbidden|Bad request|could not be found|too many requests|quota|invalid_grant|invalid_client|unauthori[sz]ed|credentials?\\b|needs to be reconnected|status code 4\\d\\d|\\b4(00|01|03|04|13|29)\\b|binary/i.test(msg)
  && !/status code 5\\d\\d|\\b5\\d\\d\\b|ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|timeout|socket hang up/i.test(msg);
return [{ json: { definite, message: msg } }];`;

P.STOP_UPLOAD_FAILED = `const ctx = $('Run context').first().json;
const job = $('QA gate').first().json;
const c = $('Classify upload error').first().json;
const rec = $json;
const recorded = !rec.error && rec.statusCode === 200;
throw new Error('[' + ctx.run_key + '] YouTube refused the upload of ' + job.job_id + ': ' + c.message + (recorded ? ' (recorded as failed; a later run may try again, max 3 attempts)' : ' (UPLOAD RECORD NOT UPDATED: the record stays "uploading"; reconcile manually)'));`;

P.STOP_UPLOAD_UNCERTAIN = `const ctx = $('Run context').first().json;
const job = $('QA gate').first().json;
const c = $json;
throw new Error('[' + ctx.run_key + '] UPLOAD OUTCOME UNCERTAIN for ' + job.job_id + ': ' + c.message + ' — the record stays "uploading"; check YouTube Studio and reconcile before any retry.');`;

P.CHECK_RECORDED_UPLOAD = `const ctx = $('Run context').first().json;
const job = $('QA gate').first().json;
const vid = $('Check upload response').first().json.video_id;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] UPLOAD RECORD MISSING: video ' + vid + ' IS on YouTube but the engine did not store it (' + JSON.stringify(r.error || r.body).slice(0, 200) + '). Record it: POST /jobs/' + job.job_id + '/upload {"status":"uploaded","video_id":"' + vid + '","reconciled":true}');
return [{ json: { video_id: vid } }];`;

P.THUMB_OUTCOME = `// Best effort: a thumbnail failure is recorded but never fails the run.
const r = $json || {};
const ok = !r.error && r.statusCode === 200;
let err = null;
if (!ok) err = String(r.error ? (r.error.message || r.error) : ('HTTP ' + r.statusCode + ': ' + JSON.stringify(r.body && r.body.error ? r.body.error.message || r.body.error : r.body))).slice(0, 300);
return [{ json: { thumbnail: ok ? 'uploaded' : 'failed', thumbnail_error: err } }];`;

// Per-language titles/descriptions + the metadata language, set right after the upload with one
// videos.update (part=snippet,localizations). The snippet is resent exactly as uploaded (title,
// description, tags, category from the QA gate), because a snippet update replaces all of it.
// Best effort, like the thumbnail: recorded, never fails the run.
P.LOCALIZATION_BODY = `const job = $('QA gate').first().json;
const id = $('Check recorded upload').first().json.video_id;
const loc = job.localizations || {};
return [{ json: { skip: Object.keys(loc).length === 0, languages: Object.keys(loc), body: {
  id,
  snippet: { title: job.title, description: job.description, tags: job.tags, categoryId: job.category_id, defaultLanguage: job.default_language || 'en', defaultAudioLanguage: job.default_language || 'en' },
  localizations: loc,
} } }];`;
P.LOCALIZATION_OUTCOME = `const prep = $('Localization body').first().json;
if (prep.skip) return [{ json: { localizations: 'skipped', languages: [], localizations_error: null } }];
const r = $json || {};
const ok = !r.error && r.statusCode === 200;
let err = null;
if (!ok) err = String(r.error ? (r.error.message || r.error) : ('HTTP ' + r.statusCode + ': ' + JSON.stringify(r.body && r.body.error ? r.body.error.message || r.body.error : r.body))).slice(0, 300);
return [{ json: { localizations: ok ? 'set' : 'failed', languages: prep.languages, localizations_error: err } }];`;

P.INSTAGRAM_OUTCOME = `// The engine posts the Reel (POST /jobs/:id/instagram/publish) and always answers 200 with
// the outcome. Nothing here may throw: YouTube is already done, so an Instagram problem is
// reported (record + Telegram), never turned into a failed run.
const r = $json || {};
let ig;
if (r.error || r.statusCode !== 200 || !r.body || typeof r.body.status !== 'string') {
  ig = { status: 'error', error: 'engine call failed: ' + String(r.error ? (r.error.message || JSON.stringify(r.error)) : ('HTTP ' + r.statusCode + ' ' + JSON.stringify(r.body))).slice(0, 300) };
} else {
  ig = r.body;
}
return [{ json: { instagram: {
  status: ig.status, media_id: ig.media_id || null, permalink: ig.permalink || null,
  error: ig.error || ig.reason || null, container_id: ig.container_id || null,
} } }];`;

P.RUN_SUMMARY = `const ctx = $('Run context').first().json;
const job = $('QA gate').first().json;
const ref = $('Job ref').first().json;
const r = $('Final upload record').first().json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not read the final upload record of ' + job.job_id);
const u = r.body || {};
let ig = { status: 'not_attempted', error: 'Instagram step did not run' };
try { ig = $('Instagram outcome').first().json.instagram; } catch (e) { /* keep default */ }
let planner = {};
try { planner = $('Check plan').first().json; } catch (e) { planner = {}; }   // not executed when the job was reused
let note;
if (u.status === 'uploaded') note = (u.uploaded_at && u.uploaded_at >= ctx.started_at) ? 'uploaded' : 'already uploaded earlier (not uploaded again)';
else if (u.status === 'skipped') note = 'skipped (YOUTUBE_UPLOAD_ENABLED is false)';
else throw new Error('[' + ctx.run_key + '] Unexpected final upload state "' + u.status + '" for ' + job.job_id);
const record = {
  run_key: ctx.run_key, status: 'success', stage: 'done', job_id: job.job_id, job_reused: ref.reused,
  scenario_id: job.scenario_id, seed: job.seed, winner: job.winner,
  upload_status: u.status, youtube_video_id: u.video_id || null, visibility: u.visibility || null, thumbnail: u.thumbnail || null,
  instagram_status: ig.status, instagram_media_id: ig.media_id || null, instagram_error: ig.error || null,
  execution_id: ctx.execution_id, workflow: $workflow.name, recorded_via: 'n8n',
  groq_model: planner.groq_model || null, groq_attempts: planner.groq_attempts == null ? null : planner.groq_attempts, groq_plan: planner.groq_plan || null,
};
const IG = {
  uploaded: () => 'Instagram: posted' + (ig.permalink ? ' · ' + ig.permalink : ''),
  already_uploaded: () => 'Instagram: already posted earlier' + (ig.permalink ? ' · ' + ig.permalink : ''),
  not_attempted: () => 'Instagram: not posted (' + (ig.error || 'off') + ')',
  failed: () => '⚠️ Instagram FAILED: ' + ig.error + ' (YouTube unaffected; a rerun of this slot tries again, max 3)',
  uncertain: () => '⚠️ INSTAGRAM UNCERTAIN: ' + ig.error,
};
const lines = [
  (ctx.retry ? '🔁 Retry pass — ' : '✅ Physics Battle Short — ') + ctx.run_date_ist + (ctx.run_slot_ist ? ' ' + ctx.run_slot_ist + ' IST' : ''),
  job.job_id + ' (' + (ref.reused ? 'existing job reused' : 'new battle') + ') · seed ' + job.seed,
  'Result: ' + (job.winner ? job.winner + ' wins' : ['complete', 'failed'].includes(job.decision) ? 'challenge' : 'draw') + ' (' + job.decision + ', ' + job.duration + ' s) · QA passed',
  'Upload: ' + note + (u.video_id ? ' · ' + u.visibility + ' · ' + u.url : ''),
];
if (u.video_id) lines.push('Thumbnail: ' + (u.thumbnail || 'not set') + (u.thumbnail === 'failed' && u.thumbnail_error ? ' (' + String(u.thumbnail_error).slice(0, 120) + ')' : ''));
lines.push((IG[ig.status] || (() => '⚠️ Instagram step: ' + ig.status + (ig.error ? ' - ' + ig.error : '')))());
lines.push('n8n execution ' + ctx.execution_id);
return [{ json: { record, message: lines.join('\\n') } }];`;

P.CHECK_RUN_RECORDED = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] The run finished but its run record was not stored: ' + JSON.stringify(r.error || r.body).slice(0, 300));
return [{ json: { recorded: true } }];`;

// ---- failure workflow
P.FAILURE_CONTEXT = `const d = $json || {};
const ex = d.execution || {};
const err = ex.error || (d.trigger && d.trigger.error) || {};
const scrub = (s) => String(s || '').replace(/gsk_[A-Za-z0-9]+/g, '[REDACTED]').replace(/Bearer\\s+[A-Za-z0-9._~+\\/=-]+/gi, 'Bearer [REDACTED]');
const message = scrub(err.message || err.description || JSON.stringify(err)).slice(0, 700);
${SLOT_JS}
const m = message.match(/pbs-(?:lb-)?\\d{4}-\\d{2}-\\d{2}(?:-\\d{4})?/);
return [{ json: {
  run_key: m ? m[0] : slotKey,
  engine_url: '${ENGINE_URL}',
  execution_id: ex.id != null ? String(ex.id) : null,
  execution_url: ex.url || null,
  workflow: (d.workflow && d.workflow.name) || null,
  stage: ex.lastNodeExecuted || 'trigger',
  error: message,
  uncertain_upload: /UPLOAD OUTCOME UNCERTAIN|UPLOAD RECORD MISSING|UPLOAD RECORD NOT UPDATED/.test(message),
  at: new Date().toISOString(),
} }];`;

P.FAILED_RUN_RECORD = `const c = $('Failure context').first().json;
const r = $json || {};
const jobs = (!r.error && r.statusCode === 200 && r.body && Array.isArray(r.body.jobs)) ? r.body.jobs : [];
const job = jobs[0] || null;   // newest job of this run, if any
return [{ json: { record: {
  run_key: c.run_key, status: 'failed', stage: c.stage, error: c.error,
  job_id: job ? job.job_id : null, seed: job && Number.isInteger(job.seed) ? job.seed : null,
  uncertain_upload: c.uncertain_upload, execution_id: c.execution_id, execution_url: c.execution_url,
  workflow: c.workflow, recorded_via: 'n8n-error-workflow', at: c.at,
} } }];`;

P.RECORD_OUTCOME = `const r = $json || {};
return [{ json: { recorded: !r.error && r.statusCode === 200, record: $('Failed run record').first().json.record } }];`;

P.PENDING_RECORD = `// The engine is unreachable: hand the record to the engine through a file it ingests on restart.
const rec = Object.assign({}, $('Record outcome').first().json.record, { recorded_via: 'pending-file' });
return [{ json: rec }];`;

P.FAILURE_MESSAGE = `const c = $('Failure context').first().json;
const o = $('Record outcome').first().json;
let where = o.recorded ? 'saved by the engine (output/runs.jsonl)' : 'engine unreachable';
if (!o.recorded) {
  let wrote = false;
  try { const w = $('Write pending record').first().json; wrote = !!w && !w.error; } catch (e) { wrote = false; }
  where += wrote ? ' - saved to a pending file; the engine ingests it when it starts' : ' - NOT saved (pending file write failed); see the n8n execution';
}
const chat = '__TELEGRAM_CHAT_ID__';
const lines = ['❌ ' + (/^pbs-lb-/.test(c.run_key) ? 'Weapon Leaderboard' : 'Physics Battle Short') + ' FAILED — ' + c.run_key, 'Stage: ' + c.stage, 'Error: ' + String(c.error).slice(0, 500), 'Run record: ' + where];
if (c.uncertain_upload) lines.push('⚠️ UPLOAD NEEDS RECONCILIATION: check YouTube Studio for this job before any re-run (docs/SERVICE.md).');
lines.push('n8n execution ' + (c.execution_id || '?'));
return [{ json: { text: lines.join('\\n'), chat_id: chat, telegram_configured: /^-?\\d+$/.test(chat) || /^@\\w{4,}$/.test(chat) } }];`;

function telegramNode(name, chatIdExpr, textExpr) {
  return {
    id: id(name.toLowerCase().replace(/\W+/g, '-')), name, type: 'n8n-nodes-base.telegram', typeVersion: 1.2, position: pos(),
    credentials: CRED_TELEGRAM,
    // A notification problem must never fail the run (or a successful upload). Transient
    // timeouts to api.telegram.org do happen: retry the send (the node throws on a timeout, so
    // retryOnFail applies) before giving up quietly. Nothing runs after it, so a retry can only
    // ever repeat a message, never an upload.
    onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 5000,
    parameters: { resource: 'message', operation: 'sendMessage', chatId: chatIdExpr, text: textExpr, additionalFields: { appendAttribution: false } },
  };
}

const engineAuth = { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' };
const jsonPost = (urlExpr, bodyExpr, timeout = 60000) => Object.assign({ method: 'POST', url: urlExpr, sendBody: true, specifyBody: 'json', jsonBody: bodyExpr,
  options: { response: { response: { fullResponse: true, neverError: true } }, timeout } }, engineAuth);
const E = (p) => `={{ $('Run context').first().json.engine_url }}${p}`;
const JOB = "{{ $('Job ref').first().json.job_id }}";

function buildProductionWorkflow() {
  x = 0;
  const nodes = [];
  const add = (n) => { nodes.push(n); return n; };
  add({ id: id('prod-manual'), name: 'Manual trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 200], parameters: {} });
  add({ id: id('prod-schedule'), name: 'Daily ' + SLOT_LABEL, type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 400],
    parameters: { rule: { interval: SCHEDULE.slots.map((s) => ({ field: 'days', daysInterval: 1, triggerAtHour: Number(s.slice(0, 2)), triggerAtMinute: Number(s.slice(3, 5)) })) } } });
  add({ id: id('prod-retry'), name: 'Retry passes', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 600],
    parameters: { rule: { interval: RETRY_TIMES.map((s) => ({ field: 'days', daysInterval: 1, triggerAtHour: Number(s.slice(0, 2)), triggerAtMinute: Number(s.slice(3, 5)) })) } } });
  x = 1;
  add(code('Retry pass', 'return [{ json: { retry: true } }];'));
  add(code('Run context', P.RUN_CONTEXT));
  add(http('Engine health', { url: E('/health'), options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 } }));
  add(code('Health check', P.HEALTH_CHECK));
  add(ifTrue('Engine healthy?', '={{ $json.healthy }}'));
  add(wait('Wait for engine', "={{ $('Run context').first().json.health_wait_seconds }}", '0f6b2a1e-5c3d-4e7f-9a8b-7c6d5e4f3a21'));
  add(http('Get automation config', Object.assign({ url: E('/automation/config') }, engineAuth), { credentials: CRED_ENGINE }));
  add(code('Check config', P.CHECK_CONFIG));
  add(http('Find run jobs', { url: E("/jobs?source={{ $('Run context').first().json.run_key }}&limit=50") }));
  add(http('Slot runs', { url: E('/runs?limit=50') }));
  add(code('Retry gate', P.RETRY_GATE));
  add(ifTrue('Run this pass?', '={{ $json.go }}'));
  add(code('Decide job', P.DECIDE_JOB));
  add(ifTrue('Need new job?', "={{ $json.action === 'generate' }}"));
  add(http('Plan battle', jsonPost(E('/planner/plan'), "={{ JSON.stringify({ run_key: $('Run context').first().json.run_key }) }}", 300000), { credentials: CRED_ENGINE }));
  add(code('Check plan', P.CHECK_PLAN));
  add(http('Validate plan', jsonPost(E('/validate'), '={{ JSON.stringify($json.request) }}'), { credentials: CRED_ENGINE }));
  add(code('Check validation', P.CHECK_VALID));
  add(http('Create job', jsonPost(E('/generate'), '={{ JSON.stringify($json.request) }}'), { credentials: CRED_ENGINE }));
  add(code('Check job created', P.CHECK_JOB));
  add(code('Job ref', P.JOB_REF));
  add(http('Job status', { url: E(`/jobs/${JOB}`) }));
  add(code('Job state', P.JOB_STATE));
  add(ifTrue('Job finished?', '={{ $json.done }}'));
  add(wait('Wait for job', "={{ $('Run context').first().json.poll_seconds }}", '3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b'));
  add(http('Get result', { url: E(`/result/${JOB}`) }));
  add(code('QA gate', P.QA_GATE));
  add(http('Get upload record', { url: E(`/jobs/${JOB}/upload`) }));
  add(code('Upload decision', P.UPLOAD_DECISION));
  add(ifTrue('Already uploaded?', "={{ $json.action === 'already_uploaded' }}"));
  add(ifTrue('Upload enabled?', "={{ $json.action === 'upload' }}"));
  add(http('Mark skipped', jsonPost(E(`/jobs/${JOB}/upload`), "={{ JSON.stringify({ status: 'skipped', error: 'YOUTUBE_UPLOAD_ENABLED is false', run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check skipped', P.CHECK_MARK_SKIPPED));
  add(http('Download video', { url: E(`/jobs/${JOB}/video`), options: { response: { response: { responseFormat: 'file', outputPropertyName: 'data' } }, timeout: 180000 } }, { onError: 'stopWorkflow' }));
  add(code('Check download', P.CHECK_DOWNLOAD));
  add(http('Mark uploading', jsonPost(E(`/jobs/${JOB}/upload`), "={{ JSON.stringify({ status: 'uploading', visibility: $('Check config').first().json.youtube_visibility, run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check uploading', P.CHECK_MARK_UPLOADING));
  add({ id: id('youtube-upload'), name: 'YouTube upload', type: 'n8n-nodes-base.youTube', typeVersion: 1, position: pos(),
    credentials: CRED_YOUTUBE,
    // Errors go to the second output, where they are classified (definite vs uncertain).
    onError: 'continueErrorOutput',
    parameters: {
      resource: 'video', operation: 'upload',
      title: "={{ $('QA gate').first().json.title }}",
      regionCode: 'US', categoryId: "={{ $('QA gate').first().json.category_id }}", binaryProperty: 'data', // category from metadata.json (24 = Entertainment)
      options: {
        description: "={{ $('QA gate').first().json.description }}",
        tags: "={{ $('QA gate').first().json.tags.join(',') }}",
        privacyStatus: "={{ $('Check config').first().json.youtube_visibility }}", // from YOUTUBE_VISIBILITY
        selfDeclaredMadeForKids: false,
        notifySubscribers: false,
      },
    } });
  add(code('Check upload response', P.CHECK_UPLOAD_RESPONSE));
  add(http('Record uploaded', jsonPost(E(`/jobs/${JOB}/upload`), "={{ JSON.stringify({ status: 'uploaded', video_id: $json.video_id, visibility: $('Check config').first().json.youtube_visibility, run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check recorded upload', P.CHECK_RECORDED_UPLOAD));
  add(http('Download thumbnail', { url: E(`/jobs/${JOB}/thumbnail`), options: { response: { response: { responseFormat: 'file', outputPropertyName: 'thumb' } }, timeout: 60000 } }));
  add(http('Set thumbnail', {
    method: 'POST',
    url: "=https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={{ $('Check recorded upload').first().json.video_id }}&uploadType=media",
    authentication: 'predefinedCredentialType', nodeCredentialType: 'youTubeOAuth2Api',
    sendBody: true, contentType: 'binaryData', inputDataFieldName: 'thumb',
    options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 },
  }, { credentials: CRED_YOUTUBE }));
  add(code('Thumbnail outcome', P.THUMB_OUTCOME));
  add(http('Record thumbnail', jsonPost(E(`/jobs/${JOB}/upload`), '={{ JSON.stringify({ thumbnail: $json.thumbnail, thumbnail_error: $json.thumbnail_error }) }}'), { credentials: CRED_ENGINE }));
  add(code('Localization body', P.LOCALIZATION_BODY));
  add(http('Set localizations', {
    method: 'PUT',
    url: "={{ $json.skip ? 'https://www.googleapis.com/youtube/v3/videos?part=id' : 'https://www.googleapis.com/youtube/v3/videos?part=snippet,localizations' }}",
    authentication: 'predefinedCredentialType', nodeCredentialType: 'youTubeOAuth2Api',
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.body) }}',
    options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 },
  }, { credentials: CRED_YOUTUBE }));
  add(code('Localization outcome', P.LOCALIZATION_OUTCOME));
  add(http('Record localizations', jsonPost(E(`/jobs/${JOB}/upload`), '={{ JSON.stringify({ localizations: $json.localizations, languages: $json.languages, localizations_error: $json.localizations_error }) }}'), { credentials: CRED_ENGINE }));
  add(code('Classify upload error', P.CLASSIFY_UPLOAD_ERROR));
  add(ifTrue('Definite failure?', '={{ $json.definite }}'));
  add(http('Record upload failed', jsonPost(E(`/jobs/${JOB}/upload`), "={{ JSON.stringify({ status: 'failed', error: $json.message, run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Stop: upload refused', P.STOP_UPLOAD_FAILED));
  add(code('Stop: upload uncertain', P.STOP_UPLOAD_UNCERTAIN));
  add(http('Final upload record', { url: E(`/jobs/${JOB}/upload`) }));
  // Instagram Reel: the engine posts it (only if the YouTube upload is recorded as uploaded and
  // INSTAGRAM_UPLOAD_ENABLED is on) and answers 200 with the outcome; never fails the run.
  add(http('Post to Instagram', jsonPost(E(`/jobs/${JOB}/instagram/publish`), "={{ JSON.stringify({ run_key: $('Run context').first().json.run_key }) }}", 2400000), { credentials: CRED_ENGINE }));   // up to 5 rupload tries (2-5 min each) on a slow line
  add(code('Instagram outcome', P.INSTAGRAM_OUTCOME));
  add(code('Run summary', P.RUN_SUMMARY));
  add(http('Record run', jsonPost(E('/runs'), '={{ JSON.stringify($json.record) }}'), { credentials: CRED_ENGINE }));
  add(code('Check run recorded', P.CHECK_RUN_RECORDED));
  add(ifTrue('Telegram configured?', "={{ !!$('Check config').first().json.telegram_chat_id }}"));
  add(telegramNode('Telegram success', "={{ $('Check config').first().json.telegram_chat_id }}", "={{ $('Run summary').first().json.message }}"));

  const connections = {};
  const link = (a, b, out = 0) => {
    if (!nodes.find((n) => n.name === a) || !nodes.find((n) => n.name === b)) throw new Error(`bad link ${a} -> ${b}`);
    connections[a] = connections[a] || { main: [] };
    while (connections[a].main.length <= out) connections[a].main.push([]);
    connections[a].main[out].push({ node: b, type: 'main', index: 0 });
  };
  link('Manual trigger', 'Run context');
  link('Daily ' + SLOT_LABEL, 'Run context');
  link('Retry passes', 'Retry pass');
  link('Retry pass', 'Run context');
  link('Run context', 'Engine health');
  link('Engine health', 'Health check');
  link('Health check', 'Engine healthy?');
  link('Engine healthy?', 'Get automation config', 0);
  link('Engine healthy?', 'Wait for engine', 1);
  link('Wait for engine', 'Engine health');          // bounded by health_max_checks
  link('Get automation config', 'Check config');
  link('Check config', 'Find run jobs');
  link('Find run jobs', 'Slot runs');
  link('Slot runs', 'Retry gate');
  link('Retry gate', 'Run this pass?');
  link('Run this pass?', 'Decide job', 0);
  link('Decide job', 'Need new job?');
  link('Need new job?', 'Plan battle', 0);
  link('Need new job?', 'Job ref', 1);               // reuse the run's existing job
  link('Plan battle', 'Check plan');
  link('Check plan', 'Validate plan');
  link('Validate plan', 'Check validation');
  link('Check validation', 'Create job');
  link('Create job', 'Check job created');
  link('Check job created', 'Job ref');
  link('Job ref', 'Job status');
  link('Job status', 'Job state');
  link('Job state', 'Job finished?');
  link('Job finished?', 'Get result', 0);
  link('Job finished?', 'Wait for job', 1);
  link('Wait for job', 'Job status');                // bounded by max_polls
  link('Get result', 'QA gate');
  link('QA gate', 'Get upload record');
  link('Get upload record', 'Upload decision');
  link('Upload decision', 'Already uploaded?');
  link('Already uploaded?', 'Final upload record', 0);
  link('Already uploaded?', 'Upload enabled?', 1);
  link('Upload enabled?', 'Download video', 0);
  link('Upload enabled?', 'Mark skipped', 1);
  link('Mark skipped', 'Check skipped');
  link('Check skipped', 'Final upload record');
  link('Download video', 'Check download');
  link('Check download', 'Mark uploading');
  link('Mark uploading', 'Check uploading');
  link('Check uploading', 'YouTube upload');
  link('YouTube upload', 'Check upload response', 0);
  link('YouTube upload', 'Classify upload error', 1);
  link('Check upload response', 'Record uploaded');
  link('Record uploaded', 'Check recorded upload');
  link('Check recorded upload', 'Download thumbnail');
  link('Download thumbnail', 'Set thumbnail');
  link('Set thumbnail', 'Thumbnail outcome');
  link('Thumbnail outcome', 'Record thumbnail');
  link('Record thumbnail', 'Localization body');
  link('Localization body', 'Set localizations');
  link('Set localizations', 'Localization outcome');
  link('Localization outcome', 'Record localizations');
  link('Record localizations', 'Final upload record');
  link('Classify upload error', 'Definite failure?');
  link('Definite failure?', 'Record upload failed', 0);
  link('Definite failure?', 'Stop: upload uncertain', 1);
  link('Record upload failed', 'Stop: upload refused');
  link('Final upload record', 'Post to Instagram');
  link('Post to Instagram', 'Instagram outcome');
  link('Instagram outcome', 'Run summary');
  link('Run summary', 'Record run');
  link('Record run', 'Check run recorded');
  link('Check run recorded', 'Telegram configured?');
  link('Telegram configured?', 'Telegram success', 0);

  // Best-effort thumbnail nodes must not stop the run either (nor may the Instagram step).
  for (const n of nodes) if (['Download thumbnail', 'Set thumbnail', 'Record thumbnail', 'Localization body', 'Set localizations', 'Localization outcome', 'Record localizations', 'Post to Instagram', 'Instagram outcome'].includes(n.name)) n.onError = 'continueRegularOutput';
  return {
    id: PRODUCTION_ID, name: 'PBS production — Shorts ' + SLOT_LABEL + SUFFIX, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveManualExecutions: true, saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all', saveExecutionProgress: true,
      callerPolicy: 'workflowsFromSameOwner', timezone: SCHEDULE.timezone, errorWorkflow: ERROR_WF_ID },
    pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [],
  };
}

function buildErrorWorkflow() {
  x = 0;
  const nodes = [];
  const add = (n) => { nodes.push(n); return n; };
  add({ id: id('err-trigger'), name: 'Error Trigger', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: pos(), parameters: {} });
  add(code('Failure context', P.FAILURE_CONTEXT));
  add(http('Find run job', { url: "={{ $('Failure context').first().json.engine_url }}/jobs?source={{ $('Failure context').first().json.run_key }}&limit=5", options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 10000 } }));
  add(code('Failed run record', P.FAILED_RUN_RECORD));
  add(http('Record failed run', jsonPost("={{ $('Failure context').first().json.engine_url }}/runs", '={{ JSON.stringify($json.record) }}', 10000), { credentials: CRED_ENGINE }));
  add(code('Record outcome', P.RECORD_OUTCOME));
  add(ifTrue('Engine recorded it?', '={{ $json.recorded }}'));
  add(code('Pending record', P.PENDING_RECORD));
  add({ id: id('pending-file'), name: 'Pending record file', type: 'n8n-nodes-base.convertToFile', typeVersion: 1.1, position: pos(), onError: 'continueRegularOutput',
    parameters: { operation: 'toJson', mode: 'each', binaryPropertyName: 'data', options: { fileName: 'run.json' } } });
  add({ id: id('write-pending'), name: 'Write pending record', type: 'n8n-nodes-base.readWriteFile', typeVersion: 1, position: pos(), onError: 'continueRegularOutput',
    parameters: { operation: 'write', fileName: "=__PENDING_RUNS_DIR__/run_{{ $('Failure context').first().json.execution_id || 'x' }}_{{ Date.now() }}.json", dataPropertyName: 'data', options: {} } });
  add(code('Failure message', P.FAILURE_MESSAGE));
  add(ifTrue('Telegram configured?', '={{ $json.telegram_configured }}'));
  add(telegramNode('Telegram failure', '={{ $json.chat_id }}', '={{ $json.text }}'));
  const connections = {};
  const link = (a, b, out = 0) => {
    connections[a] = connections[a] || { main: [] };
    while (connections[a].main.length <= out) connections[a].main.push([]);
    connections[a].main[out].push({ node: b, type: 'main', index: 0 });
  };
  link('Error Trigger', 'Failure context');
  link('Failure context', 'Find run job');
  link('Find run job', 'Failed run record');
  link('Failed run record', 'Record failed run');
  link('Record failed run', 'Record outcome');
  link('Record outcome', 'Engine recorded it?');
  link('Engine recorded it?', 'Failure message', 0);
  link('Engine recorded it?', 'Pending record', 1);
  link('Pending record', 'Pending record file');
  link('Pending record file', 'Write pending record');
  link('Write pending record', 'Failure message');
  link('Failure message', 'Telegram configured?');
  link('Telegram configured?', 'Telegram failure', 0);
  return {
    id: ERROR_WF_ID, name: 'PBS production — failure alert' + SUFFIX, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all', callerPolicy: 'workflowsFromSameOwner', timezone: SCHEDULE.timezone },
    pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [],
  };
}

// ---- ops: read-only YouTube check (credential, channel, recorded + recent uploads). Manual only,
// never published, GET requests only: it can never upload, change or delete anything.
P.OPS_RECORDED_IDS = `// Video ids the engine has recorded (run records of successful uploads).
const r = $json || {};
const runs = (!r.error && r.statusCode === 200 && r.body && Array.isArray(r.body.runs)) ? r.body.runs : [];
const ids = [];
for (const x of runs.slice().reverse()) if (x && typeof x.youtube_video_id === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(x.youtube_video_id) && !ids.includes(x.youtube_video_id)) ids.push(x.youtube_video_id);
return [{ json: { recorded_ids: ids.slice(0, 20), engine_reachable: !r.error && r.statusCode === 200 } }];`;

P.OPS_CHANNEL = `const r = $json || {};
const ok = !r.error && r.statusCode === 200 && r.body && Array.isArray(r.body.items);
const ch = ok ? r.body.items[0] : null;
let err = null;
if (!ok) err = String(r.error ? (r.error.message || JSON.stringify(r.error)) : ('HTTP ' + r.statusCode + ': ' + JSON.stringify(r.body && r.body.error ? r.body.error.message || r.body.error : r.body))).slice(0, 300);
return [{ json: {
  credential_ok: ok && !!ch,
  error: ok && !ch ? 'the credential works but the Google account has no YouTube channel' : err,
  channel_id: ch ? ch.id : null,
  channel_title: ch && ch.snippet ? ch.snippet.title : null,
  uploads_playlist: ch && ch.contentDetails && ch.contentDetails.relatedPlaylists ? ch.contentDetails.relatedPlaylists.uploads : null,
  long_uploads: ch && ch.status ? ch.status.longUploadsStatus || null : null,
} }];`;

P.OPS_COLLECT_IDS = `const r = $json || {};
const recent = (!r.error && r.statusCode === 200 && r.body && Array.isArray(r.body.items)) ? r.body.items.map((i) => i.contentDetails && i.contentDetails.videoId).filter(Boolean) : [];
const recorded = $('Recorded video ids').first().json.recorded_ids;
const ids = [];
for (const v of recorded.concat(recent)) if (!ids.includes(v)) ids.push(v);
return [{ json: { ids: ids.slice(0, 50).join(','), recent_ids: recent, recorded_ids: recorded } }];`;

P.OPS_REPORT = `const ch = $('Channel').first().json;
const c = $('Collect video ids').first().json;
const r = $json || {};
const items = (!r.error && r.statusCode === 200 && r.body && Array.isArray(r.body.items)) ? r.body.items : [];
const videos = items.map((v) => ({
  video_id: v.id,
  recorded_by_engine: c.recorded_ids.includes(v.id),
  title: v.snippet ? v.snippet.title : null,
  published_at: v.snippet ? v.snippet.publishedAt : null,
  channel_id: v.snippet ? v.snippet.channelId : null,
  privacy_status: v.status ? v.status.privacyStatus : null,
  upload_status: v.status ? v.status.uploadStatus : null,
  failure_reason: v.status ? v.status.failureReason || null : null,
  rejection_reason: v.status ? v.status.rejectionReason || null : null,
  duration: v.contentDetails ? v.contentDetails.duration : null,
  url: 'https://www.youtube.com/shorts/' + v.id,
}));
const missing = c.recorded_ids.filter((id) => !items.some((v) => v.id === id));
return [{ json: {
  credential_ok: ch.credential_ok, credential_error: ch.error, channel_title: ch.channel_title, channel_id: ch.channel_id,
  videos, recorded_ids_not_found: missing,
  videos_error: (!r.error && r.statusCode === 200) ? null : String(r.error ? (r.error.message || r.error) : 'HTTP ' + r.statusCode).slice(0, 200),
} }];`;

function buildOpsWorkflow() {
  x = 0;
  const nodes = [];
  const add = (n) => { nodes.push(n); return n; };
  const YT = 'https://www.googleapis.com/youtube/v3';
  const ytGet = (name, url) => http(name, { url, authentication: 'predefinedCredentialType', nodeCredentialType: 'youTubeOAuth2Api',
    options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 } }, { credentials: CRED_YOUTUBE });
  add({ id: id('ops-manual'), name: 'Manual trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: pos(), parameters: {} });
  add(http('Engine runs', { url: `${ENGINE_URL}/runs?limit=200`, options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 } }));
  add(code('Recorded video ids', P.OPS_RECORDED_IDS));
  add(ytGet('YouTube channel', `${YT}/channels?part=snippet,contentDetails,status&mine=true`));
  add(code('Channel', P.OPS_CHANNEL));
  add(ytGet('Recent uploads', `=${YT}/playlistItems?part=contentDetails&maxResults=10&playlistId={{ $json.uploads_playlist || 'none' }}`));
  add(code('Collect video ids', P.OPS_COLLECT_IDS));
  add(ytGet('Video status', `=${YT}/videos?part=snippet,status,contentDetails&id={{ $json.ids || 'none' }}`));
  add(code('Report', P.OPS_REPORT));
  const connections = {};
  for (let i = 0; i < nodes.length - 1; i++) connections[nodes[i].name] = { main: [[{ node: nodes[i + 1].name, type: 'main', index: 0 }]] };
  return {
    id: OPS_WF_ID, name: 'PBS ops — YouTube check (read-only)' + SUFFIX, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveManualExecutions: true, callerPolicy: 'workflowsFromSameOwner', timezone: SCHEDULE.timezone },
    pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [],
  };
}

// =====================================================================================
// WEEKLY WEAPON LEADERBOARD: one Short + one Instagram carousel per week (Sunday 18:00 IST,
// an EXTRA post; the daily battle slots keep running). Same safety pattern as production:
// bounded health/poll loops, QA gate, engine-side upload record, "uploading" before YouTube,
// video id recorded at once, classified errors, Instagram + Telegram can never fail the run.
// =====================================================================================
const LEADERBOARD_ID = 'pbsLbWeekly00001';
const LB_SCHEDULE = { weekday: 0, time: '18:00', label: 'Sun 18:00 IST' };   // 0 = Sunday (n8n weeks rule)
const LB = {};

LB.RUN_CONTEXT = `// Stable run key = India date of this week's Sunday (UTC+05:30, no DST), e.g. pbs-lb-2026-11-01.
// The Sunday 18:00 run and every retry or manual run until the next Sunday share the key, so they
// find the same snapshot and can never post a second leaderboard for the same week.
const IST_OFFSET_MS = 330 * 60 * 1000;
const ist = new Date(Date.now() + IST_OFFSET_MS);
const sunday = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - ist.getUTCDay()));
const day = sunday.toISOString().slice(0, 10);
return [{ json: {
  run_key: 'pbs-lb-' + day,
  run_date_ist: day,
  engine_url: '${ENGINE_URL}',
  execution_id: String($execution.id),
  started_at: new Date().toISOString(),
  // Bounded waits (workflow wiring, not engine configuration):
  health_wait_seconds: 15, health_max_checks: 8,   // the engine gets up to ~2 min to become healthy
  poll_seconds: 10, max_polls: 90,                 // one snapshot gets up to 15 min (renders in ~20 s)
} }];`;

LB.CHECK_CONFIG = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not read /automation/config (' + (r.statusCode || 'no response') + '): ' + JSON.stringify(r.error || r.body).slice(0, 300));
const c = r.body || {};
if (typeof c.youtube_upload_enabled !== 'boolean') throw new Error('[' + ctx.run_key + '] /automation/config has no boolean youtube_upload_enabled');
if (!['private', 'unlisted', 'public'].includes(c.youtube_visibility)) throw new Error('[' + ctx.run_key + '] /automation/config has an invalid youtube_visibility: ' + c.youtube_visibility);
if (typeof c.leaderboard_enabled !== 'boolean') throw new Error('[' + ctx.run_key + '] /automation/config has no boolean leaderboard_enabled (engine too old for the leaderboard?)');
// leaderboard_due === false: this Sunday ends no season week (e.g. inside a 9-day week 1): nothing to post.
const due = c.leaderboard_due !== false;
return [{ json: {
  leaderboard_enabled: c.leaderboard_enabled && due,
  skip_reason: !c.leaderboard_enabled ? 'LEADERBOARD_ENABLED is false' : (!due ? 'no leaderboard this Sunday (not the end of a season week)' : null),
  youtube_upload_enabled: c.youtube_upload_enabled,
  youtube_visibility: c.youtube_visibility,
  telegram_chat_id: c.telegram_configured && c.telegram_chat_id ? String(c.telegram_chat_id) : '',
  engine_version: c.engine_version || null,
} }];`;

LB.DISABLED = `// LEADERBOARD_ENABLED is false on the engine, or no leaderboard is due this Sunday: nothing is generated or posted (not an error).
const ctx = $('Run context').first().json;
return [{ json: { skipped: true, run_key: ctx.run_key, reason: $('Check config').first().json.skip_reason || 'LEADERBOARD_ENABLED is false' } }];`;

LB.CHECK_GENERATE = `const ctx = $('Run context').first().json;
const r = $json;
if (r.error) throw new Error('[' + ctx.run_key + '] Engine unreachable when requesting the leaderboard: ' + (r.error.message || JSON.stringify(r.error)));
const b = r.body || {};
if (r.statusCode === 409) throw new Error('[' + ctx.run_key + '] Leaderboard not generated: ' + String(b.error || JSON.stringify(b)).slice(0, 400));
if ((r.statusCode !== 200 && r.statusCode !== 202) || !/^lb_\\d{8}$/.test(String(b.id || ''))) throw new Error('[' + ctx.run_key + '] Leaderboard request failed (HTTP ' + r.statusCode + '): ' + JSON.stringify(b).slice(0, 300));
return [{ json: { id: b.id, reused: b.reused === true, status: b.status } }];`;

LB.SNAPSHOT_REF = `const j = $json;
if (!j.id) throw new Error('No leaderboard snapshot id to follow');
return [{ json: { id: j.id, reused: j.reused === true } }];`;

LB.SNAPSHOT_STATE = `const ctx = $('Run context').first().json;
const id = $('Snapshot ref').first().json.id;
const r = $json;
const polls = $runIndex + 1;
if (r.error || r.statusCode !== 200) {
  if (polls >= ctx.max_polls) throw new Error('[' + ctx.run_key + '] Engine unreachable while polling ' + id + ' (' + polls + ' polls): ' + JSON.stringify(r.error || r.body).slice(0, 300));
  return [{ json: { done: false, status: 'unreachable', polls } }];
}
const s = r.body;
const done = s.status === 'complete' || s.status === 'failed';
if (!done && polls >= ctx.max_polls) throw new Error('[' + ctx.run_key + '] Timed out after ' + polls + ' polls (~' + Math.round(polls * ctx.poll_seconds / 60) + ' min) waiting for ' + id + ' (last status ' + s.status + ')');
return [{ json: { done, status: s.status, progress: s.progress, polls } }];`;

LB.QA_GATE = `// Only a complete snapshot whose QA passed and whose deliverables all exist may continue.
const ctx = $('Run context').first().json;
const id = $('Snapshot ref').first().json.id;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not fetch leaderboard ' + id + ': ' + JSON.stringify(r.error || r.body).slice(0, 300));
const b = r.body || {};
if (b.status !== 'complete') throw new Error('[' + ctx.run_key + '] Leaderboard ' + id + ' did not complete (' + b.status + '): ' + b.error + (b.qa && b.qa.failed ? ' | QA: ' + b.qa.failed.join('; ') : ''));
if (!b.qa || b.qa.passed !== true) throw new Error('[' + ctx.run_key + '] QA did not pass for ' + id + ': ' + JSON.stringify(b.qa && b.qa.failed));
const REQUIRED = ['leaderboard.json', 'metadata.json', 'video.mp4', 'thumbnail.png', 'qa.json'];
const missing = REQUIRED.filter((f) => !(b.files && b.files[f] === true));
const slides = Array.isArray(b.slides) ? b.slides : [];
// Season >= 2 snapshots are posted to Instagram as a Reel (video.mp4): no carousel slides.
const reel = !!(b.metadata && b.metadata.instagram && b.metadata.instagram.type === 'reel');
if (!reel && (!slides.length || slides.length > 10 || slides.some((s) => s.exists !== true))) missing.push('slides');
if (missing.length) throw new Error('[' + ctx.run_key + '] Missing deliverables for ' + id + ': ' + missing.join(', '));
if (!b.metadata || !b.metadata.title) throw new Error('[' + ctx.run_key + '] Metadata missing for ' + id);
return [{ json: {
  job_id: b.id, id: b.id, week: b.week, total_battles: b.total_battles,
  standings: (b.standings || []).map((s) => s.rank + '. ' + String(s.weapon).toUpperCase() + ' ' + (reel && s.points != null ? s.points + ' pts' : Math.round(s.win_pct) + '%')).join(' · '),
  title: b.metadata.title, description: b.metadata.description || '', tags: Array.isArray(b.metadata.tags) ? b.metadata.tags : [],
  category_id: /^\\d{1,3}$/.test(String(b.metadata.category_id)) ? String(b.metadata.category_id) : '24',
  slides: slides.length, qa_checks: b.qa.checks.length, ig_type: reel ? 'reel' : 'carousel',
} }];`;

LB.CHECK_RECORDED_UPLOAD = `const ctx = $('Run context').first().json;
const snap = $('QA gate').first().json;
const vid = $('Check upload response').first().json.video_id;
const r = $json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] UPLOAD RECORD MISSING: video ' + vid + ' IS on YouTube but the engine did not store it (' + JSON.stringify(r.error || r.body).slice(0, 200) + '). Record it: POST /leaderboard/' + snap.id + '/upload {"status":"uploaded","video_id":"' + vid + '","reconciled":true}');
return [{ json: { video_id: vid } }];`;

LB.RUN_SUMMARY = `const ctx = $('Run context').first().json;
const snap = $('QA gate').first().json;
const ref = $('Snapshot ref').first().json;
const r = $('Final upload record').first().json;
if (r.error || r.statusCode !== 200) throw new Error('[' + ctx.run_key + '] Could not read the final upload record of ' + snap.id);
const u = r.body || {};
let ig = { status: 'not_attempted', error: 'Instagram step did not run' };
try { ig = $('Instagram outcome').first().json.instagram; } catch (e) { /* keep default */ }
let note;
if (u.status === 'uploaded') note = (u.uploaded_at && u.uploaded_at >= ctx.started_at) ? 'uploaded' : 'already uploaded earlier (not uploaded again)';
else if (u.status === 'skipped') note = 'skipped (YOUTUBE_UPLOAD_ENABLED is false)';
else throw new Error('[' + ctx.run_key + '] Unexpected final upload state "' + u.status + '" for ' + snap.id);
const record = {
  run_key: ctx.run_key, status: 'success', stage: 'done', job_id: snap.id, job_reused: ref.reused,
  upload_status: u.status, youtube_video_id: u.video_id || null, visibility: u.visibility || null, thumbnail: u.thumbnail || null,
  instagram_status: ig.status, instagram_media_id: ig.media_id || null, instagram_error: ig.error || null,
  execution_id: ctx.execution_id, workflow: $workflow.name, recorded_via: 'n8n',
};
const IGK = snap.ig_type === 'reel' ? 'Reel' : 'carousel';
const IG = {
  uploaded: () => 'Instagram ' + IGK + ': posted' + (ig.permalink ? ' · ' + ig.permalink : ''),
  already_uploaded: () => 'Instagram ' + IGK + ': already posted earlier' + (ig.permalink ? ' · ' + ig.permalink : ''),
  not_attempted: () => 'Instagram ' + IGK + ': not posted (' + (ig.error || 'off') + ')',
  failed: () => '⚠️ Instagram ' + IGK + ' FAILED: ' + ig.error + ' (YouTube unaffected; a rerun this week tries again, max 3)',
  uncertain: () => '⚠️ INSTAGRAM UNCERTAIN: ' + ig.error,
};
const lines = [
  '🏆 Weapon Leaderboard — Week ' + snap.week + ' (' + ctx.run_date_ist + ')',
  snap.id + ' (' + (ref.reused ? 'existing snapshot reused' : 'new snapshot') + ') · ' + snap.total_battles + ' battles · QA passed',
  'Standings: ' + snap.standings,
  'Upload: ' + note + (u.video_id ? ' · ' + u.visibility + ' · ' + u.url : ''),
];
if (u.video_id) lines.push('Thumbnail: ' + (u.thumbnail || 'not set') + (u.thumbnail === 'failed' && u.thumbnail_error ? ' (' + String(u.thumbnail_error).slice(0, 120) + ')' : ''));
lines.push((IG[ig.status] || (() => '⚠️ Instagram step: ' + ig.status + (ig.error ? ' - ' + ig.error : '')))());
lines.push('n8n execution ' + ctx.execution_id);
return [{ json: { record, message: lines.join('\\n') } }];`;

// Sunday season report (WS5): an ISOLATED tail after 'Telegram success' (the last leaderboard step,
// itself best effort). The engine answers 200
// { ok, text } even when its data is broken; this node never throws either, so the branch can't
// fail the execution (which would make the error workflow record a failed leaderboard run).
LB.REPORT_TEXT = `// Never throws: the leaderboard run is already recorded; this only words the Telegram text.
const r = $json || {};
let text = '';
try {
  const b = typeof r.body === 'string' ? JSON.parse(r.body) : (r.body || {});
  if (!r.error && r.statusCode === 200 && b && typeof b.text === 'string') text = b.text.trim();
} catch (e) { text = ''; }
if (!text) {
  const why = r.error ? String(r.error.message || r.error.description || JSON.stringify(r.error)) : ('HTTP ' + (r.statusCode || 'no response'));
  text = 'AZattle Lab weekly report unavailable (' + why.replace(/Bearer [^ ]+/gi, 'Bearer [REDACTED]').slice(0, 120) + '). The leaderboard and publishing are not affected.';
}
return [{ json: { text: text.slice(0, 1000) } }];`;
LB.REPORT_NODES = ['Weekly report summary', 'Report summary text', 'Telegram weekly report'];

function buildLeaderboardWorkflow() {
  x = 0;
  const nodes = [];
  const add = (n) => { nodes.push(n); return n; };
  const SCHED = 'Weekly ' + LB_SCHEDULE.label;
  const SNAP = "{{ $('Snapshot ref').first().json.id }}";
  add({ id: id('lb-manual'), name: 'Manual trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 200], parameters: {} });
  add({ id: id('lb-schedule'), name: SCHED, type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 400],
    parameters: { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [LB_SCHEDULE.weekday], triggerAtHour: Number(LB_SCHEDULE.time.slice(0, 2)), triggerAtMinute: Number(LB_SCHEDULE.time.slice(3, 5)) }] } } });
  x = 1;
  add(code('Run context', LB.RUN_CONTEXT));
  add(http('Engine health', { url: E('/health'), options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 } }));
  add(code('Health check', P.HEALTH_CHECK));
  add(ifTrue('Engine healthy?', '={{ $json.healthy }}'));
  add(wait('Wait for engine', "={{ $('Run context').first().json.health_wait_seconds }}", '7a1c2e3d-4b5f-4c6d-8e9f-0a1b2c3d4e5f'));
  add(http('Get automation config', Object.assign({ url: E('/automation/config') }, engineAuth), { credentials: CRED_ENGINE }));
  add(code('Check config', LB.CHECK_CONFIG));
  add(ifTrue('Leaderboard enabled?', '={{ $json.leaderboard_enabled }}'));
  add(code('Leaderboard disabled', LB.DISABLED));
  add(http('Generate leaderboard', jsonPost(E('/leaderboard/generate'), "={{ JSON.stringify({ run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check generate', LB.CHECK_GENERATE));
  add(code('Snapshot ref', LB.SNAPSHOT_REF));
  add(http('Snapshot status', { url: E(`/leaderboard/${SNAP}`) }));
  add(code('Snapshot state', LB.SNAPSHOT_STATE));
  add(ifTrue('Snapshot finished?', '={{ $json.done }}'));
  add(wait('Wait for snapshot', "={{ $('Run context').first().json.poll_seconds }}", '8b2d3f4e-5c6a-4d7e-9f0a-1b2c3d4e5f6a'));
  add(http('Get snapshot', { url: E(`/leaderboard/${SNAP}`) }));
  add(code('QA gate', LB.QA_GATE));
  add(http('Get upload record', { url: E(`/leaderboard/${SNAP}/upload`) }));
  add(code('Upload decision', P.UPLOAD_DECISION));
  add(ifTrue('Already uploaded?', "={{ $json.action === 'already_uploaded' }}"));
  add(ifTrue('Upload enabled?', "={{ $json.action === 'upload' }}"));
  add(http('Mark skipped', jsonPost(E(`/leaderboard/${SNAP}/upload`), "={{ JSON.stringify({ status: 'skipped', error: 'YOUTUBE_UPLOAD_ENABLED is false', run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check skipped', P.CHECK_MARK_SKIPPED));
  add(http('Download video', { url: E(`/leaderboard/${SNAP}/video`), options: { response: { response: { responseFormat: 'file', outputPropertyName: 'data' } }, timeout: 180000 } }, { onError: 'stopWorkflow' }));
  add(code('Check download', P.CHECK_DOWNLOAD));
  add(http('Mark uploading', jsonPost(E(`/leaderboard/${SNAP}/upload`), "={{ JSON.stringify({ status: 'uploading', visibility: $('Check config').first().json.youtube_visibility, run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check uploading', P.CHECK_MARK_UPLOADING));
  add({ id: id('lb-youtube-upload'), name: 'YouTube upload', type: 'n8n-nodes-base.youTube', typeVersion: 1, position: pos(),
    credentials: CRED_YOUTUBE,
    onError: 'continueErrorOutput',
    parameters: {
      resource: 'video', operation: 'upload',
      title: "={{ $('QA gate').first().json.title }}",
      regionCode: 'US', categoryId: "={{ $('QA gate').first().json.category_id }}", binaryProperty: 'data',
      options: {
        description: "={{ $('QA gate').first().json.description }}",
        tags: "={{ $('QA gate').first().json.tags.join(',') }}",
        privacyStatus: "={{ $('Check config').first().json.youtube_visibility }}",
        selfDeclaredMadeForKids: false,
        notifySubscribers: false,
      },
    } });
  add(code('Check upload response', P.CHECK_UPLOAD_RESPONSE));
  add(http('Record uploaded', jsonPost(E(`/leaderboard/${SNAP}/upload`), "={{ JSON.stringify({ status: 'uploaded', video_id: $json.video_id, visibility: $('Check config').first().json.youtube_visibility, run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Check recorded upload', LB.CHECK_RECORDED_UPLOAD));
  add(http('Download thumbnail', { url: E(`/leaderboard/${SNAP}/thumbnail`), options: { response: { response: { responseFormat: 'file', outputPropertyName: 'thumb' } }, timeout: 60000 } }));
  add(http('Set thumbnail', {
    method: 'POST',
    url: "=https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={{ $('Check recorded upload').first().json.video_id }}&uploadType=media",
    authentication: 'predefinedCredentialType', nodeCredentialType: 'youTubeOAuth2Api',
    sendBody: true, contentType: 'binaryData', inputDataFieldName: 'thumb',
    options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 },
  }, { credentials: CRED_YOUTUBE }));
  add(code('Thumbnail outcome', P.THUMB_OUTCOME));
  add(http('Record thumbnail', jsonPost(E(`/leaderboard/${SNAP}/upload`), '={{ JSON.stringify({ thumbnail: $json.thumbnail, thumbnail_error: $json.thumbnail_error }) }}'), { credentials: CRED_ENGINE }));
  add(code('Classify upload error', P.CLASSIFY_UPLOAD_ERROR));
  add(ifTrue('Definite failure?', '={{ $json.definite }}'));
  add(http('Record upload failed', jsonPost(E(`/leaderboard/${SNAP}/upload`), "={{ JSON.stringify({ status: 'failed', error: $json.message, run_key: $('Run context').first().json.run_key }) }}"), { credentials: CRED_ENGINE }));
  add(code('Stop: upload refused', P.STOP_UPLOAD_FAILED));
  add(code('Stop: upload uncertain', P.STOP_UPLOAD_UNCERTAIN));
  add(http('Final upload record', { url: E(`/leaderboard/${SNAP}/upload`) }));
  // Instagram: Season 1 = carousel (the engine hosts the slides on GitHub Pages, waits until they
  // are public, max 5 min); Season >= 2 = the same video.mp4 as a Reel (battle Reel publisher).
  // Always answers 200 with the outcome; never fails the run. (Node name kept for history.)
  add(http('Post carousel to Instagram', jsonPost(E(`/leaderboard/${SNAP}/instagram/publish`), "={{ JSON.stringify({ run_key: $('Run context').first().json.run_key }) }}", 2400000), { credentials: CRED_ENGINE }));   // 40 min like the battle Reel: S2+ posts a Reel (up to 5 rupload tries of 2-5 min on a slow line); a shorter timeout reported 'error' while the engine was still posting
  add(code('Instagram outcome', P.INSTAGRAM_OUTCOME));
  add(code('Run summary', LB.RUN_SUMMARY));
  add(http('Record run', jsonPost(E('/runs'), '={{ JSON.stringify($json.record) }}'), { credentials: CRED_ENGINE }));
  add(code('Check run recorded', P.CHECK_RUN_RECORDED));
  add(ifTrue('Telegram configured?', "={{ !!$('Check config').first().json.telegram_chat_id }}"));
  add(telegramNode('Telegram success', "={{ $('Check config').first().json.telegram_chat_id }}", "={{ $('Run summary').first().json.message }}"));
  // Sunday season report (WS5): isolated tail after the final leaderboard step. Every node continues
  // on failure and nothing of the leaderboard runs after it, so it can't fail or change the run.
  add(http('Weekly report summary', Object.assign({ url: E('/report/weekly-summary'), options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 120000 } }, engineAuth),
    { credentials: CRED_ENGINE, onError: 'continueRegularOutput', alwaysOutputData: true }));
  add(code('Report summary text', LB.REPORT_TEXT, { onError: 'continueRegularOutput', alwaysOutputData: true }));
  add(telegramNode('Telegram weekly report', "={{ $('Check config').first().json.telegram_chat_id }}", '={{ $json.text }}'));

  const connections = {};
  const link = (a, b, out = 0) => {
    if (!nodes.find((n) => n.name === a) || !nodes.find((n) => n.name === b)) throw new Error(`bad link ${a} -> ${b}`);
    connections[a] = connections[a] || { main: [] };
    while (connections[a].main.length <= out) connections[a].main.push([]);
    connections[a].main[out].push({ node: b, type: 'main', index: 0 });
  };
  link('Manual trigger', 'Run context');
  link(SCHED, 'Run context');
  link('Run context', 'Engine health');
  link('Engine health', 'Health check');
  link('Health check', 'Engine healthy?');
  link('Engine healthy?', 'Get automation config', 0);
  link('Engine healthy?', 'Wait for engine', 1);
  link('Wait for engine', 'Engine health');          // bounded by health_max_checks
  link('Get automation config', 'Check config');
  link('Check config', 'Leaderboard enabled?');
  link('Leaderboard enabled?', 'Generate leaderboard', 0);
  link('Leaderboard enabled?', 'Leaderboard disabled', 1);
  link('Generate leaderboard', 'Check generate');
  link('Check generate', 'Snapshot ref');
  link('Snapshot ref', 'Snapshot status');
  link('Snapshot status', 'Snapshot state');
  link('Snapshot state', 'Snapshot finished?');
  link('Snapshot finished?', 'Get snapshot', 0);
  link('Snapshot finished?', 'Wait for snapshot', 1);
  link('Wait for snapshot', 'Snapshot status');      // bounded by max_polls
  link('Get snapshot', 'QA gate');
  link('QA gate', 'Get upload record');
  link('Get upload record', 'Upload decision');
  link('Upload decision', 'Already uploaded?');
  link('Already uploaded?', 'Final upload record', 0);
  link('Already uploaded?', 'Upload enabled?', 1);
  link('Upload enabled?', 'Download video', 0);
  link('Upload enabled?', 'Mark skipped', 1);
  link('Mark skipped', 'Check skipped');
  link('Check skipped', 'Final upload record');
  link('Download video', 'Check download');
  link('Check download', 'Mark uploading');
  link('Mark uploading', 'Check uploading');
  link('Check uploading', 'YouTube upload');
  link('YouTube upload', 'Check upload response', 0);
  link('YouTube upload', 'Classify upload error', 1);
  link('Check upload response', 'Record uploaded');
  link('Record uploaded', 'Check recorded upload');
  link('Check recorded upload', 'Download thumbnail');
  link('Download thumbnail', 'Set thumbnail');
  link('Set thumbnail', 'Thumbnail outcome');
  link('Thumbnail outcome', 'Record thumbnail');
  link('Record thumbnail', 'Final upload record');
  link('Classify upload error', 'Definite failure?');
  link('Definite failure?', 'Record upload failed', 0);
  link('Definite failure?', 'Stop: upload uncertain', 1);
  link('Record upload failed', 'Stop: upload refused');
  link('Final upload record', 'Post carousel to Instagram');
  link('Post carousel to Instagram', 'Instagram outcome');
  link('Instagram outcome', 'Run summary');
  link('Run summary', 'Record run');
  link('Record run', 'Check run recorded');
  link('Check run recorded', 'Telegram configured?');
  link('Telegram configured?', 'Telegram success', 0);
  link('Telegram success', 'Weekly report summary');
  link('Weekly report summary', 'Report summary text');
  link('Report summary text', 'Telegram weekly report');

  for (const n of nodes) if (['Download thumbnail', 'Set thumbnail', 'Record thumbnail', 'Post carousel to Instagram', 'Instagram outcome'].includes(n.name)) n.onError = 'continueRegularOutput';
  return {
    id: LEADERBOARD_ID, name: 'PBS weekly — Weapon Leaderboard ' + LB_SCHEDULE.label + SUFFIX, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveManualExecutions: true, saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all', saveExecutionProgress: true,
      callerPolicy: 'workflowsFromSameOwner', timezone: SCHEDULE.timezone, errorWorkflow: ERROR_WF_ID },
    pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [],
  };
}

// =====================================================================================
// SEASON 2 SPECIALS (weekly challenge, community pick, Flail/Spear exhibitions, knockout bracket):
// the production graph with its own triggers (12:00 + 20:00 IST, retry passes +20/+45 min) and a
// Run context that asks the engine which special is due (GET /season2/special-due). No special
// due = the run ends quietly; a special that is not ready (e.g. no community-pick input yet) is
// reported once (scheduled pass) and skipped by the retry passes. Everything after Run context is
// the production pipeline: plan (challenges skip the LLM) -> QA gate -> YouTube -> Reel -> record.
// =====================================================================================
const SPECIALS_ID = 'pbsSpecials00001';
const SPECIAL_TIMES = ['12:00', '20:00'];
const SPECIAL_RETRY_TIMES = ['12:20', '12:45', '20:20', '20:45'];
P.SPECIAL_RUN_CONTEXT = `// Run key = the special's own key (pbs-ch-*, pbs-cp-*, pbs-exh-*, pbs-ko-*), from the engine's
// season 2 schedule; retries within 90 min of the special find the same job.
let retry = false;
try { retry = $('Retry pass').first().json.retry === true; } catch (e) { retry = false; }
const r = $json || {};
if (r.error || r.statusCode !== 200) throw new Error('[pbs-special] Engine unreachable or no season 2 schedule (/season2/special-due): ' + JSON.stringify(r.error || r.body).slice(0, 300));
const d = r.body || {};
if (!d.due) return [];                                   // nothing scheduled now: end quietly
if (!d.ready) {
  if (retry) return [];                                  // reported by the scheduled pass already
  throw new Error('[' + d.run_key + '] Special ' + d.special.id + ' (' + d.kind + ') is not ready: ' + d.reason);
}
const IST_OFFSET_MS = 330 * 60 * 1000;
const at = Date.parse(d.special.ist);
const ist = new Date(at + IST_OFFSET_MS).toISOString();
return [{ json: {
  run_key: d.run_key,
  run_date_ist: ist.slice(0, 10),
  run_slot_ist: ist.slice(11, 16) + ' ' + d.kind.replace('_', ' '),
  special_id: d.special.id, special_kind: d.kind,
  retry,
  minutes_since_slot: Math.floor((Date.now() - at) / 60000),
  engine_url: '${ENGINE_URL}',
  execution_id: String($execution.id),
  started_at: new Date().toISOString(),
  health_wait_seconds: 15, health_max_checks: 8,
  poll_seconds: 15, max_polls: 120,
  max_failed_jobs_per_run: 3,
} }];`;

function buildSpecialsWorkflow() {
  const w = JSON.parse(JSON.stringify(buildProductionWorkflow()));
  const daily = w.nodes.find((n) => n.name === 'Daily ' + SLOT_LABEL);
  const SCHED = 'Specials ' + SPECIAL_TIMES.join(' + ') + ' IST';
  daily.name = SCHED;
  daily.parameters = { rule: { interval: SPECIAL_TIMES.map((s) => ({ field: 'days', daysInterval: 1, triggerAtHour: Number(s.slice(0, 2)), triggerAtMinute: Number(s.slice(3, 5)) })) } };
  w.nodes.find((n) => n.name === 'Retry passes').parameters = { rule: { interval: SPECIAL_RETRY_TIMES.map((s) => ({ field: 'days', daysInterval: 1, triggerAtHour: Number(s.slice(0, 2)), triggerAtMinute: Number(s.slice(3, 5)) })) } };
  w.nodes.find((n) => n.name === 'Run context').parameters.jsCode = P.SPECIAL_RUN_CONTEXT;
  // the special lookup runs before Run context, so it can't use E() (which reads Run context)
  w.nodes.push({ id: id('spec-due'), name: 'Special due', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [110, 300],
    parameters: { url: `${ENGINE_URL}/season2/special-due`, options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 } } });
  for (const n of w.nodes) {
    n.id = 'spec-' + n.id;                                          // distinct node ids
    if (n.webhookId) n.webhookId = n.webhookId.slice(0, -4) + '5ec2';  // distinct Wait-node webhooks
  }
  // rewire: triggers -> Special due -> Run context
  const c = w.connections;
  c[SCHED] = c['Daily ' + SLOT_LABEL]; delete c['Daily ' + SLOT_LABEL];
  for (const src of ['Manual trigger', SCHED, 'Retry pass']) c[src] = { main: [[{ node: 'Special due', type: 'main', index: 0 }]] };
  c['Special due'] = { main: [[{ node: 'Run context', type: 'main', index: 0 }]] };
  return Object.assign(w, { id: SPECIALS_ID, name: 'PBS specials — Season 2 extras ' + SPECIAL_TIMES.join(' + ') + ' IST' + SUFFIX, active: false });
}

function buildAll() {
  const { p1, p2, p3 } = buildLegacyWorkflows();
  return {
    'phase1_manual_test.json': p1,
    'phase2_scheduled.json': p2,
    'phase3_youtube_private.json': p3,
    'production_daily.json': buildProductionWorkflow(),
    'production_error_alert.json': buildErrorWorkflow(),
    'ops_youtube_check.json': buildOpsWorkflow(),
    'leaderboard_weekly.json': buildLeaderboardWorkflow(),
    'specials_season2.json': buildSpecialsWorkflow(),
  };
}

if (require.main === module) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [f, w] of Object.entries(buildAll())) {
    fs.writeFileSync(path.join(OUT, f), JSON.stringify(w, null, 2) + '\n');
    console.log(`${path.join(OUT, f)}  (${w.nodes.length} nodes)`);
  }
}

module.exports = { RETRY_TIMES, RETRY_AFTER_MIN, buildAll, buildProductionWorkflow, buildErrorWorkflow, buildOpsWorkflow, buildLegacyWorkflows, buildLeaderboardWorkflow, buildSpecialsWorkflow, CODE: P, CODE_LB: LB, PRODUCTION_ID, ERROR_WF_ID, OPS_WF_ID, LEADERBOARD_ID, SPECIALS_ID, SPECIAL_TIMES, SPECIAL_RETRY_TIMES, LB_SCHEDULE, SCHEDULE, ENGINE_URL };
