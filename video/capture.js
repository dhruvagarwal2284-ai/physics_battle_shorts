// Playwright capture: render the canvas frame-by-frame in headless Chromium
// (only the canvas pixels — no browser chrome, no desktop) and pipe the frames
// into FFmpeg. The frame range is split across N parallel pages; each page
// re-simulates deterministically from frame 0 to its start frame, so all
// segments are cuts of the same battle. Segments are then concatenated.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT } = require('../engine/scenario');
const ff = require('./ffmpeg');

const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json',
  '.ttf': 'font/ttf', '.png': 'image/png',
};
const ORIGIN = 'http://pbs.local';

async function launchBrowser() {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (e) {
    const { UserError } = require('../engine/scenario');
    throw new UserError('Playwright is not installed. Run: npm install');
  }
  try {
    return await chromium.launch({ headless: true, args: ['--disable-gpu-vsync', '--force-device-scale-factor=1'] });
  } catch (e) {
    const { UserError } = require('../engine/scenario');
    if (/Executable doesn't exist|browserType.launch/.test(e.message)) {
      throw new UserError('Playwright Chromium is not installed. Run: npx playwright install chromium');
    }
    throw e;
  }
}

async function openPage(browser, cfg) {
  const context = await browser.newContext({ viewport: { width: 400, height: 400 }, deviceScaleFactor: 1 });
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(ROOT, rel || 'web/index.html');
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return route.fulfill({ status: 404, body: 'not found' });
    }
    return route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${ORIGIN}/web/index.html`);
  await page.waitForFunction(() => window.PBS_ready === true);
  const init = await page.evaluate((c) => window.PBS_init(c), cfg);
  if (!init.fonts) throw new Error('Header font failed to load in the browser');
  if (errors.length) throw new Error(`Browser errors: ${errors.join('; ')}`);
  return { page, context, errors };
}

/**
 * @param {object} o
 * @param {object} o.scenario, o.defs
 * @param {number} o.seed, o.fps, o.width, o.height
 * @param {number} o.totalFrames            number of frames to capture
 * @param {string} o.outFile
 * @param {number} [o.workers]
 * @param {function} [o.onProgress]         (fraction) => void
 */
async function captureVideo(o) {
  const workers = Math.max(1, Math.min(o.workers || Math.min(6, Math.max(1, os.cpus().length - 2)), 8));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-'));
  const cfg = { scenario: o.scenario, defs: o.defs, seed: o.seed, fps: o.fps, width: o.width, height: o.height };
  const browser = await launchBrowser();
  const encoders = [];
  try {
    // Contiguous chunks, one per worker.
    const per = Math.ceil(o.totalFrames / workers);
    const ranges = [];
    for (let w = 0; w < workers; w++) {
      const start = w * per, end = Math.min(o.totalFrames, start + per);
      if (end > start) ranges.push({ start, end, file: path.join(tmpDir, `seg${String(w).padStart(2, '0')}.mp4`) });
    }
    const done = new Array(ranges.length).fill(0);
    const report = () => o.onProgress && o.onProgress(done.reduce((a, b) => a + b, 0) / o.totalFrames);
    const batch = 12;
    // Frame transport: JPEG q0.95 is ~2x faster to encode than PNG in Chromium and
    // indistinguishable after H.264 (crf 18) compression; PNG stays available.
    const mime = o.transport === 'png' ? 'image/png' : 'image/jpeg';
    const summaries = await Promise.all(ranges.map(async (r, idx) => {
      const { page, context, errors } = await openPage(browser, cfg);
      const enc = ff.startSegmentEncoder(r.file, { fps: o.fps, crf: o.crf, preset: o.preset, codec: mime === 'image/png' ? 'png' : 'mjpeg' });
      encoders.push(enc);
      for (let f = r.start; f < r.end; f += batch) {
        const n = Math.min(batch, r.end - f);
        const frames = await page.evaluate(([s, c, m]) => window.PBS_renderRange(s, c, m, 0.95), [f, n, mime]);
        for (const b64 of frames) await enc.write(Buffer.from(b64, 'base64'));
        done[idx] += n;
        report();
        if (errors.length) throw new Error(`Browser errors: ${errors.join('; ')}`);
      }
      await enc.finish();
      const summary = idx === ranges.length - 1 ? await page.evaluate(() => window.PBS_summary()) : null;
      await context.close();
      return summary;
    }));
    ff.concatSegments(ranges.map((r) => r.file), o.outFile);
    return { browserSummary: summaries[summaries.length - 1], workers: ranges.length };
  } catch (e) {
    for (const enc of encoders) enc.kill();
    throw e;
  } finally {
    await browser.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Render a few specific frames to PNG files (for visual inspection / thumbnails). */
async function captureStills(o, frames, outDir) {
  const browser = await launchBrowser();
  try {
    const { page, context } = await openPage(browser, { scenario: o.scenario, defs: o.defs, seed: o.seed, fps: o.fps, width: o.width, height: o.height });
    const files = [];
    for (const f of [...frames].sort((a, b) => a - b)) {
      const [b64] = await page.evaluate((s) => window.PBS_renderRange(s, 1, 'image/png'), f);
      const file = path.join(outDir, `frame_${String(f).padStart(5, '0')}.png`);
      fs.writeFileSync(file, Buffer.from(b64, 'base64'));
      files.push(file);
    }
    await context.close();
    return files;
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { captureVideo, captureStills, launchBrowser, openPage };
