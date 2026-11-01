// Weapon leaderboard renderer (Node side): the same pipeline as the battle Shorts —
// headless Chromium canvas (Playwright) -> JPEG frames piped into FFmpeg segment encoders
// -> concat -> procedural music bed (video/leaderboard_audio.js) muxed as AAC -> ffprobe
// validation. Also renders the Instagram carousel slides as 1080x1350 JPEGs.
//
// The Short opens on a REPLAY: ~2.6 s of the real battle video around the season's biggest
// hit (lb.replay, from <source>/<folder>/video.mp4, with its own sound) under a one-line
// pixel banner, then cuts to the table. New viewers get action on frame 0; without a usable
// battle video the Short is the table alone.
//
// The page is generated in memory and loads the engine's own UMD modules (shapes, glyphs,
// layout, every fighter sprite in engine/objects) plus video/leaderboard_draw.js, so the
// leaderboard uses exactly the battle sprites, colours and bitmap font.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const ff = require('./ffmpeg');
const { launchBrowser } = require('./capture');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'http://pbs.local';
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png' };

/** Reveal timeline (seconds): bottom rank first, #1 last after a short pause, then highlights. */
function timeline(lb, fps = 60) {
  const n = Math.max(1, (lb.standings || []).length);
  const step = Math.min(1.0, 4.0 / Math.max(1, n - 1));
  const rows = new Array(n);
  let t = 0.8;
  for (let i = n - 1; i >= 1; i--) { rows[i] = +t.toFixed(3); t += step; }
  rows[0] = +(n > 1 ? t + 0.5 : 0.8).toFixed(3);
  const hookOut = +(rows[0] - 0.35).toFixed(3);
  const finale = !!(lb.season && lb.season.finale && (lb.standings || []).some((s) => s.champion));
  // finale: the crown drops onto #1, then the two champion lines take the highlights' slots
  const crown = finale ? +(rows[0] + 0.6).toFixed(3) : null;
  const highlights = finale ? [0, 1, 2].map((k) => +(crown + 0.8 + 0.7 * k).toFixed(3)) : [0, 1, 2].map((k) => +(rows[0] + 1.1 + 0.5 * k).toFixed(3));
  const nh = finale ? 2 : Math.min(3, (lb.highlights || []).length);
  const last = nh ? highlights[nh - 1] : rows[0];
  const duration = Math.min(12, Math.max(8, last + 3.0));
  const totalFrames = Math.round(duration * fps);
  return { rows, hookOut, crown, highlights, duration: totalFrames / fps, totalFrames, fps, musicEnd: +(totalFrames / fps - 1.3).toFixed(3) };
}

/** Replay window (seconds in the battle video) around lb.replay's hit, or null. */
const REPLAY = { before: 1.6, length: 2.6 };
function replayWindow(lb, sourceDir, fps = 60) {
  const rp = lb && lb.replay;
  if (!rp || !sourceDir || !rp.folder || !/^\d{4}-\d{2}-\d{2}\/[\w.-]+$/.test(rp.folder)) return null;
  const file = path.join(sourceDir, rp.folder, 'video.mp4');
  if (!fs.existsSync(file)) return null;
  let info = null;
  try { info = ff.probe(file); } catch (_) { return null; }
  const dur = info && Number(info.duration);
  if (!(dur > REPLAY.length + 0.2) || !ff.probeAudio(file)) return null;
  const vfps = Number(info.fps) || rp.fps || 60;
  const hit = rp.frame / (rp.fps || vfps);
  let start = Math.max(0, Math.min(hit - REPLAY.before, dur - REPLAY.length - 0.1));
  start = Math.round(start * vfps) / vfps;                       // on a source frame boundary
  const frames = Math.round(REPLAY.length * fps);
  return { file, start, length: frames / fps, frames, srcFps: vfps, hitAt: +(hit - start).toFixed(3) };
}

function pageHtml() {
  const objs = fs.readdirSync(path.join(ROOT, 'engine', 'objects')).filter((f) => f.endsWith('.js') && f !== 'index.js').sort();
  const scripts = ['/engine/shapes.js', '/engine/glyphs.js', '/engine/layout.js', ...objs.map((f) => `/engine/objects/${f}`), '/video/leaderboard_draw.js'];
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}canvas{display:block}</style></head>
<body><canvas id="stage"></canvas>
${scripts.map((s) => `<script src="${s}"></script>`).join('\n')}
<script>
(function () {
  'use strict';
  const PBS = window.PBS;
  let painter = null, canvas = null;
  async function loadFont() {
    const face = new FontFace('Anton', 'url(/assets/fonts/Anton-Regular.ttf)');
    await face.load(); document.fonts.add(face); await document.fonts.ready;
  }
  const toB64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });
  const encode = (mime, q) => new Promise((ok) => canvas.toBlob(ok, mime, q)).then(toB64);
  window.LB_init = async function (cfg) {
    await loadFont();
    canvas = document.getElementById('stage');
    canvas.width = cfg.width; canvas.height = cfg.height;
    painter = PBS.leaderboard.createPainter(canvas, cfg.data, { objects: PBS.objects, theme: PBS.layout.LAYOUT.theme, watermark: PBS.layout.LAYOUT.watermark });
    return { fonts: document.fonts.check('40px "Anton"'), slides: painter.slides };
  };
  window.LB_frames = async function (start, count, fps, mime, q) {
    const out = [];
    for (let i = 0; i < count; i++) { painter.drawVideoFrame((start + i) / fps); out.push(await encode(mime, q)); }
    return out;
  };
  window.LB_slide = async function (i, q) { painter.drawSlide(i); return encode('image/jpeg', q); };
  window.LB_banner = async function () { painter.drawReplayBanner(); return encode('image/png'); };
  window.LB_ready = true;
})();
</script></body></html>`;
}

async function openLbPage(browser, cfg) {
  const context = await browser.newContext({ viewport: { width: 400, height: 400 }, deviceScaleFactor: 1 });
  const html = pageHtml();
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === 'lb.html') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${ORIGIN}/lb.html`);
  await page.waitForFunction(() => window.LB_ready === true);
  const init = await page.evaluate((c) => window.LB_init(c), cfg);
  if (!init.fonts) throw new Error('Header font failed to load in the browser');
  if (errors.length) throw new Error(`Browser errors: ${errors.join('; ')}`);
  return { page, context, errors, init };
}

/**
 * Render the leaderboard Short.
 * @param o.lb           leaderboard.json data
 * @param o.out          final .mp4 (written only when validation passes)
 * @param o.width, o.height, o.fps  (default 1080x1920 @ 60)
 * @param o.seed         music seed (default: from the date)
 * @returns {Promise<{ok, out, invalidFile?, validation, timeline, totalFrames}>}
 */
async function renderLeaderboardVideo(o) {
  ff.findFfmpeg(); ff.findFfprobe();
  const width = o.width || 1080, height = o.height || 1920, fps = o.fps || 60;
  const T = timeline(o.lb, fps);
  const out = path.resolve(o.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lb-'));
  const base = path.basename(out, '.mp4');
  const silent = path.join(path.dirname(out), `.${base}.partial.mp4`);
  const prog = o.onProgress || (() => {});
  const browser = await launchBrowser();
  const encoders = [];
  try {
    const workers = Math.max(1, Math.min(o.workers || 3, 6));
    const per = Math.ceil(T.totalFrames / workers);
    const ranges = [];
    for (let w = 0; w < workers; w++) {
      const start = w * per, end = Math.min(T.totalFrames, start + per);
      if (end > start) ranges.push({ start, end, file: path.join(tmpDir, `seg${w}.mp4`) });
    }
    let done = 0;
    await Promise.all(ranges.map(async (r) => {
      const { page, context, errors } = await openLbPage(browser, { width, height, data: { lb: o.lb, timeline: T } });
      const enc = ff.startSegmentEncoder(r.file, { fps, crf: 18, preset: 'medium', codec: 'mjpeg' });
      encoders.push(enc);
      for (let f = r.start; f < r.end; f += 12) {
        const n = Math.min(12, r.end - f);
        const frames = await page.evaluate(([s, c, fp]) => window.LB_frames(s, c, fp, 'image/jpeg', 0.95), [f, n, fps]);
        for (const b64 of frames) await enc.write(Buffer.from(b64, 'base64'));
        done += n; prog(done / T.totalFrames);
        if (errors.length) throw new Error(`Browser errors: ${errors.join('; ')}`);
      }
      await enc.finish();
      await context.close();
    }));
    ff.concatSegments(ranges.map((r) => r.file), silent);
  } catch (e) {
    for (const enc of encoders) enc.kill();
    fs.rmSync(silent, { force: true });
    throw e;
  } finally {
    await browser.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  // Music bed + reveal blips, muxed as AAC.
  const audio = require('./leaderboard_audio');
  const wav = path.join(path.dirname(out), `.${base}.wav`);
  const withAudio = path.join(path.dirname(out), `.${base}.av.mp4`);
  try {
    const seed = o.seed != null ? o.seed : audio.seedFor(o.lb.date || o.lb.id || 'lb');
    require('./audio').writeWav(wav, audio.synthesizeLeaderboard(T, { seed }));
    ff.muxAudio(silent, wav, withAudio);
  } finally {
    fs.rmSync(wav, { force: true });
    fs.rmSync(silent, { force: true });
  }
  // Replay intro: real footage of the season's biggest hit, then the table (one re-encode).
  let final = withAudio, totalFrames = T.totalFrames, replay = null;
  const win = o.noReplay ? null : replayWindow(o.lb, o.sourceDir, fps);
  if (win) {
    const banner = path.join(path.dirname(out), `.${base}.banner.png`);
    const joined = path.join(path.dirname(out), `.${base}.joined.mp4`);
    try {
      const b2 = await launchBrowser();
      try {
        const { page, context } = await openLbPage(b2, { width, height, data: { lb: o.lb, timeline: T } });
        fs.writeFileSync(banner, Buffer.from(await page.evaluate(() => window.LB_banner()), 'base64'));
        await context.close();
      } finally { await b2.close().catch(() => {}); }
      composeWithReplay({ win, banner, table: withAudio, out: joined, width, height, fps });
      fs.rmSync(withAudio, { force: true });
      final = joined; totalFrames = win.frames + T.totalFrames;
      replay = { folder: o.lb.replay.folder, start: +win.start.toFixed(3), length: win.length, frames: win.frames, hit_at: win.hitAt };
    } catch (e) {
      if (o.log) o.log(`replay intro skipped: ${String(e.message).split('\n')[0].slice(0, 300)}`);
      fs.rmSync(joined, { force: true });
    } finally { fs.rmSync(banner, { force: true }); }
  }
  const validation = ff.validate(final, { width, height, fps, minDuration: 7, maxDuration: MAX_SECONDS, frames: totalFrames, audio: true });
  const res = { timeline: T, totalFrames, duration: totalFrames / fps, replay };
  if (validation.problems.length) return Object.assign(res, { ok: false, out, invalidFile: final, validation });
  fs.renameSync(final, out);
  return Object.assign(res, { ok: true, out, validation });
}

const MAX_SECONDS = 17;

/**
 * [replay clip + banner overlay, its own audio] ++ [table video + music] -> one H.264/AAC file.
 * Both parts are cut on frame boundaries, so the frame count is exact (validated after).
 */
function composeWithReplay({ win, banner, table, out, width, height, fps }) {
  const { spawnSync } = require('child_process');
  const aud = 'aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const filter = [
    `[0:v]trim=start=${win.start.toFixed(4)}:duration=${win.length.toFixed(4)},setpts=PTS-STARTPTS,fps=${fps},scale=${width}:${height}:flags=bicubic,setsar=1,format=yuv420p,trim=end_frame=${win.frames}[rv]`,
    `[1:v]scale=${width}:${height},format=rgba[bn]`,
    '[rv][bn]overlay=0:0:eof_action=repeat:shortest=1,format=yuv420p[r0]',
    `[0:a]atrim=start=${win.start.toFixed(4)}:duration=${win.length.toFixed(4)},asetpts=PTS-STARTPTS,${aud},apad,atrim=end=${win.length.toFixed(4)}[ra]`,
    `[2:v]setsar=1,format=yuv420p[tv]`,
    `[2:a]${aud}[ta]`,
    '[r0][ra][tv][ta]concat=n=2:v=1:a=1[v][a]',
  ].join(';');
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', win.file, '-loop', '1', '-i', banner, '-i', table,
    '-filter_complex', filter, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out];
  const r = spawnSync(ff.findFfmpeg(), args, { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`replay compose failed: ${(r.stderr || '').slice(-600)}`);
}

/** Render the carousel slides (1080x1350 JPEG) into outDir as 1.jpg, 2.jpg, ... Returns file paths. */
async function renderSlides({ lb, outDir, width = 1080, height = 1350, quality = 0.92 }) {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await launchBrowser();
  try {
    const { page, context, init } = await openLbPage(browser, { width, height, data: { lb, timeline: timeline(lb) } });
    const files = [];
    for (let i = 0; i < init.slides.length; i++) {
      const b64 = await page.evaluate(([k, q]) => window.LB_slide(k, q), [i, quality]);
      const f = path.join(outDir, `${i + 1}.jpg`);
      fs.writeFileSync(f, Buffer.from(b64, 'base64'));
      files.push({ file: f, kind: init.slides[i] });
    }
    await context.close();
    return files;
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Width/height of a baseline or progressive JPEG (SOF0..SOF15 marker), or null if not a JPEG. */
function jpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

module.exports = { renderLeaderboardVideo, renderSlides, timeline, replayWindow, composeWithReplay, jpegSize, pageHtml, REPLAY, MAX_SECONDS };
