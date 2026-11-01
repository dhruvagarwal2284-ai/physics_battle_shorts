// Post-simulation battle-quality report (development only; never rendered).
// Built purely from the frame-stamped combat-event log + final summary, so it
// works on any finished battle (CLI pre-pass, tests, balance sweeps).
//
// Besides the plain facts (winner, HP left, hits, damage...), it measures how
// long the outcome stayed uncertain:
//   leadChanges  times the HP lead flipped (with a small hysteresis)
//   decidedAt    fraction of the fight after which the eventual winner was
//                never behind again (0 = decided at the start, 1 = at the end)
//   gapAt        HP-lead of the eventual winner at 25/50/75 % of the fight
//   earlyLeader  who led at 30 % of the fight (did they go on to win?)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).report = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DMG = new Set(['HIT', 'CRITICAL_HIT']);

  function battleReport(summary, events, opts = {}) {
    const [A, B] = summary.combatants;
    const start = opts.fightStart != null ? opts.fightStart : 0;
    const end = summary.koTime != null ? summary.koTime : summary.duration;
    const len = Math.max(1e-6, end - start);
    const hp = { [A.name]: A.maxHp, [B.name]: B.maxHp };
    const timeline = [{ t: start, a: A.maxHp, b: B.maxHp }];
    const hits = events.filter((e) => DMG.has(e.type));
    // HP timeline: weapon hits plus arena hazard damage (HAZARD_HIT, new arenas only).
    for (const e of events.filter((x) => DMG.has(x.type) || x.type === 'HAZARD_HIT')) {
      hp[e.target] = e.hpLeft;
      timeline.push({ t: e.t, a: hp[A.name], b: hp[B.name] });
    }
    const winner = summary.winner, loser = winner === A.name ? B.name : winner === B.name ? A.name : null;
    const lead = (p) => (winner === B.name ? p.b - p.a : p.a - p.b); // winner minus loser
    const at = (frac) => {
      const t = start + len * frac;
      let cur = timeline[0];
      for (const p of timeline) if (p.t <= t) cur = p;
      return cur;
    };

    // Lead changes with hysteresis (a lead must reach `hyst` HP to count).
    const hyst = opts.hysteresis || 6;
    let side = 0, leadChanges = 0;
    for (const p of timeline) {
      const d = p.a - p.b;
      const s = d >= hyst ? 1 : d <= -hyst ? -1 : side;
      if (side !== 0 && s !== side) leadChanges++;
      side = s;
    }
    // Last moment the eventual winner was behind or level.
    let decidedT = start;
    if (winner) for (const p of timeline) if (lead(p) <= 0) decidedT = p.t;
    const early = at(0.3);
    const earlyLeader = early.a === early.b ? null : early.a > early.b ? A.name : B.name;

    const nearMisses = events.filter((e) => e.type === 'NEAR_MISS').length;
    const crits = events.filter((e) => e.type === 'CRITICAL_HIT').length;
    const heavy = events.filter((e) => e.type === 'HEAVY_IMPACT').length;
    const ricochetHits = hits.filter((e) => e.ricochet).length;
    const largest = hits.reduce((m, e) => Math.max(m, e.amount), 0);
    const classes = hits.reduce((m, e) => { m[e.cls || 'normal'] = (m[e.cls || 'normal'] || 0) + 1; return m; }, {});
    // Chains: damaging hits within 1.2 s of the previous one.
    let chains = 0;
    for (let i = 1; i < hits.length; i++) if (hits[i].t - hits[i - 1].t < 1.2 && hits[i].t - hits[i - 1].t > 0.05) chains++;
    const winnerC = summary.combatants.find((c) => c.name === winner);

    return Object.assign({
      seed: summary.seed,
      winner, decision: summary.decision,
      duration: +end.toFixed(1),
      remaining_hp: winnerC ? winnerC.hp : null,
      hits: hits.length,
      hits_by: Object.fromEntries(summary.combatants.map((c) => [c.name, c.hitsLanded])),
      damage_by: Object.fromEntries(summary.combatants.map((c) => [c.name, c.damageDealt])),
      largest_hit: largest,
      critical_hits: crits,
      hit_classes: classes,
      near_misses: nearMisses,
      projectiles: summary.combatants.reduce((s, c) => s + (c.arrowsFired || 0), 0),
      ricochet_hits: ricochetHits,
      sword_escapes: (summary.combatants.find((c) => c.name === 'sword') || {}).escapes || 0,
      sword_trapped_s: (summary.combatants.find((c) => c.name === 'sword') || {}).trappedTime || 0,
      major_events: crits + heavy + ricochetHits + events.filter((e) => e.type === 'LOW_HEALTH').length,
      chained_hits: chains,
      lead_changes: leadChanges,
      decided_at: winner ? +((decidedT - start) / len).toFixed(2) : 1,
      gap_at: [0.25, 0.5, 0.75].map((f) => (winner ? lead(at(f)) : 0)),
      early_leader: earlyLeader,
      early_leader_won: earlyLeader ? earlyLeader === winner : null,
      loser,
    }, hazardFields(events));
  }

  /** Arena hazard damage (only when the battle had any; keeps old reports unchanged). */
  function hazardFields(events) {
    const hz = events.filter((e) => e.type === 'HAZARD_HIT');
    if (!hz.length) return {};
    const sum = (f) => hz.filter(f).reduce((s, e) => s + e.amount, 0);
    return { hazard_damage: { credited: sum((e) => e.credited_to), uncredited: sum((e) => !e.credited_to), hits: hz.length } };
  }

  /** Aggregate a list of reports into distribution stats. */
  function aggregate(reports) {
    const n = reports.length;
    const avg = (f) => reports.reduce((s, r) => s + f(r), 0) / n;
    const med = (f) => { const v = reports.map(f).sort((a, b) => a - b); return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; };
    const wins = reports.reduce((m, r) => { const k = `${r.winner}/${r.decision}`; m[k] = (m[k] || 0) + 1; return m; }, {});
    const withLeader = reports.filter((r) => r.early_leader_won != null);
    return {
      n, wins,
      duration: { min: Math.min(...reports.map((r) => r.duration)), median: med((r) => r.duration), max: Math.max(...reports.map((r) => r.duration)) },
      winner_hp: { median: med((r) => r.remaining_hp || 0), close_le25: reports.filter((r) => r.remaining_hp != null && r.remaining_hp <= 25).length, blowout_ge60: reports.filter((r) => r.remaining_hp >= 60).length },
      hits_avg: +avg((r) => r.hits).toFixed(1),
      lead_changes_avg: +avg((r) => r.lead_changes).toFixed(2),
      decided_at_median: med((r) => r.decided_at),
      decided_late_ge60: reports.filter((r) => r.decided_at >= 0.6).length,
      comeback_rate: withLeader.length ? +(withLeader.filter((r) => !r.early_leader_won).length / withLeader.length).toFixed(2) : null,
      gap_mid_median: med((r) => Math.abs(r.gap_at[1])),
      near_misses_avg: +avg((r) => r.near_misses).toFixed(1),
      crits_avg: +avg((r) => r.critical_hits).toFixed(1),
      chains_avg: +avg((r) => r.chained_hits).toFixed(1),
      ricochet_hits: reports.reduce((s, r) => s + r.ricochet_hits, 0),
      sword_escapes_avg: +avg((r) => r.sword_escapes).toFixed(1),
      sword_trapped_share_avg: +avg((r) => r.sword_trapped_s / Math.max(1, r.duration)).toFixed(2),
    };
  }

  function formatRow(r) {
    const pad = (s, n) => String(s).padEnd(n);
    return `${pad(r.seed, 6)}${pad(`${r.winner || 'draw'}/${r.decision}`, 12)}${pad(r.duration + 's', 8)}${pad('hp ' + r.remaining_hp, 8)}` +
      `${pad('hits ' + r.hits, 9)}${pad('big ' + r.largest_hit, 8)}${pad('crit ' + r.critical_hits, 8)}${pad('near ' + r.near_misses, 9)}` +
      `${pad('arrows ' + r.projectiles, 11)}${pad('major ' + r.major_events, 10)}${pad('leads ' + r.lead_changes, 9)}` +
      `${pad('decided ' + r.decided_at, 14)}${pad('gap ' + r.gap_at.join('/'), 18)}low ${r.sword_trapped_s}s esc ${r.sword_escapes}`;
  }

  return { battleReport, aggregate, formatRow };
});
