// SPEAR — long-reach melee combatant, drawn as a pixel-art sprite (art spec: shapes.js).
// Local frame: +x toward the spearhead, origin at the hub = the HP circle over the grip,
// about a quarter of the way up a long ash shaft. Colliders follow the sprite's pixel grid:
// iron butt cap, wooden shaft, teal lashing collar, and the steel leaf-shaped spearhead,
// which is the ONLY striking part. The shaft can block and shove but never wounds.
// Behaviour (battle.js calls these hooks; impulses only, nothing is keyframed):
//   * substep(): a limited aiming torque turns the shaft toward the enemy while it is ready
//     (like the bow's aim; physics decides whether it gets there);
//   * act(): spacing game. At mid range, with the point lined up and standing, a short
//     wind-up (a small pull back along the shaft), then ONE thrust impulse along the shaft,
//     then a recovery window with no aiming and no hops. Point-blank, it steps back to
//     regain its range (when that is on cooldown, the normal close hop / spin happens, and the
//     shaft rather than the point tends to connect: weaker up close).
// Piercing (objects.json weapon.pierce): a point concentrates the force, so part of an
// armoured target's damage resistance is ignored; the impact-angle rule (weapon.axial)
// makes point-first hits count fully and sideways slaps with the head less.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    (PBS.objects = PBS.objects || {}).spear = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const P = S.PIX;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

  // Sprite pixel layout along u (shaft axis), v (across):
  //   butt cap u -11..-10 | ash shaft u -9..18 | teal lashing u 19..20 (v -2..2) |
  //   flared iron socket u 21..22 (v -2..2) | steel leaf head u 23..31
  // The lashing, socket and head form one notch-free profile: a 3-px waist between the lashing
  // and the head's shoulders was exactly a sword guard wide and locked the two weapons together.
  const U0 = -11, U1 = 31, V0 = -2, V1 = 2;
  // half-width of the leaf head per column u 23..31
  const HEAD_W = { 23: 2, 24: 2, 25: 2, 26: 2, 27: 2, 28: 1, 29: 1, 30: 1, 31: 0 };
  function cell(u, v) {
    const av = Math.abs(v);
    if (u >= -11 && u <= -10 && av <= 1) return v < 0 || (v === 0 && u === -11) ? 'k' : 'K';
    if (u >= -9 && u <= 18 && av <= 1) return v < 0 ? 'l' : v === 0 ? 'm' : 'd';
    if (u >= 19 && u <= 20 && av <= 2) return v < 0 ? 't' : v === 0 ? (u === 19 ? 't' : 'T') : 'T';
    if (u >= 21 && u <= 22 && av <= 2) return v < 0 ? 'i' : v === 0 ? 'I' : 'J';
    if (u >= 23 && u <= 31 && av <= HEAD_W[u]) {
      if (v === 0) return u === 31 ? 's' : 'S';         // central ridge (mid) and the point
      return v < 0 ? 'w' : 'D';                        // lit upper face / shaded lower face
    }
    return '.';
  }
  const ROWS = [];
  for (let v = V0; v <= V1; v++) { let s = ''; for (let u = U0; u <= U1; u++) s += cell(u, v); ROWS.push(s); }
  const PALETTE = {
    w: '#e8edf2', s: '#b4bfcb', S: '#99a5b2', D: '#6f7b88', // steel light / mid / ridge / dark
    l: '#c8a271', m: '#a07b4c', d: '#6e5130',               // pale ash shaft light / mid / dark
    t: '#56d6c8', T: '#23877d',                             // teal lashing (team colour) light / dark
    i: '#c9d0d8', I: '#8f98a3', J: '#5b636d',               // iron socket / butt light / mid / dark
    k: '#8d939b', K: '#565b63',
  };
  const sprite = S.pixelSprite(ROWS, PALETTE, [-U0, -V0]);

  // Colliders sit halfway into the 1-pixel outline.
  const G = {
    hubR: 44,
    shaftX0: -11.5 * P, shaftX1: 22.5 * P, shaftH: 1.5 * P,
    collarX0: 18.5 * P, collarX1: 22.5 * P, collarH: 2.5 * P, // lashing + flared socket
    headX0: 22.5 * P, tipX: 32 * P,
  };
  const SHAFT = [[G.shaftX0, -G.shaftH], [G.shaftX1, -G.shaftH], [G.shaftX1, G.shaftH], [G.shaftX0, G.shaftH]];
  const COLLAR = [[G.collarX0, -G.collarH], [G.collarX1, -G.collarH], [G.collarX1, G.collarH], [G.collarX0, G.collarH]];
  // Leaf head: full width (2.5 px) over u 23..27, closing to the point at u 32.
  const HEAD = [[G.headX0, -2.5 * P], [27.5 * P, -2.5 * P], [G.tipX, 0], [27.5 * P, 2.5 * P], [G.headX0, 2.5 * P]];

  function build(Matter, x, y, stats) {
    const d = stats.density;
    const parts = [
      S.polyPart(Matter, x, y, HEAD, { label: 'spearhead', density: d * (stats.headDensityScale || 1.6) }),
      S.polyPart(Matter, x, y, COLLAR, { label: 'collar', density: d }),
      S.polyPart(Matter, x, y, SHAFT, { label: 'shaft', density: d * (stats.shaftDensityScale || 0.6) }),
      Matter.Bodies.circle(x, y, G.hubR, { label: 'hub', density: d }),
    ];
    return S.compound(Matter, x, y, parts, {
      label: 'spear', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir,
    });
  }

  /** Where the shaft has to point: the enemy's hub, led a little by its velocity. */
  function wantAngle(api, c) {
    const me = api.hubWorld(c), t = api.hubWorld(c.enemy), ev = api.velOf(c.enemy.body);
    const lead = (c.def.weapon.aim && c.def.weapon.aim.lead) || 0;
    return Math.atan2(t.y + ev.y * lead - me.y, t.x + ev.x * lead - me.x);
  }

  /** Limited aiming torque while ready (not during a thrust's flight / recovery or a stun). */
  function substep(api, c, h) {
    const A = c.def.weapon.aim;
    if (!A || !c.alive || api.state.phase !== 'fight' || c.stun > 0) return;
    if (c.recover > 0 && !c.thrust) return;
    if (api.distance() > A.range) return;
    // A blocked aim (aim.blockedAfter s of full torque with the shaft not turning: the point is
    // pressed against a wall, a ledge or the floor) rests for aim.rest s, so the torque never
    // works as a motor that levers the shaft into the scenery; gravity and hops take over.
    if (c.aimRest > 0) { c.aimRest -= h; return; }
    const diff = wrap(wantAngle(api, c) - c.body.angle);
    const wv = api.spinOf(c.body);
    const acc = clamp(A.kp * diff - A.kd * wv, -A.maxAcc, A.maxAcc);
    if (A.blockedAfter) {
      c.aimBlocked = Math.abs(acc) >= A.maxAcc && Math.abs(wv) < 0.3 ? (c.aimBlocked || 0) + h : 0;
      if (c.aimBlocked > A.blockedAfter) { c.aimBlocked = 0; c.aimRest = A.rest || 1; return; }
    }
    api.setSpin(c.body, wv + acc * h);
  }

  function axis(c) { return { x: Math.cos(c.body.angle), y: Math.sin(c.body.angle) }; }

  /** One impulse along the shaft (plus a little lift against gravity over the short flight). */
  function fireThrust(api, c, T) {
    const b = c.body, ax = axis(c), v = api.velOf(b);
    const s = api.rng.range(T.speedMin, T.speedMax);
    const vx = v.x * T.keep + ax.x * s, vy = v.y * T.keep + ax.y * s - (T.lift || 0);
    api.liftOff(c, vy);
    api.setVel(b, vx, vy);
    api.setSpin(b, api.spinOf(b) * 0.3);
    c.recover = Math.max(c.recover, T.recover);
    c.thrusts = (c.thrusts || 0) + 1;
    const st = api.state, me = api.hubWorld(c);
    c.strike = { t0: st.simTime, until: st.simTime + 0.45, minD: 1e9, hit: false, kind: 'thrust' };
    api.emit(api.EV.LUNGE, { by: c.name, kind: 'thrust', x: me.x, y: me.y, dirX: ax.x, dirY: ax.y, speed: Math.round(s) });
  }

  /** Spacing step: a low hop straight away from the enemy, shaft kept pointing at it. */
  function backstep(api, c, T) {
    const b = c.body, me = b.position, en = api.hubWorld(c.enemy), I = api.inner;
    let dir = -Math.sign(en.x - me.x) || api.rng.sign();
    if (me.x < I.x0 + 170) dir = 1; else if (me.x > I.x1 - 170) dir = -1; // off the wall: no room behind
    const v = api.velOf(b);
    const vy = -api.rng.range(T.backVyMin, T.backVyMax), vx = dir * api.rng.range(T.backVxMin, T.backVxMax);
    api.liftOff(c, vy);
    api.setVel(b, v.x * 0.2 + vx, vy);
    api.emit(api.EV.LUNGE, { by: c.name, kind: 'backstep', x: me.x, y: me.y, dirX: Math.sign(vx), dirY: -1 });
  }

  /**
   * Called every frame by battle.js (melee branch, when not recovering). Returns true when the
   * spear took its own action this frame (the generic hop is skipped).
   */
  function act(api, c, hs, d) {
    const T = c.def.weapon.thrust, st = api.state;
    if (!T) return false;
    if (c.thrust) {
      if (st.simTime < c.thrust.at) return true;   // winding up
      c.thrust = null;
      fireThrust(api, c, T);
      c.hopTimer = 0;
      return true;
    }
    if (c.stun > 0) return false;
    // Unstick: a long shaft can come to rest wedged (upright in a corner, across a wall and a
    // ledge) where every aimed hop drives it back into the surface. When the hub has stayed
    // within T.unstickRadius px for T.unstickAfter s while standing, one seeded hop straight up
    // and toward open floor (an impulse like any hop); then the normal game resumes.
    const me = api.hubWorld(c);
    if (!c.anchor || Math.hypot(me.x - c.anchor.x, me.y - c.anchor.y) > (T.unstickRadius || 60)) c.anchor = { x: me.x, y: me.y, t: st.simTime };
    const v0 = api.velOf(c.body);
    // (resting counts as standing: a shaft lying across the enemy or a ledge's end never 'lands')
    if (T.unstickAfter && st.simTime - c.anchor.t > T.unstickAfter && (api.grounded(c) || Math.hypot(v0.x, v0.y) < 40) && (c.cooldowns.unstick || 0) <= 0) {
      const I = api.inner;
      const dir = Math.sign((I.x0 + I.x1) / 2 - me.x) || api.rng.sign();
      let vx = dir * api.rng.range(T.unstickVxMin, T.unstickVxMax), vy = -api.rng.range(T.unstickVyMin, T.unstickVyMax);
      // Tries cycle through three ways out: the hop above; a low sideways shove toward open floor
      // (a shaft wedged upright between a corner ramp and a ledge cannot hop up; pushed at the
      // bottom it topples); and a slide back along its own shaft, butt first (the way a shaft
      // threaded into the slot between a ledge's end and a wall came in).
      c.unsticks = (c.unsticks || 0) + 1;
      const mode = c.unsticks % 3;
      if (mode === 1) { vx = dir * api.rng.range(T.unstickVyMin * 0.55, T.unstickVyMax * 0.65); vy = -api.rng.range(80, 220); }
      else if (mode === 2) { const ax = axis(c), s = api.rng.range(T.unstickVyMin * 0.6, T.unstickVyMax * 0.7); vx = -ax.x * s + dir * 120; vy = -ax.y * s; }
      api.liftOff(c, vy);
      api.setVel(c.body, v0.x * 0.1 + vx, vy);
      c.cooldowns.unstick = T.unstickAfter;
      c.anchor = null;
      c.hopTimer = 0;
      api.emit(api.EV.LUNGE, { by: c.name, kind: 'unstick', x: me.x, y: me.y, dirX: dir, dirY: -1 });
      return true;
    }
    // Standing, or slow enough in the air (near a hop's apex, where the aiming torque has free
    // play: on the floor the butt end limits how steeply the point can rise).
    const vv = api.velOf(c.body);
    const steady = api.grounded(c) || (T.airMaxSpeed && Math.hypot(vv.x, vv.y) < T.airMaxSpeed);
    if (!steady) return false;
    if (d >= T.rangeMin && d <= T.rangeMax && (c.cooldowns.thrust || 0) <= 0) {
      const err = Math.abs(wrap(wantAngle(api, c) - c.body.angle));
      if (err < T.window) {
        const b = c.body, ax = axis(c), v = api.velOf(b);
        api.setVel(b, v.x - ax.x * T.windBack, v.y - ax.y * T.windBack);   // draw back
        c.thrust = { at: st.simTime + T.windup };
        c.cooldowns.thrust = T.cooldown;
        return true;
      }
    }
    if (d < T.rangeMin && api.grounded(c) && (c.cooldowns.backstep || 0) <= 0) {
      // A backstep that got nowhere (blocked by a ledge / wedged): give the turn to the ordinary
      // hop once instead, so the fighter is never stuck repeating a step that cannot work.
      const lb = c.lastBack;
      if (lb && st.simTime - lb.t < 4 && Math.hypot(me.x - lb.x, me.y - lb.y) < 80) { c.lastBack = null; c.cooldowns.backstep = T.backstepCooldown; return false; }
      c.lastBack = { t: st.simTime, x: me.x, y: me.y };
      backstep(api, c, T);
      c.cooldowns.backstep = T.backstepCooldown;
      c.hopTimer = 0;
      return true;
    }
    return false;
  }

  /** Damage angle rule for a point weapon: 1 when the shaft drives straight along the normal. */
  function axialFactor(c, n, k) {
    const ax = axis(c), dot = Math.abs(ax.x * n.x + ax.y * n.y);
    return 1 - k + k * dot;
  }

  /**
   * Presentation only (renderer, under the sprite): while the spear drives fast along its own
   * shaft (a thrust), two short pale 1-px speed lines trail behind the head, longer when faster.
   * Read from the body's velocity, so it needs no timer and never touches the simulation.
   */
  function drawExtras(ctx, c, h) {
    if (!c.alive || h.variant === 'dim') return;
    const b = c.body, ax = Math.cos(b.angle), ay = Math.sin(b.angle);
    const along = (b.velocity.x * ax + b.velocity.y * ay) * 60; // px/s along the shaft
    if (along < 800) return;
    const len = Math.min(7, Math.round(2 + (along - 800) / 150)); // sprite px
    const o = b.plugin.origin;
    ctx.save();
    ctx.translate(b.position.x, b.position.y);
    ctx.rotate(b.angle);
    ctx.translate(o.x, o.y);
    ctx.globalAlpha = 0.3;
    ctx.fillStyle = '#aab3bd';
    // two staggered dashes off the shaft (upper one nearer the head), like the arrow's whiz lines
    ctx.fillRect((17 - len) * P, -4 * P, len * P, P);
    ctx.fillRect((12 - len) * P, 3 * P, len * P, P);
    ctx.restore();
  }

  return { name: 'spear', kind: 'melee', geometry: G, sprite, hub: { x: 0, y: 0, r: G.hubR }, iconAngle: -Math.PI / 4, build, substep, act, axialFactor, drawExtras };
});
