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
  const id = opts.scenario;
  if (!id || id === true) throw new UserError('Missing --scenario (see: node main.js list)');
  const { scenario, defs } = loadScenario(id);
  const ff = require('./video/ffmpeg');
  ff.findFfmpeg(); // fail fast
  ff.findFfprobe();
  const seed = parseIntOpt(opts.seed, 'seed', scenario.seed);
  const fps = parseIntOpt(opts.fps, 'fps', 60);
  const { width, height } = parseSize(opts.size);
  const out = path.resolve(opts.output && opts.output !== true ? opts.output : path.join(ROOT, 'output', `${id}.mp4`));
  fs.mkdirSync(path.dirname(out), { recursive: true });

  console.log(`Scenario: ${scenario.name}   seed: ${seed}   ${width}x${height} @ ${fps}fps`);
  const t0 = Date.now();
  const bar1 = progressBar('Simulating');
  const battle = headless(scenario, defs, seed, fps);
  bar1.update(1); bar1.done();
  const sm = battle.summary();
  const totalFrames = sm.frames + 1; // frame 0 (intro) .. final frame
  console.log(`Result:   ${describe(sm)}`);

  const { captureVideo } = require('./video/capture');
  const bar2 = progressBar('Rendering');
  const tmpOut = path.join(path.dirname(out), `.${path.basename(out, '.mp4')}.partial.mp4`);
  let cap;
  try {
    cap = await captureVideo({
      scenario, defs, seed, fps, width, height, totalFrames, outFile: tmpOut,
      workers: opts.workers ? parseIntOpt(opts.workers, 'workers') : undefined,
      crf: 18, preset: 'medium', onProgress: (f) => bar2.update(f),
    });
  } catch (e) {
    fs.rmSync(tmpOut, { force: true });
    throw e;
  } finally {
    bar2.done();
  }
  // The browser ran its own copy of the simulation: it must agree with Node.
  const bs = cap.browserSummary;
  if (bs && (bs.winner !== sm.winner || bs.frames + 1 < totalFrames - 1 || JSON.stringify(bs.combatants) !== JSON.stringify(sm.combatants))) {
    console.warn('WARNING: browser simulation diverged from the Node pre-pass.');
    console.warn('  node:    ' + JSON.stringify({ frames: sm.frames, winner: sm.winner, c: sm.combatants }));
    console.warn('  browser: ' + JSON.stringify({ frames: bs.frames, winner: bs.winner, c: bs.combatants }));
  }

  const bar3 = progressBar('Validating');
  let finalTmp = tmpOut;
  if (opts.audio !== 'off' && opts['no-audio'] !== true) {
    // Event-synchronised soundtrack, placed by the exact frame of each combat event.
    const audio = require('./video/audio');
    const wav = path.join(path.dirname(out), `.${path.basename(out, '.mp4')}.wav`);
    const withAudio = path.join(path.dirname(out), `.${path.basename(out, '.mp4')}.av.mp4`);
    try {
      audio.writeWav(wav, audio.synthesize(battle.state.events, { fps, duration: totalFrames / fps, seed, bannerDelay: 0.55 }));
      ff.muxAudio(tmpOut, wav, withAudio);
      fs.rmSync(tmpOut, { force: true });
      finalTmp = withAudio;
    } finally {
      fs.rmSync(wav, { force: true });
    }
  }
  const v = ff.validate(finalTmp, { width, height, fps, minDuration: 20, maxDuration: 65, frames: totalFrames, audio: finalTmp !== tmpOut });
  bar3.update(1); bar3.done();
  if (v.problems.length) {
    for (const p of v.problems) console.error(`ERROR: output check failed: ${p}`);
    console.error(`(invalid output kept at ${finalTmp})`);
    return 1;
  }
  fs.renameSync(finalTmp, out);
  const i = v.info;
  console.log(`Video:    ${i.width}x${i.height}  ${i.fps}fps  ${i.codec}  ${i.duration.toFixed(2)}s  ${i.frames} frames` +
    (i.audio ? `  + ${i.audio.codec} audio` : ''));
  console.log(`Saved:    ${out}`);
  console.log(`Complete. (${((Date.now() - t0) / 1000).toFixed(1)}s, ${cap.workers} render workers)`);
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
    return battleReport(b.summary(), b.state.events, { fightStart: scenario.timing.intro });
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
  node main.js generate --scenario <id> [--seed N] [--output file.mp4] [--size 1080x1920] [--fps 60] [--no-audio]
  node main.js simulate --scenario <id> [--seed N]
  node main.js report   --scenario <id> [--from 1 --count 12 | --seed N] [--json]
  node main.js stills   --scenario <id> --frames 0,600,1200 [--out dir]
  node main.js list`;

async function main(argv) {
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
