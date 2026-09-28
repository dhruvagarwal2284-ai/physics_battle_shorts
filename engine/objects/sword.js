// SWORD — melee combatant, drawn as a pixel-art sprite (art spec: shapes.js).
// Local frame: +x toward the blade tip, origin at the hub = the HP circle that
// sits over the grip. Colliders follow the same pixel grid as the sprite, so the
// visible silhouette is what collides: blade, guard, hub (vulnerable), pommel.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).sword = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  // Sprite pixel layout along u (blade axis), v (across):
  //   pommel u -7..-6 | grip u -5..8 (partly under the HP circle) | guard u 9..10 | blade u 11..26 | tip u 27
  const U0 = -7, U1 = 27, V0 = -3, V1 = 3;
  function cell(u, v) {
    const av = Math.abs(v);
    if (u >= -7 && u <= -6 && av <= 1) return v < 0 || (v === 0 && u === -7) ? 'y' : 'Y';
    if (u >= -5 && u <= 8 && av <= 1) return v < 0 ? 'r' : v > 0 ? 'R' : (u % 2 ? 'r' : 'R');
    if (u === 9 && av <= 3) return v < 3 ? 'y' : 'Y';
    if (u === 10 && av <= 3) return v < 0 ? 'y' : 'Y';
    if (u >= 11 && u <= 26 && av <= 1) return v < 0 ? 'w' : v === 0 ? 's' : 'd';
    if (u === 27 && v === 0) return 's';
    return '.';
  }
  const ROWS = [];
  for (let v = V0; v <= V1; v++) { let s = ''; for (let u = U0; u <= U1; u++) s += cell(u, v); ROWS.push(s); }
  const PALETTE = {
    w: '#e8edf2', s: '#b4bfcb', d: '#76828f', // steel  light / mid / dark
    y: '#e2b04a', Y: '#9c6f22',               // brass  light / dark
    r: '#83522f', R: '#553219',               // leather light / dark
  };
  const sprite = S.pixelSprite(ROWS, PALETTE, [-U0, -V0]);

  // Colliders sit halfway into the 1-pixel outline.
  const G = {
    hubR: 44,
    bladeX0: 10.5 * P, bladeX1: 26.5 * P, tipX: 28 * P, bladeH: 2 * P,
    guardX0: 8 * P, guardX1: 11 * P, guardH: 4 * P,
    pommelX: -6.5 * P, pommelR: 1.8 * P,
  };
  const BLADE = [[G.bladeX0, -G.bladeH], [G.bladeX1, -G.bladeH], [G.tipX, 0], [G.bladeX1, G.bladeH], [G.bladeX0, G.bladeH]];
  const GUARD = [[G.guardX0, -G.guardH], [G.guardX1, -G.guardH], [G.guardX1, G.guardH], [G.guardX0, G.guardH]];

  function build(Matter, x, y, stats) {
    const d = stats.density;
    const parts = [
      S.polyPart(Matter, x, y, BLADE, { label: 'blade', density: d * stats.bladeDensityScale }),
      S.polyPart(Matter, x, y, GUARD, { label: 'guard', density: d }),
      Matter.Bodies.circle(x, y, G.hubR, { label: 'hub', density: d }),
      Matter.Bodies.circle(x + G.pommelX, y, G.pommelR, { label: 'pommel', density: d }),
    ];
    return S.compound(Matter, x, y, parts, {
      label: 'sword', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  return { name: 'sword', kind: 'melee', geometry: G, sprite, hub: { x: 0, y: 0, r: G.hubR }, iconAngle: -Math.PI / 4, build };
});
