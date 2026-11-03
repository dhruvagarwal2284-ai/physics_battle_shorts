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
  // Arena hazards / materials (only in arenas that have them). damage_by already includes
  // hazard damage credited to a fighter (it shows in that fighter's Damage counter);
  // uncredited hazard damage is nobody's and appears only here.
  if (summary.hazards) {
    const H = summary.hazards;
    out.arena_mirrored = H.mirrored;
    out.hazard_damage = { total: H.credited + H.uncredited, credited: H.credited, uncredited: H.uncredited, hits: H.hits, taken_by: H.taken, credited_to: H.credited_to };
    out.hazard_events = events.filter((e) => e.type === 'HAZARD_HIT').length;
    if (H.pad_bounces) out.pad_bounces = H.pad_bounces;
  }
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

/**
 * Thumbnail frame: BEFORE the fight, both fighters at full HP (countdown "1" when there is a
 * countdown; frame 0 with the "WHO WINS?" hook on a cold open). A mid-fight frame would show
 * HP and damage, i.e. who is ahead: a spoiler.
 */
function thumbnailTime(summary, events, fps) {
  const counts = events.filter((e) => e.type === 'COUNTDOWN' && !e.final);
  // Without a countdown (cold open) the first hit can land within 0.3 s, so use frame 0:
  // both fighters at full HP, with the "WHO WINS?" hook.
  const t = counts.length ? counts[counts.length - 1].t + 0.35 : 0;
  return Math.min(t, (summary.frames - 1) / fps);
}

/**
 * Upload metadata. With the event log (every real job) the title, description, hashtags
 * and tags come from service/packaging.js: pre-fight facts only, never anything about how
 * the battle goes or ends. Without it, the registry template.
 */
function buildMetadata({ plan, spec, result, jobId, createdAt, events, startPower, round, publishedTitles, abilityName, arenaName, thumbTime }) {
  const m = spec.metadata || {};
  let title = m.title || spec.name;
  let description = `${m.description || `${spec.name} battle simulation.`}\n\nSeed ${plan.seed} · arena: ${plan.arena}`;
  let tags = m.tags || [];
  let instagramCaption = `${title}\nWho wins? Comment your pick before the fight ends 👇`;
  let localizations = {};
  let packaging = null;
  if (Array.isArray(events)) {
    const { buildPackaging, packagingProblems } = require('./packaging');
    const pkg = buildPackaging({ plan, spec, startPower, round, publishedTitles, abilityName, arenaName });
    const problems = packagingProblems(pkg, pkg.facts, { winner: result.winner });
    packaging = { hashtags: pkg.hashtags, facts: pkg.facts, problems };
    if (!problems.length) ({ title, description, tags, instagram_caption: instagramCaption, localizations } = pkg);
  }
  return {
    job_id: jobId,
    title,
    description,
    tags,
    category_id: '24', // Entertainment (it is a game-style battle, not a science video)
    // Text language of the metadata, and per-language titles/descriptions (set on YouTube right
    // after the upload by the production workflow; see docs/SEO.md).
    default_language: 'en',
    localizations,
    privacy_status: 'private', // uploads always start private; publishing is a manual decision
    made_for_kids: false,
    // Instagram Reel: caption + the cover frame (same pre-fight frame as the thumbnail).
    instagram: { caption: instagramCaption, thumb_offset_ms: thumbTime != null ? Math.round(thumbTime * 1000) : 0, share_to_feed: true },
    planner_title: plan.title || null, // optional suggestion from the planner; not used automatically
    packaging, // pre-fight facts behind the text + gate result (operator only)
    reproduce: { scenario_id: plan.scenario_id, seed: plan.seed, arena: plan.arena, duration: plan.duration, parameters: plan.parameters, abilities: plan.abilities },
    created_at: createdAt,
    result_summary_private: { winner: result.winner, decision: result.decision }, // for the operator; not part of the public text
  };
}

module.exports = { buildResult, buildMetadata, thumbnailTime };
