// Soundtrack of the weekly leaderboard Short: the channel's procedural chiptune music bed
// (video/music.js, unchanged — called through its existing renderMusic API) plus tiny square
// blips on each row reveal. No downloaded audio, no fanfare.
//
// renderMusic arranges itself from an event log (layers rise as the lowest HP drops; it stops
// with a short sting at the first DEFEATED/TIME_UP event). The leaderboard has no fight, so it
// passes a small synthetic log that only shapes the arrangement:
//   HIT (30) at the 2nd-place reveal -> lead + snare enter on the next bar
//   HIT (25) at the 1st-place reveal -> double-time hats/bass for the top spot
//   TIME_UP ~1.3 s before the end    -> the music stops with its short sting
// Battle soundtracks are not affected in any way (music.js and audio.js are not modified).
'use strict';

const crypto = require('crypto');
const { renderMusic } = require('./music');

const SR = 44100;
const TAU = Math.PI * 2;
// Fixed level (no per-video peak normalisation) so the leaderboard sits near the loudness of
// the battle Shorts (whose music bed is mixed under louder SFX).
const MUSIC_GAIN = 0.42;

const seedFor = (s) => (crypto.createHash('sha256').update(String(s)).digest().readUInt32BE(0) % 2147483646) + 1;

function tone(buf, t0, { f0, f1 = f0, dur, amp, decay = 20 }) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let ph = 0;
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const t = i / SR, f = f0 * Math.pow(f1 / f0, i / n);
    ph += TAU * f / SR;
    buf[s0 + i] += (Math.sin(ph) > 0 ? 1 : -1) * Math.min(1, t / 0.002) * Math.exp(-decay * t) * amp;
  }
}

/** The synthetic event log that shapes the music (see the header comment). */
function musicEvents(T, fps) {
  const ev = [];
  const f = (t) => Math.round(t * fps);
  if (T.rows.length >= 2) ev.push({ type: 'HIT', frame: f(T.rows[1]), target: 'leaderboard', amount: 30 });
  ev.push({ type: 'HIT', frame: f(T.rows[0]), target: 'leaderboard', amount: 25 });
  ev.push({ type: 'TIME_UP', frame: f(T.musicEnd) });
  return ev.sort((a, b) => a.frame - b.frame);
}

/**
 * @param T  timeline from video/leaderboard_render.js {rows, highlights, duration, fps, musicEnd}
 * @returns Float32Array mono 44.1 kHz, exactly duration * SR samples
 */
function synthesizeLeaderboard(T, { seed = 1 } = {}) {
  const fps = T.fps || 60;
  const m = renderMusic(musicEvents(T, fps), { fps, duration: T.duration, seed });
  const n = Math.round(T.duration * SR);
  const mix = new Float32Array(n + SR);
  for (let i = 0; i < Math.min(mix.length, m.buf.length); i++) mix[i] = m.buf[i] * MUSIC_GAIN;
  // Reveal blips: a short square tick per row, a two-note blip for #1, a softer tick per highlight.
  T.rows.forEach((t, i) => {
    if (i === 0) { tone(mix, t, { f0: 780, dur: 0.22, amp: 0.1, decay: 10 }); tone(mix, t, { f0: 1170, dur: 0.22, amp: 0.05, decay: 10 }); }
    else tone(mix, t, { f0: 520, dur: 0.1, amp: 0.08, decay: 24 });
  });
  for (const t of T.highlights.slice(0, 3)) if (t < T.duration) tone(mix, t, { f0: 660, dur: 0.06, amp: 0.04, decay: 30 });
  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { const v = Math.tanh(mix[i] * 1.2); out[i] = v; peak = Math.max(peak, Math.abs(v)); }
  if (peak > 0.89) for (let i = 0; i < n; i++) out[i] *= 0.89 / peak;
  const fade = Math.min(n, Math.round(0.25 * SR));
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade;
  return out;
}

module.exports = { synthesizeLeaderboard, musicEvents, seedFor, SR, MUSIC_GAIN };
