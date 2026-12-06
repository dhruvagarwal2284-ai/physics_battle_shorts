'use strict';
// Season 2 presentation changes: (1) battles have no running damage tally under the board (it sat in the
// platforms' bottom caption zone); the result card shows both fighters' final totals instead. (2) The pre-fight
// card is placed by a deterministic pre-pass at a height nothing crosses for its whole display time, or not
// shown at all. Both are presentation only: the simulation is unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Matter = require('matter-js');
const objects = require('../engine/objects');
const OV = require('../engine/overlay');
const FX = require('../engine/fx');
const { LAYOUT } = require('../engine/layout');
const { runHeadless, createBattle } = require('../engine/battle');
const { s2Layout } = require('../engine/renderer');
const { auditScenario } = require('../engine/layout_audit');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { captureStills } = require('../video/capture');
const ff = require('../video/ffmpeg');

const L = LAYOUT;
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function rgb(file) {
  const r = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  assert.equal(r.status, 0);
  return r.stdout;
}
const simHash = (sc, defs, seed) => {
  const b = runHeadless({ Matter, scenario: sc, defs, objects, layout: L, seed, fps: 60 });
  return crypto.createHash('sha1').update(JSON.stringify([b.summary(), b.state.events])).digest('hex');
};
const PRES = {
  season: 2, episode: { text: 'SEASON 2 · BATTLE 031' }, cold_open: { text: 'WHO WINS?' }, vote_prompt: { text: 'COMMENT YOUR PICK' },
  records: { fighter_a: { text: '6-2 THIS SEASON' }, fighter_b: { text: '3-5 THIS SEASON' } }, badges: { fighter_a: ['CHAMPION'], fighter_b: ['REMATCH'] },
};
function plan(sid, arena, seed, n = 1) {
  const spec = registry.getScenario(sid), opts = registry.abilityOptions(spec);
  const v = validatePlan({ scenario_id: sid, arena, seed, ruleset: 's2', swap_sides: seed % 2 === 0, abilities: { fighter_a: opts.fighter_a.slice(0, n), fighter_b: opts.fighter_b.slice(0, n) } }, { fillSeed: false });
  assert.ok(v.ok, JSON.stringify(v.errors));
  return v.plan;
}

test('bottom damage tally: gone from the layout and from every battle frame; nothing below the board', { timeout: 180000 }, async () => {
  assert.equal(L.stats, undefined, 'no bottom-stats layout block');
  const { scenario, defs } = registry.resolve(validatePlan({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'open', duration: 55, abilities: { fighter_a: [], fighter_b: [] } }).plan);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-tally-'));
  const files = await captureStills({ scenario, defs, seed: 4, fps: 60, width: 1080, height: 1920 }, [0, 600, 900], dir);
  const B = OV.boardRect(L), bg = hex(L.theme.bg);
  const y0 = Math.ceil(B.y + B.h + B.border + 2);
  for (const f of files) {
    const px = rgb(f);
    let other = 0;
    for (let y = y0; y < 1920; y++) for (let x = 0; x < 1080; x++) {
      const i = (y * 1080 + x) * 3;
      if (px[i] !== bg[0] || px[i + 1] !== bg[1] || px[i + 2] !== bg[2]) other++;
    }
    assert.equal(other, 0, `${path.basename(f)}: only the flat page below the board (y >= ${y0}), found ${other} other pixels`);
  }
});

test('result card: both fighters\' final damage totals (team colour, = summary damageDealt) fit inside the band the layout keeps clear', { timeout: 180000 }, async () => {
  const p = plan('hammer_vs_bow', 'open', 21);
  const { scenario, defs } = registry.resolve(p);
  const pre = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed: p.seed, fps: 60 });
  const st = pre.state, sum = pre.summary();
  for (const c of st.combatants) assert.equal(st.fx.dmg[c.name], c.damageDealt, `${c.name}: shown total = damage dealt`);
  const byName = Object.fromEntries((sum.combatants || sum.fighters || []).map((c) => [c.name, c]));
  for (const c of st.combatants) if (byName[c.name]) assert.equal(byName[c.name].damageDealt, c.damageDealt);
  // Band extent (engine/fx.js bandSize) = title + 4 rows (5 with abilities): rows at cy + 48 + i * 50, 42 px type.
  const band = st.fx.banner.box, cy = st.fx.banner.cy;
  const rowsN = 4 + (st.abil ? 1 : 0);
  assert.ok(cy + 48 + (rowsN - 1) * 50 + 21 <= band.y1, 'last row inside the band');
  // Pixels: the last held frame (no loop ending) carries both team-coloured damage rows inside the band.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-card-'));
  const last = sum.frames;
  const [f] = await captureStills({ scenario, defs, seed: p.seed, fps: 60, width: 1080, height: 1920 }, [last], dir);
  const px = rgb(f);
  const mix = (h, k) => { const a = hex(h), b = hex(L.theme.dim); return a.map((v, i) => Math.round(v * (1 - k) + b[i] * k)); };
  for (const c of st.combatants) {
    const col = mix(c.color, 0.25);
    let n = 0;
    for (let y = Math.max(0, Math.floor(band.y0)); y < Math.min(1920, Math.ceil(band.y1)); y++) for (let x = 0; x < 1080; x++) {
      const i = (y * 1080 + x) * 3;
      if (Math.abs(px[i] - col[0]) <= 2 && Math.abs(px[i + 1] - col[1]) <= 2 && Math.abs(px[i + 2] - col[2]) <= 2) n++;
    }
    assert.ok(n > 200, `${c.name}: "${c.displayName} DAMAGE" row drawn in its colour inside the card (${n} px)`);
  }
});

test('pre-fight card: the pre-pass picks a height nothing crosses for its whole display time, or suppresses it; deterministic; sim unchanged', () => {
  let shown = 0, hidden = 0;
  for (const [sid, arena, seed] of [['hammer_vs_bow', 'center_block', 1543240370], ['sword_vs_shield', 'open', 1815300587], ['shield_vs_bow', 'twin_ledges', 77], ['sword_vs_hammer', 'pendulum', 9], ['sword_vs_shield', 'spike_pit', 14], ['sword_vs_shield', 'spike_pit', 3]]) {
    const p = plan(sid, arena, seed);
    const { scenario, defs } = registry.resolve(p);
    scenario.presentation = PRES;
    const run = () => runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed: p.seed, fps: 60 });
    const a = run(), b = run();
    const ca = FX.choosePreFightSlot(a.state), cb = FX.choosePreFightSlot(b.state);
    assert.deepEqual(ca, cb, 'same battle = same choice');
    const cands = a.state.fx.geom.cardCands();
    assert.ok(cands.length > 1 && cands[0].top === Math.round(OV.screenLayout(L).preFight.top), 'the layout anchor is tried first');
    const early = a.state.fx.cardEarly;
    assert.ok(early.length >= Math.round(L.preFight.until * 60), 'every frame of the display time recorded (frame 0 included)');
    // Crossed = any drawn piece (+6 px) touched by a moving thing's box or an arena scenery polygon in a frame.
    const crossedAt = (c) => early.find((fr) => c.pieces.some((q) => { const b = OV.pad(q, 6); return fr.boxes.some((o) => OV.intersects(b, o)) || (fr.polys || []).some((pg) => OV.polyRect(pg, b)); }));
    assert.ok(early.every((fr) => Array.isArray(fr.polys)), 'arena scenery recorded with every frame');
    if (ca.slot >= 0) {
      shown++;
      const x = crossedAt(cands[ca.slot]);
      assert.ok(!x, `${sid}: chosen card is crossed at t=${x && x.t}`);
      for (let i = 0; i < ca.slot; i++) assert.ok(crossedAt(cands[i]), 'an earlier (preferred) candidate was not clear');
    } else {
      hidden++;
      for (const c of cands) assert.ok(crossedAt(c), 'suppressed only when no candidate is clear');
    }
    // Presentation only: the chosen slot never changes the fight.
    assert.equal(simHash(Object.assign(JSON.parse(JSON.stringify(scenario)), { prefight_slot: ca.slot }), defs, p.seed), simHash(JSON.parse(JSON.stringify(scenario)), defs, p.seed));
    // The render pass reads it: shown at the chosen top, or no card pieces at all.
    const r = createBattle({ Matter, scenario: Object.assign(JSON.parse(JSON.stringify(scenario)), { prefight_slot: ca.slot }), defs, objects, layout: L, seed: p.seed, fps: 60 });
    const card = r.state.fx.card;
    const sides = r.state.combatants.map((c, i) => ({ name: c.name, displayName: c.displayName, color: c.color, slot: i ? 'fighter_b' : 'fighter_a' }));
    const lay = s2Layout(PRES, OV.screenLayout(L), sides, null, card.suppressed ? { hidden: true } : { top: card.top });
    if (ca.slot >= 0) assert.equal(Math.min(...lay.card.map((q) => q.box.y0)), cands[ca.slot].top);
    else { assert.equal(card.suppressed, true); assert.equal(lay.card.length, 0, 'suppressed: nothing drawn'); }
  }
  assert.ok(shown >= 2 && hidden >= 1, `both outcomes exercised (shown ${shown}, hidden ${hidden})`);
});

test('pre-fight card: arrows stuck in the floor / loose / embedded count too (drawn over the card), not only flying ones', () => {
  // Review render (5 Dec): an arrow stuck in the floor at 1.8 s sat on "COMMENT YOUR PICK" at the usual spot.
  const p = plan('hammer_vs_bow', 'open', 508);
  const { scenario, defs } = registry.resolve(p);
  scenario.presentation = Object.assign({}, PRES, { badges: { fighter_a: ['CHAMPION'], fighter_b: ['3 WIN STREAK'] } });
  const pre = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed: p.seed, fps: 60 });
  const st = pre.state;
  assert.ok(st.projectiles.some((q) => q.state !== 'flying' && q.state !== 'gone'), 'arrows came to rest in this battle');
  const forced = auditScenario({ scenario: Object.assign(JSON.parse(JSON.stringify(scenario)), { prefight_slot: 0 }), defs, seed: p.seed });
  assert.ok(forced.critical.some((c) => /card_crossed.*arrow on the pre-fight card/.test(c)), `the usual spot is crossed by a resting arrow: ${forced.critical.join('; ')}`);
  const ch = FX.choosePreFightSlot(st);
  assert.notEqual(ch.slot, 0, 'the usual spot is not chosen');
  const ok = auditScenario({ scenario: Object.assign(JSON.parse(JSON.stringify(scenario)), { prefight_slot: ch.slot }), defs, seed: p.seed });
  assert.ok(!ok.critical.some((c) => c.startsWith('card_crossed')), ok.critical.join('; '));
});

test('pre-fight card: the renderer draws exactly the pieces the placement tested; the arena scenery counts (spike pit floor)', () => {
  // Same layout function on both sides: s2Layout's card pieces == fx cardCands pieces at the chosen top.
  const p = plan('sword_vs_shield', 'spike_pit', 2);
  const { scenario, defs } = registry.resolve(p);
  scenario.presentation = PRES;
  const pre = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed: p.seed, fps: 60 });
  const st = pre.state, cands = st.fx.geom.cardCands();
  const sides = OV.preFightSides(PRES, [scenario.left, scenario.right], st.combatants, st.swapSides);
  for (const c of [cands[0], cands[5], cands[cands.length - 1]]) {
    assert.deepEqual(s2Layout(PRES, OV.screenLayout(L), sides, null, { top: c.top }).card.map((q) => q.box), c.pieces);
  }
  // Review render (5 Dec): moved 21 px down, COMMENT YOUR PICK sat on the spike pit's floor slab. Scenery now counts.
  const polys = st.fx.geom.sceneryPolys();
  const onFloor = (c) => polys.some((pg) => c.pieces.some((q) => OV.polyRect(pg, OV.pad(q, 6))));
  const at21 = cands.find((c) => c.top === cands[0].top + 21) || cands.find((c) => c.top > cands[0].top);
  assert.ok(onFloor(at21), 'the card 21 px lower touches the spike pit floor art');
  const ch = FX.choosePreFightSlot(st);
  if (ch.slot >= 0) assert.ok(!onFloor(cands[ch.slot]), 'the chosen height is clear of the arena scenery');
});

test('cold-open line: kept off the arena\'s fixed scenery (ledges / blocks / spikes) whenever a clean height exists; the audit reports a crossing (flagged, drawn under the line)', () => {
  // Review (5 Dec): the cover line sat across a ledge / block in 39 of 144 battles (twin_ledges 13 of 18).
  // Static scenery is drawn under the line, so a crossing never hides text: it is a preference (flagged
  // hook_on_scenery), used only when every off-scenery height would be covered by something that moves.
  let checked = 0;
  for (const [sid, arena, seed] of [['sword_vs_shield', 'twin_ledges', 4100], ['hammer_vs_bow', 'twin_ledges', 4107], ['sword_vs_hammer', 'center_block', 4114], ['shield_vs_bow', 'spike_pit', 4100]]) {
    const p = plan(sid, arena, seed);
    const { scenario, defs } = registry.resolve(p);
    scenario.presentation = PRES;
    const pre = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed: p.seed, fps: 60 });
    const sc = FX.applyPrePass(pre.state, JSON.parse(JSON.stringify(scenario)));
    const scen = pre.state.fx.geom.staticScenery();
    const cands = pre.state.fx.geom.hookCands();
    const across = (h) => h.boxes.some((b) => scen.some((pg) => OV.polyRect(pg, b)));
    assert.ok(!across(cands[sc.hook_slot]), `${sid} ${arena}: chosen cover line clear of the scenery`);
    const bad = cands.findIndex(across);
    if (bad >= 0) {
      checked++;
      const au = auditScenario({ scenario: Object.assign(JSON.parse(JSON.stringify(sc)), { hook_slot: bad }), defs, seed: p.seed });
      assert.ok(au.counts.hook_on_scenery > 0, `${sid} ${arena}: forced line across the scenery is reported`);
      assert.ok(!au.critical.some((c) => /scenery/.test(c)), `${sid} ${arena}: a crossing alone is not a failure: ${au.critical.join('; ')}`);
    }
  }
  assert.ok(checked >= 2, 'scenery-crossing heights exist in these arenas');
});

test('pre-fight card: the layout audit fails a card that something crosses (card_crossed is critical), passes the pre-pass choice', () => {
  const p = plan('sword_vs_shield', 'open', 1815300587);
  const { scenario, defs } = registry.resolve(p);
  scenario.presentation = PRES;
  const pre = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed: p.seed, fps: 60 });
  const cands = pre.state.fx.geom.cardCands(), early = pre.state.fx.cardEarly;
  const bad = cands.findIndex((c) => early.some((fr) => fr.boxes.some((o) => c.pieces.some((q) => OV.intersects(q, o)))));
  assert.ok(bad >= 0, 'this battle has a crossed height');
  const forced = auditScenario({ scenario: Object.assign(JSON.parse(JSON.stringify(scenario)), { prefight_slot: bad }), defs, seed: p.seed });
  assert.equal(forced.passed, false);
  assert.ok(forced.critical.some((c) => c.startsWith('card_crossed')), forced.critical.join('; '));
  const ok = auditScenario({ scenario: JSON.parse(JSON.stringify(scenario)), defs, seed: p.seed });
  assert.ok(!ok.critical.some((c) => c.startsWith('card_crossed')), ok.critical.join('; '));
});
