// Procedural, event-synchronised sound effects (no audio assets, no deps).
//
// The battle's combat-event log carries the exact video frame of every event,
// so each sound is placed at sample = frame / fps * sampleRate. All synthesis is
// seeded => the soundtrack is as deterministic as the simulation.
'use strict';

const fs = require('fs');
const RNG = require('../engine/rng');

const SR = 44100;
const TAU = Math.PI * 2;

function createMix(seconds) {
  return new Float32Array(Math.ceil(seconds * SR) + SR);
}

// ---------- synthesis primitives (each writes into the mix at t0) ----------
function addTone(mix, t0, { f0, f1 = f0, dur, amp, attack = 0.002, decay = 8, type = 'sine', vibrato = 0 }) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let phase = 0;
  for (let i = 0; i < n && s0 + i < mix.length; i++) {
    const t = i / SR, k = i / n;
    const f = f0 * Math.pow(f1 / f0, k) * (1 + vibrato * Math.sin(TAU * 6 * t));
    phase += TAU * f / SR;
    let v;
    if (type === 'square') v = Math.sin(phase) > 0 ? 1 : -1;
    else if (type === 'tri') v = (2 / Math.PI) * Math.asin(Math.sin(phase));
    else if (type === 'saw') v = 2 * ((phase / TAU) % 1) - 1;
    else v = Math.sin(phase);
    const env = Math.min(1, t / attack) * Math.exp(-decay * t);
    mix[s0 + i] += v * env * amp;
  }
}

function addNoise(mix, t0, rng, { dur, amp, attack = 0.001, decay = 30, lp = 0.5, hp = 0 }) {
  // One-pole low-pass (lp: 0..1 smoothing) and optional high-pass.
  const s0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let y = 0, prevX = 0, hpY = 0;
  for (let i = 0; i < n && s0 + i < mix.length; i++) {
    const t = i / SR;
    const x = rng.next() * 2 - 1;
    y += (x - y) * lp;
    let out = y;
    if (hp > 0) { hpY = hp * (hpY + y - prevX); prevX = y; out = hpY; }
    const env = Math.min(1, t / attack) * Math.exp(-decay * t);
    mix[s0 + i] += out * env * amp;
  }
}

// ---------- sound palette ----------
const SFX = {
  fire(mix, t, r, e) {
    // Bow twang + air whoosh. Volleys are a little louder/denser.
    const n = Math.min(e.count || 1, 4);
    addTone(mix, t, { f0: r.range(230, 260), f1: 150, dur: 0.16, amp: 0.16, decay: 22, type: 'tri' });
    for (let i = 0; i < n; i++) addNoise(mix, t + i * 0.012, r, { dur: 0.12, amp: 0.1, decay: 30, lp: 0.35, hp: 0.9 });
  },
  hit(mix, t, r, e) {
    const k = Math.min(1, (e.amount || 3) / 14);
    addTone(mix, t, { f0: 150 + 30 * r.next(), f1: 55, dur: 0.22, amp: 0.45 + 0.25 * k, decay: 16 });
    addNoise(mix, t, r, { dur: 0.08, amp: 0.35 + 0.2 * k, decay: 55, lp: 0.6 });
    if (e.source === 'melee') addTone(mix, t, { f0: 1800 + 300 * r.next(), dur: 0.12, amp: 0.07, decay: 30 });
  },
  arrowHit(mix, t, r, e) {
    // Sharper, lighter "thwack".
    const k = Math.min(1, (e.amount || 3) / 10);
    addNoise(mix, t, r, { dur: 0.06, amp: 0.35 + 0.15 * k, decay: 70, lp: 0.75 });
    addTone(mix, t, { f0: 320, f1: 110, dur: 0.12, amp: 0.3 + 0.15 * k, decay: 26 });
  },
  crit(mix, t, r) {
    // Just a heavier metal impact: lower thud + a bright ring. No stingers.
    addTone(mix, t, { f0: 110, f1: 50, dur: 0.3, amp: 0.45, decay: 12 });
    const base = r.range(1500, 1800);
    for (const m of [1, 1.51, 2.24]) addTone(mix, t, { f0: base * m, dur: 0.45, amp: 0.05, decay: 9 + 4 * m });
  },
  clink(mix, t, r, loud = 1) {
    // Metallic: inharmonic partials, fast decay.
    const base = r.range(1900, 2500);
    for (const m of [1, 1.47, 2.09, 2.83]) addTone(mix, t, { f0: base * m, dur: 0.3, amp: 0.05 * loud, decay: 14 + 6 * m });
    addNoise(mix, t, r, { dur: 0.03, amp: 0.12 * loud, decay: 120, lp: 0.9, hp: 0.95 });
  },
  stick(mix, t, r) {
    addTone(mix, t, { f0: 210, f1: 140, dur: 0.08, amp: 0.12, decay: 45 });
    addNoise(mix, t, r, { dur: 0.04, amp: 0.1, decay: 90, lp: 0.5 });
  },
  bounce(mix, t, r, e) {
    const k = Math.min(1, e.speed / 1400);
    addTone(mix, t, { f0: 95, f1: 60, dur: 0.12, amp: 0.12 * k, decay: 28 });
  },
  lunge(mix, t, r) {
    addNoise(mix, t, r, { dur: 0.28, amp: 0.13, attack: 0.06, decay: 10, lp: 0.2, hp: 0.97 });
  },
  lowHealth(mix, t) {
    addTone(mix, t, { f0: 880, dur: 0.1, amp: 0.1, decay: 20, type: 'square' });
    addTone(mix, t + 0.14, { f0: 660, dur: 0.14, amp: 0.1, decay: 16, type: 'square' });
  },
  defeat(mix, t, r) {
    // A final heavy clatter: thud, metal ring, short rattle as it drops.
    addTone(mix, t, { f0: 95, f1: 45, dur: 0.45, amp: 0.6, decay: 8 });
    addNoise(mix, t, r, { dur: 0.25, amp: 0.3, decay: 16, lp: 0.4 });
    const base = r.range(1300, 1600);
    for (const m of [1, 1.47, 2.09]) addTone(mix, t, { f0: base * m, dur: 0.6, amp: 0.05, decay: 7 + 3 * m });
    for (let i = 1; i <= 3; i++) addNoise(mix, t + 0.18 * i, r, { dur: 0.05, amp: 0.12 / i, decay: 60, lp: 0.6 });
  },
  whistle(mix, t, r) {
    // Plain referee-style end-of-round tone (time limit only).
    addTone(mix, t, { f0: 1760, dur: 0.35, amp: 0.08, decay: 5, vibrato: 0.02 });
  },
  whiz(mix, t, r) {
    // An arrow passing close by: a short, quiet band-passed air sound.
    addNoise(mix, t - 0.04, r, { dur: 0.16, amp: 0.1, attack: 0.05, decay: 18, lp: 0.35, hp: 0.93 });
  },
  // ---- ability sounds (chosen by the ability's `audio_effect`) ----
  flame(mix, t, r) {
    // Whoomph: low swell + crackle.
    addNoise(mix, t, r, { dur: 0.45, amp: 0.3, attack: 0.03, decay: 7, lp: 0.12 });
    addTone(mix, t, { f0: 90, f1: 60, dur: 0.3, amp: 0.25, decay: 10 });
    for (let i = 0; i < 5; i++) addNoise(mix, t + 0.08 + i * 0.07 * r.range(0.6, 1.4), r, { dur: 0.02, amp: 0.1, decay: 150, lp: 0.9 });
  },
  sizzle(mix, t, r) {
    addNoise(mix, t, r, { dur: 0.15, amp: 0.1, attack: 0.01, decay: 18, lp: 0.7, hp: 0.9 });
  },
  dash(mix, t, r) {
    // Fast rising whoosh.
    addNoise(mix, t, r, { dur: 0.3, amp: 0.2, attack: 0.02, decay: 9, lp: 0.3, hp: 0.95 });
    addTone(mix, t, { f0: 180, f1: 420, dur: 0.18, amp: 0.08, decay: 12, type: 'tri' });
  },
  arcane(mix, t, r) {
    // Three short chiming square blips (the volley).
    const base = r.range(620, 700);
    for (let i = 0; i < 3; i++) addTone(mix, t + i * 0.05, { f0: base * (1 + 0.25 * i), f1: base * (1.5 + 0.25 * i), dur: 0.12, amp: 0.07, decay: 18, type: 'square' });
  },
  arcane_hit(mix, t, r) {
    addTone(mix, t, { f0: 900, f1: 300, dur: 0.14, amp: 0.1, decay: 20, type: 'square' });
  },
  pierce(mix, t, r) {
    // Sharp high tick + short scrape.
    addTone(mix, t, { f0: 2600, f1: 1800, dur: 0.07, amp: 0.08, decay: 45 });
    addNoise(mix, t, r, { dur: 0.06, amp: 0.1, decay: 60, lp: 0.8, hp: 0.95 });
  },
  quake(mix, t, r) {
    addTone(mix, t, { f0: 55, f1: 35, dur: 0.6, amp: 0.5, decay: 5 });
    addNoise(mix, t, r, { dur: 0.5, amp: 0.25, decay: 7, lp: 0.08 });
  },
  reflect(mix, t, r) {
    const base = r.range(1200, 1400);
    for (const m of [1, 2.01]) addTone(mix, t, { f0: base * m, dur: 0.25, amp: 0.06, decay: 14 });
  },
  thunder(mix, t, r) {
    // Sharp crack, then a low rolling rumble.
    addNoise(mix, t, r, { dur: 0.08, amp: 0.3, decay: 40, lp: 0.9 });
    addTone(mix, t + 0.02, { f0: 70, f1: 45, dur: 0.5, amp: 0.3, decay: 6 });
    addNoise(mix, t + 0.05, r, { dur: 0.45, amp: 0.15, attack: 0.05, decay: 6, lp: 0.1 });
  },
  whirl(mix, t, r) {
    // Three quick rising whooshes (the spin).
    for (let i = 0; i < 3; i++) addNoise(mix, t + i * 0.09, r, { dur: 0.12, amp: 0.13, attack: 0.03, decay: 16, lp: 0.3, hp: 0.95 });
    addTone(mix, t, { f0: 140, f1: 260, dur: 0.3, amp: 0.06, decay: 8, type: 'tri' });
  },
  charge(mix, t, r) {
    // Heavy push-off: low thump + whoosh + a short iron ring.
    addTone(mix, t, { f0: 110, f1: 70, dur: 0.2, amp: 0.3, decay: 14 });
    addNoise(mix, t, r, { dur: 0.3, amp: 0.18, attack: 0.03, decay: 9, lp: 0.25, hp: 0.95 });
    addTone(mix, t, { f0: r.range(900, 1000), dur: 0.25, amp: 0.04, decay: 12 });
  },
  rally(mix, t, r) {
    // Rising three-note arpeggio: a second wind.
    const base = r.range(440, 470);
    for (const [i, m] of [1, 1.26, 1.5].entries()) addTone(mix, t + i * 0.07, { f0: base * m, dur: 0.16, amp: 0.07, decay: 12, type: 'tri' });
  },
  anchor(mix, t, r) {
    // Heavy chain clank: two low metallic knocks.
    for (const dt of [0, 0.08]) { addTone(mix, t + dt, { f0: r.range(320, 380), dur: 0.14, amp: 0.1, decay: 22, type: 'square' }); addNoise(mix, t + dt, r, { dur: 0.05, amp: 0.1, decay: 50, lp: 0.5 }); }
    addTone(mix, t, { f0: 80, f1: 55, dur: 0.3, amp: 0.2, decay: 10 });
  },
  // ---- arena hazards / materials ----
  spikeHit(mix, t, r, e) {
    // Steel teeth: a short bright crunch over a dull thump (louder for harder hits).
    const k = Math.min(1, (e.amount || 2) / 8);
    addTone(mix, t, { f0: 130, f1: 70, dur: 0.14, amp: 0.25 + 0.15 * k, decay: 22 });
    addNoise(mix, t, r, { dur: 0.07, amp: 0.22 + 0.12 * k, decay: 60, lp: 0.85, hp: 0.6 });
    const base = r.range(2300, 2700);
    for (const m of [1, 1.37]) addTone(mix, t, { f0: base * m, dur: 0.12, amp: 0.035, decay: 35 });
  },
  logHit(mix, t, r, e) {
    // Heavy wooden knock: low body + short woody click.
    const k = Math.min(1, (e.amount || 2) / 8);
    addTone(mix, t, { f0: 105, f1: 62, dur: 0.26, amp: 0.4 + 0.15 * k, decay: 13 });
    addTone(mix, t, { f0: r.range(420, 480), f1: 300, dur: 0.06, amp: 0.12, decay: 50, type: 'tri' });
    addNoise(mix, t, r, { dur: 0.05, amp: 0.15, decay: 70, lp: 0.35 });
  },
  padBounce(mix, t, r, e) {
    // Rubber spring: a quick rising "boing", quiet.
    const k = Math.min(1, (e.speed || 400) / 1400);
    addTone(mix, t, { f0: 150, f1: 260 + 60 * k, dur: 0.16, amp: 0.08 + 0.06 * k, decay: 14, type: 'tri', vibrato: 0.04 });
    addTone(mix, t, { f0: 80, f1: 60, dur: 0.08, amp: 0.08 * k, decay: 30 });
  },
  // ---- WS2 exhibition weapons (only their own LUNGE events reach these) ----
  thrust(mix, t, r, e) {
    // Spear thrust: a short tight air hiss (faster thrust = a little louder) + a dry wooden tick.
    const k = Math.min(1, Math.max(0, ((e.speed || 1300) - 1100) / 400));
    addNoise(mix, t, r, { dur: 0.13, amp: 0.1 + 0.05 * k, attack: 0.02, decay: 20, lp: 0.45, hp: 0.97 });
    addTone(mix, t, { f0: r.range(560, 620), f1: 420, dur: 0.04, amp: 0.05, decay: 60, type: 'tri' });
  },
  chainWhirl(mix, t, r, e) {
    // Flail whip: a low swoosh plus a quick rattle of small chain links.
    const k = Math.min(1, Math.max(0, ((e.swing || 700) - 500) / 400));
    addNoise(mix, t, r, { dur: 0.22, amp: 0.08 + 0.04 * k, attack: 0.06, decay: 10, lp: 0.25, hp: 0.95 });
    for (let i = 0; i < 4; i++) addTone(mix, t + 0.03 + i * 0.035, { f0: r.range(1700, 2300), dur: 0.03, amp: 0.025, decay: 90, type: 'square' });
  },
  // ---- presentation cues (quiet, short) ----
  ready(mix, t, r) {
    // Two rising square blips: "ability ready".
    addTone(mix, t, { f0: 660, dur: 0.06, amp: 0.05, decay: 30, type: 'square' });
    addTone(mix, t + 0.06, { f0: 990, dur: 0.08, amp: 0.05, decay: 26, type: 'square' });
  },
  countTick(mix, t, r) {
    addTone(mix, t, { f0: 520, dur: 0.1, amp: 0.09, decay: 24, type: 'square' });
  },
  countGo(mix, t, r) {
    addTone(mix, t, { f0: 780, dur: 0.22, amp: 0.1, decay: 10, type: 'square' });
    addTone(mix, t, { f0: 1170, dur: 0.22, amp: 0.05, decay: 10, type: 'square' });
  },
};

/**
 * Build a stereo-less (mono) soundtrack from the event log.
 * @param {object[]} events   bus log entries: {type, frame, ...}
 * @param {object} o          {fps, duration, seed, bannerDelay, music?, maxHp?}
 *   music: true (default) mixes the fight-reactive music bed (video/music.js) under the
 *   SFX, ducked on every impact; music: false = the SFX-only soundtrack, bit-identical.
 */
function synthesize(events, o) {
  const mix = createMix(o.duration);
  const r = RNG.createRng(((o.seed || 1) ^ 0x51f15e) >>> 0);
  const at = (e) => e.frame / o.fps;
  // Rate-limit very frequent minor sounds so the mix stays clean.
  const lastBy = {};
  const allow = (key, t, gap) => { if (lastBy[key] != null && t - lastBy[key] < gap) return false; lastBy[key] = t; return true; };
  for (const e of events) {
    const t = at(e);
    switch (e.type) {
      case 'FIRE': if (allow('fire', t, 0.06)) SFX.fire(mix, t, r, e); break;
      case 'HIT':
        if (e.source === 'projectile') SFX.arrowHit(mix, t, r, e); else SFX.hit(mix, t, r, e);
        break;
      case 'CRITICAL_HIT': SFX.hit(mix, t, r, e); SFX.crit(mix, t, r); break;
      case 'DEFLECT': if (allow('clink', t, 0.05)) SFX.clink(mix, t, r, 1.1); break;
      case 'BLOCK': if (allow('clink', t, 0.05)) SFX.clink(mix, t, r, 0.6); break;
      case 'CLASH': if (allow('clash', t, 0.12)) SFX.clink(mix, t, r, 0.9); break;
      case 'STICK': if (allow('stick', t, 0.08)) SFX.stick(mix, t, r); break;
      case 'BOUNCE': if (allow('bounce', t, 0.15)) SFX.bounce(mix, t, r, e); break;
      case 'RICOCHET': if (allow('clink', t, 0.05)) SFX.clink(mix, t, r, 0.8); break;
      case 'NEAR_MISS': if (e.kind === 'arrow' && allow('whiz', t, 0.2)) SFX.whiz(mix, (e.atFrame != null ? e.atFrame : e.frame) / o.fps, r); break;
      case 'DEFEATED': SFX.defeat(mix, t, r); break;
      case 'TIME_UP': SFX.whistle(mix, t, r); break;
      case 'COUNTDOWN': (e.final ? SFX.countGo : SFX.countTick)(mix, t, r); break;
      case 'HAZARD_HIT': (e.hazard === 'pendulum' ? SFX.logHit : SFX.spikeHit)(mix, t, r, e); break;
      case 'PAD_BOUNCE': if (allow('pad', t, 0.1)) SFX.padBounce(mix, t, r, e); break;
      // WS2: spear thrusts and flail whips (no S1 fighter's LUNGE carries kind 'thrust' or `swing`).
      case 'LUNGE': if (e.kind === 'thrust') SFX.thrust(mix, t, r, e); else if (e.swing != null && allow('whip', t, 0.25)) SFX.chainWhirl(mix, t, r, e); break;
      case 'ABILITY_READY': if (allow('ready', t, 0.4)) SFX.ready(mix, t, r); break;
      // Abilities: the event carries the registered sound name (unknown names are ignored).
      case 'ABILITY_TRIGGERED': if (e.sfx && SFX[e.sfx] && allow('ab:' + e.ability, t, 0.1)) SFX[e.sfx](mix, t, r, e); break;
      case 'ABILITY_HIT': if (e.sfx && SFX[e.sfx] && allow('abh:' + e.ability, t, 0.12)) SFX[e.sfx](mix, t, r, e); break;
      default: break;
    }
  }
  if (o.music !== false) mixMusic(mix, events, o);
  // Master: gentle soft-clip + normalise to -1 dBFS peak, cut to exact length.
  const n = Math.round(o.duration * SR);
  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { const v = Math.tanh(mix[i] * 1.2); out[i] = v; peak = Math.max(peak, Math.abs(v)); }
  const g = peak > 0 ? 0.89 / peak : 1;
  for (let i = 0; i < n; i++) out[i] *= g;
  // Short fade-out at the very end.
  const fade = Math.min(n, Math.round(0.25 * SR));
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade;
  return out;
}

// Music level under the SFX, and how far it ducks on an impact (hits stay the loudest thing).
const MUSIC_GAIN = 0.3;
// Loudness-normalised renders (render.loudness, Season 2): the mix is brought up ~+8 dB and the
// impact transients go through a peak limiter, which costs them some punch. A lower music bed
// (-3.5 dB vs legacy) gives the hits that headroom back: measured over all 6 matchups, impact
// contrast vs the music under it at 0.2 is 0.3-1.5 dB better than at 0.3. Legacy renders keep 0.3.
const MUSIC_GAIN_LOUDNESS = 0.2;
const DUCK = { depth: 0.55, attack: 0.008, release: 0.32 };
const DUCK_ON = new Set(['HIT', 'CRITICAL_HIT', 'HEAVY_IMPACT', 'DEFEATED', 'TIME_UP', 'ABILITY_TRIGGERED', 'HAZARD_HIT']);

function mixMusic(mix, events, o) {
  const { renderMusic } = require('./music');
  const m = renderMusic(events, { fps: o.fps, duration: o.duration, seed: o.seed, maxHp: o.maxHp }).buf;
  const n = Math.min(mix.length, m.length);
  const gain = new Float32Array(n).fill(1);
  for (const e of events) {
    if (!DUCK_ON.has(e.type)) continue;
    const s0 = Math.floor((e.frame / o.fps) * SR), a = Math.floor(DUCK.attack * SR), r = Math.floor(DUCK.release * SR);
    for (let i = 0; i < a + r && s0 + i < n; i++) {
      const k = i < a ? i / a : 1 - (i - a) / r;           // 0 -> 1 -> 0
      const g = 1 - DUCK.depth * k;
      if (s0 + i >= 0 && g < gain[s0 + i]) gain[s0 + i] = g;
    }
  }
  // o.musicGain: only set for loudness-normalised renders (see MUSIC_GAIN_LOUDNESS); absent = legacy mix.
  const mg = typeof o.musicGain === 'number' ? o.musicGain : MUSIC_GAIN;
  for (let i = 0; i < n; i++) mix[i] += m[i] * mg * gain[i];
}

function writeWav(file, samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

module.exports = { SR, synthesize, writeWav, MUSIC_GAIN, MUSIC_GAIN_LOUDNESS };
