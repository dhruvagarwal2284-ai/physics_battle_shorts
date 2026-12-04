#!/usr/bin/env node
// Rewrite the absolute job folders stored in output/jobs.json after output/ was copied to another
// machine (Windows "D:\...\output\2026-11-28\battle_x" -> "/home/ubuntu/physics_battle_shorts/output/2026-11-28/battle_x").
//
//   node scripts/server/rewrite-job-dirs.js [--root DIR] [--apply]
//
// Why: service/jobs.js loads jobs.json and uses each job's `dir` as-is for /jobs/:id/video, upload.json,
// instagram.json, /runs and the catch-up tools. On Linux a Windows path silently points nowhere, so
// every old job would look like it has no files and no upload record.
// - Dry run by default: prints counts only. --apply writes jobs.json (backup: jobs.json.pre-rewrite-<ts>).
// - Refuses --apply while something listens on 127.0.0.1:3810 (the engine rewrites jobs.json from memory).
// - A dir is only rewritten when the new folder exists; anything else is reported and left unchanged.
// - Other absolute paths (history.jsonl `video`, runs.jsonl `job_dir`, leaderboards/*/request.json) are
//   historical text that no code path opens; they are counted, not changed.
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');

const args = process.argv.slice(2);
const i = args.indexOf('--root');
const ROOT = path.resolve(i >= 0 ? args[i + 1] : path.join(__dirname, '..', '..'));
const OUT = path.join(ROOT, 'output');
const APPLY = args.includes('--apply');
const pi = args.indexOf('--engine-port'); // tests only
const PORT = pi >= 0 ? Number(args[pi + 1]) : 3810;

const portInUse = (port) => new Promise((res) => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); res(true); });
  s.on('error', () => res(false));
  s.setTimeout(1500, () => { s.destroy(); res(false); });
});

function relativeToOutput(dir) {
  const parts = String(dir).split(/[\\/]+/).filter(Boolean);
  const k = parts.lastIndexOf('output');
  return k >= 0 ? parts.slice(k + 1) : null;
}

(async () => {
  const file = path.join(OUT, 'jobs.json');
  const jobs = JSON.parse(fs.readFileSync(file, 'utf8'));
  let same = 0, rewritten = 0, missing = 0, unparsable = 0;
  const examples = [];
  for (const j of jobs) {
    if (!j.dir) continue;
    const rel = relativeToOutput(j.dir);
    if (!rel) { unparsable++; continue; }
    const target = path.join(OUT, ...rel);
    if (path.resolve(j.dir) === target) { same++; continue; }
    if (!fs.existsSync(target)) { missing++; if (examples.length < 5) examples.push(`missing: ${rel.join('/')}`); continue; }
    j.dir = target; rewritten++;
  }
  let historical = 0;
  for (const f of ['history.jsonl', 'runs.jsonl']) {
    try { historical += (fs.readFileSync(path.join(OUT, f), 'utf8').match(/"[A-Za-z]:\\\\/g) || []).length; } catch (_) { /* absent */ }
  }
  console.log(`jobs.json: ${jobs.length} jobs; already correct ${same}, to rewrite ${rewritten}, target folder missing ${missing}, unparsable ${unparsable}`);
  for (const e of examples) console.log('  ' + e);
  console.log(`historical Windows paths left as text in history.jsonl/runs.jsonl: ${historical}`);
  if (!APPLY) { console.log('dry run: nothing written (add --apply)'); return; }
  if (!rewritten) { console.log('nothing to write'); return; }
  if (await portInUse(PORT)) { console.error(`REFUSED: something listens on 127.0.0.1:${PORT}. Stop the engine first (sudo systemctl stop pbs-engine).`); process.exitCode = 2; return; }
  const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  fs.copyFileSync(file, `${file}.pre-rewrite-${ts}`);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(jobs, null, 1));
  fs.renameSync(tmp, file);
  console.log(`written: ${file} (backup jobs.json.pre-rewrite-${ts})`);
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
