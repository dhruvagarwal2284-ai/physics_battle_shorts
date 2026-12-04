'use strict';
// Service tests: registry, validation, JSON schema, Groq planner (against a local
// mock Groq endpoint), job store, HTTP API (auth, validation, jobs, one real
// render), and the generated n8n workflows. No network, no real Groq key needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Matter = require('matter-js');

const registry = require('../service/registry');
const { validatePlan, validateRequest } = require('../service/validate');
const { planJsonSchema } = require('../service/schema');
const { createServer } = require('../service/server');
const { createJobStore } = require('../service/jobs');
const { runQa } = require('../service/qa');
const { generateBattlePlan, buildPlannerRequest } = require('../integrations/groq/planner');
const { startMockGroq } = require('../integrations/groq/mock');
const { runHeadless } = require('../engine/battle');
const { loadScenario } = require('../engine/scenario');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-svc-'));
const KEY = 'test-engine-key-0123456789abcdef0123';
const run = (scenario, defs, seed) => runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 }).summary();

// ---------------------------------------------------------------- registry / validation
test('registry lists the scenarios (every matchup of 4 fighters but bow vs bow), fighters and arenas', () => {
  // official matchups (exhibition-only ones, e.g. the Season 2 flail/spear debuts, never join the rotation)
  assert.deepEqual(registry.listScenarios().filter((s) => !s.exhibition_only).map((s) => s.scenario_id).sort(), ['hammer_vs_bow', 'hammer_vs_shield', 'shield_vs_bow', 'sword_vs_bow', 'sword_vs_hammer', 'sword_vs_shield']);
  for (const s of registry.listScenarios().filter((x) => x.exhibition_only)) assert.ok(s.fighters.some((f) => ['flail', 'spear'].includes(f)), s.scenario_id);
  assert.deepEqual(registry.listObjects().map((o) => o.object_id).sort(), ['arrow', 'bow', 'flail', 'hammer', 'shield', 'spear', 'sword']);
  // Arenas = exactly the registry files (the 4 original stone arenas + the 4 hazard/material arenas).
  const arenaFiles = fs.readdirSync(path.join(ROOT, 'registry', 'arenas')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
  assert.deepEqual(registry.listArenas().map((a) => a.arena_id).sort(), arenaFiles);
  for (const id of ['center_block', 'open', 'steep_ramps', 'twin_ledges', 'spike_pit', 'bounce_pads', 'ice_rink', 'pendulum']) assert.ok(arenaFiles.includes(id), `arena ${id} registered`);
  // every scenario offers every registered arena
  for (const s of registry.listScenarios()) assert.deepEqual([...s.arenas].sort(), arenaFiles, `${s.scenario_id} arenas`);
  for (const s of registry.listScenarios()) {
    const spec = registry.getScenario(s.scenario_id);
    // every scenario resolves in every one of its arenas, with its own defaults
    for (const arena of spec.arenas) {
      const v = validatePlan({ scenario_id: s.scenario_id, seed: 7, arena });
      assert.ok(v.ok, `${s.scenario_id}/${arena}: ${JSON.stringify(v.errors)}`);
      const r = registry.resolve(v.plan);
      assert.deepEqual([r.scenario.left, r.scenario.right], spec.fighters);
    }
    // the default title is the genre-native "Name 🗡️ VS 🏹 Name": the matchup, no claims
    const [fa, fb] = spec.fighters.map((x) => x[0].toUpperCase() + x.slice(1));
    assert.match(spec.metadata.title, new RegExp(`^${fa} \\S+ VS \\S+ ${fb}$`));
    assert.doesNotMatch(JSON.stringify(spec.metadata), /physics/i, 'no physics claim in public text');
  }
});

test('arena balance is scoped per matchup', () => {
  const open = registry.listArenas().find((a) => a.arena_id === 'open');
  assert.deepEqual(open.balance_by_scenario.sword_vs_bow, { sword_power: 0.82 });
  // the same parameter name in another matchup is not touched by sword_vs_bow's balance
  const a = registry.resolve(validatePlan({ scenario_id: 'sword_vs_shield', seed: 3, arena: 'open' }).plan);
  assert.equal(a.effective.sword_power, registry.getScenario('sword_vs_shield').parameters.sword_power.default);
});

test('every registered parameter maps to a value that really exists in the engine data', () => {
  const { scenario, defs } = loadScenario('sword_vs_bow');
  const get = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
  for (const [name, p] of Object.entries(registry.getScenario('sword_vs_bow').parameters)) {
    const cur = p.maps_to.startsWith('overrides.') ? get(defs, p.maps_to.slice('overrides.'.length)) : get(scenario, p.maps_to);
    assert.equal(typeof cur, 'number', `${name} -> ${p.maps_to} must exist`);
    assert.equal(cur, p.default, `${name} default must equal the current engine value`);
    assert.ok(p.min <= p.default && p.default <= p.max, `${name} default inside range`);
  }
});

test('default plan reproduces the CLI scenario exactly (same battle)', () => {
  const a = loadScenario('sword_vs_bow');
  const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 31, duration: a.scenario.duration });
  assert.ok(v.ok);
  const b = registry.resolve(v.plan);
  assert.deepEqual(run(b.scenario, b.defs, 31), run(a.scenario, a.defs, 31));
});

test('parameters and arena actually change the simulation input', () => {
  const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 5, arena: 'open', duration: 45, parameters: { sword_power: 9, bow_max_volley: 3, heat_per_hit: 0.05 } });
  const r = registry.resolve(v.plan);
  assert.equal(r.scenario.arena.obstacles.some((o) => o.type === 'ledge'), false);
  assert.equal(r.scenario.duration, 45);
  assert.equal(r.scenario.heat.perHit, 0.05);
  assert.equal(r.scenario.overrides.bow.weapon.maxVolley, 3);
  assert.equal(r.scenario.overrides.sword.weapon.basePower, +(9 * 0.82).toFixed(4)); // open-arena balance
  assert.equal(r.effective.sword_power, +(9 * 0.82).toFixed(4));
});

test('validator rejects everything outside the registry, with field paths', () => {
  const bad = validateRequest({
    scenario: { scenario_id: 'sword_vs_bow', seed: -1, duration: 99, arena: 'lava', fighters: ['sword', 'dragon'],
      parameters: { mass: -5, sword_power: '9', bow_max_volley: 2.5, bow_aim_error: 1 }, code: 'x' },
    script: 'rm -rf /',
  });
  assert.equal(bad.ok, false);
  const paths = bad.errors.map((e) => e.path);
  for (const p of ['script', 'scenario.code', 'scenario.fighters', 'scenario.seed', 'scenario.duration', 'scenario.arena',
    'scenario.parameters.mass', 'scenario.parameters.sword_power', 'scenario.parameters.bow_max_volley', 'scenario.parameters.bow_aim_error']) {
    assert.ok(paths.includes(p), `expected error at ${p}; got ${paths.join(', ')}`);
  }
  assert.equal(validateRequest({ scenario: { scenario_id: 'axe_vs_shield' } }).ok, false);
  assert.equal(validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 1.5 } }).ok, false);
  assert.equal(validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 2 ** 32 } }).ok, false);
  assert.equal(validateRequest({ scenario: { scenario_id: 'sword_vs_bow', title: 'see https://x.y' } }).ok, false);
  assert.equal(validateRequest({ scenario: { scenario_id: 'sword_vs_bow' }, render: { size: '4000x4000' } }).ok, false);
  assert.equal(validateRequest(JSON.parse('{"scenario":{"scenario_id":"sword_vs_bow","__proto__":{"x":1}}}')).ok, false);
  assert.equal(validateRequest([]).ok, false);
});

test('validator fills defaults and an app-generated seed; null title is accepted', () => {
  const v = validateRequest({ scenario: { scenario_id: 'sword_vs_bow', title: null } });
  assert.ok(v.ok, JSON.stringify(v.errors));
  assert.ok(Number.isInteger(v.plan.seed) && v.plan.seed > 0);
  assert.equal(v.plan.arena, 'center_block');
  assert.equal(v.render.width, 1080);
  assert.equal(Object.keys(v.plan.parameters).length, 7);
});

test('LLM schema is strict-mode compatible and omits the seed', () => {
  const s = planJsonSchema(registry.getScenario('sword_vs_bow'), { forLlm: true });
  const walk = (node, where) => {
    if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
      assert.equal(node.additionalProperties, false, `${where}: additionalProperties false`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${where}: all properties required`);
      for (const [k, v] of Object.entries(node.properties)) walk(v, `${where}.${k}`);
    }
  };
  walk(s, '$');
  assert.equal('seed' in s.properties, false);
  assert.deepEqual(s.properties.arena.enum, registry.getScenario('sword_vs_bow').arenas);
  assert.equal(s.properties.arena.enum[0], 'center_block', 'registry order kept (default arena first)');
});

// ---------------------------------------------------------------- Groq planner (mock endpoint)
test('groq planner: structured request, app seed, retries and fallbacks', async () => {
  const cases = {
    good: { attempts: 1, strictFlags: [true] },
    'invalid-then-good': { attempts: 2, strictFlags: [true, true] },
    'strict-400': { attempts: 2, strictFlags: [true, false] },
    'rate-limit-then-good': { attempts: 2, strictFlags: [true, true] },
  };
  for (const [mode, exp] of Object.entries(cases)) {
    const m = await startMockGroq({ mode });
    try {
      const r = await generateBattlePlan({ seed: 777, groq: { apiKey: 'k', baseUrl: m.url, model: 'openai/gpt-oss-20b' } });
      assert.equal(r.plan.seed, 777, mode);
      assert.equal(r.plan.scenario_id, 'sword_vs_bow');
      assert.equal(r.attempts.length, exp.attempts, mode);
      assert.deepEqual(m.requests.map((q) => q.body.response_format.json_schema.strict), exp.strictFlags, mode);
      const b = m.requests[0].body;
      assert.equal(b.response_format.type, 'json_schema');
      assert.equal(b.model, 'openai/gpt-oss-20b');
      assert.match(b.messages[0].content, /You are NOT controlling the simulation/);
      if (mode === 'invalid-then-good') assert.match(m.requests[1].body.messages.slice(-1)[0].content, /rejected by the engine validator/);
    } finally { m.server.close(); }
  }
});

test('groq planner: a network outage (DNS/no route) is waited out without using up attempts', async () => {
  // a closed port = ECONNREFUSED, the same NETWORK class as ENOTFOUND
  const net = require('net');
  const free = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const waits = [];
  await assert.rejects(generateBattlePlan({ seed: 1, networkWaitsMs: [5, 6, 7], sleep: async (ms) => { waits.push(ms); }, groq: { apiKey: 'gsk_test', baseUrl: `http://127.0.0.1:${free}/openai/v1` } }), /Groq request failed/);
  assert.deepEqual(waits, [5, 6, 7, 1500, 3000], 'outage waits first, then the normal retry pauses');
  // the outage ends: the mock answers after the first failure
  const m = await startMockGroq({ mode: 'good' });
  let calls = 0;
  const realFetch = global.fetch;
  global.fetch = async (url, o) => { calls++; if (calls === 1) { const e = new TypeError('fetch failed'); e.cause = { code: 'ENOTFOUND' }; throw e; } return realFetch(url, o); };
  try {
    const r = await generateBattlePlan({ seed: 9, networkWaitsMs: [1], sleep: async () => {}, groq: { apiKey: 'gsk_test', baseUrl: m.url, model: 'openai/gpt-oss-20b' } });
    assert.equal(r.plan.seed, 9);
    assert.equal(r.attempts.filter((a) => a.ok).length, 1);
    assert.match(r.attempts[0].error, /ENOTFOUND/);
  } finally { global.fetch = realFetch; m.server.close(); }
});

test('groq planner: garbage output, invalid output and a missing key fail cleanly', async () => {
  for (const mode of ['garbage', 'invalid-always']) {
    const m = await startMockGroq({ mode });
    try {
      await assert.rejects(generateBattlePlan({ seed: 1, groq: { apiKey: 'k', baseUrl: m.url } }), /did not produce a valid plan after 3 attempts/);
    } finally { m.server.close(); }
  }
  await assert.rejects(generateBattlePlan({ seed: 1, groq: { apiKey: '' } }), /GROQ_API_KEY is not set/);
});

test('groq planner: arenas of the latest uploads are not offered; channel arena counts steer the choice', async () => {
  const { withoutArenas } = require('../integrations/groq/planner');
  const spec = registry.getScenario('sword_vs_bow');
  assert.deepEqual(withoutArenas(spec, ['center_block', 'open']).arenas, spec.arenas.filter((a) => !['center_block', 'open'].includes(a)));
  assert.equal(withoutArenas(spec, spec.arenas), spec, 'never leaves an empty choice');
  assert.equal(withoutArenas(spec, []), spec);
  // allowed: the mock answers center_block, which is fine when only bounce_pads is avoided
  let m = await startMockGroq({ mode: 'good' });
  try {
    const r = await generateBattlePlan({ seed: 5, avoidArenas: ['bounce_pads'], arenaUsage: { center_block: 6, bounce_pads: 4 }, groq: { apiKey: 'gsk_test', baseUrl: m.url, model: 'openai/gpt-oss-20b' } });
    assert.equal(r.plan.arena, 'center_block');
    const b = m.requests[0].body;
    assert.ok(!b.response_format.json_schema.schema.properties.arena.enum.includes('bounce_pads'), 'avoided arena not in the enum');
    assert.match(b.messages[1].content, /Arenas already published on the channel.*ice_rink: 0.*center_block: 6/);
    assert.doesNotMatch(b.messages[0].content, /- bounce_pads:/, 'avoided arena not described as a choice');
  } finally { m.server.close(); }
  // not allowed: the mock keeps answering center_block (the latest upload's arena) -> rejected every time
  m = await startMockGroq({ mode: 'good' });
  try {
    await assert.rejects(generateBattlePlan({ seed: 5, avoidArenas: ['center_block'], groq: { apiKey: 'gsk_test', baseUrl: m.url, model: 'openai/gpt-oss-20b' } }), /did not produce a valid plan/);
    assert.match(m.requests[1].body.messages.slice(-1)[0].content, /used by the latest upload/);
  } finally { m.server.close(); }
});

test('planner request for n8n uses the same prompt + schema', () => {
  const r = buildPlannerRequest({ model: 'openai/gpt-oss-20b', history: [{ arena: 'open', parameters: { sword_power: 9 }, winner: 'bow' }] });
  assert.equal(r.response_format.json_schema.strict, true);
  assert.match(r.messages[1].content, /arena open/);
  assert.equal('seed' in r.response_format.json_schema.schema.properties, false);
});

// ---------------------------------------------------------------- QA gate
test('QA gate fails a battle without interaction and a mismatched video', () => {
  const spec = registry.getScenario('sword_vs_bow');
  const plan = { fighters: ['sword', 'bow'] };
  const base = { plan, spec, render: { width: 720, height: 1280, fps: 60, audio: true }, totalFrames: 600, divergence: null, fightStart: 0.6 };
  const summary = { frames: 599, duration: 10, koTime: null, decision: 'time', combatants: [{ name: 'sword', hitsLanded: 0, damageDealt: 0 }, { name: 'bow', hitsLanded: 0, damageDealt: 0 }] };
  const validation = { problems: [], info: { width: 1080, height: 1920, fps: 30, frames: 300, duration: 10, audio: { codec: 'aac' } }, frameStats: [{}] };
  const q = runQa(Object.assign({ summary, events: [], validation }, base));
  assert.equal(q.passed, false);
  const failed = q.checks.filter((c) => !c.pass).map((c) => c.name);
  for (const n of ['dimensions', 'fps', 'frame count', 'meaningful interaction']) assert.ok(failed.includes(n), n);
});

// ---------------------------------------------------------------- job store
test('job store: in-flight jobs are marked failed after an engine restart', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([{ job_id: 'battle_x', status: 'rendering', plan: { scenario_id: 'sword_vs_bow', seed: 1 }, dir }]));
  const s = createJobStore({ outputDir: dir });
  assert.equal(s.get('battle_x').status, 'failed');
  assert.match(s.get('battle_x').error, /restarted/);
  assert.equal(s.findDuplicate({ scenario_id: 'sword_vs_bow', seed: 1 }), null); // failed jobs may be retried
});

// ---------------------------------------------------------------- HTTP API
async function withServer(fn, opts = {}) {
  const outputDir = tmp();
  const { server } = createServer(Object.assign({ outputDir, apiKey: KEY, quiet: true, youtubeUploadEnabled: false, youtubeVisibility: 'private', instagramUploadEnabled: false, instagramUserId: '', instagramAccessToken: '' }, opts)); // independent of the real .env switches
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, key = KEY) => {
    const res = await fetch(base + p, { method, headers: Object.assign({}, body !== undefined ? { 'Content-Type': 'application/json' } : {}, key ? { Authorization: `Bearer ${key}` } : {}), body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
    const t = await res.text();
    let j; try { j = JSON.parse(t); } catch (_) { j = t; }
    return { status: res.status, body: j, headers: res.headers };
  };
  try { await fn({ call, outputDir }); } finally { await new Promise((ok) => server.close(ok)); }
}

test('API: capability endpoints, auth, validation errors, routing', async () => {
  await withServer(async ({ call }) => {
    const h = await call('GET', '/health');
    assert.equal(h.status, 200);
    assert.equal(h.body.status, 'ok');
    assert.equal(h.body.engine, 'physics-battle-factory');
    assert.equal(h.body.ffmpeg, true);
    assert.equal(h.body.physics, true);
    assert.equal(h.body.youtube_upload_enabled, false);
    const scenAll = (await call('GET', '/scenarios')).body.scenarios;
    const scen = scenAll.filter((s) => !s.exhibition_only).map((s) => s.scenario_id);
    assert.ok(scen.includes('sword_vs_bow') && scen.length === 6, scen.join(','));
    assert.equal(scenAll.length, registry.listScenarios().length);
    assert.equal((await call('GET', '/objects')).status, 200);
    assert.deepEqual((await call('GET', '/arenas')).body.arenas.map((a) => a.arena_id).sort(), registry.listArenas().map((a) => a.arena_id).sort());
    assert.equal((await call('GET', '/arenas')).body.arenas.length, fs.readdirSync(path.join(ROOT, 'registry', 'arenas')).filter((f) => f.endsWith('.json')).length);
    assert.equal((await call('GET', '/schema/sword_vs_bow')).body.additionalProperties, false);
    const pr = await call('GET', '/planner/groq-request');
    assert.equal(pr.status, 200);
    assert.ok(Number.isInteger(pr.body.seed));
    assert.equal(pr.body.groq_request.response_format.type, 'json_schema');
    assert.equal(JSON.stringify(pr.body).includes(KEY), false);

    const ok = { scenario: { scenario_id: 'sword_vs_bow', seed: 3 } };
    assert.equal((await call('POST', '/generate', ok, null)).status, 401);
    assert.equal((await call('POST', '/generate', ok, 'wrong')).status, 401);
    assert.equal((await call('POST', '/generate', '{oops')).status, 400);
    const inv = await call('POST', '/generate', { scenario: { scenario_id: 'sword_vs_bow', arena: 'lava', parameters: { mass: -1 } } });
    assert.equal(inv.status, 422);
    assert.ok(inv.body.details.some((d) => d.path === 'scenario.arena'));
    assert.ok(inv.body.details.some((d) => d.path === 'scenario.parameters.mass'));
    const dry = await call('POST', '/validate', ok);
    assert.equal(dry.status, 200);
    assert.equal(dry.body.valid, true);
    assert.equal((await call('GET', '/jobs/nope')).status, 404);
    assert.equal((await call('GET', '/result/nope')).status, 404);
    assert.equal((await call('GET', '/nope')).status, 404);
  });
});

test('API: job creation is refused when no ENGINE_API_KEY is configured', async () => {
  await withServer(async ({ call }) => {
    const r = await call('POST', '/generate', { scenario: { scenario_id: 'sword_vs_bow' } }, 'anything');
    assert.equal(r.status, 503);
    assert.match(r.body.error, /ENGINE_API_KEY is not configured/);
  }, { apiKey: '' });
});

test('API: POST /generate returns immediately, job runs to a QA-passed MP4 with all artifacts', async () => {
  await withServer(async ({ call, outputDir }) => {
    const t0 = Date.now();
    const r = await call('POST', '/generate', { scenario: { scenario_id: 'sword_vs_bow', seed: 31, duration: 55 }, render: { size: '720x1280' }, source: 'test' });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.ok(Date.now() - t0 < 2000, 'returns without waiting for the render');
    assert.equal(r.body.status, 'queued');
    const id = r.body.job_id;
    assert.match(id, /^battle_\d{8}_31$/);
    // duplicate prevention while in flight
    assert.equal((await call('POST', '/generate', { scenario: { scenario_id: 'sword_vs_bow', seed: 31 } })).status, 409);
    const seen = new Set();
    let j;
    for (let i = 0; i < 600; i++) {
      j = (await call('GET', `/jobs/${id}`)).body;
      seen.add(j.status);
      if (j.status === 'complete' || j.status === 'failed') break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    assert.equal(j.status, 'complete', JSON.stringify(j));
    assert.ok(seen.has('rendering'), `saw states ${[...seen].join(',')}`);
    const dir = path.dirname(j.video_abs_path);
    assert.equal(path.basename(path.dirname(dir)), j.created_at.slice(0, 10)); // output/YYYY-MM-DD/job_id/
    for (const f of ['battle.json', 'video.mp4', 'thumbnail.png', 'metadata.json', 'result.json', 'qa.json', 'logs/job.log']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const res = (await call('GET', `/result/${id}`)).body;
    assert.equal(res.qa.passed, true);
    assert.equal(res.result.seed, 31);
    assert.equal(res.result.winner, 'sword'); // from the simulation (seed 31 showcase)
    assert.equal(res.result.sword_hp, 6);
    assert.equal(res.metadata.privacy_status, 'private');
    assert.doesNotMatch(res.metadata.title + res.metadata.description, /sword wins|bow wins/i);
    const log = fs.readFileSync(path.join(dir, 'logs', 'job.log'), 'utf8');
    for (const s of ['job created', 'simulation started', 'simulation complete', 'rendering complete', 'encoding complete', 'QA passed']) assert.ok(log.includes(s), s);
    const hist = fs.readFileSync(path.join(outputDir, 'history.jsonl'), 'utf8');
    assert.match(hist, /"event":"completed".*"seed":31/);
    const vid = await call('GET', `/jobs/${id}/video`);
    assert.equal(vid.status, 200);
    assert.equal(vid.headers.get('content-type'), 'video/mp4');
    assert.equal(Number(vid.headers.get('content-length')), fs.statSync(j.video_abs_path).size);
  });
});

// ---------------------------------------------------------------- n8n workflows
test('n8n workflows: importable structure, no secrets, upload disabled + private', () => {
  const dir = path.join(ROOT, 'n8n');
  const files = ['phase1_manual_test.json', 'phase2_scheduled.json', 'phase3_youtube_private.json'];
  for (const f of files) {
    const txt = fs.readFileSync(path.join(dir, f), 'utf8');
    const w = JSON.parse(txt);
    assert.ok(w.id && w.name && Array.isArray(w.nodes) && w.connections, f);
    assert.equal(w.active, false, `${f} imported inactive`);
    const names = new Set(w.nodes.map((n) => n.name));
    assert.equal(names.size, w.nodes.length, `${f}: unique node names`);
    for (const [from, c] of Object.entries(w.connections)) {
      assert.ok(names.has(from), `${f}: ${from}`);
      for (const out of c.main) for (const l of out) assert.ok(names.has(l.node), `${f}: ${from} -> ${l.node}`);
    }
    assert.doesNotMatch(txt, /gsk_[A-Za-z0-9]{10,}|Bearer [A-Za-z0-9]{16,}/, `${f}: no secrets`);
    // Nothing can reach "create job" without passing validation first.
    assert.equal(w.connections['Check validation'].main[0][0].node, 'Engine: create job');
  }
  const p3 = JSON.parse(fs.readFileSync(path.join(dir, files[2]), 'utf8'));
  const yt = p3.nodes.find((n) => n.type === 'n8n-nodes-base.youTube');
  assert.equal(yt.disabled, true);
  assert.equal(yt.parameters.options.privacyStatus, 'private');
  assert.match(p3.nodes.find((n) => n.name === 'Config').parameters.jsCode, /youtube_upload_enabled: false/);
  for (const f of files.slice(0, 2)) assert.equal(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).nodes.some((n) => /youTube/i.test(n.type)), false);
});

test('.env is ignored by git and .env.example contains no values for secrets', () => {
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gi, /^\.env$/m);
  const ex = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  for (const k of ['GROQ_API_KEY', 'ENGINE_API_KEY']) assert.match(ex, new RegExp(`^${k}=$`, 'm'));
  assert.match(ex, /^YOUTUBE_UPLOAD_ENABLED=false$/m);
});

test('CLI: `simulate` is unchanged and a job battle.json validates for `generate --plan` (reproduction)', () => {
  const { spawnSync } = require('child_process');
  const env = Object.assign({}, process.env, { GROQ_API_KEY: '', ENGINE_API_KEY: '', PBS_ENV_FILE: path.join(tmp(), 'none') });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'main.js'), 'simulate', '--scenario', 'sword_vs_bow', '--seed', '12345'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  // Same battle as ever (KO at 48.5 s of fight time). The video now opens cold: it starts
  // on the frame before the launch, skipping the 0.6 s intro hang, so the KO lands at 47.9 s.
  assert.match(r.stdout, /BOW WINS \(KO\) at 47\.9s — sword 0hp vs bow 37hp/);
  // battle.json as written by the job store ({job_id, plan, render, ...}) is accepted by the validator CLI
  const dir = tmp();
  const bj = path.join(dir, 'battle.json');
  fs.writeFileSync(bj, JSON.stringify({ job_id: 'battle_x', plan: { scenario_id: 'sword_vs_bow', seed: 9, arena: 'open', duration: 45, parameters: { sword_power: 8 } }, render: { size: '720x1280' } }));
  const v = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'engine-cli.js'), 'validate', bj], { encoding: 'utf8', env });
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /"arena": "open"/);
});
