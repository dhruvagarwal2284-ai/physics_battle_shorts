// BOW — ranged combatant, drawn as a pixel-art sprite (art spec: shapes.js).
// Local frame: +x = firing direction, origin at the hub = the HP circle over the
// grip. The limbs are a 2-pixel arc bulging toward +x, the string is a dotted
// pixel line between the limb tips. Colliders follow the same arc.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).bow = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  const R = 17;          // arc radius, sprite pixels
  const HALF = 1.0;      // half-angle of the limbs, rad
  const G = { hubR: 44, arcR: (R + 0.5) * P, arcCx: -R * P, arcHalf: HALF, limbW: 3 * P, segments: 6 };

  // Rasterise once (render-only data).
  const tipU = Math.round(-R + R * Math.cos(HALF)), tipV = Math.round(R * Math.sin(HALF));
  const U0 = tipU - 2, U1 = 2, V0 = -tipV - 2, V1 = tipV + 2;
  function cell(u, v) {
    const dx = u + R, r = Math.hypot(dx, v), ang = Math.atan2(v, dx);
    if (Math.abs(ang) <= HALF + 0.03) {
      const outer = r >= R + 0.5 && r < R + 1.5, inner = r >= R - 0.5 && r < R + 0.5;
      if (outer || inner) {
        if (Math.abs(ang) < 0.17) return 'g';                  // leather grip wrap
        if (Math.abs(ang) > HALF - 0.07) return 'n';           // nock tips
        return inner ? 'd' : v < 0 ? 'l' : 'm';               // wood, lit from the top
      }
    }
    if (u === tipU && Math.abs(v) < tipV && ((v + tipV) % 2 === 1)) return 'x'; // dotted string
    return '.';
  }
  const ROWS = [];
  for (let v = V0; v <= V1; v++) { let s = ''; for (let u = U0; u <= U1; u++) s += cell(u, v); ROWS.push(s); }
  const PALETTE = {
    l: '#c1864e', m: '#9a6437', d: '#6b4122', // wood  light / mid / dark
    g: '#3b2515', n: '#e2b04a',               // grip leather, brass nocks
    x: '#d9d3c5',                             // string
  };
  const sprite = S.pixelSprite(ROWS, PALETTE, [-U0, -V0], { noOutline: 'x' });

  function build(Matter, x, y, stats) {
    const d = stats.density;
    const arcPoint = (a) => [G.arcCx + Math.cos(a) * G.arcR, Math.sin(a) * G.arcR];
    const parts = [Matter.Bodies.circle(x, y, G.hubR, { label: 'hub', density: d })];
    const n = G.segments;
    for (let i = 0; i < n; i++) {
      const a0 = -HALF + (2 * HALF * i) / n, a1 = -HALF + (2 * HALF * (i + 1)) / n;
      if (a0 > -0.2 && a1 < 0.2) continue; // centre is covered by the hub
      const [x0, y0] = arcPoint(a0), [x1, y1] = arcPoint(a1);
      parts.push(S.segmentPart(Matter, x, y, x0, y0, x1, y1, G.limbW, { label: 'limb', density: d }));
    }
    return S.compound(Matter, x, y, parts, {
      label: 'bow', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  return { name: 'bow', kind: 'ranged', geometry: G, sprite, hub: { x: 0, y: 0, r: G.hubR }, muzzle: { x: 4 * P, y: 0 }, iconAngle: -Math.PI / 4, build };
});
