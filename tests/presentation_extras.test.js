'use strict';
// Presentation extras on battle videos: the channel watermark (every frame) and the defending
// season champion's crown (per job, from battle.json `presentation`). Both are drawn by the
// renderer only; the simulation never reads them.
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
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { captureStills } = require('../video/capture');
const ff = require('../video/ffmpeg');
const BD = require('../engine/backdrops');

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

test('watermark text and crown are drawable in the pixel kit', () => {
  for (const ch of LAYOUT.watermark.text) assert.ok(G.FONT[ch], `glyph for "${ch}"`);
  assert.equal(LAYOUT.watermark.text, LAYOUT.watermark.text.toUpperCase());
  const bm = G.iconBitmap('crown');
  assert.ok(bm.length >= 5 && bm[0].length >= 7);
  assert.ok(LAYOUT.watermark.alpha > 0 && LAYOUT.watermark.alpha <= 0.6, 'credit stays dim');
});

/** RGB pixels of a PNG (via ffmpeg). */
function rgb(file) {
  const r = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  assert.equal(r.status, 0);
  return r.stdout;
}

test('frame 0: the crown sits on the champion only, the watermark is in the arena corner, the battle is unchanged', { timeout: 180000 }, async () => {
  const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'open', duration: 55, abilities: { fighter_a: [], fighter_b: [] } });
  const make = (presentation) => { const r = registry.resolve(v.plan); if (presentation) r.scenario.presentation = presentation; return r; };
  const hash = (r) => { const b = runHeadless({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: 4, fps: 60 }); return crypto.createHash('sha1').update(JSON.stringify([b.summary(), b.state.events])).digest('hex'); };
  const crowned = make({ season: 2, crown: 'sword' }), plain = make(null);
  assert.equal(hash(crowned), hash(plain), 'presentation never changes the simulation');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-crown-'));
  const shot = async (r, name) => { const d = path.join(dir, name); fs.mkdirSync(d); return (await captureStills({ scenario: r.scenario, defs: r.defs, seed: 4, fps: 60, width: 1080, height: 1920 }, [0], d))[0]; };
  const a = rgb(await shot(crowned, 'a')), b = rgb(await shot(plain, 'b'));
  const gold = hex(LAYOUT.crown.color);
  const count = (buf, [r, g, bl]) => { let n = 0; for (let i = 0; i < buf.length; i += 3) if (buf[i] === r && buf[i + 1] === g && buf[i + 2] === bl) n++; return n; };
  assert.ok(count(a, gold) > 100, 'crown pixels drawn');
  assert.equal(count(b, gold), 0, 'no crown without a defending champion');
  // watermark: the top-right corner of the arena carries more than the flat board + grid
  const A = LAYOUT.arena, W = LAYOUT.watermark;
  const tw = G.textWidth(W.text) * W.scale, th = (G.FONT_H + 2) * W.scale;
  const board = new Set([hex(LAYOUT.theme.arena).join(','), '38,40,45']);
  let other = 0;
  for (let y = A.y + W.pad; y < A.y + W.pad + th; y++) for (let x = A.x + A.w - W.pad - tw; x < A.x + A.w - W.pad; x++) {
    const i = (y * 1080 + x) * 3;
    if (!board.has(`${b[i]},${b[i + 1]},${b[i + 2]}`)) other++;
  }
  assert.ok(other > tw * th * 0.15, `watermark pixels in the corner (${other})`);
});

test('season tag: "SEASON <n>" in the arena top-left only when the job counts for a season; sim unchanged', { timeout: 180000 }, async () => {
  const T = LAYOUT.seasonTag, A = LAYOUT.arena, W = LAYOUT.watermark;
  const label = T.format.replace('{n}', '12');
  for (const ch of label) assert.ok(G.FONT[ch], `glyph for "${ch}"`);
  const tw = G.textWidth(T.format.replace('{n}', '1')) * T.scale, th = (G.FONT_H + 2) * T.scale;
  // Platform-safe: inside the arena (clear of the Shorts/Reels bottom + right-edge overlays)
  // and clear of the watermark in the opposite corner.
  assert.ok(A.x + T.pad + G.textWidth(label) * T.scale < A.x + A.w - W.pad - G.textWidth(W.text) * W.scale - 40, 'tag and watermark do not meet');
  assert.ok(A.y + T.pad + th < LAYOUT.height * 0.75, 'tag sits above the bottom overlay zone');
  const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'open', duration: 55, abilities: { fighter_a: [], fighter_b: [] } });
  const make = (presentation) => { const r = registry.resolve(v.plan); if (presentation) r.scenario.presentation = presentation; return r; };
  const hash = (r) => { const b = runHeadless({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: 4, fps: 60 }); return crypto.createHash('sha1').update(JSON.stringify([b.summary(), b.state.events])).digest('hex'); };
  const tagged = make({ season: 1, crown: null }), plain = make({ season: null, crown: null });
  assert.equal(hash(tagged), hash(plain), 'presentation never changes the simulation');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-season-'));
  const shot = async (r, name, f) => { const d = path.join(dir, name); fs.mkdirSync(d); return (await captureStills({ scenario: r.scenario, defs: r.defs, seed: 4, fps: 60, width: 1080, height: 1920 }, [f], d))[0]; };
  // drawn against the on-screen board (engine/overlay.js screenLayout)
  const BA = require('../engine/overlay').screenLayout(LAYOUT).arena;
  const x0 = BA.x + T.pad, y0 = BA.y + T.pad;
  for (const f of [0, 900]) {
    const a = rgb(await shot(tagged, `a${f}`, f)), b = rgb(await shot(plain, `b${f}`, f));
    let diffIn = 0, diffOut = 0;
    for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) {
      const i = (y * 1080 + x) * 3;
      if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
      const inBox = x >= x0 - 2 && x <= x0 + tw + 2 && y >= y0 - 2 && y <= y0 + th + 2;
      if (inBox) diffIn++; else diffOut++;
    }
    assert.ok(diffIn > tw * th * 0.1, `frame ${f}: tag drawn (${diffIn} px)`);
    assert.equal(diffOut, 0, `frame ${f}: nothing else on screen changes`);
  }
});

test('presentationFor: season only for matchups on the frozen roster', () => {
  const Season = require('../service/season');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-roster-'));
  const clock = Season.seasonClock('2026-11-01');
  const now = '2026-11-02T10:00:00.000Z';
  assert.equal(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'] }, nowIso: now }).season, 1, 'no frozen roster yet: counts');
  fs.mkdirSync(path.join(root, 'seasons'), { recursive: true });
  fs.writeFileSync(Season.rosterFile(root, 1), JSON.stringify({ season: 1, roster: [{ scenario_id: 'sword_vs_bow', fighters: ['sword', 'bow'] }] }));
  assert.equal(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['bow', 'sword'] }, nowIso: now }).season, 1);
  assert.equal(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['hammer', 'bow'] }, nowIso: now }).season, null, 'not on the roster: no tag');
  assert.equal(Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'] }, nowIso: '2026-10-30T10:00:00.000Z' }).season, null, 'pre-season: no tag');
});

test('presentationFor: the season_opening backdrop only during each season\'s first 7 days', () => {
  const Season = require('../service/season');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-opening-'));
  const clock = Season.seasonClock('2026-11-01');
  const at = (iso) => Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'] }, nowIso: iso }).backdrop;
  assert.equal(at('2026-11-01T12:00:00.000Z'), undefined, 'pre-season (before Sunday 18:00 IST)');
  assert.equal(at('2026-11-01T12:31:00.000Z'), 'season_opening', 'season 1 just started');
  assert.equal(at('2026-11-02T15:30:00.000Z'), 'season_opening', 'day 2, 21:00 IST slot');
  assert.equal(at('2026-11-08T12:30:00.000Z'), 'season_opening', 'last instant of the opening week');
  assert.equal(at('2026-11-08T12:31:00.000Z'), undefined, 'week 2: arenas keep their own backdrops');
  // Season 2 (docs/SEASON_2_RULES.md, D5): the opening backdrop is used on the open arena only.
  const at2 = (iso, arena) => Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['sword', 'bow'], arena }, nowIso: iso }).backdrop;
  // Season 2 was restarted Fri 11 Dec 18:00 IST, so its opening week runs to Fri 18 Dec 18:00 IST.
  assert.equal(at('2026-12-11T12:31:00.000Z'), undefined, 'season 2 opening: no backdrop without the open arena');
  assert.equal(at2('2026-12-11T12:31:00.000Z', 'spike_pit'), undefined, 'season 2 opening: other arenas keep their own');
  assert.equal(at2('2026-12-11T12:31:00.000Z', 'open'), 'season_opening', 'season 2 opening on the open arena');
  assert.equal(at2('2026-12-18T12:30:00.000Z', 'open'), 'season_opening', 'last instant of the season 2 opening week');
  assert.equal(at2('2026-12-18T12:31:00.000Z', 'open'), undefined);
  // not on the frozen roster: no season tag, but the opening backdrop still marks the week
  fs.mkdirSync(path.join(root, 'seasons'), { recursive: true });
  fs.writeFileSync(Season.rosterFile(root, 1), JSON.stringify({ season: 1, roster: [{ scenario_id: 'sword_vs_bow', fighters: ['sword', 'bow'] }] }));
  const p = Season.presentationFor({ lbRoot: root, clock, plan: { fighters: ['hammer', 'bow'] }, nowIso: '2026-11-02T15:30:00.000Z' });
  assert.deepEqual(p, { season: null, crown: null, backdrop: 'season_opening' });
  assert.ok(BD.IDS.includes(Season.OPENING_BACKDROP));
});

test('presentation.backdrop overrides the arena backdrop inside the arena only; sim unchanged', { timeout: 180000 }, async () => {
  const A = LAYOUT.arena;
  const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 4, arena: 'center_block', duration: 55, abilities: { fighter_a: [], fighter_b: [] } });
  const make = (presentation) => { const r = registry.resolve(v.plan); if (presentation) r.scenario.presentation = presentation; return r; };
  const hash = (r) => { const b = runHeadless({ Matter, scenario: r.scenario, defs: r.defs, objects, layout: LAYOUT, seed: 4, fps: 60 }); return crypto.createHash('sha1').update(JSON.stringify([b.summary(), b.state.events])).digest('hex'); };
  const opening = make({ season: 1, crown: null, backdrop: 'season_opening' }), plain = make({ season: 1, crown: null });
  const bogus = make({ season: 1, crown: null, backdrop: 'lava_cave' });
  assert.equal(plain.scenario.arena.backdrop, 'castle_hall');
  assert.equal(hash(opening), hash(plain), 'presentation never changes the simulation');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-opening-'));
  const shot = async (r, name) => { const d = path.join(dir, name); fs.mkdirSync(d); return (await captureStills({ scenario: r.scenario, defs: r.defs, seed: 4, fps: 60, width: 1080, height: 1920 }, [0], d))[0]; };
  const a = rgb(await shot(opening, 'a')), b = rgb(await shot(plain, 'b')), c = rgb(await shot(bogus, 'c'));
  let diffIn = 0, diffOut = 0;
  for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) {
    const i = (y * 1080 + x) * 3;
    if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
    if (x >= A.x && x < A.x + A.w && y >= A.y && y < A.y + A.h) diffIn++; else diffOut++;
  }
  assert.ok(diffIn > A.w * A.h * 0.2, `opening backdrop painted (${diffIn} px differ)`);
  assert.equal(diffOut, 0, 'nothing outside the arena changes');
  assert.ok(Buffer.compare(b, c) === 0, 'an unknown presentation backdrop falls back to the arena one');
});
