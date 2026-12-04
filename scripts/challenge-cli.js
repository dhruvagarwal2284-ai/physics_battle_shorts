#!/usr/bin/env node
// Challenge mode + community pick CLI (Season 2, WS8). Also reachable as `node main.js challenge ...`
// and `node main.js community-pick ...`.
//
//   node scripts/challenge-cli.js list
//   node scripts/challenge-cli.js run   --challenge <id> [--weapon W] [--arena A] [--seed N] [--date YYYY-MM-DD]
//                                       [--out-dir DIR] [--size 1080x1920|720x1280] [--no-video] [--no-audio] [--workers N]
//   node scripts/challenge-cli.js sweep --challenge <id> [--weapon W] [--arena A] [--from 1] [--count 40] [--json]
//   node scripts/challenge-cli.js pick  --date YYYY-MM-DD --scenario <id> [--arena A] [--abilities-a x,y] [--abilities-b z]
//                                       [--allow-new-fighters] --votes-note "..." [--force] [--dry-run]
// Exit codes: 0 ok, 2 user error (printed as `ERROR: ...`), 1 internal error.
'use strict';

const path = require('path');
const { UserError } = require('../engine/scenario');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UserError(`Unexpected argument: ${a}`);
    const key = a.slice(2);
    const val = rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    opts[key] = val;
  }
  return { command, opts };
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
    done() { if (tty && last >= 0) process.stdout.write('\n'); },
  };
}

const str = (v, name) => {
  if (v === undefined) return undefined;
  if (v === true || v === '') throw new UserError(`--${name} needs a value`);
  return String(v);
};
function int(v, name) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (v === true || !Number.isInteger(n) || n < 0) throw new UserError(`--${name} must be a non-negative integer (got ${v})`);
  return n;
}
function size(v) {
  if (v === undefined) return { width: 1080, height: 1920 };
  const m = /^(\d+)x(\d+)$/.exec(String(v));
  if (!m || Math.abs(+m[1] / +m[2] - 9 / 16) > 0.001) throw new UserError(`--size must be 9:16 like 1080x1920 or 720x1280 (got ${v})`);
  return { width: +m[1], height: +m[2] };
}
function needChallenge(opts) {
  const id = str(opts.challenge, 'challenge');
  if (!id) throw new UserError('Missing --challenge (see: node main.js challenge list)');
  return require('../service/challenge').getChallenge(id);
}

function cmdList() {
  const C = require('../service/challenge');
  console.log('Challenges:');
  for (const d of C.listChallenges()) console.log(`- ${d.challenge_id}  (${d.type}; ${d.weapon} in ${d.arena}; ${d.limit_s} s)  ${d.name}`);
  return 0;
}

async function cmdRun(opts) {
  const C = require('../service/challenge');
  const def = needChallenge(opts);
  const plan = C.buildPlan(def, { weapon: str(opts.weapon, 'weapon'), arena: str(opts.arena, 'arena'), seed: int(opts.seed, 'seed'), date: str(opts.date, 'date') });
  const video = opts['no-video'] !== true;
  if (video) { const ff = require('../video/ffmpeg'); try { ff.findFfmpeg(); ff.findFfprobe(); } catch (e) { throw new UserError(e.message); } }
  console.log(`Challenge: ${plan.challenge_id}   ${plan.weapon} in ${plan.arena}   seed ${plan.seed}   ${plan.date}`);
  console.log(`Objective: ${plan.objective}`);
  const t0 = Date.now();
  const bars = {};
  const bar = (p) => bars[p] || (bars[p] = progressBar(p === 'rendering' ? 'Rendering' : p === 'validating' ? 'Validating' : p));
  let res;
  try {
    res = await C.runChallenge(plan, {
      outDir: opts['out-dir'] && opts['out-dir'] !== true ? path.resolve(opts['out-dir']) : undefined,
      video, size: size(opts.size), audio: opts['no-audio'] !== true, workers: int(opts.workers, 'workers'),
      onPhase: (p, info) => {
        if (p === 'simulated' && info && info.challenge) console.log(`Simulated: ${info.challenge.status.toUpperCase()} at ${info.challenge.end_s} s (progress ${info.challenge.progress}${plan.goal ? ` / ${plan.goal}` : ''})`);
        if (p === 'encoding') bar('rendering').done();
      },
      onProgress: (p, f) => { if (p === 'rendering' || p === 'validating') bar(p).update(f); },
    });
  } finally { for (const b of Object.values(bars)) b.done(); }
  const r = res.result;
  for (const c of r.qa.checks) console.log(`QA ${c.ok ? 'ok  ' : 'FAIL'} ${c.id}: ${c.detail}`);
  if (r.best_recorded) console.log(`Best recorded before: ${r.best_recorded.date} ${r.best_recorded.weapon} ${r.best_recorded.success ? 'complete' : 'failed'} (${r.best_recorded.end_s} s, progress ${r.best_recorded.progress})`);
  console.log(`Saved:    ${res.outDir}`);
  console.log(`Complete. (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  if (!r.qa.passed) { console.error('ERROR: QA failed (see the checks above; result.json keeps the record)'); return 1; }
  return 0;
}

function cmdSweep(opts) {
  const C = require('../service/challenge');
  const def = needChallenge(opts);
  const from = int(opts.from, 'from') != null ? int(opts.from, 'from') : 1;
  const count = int(opts.count, 'count') != null ? int(opts.count, 'count') : 40;
  if (count < 1 || count > 2000) throw new UserError('--count must be 1..2000');
  const b = progressBar('Sweeping');
  const r = C.sweep(def, { weapon: str(opts.weapon, 'weapon'), arena: str(opts.arena, 'arena'), from, count, onProgress: (f) => b.update(f) });
  b.done();
  if (opts.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
  const ends = r.rows.map((x) => x.end_s).sort((a, b2) => a - b2), prog = r.rows.map((x) => x.progress).sort((a, b2) => a - b2);
  const q = (a, k) => a[Math.min(a.length - 1, Math.floor(a.length * k))];
  console.log(`${r.challenge_id}: ${r.weapon} in ${r.arena}, seeds ${from}..${from + count - 1}`);
  console.log(`Success ${r.success}/${r.n} = ${(100 * r.rate).toFixed(1)}%   end p50 ${q(ends, 0.5)} s   progress p10 ${q(prog, 0.1)} p50 ${q(prog, 0.5)} p90 ${q(prog, 0.9)}`);
  return 0;
}

function cmdPick(opts) {
  const P = require('../service/challenge_community');
  const { file, pick } = P.writePick(P.inputFromOpts(opts), { force: opts.force === true, dryRun: opts['dry-run'] === true });
  console.log(`${opts['dry-run'] === true ? 'Valid (dry run, nothing written)' : 'Saved'}: ${file}`);
  console.log(JSON.stringify(pick, null, 2));
  return 0;
}

const USAGE = `Usage:
  node main.js challenge list
  node main.js challenge run   --challenge <id> [--weapon W] [--arena A] [--seed N] [--date YYYY-MM-DD] [--out-dir DIR] [--size 720x1280] [--no-video] [--no-audio]
  node main.js challenge sweep --challenge <id> [--weapon W] [--arena A] [--from 1] [--count 40] [--json]
  node main.js community-pick  --date YYYY-MM-DD --scenario <id> [--arena A] [--abilities-a x,y] [--abilities-b z] [--allow-new-fighters] --votes-note "..." [--force] [--dry-run]`;

async function main(argv) {
  const { command, opts } = parseArgs(argv);
  switch (command) {
    case 'list': return cmdList();
    case 'run': return cmdRun(opts);
    case 'sweep': return cmdSweep(opts);
    case 'pick': return cmdPick(opts);
    default:
      console.log(USAGE);
      if (command) throw new UserError(`Unknown challenge command: ${command}`);
      return 0;
  }
}

function exitWith(p) {
  return p.then((code) => process.exit(code || 0), (err) => {
    if (err instanceof UserError) { console.error(`ERROR: ${err.message}`); process.exit(2); }
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

if (require.main === module) exitWith(main(process.argv.slice(2)));

module.exports = { main, parseArgs, cmdPick, USAGE };
