// Loudness normalisation (render.loudness, Season 2): two-pass loudnorm to -14 LUFS / -1 dBTP,
// video stream copied, deterministic bytes, QA gate + legacy skip. Short clips only (fast).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Matter = require('matter-js');
const { runHeadless } = require('../engine/battle');
const { loadScenario } = require('../engine/scenario');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const audio = require('../video/audio');
const ff = require('../video/ffmpeg');
const { validateRequest } = require('../service/validate');
const { runQa } = require('../service/qa');
const registry = require('../service/registry');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-loud-'));
const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const SECS = 6;

// A 6 s window of a real battle soundtrack (from 1 s before the first hit), plus a silent
// 64x64 video carrier of the same length.
function fixture() {
  const dir = tmp();
  const { scenario, defs } = loadScenario('sword_vs_bow');
  const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: scenario.seed, fps: 60 });
  const ev = b.state.events;
  const first = ev.find((e) => e.type === 'HIT' || e.type === 'CRITICAL_HIT');
  const f0 = Math.max(0, (first ? first.frame : 120) - 60);
  const win = ev.filter((e) => e.frame >= f0 && e.frame < f0 + SECS * 60).map((e) => Object.assign({}, e, { frame: e.frame - f0 }));
  const maxHp = Object.fromEntries(b.state.combatants.map((c) => [c.name, c.maxHp]));
  const so = { fps: 60, duration: SECS, seed: scenario.seed, maxHp };
  const wavLegacy = path.join(dir, 'legacy.wav');
  const wav = path.join(dir, 'loud.wav');
  audio.writeWav(wavLegacy, audio.synthesize(win, so));
  audio.writeWav(wav, audio.synthesize(win, Object.assign({ musicGain: audio.MUSIC_GAIN_LOUDNESS }, so)));
  const video = path.join(dir, 'carrier.mp4');
  const r = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x16171b:s=64x64:r=30:d=${SECS}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-fflags', '+bitexact', '-flags:v', '+bitexact', video], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { dir, wav, wavLegacy, video, events: win };
}

// Per-packet md5 of the video stream (stream copy, no decode); joined + hashed.
const videoHash = (f) => {
  const r = spawnSync(ff.findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'framemd5', '-'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.ok(lines.length > 0, 'no video packets hashed');
  return crypto.createHash('sha1').update(lines.join('\n')).digest('hex');
};

let F;
test('loudness: a battle mix lands on -14 LUFS, <= -1 dBTP, no clipping; video copied; deterministic', () => {
  F = fixture();
  const raw = ff.measureLoudness(F.wavLegacy);
  assert.ok(raw.I < -17, `raw legacy mix should be quiet (got ${raw.I} LUFS)`); // the problem being solved
  const out1 = path.join(F.dir, 'a.mp4'), out2 = path.join(F.dir, 'b.mp4');
  const rep = ff.normalizeLoudness(F.video, out1, { audioSource: F.wav });
  assert.ok(Math.abs(rep.output.I - -14) <= 0.5, `integrated ${rep.output.I}`);
  assert.ok(rep.output.TP <= -1.0, `true peak ${rep.output.TP}`);
  assert.equal(rep.output.clipped_samples, 0);
  assert.equal(rep.normalization_type, 'linear'); // the final loudnorm pass is a pure gain (no dynamic fallback)
  assert.equal(rep.fallback, false);
  assert.ok(rep.limiter, 'a +8 dB lift on an impact-peaked mix needs the peak limiter');
  // independent re-measure of the written file (the report is not trusted blindly)
  const m = ff.measureLoudness(out1);
  assert.ok(Math.abs(m.I - rep.output.I) < 0.05 && Math.abs(m.TP - rep.output.TP) < 0.05);
  assert.equal(ff.clipStats(out1).clipped, 0);
  // video stream copied bit-for-bit, AAC audio, no leftover .partial
  assert.equal(videoHash(out1), videoHash(F.video));
  assert.equal(ff.probeAudio(out1).codec, 'aac');
  assert.equal(fs.existsSync(out1 + '.partial'), false);
  // same input -> same bytes
  ff.normalizeLoudness(F.video, out2, { audioSource: F.wav });
  assert.equal(sha(out1), sha(out2));
});

test('loudness: impacts keep standing out from the music after normalisation', () => {
  const out = path.join(F.dir, 'a.mp4');
  const before = ff.clarityProfile(ff.decodePcm(F.wavLegacy), F.events, { fps: 60 });
  const after = ff.clarityProfile(ff.decodePcm(out), F.events, { fps: 60 });
  assert.ok(before.impact && after.impact, 'window has impacts');
  // limiting costs some punch; it must stay clearly above the bed (> 3 dB) and not lose more than 6 dB
  assert.ok(after.impact.contrast_db > 3, `impact contrast ${after.impact.contrast_db} dB`);
  assert.ok(before.impact.contrast_db - after.impact.contrast_db < 6, `${before.impact.contrast_db} -> ${after.impact.contrast_db}`);
});

test('loudness: a low-crest input needs no limiter (pure linear gain)', () => {
  const wav = path.join(F.dir, 'tone.wav');
  const n = audio.SR * 4, s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = 0.05 * Math.sin(2 * Math.PI * 440 * i / audio.SR);
  audio.writeWav(wav, s);
  const out = path.join(F.dir, 'tone.mp4');
  const rep = ff.normalizeLoudness(F.video, out, { audioSource: wav });
  assert.equal(rep.limiter, null);
  assert.equal(rep.normalization_type, 'linear');
  assert.ok(Math.abs(rep.output.I - -14) <= 0.5 && rep.output.TP <= -1.0, JSON.stringify(rep.output));
});

test('legacy mix unchanged: musicGain absent = Season 1 synthesis', () => {
  const ev = [{ type: 'HIT', frame: 30, amount: 8, source: 'melee' }];
  const a = audio.synthesize(ev, { fps: 60, duration: 1, seed: 3 });
  const b = audio.synthesize(ev, { fps: 60, duration: 1, seed: 3, musicGain: audio.MUSIC_GAIN });
  assert.deepEqual(Buffer.from(a.buffer), Buffer.from(b.buffer));
});

test('render.loudness: on by default for new requests, boolean only', () => {
  const v = validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 3 } });
  assert.equal(v.ok, true);
  assert.equal(v.render.loudness, true);
  assert.equal(validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 3 }, render: { loudness: false } }).render.loudness, false);
  const bad = validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 3 }, render: { loudness: 'yes' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.path === 'render.loudness'));
});

test('QA: loudness checks pass/fail on the report, legacy jobs skip them', () => {
  const spec = registry.getScenario('sword_vs_bow');
  const base = {
    plan: { fighters: ['sword', 'bow'] }, spec, totalFrames: 600, divergence: null, fightStart: 0.6, events: [],
    summary: { frames: 599, duration: 10, koTime: 9, decision: 'ko', combatants: [{ name: 'sword', hitsLanded: 3, damageDealt: 30 }, { name: 'bow', hitsLanded: 2, damageDealt: 20 }] },
    validation: { problems: [], info: { width: 720, height: 1280, fps: 60, frames: 600, duration: 10, audio: { codec: 'aac' } }, frameStats: [{}] },
  };
  const rep = (I, TP, clipped) => ({ input: { I: -21.5, TP: -1, LRA: 2 }, output: { I, TP, LRA: 1, sample_peak_db: -1.5, clipped_samples: clipped }, gain_db: 7.5, limiter: { ceiling_db: -2 }, normalization_type: 'linear', attempts: 1 });
  const audioChecks = (q) => q.checks.filter((c) => c.group === 'audio');
  const r = { width: 720, height: 1280, fps: 60, audio: true, loudness: true };
  const ok = runQa(Object.assign({ render: r, loudness: rep(-14.1, -1.2, 0) }, base));
  assert.equal(audioChecks(ok).length, 4);
  assert.ok(audioChecks(ok).every((c) => c.pass));
  assert.equal(ok.loudness.integrated_lufs, -14.1);
  assert.equal(ok.loudness.true_peak_dbtp, -1.2);
  const bad = runQa(Object.assign({ render: r, loudness: rep(-16, -0.2, 12) }, base));
  const failed = audioChecks(bad).filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(failed.sort(), ['integrated loudness', 'no clipping', 'true peak']);
  assert.equal(bad.passed, false);
  assert.equal(runQa(Object.assign({ render: r }, base)).passed, false); // loudness asked for but no report
  const legacy = runQa(Object.assign({ render: { width: 720, height: 1280, fps: 60, audio: true } }, base));
  assert.equal(audioChecks(legacy).length, 0);
  assert.equal('loudness' in legacy, false);
});

test.after(() => { if (F) fs.rmSync(F.dir, { recursive: true, force: true }); });
