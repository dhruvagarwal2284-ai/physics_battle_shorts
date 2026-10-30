'use strict';
// Presentation rules: countdown, ability states exposed by the engine, event-driven
// UI state, registry-driven display metadata, per-fighter ability stats.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const { loadScenario } = require('../engine/scenario');
const Abilities = require('../engine/abilities');
const G = require('../engine/glyphs');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const { buildResult } = require('../service/artifacts');

const ROOT = path.resolve(__dirname, '..');
const REG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'abilities.json'), 'utf8')).abilities;
const byId = Object.fromEntries(REG.map((a) => [a.id, a]));
const { scenario, defs } = loadScenario('sword_vs_bow');
const clone = (x) => JSON.parse(JSON.stringify(x));
const withAb = (left, right, base = scenario) => Object.assign(clone(base), { abilities: { left: left.map((i) => byId[i]), right: right.map((i) => byId[i]) } });
const mk = (sc, seed) => createBattle({ Matter, scenario: sc, defs, objects, layout: LAYOUT, seed, fps: 60 });
const run = (sc, seed) => runHeadless({ Matter, scenario: sc, defs, objects, layout: LAYOUT, seed, fps: 60 });
const FULL = [['flame_slash', 'lunge'], ['arcane_volley', 'piercing_arrow']];
// The shipped scenarios open cold (no countdown); the countdown feature stays available
// (cold_open: false) and is tested on that variant.
const withCd = (sc) => Object.assign(clone(sc), { timing: Object.assign({}, sc.timing, { cold_open: false }) });
const cdScenario = withCd(scenario);

test('countdown: 3 / 2 / 1 / FIGHT! events before the fighters are released, total pre-roll short', () => {
  const b = run(withAb(FULL[0], FULL[1], cdScenario), 7);
  const cd = b.state.events.filter((e) => e.type === 'COUNTDOWN');
  assert.deepEqual(cd.map((e) => e.label), ['3', '2', '1', 'FIGHT!']);
  const fight = b.state.events.find((e) => e.type === 'FIGHT');
  assert.ok(cd.every((e) => e.frame < fight.frame), 'countdown before the release');
  for (let i = 1; i < 3; i++) { const dt = (cd[i].frame - cd[i - 1].frame) / 60; assert.ok(dt >= 0.7 && dt <= 1.0, `stage ${i} lasts ${dt}s`); }
  const release = fight.frame / 60;
  assert.ok(release >= 3 && release <= 4.2, `battle starts at ${release}s`);
  // Nothing physical happens before the release (no hits, no fire, no ability activity).
  assert.equal(b.state.events.filter((e) => e.frame < fight.frame && e.type !== 'COUNTDOWN').length, 0);
});

test('cold open (shipped default): fighters launch on frame 1, no countdown, same battle as without one (with and without abilities)', () => {
  const off = clone(cdScenario); off.timing.countdown = false;
  for (const [cold, ref] of [[scenario, off], [withAb(...FULL), withAb(FULL[0], FULL[1], off)]]) {
    assert.equal(cold.timing.cold_open, true);
    for (const seed of [2, 9, 31]) {
      const a = run(ref, seed), b = run(cold, seed), d = b.state.countdown.preFrames;
      assert.equal(d, -(Math.round(cold.timing.intro * 60) - 1));
      const fight = b.state.events.find((e) => e.type === 'FIGHT');
      assert.equal(fight.frame, 1, 'launched on frame 1');
      assert.equal(b.state.events.filter((e) => e.type === 'COUNTDOWN').length, 0);
      const norm = (ev, k) => ev.map((e) => Object.assign({}, e, { frame: e.frame - k, t: (e.frame - k) / 60, atFrame: e.atFrame != null ? e.atFrame - k : undefined }));
      assert.deepEqual(norm(b.state.events, d), norm(a.state.events, 0), `seed ${seed}: same events, shifted`);
      assert.deepEqual(b.summary().combatants, a.summary().combatants);
      assert.deepEqual(b.summary().abilities, a.summary().abilities);
      assert.equal(b.summary().winner, a.summary().winner);
    }
  }
});

test('result_hold only moves where the video ends: same fight, video ends result_hold s after the KO', () => {
  const long = clone(scenario); delete long.timing.result_hold; // falls back to outro (old behaviour)
  for (const seed of [2, 9, 31]) {
    const a = run(long, seed), b = run(scenario, seed);
    const sa = a.summary(), sb = b.summary();
    assert.deepEqual(sb.combatants, sa.combatants); assert.equal(sb.winner, sa.winner); assert.equal(sb.koTime, sa.koTime);
    assert.deepEqual(b.state.events.filter((e) => e.frame <= b.state.koTime * 60), a.state.events.filter((e) => e.frame <= a.state.koTime * 60));
    assert.ok(Math.abs((sb.duration - sb.koTime) - scenario.timing.result_hold) <= 1 / 60 + 1e-9, `ends ${sb.duration - sb.koTime}s after the KO`);
    assert.ok(Math.abs((sa.duration - sa.koTime) - scenario.timing.outro) <= 1 / 60 + 1e-9);
  }
});

test('every shipped scenario opens cold and holds the result long enough to read the result band', () => {
  const dir = path.join(__dirname, '..', 'scenarios');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).timing;
    assert.equal(t.cold_open, true, f);
    assert.ok(t.result_hold >= (t.holdAfter != null ? t.holdAfter : 0.9) && t.result_hold < t.outro, f);
    // The result band appears 0.9 s after a KO (renderer drawResult); keep it readable >= 0.8 s.
    assert.ok(t.result_hold - 0.9 >= 0.8, `${f}: result band visible only ${(t.result_hold - 0.9).toFixed(2)} s`);
  }
  assert.equal(LAYOUT.hook.text, 'WHO WINS?');
});

test('countdown is configurable (stages, or off) and is shorter without an ability loadout', () => {
  const custom = clone(cdScenario); custom.timing.countdown = Object.assign({}, custom.timing.countdown, { stages: ['READY', '3', '2', '1', 'GO'] });
  assert.deepEqual(run(custom, 3).state.events.filter((e) => e.type === 'COUNTDOWN').map((e) => e.label), ['READY', '3', '2', '1', 'GO']);
  const off = clone(cdScenario); off.timing.countdown = false;
  const b = run(off, 3);
  assert.equal(b.state.events.filter((e) => e.type === 'COUNTDOWN').length, 0);
  assert.equal(b.state.countdown.preFrames, 0);
  assert.ok(mk(cdScenario, 1).state.countdown.preFrames < mk(withAb(FULL[0], FULL[1], cdScenario), 1).state.countdown.preFrames, 'no loadout => shorter lead-in');
});

test('with a countdown the battle is the same battle, shifted by the pre-roll (no abilities)', () => {
  const off = clone(cdScenario); off.timing.countdown = false;
  for (const seed of [2, 9]) {
    const a = run(off, seed), b = run(cdScenario, seed), pre = b.state.countdown.preFrames;
    const norm = (ev, d) => ev.filter((e) => e.type !== 'COUNTDOWN').map((e) => Object.assign({}, e, { frame: e.frame - d, t: (e.frame - d) / 60, atFrame: e.atFrame != null ? e.atFrame - d : undefined }));
    assert.deepEqual(norm(b.state.events, pre), norm(a.state.events, 0));
    assert.deepEqual(b.summary().combatants, a.summary().combatants);
    assert.equal(b.summary().frames - a.summary().frames, pre);
  }
});

test('engine exposes real ability states that follow the cooldown timers', () => {
  const b = mk(withAb(...FULL), 7), st = b.state;
  const seen = new Set();
  let checked = 0;
  while (st.phase !== 'done') {
    b.step();
    for (const s of st.abil.slots) {
      seen.add(s.state);
      assert.ok(s.progress >= 0 && s.progress <= 1);
      if (st.phase === 'intro') assert.equal(s.state, 'LOCKED');
      if (s.state === 'READY') assert.equal(s.cd, 0);
      if (s.state === 'CHARGING' || s.state === 'COOLDOWN') {
        assert.ok(s.cd > 0);
        const total = s.cycle === 0 ? (s.def.initial_cooldown != null ? s.def.initial_cooldown : s.def.cooldown) : s.def.cooldown;
        assert.ok(Math.abs(s.progress - (1 - s.cd / total)) < 1e-9, 'meter = real cooldown progress');
        checked++;
      }
    }
  }
  for (const k of ['LOCKED', 'CHARGING', 'COOLDOWN', 'READY', 'WINDUP', 'ACTIVE', 'EXPIRED']) assert.ok(seen.has(k), k);
  assert.ok(checked > 100);
});

test('telegraph: every wind-up is followed by its trigger after exactly the registered wind-up time', () => {
  // Wind-up counts simulated frames (a hit-stop freezes it, like everything physical).
  for (const seed of [1, 2, 3, 7]) {
    const b = mk(withAb(...FULL), seed), st = b.state;
    const simFrames = [0];
    while (st.phase !== 'done') { b.step(); simFrames.push(simFrames[simFrames.length - 1] + (st.hitStopped ? 0 : 1)); }
    const ev = st.events;
    for (const w of ev.filter((e) => e.type === 'ABILITY_WINDUP')) {
      const t = ev.find((e) => e.type === 'ABILITY_TRIGGERED' && e.ability === w.ability && e.frame >= w.frame);
      if (!t) continue; // fight ended during the wind-up
      assert.equal(simFrames[t.frame] - simFrames[w.frame], Math.round(byId[w.ability].windup * 60), `${w.ability} fires after its wind-up`);
      assert.ok((t.frame - w.frame) / 60 <= 0.5 + 0.35, 'telegraph stays short on screen');
    }
    // Abilities without a wind-up never emit one.
    assert.equal(ev.filter((e) => e.type === 'ABILITY_WINDUP' && !byId[e.ability].windup).length, 0);
  }
});

test('UI state is driven by the engine events (labels only for real activations, named from the registry)', () => {
  for (const seed of [4, 7]) {
    const b = mk(withAb(...FULL), seed), st = b.state;
    let n0 = 0;
    const labelled = new Set();
    while (st.phase !== 'done') {
      b.step();
      const fresh = st.events.slice(n0); n0 = st.events.length;
      for (const tg of st.fx.tags) {
        if (tg.uid == null || labelled.has(tg.uid)) continue;
        labelled.add(tg.uid);
        const trig = st.events.find((e) => e.type === 'ABILITY_TRIGGERED' && e.uid === tg.uid);
        assert.ok(trig, 'every activation label comes from an ABILITY_TRIGGERED event');
        assert.equal(tg.text, byId[trig.ability].display_name.toUpperCase() + '!');
      }
      for (const e of fresh) {
        if (e.type === 'ABILITY_READY') assert.ok(st.fx.slotFx[`${e.by}:${e.ability}`].ready < 1 / 60 + 1e-9, 'ready pulse starts on ABILITY_READY');
      }
    }
    const trig = st.events.filter((e) => e.type === 'ABILITY_TRIGGERED').map((e) => e.uid);
    assert.deepEqual([...labelled].sort((a, c) => a - c), trig.sort((a, c) => a - c), 'one label per real activation, no extras');
  }
});

test('ability display metadata comes from the registry; icons and font are valid pixel art', () => {
  for (const a of REG) {
    assert.ok(a.ui && a.ui.short && a.ui.icon, `${a.id} has ui metadata`);
    assert.ok(Abilities.ICON_NAMES.includes(a.ui.icon));
    const bm = G.iconBitmap(a.ui.icon);
    assert.equal(bm.length, 9); assert.equal(bm[0].length, 9);
    assert.ok(bm.flat().includes('o'), 'icons have the dark outline');
  }
  for (const name of Abilities.ICON_NAMES) assert.ok(G.ICONS[name], `icon ${name} authored`);
  for (const a of REG) for (const ch of (a.display_name + a.ui.short).toUpperCase()) assert.ok(G.FONT[ch], `font has "${ch}"`);
  for (const s of ['3', '2', '1', 'FIGHT!', 'READY', 'MISS', 'GO', '×3', '-12']) for (const ch of s) assert.ok(G.FONT[ch], `font has "${ch}"`);
  // The UI code never names an ability.
  const ui = ['renderer.js', 'fx.js'].map((f) => fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8')).join('\n');
  const vocab = new Set([...Abilities.COMPONENTS, ...Abilities.STATUS_KINDS, ...Abilities.TELEGRAPHS, ...Abilities.ICON_NAMES]);
  for (const a of REG) {
    if (vocab.has(a.id)) continue; // e.g. the generic `reflect` status kind
    const quoted = ["'", '"', '`'].some((q) => ui.includes(q + a.id + q));
    assert.ok(!quoted, `UI code must not special-case ${a.id}`);
  }
  // Registry validation covers the ui block.
  const bad = clone(byId.flame_slash); bad.ui.icon = 'emoji_fire'; bad.windup = 3;
  const errs = Abilities.validateDef(bad).join(' ');
  assert.match(errs, /ui.icon/); assert.match(errs, /windup/);
});

test('result.json: per-fighter ability stats counted from the simulation events', () => {
  const b = run(withAb(...FULL), 7), sm = b.summary(), ev = b.state.events;
  const plan = { scenario_id: 'sword_vs_bow', seed: 7, arena: 'center_block', duration: 55, parameters: {}, abilities: { fighter_a: FULL[0], fighter_b: FULL[1] } };
  const r = buildResult({ plan, summary: sm, events: ev, jobId: 't' });
  assert.deepEqual(r.abilities.sword.assigned, FULL[0]);
  assert.deepEqual(r.abilities.bow.assigned, FULL[1]);
  for (const name of ['sword', 'bow']) {
    const used = ev.filter((e) => e.type === 'ABILITY_TRIGGERED' && e.by === name).length;
    const missed = ev.filter((e) => e.type === 'ABILITY_MISSED' && e.by === name).length;
    assert.equal(r.abilities[name].used, used);
    assert.equal(r.abilities[name].misses, missed);
    assert.ok(r.abilities[name].hits + r.abilities[name].misses <= used);
  }
  assert.deepEqual(r.ability_loadout, plan.abilities);
  // No abilities => no ability stats.
  const r0 = buildResult({ plan: Object.assign({}, plan, { abilities: { fighter_a: [], fighter_b: [] } }), summary: run(scenario, 7).summary(), events: [], jobId: 't' });
  assert.equal(r0.abilities, undefined);
});

test('no abilities: countdown only, no ability state or ability events at all', () => {
  const b = run(cdScenario, 5);
  assert.equal(b.state.abil, undefined);
  assert.equal(b.state.events.filter((e) => e.type.startsWith('ABILITY_')).length, 0);
  assert.equal(b.state.events.filter((e) => e.type === 'COUNTDOWN').length, 4);
  assert.equal(Object.keys(b.state.fx.slotFx).length, 0);
});

test('bottom Damage counters: each = sum of that fighter\'s real damage events = result.json damage_by; one +N popup per positive event', () => {
  for (const [sc, seed] of [[scenario, 31], [withAb(...FULL), 7], [withAb(['flame_slash'], ['arcane_volley']), 90210]]) {
    const b = mk(sc, seed), st = b.state;
    const seenPops = new Set();
    let n0 = 0, popsExpected = 0;
    while (st.phase !== 'done') {
      const before = Object.assign({}, st.fx.dmg);
      b.step();
      const fresh = st.events.slice(n0); n0 = st.events.length;
      // Exactly the amounts of this frame's damage events were added, per attacker.
      const add = {};
      for (const e of fresh) {
        if ((e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.amount > 0) { add[e.attacker] = (add[e.attacker] || 0) + e.amount; popsExpected++; }
        if (e.type === 'ABILITY_HIT' && e.direct && e.amount > 0) { add[e.by] = (add[e.by] || 0) + e.amount; popsExpected++; }
      }
      for (const c of st.combatants) assert.equal(st.fx.dmg[c.name] - before[c.name], add[c.name] || 0, `frame ${st.frame}: ${c.name} counter step`);
      for (const pp of st.fx.dmgPops) if (!seenPops.has(pp)) {
        seenPops.add(pp);
        assert.ok(pp.amount > 0 && Number.isInteger(pp.amount), 'only positive integer +N');
        assert.ok(fresh.some((e) => ((e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.attacker === pp.who && e.amount === pp.amount) || (e.type === 'ABILITY_HIT' && e.direct && e.by === pp.who && e.amount === pp.amount)), 'popup matches a damage event of this frame');
      }
    }
    assert.equal(seenPops.size, popsExpected, 'one popup per damaging event, none overwritten');
    const sm = b.summary();
    const r = buildResult({ plan: { scenario_id: 'sword_vs_bow', seed, parameters: {}, abilities: {} }, summary: sm, events: st.events, jobId: 't' });
    for (const c of sm.combatants) {
      assert.equal(st.fx.dmg[c.name], c.damageDealt, `${c.name} counter = engine damageDealt`);
      assert.equal(st.fx.dmg[c.name], r.damage_by[c.name], `${c.name} counter = result.json damage_by`);
    }
    // Arrows = arrows fired so far (cumulative), unchanged.
    assert.equal(sm.combatants[1].arrowsFired, st.events.filter((e) => e.type === 'FIRE').reduce((s, e) => s + (e.count || 1), 0));
  }
});

test('DMG ~X reference = registered base damage x current fight heat (the engine nominal), never an average of hits', () => {
  const b = mk(scenario, 31), st = b.state;
  const [sw, bw] = st.combatants;
  assert.equal(sw.currentPower, defs.sword.weapon.basePower, 'starts at the registered sword base');
  assert.equal(bw.currentPower, defs.bow.weapon.damage, 'starts at the registered bow base');
  const H = scenario.heat;
  while (st.phase !== 'done') {
    b.step();
    if (st.phase !== 'fight' || st.hitStopped) continue;
    const heat = Math.min(H.max, 1 + H.perHit * st.totalHits + H.perSecond * Math.max(0, st.clock - H.from));
    assert.ok(Math.abs(sw.currentPower - defs.sword.weapon.basePower * heat) < 1e-9);
    assert.ok(Math.abs(bw.currentPower - defs.bow.weapon.damage * heat) < 1e-9);
  }
  // It's a nominal, not a promise: real hits differ from it (physics-scaled).
  const hits = st.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
  assert.ok(new Set(hits.map((e) => e.amount)).size > 3);
  assert.ok(G.FONT['~'], 'pixel font has ~');
});
