// Procedural, fight-reactive chiptune music bed (no assets, no deps, seeded).
//
// Why: our SFX-only soundtrack is silent for ~25% of a Short (the gaps between hits);
// the genre's top channel has almost no dead air. This fills it with music that follows
// the fight, without ever knowing the future:
//   - starts on frame 0 on a downbeat (the video opens cold), 4-bar minor progression;
//   - layers enter on bar lines as the LOWEST current HP drops (tension = state so far,
//     never the outcome): drums + bass + arpeggio from the start, lead + snare after a few
//     bars, double-time hats/bass at <= 50% HP, key lift + lead an octave up at <= 25%;
//   - the arrangement keeps moving even in an even fight: a drum fill every 4 bars, a
//     one-bar breakdown (bass + arp only) every 8 bars, the lead's B section a third up;
//   - stops at the KO / time-up with a short victory sting; the result hold is quiet SFX.
// Everything is chosen from the seed: key, tempo, progression, bass pattern, lead motif.
'use strict';

const RNG = require('../engine/rng');

const SR = 44100;
const TAU = Math.PI * 2;
const MINOR = [0, 2, 3, 5, 7, 8, 10];
// Progressions as 0-based scale degrees of natural minor (one chord per bar).
const PROGRESSIONS = [[0, 5, 2, 6], [0, 3, 6, 2], [0, 6, 5, 6], [0, 5, 3, 4], [0, 2, 5, 6]];
// Bass 8th-note patterns over the chord: 0 root, 1 octave, 2 fifth (relative to the root).
const BASS = [[0, 0, 1, 0, 2, 0, 1, 2], [0, 1, 0, 1, 2, 1, 0, 1], [0, 0, 2, 0, 1, 0, 2, 1]];
// Lead rhythm presets for a 2-bar motif: onsets on the 16th grid (0..31).
const RHYTHMS = [
  [0, 3, 6, 8, 10, 12, 16, 19, 22, 24, 26, 28],
  [0, 2, 4, 6, 8, 11, 14, 16, 18, 20, 24, 27],
  [0, 3, 4, 6, 8, 12, 14, 16, 19, 20, 22, 24, 28],
];

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------- oscillators (band-limited pulse via polyBLEP) ----------
function polyBlep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/** One note into buf: pulse/tri wave, attack-gate-release envelope, optional one-pole lowpass. */
function note(buf, t0, dur, hz, amp, { wave = 'pulse', duty = 0.25, release = 0.03, lp = 1, decay = 0 } = {}) {
  const s0 = Math.floor(t0 * SR), n = Math.floor((dur + release) * SR), gate = dur * SR;
  const dt = hz / SR;
  let ph = 0, y = 0;
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    let v;
    if (wave === 'tri') v = 1 - 4 * Math.abs(ph - 0.5);
    else {
      v = ph < duty ? 1 : -1;
      v += polyBlep(ph, dt);
      v -= polyBlep((ph - duty + 1) % 1, dt);
    }
    ph += dt; if (ph >= 1) ph -= 1;
    y += lp * (v - y);
    const att = Math.min(1, i / (0.003 * SR));
    const rel = i < gate ? 1 : Math.max(0, 1 - (i - gate) / (release * SR));
    const dec = decay ? Math.exp(-decay * i / SR) : 1;
    buf[s0 + i] += y * amp * att * rel * dec;
  }
}

function kick(buf, t0, amp) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(0.16 * SR);
  let ph = 0;
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const t = i / SR, f = 45 + 110 * Math.exp(-t * 35);
    ph += TAU * f / SR;
    buf[s0 + i] += Math.sin(ph) * Math.exp(-t * 18) * amp;
  }
}

function noiseHit(buf, t0, rng, amp, { dur, decay, hp = 0.6, tone = 0 }) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let prev = 0, y = 0, ph = 0;
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const t = i / SR, x = rng.next() * 2 - 1;
    y = hp * (y + x - prev); prev = x; // one-pole high-pass
    let v = y;
    if (tone) { ph += TAU * tone / SR; v = 0.6 * y + 0.5 * Math.sin(ph) * Math.exp(-t * 30); }
    buf[s0 + i] += v * Math.exp(-t * decay) * amp;
  }
}

/** HP fraction per fighter over time, from the damage events (state so far, never the future). */
function hpTimeline(events, fps, maxHp) {
  const hp = {}, out = [];
  for (const e of events) {
    let who = null, amt = 0;
    if ((e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.amount > 0) { who = e.target; amt = e.amount; }
    else if (e.type === 'ABILITY_HIT' && e.direct && e.amount > 0) { who = e.target; amt = e.amount; }
    if (!who) continue;
    const max = (maxHp && maxHp[who]) || 100;
    if (hp[who] == null) hp[who] = max;
    hp[who] = Math.max(0, hp[who] - amt);
    out.push({ t: e.frame / fps, frac: Math.min(...Object.keys(hp).map((k) => hp[k] / ((maxHp && maxHp[k]) || 100))) });
  }
  return (t) => { let f = 1; for (const p of out) { if (p.t > t) break; f = p.frac; } return f; };
}

/**
 * Render the music bed (unit level, mixed by the caller).
 * @param {object[]} events  battle event log
 * @param {object} o         {fps, duration, seed, maxHp?: {name: maxHp}}
 * @returns {{buf: Float32Array, end: number, bpm: number, key: number, levels: number[]}}
 */
function renderMusic(events, o) {
  const buf = new Float32Array(Math.ceil(o.duration * SR) + SR);
  const rng = RNG.createRng(((o.seed || 1) ^ 0x6d757331) >>> 0);
  const pick = (a) => a[Math.floor(rng.next() * a.length) % a.length];
  const key = pick([-5, -4, -3, -2, 0, 1, 2]);           // semitones from A
  const bpm = pick([136, 140, 144, 150]);
  const prog = pick(PROGRESSIONS), bassPat = pick(BASS), rhythm = pick(RHYTHMS);
  const step = 60 / bpm / 4, bar = step * 16;
  // Lead motif: scale degrees relative to the chord root, a walk mostly on chord tones.
  const motif = rhythm.map((s, i) => {
    const r = rng.next();
    const deg = r < 0.55 ? [0, 2, 4, 7][Math.floor(rng.next() * 4)] : [1, 3, 5, 6][Math.floor(rng.next() * 4)];
    const next = rhythm[i + 1] != null ? rhythm[i + 1] : 32;
    return { s, deg, len: Math.max(1, Math.min(4, next - s)) };
  });
  const endEv = events.find((e) => e.type === 'DEFEATED' || e.type === 'TIME_UP');
  const end = Math.min(endEv ? endEv.frame / o.fps : o.duration, o.duration);
  const minFrac = hpTimeline(events, o.fps, o.maxHp);
  const firstHit = events.find((e) => (e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.amount > 0);
  const scaleMidi = (rootMidi, deg) => rootMidi + MINOR[((deg % 7) + 7) % 7] + 12 * Math.floor(deg / 7);
  const levels = [];
  let lift = 0;
  for (let b = 0; b * bar < end; b++) {
    const tb = b * bar;
    const frac = minFrac(tb);
    // 1: drums + bass + arp; 2: + lead + snare; 3 (<= 50% HP): double time; 4 (<= 25%): key lift, lead up.
    let level = 1;
    if (frac <= 0.75 || b >= 4 || (firstHit && firstHit.frame / o.fps <= tb && b >= 2)) level = 2;
    if (frac <= 0.5) level = 3;
    if (frac <= 0.25) level = 4;
    if (level === 4 && !lift) lift = 2;                    // key lift once, stays (no drop back)
    // Breakdown: the 8th bar of every 8 (from bar 15 on, level 2-3 only) drops drums + lead.
    const breakdown = level >= 2 && level <= 3 && b >= 15 && b % 8 === 7;
    const fill = !breakdown && b % 4 === 3 && level >= 2;
    levels.push(breakdown ? 0 : level);
    const chordDeg = prog[b % prog.length];
    const root = 45 + key + lift + MINOR[chordDeg];          // bass root (A2 = 45)
    const chord = [0, 2, 4].map((k) => scaleMidi(45 + key + lift, chordDeg + k));
    const T = (s) => tb + s * step;
    const live = (s) => T(s) < end - 0.01;
    // Drums (none in a breakdown bar; a 16th snare fill on the last beat every 4 bars)
    if (!breakdown) {
      for (let s = 0; s < 16; s += 4) if (live(s)) kick(buf, T(s), 0.55);
      if (level >= 2) for (const s of (fill ? [4, 12, 13, 14, 15] : [4, 12])) if (live(s)) noiseHit(buf, T(s), rng, s > 12 ? 0.22 + 0.04 * (s - 12) : 0.32, { dur: 0.16, decay: 22, hp: 0.5, tone: 190 });
    }
    const hatStep = level >= 3 ? 1 : 2;
    if (!breakdown) for (let s = 0; s < 16; s += hatStep) if (live(s)) noiseHit(buf, T(s), rng, s % 4 === 2 ? 0.1 : 0.06, { dur: 0.05, decay: 70, hp: 0.95 });
    // Bass: 8ths (16ths at level 3), triangle, root/octave/fifth pattern.
    const bStep = level >= 3 ? 1 : 2;
    for (let s = 0, i = 0; s < 16; s += bStep, i++) {
      if (!live(s)) continue;
      const p = bassPat[i % bassPat.length], m = root + (p === 1 ? 12 : p === 2 ? 7 : 0);
      note(buf, T(s), step * bStep * 0.85, midiHz(m), 0.34, { wave: 'tri', release: 0.02 });
    }
    // Arpeggio: 16ths over the chord, thin pulse, quiet, low-passed.
    const arp = [chord[0], chord[1], chord[2], chord[0] + 12].map((m) => m + 24);
    for (let s = 0; s < 16; s++) if (live(s)) note(buf, T(s), step * 0.6, midiHz(arp[s % 4]), 0.07, { duty: 0.125, lp: 0.35, release: 0.015 });
    // Lead motif (2 bars), on the current chord; B section (every other 8 bars) a third higher.
    if (level >= 2 && !breakdown) {
      const half = b % 2, section = Math.floor(b / 8) % 2;
      for (const m of motif) {
        if (Math.floor(m.s / 16) !== half) continue;
        const s = m.s % 16;
        if (!live(s)) continue;
        const mm = scaleMidi(45 + key + lift, chordDeg + m.deg + (section ? 2 : 0)) + 24 + (level >= 4 ? 12 : 0);
        note(buf, T(s), step * m.len * 0.8, midiHz(mm), 0.13, { duty: 0.25, lp: 0.5, release: 0.04 });
      }
    }
  }
  // Hard stop at the result: short fade on everything already written past `end`.
  const sEnd = Math.floor(end * SR), fade = Math.floor(0.02 * SR);
  for (let i = sEnd; i < buf.length; i++) buf[i] *= Math.max(0, 1 - (i - sEnd) / fade);
  // Victory sting: major arpeggio up from the tonic (+ the lift), then a held top note.
  if (endEv && end < o.duration - 0.2) {
    const base = 57 + key + lift + 12;
    [0, 4, 7, 12].forEach((iv, i) => note(buf, end + 0.12 + i * 0.09, 0.08, midiHz(base + iv), 0.12, { duty: 0.25, lp: 0.6 }));
    note(buf, end + 0.12 + 4 * 0.09, 0.45, midiHz(base + 12), 0.1, { duty: 0.25, lp: 0.5, release: 0.25, decay: 3 });
  }
  return { buf, end, bpm, key, levels };
}

module.exports = { renderMusic, hpTimeline };
