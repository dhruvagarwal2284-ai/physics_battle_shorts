// FFmpeg / ffprobe helpers: locate binaries, segment encoder, concat, probe, validate.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { UserError } = require('../engine/scenario');

const FFMPEG_MISSING = 'FFmpeg was not found.\nInstall FFmpeg and ensure it is available on PATH.';

function which(bin) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, bin + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch (_) { /* keep looking */ }
    }
  }
  return null;
}

function findFfmpeg() {
  const env = process.env.FFMPEG_BINARY;
  if (env) {
    if (fs.existsSync(env)) return env;
    throw new UserError(`FFMPEG_BINARY points to a missing file: ${env}\n${FFMPEG_MISSING}`);
  }
  const p = which('ffmpeg');
  if (!p) throw new UserError(FFMPEG_MISSING);
  return p;
}

function findFfprobe() {
  const env = process.env.FFPROBE_BINARY;
  if (env && fs.existsSync(env)) return env;
  const p = which('ffprobe');
  if (p) return p;
  const ff = findFfmpeg();
  const guess = path.join(path.dirname(ff), path.basename(ff).replace('ffmpeg', 'ffprobe'));
  if (fs.existsSync(guess)) return guess;
  throw new UserError('ffprobe was not found (it ships with FFmpeg); cannot validate the output.');
}

/** Start an ffmpeg process that turns piped PNG/JPEG frames into an H.264 segment. */
function startSegmentEncoder(outFile, { fps, crf = 18, preset = 'medium', codec = 'png' }) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-c:v', codec, '-framerate', String(fps), '-i', '-',
    '-an', '-c:v', 'libx264', '-preset', preset, '-crf', String(crf),
    '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-r', String(fps), '-video_track_timescale', String(fps * 256),
    outFile,
  ];
  const proc = spawn(findFfmpeg(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-1500)}`))));
  });
  // Swallow EPIPE here; the close handler reports the real error.
  proc.stdin.on('error', () => {});
  return {
    write(buf) {
      return new Promise((resolve) => (proc.stdin.write(buf) ? resolve() : proc.stdin.once('drain', resolve)));
    },
    async finish() { proc.stdin.end(); await done; },
    kill() { try { proc.kill('SIGKILL'); } catch (_) { /* already gone */ } },
  };
}

function concatSegments(segments, outFile, { faststart = true } = {}) {
  const list = outFile + '.txt';
  fs.writeFileSync(list, segments.map((s) => `file '${s.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy'];
  if (faststart) args.push('-movflags', '+faststart');
  args.push(outFile);
  const r = spawnSync(findFfmpeg(), args, { encoding: 'utf8' });
  fs.rmSync(list, { force: true });
  if (r.status !== 0) throw new Error(`ffmpeg concat failed: ${r.stderr}`);
}

/** Mux a WAV soundtrack into an existing video (video stream copied, audio -> AAC). */
function muxAudio(videoFile, wavFile, outFile) {
  const r = spawnSync(findFfmpeg(), [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', videoFile, '-i', wavFile,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest',
    '-movflags', '+faststart', outFile,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg audio mux failed: ${r.stderr}`);
}

function probeAudio(file) {
  const r = spawnSync(findFfprobe(), ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const s = (JSON.parse(r.stdout).streams || [])[0];
  return s ? { codec: s.codec_name, sampleRate: Number(s.sample_rate), duration: Number(s.duration) } : null;
}

function probe(file) {
  const r = spawnSync(findFfprobe(), [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,pix_fmt,nb_read_frames:format=duration',
    '-of', 'json', file,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe could not read ${file}: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const s = (j.streams || [])[0];
  if (!s) throw new Error(`${file} has no video stream`);
  const rate = (str) => { const [a, b] = str.split('/').map(Number); return b ? a / b : 0; };
  return {
    codec: s.codec_name, width: s.width, height: s.height, pixFmt: s.pix_fmt,
    fps: rate(s.r_frame_rate), avgFps: rate(s.avg_frame_rate),
    frames: Number(s.nb_read_frames || 0), duration: Number(j.format.duration),
  };
}

/** Mean luma + std-dev of a single decoded frame (to catch blank/black frames). */
function frameStats(file, t) {
  const r = spawnSync(findFfmpeg(), [
    '-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', 'scale=108:192,format=gray', '-f', 'rawvideo', '-',
  ], { maxBuffer: 1 << 24 });
  if (r.status !== 0 || !r.stdout || !r.stdout.length) return null;
  const px = r.stdout;
  let sum = 0, sq = 0;
  for (const v of px) { sum += v; sq += v * v; }
  const mean = sum / px.length;
  return { mean, std: Math.sqrt(Math.max(0, sq / px.length - mean * mean)) };
}

/** Full decode pass: returns ffmpeg's error output (empty = clean). */
function decodeErrors(file) {
  const r = spawnSync(findFfmpeg(), ['-hide_banner', '-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return (r.stderr || '').trim();
}

function validate(file, expect) {
  const problems = [];
  if (!fs.existsSync(file)) return { problems: ['output file does not exist'], info: null };
  if (fs.statSync(file).size < 10000) problems.push('output file is suspiciously small');
  const info = probe(file);
  if (info.codec !== 'h264') problems.push(`codec ${info.codec}, expected h264`);
  if (info.width !== expect.width || info.height !== expect.height) problems.push(`size ${info.width}x${info.height}, expected ${expect.width}x${expect.height}`);
  if (Math.abs(info.fps - expect.fps) > 0.01) problems.push(`fps ${info.fps}, expected ${expect.fps}`);
  if (info.duration < expect.minDuration || info.duration > expect.maxDuration) problems.push(`duration ${info.duration.toFixed(2)}s outside ${expect.minDuration}-${expect.maxDuration}s`);
  if (expect.frames && info.frames !== expect.frames) problems.push(`decoded ${info.frames} frames, expected ${expect.frames}`);
  const errs = decodeErrors(file);
  if (errs) problems.push(`decode errors: ${errs.slice(0, 300)}`);
  if (expect.audio) {
    const a = probeAudio(file);
    if (!a) problems.push('audio stream missing');
    else if (a.codec !== 'aac') problems.push(`audio codec ${a.codec}, expected aac`);
    info.audio = a;
  }
  const samples = [0.5, info.duration * 0.25, info.duration * 0.5, info.duration * 0.75, Math.max(0, info.duration - 1 / expect.fps - 0.01)];
  const stats = samples.map((t) => ({ t, s: frameStats(file, t) }));
  for (const { t, s } of stats) {
    if (!s) problems.push(`could not decode frame at ${t.toFixed(2)}s`);
    else if (s.std < 8 || s.mean < 20) problems.push(`frame at ${t.toFixed(2)}s looks blank (mean ${s.mean.toFixed(0)}, std ${s.std.toFixed(1)})`);
  }
  return { problems, info, frameStats: stats };
}

module.exports = { FFMPEG_MISSING, findFfmpeg, findFfprobe, startSegmentEncoder, concatSegments, muxAudio, probe, probeAudio, validate, frameStats };
