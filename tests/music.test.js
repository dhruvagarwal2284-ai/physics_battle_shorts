'use strict';
// Music bed (video/music.js, mixed in video/audio.js): fills the dead air between hits,
// follows only the fight so far (never foreshadows the result), stops at the KO, can be
// switched off (SFX-only soundtrack unchanged), deterministic per seed.
const test = require('node:test');
const assert = require('node:assert/strict');
const Matter = require('matter-js');
const { runHeadless } = require('../engine/battle');
const { loadScenario } = require('../engine/scenario');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const audio = require('../video/audio');
const { renderMusic } = require('../video/music');
const { validateRequest } = require('../service/validate');

const { scenario, defs } = loadScenario('sword_vs_bow');
const SR = audio.SR;
const battle = (seed) => runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed, fps: 60 });
const rms = (x, t0, t1) => { let s = 0; const a = Math.max(0, Math.floor(t0 * SR)), z = Math.min(x.length, Math.floor(t1 * SR)); for (let i = a; i < z; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, z - a)); };
const silentGaps = (x, from, to, thresh = Math.pow(10, -45 / 20), win = 0.4) => {
  const gaps = []; const step = 0.05;
  for (let t = from; t + win <= to; t += step) if (rms(x, t, t + win) < thresh) gaps.push(+t.toFixed(2));
  return gaps;
};

test('music fills the dead air: no 0.4 s silence between the first frame and the KO (SFX-only has many)', () => {
  for (const seed of [12345, 7]) {
    const b = battle(seed), dur = b.state.frame / 60, ko = b.state.koTime;
    const withM = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed });
    const without = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed, music: false });
    assert.deepEqual(silentGaps(withM, 0, ko), [], `seed ${seed}: silence with music`);
    assert.ok(silentGaps(without, 0, ko).length > 0, `seed ${seed}: the SFX-only track has gaps (sanity)`);
  }
});

test('music never reacts to the future: what plays up to a bar line depends only on events before it', () => {
  const b = battle(12345), ev = b.state.events, dur = b.state.frame / 60, ko = b.state.koTime;
  const full = renderMusic(ev, { fps: 60, duration: dur, seed: 12345 });
  const bar = 60 / full.bpm * 4;
  for (const frac of [0.3, 0.6, 0.85]) {
    const T = ko * frac, cut = Math.floor(T / bar) * bar;
    const past = renderMusic(ev.filter((e) => e.frame / 60 < cut), { fps: 60, duration: dur, seed: 12345 });
    // Notes started in earlier bars ring out a little; compare everything before the bar line.
    const n = Math.floor((cut - 0.05) * SR);
    for (let i = 0; i < n; i += 37) assert.equal(past.buf[i], full.buf[i], `differs at ${(i / SR).toFixed(2)}s (cut ${cut.toFixed(2)}s)`);
  }
});

test('music stops at the KO; only the short sting plays after it; layers rise as HP drops', () => {
  const b = battle(12345), dur = b.state.frame / 60, ko = b.state.koTime;
  const m = renderMusic(b.state.events, { fps: 60, duration: dur, seed: 12345 });
  assert.ok(Math.abs(m.end - ko) < 1e-9);
  assert.ok(rms(m.buf, ko - 2, ko - 0.05) > 0.05, 'music right up to the KO');
  assert.ok(rms(m.buf, ko + 0.03, ko + 0.11) < 0.01, 'cut at the KO');
  assert.ok(rms(m.buf, ko + 0.15, ko + 0.5) > 0.01, 'victory sting');
  assert.ok(rms(m.buf, ko + 1.3, dur) < 0.002, 'quiet result hold');
  const lv = m.levels.filter((x) => x > 0);
  for (let i = 1; i < lv.length; i++) assert.ok(lv[i] >= lv[i - 1], 'never drops back a level (except breakdown bars)');
  assert.ok(m.levels[0] === 1 && Math.max(...m.levels) >= 3, `levels ${m.levels.join('')}`);
});

test('music is deterministic per seed and varies between seeds; music: false is the plain SFX track', () => {
  const b = battle(7), dur = b.state.frame / 60;
  const a1 = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed: 7 });
  const a2 = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed: 7 });
  assert.deepEqual(a1, a2);
  const picks = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => { const m = renderMusic(b.state.events, { fps: 60, duration: dur, seed: s }); return `${m.bpm}/${m.key}`; }));
  assert.ok(picks.size >= 4, `only ${picks.size} key/tempo combos over 8 seeds`);
  const off = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed: 7, music: false });
  assert.notDeepEqual(off, a1);
  let peak = 0; for (const v of a1) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= 0.9 && peak > 0.5, `peak ${peak}`);
});

test('impacts stay on top of the music (ducking): every hit is the loudest moment around it', () => {
  const b = battle(12345), dur = b.state.frame / 60;
  const pcm = audio.synthesize(b.state.events, { fps: 60, duration: dur, seed: 12345 });
  const hits = b.state.events.filter((e) => (e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.amount > 0);
  for (const e of hits) {
    const t = e.frame / 60;
    assert.ok(rms(pcm, t, t + 0.04) > 1.4 * rms(pcm, t - 0.3, t - 0.02), `hit at ${t.toFixed(2)}s does not stand out`);
  }
});

test('render.music: defaults to on, can be switched off, must be a boolean', () => {
  const on = validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 3 } });
  assert.equal(on.ok, true, JSON.stringify(on.errors));
  assert.equal(on.render.music, true);
  const off = validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 3 }, render: { music: false } });
  assert.equal(off.ok, true); assert.equal(off.render.music, false);
  const bad = validateRequest({ scenario: { scenario_id: 'sword_vs_bow', seed: 3 }, render: { music: 'yes' } });
  assert.equal(bad.ok, false); assert.ok(bad.errors.some((e) => e.path === 'render.music'));
});
