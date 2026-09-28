// ARROW — projectile, drawn as a pixel-art sprite (art spec: shapes.js).
// Local frame: +x = tip direction, origin at the shaft centre.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).arrow = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  //            u: -6 ........ 0 ........ 6
  const ROWS = [
    'ff.........h.',
    'Faaaaaaaaaahh',
    'FF.........H.',
  ];
  const PALETTE = {
    f: '#d8cfbd', F: '#a29986',   // feathers light / dark
    a: '#8d6139',                 // shaft
    h: '#c3cbd4', H: '#7d8894',   // steel head light / dark
  };
  const sprite = S.pixelSprite(ROWS, PALETTE, [6, 1]);

  // Collider: shaft + head triangle, halfway into the outline.
  const G = { tail: -7 * P, headBase: 4.5 * P, tip: 7 * P, shaftW: 1.5 * P, headW: 3 * P };
  const SHAFT = [[G.tail, -G.shaftW / 2], [G.headBase, -G.shaftW / 2], [G.headBase, G.shaftW / 2], [G.tail, G.shaftW / 2]];
  const HEAD = [[G.headBase - 4, -G.headW / 2], [G.tip, 0], [G.headBase - 4, G.headW / 2]];

  function build(Matter, x, y, stats) {
    const parts = [
      S.polyPart(Matter, x, y, SHAFT, { label: 'shaft', density: stats.density }),
      S.polyPart(Matter, x, y, HEAD, { label: 'head', density: stats.density * stats.headDensityScale }),
    ];
    return S.compound(Matter, x, y, parts, {
      label: 'arrow', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  return { name: 'arrow', kind: 'projectile', geometry: G, sprite, iconAngle: 0, build };
});
