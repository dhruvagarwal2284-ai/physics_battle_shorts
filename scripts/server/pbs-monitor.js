#!/usr/bin/env node
// Read-only health monitor for the physics_battle_shorts server (run from cron every 5 min).
//
//   node scripts/server/pbs-monitor.js [--root DIR] [--secrets-file /etc/pbs/monitor.env] [--notify] [--json]
//
// Checks (all read-only, nothing is started, stopped or written except the state + log line):
//   1. engine  GET http://127.0.0.1:3810/health  -> status ok, ffmpeg/physics/browser true, no running job stuck
//   2. n8n     GET http://127.0.0.1:5678/healthz -> 200
//   3. disk    free space on the filesystem holding output/ (warn < 10 GB or < 10 %)
//   4. slots   the latest daily slot that started >= 75 min ago (slot + 45 min retry + 30 min) has a
//              `success` record in output/runs.jsonl; same for the Sunday leaderboard (18:00 IST + 90 min)
//   5. uploads no upload.json / instagram.json in the last 3 days stuck at `uploading` for > 60 min
//   6. systemd pbs-engine + pbs-n8n are active (skipped where systemctl does not exist)
//   7. dns     api.groq.com / www.googleapis.com / graph.facebook.com resolve (all failing = the
//              "ENOTFOUND at Check plan" outage that cost three slots on the PC). --no-net skips it.
//
// Tests: --now <ISO> evaluates the slot checks as if it were that time; --engine/--n8n/--state-dir.
//
// Output: one line per run on stdout ("OK ..." or "ALERT ..."), meant to be appended to
// output/service-logs/monitor.log by cron. A small state file (output/service-logs/monitor.state.json)
// remembers which problems were already reported, so --notify only sends on NEW problems and on recovery.
//
// --notify: send a Telegram message for new problems / recoveries. Needs TELEGRAM_BOT_TOKEN and
// TELEGRAM_CHAT_ID in --secrets-file (default /etc/pbs/monitor.env, chmod 600, created by the user).
// The engine's .env has no bot token (the Telegram credential lives encrypted inside n8n), so without
// that file the monitor only logs. The token is never printed or logged.
//
// Slot times are read from scripts/build-n8n-workflows.js (SCHEDULE / RETRY_AFTER_MIN), so a schedule
// change there is picked up automatically. Exit code: 0 = all OK, 1 = at least one problem.
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const ROOT = path.resolve(opt('--root', path.join(__dirname, '..', '..')));
const OUT = path.join(ROOT, 'output');
const ENV_FILE = opt('--secrets-file', '/etc/pbs/monitor.env');
const NOTIFY = args.includes('--notify');
const ENGINE = opt('--engine', 'http://127.0.0.1:3810');
const N8N = opt('--n8n', 'http://127.0.0.1:5678');
const STATE_DIR = opt('--state-dir', path.join(OUT, 'service-logs'));
const NOW = opt('--now', null);          // tests: evaluate as if it were this ISO time
const NO_NET = args.includes('--no-net'); // tests: skip the DNS check
const DNS_HOSTS = ['api.groq.com', 'www.googleapis.com', 'graph.facebook.com'];
const IST_MIN = 330;

/** true when at least one of the hosts the pipeline needs resolves (ENOTFOUND at Check plan = all fail) */
async function dnsCheck() {
  const dns = require('dns').promises;
  const one = (h) => Promise.race([dns.lookup(h).then(() => true), new Promise((r) => setTimeout(() => r(false), 8000))]).catch(() => false);
  const res = await Promise.all(DNS_HOSTS.map(one));
  return { ok: res.some(Boolean), failed: DNS_HOSTS.filter((_, i) => !res[i]) };
}

function readEnvFile(f) {
  const m = {};
  try {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const r = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (r) m[r[1]] = r[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch (_) { /* optional */ }
  return m;
}

function schedule() {
  // Parse, don't require: the generator file must not run here.
  let slots = ['00:00', '16:00'], retries = [20, 45];
  try {
    const t = fs.readFileSync(path.join(ROOT, 'scripts', 'build-n8n-workflows.js'), 'utf8');
    const s = /const SCHEDULE\s*=\s*\{\s*slots:\s*\[([^\]]*)\]/.exec(t);
    if (s) { const v = s[1].match(/\d{2}:\d{2}/g); if (v && v.length) slots = v; }
    const r = /const RETRY_AFTER_MIN\s*=\s*\[([^\]]*)\]/.exec(t);
    if (r) { const v = r[1].match(/\d+/g); if (v && v.length) retries = v.map(Number); }
  } catch (_) { /* defaults */ }
  return { slots, retries };
}

async function get(url, ms = 45000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch(url, { signal: ac.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: res.status, json };
  } catch (e) {
    return { status: 0, error: e.name === 'AbortError' ? 'timeout' : (e.cause && e.cause.code) || e.message };
  } finally { clearTimeout(t); }
}

function readRuns() {
  try {
    return fs.readFileSync(path.join(OUT, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}

const pad = (n) => String(n).padStart(2, '0');
function istParts(ms) {
  const d = new Date(ms + IST_MIN * 60000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay() };
}
const istDate = (p) => `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
// epoch ms of an IST wall-clock time
const istToMs = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi) - IST_MIN * 60000;

/** Latest slot (run key) whose start is at least `graceMin` minutes in the past. */
function dueSlot(now, slots, graceMin) {
  for (let back = 0; back < 3; back++) {
    const p = istParts(now - back * 86400000);
    for (const s of [...slots].reverse()) {
      const [h, mi] = s.split(':').map(Number);
      const start = istToMs(p.y, p.mo, p.d, h, mi);
      if (start + graceMin * 60000 <= now) return { runKey: `pbs-${istDate(p)}-${pad(h)}${pad(mi)}`, start };
    }
  }
  return null;
}
function dueLeaderboard(now, graceMin = 90) {
  for (let back = 0; back < 8; back++) {
    const p = istParts(now - back * 86400000);
    if (p.dow !== 0) continue;
    const start = istToMs(p.y, p.mo, p.d, 18, 0);
    if (start + graceMin * 60000 <= now) return { runKey: `pbs-lb-${istDate(p)}`, start };
  }
  return null;
}

function stuckUploads(now) {
  const found = [];
  let days = [];
  try { days = fs.readdirSync(OUT).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-4); } catch (_) { return found; }
  for (const d of days) {
    let jobs = [];
    try { jobs = fs.readdirSync(path.join(OUT, d)); } catch (_) { continue; }
    for (const j of jobs) {
      for (const f of ['upload.json', 'instagram.json']) {
        try {
          const u = JSON.parse(fs.readFileSync(path.join(OUT, d, j, f), 'utf8'));
          const since = Date.parse(u.attempt_started_at || u.updated_at || '');
          if (u.status === 'uploading' && since && now - since > 60 * 60000) found.push(`${j}/${f}`);
        } catch (_) { /* absent */ }
      }
    }
  }
  return found;
}

function systemdActive(unit) {
  const { spawnSync } = require('child_process');
  const r = spawnSync('systemctl', ['is-active', unit], { encoding: 'utf8' });
  if (r.error) return null; // no systemd (e.g. Windows): skip
  return r.stdout.trim();
}

async function telegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return 'not configured';
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(20000),
    });
    return res.ok ? 'sent' : `HTTP ${res.status}`;
  } catch (e) { return 'send failed'; } // never echo the URL (it contains the token)
}

(async () => {
  const now = NOW ? Date.parse(NOW) : Date.now();
  const problems = [];
  const info = [];

  if (!NO_NET) {
    const d = await dnsCheck();
    if (!d.ok) problems.push(`DNS/internet down: cannot resolve ${d.failed.join(', ')}`);
    else if (d.failed.length) info.push(`dns partial (${d.failed.join(', ')} failed)`);
    else info.push('dns ok');
  }

  const h = await get(`${ENGINE}/health`);
  if (h.status !== 200 || !h.json || h.json.status !== 'ok') problems.push(`engine /health ${h.status || h.error}`);
  else {
    for (const k of ['ffmpeg', 'physics', 'browser']) if (h.json[k] !== true) problems.push(`engine ${k}=false`);
    const jb = h.json.jobs || {};
    info.push(`engine ok (active ${jb.active || 0}, queued ${jb.queued || 0}, uploads YT=${h.json.youtube_upload_enabled} IG=${h.json.instagram_upload_enabled})`);
  }

  const n = await get(`${N8N}/healthz`, 15000);
  if (n.status !== 200) problems.push(`n8n /healthz ${n.status || n.error}`); else info.push('n8n ok');

  try {
    fs.mkdirSync(OUT, { recursive: true });
    const s = fs.statfsSync(OUT);
    const free = s.bavail * s.bsize, total = s.blocks * s.bsize;
    const gb = free / 1e9, pct = total ? (100 * free) / total : 0;
    if (gb < 10 || pct < 10) problems.push(`disk low: ${gb.toFixed(1)} GB free (${pct.toFixed(0)}%)`);
    else info.push(`disk ${gb.toFixed(0)} GB free`);
  } catch (e) { problems.push(`disk check failed: ${e.code || e.message}`); }

  const { slots, retries } = schedule();
  const runs = readRuns();
  const okKeys = new Set(runs.filter((r) => r.status === 'success').map((r) => r.run_key));
  const grace = Math.max(...retries, 0) + 30;
  const slot = dueSlot(now, slots, grace);
  if (slot) {
    if (okKeys.has(slot.runKey)) info.push(`${slot.runKey} posted`);
    else {
      const last = runs.filter((r) => r.run_key === slot.runKey).slice(-1)[0];
      problems.push(`slot ${slot.runKey} has no success record${last ? ` (last: ${last.status} at ${last.stage || '?'})` : ' (no run at all: scheduler/host down?)'}`);
    }
  }
  const lb = dueLeaderboard(now);
  if (lb && !okKeys.has(lb.runKey) && now - lb.start < 7 * 86400000) {
    // only meaningful once leaderboards are enabled on this host
    if (!h.json || h.json.leaderboard_enabled !== false) problems.push(`leaderboard ${lb.runKey} has no success record`);
  }

  const stuck = stuckUploads(now);
  if (stuck.length) problems.push(`upload stuck at "uploading" > 60 min (reconcile by hand): ${stuck.join(', ')}`);

  for (const u of ['pbs-engine', 'pbs-n8n']) {
    const st = systemdActive(u);
    if (st !== null && st !== 'active') problems.push(`systemd ${u} is ${st || 'unknown'}`);
  }

  // transitions (for notifications)
  const stateFile = path.join(STATE_DIR, 'monitor.state.json');
  let prev = { problems: [] };
  try { prev = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (_) { /* first run */ }
  const added = problems.filter((p) => !prev.problems.includes(p));
  const cleared = prev.problems.filter((p) => !problems.includes(p));

  let sent = '';
  if (NOTIFY && (added.length || cleared.length)) {
    const env = readEnvFile(ENV_FILE);
    const host = require('os').hostname();
    const msg = [`PBS monitor (${host})`, ...added.map((p) => `ALERT: ${p}`), ...cleared.map((p) => `recovered: ${p}`)].join('\n');
    sent = await telegram(env, msg);
  }
  // A failed send (e.g. during the very DNS outage it reports) keeps the old state, so the
  // message is retried on the next run instead of being silently marked as reported.
  const keepOld = NOTIFY && sent && sent !== 'sent' && sent !== 'not configured';
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify({ at: new Date(now).toISOString(), problems: keepOld ? prev.problems : problems }, null, 1)); } catch (_) { /* read-only fs */ }
  if (sent) sent = ` notify=${sent}`;

  const stamp = new Date(now + IST_MIN * 60000).toISOString().replace('T', ' ').slice(0, 19) + ' IST';
  if (args.includes('--json')) console.log(JSON.stringify({ at: stamp, ok: !problems.length, problems, info }));
  else console.log(`[${stamp}] ${problems.length ? 'ALERT ' + problems.join(' | ') : 'OK'} :: ${info.join('; ')}${sent}`);
  process.exitCode = problems.length ? 1 : 0;
})();
