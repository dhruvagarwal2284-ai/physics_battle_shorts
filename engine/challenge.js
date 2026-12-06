// Challenge mode (Season 2, WS8). UMD (Node + browser).
//
// A challenge is a normal engine battle with NO opponent AI: the left side is one registered
// weapon with its own unchanged AI; the right side is a target that never acts:
//   * `dummy`  a training dummy: a real dynamic Matter compound (canvas head + sack torso on a
//              ballasted dome base, so it rocks and rights itself like a punching dummy);
//   * `crate`  breakable ash-wood crates (real dynamic boxes, stacked; they topple and slide).
// Targets are combatant-shaped records (type 'combatant', side 'right'), so a strike lands
// through the engine's ordinary contact path (combatantContact -> dealDamage ->
// DMG.computeDamage): same formula, same heat, same caps. Nothing subtracts HP on a timer.
//
// Challenge types (registry/challenges/*.json `type`):
//   damage    deal `goal` damage to a dummy (dummy HP = goal) within `limit_s` of fight time
//   break     break `goal` crates (each `target.hp`) within `limit_s`
//   survive   keep the weapon alive for `limit_s` while floor spike rows rise one stage at a
//             time (real kinematic static bodies; damage through the engine's hazard handler)
//   ko_time   knock out a `target.hp` dummy faster than a recorded time (`record.value` s);
//             the fight runs on to the KO (or `limit_s`), the clock decides
//
// Only built when the resolved scenario carries `challenge` (service/challenge.js), so every
// battle without it is bit-identical. Own seeded stream for its jitter (crate placement, dummy
// tilt). The fight clock is video time since the release (state.clock - timing.intro), which is
// what the on-screen clock shows and what Season 1 KO times were measured in.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./shapes'));
  else (root.PBS = root.PBS || {}).challenge = factory(root.PBS.shapes);
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const TYPES = ['damage', 'break', 'survive', 'ko_time'];
  const TARGET_KINDS = { damage: 'dummy', ko_time: 'dummy', survive: 'dummy', break: 'crate' };
  const P = S.PIX;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---------------------------------------------------------------- target objects (pixel art)
  // Palettes stay clear of every team hue (red, amber, blue, green, purple, teal): bone canvas,
  // neutral ash wood, grey iron, charcoal rope.
  const DUMMY_PAL = {
    c: '#e3ddcf', C: '#bdb5a2', k: '#857d6b',   // canvas light / mid / dark
    r: '#5a5246',                               // rope / stitching
    t: '#3b3f47',                               // charcoal target ring
    i: '#c9d0d8', I: '#8f98a3', J: '#5b636d',   // iron dome light / mid / dark
  };
  // Sprite pixel grid (u right, v down), origin = head centre (the AI's aim point / hub).
  //   head r 4 (v -4..4) | neck v 5 | sack torso v 5..12 (u -4..4) | iron dome base r 5 at v 16
  const DUMMY = { headR: 4, torso: [5, 12, 4], baseV: 16, baseR: 5 };
  function dummyCell(u, v) {
    const hr = Math.hypot(u, v);
    if (hr <= DUMMY.headR + 0.4) {
      if (hr > DUMMY.headR - 0.6) return u + v < -1 ? 'C' : 'k';
      return u + v < -2 ? 'c' : 'C';
    }
    const [t0, t1, tw] = DUMMY.torso;
    if (v >= t0 && v <= t1 && Math.abs(u) <= tw - (v === t0 || v === t1 ? 1 : 0)) {
      if (v === t0 && Math.abs(u) <= 1) return 'r';                       // neck rope
      if (v === t0 + 2 || v === t1 - 1) return Math.abs(u) === tw ? 'k' : 'r'; // two rope bands
      if (u === 0 && v > t0 + 2 && v < t1 - 1) return 'k';                // sack seam
      return u + (v - t0) < 0 ? 'c' : u < 0 ? 'c' : 'C';
    }
    const br = Math.hypot(u, v - DUMMY.baseV);
    if (v > t1 && br <= DUMMY.baseR + 0.4) {
      if (v === t1 + 1 && Math.abs(u) <= 2) return 'J';                   // collar
      return u + (v - DUMMY.baseV) < -2 ? 'i' : br > DUMMY.baseR - 0.8 ? 'J' : 'I';
    }
    return '.';
  }
  const DUMMY_ROWS = [];
  for (let v = -DUMMY.headR; v <= DUMMY.baseV + DUMMY.baseR; v++) {
    let s = '';
    for (let u = -DUMMY.baseR; u <= DUMMY.baseR; u++) s += dummyCell(u, v);
    DUMMY_ROWS.push(s);
  }
  const dummySprite = S.pixelSprite(DUMMY_ROWS, DUMMY_PAL, [DUMMY.baseR, DUMMY.headR]);
  const DG = {
    hubR: 4 * P, torsoW: 9 * P, torsoY0: 4.5 * P, torsoY1: 12.5 * P,
    baseY: DUMMY.baseV * P, baseR: (DUMMY.baseR + 0.5) * P, ballastY: DUMMY.baseV * P + 2.3 * P, ballastR: 2 * P,
  };
  function buildDummy(Matter, x, y, stats) {
    const d = stats.density, hw = DG.torsoW / 2;
    const parts = [
      Matter.Bodies.circle(x, y, DG.hubR, { label: 'hub', density: d }),
      S.polyPart(Matter, x, y, [[-hw, DG.torsoY0], [hw, DG.torsoY0], [hw, DG.torsoY1], [-hw, DG.torsoY1]], { label: 'torso', density: d }),
      Matter.Bodies.circle(x, y + DG.baseY, DG.baseR, { label: 'base', density: d }),
      // Ballast low inside the dome: the centre of mass sits under the dome's centre, so the
      // dummy rocks back upright by itself (a weeble), like a real free-standing punch dummy.
      Matter.Bodies.circle(x, y + DG.ballastY, DG.ballastR, { label: 'ballast', density: d * (stats.ballast || 150) }),
    ];
    return S.compound(Matter, x, y, parts, { label: 'dummy', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir });
  }
  const dummy = { name: 'dummy', kind: 'target', geometry: { hubR: DG.hubR, tipX: DG.hubR }, sprite: dummySprite, hub: { x: 0, y: 0, r: DG.hubR }, iconAngle: 0, build: buildDummy, bottom: DG.baseY + DG.baseR };

  // Crate: 7x7 sprite px of ash planks in a dark frame with a diagonal brace; two cracked looks.
  const CRATE_PAL = { a: '#cdc6b4', b: '#a19a87', f: '#6b6556', x: '#2a2722' };
  function crateRows(cracks) {
    const rows = [];
    for (let v = -3; v <= 3; v++) {
      let s = '';
      for (let u = -3; u <= 3; u++) {
        let ch;
        if (Math.abs(u) === 3 || Math.abs(v) === 3) ch = 'f';           // frame
        else if (u === -v) ch = 'f';                                    // brace
        else ch = (u + v < 0) ? 'a' : 'b';
        if (cracks >= 1 && ((u === 1 && v === -2) || (u === 2 && v === -1) || (u === 1 && v === 0))) ch = 'x';
        if (cracks >= 2 && ((u === -2 && v === 1) || (u === -1 && v === 2) || (u === -2 && v === 2) || (u === 0 && v === 1))) ch = 'x';
        s += ch;
      }
      rows.push(s);
    }
    return rows;
  }
  const crateSprites = [0, 1, 2].map((k) => S.pixelSprite(crateRows(k), CRATE_PAL, [3, 3]));
  const CG = { half: 4 * P, hubR: 3 * P };
  function buildCrate(Matter, x, y, stats) {
    const h = CG.half;
    const box = S.polyPart(Matter, x, y, [[-h, -h], [h, -h], [h, h], [-h, h]], { label: 'crate', density: stats.density });
    return S.compound(Matter, x, y, [box], { label: 'crate', restitution: stats.restitution, friction: stats.friction, frictionAir: stats.frictionAir });
  }
  const crate = { name: 'crate', kind: 'target', geometry: { hubR: CG.hubR, tipX: CG.half }, sprite: crateSprites[0], cracked: crateSprites, hub: { x: 0, y: 0, r: CG.hubR }, iconAngle: 0, build: buildCrate, bottom: CG.half };

  const objects = { dummy, crate };

  /** Object data (data/objects.json shape) for a target. Passive: no hop, no projectile, no AI. */
  function targetDef(kind, hp, over) {
    const base = kind === 'crate'
      ? { displayName: 'CRATE', color: '#a19a87', density: 0.0016, restitution: 0.15, friction: 0.7, frictionAir: 0.01, vulnerableParts: ['crate'] }
      : { displayName: 'DUMMY', color: '#bdb5a2', density: 0.0012, ballast: 150, restitution: 0.15, friction: 0.9, frictionAir: 0.012, vulnerableParts: ['hub', 'torso', 'base'] };
    return Object.assign(base, {
      hp, resistance: 0, start: { x: 0.7, y: 0.8 },
      launch: { speed: 0, angle: 0, spin: 0, startAngle: 0 },
      weapon: { type: 'none', strikeParts: [] },
    }, over || {});
  }

  // ---------------------------------------------------------------- definitions (registry)
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
  /** Validate a registry/challenges/<id>.json entry. Returns a list of `field: message` strings. */
  function validateDef(def) {
    const errs = [], e = (f, m) => errs.push(`${f}: ${m}`);
    if (!def || typeof def !== 'object' || Array.isArray(def)) return ['challenge: must be a JSON object'];
    if (!isStr(def.challenge_id) || !/^[a-z0-9_]+$/.test(def.challenge_id)) e('challenge_id', 'lowercase letters, digits and _ only');
    if (!isStr(def.name)) e('name', 'is required');
    if (!TYPES.includes(def.type)) e('type', `must be one of ${TYPES.join(', ')}`);
    if (!isStr(def.objective)) e('objective', 'is required');
    if (!Array.isArray(def.rules) || !def.rules.length || def.rules.some((r) => !isStr(r))) e('rules', 'must be a non-empty list of sentences');
    if (!isStr(def.weapon)) e('weapon', 'is required');
    if (!Array.isArray(def.allowed_weapons) || !def.allowed_weapons.includes(def.weapon)) e('allowed_weapons', 'must list the default weapon');
    if (!isStr(def.arena)) e('arena', 'is required');
    if (!Array.isArray(def.allowed_arenas) || !def.allowed_arenas.includes(def.arena)) e('allowed_arenas', 'must list the default arena');
    if (!Number.isInteger(def.seed) || def.seed < 0) e('seed', 'must be a non-negative integer');
    if (!isNum(def.limit_s) || def.limit_s < 5 || def.limit_s > 90) e('limit_s', 'must be 5..90 s');
    if (def.type !== 'survive' && (!Number.isInteger(def.goal) || def.goal < 1)) e('goal', 'must be a positive integer');
    const T = def.target || {};
    if (!Number.isInteger(T.hp) || T.hp < 1 || T.hp > 5000) e('target.hp', 'must be an integer 1..5000');
    if (T.x != null && (!isNum(T.x) || T.x < 0.15 || T.x > 0.85)) e('target.x', 'must be 0.15..0.85');
    if (T.physics != null) {
      const PR = { density: [0.0004, 0.004], friction: [0.05, 1], restitution: [0, 0.6], frictionAir: [0, 0.05], ballast: [60, 300] };
      if (typeof T.physics !== 'object' || Array.isArray(T.physics)) e('target.physics', 'must be an object');
      else for (const [k, v] of Object.entries(T.physics)) {
        if (!PR[k]) e(`target.physics.${k}`, `unknown (allowed: ${Object.keys(PR).join(', ')})`);
        else if (!isNum(v) || v < PR[k][0] || v > PR[k][1]) e(`target.physics.${k}`, `must be in [${PR[k]}]`);
      }
    }
    if (def.type === 'damage' && T.hp !== def.goal) e('target.hp', 'must equal goal for a damage challenge (the dummy breaks at the goal)');
    if (def.type === 'break') {
      if (!Array.isArray(T.stacks) || !T.stacks.length) e('target.stacks', 'must list crate stacks');
      else {
        let n = 0;
        T.stacks.forEach((s, i) => {
          if (!s || !isNum(s.x) || s.x < 0.1 || s.x > 0.9) e(`target.stacks[${i}].x`, 'must be 0.1..0.9');
          if (!s || !Number.isInteger(s.n) || s.n < 1 || s.n > 4) e(`target.stacks[${i}].n`, 'must be an integer 1..4');
          else n += s.n;
        });
        if (Number.isInteger(def.goal) && n < def.goal) e('target.stacks', `hold ${n} crates, fewer than goal ${def.goal}`);
      }
    }
    if (def.type === 'survive') {
      const H = def.hazards || {};
      if (!Array.isArray(H.stages) || !H.stages.length) e('hazards.stages', 'must list the spike stages');
      else H.stages.forEach((s, i) => {
        if (!s || !isNum(s.at) || s.at < 2 || s.at >= def.limit_s) e(`hazards.stages[${i}].at`, 'must be 2..limit_s');
        if (!s || !Array.isArray(s.rows) || !s.rows.length) e(`hazards.stages[${i}].rows`, 'must list rows');
        else s.rows.forEach((r, j) => { if (!r || !isNum(r.x) || r.x < 0 || r.x > 1 || !Number.isInteger(r.teeth) || r.teeth < 1 || r.teeth > 5) e(`hazards.stages[${i}].rows[${j}]`, 'needs x 0..1 and teeth 1..5'); });
      });
      const Z = H.spikes || {};
      if (!isNum(H.warn) || H.warn < 0.8 || H.warn > 3) e('hazards.warn', 'must be 0.8..3 s');
      if (!isNum(H.rise) || H.rise < 0.1 || H.rise > 1) e('hazards.rise', 'must be 0.1..1 s');
      // Same caps as the rising_spikes arena event (engine/arena_events.js CAPS.hazard).
      const caps = { min_speed: [100, 1500], ref_speed: [300, 3000], damage: [1, 10], max_damage: [1, 12], cooldown: [0.2, 3], knockback: [0, 400] };
      for (const [k, [lo, hi]] of Object.entries(caps)) if (!isNum(Z[k]) || Z[k] < lo || Z[k] > hi) e(`hazards.spikes.${k}`, `must be in [${lo}, ${hi}]`);
    }
    if (def.type === 'ko_time') {
      // One recorded time per allowed weapon (its own fastest Season 1 knockout).
      for (const w of def.allowed_weapons || []) {
        const R = (def.records || {})[w] || {};
        if (!isNum(R.value) || R.value <= 0) e(`records.${w}.value`, 'must be the recorded time in s');
        if (!isStr(R.source)) e(`records.${w}.source`, 'must name where the record comes from (job id)');
      }
    }
    const U = def.ui || {};
    if (!isStr(U.header_right) || !/^[A-Z0-9 ,.{}]{2,16}$/.test(U.header_right)) e('ui.header_right', 'must be 2-16 capitals/digits ({RECORD} allowed)');
    // Up to two lines split by '|', each <= 18 characters once filled ({WEAPON} counts as 6, {RECORD} as 4).
    const hookLines = isStr(U.hook) ? U.hook.split('|') : [];
    if (!isStr(U.hook) || hookLines.length > 2 || hookLines.some((ln) => !ln.trim() || ln.replace('{RECORD}', '00.0').replace('{WEAPON}', 'HAMMER').length > 18) || !/^[A-Z0-9 ,.?!{}|]+$/.test(U.hook)) e('ui.hook', 'must be 1-2 lines (split by |) of <= 18 capitals/digits/?! ({RECORD}, {WEAPON} allowed)');
    return errs;
  }

  // ---------------------------------------------------------------- runtime
  const fmtS = (s) => `${(Math.floor(s * 10) / 10).toFixed(1)} S`;

  /**
   * ctx: { Matter, world, state, emit, EV, CAT, cfg (scenario.challenge), combatants, left, right,
   *        objects, defs, inner, hubWorld, velOf, rng, HZ, wallOpts, resultHold, intro }
   * The right combatant (built by the engine from scenario.right = 'dummy' | 'crate') is the first
   * target; crates 2..n are added here (combatant-shaped, in state.combatants, so FX and contacts
   * treat them like the dummy).
   */
  function create(ctx) {
    const { Matter, world, state, emit, EV, CAT, cfg, combatants, left, right, inner, hubWorld } = ctx;
    const { Body, Composite } = Matter;
    const rng = ctx.rng;
    const wW = inner.x1 - inner.x0, floorY = inner.y1;
    const fightT = () => Math.max(0, state.clock - ctx.intro);
    const targets = [right];
    const restOnFloor = (c, xFrac, tilt) => {
      Body.setAngle(c.body, tilt);
      const h = hubWorld(c), x = inner.x0 + wW * xFrac;
      Body.translate(c.body, { x: x - h.x, y: 0 });
      const lift = c.body.bounds.max.y - (floorY - 1);
      Body.translate(c.body, { x: 0, y: -lift });
    };
    if (cfg.type === 'break') {
      // Stacks of crates resting on the floor (seeded +-4 px jitter per crate, own stream).
      const all = [];
      for (const s of cfg.target.stacks) for (let k = 0; k < s.n; k++) all.push({ x: s.x, level: k });
      const size = 2 * CG.half;
      all.forEach((slot, i) => {
        let c = right;
        if (i > 0) {
          const def = ctx.defs.crate;
          const body = crate.build(Matter, 0, 0, def);
          c = {
            side: 'right', name: `crate${i + 1}`, def, obj: crate, body, displayName: 'CRATE', color: def.color,
            hp: def.hp, maxHp: def.hp, alive: true, lowHealth: true, power: 0, currentPower: 0, volley: 1, arrowsFired: 0, shots: 0,
            hitsLanded: 0, crits: 0, damageDealt: 0, damageTaken: 0, fireTimer: 0, fireNext: 1, hopTimer: 0, hopNext: 1e9,
            stun: 0, recover: 0, lastGround: -1, cooldowns: {}, drawPull: 0, aimBias: 0, aimError: null, actionLock: 0,
            rhythm: { mode: 'calm', left: 2, wait: 1 }, strike: null, launch: { speed: 0, angle: 0, spin: 0 }, startSide: 'right', enemy: left,
          };
          body.collisionFilter = { category: CAT.RIGHT, mask: CAT.WALL | CAT.LEFT | CAT.RIGHT | CAT.FLY | CAT.LOOSE, group: 0 };
          for (const part of body.parts) part.collisionFilter = body.collisionFilter;
          body.plugin.pbs = { type: 'combatant', ref: c };
          for (const part of body.parts) part.plugin = Object.assign({}, part.plugin, { pbs: body.plugin.pbs });
          Composite.add(world, body);
          combatants.push(c);
          targets.push(c);
          if (state.fx) state.fx.hud[c.name] = { bar: c.hp, flash: 0 };
        } else {
          c.name = 'crate1';
          if (state.fx) { state.fx.hud.crate1 = state.fx.hud.crate; delete state.fx.hud.crate; }
        }
        c.lowHealth = true; // no LOW_HEALTH call for scenery
        Body.setAngle(c.body, 0);
        const x = inner.x0 + wW * slot.x + (rng.next() * 8 - 4);
        Body.setPosition(c.body, { x, y: floorY - 1 - size / 2 - slot.level * (size + 1) });
      });
    } else {
      right.lowHealth = true;
      restOnFloor(right, cfg.target.x != null ? cfg.target.x : 0.68, (rng.next() * 2 - 1) * 0.04);
    }
    // Targets are scenery for arena hazards: only the weapon's own collisions count against them.
    for (const t of targets) t.noHazard = true;
    left.enemy = targets[0];
    for (const t of targets) t.enemy = left;
    // QA: how far each target body has travelled from its start (proves it is a live physics body).
    const start0 = targets.map((t) => ({ x: t.body.position.x, y: t.body.position.y }));
    let moved = 0;

    // ---- survive: progressive floor spike rows (kinematic static bodies, rise once and stay) ----
    const rows = [];
    if (cfg.type === 'survive') {
      const H = cfg.hazards, TOOTH = 55, height = 44, bury = 60;
      H.stages.forEach((st, si) => st.rows.forEach((r) => {
        const w = r.teeth * TOOTH, cx = inner.x0 + wW * r.x, D = height + bury, bv = 7;
        const local = [[-w / 2 + bv, 0], [w / 2 - bv, 0], [w / 2, bv], [w / 2, D], [-w / 2, D], [-w / 2, bv]];
        let a2 = 0, cy = 0;
        for (let i = 0; i < local.length; i++) {
          const [x0, y0] = local[i], [x1, y1] = local[(i + 1) % local.length], k = x0 * y1 - x1 * y0;
          a2 += k; cy += (y0 + y1) * k;
        }
        const cyL = cy / (3 * a2);
        const surf = { id: ctx.HZ.surfaces.length, type: 'event', material: 'spikes', hazard: null, spring: null, noStick: true, moving: true, event: 'challenge_spikes' };
        ctx.HZ.surfaces.push(surf);
        const topY = (lift) => floorY + 4 - lift * (height + 4);
        const body = Body.create(Object.assign({}, ctx.wallOpts, {
          position: { x: cx, y: topY(0) + cyL }, vertices: local.map(([x, y]) => ({ x, y })), label: 'wall', plugin: { wall: 'event', surface: surf },
        }));
        body.friction = 0.5; body.restitution = 0.3;
        body.plugin.surface = surf;
        Composite.add(world, body);
        rows.push({ stage: si, at: st.at, x0: cx - w / 2, x1: cx + w / 2, cx, teeth: r.teeth, cyL, topY, body, surface: surf, lift: 0, phase: 'idle', p: 0 });
      }));
    }
    let lastStage = -1;
    function substep(t, live) {
      if (!rows.length) return;
      const H = cfg.hazards, ft = fightT();
      for (const r of rows) {
        let phase = r.phase, lift = r.lift, p = 0;
        if (live) {
          const u = ft - (r.at - H.warn);
          if (u < 0) { phase = 'idle'; lift = 0; }
          else if (u < H.warn) { phase = 'warn'; lift = 0.25; p = u; }
          else if (u < H.warn + H.rise) { phase = 'rise'; lift = 0.25 + 0.75 * (u - H.warn) / H.rise; }
          else { phase = 'up'; lift = 1; }
        }
        r.p = p;
        if (phase !== r.phase && live && phase === 'warn' && r.stage > lastStage) {
          lastStage = r.stage;
          emit('CHALLENGE', { kind: 'stage', stage: r.stage + 1, fightT: Math.round(ft * 1000) / 1000 });
        }
        r.phase = phase;
        r.surface.hazard = live && (phase === 'rise' || phase === 'up') ? H.spikes : null;
        const y = r.topY(lift) + r.cyL;
        if (lift !== r.lift || r.body.position.y !== r.body.positionPrev.y) Body.setPosition(r.body, { x: r.cx, y }, true);
        r.lift = lift;
      }
    }

    // ---- view for the renderer (engine state only; the renderer never computes outcomes) ----
    const view = {
      id: cfg.id, type: cfg.type, goal: cfg.goal || 0, limit: cfg.limit_s, record: cfg.record ? cfg.record.value : null,
      ui: cfg.ui, weapon: left.name, maxHp: left.maxHp, progress: 0, fightT: 0, status: 'running', endT: null, resultRows: null,
      breaks: [], rows: rows.map((r) => ({ x0: r.x0, x1: r.x1, cx: r.cx, teeth: r.teeth, top: r.topY(0), phase: 'idle', p: 0, lift: 0, stage: r.stage })),
      floorY, spikeHeight: 44, stages: cfg.hazards ? cfg.hazards.stages.length : 0, stage: 0,
      targets: targets.map((t) => t.name),
    };
    if (cfg.type === 'survive') view.progress = Math.max(0, Math.ceil(left.hp)); // the HUD shows full HP from frame 0
    state.challenge = view;
    let broken = 0, finished = false;
    const hitsOn = () => state.events.filter((e) => (e.type === EV.HIT || e.type === EV.CRITICAL_HIT) && e.attacker === left.name);
    const damageDealt = () => hitsOn().reduce((s, e) => s + e.amount, 0);

    function resultRows(success) {
      const ft = view.endT, hits = hitsOn(), big = hits.reduce((m, e) => Math.max(m, e.amount), 0);
      if (cfg.type === 'damage') return success
        ? [['TIME', fmtS(ft)], ['HITS', hits.length], ['BIGGEST HIT', big]]
        : [['DAMAGE', `${view.progress} / ${cfg.goal}`], ['HITS', hits.length], ['BIGGEST HIT', big]];
      if (cfg.type === 'break') return success
        ? [['TIME', fmtS(ft)], ['BROKEN', `${broken} / ${cfg.goal}`], ['HITS', hits.length]]
        : [['BROKEN', `${broken} / ${cfg.goal}`], ['HITS', hits.length], ['BIGGEST HIT', big]];
      if (cfg.type === 'survive') {
        const sh = state.events.filter((e) => e.type === EV.HAZARD_HIT && e.target === left.name);
        return success
          ? [['HP LEFT', Math.max(0, Math.ceil(left.hp))], ['SPIKE HITS', sh.length], ['STAGES', `${view.stage} / ${view.stages}`]]
          : [['LASTED', fmtS(ft)], ['SPIKE HITS', sh.length], ['STAGES', `${view.stage} / ${view.stages}`]];
      }
      return [[right.alive ? 'NO KO IN' : 'KO TIME', fmtS(ft)], ['S1 BEST', `${cfg.record.value.toFixed(1)} S`], ['HITS', hits.length]];
    }
    function finish(success, decision) {
      if (finished) return;
      finished = true;
      view.status = success ? 'complete' : 'failed';
      view.endT = fightT();
      view.resultRows = resultRows(success);
      emit('CHALLENGE', { kind: 'end', success, fightT: Math.round(view.endT * 1000) / 1000, progress: view.progress });
      if (decision) {
        // Time limit (no KO): the round ends here, like the engine's own time-up.
        state.phase = 'ko'; state.decision = decision;
        state.koTime = state.time; state.koClock = state.clock;
        state.endTime = state.time + ctx.resultHold; state.endClock = state.clock + ctx.resultHold;
        state.winner = success ? left : null; state.loser = success ? null : null;
        emit(EV.TIME_UP, { winner: state.winner ? state.winner.name : null, challenge: true });
      }
    }

    /**
     * A target (or the weapon) reached 0 HP. Returns true when the challenge handled it and the
     * engine must NOT run its normal KO: a crate that breaks while others remain.
     */
    function onZero(attacker, target) {
      if (cfg.type !== 'break' || target === left) {
        // dummy broken (damage / ko_time) or the weapon down (survive): the engine's KO ends the round.
        if (target === left) { view.progress = cfg.type === 'survive' ? 0 : view.progress; finish(false, null); }
        else {
          view.progress = cfg.type === 'damage' ? cfg.goal : view.progress;
          const ok = cfg.type === 'ko_time' ? fightT() < cfg.record.value : true;
          view.fightT = fightT();
          finishLater = ok;
        }
        return false;
      }
      // break: the crate is gone (body removed), count it, retarget.
      broken += 1;
      view.progress = broken;
      const h = hubWorld(target);
      view.breaks.push({ x: h.x, y: h.y, frame: state.frame, name: target.name });
      Composite.remove(world, target.body);
      target.removed = true;
      emit('CHALLENGE', { kind: 'break', target: target.name, count: broken, x: Math.round(h.x), y: Math.round(h.y) });
      if (broken >= cfg.goal) { finishLater = true; return false; } // the last one: the engine's KO ends the round
      target.alive = false;
      retarget();
      return true;
    }
    let finishLater = null;
    function retarget() {
      const me = hubWorld(left);
      let best = null, bd = Infinity;
      for (const t of targets) {
        if (!t.alive) continue;
        const h = hubWorld(t), d = Math.hypot(h.x - me.x, h.y - me.y);
        if (d < bd - 1e-9) { bd = d; best = t; }
      }
      if (best) left.enemy = best;
    }

    /** Once per frame after the physics (before the engine's own time check). */
    function frame() {
      targets.forEach((t, i) => { if (!t.removed) moved = Math.max(moved, Math.hypot(t.body.position.x - start0[i].x, t.body.position.y - start0[i].y)); });
      view.fightT = state.phase === 'fight' ? fightT() : view.fightT;
      if (cfg.type === 'damage') view.progress = Math.min(cfg.goal, damageDealt());
      if (cfg.type === 'ko_time') view.progress = Math.min(cfg.target.hp, damageDealt());
      if (cfg.type === 'survive') view.progress = Math.max(0, Math.ceil(left.hp));
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i], v = view.rows[i];
        v.phase = r.phase; v.p = r.p; v.lift = r.lift; v.top = r.topY(r.lift);
        if (r.phase !== 'idle' && r.stage + 1 > view.stage) view.stage = r.stage + 1;
      }
      if (finishLater != null && state.phase !== 'fight') { finish(finishLater, null); finishLater = null; }
      if (finished || state.phase !== 'fight') return;
      if (fightT() >= cfg.limit_s) finish(cfg.type === 'survive', 'time');
    }

    function summary() {
      const hits = hitsOn();
      const sh = state.events.filter((e) => e.type === EV.HAZARD_HIT && e.target === left.name);
      const out = {
        id: cfg.id, type: cfg.type, weapon: left.name, goal: cfg.goal || null, limit_s: cfg.limit_s,
        status: view.status, success: view.status === 'complete', end_s: view.endT != null ? +view.endT.toFixed(3) : null,
        progress: view.progress, damage: hits.reduce((s, e) => s + e.amount, 0), hits: hits.length,
        biggest_hit: hits.reduce((m, e) => Math.max(m, e.amount), 0),
        target: { kind: cfg.type === 'break' ? 'crate' : 'dummy', count: targets.length, hp_each: cfg.target.hp, dynamic: targets.every((t) => !t.body.isStatic), mass: +targets[0].body.mass.toFixed(3), moved_px: Math.round(moved) },
        weapon_hp: Math.max(0, Math.ceil(left.hp)),
      };
      if (cfg.type === 'break') out.broken = broken;
      if (cfg.type === 'survive') out.hazards = { stages: view.stages, reached: view.stage, spike_hits: sh.length, spike_damage: sh.reduce((s, e) => s + e.amount, 0) };
      if (cfg.type === 'ko_time') out.record_s = cfg.record.value;
      return out;
    }

    return { view, targets, substep, frame, onZero, summary };
  }

  return { TYPES, TARGET_KINDS, objects, targetDef, validateDef, create };
});
