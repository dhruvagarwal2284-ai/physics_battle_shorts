// Ability system: fantasy abilities as a reusable, physics-first engine subsystem.
//
// An ability is DATA (data/abilities.json): a trigger, a cooldown, limits, and a
// list of effect COMPONENTS it composes. The engine never branches on weapon or
// ability names; it only knows these generic pieces:
//
//   triggers    ON_COOLDOWN_READY, ON_HEAVY_HIT, ON_CRITICAL_HIT, ON_LOW_HEALTH,
//               ON_PROJECTILE_HIT, ON_PROJECTILE_MISS, ON_LANDING, ON_BOUNCE,
//               ON_BLOCK, ON_DEFLECT, ON_DEFEAT_NEAR, ON_RANDOM_WINDOW
//   components  impulse, radial_impulse, area_hazard, projectile_spawn,
//               projectile_modifier, status, damage_over_time, direct_damage
//   statuses    gravity_scale, restitution, friction, reflect, action_lock
//   projectile  pierce, homing, gravity_scale, speed/damage/knockback multipliers,
//   modifiers   lifetime, on-hit status, tint/trail (visual)
//
// Physics first: effects change velocities (impulses, forces), body material
// (restitution/friction), gravity per body, contact resolution (pass-through /
// elastic reflection), or spawn real bodies. Nothing is teleported and no
// position is set. Direct HP changes exist only as small, capped
// damage-over-time / direct_damage components.
//
// Determinism: all randomness comes from a dedicated seeded stream, triggers are
// evaluated at fixed points of the step, and with no abilities configured this
// module is never created (battles are bit-identical to the ability-free engine).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./events'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.abilities = factory(PBS.events);
  }
})(typeof self !== 'undefined' ? self : this, function (Events) {
  'use strict';

  const EV = Events.EV;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---------------------------------------------------------------- global caps
  // Hard engine limits. Every ability's own `limits` must stay inside these, and
  // every effect parameter must stay inside its ability's limits (validateDef).
  const CAPS = Object.freeze({
    cooldown_min: 3,          // s: no ability can fire more often than this
    duration_max: 4,          // s
    speed_max: 1600,          // px/s: any velocity change / spawn speed
    radius_max: 500,          // px: any area of effect
    damage_max: 30,           // HP per activation (all of its effects together)
    instances_max: 4,         // simultaneous live activations / spawned bodies
    spawn_count_max: 4,
    zone_accel_max: 2000,     // px/s^2 force field inside a zone
    homing_max: 2500,         // px/s^2 steering
    dot_tick_max: 5,          // HP per tick
    dot_ticks_max: 6,
    per_fighter_max: 2,       // abilities per fighter
    windup_max: 0.5,          // s: visible wind-up (telegraph) before an ability fires
  });
  // Presentation vocabulary (data/abilities.json `ui`): icon art lives in engine/glyphs.js.
  const ICON_NAMES = Object.freeze(['flame', 'dash', 'bolt', 'burst', 'pierce', 'quake', 'ring', 'crest', 'wind', 'anchor', 'spiral']);
  const TELEGRAPHS = Object.freeze(['none', 'gather', 'aim', 'charge', 'shake', 'ring']);
  // Optional marker drawn around a fighter while a status of the ability is live
  // (reflect statuses always show their ring).
  const OVERLAYS = Object.freeze(['ring']);

  const TRIGGERS = Object.freeze([
    'ON_COOLDOWN_READY', 'ON_HEAVY_HIT', 'ON_CRITICAL_HIT', 'ON_LOW_HEALTH', 'ON_PROJECTILE_HIT', 'ON_PROJECTILE_MISS',
    'ON_LANDING', 'ON_BOUNCE', 'ON_BLOCK', 'ON_DEFLECT', 'ON_DEFEAT_NEAR', 'ON_RANDOM_WINDOW',
  ]);
  // Event-driven triggers: which logged event fires them and which field names the actor.
  const EVENT_TRIGGERS = {
    ON_HEAVY_HIT: { events: [EV.HEAVY_IMPACT], actor: 'attacker' },
    ON_CRITICAL_HIT: { events: [EV.CRITICAL_HIT], actor: 'attacker' },
    ON_LOW_HEALTH: { events: [EV.LOW_HEALTH], actor: 'target' },
    ON_PROJECTILE_HIT: { events: [EV.HIT, EV.CRITICAL_HIT], actor: 'attacker', filter: (e) => e.source === 'projectile' },
    ON_PROJECTILE_MISS: { events: [EV.NEAR_MISS], actor: 'by', filter: (e) => e.kind === 'arrow' },
    ON_BOUNCE: { events: [EV.BOUNCE], actor: 'by' },
    ON_BLOCK: { events: [EV.BLOCK], actor: 'by' },
    ON_DEFLECT: { events: [EV.DEFLECT], actor: 'by' },
  };
  const COMPONENTS = Object.freeze(['impulse', 'radial_impulse', 'area_hazard', 'projectile_spawn', 'projectile_modifier', 'status', 'damage_over_time', 'direct_damage']);
  const STATUS_KINDS = Object.freeze(['gravity_scale', 'restitution', 'friction', 'reflect', 'action_lock']);
  const ORIGINS = Object.freeze(['self', 'self_hub', 'strike_point', 'muzzle', 'landing_point', 'enemy']);
  const DIRECTIONS = Object.freeze(['toward_enemy', 'lead_enemy', 'away_from_enemy', 'up', 'facing']);
  const AFFECTS = Object.freeze(['enemy', 'self', 'projectiles', 'enemy_projectiles', 'stuck_projectiles']);

  // ---------------------------------------------------------------- definition validation
  /** @returns {string[]} problems (empty = valid). Used by the engine AND the service registry. */
  function validateDef(d) {
    const errs = [];
    const e = (m) => errs.push(`${d && d.id ? d.id : '?'}: ${m}`);
    const num = (v, lo, hi, name) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) e(`${name} must be a number in [${lo}, ${hi}] (got ${JSON.stringify(v)})`); };
    if (!d || typeof d !== 'object') return ['ability definition must be an object'];
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(d.id || '')) e('id must be snake_case');
    for (const k of ['display_name', 'description']) if (typeof d[k] !== 'string' || !d[k]) e(`${k} is required`);
    if (!Array.isArray(d.allowed_weapons) || !d.allowed_weapons.length) e('allowed_weapons must be a non-empty array');
    if (!d.trigger || !TRIGGERS.includes(d.trigger.type)) e(`trigger.type must be one of ${TRIGGERS.join(', ')}`);
    num(d.cooldown, CAPS.cooldown_min, 60, 'cooldown');
    num(d.duration, 0, CAPS.duration_max, 'duration');
    if (d.initial_cooldown != null) num(d.initial_cooldown, 0, 30, 'initial_cooldown');
    if (d.windup != null) num(d.windup, 0, CAPS.windup_max, 'windup');
    if (d.ui != null) {
      const U = d.ui;
      if (typeof U !== 'object') e('ui must be an object');
      else {
        if (U.short != null && !/^[A-Z0-9 !.'-]{1,10}$/.test(U.short)) e('ui.short must be 1-10 chars of A-Z 0-9 space ! . \' -');
        if (U.icon != null && !ICON_NAMES.includes(U.icon)) e(`ui.icon must be one of ${ICON_NAMES.join(', ')}`);
        if (U.telegraph != null && !TELEGRAPHS.includes(U.telegraph)) e(`ui.telegraph must be one of ${TELEGRAPHS.join(', ')}`);
      }
    }
    if (d.charges != null && !(Number.isInteger(d.charges) && d.charges >= 1 && d.charges <= 20)) e('charges must be null or an integer 1..20');
    if (d.self_buff != null && typeof d.self_buff !== 'boolean') e('self_buff must be a boolean');
    if (d.visual_effect && d.visual_effect.overlay != null && !OVERLAYS.includes(d.visual_effect.overlay)) e(`visual_effect.overlay must be one of ${OVERLAYS.join(', ')}`);
    const L = d.limits || {};
    num(L.max_speed, 0, CAPS.speed_max, 'limits.max_speed');
    num(L.max_radius, 0, CAPS.radius_max, 'limits.max_radius');
    num(L.max_damage, 0, CAPS.damage_max, 'limits.max_damage');
    num(L.max_instances, 1, CAPS.instances_max, 'limits.max_instances');
    if (!['common', 'uncommon', 'rare', 'epic'].includes(d.rarity)) e('rarity must be common|uncommon|rare|epic');
    const effects = [...(d.physical_effects || []), ...(d.damage_effects || [])];
    if (!Array.isArray(d.physical_effects) || !Array.isArray(d.damage_effects)) e('physical_effects and damage_effects must be arrays');
    if (!effects.length) e('needs at least one effect');
    const ids = new Set();
    for (const [i, f] of effects.entries()) {
      const at = `effect[${i}] (${f && f.component})`;
      if (!f || !COMPONENTS.includes(f.component)) { e(`${at}: unknown component; allowed: ${COMPONENTS.join(', ')}`); continue; }
      if (f.id) ids.add(f.id);
      if (f.speed != null) num(f.speed, 0, L.max_speed || 0, `${at}.speed (<= limits.max_speed)`);
      if (f.radius != null) num(f.radius, 0, L.max_radius || 0, `${at}.radius (<= limits.max_radius)`);
      if (f.falloff_min != null) num(f.falloff_min, 0, 1, `${at}.falloff_min`);
      if (f.origin != null && !ORIGINS.includes(f.origin)) e(`${at}: origin must be one of ${ORIGINS.join(', ')}`);
      if (f.direction != null && !DIRECTIONS.includes(f.direction)) e(`${at}: direction must be one of ${DIRECTIONS.join(', ')}`);
      if (f.affects != null && (!Array.isArray(f.affects) || f.affects.some((a) => !AFFECTS.includes(a)))) e(`${at}: affects must be a subset of ${AFFECTS.join(', ')}`);
      if (f.duration != null) num(f.duration, 0, d.duration, `${at}.duration (<= ability duration)`);
      if (f.component === 'area_hazard') { num(f.lift || 0, 0, CAPS.zone_accel_max, `${at}.lift`); num(f.drag || 0, 0, 20, `${at}.drag`); }
      if (f.component === 'projectile_spawn') { if (!Number.isInteger(f.count) || f.count < 1 || f.count > Math.min(CAPS.spawn_count_max, L.max_instances || 1)) e(`${at}: count must be 1..min(${CAPS.spawn_count_max}, limits.max_instances)`); }
      if (f.component === 'status' && !STATUS_KINDS.includes(f.kind)) e(`${at}: status kind must be one of ${STATUS_KINDS.join(', ')}`);
      if (f.component === 'damage_over_time') {
        num(f.amount, 1, CAPS.dot_tick_max, `${at}.amount`); num(f.ticks, 1, CAPS.dot_ticks_max, `${at}.ticks`); num(f.interval, 0.1, 2, `${at}.interval`);
        if (f.amount * f.ticks > (L.max_damage || 0)) e(`${at}: amount*ticks exceeds limits.max_damage`);
      }
      if (f.component === 'direct_damage') num(f.amount, 1, L.max_damage || 0, `${at}.amount (<= limits.max_damage)`);
      const mods = f.mods;
      if (mods) {
        if (mods.speed_mul != null) num(mods.speed_mul, 0.3, 2, `${at}.mods.speed_mul`);
        if (mods.damage_mul != null) num(mods.damage_mul, 0, 2, `${at}.mods.damage_mul`);
        if (mods.knock_mul != null) num(mods.knock_mul, 0, 3, `${at}.mods.knock_mul`);
        if (mods.homing != null) num(mods.homing, 0, CAPS.homing_max, `${at}.mods.homing`);
        if (mods.pierce != null && !(Number.isInteger(mods.pierce) && mods.pierce >= 0 && mods.pierce <= 3)) e(`${at}: mods.pierce must be an integer 0..3`);
        if (mods.lifetime != null) num(mods.lifetime, 0.2, d.duration || 0.2, `${at}.mods.lifetime (<= ability duration)`);
      }
    }
    for (const f of effects) if (f && f.zone && !ids.has(f.zone)) e(`effect references unknown zone "${f.zone}"`);
    return errs;
  }

  // ---------------------------------------------------------------- runtime
  /**
   * @param {object} api     battle-provided accessors (see battle.js createAbilitySystem call)
   * @param {object} config  { left: [abilityDef...], right: [abilityDef...] }
   */
  function create(api, config) {
    const { state, emit, rng, combatants } = api;
    const slots = [];
    const defs = {};
    for (const c of combatants) {
      const list = (config[c.side] || []);
      if (list.length > CAPS.per_fighter_max) throw new Error(`${c.name}: at most ${CAPS.per_fighter_max} abilities`);
      for (const def of list) {
        const errs = validateDef(def);
        if (errs.length) throw new Error(`invalid ability: ${errs.join('; ')}`);
        if (!def.allowed_weapons.includes(c.name)) throw new Error(`ability ${def.id} is not allowed for ${c.name}`);
        defs[def.id] = def;
        slots.push({
          id: def.id, def, owner: c, cd: def.initial_cooldown != null ? def.initial_cooldown : def.cooldown,
          wait: 0, ready: false, cycle: 0, noticeCycle: -1, charges: def.charges != null ? def.charges : null,
          stats: { triggered: 0, hits: 0, damage: 0, missed: 0, suppressed: 0 },
          // Presentation-facing state (read-only for fx / renderer; derived from the timers above).
          state: 'LOCKED', progress: 0, activeFrac: 0, windupLeft: 0, windupEv: null, lastEnd: -1e9, lastResult: null,
        });
      }
    }
    // Public (read-only for fx / renderer): what is live right now.
    const pub = { defs, slots, instances: [], zones: [], statuses: [] };
    state.abil = pub;
    let uid = 0;
    const pending = []; // event-trigger matches, processed at a fixed point of the frame
    const enemyOf = (c) => c.enemy;
    const now = () => state.simTime;

    // ---- event triggers
    for (const slot of slots) {
      const T = EVENT_TRIGGERS[slot.def.trigger.type];
      if (!T) continue;
      const role = slot.def.trigger.role || 'self';
      for (const type of T.events) {
        api.bus.on(type, (e) => {
          if (T.filter && !T.filter(e)) return;
          const actor = e[T.actor];
          const who = role === 'enemy' ? enemyOf(slot.owner).name : slot.owner.name;
          if (actor !== who) return;
          pending.push({ slot, e });
        });
      }
    }

    // ---- helpers
    const hasStatus = (c, kind) => pub.statuses.find((s) => s.target === c && s.kind === kind && !s.done) || null;
    function originPoint(inst, which) {
      const c = inst.owner;
      switch (which || 'self') {
        case 'self_hub': return api.hubWorld(c);
        case 'strike_point': return api.strikePoint(c);
        case 'muzzle': return api.muzzleWorld(c);
        case 'landing_point': return inst.event && inst.event.pt ? { x: inst.event.pt.x, y: inst.event.pt.y } : { x: c.body.position.x, y: c.body.position.y };
        case 'enemy': return api.hubWorld(enemyOf(c));
        default: return { x: c.body.position.x, y: c.body.position.y };
      }
    }
    function markHit(inst, data) {
      inst.hit = true;
      inst.slot.stats.hits += 1;
      emit(EV.ABILITY_HIT, Object.assign({ ability: inst.slot.id, by: inst.owner.name, target: enemyOf(inst.owner).name, uid: inst.uid, amount: 0, sfx: (inst.slot.def.audio_effect || {}).on_hit }, data));
    }
    function damage(inst, target, amount, pt, via) {
      const room = Math.max(0, inst.slot.def.limits.max_damage - inst.damage);
      const a = Math.min(amount, room);
      if (a <= 0) return 0;
      inst.hit = true; inst.slot.stats.hits += 1;
      const dealt = api.abilityDamage(inst.owner, target, a, pt, { ability: inst.slot.id, via, uid: inst.uid, sfx: (inst.slot.def.audio_effect || {}).on_hit });
      inst.damage += dealt; inst.slot.stats.damage += dealt;
      return dealt;
    }
    /** Cap for physical hits made by this activation's bodies (spawned / modified projectiles). */
    function damageRoom(inst) { return Math.max(0, inst.slot.def.limits.max_damage - inst.damage); }

    function conditionsOk(slot, ev) {
      const C = slot.def.trigger.conditions || {};
      const c = slot.owner, en = enemyOf(c);
      if (C.min_time != null && state.time - state.fightStart < C.min_time) return false;
      const a = api.hubWorld(c), b = api.hubWorld(en), d = Math.hypot(a.x - b.x, a.y - b.y);
      if (C.min_distance != null && d < C.min_distance) return false;
      if (C.max_distance != null && d > C.max_distance) return false;
      if (C.not_stunned && c.stun > 0) return false;
      if (C.self_state === 'grounded' && !api.grounded(c)) return false;
      if (C.self_state === 'airborne' && api.grounded(c)) return false;
      if (C.enemy_state === 'grounded' && !api.grounded(en)) return false;
      if (C.enemy_state === 'airborne' && api.grounded(en)) return false;
      if (C.incoming_projectile) {
        const R = C.incoming_projectile.within || 250;
        const inc = api.projectiles.some((pr) => {
          if (pr.state !== 'flying' || pr.owner === c) return false;
          const p = pr.body.position, v = api.velOf(pr.body), dx = a.x - p.x, dy = a.y - p.y, dd = Math.hypot(dx, dy);
          return dd < R && (v.x * dx + v.y * dy) > 0; // within range and heading toward us
        });
        if (!inc) return false;
      }
      if (ev && C.chance != null && rng.next() >= C.chance) return false;
      return true;
    }

    // ---------------------------------------------------------------- components
    // Each returns an optional live effect: { done, substep?(dt), frame?(hs), end?() }.
    const COMP = {
      /** Velocity change of one body (a real impulse: Δv = J/m). */
      impulse(inst, f) {
        const c = inst.owner, en = enemyOf(c);
        const body = f.target === 'enemy' ? en.body : c.body;
        const p = body.position;
        let dx = 0, dy = -1;
        const t = api.hubWorld(en);
        if (f.direction === 'toward_enemy' || f.direction === 'lead_enemy' || f.direction === 'away_from_enemy') {
          let tx = t.x, ty = t.y;
          if (f.direction === 'lead_enemy') {
            const ev = api.velOf(en.body), T = Math.hypot(t.x - p.x, t.y - p.y) / Math.max(200, f.speed);
            tx += ev.x * T * 0.7; ty += ev.y * T * 0.7;
            // aim a little high to cancel the (reduced) gravity drop during the dash
            ty -= 0.5 * api.g * (f.gravity_comp != null ? f.gravity_comp : 0.25) * T * T;
          }
          dx = tx - p.x; dy = ty - p.y;
          if (f.direction === 'away_from_enemy') { dx = -dx; dy = -dy; }
        } else if (f.direction === 'facing') { dx = Math.cos(body.angle); dy = Math.sin(body.angle); }
        const d = Math.hypot(dx, dy) || 1;
        const sp = Math.min(f.speed, inst.slot.def.limits.max_speed);
        const v = api.velOf(body), keep = f.keep != null ? f.keep : 0.2;
        api.liftOff(f.target === 'enemy' ? en : c, dy / d * sp);
        api.setVel(body, v.x * keep + (dx / d) * sp, v.y * keep + (dy / d) * sp);
        if (f.spin) api.setSpin(body, api.spinOf(body) * 0.3 + (rng.next() < 0.5 ? -1 : 1) * f.spin);
        inst.dir = { x: dx / d, y: dy / d };
        return null;
      },

      /** Radial velocity change around a point, linear falloff; can shake stuck projectiles loose. */
      radial_impulse(inst, f) {
        const c = inst.owner, en = enemyOf(c);
        const o = originPoint(inst, f.origin);
        const R = Math.min(f.radius, inst.slot.def.limits.max_radius), sp = Math.min(f.speed, inst.slot.def.limits.max_speed);
        const up = f.up_bias || 0, affects = f.affects || ['enemy'];
        const push = (body, k, scale) => {
          const p = body.position;
          let dx = p.x - o.x, dy = p.y - o.y; const d = Math.hypot(dx, dy);
          if (d < 1) { dx = 0; dy = -1; } else { dx /= d; dy /= d; }
          dy -= up; const n = Math.hypot(dx, dy) || 1;
          const dv = Math.min(inst.slot.def.limits.max_speed, sp * k * scale);
          const v = api.velOf(body);
          api.setVel(body, v.x + (dx / n) * dv, v.y + (dy / n) * dv);
          return dv;
        };
        const inRange = (p) => {
          const d = Math.hypot(p.x - o.x, p.y - o.y);
          if (d > R) return 0;
          const fm = f.falloff_min != null ? f.falloff_min : 0; // strength at the edge of the radius
          return fm + (1 - fm) * (1 - d / R);
        };
        if (affects.includes('enemy') && en.alive) {
          const k = inRange(api.hubWorld(en));
          if (k > 0 && (!f.ground_only || api.grounded(en))) {
            const dv = push(en.body, k, 1);
            inst.flags.radial_hit = true;
            markHit(inst, { via: 'impulse', dv: Math.round(dv), x: o.x, y: o.y });
          }
        }
        if (affects.includes('self')) { const k = inRange(api.hubWorld(c)); if (k > 0) push(c.body, k, 1); }
        let moved = 0;
        for (const pr of api.projectiles.slice()) {
          const k = inRange(pr.body.position);
          if (k <= 0) continue;
          const ok = (pr.state === 'flying' && (affects.includes('projectiles') || (affects.includes('enemy_projectiles') && pr.owner !== c)))
            || (pr.state === 'loose' && affects.includes('projectiles'));
          if (ok) { push(pr.body, k, f.projectile_scale != null ? f.projectile_scale : 1.5); moved++; }
          else if (pr.state === 'stuck' && affects.includes('stuck_projectiles')) {
            api.unstick(pr); push(pr.body, k, f.projectile_scale != null ? f.projectile_scale : 1.5); moved++;
          }
        }
        inst.moved = (inst.moved || 0) + moved;
        return null;
      },

      /** A fixed zone that exerts a force field (lift / drag) on bodies inside; can carry damage-over-time. */
      area_hazard(inst, f) {
        const o = originPoint(inst, f.origin);
        const z = {
          kind: 'zone', id: f.id || 'zone', inst, x: o.x, y: o.y, r: Math.min(f.radius, inst.slot.def.limits.max_radius),
          until: now() + (f.duration != null ? f.duration : inst.slot.def.duration), lift: f.lift || 0, drag: f.drag || 0,
          affects: f.affects || ['enemy', 'projectiles'], onEnter: [], entered: new Set(), done: false,
          contains(p) { return Math.hypot(p.x - this.x, p.y - this.y) <= this.r; },
          bodies() {
            const out = [], c = inst.owner, en = enemyOf(c);
            if (this.affects.includes('enemy') && en.alive) out.push({ body: en.body, who: en, p: api.hubWorld(en) });
            if (this.affects.includes('self')) out.push({ body: c.body, who: c, p: api.hubWorld(c) });
            if (this.affects.includes('projectiles')) for (const pr of api.projectiles) if (pr.state === 'flying' || pr.state === 'loose') out.push({ body: pr.body, who: null, p: pr.body.position });
            return out;
          },
          substep(dt) {
            if (this.done) return;
            for (const b of this.bodies()) {
              if (!this.contains(b.p)) continue;
              const v = api.velOf(b.body), k = Math.max(0, 1 - this.drag * dt);
              api.setVel(b.body, v.x * k, v.y * k - this.lift * dt); // updraft: an upward force field
            }
          },
          frame() {
            if (this.done) return;
            if (now() >= this.until) { this.end(); return; }
            for (const b of this.bodies()) {
              if (!b.who || this.entered.has(b.who) || !this.contains(b.p)) continue;
              this.entered.add(b.who);
              for (const fn of this.onEnter) fn(b.who, b.p);
            }
          },
          end() { this.done = true; },
        };
        inst.named[z.id] = z;
        pub.zones.push(z);
        return z;
      },

      /** Spawn real projectile bodies from the fighter (e.g. a magic volley). */
      projectile_spawn(inst, f) {
        const c = inst.owner, en = enemyOf(c);
        const m = originPoint(inst, f.origin || 'muzzle'), t = api.hubWorld(en);
        const base = f.aim === 'facing' ? c.body.angle : Math.atan2(t.y - m.y, t.x - m.x);
        const sp = Math.min(f.speed, inst.slot.def.limits.max_speed);
        const spawned = [];
        for (let i = 0; i < f.count; i++) {
          const a = base + (i - (f.count - 1) / 2) * (f.spread || 0) + (rng.next() * 2 - 1) * 0.03;
          const x = m.x + Math.cos(a) * 10, y = m.y + Math.sin(a) * 10;
          if (!api.inArena(x, y, 40)) continue;
          const pr = api.makeProjectile(c, x, y, a, Math.cos(a) * sp, Math.sin(a) * sp);
          attachMods(pr, inst, f.mods || {});
          spawned.push(pr);
        }
        return {
          kind: 'spawn', done: spawned.length === 0,
          frame() { this.done = spawned.every((pr) => pr.state !== 'flying'); },
          end() { this.done = true; },
        };
      },

      /** The owner's next N normally-fired projectiles get modifiers (e.g. piercing). */
      projectile_modifier(inst, f) {
        const eff = {
          kind: 'modifier', inst, left: f.next_shots || 1, mods: f.mods || {}, done: false,
          frame() { if (this.left <= 0 && this.fired.every((pr) => pr.state !== 'flying')) this.done = true; },
          fired: [], end() { this.done = true; },
        };
        return eff;
      },

      /** A timed status on a fighter (gravity scale, material change, reflect, action lock). */
      status(inst, f) {
        const target = f.target === 'enemy' ? enemyOf(inst.owner) : inst.owner;
        const s = {
          kind: f.kind, target, inst, value: f.value, until: now() + (f.duration != null ? f.duration : inst.slot.def.duration),
          speed_mul: f.speed_mul, done: false, saved: null,
          substep(dt) {
            if (this.done || this.kind !== 'gravity_scale') return;
            const v = api.velOf(this.target.body);
            api.setVel(this.target.body, v.x, v.y - api.g * (1 - this.value) * dt); // cancels part of gravity
          },
          frame() { if (!this.done && now() >= this.until) this.end(); },
          end() {
            if (this.done) return;
            this.done = true;
            if (this.saved) Object.assign(this.target.body, this.saved);
          },
        };
        if (f.kind === 'restitution' || f.kind === 'friction') {
          s.saved = { [f.kind]: target.body[f.kind] };
          target.body[f.kind] = f.value;
        }
        if (f.kind === 'action_lock') target.actionLock = Math.max(target.actionLock || 0, s.until - now());
        // A status put on the enemy is the activation connecting (e.g. a weighting hex).
        if (f.target === 'enemy' && target.alive) { const h = api.hubWorld(target); markHit(inst, { via: 'status', x: h.x, y: h.y }); }
        pub.statuses.push(s);
        return s;
      },

      /** Damage over time: on the enemy now, or on whoever enters a zone of this activation. */
      damage_over_time(inst, f) {
        const ticks = [];
        const start = (target, p) => { if (target !== inst.owner) ticks.push({ target, left: f.ticks, next: now() + f.interval, p }); };
        if (f.zone) inst.named[f.zone].onEnter.push(start);
        else start(enemyOf(inst.owner), api.hubWorld(enemyOf(inst.owner)));
        return {
          kind: 'dot', done: false, ticks,
          frame() {
            for (const t of ticks) {
              if (t.left <= 0 || now() < t.next || !t.target.alive) continue;
              t.left -= 1; t.next += f.interval;
              damage(inst, t.target, f.amount, api.hubWorld(t.target), f.via || 'dot');
            }
            // Done when the zone (if any) is over and every started tick train has finished.
            const zoneOver = !f.zone || inst.named[f.zone].done;
            this.done = zoneOver && ticks.every((t) => t.left <= 0 || !t.target.alive);
          },
          end() { this.done = true; },
        };
      },

      /** Small fixed damage, only if a previous effect of this activation connected (e.g. `when: radial_hit`). */
      direct_damage(inst, f) {
        if (f.when && !inst.flags[f.when]) return null;
        const en = enemyOf(inst.owner);
        damage(inst, en, f.amount, api.hubWorld(en), 'direct');
        return null;
      },
    };

    function attachMods(pr, inst, mods) {
      pr.mods = Object.assign({}, mods, { pierce_left: mods.pierce || 0 });
      pr.inst = inst;
      if (mods.speed_mul && mods.speed_mul !== 1) {
        const v = api.velOf(pr.body), s = Math.hypot(v.x, v.y) || 1;
        const target = Math.min(s * mods.speed_mul, inst.slot.def.limits.max_speed || s * mods.speed_mul);
        api.setVel(pr.body, (v.x / s) * target, (v.y / s) * target);
      }
    }

    // ---------------------------------------------------------------- activation
    function activate(slot, ev) {
      const c = slot.owner;
      const inst = { uid: ++uid, slot, owner: c, t0: now(), until: now() + slot.def.duration, hit: false, damage: 0, effects: [], named: {}, flags: {}, event: ev ? ev.e : null, done: false };
      if (ev && ev.e && ev.e.pt) inst.event = ev.e;
      slot.cd = slot.def.cooldown; slot.ready = false; slot.cycle += 1;
      if (slot.charges != null) slot.charges -= 1;
      slot.stats.triggered += 1;
      const o = api.hubWorld(c), en = api.hubWorld(enemyOf(c));
      const dd = Math.hypot(en.x - o.x, en.y - o.y) || 1;
      emit(EV.ABILITY_TRIGGERED, {
        ability: slot.id, by: c.name, target: enemyOf(c).name, uid: inst.uid, trigger: slot.def.trigger.type,
        x: o.x, y: o.y, dirX: (en.x - o.x) / dd, dirY: (en.y - o.y) / dd, sfx: (slot.def.audio_effect || {}).on_trigger,
      });
      pub.instances.push(inst);
      for (const f of [...slot.def.physical_effects, ...slot.def.damage_effects]) {
        const live = COMP[f.component](inst, f);
        if (live) inst.effects.push(live);
      }
      // A zone that exists now can already contain the enemy (e.g. a burst at close range).
      for (const z of inst.effects) if (z.kind === 'zone') z.frame();
    }

    function tryActivate(slot, ev) {
      const c = slot.owner;
      if (!c.alive || state.phase !== 'fight') return;
      if (slot.windupLeft > 0) return; // already committed, winding up
      if (slot.cd > 0 || slot.wait > 0) {
        if (ev) {
          slot.stats.suppressed += 1;
          if (slot.noticeCycle !== slot.cycle) { slot.noticeCycle = slot.cycle; emit(EV.ABILITY_COOLDOWN, { ability: slot.id, by: c.name, remaining: +slot.cd.toFixed(2) }); }
        }
        return;
      }
      if (slot.charges === 0) return;
      const live = pub.instances.filter((i) => i.slot === slot && !i.done).length;
      if (live >= slot.def.limits.max_instances) return;
      if (!conditionsOk(slot, ev)) return;
      // Wind-up: a short, visible commitment before the effect (the telegraph). The
      // conditions were met now; the ability fires when the wind-up ends, wherever
      // the fighters are by then (so it can still miss).
      const w = slot.def.windup || 0;
      if (w > 0) {
        slot.windupLeft = Math.max(1, Math.round(w * (state.fps || 60))); slot.windupFrames = slot.windupLeft; slot.windupEv = ev; // frames
        const o = originPoint({ owner: c, event: ev ? ev.e : null }, windupOrigin(slot.def));
        emit(EV.ABILITY_WINDUP, { ability: slot.id, by: c.name, duration: w, x: o.x, y: o.y });
        return;
      }
      activate(slot, ev);
    }

    /** Where an ability's telegraph / effects originate: its first effect's origin. */
    function windupOrigin(def) {
      const f = [...def.physical_effects, ...def.damage_effects].find((x) => x.origin);
      return f ? f.origin : 'self_hub';
    }
    pub.originOf = (slot) => originPoint({ owner: slot.owner, event: null }, windupOrigin(slot.def));

    // Seconds of simulation an ended activation stays in the EXPIRED state (display only).
    const EXPIRED_HOLD = 0.4;
    /** Derive each slot's public state from the real timers (called once per step). */
    function refreshStates() {
      for (const s of slots) {
        const c = s.owner;
        const live = pub.instances.find((i) => i.slot === s && !i.done);
        const cdTotal = s.cycle === 0 ? (s.def.initial_cooldown != null ? s.def.initial_cooldown : s.def.cooldown) : s.def.cooldown;
        s.activeFrac = 0;
        if (!c.alive || state.phase !== 'fight' || s.charges === 0) { s.state = 'LOCKED'; s.progress = s.cd > 0 && cdTotal > 0 ? 1 - s.cd / cdTotal : (s.charges === 0 ? 0 : 1); if (state.phase === 'intro') s.progress = 0; }
        else if (s.windupLeft > 0) { s.state = 'WINDUP'; s.progress = 1; s.activeFrac = 1 - s.windupLeft / (s.windupFrames || 1); }
        else if (live) { s.state = 'ACTIVE'; s.progress = cdTotal > 0 ? 1 - s.cd / cdTotal : 1; s.activeFrac = clamp((live.until - now()) / (s.def.duration || 1), 0, 1); }
        else if (now() - s.lastEnd < EXPIRED_HOLD) { s.state = 'EXPIRED'; s.progress = cdTotal > 0 ? 1 - s.cd / cdTotal : 1; }
        else if (s.cd <= 0) { s.state = 'READY'; s.progress = 1; }
        else { s.state = s.cycle === 0 ? 'CHARGING' : 'COOLDOWN'; s.progress = cdTotal > 0 ? clamp(1 - s.cd / cdTotal, 0, 1) : 1; }
      }
    }

    function finish(inst) {
      if (inst.done) return;
      for (const f of inst.effects) if (!f.done && f.end) f.end();
      inst.done = true;
      inst.slot.lastEnd = now(); inst.slot.lastResult = inst.hit ? 'hit' : 'miss';
      // A pure self-buff (e.g. an escape) has nothing to hit, so it never reports a miss.
      if (!inst.hit && !inst.slot.def.self_buff) { inst.slot.stats.missed += 1; emit(EV.ABILITY_MISSED, { ability: inst.slot.id, by: inst.owner.name, uid: inst.uid }); }
      emit(EV.ABILITY_EXPIRED, { ability: inst.slot.id, by: inst.owner.name, uid: inst.uid, hit: inst.hit, damage: inst.damage });
    }

    // ---------------------------------------------------------------- hooks called by battle.js
    /** Once per simulation substep, before Engine.update: continuous forces. */
    function substep(dt) {
      for (const inst of pub.instances) if (!inst.done) for (const f of inst.effects) if (!f.done && f.substep) f.substep(dt);
      for (const pr of api.projectiles) {
        const m = pr.mods;
        if (!m || pr.state !== 'flying') continue;
        if (m.gravity_scale != null && m.gravity_scale !== 1) {
          const v = api.velOf(pr.body);
          api.setVel(pr.body, v.x, v.y - api.g * (1 - m.gravity_scale) * dt);
        }
        if (m.homing) {
          // Steering force toward the enemy, limited to `homing` px/s^2 (it can still miss).
          const tgt = api.hubWorld(pr.owner.enemy), p = pr.body.position, v = api.velOf(pr.body);
          const s = Math.hypot(v.x, v.y) || 1, dx = tgt.x - p.x, dy = tgt.y - p.y, d = Math.hypot(dx, dy) || 1;
          let ax = (dx / d) * s - v.x, ay = (dy / d) * s - v.y;
          const a = Math.hypot(ax, ay), lim = m.homing * dt;
          if (a > lim) { ax *= lim / a; ay *= lim / a; }
          api.setVel(pr.body, v.x + ax, v.y + ay);
        }
        if (m.lifetime != null && now() - pr.born > m.lifetime) api.makeLoose(pr);
      }
    }

    /** Once per video frame of simulation (not during hit-stop): timers and triggers. */
    function update(hs) {
      if (state.phase !== 'fight') { pending.length = 0; for (const s of slots) s.windupLeft = 0; refreshStates(); return; }
      for (const slot of slots) {
        if (slot.cd > 0) {
          slot.cd = Math.max(0, slot.cd - hs);
          if (slot.cd === 0) {
            slot.ready = true;
            slot.wait = rng.next() * (slot.def.trigger.delay_jitter || 0);
            if (slot.charges !== 0) emit(EV.ABILITY_READY, { ability: slot.id, by: slot.owner.name });
          }
        } else if (slot.wait > 0) slot.wait = Math.max(0, slot.wait - hs);
      }
      // Wind-ups that finish this frame fire now (counted in simulated frames).
      for (const slot of slots) {
        if (slot.windupLeft <= 0) continue;
        slot.windupLeft -= 1;
        if (slot.windupLeft === 0) {
          const ev = slot.windupEv; slot.windupEv = null;
          if (slot.owner.alive) activate(slot, ev);
        }
      }
      // Event-driven triggers, in the order the events happened.
      const q = pending.splice(0, pending.length);
      for (const p of q) tryActivate(p.slot, p);
      // State-driven triggers.
      for (const slot of slots) {
        const T = slot.def.trigger;
        if (T.type === 'ON_COOLDOWN_READY') tryActivate(slot, null);
        else if (T.type === 'ON_RANDOM_WINDOW') {
          const w0 = T.from || 0, w1 = T.to || 1e9, t = state.time - state.fightStart;
          if (t >= w0 && t <= w1 && slot.cd <= 0 && rng.next() < (T.rate || 0.2) * hs) tryActivate(slot, { e: null });
        } else if (T.type === 'ON_DEFEAT_NEAR') {
          const who = (T.role || 'self') === 'enemy' ? enemyOf(slot.owner) : slot.owner;
          if (!slot.nearFired && who.hp / who.maxHp <= (T.hp_frac || 0.2)) { slot.nearFired = true; tryActivate(slot, { e: null }); }
        }
      }
      // Advance live effects; end activations.
      for (const inst of pub.instances) {
        if (inst.done) continue;
        for (const f of inst.effects) if (!f.done && f.frame) f.frame(hs);
        if (inst.effects.every((f) => f.done) || now() >= inst.until + 3) finish(inst);
      }
      for (const s of pub.statuses) if (!s.done) s.frame(hs);
      pub.statuses = pub.statuses.filter((s) => !s.done);
      pub.zones = pub.zones.filter((z) => !z.done);
      pub.instances = pub.instances.filter((i) => !i.done);
      refreshStates();
    }

    /** A physical landing (combatant -> floor-like surface after being airborne). */
    function onLanding(c, info) {
      for (const slot of slots) {
        if (slot.owner !== c || slot.def.trigger.type !== 'ON_LANDING') continue;
        const C = slot.def.trigger.conditions || {};
        if (info.speed < (C.min_speed || 0) || info.airTime < (C.min_air_time || 0)) continue;
        pending.push({ slot, e: { type: 'LANDING', pt: info.pt, speed: info.speed } });
      }
    }

    /** A fighter normally fired a projectile: attach pending projectile modifiers. */
    function onProjectileFired(c, pr) {
      for (const inst of pub.instances) {
        if (inst.done || inst.owner !== c) continue;
        for (const f of inst.effects) {
          if (f.kind !== 'modifier' || f.done || f.left <= 0) continue;
          f.left -= 1; f.fired.push(pr);
          attachMods(pr, inst, f.mods);
          return;
        }
      }
    }

    /**
     * Contact rules that must act BEFORE Matter resolves the collision (called from
     * collisionStart, which runs before the resolver in the same update):
     *   pierce  -> the pair becomes a sensor (the projectile passes through a
     *              non-vulnerable part), losing some speed
     *   reflect -> elastic, frictionless bounce (restitution 1) and the projectile
     *              changes owner, so it can now hit its shooter
     * Returns true if the contact is fully handled (not passed to normal combat rules).
     */
    function onPairStart(pair, ra, rb, pa, pb) {
      const projSide = ra.type === 'projectile' ? 0 : rb.type === 'projectile' ? 1 : -1;
      if (projSide < 0) return false;
      const pr = projSide === 0 ? ra.ref : rb.ref, other = projSide === 0 ? rb : ra, otherPart = projSide === 0 ? pb : pa;
      if (other.type !== 'combatant' || pr.state !== 'flying') return false;
      const tgt = other.ref;
      // A projectile that was just reflected keeps passing out of its new owner's body.
      if (pr.reflectedBy && pr.reflectedBy.target === tgt && now() < pr.reflectedBy.until) { pair.isSensor = true; return true; }
      if (tgt === pr.owner) return false;
      // Reflect: an elastic bounce off the reflect field around the fighter. The
      // projectile's velocity is mirrored about the contact normal (exactly what a
      // restitution-1, frictionless collision does), applied as one velocity change,
      // and the pair becomes non-solid for the rest of this contact so the solver
      // doesn't add a second response. It now belongs to the reflector.
      const refl = hasStatus(tgt, 'reflect');
      if (refl) {
        pair.isSensor = true;
        const n0 = pair.collision.normal, v = api.velOf(pr.body), pp = pr.body.position, h = api.hubWorld(tgt);
        // Normal oriented from the reflector toward the projectile.
        let nx = n0.x, ny = n0.y;
        if ((pp.x - h.x) * nx + (pp.y - h.y) * ny < 0) { nx = -nx; ny = -ny; }
        const vn = v.x * nx + v.y * ny;
        if (vn < 0) {
          const k = Math.min(refl.speed_mul || 1, 1.5);
          const rx = (v.x - 2 * vn * nx) * k, ry = (v.y - 2 * vn * ny) * k;
          const s = Math.hypot(rx, ry), cap = Math.min(api.caps.speed_max, refl.inst.slot.def.limits.max_speed);
          api.setVel(pr.body, s > cap ? rx * cap / s : rx, s > cap ? ry * cap / s : ry);
        }
        pr.reflectedBy = { target: tgt, until: now() + 0.2 };
        api.setProjectileOwner(pr, tgt);
        pr.mods = Object.assign({}, pr.mods || {}, { tint: (pr.mods && pr.mods.tint) || refl.inst.slot.def.visual_effect.color, trail: true });
        pr.inst = refl.inst;
        markHit(refl.inst, { via: 'reflect', x: pp.x, y: pp.y });
        return true;
      }
      // Pierce.
      const m = pr.mods;
      if (m && !api.isVulnerable(tgt, otherPart) && (m.pierce_left > 0 || (pr.piercing && pr.piercing.target === tgt && now() < pr.piercing.until))) {
        pair.isSensor = true;
        if (!pr.piercing || pr.piercing.target !== tgt || now() >= pr.piercing.until) {
          m.pierce_left -= 1;
          pr.piercing = { target: tgt, until: now() + 0.25 };
          const v = api.velOf(pr.body), k = 1 - (m.pierce_speed_loss || 0.25);
          api.setVel(pr.body, v.x * k, v.y * k);
          if (pr.inst) markHit(pr.inst, { via: 'pierce', part: otherPart.label, x: pr.body.position.x, y: pr.body.position.y });
        }
        return true;
      }
      return false;
    }

    /** Housekeeping after each substep's contacts: forget expired pass-through windows. */
    function afterSubstep() {
      for (const pr of api.projectiles) {
        if (pr.reflectedBy && now() >= pr.reflectedBy.until) pr.reflectedBy = null;
        if (pr.piercing && now() >= pr.piercing.until) pr.piercing = null;
      }
    }

    /** A projectile from an activation damaged its target through the normal physical damage model. */
    function onProjectileDamage(pr, target, amount, pt) {
      const inst = pr.inst;
      if (!inst || !amount) return;
      inst.damage += amount; inst.slot.stats.damage += amount;
      markHit(inst, { via: 'projectile', amount, x: pt.x, y: pt.y, physical: true });
      if (pr.mods && pr.mods.on_hit_status && inst.slot) {
        COMP.status(inst, Object.assign({ target: 'enemy' }, pr.mods.on_hit_status));
      }
    }
    /** Owner's physical strike landed while an activation that counts strikes is live (e.g. a dash). */
    function onOwnerHit(att, amount, pt) {
      for (const inst of pub.instances) {
        if (inst.done || inst.owner !== att || !inst.slot.def.counts_owner_strikes || inst.strikeCounted) continue;
        inst.strikeCounted = true;
        markHit(inst, { via: 'owner_strike', amount, x: pt.x, y: pt.y, physical: true });
      }
    }

    function damageCap(pr) { return pr.inst ? damageRoom(pr.inst) : null; }
    function isReflecting(c) { return !!hasStatus(c, 'reflect'); }

    function summary() {
      return slots.map((s) => Object.assign({ ability: s.id, owner: s.owner.name }, s.stats));
    }

    return { substep, afterSubstep, update, onLanding, onProjectileFired, onPairStart, onProjectileDamage, onOwnerHit, damageCap, isReflecting, summary, pub };
  }

  return { create, validateDef, CAPS, TRIGGERS, COMPONENTS, STATUS_KINDS, ORIGINS, DIRECTIONS, AFFECTS, ICON_NAMES, TELEGRAPHS, OVERLAYS };
});
