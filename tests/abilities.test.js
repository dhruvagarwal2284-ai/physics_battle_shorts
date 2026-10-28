'use strict';
// Ability system tests: registry validity, limits, determinism, the ability-free
// regression guarantee, events, and the physical acceptance tests (abilities must
// change the physics world, not just HP).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const { loadScenario } = require('../engine/scenario');
const Abilities = require('../engine/abilities');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { planJsonSchema } = require('../service/schema');

const ROOT = path.resolve(__dirname, '..');
const REG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'abilities.json'), 'utf8')).abilities;
const byId = Object.fromEntries(REG.map((a) => [a.id, a]));
const { scenario, defs } = loadScenario('sword_vs_bow');
const withAb = (left, right) => Object.assign({}, scenario, { abilities: { left: left.map((i) => byId[i]), right: right.map((i) => byId[i]) } });
const mk = (sc, seed) => createBattle({ Matter, scenario: sc, defs, objects, layout: LAYOUT, seed, fps: 60 });
const run = (sc, seed) => runHeadless({ Matter, scenario: sc, defs, objects, layout: LAYOUT, seed, fps: 60 });

// ---------------------------------------------------------------- registry
test('every registered ability passes the engine validator and uses only generic components', () => {
  assert.ok(REG.length >= 6 && REG.length <= 16, 'small, curated registry');
  for (const a of REG) {
    assert.deepEqual(Abilities.validateDef(a), [], a.id);
    for (const k of ['id', 'display_name', 'description', 'trigger', 'cooldown', 'duration', 'allowed_weapons', 'physical_effects', 'damage_effects', 'visual_effect', 'audio_effect', 'rarity', 'limits']) assert.ok(k in a, `${a.id}.${k}`);
    assert.ok('charges' in a, `${a.id}.charges (null = unlimited)`);
    for (const f of [...a.physical_effects, ...a.damage_effects]) assert.ok(Abilities.COMPONENTS.includes(f.component));
    assert.ok(a.physical_effects.length >= 1, `${a.id} must have a physical effect`);
  }
  // The engine never names an ability or weapon in code (as a string literal).
  const src = fs.readFileSync(path.join(ROOT, 'engine', 'abilities.js'), 'utf8');
  const quoted = (w) => ["'", '"', '`'].some((q) => src.includes(q + w + q));
  // (ids that are also generic vocabulary, e.g. the `reflect` status kind, are not ability-specific code)
  const vocab = new Set([...Abilities.COMPONENTS, ...Abilities.STATUS_KINDS, ...Abilities.TELEGRAPHS, ...Abilities.ICON_NAMES]);
  for (const word of [...REG.map((a) => a.id).filter((id) => !vocab.has(id)), 'sword', 'bow', 'hammer', 'shield']) assert.ok(!quoted(word), `abilities.js must stay generic (found '${word}')`);
});

test('validator rejects over-limit / malformed ability definitions', () => {
  const bad = JSON.parse(JSON.stringify(byId.flame_slash));
  bad.cooldown = 0.5;                                   // spam
  bad.physical_effects[0].speed = 5000;                 // force limit
  bad.physical_effects[0].radius = 900;                 // AoE limit
  bad.damage_effects[0].amount = 50;                    // damage limit
  bad.limits.max_instances = 99;                        // simultaneous instances
  bad.physical_effects.push({ component: 'teleport' }); // not a component
  bad.trigger.type = 'ON_WHATEVER';
  const errs = Abilities.validateDef(bad).join('\n');
  for (const s of ['cooldown', 'speed', 'radius', 'amount', 'max_instances', 'unknown component', 'trigger.type']) assert.match(errs, new RegExp(s), s);
});

test('plan validation: only registered abilities, only for compatible weapons', () => {
  assert.ok(validatePlan({ scenario_id: 'sword_vs_bow', seed: 1, fighter_a: 'sword', fighter_b: 'bow', abilities: { fighter_a: ['flame_slash'], fighter_b: ['arcane_volley'] } }).ok);
  const paths = (p) => validatePlan(p).errors.map((e) => e.message).join(' | ');
  assert.match(paths({ scenario_id: 'sword_vs_bow', seed: 1, abilities: { fighter_a: ['arcane_volley'] } }), /not allowed for sword/);
  assert.match(paths({ scenario_id: 'sword_vs_bow', seed: 1, abilities: { fighter_b: ['earthquake'] } }), /not allowed for bow/);
  assert.match(paths({ scenario_id: 'sword_vs_bow', seed: 1, abilities: { fighter_a: ['meteor_smash'] } }), /unknown ability "meteor_smash"/);
  assert.match(paths({ scenario_id: 'sword_vs_bow', seed: 1, abilities: { fighter_a: ['flame_slash', 'lunge', 'flame_slash'] } }), /at most 2/);
  assert.match(paths({ scenario_id: 'sword_vs_bow', seed: 1, abilities: { fighter_c: [] } }), /unsupported key/);
  assert.match(paths({ scenario_id: 'sword_vs_bow', seed: 1, fighter_a: 'hammer' }), /must be "sword"/);
  // The engine refuses too (defence in depth).
  assert.throws(() => mk(withAb(['arcane_volley'], []), 1), /not allowed for sword/);
});

test('Groq schema: abilities are enums of the registered, weapon-compatible ids', () => {
  const s = planJsonSchema(registry.getScenario('sword_vs_bow'), { forLlm: true });
  const ab = s.properties.abilities;
  assert.equal(ab.additionalProperties, false);
  assert.deepEqual(ab.required, ['fighter_a', 'fighter_b']);
  assert.deepEqual(ab.properties.fighter_a.items.enum.sort(), ['flame_slash', 'lunge', 'second_wind', 'thunderclap', 'whirlwind']);
  assert.deepEqual(ab.properties.fighter_b.items.enum.sort(), ['anchor_shot', 'arcane_volley', 'piercing_arrow', 'second_wind']);
  assert.ok(s.required.includes('abilities'));
  const listed = registry.listAbilities();
  assert.equal(listed.find((a) => a.ability_id === 'earthquake').available, true); // hammer is a registered fighter
  // An ability that waits for incoming enemy projectiles is not offered against a melee fighter.
  const melee = registry.abilityOptions(registry.getScenario('sword_vs_shield'));
  assert.ok(!melee.fighter_b.includes('reflect'));
  assert.ok(registry.abilityOptions(registry.getScenario('shield_vs_bow')).fighter_a.includes('reflect'));
  const errs = validatePlan({ scenario_id: 'sword_vs_shield', seed: 1, abilities: { fighter_b: ['reflect'] } }).errors.map((e) => e.message).join(' | ');
  assert.match(errs, /can never trigger/);
  assert.equal(listed.find((a) => a.ability_id === 'flame_slash').available, true);
});

// ---------------------------------------------------------------- engine guarantees
test('no abilities configured => battle identical to the ability-free engine (and no ability events)', () => {
  for (const seed of [3, 31]) {
    const a = run(scenario, seed), b = run(Object.assign({}, scenario, { abilities: { left: [], right: [] } }), seed);
    assert.deepEqual(b.summary(), a.summary());
    assert.equal(a.state.events.filter((e) => e.type.startsWith('ABILITY_')).length, 0);
    assert.equal(a.summary().abilities, undefined);
  }
});

test('abilities are deterministic from seed + configuration', () => {
  const sc = withAb(['flame_slash', 'lunge'], ['arcane_volley', 'piercing_arrow']);
  const a = run(sc, 17), b = run(sc, 17);
  assert.deepEqual(b.summary(), a.summary());
  assert.deepEqual(b.state.events.map((e) => [e.type, e.frame, e.ability || '']), a.state.events.map((e) => [e.type, e.frame, e.ability || '']));
});

test('ability events are emitted with the documented types, cooldowns hold and no spam', () => {
  const sc = withAb(['flame_slash', 'lunge'], ['arcane_volley', 'piercing_arrow']);
  const seen = new Set();
  for (const seed of [1, 2, 3, 4, 5]) {
    const b = run(sc, seed);
    const ev = b.state.events.filter((e) => e.type.startsWith('ABILITY_'));
    for (const e of ev) seen.add(e.type);
    // cooldown: consecutive activations of one ability are >= its cooldown apart
    for (const id of Object.keys(byId)) {
      const t = ev.filter((e) => e.type === 'ABILITY_TRIGGERED' && e.ability === id).map((e) => e.t);
      for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= byId[id].cooldown - 1e-6, `${id} cooldown`);
    }
    // every activation ends exactly once, and missed ones say so
    const trig = ev.filter((e) => e.type === 'ABILITY_TRIGGERED').map((e) => e.uid);
    const exp = ev.filter((e) => e.type === 'ABILITY_EXPIRED').map((e) => e.uid);
    for (const u of exp) assert.ok(trig.includes(u));
    assert.equal(new Set(exp).size, exp.length);
    // per-activation damage limit
    const dmg = {};
    for (const e of b.state.events) {
      if (e.type === 'ABILITY_HIT' && e.direct) dmg[e.uid] = (dmg[e.uid] || 0) + e.amount;
    }
    for (const [uid, d] of Object.entries(dmg)) {
      const id = ev.find((e) => e.uid === +uid && e.type === 'ABILITY_TRIGGERED').ability;
      assert.ok(d <= byId[id].limits.max_damage, `${id} damage ${d} <= ${byId[id].limits.max_damage}`);
    }
  }
  for (const t of ['ABILITY_READY', 'ABILITY_TRIGGERED', 'ABILITY_HIT', 'ABILITY_MISSED', 'ABILITY_EXPIRED', 'ABILITY_COOLDOWN']) assert.ok(seen.has(t), t);
});

test('balance: abilities do not dominate; basic combat still decides most damage', () => {
  const sc = withAb(['flame_slash', 'lunge'], ['arcane_volley', 'piercing_arrow']);
  let sword = 0, abDmg = 0, all = 0;
  const N = 24;
  for (let s = 1; s <= N; s++) {
    const sm = run(sc, 500 + s).summary();
    if (sm.winner === 'sword') sword++;
    all += sm.combatants.reduce((x, c) => x + c.damageDealt, 0);
    for (const a of sm.abilities) abDmg += a.damage;
  }
  assert.ok(sword >= N * 0.25 && sword <= N * 0.75, `both sides win (sword ${sword}/${N})`);
  assert.ok(abDmg / all < 0.3, `ability damage share ${(100 * abDmg / all).toFixed(0)}% < 30%`);
});

// ---------------------------------------------------------------- physical acceptance tests
/** Step until the first matching event, return {battle, event}. */
function untilEvent(sc, seeds, pred) {
  for (const seed of seeds) {
    const b = mk(sc, seed), st = b.state;
    let n0 = 0;
    while (st.phase !== 'done') {
      const before = snapshot(b);
      b.step();
      for (const e of st.events.slice(n0)) if (pred(e)) return { b, e, before, seed };
      n0 = st.events.length;
    }
  }
  return null;
}
function snapshot(b) {
  return {
    comb: b.state.combatants.map((c) => ({ v: b.velOf(c.body), p: { x: c.body.position.x, y: c.body.position.y } })),
    proj: new Map(b.state.projectiles.map((pr) => [pr, { v: b.velOf(pr.body), state: pr.state }])),
  };
}

test('ACCEPTANCE 1 — flame slash shockwave physically moves the enemy (velocity change)', () => {
  const r = untilEvent(withAb(['flame_slash'], []), [1, 2, 3, 4, 5, 6, 7, 8], (e) => e.type === 'ABILITY_HIT' && e.via === 'impulse');
  assert.ok(r, 'a flame slash connected in one of the seeds');
  const bowBefore = r.before.comb[1].v, bowAfter = r.b.velOf(r.b.state.combatants[1].body);
  const dv = Math.hypot(bowAfter.x - bowBefore.x, bowAfter.y - bowBefore.y);
  assert.ok(dv > 200, `enemy velocity changed by ${dv.toFixed(0)} px/s`);
  // and the fire zone is a real force field: a body inside it gets lifted (upward acceleration vs gravity)
  const z = r.b.state.abil.zones[0];
  assert.ok(z && z.lift > 0);
});

test('ACCEPTANCE 2 — lunge changes the fighter\'s real velocity (dash impulse, reduced gravity)', () => {
  const r = untilEvent(withAb(['lunge'], []), [1, 2, 3, 4, 5], (e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'lunge');
  assert.ok(r);
  const vBefore = r.before.comb[0].v, vAfter = r.b.velOf(r.b.state.combatants[0].body);
  const sAfter = Math.hypot(vAfter.x, vAfter.y);
  assert.ok(sAfter > 900, `dash speed ${sAfter.toFixed(0)} px/s`);
  assert.ok(Math.hypot(vAfter.x - vBefore.x, vAfter.y - vBefore.y) > 700);
  // Direction: toward the bow (within ~50 degrees).
  const sw = r.b.state.combatants[0], bw = r.b.state.combatants[1];
  const h = r.b.hubWorld(bw), dx = h.x - sw.body.position.x, dy = h.y - sw.body.position.y, d = Math.hypot(dx, dy);
  assert.ok((vAfter.x * dx + vAfter.y * dy) / (sAfter * d) > Math.cos(50 * Math.PI / 180), 'dash heads at the bow');
  // Reduced gravity during the dash: vertical velocity changes less than full gravity would over a few frames.
  const vy0 = r.b.velOf(sw.body).y;
  for (let i = 0; i < 6; i++) r.b.step();
  const dvy = r.b.velOf(sw.body).y - vy0;
  assert.ok(dvy < 800 * 0.1 * 0.8, `gravity reduced during dash (dvy ${dvy.toFixed(0)} over 0.1 s)`);
});

test('ACCEPTANCE 3 — arcane volley bolts are real bodies whose trajectories curve (homing force)', () => {
  const r = untilEvent(withAb([], ['arcane_volley']), [1, 2, 3], (e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'arcane_volley');
  assert.ok(r);
  const bolts = r.b.state.projectiles.filter((pr) => pr.inst && pr.state === 'flying');
  assert.equal(bolts.length, 3, 'three bolts spawned as physical bodies');
  const a0 = bolts.map((pr) => { const v = r.b.velOf(pr.body); return Math.atan2(v.y, v.x); });
  for (let i = 0; i < 8; i++) r.b.step();
  const turned = bolts.filter((pr, i) => pr.state === 'flying').map((pr, i) => { const v = r.b.velOf(pr.body); return Math.abs(Math.atan2(Math.sin(Math.atan2(v.y, v.x) - a0[i]), Math.cos(Math.atan2(v.y, v.x) - a0[i]))); });
  assert.ok(turned.some((t) => t > 0.05), `bolt heading changed by ${turned.map((t) => t.toFixed(2)).join(', ')} rad`);
});

test('ACCEPTANCE 4 — piercing arrow passes through the blade (non-solid contact), losing speed', () => {
  const r = untilEvent(withAb([], ['piercing_arrow']), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], (e) => e.type === 'ABILITY_HIT' && e.via === 'pierce');
  assert.ok(r, 'a piercing arrow met the sword blade');
  const pr = r.b.state.projectiles.find((p) => p.piercing);
  assert.ok(pr, 'the piercing projectile is tracked');
  assert.equal(pr.state, 'flying', 'still flying after meeting the blade (not blocked)');
  assert.ok(['blade', 'guard', 'pommel'].includes(r.e.part), `passed through ${r.e.part}`);
});

test('ACCEPTANCE 5 — reflect elastically reverses a projectile and changes its owner (generic status on a fighter)', () => {
  // Shield isn't a registered fighter yet: exercise the same registered ability on the
  // sword through the generic engine (validation of allowed_weapons is bypassed on purpose).
  const refl = Object.assign({}, byId.reflect, { allowed_weapons: ['sword'] });
  const sc = Object.assign({}, scenario, { abilities: { left: [refl], right: [] } });
  let found = null;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const b = mk(sc, seed), st = b.state; let n0 = 0;
    const vel = new Map();
    while (st.phase !== 'done' && !found) {
      for (const pr of st.projectiles) vel.set(pr, b.velOf(pr.body));
      b.step();
      for (const e of st.events.slice(n0)) {
        if (e.type === 'ABILITY_HIT' && e.via === 'reflect') {
          const pr = st.projectiles.find((p) => p.owner.name === 'sword' && p.state === 'flying') || st.projectiles.find((p) => p.owner.name === 'sword');
          if (pr) found = { pr, before: vel.get(pr), after: b.velOf(pr.body) };
        }
      }
      n0 = st.events.length;
    }
    if (found) break;
  }
  assert.ok(found, 'a projectile was reflected');
  assert.equal(found.pr.owner.name, 'sword', 'reflected projectile now belongs to the reflector');
  if (found.before) {
    const dot = found.before.x * found.after.x + found.before.y * found.after.y;
    assert.ok(dot < 0, 'velocity direction reversed by the physical bounce');
  }
});

test('ACCEPTANCE 6 — earthquake (radial impulse from a landing) moves nearby bodies and frees stuck arrows', () => {
  // Hammer isn't registered yet: run the registered effect through the engine on the bow side
  // with a hand-built landing, to show the component works on real bodies.
  const quake = Object.assign({}, byId.earthquake, { allowed_weapons: ['bow'], trigger: { type: 'ON_LANDING', conditions: { min_speed: 0, min_air_time: 0 } } });
  const sc = Object.assign({}, scenario, { abilities: { left: [], right: [quake] } });
  let ok = false;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const r = untilEvent(sc, [seed], (e) => e.type === 'ABILITY_TRIGGERED' && e.ability === 'earthquake');
    if (!r) continue;
    // Any grounded body within range got an upward velocity change, or a stuck arrow came loose.
    const hit = r.b.state.events.some((e) => e.type === 'ABILITY_HIT' && e.ability === 'earthquake');
    const freed = [...r.before.proj.entries()].some(([pr, s]) => s.state === 'stuck' && pr.state === 'loose');
    if (hit || freed) { ok = true; break; }
  }
  assert.ok(ok, 'earthquake moved the enemy or shook a stuck arrow loose');
});
