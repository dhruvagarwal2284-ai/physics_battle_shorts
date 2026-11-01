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
