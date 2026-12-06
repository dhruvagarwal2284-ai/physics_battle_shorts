// Layout audit (visual QA without pixels): replays a battle or challenge headlessly and checks, frame by
// frame, the SCREEN boxes the renderer draws (engine/overlay.js + the fx director's placement): the header
// and ability HUD / challenge HUD against the platforms' top safe zone, HP circles / bars / crowns, ability
// labels, damage numbers, the K.O. call, weapon sprites, the result card, and (challenges) the objective,
// counter, bar, clock and COMPLETE / FAILED card. It cannot judge art, so contact sheets
// (scripts/visual-review.js) are still reviewed by eye; it catches deterministic layout faults.
//
// critical (fail when sustained: >= minRun frames in a row, default 6 = 0.1 s; weapon / result checks 18 = 0.3 s):
//   safe_zone          header / HUD / challenge HUD text above the platforms' top safe zone
//   hud_bounds         an ability row leaves its half of the header or crosses the centre gutter (static)
//   hud_overlap        two ability rows / challenge HUD pieces overlap, or the header reaches them
//   label_on_hp        an ability label covers an HP circle          number_on_hp   a damage number does
//   on_ko_call         a label / number covers the K.O. / TIME! call  label_overlap  two labels overlap
//   label_on_weapon    an ability label lies across a weapon sprite / chain / flying arrow (>= 0.3 s)
//   label_lost         an ability label was never shown
//   result_on_winner   the winner (challenge: the weapon) is behind the result card (>= 0.3 s)
//   hook_covered       cold-open / objective line: > 5 % of a line covered by a sprite / HP stack / pendulum for
//                      >= 0.2 s, or lying on the pre-fight card
//   number_on_hook     a damage number on the challenge objective
//   result_clipped     challenge objective / result text outside the board or above the safe zone
//   result_short       challenge result readable < 2.5 s
//   card_crossed       a fighter, weapon, HP stack, damage number or label touches the pre-fight card while it
//                      shows (any single frame; the card is placed clear of all of them, or not shown)
// flagged (reported, never fail): label_out_of_arena, number_out_of_arena, label_on_bar, number_on_bar,
//   number_on_weapon, result_on_loser, label_short (visible < 0.3 s), hook_on_scenery (the line lies across a fixed
//   ledge / block / spike strip, which is drawn under it: legible, only used when every other height is covered)
'use strict';

const OV = require('./overlay');
const G = require('./glyphs');

const CRITICAL = ['safe_zone', 'hud_bounds', 'hud_overlap', 'label_on_hp', 'number_on_hp', 'on_ko_call', 'label_overlap', 'label_on_weapon',
  'label_lost', 'result_on_winner', 'hook_covered', 'number_on_hook', 'result_clipped', 'result_short', 'card_crossed'];
// card_crossed fails on a single frame: the pre-fight card's position is chosen so nothing crosses it at all.
const LONG = { label_on_weapon: 18, result_on_winner: 18, hook_covered: 12, card_crossed: 1 };

function screenSides(st) {
  const [left, right] = st.combatants;
  return st.swapSides ? [right, left] : [left, right];
}

/** Static check of the ability HUD layout for one battle state (rows from the engine's ability slots), in screen space. */
function hudLayoutFor(st, L) {
  if (!st.abil || !L.abilityHud) return null;
  const [scrL, scrR] = screenSides(st);
  const H = L.abilityHud, meterW = H.segs * (H.segW + H.segGap) - H.segGap;
  const ui = (d) => Object.assign({ short: d.display_name.toUpperCase().slice(0, 10), icon: 'burst' }, d.ui || {});
  return OV.abilityHud(OV.screenLayout(L), [['left', scrL], ['right', scrR]].map(([side, c]) => ({
    side, rows: st.abil.slots.filter((s) => s.owner === c).map((s) => ({ short: ui(s.def).short, charges: s.def.charges != null ? s.def.charges : null, iconW: G.iconBitmap(ui(s.def).icon)[0].length })),
  })), meterW);
}

function hudProblems(hud) {
  const out = [];
  if (!hud) return out;
  for (const r of hud.rows) {
    const reg = hud.regions[r.side];
    if (r.box.x0 < reg.x0 - 1e-6 || r.box.x1 > reg.x1 + 1e-6) out.push(`hud_bounds: ${r.side} row ${r.i + 1} (${r.label}) spans ${Math.round(r.box.x0)}..${Math.round(r.box.x1)}, region ${Math.round(reg.x0)}..${Math.round(reg.x1)}`);
  }
  for (let i = 0; i < hud.rows.length; i++) for (let j = i + 1; j < hud.rows.length; j++) {
    if (OV.intersects(hud.rows[i].box, hud.rows[j].box)) out.push(`hud_overlap: ${hud.rows[i].side} ${hud.rows[i].i + 1} / ${hud.rows[j].side} ${hud.rows[j].i + 1}`);
  }
  return out;
}

/** Header + HUD top block against the safe zone (static). Returns { header, problems }. */
function topProblems(st, L, CRm) {
  const out = [];
  const safeTop = (L.safe && L.safe.top) || 0, B = OV.boardRect(L), BA = OV.screenLayout(L).arena;
  const [scrL, scrR] = screenSides(st);
  const nRows = st.abil ? Math.max(0, ...st.combatants.map((c) => st.abil.slots.filter((x) => x.owner === c).length)) : 0;
  const blockTop = st.challenge && CRm ? CRm.hudTopOf(BA) : nRows ? OV.hudBlockTop(L, nRows) : null;
  const icons = st.challenge ? [scrL.obj.icon || scrL.obj] : [scrL.obj.icon || scrL.obj, scrR.obj.icon || scrR.obj];
  const TL = OV.topLayout(L, icons, blockTop);
  if (TL.top < safeTop) out.push(`safe_zone: header top ${Math.round(TL.top)} < ${safeTop}`);
  if (!TL.fits) out.push(`safe_zone: header does not fit between the safe zone and the HUD (font ${TL.fontSize})`);
  if (TL.bottom > (blockTop != null ? blockTop : B.y)) out.push(`hud_overlap: header bottom ${Math.round(TL.bottom)} reaches the HUD / board (${Math.round(blockTop != null ? blockTop : B.y)})`);
  if (blockTop != null && blockTop < safeTop) out.push(`safe_zone: HUD top ${Math.round(blockTop)} < ${safeTop}`);
  return { header: TL, problems: out };
}

function makeTracker(minRun) {
  const counts = {}, runs = {}, cur = {}, examples = {};
  return {
    counts, runs, examples,
    frame(hit) {
      for (const k of new Set([...Object.keys(cur), ...hit.keys()])) {
        if (hit.has(k)) { counts[k] = (counts[k] || 0) + 1; cur[k] = (cur[k] || 0) + 1; runs[k] = Math.max(runs[k] || 0, cur[k]); if (!examples[k]) examples[k] = hit.get(k); } else cur[k] = 0;
      }
    },
    critical(statics) {
      const out = statics.slice();
      for (const k of CRITICAL) if ((runs[k] || 0) >= (LONG[k] || minRun)) out.push(`${k}: ${counts[k]} frames, longest ${runs[k]} in a row (${examples[k]})`);
      return out;
    },
  };
}

/**
 * Audit every frame of an already-created battle or challenge (engine/battle.js createBattle result, not
 * stepped yet). Returns { kind, frames, hud, header, counts, runs, examples, critical, passed }.
 */
function auditBattle(battle, L, opts = {}) {
  const st = battle.state, minRun = opts.minRun || 6;
  const CRm = st.challenge ? require('./challenge_render') : null;
  const LS = OV.screenLayout(L), BA = LS.arena, boardBox = OV.box(BA.x, BA.y, BA.x + BA.w, BA.y + BA.h);
  const safeTop = (L.safe && L.safe.top) || 0;
  const hud = st.challenge ? null : hudLayoutFor(st, L);
  const top = topProblems(st, L, CRm);
  const statics = hudProblems(hud).concat(top.problems);
  const T = makeTracker(minRun);
  const total = battle.totalFrames();
  const bounds = st.fx.bounds;
  const loopOn = !!(L.loop && opts.loop);
  const tagSeen = new Map();
  let frames = 0, resultShownFrom = null, resultStatic = null;
  // Pre-fight card (Season 2): while it shows, no fighter / weapon / HP stack / damage number / label may touch it.
  // The card's drawn pieces (records, badges, vote prompt), as the renderer draws them (engine/overlay.js preFightPieces).
  const cardOn = () => { const c = st.fx.card; return c && !c.suppressed && c.pieces && c.pieces.length && st.countdown && st.countdown.cold && st.time < c.until ? c.pieces : null; };
  const hitsAny = (pcs, b) => pcs.some((q) => OV.intersects(q, b));
  function cardCheck(mark, hp, wpn, tags, pops) {
    const pcs = cardOn();
    if (!pcs) return;
    for (const c of st.combatants.filter((x) => x.body && !x.removed)) if (hitsAny(pcs, st.fx.geom.footprint(c))) mark('card_crossed', `${c.name} on the pre-fight card`);
    if (wpn.some((w) => hitsAny(pcs, w))) mark('card_crossed', 'weapon on the pre-fight card');
    if (st.fx.geom.projectileBoxes().some((w) => hitsAny(pcs, w))) mark('card_crossed', 'arrow on the pre-fight card');
    if (st.fx.geom.sceneryPolys().some((pg) => pcs.some((q) => OV.polyRect(pg, q)))) mark('card_crossed', 'arena scenery (obstacle / pendulum) on the pre-fight card');
    for (const h of hp) for (const b of [h.g.circle, h.g.bar, h.g.crown].filter(Boolean)) if (hitsAny(pcs, b)) mark('card_crossed', `${h.c.name} HP on the pre-fight card`);
    for (const t of tags) if (hitsAny(pcs, t.box)) mark('card_crossed', `"${t.text}" on the pre-fight card`);
    for (const { pp, b } of pops) if (hitsAny(pcs, b)) mark('card_crossed', `"${pp.text}" on the pre-fight card`);
  }
  { // frame 0 (the cover)
    const hit = new Map(), geo = st.fx.geom;
    cardCheck((k, d) => { if (!hit.has(k)) hit.set(k, `t=0.00s ${d}`); }, geo.hpFighters().map((c) => ({ c, g: geo.hpOf(c) })), geo.weaponBoxes(), [], []);
    T.frame(hit);
  }
  while (st.frame < total && !(st.endTime != null && st.time >= st.endTime)) {
    battle.step();
    frames++;
    const fx = st.fx, geo = fx.geom, hit = new Map();
    const mark = (k, detail) => { if (!hit.has(k)) hit.set(k, `t=${st.time.toFixed(2)}s ${detail}`); };
    const hp = geo.hpFighters().map((c) => ({ c, g: geo.hpOf(c) }));
    const wpn = geo.weaponBoxes();
    const tags = (fx.tags || []).filter((t) => t.shown && !t.hidden && t.box);
    for (const t of fx.tags || []) { const r = tagSeen.get(t) || { vis: 0, text: t.text }; if (t.shown && !t.hidden && t.box) r.vis++; tagSeen.set(t, r); }
    const pops = (fx.popups || []).filter((pp) => !pp.still && !pp.hidden && pp.age < pp.life * 0.9).map((pp) => ({ pp, b: OV.popupBox(pp) }));
    const ko = fx.koBox && (fx.popups || []).some((pp) => pp.still) ? fx.koBox : null;
    for (const t of tags) {
      for (const h of hp) {
        if (OV.intersects(t.box, h.g.circle)) mark('label_on_hp', `"${t.text}" on ${h.c.name} HP`);
        else if (OV.intersects(t.box, h.g.bar) || (h.g.crown && OV.intersects(t.box, h.g.crown))) mark('label_on_bar', `"${t.text}" on ${h.c.name} bar/crown`);
      }
      const tArea = Math.max(1, (t.box.x1 - t.box.x0) * (t.box.y1 - t.box.y0));
      if (wpn.reduce((n, w) => n + OV.overlapArea(t.box, w), 0) > OV.SOFT_GRAZE * tArea) mark('label_on_weapon', `"${t.text}"`);
      if (!OV.inside(t.box, bounds)) mark('label_out_of_arena', `"${t.text}"`);
      if (ko && OV.intersects(t.box, ko)) mark('on_ko_call', `"${t.text}"`);
    }
    for (let i = 0; i < tags.length; i++) for (let j = i + 1; j < tags.length; j++) if (OV.intersects(tags[i].box, tags[j].box)) mark('label_overlap', `"${tags[i].text}" / "${tags[j].text}"`);
    for (const { pp, b } of pops) {
      for (const h of hp) {
        if (OV.intersects(b, h.g.circle)) mark('number_on_hp', `"${pp.text}" on ${h.c.name} HP`);
        else if (OV.intersects(b, h.g.bar) || (h.g.crown && OV.intersects(b, h.g.crown))) mark('number_on_bar', `"${pp.text}" on ${h.c.name} bar/crown`);
      }
      if (wpn.reduce((n, w) => n + OV.overlapArea(b, w), 0) > OV.SOFT_GRAZE * Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0))) mark('number_on_weapon', `"${pp.text}"`);
      if (!OV.inside(b, bounds)) mark('number_out_of_arena', `"${pp.text}"`);
      if (ko && OV.intersects(b, ko)) mark('on_ko_call', `"${pp.text}"`);
    }
    // Result card: visible from the call + its delay; the winner (challenge: the weapon) must not be behind it.
    if (fx.banner && fx.banner.box) {
      const delay = st.challenge ? CRm.RESULT.delay : loopOn ? L.loop.bandDelay : 0.9;
      if (st.time >= fx.banner.t0 + delay + 0.25) {
        if (resultShownFrom == null) resultShownFrom = st.time;
        const band = fx.banner.box;
        const main = st.challenge ? st.combatants[0] : st.winner;
        for (const c of st.combatants.filter((x) => x.body && !x.removed)) {
          const fp = geo.footprint(c), a = OV.overlapArea(fp, band), area = Math.max(1, (fp.x1 - fp.x0) * (fp.y1 - fp.y0));
          if (a / area > 0.25) mark(c === main ? 'result_on_winner' : 'result_on_loser', `${c.name} ${Math.round((100 * a) / area)}% behind the card`);
        }
        if (st.challenge && !resultStatic) {
          const v = st.challenge, R = CRm.resultGeom(BA, fx.banner.cy, (v.resultRows || []).length);
          resultStatic = [];
          for (const [nm, b] of [['title', R.title], ['label', R.label], ...R.rows.map((b, i) => [`row ${i + 1}`, b])]) {
            if (!OV.inside(b, boardBox) || b.y0 < safeTop) resultStatic.push(`result_clipped: ${nm} ${Math.round(b.y0)}..${Math.round(b.y1)}`);
          }
        }
      }
    }
    // Hook (cold-open line / challenge objective): covered by sprites, numbers on it, outside the board.
    if (fx.hook && st.countdown && st.countdown.cold && st.time < fx.hook.hold) {
      const cov = OV.hookCover(fx.hook.boxes, geo.hookObstacles(wpn));
      if (cov > OV.HOOK_COVERED) mark('hook_covered', `"${fx.hook.text}" ${Math.round(100 * cov)}% of a line covered`);
      for (const b of fx.hook.boxes) {
        if (b.y0 < safeTop || !OV.inside(b, boardBox)) mark('result_clipped', 'hook outside the board');
        if ((fx.hookReserved || []).some((r) => OV.intersects(b, r))) mark('hook_covered', 'hook on the pre-fight card');
        if (geo.staticScenery().some((pg) => OV.polyRect(pg, b))) mark('hook_on_scenery', 'hook across the arena scenery (drawn under it)');
        for (const { pp, b: pb } of pops) if (OV.intersects(pb, b)) mark('number_on_hook', `"${pp.text}"`);
      }
    }
    // Challenge: HUD pieces.
    if (st.challenge) {
      const v = st.challenge;
      const parts = Object.entries(CRm.hudGeom(BA, v));
      for (let i = 0; i < parts.length; i++) {
        const [n1, b1] = parts[i];
        if (b1.y0 < safeTop) mark('safe_zone', `challenge ${n1} top ${Math.round(b1.y0)}`);
        if (b1.y1 > BA.y) mark('hud_overlap', `challenge ${n1} reaches the board`);
        for (let j = i + 1; j < parts.length; j++) if (OV.intersects(b1, parts[j][1])) mark('hud_overlap', `challenge ${n1} / ${parts[j][0]}`);
      }
    }
    cardCheck(mark, hp, wpn, tags, pops);
    T.frame(hit);
  }
  const extra = (resultStatic || []).slice();
  let lost = 0;
  for (const [, r] of tagSeen) {
    if (r.vis === 0) { lost++; extra.push(`label_lost: "${r.text}" never shown`); }
    else if (r.vis < 18) T.counts.label_short = (T.counts.label_short || 0) + 1;
  }
  if (lost) T.counts.label_lost = lost;
  if (st.challenge && resultShownFrom != null && st.endTime != null && st.endTime - resultShownFrom < 2.5) extra.push(`result_short: result readable ${(st.endTime - resultShownFrom).toFixed(2)} s`);
  const critical = T.critical(statics.concat(extra));
  return {
    kind: st.challenge ? 'challenge' : 'battle', frames, header: top.header,
    hud: hud ? { scale: hud.scale, rows: hud.rows.map((r) => ({ side: r.side, i: r.i, label: r.label + r.suffix, box: r.box })) } : null,
    counts: T.counts, runs: T.runs, examples: T.examples, critical, passed: critical.length === 0,
  };
}

/**
 * Build the battle from resolved scenario/defs (what the worker renders) and audit it. Two passes, like
 * video/produce.js: the first picks the result-card height (scenario.result_band) from the whole run.
 */
function auditScenario({ scenario, defs, seed, fps = 60, layout }) {
  const Matter = require('matter-js');
  const objects = require('./objects');
  const { createBattle, runHeadless } = require('./battle');
  const { applyPrePass } = require('./fx');
  const { LAYOUT } = require('./layout');
  const L = layout || LAYOUT;
  const sc = Object.assign({}, scenario);
  if (!Number.isInteger(sc.result_band) || !Number.isInteger(sc.hook_slot) || !Number.isInteger(sc.prefight_slot)) {
    const pre = runHeadless({ Matter, scenario: sc, defs, objects, layout: L, seed, fps });
    applyPrePass(pre.state, sc);
  }
  const battle = createBattle({ Matter, scenario: sc, defs, objects, layout: L, seed, fps });
  return auditBattle(battle, L, { crown: sc.presentation && sc.presentation.crown, loop: !!(sc.presentation && sc.presentation.loop === true) });
}

module.exports = { auditBattle, auditScenario, hudLayoutFor, hudProblems, topProblems, CRITICAL };
