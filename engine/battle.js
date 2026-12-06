// Battle simulation: generic combatants + weapons + projectiles on Matter.js.
//
// Runs identically in Node (tests, balancing, audio timing) and in the browser
// (rendering). Physics first: every object is a Matter.js rigid body under
// gravity, with friction, restitution and air drag, so it tumbles, bounces,
// tips over and loses energy by itself. The game layer never positions a
// fighter; it only
//   * reads contacts from Matter's collision events and turns real impacts
//     into damage (speed along the normal, masses, impact angle),
//   * applies occasional impulses: the sword's seeded ballistic hop toward the
//     bow, the bow's small hop, knockback, and firing recoil,
//   * applies a limited aiming torque to the bow (it tries to turn toward the
//     target; physics decides whether it gets there),
//   * spawns arrows with an initial velocity (aimed with gravity drop),
//   * emits combat events (engine/events.js) that drive feedback (engine/fx.js).
// Randomness is seeded, so every seed is one reproducible little experiment.
//
// Time: `state.time` is video time (frame / fps). Physics advances in fixed
// substeps; a hit-stop skips whole frames of substeps (integer budget, exact).
// Units: pixels in the 1080x1920 logical layout, seconds, px/s, px/s^2.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./rng'), require('./damage'), require('./detmath'), require('./events'), require('./fx'), require('./abilities'), require('./arena'), require('./arena_events'), require('./challenge'));
  } else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.battle = factory(PBS.rng, PBS.damage, PBS.detmath, PBS.events, PBS.fx, PBS.abilities, PBS.arena, PBS.arenaEvents, PBS.challenge);
  }
})(typeof self !== 'undefined' ? self : this, function (RNG, DMG, DetMath, Events, FX, Abilities, Arena, ArenaEvents, Challenge) {
  'use strict';

  // Bit-identical trig in Node and Chromium (see detmath.js).
  DetMath.install(Math);

  const EV = Events.EV;
  const CAT = { WALL: 0x1, LEFT: 0x2, RIGHT: 0x4, FLY: 0x8, LOOSE: 0x10 };
  const BASE_MS = 1000 / 60; // Matter's velocity unit is "per 1/60 s"

  const sideCat = (side) => (side === 'left' ? CAT.LEFT : CAT.RIGHT);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const clamp01 = (v) => clamp(v, 0, 1);
  const lerp = (a, b, k) => a + (b - a) * k;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

  function deepMerge(a, b) {
    const out = Array.isArray(a) ? a.slice() : Object.assign({}, a);
    for (const k of Object.keys(b || {})) {
      const v = b[k];
      out[k] = v && typeof v === 'object' && !Array.isArray(v) && a && typeof a[k] === 'object' ? deepMerge(a[k], v) : v;
    }
    return out;
  }

  /**
   * Countdown schedule from `scenario.timing.countdown` (all optional):
   *   { stages: ["3","2","1","FIGHT!"], step: 0.8, lead: 1.0, lead_no_abilities: 0.4, final: 0.5 }
   * `lead` = seconds before the first stage (fighters + loadout on screen),
   * `step` = seconds per numeric stage, `final` = how long the last stage (e.g.
   * "FIGHT!") shows before the fighters are released. The whole pre-roll is
   * added in front of the old intro; `timing.countdown: false` (or absent)
   * keeps the old timeline exactly. Everything is in whole frames.
   */
  function countdownPlan(timing, fps, hasAbilities) {
    const C = timing.countdown;
    const introF = Math.round(timing.intro * fps);
    // Cold open (`cold_open: true`, wins over `countdown`): no pre-roll at all; the video
    // starts on the frame before the release, so the fighters are launched on frame 1.
    // The fight clock is unchanged (release still happens at clock == intro), so it is the
    // same battle, shifted earlier in the video by the intro.
    if (timing.cold_open) return { preFrames: -(introF - 1), releaseFrame: 1, stages: [], lead: 0, cold: true };
    if (!C) return { preFrames: 0, releaseFrame: introF, stages: [], lead: 0 };
    const stages = (C.stages || ['3', '2', '1', 'FIGHT!']).map(String);
    // A shorter lead-in when there is no ability loadout to show.
    const leadAb = C.lead != null ? C.lead : 1.0;
    const lead = hasAbilities ? leadAb : (C.lead_no_abilities != null ? C.lead_no_abilities : leadAb);
    const step = C.step != null ? C.step : 0.8, fin = C.final != null ? C.final : 0.45;
    const out = [];
    let f = Math.round(lead * fps);
    stages.forEach((label, i) => {
      const last = i === stages.length - 1;
      const dur = Math.round((last ? fin : step) * fps);
      out.push({ label, frame: f, frames: dur });
      f += dur;
    });
    // Release when the last stage has shown for `final` s; the old intro (fighters
    // hanging in place) is folded into the countdown, so the pre-roll is f - intro.
    const releaseFrame = Math.max(f, introF);
    return { preFrames: releaseFrame - introF, releaseFrame, stages: out, lead: Math.round(lead * fps) };
  }

  /**
   * @param {object} p
   * @param {object} p.Matter       matter-js module
   * @param {object} p.scenario     parsed scenario JSON
   * @param {object} p.defs         parsed data/objects.json
   * @param {object} p.objects      object registry {sword, bow, arrow, ...}
   * @param {object} p.layout       LAYOUT
   * @param {number} [p.seed]       overrides scenario.seed
   * @param {number} [p.fps=60]
   */
  function createBattle(p) {
    const { Matter, scenario, layout } = p;
    // WS8 challenge mode (scenario.challenge, engine/challenge.js): adds the passive target objects.
    const CHC = scenario.challenge && Challenge ? scenario.challenge : null;
    const objects = CHC ? Object.assign({}, p.objects, Challenge.objects) : p.objects;
    const { Engine, Body, Bodies, Composite, Events: MEvents, Common } = Matter;
    const fps = p.fps || 60;
    const seed = (p.seed != null ? p.seed : scenario.seed) >>> 0;
    const defs = deepMerge(p.defs, scenario.overrides || {});
    const rng = RNG.createRng(seed);
    const fxRng = RNG.createRng((seed ^ 0x9e3779b9) >>> 0);
    const phys = scenario.physics;
    const timing = scenario.timing;
    const dmgModel = scenario.damageModel || {};
    // Season 2 (opt-in via plan.ruleset 's2' -> registry.resolve sets scenario.tempo): the elapsed-time
    // combat tempo + quick first engagement. Absent => every s1 code path below is untouched.
    const TEMPO = scenario.tempo || null;
    // plan.swap_sides: fighter_a (scenario.left) starts on the RIGHT; the whole start layout is mirrored.
    const SWAP = !!scenario.swap_sides;
    const substeps = phys.substeps || 4;
    const dt = 1 / fps / substeps;
    const g = phys.gravity; // px/s^2
    const A = layout.arena;
    const inner = { x0: A.x + A.border / 2, y0: A.y + A.border / 2, x1: A.x + A.w - A.border / 2, y1: A.y + A.h - A.border / 2 };

    Common._nextId = 0; // stable ids => stable pair ordering => determinism
    const engine = Engine.create({ enableSleeping: false });
    engine.gravity.x = 0;
    engine.gravity.y = g / 1000;
    engine.gravity.scale = 0.001; // => acceleration of exactly g px/s^2
    engine.positionIterations = 8;
    engine.velocityIterations = 6;
    const world = engine.world;

    // ---- velocity helpers (px/s, rad/s) ----
    const velOf = (b) => { const v = Body.getVelocity(b); return { x: v.x * 1000 / BASE_MS, y: v.y * 1000 / BASE_MS }; };
    const setVel = (b, x, y) => Body.setVelocity(b, { x: x * BASE_MS / 1000, y: y * BASE_MS / 1000 });
    const spinOf = (b) => Body.getAngularVelocity(b) * 1000 / BASE_MS;
    const setSpin = (b, w) => Body.setAngularVelocity(b, w * BASE_MS / 1000);
    const pointVel = (b, px, py) => {
      const v = velOf(b), w = spinOf(b);
      return { x: v.x - w * (py - b.position.y), y: v.y + w * (px - b.position.x) };
    };

    // ---- arena walls ----
    const T = 400;
    const wallOpts = { isStatic: true, label: 'wall', restitution: phys.wallRestitution, friction: phys.wallFriction,
      collisionFilter: { category: CAT.WALL, mask: 0xffff } };
    const cxA = (inner.x0 + inner.x1) / 2, cyA = (inner.y0 + inner.y1) / 2;
    const wW = inner.x1 - inner.x0, wH = inner.y1 - inner.y0;
    const walls = [
      Bodies.rectangle(cxA, inner.y0 - T / 2, wW + 2 * T, T, Object.assign({}, wallOpts, { plugin: { wall: 'top' } })),
      Bodies.rectangle(cxA, inner.y1 + T / 2, wW + 2 * T, T, Object.assign({}, wallOpts, { plugin: { wall: 'bottom' } })),
      Bodies.rectangle(inner.x0 - T / 2, cyA, T, wH + 2 * T, Object.assign({}, wallOpts, { plugin: { wall: 'left' } })),
      Bodies.rectangle(inner.x1 + T / 2, cyA, T, wH + 2 * T, Object.assign({}, wallOpts, { plugin: { wall: 'right' } })),
    ];
    Composite.add(world, walls);

    // ---- arena features: a few small static shapes (corner ramps, a ledge) ----
    // They are plain walls physically, so fighters bounce/slide on them and
    // arrows stick into or glance off them. Defined in scenario.arena.obstacles.
    const obstacles = [];
    // Arena materials / hazards / seeded mirror (engine/arena.js). Only set up when the arena
    // uses them, with its OWN seeded stream, so every original arena stays bit-identical.
    const arenaDef = scenario.arena || {};
    // WS6: a timed arena event (plan.arena_event -> scenario.arena_event) uses the same hazard machinery.
    const HZ = Arena && (Arena.usesFeatures(arenaDef) || (scenario.arena_event && ArenaEvents) || (CHC && CHC.type === 'survive')) ? { rng: RNG.createRng((seed ^ 0x27d4eb2f) >>> 0), pendulums: [], surfaces: [], taken: {}, creditedTo: {}, padBounces: 0 } : null;
    let obstacleDefs = arenaDef.obstacles || [];
    if (HZ) {
      HZ.mirrored = arenaDef.mirror === 'seeded' ? HZ.rng.next() < 0.5 : false;
      if (HZ.mirrored) obstacleDefs = obstacleDefs.map(Arena.mirrorObstacle);
    }
    for (const o of obstacleDefs) {
      let pts;
      if (o.type === 'wedge') {
        // Right-triangle ramp in a floor corner: `w` along the floor, `h` up the wall.
        const x0 = o.corner === 'bl' ? inner.x0 : inner.x1, sx = o.corner === 'bl' ? 1 : -1, y0 = inner.y1;
        pts = [[x0 - sx * 40, y0 + 40], [x0 + sx * o.w, y0 + 40], [x0 + sx * o.w, y0], [x0, y0 - o.h], [x0 - sx * 40, y0 - o.h]];
      } else if (o.type === 'ledge') {
        const cx = inner.x0 + wW * o.x, cy = inner.y0 + wH * o.y, a = o.angle || 0;
        const hw = o.w / 2, hh = o.h / 2, ca = Math.cos(a), sa = Math.sin(a);
        // `bevel` chamfers the top corners; `keel` turns the underside into a shallow
        // downward V. Root cause of the sword trap: the ledge's flat underside acted as
        // a ceiling over the lower arena, so a hop from below (44% of climbing hops) hit
        // it square-on and lost all upward speed. With a keel, a hit from below meets a
        // sloped face: the contact normal has a large sideways component, so the
        // collision itself redirects the sword round the ledge instead of stopping it.
        const bv = Math.min(o.bevel || 0, hh * 0.95, hw * 0.45);
        const kl = o.keel || 0;
        let local;
        if (kl > 0) local = [[-hw + bv, -hh], [hw - bv, -hh], [hw, -hh + bv], [hw, hh * 0.2], [0, hh + kl], [-hw, hh * 0.2], [-hw, -hh + bv]];
        else if (bv > 0) local = [[-hw + bv, -hh], [hw - bv, -hh], [hw, -hh + bv], [hw, hh - bv], [hw - bv, hh], [-hw + bv, hh], [-hw, hh - bv], [-hw, -hh + bv]];
        else local = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
        pts = local.map(([x, y]) => [cx + x * ca - y * sa, cy + x * sa + y * ca]);
      } else if (HZ && o.type === 'strip') {
        pts = Arena.stripPoints(o, inner);
      } else if (HZ && o.type === 'pendulum') {
        // Built after the fighters exist, so its release can be placed clear of them.
        HZ.pendulumDefs = (HZ.pendulumDefs || []).concat([o]);
        continue;
      } else continue;
      if (sxSign(pts) < 0) pts.reverse();
      // Convex, so a single Body with explicit vertices is exact (no decomposition, no recentring surprises).
      // Material surfaces (ice / pad / spikes) carry a small descriptor the contact handler reads.
      const surf = HZ && (o.material || o.hazard || o.spring || o.type === 'strip') ? {
        id: HZ.surfaces.length, type: o.type, material: o.material || 'stone', hazard: o.hazard || null, spring: o.spring || null,
        noStick: o.material === 'pad', wall: o.wall || null,
      } : null;
      const body = S_poly(pts, Object.assign({}, wallOpts, { label: 'wall', plugin: surf ? { wall: o.type, surface: surf } : { wall: o.type } },
        o.friction != null ? { friction: o.friction } : {}, o.restitution != null ? { restitution: o.restitution } : {}));
      // Matter's isStatic silently resets a static body to friction 1 / restitution 0 (so every
      // original obstacle contacts with the fighter's own friction/restitution: pair friction =
      // min, restitution = max). A material surface (ice / pad / spikes) re-applies its own
      // values after creation, so ice really is slippery and a pad really is springy. Plain
      // stone obstacles keep the original behaviour, so the original arenas stay bit-identical.
      if (surf && surf.material !== 'stone') {
        if (o.friction != null) body.friction = o.friction;
        if (o.restitution != null) body.restitution = o.restitution;
      }
      Composite.add(world, body);
      if (surf) HZ.surfaces.push(surf);
      obstacles.push(surf ? { type: o.type, body, pts, material: surf.material, wall: o.wall || null, corner: o.corner || null, surface: surf, def: o } : { type: o.type, body, pts });
    }
    /**
     * Swinging log: a heavy dynamic body hung from a ceiling pivot by two chains (rigid
     * distance constraints to both log ends), so the log keeps facing across its swing like
     * a classic log trap. Released at rest from a seeded angle (own stream) and then only
     * gravity and collisions move it: no motor, no keyframes, no air drag on the log.
     * The release is placed clear of both fighters' spawn and of the side walls: the seeded
     * angle first, then the nearest clear angle in the registered range on the seeded side,
     * then on the other side (else the seeded angle as is).
     */
    function makePendulum(o) {
      const px = inner.x0 + wW * o.x, py = inner.y0;
      const th0 = HZ.rng.range(o.amplitude[0], o.amplitude[1]) * HZ.rng.sign();
      const hw = o.log.w / 2, hh = o.log.h / 2, ch = Math.min(hh * 0.8, 14);
      const local = [[-hw + ch, -hh], [hw - ch, -hh], [hw, -hh + ch], [hw, hh - ch], [hw - ch, hh], [-hw + ch, hh], [-hw, hh - ch], [-hw, -hh + ch]];
      const body = Body.create({
        position: { x: 0, y: 0 }, vertices: local.map(([x, y]) => ({ x, y })), label: 'wall',
        density: o.density, friction: o.friction != null ? o.friction : 0.3, frictionAir: 0, frictionStatic: 0.2,
        restitution: o.restitution != null ? o.restitution : 0.4,
        collisionFilter: { category: CAT.WALL, mask: 0xffff },
      });
      const place = (t) => { Body.setPosition(body, { x: px + Math.sin(t) * o.length, y: py + Math.cos(t) * o.length }); Body.setAngle(body, -t); };
      const clear = (t) => {
        place(t);
        const xs = body.vertices.map((v) => v.x);
        if (Math.min(...xs) < inner.x0 + 4 || Math.max(...xs) > inner.x1 - 4) return false;
        return !combatants.some((c) => c.body.parts.some((p, i) => i > 0 && Matter.Collision.collides(body, p))
          || (c.extra && c.extra.bodies.some((eb) => Matter.Collision.collides(body, eb))));
      };
      const [aMin, aMax] = o.amplitude, mags = [];
      for (let a = aMin; a <= aMax + 1e-9; a += 0.02) mags.push(a);
      mags.sort((p, q) => Math.abs(p - Math.abs(th0)) - Math.abs(q - Math.abs(th0)));
      const s0 = Math.sign(th0) || 1;
      const cands = [th0, ...mags.map((a) => a * s0), ...mags.map((a) => -a * s0)];
      const th = cands.find(clear);
      const t = th != null ? th : th0;
      place(t);
      const cx = body.position.x, cy = body.position.y;
      const surf = { id: HZ.surfaces.length, type: 'pendulum', material: 'log', hazard: o.hazard, spring: null, noStick: true, moving: true };
      body.plugin = { wall: 'pendulum', surface: surf };
      HZ.surfaces.push(surf);
      Composite.add(world, body);
      const chains = [-1, 1].map((sgn) => {
        const lx = sgn * (hw - 6), ca = Math.cos(-t), sa = Math.sin(-t);
        const off = { x: lx * ca, y: lx * sa };
        const length = Math.hypot(cx + off.x - px, cy + off.y - py);
        const k = Matter.Constraint.create({ pointA: { x: px, y: py }, bodyB: body, pointB: off, length, stiffness: 1, damping: 0 });
        Composite.add(world, k);
        return { k, local: { x: lx, y: 0 } };
      });
      return { def: o, body, pivot: { x: px, y: py }, chains, surface: surf, w: o.log.w, h: o.log.h, startAngle: t, mass: body.mass };
    }
    function sxSign(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length]; a += x0 * y1 - x1 * y0; } return Math.sign(a); }
    function S_poly(pts, opts) {
      let a = 0, cx = 0, cy = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length], k = x0 * y1 - x1 * y0;
        a += k; cx += (x0 + x1) * k; cy += (y0 + y1) * k;
      }
      a /= 2;
      return Body.create(Object.assign({ position: { x: cx / (6 * a), y: cy / (6 * a) }, vertices: pts.map(([x, y]) => ({ x, y })) }, opts));
    }

    // ---- combatants ----
    function makeCombatant(side, name) {
      const def = defs[name];
      const obj = objects[name];
      if (!def || !obj) throw new Error(`Unknown combatant object: ${name}`);
      const st = def.start || { x: side === 'left' ? 0.3 : 0.7, y: 0.45 };
      const x = inner.x0 + wW * clamp(st.x + rng.range(-0.04, 0.04), 0.15, 0.85);
      const y = inner.y0 + wH * clamp(st.y + rng.range(-0.04, 0.04), 0.15, 0.85);
      const body = obj.build(Matter, x, y, def);
      body.collisionFilter = { category: sideCat(side), mask: CAT.WALL | CAT.LEFT | CAT.RIGHT | CAT.FLY | CAT.LOOSE, group: 0 };
      for (const part of body.parts) part.collisionFilter = body.collisionFilter;
      const L = def.launch;
      Body.setAngle(body, L.startAngle + rng.range(-0.3, 0.3));
      const jit = scenario.launchJitter || 0;
      const w = def.weapon;
      const c = {
        side, name, def, obj, body,
        displayName: def.displayName || name.toUpperCase(),
        color: def.color,
        hp: def.hp, maxHp: def.hp,
        alive: true, lowHealth: false,
        power: w.basePower || w.damage || 0, currentPower: w.basePower || w.damage || 0,
        volley: w.volley || 1,
        arrowsFired: 0, shots: 0,
        hitsLanded: 0, crits: 0, damageDealt: 0, damageTaken: 0,
        fireTimer: 0, fireNext: w.fireInterval || 1, hopTimer: 0, hopNext: w.hop ? w.hop.first : 1e9,
        stun: 0, recover: 0, lastGround: -1, cooldowns: {}, drawPull: 0, aimBias: 0, aimError: null, actionLock: 0,
        rhythm: { mode: 'calm', left: 2, wait: w.fireInterval || 1 },
        strike: null, // active sword strike (for near-miss tracking)
        launch: {
          speed: L.speed * (1 + rng.range(-jit, jit)),
          angle: L.angle + rng.range(-0.35, 0.35),
          spin: L.spin * (1 + rng.range(-jit, jit)),
        },
      };
      if (TEMPO) tempoSpawn(c, side);
      // swap_sides: mirror the finished start pose (centre of mass, angle) and the launch across the
      // arena's vertical centre line. Every fighter is symmetric about its own long axis, so this is
      // the exact mirror image of the unswapped start; the seeded draws are the same in both.
      if (SWAP) {
        Body.setPosition(body, { x: 2 * cxA - body.position.x, y: body.position.y });
        Body.setAngle(body, Math.PI - body.angle);
        c.launch.angle = Math.PI - c.launch.angle;
        c.launch.spin = -c.launch.spin;
      }
      c.startSide = SWAP ? (side === 'left' ? 'right' : 'left') : side;
      body.plugin.pbs = { type: 'combatant', ref: c };
      for (const part of body.parts) part.plugin = Object.assign({}, part.plugin, { pbs: body.plugin.pbs });
      Composite.add(world, body);
      // WS2 multi-body fighters (flail): extra chain/ball bodies + constraints, placed after the start pose.
      if (obj.attach) c.extra = obj.attach(Matter, c, (x) => Composite.add(world, x), def);
      return c;
    }

    /**
     * Season 2 start (TEMPO only): put the fighter's HUB (not its centre of mass) on the spawn
     * point, left = spawn.x, right = its mirror (1 - x), both at the same height, with a small seeded
     * jitter. Then the first-engagement timing: the melee fighter's first hop comes after
     * open.firstHop s (seeded) and may be taken in the air; the ranged fighter's first draw takes
     * open.firstDraw s. Only timings and the start pose change; the hop itself is the normal AI hop
     * (same aim error, same physics), so nothing guarantees a hit.
     */
    let spawnCoin = null; // Season 2 spawn.dy: which side starts higher (one seeded draw per battle)
    function tempoSpawn(c, side) {
      const S = TEMPO.spawn || {}, O = TEMPO.open || {}, w = c.def.weapon;
      if (S.dy && spawnCoin == null) spawnCoin = rng.next() < 0.5 ? 1 : -1;
      const dy = S.dy ? S.dy * spawnCoin * (side === 'left' ? 1 : -1) : 0;
      // Facing (spawn.face): the weapon axis points at the opponent's side, tilted up by spawn.tilt
      // (+ seeded spawn.tiltJ); the right fighter gets the mirror image (pi - angle). Set before the
      // hub is placed, because setAngle turns the compound about its centre of mass.
      if (S.face) {
        const a = -(S.tilt || 0) + rng.range(-1, 1) * (S.tiltJ || 0);
        Body.setAngle(c.body, side === 'left' ? a : Math.PI - a);
      }
      if (S.x != null) {
        const fx = side === 'left' ? S.x : 1 - S.x;
        const tx = inner.x0 + wW * (fx + rng.range(-1, 1) * (S.jx || 0));
        const ty = inner.y0 + wH * (S.y + dy + rng.range(-1, 1) * (S.jy || 0));
        const h = hubWorld(c);
        Body.translate(c.body, { x: tx - h.x, y: ty - h.y });
        // Spawn clearance: a high, upward-tilted start must not put the weapon inside the ceiling or
        // a side wall (frame 0 would show it clipped and the solver would kick it out). Shift the
        // whole body back inside by its overshoot + 2 px; same rule for both sides (mirror-exact).
        const bb = c.body.bounds, m = 2;
        const sx = Math.max(0, inner.x0 + m - bb.min.x) - Math.max(0, bb.max.x - (inner.x1 - m));
        const sy = Math.max(0, inner.y0 + m - bb.min.y) - Math.max(0, bb.max.y - (inner.y1 - m));
        if (sx || sy) Body.translate(c.body, { x: sx, y: sy });
      }
      if (w.type === 'melee' && w.hop && O.firstHop) { c.hopNext = rng.range(O.firstHop[0], O.firstHop[1]); c.airFirstHop = !!O.airFirstHop; }
      if (w.type === 'ranged' && O.firstDraw != null) c.rhythm.wait = O.firstDraw;
      if (w.type === 'ranged' && w.hop && O.rangedFirstHop != null) c.hopNext = O.rangedFirstHop;
    }

    const left = makeCombatant('left', scenario.left);
    const right = makeCombatant('right', scenario.right);
    const combatants = [left, right];
    left.enemy = right; right.enemy = left;
    // Swinging logs (pendulum arenas): placed now, clear of the fighters' spawn.
    if (HZ) for (const o of HZ.pendulumDefs || []) HZ.pendulums.push(makePendulum(o));
    // WS6 arena event (engine/arena_events.js): rising spike rows, built after the fighters, own seeded stream.
    const AEV = HZ && scenario.arena_event && ArenaEvents ? ArenaEvents.create({
      Matter, world, inner, cfg: scenario.arena_event, rng: RNG.createRng((seed ^ 0x3c6ef372) >>> 0), wallOpts,
      surfaces: HZ.surfaces, emit: (t, d) => emit(t, d),
    }) : null;

    const projectiles = [];
    const ctl = { hitStop: 0 }; // frames remaining
    // Pre-battle countdown (presentation only). The fight rules keep their own clock
    // (`state.clock` = video time minus the countdown pre-roll), so a battle with a
    // countdown is the same battle as without one, shifted later in the video.
    const hasAbil = !!(scenario.abilities && ((scenario.abilities.left || []).length + (scenario.abilities.right || []).length));
    const CD = countdownPlan(timing, fps, hasAbil);
    // How long the video runs after the KO / time-up (presentation only: the result is final
    // by then). `timing.outro` still sets the time limit and the escalation window, so a
    // shorter `result_hold` changes nothing in the fight, only where the video ends.
    // A challenge's result card is its payoff: held at least this long after ANY end (time, goal, K.O.).
    // Video end only; the fight itself never reads it.
    const CHALLENGE_RESULT_HOLD = 3.6;
    const RESULT_HOLD_BATTLE = (timing.result_hold != null ? timing.result_hold : timing.outro)
      // Loop-friendly ending (battle.json presentation.loop, WS3): a little longer hold for the
      // dissolve back to the opening frame. End timing only; the fight itself never reads it.
      + (scenario.presentation && scenario.presentation.loop === true && layout.loop ? layout.loop.extraHold || 0 : 0);
    const RESULT_HOLD = CHC ? Math.max(RESULT_HOLD_BATTLE, CHALLENGE_RESULT_HOLD) : RESULT_HOLD_BATTLE;
    const state = {
      seed, fps, frame: 0, time: 0, clock: -CD.preFrames / fps, simTime: 0, fightStart: CD.releaseFrame / fps,
      intro: timing.intro, pre: CD.preFrames / fps, countdown: CD,
      phase: 'intro', // intro -> fight -> ko -> done
      winner: null, loser: null, decision: null, koTime: null, endTime: null,
      combatants, projectiles, walls, obstacles, inner, engine,
      maxDuration: scenario.duration,
      escalation: 0, hitStopped: false, totalHits: 0,
    };
    const bus = Events.createEventBus(state);
    const director = FX.createFx({
      bus, state, rng: fxRng, config: scenario.fx, arena: A, hubWorld: (c) => hubWorld(c),
      // Presentation-only: overlay placement needs the layout and the crowned fighter (engine/overlay.js).
      layout, inner, crown: scenario.presentation && scenario.presentation.crown ? scenario.presentation.crown : null,
      resultBand: Number.isInteger(scenario.result_band) ? scenario.result_band : null, // video/produce.js pre-pass (presentation only)
      // When the result card appears after the round-end call (renderer drawResult / challenge_render RESULT.delay).
      resultDelay: CHC ? 0.5 : (scenario.presentation && scenario.presentation.loop === true && layout.loop ? layout.loop.bandDelay : 0.9),
      // Cold-open line / challenge objective (drawn by the renderer from fx.hook): text, how long it shows, and
      // the height picked by the produce pre-pass (scenario.hook_slot).
      hook: CD.cold && layout.hook ? {
        text: CHC ? String((CHC.ui && CHC.ui.hook) || layout.hook.text) : String((scenario.presentation && scenario.presentation.cold_open && typeof scenario.presentation.cold_open.text === 'string' && scenario.presentation.cold_open.text.trim()) || layout.hook.text).toUpperCase(),
        hold: (layout.hook.until || 1.6) + (CHC ? 0.6 : 0),
        slot: Number.isInteger(scenario.hook_slot) ? scenario.hook_slot : null,
        until: Number.isFinite(scenario.hook_hold) ? scenario.hook_hold : null, // pre-pass: ends before the fight reaches it
        pres: scenario.presentation || null, // the pre-fight card it must not cover
        // Pre-fight card position from the produce pre-pass (engine/fx.js choosePreFightSlot): an index into
        // fx cardCands(), or -1 = no clear position for its whole display time, so the card is not shown.
        cardSlot: Number.isInteger(scenario.prefight_slot) ? scenario.prefight_slot : null,
        swap: SWAP, lr: [scenario.left, scenario.right], // the card's screen order (engine/overlay.js preFightSides)
      } : null,
      controls: { hitStop: (s) => { ctl.hitStop = Math.max(ctl.hitStop, Math.round(s * fps)); } },
    });
    state.fx = director.fx;
    state.events = bus.log;
    const emit = bus.emit;
    state.swapSides = SWAP; // presentation: the HUD shows each fighter on the side it starts
    // WS8: challenge runtime (targets, progressive spikes, end rules); own seeded stream.
    const CH = CHC ? Challenge.create({
      Matter, world, state, emit: (t, d) => emit(t, d), EV, CAT, cfg: CHC, combatants, left, right, defs, inner, rng: RNG.createRng((seed ^ 0x6a09e667) >>> 0),
      hubWorld: (c) => hubWorld(c), HZ, wallOpts, resultHold: RESULT_HOLD, intro: timing.intro,
    }) : null;

    // ---- Season 2 combat tempo (TEMPO only) ----
    // One global rule for both fighters, from elapsed FIGHT time only: opening -> escalation ->
    // high intensity (boundaries tempo.phases, blended over tempo.ramp s), times a neutral lull
    // factor while nobody at all has taken damage for tempo.lull.after s. It never reads HP,
    // damage totals, hit counts per side or who leads, and it never touches damage: it only scales
    // the AI's own timings (see S2_DEFAULTS in service/registry.js). Without TEMPO it is exactly 1,
    // and x * 1 === x, so s1 battles are bit-identical.
    const tempo = TEMPO ? { lastDamage: 0 } : null;
    const fightT = () => state.clock - timing.intro;
    if (TEMPO) {
      const mark = (e) => { if (e.amount > 0 && (e.type !== EV.ABILITY_HIT || e.direct)) tempo.lastDamage = fightT(); };
      for (const t of [EV.HIT, EV.CRITICAL_HIT, EV.HAZARD_HIT, EV.ABILITY_HIT]) if (t) bus.on(t, mark);
    }
    function tempoPhase() {
      if (!TEMPO) return null;
      const t = fightT(), [b1, b2] = TEMPO.phases || [7, 15];
      return t < b1 ? 'opening' : t < b2 ? 'escalation' : 'high';
    }
    function tempoK(name) {
      if (!TEMPO) return 1;
      const ks = TEMPO.k && TEMPO.k[name];
      let v = 1;
      if (ks) {
        const t = fightT(), [b1, b2] = TEMPO.phases || [7, 15], r = Math.max(1e-6, TEMPO.ramp || 0);
        v = t < b1 ? ks[0] : t < b1 + r ? lerp(ks[0], ks[1], (t - b1) / r) : t < b2 ? ks[1] : t < b2 + r ? lerp(ks[1], ks[2], (t - b2) / r) : ks[2];
      }
      const Lu = TEMPO.lull;
      if (Lu && Lu.k && Lu.k[name] != null && fightT() - tempo.lastDamage >= Lu.after) v *= Lu.k[name];
      // First engagement window (the first open.window s of the fight): a committed, quicker opening.
      const O = TEMPO.open;
      if (O && O.k && O.k[name] != null && fightT() < (O.window || 0)) v *= O.k[name];
      return v;
    }
    // Season 2 opening: a melee fighter may take open.airHops (default 1) extra hops in mid-air
    // during the first open.airWindow s (after a missed first lunge it need not land first).
    function airOpen(c) {
      const O = TEMPO && TEMPO.open;
      if (!O || !O.airWindow) return false;
      return fightT() < O.airWindow && (c.airHops || 0) < (O.airHops != null ? O.airHops : 1);
    }
    const FIRE_START = TEMPO && TEMPO.open && TEMPO.open.fireAfter != null ? timing.intro + TEMPO.open.fireAfter : timing.fireStart;
    // Hazard credit: an ability impulse from the opponent (e.g. a shockwave) also knocks.
    if (HZ) {
      bus.on(EV.ABILITY_HIT, (e) => {
        if (e.via !== 'impulse') return;
        const t = combatants.find((c) => c.name === e.target), by = combatants.find((c) => c.name === e.by);
        if (t && by && t !== by) t.knockedBy = by;
      });
      state.hazards = { mirrored: HZ.mirrored, pendulums: HZ.pendulums, surfaces: HZ.surfaces };
      if (AEV) state.arenaEvent = AEV.view; // WS6: what the renderer draws (phase, lift, zones)
    }

    // ---- fantasy abilities (engine/abilities.js): only created when configured, so
    // ability-free battles are bit-identical to the plain engine. Own seeded stream.
    const abilCfg = scenario.abilities || {};
    const abil = ((abilCfg.left || []).length + (abilCfg.right || []).length) > 0 ? Abilities.create({
      state, emit, bus, EV, combatants, projectiles, g, caps: Abilities.CAPS,
      rng: RNG.createRng((seed ^ 0x5bd1e995) >>> 0),
      velOf, setVel, spinOf, setSpin,
      hubWorld: (c) => hubWorld(c),
      muzzleWorld: (c) => (c.obj.muzzle ? muzzleWorld(c) : hubWorld(c)),
      strikePoint: (c) => strikePoint(c),
      grounded: (c) => grounded(c),
      liftOff: (c, vy) => liftOff(c, vy),
      isVulnerable: (c, part) => isVulnerable(c, part),
      inArena: (x, y, pad) => x > inner.x0 + pad && x < inner.x1 - pad && y > inner.y0 + pad && y < inner.y1 - pad,
      makeProjectile: (c, x, y, a, vx, vy) => makeProjectile(c, c.def.weapon.projectile || scenario.projectile, x, y, a, vx, vy),
      makeLoose: (pr) => makeLoose(pr),
      unstick: (pr) => unstick(pr),
      setProjectileOwner: (pr, c) => { pr.owner = c; pr.born = state.simTime; pr.hitTarget = false; pr.bounces = 0; pr.minD = null; setFilter(pr.body, { category: CAT.FLY, mask: CAT.WALL | (c.side === 'left' ? CAT.RIGHT : CAT.LEFT), group: 0 }); },
      abilityDamage: (att, tgt, amount, pt, meta) => abilityDamage(att, tgt, amount, pt, meta),
    }, abilCfg) : null;

    // ---- contact classification ----
    const queue = [];
    function roleOf(part) {
      const info = part.plugin && part.plugin.pbs;
      if (!info) return part.label === 'wall' || (part.parent && part.parent.label === 'wall') ? { type: 'wall' } : null;
      return info;
    }

    MEvents.on(engine, 'collisionStart', (ev) => {
      for (const pair of ev.pairs) {
        const col = pair.collision;
        const pa = col.bodyA, pb = col.bodyB;
        const ra = roleOf(pa) || roleOf(pa.parent), rb = roleOf(pb) || roleOf(pb.parent);
        if (!ra || !rb) continue;
        const sup = (col.supports || []).slice(0, col.supportCount || 2).filter(Boolean);
        const pt = sup.length ? { x: sup.reduce((s, v) => s + v.x, 0) / sup.length, y: sup.reduce((s, v) => s + v.y, 0) / sup.length }
          : { x: (pa.position.x + pb.position.x) / 2, y: (pa.position.y + pb.position.y) / 2 };
        const n = col.normal;
        const va = pointVel(pa.parent, pt.x, pt.y), vb = pointVel(pb.parent, pt.x, pt.y);
        const rx = va.x - vb.x, ry = va.y - vb.y;
        const speed = Math.abs(rx * n.x + ry * n.y); // closing speed along the normal
        const rel = Math.hypot(rx, ry);                // total relative speed
        // Abilities may change how this contact resolves (pass-through / elastic reflect)
        // before Matter's resolver runs for it.
        if (abil && abil.onPairStart(pair, ra, rb, pa, pb)) continue;
        queue.push({ pa, pb, ra, rb, pt, n: { x: n.x, y: n.y }, speed, rel });
      }
    });

    // ---- damage (from the physical impact only) ----
    function escalation() {
      const t0 = timing.fireStart, t1 = state.maxDuration - timing.outro;
      return clamp01((state.clock - t0) / (t1 - t0));
    }
    function rampMultiplier() {
      // Fight "heat": every damaging hit, by EITHER fighter, makes both weapons
      // hit a little harder. Neutral by construction (it never looks at who is
      // ahead), so late exchanges carry more weight for both sides.
      const H = scenario.heat;
      if (H) {
        // Plus a neutral late-fight ramp (clock only) so a stalemate still resolves.
        const late = H.perSecond ? H.perSecond * Math.max(0, state.clock - (H.from || 0)) : 0;
        return Math.min(H.max, 1 + H.perHit * state.totalHits + late);
      }
      const r = scenario.damageRamp;
      return r ? lerp(r.start, r.end, state.escalation) : 1;
    }

    function dealDamage(attacker, target, info, pt) {
      if (!target.alive || state.phase !== 'fight') return 0;
      const hit = Object.assign({}, info, { multiplier: (info.multiplier || 1) * rampMultiplier() });
      let res = DMG.computeDamage(dmgModel, hit);
      // Critical hit: a physically hard impact (impulse factor above threshold).
      const crit = dmgModel.critFactor != null && res.factor >= dmgModel.critFactor;
      if (crit) res = DMG.computeDamage(dmgModel, Object.assign(hit, { multiplier: hit.multiplier * (dmgModel.critMultiplier || 1.5) }));
      const amount = info.cap != null ? Math.min(res.amount, target.hp, info.cap) : Math.min(res.amount, target.hp);
      if (amount <= 0) return 0;
      target.hp -= amount;
      state.totalHits += 1;
      target.damageTaken += amount;
      attacker.damageDealt += amount;
      attacker.hitsLanded += 1;
      if (crit) attacker.crits += 1;
      const heavy = amount >= (dmgModel.heavyDamage || 1e9);
      // Hit class, from the physics of the impact (never random):
      //   glancing  : mostly sliding / oblique (low angle factor) or a soft touch
      //   solid     : hard impulse, square-on
      //   critical  : impulse above critFactor (rare)
      const af = info.multiplier || 1;
      const cls = crit ? 'critical' : (af < (dmgModel.glancingAngle || 0.7) || res.factor < (dmgModel.glancingFactor || 0.65)) ? 'glancing'
        : (res.factor >= (dmgModel.solidFactor || 1.15) && af >= 0.85) ? 'solid' : 'normal';
      emit(crit ? EV.CRITICAL_HIT : EV.HIT, Object.assign({
        attacker: attacker.name, target: target.name, amount, crit, heavy, cls,
        x: pt.x, y: pt.y, speed: info.impactSpeed, impulse: res.impulse, factor: res.factor, source: info.source,
        angleFactor: info.multiplier, hpLeft: target.hp, ricochet: !!info.ricochet,
      }, info.ability ? { ability: info.ability } : {}));
      if (heavy) {
        emit(EV.HEAVY_IMPACT, { attacker: attacker.name, target: target.name, amount, x: pt.x, y: pt.y });
        const stun = target.def.weapon.stunOnHeavy;
        if (stun) target.stun = Math.max(target.stun, stun); // too rattled to aim: it just tumbles
        const rec = target.def.weapon.recoverOnHeavy;
        if (rec) target.recover = Math.max(target.recover, rec * tempoK('recover')); // knocked off balance: no attack for a moment
      }
      // Any clean hit on the bow spoils the arrow it was drawing.
      const flinch = target.def.weapon.flinch;
      if (flinch && cls !== 'glancing') target.stun = Math.max(target.stun, flinch);
      afterDamage(attacker, target);
      return amount;
    }

    function afterDamage(attacker, target) {
      if (CH && target.hp <= 0 && CH.onZero(attacker, target)) return; // WS8: a crate broke, the round goes on
      if (target.hp <= 0) ko(attacker, target);
      else if (!target.lowHealth && target.hp / target.maxHp <= director.lowHealthFraction) {
        target.lowHealth = true;
        const h = hubWorld(target);
        emit(EV.LOW_HEALTH, { target: target.name, hp: target.hp, x: h.x, y: h.y });
      }
    }

    /**
     * Ability damage that isn't a physical impact (damage-over-time, small direct
     * damage). Always small and capped per activation by the ability system; it does
     * not raise fight heat and isn't counted as a hit.
     */
    function abilityDamage(attacker, target, amount, pt, meta) {
      if (!target.alive || state.phase !== 'fight') return 0;
      const a = Math.min(Math.max(0, Math.round(amount)), target.hp);
      if (a <= 0) return 0;
      target.hp -= a;
      target.damageTaken += a;
      attacker.damageDealt += a;
      attacker.abilityDamage = (attacker.abilityDamage || 0) + a;
      emit(EV.ABILITY_HIT, { ability: meta.ability, by: attacker.name, target: target.name, uid: meta.uid, amount: a, via: meta.via, direct: true, x: pt.x, y: pt.y, hpLeft: target.hp, sfx: meta.sfx });
      afterDamage(attacker, target);
      return a;
    }

    function ko(winner, loser) {
      loser.alive = false;
      state.phase = 'ko';
      state.winner = winner; state.loser = loser; state.decision = 'ko';
      state.koTime = state.time; state.koClock = state.clock;
      state.endTime = state.time + RESULT_HOLD; state.endClock = state.clock + RESULT_HOLD;
      const h = hubWorld(loser);
      emit(EV.DEFEATED, { winner: winner.name, target: loser.name, x: h.x, y: h.y });
    }

    function knock(c, nx, ny, speed) {
      const v = velOf(c.body);
      setVel(c.body, v.x + nx * speed, v.y + ny * speed);
    }

    function hubWorld(c) {
      const b = c.body, o = b.plugin.origin, a = b.angle;
      const hx = o.x + c.obj.hub.x, hy = o.y + c.obj.hub.y;
      return { x: b.position.x + hx * Math.cos(a) - hy * Math.sin(a), y: b.position.y + hx * Math.sin(a) + hy * Math.cos(a) };
    }

    /** Centre of a fighter's striking parts (e.g. the blade), for abilities that act from the weapon. */
    function strikePoint(c) {
      const names = c.def.weapon.strikeParts || [];
      const parts = (c.extra ? c.body.parts.concat(c.extra.bodies) : c.body.parts).filter((p) => p !== c.body && names.includes(p.label));
      if (!parts.length) return hubWorld(c);
      return { x: parts.reduce((s, p) => s + p.position.x, 0) / parts.length, y: parts.reduce((s, p) => s + p.position.y, 0) / parts.length };
    }

    const isVulnerable = (c, part) => (c.def.vulnerableParts || ['hub']).includes(part.label);
    const isStrike = (c, part) => (c.def.weapon.strikeParts || []).includes(part.label);

    function handleContact(q) {
      const { ra, rb } = q;
      if (ra.type === 'combatant' && rb.type === 'combatant') return combatantContact(q);
      if (ra.type === 'projectile' || rb.type === 'projectile') {
        const flip = ra.type !== 'projectile';
        const proj = flip ? rb.ref : ra.ref;
        const projPart = flip ? q.pb : q.pa;
        const other = flip ? ra : rb;
        const otherPart = flip ? q.pa : q.pb;
        const n = flip ? q.n : { x: -q.n.x, y: -q.n.y }; // normal pointing from projectile to other
        return projectileContact(proj, projPart, other, otherPart, q, n);
      }
      if ((ra.type === 'combatant' && rb.type === 'wall') || (rb.type === 'combatant' && ra.type === 'wall')) {
        const c = ra.type === 'combatant' ? ra.ref : rb.ref;
        // A flail's chain links / ball touching a surface: plain physics only (no ground, pad, hazard).
        if (c.extra && (ra.type === 'combatant' ? q.pa : q.pb).parent !== c.body) return;
        const n = ra.type === 'combatant' ? q.n : { x: -q.n.x, y: -q.n.y }; // combatant -> wall
        // A landing: floor-like surface (push-off normal points up), after time in the air.
        if (abil && -n.y > 0.5) abil.onLanding(c, { speed: q.speed, airTime: state.simTime - c.lastGround, pt: q.pt });
        c.lastGround = state.simTime;
        c.groundNormal = { x: -n.x, y: -n.y }; // wall -> combatant (push-off direction)
        if (q.speed > 380 && (c.cooldowns.bounce || 0) <= 0) {
          c.cooldowns.bounce = 0.2;
          emit(EV.BOUNCE, { by: c.name, x: q.pt.x, y: q.pt.y, nx: n.x, ny: n.y, speed: q.speed });
        }
        if (HZ) surfaceContact(c, ra.type === 'combatant' ? q.pa : q.pb, ra.type === 'combatant' ? q.pb : q.pa, q, n);
      }
    }

    // ---- arena materials and hazards (only in arenas that declare them) ----
    const surfaceOf = (part) => (part.plugin && part.plugin.surface) || (part.parent && part.parent.plugin && part.parent.plugin.surface) || null;

    /**
     * A fighter touched an arena surface. `n` points from the fighter into the surface.
     *   * any non-hazard surface (floor, wall, ramp, ledge, pad, ice...) ends a knock: the
     *     fighter's own trajectory takes over again, so later hazard damage is nobody's;
     *   * pads return a little extra speed along their normal (contact response only);
     *   * spikes / the log hurt a vulnerable part from the normal impact speed.
     */
    function surfaceContact(c, myPart, wallPart, q, n) {
      const s = surfaceOf(wallPart);
      if (!s || !s.hazard) c.knockedBy = null;
      if (!s) return;
      if (s.spring) padContact(c, s, q, n);
      if (s.hazard) hazardContact(c, myPart, s, q, n);
    }

    function padContact(c, s, q, n) {
      const key = 'pad:' + s.id;
      if ((c.cooldowns[key] || 0) > 0) return; // several parts of one body touching at once = one bounce
      const kick = Arena.padKick(s.spring, q.speed);
      if (kick <= 0) return;
      c.cooldowns[key] = 0.12;
      knock(c, -n.x, -n.y, kick);
      HZ.padBounces = (HZ.padBounces || 0) + 1;
      emit(EV.PAD_BOUNCE, { by: c.name, pad: s.id, x: q.pt.x, y: q.pt.y, speed: Math.round(q.speed), kick: Math.round(kick) });
    }

    /**
     * Hazard damage (spikes, swinging log). Only a vulnerable part is hurt, from the normal
     * impact speed (relative: a moving log counts its own speed), with a threshold, a cap
     * and a per-fighter cooldown (engine/arena.js hazardDamage). It does not raise the fight
     * heat and is not a weapon hit.
     * Credit rule: if the fighter was knocked here by the opponent (opponent contact or
     * weapon hit, and no non-hazard surface touched since), the damage counts as the
     * opponent's (Damage counter, damage_by); otherwise it is nobody's. A KO by hazard
     * damage always makes the opponent the winner.
     */
    function hazardContact(c, myPart, s, q, n) {
      if (!c.alive || state.phase !== 'fight' || !isVulnerable(c, myPart) || c.noHazard) return;
      const key = 'hz:' + s.id;
      if ((c.cooldowns[key] || 0) > 0) return;
      const raw = Arena.hazardDamage(s.hazard, q.speed, c.def.resistance);
      if (raw <= 0) return;
      c.cooldowns[key] = s.hazard.cooldown;
      const credit = c.knockedBy && c.knockedBy !== c ? c.knockedBy : null;
      c.knockedBy = null;
      const amount = Math.min(raw, c.hp);
      c.hp -= amount;
      c.damageTaken += amount;
      const ht = (HZ.taken[c.name] = HZ.taken[c.name] || { credited: 0, uncredited: 0, hits: 0 });
      ht.hits += 1;
      if (credit) { ht.credited += amount; credit.damageDealt += amount; HZ.creditedTo[credit.name] = (HZ.creditedTo[credit.name] || 0) + amount; }
      else ht.uncredited += amount;
      if (s.hazard.knockback) knock(c, -n.x, -n.y, s.hazard.knockback);
      emit(EV.HAZARD_HIT, Object.assign({
        hazard: s.type === 'pendulum' ? 'pendulum' : s.material, label: s.hazard.label, surface: s.id, target: c.name, amount,
        credited_to: credit ? credit.name : null, speed: Math.round(q.speed), x: q.pt.x, y: q.pt.y, hpLeft: c.hp,
      }, s.event ? { event: s.event } : null));
      afterDamage(credit || c.enemy, c);
    }

    function combatantContact(q) {
      const a = q.ra.ref, b = q.rb.ref;
      // Hazard credit: the two fighters touched, so each one's next path is the other's doing.
      if (HZ) { a.knockedBy = b; b.knockedBy = a; }
      const hits = [];
      if (isStrike(a, q.pa) && isVulnerable(b, q.pb)) hits.push([a, b, 1]);
      if (isStrike(b, q.pb) && isVulnerable(a, q.pa)) hits.push([b, a, -1]);
      let landed = false;
      for (const [att, tgt, sgn] of hits) {
        const key = 'melee:' + tgt.name;
        const w = att.def.weapon;
        if ((att.cooldowns[key] || 0) > 0 || q.speed < (w.minImpactSpeed || 0)) continue;
        att.cooldowns[key] = w.cooldown;
        // Direct hits count fully; glancing blows (mostly sliding) much less.
        const directness = q.rel > 1 ? q.speed / q.rel : 1;
        // WS2: a flail strikes with its ball body / is struck on its handle (their own masses); a
        // spear's point rule (`axial`) and piercing (`pierce`) apply only to weapons that declare them.
        const sPart = sgn > 0 ? q.pa : q.pb, tPart = sgn > 0 ? q.pb : q.pa;
        const mA = att.extra ? sPart.parent.mass : att.body.mass, mT = tgt.extra ? tPart.parent.mass : tgt.body.mass;
        const dealt = dealDamage(att, tgt, {
          source: 'melee', base: att.power, impactSpeed: q.speed,
          attackerMass: mA, targetMass: mT,
          refImpulse: DMG.reducedMass(mA, mT) * w.refSpeed,
          multiplier: w.axial ? (0.45 + 0.55 * directness) * att.obj.axialFactor(att, q.n, w.axial) : 0.45 + 0.55 * directness,
          resistance: w.pierce ? (tgt.def.resistance || 0) * (1 - w.pierce) : tgt.def.resistance,
        }, q.pt);
        if (dealt > 0) {
          landed = true;
          if (abil) abil.onOwnerHit(att, dealt, q.pt);
          if (att.strike) att.strike.hit = true;
          if (w.powerGrowth) att.power += w.powerGrowth;
          // Extra hit impulse on top of Matter's own contact response (n: A -> B).
          const k = clamp(q.speed / w.refSpeed, 0.4, 1.4);
          knock(tgt, q.n.x * sgn, q.n.y * sgn, w.knockback * k);
          if (att.extra && sPart.parent !== att.body) { const rb2 = sPart.parent, v2 = velOf(rb2), kr = w.knockback * k * (w.rebound != null ? w.rebound : 0.5); setVel(rb2, v2.x - q.n.x * sgn * kr, v2.y - q.n.y * sgn * kr); }
          else knock(att, -q.n.x * sgn, -q.n.y * sgn, w.knockback * k * (w.rebound != null ? w.rebound : 0.5));
          // After a landed swing the sword needs a moment before it can attack again
          // (a window for the bow to get away and shoot).
          if (w.recoverAfterHit) att.recover = Math.max(att.recover, w.recoverAfterHit * tempoK('recover'));
        }
      }
      if (!landed && !hits.length && !isVulnerable(a, q.pa) && !isVulnerable(b, q.pb) && q.speed > 220) {
        if ((a.cooldowns.clash || 0) <= 0) {
          a.cooldowns.clash = 0.15;
          emit(EV.CLASH, { x: q.pt.x, y: q.pt.y, speed: q.speed, a: a.name, b: b.name });
        }
      }
    }

    function projectileContact(proj, projPart, other, otherPart, q, n) {
      if (proj.state !== 'flying') return;
      const b = proj.body;
      const dir = { x: Math.cos(b.angle), y: Math.sin(b.angle) };
      const headOn = dir.x * n.x + dir.y * n.y; // 1 = straight in, 0 = grazing
      if (other.type === 'combatant') {
        const tgt = other.ref;
        if (tgt === proj.owner) return;
        // Hazard credit: an opponent's weapon (arrow) struck this fighter.
        if (HZ) tgt.knockedBy = proj.owner;
        const w = proj.owner.def.weapon;
        // Below the target's glance threshold the arrow slides off instead of biting
        // (default 0.25; a round shield sets it higher, so oblique arrows glance off its rim).
        const bite = tgt.def.glanceHeadOn != null ? tgt.def.glanceHeadOn : 0.25;
        if (isVulnerable(tgt, otherPart) && projPart.label === 'head' && headOn > bite && q.speed >= (w.minImpactSpeed || 0)) {
          proj.hitTarget = true;
          const m = proj.mods; // ability modifiers (none on ordinary arrows)
          const dealt = dealDamage(proj.owner, tgt, {
            source: 'projectile', base: m && m.damage_mul != null ? proj.owner.power * m.damage_mul : proj.owner.power, impactSpeed: q.speed,
            attackerMass: b.mass, targetMass: tgt.body.mass,
            refImpulse: DMG.reducedMass(b.mass, tgt.body.mass) * w.refSpeed,
            multiplier: 0.5 + 0.5 * headOn, resistance: tgt.def.resistance, ricochet: proj.bounces > 0,
            cap: abil && proj.inst ? abil.damageCap(proj) : undefined, ability: proj.inst ? proj.inst.slot.id : undefined,
          }, q.pt);
          if (abil && proj.inst) abil.onProjectileDamage(proj, tgt, dealt, q.pt);
          proj.owner.arrowHits = (proj.owner.arrowHits || 0) + 1;
          if (w.powerGrowth) proj.owner.power += w.powerGrowth;
          const kb = w.knockback * clamp(q.speed / w.refSpeed, 0.5, 1.3);
          knock(tgt, n.x, n.y, m && m.knock_mul != null ? kb * m.knock_mul : kb);
          proj.pendingEmbed = { target: tgt, pt: q.pt, dir };
        } else {
          // Weapon part, or a weak/grazing touch: the arrow glances off physically.
          const cv = pointVel(tgt.extra ? otherPart.parent : tgt.body, q.pt.x, q.pt.y);
          const swing = Math.hypot(cv.x, cv.y);
          const deflect = swing > (tgt.def.deflectSpeed || 520);
          emit(deflect ? EV.DEFLECT : EV.BLOCK, { by: tgt.name, x: q.pt.x, y: q.pt.y, speed: q.speed, swing });
          proj.pendingLoose = true;
        }
        return;
      }
      if (other.type === 'wall') {
        const pd = projDef(proj);
        // Springy pads and the swinging log never hold an arrow: it drops off them.
        const surf = HZ ? surfaceOf(otherPart) : null;
        if (surf && surf.noStick) { proj.pendingLoose = true; return; }
        if (pd.stickToWalls && projPart.label === 'head' && q.speed > pd.stickMinSpeed && headOn > (pd.stickHeadOn || 0.5)) {
          proj.pendingStick = { n, pt: q.pt };
        } else if (q.speed > (pd.ricochetMinSpeed || 1e9) && (proj.bounces || 0) < (pd.maxRicochets || 0)) {
          // Shallow, fast impact: Matter's own contact response reflects it and it keeps flying
          // (still dangerous). Energy loss comes from the arrow/wall restitution + friction.
          proj.bounces = (proj.bounces || 0) + 1;
          emit(EV.RICOCHET, { by: proj.owner.name, x: q.pt.x, y: q.pt.y, speed: q.speed });
        } else {
          proj.pendingLoose = true;
        }
      }
    }

    // ---- projectiles ----
    const projDef = (proj) => defs[proj.name];
    const flyingCount = (c) => projectiles.reduce((s, pr) => s + (pr.owner === c && pr.state === 'flying' ? 1 : 0), 0);

    function muzzleWorld(c) {
      const b = c.body;
      const mx = b.plugin.origin.x + c.obj.muzzle.x, my = b.plugin.origin.y + c.obj.muzzle.y;
      const ca = Math.cos(b.angle), sa = Math.sin(b.angle);
      return { x: b.position.x + mx * ca - my * sa, y: b.position.y + mx * sa + my * ca };
    }

    /** Launch angle (screen coords) that reaches the target at speed s under gravity (low arc). */
    function ballisticAngle(from, to, s) {
      const dx = to.x - from.x, up = from.y - to.y, x = Math.abs(dx);
      const s2 = s * s, disc = s2 * s2 - g * (g * x * x + 2 * up * s2);
      let elev;
      if (x < 1) elev = up >= 0 ? Math.PI / 2 : -Math.PI / 2;
      else if (disc < 0) elev = Math.PI / 4; // out of range: best effort
      else elev = Math.atan((s2 - Math.sqrt(disc)) / (g * x));
      return dx >= 0 ? -elev : Math.PI + elev;
    }

    function fire(c) {
      const w = c.def.weapon;
      const pName = w.projectile;
      const b = c.body;
      // Volley size grows with fight heat (total hits by either side), not with this bow's success.
      if (w.volleyGrowthEvery) c.volley = Math.min(w.maxVolley || 99, (w.volley || 1) + Math.floor(state.totalHits / w.volleyGrowthEvery));
      const n = Math.min(c.volley, (w.maxActive || 99) - flyingCount(c));
      if (n <= 0) return 0;
      const aimNoise = rng.range(-1, 1) * (w.aimJitter || 0.03);
      const m = muzzleWorld(c);
      const bv = velOf(b);
      let fired = 0;
      for (let i = 0; i < n; i++) {
        const off = (i - (n - 1) / 2) * w.spread + (n > 1 ? rng.range(-0.02, 0.02) : 0);
        const a = b.angle + off + aimNoise;          // where the bow actually points
        const px = m.x + Math.cos(a) * 8, py = m.y + Math.sin(a) * 8;
        if (px < inner.x0 + 40 || px > inner.x1 - 40 || py < inner.y0 + 40 || py > inner.y1 - 40) continue;
        const spd = w.arrowSpeed * (1 + rng.range(-1, 1) * (w.speedJitter || 0));
        const lvx = bv.x * 0.3 + Math.cos(a) * spd, lvy = bv.y * 0.3 + Math.sin(a) * spd;
        const proj = makeProjectile(c, pName, px, py, a, lvx, lvy);
        const body = proj.body;
        // Recoil: momentum conservation (scaled up a little so it reads), plus a
        // small off-axis kick that sets the bow rocking.
        const recoil = (body.mass * spd / b.mass) * (w.recoil || 0);
        knock(c, -Math.cos(a) * recoil, -Math.sin(a) * recoil, 1);
        setSpin(b, spinOf(b) + rng.range(-1, 1) * (w.recoilSpin || 0));
        if (abil) abil.onProjectileFired(c, proj);
        fired++;
      }
      if (fired) {
        c.arrowsFired += fired;
        c.drawPull = 0;
        emit(EV.FIRE, { by: c.name, count: fired, x: m.x, y: m.y, angle: b.angle });
      }
      return fired;
    }

    function setFilter(body, f) {
      body.collisionFilter = f;
      for (const part of body.parts) part.collisionFilter = f;
    }

    /** Create a flying projectile body (normal shots and ability-spawned ones). */
    function makeProjectile(c, pName, px, py, a, vx, vy) {
      const pObj = objects[pName], pDef = defs[pName];
      const body = pObj.build(Matter, px, py, pDef);
      setFilter(body, { category: CAT.FLY, mask: CAT.WALL | (c.side === 'left' ? CAT.RIGHT : CAT.LEFT), group: 0 });
      Body.setAngle(body, a);
      const proj = { name: pName, obj: pObj, body, owner: c, state: 'flying', born: state.simTime, alpha: 1 };
      body.plugin.pbs = { type: 'projectile', ref: proj };
      for (const part of body.parts) part.plugin = Object.assign({}, part.plugin, { pbs: body.plugin.pbs });
      Composite.add(world, body);
      setVel(body, vx, vy);
      Body.setAngle(body, Math.atan2(vy, vx)); // leaves pointing along its real launch velocity
      projectiles.push(proj);
      return proj;
    }

    /** A stuck arrow is shaken free (e.g. by a shockwave): static -> loose physical body again. */
    function unstick(proj) {
      if (proj.state !== 'stuck') return;
      Body.setStatic(proj.body, false);
      setFilter(proj.body, { category: CAT.LOOSE, mask: CAT.WALL | CAT.LOOSE, group: 0 });
      proj.body.frictionAir = 0.01;
      proj.state = 'loose';
      proj.looseAt = state.simTime;
      proj.fading = false; proj.alpha = 1;
    }

    function makeLoose(proj) {
      if (proj.state !== 'flying') return;
      proj.state = 'loose';
      proj.looseAt = state.simTime;
      setFilter(proj.body, { category: CAT.LOOSE, mask: CAT.WALL | CAT.LOOSE, group: 0 });
      proj.body.frictionAir = 0.01;
    }

    /** Arrow head embeds in a wall, keeping exactly the angle it arrived at. */
    function stickWall(proj, info) {
      if (proj.state !== 'flying') return;
      const b = proj.body, pd = projDef(proj);
      Body.setVelocity(b, { x: 0, y: 0 });
      Body.setAngularVelocity(b, 0);
      Body.translate(b, { x: Math.cos(b.angle) * pd.embed, y: Math.sin(b.angle) * pd.embed });
      Body.setStatic(b, true);
      setFilter(b, { category: CAT.LOOSE, mask: 0, group: 0 });
      proj.state = 'stuck';
      proj.stuckAt = state.simTime;
      emit(EV.STICK, { x: info.pt.x, y: info.pt.y });
    }

    /** Arrow sinks into the target's grip at its impact angle and rides along with it. */
    function embed(proj, info) {
      if (proj.state !== 'flying') return;
      const b = proj.body, pd = projDef(proj), host = info.target;
      const tip = proj.obj.geometry.tip;
      const depth = pd.embedDepth || 16;
      const cx = info.pt.x + info.dir.x * (depth - tip), cy = info.pt.y + info.dir.y * (depth - tip);
      const hb = host.body, ca = Math.cos(-hb.angle), sa = Math.sin(-hb.angle);
      const lx = cx - hb.position.x, ly = cy - hb.position.y;
      proj.host = host;
      proj.local = { x: lx * ca - ly * sa, y: lx * sa + ly * ca, a: Math.atan2(info.dir.y, info.dir.x) - hb.angle };
      Composite.remove(world, b);
      proj.state = 'embedded';
      proj.embeddedAt = state.simTime;
      followHost(proj);
      // Keep only the newest few in any one target.
      const mine = projectiles.filter((pr) => pr.state === 'embedded' && pr.host === host && !pr.fading);
      for (let i = 0; i < mine.length - (pd.maxEmbedded || 4); i++) mine[i].fading = true;
    }

    function followHost(proj) {
      const hb = proj.host.body, ca = Math.cos(hb.angle), sa = Math.sin(hb.angle);
      Body.setPosition(proj.body, { x: hb.position.x + proj.local.x * ca - proj.local.y * sa, y: hb.position.y + proj.local.x * sa + proj.local.y * ca });
      Body.setAngle(proj.body, hb.angle + proj.local.a);
    }

    function removeProjectile(pr) {
      if (pr.state !== 'embedded') Composite.remove(world, pr.body);
      pr.state = 'gone';
    }

    function cleanupProjectiles(hs) {
      const pdef = defs[scenario.projectile] || {};
      const looseLife = pdef.looseLife || 1.5, stuckLife = pdef.stuckLife || 3, embedLife = pdef.embedLife || 1.2;
      const max = scenario.maxLitter || 10;
      const spent = projectiles.filter((pr) => (pr.state === 'stuck' || pr.state === 'loose') && !pr.fading);
      for (let i = 0; i < spent.length - max; i++) spent[i].fading = true;
      for (const pr of projectiles) {
        if (pr.state === 'loose' && state.simTime - pr.looseAt > looseLife) pr.fading = true;
        if (pr.state === 'stuck' && state.simTime - pr.stuckAt > stuckLife) pr.fading = true;
        if (pr.state === 'embedded' && state.simTime - pr.embeddedAt > embedLife) pr.fading = true;
        if (pr.fading && pr.state !== 'gone') {
          pr.alpha -= hs / 0.35;
          if (pr.alpha <= 0) removeProjectile(pr);
        }
        if (pr.state === 'flying' || pr.state === 'loose') {
          const { x, y } = pr.body.position;
          if (x < inner.x0 - 150 || x > inner.x1 + 150 || y < inner.y0 - 150 || y > inner.y1 + 150) removeProjectile(pr);
        }
      }
      for (let i = projectiles.length - 1; i >= 0; i--) if (projectiles[i].state === 'gone') projectiles.splice(i, 1);
    }

    // ---- per-substep ----
    /** Flying arrows are fin-stabilised: they point along their velocity. */
    function alignArrow(proj) {
      if (proj.state !== 'flying') return;
      const b = proj.body, v = velOf(b);
      if (v.x * v.x + v.y * v.y < 100 * 100) return;
      Body.setAngle(b, Math.atan2(v.y, v.x));
      Body.setAngularVelocity(b, 0);
    }

    /**
     * Where the bow has to point: lead the target by the arrow's travel time
     * (target velocity, plus its own gravity drop when airborne), solve the
     * ballistic launch angle, then add this shot's aiming error. The error is
     * seeded per shot and grows with how fast the target is moving, so a
     * resting sword is easy to hit and a tumbling one is not.
     */
    function aimSolution(c) {
      const w = c.def.weapon, A2 = w.aim;
      const m = muzzleWorld(c), tgt = hubWorld(c.enemy), ev = velOf(c.enemy.body);
      const air = !grounded(c.enemy);
      const lead = A2.lead != null ? A2.lead : 0.85;
      let px = tgt.x, py = tgt.y;
      for (let i = 0; i < 2; i++) {
        const T = Math.hypot(px - m.x, py - m.y) / w.arrowSpeed;
        px = clamp(tgt.x + ev.x * T * lead, inner.x0 + 20, inner.x1 - 20);
        py = clamp(tgt.y + (ev.y * T + (air ? 0.5 * g * T * T : 0)) * lead, inner.y0 + 20, inner.y1 - 20);
      }
      return ballisticAngle(m, { x: px, y: py }, w.arrowSpeed) + c.aimBias;
    }

    function drawAimBias(c) {
      const A2 = c.def.weapon.aim;
      const sp = Math.hypot(velOf(c.enemy.body).x, velOf(c.enemy.body).y);
      const sigma = (A2.error || 0.03) + (A2.errorPerSpeed || 0) * sp;
      c.aimBias = (rng.next() + rng.next() + rng.next() - 1.5) * sigma * 1.4; // ~normal, seeded
    }

    /** Limited aiming torque: the bow tries to turn toward its firing solution. */
    function aimTorque(c, h) {
      const w = c.def.weapon;
      if (w.type !== 'ranged' || !w.aim || !c.alive || c.stun > 0 || state.phase !== 'fight') return;
      const want = aimSolution(c);
      const diff = wrap(want - c.body.angle);
      const wv = spinOf(c.body);
      const acc = clamp(w.aim.kp * diff - w.aim.kd * wv, -w.aim.maxAcc, w.aim.maxAcc);
      setSpin(c.body, wv + acc * h);
      c.aimError = Math.abs(diff);
    }

    // ---- behaviour (impulses only) ----
    // Resting on the swinging log counts as standing (it moves, so the speed test alone misses it).
    const grounded = (c) => state.simTime - c.lastGround < 0.3 || Math.hypot(velOf(c.body).x, velOf(c.body).y) < 140 || !!(HZ && HZ.pendulums.length && standingOnLog(c));
    // WS8: left.enemy === right except in a crate challenge (the nearest unbroken crate).
    const distance = () => { const a = hubWorld(left), b = hubWorld(left.enemy); return Math.hypot(a.x - b.x, a.y - b.y); };

    /**
     * Sword: a seeded ballistic hop at the bow, then physics takes over.
     * Distance decides the kind of hop (no timer escalation):
     *   far   -> "approach": long, loose aim (often over/undershoots, bounces, recovers)
     *   close -> "strike":   short, fast, tighter aim and more spin (sword's best range)
     *   stuck -> "escape":   see swordEscape()
     */
    function swordHop(c, H) {
      const me = c.body.position, tgt = hubWorld(c.enemy);
      const d = distance();
      const close = d < H.strikeRange * tempoK('range');
      const T = close ? rng.range(H.strikeTMin, H.strikeTMax) : rng.range(H.tMin, H.tMax);
      const err = (close ? H.strikeAimError : H.aimError * (0.6 + d / 900)) * tempoK('aim');
      const ev = velOf(c.enemy.body), eAir = !grounded(c.enemy);
      const lead = H.lead != null ? H.lead : 0.6;
      let ax = tgt.x + ev.x * T * lead + rng.range(-1, 1) * err;
      let ay = tgt.y + (ev.y * T + (eAir ? 0.5 * g * T * T : 0)) * lead + rng.range(-1, 1) * err;
      ay = Math.min(ay, inner.y1 - 60);
      // Route past obstacles. The spinning sword sweeps a ~`reach`-px radius around
      // its centre of mass, so an arc counts as blocked when that swept body would
      // touch a ledge (diagnosed: 54% of climbing hops struck the ledge within 0.35 s
      // although the centre-line arc cleared it). Seeded, in order:
      //   1. a longer/higher arc to the same aim point (over it)
      //   2. a hop to beside the ledge's nearer or farther end (round it); from
      //      there the next hop has open sky
      // If nothing is clear, the aimed hop is taken anyway and the collision (the
      // ledge's sloped keel and bevels) decides. Only the aim / flight time change.
      let Tf = T;
      // Standing on the swinging log (pendulum arenas only): an aimed hop at an enemy lower
      // down drives straight back into the log, so the fighter can ride it for a whole fight
      // (diagnosed: seed 138 sword_vs_hammer, 0 hits in 51 s). Step off the log's end
      // instead: a short hop up and out past the end, toward the enemy's side (seeded).
      // Then gravity and the next normal hop take over. Only the aim point / flight time
      // change; no extra speed, and other arenas never reach this.
      let stepOff = false;
      const log = HZ && HZ.pendulums.length ? standingOnLog(c) : null;
      if (log && ay > log.top - 20) {
        // Clear the end by the fighter's own half-length (a long blade otherwise lands with
        // its far end still over the log and levers straight back onto it).
        const bb = c.body.bounds, R = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y) / 2 + 20;
        // Toward the enemy's side, unless the log is swinging that way: then off its trailing
        // end, so the log swings away instead of carrying the fighter along under its feet.
        let side = Math.sign(tgt.x - log.cx) || rng.sign();
        if (log.vx * side > 150) side = -side;
        for (let k = 0; k < 2; k++, side = -side) {
          const t = rng.range(0.4, 0.55);
          // aim past where that end will be when it lands (the log keeps swinging meanwhile)
          const ex = (side < 0 ? log.minX : log.maxX) + log.vx * t * 0.8 + side * (R + rng.range(60, 140));
          if (ex < inner.x0 + 50 || ex > inner.x1 - 50) continue;
          // Land beside the end and below the log's level: the log sweeps nearly the whole
          // arena width at its own height, so a flat hop just lands on it again.
          ax = ex; ay = log.top + rng.range(120, 220); Tf = t; stepOff = true;
          break;
        }
      }
      if (!close && !stepOff && H.route !== false) {
        const R = (H.clearance != null ? H.clearance : 30) + (H.reach != null ? H.reach : 0);
        const blocked = (x, y, t) => arcBlocked(me.x, me.y, (x - me.x) / t, (y - me.y) / t - 0.5 * g * t, t, R);
        if (blocked(ax, ay, Tf)) {
          const cands = (rng.next() < 0.6 ? [1.3, 1.6] : [1.6, 1.3]).map((k) => ({ x: ax, y: ay, t: Tf * k }));
          const ob = nearestLedge(me.x, me.y) || obstacleOnPath(me.x, me.y, ax, ay);
          if (ob) {
            const xs = ob.pts.map((p) => p[0]), ys = ob.pts.map((p) => p[1]);
            const minX = Math.min(...xs), maxX = Math.max(...xs), midY = (Math.min(...ys) + Math.max(...ys)) / 2;
            const near = Math.abs(minX - me.x) < Math.abs(maxX - me.x) ? -1 : 1;
            for (const side of rng.next() < 0.75 ? [near, -near] : [-near, near]) {
              const ex = side < 0 ? minX - R - rng.range(10, 70) : maxX + R + rng.range(10, 70);
              if (ex < inner.x0 + 50 || ex > inner.x1 - 50) continue;
              cands.push({ x: ex, y: Math.min(me.y, midY) - rng.range(60, 220), t: rng.range(0.5, 0.7) });
            }
          }
          const ok = cands.find((q) => !blocked(q.x, q.y, q.t));
          if (ok) { ax = ok.x; ay = ok.y; Tf = ok.t; }
        }
      }
      // Stop short by the blade reach: the spinning blade, not the hilt, should sweep through the target.
      const ddx = ax - me.x, ddy = ay - me.y, dd = Math.hypot(ddx, ddy) || 1;
      const so = stepOff ? 0 : Math.min(H.standoff || 0, dd * 0.5);
      if (log) { c.lastGround = state.simTime; c.groundNormal = log.up; } // it is standing on the log
      let vx = (ax - (ddx / dd) * so - me.x) / Tf, vy = (ay - (ddy / dd) * so - me.y) / Tf - 0.5 * g * Tf;
      const s = Math.hypot(vx, vy);
      if (s > H.maxSpeed) { vx *= H.maxSpeed / s; vy *= H.maxSpeed / s; }
      const v = velOf(c.body), k = H.keep != null ? H.keep : 0.2;
      liftOff(c, vy);
      setVel(c.body, v.x * k + vx, v.y * k + vy);
      const w0 = spinOf(c.body);
      const sgn = rng.next() < 0.7 ? (Math.sign(w0) || rng.sign()) : -(Math.sign(w0) || 1);
      const spin = close ? rng.range(H.spinMin * 1.2, H.spinMax * 1.3) : rng.range(H.spinMin, H.spinMax);
      spinAfterTakeoff(c, w0 * 0.25 + sgn * spin);
      c.strike = { t0: state.simTime, until: state.simTime + Tf + 0.35, minD: 1e9, hit: false, kind: close ? 'strike' : 'approach' };
      emit(EV.LUNGE, { by: c.name, kind: c.strike.kind, x: me.x, y: me.y, dirX: vx / Math.hypot(vx, vy), dirY: vy / Math.hypot(vx, vy) });
      return stepOff;
    }

    /**
     * Launch clearance for a jump off a surface. Diagnosis showed ~1 in 4 sword hops
     * from the floor struck the floor again within 0.12 s: the long blade lies flat,
     * and the large launch spin swept its tip straight back into the ground, killing
     * the jump. Real jumpers push off along the contact normal before they rotate, so:
     * lift the body clear by a few px along the support normal (no teleport across
     * space, just out of the contact skin) and hold most of the spin until the next
     * frame's physics (the spin is added by the caller, see swordHop/swordEscape).
     */
    function liftOff(c, vy) {
      if (vy > -50 || state.simTime - c.lastGround > 0.1) return;
      const n = c.groundNormal || { x: 0, y: -1 };
      Body.translate(c.body, { x: n.x * 3, y: n.y * 3 });
    }

    /**
     * Apply the launch spin once the body has actually left the surface (a few
     * substeps later), instead of on the ground where it would lever the blade into
     * the floor. In the air it is the same angular velocity change as before.
     */
    function spinAfterTakeoff(c, w) {
      if (state.simTime - c.lastGround > 0.1) { setSpin(c.body, w); return; }
      setSpin(c.body, spinOf(c.body) * 0.2);
      c.pendingSpin = { w, at: state.simTime + (c.def.nav && c.def.nav.spinDelay != null ? c.def.nav.spinDelay : 0.07) };
    }
    function applyPendingSpin(c) {
      if (c.pendingSpin && state.simTime >= c.pendingSpin.at) { setSpin(c.body, c.pendingSpin.w); c.pendingSpin = null; }
    }

    /**
     * Very weak pursuit when far away: a small force toward the bow (a nudge in the
     * air / a slight lean when sliding), zero when close. It never overrides velocity;
     * it only prevents the sword from drifting permanently away from the fight.
     */
    function pursuit(c, h) {
      const P = c.def.nav && c.def.nav.pursuit;
      if (!P || !c.alive || state.phase !== 'fight') return;
      const me = c.body.position, t = hubWorld(c.enemy);
      const dx = t.x - me.x, dy = t.y - me.y, d = Math.hypot(dx, dy) || 1;
      if (d < P.from) return;
      const k = Math.min(1, (d - P.from) / (P.full - P.from)) * P.accel * tempoK('pursuit'); // px/s^2
      const v = velOf(c.body);
      setVel(c.body, v.x + (dx / d) * k * h, v.y + (dy / d) * k * h);
    }

    /**
     * Does a ballistic arc bring the sword within `pad` px of a ledge? The sword is a
     * ~400 px body whose blade/pommel extend up to `reach` px from its centre of mass
     * and it spins in flight, so the check uses a swept radius, not the centre-line:
     * `pad` = clearance + reach (see swordHop).
     */
    function arcBlocked(x0, y0, vx, vy, t, pad = 30) {
      for (let i = 1; i <= 16; i++) {
        const s = (t * i) / 16, x = x0 + vx * s, y = y0 + vy * s + 0.5 * g * s * s;
        for (const ob of obstacles) if (ob.type === 'ledge' && distToPoly(x, y, ob.pts) < pad) return true;
      }
      return false;
    }
    function distToPoly(x, y, pts) {
      let best = 1e9, inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [x0, y0] = pts[j], [x1, y1] = pts[i];
        if ((y1 > y) !== (y0 > y) && x < ((x0 - x1) * (y - y1)) / (y0 - y1) + x1) inside = !inside;
        const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
        const k = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L2));
        best = Math.min(best, Math.hypot(x - (x0 + k * dx), y - (y0 + k * dy)));
      }
      return inside ? 0 : best;
    }
    /**
     * The swinging log a fighter is resting on (pendulum arenas), or null: some part of the
     * fighter (not counting its compound parent) is within a few px of the log's polygon and
     * the fighter is above the log's centre line. Returns the log's extents and up normal.
     */
    function standingOnLog(c) {
      for (const pd of HZ.pendulums) {
        const lb = pd.body;
        if (c.body.position.y > lb.position.y) continue;
        const pts = lb.vertices.map((v) => [v.x, v.y]);
        const touching = c.body.parts.some((p, i) => i > 0 && p.vertices.some((v) => distToPoly(v.x, v.y, pts) < 6));
        if (!touching) continue;
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const up = { x: Math.sin(lb.angle), y: -Math.cos(lb.angle) };
        return { cx: lb.position.x, vx: velOf(lb).x, minX: Math.min(...xs), maxX: Math.max(...xs), top: Math.min(...ys), up: up.y < 0 ? up : { x: -up.x, y: -up.y } };
      }
      return null;
    }
    function nearestLedge(x, y) {
      let best = null, bd = 1e9;
      for (const ob of obstacles) {
        if (ob.type !== 'ledge') continue;
        const cx = ob.pts.reduce((s, p) => s + p[0], 0) / ob.pts.length, cy = ob.pts.reduce((s, p) => s + p[1], 0) / ob.pts.length;
        const d = Math.hypot(cx - x, cy - y);
        if (d < bd) { bd = d; best = ob; }
      }
      return bd < 500 ? best : null;
    }
    function obstacleOnPath(x0, y0, x1, y1) {
      for (let i = 1; i <= 12; i++) {
        const k = i / 12, x = x0 + (x1 - x0) * k, y = y0 + (y1 - y0) * k;
        for (const ob of obstacles) if (ob.type === 'ledge' && pointInPoly(x, y, ob.pts, 40)) return ob;
      }
      return null;
    }
    function pointInPoly(x, y, pts, pad) {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      return x > Math.min(...xs) - pad && x < Math.max(...xs) + pad && y > Math.min(...ys) - pad && y < Math.max(...ys) + pad;
    }

    /**
     * Trap detection + recovery. The sword counts as trapped while it stays in the
     * low band of the arena with the bow well above it; bounces and failed hops
     * inside the band don't reset the clock, only actually climbing out of it (for
     * a moment) does. After `after` seconds, one escape impulse is allowed:
     * moderate upward, horizontally toward open space / the bow, seeded tumble.
     * It is a single velocity change followed by ordinary physics, so it can fail
     * (bounce off the ledge, land badly) and the detector simply re-arms.
     */
    function trapCheck(c, E, hs) {
      const p = c.body.position, I = inner;
      const low = (I.y1 - p.y) < (I.y1 - I.y0) * E.lowFrac;
      const bowAbove = p.y - hubWorld(c.enemy).y > E.bowAbove;
      c.nav = c.nav || { stuck: 0, out: 0, tries: 0 };
      if (low && bowAbove) { c.nav.stuck += hs; c.nav.out = 0; }
      else { c.nav.out += hs; if (c.nav.out > E.leaveTime) { c.nav.stuck = 0; c.nav.tries = 0; } }
      if (!state.trapped) state.trapped = {};
      if (low && bowAbove) state.trapped[c.name] = (state.trapped[c.name] || 0) + hs;
      // Recovery only after its normal hop has already failed to get it out (`minTries`).
      return c.nav.stuck >= E.after && c.nav.tries >= (E.minTries || 0) && (c.cooldowns.escape || 0) <= 0 && grounded(c);
    }

    function swordEscape(c, E) {
      const b = c.body, p = b.position, tgt = hubWorld(c.enemy);
      // Horizontal: toward the bow, unless an obstacle is overhead: then go out from
      // under it toward the nearer end, far enough that the whole blade clears it.
      let dir = Math.sign(tgt.x - p.x) || rng.sign();
      let vxMin = E.vxMin, vxMax = E.vxMax;
      const over = obstacles.find((ob) => ob.type === 'ledge' && ob.pts.some(([x]) => Math.abs(x - p.x) < 320) && Math.min(...ob.pts.map((q) => q[1])) < p.y);
      if (over) {
        const xs = over.pts.map((q) => q[0]), minX = Math.min(...xs), maxX = Math.max(...xs);
        dir = (p.x - minX) < (maxX - p.x) ? -1 : 1;
        if (p.x - inner.x0 < 170) dir = 1; else if (inner.x1 - p.x < 170) dir = -1;
        // Horizontal distance needed to get the body (~reach px) past the ledge's end,
        // covered in the time it takes to rise to the ledge's height.
        const edge = dir < 0 ? minX - E.reach : maxX + E.reach;
        const need = Math.max(0, (edge - p.x) * dir);
        const rise = Math.max(60, p.y - Math.max(...over.pts.map((q) => q[1])));
        const vyMid = (E.vyMin + E.vyMax) / 2, tRise = (vyMid - Math.sqrt(Math.max(0, vyMid * vyMid - 2 * g * rise))) / g || 0.3;
        vxMin = Math.max(vxMin, need / Math.max(0.15, tRise)); vxMax = Math.max(vxMax, vxMin * 1.15);
      }
      const vy = -rng.range(E.vyMin, E.vyMax), vx = dir * Math.min(rng.range(vxMin, vxMax), E.vxCap || 900);
      const v = velOf(b);
      liftOff(c, vy);
      setVel(b, v.x * 0.2 + vx, vy);
      spinAfterTakeoff(c, spinOf(b) * 0.3 + rng.sign() * rng.range(E.spinMin, E.spinMax));
      c.cooldowns.escape = E.cooldown;
      c.nav.stuck = 0; c.nav.out = 0; c.nav.tries = 0;
      c.hopTimer = 0; c.hopNext = rng.range(0.5, 0.9); // follow up with an aimed hop from up there
      c.escapes = (c.escapes || 0) + 1;
      emit(EV.ESCAPE, { by: c.name, x: p.x, y: p.y, vx, vy });
    }

    /** Bow: a hop off the floor. When the sword is close it jumps away (its only defence). */
    function bowHop(c, H, evade) {
      const me = c.body.position, en = c.enemy.body.position;
      const away = -Math.sign(en.x - me.x || 1);
      let dir = evade ? away : (Math.abs(en.x - me.x) < 380 ? away : rng.sign());
      if (me.x < inner.x0 + 160) dir = 1; else if (me.x > inner.x1 - 160) dir = -1; // off the wall
      const v = velOf(c.body);
      const vx = dir * rng.range(0.5, 1) * H.vx * (evade ? 1.35 : 1);
      setVel(c.body, v.x * 0.3 + vx, -rng.range(H.vyMin, H.vyMax) * (evade ? 1.1 : 1));
      setSpin(c.body, spinOf(c.body) + rng.range(-3, 3));
    }

    /**
     * Bow firing rhythm: a small seeded state machine, not a rising rate.
     *   calm  : single aimed shots at a relaxed interval
     *   burst : 2-4 quick shots (short draw)
     *   pause : no shots while it repositions
     */
    function nextRhythm(c, R) {
      const x = rng.next();
      const prev = c.rhythm.mode;
      if (prev === 'burst' || (prev === 'calm' && x < R.pAfterCalmPause)) c.rhythm = { mode: 'pause', left: 1, wait: rng.range(R.pauseMin, R.pauseMax) * tempoK('pause') };
      else if (prev === 'pause' && x < R.pBurstAfterPause || prev === 'calm' && x < R.pAfterCalmPause + R.pBurst) c.rhythm = { mode: 'burst', left: rng.int(R.burstMin, R.burstMax), wait: R.burstGap };
      else c.rhythm = { mode: 'calm', left: rng.int(1, 3), wait: rng.range(R.calmMin, R.calmMax) * tempoK('fire') };
    }

    function updateWeapons(hs) {
      for (const c of combatants) {
        for (const k of Object.keys(c.cooldowns)) c.cooldowns[k] = Math.max(0, c.cooldowns[k] - hs);
        if (c.stun > 0) c.stun -= hs;
        if (c.recover > 0) c.recover -= hs;
        const w = c.def.weapon;
        if (!c.alive || state.phase !== 'fight') continue;
        // An ability can hold the fighter's own behaviour for a moment (e.g. mid-dash).
        if (c.actionLock > 0) { c.actionLock = Math.max(0, c.actionLock - hs); continue; }
        const d = distance();
        // Hops.
        if (w.hop) {
          c.hopTimer += hs;
          const H = w.hop;
          if (w.type === 'melee') {
            // Stuck low under the bow for a while? One physical escape impulse.
            const E = c.def.nav && c.def.nav.escape;
            if (E && c.recover <= 0 && trapCheck(c, E, hs)) { swordEscape(c, E); continue; }
            // WS2 spear: its own thrust / spacing step this frame (the generic hop is skipped).
            if (c.obj.act && c.recover <= 0 && c.obj.act(aiApi(), c, hs, d)) continue;
            // Closer => more frequent attempts; recovery after a landed hit / heavy hit blocks it.
            // (Season 2: tempoK scales the strike range and both intervals; exactly 1 otherwise.)
            const interval = d < H.strikeRange * tempoK('range') ? H.strikeInterval * tempoK('strike') : H.interval * tempoK('hop');
            if (c.recover <= 0 && c.hopTimer >= c.hopNext && (grounded(c) || c.airFirstHop || airOpen(c) || c.hopTimer >= c.hopNext + (H.maxWait || 2))) {
              if (TEMPO && !grounded(c) && !c.airFirstHop) c.airHops = (c.airHops || 0) + 1;
              c.airFirstHop = false;
              if (c.nav && c.nav.stuck > 0) c.nav.tries += 1; // a normal attempt made while stuck low
              // A step off the swinging log is re-tried at the quicker strike rhythm if it fails.
              const steppedOff = c.obj.hop ? c.obj.hop(aiApi(), c, H) : swordHop(c, H); // WS2 flail: hop + whip
              c.hopTimer = 0;
              c.hopNext = (steppedOff ? H.strikeInterval : interval) * (1 + rng.range(-1, 1) * (H.jitter || 0));
              if (TEMPO && TEMPO.minGap) c.hopNext = Math.max(c.hopNext, TEMPO.minGap); // never a hop-spam
            }
          } else {
            const threatened = d < H.evadeRange;
            const due = c.hopTimer >= c.hopNext || (threatened && c.hopTimer >= H.evadeMin && (c.cooldowns.evade || 0) <= 0);
            if (due && c.stun <= 0 && (grounded(c) || c.hopTimer >= c.hopNext + (H.maxWait || 2))) {
              bowHop(c, H, threatened);
              if (threatened) c.cooldowns.evade = H.evadeCooldown;
              c.hopTimer = 0;
              c.hopNext = H.interval * tempoK('hop') * (1 + rng.range(-1, 1) * (H.jitter || 0));
            }
          }
        }
        if (w.type !== 'ranged' || state.clock < FIRE_START) continue;
        // Draw the next arrow (interrupted by being hit: stun resets the draw).
        if (c.stun > 0) { c.fireTimer = 0; c.drawPull = 0; continue; }
        c.fireTimer += hs;
        const need = c.rhythm.wait;
        c.drawPull = Math.min(1, c.fireTimer / Math.max(need, w.drawTime || 0.3));
        if (c.fireTimer < need || c.fireTimer < (w.drawTime || 0)) continue;
        if (c.rhythm.mode === 'pause') { nextRhythm(c, w.rhythm); c.fireTimer = 0; continue; }
        if (flyingCount(c) >= (w.maxActive || 99)) continue;
        // Loose when the bow is pointing at its (imperfect) solution, or when it gives up waiting.
        if ((c.aimError != null && c.aimError < w.aimWindow) || c.fireTimer >= need + w.maxWait) {
          if (fire(c)) c.shots += 1;
          c.fireTimer = 0;
          drawAimBias(c);
          if (--c.rhythm.left <= 0) nextRhythm(c, w.rhythm);
        }
      }
      trackNearMisses();
    }

    // ---- WS2: behaviour hooks for the exhibition fighters (flail / spear, engine/objects/*.js) ----
    // A small, lazily built view of the engine's impulse helpers; never created for other fighters.
    let AI_API = null;
    function aiApi() {
      if (AI_API) return AI_API;
      AI_API = {
        state, inner, g, rng, EV, emit: (t, d) => emit(t, d),
        velOf, setVel, spinOf, setSpin, hubWorld: (c) => hubWorld(c), grounded: (c) => grounded(c), distance: () => distance(),
        liftOff: (c, vy) => liftOff(c, vy), swordHop: (c, H) => swordHop(c, H),
        // add fields to the LUNGE event the shared hop just logged for this fighter (e.g. the flail's whip)
        amendLunge: (c, extra) => { const e = bus.log[bus.log.length - 1]; if (e && e.type === EV.LUNGE && e.by === c.name) Object.assign(e, extra); },
      };
      return AI_API;
    }

    /**
     * Near misses: genuine close calls measured from real trajectories.
     *   arrow  : a flying arrow's closest approach to the enemy's HP circle was
     *            within `near` px of its edge, and it never hit
     *   strike : a sword hop swept within `near` px of the bow's HP circle and missed
     * They are logged (for the report / sound) only; nothing is drawn.
     */
    function trackNearMisses() {
      const nm = scenario.nearMiss || { arrow: 60, strike: 70 };
      for (const pr of projectiles) {
        if (pr.state !== 'flying' && (pr.nearDone || pr.minD == null)) continue;
        const tgt = pr.owner.enemy, h = hubWorld(tgt);
        const tip = pr.obj.geometry.tip;
        const tx = pr.body.position.x + Math.cos(pr.body.angle) * tip, ty = pr.body.position.y + Math.sin(pr.body.angle) * tip;
        const dd = Math.hypot(tx - h.x, ty - h.y) - tgt.obj.hub.r;
        if (pr.state === 'flying') {
          if (pr.minD == null || dd < pr.minD) { pr.minD = dd; pr.nearPt = { x: tx, y: ty }; pr.nearFrame = state.frame; }
        }
        if (pr.state !== 'flying' && !pr.nearDone) {
          pr.nearDone = true;
          if (!pr.hitTarget && pr.minD != null && pr.minD > 0 && pr.minD < nm.arrow) {
            emit(EV.NEAR_MISS, { kind: 'arrow', by: pr.owner.name, target: tgt.name, dist: Math.round(pr.minD), x: pr.nearPt.x, y: pr.nearPt.y, atFrame: pr.nearFrame });
          }
        }
      }
      for (const c of combatants) {
        const s = c.strike;
        if (!s) continue;
        const h = hubWorld(c.enemy);
        const blade = c.obj.geometry.tipX;
        const b = c.body, o = b.plugin.origin;
        // Sample along the blade for the closest pass.
        for (const k of [0.4, 0.7, 1]) {
          const lx = o.x + blade * k, ly = o.y;
          const px = b.position.x + lx * Math.cos(b.angle) - ly * Math.sin(b.angle);
          const py = b.position.y + lx * Math.sin(b.angle) + ly * Math.cos(b.angle);
          s.minD = Math.min(s.minD, Math.hypot(px - h.x, py - h.y) - c.enemy.obj.hub.r);
        }
        if (c.extra && c.extra.ball) { const bp = c.extra.ball.position; s.minD = Math.min(s.minD, Math.hypot(bp.x - h.x, bp.y - h.y) - c.enemy.obj.hub.r - c.extra.ball.circleRadius); } // WS2 flail: the ball
        if (state.simTime > s.until) {
          if (!s.hit && s.minD > 0 && s.minD < nm.strike) emit(EV.NEAR_MISS, { kind: 'strike', by: c.name, target: c.enemy.name, dist: Math.round(s.minD), x: h.x, y: h.y });
          c.strike = null;
        }
      }
    }

    function release() {
      // Season 2 may soften the start toss (open.launchScale), so both fighters reach the ground sooner.
      const ls = TEMPO && TEMPO.open && TEMPO.open.launchScale != null ? TEMPO.open.launchScale : 1;
      for (const c of combatants) {
        setVel(c.body, Math.cos(c.launch.angle) * c.launch.speed * ls, Math.sin(c.launch.angle) * c.launch.speed * ls);
        setSpin(c.body, c.launch.spin * ls);
        if (c.extra && c.obj.release) c.obj.release(aiApi(), c, Math.cos(c.launch.angle) * c.launch.speed * ls, Math.sin(c.launch.angle) * c.launch.speed * ls);
      }
    }

    function decide() {
      // Time limit reached without a KO: decision on remaining health fraction.
      const [a, b] = combatants;
      const fa = a.hp / a.maxHp, fb = b.hp / b.maxHp;
      state.phase = 'ko';
      state.decision = 'time';
      state.koTime = state.time; state.koClock = state.clock;
      state.endTime = state.time + RESULT_HOLD; state.endClock = state.clock + RESULT_HOLD;
      if (fa !== fb) {
        state.winner = fa > fb ? a : b;
        state.loser = fa > fb ? b : a;
      }
      emit(EV.TIME_UP, { winner: state.winner ? state.winner.name : null });
    }

    /** Advance one video frame. */
    function step() {
      const h = 1 / fps;
      state.frame += 1;
      state.time = state.frame / fps;
      state.clock = (state.frame - CD.preFrames) / fps;
      state.escalation = escalation();
      for (const [i, s] of CD.stages.entries()) {
        if (state.frame === s.frame) emit(EV.COUNTDOWN, { label: s.label, index: i, frames: s.frames, final: i === CD.stages.length - 1 });
      }
      if (state.phase === 'intro' && state.clock >= timing.intro) {
        state.phase = 'fight';
        release();
        emit(EV.FIGHT, {});
      }
      state.hitStopped = false;
      if (state.phase === 'fight' || state.phase === 'ko') {
        let n = substeps;
        if (ctl.hitStop > 0) { n = 0; ctl.hitStop -= 1; state.hitStopped = true; }
        // Round over: let the loser drop for a moment, then hold the final physical frame.
        if (state.phase === 'ko' && state.clock - state.koClock > (timing.holdAfter != null ? timing.holdAfter : 0.9)) n = 0;
        for (let s = 0; s < n; s++) {
          for (const c of combatants) { aimTorque(c, dt); pursuit(c, dt); applyPendingSpin(c); if (c.obj.substep) c.obj.substep(aiApi(), c, dt); }
          if (abil) abil.substep(dt);
          for (const pr of projectiles) alignArrow(pr);
          if (AEV) AEV.substep(state.simTime, state.phase === 'fight'); // WS6: kinematic spike rows
          if (CH) CH.substep(state.simTime, state.phase === 'fight'); // WS8: challenge spike stages
          queue.length = 0;
          Engine.update(engine, dt * 1000);
          state.simTime += dt;
          for (const q of queue) handleContact(q);
          if (abil) abil.afterSubstep();
          for (const pr of projectiles) {
            if (pr.pendingEmbed) { embed(pr, pr.pendingEmbed); pr.pendingEmbed = null; pr.pendingLoose = false; pr.pendingStick = null; }
            else if (pr.pendingStick) { stickWall(pr, pr.pendingStick); pr.pendingStick = null; pr.pendingLoose = false; }
            else if (pr.pendingLoose) { makeLoose(pr); pr.pendingLoose = false; }
            if (pr.state === 'embedded') followHost(pr);
            else alignArrow(pr); // pose matches the post-step velocity (what gets drawn)
          }
        }
        const hs = n * dt;
        // Displayed weapon damage = base power x current fight heat (same for both sides).
        const heatK = rampMultiplier();
        for (const c of combatants) c.currentPower = c.power * heatK;
        if (n > 0) {
          for (const pr of projectiles) {
            if (pr.state === 'flying' && (state.simTime - pr.born > 3 || Math.hypot(velOf(pr.body).x, velOf(pr.body).y) < 200)) makeLoose(pr);
          }
          updateWeapons(hs);
          if (abil) abil.update(hs);
          cleanupProjectiles(hs);
        }
        // Fight to the finish (`until_ko`, set for every produced battle): the planned duration only
        // paces the fight (escalation), the fight itself runs until someone reaches 0 HP. A safety
        // cap (YouTube Shorts max 3 min) still ends a fight that can't finish, on HP.
        if (CH) CH.frame(); // WS8: challenge progress + time limit
        if (state.phase === 'fight' && state.clock >= state.maxDuration - timing.outro && (!scenario.until_ko || state.clock >= hardCap())) decide();
      }
      director.update(h);
      if (state.phase === 'ko' && state.clock >= state.endClock) state.phase = 'done';
      return state;
    }

    function hardCap() { return scenario.hard_cap != null ? scenario.hard_cap : 170; }
    function totalFrames() {
      const fightTo = scenario.until_ko ? Math.max(state.maxDuration, hardCap() + RESULT_HOLD) : state.maxDuration;
      return Math.round(fightTo * fps) + CD.preFrames;
    }

    function summary() {
      const out = {
        seed,
        frames: state.frame,
        duration: state.frame / fps,
        winner: state.winner ? state.winner.name : null,
        decision: state.decision,
        koTime: state.koTime,
        combatants: combatants.map((c) => ({
          name: c.name, hp: c.hp, maxHp: c.maxHp, hitsLanded: c.hitsLanded, crits: c.crits, damageDealt: c.damageDealt,
          power: c.power, arrowsFired: c.arrowsFired, volley: c.volley,
          escapes: c.escapes || 0, trappedTime: +(((state.trapped || {})[c.name]) || 0).toFixed(2),
        })),
        counts: bus.log.reduce((m, e) => { m[e.type] = (m[e.type] || 0) + 1; return m; }, {}),
      };
      if (abil) out.abilities = abil.summary();
      // Season 2 / swapped battles only (s1 summaries keep exactly their old fields): first
      // engagement times in seconds after the release (= the first video frame with a cold open).
      if (TEMPO) {
        const at = (pred) => { const e = bus.log.find(pred); return e ? +((e.frame - CD.releaseFrame) / fps).toFixed(3) : null; };
        const isHit = (e) => e.type === EV.HIT || e.type === EV.CRITICAL_HIT;
        out.ruleset = 's2';
        out.first_action_s = at((e) => e.type === EV.LUNGE || e.type === EV.FIRE);
        out.first_hit_s = at(isHit);
        out.first_clear_hit_s = at((e) => isHit(e) && e.cls !== 'glancing');
        out.first_damage_s = at((e) => e.amount > 0 && (isHit(e) || e.type === EV.HAZARD_HIT || (e.type === EV.ABILITY_HIT && e.direct)));
      }
      if (SWAP) out.swap_sides = true;
      if (HZ) {
        const taken = {}, credited = {};
        for (const c of combatants) {
          const t = HZ.taken[c.name] || { credited: 0, uncredited: 0, hits: 0 };
          taken[c.name] = { credited: t.credited, uncredited: t.uncredited, hits: t.hits };
          credited[c.name] = HZ.creditedTo[c.name] || 0;
        }
        const tot = (k) => Object.values(taken).reduce((s, t) => s + t[k], 0);
        out.hazards = { mirrored: HZ.mirrored, taken, credited_to: credited, credited: tot('credited'), uncredited: tot('uncredited'), hits: tot('hits'), pad_bounces: HZ.padBounces };
      }
      if (CH) out.challenge = CH.summary(); // WS8
      if (AEV) {
        // WS6: event battles only. Event damage = HAZARD_HIT events tagged with the event id.
        const eh = bus.log.filter((e) => e.type === EV.HAZARD_HIT && e.event === AEV.view.id);
        out.arena_event = Object.assign(AEV.summary(), {
          hits: eh.length, damage: eh.reduce((s, e) => s + e.amount, 0),
          credited: eh.filter((e) => e.credited_to).reduce((s, e) => s + e.amount, 0),
          max_hit: eh.reduce((m, e) => Math.max(m, e.amount), 0),
          first_hit_s: eh.length ? +((eh[0].frame - CD.releaseFrame) / fps).toFixed(3) : null,
        });
      }
      return out;
    }

    return { state, step, totalFrames, summary, hubWorld, velOf, spinOf, bus, CAT, tempoK, tempoPhase };
  }

  /** Run a battle headlessly to completion (used by tests and the CLI pre-pass). */
  function runHeadless(p, onFrame) {
    const b = createBattle(p);
    const max = b.totalFrames() + 10;
    while (b.state.phase !== 'done' && b.state.frame < max) {
      b.step();
      if (onFrame) onFrame(b);
    }
    return b;
  }

  return { createBattle, runHeadless, CAT, EV };
});
