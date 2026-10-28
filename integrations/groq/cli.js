#!/usr/bin/env node
// npm run groq:test      Groq -> structured JSON -> validation -> print. Does NOT run the engine.
// npm run pipeline:test  Groq -> validation -> POST /generate -> poll -> QA -> print the result.
//
// Both need GROQ_API_KEY (env or .env). pipeline:test also needs the engine
// running (npm run engine) and ENGINE_API_KEY.
'use strict';

const { loadEnv } = require('../../service/config');
loadEnv();
const { generateBattlePlan } = require('./planner');
const { groqConfig } = require('./client');
const { client } = require('../../service/client');

async function plan(history) {
  const cfg = groqConfig();
  console.log(`Groq model: ${cfg.model}`);
  const t0 = Date.now();
  const r = await generateBattlePlan({ history, note: process.env.PLAN_NOTE });
  console.log(`structured output: ${r.strict ? 'strict json_schema' : 'best-effort json_schema'} · ${r.attempts.length} attempt(s) · ${Date.now() - t0} ms · tokens ${r.usage.total_tokens || '?'}`);
  for (const a of r.attempts) if (a.error) console.log(`  retry reason: ${a.error}`);
  console.log('\nRaw model output:');
  console.log(JSON.stringify(r.raw, null, 2));
  console.log('\nValidated battle plan (seed supplied by the application):');
  console.log(JSON.stringify(r.plan, null, 2));
  return r;
}

async function main(cmd) {
  if (cmd === 'test') {
    await plan([]);
    console.log('\nOK — plan is valid. (The physics engine was not run.)');
    return 0;
  }
  if (cmd === 'pipeline') {
    const c = client();
    const h = await c.call('GET', '/health');
    if (h.status !== 200) throw new Error(`engine not healthy: ${JSON.stringify(h.body)}`);
    const hist = await c.call('GET', '/history?limit=8');
    const r = await plan(hist.body.last || []);
    const { submitAndWait, printDone } = require('../../scripts/engine-cli');
    const size = process.env.TEST_SIZE || '1080x1920';
    console.log(`\nsubmitting to ${c.base} (${size})`);
    printDone(await submitAndWait(r.plan, { source: 'pipeline:test', render: { size } }));
    return 0;
  }
  console.error('usage: node integrations/groq/cli.js test | pipeline');
  return 2;
}

// Set the exit code and let Node exit on its own once fetch's sockets have closed.
// Calling process.exit() while undici is still closing its keep-alive socket aborts on
// Windows with "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING) ... async.c"
// (and exit code 127 instead of 0).
main(process.argv[2]).then((c) => { process.exitCode = c; }, (e) => {
  console.error(`ERROR: ${e.message}`);
  if (e.code === 'NO_KEY') console.error('Set GROQ_API_KEY in .env (see .env.example). The engine itself does not need it.');
  process.exitCode = 1;
});
