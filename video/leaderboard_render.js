// Weapon leaderboard renderer (Node side): the same pipeline as the battle Shorts —
// headless Chromium canvas (Playwright) -> JPEG frames piped into FFmpeg segment encoders
// -> concat -> procedural music bed (video/leaderboard_audio.js) muxed as AAC -> ffprobe
// validation. Also renders the Instagram carousel slides as 1080x1350 JPEGs.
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
  const highlights = [0, 1, 2].map((k) => +(rows[0] + 1.1 + 0.5 * k).toFixed(3));
  const nh = Math.min(3, (lb.highlights || []).length);
  const last = nh ? highlights[nh - 1] : rows[0];
  const duration = Math.min(12, Math.max(8, last + 3.0));
  const totalFrames = Math.round(duration * fps);
  return { rows, hookOut, highlights, duration: totalFrames / fps, totalFrames, fps, musicEnd: +(totalFrames / fps - 1.3).toFixed(3) };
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
    painter = PBS.leaderboard.createPainter(canvas, cfg.data, { objects: PBS.objects, theme: PBS.layout.LAYOUT.theme });
    return { fonts: document.fonts.check('40px "Anton"'), slides: painter.slides };
  };
  window.LB_frames = async function (start, count, fps, mime, q) {
    const out = [];
    for (let i = 0; i < count; i++) { painter.drawVideoFrame((start + i) / fps); out.push(await encode(mime, q)); }
    return out;
  };
  window.LB_slide = async function (i, q) { painter.drawSlide(i); return encode('image/jpeg', q); };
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
  const validation = ff.validate(withAudio, { width, height, fps, minDuration: 7, maxDuration: 13, frames: T.totalFrames, audio: true });
  if (validation.problems.length) return { ok: false, out, invalidFile: withAudio, validation, timeline: T, totalFrames: T.totalFrames };
  fs.renameSync(withAudio, out);
  return { ok: true, out, validation, timeline: T, totalFrames: T.totalFrames };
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

module.exports = { renderLeaderboardVideo, renderSlides, timeline, jpegSize, pageHtml };
