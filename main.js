#!/usr/bin/env node
// Physics Battle Shorts — CLI.
//
//   node main.js generate --scenario sword_vs_bow [--seed N] [--output FILE] [--size 1080x1920|720x1280] [--fps 60]
//   node main.js simulate --scenario sword_vs_bow [--seed N]        (headless run, prints result)
//   node main.js stills   --scenario sword_vs_bow --frames 60,600   (PNG frames for inspection)
//   node main.js list
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, UserError, availableScenarios, loadScenario } = require('./engine/scenario');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UserError(`Unexpected argument: ${a}`);
    const key = a.slice(2);
    const val = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    opts[key] = val;
  }
  return { command, opts };
}

function parseSize(s) {
  const m = /^(\d+)x(\d+)$/.exec(s || '1080x1920');
  if (!m) throw new UserError(`Invalid --size "${s}" (expected e.g. 1080x1920)`);
  const w = +m[1], h = +m[2];
  if (Math.abs(w / h - 9 / 16) > 0.001) throw new UserError(`--size must be 9:16 (got ${s})`);
  return { width: w, height: h };
}

function parseIntOpt(v, name, def) {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new UserError(`--${name} must be a non-negative integer (got ${v})`);
  return n;
}

function headless(scenario, defs, seed, fps) {
  const Matter = require('matter-js');
  const { runHeadless } = require('./engine/battle');
  const objects = require('./engine/objects');
  const { LAYOUT } = require('./engine/layout');
  return runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps });
}

function progressBar(label) {
  let last = -1;
  const tty = process.stdout.isTTY;
  return {
    update(frac) {
      const pct = Math.floor(frac * 100);
      if (pct === last) return;
      last = pct;
      if (tty) process.stdout.write(`\r${label}... ${pct}%   `);
      else if (pct % 10 === 0) process.stdout.write(`${label}... ${pct}%\n`);
    },
    done() { if (tty) process.stdout.write('\n'); },
  };
}

function describe(sm) {
  const [l, r] = sm.combatants;
  const res = sm.winner ? `${sm.winner.toUpperCase()} WINS (${sm.decision === 'ko' ? 'KO' : 'time'})` : 'DRAW';
  return `${res} at ${sm.koTime != null ? sm.koTime.toFixed(1) : '?'}s — ${l.name} ${l.hp}hp vs ${r.name} ${r.hp}hp, ` +
    `${r.arrowsFired != null ? `${sm.combatants.reduce((s, c) => s + c.arrowsFired, 0)} projectiles, ` : ''}` +
    `${(sm.counts.HIT || 0) + (sm.counts.CRITICAL_HIT || 0)} damaging hits (${sm.counts.CRITICAL_HIT || 0} crits), ` +
    `${(sm.counts.DEFLECT || 0) + (sm.counts.BLOCK || 0)} blocks/deflects`;
}

async function cmdGenerate(opts) {
  let id = opts.scenario, scenario, defs, seedDefault, planLoudness = false;
  if (opts.plan && opts.plan !== true) {
    // Headless from a JSON battle plan (the same format POST /generate accepts under "scenario").
    const { validatePlan } = require('./service/validate');
    const registry = require('./service/registry');
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.resolve(opts.plan), 'utf8')); } catch (e) { throw new UserError(`Could not read plan ${opts.plan}: ${e.message}`); }
    const v = validatePlan(raw.plan && !raw.scenario_id ? raw.plan : raw.scenario && !raw.scenario_id ? raw.scenario : raw);
    if (!v.ok) throw new UserError(`Invalid plan:\n${v.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
    ({ scenario, defs } = registry.resolve(v.plan));
    // A job's battle.json carries presentation extras (season tag, crown): keep them so a
    // re-render looks like the original video. Presentation only; the simulation never reads it.
    if (raw.presentation && typeof raw.presentation === 'object') scenario.presentation = raw.presentation;
    id = v.plan.scenario_id; seedDefault = v.plan.seed;
    // A battle.json without render.loudness is a Season 1 job: re-render it with the legacy mix.
    planLoudness = !!(raw.render && raw.render.loudness === true);
  } else {
    if (!id || id === true) throw new UserError('Missing --scenario (see: node main.js list)');
    ({ scenario, defs } = loadScenario(id));
    seedDefault = scenario.seed;
  }
  const ff = require('./video/ffmpeg');
  ff.findFfmpeg(); // fail fast
  ff.findFfprobe();
  const seed = parseIntOpt(opts.seed, 'seed', seedDefault);
  const fps = parseIntOpt(opts.fps, 'fps', 60);
  const { width, height } = parseSize(opts.size);
  const out = path.resolve(opts.output && opts.output !== true ? opts.output : path.join(ROOT, 'output', `${id}.mp4`));
  // --loudness / --no-loudness override; default: off, or the plan's render.loudness with --plan.
  const audioOn = !(opts.audio === 'off' || opts['no-audio'] === true);
  const loudness = audioOn && (opts['no-loudness'] === true ? false : opts.loudness === true || planLoudness);

  console.log(`Scenario: ${scenario.name}   seed: ${seed}   ${width}x${height} @ ${fps}fps`);
  const t0 = Date.now();
  const { produceVideo } = require('./video/produce');
  const bars = {};
  const bar = (p) => bars[p] || (bars[p] = progressBar(p === 'simulating' ? 'Simulating' : p === 'rendering' ? 'Rendering' : 'Validating'));
  let r;
  try {
    r = await produceVideo({
      scenario, defs, seed, fps, width, height, out,
      audio: !(opts.audio === 'off' || opts['no-audio'] === true),
      music: !(opts.music === 'off' || opts['no-music'] === true),
      loudness,
      workers: opts.workers ? parseIntOpt(opts.workers, 'workers') : undefined,
      onPhase: (p, info) => {
        if (p === 'simulated') { bar('simulating').done(); console.log(`Result:   ${describe(info.summary)}`); }
        if (p === 'encoding') bar('rendering').done();
      },
      onProgress: (p, f) => { if (p !== 'encoding') bar(p).update(f); },
    });
  } finally {
    for (const b of Object.values(bars)) b.done();
  }
  if (r.divergence) console.warn(`WARNING: ${r.divergence}`);
  if (!r.ok) {
    for (const p of r.validation.problems) console.error(`ERROR: output check failed: ${p}`);
    console.error(`(invalid output kept at ${r.invalidFile})`);
    return 1;
  }
  const i = r.validation.info;
  console.log(`Video:    ${i.width}x${i.height}  ${i.fps}fps  ${i.codec}  ${i.duration.toFixed(2)}s  ${i.frames} frames` +
    (i.audio ? `  + ${i.audio.codec} audio` : ''));
  if (r.loudness) {
    const L = r.loudness;
    console.log(`Loudness: ${L.input.I} -> ${L.output.I} LUFS, TP ${L.output.TP} dBTP, LRA ${L.output.LRA} LU, ` +
      `${L.normalization_type}${L.limiter ? `, limiter ${L.limiter.ceiling_db} dB` : ''}, ${L.output.clipped_samples} clipped samples`);
  }
  console.log(`Saved:    ${out}`);
  console.log(`Complete. (${((Date.now() - t0) / 1000).toFixed(1)}s, ${r.workers} render workers)`);
  return 0;
}

function cmdSimulate(opts) {
  const { scenario, defs } = loadScenario(opts.scenario);
  const seed = parseIntOpt(opts.seed, 'seed', scenario.seed);
  const fps = parseIntOpt(opts.fps, 'fps', 60);
  const b = headless(scenario, defs, seed, fps);
  const sm = b.summary();
  console.log(describe(sm));
  console.log(JSON.stringify(sm, null, 2));
  return 0;
}

function cmdReport(opts) {
  // Development-only battle-quality report over a range of seeds.
  const { battleReport, aggregate, formatRow } = require('./engine/report');
  const { scenario, defs } = loadScenario(opts.scenario);
  const fps = parseIntOpt(opts.fps, 'fps', 60);
  const from = parseIntOpt(opts.from, 'from', 1);
  const count = parseIntOpt(opts.count, 'count', 12);
  const seeds = opts.seed ? [parseIntOpt(opts.seed, 'seed')] : Array.from({ length: count }, (_, i) => from + i);
  const reports = seeds.map((seed) => {
    const b = headless(scenario, defs, seed, fps);
    return battleReport(b.summary(), b.state.events, { fightStart: b.state.fightStart });
  });
  if (opts.json) { console.log(JSON.stringify({ reports, aggregate: aggregate(reports) }, null, 2)); return 0; }
  for (const r of reports) console.log(formatRow(r));
  console.log(JSON.stringify(aggregate(reports)));
  return 0;
}

async function cmdStills(opts) {
  const { scenario, defs } = loadScenario(opts.scenario);
  const seed = parseIntOpt(opts.seed, 'seed', scenario.seed);
  const fps = parseIntOpt(opts.fps, 'fps', 60);
  const { width, height } = parseSize(opts.size);
  const frames = String(opts.frames || '0').split(',').map((x) => parseIntOpt(x.trim(), 'frames'));
  const outDir = path.resolve(opts.out && opts.out !== true ? opts.out : path.join(ROOT, 'output', 'stills'));
  fs.mkdirSync(outDir, { recursive: true });
  const { captureStills } = require('./video/capture');
  const files = await captureStills({ scenario, defs, seed, fps, width, height }, frames, outDir);
  files.forEach((f) => console.log(f));
  return 0;
}

function cmdList() {
  console.log('Available scenarios:');
  for (const s of availableScenarios()) console.log(`- ${s}`);
  return 0;
}

const USAGE = `Usage:
  node main.js generate --scenario <id> [--seed N] [--output file.mp4] [--size 1080x1920] [--fps 60] [--no-audio] [--no-music] [--loudness|--no-loudness]
  node main.js simulate --scenario <id> [--seed N]
  node main.js report   --scenario <id> [--from 1 --count 12 | --seed N] [--json]
  node main.js stills   --scenario <id> --frames 0,600,1200 [--out dir]
  node main.js list
  node main.js challenge list|run|sweep ...   (see: node main.js challenge)
  node main.js community-pick --date YYYY-MM-DD --scenario <id> --votes-note "..." [...]`;

async function main(argv) {
  // WS8: challenge mode + community pick admin input (scripts/challenge-cli.js; same ERROR/exit-2 rules).
  if (argv[0] === 'challenge') return require('./scripts/challenge-cli').main(argv.slice(1));
  if (argv[0] === 'community-pick') return require('./scripts/challenge-cli').main(['pick', ...argv.slice(1)]);
  const { command, opts } = parseArgs(argv);
  switch (command) {
    case 'generate': return cmdGenerate(opts);
    case 'simulate': return cmdSimulate(opts);
    case 'report': return cmdReport(opts);
    case 'stills': return cmdStills(opts);
    case 'list': return cmdList();
    default:
      console.log(USAGE);
      return command ? 2 : 0;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code || 0),
    (err) => {
      if (err instanceof UserError) {
        console.error(`ERROR: ${err.message}`);
        process.exit(2);
      }
      console.error(err && err.stack ? err.stack : err);
      process.exit(1);
    },
  );
}

module.exports = { main, parseArgs, parseSize };
