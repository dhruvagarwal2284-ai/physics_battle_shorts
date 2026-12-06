'use strict';
// Overlay layout (engine/overlay.js + engine/layout_audit.js): the bounded ability HUD, HP-stack geometry,
// notification placement and the per-frame layout audit that QA runs on every battle job. Also the
// production-output guards (no review/demo annotation can reach a published video), the flail's chain
// drawing and the REMATCH history rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const OV = require('../engine/overlay');
const G = require('../engine/glyphs');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { auditScenario, hudProblems } = require('../engine/layout_audit');

const ROOT = path.resolve(__dirname, '..');
const L = LAYOUT, A = L.arena;
const H = L.abilityHud, METER_W = H.segs * (H.segW + H.segGap) - H.segGap;
const ui = (d) => Object.assign({ short: d.display_name.toUpperCase().slice(0, 10), icon: 'burst' }, d.ui || {});
const row = (id) => { const d = registry.getAbility(id); return { short: ui(d).short, charges: d.charges != null ? d.charges : null, iconW: G.iconBitmap(ui(d).icon)[0].length }; };
const combos = (list, k) => (k === 1 ? list.map((x) => [x]) : list.flatMap((x, i) => list.slice(i + 1).map((y) => [x, y])));

test('ability HUD: every scenario x every 1- and 2-ability loadout stays inside its own half, rows never overlap, scale >= 4', () => {
  let layouts = 0;
  for (const sid of registry.listScenarios().map((s) => (typeof s === 'string' ? s : s.scenario_id || s.id))) {
    const spec = registry.getScenario(sid), opts = registry.abilityOptions(spec);
    for (const k of [1, 2]) {
      for (const la of combos(opts.fighter_a, k)) for (const lb of combos(opts.fighter_b, k)) {
        for (const swap of [false, true]) {
          const sides = [{ side: swap ? 'right' : 'left', rows: la.map(row) }, { side: swap ? 'left' : 'right', rows: lb.map(row) }];
          const hud = OV.abilityHud(L, sides, METER_W);
          layouts++;
          assert.deepEqual(hudProblems(hud), [], `${sid} ${la}/${lb}`);
          assert.ok(hud.scale >= 4 && hud.scale <= (k === 2 ? 4 : 5), `${sid} scale ${hud.scale}`);
          const mid = A.x + A.w / 2;
          for (const r of hud.rows) {
            assert.ok(r.side === 'left' ? r.box.x1 <= mid - 1 : r.box.x0 >= mid + 1, `${sid} ${r.side} row crosses the centre`);
            assert.ok(r.statusW >= METER_W && r.statusW >= OV.pixW('READY', r.scale), 'status column holds the meter and READY');
            assert.ok(r.box.y1 <= A.y - 4 && r.box.y0 >= L.header.y - H.headerShift + 30, `${sid} row ${r.i} between the header and the arena`);
            // a shortened label keeps the ability's identity: a word or prefix of its registry short name
            const src = sides.find((s) => s.side === r.side).rows[r.i].short.toUpperCase();
            assert.ok(src.includes(r.label), `${r.label} from ${src}`);
          }
          // rows of one side share columns (icon / name / status aligned)
          for (const side of ['left', 'right']) {
            const rs = hud.rows.filter((r) => r.side === side);
            assert.ok(rs.every((r) => r.iconX === rs[0].iconX && r.statusX === rs[0].statusX));
          }
        }
      }
    }
  }
  assert.ok(layouts > 50, `${layouts} layouts checked`);
});

test('ability HUD: the demo collision (2ND WIND x1 READY on both sides) now has a gutter; one shared scale', () => {
  const hud = OV.abilityHud(L, [{ side: 'left', rows: [row('second_wind')] }, { side: 'right', rows: [row('second_wind')] }], METER_W);
  const [l, r] = ['left', 'right'].map((s) => hud.rows.find((x) => x.side === s));
  assert.ok(r.box.x0 - l.box.x1 >= 28, `gutter ${r.box.x0 - l.box.x1}`);
  assert.equal(l.label + l.suffix, '2ND WIND ×1');
  assert.equal(l.scale, r.scale);
  // READY at this scale fits its status column on both sides
  for (const x of [l, r]) assert.ok(x.statusX + OV.pixW('READY', x.scale) <= x.box.x1 + 1e-6);
  // an impossible label is trimmed rather than allowed across the centre
  const long = OV.abilityHud(L, [{ side: 'left', rows: [{ short: 'SUPERCALIFRAGILISTIC', charges: 9, iconW: 9 }] }, { side: 'right', rows: [row('reflect')] }], METER_W);
  assert.deepEqual(hudProblems(long), []);
});

test('hpGeom: bar + crown above the circle, flipped below it at the ceiling; boxes stay in the arena', () => {
  const inner = { x0: A.x + 2, y0: A.y + 2, x1: A.x + A.w - 2, y1: A.y + A.h - 2 };
  const mid = OV.hpGeom({ x: 500, y: 900 }, 44, true, inner, L);
  assert.equal(mid.below, false);
  assert.ok(mid.crown.y1 <= mid.bar.y0 && mid.bar.y1 <= mid.circle.y0 + 3);
  const top = OV.hpGeom({ x: 500, y: A.y + 50 }, 44, true, inner, L);
  assert.equal(top.below, true);
  assert.ok(top.bar.y0 >= top.circle.y1 - 3 && top.crown.y0 >= top.bar.y1);
  for (const b of top.boxes) assert.ok(b.y0 >= inner.y0, 'nothing above the arena top');
  // the renderer's old fixed numbers are unchanged when there is room (frames identical)
  assert.equal(mid.barY, Math.round(900 - 44 - 22));
});

test('place: first clean candidate, keeps a still-clean previous choice, else the least overlap; clamps into bounds', () => {
  const b = OV.box;
  const cands = [b(0, 0, 10, 10), b(20, 0, 30, 10), b(40, 0, 50, 10)];
  assert.equal(OV.place(cands, [b(0, 0, 12, 12)], null).i, 1);
  assert.equal(OV.place(cands, [b(0, 0, 12, 12)], null, 2).i, 2, 'hysteresis');
  assert.equal(OV.place(cands, [b(0, 0, 60, 12)], null).clean, false);
  const r = OV.place([b(-5, 0, 5, 10)], [], b(0, 0, 100, 100));
  assert.deepEqual([r.box.x0, r.box.x1], [0, 10]);
});

// A small regression matrix through the real engine + FX director (no rendering): 1 and 2 abilities,
// all roster matchups incl. the exhibition flail, crowded arenas; the audit QA runs on every job.
const MATRIX = [
  ['sword_vs_shield', 'open', 1], ['hammer_vs_shield', 'open', 2], ['hammer_vs_bow', 'center_block', 1], ['hammer_vs_bow', 'spike_pit', 2],
  ['shield_vs_bow', 'twin_ledges', 2], ['sword_vs_bow', 'pendulum', 1], ['sword_vs_hammer', 'bounce_pads', 2], ['flail_vs_hammer', 'ice_rink', 1],
  ['flail_vs_sword', 'open', 2], ['sword_vs_shield', 'steep_ramps', 2],
];
test('layout audit: no critical overlay overlap across the regression matrix (3 seeds each, crowned champion)', () => {
  for (const [sid, arena, n] of MATRIX) {
    const spec = registry.getScenario(sid), opts = registry.abilityOptions(spec);
    for (const seed of [11, 222, 3333]) {
      const pick = (l, k) => l.slice(seed % Math.max(1, l.length - k + 1)).slice(0, k);
      const v = validatePlan({ scenario_id: sid, arena, seed, ruleset: 's2', swap_sides: seed % 2 === 0, abilities: { fighter_a: pick(opts.fighter_a, n), fighter_b: pick(opts.fighter_b, n) } }, { fillSeed: false });
      assert.ok(v.ok, JSON.stringify(v.errors));
      const { scenario, defs } = registry.resolve(v.plan);
      scenario.presentation = { crown: 'hammer', season: 2, episode: { text: 'SEASON 2 · BATTLE 001' } };
      const r = auditScenario({ scenario, defs, seed });
      assert.equal(r.passed, true, `${sid} ${arena} seed ${seed}: ${r.critical.join(' | ')}`);
    }
  }
});

test('production output: no review/demo annotation path exists in the publishing code', () => {
  const dirs = ['engine', 'video', 'service', 'web'];
  for (const d of dirs) {
    for (const f of fs.readdirSync(path.join(ROOT, d)).filter((x) => /\.(js|html)$/.test(x))) {
      const src = fs.readFileSync(path.join(ROOT, d, f), 'utf8');
      assert.ok(!/drawtext/.test(src), `${d}/${f} must not burn text with ffmpeg drawtext`);
      // drawing code (engine / video / web) must not carry demo or review labels (service/ may log the word)
      if (d !== 'service') assert.ok(!/['"`]DEMO\b/.test(src) && !/REVIEW \d/.test(src), `${d}/${f} must not contain demo/review labels`);
    }
  }
  // the renderer never reads job identity / time fields (nothing internal can be drawn)
  const r = fs.readFileSync(path.join(ROOT, 'engine', 'renderer.js'), 'utf8');
  for (const k of ['job_id', 'created_at', 'run_key', 'execution']) assert.ok(!r.includes(k), `renderer reads ${k}`);
});

test('review compilation: refuses to write into (or around) a job folder; slates are separate segments, clips untouched', () => {
  const { planReview } = require('../scripts/review-compilation');
  const job = path.join(os.tmpdir(), 'pbs_job_x', 'battle_1');
  assert.throws(() => planReview([{ label: 'A', dir: job }], job), /outside the job folder/);
  assert.throws(() => planReview([{ label: 'A', dir: job }], path.join(job, 'review')), /outside the job folder/);
  assert.throws(() => planReview([{ label: 'A', dir: job }], path.dirname(path.dirname(job))), /outside the job folder/);
  assert.throws(() => planReview([{ label: "x':drawtext", dir: job }], path.join(os.tmpdir(), 'rv')), /label/);
  const segs = planReview([{ label: 'Battle 01', dir: job }, { label: 'Exhibition', dir: job + '2' }], path.join(os.tmpdir(), 'pbs_review_out'));
  assert.deepEqual(segs.map((s) => s.kind), ['slate', 'clip', 'slate', 'clip']);
  for (const s of segs.filter((x) => x.kind === 'clip')) assert.ok(!/drawtext/.test(s.filter), 'no text on a clip');
});

test('flail: the chain is drawn as evenly spaced links along the real chain path, from the collar eye to the ball', () => {
  const Matter = require('matter-js');
  const objects = require('../engine/objects');
  const { createBattle } = require('../engine/battle');
  const v = validatePlan({ scenario_id: 'flail_vs_hammer', arena: 'open', seed: 5 }, { fillSeed: false });
  const { scenario, defs } = registry.resolve(v.plan);
  const b = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 5, fps: 60 });
  for (let i = 0; i < 240; i++) b.step();
  const c = b.state.combatants.find((x) => x.name === 'flail'), F = objects.flail;
  const sm = F.chainSamples(c);
  assert.ok(sm.length >= 5, `${sm.length} links drawn`);
  for (let i = 1; i < sm.length; i++) {
    const d = Math.hypot(sm[i].x - sm[i - 1].x, sm[i].y - sm[i - 1].y);
    assert.ok(d <= 2 * 11 + 1e-6, `link gap ${d.toFixed(1)}`);
  }
  const eye = F.handlePoint(c.body, F.geometry.eyeX, 0), ball = c.extra.ball.position;
  assert.ok(Math.hypot(sm[0].x - eye.x, sm[0].y - eye.y) <= 12, 'starts at the collar');
  assert.ok(Math.hypot(sm[sm.length - 1].x - ball.x, sm[sm.length - 1].y - ball.y) <= F.geometry.ballR + 2 * 11, 'reaches the ball');
  // the ring link has a hole (dark outline pixel inside), so it reads as a chain link, not a bar
  const ring = F.parts.LINK_FLAT.sprite;
  assert.equal(ring.px[2][2], '#0b0c0f');
  // header icon: handle, then ring links, then the ball (separate, not touching the collar)
  const ic = F.icon.sprite;
  assert.ok(ic.w > 44, 'icon long enough to show the chain');
});

test('REMATCH: a rerun never counts its own slot; only meetings published before the slot time', () => {
  const S2 = require('../service/season2');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs_rm_'));
  const mk = (day, id, runKey, at, winner) => {
    const d = path.join(out, day, id); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'battle.json'), JSON.stringify({ job_id: id, source: runKey, plan: { fighters: ['hammer', 'bow'] } }));
    fs.writeFileSync(path.join(d, 'upload.json'), JSON.stringify({ status: 'uploaded', video_id: 'v' + id, uploaded_at: at }));
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ winner }));
  };
  try {
    mk('2026-12-17', 'battle_a', 'pbs-2026-12-17-1600', '2026-12-17T10:40:00.000Z', 'bow'); // the slot's own first attempt
    assert.equal(S2.lastMeeting(out, ['hammer', 'bow'], { beforeIso: '2026-12-17T12:00:00.000Z', excludeRunKey: 'pbs-2026-12-17-1600' }), null);
    mk('2026-12-10', 'battle_b', 'pbs-2026-12-10-0000', '2026-12-09T18:40:00.000Z', 'hammer');
    assert.equal(S2.lastMeeting(out, ['bow', 'hammer'], { beforeIso: '2026-12-17T10:30:00.000Z', excludeRunKey: 'pbs-2026-12-17-1600' }).job_id, 'battle_b');
    mk('2026-12-20', 'battle_c', 'pbs-2026-12-20-0000', '2026-12-19T18:40:00.000Z', 'bow'); // later than the slot
    assert.equal(S2.lastMeeting(out, ['bow', 'hammer'], { beforeIso: '2026-12-17T10:30:00.000Z', excludeRunKey: 'pbs-2026-12-17-1600' }).job_id, 'battle_b');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

// ----------------------------------------------------------------- final polish: safe zone, weapons, result, challenge
const Matter = require('matter-js');
const objects = require('../engine/objects');
const { createBattle, runHeadless } = require('../engine/battle');
const FX = require('../engine/fx');

test('safe zone: header + ability HUD of every matchup (0, 1, 2 abilities) sit below the platform top zone, above the board, at a readable size', () => {
  const S = L.safe, B = OV.boardRect(L), LS = OV.screenLayout(L);
  assert.ok(S.top >= 200, 'conservative top zone (Instagram Reels top bar ~ 200-220 px)');
  assert.ok(B.y + B.h <= S.bottom + 1e-6, 'board above the bottom caption zone');
  assert.equal(Math.round(B.k * 11), 10, 'one sprite pixel = 10 screen px (integer pixel art)');
  const roster = Object.keys(objects).filter((w) => w !== 'arrow' && objects[w].sprite);
  let n = 0;
  for (const wa of roster) for (const wb of roster) {
    const icons = [objects[wa].icon || objects[wa], objects[wb].icon || objects[wb]];
    for (const rows of [0, 1, 2]) {
      const blockTop = rows ? OV.hudBlockTop(L, rows) : null;
      const TL = OV.topLayout(L, icons, blockTop);
      n++;
      assert.ok(TL.top >= S.top, `${wa}/${wb} ${rows}: header top ${TL.top} < ${S.top}`);
      assert.ok(TL.fits, `${wa}/${wb} ${rows}: header fits (font ${TL.fontSize})`);
      assert.ok(TL.fontSize >= 56, `${wa}/${wb} ${rows}: header font ${TL.fontSize} stays big`);
      assert.ok(TL.bottom <= (blockTop != null ? blockTop : B.y), `${wa}/${wb} ${rows}: header above the HUD / board`);
      if (blockTop != null) assert.ok(blockTop >= S.top, 'HUD below the top zone');
    }
  }
  assert.ok(LS.arena.y === B.y && LS.arena.h === B.h, 'UI is laid out against the on-screen board');
  assert.ok(n >= 36, `${n} header layouts`);
});

test('safe zone: the layout audit fails a battle whose header would sit in the platform top zone (static check is live)', () => {
  const { scenario, defs } = registry.resolve(validatePlan({ scenario_id: 'sword_vs_shield', arena: 'open', seed: 5, ruleset: 's2' }, { fillSeed: false }).plan);
  const bad = JSON.parse(JSON.stringify(L));
  bad.safe = Object.assign({}, L.safe, { top: 330 });
  const r = auditScenario({ scenario, defs, seed: 5, layout: bad });
  assert.equal(r.passed, false);
  assert.ok(r.critical.some((c) => c.startsWith('safe_zone')), r.critical.join(' | '));
});

test('weapon-aware placement: rotated weapon chunks are real boxes; labels prefer clean spots, wait briefly, then go external; never lost', () => {
  const b = OV.box;
  // tiered placement: hard-clean + weapon-clean first, then a short wait, then weapon overlap allowed (never HP)
  const cands = [b(0, 0, 100, 20), b(0, 40, 100, 60), b(0, 80, 100, 100)];
  const hard = [b(0, 0, 100, 20)], soft = [b(0, 40, 100, 60)];
  assert.equal(OV.placeTiered(cands, hard, soft, null, null, false).i, 2, 'clean of HP and weapons');
  const all = [b(0, 40, 100, 60), b(0, 80, 100, 100)];
  const r = OV.placeTiered(cands, hard, all, null, null, false);
  assert.equal(r.clean, false, 'no clean spot -> not clean: caller waits');
  const r2 = OV.placeTiered(cands, hard, all, null, null, true);
  assert.ok(r2.hardClean && r2.i !== 0, 'after the wait: weapon overlap allowed, HP never');
  // a weapon grazing 2 px of a label does not count as across it
  assert.equal(OV.placeTiered([b(0, 0, 100, 20)], [], [b(98, 0, 140, 20)], null, null, false).clean, true);
  // real engine: weapon boxes follow the rotated sprite (a turning sword's boxes change shape)
  const { scenario, defs } = registry.resolve(validatePlan({ scenario_id: 'sword_vs_hammer', arena: 'open', seed: 7, ruleset: 's2' }, { fillSeed: false }).plan);
  const bt = createBattle({ Matter, scenario, defs, objects, layout: L, seed: 7, fps: 60 });
  const shapes = new Set();
  for (let i = 0; i < 240; i++) { bt.step(); if (i % 20 === 0) { const w = bt.state.fx.geom.weaponBoxes(); assert.ok(w.length >= 2); shapes.add(w.map((q) => Math.round(q.x1 - q.x0) + 'x' + Math.round(q.y1 - q.y0)).join()); } }
  assert.ok(shapes.size >= 4, `weapon boxes change with rotation (${shapes.size} shapes)`);
});

test('weapon-aware placement: across the regression matrix labels are never lost and almost never sit on a weapon', () => {
  let vis = 0, onW = 0, lost = 0, tags = 0;
  for (const [sid, arena, n] of MATRIX) {
    const spec = registry.getScenario(sid), opts = registry.abilityOptions(spec);
    const seed = 222, pick = (l, k) => l.slice(seed % Math.max(1, l.length - k + 1)).slice(0, k);
    const v = validatePlan({ scenario_id: sid, arena, seed, ruleset: 's2', swap_sides: true, abilities: { fighter_a: pick(opts.fighter_a, n), fighter_b: pick(opts.fighter_b, n) } }, { fillSeed: false });
    const { scenario, defs } = registry.resolve(v.plan);
    const bt = createBattle({ Matter, scenario, defs, objects, layout: L, seed, fps: 60 });
    const seen = new Map();
    while (bt.state.frame < bt.totalFrames() && !(bt.state.endTime != null && bt.state.time >= bt.state.endTime)) {
      bt.step();
      for (const t of bt.state.fx.tags) {
        if (!seen.has(t)) seen.set(t, 0);
        if (t.shown && !t.hidden && t.box) { vis++; seen.set(t, seen.get(t) + 1); if (t.onWeapon) onW++; }
      }
    }
    tags += seen.size;
    for (const [, c] of seen) if (c === 0) lost++;
  }
  assert.equal(lost, 0, 'every ability label is shown');
  assert.ok(tags >= 10);
  assert.ok(onW / Math.max(1, vis) < 0.02, `label frames on a weapon ${onW}/${vis}`);
});

test('result card: band chosen from the post-K.O. footprints keeps the winner out from behind it; the winner and K.O. are unchanged', () => {
  for (const [sid, arena, seed] of [['shield_vs_bow', 'center_block', 901], ['hammer_vs_bow', 'bounce_pads', 976], ['sword_vs_shield', 'open', 11]]) {
    const spec = registry.getScenario(sid), opts = registry.abilityOptions(spec);
    const pick = (l, k) => l.slice(seed % Math.max(1, l.length - k + 1)).slice(0, k);
    const v = validatePlan({ scenario_id: sid, arena, seed, ruleset: 's2', swap_sides: seed % 2 === 0, abilities: { fighter_a: pick(opts.fighter_a, 1), fighter_b: pick(opts.fighter_b, 1) } }, { fillSeed: false });
    const { scenario, defs } = registry.resolve(v.plan);
    scenario.presentation = { season: 2, loop: true };
    const pre = runHeadless({ Matter, scenario: JSON.parse(JSON.stringify(scenario)), defs, objects, layout: L, seed, fps: 60 });
    const band = FX.chooseResultBand(pre.state);
    assert.ok(Number.isInteger(band));
    const sc2 = Object.assign(JSON.parse(JSON.stringify(scenario)), { result_band: band });
    const post = runHeadless({ Matter, scenario: sc2, defs, objects, layout: L, seed, fps: 60 });
    assert.equal(post.state.winner && post.state.winner.name, pre.state.winner && pre.state.winner.name, 'same winner');
    assert.equal(post.state.endTime, pre.state.endTime, 'same end');
    assert.equal(post.state.fx.banner.band, band);
    const r = auditScenario({ scenario: sc2, defs, seed });
    assert.ok(!(r.runs.result_on_winner >= 18), `${sid}: winner behind the card ${r.runs.result_on_winner} frames`);
  }
});

test('challenge visual QA: the audit covers objective, HUD, numbers and result, passes real challenges, fails broken layouts', () => {
  const C = require('../service/challenge');
  for (const id of ['damage_1000_60s', 'break_10_structures', 'survive_hazards']) {
    const def = C.getChallenge(id);
    const plan = C.buildPlan(def, { weapon: def.allowed_weapons[0], arena: def.allowed_arenas[0], seed: 5001, date: '2026-12-12' });
    const { scenario, defs } = C.resolvePlan(plan);
    const r = auditScenario({ scenario, defs, seed: plan.seed });
    assert.equal(r.kind, 'challenge');
    assert.equal(r.passed, true, `${id}: ${r.critical.join(' | ')}`);
    for (const k of ['safe_zone', 'hud_overlap', 'hook_covered', 'number_on_hook', 'result_clipped', 'result_short']) assert.ok(!(k in r.runs) || r.runs[k] < 6, `${id} ${k}`);
  }
  // a broken layout (safe zone pushed down onto the challenge HUD) fails QA
  const def = C.getChallenge('damage_1000_60s');
  const plan = C.buildPlan(def, { weapon: def.allowed_weapons[0], arena: def.allowed_arenas[0], seed: 5001, date: '2026-12-12' });
  const { scenario, defs } = C.resolvePlan(plan);
  const bad = JSON.parse(JSON.stringify(L)); bad.safe = Object.assign({}, L.safe, { top: 380 });
  const rb = auditScenario({ scenario, defs, seed: plan.seed, layout: bad });
  assert.equal(rb.passed, false);
  assert.ok(rb.critical.some((c) => c.startsWith('safe_zone')));
});

test('review safe-zone overlay exists only in the review script, never in the render / publish path', () => {
  const vr = fs.readFileSync(path.join(ROOT, 'scripts', 'visual-review.js'), 'utf8');
  assert.ok(/--safe/.test(vr) && /PLATFORM UI/.test(vr));
  for (const d of ['engine', 'video', 'service', 'web']) {
    for (const f of fs.readdirSync(path.join(ROOT, d)).filter((x) => /\.(js|html)$/.test(x))) {
      assert.ok(!/PLATFORM UI/.test(fs.readFileSync(path.join(ROOT, d, f), 'utf8')), `${d}/${f} must not draw the review overlay`);
    }
  }
});

test('pixel font covers every on-screen string (no glyph falls back to "?")', () => {
  const C = require('../service/challenge');
  const CP = require('../service/content_plan');
  const known = new Set([...Object.keys(G.FONT), ' ']);
  const strings = ['READY', 'EXHIBITION', 'COMMUNITY PICK', 'NEW', 'SEASON 2 · BATTLE 001', 'WHO WINS?', '@AZATTLELAB', 'MISS', 'HIT'];
  for (const t of Object.values(CP.COLD_TEXT || {})) strings.push(t);
  for (const t of Object.values(CP.VOTE_TEXT || {})) strings.push(t);
  for (const a of registry.listAbilities()) { const d = registry.getAbility(typeof a === 'string' ? a : a.id); if (!d) continue; strings.push(ui(d).short + ' ×1', d.display_name.toUpperCase() + '!'); }
  for (const id of C.listChallenges().map((x) => (typeof x === 'string' ? x : x.challenge_id))) {
    const def = C.getChallenge(id);
    for (const w of def.allowed_weapons) {
      const plan = C.buildPlan(def, { weapon: w, arena: def.allowed_arenas[0], seed: 1, date: '2026-12-12' });
      strings.push(...plan.ui.hook.split('|'), plan.ui.header_right);
    }
  }
  for (const s0 of strings) for (const ch of s0.toUpperCase()) if (ch !== '·' && ch !== '×') assert.ok(known.has(ch), `"${ch}" in "${s0}" has no pixel glyph`);
});
