// The one video pipeline, shared by the CLI (`node main.js generate`) and the
// engine service (service/worker.js):
//
//   simulate (Node pre-pass) -> render (Playwright, N workers, piped to FFmpeg)
//   -> soundtrack mux -> validate (ffprobe + decode + blank-frame checks)
//
// No network, no LLM: given {scenario, defs, seed} it is fully deterministic.
'use strict';

const fs = require('fs');
const path = require('path');

function headless(scenario, defs, seed, fps) {
  const Matter = require('matter-js');
  const { runHeadless } = require('../engine/battle');
  const objects = require('../engine/objects');
  const { LAYOUT } = require('../engine/layout');
  return runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps });
}

/** Browser copy of the simulation must agree with the Node pre-pass. Returns a problem string or null. */
function divergence(sm, bs, totalFrames) {
  if (!bs) return null;
  if (bs.winner !== sm.winner || bs.frames + 1 < totalFrames - 1 || JSON.stringify(bs.combatants) !== JSON.stringify(sm.combatants)) {
    return 'browser simulation diverged from the Node pre-pass\n' +
      '  node:    ' + JSON.stringify({ frames: sm.frames, winner: sm.winner, c: sm.combatants }) + '\n' +
      '  browser: ' + JSON.stringify({ frames: bs.frames, winner: bs.winner, c: bs.combatants });
  }
  return null;
}

/**
 * @param {object} o
 * @param {object} o.scenario, o.defs        resolved scenario + object data
 * @param {number} o.seed, o.fps, o.width, o.height
 * @param {string} o.out                     final .mp4 path (written only if validation passes)
 * @param {boolean} [o.audio=true]
 * @param {boolean} [o.music=true]            music bed under the SFX (video/music.js)
 * @param {boolean} [o.loudness=false]        two-pass loudness normalisation (-14 LUFS, -1 dBTP; ffmpeg.normalizeLoudness)
 * @param {number} [o.workers]
 * @param {object} [o.expect]                extra validate() expectations (minDuration, maxDuration)
 * @param {function} [o.onPhase]             (phase, info) => void   simulating|simulated|rendering|encoding|validating
 * @param {function} [o.onProgress]          (phase, fraction) => void
 * @returns {Promise<{ok, battle, summary, totalFrames, validation, workers, divergence, out, invalidFile?}>}
 */
async function produceVideo(o) {
  const ff = require('./ffmpeg');
  ff.findFfmpeg(); // fail fast
  ff.findFfprobe();
  const phase = o.onPhase || (() => {});
  const prog = o.onProgress || (() => {});
  const { scenario, defs, seed, fps, width, height } = o;
  const out = path.resolve(o.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });

  phase('simulating');
  const battle = headless(scenario, defs, seed, fps);
  const summary = battle.summary();
  const totalFrames = summary.frames + 1; // frame 0 (intro) .. final frame
  // Result card height from this pre-pass: the height that stays clear of the fighters for the whole hold
  // after the K.O. (presentation only; the render pass reads scenario.result_band, engine/fx.js).
  // Likewise the pre-fight card's height (scenario.prefight_slot: clear of everything for its whole display
  // time, or -1 = not shown) and the cold-open / objective line's (scenario.hook_slot): clearest while it shows.
  require('../engine/fx').applyPrePass(battle.state, scenario);
  prog('simulating', 1);
  phase('simulated', { summary, totalFrames });

  const { captureVideo } = require('./capture');
  const base = path.basename(out, '.mp4');
  const tmpOut = path.join(path.dirname(out), `.${base}.partial.mp4`);
  phase('rendering');
  let cap;
  try {
    cap = await captureVideo({
      scenario, defs, seed, fps, width, height, totalFrames, outFile: tmpOut,
      workers: o.workers, crf: 18, preset: 'medium', onProgress: (f) => prog('rendering', f),
    });
  } catch (e) {
    fs.rmSync(tmpOut, { force: true });
    throw e;
  }
  const div = divergence(summary, cap.browserSummary, totalFrames);

  phase('encoding');
  let finalTmp = tmpOut;
  let loudness = null;
  if (o.audio !== false) {
    // Event-synchronised soundtrack, placed by the exact frame of each combat event.
    const audio = require('./audio');
    const wav = path.join(path.dirname(out), `.${base}.wav`);
    const withAudio = path.join(path.dirname(out), `.${base}.av.mp4`);
    try {
      const maxHp = Object.fromEntries(battle.state.combatants.map((c) => [c.name, c.maxHp]));
      const so = { fps, duration: totalFrames / fps, seed, bannerDelay: 0.55, music: o.music !== false, maxHp };
      if (o.loudness) so.musicGain = audio.MUSIC_GAIN_LOUDNESS;
      audio.writeWav(wav, audio.synthesize(battle.state.events, so));
      if (o.loudness) {
        // Two-pass loudness normalisation straight from the lossless WAV (one AAC generation,
        // video stream copied): -14 LUFS integrated, <= -1 dBTP. Report goes to res.loudness.
        loudness = ff.normalizeLoudness(tmpOut, withAudio, { audioSource: wav });
      } else {
        ff.muxAudio(tmpOut, wav, withAudio);
      }
      fs.rmSync(tmpOut, { force: true });
      finalTmp = withAudio;
    } finally {
      fs.rmSync(wav, { force: true });
    }
  }
  prog('encoding', 1);

  phase('validating');
  const expect = Object.assign({ minDuration: 20, maxDuration: 65 }, o.expect || {});
  const validation = ff.validate(finalTmp, { width, height, fps, minDuration: expect.minDuration, maxDuration: expect.maxDuration, frames: totalFrames, audio: finalTmp !== tmpOut });
  prog('validating', 1);
  const res = { battle, summary, totalFrames, validation, workers: cap.workers, divergence: div, out, loudness };
  if (validation.problems.length) return Object.assign(res, { ok: false, invalidFile: finalTmp });
  fs.renameSync(finalTmp, out);
  return Object.assign(res, { ok: true });
}

module.exports = { produceVideo, headless, divergence };
