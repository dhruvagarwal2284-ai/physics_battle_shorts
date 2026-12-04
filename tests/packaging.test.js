'use strict';
// Per-Short packaging. Two rules, both tested here:
//  1. no spoilers: nothing about how the battle goes or ends (a different result must give
//     byte-identical packaging), thumbnail is a pre-fight frame;
//  2. no overclaiming: never "real physics" / "physics battle" / "unscripted".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Matter = require('matter-js');
const { createBattle, runHeadless } = require('../engine/battle');
const objects = require('../engine/objects');
const { LAYOUT } = require('../engine/layout');
const registry = require('../service/registry');
const { validatePlan } = require('../service/validate');
const { buildMetadata, thumbnailTime } = require('../service/artifacts');
const { buildTitle, buildPackaging, packagingProblems, publishedHistory, preFightFacts, TITLE_MAX } = require('../service/packaging');

const abilityName = (id) => (registry.getAbility(id) || {}).display_name || id;
const arenaName = (id) => (registry.load().arenas[id] || {}).name || id;

function setup(plan) {
  const v = validatePlan(Object.assign({ duration: 55 }, plan));
  assert.ok(v.ok, JSON.stringify(v.errors));
  const { scenario, defs, spec } = registry.resolve(v.plan);
  const fresh = createBattle({ Matter, scenario, defs, objects, layout: LAYOUT, seed: v.plan.seed, fps: 60 });
  const startPower = Object.fromEntries(fresh.state.combatants.map((c) => [c.name, c.currentPower]));
  return { plan: v.plan, spec, scenario, defs, startPower };
}
const pkgFor = (s, extra = {}) => buildPackaging(Object.assign({ plan: s.plan, spec: s.spec, startPower: s.startPower, abilityName, arenaName }, extra));
const meta = (s, result, extra = {}) => buildMetadata(Object.assign({ plan: s.plan, spec: s.spec, result, jobId: 'j', createdAt: 'x', events: [], startPower: s.startPower, abilityName, arenaName }, extra));

test('packaging: genre-native title "Name 🗡️ VS 🏹 Name", passes the gate, for every matchup and arena', () => {
  for (const id of Object.keys(registry.load().scenarios)) {
    for (const [i, arena] of ['center_block', 'open', 'twin_ledges', 'steep_ramps'].entries()) {
      const s = setup({ scenario_id: id, seed: 10 + i, arena });
      const sm = runHeadless({ Matter, scenario: s.scenario, defs: s.defs, objects, layout: LAYOUT, seed: s.plan.seed, fps: 60 }).summary();
      const pkg = pkgFor(s);
      const [A, B] = s.spec.fighters.map((x) => x[0].toUpperCase() + x.slice(1));
      assert.match(pkg.title, new RegExp(`^${A} \\S+ VS \\S+ ${B}$`), pkg.title);
      assert.deepEqual(packagingProblems(pkg, pkg.facts, { winner: sm.winner }), [], `${id}/${arena}: ${pkg.title}`);
      assert.doesNotMatch(`${pkg.title}\n${pkg.description}\n${pkg.tags.join(',')}`, /real physics|physics battle|physics-based|unscripted|no script|nothing scripted/i);
    }
  }
});

test('packaging: a different result never changes the packaging (no spoilers by construction)', () => {
  const s = setup({ scenario_id: 'hammer_vs_bow', seed: 11, arena: 'center_block', abilities: { fighter_a: ['whirlwind'], fighter_b: ['arcane_volley'] } });
  const m1 = meta(s, { winner: 'hammer', decision: 'ko' }, { round: 2 });
  const m2 = meta(s, { winner: 'bow', decision: 'time' }, { round: 2, events: [{ type: 'HIT', amount: 99, hpLeft: 1 }] });
  assert.deepEqual([m1.title, m1.description, m1.tags], [m2.title, m2.description, m2.tags]);
  assert.equal(m1.category_id, '24', 'Entertainment, not Science & Technology');
});

test('packaging: ability loadout names the fighters; repeats on the channel get the arena, then the series number', () => {
  const f = preFightFacts({ plan: { scenario_id: 'hammer_vs_bow', seed: 1, arena: 'twin_ledges', abilities: { fighter_a: ['whirlwind'], fighter_b: ['arcane_volley'] } }, spec: { fighters: ['hammer', 'bow'] }, abilityName, arenaName, round: 4 });
  assert.equal(buildTitle(f), 'Whirlwind Hammer 🔨 VS 🏹 Arcane Volley Bow');
  const bare = preFightFacts({ plan: { scenario_id: 'sword_vs_bow', seed: 1, arena: 'twin_ledges', abilities: {} }, spec: { fighters: ['sword', 'bow'] }, abilityName, arenaName, round: 4 });
  assert.equal(buildTitle(bare), 'Sword ⚔️ VS 🏹 Bow');
  assert.equal(buildTitle(bare, ['Sword ⚔️ VS 🏹 Bow']), 'Sword ⚔️ VS 🏹 Bow | Twin ledges');
  assert.equal(buildTitle(bare, ['Sword ⚔️ VS 🏹 Bow', 'Sword ⚔️ VS 🏹 Bow | Twin ledges']), 'Sword ⚔️ VS 🏹 Bow #4');
  const two = preFightFacts({ plan: { scenario_id: 'sword_vs_bow', seed: 1, arena: 'open', abilities: { fighter_a: ['flame_slash', 'lunge'], fighter_b: [] } }, spec: { fighters: ['sword', 'bow'] }, abilityName, arenaName });
  assert.equal(buildTitle(two), 'Sword ⚔️ VS 🏹 Bow', 'two abilities on one side: keep the plain matchup');
  for (const t of [buildTitle(f), buildTitle(bare, ['Sword ⚔️ VS 🏹 Bow', 'Sword ⚔️ VS 🏹 Bow | Twin ledges'])]) assert.ok(t.length <= TITLE_MAX);
});

test('packaging: description = title line + comment prompt + one search line + 5 genre hashtags', () => {
  const s = setup({ scenario_id: 'hammer_vs_bow', seed: 11, arena: 'center_block', abilities: { fighter_a: ['whirlwind'], fighter_b: ['arcane_volley'] } });
  const pkg = pkgFor(s);
  assert.equal(pkg.description, `${pkg.title}\nHammer 🔨 or Bow 🏹? Vote with an emoji before the fight ends 👇\n\nHammer vs Bow: a fantasy weapon battle animation. A new matchup every day in the weapon tournament, subscribe and pick your side.\n\n#hammervsbow #satisfying #animation #fantasy #physics`);
  assert.deepEqual(pkg.hashtags, ['#hammervsbow', '#satisfying', '#animation', '#fantasy', '#physics']);
  assert.match(pkg.description.split('\n')[3], /^Hammer vs Bow\b/, 'the searched phrase in plain words near the top');
  assert.doesNotMatch(pkg.description, /how it's made|game AI|simulation|seed/i);
  assert.equal(pkg.instagram_caption, pkg.description);
  assert.equal((pkg.instagram_caption.match(/#\w+/g) || []).length, 5, 'Instagram cap');
});

test('packaging: tags = matchup both ways + genre words + loadout, within YouTube\'s 500 characters', () => {
  for (const id of Object.keys(registry.load().scenarios)) {
    const s = setup({ scenario_id: id, seed: 3, arena: 'open', abilities: { fighter_a: [], fighter_b: [] } });
    const pkg = pkgFor(s);
    const [a, b] = s.spec.fighters;
    for (const t of [`${a} vs ${b}`, `${b} vs ${a}`, 'who would win', 'weapon battle', a, b]) assert.ok(pkg.tags.includes(t), `${id}: tag ${t}`);
    assert.ok(pkg.tags.join(',').length <= 500);
    assert.equal(new Set(pkg.tags).size, pkg.tags.length, 'no duplicates');
  }
  const s = setup({ scenario_id: 'sword_vs_bow', seed: 3, arena: 'open', abilities: { fighter_a: ['flame_slash', 'lunge'], fighter_b: ['arcane_volley', 'piercing_arrow'] } });
  const pkg = pkgFor(s);
  assert.ok(pkg.tags.includes('flame slash sword') && pkg.tags.includes('arcane volley bow'), pkg.tags.join(','));
  assert.ok(pkg.tags.join(',').length <= 500);
});

test('packaging: localized titles/descriptions for every language, weapon names only, same for any result', () => {
  const s = setup({ scenario_id: 'sword_vs_bow', seed: 3, arena: 'open', abilities: { fighter_a: ['lunge'], fighter_b: [] } });
  const pkg = pkgFor(s);
  assert.equal(pkg.default_language, 'en');
  assert.deepEqual(pkg.localizations.es, { title: 'Espada ⚔️ VS 🏹 Arco', description: 'Espada ⚔️ VS 🏹 Arco\n¿Quién gana? Comenta tu elección antes de que termine la pelea 👇\n\n#swordvsbow #satisfying #animation #fantasy #physics' });
  assert.equal(pkg.localizations.de.title, 'Schwert ⚔️ VS 🏹 Bogen');
  for (const id of Object.keys(registry.load().scenarios)) {
    const p = pkgFor(setup({ scenario_id: id, seed: 4, arena: 'open' }));
    const langs = Object.keys(p.localizations);
    assert.ok(langs.length >= 10, `${id}: ${langs}`);
    for (const [lang, l] of Object.entries(p.localizations)) {
      assert.match(l.title, / VS /, `${id}/${lang}`);
      assert.ok(l.title.length <= TITLE_MAX && !/\d/.test(l.title));
      assert.ok(l.description.startsWith(l.title + '\n'));
    }
    assert.deepEqual(packagingProblems(p, p.facts, { winner: s.spec.fighters[0] }), []);
  }
  // a weapon with no translation simply gets no localization
  const f = preFightFacts({ plan: { scenario_id: 'x', seed: 1, arena: 'open', abilities: {} }, spec: { fighters: ['sword', 'trident'] } }); // (flail / spear are translated since Season 2)
  assert.deepEqual(require('../service/packaging').buildLocalizations(f, ['#a']), {});
  // metadata carries them; a different result never changes them
  const m1 = meta(s, { winner: 'sword', decision: 'ko' }), m2 = meta(s, { winner: 'bow', decision: 'time' }, { events: [{ type: 'HIT', amount: 9 }] });
  assert.deepEqual(m1.localizations, pkg.localizations);
  assert.deepEqual([m1.localizations, m1.tags, m1.default_language], [m2.localizations, m2.tags, m2.default_language]);
});

test('packaging gate: catches spoilers, overclaims, stray numbers and winner reveals', () => {
  const facts = { round: 3 };
  const ok = { title: 'Sword ⚔️ VS 🏹 Bow #3', description: 'Pick your side', tags: [] };
  assert.deepEqual(packagingProblems(ok, facts, { winner: 'bow' }), []);
  for (const bad of ['Sword vs Bow: decided by 4 HP', 'Sword vs Bow: a comeback from 53 HP down', 'Sword vs Bow: the lead flips 5 times', 'Bow wins again', 'Sword ⚔️ VS 🏹 Bow INSANE ENDING']) {
    assert.ok(packagingProblems({ ...ok, title: bad }, facts, { winner: 'bow' }).length > 0, bad);
  }
  for (const bad of ['Real physics, nothing scripted.', 'A physics battle', 'Totally unscripted']) {
    assert.ok(packagingProblems({ ...ok, description: bad }, facts).some((p) => /claims more/.test(p)), bad);
  }
  assert.ok(packagingProblems({ ...ok, title: 'Sword ⚔️ VS 🏹 Bow #7' }, facts).some((p) => /number 7/.test(p)));
  assert.ok(packagingProblems({ ...ok, description: 'and the bow wins' }, facts, { winner: 'bow' }).includes('reveals the winner'));
});

test('thumbnail is a pre-fight frame (countdown / frame 0), never a mid-fight frame that shows who is ahead', () => {
  for (const id of ['sword_vs_bow', 'sword_vs_shield', 'hammer_vs_bow', 'shield_vs_bow', 'sword_vs_hammer', 'hammer_vs_shield']) {
    for (const seed of [3, 31]) {
      const s = setup({ scenario_id: id, seed, arena: 'center_block' });
      const b = runHeadless({ Matter, scenario: s.scenario, defs: s.defs, objects, layout: LAYOUT, seed, fps: 60 });
      const t = thumbnailTime(b.summary(), b.state.events, 60);
      const fight = b.state.events.find((e) => e.type === 'FIGHT');
      assert.ok(fight && t < fight.t, `${id}/${seed}: thumbnail at ${t}s is before FIGHT! at ${fight && fight.t}s`);
      assert.ok(!b.state.events.some((e) => (e.type === 'HIT' || e.type === 'CRITICAL_HIT') && e.t <= t));
    }
  }
});

test('published history: series number and used titles come from uploaded jobs only', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-pub-'));
  const job = (day, id, sc, status, at, title) => {
    const d = path.join(out, day, id); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'battle.json'), JSON.stringify({ plan: { scenario_id: sc } }));
    if (status) fs.writeFileSync(path.join(d, 'upload.json'), JSON.stringify({ status, uploaded_at: at }));
    fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify({ title }));
  };
  job('2026-10-24', 'battle_a', 'sword_vs_bow', 'uploaded', '2026-10-24T13:00:00Z', 'Sword ⚔️ VS 🏹 Bow');
  job('2026-10-27', 'battle_b', 'hammer_vs_bow', 'uploaded', '2026-10-27T13:00:00Z', 'Hammer 🔨 VS 🏹 Bow');
  job('2026-10-28', 'battle_c', 'sword_vs_bow', 'skipped', null, 'Sword ⚔️ VS 🏹 Bow | Open');
  job('2026-10-29', 'battle_d', 'sword_vs_bow', null, null, null);
  const h = publishedHistory(out);
  assert.deepEqual(h.map((x) => x.job_id), ['battle_a', 'battle_b']);
  assert.deepEqual(h.map((x) => x.title), ['Sword ⚔️ VS 🏹 Bow', 'Hammer 🔨 VS 🏹 Bow']);
  assert.deepEqual(publishedHistory(path.join(out, 'missing')), []);
});

test('Instagram caption: same text as the description, 5 hashtags (Instagram cap), same for any result', () => {
  const s = setup({ scenario_id: 'hammer_vs_bow', seed: 11, arena: 'center_block', abilities: { fighter_a: ['whirlwind'], fighter_b: ['arcane_volley'] } });
  const pkg = pkgFor(s);
  const c = pkg.instagram_caption;
  assert.equal(c, pkg.description);
  assert.ok(c.startsWith(pkg.title + '\n') && c.split('\n')[0].length <= 125);
  assert.equal(c.match(/#\w+/g).length, 5);
  assert.deepEqual(packagingProblems(pkg, pkg.facts, { winner: 'Bow' }), []);
  assert.ok(packagingProblems(Object.assign({}, pkg, { instagram_caption: c + ' real physics' }), pkg.facts, { winner: 'Bow' }).length > 0);
  const m = buildMetadata({ plan: s.plan, spec: s.spec, result: { winner: 'Bow' }, jobId: 'j', createdAt: 't', events: [], startPower: s.startPower, abilityName, arenaName, thumbTime: 1.25 });
  assert.deepEqual(m.instagram, { caption: c, thumb_offset_ms: 1250, share_to_feed: true });
  const other = buildMetadata({ plan: s.plan, spec: s.spec, result: { winner: 'Hammer' }, jobId: 'j', createdAt: 't', events: [], startPower: s.startPower, abilityName, arenaName, thumbTime: 1.25 });
  assert.equal(other.instagram.caption, m.instagram.caption, 'the result never changes the caption');
});
