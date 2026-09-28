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
    const fx = { particles: [], popups: [], flashes: [], shake: 0, hud: {}, banner: null, last: {} };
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
    bus.on(EV.TIME_UP, () => { fx.banner = { kind: 'time', t0: state.time }; });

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
    }

    return { fx, update, lowHealthFraction: cfg.lowHealth };
  }

  return { createFx, DEFAULTS };
});
