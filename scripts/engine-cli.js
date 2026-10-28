#!/usr/bin/env node
// Small operator scripts behind the npm commands:
//   npm run health          GET /health on the running engine
//   npm run validate        validate a plan file (default: examples/battle_plan.json) — no engine, no network
//   npm run generate:test   submit a known-good local plan to the running engine, wait, verify, print the output
'use strict';

const fs = require('fs');
const path = require('path');
const { client } = require('../service/client');
const { validatePlan } = require('../service/validate');
const { ROOT } = require('../service/config');

const cmd = process.argv[2];
const arg = process.argv[3];

function printJob(j) {
  process.stdout.write(`  ${new Date().toISOString().slice(11, 19)}  ${j.status.padEnd(10)} ${String(j.progress).padStart(3)}%\n`);
}

/** Submit a plan, wait for it, and double-check the result on disk. Shared with pipeline:test. */
async function submitAndWait(plan, { source, render, allowDuplicate } = {}) {
  const c = client();
  const h = await c.call('GET', '/health');
  if (h.status !== 200) throw new Error(`engine not healthy: ${JSON.stringify(h.body)}`);
  const body = { scenario: plan, source: source || 'cli-test' };
  if (render) body.render = render;
  if (allowDuplicate) body.allow_duplicate = true;
  const r = await c.call('POST', '/generate', body);
  if (r.status !== 202) throw new Error(`POST /generate -> ${r.status}: ${JSON.stringify(r.body, null, 2)}`);
  console.log(`job ${r.body.job_id} ${r.body.status} (seed ${r.body.seed})`);
  const j = await c.waitForJob(r.body.job_id, { onUpdate: printJob });
  if (j.status !== 'complete') throw new Error(`job ${j.job_id} failed at ${j.stage}: ${j.error}`);
  // Independent verification of the artifacts.
  const res = await c.call('GET', `/result/${j.job_id}`);
  const files = ['video.mp4', 'thumbnail.png', 'metadata.json', 'result.json', 'battle.json'].map((f) => path.join(path.dirname(j.video_abs_path), f));
  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) throw new Error(`missing artifacts: ${missing.join(', ')}`);
  if (!res.body.qa || !res.body.qa.passed) throw new Error('QA did not pass');
  return { job: j, result: res.body };
}

function printDone({ job, result }) {
  const r = result.result;
  console.log('\nResult (from the simulation):');
  console.log(`  winner ${r.winner} by ${r.decision} at ${r.duration} s · ${Object.keys(r).filter((k) => k.endsWith('_hp')).map((k) => `${k} ${r[k]}`).join(' · ')}`);
  console.log(`  hits ${r.hits} · damage ${r.damage} · largest ${r.largest_hit} · crits ${r.critical_hits} · projectiles ${r.projectiles} · seed ${r.seed}`);
  console.log(`  QA: passed (${result.qa.checks.length} checks)`);
  console.log(`\nVideo:     ${job.video_abs_path}`);
  console.log(`Folder:    ${path.dirname(job.video_abs_path)}`);
  console.log(`Title:     ${result.metadata.title}`);
}

async function main() {
  if (cmd === 'health') {
    const r = await client().call('GET', '/health');
    console.log(JSON.stringify(r.body, null, 2));
    return r.status === 200 ? 0 : 1;
  }
  if (cmd === 'validate') {
    const file = path.resolve(arg || path.join(ROOT, 'examples', 'battle_plan.json'));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const v = validatePlan(raw.plan && !raw.scenario_id ? raw.plan : raw.scenario && !raw.scenario_id ? raw.scenario : raw, { fillSeed: false });
    if (!v.ok) { console.error(`INVALID ${path.relative(process.cwd(), file)}:`); for (const e of v.errors) console.error(`  ${e.path}: ${e.message}`); return 1; }
    console.log(`valid: ${path.relative(process.cwd(), file)}`);
    console.log(JSON.stringify(v.plan, null, 2));
    return 0;
  }
  if (cmd === 'generate:test') {
    const file = path.resolve(arg || path.join(ROOT, 'examples', 'battle_plan.json'));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const plan = raw.scenario && !raw.scenario_id ? raw.scenario : raw;
    // Known-good plan, re-runnable: duplicates allowed for this test only.
    const size = process.env.TEST_SIZE || '1080x1920';
    console.log(`submitting ${path.relative(process.cwd(), file)} (${size})`);
    printDone(await submitAndWait(plan, { source: 'generate:test', render: { size }, allowDuplicate: true }));
    return 0;
  }
  console.error('usage: node scripts/engine-cli.js health | validate [plan.json] | generate:test [plan.json]');
  return 2;
}

if (require.main === module) {
  // exitCode, not process.exit(): exiting while fetch's sockets close aborts Node on Windows (libuv assertion).
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(`ERROR: ${e.message}`); process.exitCode = 1; });
}

module.exports = { submitAndWait, printDone };
