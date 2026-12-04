// Strict validation between any planner (Groq, n8n, a person) and the engine.
//
//   request JSON -> shape check -> type/range check -> scenario rules -> normalized plan
//
// Nothing that fails here ever reaches the physics engine. Every error names the
// exact field, so a caller (n8n) can report it or retry the planner.
'use strict';

const crypto = require('crypto');
const registry = require('./registry');

const SEED_MAX = 4294967295;
const SIZES = { '1080x1920': [1080, 1920], '720x1280': [720, 1280] };
const REQUEST_KEYS = ['scenario', 'render', 'source', 'allow_duplicate'];
const SCENARIO_KEYS = ['scenario_id', 'seed', 'duration', 'arena', 'parameters', 'fighters', 'fighter_a', 'fighter_b', 'abilities', 'title', 'description', 'ruleset', 'swap_sides', 'arena_event', 'challenge'];
// Season 2 plan fields (set by the engine's content planner, never shown to Groq). A default value
// is left OUT of the normalised plan, so every Season 1 plan / battle.json stays byte-identical.
const RULESETS = ['s1', 's2'];
const RENDER_KEYS = ['size', 'fps', 'audio', 'music', 'loudness'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function randomSeed() {
  return crypto.randomInt(1, 2147483647); // app-generated seed (never spend LLM tokens on it)
}

function checkText(errors, path, v, max) {
  if (typeof v !== 'string') return errors.push({ path, message: 'must be a string' });
  const s = v.trim();
  if (!s.length) errors.push({ path, message: 'must not be empty' });
  if (s.length > max) errors.push({ path, message: `must be at most ${max} characters` });
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/.test(s)) errors.push({ path, message: 'contains control characters or angle brackets' });
  if (/https?:\/\/|www\./i.test(s)) errors.push({ path, message: 'must not contain links' });
}

/**
 * Validate the inner battle plan (what Groq produces / what goes under "scenario").
 * @returns {{ok: boolean, errors: {path,message}[], plan?: object}}
 */
function validatePlan(input, { fillSeed = true, prefix = 'scenario' } = {}) {
  const errors = [];
  const err = (p, message) => errors.push({ path: p ? `${prefix}.${p}` : prefix, message });
  if (!isObj(input)) return { ok: false, errors: [{ path: prefix, message: 'must be a JSON object' }] };

  for (const k of Object.keys(input)) if (!SCENARIO_KEYS.includes(k)) err(k, `unsupported field "${k}"`);

  const spec = typeof input.scenario_id === 'string' ? registry.getScenario(input.scenario_id) : null;
  if (typeof input.scenario_id !== 'string') err('scenario_id', 'is required (string)');
  else if (!spec) err('scenario_id', `unknown scenario "${input.scenario_id}"; available: ${registry.listScenarios().map((s) => s.scenario_id).join(', ')}`);
  if (!spec) return { ok: false, errors };

  const plan = { scenario_id: spec.scenario_id };

  // fighters: optional, but if present must be exactly the registered pair.
  if (input.fighters !== undefined) {
    if (!Array.isArray(input.fighters) || input.fighters.some((f) => typeof f !== 'string')) err('fighters', 'must be an array of strings');
    else {
      for (const f of input.fighters) if (!spec.fighters.includes(f)) err('fighters', `unknown fighter "${f}" for ${spec.scenario_id}; allowed: ${spec.fighters.join(', ')}`);
      if (input.fighters.length !== spec.fighters.length || new Set(input.fighters).size !== spec.fighters.length) err('fighters', `must be exactly ${JSON.stringify(spec.fighters)}`);
    }
  }
  plan.fighters = spec.fighters.slice();
  // fighter_a / fighter_b: optional explicit names; must match the scenario's fixed pairing.
  for (const [k, i] of [['fighter_a', 0], ['fighter_b', 1]]) {
    if (input[k] === undefined) continue;
    if (input[k] !== spec.fighters[i]) err(k, `must be "${spec.fighters[i]}" for ${spec.scenario_id} (got ${JSON.stringify(input[k])})`);
  }

  // abilities: { fighter_a: [ids], fighter_b: [ids] }, each id registered AND allowed for that weapon.
  plan.abilities = { fighter_a: [], fighter_b: [] };
  if (input.abilities !== undefined && input.abilities !== null) {
    const opts = registry.abilityOptions(spec), max = registry.maxAbilities(spec);
    if (!isObj(input.abilities)) err('abilities', 'must be an object {fighter_a: [...], fighter_b: [...]}');
    else {
      for (const k of Object.keys(input.abilities)) if (!['fighter_a', 'fighter_b'].includes(k)) err(`abilities.${k}`, 'unsupported key; use fighter_a / fighter_b');
      for (const slot of ['fighter_a', 'fighter_b']) {
        const ids = input.abilities[slot];
        if (ids === undefined || ids === null) continue;
        if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) { err(`abilities.${slot}`, 'must be an array of ability ids'); continue; }
        if (ids.length > max) err(`abilities.${slot}`, `at most ${max} abilities per fighter`);
        if (new Set(ids).size !== ids.length) err(`abilities.${slot}`, 'duplicate ability');
        const weapon = spec.fighters[slot === 'fighter_a' ? 0 : 1];
        for (const id of ids) {
          const a = registry.getAbility(id);
          if (!a) err(`abilities.${slot}`, `unknown ability "${id}"; registered for ${weapon}: ${opts[slot].join(', ') || 'none'}`);
          else if (!a.allowed_weapons.includes(weapon)) err(`abilities.${slot}`, `ability "${id}" is not allowed for ${weapon} (allowed weapons: ${a.allowed_weapons.join(', ')})`);
          else if (!opts[slot].includes(id)) err(`abilities.${slot}`, `ability "${id}" can never trigger in ${spec.scenario_id} (usable for ${weapon} here: ${opts[slot].join(', ') || 'none'})`);
        }
        if (ids.length <= max) plan.abilities[slot] = ids.slice();
      }
    }
  }

  // seed
  if (input.seed === undefined || input.seed === null) {
    if (fillSeed) plan.seed = randomSeed(); else err('seed', 'is required');
  } else if (!Number.isInteger(input.seed) || input.seed < spec.seed.min || input.seed > Math.min(spec.seed.max, SEED_MAX)) {
    err('seed', `must be an integer in [${spec.seed.min}, ${spec.seed.max}] (got ${JSON.stringify(input.seed)})`);
  } else plan.seed = input.seed;

  // arena
  if (input.arena === undefined) plan.arena = spec.default_arena;
  else if (typeof input.arena !== 'string' || !spec.arenas.includes(input.arena)) err('arena', `unknown arena ${JSON.stringify(input.arena)}; allowed: ${spec.arenas.join(', ')}`);
  else plan.arena = input.arena;

  // duration
  const D = spec.duration;
  if (input.duration === undefined) plan.duration = D.default;
  else if (!isNum(input.duration)) err('duration', 'must be a number (seconds)');
  else if (input.duration < D.min || input.duration > D.max) err('duration', `must be between ${D.min} and ${D.max} s (got ${input.duration})`);
  else plan.duration = Math.round(input.duration * 10) / 10;

  // parameters
  plan.parameters = {};
  const params = input.parameters === undefined ? {} : input.parameters;
  if (!isObj(params)) err('parameters', 'must be an object');
  else {
    for (const k of Object.keys(params)) {
      if (!Object.prototype.hasOwnProperty.call(spec.parameters, k)) err(`parameters.${k}`, `unsupported parameter; allowed: ${Object.keys(spec.parameters).join(', ')}`);
    }
    for (const [k, p] of Object.entries(spec.parameters)) {
      const v = Object.prototype.hasOwnProperty.call(params, k) ? params[k] : undefined;
      if (v === undefined || v === null) { plan.parameters[k] = p.default; continue; }
      if (!isNum(v)) { err(`parameters.${k}`, `must be a ${p.type}`); continue; }
      if (p.type === 'integer' && !Number.isInteger(v)) { err(`parameters.${k}`, `must be an integer (got ${v})`); continue; }
      if (v < p.min || v > p.max) { err(`parameters.${k}`, `must be between ${p.min} and ${p.max} (got ${v})`); continue; }
      plan.parameters[k] = p.type === 'integer' ? v : Math.round(v * 10000) / 10000;
    }
  }

  // ruleset: 's1' (default, Season 1 rules) | 's2' (combat tempo + quick first hit; registry.resolve applies it)
  if (input.ruleset !== undefined && input.ruleset !== null) {
    if (typeof input.ruleset !== 'string' || !RULESETS.includes(input.ruleset)) err('ruleset', `must be one of ${RULESETS.join(', ')} (got ${JSON.stringify(input.ruleset)})`);
    else if (input.ruleset !== 's1') plan.ruleset = input.ruleset;
  }
  // swap_sides: fighter_a starts on the RIGHT (the whole start layout mirrored; the HUD follows the fighter)
  if (input.swap_sides !== undefined && input.swap_sides !== null) {
    if (typeof input.swap_sides !== 'boolean') err('swap_sides', `must be true or false (got ${JSON.stringify(input.swap_sides)})`);
    else if (input.swap_sides) plan.swap_sides = true;
  }
  // arena_event (WS6): null (default, no event) | a registered event id (registry/events), only under
  // ruleset s2 (its balance) and only in the arenas that event allows.
  if (input.arena_event !== undefined && input.arena_event !== null) {
    const ev = typeof input.arena_event === 'string' ? registry.getEvent(input.arena_event) : null;
    if (!ev) err('arena_event', `unknown arena event ${JSON.stringify(input.arena_event)}; available: ${registry.listEvents().map((e) => e.event_id).join(', ') || 'none'}`);
    else if (plan.ruleset !== 's2') err('arena_event', `${ev.event_id} needs ruleset "s2"`);
    else if (plan.arena && !ev.arenas.includes(plan.arena)) err('arena_event', `${ev.event_id} is not allowed in arena ${plan.arena}; allowed: ${ev.arenas.join(', ')}`);
    else if (plan.arena) plan.arena_event = ev.event_id;
  }

  // challenge (Season 2 weekly special): the job renders a registered one-weapon challenge
  // (registry/challenges) instead of a battle; scenario_id = the weapon's base matchup.
  if (input.challenge !== undefined && input.challenge !== null) {
    const c = input.challenge;
    let def = null;
    if (!isObj(c) || typeof c.id !== 'string') err('challenge', 'must be an object {id, weapon, date}');
    else {
      try { def = require('./challenge').getChallenge(c.id); } catch (e) { err('challenge.id', String(e.message || e).split('\n')[0]); }
      if (def) {
        const C = require('./challenge');
        if (typeof c.weapon !== 'string' || !def.allowed_weapons.includes(c.weapon)) err('challenge.weapon', `must be one of ${def.allowed_weapons.join(', ')}`);
        else if (C.BASE_SCENARIO[c.weapon] !== spec.scenario_id) err('scenario_id', `must be ${C.BASE_SCENARIO[c.weapon]} (the ${c.weapon}'s base matchup) for a challenge`);
        if (typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) err('challenge.date', 'must be YYYY-MM-DD');
        if (plan.arena && !def.allowed_arenas.includes(plan.arena)) err('arena', `${plan.arena} is not allowed for ${def.challenge_id}; allowed: ${def.allowed_arenas.join(', ')}`);
        const hasAbilities = isObj(input.abilities) && Object.values(input.abilities).some((a) => Array.isArray(a) && a.length);
        if (hasAbilities || plan.arena_event || plan.swap_sides) err('challenge', 'a challenge takes no abilities, arena event or side swap');
        if (!errors.length) plan.challenge = { id: def.challenge_id, weapon: c.weapon, date: c.date };
      }
    }
  }

  // optional human-facing text (never affects the simulation); null = not provided
  if (input.title !== undefined && input.title !== null) { checkText(errors, `${prefix}.title`, input.title, 90); if (typeof input.title === 'string') plan.title = input.title.trim(); }
  if (input.description !== undefined && input.description !== null) { checkText(errors, `${prefix}.description`, input.description, 1000); if (typeof input.description === 'string') plan.description = input.description.trim(); }

  return errors.length ? { ok: false, errors } : { ok: true, errors: [], plan };
}

/** Validate a full POST /generate body: {scenario: {...}, render?: {...}, source?, allow_duplicate?}. */
function validateRequest(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: [{ path: '', message: 'request body must be a JSON object' }] };
  for (const k of Object.keys(body)) if (!REQUEST_KEYS.includes(k)) errors.push({ path: k, message: `unsupported field "${k}"` });
  if (body.scenario === undefined) errors.push({ path: 'scenario', message: 'is required' });
  const p = body.scenario !== undefined ? validatePlan(body.scenario) : { ok: false, errors: [] };
  errors.push(...p.errors);

  // loudness: two-pass normalisation to -14 LUFS / -1 dBTP (Season 2); on for every NEW request.
  // A job's battle.json without it (Season 1) re-renders with the legacy mix.
  const render = { size: '1080x1920', fps: 60, audio: true, music: true, loudness: true };
  if (body.render !== undefined) {
    if (!isObj(body.render)) errors.push({ path: 'render', message: 'must be an object' });
    else {
      for (const k of Object.keys(body.render)) if (!RENDER_KEYS.includes(k)) errors.push({ path: `render.${k}`, message: `unsupported field "${k}"` });
      const r = body.render;
      if (r.size !== undefined) { if (!SIZES[r.size]) errors.push({ path: 'render.size', message: `must be one of ${Object.keys(SIZES).join(', ')}` }); else render.size = r.size; }
      if (r.fps !== undefined) { if (![30, 60].includes(r.fps)) errors.push({ path: 'render.fps', message: 'must be 30 or 60' }); else render.fps = r.fps; }
      if (r.audio !== undefined) { if (typeof r.audio !== 'boolean') errors.push({ path: 'render.audio', message: 'must be true or false' }); else render.audio = r.audio; }
      if (r.music !== undefined) { if (typeof r.music !== 'boolean') errors.push({ path: 'render.music', message: 'must be true or false' }); else render.music = r.music; }
      if (r.loudness !== undefined) { if (typeof r.loudness !== 'boolean') errors.push({ path: 'render.loudness', message: 'must be true or false' }); else render.loudness = r.loudness; }
    }
  }
  let source = 'manual';
  if (body.source !== undefined) {
    if (typeof body.source !== 'string' || !/^[\w.:\/@-]{1,64}$/.test(body.source)) errors.push({ path: 'source', message: 'must be a short identifier ([A-Za-z0-9_.:/@-], max 64)' });
    else source = body.source;
  }
  if (body.allow_duplicate !== undefined && typeof body.allow_duplicate !== 'boolean') errors.push({ path: 'allow_duplicate', message: 'must be true or false' });

  if (errors.length) return { ok: false, errors };
  const [width, height] = SIZES[render.size];
  return { ok: true, errors: [], plan: p.plan, render: Object.assign(render, { width, height }), source, allowDuplicate: body.allow_duplicate === true };
}

module.exports = { validatePlan, validateRequest, randomSeed, SIZES };
