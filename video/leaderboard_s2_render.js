// Season 2 leaderboard renderer (Node side). Same pipeline as the Season 1 leaderboard
// (video/leaderboard_render.js): headless Chromium canvas -> JPEG frames -> FFmpeg segment
// encoders -> concat -> procedural music bed (video/leaderboard_audio.js) -> optional replay
// intro (the season's biggest hit, real footage) -> ffprobe validation.
//
// Two videos, both 1080x1920 for YouTube Shorts AND Instagram Reels (one file each):
//   mode 'leaderboard'  replay -> hook -> rows bottom-up -> story cards (rise, fall, streak,
//                       weapon of the week, title race) [-> knockout bracket in week 4/finale]
//   mode 'bracket'      the vertical knockout bracket filling in (semis, final, champion)
// plus the bracket graphic (renderBracketStill: one finished-bracket PNG).
// The painter is video/leaderboard_s2_draw.js (safe zones + one shared text size per row).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const ff = require('./ffmpeg');
const { launchBrowser } = require('./capture');
const R1 = require('./leaderboard_render');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'http://pbs.local';
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png' };
const MIN_SECONDS = 7;
const MAX_SECONDS = 20;                     // replay (2.6 s) + table; Shorts/Reels both allow it
const CARD_SECONDS = 1.9;                   // reading time per story card

/** Does the leaderboard video end on the knockout bracket? (week 4 / finale only) */
const showsBracket = (lb) => !!(lb && lb.bracket && lb.bracket.shown !== false && lb.bracket.matches);

/** Bracket beat times starting at `s` (seconds). */
function bracketBeats(s) {
  const r = (x) => +x.toFixed(3);
  return { start: r(s), sf1: r(s + 0.8), sf2: r(s + 1.3), line1: r(s + 1.8), finIn: r(s + 2.4), finRes: r(s + 3.1), line2: r(s + 3.6), champ: r(s + 3.9), foot: r(s + 4.6) };
}

/**
 * A few frames more so the final file's AAC track (whole 1024-sample frames) overhangs the video
 * by <= 8 ms. A longer overhang makes the container duration exceed the last video frame, and
 * ffmpeg.validate's last-frame sample (duration - 1/fps - 10 ms) then lands after it ("could not
 * decode frame"). `extra` = the replay intro's frames, which are concatenated in front.
 */
function alignAac(n, fps, extra = 0) {
  const SR = 44100;
  const over = (k) => { const s = Math.round(((k + extra) / fps) * SR); return (Math.ceil(s / 1024) * 1024 - s) / SR; };
  let k = n;
  while (k < n + 24 && over(k) > 0.008) k++;
  return k;
}

/**
 * Reveal timeline (seconds, video time of the table part).
 * leaderboard: rows bottom-up (#1 last after a pause), then one story card at a time.
 * bracket: the bracket fills in, then the foot line.
 */
function timelineS2(lb, fps = 60, mode = 'leaderboard', { budget = MAX_SECONDS - R1.REPLAY.length - 0.6, extraFrames = 0 } = {}) {
  const r = (x) => +x.toFixed(3);
  const fit = (n) => alignAac(n, fps, extraFrames);
  if (mode === 'bracket') {
    const B = Object.assign(bracketBeats(0.4), { swap: 0 });
    const duration0 = Math.max(8, B.foot + 2.6);
    const totalFrames = fit(Math.round(duration0 * fps));
    // the music blips land on the results (audio reads rows[] like Season 1)
    return { mode, rows: [B.finRes, B.sf2, B.sf1], hookOut: -1, cards: [], bracket: B, crown: null, highlights: [B.foot],
      duration: totalFrames / fps, totalFrames, fps, musicEnd: r(totalFrames / fps - 1.3) };
  }
  const n = Math.max(1, (lb.standings || []).length);
  const step = Math.min(1.0, 3.0 / Math.max(1, n - 1));
  const rows = new Array(n);
  let t = 0.7;
  for (let i = n - 1; i >= 1; i--) { rows[i] = r(t); t += step; }
  rows[0] = r(n > 1 ? t + 0.4 : 0.7);
  const hookOut = r(rows[0] - 0.35);
  const ncards = (lb.cards || []).length;
  const withBracket = showsBracket(lb);
  const c0 = rows[0] + 0.9;
  // fit everything into the budget: the cards share what is left (never under 1.2 s each).
  // Without the bracket the last card holds 2.4 s; with it every card gets `per`, then the bracket.
  const room = withBracket ? (budget - c0 - (0.3 + 4.6 + 1.8)) / Math.max(1, ncards) : (budget - c0 - 2.4) / Math.max(1, ncards - 1);
  const per = ncards ? Math.max(1.2, Math.min(CARD_SECONDS, room)) : 0;
  const cards = [];
  for (let i = 0; i < ncards; i++) {
    const start = r(c0 + i * per);
    const last = i === ncards - 1;
    cards.push({ start, end: last && !withBracket ? null : r(start + per) });
  }
  let end, bracket = null;
  const afterCards = ncards ? c0 + ncards * per : rows[0] + 1.2;
  if (withBracket) {
    bracket = Object.assign(bracketBeats(afterCards + 0.3), { swap: r(afterCards) });
    end = bracket.foot + 1.8;
  } else end = ncards ? cards[ncards - 1].start + 2.4 : rows[0] + 3.0;
  const totalFrames = fit(Math.round(Math.min(budget, Math.max(8, end)) * fps));
  return { mode, rows, hookOut, cards, bracket, crown: null, highlights: cards.map((c) => c.start).slice(0, 3),
    duration: totalFrames / fps, totalFrames, fps, musicEnd: r(totalFrames / fps - 1.3) };
}

function pageHtml() {
  const objs = fs.readdirSync(path.join(ROOT, 'engine', 'objects')).filter((f) => f.endsWith('.js') && f !== 'index.js').sort();
  const scripts = ['/engine/shapes.js', '/engine/glyphs.js', '/engine/layout.js', ...objs.map((f) => `/engine/objects/${f}`), '/video/leaderboard_s2_draw.js'];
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
    painter = PBS.leaderboardS2.createPainterS2(canvas, cfg.data, { objects: PBS.objects, theme: PBS.layout.LAYOUT.theme, watermark: PBS.layout.LAYOUT.watermark, recordBoxes: !!cfg.recordBoxes });
    return { fonts: document.fonts.check('40px "Anton"'), sizes: JSON.parse(JSON.stringify({ card: painter.sizes.card, bracket: painter.sizes.bracket, table: { nameSize: painter.sizes.table.nameSize, s1: painter.sizes.table.s1, s2: painter.sizes.table.s2, ptsSize: painter.sizes.table.ptsSize } })) };
  };
  window.LB_frames = async function (start, count, fps, mime, q) {
    const out = [];
    for (let i = 0; i < count; i++) { painter.drawVideoFrame((start + i) / fps); out.push(await encode(mime, q)); }
    return out;
  };
  window.LB_boxes = function (times) { return times.map((t) => { painter.drawVideoFrame(t); return painter.boxes.slice(); }); };
  window.LB_stillBoxes = function () { painter.drawBracketStill(); return painter.boxes.slice(); };
  window.LB_banner = async function () { painter.drawReplayBanner(); return encode('image/png'); };
  window.LB_bannerBoxes = function () { painter.drawReplayBanner(); return painter.boxes.slice(); };
  window.LB_still = async function () { painter.drawBracketStill(); return encode('image/png'); };
  window.LB_ready = true;
})();
</script></body></html>`;
}

async function openPage(browser, cfg) {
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
 * Render a Season 2 video (leaderboard or bracket).
 * @param o.lb, o.out, o.mode ('leaderboard'|'bracket'), o.width/height/fps, o.workers, o.sourceDir (replay), o.noReplay, o.log, o.onProgress
 * @returns {Promise<{ok, out, invalidFile?, validation, timeline, totalFrames, duration, replay}>}
 */
async function renderS2Video(o) {
  ff.findFfmpeg(); ff.findFfprobe();
  const width = o.width || 1080, height = o.height || 1920, fps = o.fps || 60;
  const mode = o.mode || 'leaderboard';
  // the replay window is known before rendering, so the table's length can align the audio
  const win = o.noReplay || mode !== 'leaderboard' ? null : R1.replayWindow(o.lb, o.sourceDir, fps);
  const T = timelineS2(o.lb, fps, mode, { extraFrames: win ? win.frames : 0 });
  const data = { lb: o.lb, timeline: T, mode };
  const out = path.resolve(o.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lb2-'));
  const base = path.basename(out, '.mp4');
  const silent = path.join(path.dirname(out), `.${base}.partial.mp4`);
  const prog = o.onProgress || (() => {});
  const browser = await launchBrowser();
  const encoders = [];
  let bannerPng = null;
  try {
    const workers = Math.max(1, Math.min(o.workers || 3, 6));
    const per = Math.ceil(T.totalFrames / workers);
    const ranges = [];
    for (let w = 0; w < workers; w++) {
      const start = w * per, end = Math.min(T.totalFrames, start + per);
      if (end > start) ranges.push({ start, end, file: path.join(tmpDir, `seg${w}.mp4`) });
    }
    let done = 0;
    await Promise.all(ranges.map(async (r, wi) => {
      const { page, context, errors } = await openPage(browser, { width, height, data });
      if (wi === 0 && mode === 'leaderboard') bannerPng = Buffer.from(await page.evaluate(() => window.LB_banner()), 'base64');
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
  const audio = require('./leaderboard_audio');
  const wav = path.join(path.dirname(out), `.${base}.wav`);
  const withAudio = path.join(path.dirname(out), `.${base}.av.mp4`);
  try {
    const seed = o.seed != null ? o.seed : audio.seedFor(`${o.lb.date || o.lb.id || 'lb'}:${mode}`);
    require('./audio').writeWav(wav, audio.synthesizeLeaderboard(T, { seed }));
    ff.muxAudio(silent, wav, withAudio);
  } finally {
    fs.rmSync(wav, { force: true });
    fs.rmSync(silent, { force: true });
  }
  let final = withAudio, totalFrames = T.totalFrames, replay = null;
  if (win && bannerPng) {
    const banner = path.join(path.dirname(out), `.${base}.banner.png`);
    const joined = path.join(path.dirname(out), `.${base}.joined.mp4`);
    try {
      fs.writeFileSync(banner, bannerPng);
      R1.composeWithReplay({ win, banner, table: withAudio, out: joined, width, height, fps });
      fs.rmSync(withAudio, { force: true });
      final = joined; totalFrames = win.frames + T.totalFrames;
      replay = { folder: o.lb.replay.folder, start: +win.start.toFixed(3), length: win.length, frames: win.frames, hit_at: win.hitAt };
    } catch (e) {
      if (o.log) o.log(`replay intro skipped: ${String(e.message).split('\n')[0].slice(0, 300)}`);
      fs.rmSync(joined, { force: true });
    } finally { fs.rmSync(banner, { force: true }); }
  }
  const validation = ff.validate(final, { width, height, fps, minDuration: MIN_SECONDS, maxDuration: MAX_SECONDS, frames: totalFrames, audio: true });
  const res = { timeline: T, totalFrames, duration: totalFrames / fps, replay, offset: replay ? replay.length : 0 };
  if (validation.problems.length) return Object.assign(res, { ok: false, out, invalidFile: final, validation });
  fs.renameSync(final, out);
  return Object.assign(res, { ok: true, out, validation });
}

/** The finished vertical bracket as one PNG (the bracket graphic). */
async function renderBracketStill({ lb, out, width = 1080, height = 1920 }) {
  const browser = await launchBrowser();
  try {
    const { page, context } = await openPage(browser, { width, height, data: { lb, timeline: timelineS2(lb, 60, 'bracket'), mode: 'bracket' } });
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, Buffer.from(await page.evaluate(() => window.LB_still()), 'base64'));
    await context.close();
    return out;
  } finally { await browser.close().catch(() => {}); }
}

/**
 * Bounding boxes of everything drawn at the given times (tests: platform safe zones).
 * Returns { frames: [[box...]...], still: [box...], banner: [box...], sizes }.
 */
async function probeBoxes({ lb, mode = 'leaderboard', times = null, fps = 60 }) {
  const T = timelineS2(lb, fps, mode);
  const ts = times || Array.from({ length: Math.ceil(T.duration * 4) }, (_, i) => i / 4);
  const browser = await launchBrowser();
  try {
    const { page, context, init } = await openPage(browser, { width: 1080, height: 1920, data: { lb, timeline: T, mode }, recordBoxes: true });
    const frames = await page.evaluate((x) => window.LB_boxes(x), ts);
    const still = await page.evaluate(() => window.LB_stillBoxes());
    const banner = await page.evaluate(() => window.LB_bannerBoxes());
    await context.close();
    return { times: ts, frames, still, banner, sizes: init.sizes, timeline: T };
  } finally { await browser.close().catch(() => {}); }
}

module.exports = { alignAac, renderS2Video, renderBracketStill, probeBoxes, timelineS2, bracketBeats, showsBracket, pageHtml, MIN_SECONDS, MAX_SECONDS, CARD_SECONDS };
