'use strict';
// WS6 timed arena event `rising_spikes` (engine/arena_events.js, registry/events/rising_spikes.json):
// registry + plan validation, the pure schedule, the mirror-pair geometry, a real battle (warning
// before every rise, kinematic spike bodies, capped / credited event damage, determinism), the QA
// checks, and that a plan without arena_event never builds anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const AE = require('../engine/arena_events');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { runQa } = require('../service/qa');

const DEF = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'registry', 'events', 'rising_spikes.json'), 'utf8'));
const plan = (o) => validatePlan(Object.assign({ scenario_id: 'sword_vs_shield', seed: 3, arena: 'open', ruleset: 's2', arena_event: 'rising_spikes' }, o));
function battle(o, onFrame) {
  const v = plan(o);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const { scenario, defs } = registry.resolve(v.plan);
  const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: v.plan.seed, fps: 60 }, onFrame);
  return { v, b, sm: b.summary(), ev: b.state.events };
}
const evHash = (events) => crypto.createHash('sha1').update(JSON.stringify(events.map((e) => [e.type, e.frame, e.amount, e.target, e.phase]))).digest('hex');

test('registry event definition is valid; bad definitions are refused', () => {
  assert.deepEqual(AE.validateEventDef(DEF), []);
  assert.ok(registry.getEvent('rising_spikes'));
  const bad = JSON.parse(JSON.stringify(DEF));
  bad.schedule.warn = 0.1; bad.spikes.hazard.max_damage = 40; bad.arenas.push('nowhere');
  const errs = AE.validateEventDef(bad);
  assert.ok(errs.some((e) => /schedule.warn/.test(e)));
  assert.ok(errs.some((e) => /max_damage/.test(e)));
  assert.ok(errs.some((e) => /zones.nowhere/.test(e)));
  for (const a of ['spike_pit', 'pendulum', 'ice_rink', 'bounce_pads']) assert.ok(!DEF.arenas.includes(a), a);
});

test('plan.arena_event: validated, s2 only, allowed arenas only, absent = no field', () => {
  assert.equal(plan({}).plan.arena_event, 'rising_spikes');
  assert.ok(!('arena_event' in validatePlan({ scenario_id: 'sword_vs_shield', seed: 3, arena: 'open', ruleset: 's2' }).plan));
  assert.ok(!('arena_event' in plan({ arena_event: null }).plan));
  for (const [o, re] of [[{ arena: 'spike_pit' }, /not allowed in arena spike_pit/], [{ ruleset: 's1' }, /needs ruleset/], [{ arena_event: 'lava' }, /unknown arena event/], [{ arena_event: 3 }, /unknown arena event/]]) {
    const v = plan(o);
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.path.endsWith('arena_event') && re.test(e.message)), JSON.stringify(v.errors));
  }
});

test('schedule is a pure function of the fight clock', () => {
  const S = DEF.schedule, f = 10;
  assert.equal(AE.phaseAt(S, f, 9.99).phase, 'idle');
  assert.equal(AE.phaseAt(S, f, f).phase, 'warn');
  assert.equal(AE.phaseAt(S, f, f).armed, false);
  const r = AE.phaseAt(S, f, f + S.warn + S.rise / 2);
  assert.equal(r.phase, 'rise'); assert.ok(r.armed && r.lift > S.tip && r.lift < 1);
  assert.deepEqual([AE.phaseAt(S, f, f + S.warn + S.rise + 0.1).lift, AE.phaseAt(S, f, f + S.warn + S.rise + 0.1).armed], [1, true]);
  assert.equal(AE.phaseAt(S, f, f + S.warn + S.rise + S.active + 0.01).armed, false);
  assert.equal(AE.phaseAt(S, f, f + AE.cycleLength(S) - 0.01).phase, 'cooldown');
  assert.equal(AE.phaseAt(S, f, f + AE.cycleLength(S)).cycle, 1);
  assert.equal(AE.phaseAt(S, f, f + S.max_cycles * AE.cycleLength(S) + 1).phase, 'idle');
  assert.ok(S.first >= 6, 'no event while the fighters leave their spawns');
});

test('zones are a left-right mirror pair inside the arena', () => {
  for (const a of DEF.arenas) {
    const v = plan({ arena: a }), { scenario } = registry.resolve(v.plan);
    const A = LAYOUT.arena, inner = { x0: A.x + A.border / 2, x1: A.x + A.w - A.border / 2 };
    const [l, r] = AE.zoneSpans(scenario.arena_event, inner);
    assert.ok(Math.abs((l.x0 - inner.x0) - (inner.x1 - r.x1)) < 1e-9 && Math.abs((l.x1 - l.x0) - (r.x1 - r.x0)) < 1e-9, a);
    assert.ok(l.x1 < r.x0 && l.x0 > inner.x0, a);
  }
});

test('battle: warning before every rise, kinematic bodies, capped event damage, deterministic', () => {
  let topAtActive = null;
  const { b, sm, ev } = battle({}, (bt) => { const ae = bt.state.arenaEvent; if (ae && ae.phase === 'active' && topAtActive == null) topAtActive = ae.zones[0].top; });
  assert.ok(sm.arena_event && sm.arena_event.id === 'rising_spikes');
  const ph = ev.filter((e) => e.type === 'ARENA_EVENT');
  const rises = ph.filter((e) => e.phase === 'rise');
  assert.ok(rises.length >= 1);
  for (const r of rises) {
    const w = ph.find((e) => e.phase === 'warn' && e.cycle === r.cycle);
    assert.ok(w && r.frame - w.frame >= Math.floor(DEF.schedule.warn * 60) - 1, `cycle ${r.cycle}`);
  }
  assert.equal(topAtActive, b.state.arenaEvent.floorY + 4 - (DEF.spikes.height + 4));
  const eh = ev.filter((e) => e.type === 'HAZARD_HIT');
  for (const e of eh) {
    assert.equal(e.event, 'rising_spikes');
    assert.ok(e.amount >= 1 && e.amount <= DEF.spikes.hazard.max_damage);
    assert.ok(e.frame > rises[0].frame);
    assert.ok(e.credited_to === null || e.credited_to !== e.target);
  }
  assert.equal(sm.arena_event.hits, eh.length);
  assert.equal(evHash(battle({}).ev), evHash(ev), 'same plan, same battle');
});

test('event spikes do hurt and both credit outcomes occur', () => {
  let hits = 0, credited = 0, uncredited = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const { ev } = battle({ seed, scenario_id: 'sword_vs_hammer' });
    for (const e of ev.filter((x) => x.type === 'HAZARD_HIT')) { hits++; if (e.credited_to) credited++; else uncredited++; }
  }
  assert.ok(hits > 0 && credited > 0 && uncredited > 0, `${hits} hits ${credited} credited ${uncredited} uncredited`);
});

test('no arena_event: nothing is built', () => {
  const v = validatePlan({ scenario_id: 'sword_vs_shield', seed: 3, arena: 'open', ruleset: 's2' });
  const { scenario, defs } = registry.resolve(v.plan);
  assert.ok(!('arena_event' in scenario));
  const b = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 3, fps: 60 });
  assert.equal(b.state.arenaEvent, undefined);
  assert.ok(!b.state.walls.concat(Matter.Composite.allBodies(b.state.engine.world)).some((x) => x.plugin && x.plugin.wall === 'event'));
});

test('QA: event checks pass on a real event battle and catch a missing warning', () => {
  const { v, b, sm, ev } = battle({});
  const spec = registry.getScenario('sword_vs_shield');
  const base = { plan: v.plan, spec, summary: sm, events: ev, validation: { problems: [], info: {} }, render: { width: 720, height: 1280, fps: 60, audio: false }, totalFrames: b.state.frame, divergence: null, fightStart: b.state.fightStart };
  const g = runQa(base).checks.filter((c) => c.group === 'event');
  assert.equal(g.length, 3);
  assert.ok(g.every((c) => c.pass), JSON.stringify(g));
  const noWarn = ev.filter((e) => !(e.type === 'ARENA_EVENT' && e.phase === 'warn'));
  assert.ok(runQa(Object.assign({}, base, { events: noWarn })).checks.some((c) => c.name === 'warning before every rise' && !c.pass));
  const plain = Object.assign({}, base, { plan: Object.assign({}, v.plan, { arena_event: undefined }) });
  assert.equal(runQa(plain).checks.filter((c) => c.group === 'event').length, 0);
});
