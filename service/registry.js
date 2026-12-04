// Content registry: which scenarios, fighters and arenas the engine supports, and
// exactly which configuration each scenario accepts. Everything a planner (Groq,
// n8n, a human) may choose is declared here; the validator only lets through
// requests that stay inside it, and `resolve()` turns an accepted request into the
// plain {scenario, defs} the physics engine already understands.
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, loadScenario } = require('../engine/scenario');

const REG_DIR = path.join(ROOT, 'registry');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listJson(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f));
}

let cache = null;
function load() {
  if (cache) return cache;
  const scenarios = {}, arenas = {};
  for (const f of listJson(path.join(REG_DIR, 'scenarios'))) { const s = readJson(f); scenarios[s.scenario_id] = s; }
  // Arenas: every entry (obstacles, materials, hazard / pad parameters) must pass the
  // engine's own validator and caps (engine/arena.js), or the registry refuses to load.
  const { validateArena } = require('../engine/arena');
  for (const f of listJson(path.join(REG_DIR, 'arenas'))) {
    const a = readJson(f);
    const errs = validateArena(a);
    if (errs.length) throw new Error(`${path.relative(ROOT, f)}: ${errs.join('; ')}`);
    arenas[a.arena_id] = a;
  }
  for (const s of Object.values(scenarios)) for (const id of s.arenas || []) if (!arenas[id]) throw new Error(`registry scenario ${s.scenario_id}: unknown arena ${id}`);
  const defs = readJson(path.join(ROOT, 'data', 'objects.json'));
  // Ability registry: every definition must pass the engine's own validator.
  const { validateDef } = require('../engine/abilities');
  const abilities = {};
  const abFile = path.join(ROOT, 'data', 'abilities.json');
  for (const a of fs.existsSync(abFile) ? readJson(abFile).abilities : []) {
    const errs = validateDef(a);
    if (errs.length) throw new Error(`data/abilities.json: ${errs.join('; ')}`);
    abilities[a.id] = a;
  }
  cache = { scenarios, arenas, defs, abilities, events: loadEvents(arenas) };
  return cache;
}
/** WS6: timed arena events (registry/events/<id>.json), checked by the engine's own validator. */
function loadEvents(arenas) {
  const { validateEventDef } = require('../engine/arena_events');
  const events = {};
  for (const f of listJson(path.join(REG_DIR, 'events'))) {
    const ev = readJson(f);
    const errs = validateEventDef(ev);
    for (const a of ev.arenas || []) if (!arenas[a]) errs.push(`unknown arena ${a}`);
    if (errs.length) throw new Error(`${path.relative(ROOT, f)}: ${errs.join('; ')}`);
    events[ev.event_id] = ev;
  }
  return events;
}
function reload() { cache = null; return load(); }

/** Public capability listings (what GET /objects, /arenas, /scenarios return). */
function listObjects() {
  const { defs, scenarios } = load();
  const usedAsFighter = new Set(Object.values(scenarios).flatMap((s) => s.fighters));
  const usedAsProjectile = new Set(Object.values(scenarios).flatMap((s) => s.projectiles || []));
  return Object.keys(defs).filter((k) => usedAsFighter.has(k) || usedAsProjectile.has(k)).map((k) => ({
    object_id: k,
    role: usedAsFighter.has(k) ? 'fighter' : 'projectile',
    display_name: defs[k].displayName || k.toUpperCase(),
    weapon_type: defs[k].weapon ? defs[k].weapon.type : null,
    hp: defs[k].hp != null ? defs[k].hp : null,
  }));
}
/**
 * Balance multipliers an arena applies to one scenario's parameters:
 * `balance_by_scenario[scenario_id]` when the arena declares per-matchup balance,
 * otherwise its plain `balance` (applies to every scenario that has those parameters).
 */
function arenaBalance(arena, scenarioId, ruleset) {
  // Season 2 rules change the fight's tempo, so they carry their own per-matchup balance
  // (`balance_by_scenario_s2`, tuned on s2 sweeps). It never falls back to the s1 values.
  if (ruleset === 's2') return (arena.balance_by_scenario_s2 || {})[scenarioId] || {};
  if (arena.balance_by_scenario) return arena.balance_by_scenario[scenarioId] || {};
  return arena.balance || {};
}

/**
 * Season 2 ruleset ('s2'): a global elapsed-time combat tempo, identical for both fighters
 * (engine/battle.js `tempoK`). It never reads HP, damage or who leads: only the fight clock and
 * how long ago ANY damage happened (the neutral lull rule). Values are multipliers on the
 * weapons' own timings, so every weapon keeps its character and its physics.
 *   phases  : boundaries (s of fight time) between opening | escalation | high intensity
 *   ramp    : seconds over which one phase's multipliers blend into the next
 *   k       : [opening, escalation, high] multipliers
 *     hop      melee long-range hop interval and ranged reposition hop interval (decision frequency)
 *     strike   melee close-range strike interval (decision frequency)
 *     range    melee strike range (engagement willingness: commits to a close strike from further out)
 *     pursuit  melee long-range pursuit force (movement commitment)
 *     aim      melee hop aim scatter (movement commitment)
 *     recover  recovery after a landed / heavy hit (attack readiness)
 *     fire     ranged calm-shot wait and draw (attack readiness)
 *     pause    ranged reposition pause length (passive intervals)
 *   lull    : when no damage at all for `after` s, both fighters' multipliers are scaled by lull.k
 *   open    : first-hit timing (first hop / first draw), see battle.js
 *   spawn   : start layout (left fighter's hub fraction; the right one is its mirror)
 * Per-matchup overrides live in the scenario file's `s2` block, per-arena ones in the arena's `s2`.
 */
const S2_DEFAULTS = {
  tempo: {
    phases: [5, 12], ramp: 2, minGap: 0.4,
    k: {
      hop: [1, 0.8, 0.6], strike: [1, 0.85, 0.7], range: [1, 1.15, 1.3], pursuit: [1, 1.6, 2.4],
      aim: [1, 0.9, 0.8], recover: [1, 0.85, 0.7], fire: [1, 0.85, 0.75], pause: [1, 0.7, 0.45],
    },
    lull: { after: 2.5, k: { hop: 0.6, strike: 0.7, pursuit: 2, pause: 0.5, fire: 0.75, range: 1.2 } },
    open: { firstHop: [0.12, 0.3], fireAfter: 0.05, firstDraw: 0.35, airFirstHop: true },
    spawn: { x: 0.32, y: 0.3, jx: 0.02, jy: 0.01 },
  },
  heat: { perSecond: 0.07, from: 10 },
};
const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(a, b) {
  const out = Object.assign({}, a);
  for (const k of Object.keys(b || {})) out[k] = isPlain(b[k]) && isPlain(a && a[k]) ? merge(a[k], b[k]) : JSON.parse(JSON.stringify(b[k]));
  return out;
}

function listArenas() {
  return Object.values(load().arenas).map((a) => ({
    arena_id: a.arena_id, name: a.name, description: a.description, balance: a.balance || {},
    balance_by_scenario: a.balance_by_scenario || {},
  }));
}
function listScenarios() {
  return Object.values(load().scenarios).map((s) => ({
    scenario_id: s.scenario_id, name: s.name, fighters: s.fighters, arenas: s.arenas,
    duration: s.duration, seed: s.seed, parameters: s.parameters,
    abilities: abilityOptions(s),
    max_abilities_per_fighter: maxAbilities(s),
    exhibition_only: s.exhibition_only === true,
  }));
}
function getScenario(id) { return load().scenarios[id] || null; }

// ---------------------------------------------------------------- abilities
const { CAPS: ABILITY_CAPS } = require('../engine/abilities');
const maxAbilities = (spec) => Math.min(ABILITY_CAPS.per_fighter_max, spec.max_abilities_per_fighter != null ? spec.max_abilities_per_fighter : 2);
const fighterSlots = (spec) => ({ fighter_a: spec.fighters[0], fighter_b: spec.fighters[1] });

/** Ability ids each fighter slot of a scenario may use (registered AND compatible with that weapon). */
function abilityOptions(spec) {
  const { abilities, defs } = load();
  const all = Object.values(abilities);
  const slots = fighterSlots(spec);
  const out = {};
  for (const [slot, weapon] of Object.entries(slots)) {
    const enemy = slot === 'fighter_a' ? slots.fighter_b : slots.fighter_a;
    out[slot] = all.filter((a) => a.allowed_weapons.includes(weapon) && usableAgainst(a, enemy, defs)).map((a) => a.id);
  }
  return out;
}

/**
 * Can this ability ever trigger against that opponent? An ability that waits for an
 * incoming enemy projectile (e.g. a reflect window) is never offered against a
 * fighter that fires none, so a planner can't waste a slot on a dead ability.
 */
function usableAgainst(a, enemy, defs) {
  const C = (a.trigger && a.trigger.conditions) || {};
  const ranged = !!(defs[enemy] && defs[enemy].weapon && defs[enemy].weapon.type === 'ranged');
  if (C.incoming_projectile && !ranged) return false;
  return true;
}

/** Public listing: the whole registry, with compatibility and whether each is usable today. */
function listAbilities() {
  const { abilities, scenarios } = load();
  const fighters = new Set(Object.values(scenarios).flatMap((s) => s.fighters));
  return Object.values(abilities).map((a) => ({
    ability_id: a.id, display_name: a.display_name, description: a.description,
    allowed_weapons: a.allowed_weapons,
    available: a.allowed_weapons.some((w) => fighters.has(w)), // false = weapon not registered yet
    trigger: a.trigger.type, cooldown: a.cooldown, duration: a.duration, charges: a.charges != null ? a.charges : null,
    rarity: a.rarity, limits: a.limits,
    components: [...a.physical_effects, ...a.damage_effects].map((f) => f.component),
  }));
}
function getAbility(id) { return load().abilities[id] || null; }

/** Set `obj.a.b.c = v` for path "a.b.c", creating objects on the way. */
function setPath(obj, dotted, v) {
  const keys = dotted.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] = (o[k] && typeof o[k] === 'object') ? o[k] : {};
  o[keys[keys.length - 1]] = v;
}

/**
 * Turn a VALIDATED request into what the physics engine consumes. Starts from the
 * scenario's base file (so defaults = the tuned showcase), swaps in the arena,
 * the time limit and the parameter values via their declared `maps_to` paths.
 * Only paths declared in the registry are ever written.
 */
function resolve(req) {
  const spec = getScenario(req.scenario_id);
  if (!spec) throw new Error(`unknown scenario ${req.scenario_id}`);
  const { scenario, defs } = loadScenario(path.basename(spec.base, '.json'));
  const arena = load().arenas[req.arena];
  const s2 = req.ruleset === 's2';
  const s2Scen = scenario.s2 || {}, s2Arena = arena.s2 || {};
  delete scenario.s2; // Season 2 data only reaches the engine through the fields set below
  // An arena may swap in a Season 2 layout (e.g. a geometry fix) without touching its s1 layout.
  scenario.arena = JSON.parse(JSON.stringify(s2 && s2Arena.arena ? s2Arena.arena : arena.arena));
  scenario.arenaId = req.arena;
  scenario.duration = req.duration;   // paces the fight (escalation); not a time limit:
  scenario.until_ko = true;            // every produced battle is fought until someone reaches 0 HP
  scenario.seed = req.seed;
  if (s2) {
    scenario.ruleset = 's2';
    scenario.tempo = merge(merge(S2_DEFAULTS.tempo, s2Scen.tempo), s2Arena.tempo);
    // Neutral escalation for the faster rules (clock + total hits; registered heat_per_hit still applies).
    scenario.heat = merge(merge(merge(scenario.heat || {}, S2_DEFAULTS.heat), s2Scen.heat), s2Arena.heat);
    if (s2Scen.overrides) scenario.overrides = merge(scenario.overrides || {}, s2Scen.overrides);
  }
  if (req.swap_sides) scenario.swap_sides = true;
  // WS6: plan.arena_event (validated: only in the event's allowed arenas) -> the engine's event config.
  if (req.arena_event) scenario.arena_event = require('../engine/arena_events').forArena(load().events[req.arena_event], req.arena);
  scenario.overrides = JSON.parse(JSON.stringify(scenario.overrides || {}));
  for (const [name, p] of Object.entries(spec.parameters)) {
    const v = req.parameters[name];
    if (v === undefined) continue;
    const target = p.maps_to.startsWith('overrides.') ? scenario.overrides : scenario;
    setPath(target, p.maps_to.replace(/^overrides\./, ''), v);
  }
  // Arena balance: some layouts favour one fighter structurally (e.g. with no
  // central ledge the sword reaches the bow far more easily). An arena may declare
  // multipliers on registered parameters, tuned by seed sweeps and applied after
  // the requested value. They're public in GET /arenas, and the effective values are
  // saved with every job in battle.json. Multipliers are scoped per matchup
  // (`balance_by_scenario`), because the same parameter name (e.g. sword_power) means a
  // different thing against a bow than against a hammer.
  const effective = Object.assign({}, req.parameters);
  for (const [name, factor] of Object.entries(arenaBalance(arena, spec.scenario_id, req.ruleset))) {
    const p = spec.parameters[name];
    if (!p || effective[name] === undefined) continue;
    const v = p.type === 'integer' ? Math.round(effective[name] * factor) : Math.round(effective[name] * factor * 10000) / 10000;
    effective[name] = v;
    const target = p.maps_to.startsWith('overrides.') ? scenario.overrides : scenario;
    setPath(target, p.maps_to.replace(/^overrides\./, ''), v);
  }
  // Abilities: resolved to full registered definitions per side (left = fighter_a).
  const ab = req.abilities || {};
  const pick = (ids) => (ids || []).map((id) => JSON.parse(JSON.stringify(load().abilities[id])));
  scenario.abilities = { left: pick(ab.fighter_a), right: pick(ab.fighter_b) };
  if (!scenario.abilities.left.length && !scenario.abilities.right.length) delete scenario.abilities;
  return { scenario, defs, spec, effective };
}

/** WS6: registered timed arena events (registry/events). */
function listEvents() { return Object.values(load().events); }
function getEvent(id) { return load().events[id] || null; }

module.exports = { REG_DIR, load, reload, listObjects, listArenas, listScenarios, getScenario, listAbilities, getAbility, abilityOptions, maxAbilities, arenaBalance, resolve, listEvents, getEvent };
