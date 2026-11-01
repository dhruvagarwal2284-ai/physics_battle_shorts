'use strict';
// Hazard / material arenas (spike_pit, bounce_pads, ice_rink, pendulum): hazard damage from
// impacts, the credit rule, the seeded mirror, the swinging log, counters with hazards, the
// registry/validator, and bit-identity of the four original arenas against a baseline that
// was produced by the PRE-arena engine (tests/fixtures/old_arenas_sha1.json).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const Arena = require('../engine/arena');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { loadScenario } = require('../engine/scenario');
const { buildResult } = require('../service/artifacts');

const ROOT = path.resolve(__dirname, '..');
const NEW_ARENAS = ['spike_pit', 'bounce_pads', 'ice_rink', 'pendulum'];
// Plain stone arenas, still bit-identical to the pre-arena engine. twin_ledges left this list
// on purpose (2026-11-01): it now mirrors per battle (`mirror: "seeded"`) so the high ledge
// isn't always on the left; its fixture rows are no longer expected to match.
const OLD_ARENAS = ['center_block', 'open', 'steep_ramps'];
const MIRRORED_PLAIN = ['twin_ledges'];
const NONE = { fighter_a: [], fighter_b: [] };

function resolved(plan) {
  const v = validatePlan(Object.assign({ duration: 55, abilities: NONE }, plan));
  assert.ok(v.ok, JSON.stringify(v.errors));
  return Object.assign(registry.resolve(v.plan), { plan: v.plan });
}
const mk = (plan) => { const r = resolved(plan); return Object.assign(createBattle({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: plan.seed, fps: 60 }), { defs: r.defs, plan: r.plan }); };
const run = (plan) => { const r = resolved(plan); return Object.assign(runHeadless({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: plan.seed, fps: 60 }), { defs: r.defs, plan: r.plan }); };
const hazardDefs = (arenaId) => registry.load().arenas[arenaId].arena.obstacles.filter((o) => o.hazard).map((o) => o.hazard);

// ---------------------------------------------------------------- hazard damage = impact
test('hazard damage formula: none below the threshold, more for a faster impact, capped, resistance applies', () => {
  for (const id of ['spike_pit', 'pendulum']) {
    for (const H of hazardDefs(id)) {
      assert.equal(Arena.hazardDamage(H, H.min_speed - 1, 0), 0, `${id}: below min_speed => no damage`);
      assert.equal(Arena.hazardDamage(H, 0, 0), 0);
      let prev = 0;
      for (let v = H.min_speed; v <= H.ref_speed * 3; v += 25) {
        const d = Arena.hazardDamage(H, v, 0);
        assert.ok(d >= prev, `${id}: monotone in impact speed (${v} px/s)`);
        assert.ok(d >= 1 && d <= H.max_damage, `${id}: 1..max_damage`);
        prev = d;
      }
      assert.equal(Arena.hazardDamage(H, H.ref_speed, 0), H.damage, 'damage at ref_speed');
      assert.equal(Arena.hazardDamage(H, H.ref_speed * 10, 0), H.max_damage, 'capped at max_damage');
      assert.ok(Arena.hazardDamage(H, H.ref_speed * 1.5, 0.4) < Arena.hazardDamage(H, H.ref_speed * 1.5, 0), 'resistance reduces it');
    }
  }
});

test('every HAZARD_HIT in real battles matches its impact speed (threshold, formula, cap, cooldown)', () => {
  let n = 0;
  for (const arena of ['spike_pit', 'pendulum']) {
    const H = hazardDefs(arena)[0];
    for (const sid of ['sword_vs_bow', 'hammer_vs_shield', 'shield_vs_bow']) {
      for (const seed of [2, 5, 9]) {
        const b = run({ scenario_id: sid, seed, arena });
        const last = {};
        for (const e of b.state.events.filter((x) => x.type === 'HAZARD_HIT')) {
          n++;
          const res = b.defs[e.target].resistance || 0;
          assert.ok(e.speed >= H.min_speed - 0.5, `${arena} ${sid} s${seed}: impact ${e.speed} >= min_speed`);
          const lo = Arena.hazardDamage(H, e.speed - 0.5, res), hi = Arena.hazardDamage(H, e.speed + 0.5, res);
          const hpBefore = e.hpLeft + e.amount;
          assert.ok(e.amount >= Math.min(lo, hpBefore) && e.amount <= Math.min(hi, hpBefore), `${arena} ${sid} s${seed}: amount ${e.amount} from speed ${e.speed} (expected ${lo}..${hi})`);
          assert.ok(e.amount <= H.max_damage);
          const k = e.target + ':' + e.surface;
          if (last[k] != null) assert.ok(e.t - last[k] >= H.cooldown - 1e-6, 'per-fighter cooldown per hazard');
          last[k] = e.t;
        }
      }
    }
  }
  assert.ok(n >= 20, `hazard hits happened (${n})`);
});

// ---------------------------------------------------------------- credit rule
/**
 * Independent replay of the credit rule from the raw Matter collision stream (a second
 * collisionStart listener sees the same pairs in the same order as the engine):
 *   fighter-vs-fighter contact or an opponent's flying arrow on the fighter  -> mark = opponent
 *   any non-hazard surface contact                                           -> mark = none
 *   hazard contact that does damage -> credited_to must equal the mark; the mark is consumed.
 */
function creditReplay(plan) {
  const b = mk(plan), st = b.state;
  const role = (p) => (p.plugin && p.plugin.pbs) || (p.parent && p.parent.plugin && p.parent.plugin.pbs) || ((p.label === 'wall' || (p.parent && p.parent.label === 'wall')) ? { type: 'wall' } : null);
  const surf = (p) => (p.plugin && p.plugin.surface) || (p.parent && p.parent.plugin && p.parent.plugin.surface) || null;
  let pairs = [];
  Matter.Events.on(st.engine, 'collisionStart', (ev) => {
    for (const pr of ev.pairs) {
      const pa = pr.collision.bodyA, pb = pr.collision.bodyB, ra = role(pa), rb = role(pb);
      if (!ra || !rb) continue;
      pairs.push({ pa, pb, ra, rb, flying: [ra, rb].map((r) => r.type === 'projectile' && r.ref.state === 'flying') });
    }
  });
  const mark = {};
  const out = { credited: 0, uncredited: 0, mismatches: [], unmatched: 0 };
  let n0 = 0;
  while (st.phase !== 'done') {
    pairs = [];
    b.step();
    const evs = st.events.slice(n0).filter((e) => e.type === 'HAZARD_HIT');
    n0 = st.events.length;
    let k = 0;
    for (const q of pairs) {
      const { ra, rb } = q;
      if (ra.type === 'combatant' && rb.type === 'combatant') { mark[ra.ref.name] = rb.ref.name; mark[rb.ref.name] = ra.ref.name; continue; }
      if (ra.type === 'projectile' || rb.type === 'projectile') {
        const pi = ra.type === 'projectile' ? 0 : 1, proj = [ra, rb][pi].ref, other = [ra, rb][1 - pi];
        if (q.flying[pi] && other.type === 'combatant' && other.ref !== proj.owner) mark[other.ref.name] = proj.owner.name;
        continue;
      }
      if (!((ra.type === 'combatant' && rb.type === 'wall') || (rb.type === 'combatant' && ra.type === 'wall'))) continue;
      const c = ra.type === 'combatant' ? ra.ref : rb.ref;
      const myPart = ra.type === 'combatant' ? q.pa : q.pb, wallPart = ra.type === 'combatant' ? q.pb : q.pa;
      const s = surf(wallPart);
      if (!s || !s.hazard) { mark[c.name] = null; continue; }
      const e = evs[k];
      const vulnerable = (c.def.vulnerableParts || ['hub']).includes(myPart.label);
      if (e && vulnerable && e.target === c.name && e.surface === s.id) {
        k++;
        const want = mark[c.name] || null;
        if (e.credited_to !== want) out.mismatches.push(`f${e.frame} ${e.target} credited_to=${e.credited_to} replay=${want}`);
        if (e.credited_to) { out.credited++; assert.equal(e.credited_to, c.enemy.name, 'credit always goes to the opponent'); } else out.uncredited++;
        mark[c.name] = null;
      }
    }
    out.unmatched += evs.length - k;
  }
  return out;
}

test('credit rule: knocked straight in => opponent credited; own trajectory or after another surface => nobody', () => {
  let credited = 0, uncredited = 0;
  for (const [arena, sid, seed] of [['spike_pit', 'sword_vs_bow', 3], ['spike_pit', 'hammer_vs_shield', 4], ['spike_pit', 'shield_vs_bow', 6], ['pendulum', 'sword_vs_bow', 8], ['pendulum', 'hammer_vs_bow', 2]]) {
    const r = creditReplay({ scenario_id: sid, seed, arena });
    assert.deepEqual(r.mismatches, [], `${arena} ${sid} s${seed}`);
    assert.equal(r.unmatched, 0, `${arena} ${sid} s${seed}: every HAZARD_HIT matched a hazard contact`);
    credited += r.credited; uncredited += r.uncredited;
  }
  assert.ok(credited >= 3, `some hazard hits were credited to the opponent (${credited})`);
  assert.ok(uncredited >= 3, `some hazard hits were nobody's (${uncredited})`);
});

test('a hazard KO makes the opponent the winner even when the hit is uncredited', () => {
  let found = 0;
  for (const sid of ['sword_vs_bow', 'hammer_vs_bow', 'shield_vs_bow']) {
    for (let seed = 1; seed <= 30 && found < 2; seed++) {
      const b = run({ scenario_id: sid, seed, arena: 'spike_pit' }), ev = b.state.events;
      const d = ev.find((e) => e.type === 'DEFEATED');
      if (!d) continue;
      const killer = [...ev].reverse().find((e) => e.frame <= d.frame && (e.type === 'HAZARD_HIT' || e.type === 'HIT' || e.type === 'CRITICAL_HIT'));
      if (killer && killer.type === 'HAZARD_HIT' && killer.hpLeft === 0) {
        found++;
        assert.equal(d.target, killer.target);
        assert.notEqual(d.winner, killer.target, 'the opponent wins');
      }
    }
  }
  assert.ok(found >= 1, 'found a battle ended by a hazard hit');
});

// ---------------------------------------------------------------- counters with hazards
test('counters with hazards: on-screen counter steps = hits + credited hazard damage = damageDealt = result.json damage_by; HP fully accounted', () => {
  for (const [arena, sid, seed] of [['spike_pit', 'sword_vs_bow', 3], ['pendulum', 'hammer_vs_bow', 2], ['spike_pit', 'shield_vs_bow', 6]]) {
    const b = mk({ scenario_id: sid, seed, arena }), st = b.state;
    let n0 = 0, uncredited = 0;
    const lost = {};
    while (st.phase !== 'done') {
      const before = Object.assign({}, st.fx.dmg);
      b.step();
      const fresh = st.events.slice(n0); n0 = st.events.length;
      const add = {};
      const plus = (who, a) => { add[who] = (add[who] || 0) + a; };
      for (const e of fresh) {
        if ((e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.amount > 0) { plus(e.attacker, e.amount); lost[e.target] = (lost[e.target] || 0) + e.amount; }
        if (e.type === 'ABILITY_HIT' && e.direct && e.amount > 0) { plus(e.by, e.amount); lost[e.target] = (lost[e.target] || 0) + e.amount; }
        if (e.type === 'HAZARD_HIT') { lost[e.target] = (lost[e.target] || 0) + e.amount; if (e.credited_to) plus(e.credited_to, e.amount); else uncredited += e.amount; }
      }
      for (const c of st.combatants) assert.equal(st.fx.dmg[c.name] - before[c.name], add[c.name] || 0, `${arena} f${st.frame}: ${c.name} counter step`);
    }
    const sm = b.summary();
    const r = buildResult({ plan: b.plan, summary: sm, events: st.events, jobId: 't' });
    for (const c of sm.combatants) {
      assert.equal(st.fx.dmg[c.name], c.damageDealt, `${c.name} counter = damageDealt`);
      assert.equal(st.fx.dmg[c.name], r.damage_by[c.name], `${c.name} counter = damage_by`);
      assert.equal(c.maxHp - c.hp, lost[c.name] || 0, `${c.name} HP lost = sum of damage events on it`);
    }
    assert.equal(sm.hazards.uncredited, uncredited);
    assert.equal(r.hazard_damage.uncredited, uncredited, 'uncredited hazard damage is reported, in nobody\'s damage_by');
    assert.equal(sm.combatants.reduce((s, c) => s + c.damageDealt, 0) + uncredited, sm.combatants.reduce((s, c) => s + c.maxHp - c.hp, 0));
  }
});

// ---------------------------------------------------------------- mirror
test('seeded mirror: deterministic per seed, both sides used, own RNG stream (fighter starts unchanged)', () => {
  const seen = { true: 0, false: 0 };
  for (let seed = 1; seed <= 24; seed++) {
    const b = mk({ scenario_id: 'sword_vs_bow', seed, arena: 'spike_pit' });
    const again = mk({ scenario_id: 'sword_vs_bow', seed, arena: 'spike_pit' });
    assert.equal(b.state.hazards.mirrored, again.state.hazards.mirrored, 'same seed => same side');
    seen[b.state.hazards.mirrored]++;
    // the one-sided spiked wall strip moves to the other wall when mirrored
    const side = b.state.obstacles.find((o) => o.material === 'spikes' && (o.wall === 'left' || o.wall === 'right')).wall;
    assert.equal(side, b.state.hazards.mirrored ? 'left' : 'right');
    // the mirror draws from its own stream: start poses equal those in an original arena
    const ref = mk({ scenario_id: 'sword_vs_bow', seed, arena: 'center_block' });
    b.state.combatants.forEach((c, i) => {
      const r = ref.state.combatants[i].body;
      assert.deepEqual([c.body.position.x, c.body.position.y, c.body.angle], [r.position.x, r.position.y, r.angle]);
    });
  }
  assert.ok(seen.true >= 6 && seen.false >= 6, `both layouts used (${JSON.stringify(seen)})`);
  // the same seed reproduces the whole battle
  const h = (b) => crypto.createHash('sha1').update(JSON.stringify([b.summary(), b.state.events])).digest('hex');
  assert.equal(h(run({ scenario_id: 'hammer_vs_bow', seed: 77, arena: 'pendulum' })), h(run({ scenario_id: 'hammer_vs_bow', seed: 77, arena: 'pendulum' })));
});

// ---------------------------------------------------------------- pendulum
test('pendulum: a dynamic log on two chain constraints, swinging under gravity (no motor)', () => {
  const b = mk({ scenario_id: 'sword_vs_shield', seed: 12, arena: 'pendulum' }), st = b.state;
  const P = st.hazards.pendulums[0];
  assert.ok(P && !P.body.isStatic && P.body.mass > 0, 'a dynamic body');
  const cons = Matter.Composite.allConstraints(st.engine.world).filter((k) => k.bodyB === P.body);
  assert.equal(cons.length, 2, 'two chains');
  for (const k of cons) assert.deepEqual([k.stiffness, k.pointA.x, k.pointA.y], [1, P.pivot.x, P.pivot.y]);
  const lens = cons.map((k) => k.length);
  const xs = [], speeds = [], ys = [];
  let maxChainErr = 0;
  for (let f = 0; f < 60 * 7; f++) {
    b.step();
    const p = P.body.position;
    xs.push(p.x - P.pivot.x); ys.push(p.y);
    speeds.push(Math.hypot(P.body.velocity.x, P.body.velocity.y));
    cons.forEach((k, i) => {
      const end = Matter.Constraint.pointBWorld(k);
      maxChainErr = Math.max(maxChainErr, Math.abs(Math.hypot(end.x - P.pivot.x, end.y - P.pivot.y) - lens[i]));
    });
  }
  assert.ok(Math.min(...xs) < -40 && Math.max(...xs) > 40, 'swings to both sides of the pivot');
  assert.ok(Math.max(...speeds) > 4 * Math.min(...speeds), 'speed varies through the swing (fast at the bottom, ~0 at the ends)');
  assert.ok(maxChainErr < 4, `chains keep their length (err ${maxChainErr.toFixed(2)} px)`);
  // released from rest at a seeded angle within the registered amplitude
  const amp = registry.load().arenas.pendulum.arena.obstacles.find((o) => o.type === 'pendulum').amplitude;
  assert.ok(Math.abs(P.startAngle) >= amp[0] - 1e-9 && Math.abs(P.startAngle) <= amp[1] + 1e-9);
});

// ---------------------------------------------------------------- pads / ice
test('pads return a capped extra kick only on a hard contact; ice surfaces are near frictionless', () => {
  const pads = registry.load().arenas.bounce_pads.arena.obstacles.filter((o) => o.material === 'pad');
  for (const o of pads) assert.ok(o.restitution + o.spring.kick < 1, 'a pad bounce always loses energy');
  const b = run({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'bounce_pads' });
  const ev = b.state.events.filter((e) => e.type === 'PAD_BOUNCE');
  assert.ok(ev.length >= 5, `pads used (${ev.length})`);
  const maxKick = Math.max(...pads.map((o) => o.spring.kick_max)), minSpeed = Math.min(...pads.map((o) => o.spring.min_speed));
  for (const e of ev) { assert.ok(e.kick > 0 && e.kick <= maxKick); assert.ok(e.speed >= minSpeed - 0.5); }
  assert.equal(b.state.events.filter((e) => e.type === 'HAZARD_HIT').length, 0, 'pads do no damage');
  const ice = mk({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'ice_rink' });
  const iceBodies = ice.state.obstacles.filter((o) => o.material === 'ice');
  assert.ok(iceBodies.length >= 4);
  for (const o of iceBodies) assert.ok(o.body.friction <= 0.02, 'ice friction');
});

// ---------------------------------------------------------------- every matchup x new arena
test('every matchup runs to a result in every new arena (scenario seed); hazards stay a modest share', () => {
  let hz = 0, lost = 0;
  for (const s of registry.listScenarios()) {
    const seed = loadScenario(s.scenario_id).scenario.seed;
    for (const arena of NEW_ARENAS) {
      const b = run({ scenario_id: s.scenario_id, seed, arena });
      const sm = b.summary();
      assert.ok(sm.winner && ['ko', 'time'].includes(sm.decision), `${s.scenario_id}/${arena}: result`);
      if (sm.decision === 'ko') assert.equal(sm.combatants.find((c) => c.name !== sm.winner).hp, 0);
      assert.ok(sm.hazards, 'hazard summary present in the new arenas');
      hz += sm.hazards.credited + sm.hazards.uncredited;
      lost += sm.combatants.reduce((t, c) => t + c.maxHp - c.hp, 0);
    }
  }
  assert.ok(hz / lost < 0.25, `hazard damage share ${(100 * hz / lost).toFixed(1)}% stays modest`);
});

// ---------------------------------------------------------------- old arenas untouched
test('original arenas are bit-identical to the pre-arena engine (72 stored sha1 baselines)', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'old_arenas_sha1.json'), 'utf8'));
  assert.equal(fx.combos.length, 72);
  assert.deepEqual([...new Set(fx.combos.map((c) => c.arena))].sort(), [...OLD_ARENAS, ...MIRRORED_PLAIN].sort());
  const kept = fx.combos.filter((c) => OLD_ARENAS.includes(c.arena));
  assert.equal(kept.length, 54);
  for (const c of kept) {
    const b = run({ scenario_id: c.scenario_id, seed: c.seed, arena: c.arena, abilities: c.abilities });
    const sm = b.summary();
    assert.equal(sm.hazards, undefined, 'no hazard state in an original arena');
    assert.equal(b.state.hazards, undefined);
    const sha1 = crypto.createHash('sha1').update(JSON.stringify([sm, b.state.events])).digest('hex');
    assert.equal(sha1, c.sha1, `${c.scenario_id}/${c.arena}/${c.seed} ${JSON.stringify(c.abilities)}`);
  }
});

// ---------------------------------------------------------------- registry / validator
test('registry + validator accept the new arena ids for every scenario and reject unknown ones', () => {
  for (const s of registry.listScenarios()) for (const arena of [...OLD_ARENAS, ...MIRRORED_PLAIN, ...NEW_ARENAS]) {
    assert.ok(registry.getScenario(s.scenario_id).arenas.includes(arena));
    const v = validatePlan({ scenario_id: s.scenario_id, seed: 3, arena });
    assert.ok(v.ok, `${s.scenario_id}/${arena}: ${JSON.stringify(v.errors)}`);
  }
  assert.equal(validatePlan({ scenario_id: 'sword_vs_bow', seed: 3, arena: 'lava_pit' }).ok, false);
  for (const id of NEW_ARENAS) {
    const a = registry.load().arenas[id];
    assert.deepEqual(Arena.validateArena(a), [], id);
    assert.ok(Arena.usesFeatures(a.arena), `${id} uses the arena features`);
    for (const [sid, bal] of Object.entries(a.balance_by_scenario || {})) {
      const spec = registry.getScenario(sid);
      assert.ok(spec, `${id}: balance for a real scenario`);
      for (const [k, m] of Object.entries(bal)) { assert.ok(spec.parameters[k], `${id}/${sid}: ${k} is a parameter`); assert.ok(m >= 0.7 && m <= 1.3, `${id}/${sid}: ${k} x${m} stays near 1`); }
    }
  }
  for (const id of OLD_ARENAS) assert.equal(Arena.usesFeatures(registry.load().arenas[id].arena), false, `${id} stays a plain stone arena`);
  for (const id of MIRRORED_PLAIN) {
    const a = registry.load().arenas[id];
    assert.deepEqual(Arena.validateArena(a), [], id);
    assert.equal(a.arena.mirror, 'seeded', `${id} mirrors per battle`);
    assert.ok(a.arena.obstacles.every((o) => !o.hazard && !o.material && !o.spring), `${id}: stone only`);
  }
});

test('twin_ledges: the high ledge lands on each side across battles (seeded mirror), from the hazard stream', () => {
  const sides = { left: 0, right: 0 };
  for (let seed = 1; seed <= 24; seed++) {
    const b = mk({ scenario_id: 'sword_vs_bow', seed, arena: 'twin_ledges' });
    const ledges = b.state.obstacles.filter((o) => o.type === 'ledge');
    assert.equal(ledges.length, 2);
    const yMin = (o) => Math.min(...o.pts.map((p) => p[1]));
    const xMid = (o) => o.pts.reduce((s, p) => s + p[0], 0) / o.pts.length;
    const high = ledges.reduce((h, o) => (yMin(o) < yMin(h) ? o : h));
    const side = xMid(high) < LAYOUT.arena.x + LAYOUT.arena.w / 2 ? 'left' : 'right';
    sides[side]++;
    assert.equal(side === 'right', b.state.hazards.mirrored, `seed ${seed}: mirror flag matches the layout`);
  }
  assert.ok(sides.left >= 6 && sides.right >= 6, JSON.stringify(sides));
});

test('arena validator rejects bad hazard / pad / pendulum parameters', () => {
  const base = JSON.parse(JSON.stringify(registry.load().arenas.spike_pit));
  const bad = (mut, re) => { const a = JSON.parse(JSON.stringify(base)); mut(a); const errs = Arena.validateArena(a); assert.ok(errs.some((e) => re.test(e)), `${re}: ${JSON.stringify(errs)}`); };
  const spikes = (a) => a.arena.obstacles.find((o) => o.material === 'spikes');
  bad((a) => { spikes(a).hazard.min_speed = 20; }, /hazard\.min_speed/);
  bad((a) => { spikes(a).hazard.max_damage = 50; }, /hazard\.max_damage/);
  bad((a) => { spikes(a).hazard.ref_speed = spikes(a).hazard.min_speed - 50; }, /ref_speed must exceed min_speed|hazard\.ref_speed/);
  bad((a) => { spikes(a).hazard.max_damage = 1; spikes(a).hazard.damage = 4; }, /max_damage must be >= damage/);
  bad((a) => { spikes(a).hazard.cooldown = 0; }, /hazard\.cooldown/);
  bad((a) => { spikes(a).hazard.instakill = true; }, /not a supported field/);
  bad((a) => { spikes(a).hazard.label = 'spikes!'; }, /label/);
  bad((a) => { delete spikes(a).hazard; }, /spikes need a hazard/);
  bad((a) => { a.arena.obstacles[0].hazard = Object.assign({}, spikes(base).hazard); }, /only allowed on spikes or a pendulum/);
  bad((a) => { spikes(a).material = 'lava'; }, /material must be one of/);
  bad((a) => { a.arena.mirror = 'random'; }, /mirror/);
  const pads = JSON.parse(JSON.stringify(registry.load().arenas.bounce_pads));
  const p0 = pads.arena.obstacles.find((o) => o.material === 'pad');
  p0.restitution = 0.9; p0.spring.kick = 0.25;
  assert.ok(Arena.validateArena(pads).some((e) => /must lose energy/.test(e)), 'a pad can never add energy');
  const pend = JSON.parse(JSON.stringify(registry.load().arenas.pendulum));
  pend.arena.obstacles.push(JSON.parse(JSON.stringify(pend.arena.obstacles.find((o) => o.type === 'pendulum'))));
  assert.ok(Arena.validateArena(pend).some((e) => /at most 1 pendulum/.test(e)));
  const pend2 = JSON.parse(JSON.stringify(registry.load().arenas.pendulum));
  pend2.arena.obstacles.find((o) => o.type === 'pendulum').amplitude = [0.9, 0.2];
  assert.ok(Arena.validateArena(pend2).some((e) => /amplitude/.test(e)));
});

// ---------------------------------------------------------------- swinging log: no free rides
// A melee fighter resting on the swinging log used to hop at an enemy below straight back
// into the log and ride it for a whole fight (pendulum sword_vs_hammer seed 138: 0 hits in
// 51 s). It now steps off the log's end. Invariant over melee-vs-melee fights (incl. 138):
// no continuous ride longer than 8 s, and every fight has real weapon exchanges.
test('pendulum: melee fighters do not ride the swinging log for long, and fights still happen', () => {
  const near = (x, y, pts) => { let best = 1e9; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [x0, y0] = pts[j], [x1, y1] = pts[i]; const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1; const k = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L2)); best = Math.min(best, Math.hypot(x - (x0 + k * dx), y - (y0 + k * dy))); } return best; };
  let worst = 0;
  for (const sid of ['sword_vs_hammer', 'sword_vs_shield', 'hammer_vs_shield']) {
    for (const seed of [138, 25, 53, 1, 2, 3, 4, 5]) {
      const b = mk({ scenario_id: sid, seed, arena: 'pendulum' });
      const st = b.state, run = {}, gap = {}, longest = {};
      while (st.phase !== 'done') {
        b.step();
        if (st.phase !== 'fight') continue;
        const lb = st.hazards.pendulums[0].body, pts = lb.vertices.map((q) => [q.x, q.y]);
        for (const c of st.combatants) {
          const on = c.body.position.y < lb.position.y && c.body.parts.some((p, i) => i > 0 && p.vertices.some((q) => near(q.x, q.y, pts) < 8));
          // a hop that lands straight back on the log (< 0.4 s off it) does not end the ride
          if (on) { run[c.name] = (run[c.name] || 0) + 1 + (gap[c.name] || 0); gap[c.name] = 0; }
          else if (run[c.name]) { gap[c.name] = (gap[c.name] || 0) + 1; if (gap[c.name] > 24) { longest[c.name] = Math.max(longest[c.name] || 0, run[c.name]); run[c.name] = 0; gap[c.name] = 0; } }
        }
      }
      for (const c of st.combatants) longest[c.name] = Math.max(longest[c.name] || 0, run[c.name] || 0);
      const ride = Math.max(0, ...Object.values(longest)) / 60;
      worst = Math.max(worst, ride);
      assert.ok(ride < 8, `${sid} s${seed}: rode the log for ${ride.toFixed(1)} s`);
      const hits = b.summary().combatants.reduce((s, c) => s + c.hitsLanded, 0);
      assert.ok(hits >= 4, `${sid} s${seed}: only ${hits} weapon hits`);
    }
  }
  assert.ok(worst > 0, 'the probe really sees fighters on the log');
});

// The log is released clear of both fighters and of the side walls (it used to start inside
// the left fighter's spawn: a LOG hit on frame 1 and a cluttered cold-open thumbnail).
test('pendulum: the log starts clear of both fighters and the walls in every matchup', () => {
  for (const sid of registry.listScenarios().map((s) => s.scenario_id)) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const b = mk({ scenario_id: sid, seed, arena: 'pendulum' });
      const st = b.state, lb = st.hazards.pendulums[0].body;
      for (const c of st.combatants) for (const p of c.body.parts.slice(1)) assert.ok(!Matter.Collision.collides(lb, p), `${sid} s${seed}: log overlaps ${c.name} at spawn`);
      const xs = lb.vertices.map((q) => q.x);
      assert.ok(Math.min(...xs) > st.inner.x0 && Math.max(...xs) < st.inner.x1, `${sid} s${seed}: log starts inside a side wall`);
      for (let i = 0; i < 20; i++) b.step();
      assert.ok(!st.events.some((e) => e.type === 'HAZARD_HIT'), `${sid} s${seed}: a log hit in the first frames`);
    }
  }
});
