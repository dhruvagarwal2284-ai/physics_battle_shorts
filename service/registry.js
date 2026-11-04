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
  cache = { scenarios, arenas, defs, abilities };
  return cache;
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
function arenaBalance(arena, scenarioId) {
  if (arena.balance_by_scenario) return arena.balance_by_scenario[scenarioId] || {};
  return arena.balance || {};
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
  scenario.arena = JSON.parse(JSON.stringify(arena.arena));
  scenario.arenaId = req.arena;
  scenario.duration = req.duration;   // paces the fight (escalation); not a time limit:
  scenario.until_ko = true;            // every produced battle is fought until someone reaches 0 HP
  scenario.seed = req.seed;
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
  for (const [name, factor] of Object.entries(arenaBalance(arena, spec.scenario_id))) {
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

module.exports = { REG_DIR, load, reload, listObjects, listArenas, listScenarios, getScenario, listAbilities, getAbility, abilityOptions, maxAbilities, arenaBalance, resolve };
