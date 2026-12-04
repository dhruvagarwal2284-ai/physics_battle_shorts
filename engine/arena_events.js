// Timed arena events (Season 2, opt-in via plan.arena_event). UMD (Node + browser).
//
// One event so far: `rising_spikes`. Two matching rows of steel spikes (a left-right mirror
// pair, so both start sides see the same board) are real static Matter bodies buried in the
// floor. On a schedule taken from the FIGHT clock (state.simTime: it starts at the release and
// pauses with hit-stop, so Node and the browser agree frame for frame):
//
//   idle -> warn (tips peek out 1 sprite px, a small blinking "!") -> rise -> active -> retract
//        -> cooldown -> warn ... (at most schedule.max_cycles cycles)
//
// The bodies are moved kinematically with Body.setPosition(..., updateVelocity = true) once per
// substep, so Matter's resolver sees the real platform velocity (a fighter standing there is
// lifted, not teleported). The spikes only hurt while rising / up (`armed`): damage comes from
// the normal impact speed of a vulnerable part through the engine's existing hazard handler
// (threshold, per-hit cap, per-fighter cooldown, knock-back, the opponent-credit rule). The
// schedule never reads HP, damage or positions, and an optional seeded jitter of the first
// warning comes from the event's OWN random stream. Nothing here runs unless the resolved
// scenario carries `arena_event`, so every other battle is bit-identical.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).arenaEvents = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const IDS = ['rising_spikes'];
  const TOOTH_PX = 55; // one spike tooth = 5 sprite px of 11 px (engine/arena_art.js spikeRow)
  const PHASES = ['idle', 'warn', 'rise', 'active', 'retract', 'cooldown'];
  const CAPS = Object.freeze({
    schedule: { first: [4, 40], jitter: [0, 4], warn: [0.8, 3], rise: [0.1, 1], active: [1, 8], retract: [0.2, 1.5], cooldown: [2, 20], max_cycles: [1, 20], tip: [0, 0.4] },
    spikes: { height: [22, 66], bury: [20, 120], friction: [0, 1], restitution: [0, 0.8] },
    hazard: { min_speed: [100, 1500], ref_speed: [300, 3000], damage: [1, 10], max_damage: [1, 12], cooldown: [0.2, 3], knockback: [0, 400] },
    zone: { from: [0, 420], teeth: [1, 5] },
  });
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const inR = (v, [lo, hi]) => isNum(v) && v >= lo && v <= hi;

  /** Validate a registry/events/<id>.json entry. Returns a list of error strings. */
  function validateEventDef(def) {
    const errs = [], e = (m) => errs.push(m);
    if (!def || typeof def !== 'object') return ['event must be an object'];
    if (!IDS.includes(def.event_id)) e(`event_id must be one of ${IDS.join(', ')}`);
    if (typeof def.name !== 'string' || !def.name.trim()) e('name is required');
    if (!Array.isArray(def.arenas) || !def.arenas.length || def.arenas.some((a) => typeof a !== 'string')) e('arenas must be a non-empty array of arena ids');
    const S = def.schedule || {};
    for (const [k, r] of Object.entries(CAPS.schedule)) if (!inR(S[k], r)) e(`schedule.${k} must be in [${r}]`);
    if (isNum(S.max_cycles) && !Number.isInteger(S.max_cycles)) e('schedule.max_cycles must be an integer');
    const P = def.spikes || {};
    for (const [k, r] of Object.entries(CAPS.spikes)) if (!inR(P[k], r)) e(`spikes.${k} must be in [${r}]`);
    const H = P.hazard || {};
    if (typeof H.label !== 'string' || !/^[A-Z]{2,8}$/.test(H.label)) e('spikes.hazard.label must be 2-8 capital letters');
    for (const [k, r] of Object.entries(CAPS.hazard)) if (!inR(H[k], r)) e(`spikes.hazard.${k} must be in [${r}]`);
    if (isNum(H.min_speed) && isNum(H.ref_speed) && H.ref_speed <= H.min_speed) e('spikes.hazard.ref_speed must exceed min_speed');
    if (isNum(H.damage) && isNum(H.max_damage) && H.max_damage < H.damage) e('spikes.hazard.max_damage must be >= damage');
    for (const a of def.arenas || []) {
      const z = (def.zones || {})[a];
      if (!z) { e(`zones.${a} is required for every allowed arena`); continue; }
      for (const [k, r] of Object.entries(CAPS.zone)) if (!inR(z[k], r)) e(`zones.${a}.${k} must be in [${r}]`);
      if (isNum(z.teeth) && !Number.isInteger(z.teeth)) e(`zones.${a}.teeth must be an integer`);
    }
    return errs;
  }

  /** What the engine gets (scenario.arena_event) for one allowed arena. */
  function forArena(def, arenaId) {
    if (!def || !(def.arenas || []).includes(arenaId)) return null;
    return JSON.parse(JSON.stringify({ id: def.event_id, schedule: def.schedule, spikes: def.spikes, zone: def.zones[arenaId], ui: def.ui || {} }));
  }

  /** Length of one warn -> cooldown cycle (s). */
  function cycleLength(S) { return S.warn + S.rise + S.active + S.retract + S.cooldown; }

  /**
   * Phase at fight time `t` (s) with the first warning at `first` (s). Pure.
   * Returns {phase, cycle, p (s into the phase), lift 0..1 (spike height fraction), armed}.
   */
  function phaseAt(S, first, t) {
    if (!(t >= first)) return { phase: 'idle', cycle: -1, p: 0, lift: 0, armed: false };
    const L = cycleLength(S), u = t - first, cycle = Math.floor(u / L);
    if (cycle >= S.max_cycles) return { phase: 'idle', cycle: S.max_cycles, p: 0, lift: 0, armed: false };
    let p = u - cycle * L;
    const tip = S.tip;
    if (p < S.warn) return { phase: 'warn', cycle, p, lift: tip, armed: false };
    p -= S.warn;
    if (p < S.rise) return { phase: 'rise', cycle, p, lift: tip + (1 - tip) * (p / S.rise), armed: true };
    p -= S.rise;
    if (p < S.active) return { phase: 'active', cycle, p, lift: 1, armed: true };
    p -= S.active;
    if (p < S.retract) return { phase: 'retract', cycle, p, lift: 1 - p / S.retract, armed: false };
    p -= S.retract;
    return { phase: 'cooldown', cycle, p, lift: 0, armed: false };
  }

  /** World x-extents of the two zones (left one `from` px off the left wall, right one mirrored). */
  function zoneSpans(cfg, inner) {
    const w = cfg.zone.teeth * TOOTH_PX;
    const a = inner.x0 + cfg.zone.from;
    const b = inner.x1 - cfg.zone.from;
    return [{ side: 'left', x0: a, x1: a + w }, { side: 'right', x0: b - w, x1: b }];
  }

  /**
   * Build the event runtime inside a battle.
   * ctx: { Matter, world, inner, cfg, rng, wallOpts, surfaces (HZ.surfaces), emit }
   */
  function create(ctx) {
    const { Matter, world, inner, cfg, rng, surfaces, emit } = ctx;
    const { Body, Composite } = Matter;
    const S = cfg.schedule, SP = cfg.spikes, H = SP.height, floorY = inner.y1;
    const first = Math.round((S.first + (S.jitter ? rng.next() * S.jitter : 0)) * 1000) / 1000;
    const topY = (lift) => floorY + 4 - lift * (H + 4); // lift 0 = tips 4 px under the floor surface
    const zones = zoneSpans(cfg, inner).map((z) => {
      const w = z.x1 - z.x0, bv = 7, D = H + SP.bury;
      // Local outline, top-centre origin: a flat top at the tip line (like the spike_pit strips),
      // small bevels on the top corners, buried deep enough that no gap opens under it.
      const local = [[-w / 2 + bv, 0], [w / 2 - bv, 0], [w / 2, bv], [w / 2, D], [-w / 2, D], [-w / 2, bv]];
      let a2 = 0, cy = 0;
      for (let i = 0; i < local.length; i++) {
        const [x0, y0] = local[i], [x1, y1] = local[(i + 1) % local.length], k = x0 * y1 - x1 * y0;
        a2 += k; cy += (y0 + y1) * k;
      }
      const cyL = cy / (3 * a2); // centroid depth below the top line (x centroid is 0: symmetric)
      const surf = { id: surfaces.length, type: 'event', material: 'spikes', hazard: null, spring: null, noStick: true, moving: true, event: cfg.id };
      surfaces.push(surf);
      const cx = (z.x0 + z.x1) / 2;
      const body = Body.create(Object.assign({}, ctx.wallOpts, {
        position: { x: cx, y: topY(0) + cyL }, vertices: local.map(([x, y]) => ({ x, y })), label: 'wall',
        plugin: { wall: 'event', surface: surf },
      }));
      // Matter resets a static body's material on creation; re-apply the spike values (as for
      // the arena material surfaces).
      body.friction = SP.friction; body.restitution = SP.restitution;
      // Body.create deep-copies `plugin`: point it back at the live surface the schedule arms.
      body.plugin.surface = surf;
      Composite.add(world, body);
      return { side: z.side, x0: z.x0, x1: z.x1, cx, w, cyL, body, surface: surf, teeth: cfg.zone.teeth };
    });
    const view = {
      id: cfg.id, first, phase: 'idle', cycle: -1, p: 0, lift: 0, armed: false, height: H, floorY,
      warn: S.warn, tip: S.tip, zones: zones.map((z) => ({ side: z.side, x0: z.x0, x1: z.x1, cx: z.cx, teeth: z.teeth, top: topY(0) })),
      counts: { warn: 0, rise: 0, active: 0, retract: 0 }, uiColor: (cfg.ui && cfg.ui.color) || '#c3cbd4',
    };
    let lastLift = 0, frozen = false;
    /** Once per substep BEFORE Engine.update. `t` = fight time (state.simTime); `live` = fight running. */
    function substep(t, live) {
      if (!live) frozen = true; // after the KO the board holds still (no new phases in the result hold)
      const ph = frozen ? { phase: view.phase, cycle: view.cycle, p: view.p, lift: lastLift, armed: false } : phaseAt(S, first, t);
      if (ph.phase !== view.phase || ph.cycle !== view.cycle) {
        if (!frozen && ph.phase !== 'idle' && ph.phase !== 'cooldown') {
          view.counts[ph.phase] = (view.counts[ph.phase] || 0) + 1;
          emit('ARENA_EVENT', { event: cfg.id, phase: ph.phase, cycle: ph.cycle, fightT: Math.round(t * 1000) / 1000 });
        }
      }
      view.phase = ph.phase; view.cycle = ph.cycle; view.p = ph.p; view.armed = ph.armed;
      for (const z of zones) z.surface.hazard = ph.armed ? SP.hazard : null;
      // Kinematic move: the platform's velocity this substep is exactly its displacement.
      const moved = ph.lift !== lastLift;
      for (const z of zones) {
        const y = topY(ph.lift) + z.cyL;
        if (moved || z.body.position.y !== z.body.positionPrev.y) Body.setPosition(z.body, { x: z.cx, y }, true);
      }
      view.lift = ph.lift;
      for (let i = 0; i < zones.length; i++) view.zones[i].top = topY(ph.lift);
      lastLift = ph.lift;
    }
    function summary() {
      return { id: cfg.id, first_warn_s: first, cycles: view.counts.rise, warnings: view.counts.warn, last_phase: view.phase, warn_s: S.warn, cap: SP.hazard.max_damage };
    }
    return { zones, view, substep, summary, first };
  }

  return { IDS, CAPS, PHASES, TOOTH_PX, validateEventDef, forArena, cycleLength, phaseAt, zoneSpans, create };
});
