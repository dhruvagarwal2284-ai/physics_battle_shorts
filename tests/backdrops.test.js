'use strict';
// Arena backdrops (engine/backdrops.js): presentation only, registry opt-in via arena.backdrop.
const test = require('node:test');
const assert = require('node:assert/strict');
const Matter = require('matter-js');
const crypto = require('crypto');
const BD = require('../engine/backdrops');
const Arena = require('../engine/arena');
const S = require('../engine/shapes');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const { runHeadless } = require('../engine/battle');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');

const A = LAYOUT.arena;
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h) => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const TEAM = Object.values(require('../data/objects.json')).map((o) => o.color).filter(Boolean);

test('backdrop ids: the validator list and the painters agree; the registry only uses known ids', () => {
  assert.deepEqual([...Arena.BACKDROPS].sort(), [...BD.IDS].sort());
  for (const a of Object.values(registry.load().arenas)) {
    if (a.arena.backdrop != null) assert.ok(BD.IDS.includes(a.arena.backdrop), a.arena_id);
  }
  const bad = JSON.parse(JSON.stringify(registry.load().arenas.center_block));
  bad.arena.backdrop = 'lava_cave';
  assert.ok(Arena.validateArena(bad).some((e) => /arena\.backdrop/.test(e)));
  // plain control arenas stay plain (A/B against the backdrop arenas)
  for (const id of ['open', 'steep_ramps']) assert.equal(registry.load().arenas[id].arena.backdrop, undefined, id);
});

test('backdrops are exact mirrors, dark, low-saturation and far from every team colour', () => {
  const border = lum(LAYOUT.theme.border);
  const darkestTeam = Math.min(...TEAM.map(lum));
  for (const id of BD.IDS) {
    const g = BD.cells(id, A.w, A.h, S.PIX);
    assert.equal(g.gw % 2, 1, 'odd column count: the mirror axis is the arena centre');
    for (let y = 0; y < g.gh; y++) for (let x = 0; x < g.gw; x++) {
      assert.equal(g.c[y][x], g.c[y][g.gw - 1 - x], `${id} not symmetric at ${x},${y}`);
    }
    for (const col of new Set(g.c.flat())) {
      assert.match(col, /^#[0-9a-f]{6}$/, `${id}: every cell painted (${col})`);
      assert.ok(lum(col) < border, `${id}: ${col} darker than the obstacle border`);
      assert.ok(lum(col) < darkestTeam * 0.5, `${id}: ${col} far below every team colour`);
      const [r, gg, b] = rgb(col);
      assert.ok(Math.max(r, gg, b) - Math.min(r, gg, b) <= 24, `${id}: ${col} is near-grey (no team hue)`);
    }
  }
});

test('paint covers the whole arena rect on the cell grid, clipped to the arena', () => {
  for (const id of BD.IDS) {
    const calls = [];
    const c = { save() {}, restore() {}, beginPath() {}, rect(...a) { calls.push(['clip', ...a]); }, clip() {}, set fillStyle(v) { this._f = v; }, get fillStyle() { return this._f; }, fillRect(x, y, w, h) { calls.push(['fill', x, y, w, h, this._f]); } };
    BD.paint(c, id, A, S.PIX);
    assert.deepEqual(calls[0], ['clip', A.x, A.y, A.w, A.h]);
    const fills = calls.filter((k) => k[0] === 'fill');
    const g = BD.cells(id, A.w, A.h, S.PIX);
    assert.equal(fills.reduce((s, k) => s + k[3] * k[4], 0), g.gw * g.gh * S.PIX * S.PIX);
    const minX = Math.min(...fills.map((k) => k[1])), maxX = Math.max(...fills.map((k) => k[1] + k[3]));
    const minY = Math.min(...fills.map((k) => k[2])), maxY = Math.max(...fills.map((k) => k[2] + k[4]));
    assert.ok(minX <= A.x && maxX >= A.x + A.w && minY <= A.y && maxY >= A.y + A.h, `${id} covers the arena`);
  }
  assert.throws(() => BD.paint({}, 'nope', A, S.PIX), /unknown backdrop/);
});

test('a backdrop never touches the simulation (same summary + events with and without it)', () => {
  const hash = (strip) => {
    const v = validatePlan({ scenario_id: 'sword_vs_bow', seed: 7, arena: 'pendulum', duration: 55, abilities: { fighter_a: [], fighter_b: [] } });
    const { scenario, defs } = registry.resolve(v.plan);
    if (strip) delete scenario.arena.backdrop;
    else assert.equal(scenario.arena.backdrop, 'timber_hall');
    const b = runHeadless({ Matter, scenario, defs, objects, layout: LAYOUT, seed: 7, fps: 60 });
    return crypto.createHash('sha1').update(JSON.stringify([b.summary(), b.state.events])).digest('hex');
  };
  assert.equal(hash(false), hash(true));
});
