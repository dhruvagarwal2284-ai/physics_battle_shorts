// Result data + human-facing metadata, both derived ONLY from the finished
// simulation and the registry template. No LLM, no invented claims.
'use strict';

const DMG = new Set(['HIT', 'CRITICAL_HIT']);

function buildResult({ plan, summary, events, jobId, effective }) {
  const hits = events.filter((e) => DMG.has(e.type));
  const by = (name) => summary.combatants.find((c) => c.name === name) || {};
  const out = {
    job_id: jobId,
    scenario_id: plan.scenario_id,
    arena: plan.arena,
    seed: plan.seed,
    winner: summary.winner,
    decision: summary.decision, // "ko" | "time"
    duration: +((summary.koTime != null ? summary.koTime : summary.duration)).toFixed(1),
    video_seconds: +((summary.frames + 1) / 60).toFixed(2),
  };
  for (const c of summary.combatants) out[`${c.name}_hp`] = c.hp;
  Object.assign(out, {
    hits: hits.length,
    damage: summary.combatants.reduce((s, c) => s + c.damageDealt, 0),
    largest_hit: hits.reduce((m, e) => Math.max(m, e.amount), 0),
    critical_hits: hits.filter((e) => e.type === 'CRITICAL_HIT').length,
    projectiles: summary.combatants.reduce((s, c) => s + (c.arrowsFired || 0), 0),
    hits_by: Object.fromEntries(summary.combatants.map((c) => [c.name, c.hitsLanded])),
    damage_by: Object.fromEntries(summary.combatants.map((c) => [c.name, c.damageDealt])),
    deflects: events.filter((e) => e.type === 'DEFLECT' || e.type === 'BLOCK').length,
    parameters: plan.parameters,
    ability_loadout: plan.abilities,
    effective_parameters: effective || plan.parameters,
  });
  if (by('sword').escapes != null) out.sword_escapes = by('sword').escapes;
  // Ability metrics (only when abilities were configured): counted from the simulation's events.
  if (summary.abilities) {
    out.ability_stats = summary.abilities;
    out.ability_events = events.filter((e) => /^ABILITY_(TRIGGERED|HIT)$/.test(e.type)).length;
    // Per fighter: assigned kit, activations, and how each activation ended
    // (an activation is a hit if any of its effects connected, else a miss).
    const per = {};
    for (const c of summary.combatants) per[c.name] = { assigned: [], used: 0, hits: 0, misses: 0 };
    for (const s of summary.abilities) per[s.owner].assigned.push(s.ability);
    const ended = events.filter((e) => e.type === 'ABILITY_EXPIRED');
    for (const e of events.filter((x) => x.type === 'ABILITY_TRIGGERED')) {
      const p = per[e.by];
      p.used += 1;
      const end = ended.find((x) => x.uid === e.uid);
      if (end) { if (end.hit) p.hits += 1; else p.misses += 1; }
    }
    out.abilities = per;
  }
  return out;
}

/** Best frame for a thumbnail: just after the biggest hit (damage number visible), else mid-fight. */
function thumbnailTime(summary, events, fps) {
  const hits = events.filter((e) => DMG.has(e.type));
  if (hits.length) {
    const big = hits.reduce((a, b) => (b.amount > a.amount ? b : a));
    return Math.min(big.t + 0.2, (summary.frames - 1) / fps);
  }
  return summary.frames / fps / 2;
}

function buildMetadata({ plan, spec, result, jobId, createdAt }) {
  const m = spec.metadata || {};
  const title = m.title || `${spec.name} | Physics Battle`;
  const description = `${m.description || `A physics-based ${spec.name} battle.`}\n\nSimulation seed: ${plan.seed} · arena: ${plan.arena}`;
  return {
    job_id: jobId,
    title,
    description,
    tags: m.tags || [],
    category_id: '28', // Science & Technology
    privacy_status: 'private', // uploads always start private; publishing is a manual decision
    made_for_kids: false,
    planner_title: plan.title || null, // optional suggestion from the planner; not used automatically
    reproduce: { scenario_id: plan.scenario_id, seed: plan.seed, arena: plan.arena, duration: plan.duration, parameters: plan.parameters, abilities: plan.abilities },
    created_at: createdAt,
    result_summary_private: { winner: result.winner, decision: result.decision }, // for the operator; not part of the public text
  };
}

module.exports = { buildResult, buildMetadata, thumbnailTime };
