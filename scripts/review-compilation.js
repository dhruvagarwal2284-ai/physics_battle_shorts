#!/usr/bin/env node
// Review compilation: joins rendered jobs into ONE review MP4 for a human check, with a short slate card
// (label, job id, seed) BEFORE each clip. The clips themselves are copied frame-for-frame (re-encoded
// only to a common format); nothing is ever drawn on them, and the job folders are opened read-only
// (their video.mp4 hashes are checked before and after). Never use the output for publishing.
//
//   node scripts/review-compilation.js --out <dir> <label>=<job dir> [<label>=<job dir> ...]
//
// Writes <out>/REVIEW_compilation.mp4, <out>/review.md (segment start times + job facts), and copies each
// clip unchanged as <out>/<n>_<job id>.mp4.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const SLATE_S = 1.5;

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const within = (child, parent) => { const rel = path.relative(path.resolve(parent), path.resolve(child)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

/**
 * Validate inputs and build the segment plan (pure; tested). items: [{ label, dir }].
 * Throws when the output folder is (inside) a job folder or a job folder is inside the output folder,
 * or when a label carries characters that could reach a filter expression.
 */
function planReview(items, outDir) {
  if (!items.length) throw new Error('no clips');
  const segs = [];
  items.forEach((it, i) => {
    if (!/^[A-Za-z0-9 .,#()/+-]{1,60}$/.test(it.label)) throw new Error(`label ${i + 1}: use letters, digits, spaces and .,#()/+- only`);
    if (within(outDir, it.dir) || within(it.dir, outDir)) throw new Error(`output folder must be outside the job folder ${it.dir}`);
    segs.push({ kind: 'slate', index: i + 1, label: it.label, seconds: SLATE_S });
    segs.push({ kind: 'clip', index: i + 1, dir: it.dir, video: path.join(it.dir, 'video.mp4'), filter: 'scale=1080:1920,fps=60,format=yuv420p' });
  });
  return segs;
}

function ff(args) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
}

function main(argv) {
  const oi = argv.indexOf('--out');
  if (oi < 0 || !argv[oi + 1]) { console.error('usage: node scripts/review-compilation.js --out <dir> <label>=<job dir> ...'); process.exit(2); }
  const outDir = path.resolve(argv[oi + 1]);
  const items = argv.filter((a, i) => i !== oi && i !== oi + 1).map((a) => { const k = a.indexOf('='); return { label: a.slice(0, k), dir: path.resolve(a.slice(k + 1)) }; });
  const segs = planReview(items, outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const before = new Map(items.map((it) => [it.dir, sha(path.join(it.dir, 'video.mp4'))]));
  const font = process.platform === 'win32' ? 'C\\:/Windows/Fonts/arialbd.ttf' : '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
  const parts = [], md = ['# Review compilation (NOT for publishing)', '', '| # | starts at | label | job | seed | matchup | arena | winner |', '|---|---|---|---|---|---|---|---|'];
  let t = 0;
  segs.forEach((sg, k) => {
    const f = path.join(outDir, `_seg_${String(k).padStart(2, '0')}.mp4`);
    if (sg.kind === 'slate') {
      const it = items[sg.index - 1], bj = JSON.parse(fs.readFileSync(path.join(it.dir, 'battle.json'), 'utf8'));
      const sub = `${bj.job_id}  seed ${bj.plan.seed}`.replace(/[^A-Za-z0-9 _.-]/g, '');
      ff(['-f', 'lavfi', '-i', `color=c=0x101114:s=1080x1920:r=60:d=${SLATE_S}`, '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo`, '-t', String(SLATE_S),
        '-vf', `drawtext=fontfile='${font}':text='REVIEW ${sg.index}/${items.length}':fontsize=56:fontcolor=0x9a9ea8:x=(w-text_w)/2:y=760,drawtext=fontfile='${font}':text='${sg.label}':fontsize=64:fontcolor=white:x=(w-text_w)/2:y=860,drawtext=fontfile='${font}':text='${sub}':fontsize=34:fontcolor=0x9a9ea8:x=(w-text_w)/2:y=960`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-shortest', f]);
      t += SLATE_S;
    } else {
      const bj = JSON.parse(fs.readFileSync(path.join(sg.dir, 'battle.json'), 'utf8'));
      const res = fs.existsSync(path.join(sg.dir, 'result.json')) ? JSON.parse(fs.readFileSync(path.join(sg.dir, 'result.json'), 'utf8')) : {};
      const copy = path.join(outDir, `${sg.index}_${bj.job_id}.mp4`);
      fs.copyFileSync(sg.video, copy);
      ff(['-i', sg.video, '-vf', sg.filter, '-af', 'aresample=48000,aformat=channel_layouts=stereo', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-b:a', '160k', f]);
      const d = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout) || 0;
      md.push(`| ${sg.index} | ${t.toFixed(1)} s | ${items[sg.index - 1].label} | ${bj.job_id} | ${bj.plan.seed} | ${bj.plan.scenario_id} | ${bj.plan.arena} | ${(res.winner || res.decision || '').toString()} |`);
      t += d;
    }
    parts.push(f);
  });
  const list = path.join(outDir, '_concat.txt');
  fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n') + '\n');
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', path.join(outDir, 'REVIEW_compilation.mp4')]);
  for (const p of parts.concat([list])) fs.rmSync(p, { force: true });
  for (const it of items) if (sha(path.join(it.dir, 'video.mp4')) !== before.get(it.dir)) throw new Error(`input changed: ${it.dir}`);
  fs.writeFileSync(path.join(outDir, 'review.md'), md.join('\n') + '\n\nSlates are review-only. The numbered copies next to this file are the unaltered job videos.\n');
  console.log(path.join(outDir, 'REVIEW_compilation.mp4'));
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { planReview, SLATE_S };
