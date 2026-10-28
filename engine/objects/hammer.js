// HAMMER — heavy melee combatant, drawn as a pixel-art sprite (art spec: shapes.js).
// Local frame: +x toward the hammer head, origin at the hub = the HP circle that sits
// over the grip. Colliders follow the sprite's pixel grid: a light wooden handle, a
// dense steel head (the striking part, so the centre of mass sits toward the head and
// the hammer swings and tumbles head-heavy), the hub (vulnerable) and an iron pommel.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).hammer = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  // Sprite pixel layout along u (handle axis), v (across):
  //   pommel u -6..-5 | leather grip u -4..3 | wooden handle u 4..15 | steel head u 16..21 (v -5..5)
  const U0 = -6, U1 = 21, V0 = -5, V1 = 5;
  function cell(u, v) {
    const av = Math.abs(v);
    if (u >= -6 && u <= -5 && av <= 1) return v < 0 || (v === 0 && u === -6) ? 'k' : 'K';
    if (u >= -4 && u <= 3 && av <= 1) return v < 0 ? 'r' : v > 0 ? 'R' : (u % 2 ? 'r' : 'R');
    if (u >= 4 && u <= 15 && av <= 1) return v < 0 ? 'l' : v === 0 ? 'm' : 'd';
    if (u >= 16 && u <= 21 && av <= 5) {
      if (u === 21 && av <= 4) return 's';                 // striking face
      if (v === -5 || u === 16) return 'w';                // lit top / back edge
      if (v === 5 || u === 20) return 'D';                 // shaded bottom / front band
      if (u === 18 && av <= 3) return 'S';                 // a darker centre band (wedge seam)
      return 's';
    }
    return '.';
  }
  const ROWS = [];
  for (let v = V0; v <= V1; v++) { let s = ''; for (let u = U0; u <= U1; u++) s += cell(u, v); ROWS.push(s); }
  const PALETTE = {
    w: '#dfe5ec', s: '#a9b4c0', S: '#8b96a3', D: '#69737f', // steel light / mid / mid-dark / dark
    l: '#b07a45', m: '#8c5c31', d: '#5e3c1e',                // wooden handle light / mid / dark
    r: '#6b4428', R: '#432913',                              // leather grip light / dark
    k: '#8d939b', K: '#565b63',                              // iron pommel light / dark
  };
  const sprite = S.pixelSprite(ROWS, PALETTE, [-U0, -V0]);

  // Colliders sit halfway into the 1-pixel outline.
  const G = {
    hubR: 44,
    handleX0: -4.5 * P, handleX1: 15.5 * P, handleH: 1.5 * P,
    headX0: 15.5 * P, headX1: 21.5 * P, headH: 5.5 * P,
    pommelX: -5.5 * P, pommelR: 1.7 * P,
    tipX: 21.5 * P, // farthest striking point along +x (near-miss sampling, abilities)
  };
  const HANDLE = [[G.handleX0, -G.handleH], [G.handleX1, -G.handleH], [G.handleX1, G.handleH], [G.handleX0, G.handleH]];
  // Head with slightly chamfered corners (one sprite pixel), so it rolls off edges instead of snagging.
  const c = 0.6 * P;
  const HEAD = [[G.headX0, -G.headH + c], [G.headX0 + c, -G.headH], [G.headX1 - c, -G.headH], [G.headX1, -G.headH + c],
    [G.headX1, G.headH - c], [G.headX1 - c, G.headH], [G.headX0 + c, G.headH], [G.headX0, G.headH - c]];

  function build(Matter, x, y, stats) {
    const d = stats.density;
    const parts = [
      S.polyPart(Matter, x, y, HEAD, { label: 'head', density: d * (stats.headDensityScale || 2.5) }),
      S.polyPart(Matter, x, y, HANDLE, { label: 'handle', density: d * (stats.handleDensityScale || 0.6) }),
      Matter.Bodies.circle(x, y, G.hubR, { label: 'hub', density: d }),
      Matter.Bodies.circle(x + G.pommelX, y, G.pommelR, { label: 'pommel', density: d }),
    ];
    return S.compound(Matter, x, y, parts, {
      label: 'hammer', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  return { name: 'hammer', kind: 'melee', geometry: G, sprite, hub: { x: 0, y: 0, r: G.hubR }, iconAngle: -Math.PI / 4, build };
});
