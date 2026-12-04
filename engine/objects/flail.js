// FLAIL — melee combatant made of SEVERAL Matter bodies (art spec: shapes.js):
//   * the handle: a compound body (hub = the HP circle over the grip, wooden haft, purple
//     binding, iron collar, pommel). It is `c.body`, so every generic system (hops, HP circle,
//     knockback, abilities) acts on it like on any other fighter;
//   * a real chain: LINKS small circle bodies joined by Matter distance constraints, from an
//     eye on the collar to the
//   * spiked iron ball (the only striking part).
// The handle, links and ball share one non-colliding group (no self-collision) and the
// fighter's side category, so the chain and ball hit walls, obstacles, arrows and the enemy.
// Nothing is keyframed: the ball's swing comes from the hop + a seeded whip impulse on the
// ball (with an equal-and-opposite share on the handle), then gravity, chain tension and
// collisions. Reach therefore depends on the swing: a taut, whirling chain reaches far, a
// slack one hangs short. Damage uses the ball's own mass and its contact speed (battle.js).
// Local frame of the handle: +x toward the collar, origin at the hub.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).flail = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---- handle sprite (u along the haft, v across) ----
  //   pommel u -6..-5 | leather grip u -4..4 (under the HP circle) | wood u 5..10 |
  //   purple binding u 11..12 | iron collar u 13..15 (v -2..2) | eye u 16
  const U0 = -6, U1 = 16, V0 = -2, V1 = 2;
  function handleCell(u, v) {
    const av = Math.abs(v);
    if (u >= -6 && u <= -5 && av <= 1) return v < 0 || (v === 0 && u === -6) ? 'k' : 'K';
    if (u >= -4 && u <= 4 && av <= 1) return v < 0 ? 'r' : v > 0 ? 'R' : (u % 2 ? 'r' : 'R');
    if (u >= 5 && u <= 10 && av <= 1) return v < 0 ? 'l' : v === 0 ? 'm' : 'd';
    if (u >= 11 && u <= 12 && av <= 1) return v < 0 ? 'p' : v === 0 ? (u === 11 ? 'p' : 'q') : 'q';
    if (u >= 13 && u <= 15 && av <= 2) return (v === -2 || u === 13) ? 'i' : v === 2 ? 'J' : 'I';
    if (u === 16 && v === 0) return 'I';
    return '.';
  }
  const rows = (fn, u0, u1, v0, v1) => {
    const out = [];
    for (let v = v0; v <= v1; v++) { let s = ''; for (let u = u0; u <= u1; u++) s += fn(u, v); out.push(s); }
    return out;
  };
  const PALETTE = {
    k: '#8d939b', K: '#565b63',                // iron pommel light / dark
    r: '#6b4428', R: '#432913',                // leather grip light / dark
    l: '#b07a45', m: '#8c5c31', d: '#5e3c1e',  // wooden haft light / mid / dark
    p: '#c27be6', q: '#7d3fa3',                // purple binding (team colour) light / dark
    i: '#c9d0d8', I: '#8f98a3', J: '#5b636d',  // iron collar light / mid / dark
    a: '#a3abb5', b: '#737b86', c: '#4b5159',  // ball iron light / mid / dark
    h: '#e3e8ee',                              // ball highlight
    s: '#dfe5ec', t: '#99a4b1',                // spikes light / dark
    L: '#a7afb9', M: '#69717c',                // chain link light / dark
  };
  const sprite = S.pixelSprite(rows(handleCell, U0, U1, V0, V1), PALETTE, [-U0, -V0]);

  // ---- spiked ball sprite (centre = body centre) ----
  const BR = 4.3; // core radius in sprite px (9 px across)
  function ballCell(u, v) {
    const r = Math.hypot(u, v), au = Math.abs(u), av = Math.abs(v);
    if (r <= BR) {
      if (u === -2 && v === -2) return 'h';
      return u + v < -2 ? 'a' : u + v > 2 ? 'c' : 'b';
    }
    const spike = (au === 0 && (av === 5 || av === 6)) || (av === 0 && (au === 5 || au === 6)) || (au === 4 && av === 4);
    if (spike) return u + v < 0 || (u + v === 0 && u < 0) ? 's' : 't';
    return '.';
  }
  const BALL = { name: 'flail_ball', sprite: S.pixelSprite(rows(ballCell, -6, 6, -6, 6), PALETTE, [6, 6]) };
  // ---- chain links: a lit 3x2 link seen flat, and a 3x1 link seen edge-on ----
  const LINK_FLAT = { name: 'flail_link_a', sprite: S.pixelSprite(['LLL', 'MMM'], PALETTE, [1, 1]) };
  const LINK_EDGE = { name: 'flail_link_b', sprite: S.pixelSprite(['LML'], PALETTE, [1, 0]) };

  // ---- header icon: handle + chain + ball in one sprite (presentation only) ----
  function iconCell(u, v) {
    const hc = handleCell(u, v);
    if (hc !== '.') return hc;
    if (u >= 17 && u <= 22 && v === 0) return u % 2 ? 'L' : 'M';
    const bc = ballCell(u - 28, v);
    return bc;
  }
  const icon = { name: 'flail_icon', sprite: S.pixelSprite(rows(iconCell, -6, 34, -6, 6), PALETTE, [6, 6]), iconAngle: -Math.PI / 4 };

  // ---- colliders (halfway into the 1-px outline) ----
  const G = {
    hubR: 44,
    haftX0: -4.5 * P, haftX1: 13 * P, haftH: 1.5 * P,
    collarX0: 12.5 * P, collarX1: 15.5 * P, collarH: 2.5 * P,
    pommelX: -5.5 * P, pommelR: 1.7 * P,
    eyeX: 16 * P,            // chain anchor on the handle
    tipX: 16 * P,            // farthest handle point (near-miss sampling)
    linkR: 0.8 * P, ballR: 5.2 * P,
  };
  const HAFT = [[G.haftX0, -G.haftH], [G.haftX1, -G.haftH], [G.haftX1, G.haftH], [G.haftX0, G.haftH]];
  const ch = 0.6 * P;
  const COLLAR = [[G.collarX0, -G.collarH], [G.collarX1 - ch, -G.collarH], [G.collarX1, -G.collarH + ch], [G.collarX1, G.collarH - ch],
    [G.collarX1 - ch, G.collarH], [G.collarX0, G.collarH]];

  function build(Matter, x, y, stats) {
    const d = stats.density;
    const parts = [
      S.polyPart(Matter, x, y, COLLAR, { label: 'collar', density: d }),
      S.polyPart(Matter, x, y, HAFT, { label: 'handle', density: d * (stats.handleDensityScale || 0.6) }),
      Matter.Bodies.circle(x, y, G.hubR, { label: 'hub', density: d }),
      Matter.Bodies.circle(x + G.pommelX, y, G.pommelR, { label: 'pommel', density: d }),
    ];
    return S.compound(Matter, x, y, parts, {
      label: 'flail', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  /** World position of a handle-local point (origin frame). */
  function handlePoint(body, lx, ly) {
    const o = body.plugin.origin, a = body.angle, ca = Math.cos(a), sa = Math.sin(a);
    const x = o.x + lx, y = o.y + ly;
    return { x: body.position.x + x * ca - y * sa, y: body.position.y + x * sa + y * ca };
  }

  /**
   * Called by battle.js once the handle is placed (after its start angle): hang the chain
   * straight down from the collar eye, then the ball. Returns c.extra.
   */
  function attach(Matter, c, add, stats) {
    const { Bodies, Constraint } = Matter;
    const hb = c.body, C = stats.chain || {};
    const n = C.links || 5, gap = C.spacing || 2 * P;
    const filter = hb.collisionFilter;
    filter.group = c.side === 'left' ? -11 : -12; // handle + chain + ball never collide with each other
    const eye = handlePoint(hb, G.eyeX, 0);
    const pbs = hb.plugin.pbs;
    const mk = (body) => {
      body.collisionFilter = filter;
      body.plugin = Object.assign({}, body.plugin, { pbs });
      add(body);
      return body;
    };
    const links = [];
    for (let i = 1; i <= n; i++) {
      links.push(mk(Bodies.circle(eye.x, eye.y + gap * i, G.linkR, {
        label: 'link', density: stats.density * (C.linkDensityScale || 1),
        restitution: stats.restitution, friction: stats.friction, frictionAir: C.linkFrictionAir != null ? C.linkFrictionAir : stats.frictionAir,
      })));
    }
    const ballGap = gap + G.ballR - G.linkR;
    const ball = mk(Bodies.circle(eye.x, eye.y + gap * n + ballGap, G.ballR, {
      label: 'ball', density: stats.density * (stats.headDensityScale || 1.4),
      restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    }));
    const k = C.stiffness != null ? C.stiffness : 0.9, damp = C.damping != null ? C.damping : 0.02;
    const cons = [];
    const ax = eye.x - hb.position.x, ay = eye.y - hb.position.y;
    cons.push(Constraint.create({ bodyA: hb, pointA: { x: ax, y: ay }, bodyB: links[0], pointB: { x: 0, y: 0 }, length: gap, stiffness: k, damping: damp, label: 'chain' }));
    for (let i = 1; i < n; i++) cons.push(Constraint.create({ bodyA: links[i - 1], bodyB: links[i], length: gap, stiffness: k, damping: damp, label: 'chain' }));
    cons.push(Constraint.create({ bodyA: links[n - 1], bodyB: ball, length: ballGap, stiffness: k, damping: damp, label: 'chain' }));
    for (const q of cons) add(q);
    return { bodies: links.concat([ball]), links, ball, constraints: cons, maxReach: G.eyeX + gap * n + ballGap };
  }

  /** Current reach: hub to the ball's far edge (depends on the swing: taut vs slack chain). */
  function reach(c, hub) {
    const b = c.extra.ball.position;
    return Math.hypot(b.x - hub.x, b.y - hub.y) + G.ballR;
  }

  /**
   * AI hop (battle.js calls this instead of the sword hop). The handle takes the ordinary
   * seeded ballistic hop (shared code, standoff = the CURRENT reach), every chain body gets
   * the same change of velocity (the fighter jumps as one), then a seeded whip: a tangential
   * kick to the ball around the collar eye, mostly in the sense that brings it round toward
   * the enemy, with a mass-scaled reaction on the handle. Physics does the rest.
   */
  function hop(api, c, H) {
    const hb = c.body, X = c.extra, F = c.def.weapon.flail || {};
    const hub = api.hubWorld(c);
    const r = reach(c, hub);
    const H2 = Object.assign({}, H, { standoff: clamp(r * (F.standoffK != null ? F.standoffK : 0.75), 60, F.standoffMax || 300) });
    const k = H.keep != null ? H.keep : 0.2;
    const v0 = api.velOf(hb);
    const stepOff = api.swordHop(c, H2);
    const v1 = api.velOf(hb);
    const dvx = v1.x - v0.x * k, dvy = v1.y - v0.y * k;
    for (const eb of X.bodies) { const v = api.velOf(eb); api.setVel(eb, v.x * k + dvx, v.y * k + dvy); }
    // Whip: tangent to the eye->ball direction.
    const eye = handlePoint(hb, G.eyeX, 0), bp = X.ball.position, tgt = api.hubWorld(c.enemy);
    const ex = bp.x - eye.x, ey = bp.y - eye.y, el = Math.hypot(ex, ey) || 1;
    let tx = -ey / el, ty = ex / el;
    const toward = (tgt.x - bp.x) * tx + (tgt.y - bp.y) * ty >= 0 ? 1 : -1;
    const sgn = api.rng.next() < (F.whipToward != null ? F.whipToward : 0.75) ? toward : -toward;
    tx *= sgn; ty *= sgn;
    const W = api.rng.range(F.whipMin || 500, F.whipMax || 900);
    const n = X.links.length;
    let mom = 0;
    X.links.forEach((lb, i) => { const kk = (i + 1) / (n + 1), v = api.velOf(lb); api.setVel(lb, v.x + tx * W * kk, v.y + ty * W * kk); mom += lb.mass * W * kk; });
    const vb = api.velOf(X.ball);
    api.setVel(X.ball, vb.x + tx * W, vb.y + ty * W);
    mom += X.ball.mass * W;
    const react = (F.reaction != null ? F.reaction : 0.5) * mom / hb.mass;
    const vh = api.velOf(hb);
    api.setVel(hb, vh.x - tx * react, vh.y - ty * react);
    api.amendLunge(c, { swing: Math.round(W), reach: Math.round(r) });
    return stepOff;
  }

  /** Launch: the chain leaves with the handle. */
  function release(api, c, vx, vy) {
    for (const eb of c.extra.bodies) api.setVel(eb, vx, vy);
  }

  /**
   * Drawn before the handle sprite: pixel chain links along the real link bodies (each turned
   * along the chain, alternating flat / edge-on), then the ball turned with its own body.
   */
  function drawExtras(ctx, c, h) {
    const X = c.extra;
    if (!X) return;
    const hb = c.body;
    const eye = handlePoint(hb, G.eyeX, 0);
    const pts = [eye].concat(X.links.map((b) => b.position)).concat([X.ball.position]);
    const variant = h.variant === 'white' ? 'normal' : h.variant;
    for (let i = 1; i <= X.links.length; i++) {
      const p0 = pts[i - 1], p1 = pts[i + 1], b = pts[i];
      const a = Math.atan2(p1.y - p0.y, p1.x - p0.x);
      h.drawSprite(i % 2 ? LINK_FLAT : LINK_EDGE, variant, Math.round(b.x), Math.round(b.y), a);
    }
    h.drawSprite(BALL, h.variant, X.ball.position.x, X.ball.position.y, X.ball.angle);
  }

  return {
    name: 'flail', kind: 'melee', geometry: G, sprite, icon, hub: { x: 0, y: 0, r: G.hubR }, iconAngle: -Math.PI / 4,
    build, attach, hop, release, drawExtras, reach, handlePoint, parts: { BALL, LINK_FLAT, LINK_EDGE },
  };
});
