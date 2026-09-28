// Scenario + object-data loading (Node side).
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SCENARIO_DIR = path.join(ROOT, 'scenarios');
const DEFS_PATH = path.join(ROOT, 'data', 'objects.json');

class UserError extends Error {}

function availableScenarios() {
  return fs.readdirSync(SCENARIO_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UserError(`Could not read ${path.relative(ROOT, file)}: ${e.message}`);
  }
}

const REQUIRED = ['name', 'left', 'right', 'duration', 'seed', 'timing', 'physics'];

function loadScenario(id) {
  if (!/^[a-z0-9_]+$/i.test(id) || !availableScenarios().includes(id)) {
    const list = availableScenarios().map((s) => `- ${s}`).join('\n');
    throw new UserError(`Unknown scenario: ${id}\nAvailable scenarios:\n${list}`);
  }
  const scenario = readJson(path.join(SCENARIO_DIR, `${id}.json`));
  const missing = REQUIRED.filter((k) => !(k in scenario));
  if (missing.length) throw new UserError(`Scenario ${id} is missing: ${missing.join(', ')}`);
  scenario.id = id;
  const defs = readJson(DEFS_PATH);
  const objects = require('./objects');
  for (const key of ['left', 'right', 'projectile']) {
    const name = scenario[key];
    if (!name) continue;
    if (!defs[name] || !objects[name]) throw new UserError(`Scenario ${id}: unknown object "${name}" (${key})`);
  }
  return { scenario, defs };
}

module.exports = { ROOT, UserError, availableScenarios, loadScenario };
