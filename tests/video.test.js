'use strict';
// Browser + video tests: Node/Chromium determinism, rendering, FFmpeg, CLI errors, full generate.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Matter = require('matter-js');
const { runHeadless } = require('../engine/battle');
const { loadScenario } = require('../engine/scenario');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const { launchBrowser, openPage, captureVideo } = require('../video/capture');
const ff = require('../video/ffmpeg');

const ROOT = path.resolve(__dirname, '..');
const { scenario, defs } = loadScenario('sword_vs_bow');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-test-'));

test('ffmpeg and ffprobe are available', () => {
  assert.ok(fs.existsSync(ff.findFfmpeg()));
  assert.ok(fs.existsSync(ff.findFfprobe()));
});

test('browser simulation is bit-identical to the Node simulation', async () => {
  const browser = await launchBrowser();
  try {
    const { page } = await openPage(browser, { scenario, defs, seed: 1, fps: 60, width: 108, height: 192 });
    for (const seed of [12345, 2]) {
      const node = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 }).summary();
      const web = await page.evaluate((c) => window.PBS_runHeadless(c), { scenario, defs, seed, fps: 60 });
      assert.deepEqual(web, node);
    }
  } finally {
    await browser.close();
  }
});

test('rendered frames are full-size, non-blank, with no page errors', async () => {
  const browser = await launchBrowser();
  try {
    const { page, errors } = await openPage(browser, { scenario, defs, seed: 12345, fps: 60, width: 720, height: 1280 });
    const [b64] = await page.evaluate(() => window.PBS_renderRange(600, 1, 'image/png'));
    const png = Buffer.from(b64, 'base64');
    assert.equal(png.readUInt32BE(16), 720);
    assert.equal(png.readUInt32BE(20), 1280);
    assert.ok(png.length > 20000);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('capture pipeline produces a valid H.264 segment (short, low-res)', async () => {
  const dir = tmp();
  const out = path.join(dir, 'clip.mp4');
  await captureVideo({ scenario, defs, seed: 3, fps: 30, width: 360, height: 640, totalFrames: 45, outFile: out, workers: 2, crf: 23, preset: 'veryfast' });
  const info = ff.probe(out);
  assert.equal(info.codec, 'h264');
  assert.equal(info.width, 360);
  assert.equal(info.height, 640);
  assert.equal(info.fps, 30);
  assert.equal(info.frames, 45);
  fs.rmSync(dir, { recursive: true, force: true });
});

function cli(args, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'main.js'), ...args], { encoding: 'utf8', env: Object.assign({}, process.env, env), timeout: 600000 });
}

test('CLI: unknown scenario => clear error, no stack trace', () => {
  const r = cli(['generate', '--scenario', 'xyz']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ERROR: Unknown scenario: xyz/);
  assert.match(r.stderr, /- sword_vs_bow/);
  assert.doesNotMatch(r.stderr, /at .*\.js:\d+/);
});

test('CLI: missing FFmpeg => clear error', () => {
  const r = cli(['generate', '--scenario', 'sword_vs_bow'], { FFMPEG_BINARY: path.join(os.tmpdir(), 'no-such-ffmpeg.exe') });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /FFmpeg was not found/);
  assert.doesNotMatch(r.stderr, /at .*\.js:\d+/);
});

test('CLI generate: full battle video passes ffprobe validation', { skip: process.env.PBS_SKIP_SLOW === '1' }, () => {
  const dir = tmp();
  const out = path.join(dir, 'battle.mp4');
  const r = cli(['generate', '--scenario', 'sword_vs_bow', '--seed', '7', '--size', '720x1280', '--output', out]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Complete\./);
  const info = ff.probe(out);
  assert.equal(info.codec, 'h264');
  assert.equal(info.width, 720);
  assert.equal(info.height, 1280);
  assert.equal(info.fps, 60);
  assert.ok(info.duration >= 20 && info.duration <= 60, `duration ${info.duration}`);
  const a = ff.probeAudio(out);
  assert.ok(a && a.codec === 'aac', 'has an AAC soundtrack');
  assert.ok(Math.abs(a.duration - info.duration) < 0.15, `audio ${a.duration}s vs video ${info.duration}s`);
  assert.deepEqual(fs.readdirSync(dir), ['battle.mp4'], 'no temp files left behind');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('soundtrack: every damage event has an audible onset at its exact frame', () => {
  const audio = require('../video/audio');
  const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 12345, fps: 60 });
  const dur = b.state.frame / 60 + 1;
  const pcm = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed: 12345 });
  assert.equal(pcm.length, Math.round(dur * audio.SR));
  const rms = (t0, t1) => {
    let s = 0; const a = Math.max(0, Math.floor(t0 * audio.SR)), z = Math.floor(t1 * audio.SR);
    for (let i = a; i < z; i++) s += pcm[i] * pcm[i];
    return Math.sqrt(s / Math.max(1, z - a));
  };
  const hits = b.state.events.filter((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
  assert.ok(hits.length > 5);
  for (const e of hits) {
    const t = e.frame / 60;
    assert.ok(rms(t, t + 0.04) > 2 * rms(t - 0.05, t - 0.005) || rms(t, t + 0.04) > 0.1, `onset at ${t.toFixed(2)}s`);
  }
  let peak = 0; for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= 0.9 && peak > 0.5, `peak ${peak}`);
});
