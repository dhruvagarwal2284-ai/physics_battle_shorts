// Combat event bus. The battle (combat logic) emits events; independent
// listeners (fx director, audio, stats) react. Every event is also logged with
// its frame/time so audio can be synthesised in exact sync after the run.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).events = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EV = Object.freeze({
    FIGHT: 'FIGHT',               // intro over, fighters launched
    FIRE: 'FIRE',                 // projectile released
    LUNGE: 'LUNGE',               // melee fighter dashes at the enemy
    HIT: 'HIT',                   // damaging hit
    CRITICAL_HIT: 'CRITICAL_HIT', // damaging hit above the crit impulse threshold
    HEAVY_IMPACT: 'HEAVY_IMPACT', // very hard hit (follows a HIT/CRITICAL_HIT)
    BLOCK: 'BLOCK',               // projectile stopped by a non-vulnerable part
    DEFLECT: 'DEFLECT',           // projectile swatted away by a fast-moving weapon
    CLASH: 'CLASH',               // weapon hits weapon (no damage)
    BOUNCE: 'BOUNCE',             // fighter hits the arena wall hard
    STICK: 'STICK',               // projectile embeds in a wall
    RICOCHET: 'RICOCHET',         // projectile glances off a wall and keeps flying
    ESCAPE: 'ESCAPE',             // a stuck fighter pushed itself free (one physical impulse)
    NEAR_MISS: 'NEAR_MISS',       // real trajectory passed close to the target without hitting
    LOW_HEALTH: 'LOW_HEALTH',     // fighter drops below the low-health threshold
    DEFEATED: 'DEFEATED',         // fighter reaches 0 HP
    TIME_UP: 'TIME_UP',           // time limit reached, decision on HP
  });

  const DAMAGE_EVENTS = [EV.HIT, EV.CRITICAL_HIT];

  /** clock: object with live {frame, time, simTime} fields. */
  function createEventBus(clock) {
    const log = [];
    const subs = Object.create(null);
    function on(type, fn) {
      (subs[type] = subs[type] || []).push(fn);
      return () => { subs[type] = subs[type].filter((f) => f !== fn); };
    }
    function emit(type, data) {
      const e = Object.assign({ type, frame: clock.frame, t: clock.time, simT: clock.simTime }, data);
      log.push(e);
      const list = (subs[type] || []).concat(subs['*'] || []);
      for (const fn of list) fn(e);
      return e;
    }
    return { on, emit, log };
  }

  return { EV, DAMAGE_EVENTS, createEventBus };
});
