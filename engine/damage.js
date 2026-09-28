// Tunable, deterministic damage model.
//
//   impulse        = reducedMass(attacker, target) * impactSpeed
//   impulseFactor  = clamp((impulse / refImpulse) ^ impulseExponent, min, max)
//   damage         = base * impulseFactor * hitMultiplier * (1 - resistance)
//
// Impact speed is the relative velocity of the two contact points along the
// collision normal (includes spin), so faster / heavier hits do more damage.
// refImpulse is the impulse of a "typical" hit, so impulseFactor ~ 1 on average.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).damage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_MODEL = {
    impulseExponent: 0.6,
    minFactor: 0.4,
    maxFactor: 2.2,
    minDamage: 1,
  };

  function reducedMass(m1, m2) {
    if (!isFinite(m2)) return m1;
    return (m1 * m2) / (m1 + m2);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * @param {object} model   DEFAULT_MODEL-shaped parameters
   * @param {object} hit     { base, impactSpeed, attackerMass, targetMass, refImpulse, multiplier, resistance }
   * @returns {{amount:number, raw:number, impulse:number, factor:number}}
   */
  function computeDamage(model, hit) {
    const m = Object.assign({}, DEFAULT_MODEL, model || {});
    const impulse = reducedMass(hit.attackerMass, hit.targetMass) * Math.max(0, hit.impactSpeed);
    const factor = clamp(Math.pow(impulse / hit.refImpulse, m.impulseExponent), m.minFactor, m.maxFactor);
    const raw = hit.base * factor * (hit.multiplier || 1) * (1 - clamp(hit.resistance || 0, 0, 0.95));
    const amount = Math.min(m.maxDamage || Infinity, Math.max(m.minDamage, Math.round(raw)));
    return { amount, raw, impulse, factor };
  }

  return { DEFAULT_MODEL, computeDamage, reducedMass };
});
