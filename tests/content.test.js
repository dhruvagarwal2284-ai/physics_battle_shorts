'use strict';
// Content-variety tests: the hammer and shield fighters, every matchup in every arena,
// the newer abilities (each must trigger in a real battle and change the physics
// world), and the matchup rotation used by the daily automation.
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
const { pickScenario } = require('../service/rotation');

const ROOT = path.resolve(__dirname, '..');
const DEFS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'objects.json'), 'utf8'));

/** Resolve a plan exactly like a job does: validator -> registry -> engine input. */
function resolved(plan) {
  const v = validatePlan(Object.assign({ seed: 1, duration: 55 }, plan));
  assert.ok(v.ok, JSON.stringify(v.errors));
  return registry.resolve(v.plan);
}
/** Step a battle until `pred(event, battle)` matches; returns {b, e} or null. */
function untilEvent(plan, seeds, pred) {
  for (const seed of seeds) {
    const { scenario, defs } = resolved(Object.assign({}, plan, { seed }));
    const b = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 });
    let n0 = 0;
    while (b.state.phase !== 'done') {
      b.step();
      for (const e of b.state.events.slice(n0)) if (pred(e, b)) return { b, e, seed };
      n0 = b.state.events.length;
    }
  }
  return null;
}
const byName = (b, name) => b.state.combatants.find((c) => c.name === name);

// ---------------------------------------------------------------- fighters
test('hammer and shield: sprites authored, bodies build, physics match the design', () => {
  for (const n of ['hammer', 'shield']) {
    assert.ok(objects[n] && objects[n].sprite && objects[n].sprite.w > 0, `${n} sprite`);
    assert.equal(objects[n].kind, 'melee');
    for (const p of DEFS[n].weapon.strikeParts) assert.ok(p, `${n} strike part`);
  }
  // Hammer: a dense steel head on a light handle -> centre of mass well toward the head (+x).
  const h = objects.hammer.build(Matter, 500, 500, DEFS.hammer);
  assert.ok(h.plugin.origin.x < -20, `hammer centre of mass toward the head (hub offset ${h.plugin.origin.x.toFixed(1)})`);
  assert.deepEqual(h.parts.slice(1).map((p) => p.label).sort(), ['handle', 'head', 'hub', 'pommel']);
  // Shield: one round rim that is both the striking and the vulnerable part.
  const s = objects.shield.build(Matter, 500, 500, DEFS.shield);
  assert.equal(s.label, 'rim');
  assert.deepEqual(DEFS.shield.weapon.strikeParts, ['rim']);
  assert.deepEqual(DEFS.shield.vulnerableParts, ['rim']);
  assert.ok(DEFS.shield.resistance > 0 && DEFS.shield.resistance < 0.5, 'iron-and-oak build takes reduced damage');
});

test('shield: arrows that meet the round rim at a shallow angle glance off (BLOCK)', () => {
  let blocks = 0;
  for (const seed of [1, 2, 3, 4]) {
    const { scenario, defs } = resolved({ scenario_id: 'shield_vs_bow', seed });
    const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 });
    blocks += b.state.events.filter((e) => e.type === 'BLOCK').length;
  }
  assert.ok(blocks >= 4, `arrows glanced off the shield (${blocks} blocks in 4 battles)`);
});

test('every matchup runs in every arena and both fighters land hits', () => {
  const A = LAYOUT.arena;
  for (const s of registry.listScenarios()) {
    for (const arena of registry.getScenario(s.scenario_id).arenas) {
      let hitsA = 0, hitsB = 0, ko = 0;
      for (const seed of [11, 12]) {
        const { scenario, defs } = resolved({ scenario_id: s.scenario_id, seed, arena });
        // Both fighters start fully inside the arena (Body.setAngle turns about the centre
        // of mass, so a head-heavy fighter's start pose must account for it).
        const b0 = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 });
        b0.step();
        for (const c of b0.state.combatants) {
          const h = b0.hubWorld(c), r = c.obj.hub.r;
          assert.ok(h.x - r > A.x && h.x + r < A.x + A.w && h.y - r > A.y && h.y + r < A.y + A.h, `${s.scenario_id}/${arena}: ${c.name} starts inside (${Math.round(h.x)},${Math.round(h.y)})`);
        }
        const sm = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 }).summary();
        hitsA += sm.combatants[0].hitsLanded; hitsB += sm.combatants[1].hitsLanded;
        if (sm.decision === 'ko') ko++;
      }
      assert.ok(hitsA > 0 && hitsB > 0, `${s.scenario_id}/${arena}: both sides hit (${hitsA}/${hitsB})`);
      assert.ok(ko >= 1, `${s.scenario_id}/${arena}: fights reach a KO`);
    }
  }
});

// ---------------------------------------------------------------- newer abilities
test('thunderclap: fires on a heavy hit, shoves the enemy and staggers it (no hops / shots)', () => {
  const r = untilEvent({ scenario_id: 'hammer_vs_shield', abilities: { fighter_a: ['thunderclap'], fighter_b: [] } }, [1, 2, 3, 4, 5, 6],
    (e) => e.type === 'ABILITY_HIT' && e.ability === 'thunderclap' && e.via === 'impulse');
  assert.ok(r, 'thunderclap connected');
  const trig = r.b.state.events.find((e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'thunderclap');
  assert.equal(trig.trigger, 'ON_HEAVY_HIT');
  assert.ok(byName(r.b, 'shield').actionLock > 0, 'enemy is staggered');
});

test('whirlwind: at close range the fighter springs up spinning fast', () => {
  const r = untilEvent({ scenario_id: 'sword_vs_hammer', abilities: { fighter_a: [], fighter_b: ['whirlwind'] } }, [1, 2, 3, 4, 5, 6],
    (e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'whirlwind');
  assert.ok(r, 'whirlwind triggered');
  const ham = byName(r.b, 'hammer');
  assert.ok(Math.abs(r.b.spinOf(ham.body)) >= 8, `spinning (${r.b.spinOf(ham.body).toFixed(1)} rad/s)`);
  assert.ok(r.b.velOf(ham.body).y < -200, 'launched upward');
});

test('iron charge: a fast dash with a temporarily springy body (restitution restored afterwards)', () => {
  const base = DEFS.shield.restitution;
  const r = untilEvent({ scenario_id: 'sword_vs_shield', abilities: { fighter_a: [], fighter_b: ['iron_charge'] } }, [1, 2, 3, 4, 5, 6, 7, 8],
    (e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'iron_charge');
  assert.ok(r, 'iron charge triggered');
  const sh = byName(r.b, 'shield'), v = r.b.velOf(sh.body);
  assert.ok(Math.hypot(v.x, v.y) >= 800, `dash speed ${Math.hypot(v.x, v.y).toFixed(0)}`);
  assert.equal(sh.body.restitution, 0.95);
  for (let i = 0; i < 100 && r.b.state.phase !== 'done'; i++) r.b.step(); // > 1.2 s later
  assert.equal(sh.body.restitution, base, 'material restored when the status ends');
});

test('second wind: only at low health, once per battle, pushes free and never reports a miss', () => {
  let seen = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const { scenario, defs } = resolved({ scenario_id: 'sword_vs_bow', seed, abilities: { fighter_a: ['second_wind'], fighter_b: ['second_wind'] } });
    const ev = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 }).state.events;
    for (const who of ['sword', 'bow']) {
      const trig = ev.filter((e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'second_wind' && e.by === who);
      assert.ok(trig.length <= 1, 'one charge');
      if (!trig.length) continue;
      seen++;
      const low = ev.find((e) => e.type === 'LOW_HEALTH' && e.target === who);
      assert.ok(low && low.t <= trig[0].t, 'fires after LOW_HEALTH');
    }
    assert.equal(ev.filter((e) => e.type === 'ABILITY_MISSED' && e.ability === 'second_wind').length, 0);
  }
  assert.ok(seen >= 3, `second wind fired in real battles (${seen})`);
});

test('anchor shot: an arrow hit puts a heavy-gravity, high-grip status on the target', () => {
  const r = untilEvent({ scenario_id: 'hammer_vs_bow', abilities: { fighter_a: [], fighter_b: ['anchor_shot'] } }, [1, 2, 3, 4, 5, 6],
    (e) => e.type === 'ABILITY_HIT' && e.ability === 'anchor_shot');
  assert.ok(r, 'anchor shot connected');
  assert.equal(r.e.via, 'status');
  const st = r.b.state.abil.statuses.filter((s) => !s.done && s.target.name === 'hammer');
  assert.ok(st.some((s) => s.kind === 'gravity_scale' && s.value === 2), 'double gravity on the target');
  assert.ok(st.some((s) => s.kind === 'friction'), 'high grip on the target');
  assert.equal(byName(r.b, 'hammer').body.friction, 0.9);
});

// ---------------------------------------------------------------- rotation
test('rotation: never-used matchups first, then least recently used; deterministic per run key', () => {
  const ids = ['a_vs_b', 'c_vs_d', 'e_vs_f'];
  const done = (id) => ({ event: 'completed', scenario_id: id });
  // never used first
  assert.equal(pickScenario({ runKey: 'k1', scenarioIds: ids, history: [done('a_vs_b'), done('c_vs_d')] }), 'e_vs_f');
  // least recently used next
  assert.equal(pickScenario({ runKey: 'k1', scenarioIds: ids, history: [done('a_vs_b'), done('c_vs_d'), done('e_vs_f'), done('a_vs_b')] }), 'c_vs_d');
  // failed / other events do not advance the rotation, so a retried run picks the same matchup
  const h = [done('a_vs_b'), done('c_vs_d'), done('e_vs_f')];
  const first = pickScenario({ runKey: 'pbs-2026-03-01', scenarioIds: ids, history: h });
  const retry = pickScenario({ runKey: 'pbs-2026-03-01', scenarioIds: ids, history: h.concat([{ event: 'failed', scenario_id: first }]) });
  assert.equal(retry, first);
  assert.equal(first, 'a_vs_b');
  // ties (nothing used yet) are broken by the run key, and spread across matchups
  const picks = new Set();
  for (let d = 1; d <= 20; d++) picks.add(pickScenario({ runKey: `pbs-2026-04-${String(d).padStart(2, '0')}`, scenarioIds: ids, history: [] }));
  assert.equal(picks.size, 3);
  // over a cycle every registered matchup is used exactly once
  const real = registry.listScenarios().map((s) => s.scenario_id);
  const hist = [];
  for (let d = 0; d < real.length; d++) hist.push(done(pickScenario({ runKey: `day${d}`, scenarioIds: real, history: hist })));
  assert.deepEqual(hist.map((x) => x.scenario_id).sort(), real.slice().sort());
});
