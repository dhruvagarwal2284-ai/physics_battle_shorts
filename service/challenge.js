// Challenge mode service (Season 2, WS8): registry/challenges/*.json -> a deterministic engine run
// -> output/challenges/<id>/<date>/{plan.json, result.json, video.mp4}.
//
// No opponent AI, no LLM, no network. The weapon comes through the normal plan path
// (service/validate.js validatePlan -> service/registry.js resolve) from a registered base matchup,
// so its fighter data, arena layout and arena balance are exactly what a battle would use; only the
// opponent is swapped for a passive target (engine/challenge.js). Packaging uses pre-fight facts only.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ROOT, UserError } = require('../engine/scenario');
const Challenge = require('../engine/challenge');

const DIR = path.join(ROOT, 'registry', 'challenges');
const OUT_ROOT = path.join(ROOT, 'output', 'challenges');
// Base matchup per weapon (where the weapon's registered data comes from). Left side preferred;
// a weapon only registered on the right (bow) is mirrored onto the left start.
const BASE_SCENARIO = { sword: 'sword_vs_shield', hammer: 'hammer_vs_shield', shield: 'shield_vs_bow', bow: 'shield_vs_bow', flail: 'flail_vs_sword', spear: 'spear_vs_sword' };
const DISPLAY = { sword: 'Sword', hammer: 'Hammer', shield: 'Shield', bow: 'Bow', flail: 'Flail', spear: 'Spear' };

function readJson(f) { return JSON.parse(fs.readFileSync(f, 'utf8')); }

/** All registered challenge definitions (validated; a broken file throws with its field errors). */
function listChallenges() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const def = readJson(path.join(DIR, f));
    const errs = validateDefinition(def);
    if (errs.length) throw new Error(`registry/challenges/${f}: ${errs.join('; ')}`);
    if (`${def.challenge_id}.json` !== f) throw new Error(`registry/challenges/${f}: challenge_id must match the file name`);
    return def;
  });
}

/** Engine validation + registry cross-checks (weapons, arenas, base matchups exist). */
function validateDefinition(def) {
  const errs = Challenge.validateDef(def);
  if (errs.length) return errs;
  const registry = require('./registry');
  const reg = registry.load();
  for (const w of def.allowed_weapons) {
    if (!reg.defs[w] || w === 'arrow') errs.push(`allowed_weapons: unknown weapon ${w}`);
    else if (!BASE_SCENARIO[w] || !registry.getScenario(BASE_SCENARIO[w])) errs.push(`allowed_weapons: no base matchup registered for ${w}`);
  }
  for (const a of def.allowed_arenas) if (!reg.arenas[a]) errs.push(`allowed_arenas: unknown arena ${a}`);
  return errs;
}

function getChallenge(id) {
  const all = listChallenges();
  const def = all.find((d) => d.challenge_id === id);
  if (!def) throw new UserError(`Unknown challenge: ${id}\nAvailable challenges:\n${all.map((d) => `- ${d.challenge_id}`).join('\n')}`);
  return def;
}

const todayIst = (now = Date.now()) => new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
const fill = (s, w, rec) => String(s).replace(/\{WEAPON\}/g, w.toUpperCase()).replace(/\{Weapon\}/g, DISPLAY[w] || w)
  .replace(/\{RECORD\}/g, rec ? rec.value.toFixed(1) : '');

/**
 * Plan for one challenge run (what is fixed BEFORE the fight). Field-named UserErrors for bad overrides.
 * @param {object} def   registry definition
 * @param {object} o     { weapon?, arena?, seed?, date? }
 */
function buildPlan(def, o = {}) {
  const weapon = o.weapon || def.weapon, arena = o.arena || def.arena;
  if (!def.allowed_weapons.includes(weapon)) throw new UserError(`weapon: ${weapon} is not allowed for ${def.challenge_id} (allowed: ${def.allowed_weapons.join(', ')})`);
  if (!def.allowed_arenas.includes(arena)) throw new UserError(`arena: ${arena} is not allowed for ${def.challenge_id} (allowed: ${def.allowed_arenas.join(', ')})`);
  const seed = o.seed != null ? o.seed : def.seed;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new UserError(`seed: must be an integer 0..4294967295 (got ${o.seed})`);
  const date = o.date || todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) throw new UserError(`date: must be YYYY-MM-DD (got ${date})`);
  const rec = def.type === 'ko_time' ? def.records[weapon] : null;
  const f = (x) => fill(x, weapon, rec);
  return {
    kind: 'challenge', challenge_id: def.challenge_id, name: def.name, type: def.type, date,
    objective: f(def.objective), rules: def.rules.map((r) => f(r)),
    weapon, arena, seed, limit_s: def.limit_s, goal: def.goal != null ? def.goal : null,
    target: def.target, hazards: def.hazards || null, record: rec,
    base_scenario: BASE_SCENARIO[weapon], ruleset: def.ruleset || 's1', official: false,
    ui: { header_right: f(def.ui.header_right), hook: f(def.ui.hook) },
    // Pre-fight facts only: the challenge, the weapon, the arena. Never the outcome.
    packaging: {
      title: f(def.packaging && def.packaging.title ? def.packaging.title : `{Weapon} challenge: ${def.name}`),
      description: [f(def.objective), ...def.rules.map((r) => `- ${f(r)}`),
        `Arena: ${arena}. Seed ${seed}. A one-weapon challenge, separate from the official season table.`,
        'The weapon is moved by its game AI plus a physics engine; the target never acts.'].join('\n'),
    },
    definition_hash: sha1(JSON.stringify(def)).slice(0, 12),
  };
}

const SPOILERS = ['challenge complete', 'challenge failed', 'failed', 'fails', 'succeeded', 'made it', 'did it', 'record broken', 'new record', 'real physics', 'unscripted', 'physics battle'];

function sha1(s) { return crypto.createHash('sha1').update(s).digest('hex'); }

/** plan -> {scenario, defs} for the engine (real plan path for the weapon; passive target on the right). */
function resolvePlan(plan) {
  const { validatePlan } = require('./validate');
  const registry = require('./registry');
  const v = validatePlan(Object.assign({ scenario_id: plan.base_scenario, arena: plan.arena, seed: plan.seed }, plan.ruleset === 's2' ? { ruleset: 's2' } : {}), { prefix: 'challenge' });
  if (!v.ok) throw new UserError(`challenge base plan invalid: ${v.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
  const { scenario, defs } = registry.resolve(v.plan);
  const w = plan.weapon, kind = Challenge.TARGET_KINDS[plan.type];
  const fromRight = scenario.right === w && scenario.left !== w;
  // The weapon's effective data = registered data + this matchup's overrides (+ arena balance).
  const deepMerge = (a, b) => { const o = Object.assign({}, a); for (const k of Object.keys(b || {})) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a && typeof a[k] === 'object' ? deepMerge(a[k], b[k]) : b[k]; return o; };
  const wd = JSON.parse(JSON.stringify(deepMerge(defs[w], (scenario.overrides || {})[w])));
  if (fromRight) {
    // Mirror the right-side start onto the left (same pose, reflected).
    if (wd.start) wd.start = Object.assign({}, wd.start, { x: 1 - wd.start.x });
    if (wd.launch) wd.launch = Object.assign({}, wd.launch, { angle: Math.PI - wd.launch.angle, spin: -wd.launch.spin, startAngle: Math.PI - wd.launch.startAngle });
  }
  defs[w] = wd;
  defs[kind] = Challenge.targetDef(kind, plan.target.hp, plan.target.physics);
  scenario.overrides = {};
  scenario.left = w; scenario.right = kind;
  scenario.name = `${DISPLAY[w] || w} challenge: ${plan.name}`;
  scenario.duration = plan.limit_s;     // escalation pacing (the challenge's own clock ends the round)
  scenario.until_ko = true;
  scenario.hard_cap = plan.limit_s + 5; // safety only: the challenge ends at limit_s
  scenario.seed = plan.seed;
  scenario.challenge = { id: plan.challenge_id, type: plan.type, goal: plan.goal, limit_s: plan.limit_s, target: plan.target, hazards: plan.hazards, record: plan.record, ui: plan.ui };
  return { scenario, defs };
}

function headless(scenario, defs, seed) {
  const Matter = require('matter-js');
  const { runHeadless } = require('../engine/battle');
  const objects = require('../engine/objects');
  const { LAYOUT } = require('../engine/layout');
  return runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 });
}

/** Run a plan headlessly. Returns { battle, summary, challenge, hash }. */
function simulate(plan) {
  const { scenario, defs } = resolvePlan(plan);
  const b = headless(scenario, defs, plan.seed);
  const summary = b.summary();
  const hash = sha1(JSON.stringify([summary, b.state.events]));
  return { battle: b, summary, challenge: summary.challenge, hash, scenario, defs };
}

/** Best previous result of this challenge (other dates) from output/challenges/<id>/<date>/result.json. */
function bestRecorded(id, excludeDir, outRoot = OUT_ROOT) {
  const dir = path.join(outRoot, id);
  if (!fs.existsSync(dir)) return null;
  let best = null;
  for (const d of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, d, 'result.json');
    if (excludeDir && path.resolve(path.join(dir, d)) === path.resolve(excludeDir)) continue;
    if (!fs.existsSync(f)) continue;
    let r; try { r = readJson(f); } catch (_) { continue; }
    if (!r || !r.actual || !r.qa || !r.qa.passed) continue;
    const score = scoreOf(r.actual);
    if (!best || score > best.score) best = { score, date: r.plan ? r.plan.date : d, weapon: r.actual.weapon, success: r.actual.success, end_s: r.actual.end_s, progress: r.actual.progress, dir: path.relative(ROOT, path.join(dir, d)) };
  }
  return best;
}
/** Higher = better: success first, then faster (or more progress / longer survival). */
function scoreOf(a) {
  if (a.type === 'survive') return a.success ? 1e6 + (a.weapon_hp || 0) : (a.end_s || 0);
  if (a.success) return 1e6 - (a.end_s || 0);
  return (a.goal ? (a.progress || 0) / a.goal : 0) * 1000;
}

/**
 * QA record: deterministic re-run, the target is a real dynamic body that moved, every point of
 * target damage came from a weapon collision event, and the stated outcome follows from the events.
 */
function qaRecord(plan, run, extra = {}) {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok: !!ok, detail });
  const EV = require('../engine/events').EV;
  const errs = validateDefinition(getChallenge(plan.challenge_id));
  add('definition_valid', !errs.length, errs.join('; ') || 'ok');
  const again = simulate(plan);
  add('deterministic', again.hash === run.hash, `sha1 ${run.hash.slice(0, 12)} vs ${again.hash.slice(0, 12)}`);
  const ch = run.challenge, ev = run.battle.state.events;
  add('target_dynamic', ch.target.dynamic && ch.target.mass > 0, `${ch.target.count} ${ch.target.kind}(s), mass ${ch.target.mass}`);
  add('target_moved', ch.target.moved_px > 1, `max displacement ${ch.target.moved_px} px`);
  const targetNames = new Set(run.battle.state.combatants.filter((c) => c.side === 'right').map((c) => c.name));
  const hits = ev.filter((e) => (e.type === EV.HIT || e.type === EV.CRITICAL_HIT) && targetNames.has(e.target));
  // Any other damage path (arena hazards, abilities) would show up as these events against a target.
  const other = ev.filter((e) => (e.type === EV.HAZARD_HIT || e.type === EV.ABILITY_HIT) && e.amount > 0 && targetNames.has(e.target));
  const taken = run.battle.state.combatants.filter((c) => c.side === 'right').reduce((s, c) => s + c.damageTaken, 0);
  const sum = hits.reduce((s, e) => s + e.amount, 0);
  add('collision_damage_only', !other.length && sum === taken && hits.every((e) => e.source === 'melee' || e.source === 'projectile') && hits.every((e) => e.speed > 0),
    `${hits.length} collision hits = ${sum} dmg, target took ${taken}, non-collision damage events ${other.length}`);
  let expect;
  const endT = ch.end_s;
  if (plan.type === 'damage') expect = sum >= plan.goal && endT <= plan.limit_s;
  else if (plan.type === 'break') expect = ch.broken >= plan.goal && endT <= plan.limit_s;
  else if (plan.type === 'survive') expect = ch.weapon_hp > 0 && endT >= plan.limit_s - 1e-6;
  else expect = ev.some((e) => e.type === EV.DEFEATED && targetNames.has(e.target)) && endT < plan.record.value;
  add('outcome_from_events', expect === ch.success, `success=${ch.success}, recomputed=${expect}`);
  add('ended', ch.status !== 'running' && ch.end_s != null && ch.end_s <= plan.limit_s + 1 / 60 + 1e-9, `${ch.status} at ${ch.end_s} s (limit ${plan.limit_s} s)`);
  const txt = `${plan.packaging.title}\n${plan.packaging.description}`.toLowerCase();
  // Outcome words / overclaims (the rules may say what WOULD complete the challenge; never whether it did).
  const spoil = SPOILERS.filter((w) => txt.includes(w));
  add('packaging_pre_fight_only', !spoil.length, spoil.length ? `contains: ${spoil.join(', ')}` : 'ok');
  for (const [id, v] of Object.entries(extra)) add(id, v.ok, v.detail);
  return { passed: checks.every((c) => c.ok), checks };
}

function outDirFor(plan, outRoot = OUT_ROOT) { return path.join(outRoot, plan.challenge_id, plan.date); }

/**
 * Run + (optionally) render a challenge and write plan.json / result.json / video.mp4.
 * o: { outDir?, video (default true), size {width,height}, audio, workers, onPhase, onProgress, outRoot,
 *      recordDir? (the dated record folder this run stands for, left out of best_recorded; default outDir) }
 * The render's temporary files (.video.partial.mp4 / .video.wav / .video.av.mp4) live in outDir, so callers
 * that may run in parallel (engine jobs) pass their own outDir (service/challenge_job.js).
 */
async function runChallenge(plan, o = {}) {
  const outDir = path.resolve(o.outDir || outDirFor(plan, o.outRoot));
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2));
  const phase = o.onPhase || (() => {});
  phase('simulating');
  const run = simulate(plan);
  phase('simulated', { challenge: run.challenge });
  const extra = {};
  let video = null;
  if (o.video !== false) {
    const { produceVideo } = require('../video/produce');
    const size = o.size || { width: 1080, height: 1920 };
    const out = path.join(outDir, 'video.mp4');
    const r = await produceVideo({
      scenario: run.scenario, defs: run.defs, seed: plan.seed, fps: 60, width: size.width, height: size.height, out,
      audio: o.audio !== false, music: o.audio !== false, loudness: o.audio !== false, workers: o.workers,
      expect: { minDuration: 5, maxDuration: plan.limit_s + 10 },
      onPhase: (p) => { if (p !== 'simulating' && p !== 'simulated') phase(p); }, onProgress: o.onProgress, // the challenge's own pre-pass is reported above
    });
    extra.render_browser_equals_node = { ok: !r.divergence, detail: r.divergence || 'browser summary == Node summary' };
    extra.video_valid = { ok: r.ok, detail: r.ok ? `${r.validation.info.width}x${r.validation.info.height} ${r.validation.info.duration.toFixed(2)} s` : r.validation.problems.join('; ') };
    video = { file: r.ok ? 'video.mp4' : null, ok: r.ok, invalid: r.invalidFile || null, info: r.validation.info || null, loudness: r.loudness ? { I: r.loudness.output.I, TP: r.loudness.output.TP } : null };
  }
  // Overlay layout audit (engine/layout_audit.js), the same frame-by-frame check battle jobs get: objective,
  // counter / bar / clock, numbers, result card and COMPLETE / FAILED against each other, the sprites and the
  // platforms' safe zone. Sustained critical problems fail the challenge's QA.
  if (o.layoutAudit !== false) {
    try {
      const { auditScenario } = require('../engine/layout_audit');
      const au = auditScenario({ scenario: run.scenario, defs: run.defs, seed: plan.seed });
      const flagged = Object.keys(au.counts).filter((k) => !au.critical.some((c) => c.startsWith(k))).map((k) => `${k} ${au.counts[k]}f`);
      extra.overlay_layout = { ok: au.passed, detail: au.passed ? `no critical overlap in ${au.frames} frames${flagged.length ? `; flagged: ${flagged.join(', ')}` : ''}` : au.critical.join('; ') };
    } catch (e) { extra.overlay_layout = { ok: false, detail: `audit error: ${e.message}` }; }
  }
  phase('qa');
  const qa = qaRecord(plan, run, extra);
  const result = {
    challenge_id: plan.challenge_id, date: plan.date, kind: 'challenge', official: false,
    plan: { date: plan.date, weapon: plan.weapon, arena: plan.arena, seed: plan.seed, limit_s: plan.limit_s, goal: plan.goal },
    actual: run.challenge, best_recorded: bestRecorded(plan.challenge_id, o.recordDir || outDir, o.outRoot),
    record: plan.record || null, sim_hash: run.hash, video, qa, generated_at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  return { outDir, result, run };
}

/** Headless success-rate sweep over seeds (no files written). */
function sweep(def, { weapon, arena, from = 1, count = 40, onProgress } = {}) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const plan = buildPlan(def, { weapon, arena, seed: from + i, date: '2000-01-01' });
    const r = simulate(plan);
    rows.push({ seed: plan.seed, success: r.challenge.success, end_s: r.challenge.end_s, progress: r.challenge.progress, hits: r.challenge.hits, weapon_hp: r.challenge.weapon_hp });
    if (onProgress) onProgress((i + 1) / count);
  }
  const ok = rows.filter((r) => r.success).length;
  return { challenge_id: def.challenge_id, weapon: weapon || def.weapon, arena: arena || def.arena, n: rows.length, success: ok, rate: rows.length ? ok / rows.length : 0, rows };
}

module.exports = { DIR, OUT_ROOT, BASE_SCENARIO, SPOILERS, listChallenges, validateDefinition, getChallenge, buildPlan, resolvePlan, simulate, bestRecorded, scoreOf, qaRecord, runChallenge, sweep, outDirFor, todayIst };
