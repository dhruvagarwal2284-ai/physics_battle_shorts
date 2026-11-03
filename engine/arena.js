// Arena materials and hazards: pure data helpers shared by the engine, the registry
// validator and the tests. UMD (Node + browser).
//
// An arena JSON (registry/arenas/<id>.json, `arena` block) lists static obstacles. The
// original types are `wedge` (corner ramp) and `ledge` (tilted, keeled platform). This
// module adds, all data-driven and capped:
//   strip     a rectangle hugging one wall segment (`wall`, `from`..`to` fractions along it,
//             `depth` px into the arena, optional `bevel` px slopes on free ends)
//   pendulum  a heavy log hung from the ceiling on two chains (a real dynamic Matter body on
//             distance constraints, swinging under gravity after one seeded release angle)
// and per-obstacle materials:
//   material  'stone' (default look) | 'ice' (low friction) | 'pad' (springy) | 'spikes'
//   friction / restitution   plain Matter material values
//   spring    { min_speed, kick, kick_max }  pads only: on a contact faster than min_speed the
//             pad returns an extra min(kick_max, kick * normal speed) px/s along its normal
//             (a contact response, never a timed boost; restitution + kick < 1, so every
//             bounce still loses energy)
//   hazard    { label, min_speed, ref_speed, damage, max_damage, cooldown, knockback }
//             spikes / pendulum: damage from the normal impact speed of a vulnerable part
//             (see hazardDamage), per-fighter cooldown, small knock-back off the surface.
// Arena-level: `mirror: "seeded"` mirrors the layout horizontally per battle from a separate
// seeded stream, so a one-sided hazard never favours a start side.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).arena = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CAPS = Object.freeze({
    obstacles_max: 10,
    pendulums_max: 1,
    friction: [0, 1],
    restitution: [0, 0.92],
    strip_depth: [8, 140],
    strip_bevel: [0, 160],
    hazard: { min_speed: [100, 1500], ref_speed: [300, 3000], damage: [1, 10], max_damage: [1, 12], cooldown: [0.2, 3], knockback: [0, 400] },
    spring: { min_speed: [50, 1200], kick: [0, 0.3], kick_max: [0, 300], energy_max: 0.98 },
    pendulum: { x: [0.15, 0.85], length: [150, 800], log_w: [60, 280], log_h: [24, 80], density: [0.001, 0.03], amplitude: [0, 1.1], restitution: [0, 0.8] },
  });
  const TYPES = ['wedge', 'ledge', 'strip', 'pendulum'];
  const MATERIALS = ['stone', 'ice', 'pad', 'spikes'];
  const WALLS = ['bottom', 'top', 'left', 'right'];
  const NEW_KEYS = ['material', 'hazard', 'spring'];
  // Presentation-only backdrop ids (painters in engine/backdrops.js; a test keeps both lists equal).
  const BACKDROPS = ['castle_hall', 'dungeon', 'ice_cave', 'timber_hall', 'season_opening'];

  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const inR = (v, [lo, hi]) => isNum(v) && v >= lo && v <= hi;

  /** True when an arena uses anything beyond the original static wedge/ledge stone obstacles. */
  function usesFeatures(arena) {
    if (!arena) return false;
    if (arena.mirror && arena.mirror !== 'none') return true;
    return (arena.obstacles || []).some((o) => (o.type !== 'wedge' && o.type !== 'ledge') || NEW_KEYS.some((k) => o[k] != null));
  }

  /** Validate an arena registry entry (the whole file). Returns a list of error strings. */
  function validateArena(def) {
    const errs = [];
    const e = (m) => errs.push(m);
    if (!def || typeof def !== 'object') return ['arena must be an object'];
    if (typeof def.arena_id !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(def.arena_id)) e('arena_id must match ^[a-z][a-z0-9_]{1,31}$');
    if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > 24) e('name is required (max 24 chars)');
    if (typeof def.description !== 'string' || !def.description.trim()) e('description is required');
    const A = def.arena;
    if (!A || !Array.isArray(A.obstacles)) { e('arena.obstacles must be an array'); return errs; }
    if (A.mirror != null && !['seeded', 'none'].includes(A.mirror)) e('arena.mirror must be "seeded" or "none"');
    if (A.backdrop != null && !BACKDROPS.includes(A.backdrop)) e(`arena.backdrop must be one of ${BACKDROPS.join(', ')}`);
    if (A.obstacles.length > CAPS.obstacles_max) e(`at most ${CAPS.obstacles_max} obstacles`);
    if (A.obstacles.filter((o) => o && o.type === 'pendulum').length > CAPS.pendulums_max) e(`at most ${CAPS.pendulums_max} pendulum`);
    A.obstacles.forEach((o, i) => {
      const p = `obstacles[${i}]`;
      if (!o || !TYPES.includes(o.type)) return e(`${p}.type must be one of ${TYPES.join(', ')}`);
      if (o.material != null && !MATERIALS.includes(o.material)) e(`${p}.material must be one of ${MATERIALS.join(', ')}`);
      if (o.friction != null && !inR(o.friction, CAPS.friction)) e(`${p}.friction must be in [${CAPS.friction}]`);
      if (o.restitution != null && !inR(o.restitution, CAPS.restitution)) e(`${p}.restitution must be in [${CAPS.restitution}]`);
      if (o.type === 'wedge') {
        if (!['bl', 'br'].includes(o.corner)) e(`${p}.corner must be bl or br`);
        if (!inR(o.w, [20, 500]) || !inR(o.h, [20, 500])) e(`${p}.w/h must be in [20, 500]`);
      } else if (o.type === 'ledge') {
        if (!inR(o.x, [0, 1]) || !inR(o.y, [0, 1])) e(`${p}.x/y must be fractions in [0, 1]`);
        if (!inR(o.w, [20, 600]) || !inR(o.h, [8, 120])) e(`${p}.w in [20, 600], h in [8, 120]`);
        if (o.angle != null && !inR(o.angle, [-0.8, 0.8])) e(`${p}.angle must be in [-0.8, 0.8] rad`);
      } else if (o.type === 'strip') {
        if (!WALLS.includes(o.wall)) e(`${p}.wall must be one of ${WALLS.join(', ')}`);
        if (!inR(o.from, [0, 1]) || !inR(o.to, [0, 1]) || !(o.to - o.from >= 0.04)) e(`${p}.from/to must be fractions with to - from >= 0.04`);
        if (!inR(o.depth, CAPS.strip_depth)) e(`${p}.depth must be in [${CAPS.strip_depth}] px`);
        if (o.bevel != null && !inR(o.bevel, CAPS.strip_bevel)) e(`${p}.bevel must be in [${CAPS.strip_bevel}] px`);
      } else if (o.type === 'pendulum') {
        const C = CAPS.pendulum;
        if (!inR(o.x, C.x)) e(`${p}.x must be in [${C.x}]`);
        if (!inR(o.length, C.length)) e(`${p}.length must be in [${C.length}] px`);
        if (!o.log || !inR(o.log.w, C.log_w) || !inR(o.log.h, C.log_h)) e(`${p}.log {w in [${C.log_w}], h in [${C.log_h}]} required`);
        if (!inR(o.density, C.density)) e(`${p}.density must be in [${C.density}]`);
        if (!Array.isArray(o.amplitude) || o.amplitude.length !== 2 || !inR(o.amplitude[0], C.amplitude) || !inR(o.amplitude[1], C.amplitude) || o.amplitude[0] > o.amplitude[1]) e(`${p}.amplitude must be [min, max] rad within [${C.amplitude}]`);
        if (o.restitution != null && !inR(o.restitution, C.restitution)) e(`${p}.restitution must be in [${C.restitution}]`);
        if (!o.hazard) e(`${p}.hazard is required for a pendulum`);
      }
      if (o.material === 'spikes' && !o.hazard) e(`${p}: spikes need a hazard block`);
      if (o.material === 'pad' && !o.spring) e(`${p}: a pad needs a spring block`);
      if (o.spring && o.material !== 'pad') e(`${p}.spring is only allowed on material "pad"`);
      if (o.hazard && !(o.material === 'spikes' || o.type === 'pendulum')) e(`${p}.hazard is only allowed on spikes or a pendulum`);
      if (o.hazard) {
        const H = o.hazard, C = CAPS.hazard;
        if (typeof H.label !== 'string' || !/^[A-Z]{2,8}$/.test(H.label)) e(`${p}.hazard.label must be 2-8 capital letters`);
        for (const k of Object.keys(C)) if (!inR(H[k], C[k])) e(`${p}.hazard.${k} must be in [${C[k]}]`);
        for (const k of Object.keys(H)) if (k !== 'label' && !(k in C)) e(`${p}.hazard.${k} is not a supported field`);
        if (isNum(H.min_speed) && isNum(H.ref_speed) && H.ref_speed <= H.min_speed) e(`${p}.hazard.ref_speed must exceed min_speed`);
        if (isNum(H.damage) && isNum(H.max_damage) && H.max_damage < H.damage) e(`${p}.hazard.max_damage must be >= damage`);
      }
      if (o.spring) {
        const S = o.spring, C = CAPS.spring;
        for (const k of ['min_speed', 'kick', 'kick_max']) if (!inR(S[k], C[k])) e(`${p}.spring.${k} must be in [${C[k]}]`);
        for (const k of Object.keys(S)) if (!['min_speed', 'kick', 'kick_max'].includes(k)) e(`${p}.spring.${k} is not a supported field`);
        // Never an energy source: the restitution plus the proportional kick stays below 1.
        if ((o.restitution || 0) + (S.kick || 0) > C.energy_max) e(`${p}: restitution + spring.kick must be <= ${C.energy_max} (a bounce must lose energy)`);
      }
    });
    return errs;
  }

  /**
   * Hazard damage of one contact: zero below `min_speed` (normal impact speed, px/s),
   * then linear in the speed above it, `damage` at `ref_speed`, at least 1, clamped to
   * `max_damage`; reduced by the fighter's resistance like a weapon hit. Deterministic.
   */
  function hazardDamage(H, normalSpeed, resistance) {
    if (!(normalSpeed >= H.min_speed)) return 0;
    const k = (normalSpeed - H.min_speed) / (H.ref_speed - H.min_speed);
    const raw = H.damage * k * (1 - (resistance || 0));
    return Math.max(1, Math.min(H.max_damage, Math.round(raw)));
  }

  /** Extra push-off speed of a pad for a contact at `normalSpeed` (0 below its threshold). */
  function padKick(S, normalSpeed) {
    if (!(normalSpeed >= S.min_speed)) return 0;
    return Math.min(S.kick_max, S.kick * normalSpeed);
  }

  /** Horizontal mirror of one obstacle definition (fractions / corners / walls / angles). */
  function mirrorObstacle(o) {
    const m = JSON.parse(JSON.stringify(o));
    if (o.type === 'wedge') m.corner = o.corner === 'bl' ? 'br' : 'bl';
    if (o.type === 'ledge' || o.type === 'pendulum') m.x = 1 - o.x;
    if (o.type === 'ledge' && o.angle) m.angle = -o.angle;
    if (o.type === 'strip') {
      if (o.wall === 'left') m.wall = 'right';
      else if (o.wall === 'right') m.wall = 'left';
      else { m.from = 1 - o.to; m.to = 1 - o.from; }
    }
    return m;
  }

  /**
   * World polygon of a strip along a wall. `inner` = arena inner rect. The collider extends
   * 40 px into the wall (no seam). Free ends (not touching a perpendicular wall) get a
   * `bevel` slope so nothing lands on a square step edge.
   */
  function stripPoints(o, inner) {
    const W = inner.x1 - inner.x0, H = inner.y1 - inner.y0, d = o.depth, bv = o.bevel || 0, back = 40;
    const horiz = o.wall === 'bottom' || o.wall === 'top';
    const len = horiz ? W : H;
    const a = (horiz ? inner.x0 : inner.y0) + len * o.from, b = (horiz ? inner.x0 : inner.y0) + len * o.to;
    const ba = o.from > 0 ? bv : 0, bb = o.to < 1 ? bv : 0;
    // Local frame: u along the wall, v = distance into the arena (0 = wall surface).
    // An end that meets a perpendicular wall runs `back` px into it (square, convex).
    const local = [];
    const a0 = o.from <= 0 ? a - back : a, b0 = o.to >= 1 ? b + back : b;
    local.push([a0, -back], [b0, -back]);
    if (bb > 0) local.push([b, 0], [b - bb, d]); else local.push([b0, d]);
    if (ba > 0) local.push([a + ba, d], [a, 0]); else local.push([a0, d]);
    const toWorld = ([u, v]) => {
      if (o.wall === 'bottom') return [u, inner.y1 - v];
      if (o.wall === 'top') return [u, inner.y0 + v];
      if (o.wall === 'left') return [inner.x0 + v, u];
      return [inner.x1 - v, u];
    };
    // Drop duplicate vertices (no bevel => collinear points are harmless, duplicates are not).
    const pts = [];
    for (const p of local.map(toWorld)) if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 0.01) pts.push(p);
    if (Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 0.01) pts.pop();
    return pts;
  }

  /** Unit normal pointing from a strip's wall into the arena. */
  function stripNormal(wall) {
    return wall === 'bottom' ? { x: 0, y: -1 } : wall === 'top' ? { x: 0, y: 1 } : wall === 'left' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  }

  return { CAPS, TYPES, MATERIALS, WALLS, BACKDROPS, usesFeatures, validateArena, hazardDamage, padKick, mirrorObstacle, stripPoints, stripNormal };
});
