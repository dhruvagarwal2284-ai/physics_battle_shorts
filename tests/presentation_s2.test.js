'use strict';
// Season 2 presentation (WS3): cold-open line, episode marker, record tags, badges, vote prompt,
// EXHIBITION / COMMUNITY PICK / NEW / bracket tags and the loop-friendly ending. Every piece is
// drawn only when its battle.json `presentation` field exists; all of it stays out of the platform
// overlay zones (top 120 px, y > 1555, x > 930 below y 960) and never touches the simulation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Matter = require('matter-js');
const G = require('../engine/glyphs');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const { runHeadless } = require('../engine/battle');
const { s2Layout } = require('../engine/renderer');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const season2 = require('../service/season2');
const CP = require('../service/content_plan');
const { captureStills } = require('../video/capture');
const ff = require('../video/ffmpeg');

const L = LAYOUT;
const SIDES = (a = 'hammer', b = 'shield', ca = '#5b8def', cb = '#59b86a') => [
  { name: a, displayName: a.toUpperCase(), color: ca, slot: 'fighter_a' },
  { name: b, displayName: b.toUpperCase(), color: cb, slot: 'fighter_b' },
];
// Header name boxes as the renderer measures them (abilities shift the header up to y 126).
const HEADER = (a, b, y = L.header.y) => ({ left: { x0: 160, x1: 400, y, text: a }, right: { x0: 690, x1: 920, y, text: b } });

// Worst-case official slot presentation (shape of season2.presentationForSlot), longest real texts.
const SLOT = {
  season: 2, crown: 'hammer',
  episode: { season: 2, battle: 14, slot_id: 'S2-B014', text: 'SEASON 2 \u00b7 BATTLE 014' },
  cold_open: { type: 'season_opener', text: CP.COLD_TEXT.season_opener, preferred: 'season_opener' },
  vote_prompt: { type: 'comment_pick', text: CP.VOTE_TEXT.comment_pick },
  records: { fighter_a: { weapon: 'hammer', w: 10, l: 12, text: 'HAMMER 10-12 THIS SEASON' }, fighter_b: { weapon: 'shield', w: 13, l: 14, text: 'SHIELD 13-14 THIS SEASON' } },
  badges: { fighter_a: ['CHAMPION', '12 WIN STREAK'], fighter_b: ['12 WIN STREAK', 'REMATCH'] },
  opening_backdrop_used: false, loop: true,
};

function assertSafe(pieces, label) {
  const S = L.safe;
  for (const p of pieces) {
    const b = p.box, id = `${label}:${p.id}:${p.text}`;
    assert.ok(b.x0 >= 0 && b.x1 <= L.width, `${id} inside the frame width ${JSON.stringify(b)}`);
    assert.ok(b.y0 >= S.top, `${id} below the top ${S.top} px ${JSON.stringify(b)}`);
    assert.ok(b.y1 <= S.bottom, `${id} above y ${S.bottom} ${JSON.stringify(b)}`);
    if (b.y1 > S.rightFromY) assert.ok(b.x1 <= S.right, `${id} left of x ${S.right} below y ${S.rightFromY} ${JSON.stringify(b)}`);
  }
}
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

test('safe zones match the contract', () => {
  // top 220: Instagram Reels' organic top bar (the most conservative of Shorts / Reels).
  assert.deepEqual(L.safe, { top: 220, bottom: 1555, right: 930, rightFromY: 960 });
});

test('no Season 2 field, no Season 2 piece (Season 1 presentations draw nothing new)', () => {
  for (const pres of [null, undefined, {}, { season: 1, crown: 'sword' }, { season: 1, backdrop: 'season_opening' }]) {
    const o = s2Layout(pres, L, SIDES(), HEADER('HAMMER', 'SHIELD'));
    assert.equal(o.pieces.length, 0, JSON.stringify(pres));
    assert.equal(o.hook, null); assert.equal(o.episode, null); assert.equal(o.loop, false);
  }
});

test('every Season 2 string is drawable in the pixel font', () => {
  const texts = [...Object.values(CP.COLD_TEXT), ...Object.values(CP.VOTE_TEXT), SLOT.episode.text, 'SEASON 2 \u00b7 BATTLE 056',
    'CHAMPION', '12 WIN STREAK', 'REMATCH', 'NEW', 'EXHIBITION', 'COMMUNITY PICK', 'SEMIFINAL 1', 'SEMIFINAL 2', 'FINAL',
    SLOT.records.fighter_a.text, 'SWORD 0-1 THIS SEASON'];
  for (const t of texts) for (const ch of t) assert.ok(G.FONT[ch], `glyph for "${ch}" in "${t}"`);
});

test('worst-case slot card: every piece present, inside the safe zones, no overlaps', () => {
  for (const hy of [L.header.y, L.header.y - L.abilityHud.headerShift]) {
    const o = s2Layout(SLOT, L, SIDES(), HEADER('HAMMER', 'SHIELD', hy));
    const ids = o.pieces.map((p) => p.id);
    assert.ok(o.hook && o.episode && o.loop);
    assert.equal(ids.filter((i) => i === 'record').length, 2);
    assert.equal(ids.filter((i) => i === 'badge').length, 4);
    assert.equal(ids.filter((i) => i === 'vote_prompt').length, 1);
    assertSafe(o.pieces, 'slot');
    for (let i = 0; i < o.pieces.length; i++) for (let j = i + 1; j < o.pieces.length; j++) {
      assert.ok(!overlap(o.pieces[i].box, o.pieces[j].box), `${o.pieces[i].text} / ${o.pieces[j].text} overlap`);
    }
    // the cold-open line keeps the hook position and the one shared fit rule
    assert.equal(o.hook.y, L.arena.y + L.arena.h * L.hook.y);
    assert.ok(o.hook.box.x0 >= L.arena.x + L.coldOpen.margin - 1 && o.hook.box.x1 <= L.arena.x + L.arena.w - L.coldOpen.margin + 1);
    // the card stays under the spawn area and above the bottom overlay zone; left row left-aligned
    const recs = o.card.filter((p) => p.id === 'record');
    assert.equal(recs[0].box.x0, L.preFight.xMin); assert.equal(recs[1].box.x1, L.preFight.xMax);
    assert.equal(recs[0].scale, recs[1].scale, 'both record lines share one scale');
  }
});

test('cold-open texts share one fit rule (largest integer scale <= hook scale that fits)', () => {
  const room = L.arena.w - 2 * L.coldOpen.margin;
  for (const t of Object.values(CP.COLD_TEXT)) {
    const o = s2Layout({ cold_open: { type: 'x', text: t } }, L, SIDES(), null);
    const want = Math.max(1, Math.min(L.hook.scale, Math.floor(room / G.textWidth(t))));
    assert.equal(o.hook.scale, want, t);
    assert.equal(o.pieces.length, 1);
  }
  assert.equal(s2Layout({ cold_open: { type: 'who_wins', text: 'WHO WINS?' } }, L, SIDES(), null).hook.scale, L.hook.scale, 'WHO WINS? keeps the S1 size');
});

test('each field drives only its own piece; badges capped at 2', () => {
  const one = (pres) => s2Layout(pres, L, SIDES(), HEADER('HAMMER', 'SHIELD')).pieces.map((p) => p.id).sort();
  assert.deepEqual(one({ episode: SLOT.episode }), ['episode']);
  assert.deepEqual(one({ vote_prompt: SLOT.vote_prompt }), ['vote_prompt']);
  assert.deepEqual(one({ records: { fighter_b: SLOT.records.fighter_b } }), ['record']);
  assert.deepEqual(one({ badges: { fighter_a: ['CHAMPION', 'REMATCH', '3 WIN STREAK'], fighter_b: [] } }), ['badge', 'badge']);
  assert.deepEqual(one({ loop: true }), []);
  assert.equal(s2Layout({ loop: true }, L, SIDES(), null).loop, true);
});

test('special presentations from season2.presentationForSpecial: EXHIBITION + NEW, COMMUNITY PICK, bracket', () => {
  const exh = season2.presentationForSpecial({ special: { kind: 'exhibition', new_fighter: 'shield' }, plan: { fighters: ['sword', 'shield'] } });
  let o = s2Layout(exh, L, SIDES('sword', 'shield'), HEADER('SWORD', 'SHIELD'));
  assert.equal(o.tag.text, 'EXHIBITION', 'tag_secondary exhibition gives the board chip');
  assert.equal(o.episode, null, 'exhibitions carry no episode');
  assert.equal(o.news.length, 1); assert.equal(o.news[0].who, 'shield');
  assert.ok(o.news[0].box.x0 >= 920 + L.newTag.gap, 'NEW sits right of the right-hand name');
  assertSafe(o.pieces, 'exhibition');
  // a new fighter on the left gets its chip before the name, matched by name even if the header is swapped
  o = s2Layout({ tag: { kind: 'new', text: 'NEW', new_fighters: ['shield'] } }, L, SIDES('shield', 'bow'), HEADER('BOW', 'SHIELD'));
  assert.ok(o.news[0].box.x0 > 690, 'chip follows the header box that shows SHIELD');

  const cp = season2.presentationForSpecial({ special: { kind: 'community_pick' }, plan: { fighters: ['sword', 'bow'] } });
  o = s2Layout(cp, L, SIDES('sword', 'bow'), HEADER('SWORD', 'BOW'));
  assert.equal(o.tag.text, 'COMMUNITY PICK'); assertSafe(o.pieces, 'community');

  for (const [match, text] of [['sf1', 'SEMIFINAL 1'], ['sf2', 'SEMIFINAL 2'], ['final', 'FINAL']]) {
    const br = season2.presentationForSpecial({ special: { kind: 'bracket', match }, plan: { fighters: ['sword', 'hammer'] }, bracket: { seeds: ['sword', 'hammer', 'bow', 'shield'] } });
    o = s2Layout(Object.assign({}, br, { episode: SLOT.episode }), L, SIDES('sword', 'hammer'), HEADER('SWORD', 'HAMMER'));
    assert.equal(o.tag.text, text);
    assert.ok(o.tag.box.x0 >= o.episode.box.x1, 'tag after the episode marker');
    const credit = L.arena.x + L.arena.w - L.watermark.pad - G.textWidth(L.watermark.text) * L.watermark.scale;
    assert.ok(o.tag.box.x1 <= credit - L.tag.creditGap, 'tag clear of the channel credit');
    assertSafe(o.pieces, text);
  }
});

test('swap_sides: card rows follow the screen side, records stay with their fighter', () => {
  const screen = SIDES().reverse(); // fighter_b (shield) on the left of the screen
  const o = s2Layout(SLOT, L, screen, HEADER('SHIELD', 'HAMMER'));
  const recs = o.card.filter((p) => p.id === 'record');
  assert.equal(recs[0].text, SLOT.records.fighter_b.text); assert.equal(recs[0].box.x0, L.preFight.xMin);
  assert.equal(recs[1].text, SLOT.records.fighter_a.text); assert.equal(recs[1].box.x1, L.preFight.xMax);
});

// ---- simulation untouched + loop ending timing ----
const PLAN = { scenario_id: 'sword_vs_bow', seed: 4, arena: 'open', duration: 55, abilities: { fighter_a: [], fighter_b: [] } };
function sim(pres) {
  const v = validatePlan(PLAN); assert.ok(v.ok);
  const r = registry.resolve(v.plan);
  if (pres) r.scenario.presentation = pres;
  const b = runHeadless({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: v.plan.seed, fps: 60 });
  return { r, v, b, sm: b.summary() };
}

test('presentation never changes the fight; loop adds exactly loop.extraHold to the video', () => {
  const base = sim(null), s2 = sim(Object.assign({}, SLOT, { loop: false })), lp = sim(SLOT);
  const strip = (sm) => { const o = Object.assign({}, sm); delete o.frames; delete o.duration; return JSON.stringify(o); };
  assert.equal(strip(s2.sm), strip(base.sm));
  assert.equal(strip(lp.sm), strip(base.sm));
  assert.equal(s2.sm.frames, base.sm.frames, 'non-loop S2 job: same length');
  assert.equal(lp.sm.frames - base.sm.frames, Math.round(L.loop.extraHold * 60), 'loop adds <= 0.5 s');
  assert.ok(L.loop.extraHold <= 0.5 && L.loop.fade >= 0.3 && L.loop.fade <= 0.5);
  // result readable >= 1.2 s before the dissolve starts
  const T = lp.r.scenario.timing, hold = (T.result_hold != null ? T.result_hold : T.outro) + L.loop.extraHold;
  // fully opaque from bandDelay + its 0.25 s fade-in until the dissolve starts
  assert.ok(hold - L.loop.bandDelay - 0.25 - L.loop.fade >= 1.3, `band readable ${(hold - L.loop.bandDelay - 0.25 - L.loop.fade).toFixed(2)} s`);
});

function rgb(f) {
  const r = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 27 });
  assert.equal(r.status, 0);
  return r.stdout;
}

test('rendered: card visible at 0 s and gone by 2.6 s; loop last frame == frame 0; no pixels in overlay zones change', { timeout: 240000 }, async () => {
  const s1 = sim(null), s2 = sim(SLOT);
  const last = s2.sm.frames;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-s2p-'));
  try {
    fs.mkdirSync(path.join(dir, "a")); fs.mkdirSync(path.join(dir, "b"));
    const a = await captureStills({ scenario: s1.r.scenario, defs: s1.r.defs, seed: PLAN.seed, fps: 60, width: 1080, height: 1920 }, [0, 156], path.join(dir, 'a'));
    const b = await captureStills({ scenario: s2.r.scenario, defs: s2.r.defs, seed: PLAN.seed, fps: 60, width: 1080, height: 1920 }, [0, 156, last], path.join(dir, 'b'));
    const A0 = rgb(a[0]), A1 = rgb(a[1]), B0 = rgb(b[0]), B1 = rgb(b[1]), BL = rgb(b[2]);
    const W = 1080, px = (buf, x, y) => (y * W + x) * 3;
    const diffIn = (P, Q, x0, y0, x1, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = px(P, x, y); if (P[i] !== Q[i] || P[i + 1] !== Q[i + 1] || P[i + 2] !== Q[i + 2]) n++; } return n; };
    // the S2 cover differs from the S1 cover in the card region and the top row ...
    assert.ok(diffIn(A0, B0, L.preFight.xMin, L.preFight.top, L.preFight.xMax, 1550) > 500, 'card drawn on the cover');
    // ... but never in the bottom overlay zone, the top 120 px or the right column (the S1 HUD there is unchanged)
    assert.equal(diffIn(A0, B0, 0, 1556, W, 1920), 0, 'bottom zone untouched');
    assert.equal(diffIn(A0, B0, 0, 0, W, 120), 0, 'top zone untouched');
    assert.equal(diffIn(A0, B0, 931, 960, W, 1556), 0, 'right column untouched');
    // card faded out by 2.6 s: the card region equals the S1 frame there
    assert.equal(diffIn(A1, B1, L.preFight.xMin, L.preFight.top, L.preFight.xMax, 1550), 0, 'card gone after the cold open');
    // loop: the last frame dissolves into the frame-0 composition
    const loopDiff = diffIn(B0, BL, 0, 0, W, 1920);
    assert.equal(loopDiff, 0, `last frame == frame 0 (${loopDiff} px differ)`);
    assert.ok(crypto.createHash('sha1').update(B0).digest('hex').length === 40);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
