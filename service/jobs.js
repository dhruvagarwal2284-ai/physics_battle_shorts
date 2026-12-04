// Lightweight local job system + content history.
//
// * Jobs live on disk (output/YYYY-MM-DD/<job_id>/), and a small index file
//   (output/jobs.json) maps job ids to their folder and last known state, so
//   job status survives an engine restart.
// * One job runs at a time (rendering already uses all cores); others wait
//   in a FIFO queue. Each job runs in a child process (service/worker.js).
// * History (output/history.jsonl, append-only) records every accepted plan
//   and its outcome: duplicate prevention + a permanent audit trail.
//
// States: queued -> running -> simulating -> rendering -> encoding -> validating -> complete | failed
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const TERMINAL = new Set(['complete', 'failed']);

function createJobStore({ outputDir, log = () => {}, maxQueue = 20, jobTimeoutMs = 30 * 60 * 1000 }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const indexFile = path.join(outputDir, 'jobs.json');
  const historyFile = path.join(outputDir, 'history.jsonl');
  const jobs = new Map();
  const queue = [];
  let running = null;

  // ---- persistence ----
  function loadIndex() {
    if (!fs.existsSync(indexFile)) return;
    try {
      for (const j of JSON.parse(fs.readFileSync(indexFile, 'utf8'))) {
        // A job that was in flight when the engine stopped cannot be resumed.
        if (!TERMINAL.has(j.status)) Object.assign(j, { status: 'failed', error: 'engine restarted while the job was in progress', stage: 'engine' });
        jobs.set(j.job_id, j);
      }
    } catch (e) { log(`could not read ${indexFile}: ${e.message}`); }
  }
  function saveIndex() {
    const tmp = indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...jobs.values()], null, 1));
    fs.renameSync(tmp, indexFile);
  }
  loadIndex();

  function readHistory() {
    if (!fs.existsSync(historyFile)) return [];
    return fs.readFileSync(historyFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  }
  function appendHistory(rec) { fs.appendFileSync(historyFile, JSON.stringify(rec) + '\n'); }

  /** Exact duplicate = same scenario + seed + arena + parameters that previously completed or is in flight. */
  function planKey(plan) {
    return crypto.createHash('sha1').update(JSON.stringify([plan.scenario_id, plan.seed, plan.arena, plan.duration, plan.parameters, plan.abilities || null])).digest('hex').slice(0, 16);
  }
  function findDuplicate(plan) {
    for (const j of jobs.values()) {
      if (j.plan.scenario_id === plan.scenario_id && j.plan.seed === plan.seed && j.status !== 'failed') return j;
    }
    return null;
  }
  /** Recent-combination statistics (for the planner prompt and n8n). */
  function recentCombos(n = 20) {
    const recent = readHistory().filter((h) => h.event === 'completed').slice(-n);
    const counts = {};
    for (const h of recent) { const k = `${h.scenario_id}/${h.arena}`; counts[k] = (counts[k] || 0) + 1; }
    return { last: recent.map((h) => ({ job_id: h.job_id, scenario_id: h.scenario_id, arena: h.arena, seed: h.seed, winner: h.winner, parameters: h.parameters, abilities: h.abilities })), counts };
  }

  // ---- ids / folders ----
  function newJobId(plan) {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let id = `battle_${day}_${plan.seed}`;
    for (let i = 2; jobs.has(id); i++) id = `battle_${day}_${plan.seed}_${i}`;
    return id;
  }

  // ---- public API ----
  function create({ plan, render, source, presentation = null, content = null }) {
    const active = [...jobs.values()].filter((j) => !TERMINAL.has(j.status)).length;
    if (active >= maxQueue) { const e = new Error(`queue full (${active} active jobs)`); e.code = 'QUEUE_FULL'; throw e; }
    const job_id = newJobId(plan);
    const created_at = new Date().toISOString();
    const dir = path.join(outputDir, created_at.slice(0, 10), job_id);
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
    const job = { job_id, status: 'queued', progress: 0, created_at, updated_at: created_at, dir, plan, render, source, plan_key: planKey(plan) };
    // `presentation` (e.g. the defending champion's crown) is decided once, here, so a later
    // re-render of this job looks the same; the simulation never reads it. Season 1 jobs keep
    // the old rule (stored only with crown/season/backdrop); Season 2 adds episode, cold open,
    // records, badges, vote prompt, tags. `content` = the Season 2 creative factors of this
    // battle (slot, ability count, cold-open type, ...) for later analysis; never read by the sim.
    const p = presentation;
    const keep = p && (p.crown || p.season || p.backdrop || p.episode || p.cold_open || p.tag || p.records || p.vote_prompt);
    const extra = keep ? { presentation: p } : {};
    if (content) extra.content = content;
    fs.writeFileSync(path.join(dir, 'battle.json'), JSON.stringify(Object.assign({ job_id, created_at, source, plan, render }, extra, { engine_version: require('../package.json').version }), null, 2) + '\n');
    fs.appendFileSync(path.join(dir, 'logs', 'job.log'), `[${created_at.replace('T', ' ').slice(0, 19)}] job created (source: ${source})\n`);
    jobs.set(job_id, job);
    queue.push(job_id);
    appendHistory({ event: 'accepted', at: created_at, job_id, scenario_id: plan.scenario_id, seed: plan.seed, arena: plan.arena, duration: plan.duration, parameters: plan.parameters, abilities: plan.abilities, source, plan_key: job.plan_key });
    saveIndex();
    log(`${job_id} created (${plan.scenario_id} seed ${plan.seed}, ${render.size}, source ${source})`);
    setImmediate(pump);
    return job;
  }

  function update(job, patch) {
    Object.assign(job, patch, { updated_at: new Date().toISOString() });
    saveIndex();
  }

  function finish(job, ok, extra) {
    update(job, Object.assign({ status: ok ? 'complete' : 'failed', progress: ok ? 100 : job.progress, finished_at: new Date().toISOString() }, extra));
    appendHistory(Object.assign({ event: ok ? 'completed' : 'failed', at: job.finished_at, job_id: job.job_id, scenario_id: job.plan.scenario_id, seed: job.plan.seed, arena: job.plan.arena, parameters: job.plan.parameters, abilities: job.plan.abilities, plan_key: job.plan_key },
      ok ? { winner: job.result.winner, decision: job.result.decision, duration: job.result.duration, video: path.join(job.dir, 'video.mp4') } : { error: job.error, stage: job.stage }));
    log(`${job.job_id} ${ok ? 'complete' : 'FAILED: ' + job.error}`);
    running = null;
    setImmediate(pump);
  }

  function pump() {
    if (running || !queue.length) return;
    const job = jobs.get(queue.shift());
    if (!job || job.status !== 'queued') return pump();
    running = job;
    update(job, { status: 'running', started_at: new Date().toISOString() });
    log(`${job.job_id} running`);
    const child = spawn(process.execPath, [path.join(__dirname, 'worker.js'), job.dir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = '', stderr = '', outcome = null;
    const timer = setTimeout(() => { outcome = outcome || { type: 'error', error: `job timed out after ${jobTimeoutMs / 60000} min`, stage: 'engine' }; child.kill(); }, jobTimeoutMs);
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (_) { continue; }
        if (m.type === 'status') update(job, { status: m.status });
        else if (m.type === 'progress') { if (m.progress !== job.progress) { job.progress = m.progress; job.updated_at = new Date().toISOString(); } }
        else if (m.type === 'log') log(`${job.job_id} ${m.message}`);
        else if (m.type === 'done' || m.type === 'error') outcome = m;
      }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stderr.trim()) fs.appendFileSync(path.join(job.dir, 'logs', 'worker.stderr.log'), stderr);
      if (outcome && outcome.type === 'done' && code === 0) {
        finish(job, true, { result: outcome.result, seconds: outcome.seconds });
      } else {
        const o = outcome || { error: `worker exited with code ${code}${stderr ? ': ' + stderr.trim().split('\n').slice(-1)[0] : ''}`, stage: 'engine' };
        const extra = { error: o.error, stage: o.stage };
        if (o.qa) extra.qa = { passed: false, failed: o.qa.failed };
        finish(job, false, extra);
      }
    });
    child.on('error', (e) => { clearTimeout(timer); finish(job, false, { error: `could not start worker: ${e.message}`, stage: 'engine' }); });
  }

  function get(id) { return jobs.get(id) || null; }
  function list() { return [...jobs.values()]; }
  function stats() {
    const s = { queued: 0, active: 0, complete: 0, failed: 0 };
    for (const j of jobs.values()) { if (j.status === 'queued') s.queued++; else if (j.status === 'complete') s.complete++; else if (j.status === 'failed') s.failed++; else s.active++; }
    return Object.assign(s, { running: running ? running.job_id : null });
  }

  return { create, get, list, stats, findDuplicate, recentCombos, readHistory, outputDir };
}

module.exports = { createJobStore, TERMINAL };
