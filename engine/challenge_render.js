// Challenge mode presentation (Season 2, WS8). UMD (Node + browser). Pure drawing from the engine's
// `state.challenge` view (engine/challenge.js): the renderer calls these hooks ONLY when that view
// exists, so every battle renders exactly as before.
//
//   header   "BOW [icon] VS 1000 DMG"  (the normal compact header, right name = the challenge goal)
//   hook     cold-open line ("1000 IN 60 S?") in the upper arena, fitted to the arena width
//   HUD      a row between the (raised) header and the arena, so it never covers the action: pixel
//            progress counter + 20-segment bar (left), the clock (right; counts down from the limit, or
//            up against the record for a KO-time challenge)
//   board    rising spike rows (survive), a few pixel chips where a crate broke
//   targets  the dummy (normal sprite + hit flash) / crates (three crack stages from their HP)
//   result   flat band: CHALLENGE + COMPLETE / FAILED, three rows of engine numbers
// Every number on screen comes from the engine view; nothing is computed or guessed here.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).challengeRender = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  // dy: counter centre relative to the arena top; headerShift: how far the header moves up for it.
  const HUD = { dy: -44, scale: 5, unitScale: 3, barW: 300, barH: 10, barGap: 22, segs: 20, pad: 4, clockScale: 5, subScale: 3, headerShift: 40 };
  const NEUTRAL = '#d6d8de';

  /** m:ss for a whole-second countdown (ceil, so 0:00 only at the end). */
  function clockText(s) {
    const t = Math.max(0, Math.ceil(s - 1e-9));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }
  /** "12.4" for a count-up clock (tenths, floored: never shows a time not yet reached). */
  const tenths = (s) => (Math.floor(Math.max(0, s) * 10 + 1e-9) / 10).toFixed(1);

  /** Counter text, unit and fill fraction from the view (pure; tested). */
  function hudModel(v) {
    if (v.type === 'survive') return { count: `HP ${v.progress}`, unit: v.stage ? `STAGE ${v.stage}/${v.stages}` : `${v.stages} STAGES`, frac: clamp01(v.progress / (v.maxHp || 100)) };
    if (v.type === 'break') return { count: `${v.progress}/${v.goal}`, unit: 'CRATES', frac: clamp01(v.progress / v.goal) };
    return { count: `${v.progress}/${v.goal}`, unit: 'DMG', frac: clamp01(v.progress / v.goal) };
  }
  function clockModel(v) {
    if (v.type === 'ko_time') return { main: tenths(v.endT != null ? v.endT : v.fightT), sub: `BEST ${v.record.toFixed(1)}` };
    return { main: clockText(v.limit - (v.endT != null ? v.endT : v.fightT)), sub: null };
  }

  function create(api) {
    const { ctx, L, TH, A, P, st, fx, S, ART } = api;
    const v = st.challenge;
    const [weapon, first] = st.combatants;
    const crateObjs = first.obj.cracked ? first.obj.cracked.map((sp, i) => ({ name: `crate_c${i}`, sprite: sp })) : null;
    const rowsArt = new Map();

    function headerParts(scrL) {
      return [
        { t: scrL.displayName, col: scrL.color, gap: 18 },
        { icon: scrL.obj.icon || scrL.obj, gap: 34 },
        { t: 'VS', col: TH.text, gap: 34, small: true },
        { t: v.ui.header_right, col: NEUTRAL, gap: 0 },
      ];
    }

    function drawHook(H) {
      if (!H || !st.countdown || !st.countdown.cold || st.time >= H.until) return;
      const a = clamp01((H.until - st.time) / H.fade), str = v.ui.hook;
      let s = H.scale;
      while (s > 4 && api.pixTextW(str, s) > A.w - 2 * ((L.coldOpen && L.coldOpen.margin) || 44)) s -= 1;
      api.pixText(str, L.width / 2, A.y + A.h * 0.2, s, TH.text, a, 'center');
    }

    function drawBoard() {
      // Survive: spike rows (steel slot in the floor; the row is clipped at the floor line, so what
      // shows is exactly what is out of the ground; a blinking "!" while it warns).
      const fy = v.floorY, H = v.spikeHeight;
      for (const z of v.rows) {
        const w = z.x1 - z.x0;
        if (!rowsArt.has(z.teeth)) rowsArt.set(z.teeth, ART.spikeRow(z.teeth));
        ctx.fillStyle = S.PIXEL_OUTLINE; ctx.fillRect(Math.round(z.x0) - 2, Math.round(fy) - 4, Math.round(w) + 4, 8);
        ctx.fillStyle = ART.STEEL.d; ctx.fillRect(Math.round(z.x0), Math.round(fy) - 2, Math.round(w), 4);
        if (z.lift > 0) {
          ctx.save(); ctx.beginPath(); ctx.rect(z.x0 - 4, fy - H - 8, w + 8, H + 8 - 2); ctx.clip();
          api.drawBaked(ctx, rowsArt.get(z.teeth), z.cx, Math.round(z.top + H), 0);
          ctx.restore();
        }
        if (z.phase === 'warn' && Math.floor(z.p / 0.2) % 2 === 0) {
          const s = 6, y = Math.round(fy - H - 46);
          for (const [dx, dy] of [[-s, 0], [s, 0], [0, -s], [0, s]]) api.pixText('!', z.cx + dx, y + dy, s, S.PIXEL_OUTLINE, 1, 'center');
          api.pixText('!', z.cx, y, s, '#c3cbd4', 1, 'center');
        }
      }
      // Crate breaks: six ash-wood pixel chips fly out and fall for 0.45 s (fixed directions).
      for (const b of v.breaks) {
        const t = (st.frame - b.frame) / 60;
        if (t < 0 || t > 0.45) continue;
        ctx.globalAlpha = t < 0.3 ? 1 : 1 - (t - 0.3) / 0.15;
        for (let i = 0; i < 6; i++) {
          const a = -Math.PI / 2 + (i - 2.5) * 0.55, sp = 320 + (i % 3) * 70;
          const x = b.x + Math.cos(a) * sp * t, y = b.y + Math.sin(a) * sp * t + 900 * t * t;
          ctx.fillStyle = S.PIXEL_OUTLINE; ctx.fillRect(Math.round(x - P / 2) - 2, Math.round(y - P / 2) - 2, P + 4, P + 4);
          ctx.fillStyle = i % 2 ? '#cdc6b4' : '#a19a87'; ctx.fillRect(Math.round(x - P / 2), Math.round(y - P / 2), P, P);
        }
        ctx.globalAlpha = 1;
      }
    }

    /** Targets under the weapon: the dummy as a normal sprite (hit flash), crates by crack stage. */
    function drawTargets() {
      for (const c of st.combatants) {
        if (c === weapon || c.removed) continue;
        if (!crateObjs) { api.drawFighter(c); continue; }
        const k = c.hp / c.maxHp, obj = crateObjs[k > 0.67 ? 0 : k > 0.34 ? 1 : 2];
        const hud = fx.hud[c.name], h = api.hubWorld(c);
        api.drawSprite(obj, hud && hud.flash > 0.45 ? 'white' : 'normal', h.x, h.y, c.body.angle);
      }
    }

    function drawHud() {
      const y = A.y + HUD.dy, x0 = A.x + HUD.pad, m = hudModel(v);
      const w = api.pixText(m.count, x0, y, HUD.scale, TH.text, 1, 'left');
      api.pixText(m.unit, x0 + w + 12, y + 4, HUD.unitScale, TH.dim, 1, 'left');
      // 20-segment pixel bar under the counter: 1-px dark outline, flat fill in the weapon's colour.
      const by = y + HUD.barGap, sw = HUD.barW / HUD.segs, filled = Math.floor(m.frac * HUD.segs + 1e-9);
      ctx.fillStyle = S.PIXEL_OUTLINE; ctx.fillRect(x0 - 3, by - 3, HUD.barW + 6, HUD.barH + 6);
      for (let i = 0; i < HUD.segs; i++) {
        ctx.fillStyle = i < filled ? weapon.color : '#33363e';
        ctx.fillRect(Math.round(x0 + i * sw), by, Math.round(sw) - 2, HUD.barH);
      }
      const c = clockModel(v), xr = A.x + A.w - HUD.pad;
      api.pixText(c.main, xr, y, HUD.clockScale, v.type === 'ko_time' && v.endT == null && v.fightT >= v.record ? TH.hurt : TH.text, 1, 'right');
      if (c.sub) api.pixText(c.sub, xr, by + HUD.barH / 2, HUD.subScale, TH.dim, 1, 'right');
    }

    function drawResult(b) {
      if (!v.resultRows) return;
      const age = st.time - b.t0 - 0.9;
      if (age <= 0) return;
      const a = clamp01(age / 0.25), ok = v.status === 'complete';
      const cy = A.y + A.h * 0.36;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = 'rgba(14,15,18,0.88)';
      ctx.fillRect(A.x, cy - 210, A.w, 400);
      api.text('CHALLENGE', L.width / 2, cy - 160, 50, TH.dim, { stroke: 0 });
      api.text(ok ? 'COMPLETE' : 'FAILED', L.width / 2, cy - 62, 108, ok ? weapon.color : TH.hurt);
      v.resultRows.forEach(([k, val], i) => {
        const ry = cy + 42 + i * 50;
        api.text(k, L.width / 2 - 20, ry, 42, TH.dim, { align: 'right', stroke: 0 });
        api.text(String(val), L.width / 2 + 20, ry, 42, TH.text, { align: 'left', stroke: 0 });
      });
      ctx.restore();
    }

    return { headerParts, headerShift: HUD.headerShift, drawHook, drawBoard, drawTargets, drawHud, drawResult };
  }

  return { create, hudModel, clockModel, clockText, HUD };
});
