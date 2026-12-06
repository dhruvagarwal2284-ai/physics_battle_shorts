// FX director: turns combat events into small, restrained feedback state:
// damage numbers, a tiny impact flash, a few pixel chips, a sprite hit-flash,
// an animated HP bar, and (heavy hits only) a very small shake / hit-stop.
// It never touches physics bodies. It lives inside the battle state and is
// advanced every video frame by battle.step(), so any render worker that
// fast-forwards to frame N sees exactly the same effect state.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./events'), require('./overlay'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.fx = factory(PBS.events, PBS.overlay);
  }
})(typeof self !== 'undefined' ? self : this, function (Events, OV) {
  'use strict';

  const EV = Events.EV;

  const DEFAULTS = {
    hitStop: { heavy: 0.05, crit: 0.07, defeat: 0.25 },
    shake: { heavy: 0.5, crit: 0.7, defeat: 1 },
    lowHealth: 0.3,
    popupLife: 0.6,
    critPopupLife: 0.8,
  };

  function createFx(p) {
    const { bus, state, rng, controls } = p;
    const A = p.arena || { x: 0, y: 0, w: 1080, h: 1920 };
    const cfg = Object.assign({}, DEFAULTS, p.config || {});
    const fx = { particles: [], popups: [], flashes: [], shake: 0, hud: {}, banner: null, last: {}, trails: [], tags: [], countdown: null, slotFx: {} };
    bus.on('*', (e) => {
      const who = e.by || e.attacker || e.target || '';
      fx.last[`${e.type}:${who}`] = e.t;
    });
    const byName = (n) => state.combatants.find((c) => c.name === n);
    for (const c of state.combatants) fx.hud[c.name] = { bar: c.hp, flash: 0 };

    // ---- overlay placement (engine/overlay.js; presentation only, no randomness) ----
    // Every notification is a measured SCREEN box (the renderer draws UI in screen space; the arena is
    // drawn as the board, engine/overlay.js boardRect) placed among a few candidate spots around the
    // action. Hard obstacles (never covered): HP circles / bars / crowns, other labels and numbers, the
    // K.O. call. Soft obstacles (avoided when any spot allows): the weapon sprites themselves (rotated
    // blade / haft / head chunks), the flail's chain and ball, flying arrows.
    const L = p.layout || null;
    const inner = p.inner || { x0: A.x, y0: A.y, x1: A.x + A.w, y1: A.y + A.h };
    const M = L ? OV.boardMap(L) : { B: { x: A.x, y: A.y, w: A.w, h: A.h, k: 1 }, k: 1, pt: (x, y) => ({ x, y }), box: (b) => b, len: (v) => v };
    const BB = M.B; // board rect on screen
    const SP = 11; // sprite pixel in world units (engine/shapes.js PIX)
    const innerS = M.box(OV.box(inner.x0, inner.y0, inner.x1, inner.y1));
    const topRow = L && L.seasonTag ? BB.y + L.seasonTag.pad + OV.pixH(L.seasonTag.scale) + 8 : BB.y + 10;
    const NB = OV.box(innerS.x0 + 10, Math.max(innerS.y0 + 10, topRow), innerS.x1 - 10, innerS.y1 - 10);
    fx.bounds = NB;
    const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const union = (a, b) => OV.box(Math.min(a.x0, b.x0), Math.min(a.y0, b.y0), Math.max(a.x1, b.x1), Math.max(a.y1, b.y1));
    const bnd = (b) => M.box(OV.box(b.min.x, b.min.y, b.max.x, b.max.y));
    const hubS = (c) => M.pt(p.hubWorld(c).x, p.hubWorld(c).y);
    // Fighters whose HP circle is drawn (a challenge draws only the weapon's).
    const hpFighters = () => (state.challenge ? [state.combatants[0]] : state.combatants.filter((c) => !c.removed));
    const hpOf = (c) => OV.mapGeom(OV.hpGeom(p.hubWorld(c), c.obj.hub.r, p.crown === c.name, inner, L), M);
    function hpObstacles() {
      const o = [];
      if (!p.hubWorld) return o;
      for (const c of hpFighters()) { const g = hpOf(c); o.push(OV.pad(g.circle, 4), OV.pad(g.bar, 4)); if (g.crown) o.push(OV.pad(g.crown, 4)); }
      return o;
    }
    // Weapon sprite chunks: the opaque pixels of each sprite cut into 4 slices along its long axis, each
    // slice's local box rotated with the body every frame (a diagonal blade is 4 small boxes, not one huge one).
    const chunkCache = new Map();
    function chunksOf(sp) {
      if (chunkCache.has(sp)) return chunkCache.get(sp);
      const pts = [];
      for (let y = 0; y < sp.h; y++) for (let x = 0; x < sp.w; x++) if (sp.px[y][x]) pts.push([(x - sp.ox) * SP, (y - sp.oy) * SP]);
      const alongX = sp.w >= sp.h, key = (q) => (alongX ? q[0] : q[1]);
      pts.sort((a, b) => key(a) - key(b));
      const out = [], n = 4;
      for (let i = 0; i < n; i++) {
        const seg = pts.slice(Math.floor((i * pts.length) / n), Math.floor(((i + 1) * pts.length) / n));
        if (!seg.length) continue;
        out.push(OV.box(Math.min(...seg.map((q) => q[0])) - SP / 2, Math.min(...seg.map((q) => q[1])) - SP / 2, Math.max(...seg.map((q) => q[0])) + SP / 2, Math.max(...seg.map((q) => q[1])) + SP / 2));
      }
      chunkCache.set(sp, out);
      return out;
    }
    function spriteBoxes(obj, body) {
      if (!obj || !obj.sprite || !body || !body.plugin || !body.plugin.origin) return [];
      const o = body.plugin.origin, a = body.angle, ca = Math.cos(a), sa = Math.sin(a);
      const ox = body.position.x + o.x * ca - o.y * sa, oy = body.position.y + o.x * sa + o.y * ca;
      return chunksOf(obj.sprite).map((b) => {
        const xs = [], ys = [];
        for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]]) { xs.push(ox + x * ca - y * sa); ys.push(oy + x * sa + y * ca); }
        return M.box(OV.box(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)));
      });
    }
    /** Soft obstacles: every live fighter's weapon chunks (+ chain / ball), challenge targets, flying arrows. */
    function weaponBoxes() {
      const out = [];
      for (const c of state.combatants) {
        if (c.removed || !c.body) continue;
        out.push(...spriteBoxes(c.obj, c.body));
        if (c.extra && c.extra.bodies) for (const eb of c.extra.bodies) out.push(OV.pad(bnd(eb.bounds), 2));
      }
      for (const pr of state.projectiles || []) if (pr.state === 'flying' && pr.body) out.push(...spriteBoxes(pr.obj, pr.body));
      return out;
    }
    /**
     * Every arrow / projectile still on screen (flying, stuck in a surface, loose on the floor, embedded in a
     * fighter): the static lines drawn under everything (cold-open line, pre-fight card) must keep clear of all
     * of them, not only of the flying ones (weaponBoxes).
     */
    function projectileBoxes() {
      const out = [];
      for (const pr of state.projectiles || []) if (pr.state !== 'gone' && pr.body && !(pr.alpha <= 0.02)) out.push(...spriteBoxes(pr.obj, pr.body));
      return out;
    }
    /**
     * Arena scenery as screen polygons: every arena obstacle (ramps, ledges, blocks, spike strips, pad bases,
     * ice) and each pendulum log + its chains (they move). The pre-fight card is placed clear of these too:
     * its usual spot sits above every arena's floor art, but a moved card must not land on a slab or spikes.
     */
    const toS = (x, y) => { const q = M.pt(x, y); return [q.x, q.y]; };
    let staticPolys = null;
    /** The arena's fixed pieces only (ramps, ledges, blocks, spike strips, pad bases, ice), screen polygons. */
    function staticScenery() {
      if (!staticPolys) staticPolys = (state.obstacles || []).filter((o) => o.pts && o.pts.length >= 3).map((o) => o.pts.map(([x, y]) => toS(x, y)));
      return staticPolys;
    }
    /** Pendulum logs (screen boxes; they swing over anything drawn under them). */
    function pendulumBoxes() {
      const H = state.hazards;
      return ((H && H.pendulums) || []).filter((pd) => pd.body).map((pd) => bnd(pd.body.bounds));
    }
    function sceneryPolys() {
      const out = staticScenery().slice(), H = state.hazards;
      for (const pd of (H && H.pendulums) || []) {
        const b = pd.body;
        if (!b) continue;
        out.push(b.vertices.map((v) => toS(v.x, v.y)));
        const ca = Math.cos(b.angle), sa = Math.sin(b.angle);
        for (const ch of pd.chains || []) {
          const ex = b.position.x + ch.local.x * ca - ch.local.y * sa, ey = b.position.y + ch.local.x * sa + ch.local.y * ca;
          const sx = pd.pivot.x, sy = pd.pivot.y, d = Math.hypot(ex - sx, ey - sy) || 1, w = SP * 0.75;
          const nx = (-(ey - sy) / d) * w, ny = ((ex - sx) / d) * w;
          out.push([toS(sx + nx, sy + ny), toS(ex + nx, ey + ny), toS(ex - nx, ey - ny), toS(sx - nx, sy - ny)]);
        }
      }
      return out;
    }
    /** Whole visual footprint of a fighter / target: body (+ chain / ball) and its HP stack (screen). */
    function footprint(c) {
      let u = bnd(c.body.bounds);
      if (c.extra && c.extra.bodies) for (const eb of c.extra.bodies) u = union(u, bnd(eb.bounds));
      if (p.hubWorld && hpFighters().includes(c)) u = union(u, hpOf(c).stack);
      return u;
    }
    // Geometry for the layout audit / renderer (not enumerable: never serialised with the state).
    Object.defineProperty(fx, 'geom', { value: { board: BB, map: M, hpOf: (c) => hpOf(c), weaponBoxes, spriteBoxes, footprint, hpFighters, bandCands: () => bandCands(), BAND_FR: () => BAND_FR, hookCands: () => OV.HOOK_FR.map((f, i) => hookAt(i)), hookObstacles, projectileBoxes, sceneryPolys, staticScenery, cardCands: () => cardCands() }, enumerable: false });
    // Where the fighters stand on the opening frame (the cover).
    fx.spawnBoxes = p.hubWorld ? state.combatants.filter((c) => c.body && !c.removed).map(footprint) : [];
    // Cold-open line / challenge objective: one of OV.HOOK_FR heights. The produce pre-pass (chooseHookSlot)
    // picks the one that stays clearest of the fighters while it shows; without it, the first one clear of
    // the opening frame's fighters.
    const LSx = L ? OV.screenLayout(L) : null;
    const hookAt = (i) => OV.hookLayout(LSx, p.hook.text, OV.HOOK_FR[i]);
    fx.hook = null;
    // Pre-fight card (Season 2 records / badges / vote prompt; engine/renderer.js s2Layout): drawn under
    // everything that moves until layout preFight.until. It goes at one of cardCands() (the layout's anchor
    // first); the produce pre-pass (choosePreFightSlot) picks the first height that no fighter, weapon, HP
    // stack, damage number or label crosses at ANY frame of that time, or -1 when none is clear, and then the
    // card is not shown (never drawn under something that crosses it).
    const PFs = LSx && LSx.preFight ? LSx.preFight : null;
    const cardBase = PFs && p.hook ? OV.preFightBox(LSx, p.hook.pres) : null;
    // Candidate tops: the layout's anchor first, then a 12 px grid over the board, nearest to the anchor first
    // (ties: the lower one), so the card stays near its usual spot whenever that is clear.
    const CARD_STEP = 12;
    function cardCands() {
      if (!cardBase) return [];
      const h = cardBase.y1 - cardBase.y0, lo = Math.ceil(NB.y0 + 4), hi = Math.floor(NB.y1 - h - 4);
      if (hi < lo) return [];
      const anchor = Math.round(clampN(PFs.top, lo, hi)), tops = [anchor];
      const grid = [];
      for (let t = lo; t <= hi; t += CARD_STEP) if (t !== anchor) grid.push(t);
      grid.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor) || b - a);
      // box: the whole card (the cold-open line keeps clear of it); pieces: the drawn record / badge / vote boxes
      // (what nothing may touch: the card has no background, so its empty corners are free arena).
      const sides = OV.preFightSides(p.hook.pres, p.hook.lr, state.combatants, !!p.hook.swap);
      return tops.concat(grid).map((top) => ({ top, box: OV.preFightBox(LSx, p.hook.pres, top), pieces: OV.preFightPieces(LSx, p.hook.pres, sides, top).map((q) => q.box) }));
    }
    fx.card = null;
    if (cardBase && cardCands().length) {
      const cands = cardCands(), cs = p.hook.cardSlot, until = PFs.until;
      if (cs === -1) fx.card = { slot: -1, suppressed: true, set: true, until, top: null, box: null };
      else {
        const i = Number.isInteger(cs) && cs >= 0 && cs < cands.length ? cs : 0;
        fx.card = Object.assign({ slot: i, suppressed: false, set: Number.isInteger(cs), until }, cands[i]);
      }
    }
    if (p.hook && LSx && LSx.hook) {
      fx.hookReserved = fx.card && fx.card.box ? [OV.pad(fx.card.box, 14)] : [];
      let slot = Number.isInteger(p.hook.slot) && p.hook.slot >= 0 && p.hook.slot < OV.HOOK_FR.length ? p.hook.slot : null;
      if (slot == null) slot = OV.place(OV.HOOK_FR.map((f, i) => hookAt(i).box), fx.spawnBoxes.map((b) => OV.pad(b, 12)).concat(fx.hookReserved), null).i;
      // hold: how long it shows; the pre-pass may end it early (scenario.hook_hold) when the fight reaches it.
      const hold = Number.isFinite(p.hook.until) ? Math.max(HOOK_MIN, Math.min(p.hook.hold, p.hook.until)) : p.hook.hold;
      fx.hook = Object.assign({ slot, hold, full: p.hook.hold, text: p.hook.text }, hookAt(slot));
      fx.early = []; // per frame while the hook shows: footprints + weapon chunks (for chooseHookSlot)
    }
    const hookLive = () => (fx.hook && state.time < fx.hook.hold ? fx.hook.boxes.map((b) => OV.pad(b, 6)) : []);
    // While the pre-fight card shows at its pre-pass height, numbers and labels treat it as a hard obstacle
    // (the pre-pass already chose a height their natural spots avoid; this keeps it true when the cold-open
    // line moved). Without a pre-pass position (the pre-pass itself) nothing avoids it, so the pre-pass
    // records where things would naturally go.
    const cardLive = () => (fx.card && fx.card.set && fx.card.box && state.time < fx.card.until ? fx.card.pieces.map((b) => OV.pad(b, 4)) : []);
    // Per frame while the card shows: everything that moves (choosePreFightSlot); frame 0 (the cover) first.
    if (fx.card && p.hubWorld) fx.cardEarly = [{ t: 0, boxes: state.combatants.filter((c) => c.body && !c.removed).map(footprint).concat(weaponBoxes(), projectileBoxes(), hpObstacles()), polys: sceneryPolys() }];
    /** What must not cover the hook line: fighters (a challenge's own weapon excepted: it is the subject), weapons, every arrow on screen, pendulum logs, HP stacks. */
    function hookObstacles(wpn) {
      const own = state.challenge ? state.combatants[0] : null;
      return state.combatants.filter((c) => c.body && !c.removed && c !== own).map(footprint).concat(wpn || weaponBoxes(), projectileBoxes(), pendulumBoxes(), hpObstacles());
    }
    const popupBoxOf = OV.popupBox;
    fx.koBox = null;

    /** Square pixel chips (same pixel size as the sprites). */
    function chips(x, y, n, speed, colors, life = 0.35) {
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, Math.PI * 2), s = rng.range(0.4, 1) * speed;
        fx.particles.push({
          x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - speed * 0.25,
          life: life * rng.range(0.7, 1.2), age: 0, color: colors[i % colors.length],
        });
      }
    }
    const flash = (x, y, size, life = 0.07) => fx.flashes.push({ x, y, size, age: 0, life });
    const shake = (a) => { fx.shake = Math.min(1, Math.max(fx.shake, a)); };

    /**
     * Damage-number spots around its target's HP stack, in preference order: above it, the side the hit
     * came from, the other side, level with the circle, higher, below. `rise` lifts the upper spots.
     */
    function popupCands(pp, tgt, rise) {
      const h = hubS(tgt), g = hpOf(tgt), sz = OV.popupSize(pp.text, pp.size, pp.crit);
      const at = (cx, by) => OV.box(cx - sz.w / 2, by - sz.h, cx + sz.w / 2, by);
      const right = (yy) => at(g.circle.x1 + 10 + sz.w / 2, yy), left = (yy) => at(g.circle.x0 - 10 - sz.w / 2, yy);
      const sideFirst = pp.fromRight ? [right, left] : [left, right];
      return [
        at(h.x + clampN(pp.dx || 0, -30, 30), g.stack.y0 - 8 - rise),
        sideFirst[0](g.circle.y0 + sz.h * 0.6 - rise), sideFirst[1](g.circle.y0 + sz.h * 0.6 - rise),
        sideFirst[0](h.y + sz.h / 2), sideFirst[1](h.y + sz.h / 2),
        at(h.x, g.stack.y0 - 8 - sz.h - 10 - rise),
        at(h.x, g.stack.y1 + 8 + sz.h),
        sideFirst[0](g.stack.y0 - 8 - rise), sideFirst[1](g.stack.y0 - 8 - rise),
        // second ring, a little farther out (used when the weapon itself covers the near spots)
        at(h.x + (pp.fromRight ? 1 : -1) * (sz.w / 2 + 60), g.stack.y0 - 60 - rise), at(h.x - (pp.fromRight ? 1 : -1) * (sz.w / 2 + 60), g.stack.y0 - 60 - rise),
        at(g.circle.x1 + 90 + sz.w / 2, h.y + sz.h / 2), at(g.circle.x0 - 90 - sz.w / 2, h.y + sz.h / 2),
        at(h.x, g.stack.y0 - 8 - 2 * sz.h - 30 - rise), at(h.x, g.stack.y1 + 70 + sz.h),
      ];
    }
    /** Place (or re-place, every frame: the number follows its target) one damage number. */
    function placePopup(pp, hard, soft) {
      const tgt = pp.target ? byName(pp.target) : null;
      if (!tgt || !p.hubWorld || !tgt.obj || !tgt.obj.hub) return null;
      const rise = 26 * Math.min(1, pp.age / pp.life);
      const r = OV.placeTiered(popupCands(pp, tgt, rise), hard, soft, NB, pp.slot, true);
      pp.slot = r.i;
      pp.x = (r.box.x0 + r.box.x1) / 2; pp.y = r.box.y1 - pp.size * 0.525;
      // No spot clear of the HP stacks / labels / numbers this frame: the number steps out of the way and
      // comes back as soon as one is (a spot across a weapon is used only when nothing better exists).
      pp.hidden = !r.hardClean;
      pp.onWeapon = r.hardClean && r.softOverlap > 0;
      return pp.hidden ? null : r.box;
    }
    function popup(e, o = {}) {
      // The number goes in the first clean spot around its target's HP stack and follows that target:
      // never on an HP circle / bar / crown, an ability label, another number or the K.O. call.
      const tgt = byName(e.target);
      const text = o.text || `-${e.amount}`, crit = !!e.crit;
      const size = o.size || Math.round(Math.min(84, (e.cls === 'glancing' ? 42 : 50) + e.amount * 1.6));
      const at = M.pt(e.x, e.y);
      const pp = {
        x: at.x, y: at.y - 34, text, amount: e.amount, crit, big: !!(e.crit || e.heavy), glance: e.cls === 'glancing',
        size, age: 0, life: e.crit ? cfg.critPopupLife : cfg.popupLife, color: o.color,
        target: tgt ? tgt.name : null, fromRight: tgt && p.hubWorld ? e.x >= p.hubWorld(tgt).x : true, dx: tgt && p.hubWorld ? (e.x - p.hubWorld(tgt).x) * M.k : 0,
      };
      placePopup(pp, hpObstacles().concat(fx.tags.filter((t) => t.box && t.shown && !t.hidden).map((t) => t.box), fx.popups.filter((q) => !q.hidden).map(popupBoxOf), fx.koBox ? [fx.koBox] : [], hookLive(), cardLive()), weaponBoxes());
      fx.popups.push(pp);
    }
    /**
     * Round-end call + result band. Candidate heights (fractions of the board); the band goes to the one that
     * covers no fighter. `p.resultBand` (set by video/produce.js from a Node pre-pass of the SAME battle,
     * engine/fx.js chooseResultBand) picks the height that stays clear for the whole result hold, so a fighter
     * still sliding after the K.O. never ends up behind the card. The K.O. / TIME! call sits on its title line.
     */
    // Preference order: the usual middle-upper spot first, then the others; finer steps let the pre-pass
    // find a gap between fighters that are spread over the board.
    const BAND_FR = [0.36, 0.2, 0.56, 0.72, 0.1, 0.84, 0.28, 0.46, 0.64, 0.15, 0.78, 0.9];
    // Battles: title + HP LEFT / HITS (or TIME UP / HP LEFT) + both fighters' damage totals (+ ABILITIES USED).
    // up 136 (was 150): the title keeps a 14 px margin and the taller card ends 14 px higher, so a card at the
    // top of the board no longer rests on the winner's HP bar (engine/renderer.js drawResult, RESULT_UP).
    const bandSize = () => (state.challenge ? { up: 210, down: 190 } : { up: 136, down: state.abil ? 280 : 230 });
    /** Band centre for candidate i: the fraction of the board, kept so the whole card stays on the board. */
    function bandCy(i) {
      const band = bandSize();
      return clampN(BB.y + BB.h * BAND_FR[i], BB.y + band.up + 6, BB.y + BB.h - band.down - 6);
    }
    function bandCands() {
      const band = bandSize();
      return BAND_FR.map((f, i) => { const cy = bandCy(i); return OV.box(BB.x, cy - band.up, BB.x + BB.w, cy + band.down); });
    }
    function bannerAt(kind, label) {
      const cands = bandCands();
      let i;
      if (Number.isInteger(p.resultBand) && p.resultBand >= 0 && p.resultBand < cands.length) i = p.resultBand;
      else {
        const obs = state.combatants.filter((c) => c.body && !c.removed).map((c) => OV.pad(footprint(c), 10));
        i = OV.place(cands.slice(0, 4), obs.concat(fx.popups.map(popupBoxOf)), null).i;
      }
      const cy = bandCy(i);
      const ky = cy - 37;
      fx.popups.push({ x: BB.x + BB.w / 2, y: ky, text: label, amount: 0, crit: false, big: true, size: 124, age: 0, life: 0.9, still: true });
      fx.koBox = popupBoxOf(fx.popups[fx.popups.length - 1]);
      // A damage number still under the call gives way (the call is the critical message).
      for (const pp of fx.popups) if (!pp.still && OV.intersects(popupBoxOf(pp), fx.koBox)) pp.life = Math.min(pp.life, pp.age + 0.1);
      fx.banner = { kind, t0: state.time, cy, band: i, box: cands[i], delay: p.resultDelay || 0 };
      fx.postKo = []; // per frame after the call: every fighter's footprint (for chooseResultBand)
    }
    function onDamage(e) {
      const tgt = byName(e.target);
      const big = e.crit || e.heavy;
      popup(e);
      fx.hud[tgt.name].flash = 1;
      flash(e.x, e.y, big ? 3 : 2, big ? 0.09 : 0.06);
      chips(e.x, e.y, big ? 8 : 4, big ? 520 : 360, [tgt.color, '#f2f2f0']);
      if (e.crit) { controls.hitStop(cfg.hitStop.crit); shake(cfg.shake.crit); }
      else if (e.heavy) { controls.hitStop(cfg.hitStop.heavy); shake(cfg.shake.heavy); }
    }
    bus.on(EV.HIT, onDamage);
    bus.on(EV.CRITICAL_HIT, onDamage);

    bus.on(EV.DEFLECT, (e) => { flash(e.x, e.y, 2, 0.05); chips(e.x, e.y, 3, 340, ['#f2f2f0', '#e2b04a'], 0.25); });
    bus.on(EV.BLOCK, (e) => { chips(e.x, e.y, 2, 260, ['#f2f2f0'], 0.2); });
    bus.on(EV.CLASH, (e) => { flash(e.x, e.y, 2, 0.05); chips(e.x, e.y, 3, 320, ['#f2f2f0', '#e2b04a'], 0.25); });
    bus.on(EV.DEFEATED, (e) => {
      const loser = byName(e.target);
      controls.hitStop(cfg.hitStop.defeat);
      shake(cfg.shake.defeat);
      flash(e.x, e.y, 5, 0.18);
      chips(e.x, e.y, 16, 700, [loser.color, '#f2f2f0', '#6b6f78'], 0.7);
      // Round-end call sits where the result card will appear (not on top of the fighters).
      bannerAt('ko', 'K.O.');
    });
    bus.on(EV.TIME_UP, () => {
      // Same round-end call as a K.O., so a time-out never looks like the video just stopped.
      bannerAt('time', 'TIME!');
    });

    // ---- cumulative damage counters (bottom stats), driven only by real damage events:
    //   HIT / CRITICAL_HIT            (physical impacts; amount is what the target lost)
    //   ABILITY_HIT with direct: true (burn ticks / direct ability damage)
    // (an ABILITY_HIT from a projectile only re-labels a HIT that was already counted.)
    // Each positive amount adds exactly that much to its fighter's total and spawns a
    // "+N" popup at that fighter's counter; simultaneous popups stagger, never replace.
    fx.dmg = {}; fx.dmgPops = []; fx.dmgBump = {};
    for (const c of state.combatants) { fx.dmg[c.name] = 0; fx.dmgBump[c.name] = 9; }
    function addDamage(who, amount, frame) {
      if (!(amount > 0) || fx.dmg[who] == null) return;
      fx.dmg[who] += amount;
      fx.dmgBump[who] = 0;
      fx.dmgPops.push({ who, amount, age: 0, life: 0.75, frame });
    }
    bus.on(EV.HIT, (e) => addDamage(e.attacker, e.amount, e.frame));
    bus.on(EV.CRITICAL_HIT, (e) => addDamage(e.attacker, e.amount, e.frame));
    bus.on(EV.ABILITY_HIT, (e) => { if (e.direct) addDamage(e.by, e.amount, e.frame); });

    // ---- arena hazards / pads (only emitted in arenas that have them) ----
    // Hazard damage credited to the opponent counts in the opponent's Damage counter
    // exactly like a hit (white "<LABEL> -N" + the counter's "+N"); uncredited hazard damage
    // is nobody's: a smaller grey "<LABEL> -N" at the contact, never in either counter.
    fx.padFx = {};
    bus.on(EV.HAZARD_HIT, (e) => {
      const tgt = byName(e.target);
      popup({ x: e.x, y: e.y, target: e.target, amount: e.amount, crit: false, heavy: false, cls: e.credited_to ? 'normal' : 'glancing' },
        { text: `${e.label} -${e.amount}`, size: e.credited_to ? 48 : 40 });
      if (e.credited_to) addDamage(e.credited_to, e.amount, e.frame);
      if (tgt) fx.hud[tgt.name].flash = 1;
      flash(e.x, e.y, 2, 0.06);
      chips(e.x, e.y, 4, 340, [tgt ? tgt.color : '#f2f2f0', e.hazard === 'pendulum' ? '#8c6239' : '#c3cbd4'], 0.3);
    });
    bus.on(EV.PAD_BOUNCE, (e) => { fx.padFx[e.pad] = 0; });

    // ---- abilities: small pixel bursts, a short name tag, trails for dashing bodies / magic bolts.
    const abilDef = (id) => (state.abil && state.abil.defs[id]) || null;
    const shortName = (d) => ((d.ui && d.ui.short) || d.display_name).toUpperCase();
    fx.trails = [];      // {pts:[{x,y}], color, age}
    fx.tags = [];        // {text, sub, x, y, color, age, life, who}
    fx.countdown = null; // {label, age, life, final}
    fx.slotFx = {};      // per ability slot key "<fighter>:<ability>": {ready, fired, miss, hit} ages (from events)
    const slotFx = (by, ability) => (fx.slotFx[`${by}:${ability}`] = fx.slotFx[`${by}:${ability}`] || { ready: 9, fired: 9, miss: 9, hit: 9 });
    const trailFor = new Map();
    bus.on(EV.COUNTDOWN, (e) => { fx.countdown = { label: e.label, age: 0, life: (e.frames || 45) / (state.fps || 60), final: !!e.final }; });
    bus.on(EV.ABILITY_READY, (e) => {
      slotFx(e.by, e.ability).ready = 0;
    });
    bus.on(EV.ABILITY_TRIGGERED, (e) => {
      const d = abilDef(e.ability);
      if (!d) return;
      const V = d.visual_effect || {};
      slotFx(e.by, e.ability).fired = 0;
      chips(e.x, e.y, V.burst || 6, 420, [V.color || '#f2f2f0', V.color2 || '#f2f2f0'], 0.4);
      flash(e.x, e.y, 2, 0.06);
      const c = byName(e.by);
      const h = c && p.hubWorld ? p.hubWorld(c) : { x: e.x, y: e.y };
      // Activation label near the fighter: the registered display name. A spawn
      // ability also says how many bodies it released (from its registered effect).
      const spawn = [...d.physical_effects].find((f) => f.component === 'projectile_spawn');
      fx.tags.push({ text: d.display_name.toUpperCase() + '!', sub: spawn && spawn.count > 1 ? `×${spawn.count}` : '', x: h.x, y: h.y - (c ? c.obj.hub.r : 40) - 120, color: V.color || '#f2f2f0', age: 0, life: 0.9, who: e.by, uid: e.uid, ability: e.ability });
    });
    // Consequence line under the label (event feed): damage an activation caused, or MISS.
    const tagFor = (e) => fx.tags.find((t) => t.uid === e.uid) || null;
    bus.on(EV.ABILITY_HIT, (e) => {
      slotFx(e.by, e.ability).hit = 0;
      const tg = tagFor(e);
      if (tg && e.amount > 0) { tg.dmg = (tg.dmg || 0) + e.amount; tg.sub = `-${tg.dmg}`; tg.life = Math.max(tg.life, tg.age + 0.6); }
      else if (tg && !tg.dmg && e.via === 'impulse') { tg.sub = tg.sub || 'HIT'; }
    });
    bus.on(EV.ABILITY_MISSED, (e) => {
      slotFx(e.by, e.ability).miss = 0;
      const d = abilDef(e.ability);
      const c = byName(e.by);
      if (!d || !c || !c.alive) return;
      const tg = tagFor(e);
      if (tg && tg.age < tg.life) { tg.sub = 'MISS'; tg.missed = true; tg.life = Math.max(tg.life, tg.age + 0.5); return; }
      // Label already gone: a small, dim MISS above the fighter.
      const h = p.hubWorld ? p.hubWorld(c) : { x: 0, y: 0 };
      fx.tags.push({ text: 'MISS', sub: '', small: true, x: h.x, y: h.y - c.obj.hub.r - 120, color: '#9a9ea8', age: 0, life: 0.55, who: e.by });
    });
    bus.on(EV.ABILITY_HIT, (e) => {
      const d = abilDef(e.ability);
      const V = (d && d.visual_effect) || {};
      if (e.direct && e.amount > 0) {
        // Non-impact ability damage (burn ticks etc.): a smaller number in the ability colour.
        const tgt = byName(e.target);
        popup({ x: e.x, y: e.y, target: e.target, amount: e.amount, crit: false, heavy: false, cls: 'normal' }, { size: 40, color: V.color });
        if (tgt) fx.hud[tgt.name].flash = 0.6;
        chips(e.x, e.y, 3, 260, [V.color || '#f2f2f0', V.color2 || '#f2f2f0'], 0.3);
      } else if (e.via === 'reflect' || e.via === 'pierce' || e.via === 'impulse') {
        flash(e.x, e.y, 2, 0.05);
        chips(e.x, e.y, 4, 380, [V.color || '#f2f2f0', V.color2 || '#f2f2f0'], 0.3);
      }
    });

    function update(h) {
      for (const pt of fx.particles) {
        pt.age += h;
        pt.x += pt.vx * h; pt.y += pt.vy * h;
        pt.vy += 1400 * h;
        pt.vx *= 0.96;
      }
      fx.particles = fx.particles.filter((pt) => pt.age < pt.life);
      for (const pp of fx.popups) { pp.age += h; if (!pp.still && !pp.target) pp.y -= 70 * h * Math.max(0, 1 - pp.age / pp.life); }
      fx.popups = fx.popups.filter((pp) => pp.age < pp.life);
      // Damage numbers follow their target (re-placed every frame, keeping their spot while it stays clean).
      const wpn = p.hubWorld ? weaponBoxes() : [];
      {
        const base = hpObstacles().concat(fx.tags.filter((t) => t.box && t.shown && !t.hidden).map((t) => t.box), fx.koBox ? [fx.koBox] : [], hookLive(), cardLive());
        const done = [];
        for (const pp of fx.popups) {
          if (pp.still) continue;
          const b = placePopup(pp, base.concat(done), wpn);
          if (b) done.push(b);
        }
      }
      // While the hook shows: record footprints + weapon chunks + HP stacks (screen) for chooseHookSlot.
      if (fx.early && fx.hook && state.time < fx.hook.full && p.hubWorld) fx.early.push({ t: state.time, boxes: hookObstacles(wpn) });
      // After the round-end call: record every fighter's footprint (screen) for chooseResultBand.
      if (fx.postKo && p.hubWorld) fx.postKo.push({ t: state.time, boxes: state.combatants.filter((c) => c.body && !c.removed).map((c) => ({ name: c.name, box: footprint(c) })) });
      for (const f of fx.flashes) f.age += h;
      fx.flashes = fx.flashes.filter((f) => f.age < f.life);
      fx.shake = Math.max(0, fx.shake - h * 6);
      for (const c of state.combatants) {
        const hud = fx.hud[c.name];
        hud.flash = Math.max(0, hud.flash - h * 12);
        hud.bar += (c.hp - hud.bar) * Math.min(1, h * 10);
      }
      // Ability trails: magic/modified projectiles in flight, and a fighter while a
      // "trail" ability is active (dash). Recorded from the simulation each frame.
      if (state.abil) {
        const live = new Set();
        const track = (key, x, y, color) => {
          live.add(key);
          let t = trailFor.get(key);
          if (!t) { t = { pts: [], color, age: 0 }; trailFor.set(key, t); fx.trails.push(t); }
          t.pts.push({ x, y }); if (t.pts.length > 10) t.pts.shift();
          t.color = color; t.fade = 0;
        };
        for (const pr of state.projectiles) if (pr.state === 'flying' && pr.mods && pr.mods.trail) track(pr, pr.body.position.x, pr.body.position.y, pr.mods.tint || '#f2f2f0');
        for (const inst of state.abil.instances) {
          const V = inst.slot.def.visual_effect || {};
          if (V.kind === 'trail' && !inst.done && state.simTime - inst.t0 < inst.slot.def.duration) {
            const b = inst.owner.body;
            track(inst.owner, b.position.x, b.position.y, V.color || '#f2f2f0');
            // Afterimages (sprite ghosts) of the dashing fighter: body pose every 3rd frame.
            const t = trailFor.get(inst.owner);
            t.ghosts = t.ghosts || [];
            if (state.frame % 3 === 0) { t.ghosts.push({ x: b.position.x, y: b.position.y, a: b.angle, c: inst.owner }); if (t.ghosts.length > 2) t.ghosts.shift(); }
          }
        }
        for (const [key, t] of trailFor) if (!live.has(key)) { t.fade += h; if (t.pts.length) t.pts.shift(); if (t.ghosts && t.ghosts.length && state.frame % 3 === 0) t.ghosts.shift(); if (!t.pts.length && !(t.ghosts && t.ghosts.length)) { trailFor.delete(key); t.dead = true; } }
        fx.trails = fx.trails.filter((t) => !t.dead);
      }
      // Ability labels follow their fighter in the first clean spot (above its HP stack, higher, beside it,
      // diagonally above, below, lower; last a safe spot on the fighter's side of the board's top strip).
      // Hard obstacles (never covered): HP stacks, numbers, other labels, the K.O. call. Soft: weapons /
      // chains / flying arrows. A new label waits up to 0.5 s for a spot clear of both, then takes the
      // hard-clear spot with the least weapon overlap (a shown label steps out if a weapon stays on it, below). A label with no hard-clear spot steps out for that
      // frame and its clock is paused (up to 1.2 s in total), so it is never lost: it always gets its full
      // visible time.
      const tagObs = hpObstacles(), placed = [];
      const popBoxes = fx.popups.filter((pp) => !pp.still && !pp.hidden).map(popupBoxOf).concat(fx.koBox && fx.popups.some((pp) => pp.still) ? [fx.koBox] : []);
      for (const tg of fx.tags) {
        const c = byName(tg.who);
        if (!c || !p.hubWorld) { tg.age += h; tg.shown = true; continue; }
        const g = hpOf(c), hh = hubS(c), sz = OV.tagSize(tg.text, tg.sub, tg.small);
        const rise = 22 * Math.min(1, Math.max(0, tg.age) / 0.9);
        const at = (cx, cy) => OV.cbox(cx, cy, sz.w, sz.h);
        const up = g.stack.y0 - 10 - sz.h / 2 - rise, sideX = g.circle.x1 - g.circle.x0;
        const leftSide = hh.x < BB.x + BB.w / 2;
        // Safe external spots (event-feed style): the board's top strip under its top row, own side first,
        // then the other side, the centre, and the same three along the bottom.
        const xs = [leftSide ? NB.x0 + sz.w / 2 + 6 : NB.x1 - sz.w / 2 - 6, leftSide ? NB.x1 - sz.w / 2 - 6 : NB.x0 + sz.w / 2 + 6, (NB.x0 + NB.x1) / 2];
        const strips = xs.map((x) => at(x, NB.y0 + sz.h / 2 + 4)).concat(xs.map((x) => at(x, NB.y1 - sz.h / 2 - 4)));
        const cands = [
          at(hh.x, up),
          at(hh.x, g.stack.y0 - 70 - sz.h / 2 - rise),
          at(g.circle.x1 + 16 + sz.w / 2, hh.y - rise),
          at(g.circle.x0 - 16 - sz.w / 2, hh.y - rise),
          at(hh.x + sideX / 2 + sz.w / 2, up), at(hh.x - sideX / 2 - sz.w / 2, up),
          at(hh.x, g.stack.y1 + 10 + sz.h / 2),
          at(hh.x, g.stack.y1 + 70 + sz.h / 2),
          at(hh.x, g.stack.y0 - 140 - sz.h / 2),
          ...strips,
        ];
        const fresh = !tg.shown;
        const waitLeft = fresh && (tg.wait || 0) < 0.5;
        const r = OV.placeTiered(cands, tagObs.concat(placed, popBoxes, hookLive(), cardLive()), wpn, NB, tg.slot, !waitLeft);
        if (fresh) {
          if (!r.clean && waitLeft) { tg.wait = (tg.wait || 0) + h; continue; }
          if (!r.hardClean && (tg.wait || 0) < 1.2) { tg.wait = (tg.wait || 0) + h; continue; }
          tg.shown = true;
        }
        tg.slot = r.i;
        tg.hidden = !r.hardClean && (tg.paused || 0) < 1.2;
        if (tg.hidden) { tg.paused = (tg.paused || 0) + h; tg.box = null; continue; }
        // A weapon sweeping onto a shown label: it may stay over the weapon at most 0.25 s, then it steps out
        // (clock paused) until a spot clear of weapons opens up, for up to 0.6 s in total; after that it
        // shows anyway. No frame-by-frame flicker: once out, it only returns to a clean spot (or at budget end).
        tg.wRun = r.clean ? 0 : (tg.wRun || 0) + h;
        if (tg.softOut) { if (r.clean || (tg.softPaused || 0) >= 0.6) tg.softOut = false; }
        else if (!r.clean && tg.wRun > 0.25 && (tg.softPaused || 0) < 0.6) tg.softOut = true;
        if (tg.softOut) { tg.softPaused = (tg.softPaused || 0) + h; tg.hidden = true; tg.box = null; continue; }
        tg.age += h;
        tg.onWeapon = r.softOverlap > 0;
        tg.box = r.box;
        tg.x = (r.box.x0 + r.box.x1) / 2; tg.y = r.box.y0 + OV.pixH(sz.s + 1) / 2; tg.lineDy = sz.lineDy;
        placed.push(r.box);
      }
      fx.tags = fx.tags.filter((tg) => tg.age < tg.life);
      // While the pre-fight card shows: every fighter, weapon chunk, HP stack, damage number and label (screen)
      // for choosePreFightSlot.
      if (fx.cardEarly && state.time < fx.card.until) {
        const own = state.combatants.filter((c) => c.body && !c.removed).map(footprint);
        const nums = fx.popups.filter((pp) => !pp.still && !pp.hidden).map(popupBoxOf);
        const labs = fx.tags.filter((t) => t.box && t.shown && !t.hidden).map((t) => t.box);
        fx.cardEarly.push({ t: state.time, boxes: own.concat(wpn, projectileBoxes(), hpObstacles(), nums, labs), polys: sceneryPolys() });
      }
      if (fx.countdown) { fx.countdown.age += h; if (fx.countdown.age >= fx.countdown.life + (fx.countdown.final ? 0.35 : 0)) fx.countdown = null; }
      for (const k of Object.keys(fx.slotFx)) { const s = fx.slotFx[k]; s.ready += h; s.fired += h; s.miss += h; s.hit += h; }
      for (const pp of fx.dmgPops) pp.age += h;
      fx.dmgPops = fx.dmgPops.filter((pp) => pp.age < pp.life);
      for (const k of Object.keys(fx.dmgBump)) fx.dmgBump[k] += h;
      for (const k of Object.keys(fx.padFx)) fx.padFx[k] += h;
    }

    return { fx, update, lowHealthFraction: cfg.lowHealth, shortName };
  }

  /**
   * After a full (headless) run: which result-band height stays clearest of the fighters for the whole
   * time after the round-end call (the result card's hold). Weighted: the winner (or a challenge's weapon)
   * counts 10x, the others 1x. Ties keep the preference order. Returns a candidate index or null.
   */
  function chooseResultBand(state) {
    const fx = state.fx;
    if (!fx || !fx.banner || !fx.postKo || !fx.geom) return null;
    const cands = fx.geom.bandCands();
    const main = state.challenge ? state.combatants[0] && state.combatants[0].name : state.winner && state.winner.name;
    // Score: first how many frames the winner is > 20 % behind the card (what a viewer notices), then the
    // weighted covered area (winner 10x, others 1x).
    const hidden = cands.map(() => 0), score = cands.map(() => 0);
    // Only while the card is on screen (from the call + its delay, a little early for the fade-in).
    const from = fx.banner.t0 + Math.max(0, (fx.banner.delay || 0) - 0.1);
    for (const fr of fx.postKo) {
      if (fr.t < from) continue;
      for (const { name, box } of fr.boxes) {
        const w = name === main ? 10 : 1, b = OV.pad(box, 6), area = Math.max(1, (box.x1 - box.x0) * (box.y1 - box.y0));
        cands.forEach((c, i) => {
          const a = OV.overlapArea(c, b);
          score[i] += w * a;
          if (name === main && OV.overlapArea(c, box) / area > 0.2) hidden[i]++;
        });
      }
    }
    let best = 0;
    for (let i = 1; i < score.length; i++) if (hidden[i] < hidden[best] || (hidden[i] === hidden[best] && score[i] < score[best] - 1e-6)) best = i;
    return best;
  }

  /**
   * After a full (headless) run: where the cold-open / objective line goes (OV.HOOK_FR index) and how long it
   * shows. Per candidate height: how long it stays clear (fighters, weapons, HP stacks cover <= 20 % of it),
   * and the total covered area. Picks the longest-clear height (ties: least covered, then preference order),
   * never one on the pre-fight card or across the arena's fixed scenery (a ledge / block / ramp / spike strip
   * under the cover line). Returns { slot, hold } (hold null = the full time) or null.
   */
  const HOOK_MIN = 0.75; // shortest hook: two short words + the fade still read (the line is on the cover frame too)
  function chooseHookSlot(state, reserved) {
    const fx = state.fx;
    if (!fx || !fx.hook || !fx.early || !fx.geom) return null;
    const cands = fx.geom.hookCands(), full = fx.hook.full;
    const R = reserved || fx.hookReserved || [];
    const scen = fx.geom.staticScenery ? fx.geom.staticScenery() : [];
    // Per height: clear = first time > 3 % of a line is covered (one character hidden already reads as broken);
    // hold = that (>= HOOK_MIN, <= full); bad = frames within the hold where > 5 % of a line is covered
    // (what the layout audit fails on).
    const res = cands.map((h, i) => {
      if (R.some((r) => OV.intersects(h.box, r))) return { i, bad: Infinity, hold: 0, score: Infinity, scen: false };
      // Fixed scenery is drawn UNDER the line (static layer), so it never hides it; a line across a ledge / block
      // only looks busier. It is therefore a preference, not a ban: such a height is used only when every
      // height off the scenery would be covered by something that moves (bad > 0).
      const onScen = h.boxes.some((b) => scen.some((pg) => OV.polyRect(pg, b)));
      const cov = fx.early.map((fr) => ({ t: fr.t, k: OV.hookCover(h.boxes, fr.boxes) }));
      const first = cov.find((q) => q.k > OV.HOOK_CLEAR);
      const hold = Math.max(HOOK_MIN, Math.min(full, first ? first.t : full));
      return { i, hold, bad: cov.filter((q) => q.t < hold && q.k > OV.HOOK_COVERED).length, score: cov.reduce((n, q) => n + q.k, 0), scen: onScen };
    });
    // Order: fewest covered frames, then off the scenery, then the longest clear hold, then least covered area.
    let best = res[0];
    for (const r of res.slice(1)) {
      if (r.bad < best.bad || (r.bad === best.bad && ((!r.scen && best.scen) || (r.scen === best.scen && (r.hold > best.hold + 1e-9 || (Math.abs(r.hold - best.hold) < 1e-9 && r.score < best.score - 1e-9)))))) best = r;
    }
    // bad = frames within the hold where > 5 % of the line is covered (0 = the layout audit cannot fail it).
    return { slot: best.i, hold: best.hold >= full ? null : Math.round(best.hold * 100) / 100, bad: best.bad };
  }

  /**
   * After a full (headless) run: where the pre-fight card goes (index into cardCands(), preference order), the
   * first height whose drawn card pieces (+6 px) no fighter, weapon chunk, arrow, HP stack, damage number, label or arena
   * scenery (obstacles, pendulum) touches at any frame from frame 0 until it is gone (layout preFight.until), or
   * -1 when no height is clear: the card is then not shown. Deterministic (same battle = same choice). null when
   * the battle has no card.
   */
  const CARD_PAD = 6;
  /** Every clear card height (indices into cardCands(), preference order); [] = none. null = no card. */
  function clearPreFightSlots(state) {
    const fx = state.fx;
    if (!fx || !fx.card || !fx.cardEarly || !fx.geom) return null;
    const cands = fx.geom.cardCands(), out = [];
    for (let i = 0; i < cands.length; i++) {
      const pcs = cands[i].pieces.map((q) => OV.pad(q, CARD_PAD));
      if (fx.cardEarly.every((fr) => pcs.every((b) => fr.boxes.every((o) => !OV.intersects(b, o)) && (fr.polys || []).every((pg) => !OV.polyRect(pg, b))))) out.push(i);
    }
    return out;
  }
  function choosePreFightSlot(state) {
    const clear = clearPreFightSlots(state);
    if (!clear) return null;
    return { slot: clear.length ? clear[0] : -1 };
  }
  const cardReserve = (state, slot) => {
    const c = slot >= 0 ? state.fx.geom.cardCands()[slot] : null;
    return c ? [OV.pad(c.box, 14)] : [];
  };

  /**
   * The produce pre-pass in one place (video/produce.js, engine/layout_audit.js): fills the presentation-only
   * scenario fields that are not set yet from a finished headless run of the SAME battle: result_band, then
   * prefight_slot, then hook_slot / hook_hold (the cold-open line keeps clear of the chosen card).
   *
   * The cold-open line has priority over the card: both are drawn under the action in the first seconds and the
   * line must stay readable. Among the clear card heights (preference order) the first one that still leaves the
   * line a height with no covered frame (chooseHookSlot bad === 0) wins; when no clear card height does, the card
   * is not shown (-1) and the line is placed without it. Deterministic: a pure function of the same run.
   */
  function applyPrePass(state, sc) {
    if (!Number.isInteger(sc.result_band)) { const rb = chooseResultBand(state); if (rb != null) sc.result_band = rb; }
    const hasCard = !!(state.fx && state.fx.card && state.fx.geom);
    const wantHook = !Number.isInteger(sc.hook_slot);
    if (!Number.isInteger(sc.prefight_slot)) {
      const clear = clearPreFightSlots(state);
      if (clear) {
        let pick = clear.length ? clear[0] : -1;
        if (wantHook && clear.length && state.fx.hook) {
          const free = chooseHookSlot(state, []);
          pick = null;
          for (const i of clear) {
            const hs = chooseHookSlot(state, cardReserve(state, i));
            if (!hs || hs.bad === 0) { pick = i; break; }
          }
          // No card height leaves the line clean: drop the card when that helps the line, else keep the first
          // clear height (the line is no better without it).
          if (pick == null) pick = free && free.bad < chooseHookSlot(state, cardReserve(state, clear[0])).bad ? -1 : clear[0];
        }
        sc.prefight_slot = pick;
      }
    }
    const reserved = Number.isInteger(sc.prefight_slot) && hasCard ? cardReserve(state, sc.prefight_slot) : null;
    if (wantHook) { const hs = chooseHookSlot(state, reserved); if (hs) { sc.hook_slot = hs.slot; if (hs.hold != null) sc.hook_hold = hs.hold; } }
    return sc;
  }

  return { createFx, DEFAULTS, chooseResultBand, chooseHookSlot, choosePreFightSlot, clearPreFightSlots, applyPrePass };
});
