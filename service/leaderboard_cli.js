#!/usr/bin/env node
// Weekly leaderboard CLI (no server, no network, no upload).
//
//   node service/leaderboard_cli.js stats   [--source DIR] [--date YYYY-MM-DD]
//        print the standings that the next snapshot would show (read-only)
//   node service/leaderboard_cli.js preview --out DIR [--source DIR] [--date YYYY-MM-DD] [--size 1080x1920|720x1280]
//        render a full snapshot (video.mp4, slides/*.jpg, thumbnail, qa.json) into DIR/<date>/ only
//
// --source defaults to LEADERBOARD_SOURCE_DIR / OUTPUT_DIR (the published battles; only read).
// Previous published snapshots (week number, arrows) are read from <OUTPUT_DIR>/leaderboards.
'use strict';

const fs = require('fs');
const path = require('path');
const { config } = require('./config');
const L = require('./leaderboard');

function arg(name, def) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; }

async function main() {
  const cmd = process.argv[2];
  const cfg = config();
  const source = path.resolve(arg('--source', cfg.leaderboardSourceDir));
  const date = arg('--date', L.istDate());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error('ERROR: --date must be YYYY-MM-DD'); return 2; }
  if (cmd === 'stats') {
    const lb = L.buildLeaderboard({ sourceDir: source, lbRoot: cfg.leaderboardDir, date, exclude: cfg.leaderboardExclude, seasonStart: cfg.leaderboardSeasonStart });
    const S = lb.season;
    if (!S.n) { console.log(`${date}: season 1 has not started (starts ${cfg.leaderboardSeasonStart} 18:00 IST)`); return 0; }
    console.log(`Season ${S.n} week ${S.week}/${S.weeks}${S.finale ? ' FINALE' : ''} (${date}) - ${S.rounds} complete rounds = ${lb.total_battles} battles counted, ${S.pending} pending; next round ${S.next_round.fought}/${S.next_round.of} fought`);
    for (const s of lb.standings) {
      console.log(`${String(s.rank).padStart(2)}. ${s.displayName.padEnd(8)} ${s.wins}-${s.losses}${s.draws ? '-' + s.draws : ''} (${s.win_pct}%) diff ${s.diff >= 0 ? '+' : ''}${s.diff}  KO ${s.ko_wins}  dmg ${s.damage} (avg ${s.avg_damage})  top hit ${s.best_hit}  crits ${s.crits}  fastest KO ${s.fastest_ko == null ? '-' : s.fastest_ko + ' s'}  avg HP left ${s.avg_hp_left_in_wins == null ? '-' : s.avg_hp_left_in_wins}${s.change ? '  ' + s.change : ''}`);
    }
    for (const h of lb.highlights) console.log(`   ${h.label}: ${h.name} ${h.value} ${h.unit} (${h.detail})`);
    for (const s of lb.skipped) console.log(`   skipped ${s.job_id}: ${s.reason}`);
    return 0;
  }
  if (cmd === 'preview') {
    const out = arg('--out');
    if (!out) { console.error('ERROR: --out DIR is required (the preview is never written into OUTPUT_DIR by default)'); return 2; }
    const size = arg('--size', '1080x1920');
    const m = /^(\d{3,4})x(\d{3,4})$/.exec(size);
    if (!m) { console.error('ERROR: --size must be WxH'); return 2; }
    const dir = path.join(path.resolve(out), date);
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ id: L.snapshotId(date), date, run_key: null, created_at: now, until: now, source_dir: source, lb_root: cfg.leaderboardDir, exclude: [...cfg.leaderboardExclude], render: { width: Number(m[1]), height: Number(m[2]), fps: 60 }, season_start: cfg.leaderboardSeasonStart }, null, 2));
    const { buildSnapshot } = require('./leaderboard_worker');
    let last = -1;
    const r = await buildSnapshot(dir, { emit: (msg) => {
      if (msg.type === 'progress' && msg.progress !== last && msg.progress % 10 === 0) { last = msg.progress; process.stdout.write(`${msg.progress}% `); }
      if (msg.type === 'log') console.log(`\n${msg.message}`);
    } });
    console.log(`\n${r.ok ? 'QA passed' : 'QA FAILED: ' + r.error} -> ${dir}`);
    return r.ok ? 0 : 3;
  }
  console.error('usage: node service/leaderboard_cli.js stats|preview [--out DIR] [--source DIR] [--date YYYY-MM-DD] [--size WxH]');
  return 2;
}

main().then((c) => { process.exitCode = c; }, (e) => { console.error(`ERROR: ${e.message}`); process.exitCode = 1; });
