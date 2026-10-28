// SHIELD — round melee combatant (a bash fighter), drawn as a pixel-art sprite (art spec:
// shapes.js). Local frame: origin at the centre = the iron boss under the HP circle.
// A wooden plank face inside an iron rim. Physically it is one dense disc: the rim is
// both what it bashes with and what gets hit, so it rolls, bounces off walls and
// slams into the enemy; its oak-and-iron build takes reduced damage (objects.json
// `resistance`), and arrows that meet the round rim at a shallow angle glance off (BLOCK).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).shield = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  const R = 9; // radius in sprite pixels (19 px across)
  function cell(u, v) {
    const r = Math.hypot(u, v);
    if (r > R + 0.45) return '.';
    if (r > R - 1.05) {                               // iron rim, lit from the top-left
      if (u === 0 && Math.abs(v) === R) return 'n';   // rivets at the four points
      if (v === 0 && Math.abs(u) === R) return 'n';
      return (u + v < -2) ? 'i' : (u + v > 2) ? 'J' : 'I';
    }
    if (r <= 2.6) return (u + v <= -1) ? 'i' : 'I';   // iron boss (mostly under the HP circle)
    if (r <= 3.5) return 'J';                         // boss shadow ring
    // Vertical oak planks (4 px wide) with dark seams; top-left lighter.
    const col = ((u + 100) % 4);
    if (col === 0) return 'd';
    return (u + v < 0) ? 'l' : 'm';
  }
  const ROWS = [];
  for (let v = -R; v <= R; v++) { let s = ''; for (let u = -R; u <= R; u++) s += cell(u, v); ROWS.push(s); }
  const PALETTE = {
    l: '#b98654', m: '#94643a', d: '#5f3d1f',   // oak planks light / mid / seam
    i: '#c9d0d8', I: '#8f98a3', J: '#5b636d',   // iron light / mid / dark
    n: '#e2b04a',                               // brass rivets
  };
  const sprite = S.pixelSprite(ROWS, PALETTE, [R, R]);

  // Collider: the disc out to halfway into the outline.
  const G = { hubR: 44, rimR: (R + 1) * P, tipX: (R + 1) * P };

  function build(Matter, x, y, stats) {
    const disc = Matter.Bodies.circle(x, y, G.rimR, { label: 'rim', density: stats.density });
    // A single-part compound IS the part, so the options keep the part's label ('rim'):
    // contact rules look parts up by label (objects.json strikeParts / vulnerableParts).
    return S.compound(Matter, x, y, [disc], {
      label: 'rim', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  return { name: 'shield', kind: 'melee', geometry: G, sprite, hub: { x: 0, y: 0, r: G.hubR }, iconAngle: 0, build };
});
