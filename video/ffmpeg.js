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

// ---------------------------------------------------------------------------
// Loudness normalisation (render.loudness; Season 2). Feeds play at about -14 LUFS;
// our raw mix sits at about -21 LUFS with a -1 dBFS sample peak, so a plain linear
// +7 dB gain would clip. Chain (all on the lossless source, video stream copied):
//   1. measure      loudnorm print_format=json on the soundtrack
//   2. if linear gain alone fits under the true-peak target: no limiter
//      else peak-limit: 4x oversample, gain, fast look-ahead limiter at `ceiling`,
//      back to 44.1 kHz (only the impact transients are touched; the limiter's
//      gain is re-measured so the result lands on target)
//   3. final pass   loudnorm linear=true with the measured values (a pure gain;
//      ffmpeg reports normalization_type, 'dynamic' = it fell back) -> AAC
//   4. verify       ebur128 integrated / LRA / true peak + decoded clipped samples
//      on the encoded file; if the AAC encode overshot the true-peak target, the
//      limiter ceiling is lowered and the pass is redone (max 3 attempts).
const LOUDNESS = Object.freeze({
  I: -14, TP: -1.0, ceiling: -2.0, attack: 1, release: 20,
  oversample: 176400, sampleRate: 44100, bitrate: '192k', maxAttempts: 4,
});
const dbToLin = (d) => Math.pow(10, d / 20);

function parseLoudnormJson(stderr) {
  const s = stderr || '';
  const i = s.lastIndexOf('{'), j = s.indexOf('}', i);
  if (i < 0 || j < 0) return null;
  try { return JSON.parse(s.slice(i, j + 1)); } catch (_) { return null; }
}

function limiterChain(gainDb, ceilingDb, t = LOUDNESS) {
  return `aresample=${t.oversample},volume=${gainDb.toFixed(3)}dB,` +
    `alimiter=limit=${dbToLin(ceilingDb).toFixed(6)}:attack=${t.attack}:release=${t.release}:level=false:latency=true,` +
    `aresample=${t.sampleRate}`;
}

/** loudnorm measurement pass on a file's first audio stream (after an optional pre-chain). */
function loudnormMeasure(src, pre, t = LOUDNESS, lra = 11) {
  const af = `${pre ? pre + ',' : ''}loudnorm=I=${t.I}:TP=${t.TP}:LRA=${lra}:print_format=json`;
  const r = spawnSync(findFfmpeg(), ['-hide_banner', '-nostats', '-i', src, '-map', '0:a:0', '-af', af, '-f', 'null', '-'], { encoding: 'utf8' });
  const j = r.status === 0 ? parseLoudnormJson(r.stderr) : null;
  if (!j) throw new Error(`loudness measurement failed: ${(r.stderr || '').slice(-400)}`);
  const n = (k) => Number(j[k]);
  return { I: n('input_i'), TP: n('input_tp'), LRA: n('input_lra'), thresh: n('input_thresh'), offset: n('target_offset') };
}

/** EBU R128 summary of a file's audio: integrated (LUFS), loudness range (LU), true peak (dBTP). */
function measureLoudness(file) {
  const r = spawnSync(findFfmpeg(), ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' });
  const s = (r.stderr || '').slice((r.stderr || '').lastIndexOf('Summary:'));
  const g = (re) => { const m = s.match(re); return m ? Number(m[1]) : null; };
  return { I: g(/I:\s+(-?[\d.]+) LUFS/), LRA: g(/LRA:\s+(-?[\d.]+) LU/), TP: g(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}

/** Decode a file's first audio stream to mono float PCM at `sr`. */
function decodePcm(file, sr = LOUDNESS.sampleRate) {
  const r = spawnSync(findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`audio decode failed: ${String(r.stderr).slice(-300)}`);
  const b = Buffer.from(r.stdout);
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
}

/** Clipping on decode: samples at/over full scale, and the sample peak (dBFS). */
function clipStats(file) {
  const a = decodePcm(file);
  let clipped = 0, peak = 0;
  for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v >= 0.9999) clipped++; if (v > peak) peak = v; }
  return { clipped, samplePeak: peak > 0 ? +(20 * Math.log10(peak)).toFixed(2) : -Infinity, samples: a.length };
}

/**
 * Normalise the soundtrack of a muxed MP4. The video stream is copied untouched; the audio
 * is re-encoded once (AAC, same bitrate as muxAudio). `audioSource` (e.g. the lossless WAV the
 * mux was made from) avoids a second AAC generation; default = the input file's own audio.
 * Writes `<outFile>.partial`, verifies it, then renames. Deterministic (bitexact, no metadata).
 * @returns {object} report {target, input, output, gain_db, limiter, normalization_type, fallback, attempts}
 */
function normalizeLoudness(inFile, outFile, { audioSource, target } = {}) {
  const t = Object.assign({}, LOUDNESS, target || {});
  const src = audioSource || inFile;
  const m0 = loudnormMeasure(src, '', t);
  // Keep the loudness range: the LRA target only matters if ffmpeg falls back to dynamic mode.
  const lra = Math.min(50, Math.max(7, Math.ceil(m0.LRA + 1)));
  const fits = (m) => m.TP + (t.I - m.I) <= t.TP;
  let ceiling = t.ceiling, forceLimiter = false, attempt = 0, rep;
  const partial = outFile + '.partial';
  for (;;) {
    attempt++;
    let pre = '', m = m0, limiter = null;
    if (forceLimiter || !fits(m0)) {
      let g = t.I - m0.I;
      for (let k = 0; k < 3; k++) {
        pre = limiterChain(g, ceiling, t);
        m = loudnormMeasure(src, pre, t, lra);
        const err = t.I - m.I;
        if (Math.abs(err) < 0.05) break;
        g += err;
      }
      limiter = { ceiling_db: +ceiling.toFixed(2), pre_gain_db: +g.toFixed(2), attack_ms: t.attack, release_ms: t.release };
    }
    // measured_LRA=0 is loudnorm's "not given" sentinel (it then always goes dynamic), so a
    // perfectly steady input (LRA 0.0) is passed as 0.1; no effect on the gain.
    const second = `${pre ? pre + ',' : ''}loudnorm=I=${t.I}:TP=${t.TP}:LRA=${lra}` +
      `:measured_I=${m.I}:measured_TP=${m.TP}:measured_LRA=${Math.max(0.1, m.LRA)}:measured_thresh=${m.thresh}:offset=${m.offset}` +
      `:linear=true:print_format=json,aresample=${t.sampleRate}`;
    const inputs = src === inFile ? ['-i', inFile] : ['-i', inFile, '-i', src];
    const aMap = src === inFile ? '0:a:0' : '1:a:0';
    const r = spawnSync(findFfmpeg(), [
      '-hide_banner', '-nostats', '-y', ...inputs,
      '-map', '0:v:0', '-map', aMap, '-c:v', 'copy', '-af', second, '-ar', String(t.sampleRate),
      '-c:a', 'aac', '-b:a', t.bitrate, '-shortest', '-map_metadata', '-1', '-map_chapters', '-1',
      '-fflags', '+bitexact', '-flags:a', '+bitexact', '-movflags', '+faststart', '-f', 'mp4', partial,
    ], { encoding: 'utf8' });
    if (r.status !== 0) { fs.rmSync(partial, { force: true }); throw new Error(`loudness normalisation failed: ${(r.stderr || '').slice(-600)}`); }
    const j2 = parseLoudnormJson(r.stderr) || {};
    const out = measureLoudness(partial);
    const clip = clipStats(partial);
    const type = j2.normalization_type || 'unknown';
    rep = {
      target: { I: t.I, TP: t.TP, LRA: lra },
      input: { I: m0.I, TP: m0.TP, LRA: m0.LRA },
      output: { I: out.I, LRA: out.LRA, TP: out.TP, sample_peak_db: clip.samplePeak, clipped_samples: clip.clipped },
      gain_db: +((out.I != null ? out.I : t.I) - m0.I).toFixed(2),
      limiter, normalization_type: type, fallback: type === 'dynamic', attempts: attempt,
    };
    if ((out.TP != null && out.TP <= t.TP && clip.clipped === 0) || attempt >= t.maxAttempts) break;
    // AAC overshoot (or clipping): the encoder's true-peak overshoot is erratic (measured
    // +0.1..+0.9 dB on these mixes), so step the limiter ceiling down a little and redo.
    ceiling -= 0.3 + Math.max(0, (out.TP != null ? out.TP - t.TP : 0) / 2);
    forceLimiter = true;
  }
  fs.renameSync(partial, outFile);
  return rep;
}

/**
 * Impact clarity of a mono soundtrack: per sound category, the median level (dB RMS) of the
 * 60 ms after each event minus the 150 ms ending 20 ms before it. Gain-invariant, so a pure
 * level change keeps it; a lower number = the sound stands out less from the music under it.
 */
const CLARITY_CATEGORIES = {
  impact: ['HIT', 'CRITICAL_HIT', 'HAZARD_HIT'],
  clink: ['DEFLECT', 'BLOCK', 'CLASH', 'RICOCHET'],
  fire: ['FIRE'],
  ability: ['ABILITY_TRIGGERED', 'ABILITY_HIT'],
};
function clarityProfile(samples, events, { fps, sr = LOUDNESS.sampleRate } = {}) {
  const W = Math.round(0.06 * sr), PRE = Math.round(0.15 * sr), GAP = Math.round(0.02 * sr);
  const rms = (s0, n) => { let q = 0, c = 0; for (let i = Math.max(0, s0); i < s0 + n && i < samples.length; i++) { q += samples[i] * samples[i]; c++; } return c ? Math.sqrt(q / c) : 0; };
  const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const out = {};
  for (const [k, types] of Object.entries(CLARITY_CATEGORIES)) {
    const ds = events.filter((e) => types.includes(e.type)).map((e) => {
      const s0 = Math.floor((e.frame / fps) * sr);
      return s0 - GAP - PRE < 0 ? null : db(rms(s0, W)) - db(rms(s0 - GAP - PRE, PRE));
    }).filter((d) => d != null);
    if (ds.length) out[k] = { n: ds.length, contrast_db: +med(ds).toFixed(2) };
  }
  return out;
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

module.exports = {
  FFMPEG_MISSING, findFfmpeg, findFfprobe, startSegmentEncoder, concatSegments, muxAudio, probe, probeAudio, validate, frameStats,
  LOUDNESS, normalizeLoudness, loudnormMeasure, measureLoudness, clipStats, decodePcm, clarityProfile, limiterChain, parseLoudnormJson,
};
