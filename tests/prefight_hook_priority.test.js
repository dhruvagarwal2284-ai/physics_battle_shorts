'use strict';
// The cold-open line has priority over the pre-fight card (engine/fx.js applyPrePass): a card height is only
// used when the line still has a clean height; otherwise the card moves or is not shown. Regression cases are
// the battles where card-first placement left the line covered (layout sweep, 5 Dec 2026). Also: the result
// card no longer rests on the winner's HP bar when it sits at the top of the board (Battle 01).
const test = require('node:test');
const assert = require('node:assert/strict');
const Matter = require('matter-js');
const objects = require('../engine/objects');
const FX = require('../engine/fx');
const OV = require('../engine/overlay');
const { LAYOUT } = require('../engine/layout');
const { runHeadless } = require('../engine/battle');
const { auditScenario } = require('../engine/layout_audit');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');

const PRES = { crown: 'hammer', season: 2, loop: true, episode: { text: 'SEASON 2 \u00b7 BATTLE 001' }, records: { fighter_a: { text: '3-1 RECORD' }, fighter_b: { text: '1-3 RECORD' } }, badges: { fighter_a: ['REMATCH'], fighter_b: ['CHAMPION', '3 WIN STREAK'] }, vote_prompt: { text: 'COMMENT YOUR PICK' } };
function resolve(sid, arena, seed, n) {
  const opts = registry.abilityOptions(registry.getScenario(sid));
  const pick = (l, m) => l.slice(seed % Math.max(1, l.length - m + 1)).slice(0, m);
  const v = validatePlan({ scenario_id: sid, arena, seed, ruleset: 's2', swap_sides: seed % 2 === 0, abilities: { fighter_a: pick(opts.fighter_a, n), fighter_b: pick(opts.fighter_b, n) } }, { fillSeed: false });
  assert.ok(v.ok, JSON.stringify(v.errors));
  const r = registry.resolve(v.plan);
  r.scenario.presentation = PRES;
  return r;
}
const run = (r, seed) => runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(r.scenario)), defs: r.defs, objects, layout: LAYOUT, seed, fps: 60 });

test('pre-pass: the cold-open line keeps a clean height; the card yields (moves or hides), never the line', { timeout: 180000 }, () => {
  for (const [sid, arena, seed, n] of [['hammer_vs_bow', 'ice_rink', 1123, 1], ['shield_vs_bow', 'twin_ledges', 939, 2], ['spear_vs_sword', 'center_block', 975, 1]]) {
    const r = resolve(sid, arena, seed, n);
    const st = run(r, seed).state;
    const sc = FX.applyPrePass(st, JSON.parse(JSON.stringify(r.scenario)));
    assert.deepEqual(FX.applyPrePass(run(r, seed).state, JSON.parse(JSON.stringify(r.scenario))), sc, 'deterministic');
    // card-first (the old order) would have covered the line here
    const first = FX.choosePreFightSlot(st).slot;
    const reserve = first >= 0 ? [OV.pad(st.fx.geom.cardCands()[first].box, 14)] : [];
    assert.ok(FX.chooseHookSlot(st, reserve).bad > 0, `${sid} ${arena}: regression case still exercises the conflict`);
    const hs = FX.chooseHookSlot(st, sc.prefight_slot >= 0 ? [OV.pad(st.fx.geom.cardCands()[sc.prefight_slot].box, 14)] : []);
    assert.equal(hs.bad, 0, 'line clean with the chosen card');
    if (sc.prefight_slot >= 0) assert.ok(FX.clearPreFightSlots(st).includes(sc.prefight_slot), 'a shown card is still at a clear height');
    const au = auditScenario({ scenario: JSON.parse(JSON.stringify(r.scenario)), defs: r.defs, seed });
    assert.ok(au.passed, `${sid} ${arena} ${seed}: ${au.critical.join('; ')}`);
  }
});

test('challenge objective: crosses the centre block only when every off-scenery height would be covered; audit passes', { timeout: 120000 }, () => {
  const C = require('../service/challenge');
  const plan = C.buildPlan(C.getChallenge('champion_vs_s1_best'), { weapon: 'shield', arena: 'center_block', seed: 5000, date: '2026-12-12' });
  const { scenario, defs } = C.resolvePlan(plan);
  const st = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: LAYOUT, seed: plan.seed, fps: 60 }).state;
  const sc = FX.applyPrePass(st, JSON.parse(JSON.stringify(scenario)));
  const scen = st.fx.geom.staticScenery(), cands = st.fx.geom.hookCands();
  const across = (h) => h.boxes.some((b) => scen.some((pg) => OV.polyRect(pg, b)));
  // every off-scenery height is covered by something that moves in this challenge ...
  for (const [i, h] of cands.entries()) if (!across(h)) assert.ok(st.fx.early.some((fr) => fr.t < 0.75 && OV.hookCover(h.boxes, fr.boxes) > OV.HOOK_COVERED), `height ${i} would be clean`);
  // ... so the line goes across the block, where nothing hides it
  assert.ok(across(cands[sc.hook_slot]));
  const au = auditScenario({ scenario: JSON.parse(JSON.stringify(scenario)), defs, seed: plan.seed });
  assert.ok(au.passed, au.critical.join('; '));
  assert.ok(au.counts.hook_on_scenery > 0, 'reported as flagged');
});

test('result card at the top of the board leaves the winner\'s HP bar uncovered (Battle 01)', { timeout: 120000 }, () => {
  const v = validatePlan({ scenario_id: 'sword_vs_shield', fighters: ['sword', 'shield'], abilities: { fighter_a: ['thunderclap'], fighter_b: ['second_wind'] }, seed: 1815300587, arena: 'open', duration: 55, parameters: { sword_power: 7.5, sword_hop_interval: 3.42, shield_power: 9.5, shield_hop_interval: 2.34, heat_per_hit: 0.045 }, ruleset: 's2', swap_sides: true }, { fillSeed: false });
  const { scenario, defs } = registry.resolve(v.plan);
  scenario.presentation = { season: 2, loop: true, cold_open: { text: 'SEASON 2 OPENER' }, vote_prompt: { text: 'COMMENT YOUR PICK' }, badges: { fighter_a: ['REMATCH'], fighter_b: [] } };
  const st = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: v.plan.seed, fps: 60 }).state;
  const band = st.fx.geom.bandCands()[FX.chooseResultBand(st)];
  const from = st.fx.banner.t0 + Math.max(0, (st.fx.banner.delay || 0) - 0.1);
  let touching = 0, n = 0;
  assert.equal(st.winner && st.winner.name, 'sword');
  for (const fr of st.fx.postKo) {
    if (fr.t < from) continue;
    n++;
    const w = fr.boxes.find((q) => q.name === st.winner.name);
    if (w && OV.overlapArea(band, w.box) > 0) touching++;
  }
  assert.ok(n > 60, `frames with the card up: ${n}`);
  assert.equal(touching, 0, `winner footprint touches the result card in ${touching} frames`);
});
