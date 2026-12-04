// GET /report/weekly-summary — the Sunday Telegram summary for n8n (after the weekly leaderboard).
// Builds the current season's report (live platform stats, falling back to the last cached stats),
// archives it under <OUTPUT_DIR>/reports/<IST date>/, and answers 200 { ok, text }.
// It must never break the pipeline: every data/network error still answers 200 with a short
// "report unavailable" text. Only a missing/invalid API token answers 401.
//
// Wiring (service/server.js, inside handle(), before the 404):
//   if (m === 'GET' && p === '/report/weekly-summary') return require('./report_api').handle(req, res, { cfg, send, authorized, log });
'use strict';

const path = require('path');
const { buildSummary, unavailable } = require('./report_summary');

const DEFAULT_DEADLINE_MS = 100000;   // n8n waits 120 s; leave room for the fallback + response

function plainSend(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

async function handle(req, res, ctx = {}) {
  ctx = ctx && typeof ctx === 'object' ? ctx : {};
  req = req || {};
  const send = typeof ctx.send === 'function' ? ctx.send : plainSend;
  const log = typeof ctx.log === 'function' ? ctx.log : () => {};
  const reply = (status, body) => { try { if (!res.headersSent) send(res, status, body); } catch (_) { /* client gone */ } };
  let scrub = (s) => String(s);
  try {
    if (typeof ctx.authorized === 'function') {
      const a = ctx.authorized(req);
      if (!a || !a.ok) return reply((a && a.status) || 401, { ok: false, error: (a && a.error) || 'unauthorized' });
    }
    const cfg = ctx.cfg || {};
    const { buildReport } = require('./report');
    const { makeScrub } = require('./report_platform');
    scrub = makeScrub(cfg.instagramAccessToken);
    const url = new URL(req.url || '/', 'http://localhost');
    const offline = /^(1|true|yes)$/i.test(url.searchParams.get('offline') || '');
    const nowMs = ctx.nowMs || Date.now();
    const root = ctx.root || cfg.root || path.resolve(__dirname, '..');
    const outputDir = cfg.outputDir || path.join(root, 'output');
    const istDate = new Date(nowMs + 330 * 60 * 1000).toISOString().slice(0, 10);
    const base = {
      root, cfg, nowMs, scope: 'season', write: ctx.write !== false,
      out: ctx.out || path.join(outputDir, 'reports', istDate), reportsDir: ctx.reportsDir || path.join(outputDir, 'reports'),
      fetch: ctx.fetch, ytRunner: ctx.ytRunner, networkTimeoutMs: ctx.networkTimeoutMs || 75000,
    };
    const deadline = ctx.deadlineMs || DEFAULT_DEADLINE_MS;
    let built;
    try {
      let t;
      built = await Promise.race([buildReport(Object.assign({}, base, { offline })), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('report timed out')), deadline); })]).finally(() => clearTimeout(t));
    } catch (e) {
      if (offline) throw e;
      log(`report: live build failed (${scrub(e.message)}); retrying from cached stats`);
      built = await buildReport(Object.assign({}, base, { offline: true }));
    }
    const text = scrub(buildSummary(built.report));
    log(`report: weekly summary built (season ${built.report.season}, ${text.length} chars${built.files.json ? ', ' + built.files.json : ''})`);
    return reply(200, { ok: true, text, season: built.report.season, generated_at: built.report.generated_at, report_dir: built.files.json ? path.dirname(built.files.json) : null, offline: built.report.offline });
  } catch (e) {
    const msg = scrub(String((e && e.message) || e)).slice(0, 120);
    try { log(`report: weekly summary unavailable: ${msg}`); } catch (_) { /* ignore */ }
    return reply(200, { ok: false, text: unavailable(msg), error: msg });
  }
}

module.exports = { handle, DEFAULT_DEADLINE_MS };
