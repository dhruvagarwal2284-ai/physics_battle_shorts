// Season 2 WS2: the exhibition-only fighters FLAIL (purple) and SPEAR (teal).
// Registry (exhibition only, never on a roster), real bodies + colliders aligned with the
// sprites, safe spawns in every arena, physics-only behaviour (thrust impulse along the shaft,
// a real chain), determinism, Node vs Chromium identity, abilities that can trigger, SFX.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const S = require('../engine/shapes');

const NEW = ['flail', 'spear'];
const OLD = ['sword', 'bow', 'hammer', 'shield'];
const EXH = registry.listScenarios().filter((s) => s.exhibition_only);
const ARENAS = Object.keys(registry.load().arenas).sort();
const A = LAYOUT.arena;
const inner = { x0: A.x + A.border / 2, y0: A.y + A.border / 2, x1: A.x + A.w - A.border / 2, y1: A.y + A.h - A.border / 2 };
const plan = (o) => { const v = validatePlan(Object.assign({ duration: 55 }, o)); assert.ok(v.ok, JSON.stringify(v.errors)); return v.plan; };
const battle = (p) => { const { scenario, defs } = registry.resolve(p); return createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: p.seed, fps: 60 }); };
const inside = (p, m = 0) => p.x >= inner.x0 - m && p.x <= inner.x1 + m && p.y >= inner.y0 - m && p.y <= inner.y1 + m;

test('registry: 8 exhibition matchups (flail/spear vs the 4 S1 weapons), never official', () => {
  const ids = EXH.map((s) => s.scenario_id).sort();
  const want = [];
  for (const x of NEW) for (const o of OLD) want.push(`${x}_vs_${o}`);
  assert.deepEqual(ids.filter((id) => /^(flail|spear)_vs_/.test(id)), want.sort());
  for (const s of EXH.filter((x) => NEW.includes(x.fighters[0]))) {
    assert.equal(s.exhibition_only, true);
    const base = require(`../${registry.getScenario(s.scenario_id).base}`);
    assert.equal(base.exhibition_only, true, s.scenario_id + ' scenario file flag');
  }
  // no official (rotation / roster) matchup has a new fighter
  for (const s of registry.listScenarios().filter((x) => !x.exhibition_only)) for (const f of s.fighters) assert.ok(!NEW.includes(f), s.scenario_id);
  const season = require('../service/season');
  for (const m of season.registeredMatchups()) for (const f of m.fighters) assert.ok(!NEW.includes(f));
});

test('objects: real Matter bodies, colliders inside the sprite (halfway into the outline), team hues', () => {
  const objs = require('../data/objects.json');
  const hue = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return 0; let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; return h < 0 ? h + 360 : h; };
  assert.ok(Math.abs(hue(objs.flail.color) - 280) < 15, 'flail purple ' + hue(objs.flail.color));
  assert.ok(Math.abs(hue(objs.spear.color) - 175) < 12, 'spear teal ' + hue(objs.spear.color));
  for (const name of NEW) {
    const o = objects[name];
    const body = o.build(Matter, 500, 500, objs[name]);
    assert.ok(body.parts.length > 2, name + ' compound');
    const sp = o.sprite, P = S.PIX;
    // sprite pixel box (with the 1-px outline) in the body's local frame
    const box = { x0: (-sp.ox - 0.5) * P, x1: (sp.w - sp.ox - 0.5) * P, y0: (-sp.oy - 0.5) * P, y1: (sp.h - sp.oy - 0.5) * P };
    const org = body.plugin.origin;
    for (const part of body.parts.slice(1)) {
      if (part.label === 'hub') continue; // the HP circle sits over the grip
      for (const v of part.vertices) {
        const lx = v.x - body.position.x - org.x, ly = v.y - body.position.y - org.y;
        assert.ok(lx >= box.x0 - 1 && lx <= box.x1 + 1 && ly >= box.y0 - 1 && ly <= box.y1 + 1, `${name}.${part.label} vertex outside the sprite`);
      }
    }
  }
  // the spear's point reaches the sprite's tip (collider halfway into the outline)
  const G = objects.spear.geometry, sp = objects.spear.sprite;
  assert.equal(G.tipX, (sp.w - sp.ox - 1) * S.PIX);
});

test('spawn: every new matchup x arena x ruleset x side starts with hubs inside and no overlap', () => {
  for (const s of EXH.filter((x) => NEW.includes(x.fighters[0]))) for (const arena of ARENAS) for (const rs of [undefined, 's2']) for (const swap of rs ? [false, true] : [false]) {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const b = battle(plan({ scenario_id: s.scenario_id, seed, arena, ruleset: rs, swap_sides: swap || undefined }));
      const [L, R] = b.state.combatants;
      const tag = `${s.scenario_id}/${arena}/${rs || 's1'}/${swap}/${seed}`;
      for (const c of [L, R]) {
        assert.ok(inside(b.hubWorld(c)), tag + ' hub ' + c.name);
        if (c.extra) for (const eb of c.extra.bodies) assert.ok(inside(eb.position), tag + ' chain');
      }
      const pa = L.body.parts.slice(1).concat(L.extra ? L.extra.bodies : []);
      const pb = R.body.parts.slice(1).concat(R.extra ? R.extra.bodies : []);
      for (const x of pa) for (const y of pb) assert.ok(!Matter.Collision.collides(x, y), `${tag} spawn overlap ${x.label}/${y.label}`);
    }
  }
});

test('flail: a real chain (constraints), stays connected and inside the arena; damage from the ball', () => {
  const b = battle(plan({ scenario_id: 'flail_vs_sword', seed: 3, arena: 'open', ruleset: 's2' }));
  const c = b.state.combatants.find((x) => x.name === 'flail');
  const X = c.extra;
  assert.ok(X && X.links.length >= 3 && X.ball, 'links + ball');
  assert.equal(X.constraints.length, X.links.length + 1);
  for (const k of X.constraints) assert.equal(k.label, 'chain');
  let maxStretch = 0, ballHits = 0;
  while (b.state.phase !== 'done' && b.state.frame < 60 * 60) {
    b.step();
    for (const k of X.constraints) {
      const pa = k.bodyA ? Matter.Vector.add(k.bodyA.position, k.pointA) : k.pointA;
      const pb = k.bodyB ? Matter.Vector.add(k.bodyB.position, k.pointB) : k.pointB;
      maxStretch = Math.max(maxStretch, Matter.Vector.magnitude(Matter.Vector.sub(pa, pb)) / k.length);
    }
    for (const eb of X.bodies) assert.ok(inside(eb.position, 2), 'chain inside the arena');
  }
  for (const e of b.state.events) if ((e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.attacker === 'flail') ballHits++;
  assert.ok(maxStretch < 1.4, 'chain links stay together: ' + maxStretch.toFixed(2));
  assert.ok(ballHits > 0, 'the ball lands hits');
});

test('spear: the thrust is ONE impulse along the shaft, then a recovery', () => {
  const b = battle(plan({ scenario_id: 'spear_vs_bow', seed: 2, arena: 'open', ruleset: 's2' }));
  const c = b.state.combatants.find((x) => x.name === 'spear');
  let seen = 0, prevV = null;
  while (b.state.phase !== 'done' && b.state.frame < 60 * 40 && seen < 3) {
    const n0 = b.state.events.length;
    prevV = b.velOf(c.body);
    b.step();
    const th = b.state.events.slice(n0).find((e) => e.type === 'LUNGE' && e.kind === 'thrust');
    if (!th) continue;
    seen++;
    const v = b.velOf(c.body), ax = { x: Math.cos(c.body.angle), y: Math.sin(c.body.angle) };
    const dv = { x: v.x - prevV.x, y: v.y - prevV.y }, m = Math.hypot(dv.x, dv.y);
    assert.ok(m > 500, 'a real kick ' + m);
    assert.ok((dv.x * ax.x + dv.y * ax.y) / m > 0.85, 'along the shaft');
    assert.ok(c.recover > 0.3, 'recovery after the thrust');
  }
  assert.ok(seen > 0, 'the spear thrusts');
});

test('determinism: same plan, same battle (both new weapons, s1 + s2, swapped)', () => {
  for (const p of [{ scenario_id: 'flail_vs_hammer', seed: 4, arena: 'pendulum' }, { scenario_id: 'spear_vs_shield', seed: 9, arena: 'bounce_pads', ruleset: 's2', swap_sides: true }]) {
    const pl = plan(p);
    const r = () => { const { scenario, defs } = registry.resolve(pl); const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: pl.seed, fps: 60 }); return JSON.stringify([b.summary(), b.state.events]); };
    assert.equal(r(), r());
  }
});

test('abilities: only ones that can trigger for the new weapons, and they run', () => {
  for (const s of EXH.filter((x) => NEW.includes(x.fighters[0]))) {
    const a = s.abilities.fighter_a;
    assert.ok(a.length >= 2, s.scenario_id);
    const defs = require('../data/abilities.json').abilities;
    for (const id of a) {
      const d = defs.find((x) => x.id === id);
      assert.ok(d.allowed_weapons.includes(s.fighters[0]), id);
      assert.notEqual(d.trigger.type, 'ON_BLOCK', 'no block-only trigger for a melee new weapon');
    }
    const v = validatePlan({ scenario_id: s.scenario_id, seed: 5, arena: 'open', duration: 55, abilities: { fighter_a: a.slice(0, 2), fighter_b: [] } });
    assert.ok(v.ok, JSON.stringify(v.errors));
  }
});

test('SFX: thrust / chain whip are voiced; S1 lunges are not touched', () => {
  const { synthesize } = require('../video/audio');
  const ev = (extra) => [Object.assign({ type: 'LUNGE', frame: 30, by: 'x' }, extra)];
  const energy = (events) => { const s = synthesize(events, { fps: 60, duration: 1.5, seed: 1, music: false }); let e = 0; for (const v of s) e += v * v; return e; };
  assert.equal(energy(ev({ kind: 'strike' })), 0, 'old LUNGE silent');
  assert.ok(energy(ev({ kind: 'thrust', speed: 1300 })) > 0);
  assert.ok(energy(ev({ kind: 'strike', swing: 700 })) > 0);
});

test('Node and Chromium replay the new fighters identically (and render them)', async () => {
  const { launchBrowser, openPage } = require('../video/capture');
  const cases = [
    { scenario_id: 'flail_vs_bow', arena: 'open', seed: 3, ruleset: 's2' },
    { scenario_id: 'spear_vs_hammer', arena: 'spike_pit', seed: 6, ruleset: 's2', swap_sides: true },
    { scenario_id: 'flail_vs_shield', arena: 'pendulum', seed: 2, kit: true },
    { scenario_id: 'spear_vs_sword', arena: 'ice_rink', seed: 8 },
  ];
  const browser = await launchBrowser();
  try {
    let page = null, errors = null;
    for (const c of cases) {
      const spec = registry.getScenario(c.scenario_id), opts = registry.abilityOptions(spec);
      const abilities = c.kit ? { fighter_a: opts.fighter_a.slice(0, 2), fighter_b: opts.fighter_b.slice(0, 1) } : undefined;
      const p = plan({ scenario_id: c.scenario_id, seed: c.seed, arena: c.arena, abilities, ruleset: c.ruleset, swap_sides: c.swap_sides });
      const r = registry.resolve(p);
      if (!page) ({ page, errors } = await openPage(browser, { scenario: r.scenario, defs: r.defs, seed: c.seed, fps: 60, width: 108, height: 192 }));
      const node = runHeadless({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: c.seed, fps: 60 }).summary();
      const web = await page.evaluate((x) => window.PBS_runHeadless(x), { scenario: r.scenario, defs: r.defs, seed: c.seed, fps: 60 });
      assert.deepEqual(web, node, `${c.arena}/${c.scenario_id}/${c.seed}`);
    }
    // the page (which loads both object scripts) renders a frame without errors
    const [b64] = await page.evaluate(() => window.PBS_renderRange(200, 1, 'image/png'));
    assert.ok(Buffer.from(b64, 'base64').length > 500);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
