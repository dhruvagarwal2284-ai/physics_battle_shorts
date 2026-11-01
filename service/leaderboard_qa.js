// QA gate for a weekly leaderboard snapshot. A snapshot is only "complete" (and only then
// served for upload / posting) when every check passes:
//   data    a season running, at least one complete round, standings present, honest packaging
//   files   leaderboard.json, metadata.json, video.mp4, thumbnail.png, slides/<n>.jpg exist
//   video   ffprobe: h264, expected size, fps, exact frame count, 7-17 s, AAC audio, clean decode,
//           non-blank frames (video/ffmpeg.js validate())
//   slides  1..10 JPEG files (Instagram rejects PNG), each exactly 1080x1350 (4:5), <= 8 MB
'use strict';

const fs = require('fs');
const path = require('path');
const { jpegSize } = require('../video/leaderboard_render');

const SLIDE_W = 1080, SLIDE_H = 1350, MAX_SLIDES = 10, MAX_SLIDE_BYTES = 8 * 1024 * 1024;
const MAX_SECONDS = 17; // replay of the season's biggest hit (<= 3 s) + the table (8-13 s)

function slideChecks(dir, slideFiles) {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ group: 'slides', name, pass: !!pass, detail });
  add('slide count', slideFiles.length >= 1 && slideFiles.length <= MAX_SLIDES, `${slideFiles.length} slides (allowed 1-${MAX_SLIDES})`);
  slideFiles.forEach((rel, i) => {
    const f = path.join(dir, rel);
    if (!/^slides\/\d{1,2}\.jpg$/.test(rel) || !fs.existsSync(f)) { add(`slide ${i + 1}`, false, `${rel} missing`); return; }
    const buf = fs.readFileSync(f);
    const sz = jpegSize(buf);
    add(`slide ${i + 1}`, sz && sz.width === SLIDE_W && sz.height === SLIDE_H && buf.length <= MAX_SLIDE_BYTES,
      sz ? `JPEG ${sz.width}x${sz.height}, ${(buf.length / 1024).toFixed(0)} KB` : 'not a JPEG');
  });
  return checks;
}

/**
 * @param o.dir         snapshot folder
 * @param o.lb          leaderboard.json data
 * @param o.metadata    metadata.json data
 * @param o.validation  ffmpeg validate() result of the video (or null when the render failed)
 * @param o.render      {width, height, fps}
 * @param o.totalFrames expected frame count
 * @param o.slides      slide paths relative to dir (e.g. ['slides/1.jpg', ...])
 */
function runLeaderboardQa(o) {
  const checks = [];
  const add = (group, name, pass, detail) => checks.push({ group, name, pass: !!pass, detail });
  const lb = o.lb || {};
  const S = lb.season || {};
  add('data', 'season running', S.n >= 1, S.n >= 1 ? `season ${S.n} week ${S.week}` : 'season 1 has not started');
  add('data', 'complete rounds', S.rounds >= 1 && lb.total_battles >= 1, `${S.rounds || 0} complete rounds, ${lb.total_battles || 0} battles counted`);
  add('data', 'standings', Array.isArray(lb.standings) && lb.standings.length >= 1, `${(lb.standings || []).length} weapons ranked`);
  const probs = (o.metadata && o.metadata.packaging && o.metadata.packaging.problems) || ['metadata missing'];
  add('data', 'honest packaging', o.metadata && o.metadata.title && probs.length === 0, probs.join('; ') || o.metadata.title);
  for (const f of ['leaderboard.json', 'metadata.json', 'video.mp4', 'thumbnail.png']) {
    const p = path.join(o.dir, f);
    add('file', f, fs.existsSync(p) && fs.statSync(p).size > 0, fs.existsSync(p) ? `${fs.statSync(p).size} bytes` : 'missing');
  }
  const v = o.validation;
  if (!v) add('video', 'rendered', false, 'no validation result');
  else {
    const info = v.info || {};
    add('video', 'valid file', v.problems.length === 0, v.problems.join('; ') || 'ffprobe + full decode clean');
    add('video', 'dimensions', info.width === o.render.width && info.height === o.render.height, `${info.width}x${info.height}`);
    add('video', 'fps', Math.abs((info.fps || 0) - o.render.fps) < 0.01, `${info.fps}`);
    add('video', 'frame count', info.frames === o.totalFrames, `${info.frames} (expected ${o.totalFrames})`);
    add('video', 'duration', info.duration >= 7 && info.duration <= MAX_SECONDS, `${info.duration != null ? info.duration.toFixed(2) : '?'} s (allowed 7-${MAX_SECONDS})`);
    add('video', 'audio track', info.audio && info.audio.codec === 'aac', info.audio ? info.audio.codec : 'missing');
  }
  for (const c of slideChecks(o.dir, o.slides || [])) checks.push(c);
  const failed = checks.filter((c) => !c.pass);
  return { passed: failed.length === 0, checks, failed: failed.map((c) => `${c.name}: ${c.detail}`) };
}

module.exports = { runLeaderboardQa, slideChecks, SLIDE_W, SLIDE_H, MAX_SLIDES };
