// Community pick admin input (Season 2, WS8): an operator enters the viewers' weekly choice as
// data/community_pick/<date>.json, which core's planner reads (service/server.js readCommunityPick).
//
// The file is written ONLY after the same checks the planner runs: service/validate.js validatePlan
// against the registry (scenario, arena, abilities allowed for each weapon) and the exhibition-only rule.
// No comment scraping, no automatic interpretation: a person types the result.
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, UserError } = require('../engine/scenario');

const DIR = path.join(ROOT, 'data', 'community_pick');
const NOTE_MAX = 300;

/** Planned community-pick dates from core's specials (content_plan.js), e.g. ['2026-12-02', ...]. */
function plannedDates() {
  try { return require('./content_plan').specials().filter((s) => s.kind === 'community_pick').map((s) => s.ist.slice(0, 10)); } catch (_) { return []; }
}

const splitIds = (v) => (v == null || v === true || v === '' ? [] : String(v).split(',').map((x) => x.trim()).filter(Boolean));

/**
 * Validate a pick. input: { date, scenario_id, arena?, abilities?: {fighter_a, fighter_b}, allow_new_fighters?, votes_note }
 * @returns {{ok: boolean, errors: {path, message}[], pick?: object}}
 */
function validatePick(input, { planned = plannedDates(), requirePlanned = true } = {}) {
  const errors = [];
  const err = (p, m) => errors.push({ path: `community_pick.${p}`, message: m });
  const i = input || {};
  if (typeof i.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(i.date) || isNaN(Date.parse(i.date))) err('date', 'must be YYYY-MM-DD');
  else if (requirePlanned && planned.length && !planned.includes(i.date)) err('date', `no community pick is planned on ${i.date}; planned: ${planned.join(', ')}`);
  if (typeof i.votes_note !== 'string' || !i.votes_note.trim()) err('votes_note', 'is required (how the vote was counted, e.g. "pinned comment poll, 41 votes, 23 for sword vs bow")');
  else if (i.votes_note.length > NOTE_MAX) err('votes_note', `must be at most ${NOTE_MAX} characters`);
  if (i.allow_new_fighters !== undefined && typeof i.allow_new_fighters !== 'boolean') err('allow_new_fighters', 'must be true or false');
  const { validatePlan } = require('./validate');
  const v = validatePlan({ scenario_id: i.scenario_id, arena: i.arena, abilities: i.abilities || undefined, seed: 1 }, { prefix: 'community_pick' });
  if (!v.ok) errors.push(...v.errors);
  else {
    const spec = require('./registry').getScenario(v.plan.scenario_id);
    if (spec.exhibition_only && i.allow_new_fighters !== true) err('allow_new_fighters', `${spec.scenario_id} uses an exhibition-only fighter; set allow_new_fighters: true to allow it`);
  }
  if (errors.length) return { ok: false, errors };
  const pick = { scenario_id: v.plan.scenario_id };
  if (i.arena) pick.arena = v.plan.arena;
  const ab = v.plan.abilities || {};
  if ((ab.fighter_a || []).length || (ab.fighter_b || []).length) pick.abilities = { fighter_a: ab.fighter_a || [], fighter_b: ab.fighter_b || [] };
  if (i.allow_new_fighters === true) pick.allow_new_fighters = true;
  pick.votes_note = i.votes_note.trim();
  return { ok: true, errors: [], pick };
}

/**
 * Write data/community_pick/<date>.json. Refuses to overwrite unless force. Returns { file, pick }.
 * Throws UserError with every field-named problem.
 */
function writePick(input, { dir = DIR, force = false, dryRun = false, planned, now = new Date() } = {}) {
  const r = validatePick(input, planned ? { planned } : undefined);
  if (!r.ok) throw new UserError(`community pick rejected:\n${r.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
  const file = path.join(dir, `${input.date}.json`);
  if (fs.existsSync(file) && !force) throw new UserError(`${path.relative(ROOT, file)} already exists (use --force to replace it)`);
  const out = Object.assign({}, r.pick, { entered_at: now.toISOString() });
  if (!dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }
  return { file, pick: out };
}

/** CLI options (main.js parseArgs shape) -> pick input. */
function inputFromOpts(opts) {
  const a = splitIds(opts['abilities-a']), b = splitIds(opts['abilities-b']);
  return {
    date: opts.date === true ? '' : opts.date,
    scenario_id: opts.scenario === true ? undefined : opts.scenario,
    arena: opts.arena === true || opts.arena === undefined ? undefined : opts.arena,
    abilities: a.length || b.length ? { fighter_a: a, fighter_b: b } : undefined,
    allow_new_fighters: opts['allow-new-fighters'] === true ? true : undefined,
    votes_note: opts['votes-note'] === true ? '' : opts['votes-note'],
  };
}

module.exports = { DIR, NOTE_MAX, plannedDates, validatePick, writePick, inputFromOpts };
