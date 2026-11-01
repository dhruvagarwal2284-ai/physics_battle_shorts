// Pixel art for arena materials and hazards (same art spec as the fighters: shapes.js
// PIX-sized pixels, 2-3 flat tones per material, light from the top-left, auto 1-px dark
// outline). Pure data + small builders; the renderer bakes and draws them. UMD.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.arenaArt = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  // Restricted palettes (muted, flat).
  const STEEL = { a: '#c3cbd4', b: '#8d97a3', c: '#5d6672', d: '#3a3f48' };      // spike light / mid / dark / base
  // Ice stays dim like the stone obstacles (and clearly apart from the hammer's #7fb2e5):
  // a blue-grey block, a lighter frozen band + pale rim on its exposed faces, sparse glints.
  const ICE = { base: '#34474e', body: '#4b6a73', rim: '#a9d2d8', glint: '#cfe8ec', edge: '#55707a' };
  // Pad rubber: muted violet (no fighter colour is near it) on steel coil springs.
  const PAD = { top: '#b3a5d6', mid: '#7f6faa', dark: '#55497a', glint: '#ddd5f0', coil: '#9aa3ae', coilDark: '#5d6672' };
  const WOOD = { l: '#b48552', m: '#8c6239', d: '#5f4126', r: '#d8bd92', R: '#a47c4f' };
  const IRON = { l: '#8d97a3', d: '#4f5661' };

  /**
   * One row of `n` spike teeth (tips up), 5 sprite px per tooth, on a 1-px dark steel base.
   * Height = 4 px (+ outline). Local origin: bottom-centre of the base row.
   */
  function spikeRow(n) {
    const tooth = ['..a..', '.aab.', 'aabbc', 'ddddd'];
    const rows = tooth.map((r) => r.repeat(n));
    return S.pixelSprite(rows, { a: STEEL.a, b: STEEL.b, c: STEEL.c, d: STEEL.d }, [(5 * n) / 2 - 0.5, 3.5]);
  }

  /** Log sprite: 18 x 4 px of bark with end-grain rings; collider = (18+1) x (4+1) PIX. */
  const LOG_ROWS = [
    '.llllllllllllllll.',
    'rmmmmlmmmmmmmmlmmr',
    'Rmmdmmmmmmmdmmmmmr',
    '.dddddddddddddddd.',
  ];
  const log = S.pixelSprite(LOG_ROWS, { l: WOOD.l, m: WOOD.m, d: WOOD.d, r: WOOD.r, R: WOOD.R }, [8.5, 1.5]);
  const LOG_SIZE = { w: (18 + 1) * P, h: (4 + 1) * P };

  /** Ceiling bracket the chains hang from. */
  const bracket = S.pixelSprite(['abbba', '.aba.'], { a: IRON.l, b: IRON.d }, [2, -0.5]);

  return { P, STEEL, ICE, PAD, WOOD, IRON, spikeRow, log, LOG_SIZE, bracket };
});
