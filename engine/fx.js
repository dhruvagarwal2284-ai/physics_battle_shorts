// FX director: turns combat events into small, restrained feedback state:
// damage numbers, a tiny impact flash, a few pixel chips, a sprite hit-flash,
// an animated HP bar, and (heavy hits only) a very small shake / hit-stop.
// It never touches physics bodies. It lives inside the battle state and is
// advanced every video frame by battle.step(), so any render worker that
// fast-forwards to frame N sees exactly the same effect state.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./events'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.fx = factory(PBS.events);
  }
})(typeof self !== 'undefined' ? self : this, function (Events) {
  'use strict';

  const EV = Events.EV;

  const DEFAULTS = {
    hitStop: { heavy: 0.05, crit: 0.07, defeat: 0.25 },
    shake: { heavy: 0.5, crit: 0.7, defeat: 1 },
    lowHealth: 0.3,
    popupLife: 0.6,
    critPopupLife: 0.8,
  };

  function createFx(p) {
    const { bus, state, rng, controls } = p;
    const A = p.arena || { x: 0, y: 0, w: 1080, h: 1920 };
    const cfg = Object.assign({}, DEFAULTS, p.config || {});
    const fx = { particles: [], popups: [], flashes: [], shake: 0, hud: {}, banner: null, last: {}, trails: [], tags: [], countdown: null, slotFx: {} };
    bus.on('*', (e) => {
      const who = e.by || e.attacker || e.target || '';
      fx.last[`${e.type}:${who}`] = e.t;
    });
    const byName = (n) => state.combatants.find((c) => c.name === n);
    for (const c of state.combatants) fx.hud[c.name] = { bar: c.hp, flash: 0 };

    /** Square pixel chips (same pixel size as the sprites). */
    function chips(x, y, n, speed, colors, life = 0.35) {
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, Math.PI * 2), s = rng.range(0.4, 1) * speed;
        fx.particles.push({
          x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - speed * 0.25,
          life: life * rng.range(0.7, 1.2), age: 0, color: colors[i % colors.length],
        });
      }
    }
    const flash = (x, y, size, life = 0.07) => fx.flashes.push({ x, y, size, age: 0, life });
    const shake = (a) => { fx.shake = Math.min(1, Math.max(fx.shake, a)); };

    function popup(e) {
      // Place the number just outside the target's HP circle, on the side the hit came from,
      // so it never covers the HP value. Simultaneous numbers stack upward.
      const tgt = byName(e.target);
      let x = e.x, y = e.y - 34;
      if (tgt && p.hubWorld) {
        const h = p.hubWorld(tgt), dx = e.x - h.x, dy = e.y - h.y, d = Math.hypot(dx, dy) || 1;
        const r = tgt.obj.hub.r + 44;
        if (d < r) { x = h.x + (dx / d) * r; y = h.y + (dy / d) * r - 10; }
        // Anything over the circle / its HP bar goes clearly above the bar.
        if (Math.abs(x - h.x) < tgt.obj.hub.r + 50 && y > h.y - tgt.obj.hub.r - 70) y = h.y - tgt.obj.hub.r - 70;
      }
      for (const pp of fx.popups) if (pp.age < 0.3 && Math.abs(pp.x - x) < 90 && Math.abs(pp.y - y) < 60) { y = pp.y - 60; x = pp.x; }
      fx.popups.push({
        x, y, text: `-${e.amount}`, amount: e.amount, crit: !!e.crit, big: !!(e.crit || e.heavy), glance: e.cls === 'glancing',
        size: Math.round(Math.min(84, (e.cls === 'glancing' ? 42 : 50) + e.amount * 1.6)),
        age: 0, life: e.crit ? cfg.critPopupLife : cfg.popupLife,
      });
    }

    function onDamage(e) {
      const tgt = byName(e.target);
      const big = e.crit || e.heavy;
      popup(e);
      fx.hud[tgt.name].flash = 1;
      flash(e.x, e.y, big ? 3 : 2, big ? 0.09 : 0.06);
      chips(e.x, e.y, big ? 8 : 4, big ? 520 : 360, [tgt.color, '#f2f2f0']);
      if (e.crit) { controls.hitStop(cfg.hitStop.crit); shake(cfg.shake.crit); }
      else if (e.heavy) { controls.hitStop(cfg.hitStop.heavy); shake(cfg.shake.heavy); }
    }
    bus.on(EV.HIT, onDamage);
    bus.on(EV.CRITICAL_HIT, onDamage);

    bus.on(EV.DEFLECT, (e) => { flash(e.x, e.y, 2, 0.05); chips(e.x, e.y, 3, 340, ['#f2f2f0', '#e2b04a'], 0.25); });
    bus.on(EV.BLOCK, (e) => { chips(e.x, e.y, 2, 260, ['#f2f2f0'], 0.2); });
    bus.on(EV.CLASH, (e) => { flash(e.x, e.y, 2, 0.05); chips(e.x, e.y, 3, 320, ['#f2f2f0', '#e2b04a'], 0.25); });
    bus.on(EV.DEFEATED, (e) => {
      const loser = byName(e.target);
      controls.hitStop(cfg.hitStop.defeat);
      shake(cfg.shake.defeat);
      flash(e.x, e.y, 5, 0.18);
      chips(e.x, e.y, 16, 700, [loser.color, '#f2f2f0', '#6b6f78'], 0.7);
      // Round-end call sits where the result card will appear (not on top of the fighters).
      fx.popups.push({ x: A.x + A.w / 2, y: A.y + A.h * 0.33, text: 'K.O.', amount: 0, crit: false, big: true, size: 124, age: 0, life: 0.9, still: true });
      fx.banner = { kind: 'ko', t0: state.time };
    });
    bus.on(EV.TIME_UP, () => {
      // Same round-end call as a K.O., so a time-out never looks like the video just stopped.
      fx.popups.push({ x: A.x + A.w / 2, y: A.y + A.h * 0.33, text: 'TIME!', amount: 0, crit: false, big: true, size: 124, age: 0, life: 0.9, still: true });
      fx.banner = { kind: 'time', t0: state.time };
    });

    // ---- cumulative damage counters (bottom stats), driven only by real damage events:
    //   HIT / CRITICAL_HIT            (physical impacts; amount is what the target lost)
    //   ABILITY_HIT with direct: true (burn ticks / direct ability damage)
    // (an ABILITY_HIT from a projectile only re-labels a HIT that was already counted.)
    // Each positive amount adds exactly that much to its fighter's total and spawns a
    // "+N" popup at that fighter's counter; simultaneous popups stagger, never replace.
    fx.dmg = {}; fx.dmgPops = []; fx.dmgBump = {};
    for (const c of state.combatants) { fx.dmg[c.name] = 0; fx.dmgBump[c.name] = 9; }
    function addDamage(who, amount, frame) {
      if (!(amount > 0) || fx.dmg[who] == null) return;
      fx.dmg[who] += amount;
      fx.dmgBump[who] = 0;
      fx.dmgPops.push({ who, amount, age: 0, life: 0.75, frame });
    }
    bus.on(EV.HIT, (e) => addDamage(e.attacker, e.amount, e.frame));
    bus.on(EV.CRITICAL_HIT, (e) => addDamage(e.attacker, e.amount, e.frame));
    bus.on(EV.ABILITY_HIT, (e) => { if (e.direct) addDamage(e.by, e.amount, e.frame); });

    // ---- arena hazards / pads (only emitted in arenas that have them) ----
    // Hazard damage credited to the opponent counts in the opponent's Damage counter
    // exactly like a hit (white "<LABEL> -N" + the counter's "+N"); uncredited hazard damage
    // is nobody's: a smaller grey "<LABEL> -N" at the contact, never in either counter.
    fx.padFx = {};
    bus.on(EV.HAZARD_HIT, (e) => {
      const tgt = byName(e.target);
      popup({ x: e.x, y: e.y, target: e.target, amount: e.amount, crit: false, heavy: false, cls: e.credited_to ? 'normal' : 'glancing' });
      const pp = fx.popups[fx.popups.length - 1];
      pp.text = `${e.label} -${e.amount}`;
      pp.size = e.credited_to ? 48 : 40;
      if (e.credited_to) addDamage(e.credited_to, e.amount, e.frame);
      if (tgt) fx.hud[tgt.name].flash = 1;
      flash(e.x, e.y, 2, 0.06);
      chips(e.x, e.y, 4, 340, [tgt ? tgt.color : '#f2f2f0', e.hazard === 'pendulum' ? '#8c6239' : '#c3cbd4'], 0.3);
    });
    bus.on(EV.PAD_BOUNCE, (e) => { fx.padFx[e.pad] = 0; });

    // ---- abilities: small pixel bursts, a short name tag, trails for dashing bodies / magic bolts.
    const abilDef = (id) => (state.abil && state.abil.defs[id]) || null;
    const shortName = (d) => ((d.ui && d.ui.short) || d.display_name).toUpperCase();
    fx.trails = [];      // {pts:[{x,y}], color, age}
    fx.tags = [];        // {text, sub, x, y, color, age, life, who}
    fx.countdown = null; // {label, age, life, final}
    fx.slotFx = {};      // per ability slot key "<fighter>:<ability>": {ready, fired, miss, hit} ages (from events)
    const slotFx = (by, ability) => (fx.slotFx[`${by}:${ability}`] = fx.slotFx[`${by}:${ability}`] || { ready: 9, fired: 9, miss: 9, hit: 9 });
    const trailFor = new Map();
    bus.on(EV.COUNTDOWN, (e) => { fx.countdown = { label: e.label, age: 0, life: (e.frames || 45) / (state.fps || 60), final: !!e.final }; });
    bus.on(EV.ABILITY_READY, (e) => {
      slotFx(e.by, e.ability).ready = 0;
    });
    bus.on(EV.ABILITY_TRIGGERED, (e) => {
      const d = abilDef(e.ability);
      if (!d) return;
      const V = d.visual_effect || {};
      slotFx(e.by, e.ability).fired = 0;
      chips(e.x, e.y, V.burst || 6, 420, [V.color || '#f2f2f0', V.color2 || '#f2f2f0'], 0.4);
      flash(e.x, e.y, 2, 0.06);
      const c = byName(e.by);
      const h = c && p.hubWorld ? p.hubWorld(c) : { x: e.x, y: e.y };
      // Activation label near the fighter: the registered display name. A spawn
      // ability also says how many bodies it released (from its registered effect).
      const spawn = [...d.physical_effects].find((f) => f.component === 'projectile_spawn');
      fx.tags.push({ text: d.display_name.toUpperCase() + '!', sub: spawn && spawn.count > 1 ? `×${spawn.count}` : '', x: h.x, y: h.y - (c ? c.obj.hub.r : 40) - 120, color: V.color || '#f2f2f0', age: 0, life: 0.9, who: e.by, uid: e.uid, ability: e.ability });
    });
    // Consequence line under the label (event feed): damage an activation caused, or MISS.
    const tagFor = (e) => fx.tags.find((t) => t.uid === e.uid) || null;
    bus.on(EV.ABILITY_HIT, (e) => {
      slotFx(e.by, e.ability).hit = 0;
      const tg = tagFor(e);
      if (tg && e.amount > 0) { tg.dmg = (tg.dmg || 0) + e.amount; tg.sub = `-${tg.dmg}`; tg.life = Math.max(tg.life, tg.age + 0.6); }
      else if (tg && !tg.dmg && e.via === 'impulse') { tg.sub = tg.sub || 'HIT'; }
    });
    bus.on(EV.ABILITY_MISSED, (e) => {
      slotFx(e.by, e.ability).miss = 0;
      const d = abilDef(e.ability);
      const c = byName(e.by);
      if (!d || !c || !c.alive) return;
      const tg = tagFor(e);
      if (tg && tg.age < tg.life) { tg.sub = 'MISS'; tg.missed = true; tg.life = Math.max(tg.life, tg.age + 0.5); return; }
      // Label already gone: a small, dim MISS above the fighter.
      const h = p.hubWorld ? p.hubWorld(c) : { x: 0, y: 0 };
      fx.tags.push({ text: 'MISS', sub: '', small: true, x: h.x, y: h.y - c.obj.hub.r - 120, color: '#9a9ea8', age: 0, life: 0.55, who: e.by });
    });
    bus.on(EV.ABILITY_HIT, (e) => {
      const d = abilDef(e.ability);
      const V = (d && d.visual_effect) || {};
      if (e.direct && e.amount > 0) {
        // Non-impact ability damage (burn ticks etc.): a smaller number in the ability colour.
        const tgt = byName(e.target);
        popup({ x: e.x, y: e.y, target: e.target, amount: e.amount, crit: false, heavy: false, cls: 'normal' });
        const pp = fx.popups[fx.popups.length - 1];
        pp.size = 40; pp.color = V.color;
        if (tgt) fx.hud[tgt.name].flash = 0.6;
        chips(e.x, e.y, 3, 260, [V.color || '#f2f2f0', V.color2 || '#f2f2f0'], 0.3);
      } else if (e.via === 'reflect' || e.via === 'pierce' || e.via === 'impulse') {
        flash(e.x, e.y, 2, 0.05);
        chips(e.x, e.y, 4, 380, [V.color || '#f2f2f0', V.color2 || '#f2f2f0'], 0.3);
      }
    });

    function update(h) {
      for (const pt of fx.particles) {
        pt.age += h;
        pt.x += pt.vx * h; pt.y += pt.vy * h;
        pt.vy += 1400 * h;
        pt.vx *= 0.96;
      }
      fx.particles = fx.particles.filter((pt) => pt.age < pt.life);
      for (const pp of fx.popups) { pp.age += h; if (!pp.still) pp.y -= 70 * h * Math.max(0, 1 - pp.age / pp.life); }
      fx.popups = fx.popups.filter((pp) => pp.age < pp.life);
      for (const f of fx.flashes) f.age += h;
      fx.flashes = fx.flashes.filter((f) => f.age < f.life);
      fx.shake = Math.max(0, fx.shake - h * 6);
      for (const c of state.combatants) {
        const hud = fx.hud[c.name];
        hud.flash = Math.max(0, hud.flash - h * 12);
        hud.bar += (c.hp - hud.bar) * Math.min(1, h * 10);
      }
      // Ability trails: magic/modified projectiles in flight, and a fighter while a
      // "trail" ability is active (dash). Recorded from the simulation each frame.
      if (state.abil) {
        const live = new Set();
        const track = (key, x, y, color) => {
          live.add(key);
          let t = trailFor.get(key);
          if (!t) { t = { pts: [], color, age: 0 }; trailFor.set(key, t); fx.trails.push(t); }
          t.pts.push({ x, y }); if (t.pts.length > 10) t.pts.shift();
          t.color = color; t.fade = 0;
        };
        for (const pr of state.projectiles) if (pr.state === 'flying' && pr.mods && pr.mods.trail) track(pr, pr.body.position.x, pr.body.position.y, pr.mods.tint || '#f2f2f0');
        for (const inst of state.abil.instances) {
          const V = inst.slot.def.visual_effect || {};
          if (V.kind === 'trail' && !inst.done && state.simTime - inst.t0 < inst.slot.def.duration) {
            const b = inst.owner.body;
            track(inst.owner, b.position.x, b.position.y, V.color || '#f2f2f0');
            // Afterimages (sprite ghosts) of the dashing fighter: body pose every 3rd frame.
            const t = trailFor.get(inst.owner);
            t.ghosts = t.ghosts || [];
            if (state.frame % 3 === 0) { t.ghosts.push({ x: b.position.x, y: b.position.y, a: b.angle, c: inst.owner }); if (t.ghosts.length > 2) t.ghosts.shift(); }
          }
        }
        for (const [key, t] of trailFor) if (!live.has(key)) { t.fade += h; if (t.pts.length) t.pts.shift(); if (t.ghosts && t.ghosts.length && state.frame % 3 === 0) t.ghosts.shift(); if (!t.pts.length && !(t.ghosts && t.ghosts.length)) { trailFor.delete(key); t.dead = true; } }
        fx.trails = fx.trails.filter((t) => !t.dead);
      }
      for (const tg of fx.tags) {
        tg.age += h;
        const c = byName(tg.who);
        if (c && p.hubWorld) { const hh = p.hubWorld(c); tg.x = hh.x; tg.y = hh.y - c.obj.hub.r - 120 - 22 * Math.min(1, tg.age / 0.9); }
      }
      fx.tags = fx.tags.filter((tg) => tg.age < tg.life);
      if (fx.countdown) { fx.countdown.age += h; if (fx.countdown.age >= fx.countdown.life + (fx.countdown.final ? 0.35 : 0)) fx.countdown = null; }
      for (const k of Object.keys(fx.slotFx)) { const s = fx.slotFx[k]; s.ready += h; s.fired += h; s.miss += h; s.hit += h; }
      for (const pp of fx.dmgPops) pp.age += h;
      fx.dmgPops = fx.dmgPops.filter((pp) => pp.age < pp.life);
      for (const k of Object.keys(fx.dmgBump)) fx.dmgBump[k] += h;
      for (const k of Object.keys(fx.padFx)) fx.padFx[k] += h;
    }

    return { fx, update, lowHealthFraction: cfg.lowHealth, shortName };
  }

  return { createFx, DEFAULTS };
});
