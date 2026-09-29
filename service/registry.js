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
  for (const f of listJson(path.join(REG_DIR, 'arenas'))) { const a = readJson(f); arenas[a.arena_id] = a; }
  const defs = readJson(path.join(ROOT, 'data', 'objects.json'));
  cache = { scenarios, arenas, defs };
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
function listArenas() {
  return Object.values(load().arenas).map((a) => ({ arena_id: a.arena_id, name: a.name, description: a.description, balance: a.balance || {} }));
}
function listScenarios() {
  return Object.values(load().scenarios).map((s) => ({
    scenario_id: s.scenario_id, name: s.name, fighters: s.fighters, arenas: s.arenas,
    duration: s.duration, seed: s.seed, parameters: s.parameters,
  }));
}
function getScenario(id) { return load().scenarios[id] || null; }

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
  scenario.duration = req.duration;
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
  // saved with every job in battle.json.
  const effective = Object.assign({}, req.parameters);
  for (const [name, factor] of Object.entries(arena.balance || {})) {
    const p = spec.parameters[name];
    if (!p || effective[name] === undefined) continue;
    const v = p.type === 'integer' ? Math.round(effective[name] * factor) : Math.round(effective[name] * factor * 10000) / 10000;
    effective[name] = v;
    const target = p.maps_to.startsWith('overrides.') ? scenario.overrides : scenario;
    setPath(target, p.maps_to.replace(/^overrides\./, ''), v);
  }
  return { scenario, defs, spec, effective };
}

module.exports = { REG_DIR, load, reload, listObjects, listArenas, listScenarios, getScenario, resolve };
