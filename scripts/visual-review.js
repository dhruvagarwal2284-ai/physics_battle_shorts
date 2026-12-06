#!/usr/bin/env node
// Visual review contact sheet for a rendered job (battle or challenge): picks the moments a human
// reviewer must see from the job's own events.json, grabs full-resolution frames with ffmpeg and
// tiles them (labelled) into one PNG. The labels are drawn on the REVIEW SHEET only, never on the
// job's video.mp4 (which this script opens read-only).
//
//   node scripts/visual-review.js <job dir> [--out <dir>] [--extra 12.5,30.1] [--safe]
//
// --safe: shade the platforms' overlay zones on the review tiles (red, engine/layout.js LAYOUT.safe: top 220,
// bottom from y 1555, the right-hand button column from y 960) with a dashed safe-area outline, plus
// safe_NN_<moment>.png full-size copies. Review output only; the job's video is never touched.
//
// Output (default <job dir>/../_review/<job id>/): sheet.png (5 x 2 tiles, 432x768 each),
// frame_NN_<moment>.png at 1080x1920, moments.json (what was picked and why).
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } }

/** Pick the review moments (seconds in the video) from events + result. Pure, exported for tests. */
function pickMoments(events, result, duration) {
  const ev = Array.isArray(events) ? events : (events && events.events) || [];
  const first = (pred) => ev.find(pred);
  const T = (e) => (e ? e.t : null);
  const end = Number(duration) || (result && result.duration) || (ev.length ? ev[ev.length - 1].t + 3 : 10);
  const out = [];
  const add = (id, t, why) => { if (t == null || !Number.isFinite(t)) return; out.push({ id, t: Math.max(0, Math.min(end - 0.05, t)), why }); };
  add('opening', 0, 'frame 0 (cover / thumbnail)');
  add('overlay_end', 1.75, 'end of the cold-open / pre-fight overlay');
  const hit = first((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT' || e.type === 'TARGET_HIT' || e.type === 'CHALLENGE_HIT');
  add('first_hit', hit && hit.t + 0.12, 'first confirmed hit + popup');
  const ready = first((e) => e.type === 'ABILITY_READY');
  const trig = first((e) => e.type === 'ABILITY_TRIGGERED');
  add('ability_charging', ready ? ready.t - 0.8 : trig ? trig.t - 1.5 : end * 0.3, 'ability meters charging');
  add('ability_activation', trig ? trig.t + 0.2 : ready ? ready.t + 0.1 : end * 0.4, 'ability activation label');
  const miss = first((e) => e.type === 'ABILITY_MISSED' || e.type === 'NEAR_MISS' || e.type === 'MISS');
  add('hit_miss', miss && miss.t + 0.15, 'hit / miss notification');
  const heavy = first((e) => (e.type === 'HEAVY_IMPACT' || e.type === 'CRITICAL_HIT') && (!hit || e.t > hit.t + 0.5)) || hit;
  add('damage_popup', heavy && heavy.t + 0.1, 'damage popup on a heavy hit');
  // Densest second of events (high-intensity combat).
  let best = null, bestN = -1;
  for (const e of ev) { const n = ev.filter((x) => x.t >= e.t && x.t < e.t + 1).length; if (n > bestN) { bestN = n; best = e.t + 0.5; } }
  add('intensity', best, `densest second (${bestN} events)`);
  const ko = first((e) => e.type === 'DEFEATED' || e.type === 'KO' || e.type === 'CHALLENGE_END' || e.type === 'TIME_UP');
  add('ko', ko ? ko.t + 0.25 : end - 3, 'K.O. / end call');
  add('result', end - 0.8, 'result card (before the loop dissolve)');
  return out;
}

function ffprobeDuration(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Number(String(r.stdout).trim()) || null;
}

function main(argv) {
  const jobDir = path.resolve(argv[0] || '');
  if (!argv[0] || !fs.existsSync(path.join(jobDir, 'video.mp4'))) { console.error('usage: node scripts/visual-review.js <job dir> [--out dir] [--extra t1,t2]'); process.exit(2); }
  const opt = (k) => { const i = argv.indexOf(k); return i > 0 ? argv[i + 1] : null; };
  const outDir = path.resolve(opt('--out') || path.join(jobDir, '..', '_review', path.basename(jobDir)));
  fs.mkdirSync(outDir, { recursive: true });
  const video = path.join(jobDir, 'video.mp4');
  const dur = ffprobeDuration(video);
  const moments = pickMoments(readJson(path.join(jobDir, 'events.json')) || [], readJson(path.join(jobDir, 'result.json')), dur);
  for (const t of String(opt('--extra') || '').split(',').filter(Boolean)) moments.push({ id: 'extra', t: Number(t), why: 'requested' });
  const font = process.platform === 'win32' ? 'C\\:/Windows/Fonts/arialbd.ttf' : '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
  const safe = argv.includes('--safe');
  const SZ = require('../engine/layout').LAYOUT.safe;
  // Review-only shading of the platforms' UI zones (never applied to a job video).
  const safeVf = `drawbox=x=0:y=0:w=1080:h=${SZ.top}:color=red@0.32:t=fill,drawbox=x=0:y=${SZ.bottom}:w=1080:h=${1920 - SZ.bottom}:color=red@0.32:t=fill,`
    + `drawbox=x=${SZ.right}:y=${SZ.rightFromY}:w=${1080 - SZ.right}:h=${SZ.bottom - SZ.rightFromY}:color=red@0.32:t=fill,`
    + `drawbox=x=0:y=${SZ.top}:w=1080:h=2:color=yellow@0.9:t=fill,drawtext=fontfile='${font}':text='PLATFORM UI - TOP ${SZ.top} PX':fontsize=30:fontcolor=white:x=24:y=${SZ.top - 44}`;
  for (const f of fs.readdirSync(outDir)) if (/^(frame|tile|safe)_/.test(f)) fs.rmSync(path.join(outDir, f));
  moments.forEach((m, i) => {
    const nn = String(i + 1).padStart(2, '0');
    const full = path.join(outDir, `frame_${nn}_${m.id}.png`);
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', m.t.toFixed(3), '-i', video, '-frames:v', '1', full]);
    const label = `${nn} ${m.id.replace(/_/g, ' ')} ${m.t.toFixed(2)}s`;
    if (safe) spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', full, '-vf', safeVf, path.join(outDir, `safe_${nn}_${m.id}.png`)]);
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', full, '-vf',
      `${safe ? safeVf + ',' : ''}scale=432:768,drawtext=fontfile='${font}':text='${label}':fontsize=22:fontcolor=yellow:box=1:boxcolor=black@0.8:boxborderw=6:x=8:y=h-34`,
      path.join(outDir, `tile_${nn}.png`)]);
  });
  const cols = 5, rows = Math.ceil(moments.length / cols);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '1', '-i', path.join(outDir, 'tile_%02d.png'), '-vf', `tile=${cols}x${rows}:color=0x202020`, '-frames:v', '1', path.join(outDir, 'sheet.png')]);
  for (const f of fs.readdirSync(outDir)) if (/^tile_/.test(f)) fs.rmSync(path.join(outDir, f));
  fs.writeFileSync(path.join(outDir, 'moments.json'), JSON.stringify({ job: path.basename(jobDir), duration: dur, moments }, null, 2) + '\n');
  console.log(path.join(outDir, 'sheet.png'));
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { pickMoments };
