#!/usr/bin/env node
// npm run report [-- --root <project root> --season <n> --out <dir> --offline --scope all|season --summary]
// Season performance report from engine records + Instagram insights + YouTube public stats.
// Read-only on the data root; writes only <out>/report.md + <out>/report.json.
// Exit 0 = written, 2 = user error, 1 = unexpected failure. Never prints the Instagram token.
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const has = (k) => args.includes(k);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };

function usage(msg) {
  if (msg) console.error(`ERROR: ${msg}`);
  console.error('usage: npm run report -- [--root <project root>] [--season <n>] [--out <dir>] [--reports-dir <dir>] [--offline] [--scope all|season] [--summary]');
  process.exit(2);
}

async function main() {
  const known = new Set(['--root', '--season', '--out', '--reports-dir', '--offline', '--scope', '--summary', '--help', '-h']);
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-')) continue;
    if (!known.has(args[i])) usage(`unknown option ${args[i]}`);
  }
  if (has('--help') || has('-h')) usage();
  const root = path.resolve(opt('--root', ROOT));
  if (!fs.existsSync(path.join(root, 'output'))) usage(`no output/ folder under ${root}`);
  const season = opt('--season', null);
  if (season != null && !/^\d{1,2}$/.test(season)) usage(`--season must be a number, got "${season}"`);
  const scope = opt('--scope', 'all');
  if (!['all', 'season'].includes(scope)) usage('--scope must be all or season');
  const { buildReport } = require('../../service/report');
  const { buildSummary } = require('../../service/report_summary');
  const t0 = Date.now();
  const offline = has('--offline');
  console.log(`report: root ${root} · season ${season || '(current)'} · ${offline ? 'offline (cached platform stats)' : 'live platform stats'} ...`);
  const r = await buildReport({ root, season: season ? Number(season) : null, out: opt('--out', null), reportsDir: opt('--reports-dir', null), offline, scope });
  const s = r.scrub;
  const R = r.report.reliability, I = r.report.instagram, Y = r.report.youtube;
  console.log(s(`season ${r.report.season}: ${R.published}/${R.due} due slots published (${R.scheduled_total} scheduled), on time ${R.on_time} (${R.on_time_pct_of_due == null ? '-' : R.on_time_pct_of_due.toFixed(1)}% of due), missed ${R.missed}, empty days ${R.empty_days.length}`));
  console.log(s(`IG: n=${I.n} total ${I.total_views} median ${I.median.median} [${I.median.lo}-${I.median.hi}] >10k ${I.over_10k} watch ${I.avg_watch_pct.median == null ? '-' : I.avg_watch_pct.median.toFixed(1)}% followers ${I.followers_now} (${I.followers_gained})`));
  console.log(s(`YT: n=${Y.n} total ${Y.total_views} median ${Y.median.median} [${Y.median.lo}-${Y.median.hi}] >2k ${Y.over_2k} comments ${Y.comments} subs ${Y.subscribers_public}`));
  for (const e of [...I.errors, ...Y.errors]) console.log(s(`note: ${e}`));
  console.log(s(`network requests: instagram ${r.report.network_calls.instagram}, youtube ${r.report.network_calls.youtube}`));
  console.log(s(`wrote ${r.files.markdown}\nwrote ${r.files.json}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`));
  if (has('--summary')) console.log('\n--- Telegram summary ---\n' + s(buildSummary(r.report)));
}

main().catch((e) => {
  let msg = String((e && e.stack) || e);
  try {
    const { instagramCreds, makeScrub } = require('../../service/report_platform');
    msg = makeScrub(instagramCreds({ root: path.resolve(opt('--root', ROOT)) }).token)(msg);
  } catch (_) { msg = String((e && e.message) || e).replace(/[A-Za-z0-9_-]{40,}/g, '[REDACTED]'); }
  console.error(`ERROR: ${msg}`);
  process.exit(1);
});
