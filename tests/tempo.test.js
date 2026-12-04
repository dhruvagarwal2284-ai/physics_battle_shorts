// Season 2 ruleset ('s2'): plan fields, s1 untouched, determinism, the neutral tempo (never reads
// HP / who leads), collision-only damage, swap_sides mirror fairness, first-hit stats and the
// duration window as invariants (WS1 gameplay).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');

const SIDS = registry.listScenarios().filter((s) => !s.exhibition_only).map((s) => s.scenario_id).sort();
const ARENAS = Object.keys(registry.load().arenas).sort();
const plan = (o) => { const v = validatePlan(Object.assign({ duration: 55 }, o)); assert.ok(v.ok, JSON.stringify(v.errors)); return v.plan; };
const battle = (p) => { const { scenario, defs } = registry.resolve(p); return { b: createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: p.seed, fps: 60 }), scenario, defs }; };
const run = (p) => { const { scenario, defs } = registry.resolve(p); return { b: runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: p.seed, fps: 60 }), scenario, defs }; };
const sig = (b) => JSON.stringify([b.summary(), b.state.events]);

test('validatePlan: ruleset and swap_sides (defaults left out, field-named errors)', () => {
  const base = { scenario_id: 'sword_vs_bow', seed: 5, arena: 'open' };
  const p0 = plan(base);
  assert.ok(!('ruleset' in p0) && !('swap_sides' in p0));
  assert.deepEqual(plan(Object.assign({ ruleset: 's1', swap_sides: false }, base)), p0, 'explicit defaults = an old plan');
  const p2 = plan(Object.assign({ ruleset: 's2', swap_sides: true }, base));
  assert.equal(p2.ruleset, 's2');
  assert.equal(p2.swap_sides, true);
  for (const [bad, field] of [[{ ruleset: 's3' }, 'ruleset'], [{ ruleset: 2 }, 'ruleset'], [{ swap_sides: 'yes' }, 'swap_sides'], [{ swap_sides: 1 }, 'swap_sides']]) {
    const v = validatePlan(Object.assign({}, base, bad));
    assert.equal(v.ok, false, JSON.stringify(bad));
    assert.ok(v.errors.some((e) => JSON.stringify(e).includes(field)), JSON.stringify(v.errors));
  }
  // never offered to the LLM planner
  const schema = fs.readFileSync(path.join(__dirname, '..', 'service', 'schema.js'), 'utf8');
  assert.doesNotMatch(schema, /ruleset|swap_sides/);
});

test('s1 is untouched: no tempo/ruleset reaches the engine, explicit s1 == omitted, no s2 summary fields', () => {
  for (const sid of SIDS) {
    const p = plan({ scenario_id: sid, seed: 9, arena: 'center_block' });
    const r = registry.resolve(p);
    assert.equal(r.scenario.tempo, undefined);
    assert.equal(r.scenario.ruleset, undefined);
    assert.equal(r.scenario.swap_sides, undefined);
    assert.equal(r.scenario.s2, undefined, 'the scenario file s2 block is stripped');
  }
  const a = run(plan({ scenario_id: 'hammer_vs_bow', seed: 21, arena: 'spike_pit' })).b;
  const b = run(plan({ scenario_id: 'hammer_vs_bow', seed: 21, arena: 'spike_pit', ruleset: 's1', swap_sides: false })).b;
  assert.equal(sig(a), sig(b));
  const s = a.summary();
  for (const k of ['ruleset', 'first_action_s', 'first_hit_s', 'first_clear_hit_s', 'first_damage_s', 'swap_sides']) assert.ok(!(k in s), k);
});

test('s2 is deterministic (same plan twice, both sides)', () => {
  for (const swap of [false, true]) {
    const p = plan({ scenario_id: 'sword_vs_shield', seed: 77, arena: 'pendulum', ruleset: 's2', swap_sides: swap });
    assert.equal(sig(run(p).b), sig(run(p).b));
  }
});

test('tempo is one global clock rule: no fighter argument, never reads HP / damage / hits / lead', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine', 'battle.js'), 'utf8');
  for (const fn of ['tempoK', 'tempoPhase', 'airOpen']) {
    const i = src.indexOf(`function ${fn}(`);
    assert.ok(i > 0, fn);
    const body = src.slice(i, src.indexOf('\n    }\n', i));
    assert.doesNotMatch(body, /\b(hp|maxHp|damageDealt|damageTaken|hitsLanded|crits|winner|loser|lowHealth)\b/, fn);
  }
  assert.match(src, /function tempoK\(name\)/, 'tempoK takes only a knob name: identical for both fighters');
  // Behavioural: the multipliers at a given moment don't change when the HP picture changes.
  const { b } = battle(plan({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'open', ruleset: 's2' }));
  while (b.state.frame < 60 * 9) b.step();
  const names = ['hop', 'strike', 'range', 'pursuit', 'aim', 'recover', 'fire', 'pause'];
  const before = names.map((n) => b.tempoK(n));
  const [L, R] = b.state.combatants;
  const keep = [L.hp, R.hp, L.damageDealt, R.damageDealt];
  L.hp = 1; R.hp = R.maxHp; L.damageDealt = 0; R.damageDealt = 999;
  assert.deepEqual(names.map((n) => b.tempoK(n)), before);
  [L.hp, R.hp, L.damageDealt, R.damageDealt] = keep;
  assert.ok(['opening', 'escalation', 'high'].includes(b.tempoPhase()));
});

test('s2 damage stays collision-based: every hit follows the neutral formula (heat = total hits + clock)', () => {
  for (const sid of ['sword_vs_bow', 'hammer_vs_shield']) {
    const p = plan({ scenario_id: sid, seed: 12, arena: 'open', ruleset: 's2' });
    const { b, scenario, defs } = run(p);
    const H = scenario.heat, DM = scenario.damageModel;
    const ov = scenario.overrides || {};
    const baseOf = (name, src) => {
      const w = Object.assign({}, defs[name].weapon, (ov[name] || {}).weapon || {});
      return src === 'melee' ? w.basePower : w.damage;
    };
    let total = 0;
    const hits = b.state.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
    for (const e of hits) {
      const heat = Math.min(H.max, 1 + H.perHit * total + (H.perSecond ? H.perSecond * Math.max(0, (e.frame - b.state.countdown.preFrames) / 60 - (H.from || 0)) : 0));
      const tdef = Object.assign({}, defs[e.target], ov[e.target] || {});
      const resist = Math.min(0.95, Math.max(0, tdef.resistance || 0));
      const raw = baseOf(e.attacker, e.source) * e.factor * e.angleFactor * heat * (e.crit ? DM.critMultiplier : 1) * (1 - resist);
      const want = Math.min(DM.maxDamage, Math.max(DM.minDamage, Math.round(raw)));
      assert.equal(e.amount, Math.min(want, e.amount + e.hpLeft), `${sid} hit at frame ${e.frame}`);
      total++;
    }
    assert.ok(total >= 6, `${sid}: ${total} hits`);
  }
});

test('swap_sides is an exact mirror of the start (every matchup, a hazard arena too)', () => {
  const cx = (LAYOUT.arena.x + LAYOUT.arena.w / 2);
  for (const sid of SIDS) for (const arena of ['open', 'spike_pit']) for (const ruleset of ['s1', 's2']) {
    const a = battle(plan({ scenario_id: sid, seed: 31, arena, ruleset })).b;
    const s = battle(plan({ scenario_id: sid, seed: 31, arena, ruleset, swap_sides: true })).b;
    for (let i = 0; i < 2; i++) {
      const ca = a.state.combatants[i], cs = s.state.combatants[i];
      assert.equal(ca.name, cs.name);
      const ha = a.hubWorld(ca), hs = s.hubWorld(cs);
      assert.ok(Math.abs((2 * cx - ha.x) - hs.x) < 0.75, `${sid}/${arena}/${ruleset} ${ca.name} x ${ha.x} vs ${hs.x}`);
      assert.ok(Math.abs(ha.y - hs.y) < 1e-6);
      assert.equal(cs.startSide, ca.startSide === 'left' ? 'right' : 'left');
    }
    assert.equal(s.state.swapSides, true);
    assert.equal(a.state.swapSides, false);
  }
});

test('s2 spawn clearance: no fighter part starts inside the ceiling or a wall (every matchup x arena, both sides)', () => {
  for (const sid of SIDS) for (const arena of ARENAS) for (const swap of [false, true]) for (const seed of [3, 121, 205]) {
    const b = battle(plan({ scenario_id: sid, seed, arena, ruleset: 's2', swap_sides: swap })).b, I = b.state.inner;
    for (const c of b.state.combatants) {
      const bb = c.body.bounds;
      assert.ok(bb.min.x >= I.x0 && bb.max.x <= I.x1 && bb.min.y >= I.y0 && bb.max.y <= I.y1,
        `${sid}/${arena}/${seed}/${swap} ${c.name} bounds ${JSON.stringify(bb)} vs inner ${JSON.stringify(I)}`);
    }
  }
});

test('swap fairness: fighter_a wins about as often from either side (s2, 2 cells x 40 seeds)', () => {
  for (const [sid, arena] of [['sword_vs_shield', 'open'], ['hammer_vs_bow', 'center_block']]) {
    const w = [0, 0];
    for (let seed = 1; seed <= 40; seed++) for (const swap of [false, true]) {
      const { b, scenario } = run(plan({ scenario_id: sid, seed, arena, ruleset: 's2', swap_sides: swap }));
      if (b.summary().winner === scenario.left) w[swap ? 1 : 0]++;
    }
    assert.ok(Math.abs(w[0] - w[1]) <= 12, `${sid}/${arena}: left-start ${w[0]}/40 vs right-start ${w[1]}/40`);
  }
});

test('s2 first-engagement stats are recorded and ordered; the battle ends on a KO in the duration window', () => {
  const durs = [];
  for (const sid of SIDS) for (let i = 0; i < 4; i++) {
    const arena = ARENAS[(i * 3 + sid.length) % ARENAS.length];
    const { b } = run(plan({ scenario_id: sid, seed: 200 + i, arena, ruleset: 's2', swap_sides: i % 2 === 1 }));
    const s = b.summary();
    assert.equal(s.ruleset, 's2');
    assert.equal(s.decision, 'ko', `${sid}/${arena}`);
    for (const k of ['first_action_s', 'first_hit_s', 'first_clear_hit_s', 'first_damage_s']) assert.equal(typeof s[k], 'number', k);
    assert.ok(s.first_hit_s <= s.first_clear_hit_s && s.first_damage_s <= s.first_hit_s + 1e-9, JSON.stringify(s));
    assert.ok(s.first_action_s < 1, `${sid}: first visible action ${s.first_action_s}`);
    durs.push(s.duration);
  }
  durs.sort((x, y) => x - y);
  const med = durs[Math.floor(durs.length / 2)];
  assert.ok(med >= 18 && med <= 34, `median ${med}`);
  assert.ok(durs[durs.length - 1] < 90, `max ${durs[durs.length - 1]}`);
});

test('s2 balance multipliers are scoped per matchup, bounded, and only on registered parameters', () => {
  for (const [id, a] of Object.entries(registry.load().arenas)) {
    for (const [sid, bal] of Object.entries(a.balance_by_scenario_s2 || {})) {
      const spec = registry.getScenario(sid);
      assert.ok(spec, `${id}: ${sid}`);
      for (const [k, f] of Object.entries(bal)) {
        assert.ok(spec.parameters[k], `${id}/${sid}: ${k}`);
        assert.ok(f >= 0.6 && f <= 1.3, `${id}/${sid}: ${k}=${f}`);
      }
    }
  }
});
