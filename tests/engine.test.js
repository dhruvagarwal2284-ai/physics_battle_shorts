'use strict';
// Engine tests (no browser): scenario loading, objects, physics, damage, determinism.
const test = require('node:test');
const assert = require('node:assert/strict');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const { loadScenario, availableScenarios, UserError } = require('../engine/scenario');
const { computeDamage } = require('../engine/damage');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');

const { scenario, defs } = loadScenario('sword_vs_bow');
const mk = (seed, over = {}) => createBattle({ Matter, scenario: Object.assign({}, scenario, over), defs, objects, layout: LAYOUT, seed, fps: 60 });
const run = (seed, over = {}) => runHeadless({ Matter, scenario: Object.assign({}, scenario, over), defs, objects, layout: LAYOUT, seed, fps: 60 });
const stepN = (b, n) => { for (let i = 0; i < n; i++) b.step(); return b; };

test('scenario loads with the generic battle fields', () => {
  assert.ok(availableScenarios().includes('sword_vs_bow'));
  for (const k of ['name', 'left', 'right', 'projectile', 'duration', 'seed']) assert.ok(k in scenario, k);
  assert.equal(scenario.left, 'sword');
  assert.equal(scenario.right, 'bow');
  assert.equal(scenario.projectile, 'arrow');
  assert.ok(scenario.duration >= 30 && scenario.duration <= 60);
});

test('unknown scenario gives a user error listing the options', () => {
  assert.throws(() => loadScenario('xyz'), (e) => e instanceof UserError && /Unknown scenario: xyz/.test(e.message) && /- sword_vs_bow/.test(e.message));
});

test('combatants are dynamic compound Matter bodies with the declared parts', () => {
  const b = mk(1);
  const [sword, bow] = b.state.combatants;
  assert.equal(sword.name, 'sword');
  assert.equal(bow.name, 'bow');
  for (const c of [sword, bow]) {
    assert.equal(c.body.isStatic, false);
    assert.ok(c.body.mass > 0 && c.body.inertia > 0);
    assert.ok(Matter.Composite.allBodies(b.state.engine.world).includes(c.body));
    assert.ok(c.body.parts.some((p) => p.label === 'hub'), 'has a hub (health medallion) part');
  }
  assert.deepEqual(sword.body.parts.slice(1).map((p) => p.label).sort(), ['blade', 'guard', 'hub', 'pommel']);
  assert.ok(bow.body.parts.filter((p) => p.label === 'limb').length >= 4);
});

test('gravity pulls bodies down through the physics engine', () => {
  const b = mk(1);
  assert.ok(b.state.engine.gravity.y > 0);
  stepN(b, b.state.countdown.releaseFrame + 1); // launch (after the countdown)
  const sword = b.state.combatants[0].body;
  const vy0 = b.velOf(sword).y;
  stepN(b, 6);
  assert.ok(b.velOf(sword).y > vy0, 'downward velocity must increase under gravity');
});

test('bodies rotate (angular velocity) during the fight', () => {
  // Spin comes from hops, impacts and tumbling (not a constant motor), so measure over a window.
  const b = mk(1);
  const peak = {};
  for (let i = 0; i < 600; i++) {
    b.step();
    for (const c of b.state.combatants) peak[c.name] = Math.max(peak[c.name] || 0, Math.abs(b.spinOf(c.body)));
  }
  for (const c of b.state.combatants) assert.ok(peak[c.name] > 3, `${c.name} spins (peak ${peak[c.name].toFixed(2)} rad/s)`);
});

test('bow fires individual arrow bodies with velocity; they are Matter bodies affected by gravity', () => {
  const b = mk(3);
  stepN(b, b.state.countdown.preFrames + Math.round((scenario.timing.fireStart + 2) * 60));
  const bow = b.state.combatants[1];
  assert.ok(bow.arrowsFired >= 1);
  const flying = b.state.projectiles.filter((p) => p.state === 'flying');
  const any = b.state.projectiles[0];
  assert.equal(any.body.label, 'arrow');
  assert.ok(any.body.mass > 0);
  if (flying.length) {
    const p = flying[0];
    const v0 = b.velOf(p.body);
    b.step();
    if (p.state === 'flying') assert.ok(b.velOf(p.body).y > v0.y - 1e-9, 'arrow accelerates downward');
  }
});

test('a full battle has many arrows, repeated damage, and a result', () => {
  const sm = run(scenario.seed).summary();
  const bow = sm.combatants.find((c) => c.name === 'bow');
  assert.ok(bow.arrowsFired >= 20, `arrows fired ${bow.arrowsFired}`);
  assert.ok((sm.counts.HIT || 0) + (sm.counts.CRITICAL_HIT || 0) >= 8, 'repeated damaging hits');
  assert.ok(sm.winner === 'sword' || sm.winner === 'bow');
  assert.ok(sm.duration >= 20 && sm.duration <= 60, `duration ${sm.duration}`);
  assert.ok(sm.combatants.some((c) => c.hp < c.maxHp));
});

test('damage model depends on impact speed and mass, and is deterministic', () => {
  const base = { base: 10, attackerMass: 2, targetMass: 20, refImpulse: (2 * 20 / 22) * 1000, multiplier: 1, resistance: 0 };
  const slow = computeDamage(scenario.damageModel, Object.assign({}, base, { impactSpeed: 500 }));
  const fast = computeDamage(scenario.damageModel, Object.assign({}, base, { impactSpeed: 1600 }));
  const heavy = computeDamage(scenario.damageModel, Object.assign({}, base, { impactSpeed: 500, attackerMass: 6 }));
  const armored = computeDamage(scenario.damageModel, Object.assign({}, base, { impactSpeed: 1600, resistance: 0.5 }));
  assert.ok(fast.amount > slow.amount);
  assert.ok(heavy.amount > slow.amount);
  assert.ok(armored.amount < fast.amount);
  assert.deepEqual(computeDamage(scenario.damageModel, Object.assign({}, base, { impactSpeed: 900 })),
    computeDamage(scenario.damageModel, Object.assign({}, base, { impactSpeed: 900 })));
});

test('logged damage events come from physical impacts', () => {
  const b = run(scenario.seed);
  const dmg = b.state.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
  assert.ok(dmg.length > 0);
  for (const e of dmg) {
    assert.ok(e.speed > 0 && e.impulse > 0, 'each hit has an impact speed and impulse');
    assert.ok(e.amount > 0, 'no zero-damage hit events');
    assert.ok(['melee', 'projectile'].includes(e.source));
  }
  assert.ok(dmg.some((e) => e.source === 'melee') && dmg.some((e) => e.source === 'projectile'));
});

test('combat event system: typed events, frame-stamped, HP consistent', () => {
  const { EV } = require('../engine/events');
  const b = run(scenario.seed);
  const ev = b.state.events;
  const known = new Set(Object.values(EV));
  for (const e of ev) {
    assert.ok(known.has(e.type), `unknown event ${e.type}`);
    assert.ok(Number.isInteger(e.frame) && e.frame >= 0);
  }
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i].frame >= ev[i - 1].frame, 'log is chronological');
  const types = new Set(ev.map((e) => e.type));
  for (const t of ['FIGHT', 'FIRE', 'HIT', 'DEFLECT', 'BOUNCE', 'LUNGE', 'DEFEATED']) assert.ok(types.has(t), `emits ${t}`);
  // Sum of damage events equals HP lost.
  for (const c of b.state.combatants) {
    const taken = ev.filter((e) => (e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.target === c.name).reduce((s, e) => s + e.amount, 0);
    assert.equal(taken, c.maxHp - c.hp, `${c.name} HP accounting`);
  }
});

test('every damaging hit spawns a floating damage number next to the impact point', () => {
  const b = mk(scenario.seed);
  let checked = 0;
  const seen = new Set();
  while (b.state.phase !== 'done' && checked < 12) {
    const before = b.state.events.length;
    b.step();
    for (const e of b.state.events.slice(before)) {
      if (e.type !== 'HIT' && e.type !== 'CRITICAL_HIT') continue;
      // Spawned on the impact side, just outside the target's HP circle (stacked when simultaneous).
      // popups live in screen space (the board is drawn scaled, engine/overlay.js boardMap); when the weapon
      // covers the near spots the number uses the second ring, still beside its fighter (< 330 px).
      const ep = b.state.fx.geom.map.pt(e.x, e.y);
      const pp = b.state.fx.popups.find((p) => p.text === `-${e.amount}` && !seen.has(p) && Math.hypot(p.x - ep.x, p.y - ep.y) < 330);
      assert.ok(pp, `popup for -${e.amount} at frame ${e.frame}`);
      seen.add(pp);
      assert.equal(!!pp.crit, !!e.crit);
      checked++;
    }
  }
  assert.ok(checked >= 5);
});

test('flying arrows point along their velocity; embedded arrows keep their impact angle', () => {
  const b = mk(scenario.seed);
  let flyingChecked = 0, embedChecked = 0;
  const embedAngle = new Map();
  while (b.state.phase !== 'done' && b.state.time < 30) {
    b.step();
    for (const p of b.state.projectiles) {
      if (p.state === 'flying') {
        const v = b.velOf(p.body);
        if (Math.hypot(v.x, v.y) < 300) continue;
        const d = Math.atan2(Math.sin(p.body.angle - Math.atan2(v.y, v.x)), Math.cos(p.body.angle - Math.atan2(v.y, v.x)));
        assert.ok(Math.abs(d) < 0.12, `arrow misaligned by ${d.toFixed(3)} rad`);
        flyingChecked++;
      } else if (p.state === 'embedded') {
        const rel = p.body.angle - p.host.body.angle;
        if (!embedAngle.has(p)) embedAngle.set(p, rel);
        else { assert.ok(Math.abs(rel - embedAngle.get(p)) < 1e-6, 'embedded arrow rotates with its host'); embedChecked++; }
      }
    }
  }
  assert.ok(flyingChecked > 100 && embedChecked > 10, `checked ${flyingChecked} flying, ${embedChecked} embedded`);
});

test('pixel sprites share one art spec and colliders stay inside the sprite', () => {
  const S = require('../engine/shapes');
  for (const name of ['sword', 'bow', 'arrow']) {
    const o = objects[name], sp = o.sprite;
    assert.ok(sp && sp.px.length === sp.h && sp.px[0].length === sp.w, `${name} sprite grid`);
    // Every non-empty pixel is either the shared outline or a flat palette colour (no gradients/alpha).
    for (const row of sp.px) for (const c of row) if (c) assert.match(c, /^#[0-9a-f]{6}$/i);
    const body = o.build(Matter, 0, 0, defs[name]);
    const org = body.plugin.origin;
    const minX = (-sp.ox - 0.5) * S.PIX, maxX = (sp.w - sp.ox - 0.5) * S.PIX;
    const minY = (-sp.oy - 0.5) * S.PIX, maxY = (sp.h - sp.oy - 0.5) * S.PIX;
    for (const part of body.parts.slice(1)) {
      if (part.label === 'hub') continue; // the HP circle is drawn over the grip
      for (const v of part.vertices) {
        const lx = v.x - (body.position.x + org.x), ly = v.y - (body.position.y + org.y);
        assert.ok(lx >= minX - 1 && lx <= maxX + 1 && ly >= minY - 1 && ly <= maxY + 1, `${name}/${part.label} vertex outside sprite`);
      }
    }
  }
});

test('arrow system: active cap and cleanup keep the arena readable', () => {
  const b = mk(3);
  const bowDef = defs.bow.weapon;
  let peakFlying = 0, peakAlive = 0;
  while (b.state.phase !== 'done') {
    b.step();
    const alive = b.state.projectiles.filter((p) => p.state !== 'gone');
    peakFlying = Math.max(peakFlying, alive.filter((p) => p.state === 'flying').length);
    peakAlive = Math.max(peakAlive, alive.length);
    for (const p of alive) {
      const { x, y } = p.body.position;
      assert.ok(x > b.state.inner.x0 - 200 && x < b.state.inner.x1 + 200 && y > b.state.inner.y0 - 200 && y < b.state.inner.y1 + 200, 'no arrow far outside arena');
    }
  }
  assert.ok(peakFlying <= (bowDef.maxActive || 99), `flying ${peakFlying}`);
  assert.ok(peakAlive <= (bowDef.maxActive || 99) + (scenario.maxLitter || 30) + 4, `alive ${peakAlive}`);
  assert.ok(b.state.combatants[1].arrowsFired > peakAlive, 'spent arrows are cleaned up');
});

test('same seed => identical battle; different seed => different battle', () => {
  const a = JSON.stringify(run(777).summary());
  const b = JSON.stringify(run(777).summary());
  const c = JSON.stringify(run(778).summary());
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('changing mass changes the outcome trajectory', () => {
  const heavy = JSON.parse(JSON.stringify(defs));
  heavy.sword.density *= 3;
  const a = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 5, fps: 60 });
  const b = runHeadless({ Matter, scenario, defs: heavy, objects, layout: LAYOUT, seed: 5, fps: 60 });
  assert.notEqual(JSON.stringify(a.summary()), JSON.stringify(b.summary()));
});

test('bodies stay inside the arena', () => {
  const inner = mk(1).state.inner;
  const b = mk(9);
  let maxOut = 0;
  while (b.state.phase !== 'done') {
    b.step();
    for (const c of b.state.combatants) {
      const { x, y } = c.body.position;
      maxOut = Math.max(maxOut, inner.x0 - x, x - inner.x1, inner.y0 - y, y - inner.y1);
    }
  }
  assert.ok(maxOut <= 0, `combatant centre left the arena by ${maxOut}px`);
});

test('fights end naturally: 20-60 s, mostly by KO, median well inside the Shorts window', () => {
  const durs = [], kos = [];
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const sm = run(seed).summary();
    durs.push(sm.duration); kos.push(sm.decision === 'ko');
    assert.ok(sm.duration >= 20 && sm.duration <= 60, `seed ${seed}: ${sm.duration}`);
  }
  durs.sort((a, b) => a - b);
  const median = (durs[4] + durs[5]) / 2;
  assert.ok(median >= 32 && median <= 52, `median ${median}`);
  assert.ok(kos.filter(Boolean).length >= 7, 'most fights end in a KO');
});

test('damage follows the physics of the impact (faster/direct = more)', () => {
  const b = run(scenario.seed);
  const hits = b.state.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
  assert.ok(hits.length >= 8);
  for (const e of hits) {
    assert.ok(e.speed > 0 && e.impulse > 0 && e.factor > 0);
    assert.ok(e.angleFactor >= 0.45 && e.angleFactor <= 1, `angle factor ${e.angleFactor}`);
  }
  // Same weapon power, same masses: a glancing blow does less than a direct one, and a fast one more than a slow one.
  const hit = { base: 8, attackerMass: 3, targetMass: 8, refImpulse: (3 * 8 / 11) * 900, resistance: 0 };
  const dmg = (speed, angle) => computeDamage(scenario.damageModel, Object.assign({}, hit, { impactSpeed: speed, multiplier: angle })).amount;
  assert.ok(dmg(900, 1) > dmg(900, 0.5), 'glancing < direct');
  assert.ok(dmg(1500, 1) > dmg(500, 1), 'fast > slow');
});

// ---------------------------------------------------------------------------
// Uncertainty / fairness (this pass): outcomes come from mechanics, not rubber-banding.
// ---------------------------------------------------------------------------
const { battleReport, aggregate } = require('../engine/report');
const reportFor = (seed) => { const b = run(seed); return battleReport(b.summary(), b.state.events, { fightStart: b.state.fightStart }); };

test('no rubber-banding: damage scaling is identical for both fighters and ignores who is ahead', () => {
  const b = run(scenario.seed);
  // Every hit's multiplier chain = angle factor x heat; heat depends only on total hits + clock.
  const hits = b.state.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
  let total = 0;
  for (const e of hits) {
    const H = scenario.heat;
    const expected = Math.min(H.max, 1 + H.perHit * total + (H.perSecond ? H.perSecond * Math.max(0, (e.frame - b.state.countdown.preFrames) / 60 - (H.from || 0)) : 0));
    const base = e.source === 'melee' ? defs.sword.weapon.basePower : defs.bow.weapon.damage;
    const raw = base * e.factor * e.angleFactor * expected * (e.crit ? scenario.damageModel.critMultiplier : 1);
    const want = Math.min(scenario.damageModel.maxDamage, Math.max(scenario.damageModel.minDamage, Math.round(raw)));
    assert.equal(e.amount, Math.min(want, e.amount + e.hpLeft), `hit at ${e.t.toFixed(2)}s follows the neutral formula`);
    total++;
  }
  assert.ok(total >= 8);
});

test('both fighters are viable and outcomes stay uncertain across seeds', () => {
  const reports = [];
  for (let s = 1; s <= 20; s++) reports.push(reportFor(s));
  const a = aggregate(reports);
  const sword = reports.filter((r) => r.winner === 'sword').length, bow = reports.filter((r) => r.winner === 'bow').length;
  assert.ok(sword >= 6 && bow >= 6, `wins sword ${sword} / bow ${bow}`);
  assert.ok(reports.filter((r) => r.decision === 'ko').length >= 15, 'most end by KO');
  assert.ok(a.winner_hp.close_le25 >= 4, `close finishes: ${a.winner_hp.close_le25}`);
  assert.ok(a.decided_late_ge60 >= 8, `fights still open past 60%: ${a.decided_late_ge60}`);
  assert.ok(reports.some((r) => r.early_leader_won === false), 'at least one comeback');
  assert.ok(new Set(reports.map((r) => r.hits)).size >= 5, 'hit counts vary');
});

test('battle report has the development metrics and near misses come from real trajectories', () => {
  const b = run(scenario.seed);
  const r = battleReport(b.summary(), b.state.events, { fightStart: b.state.fightStart });
  for (const k of ['winner', 'duration', 'hits', 'damage_by', 'remaining_hp', 'largest_hit', 'critical_hits', 'near_misses', 'projectiles', 'major_events', 'lead_changes', 'decided_at'])
    assert.ok(k in r, k);
  const near = b.state.events.filter((e) => e.type === 'NEAR_MISS');
  assert.ok(near.length >= 1);
  for (const e of near) assert.ok(e.dist > 0 && e.dist < 80 && ['arrow', 'strike'].includes(e.kind));
  const classes = new Set(b.state.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT').map((e) => e.cls));
  for (const c of classes) assert.ok(['glancing', 'normal', 'solid', 'critical'].includes(c));
});

// ---------------------------------------------------------------------------
// Sword navigation: it must not get stuck low under the bow (physics, not scripting).
// ---------------------------------------------------------------------------
test('sword is not trapped low for long stretches and reaches the upper arena', () => {
  let longTraps = 0, upperFights = 0, escapes = 0;
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  for (const seed of seeds) {
    const b = mk(seed), st = b.state, sw = st.combatants[0], bow = st.combatants[1];
    const H = st.inner.y1 - st.inner.y0;
    let low = 0, gap = 0, upper = 0, frames = 0;
    while (st.phase !== 'done') {
      b.step();
      if (st.phase !== 'fight') continue;
      frames++;
      const hf = (st.inner.y1 - sw.body.position.y) / H;
      const trapped = hf < 0.25 && sw.body.position.y - b.hubWorld(bow).y > 250;
      if (trapped) { low += 1 / 60; gap = 0; } else { gap += 1 / 60; if (gap > 0.5) { if (low > 6) longTraps++; low = 0; } }
      if (hf > 0.5) upper++;
    }
    if (low > 6) longTraps++;
    if (upper / frames > 0.15) upperFights++;
    escapes += b.summary().combatants[0].escapes;
  }
  assert.equal(longTraps, 0, 'no trap longer than 6 s');
  assert.ok(upperFights >= 9, `sword spends >15% of the fight in the upper half in ${upperFights}/12 fights`);
  assert.ok(escapes > 0, 'the escape impulse is actually used');
});

test('escape is a single physical impulse, only after being stuck, and never teleports', () => {
  const b = mk(scenario.seed), st = b.state, sw = st.combatants[0];
  const E = defs.sword.nav.escape;
  let checked = 0;
  while (st.phase !== 'done') {
    const n0 = st.events.length;
    const before = { x: sw.body.position.x, y: sw.body.position.y };
    b.step();
    for (const e of st.events.slice(n0)) {
      if (e.type !== 'ESCAPE') continue;
      checked++;
      assert.ok(-e.vy >= E.vyMin - 1 && -e.vy <= E.vyMax + 1, 'upward speed within configured range');
      assert.ok(Math.abs(e.vx) <= (E.vxCap || 900) + 1, 'horizontal speed capped');
      // On the escape frame the body moves only by its new velocity (plus the 3 px lift-off): no teleport.
      const p = sw.body.position, v = Math.hypot(e.vx, e.vy);
      assert.ok(Math.hypot(p.x - before.x, p.y - before.y) <= v / 60 + 12, 'escape frame displacement is physical');
    }
  }
  const esc = st.events.filter((e) => e.type === 'ESCAPE');
  for (let i = 1; i < esc.length; i++) assert.ok(esc[i].t - esc[i - 1].t >= E.cooldown - 0.05, 'escape cooldown respected');
  assert.ok(checked >= 1);
});

test('the centre ledge has sloped faces (not a flat ceiling) and is still solid', () => {
  const b = mk(1);
  const ledge = b.state.obstacles.find((o) => o.type === 'ledge');
  assert.ok(ledge && ledge.pts.length >= 6, 'bevelled / keeled profile');
  const ys = ledge.pts.map((p) => p[1]).sort((a, b) => b - a);
  assert.ok(ys[0] - ys[1] > 20, 'underside comes to a point (keel)');
  assert.ok(ledge.body.isStatic);
});
