'use strict';
// WS8 challenge mode (engine/challenge.js, service/challenge.js, registry/challenges/*.json) and the
// community pick admin input (service/challenge_community.js): definitions validate, runs are
// deterministic, targets are real physics bodies, target damage comes only from weapon collisions,
// the end rules follow from the events, the outputs + QA record, CLI user errors, and pick validation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Matter = require('matter-js');
const { createBattle, runHeadless, EV } = require('../engine/battle');
const Challenge = require('../engine/challenge');
const CR = require('../engine/challenge_render');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const C = require('../service/challenge');
const P = require('../service/challenge_community');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');

const ROOT = path.join(__dirname, '..');
const IDS = ['break_10_structures', 'champion_vs_s1_best', 'damage_1000_60s', 'survive_hazards'];
const plan = (id, o = {}) => C.buildPlan(C.getChallenge(id), Object.assign({ date: '2026-12-12' }, o));
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-ws8-'));

test('challenge definitions: all four registered, valid, ids match files', () => {
  const all = C.listChallenges();
  assert.deepEqual(all.map((d) => d.challenge_id), IDS);
  for (const d of all) {
    assert.deepEqual(C.validateDefinition(d), [], d.challenge_id);
    for (const k of ['objective', 'rules', 'seed', 'weapon', 'arena', 'limit_s']) assert.ok(d[k] != null, `${d.challenge_id}.${k}`);
  }
  const ch = C.getChallenge('champion_vs_s1_best');
  for (const w of ch.allowed_weapons) assert.ok(ch.records[w].value > 0 && /battle_2026/.test(ch.records[w].source), w);
});

test('validateDef: field-named errors for bad definitions', () => {
  const good = JSON.parse(JSON.stringify(C.getChallenge('damage_1000_60s')));
  assert.deepEqual(Challenge.validateDef(good), []);
  const bad = Object.assign({}, good, { type: 'race', limit_s: 500, target: { hp: 999 }, ui: { header_right: 'x', hook: 'way too long a hook line?' } });
  const errs = Challenge.validateDef(bad).join('\n');
  for (const f of ['type:', 'limit_s:', 'ui.header_right:', 'ui.hook:']) assert.ok(errs.includes(f), `${f} in\n${errs}`);
  assert.match(Challenge.validateDef(Object.assign({}, good, { target: { hp: 999, x: 0.6 } })).join(), /target\.hp: must equal goal/);
  const surv = JSON.parse(JSON.stringify(C.getChallenge('survive_hazards')));
  surv.hazards.spikes.damage = 50;
  assert.match(Challenge.validateDef(surv).join(), /hazards\.spikes\.damage: must be in \[1, 10\]/);
  const ko = JSON.parse(JSON.stringify(C.getChallenge('champion_vs_s1_best')));
  delete ko.records.bow;
  assert.match(Challenge.validateDef(ko).join(), /records\.bow\.value/);
  const ph = JSON.parse(JSON.stringify(good)); ph.target.physics = { density: 1 };
  assert.match(Challenge.validateDef(ph).join(), /target\.physics\.density/);
});

test('buildPlan: user overrides are checked with field-named errors; packaging is pre-fight only', () => {
  assert.throws(() => plan('damage_1000_60s', { weapon: 'axe' }), /^Error: weapon: axe is not allowed/);
  assert.throws(() => plan('damage_1000_60s', { arena: 'moon' }), /arena: moon is not allowed/);
  assert.throws(() => plan('damage_1000_60s', { seed: -1 }), /seed: must be/);
  assert.throws(() => plan('damage_1000_60s', { date: '05-12-2026' }), /date: must be YYYY-MM-DD/);
  const p = plan('champion_vs_s1_best');
  assert.equal(p.weapon, 'hammer');
  assert.equal(p.record.value, 21.18);
  assert.equal(p.ui.hook, 'CAN HAMMER|BEAT 21.2 S?');
  assert.match(p.packaging.title, /Hammer beat its Season 1 best of 21\.2 s\?/);
  for (const id of IDS) {
    const t = `${plan(id).packaging.title}\n${plan(id).packaging.description}`.toLowerCase();
    for (const w of C.SPOILERS) assert.ok(!t.includes(w), `${id}: ${w}`);
  }
});

test('determinism: same plan, same [summary, events]; another seed differs', () => {
  for (const id of IDS) {
    const a = C.simulate(plan(id)), b = C.simulate(plan(id));
    assert.equal(a.hash, b.hash, id);
    assert.notEqual(C.simulate(plan(id, { seed: 99 })).hash, a.hash, id);
  }
});

test('the dummy is a real dynamic physics body and only weapon collisions damage it', () => {
  const r = C.simulate(plan('damage_1000_60s'));
  const st = r.battle.state, [weapon, dummy] = st.combatants;
  assert.equal(dummy.name, 'dummy');
  assert.equal(dummy.body.isStatic, false);
  assert.ok(dummy.body.mass > 0 && dummy.body.inertia > 0);
  assert.ok(Matter.Composite.allBodies(st.engine.world).includes(dummy.body), 'dummy body is in the Matter world');
  assert.deepEqual(dummy.body.parts.slice(1).map((p) => p.label), ['hub', 'torso', 'base', 'ballast']);
  assert.ok(r.challenge.target.moved_px > 1, `moved ${r.challenge.target.moved_px}`);
  const hits = st.events.filter((e) => (e.type === EV.HIT || e.type === EV.CRITICAL_HIT) && e.target === 'dummy');
  assert.ok(hits.length > 10);
  for (const e of hits) { assert.equal(e.attacker, weapon.name); assert.ok(['melee', 'projectile'].includes(e.source)); assert.ok(e.speed > 0 && e.factor > 0); }
  const sum = hits.reduce((s, e) => s + e.amount, 0);
  assert.equal(sum, dummy.damageTaken);
  assert.equal(dummy.maxHp - dummy.hp, sum, 'every lost HP point is a collision hit');
  assert.equal(r.challenge.damage, sum);
  assert.equal(st.events.filter((e) => e.type === EV.HAZARD_HIT && e.target === 'dummy').length, 0);
});

test('the dummy rights itself (ballasted dome): tilted at the release, upright within a few seconds', () => {
  const { scenario, defs } = C.resolvePlan(plan('damage_1000_60s', { arena: 'open', weapon: 'sword' }));
  defs.sword = Object.assign({}, defs.sword, { weapon: Object.assign({}, defs.sword.weapon, { hop: null }), nav: null }); // a passive weapon (probe)
  const b = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 1, fps: 60 });
  const d = b.state.combatants[1];
  Matter.Body.setPosition(b.state.combatants[0].body, { x: 150, y: 420 });
  Matter.Body.setAngle(d.body, 0.9);
  for (let f = 0; f < 60 * 6; f++) b.step();
  assert.ok(Math.abs(d.body.angle) < 0.3, `angle ${d.body.angle}`);
});

test('damage challenge: complete exactly when the dummy (HP = goal) is knocked out before the limit', () => {
  let seen = { complete: 0, failed: 0 };
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const r = C.simulate(plan('damage_1000_60s', { seed }));
    const ch = r.challenge, ko = r.battle.state.events.find((e) => e.type === EV.DEFEATED);
    assert.equal(ch.success, !!ko && ch.damage === 1000, `seed ${seed}`);
    if (ch.success) assert.ok(ch.end_s < 60); else assert.equal(ch.end_s, 60);
    seen[ch.status] += 1;
  }
  assert.ok(seen.complete > 0 && seen.failed > 0, JSON.stringify(seen));
});

test('break challenge: ten real crate bodies, broken ones leave the world, the weapon retargets', () => {
  const r = C.simulate(plan('break_10_structures'));
  const st = r.battle.state, crates = st.combatants.filter((c) => c.side === 'right');
  assert.equal(crates.length, 10);
  assert.ok(crates.every((c) => !c.body.isStatic && c.body.mass > 0 && c.obj.name === 'crate'));
  const breaks = st.events.filter((e) => e.type === 'CHALLENGE' && e.kind === 'break');
  assert.equal(breaks.length, r.challenge.broken);
  const world = Matter.Composite.allBodies(st.engine.world);
  for (const c of crates) assert.equal(world.includes(c.body), !c.removed, c.name);
  assert.equal(crates.filter((c) => c.removed).length, r.challenge.broken);
  assert.ok(r.challenge.broken >= 2);
  for (const c of crates) assert.ok(c.damageTaken <= c.maxHp);
  if (!r.challenge.success) assert.ok(st.combatants[0].enemy.alive, 'targets an unbroken crate');
});

test('survive challenge: spike stages warn before they rise, only the weapon is hurt, end rule', () => {
  const r = C.simulate(plan('survive_hazards'));
  const st = r.battle.state, ev = st.events, def = C.getChallenge('survive_hazards');
  const stages = ev.filter((e) => e.type === 'CHALLENGE' && e.kind === 'stage');
  assert.deepEqual(stages.map((e) => e.stage), [1, 2, 3].slice(0, stages.length));
  stages.forEach((e, i) => assert.ok(Math.abs(e.fightT - (def.hazards.stages[i].at - def.hazards.warn)) < 0.05, `stage ${i + 1} warns at ${e.fightT}`));
  const sh = ev.filter((e) => e.type === EV.HAZARD_HIT);
  assert.ok(sh.length > 0 && sh.every((e) => e.target === 'shield' && e.amount <= def.hazards.spikes.max_damage));
  const first = st.fightStart + def.hazards.stages[0].at - def.hazards.warn + def.hazards.warn;
  assert.ok(sh.every((e) => e.t >= first - 0.02), 'no spike damage before the first rise');
  const ch = r.challenge;
  assert.equal(ch.success, ch.weapon_hp > 0);
  assert.equal(ch.hazards.spike_hits, sh.length);
});

test('ko_time challenge: complete iff the KO is faster than the weapon\'s own Season 1 best', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const r = C.simulate(plan('champion_vs_s1_best', { seed }));
    const ko = r.battle.state.events.find((e) => e.type === EV.DEFEATED && e.target === 'dummy');
    const t = ko ? (ko.frame - r.battle.state.countdown.releaseFrame) / 60 : null;
    assert.equal(r.challenge.success, t != null && t < 21.18, `seed ${seed}: ko ${t}`);
    if (ko) assert.ok(Math.abs(r.challenge.end_s - t) < 0.02);
  }
});

test('a battle without scenario.challenge builds nothing extra (old content path untouched)', () => {
  const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'open' });
  const { scenario, defs } = registry.resolve(v.plan);
  const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 4, fps: 60 });
  assert.equal(b.state.challenge, undefined);
  assert.equal(b.summary().challenge, undefined);
  assert.equal(b.state.combatants.length, 2);
  assert.ok(!b.state.events.some((e) => e.type === 'CHALLENGE'));
  assert.equal(objects.dummy, undefined, 'challenge targets are not registered fighters');
});

test('runChallenge (no video) writes plan.json + result.json with a passing QA record; best recorded', async () => {
  const dir = tmpDir();
  try {
    const p1 = plan('break_10_structures', { date: '2026-12-19' });
    const r1 = await C.runChallenge(p1, { video: false, outRoot: dir });
    const out1 = path.join(dir, 'break_10_structures', '2026-12-19');
    assert.equal(r1.outDir, out1);
    const res = JSON.parse(fs.readFileSync(path.join(out1, 'result.json'), 'utf8'));
    assert.ok(fs.existsSync(path.join(out1, 'plan.json')));
    assert.equal(res.qa.passed, true, JSON.stringify(res.qa.checks.filter((c) => !c.ok)));
    for (const id of ['definition_valid', 'deterministic', 'target_dynamic', 'target_moved', 'collision_damage_only', 'outcome_from_events', 'ended', 'packaging_pre_fight_only']) assert.ok(res.qa.checks.find((c) => c.id === id && c.ok), id);
    assert.equal(res.best_recorded, null);
    assert.equal(res.official, false);
    const r2 = await C.runChallenge(plan('break_10_structures', { date: '2026-12-20', seed: 3 }), { video: false, outRoot: dir });
    assert.equal(r2.result.best_recorded.date, '2026-12-19');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('challenge HUD models (pure): counter, bar fraction, clocks', () => {
  assert.deepEqual(CR.hudModel({ type: 'damage', progress: 250, goal: 1000 }), { count: '250/1000', unit: 'DAMAGE', frac: 0.25 });
  assert.equal(CR.hudModel({ type: 'break', progress: 3, goal: 10 }).unit, 'CRATES');
  assert.equal(CR.hudModel({ type: 'survive', progress: 40, maxHp: 100, stage: 2, stages: 3 }).unit, 'STAGE 2/3');
  assert.equal(CR.clockText(60), '1:00'); assert.equal(CR.clockText(59.2), '1:00'); assert.equal(CR.clockText(0), '0:00');
  assert.deepEqual(CR.clockModel({ type: 'damage', limit: 60, fightT: 12.5, endT: null }), { main: '0:48', sub: null });
  assert.deepEqual(CR.clockModel({ type: 'ko_time', record: 21.18, fightT: 12.47, endT: null }), { main: '12.4', sub: 'BEST 21.2' });
  // HUD sits between the header and the on-screen board (never over the action), below the platforms' top
  // overlay zone; the header (sized per video by engine/overlay.js topLayout) sits above it.
  const OV = require('../engine/overlay'), objects = require('../engine/objects');
  const BA = OV.screenLayout(LAYOUT).arena;
  const g = CR.hudGeom(BA, { type: 'ko_time', progress: 0, goal: 1, record: 21.18, fightT: 1, endT: null });
  for (const [k, b] of Object.entries(g)) {
    assert.ok(b.y0 >= LAYOUT.safe.top, `${k} below the top overlay zone`);
    assert.ok(b.y1 < BA.y, `${k} above the board`);
  }
  for (const w of ['sword', 'hammer', 'bow', 'shield', 'flail', 'spear']) {
    const TL = OV.topLayout(LAYOUT, [objects[w].icon || objects[w]], CR.hudTopOf(BA));
    assert.ok(TL.top >= LAYOUT.safe.top, `${w}: header clear of the top overlay zone`);
    assert.ok(TL.bottom <= CR.hudTopOf(BA), `${w}: header above the HUD`);
  }
});

function cli(args) { return spawnSync(process.execPath, [path.join(ROOT, 'main.js'), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 }); }

test('CLI: user errors print ERROR and exit 2; list and sweep work', () => {
  for (const args of [
    ['challenge', 'run', '--challenge', 'nope'],
    ['challenge', 'run'],
    ['challenge', 'run', '--challenge', 'damage_1000_60s', '--weapon', 'axe', '--no-video'],
    ['challenge', 'run', '--challenge', 'damage_1000_60s', '--size', '100x100', '--no-video'],
    ['challenge', 'sweep', '--challenge', 'damage_1000_60s', '--count', 'x'],
    ['challenge', 'fly'],
    ['community-pick', '--date', '2026-12-02', '--scenario', 'sword_vs_bow', '--arena', 'moon', '--votes-note', 'x'],
  ]) {
    const r = cli(args);
    assert.equal(r.status, 2, `${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /^ERROR: /, args.join(' '));
    assert.ok(!/\n\s+at /.test(r.stderr), 'no stack trace');
  }
  const l = cli(['challenge', 'list']);
  assert.equal(l.status, 0);
  for (const id of IDS) assert.ok(l.stdout.includes(id));
  const s = cli(['challenge', 'sweep', '--challenge', 'champion_vs_s1_best', '--count', '3']);
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /Sweeping\.\.\. 100%/);
  assert.match(s.stdout, /Success \d\/3/);
});

test('community pick: validatePlan-backed, field-named errors, written atomically, never overwritten silently', () => {
  const ok = P.validatePick({ date: '2026-12-23', scenario_id: 'sword_vs_bow', arena: 'open', abilities: { fighter_a: ['flame_slash'], fighter_b: ['piercing_arrow'] }, votes_note: 'poll: 41 votes' });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(Object.keys(ok.pick), ['scenario_id', 'arena', 'abilities', 'votes_note']);
  const paths = (i, o) => P.validatePick(i, o).errors.map((e) => e.path);
  assert.deepEqual(paths({ date: '2026-12-24', scenario_id: 'sword_vs_bow', votes_note: 'x' }), ['community_pick.date']);
  assert.deepEqual(paths({ date: '2026-12-23', scenario_id: 'sword_vs_bow', arena: 'moon', votes_note: 'x' }), ['community_pick.arena']);
  assert.deepEqual(paths({ date: '2026-12-23', scenario_id: 'sword_vs_bow', abilities: { fighter_a: ['piercing_arrow'] }, votes_note: 'x' }).length, 1);
  assert.match(paths({ date: '2026-12-23', scenario_id: 'sword_vs_bow', abilities: { fighter_a: ['piercing_arrow'] }, votes_note: 'x' })[0], /^community_pick\.abilities/);
  assert.deepEqual(paths({ date: '2026-12-23', scenario_id: 'sword_vs_bow' }), ['community_pick.votes_note']);
  assert.deepEqual(paths({ date: '2026-12-23', scenario_id: 'sword_vs_bow', votes_note: 'x'.repeat(301) }), ['community_pick.votes_note']);
  assert.deepEqual(paths({ date: '2026-12-23', scenario_id: 'nope', votes_note: 'x' }), ['community_pick.scenario_id']);
  assert.deepEqual(paths({ date: '2026-12-23', scenario_id: 'flail_vs_bow', votes_note: 'x' }), ['community_pick.allow_new_fighters']);
  assert.equal(P.validatePick({ date: '2026-12-23', scenario_id: 'flail_vs_bow', allow_new_fighters: true, votes_note: 'x' }).ok, true);
  // the sample file validates (date aside) and is never a dated input
  const ex = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'community_pick', 'example.json'), 'utf8'));
  assert.equal(P.validatePick(Object.assign({ date: '2026-12-23' }, ex)).ok, true);
  const dir = tmpDir();
  try {
    const input = { date: '2026-12-16', scenario_id: 'hammer_vs_shield', votes_note: 'story poll 52 votes' };
    const { file } = P.writePick(input, { dir });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.scenario_id, 'hammer_vs_shield');
    assert.ok(saved.entered_at);
    assert.throws(() => P.writePick(input, { dir }), /already exists/);
    P.writePick(Object.assign({}, input, { arena: 'open' }), { dir, force: true });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arena, 'open');
    assert.deepEqual(fs.readdirSync(dir), ['2026-12-16.json']);
    // what core's planner then runs on it (service/server.js readCommunityPick)
    const pick = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(validatePlan({ scenario_id: pick.scenario_id, arena: pick.arena, abilities: pick.abilities || undefined, seed: 1 }, { prefix: 'community_pick' }).ok, true);
    assert.throws(() => P.writePick({ date: '2026-12-23', scenario_id: 'sword_vs_bow', arena: 'moon', votes_note: 'x' }, { dir }), /community_pick\.arena/);
    assert.ok(!fs.existsSync(path.join(dir, '2026-12-23.json')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('challenge as an engine job: plan.challenge is validated, metadata is pre-fight only', () => {
  const CJ = require('../service/challenge_job');
  const ok = validatePlan({ scenario_id: 'shield_vs_bow', arena: 'ice_rink', seed: 9, challenge: { id: 'damage_1000_60s', weapon: 'bow', date: '2026-12-19' } }, { fillSeed: false });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.plan.challenge, { id: 'damage_1000_60s', weapon: 'bow', date: '2026-12-19' });
  const bad = (o) => validatePlan(Object.assign({ scenario_id: 'shield_vs_bow', arena: 'ice_rink', seed: 9 }, o), { fillSeed: false }).errors.map((e) => e.path);
  assert.deepEqual(bad({ challenge: { id: 'nope', weapon: 'bow', date: '2026-12-19' } }), ['scenario.challenge.id']);
  assert.deepEqual(bad({ challenge: { id: 'damage_1000_60s', weapon: 'bow', date: '12-12' } }), ['scenario.challenge.date']);
  assert.deepEqual(bad({ arena: 'spike_pit', challenge: { id: 'damage_1000_60s', weapon: 'bow', date: '2026-12-19' } }), ['scenario.arena']);
  assert.deepEqual(bad({ scenario_id: 'sword_vs_bow', challenge: { id: 'damage_1000_60s', weapon: 'bow', date: '2026-12-19' } }), ['scenario.scenario_id']);
  assert.ok(bad({ challenge: { id: 'damage_1000_60s', weapon: 'bow', date: '2026-12-19' }, abilities: { fighter_a: ['flame_slash'] } }).length >= 1);
  // a plan without the field is unchanged (battles hash identically)
  assert.equal('challenge' in validatePlan({ scenario_id: 'shield_vs_bow', seed: 9 }).plan, false);
  const C = require('../service/challenge');
  const cplan = C.buildPlan(C.getChallenge('damage_1000_60s'), { weapon: 'bow', arena: 'ice_rink', seed: 9, date: '2026-12-19' });
  const meta = CJ.challengeMetadata(cplan, { jobId: 'battle_x', createdAt: '2026-12-19T06:30:00.000Z' });
  assert.ok(meta.title && meta.title.length <= 95);
  const text = `${meta.title}\n${meta.description}\n${meta.instagram.caption}`.toLowerCase();
  for (const w of C.SPOILERS) assert.equal(text.includes(w), false, `spoiler/overclaim "${w}"`);
  assert.equal(meta.category_id, '24'); assert.deepEqual(meta.localizations, {});
});
