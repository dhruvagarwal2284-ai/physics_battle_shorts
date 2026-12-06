// Screen-space overlay geometry shared by the FX director (engine/fx.js), the renderer and the layout
// audit (engine/layout_audit.js). UMD (Node + browser). Pure functions on plain numbers: no canvas, no
// physics, no randomness. Every box is { x0, y0, x1, y1 } in the 1080x1920 layout.
//
//   hpGeom        where a fighter's HP circle, HP bar and champion crown go (flipped below the circle
//                 when there is no room above it inside the arena), so the renderer draws exactly the
//                 boxes the placement code avoids
//   abilityHud    bounded two-region ability HUD: each fighter's rows stay inside its half of the
//                 header (never across the centre gutter), fixed icon / name / status columns, the
//                 largest readable pixel scale that fits every row, shortened labels only when needed
//   place         pick the first candidate box that is inside the bounds and overlaps no obstacle
//                 (else the least-overlapping one), with optional hysteresis
//   tagBox / popupBox / pixBox   measured text boxes (pixel font widths are exact; the Anton damage
//                 numbers use a conservative per-character estimate)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./glyphs'));
  else (root.PBS = root.PBS || {}).overlay = factory(root.PBS.glyphs);
})(typeof self !== 'undefined' ? self : this, function (G) {
  'use strict';

  const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
  const cbox = (cx, cy, w, h) => box(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
  const pad = (b, p) => box(b.x0 - p, b.y0 - p, b.x1 + p, b.y1 + p);
  const shift = (b, dx, dy) => box(b.x0 + dx, b.y0 + dy, b.x1 + dx, b.y1 + dy);
  const overlapArea = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const intersects = (a, b) => overlapArea(a, b) > 0;
  const inside = (a, b) => a.x0 >= b.x0 - 1e-6 && a.y0 >= b.y0 - 1e-6 && a.x1 <= b.x1 + 1e-6 && a.y1 <= b.y1 + 1e-6;
  /** Move a box the least amount so it lies inside `b` (when it fits). */
  function clampInto(a, b) {
    let dx = 0, dy = 0;
    if (a.x0 < b.x0) dx = b.x0 - a.x0; else if (a.x1 > b.x1) dx = b.x1 - a.x1;
    if (a.y0 < b.y0) dy = b.y0 - a.y0; else if (a.y1 > b.y1) dy = b.y1 - a.y1;
    return shift(a, dx, dy);
  }

  // ---- pixel text (engine/glyphs.js; the renderer's pixText draws exactly these sizes) ----
  const FH = G.FONT_H + 2; // baked glyph rows incl. the outline
  const pixW = (str, s) => G.textWidth(str) * s;
  const pixH = (s) => FH * s;
  function pixBox(str, s, x, y, align) {
    const w = pixW(str, s), h = pixH(s);
    const x0 = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
    return box(x0, y - h / 2, x0 + w, y + h / 2);
  }

  // ---- HP circle / bar / crown (drawHp in engine/renderer.js draws these exact boxes) ----
  const HP = { barW: 84, barH: 10, barRing: 3, barGap: 22, belowGap: 14, crownScale: 7, crownGap: 6 };
  const CROWN = (() => { const bm = G.iconBitmap('crown'); return { w: bm[0].length, h: bm.length }; })();
  /**
   * hub {x, y}, r = HP circle radius, crown = draw the champion crown, bounds = the arena inner box.
   * Above the circle by default; below it when the bar (+ crown) would leave the arena at the top.
   */
  function hpGeom(hub, r, crown, bounds, L) {
    const cs = (L && L.crown && L.crown.scale) || HP.crownScale, cg = (L && L.crown && L.crown.gap) || HP.crownGap;
    const cw = CROWN.w * cs, ch = CROWN.h * cs;
    const circle = box(hub.x - r - 3, hub.y - r - 3, hub.x + r + 3, hub.y + r + 3);
    const bx = Math.round(hub.x - HP.barW / 2);
    let by = Math.round(hub.y - r - HP.barGap);
    const need = HP.barRing + (crown ? cg + ch : 0);
    const below = !!bounds && by - need < bounds.y0 + 2;
    if (below) by = Math.round(hub.y + r + HP.belowGap);
    const bar = box(bx - HP.barRing, by - HP.barRing, bx + HP.barW + HP.barRing, by + HP.barH + HP.barRing);
    let crownBox = null;
    if (crown) {
      const cy0 = below ? bar.y1 + cg : bar.y0 - cg - ch;
      crownBox = box(Math.round(hub.x - cw / 2), cy0, Math.round(hub.x - cw / 2) + cw, cy0 + ch);
    }
    const all = [circle, bar].concat(crownBox ? [crownBox] : []);
    const stack = all.reduce((u, b) => box(Math.min(u.x0, b.x0), Math.min(u.y0, b.y0), Math.max(u.x1, b.x1), Math.max(u.y1, b.y1)));
    return { circle, bar, crown: crownBox, below, barX: bx, barY: by, stack, boxes: all };
  }

  // ---- bounded ability HUD ----
  const HUDDEF = { gutter: 28, gap5: 12, gap4: 10, minScale: 4, maxScale1: 5, maxScale2: 4, rowH1: 42, rowH2: 36, rowGap1: 6, rowGap2: 8, bottomGap: 12, iconPx: 9 };
  /** Shorter label candidates for an ability, most readable first (never changes the ability's identity:
   *  the icon and colour stay, and the registry short name is only trimmed). */
  function labelCandidates(short) {
    const s = String(short).toUpperCase().trim(), out = [s];
    const words = s.split(/\s+/);
    if (words.length > 1) out.push(words.slice(1).join(' '), words[words.length - 1]);
    for (let n = Math.min(s.length - 1, 8); n >= 4; n--) out.push(s.slice(0, n).trim());
    return [...new Set(out.filter(Boolean))];
  }
  /**
   * sides: [{ side: 'left'|'right', rows: [{ short, charges (number|null), iconW (bitmap px) }] }]
   * L: the layout (arena, abilityHud). Returns { scale, rowH, regions, rows: [{ side, i, y, box, iconX,
   * nameX, statusX, statusW, label, suffix, scale }] }. Every row box lies inside its side's region.
   */
  function abilityHud(L, sides, meterW) {
    const A = L.arena, H = Object.assign({}, HUDDEF, L.abilityHud && L.abilityHud.bounds);
    const mid = A.x + A.w / 2;
    const regions = { left: box(A.x, 0, mid - H.gutter / 2, 0), right: box(mid + H.gutter / 2, 0, A.x + A.w, 0) };
    const nRows = Math.max(0, ...sides.map((s) => s.rows.length));
    const out = { scale: null, rowH: 0, regions, rows: [] };
    if (!nRows) return out;
    const cap = nRows >= 2 ? H.maxScale2 : H.maxScale1;
    const rowH = nRows >= 2 ? H.rowH2 : H.rowH1, rowGap = nRows >= 2 ? H.rowGap2 : H.rowGap1;
    const suffixOf = (r) => (r.charges != null ? ` ×${r.charges}` : '');
    const fitSide = (sd, s) => {
      const gap = s >= 5 ? H.gap5 : H.gap4, regionW = regions[sd.side].x1 - regions[sd.side].x0;
      const statusW = Math.max(meterW, pixW('READY', s));
      const iconW = Math.max(...sd.rows.map((r) => (r.iconW || H.iconPx) * s));
      const room = regionW - iconW - statusW - 2 * gap;
      const labels = [];
      for (const r of sd.rows) {
        const suf = suffixOf(r);
        const pick = labelCandidates(r.short).find((c) => pixW(c + suf, s) <= room);
        if (pick == null) return null;
        labels.push({ label: pick, suffix: suf });
      }
      return { gap, statusW, iconW, labels, nameW: Math.max(...labels.map((x) => pixW(x.label + x.suffix, s))) };
    };
    let s = cap, fits = null;
    for (; s >= H.minScale; s--) {
      // Prefer the largest scale at which every row keeps its full label; else the smallest scale with shortened labels.
      const f = sides.map((sd) => (sd.rows.length ? fitSide(sd, s) : null));
      const full = f.every((x, i) => !sides[i].rows.length || (x && x.labels.every((l, j) => l.label === labelCandidates(sides[i].rows[j].short)[0])));
      if (full) { fits = f; break; }
      if (s === H.minScale) fits = f;
    }
    if (s < H.minScale) s = H.minScale;
    out.scale = s; out.rowH = rowH;
    sides.forEach((sd, si) => {
      let f = fits[si];
      if (!sd.rows.length) return;
      const reg = regions[sd.side];
      if (!f) {
        // Last resort (never reached by the registry abilities; tested): hard-trim to the room left.
        const gap = H.gap4, statusW = Math.max(meterW, pixW('READY', s)), iconW = H.iconPx * s;
        const room = reg.x1 - reg.x0 - iconW - statusW - 2 * gap;
        const labels = sd.rows.map((r) => { const suf = suffixOf(r); let t = String(r.short).toUpperCase(); while (t.length > 1 && pixW(t + suf, s) > room) t = t.slice(0, -1); return { label: t, suffix: suf }; });
        f = { gap, statusW, iconW, labels, nameW: Math.max(...labels.map((x) => pixW(x.label + x.suffix, s))) };
      }
      const blockW = f.iconW + f.gap + f.nameW + f.gap + f.statusW;
      const x0 = sd.side === 'left' ? reg.x0 : reg.x1 - blockW;
      sd.rows.forEach((r, i) => {
        const y = A.y - H.bottomGap - rowH / 2 - (sd.rows.length - 1 - i) * (rowH + rowGap);
        const h = Math.max(pixH(s), (L.abilityHud && L.abilityHud.segH) || 20);
        out.rows.push({ side: sd.side, i, y, scale: s, label: f.labels[i].label, suffix: f.labels[i].suffix,
          iconX: x0, nameX: x0 + f.iconW + f.gap, statusX: x0 + f.iconW + f.gap + f.nameW + f.gap, statusW: f.statusW,
          box: box(x0, y - h / 2, x0 + blockW, y + h / 2) });
      });
    });
    return out;
  }

  // ---- placement ----
  /**
   * candidates: boxes in preference order; obstacles: boxes to avoid; bounds: box every result must lie in.
   * prev: index chosen last frame (kept while it is still clean, so labels do not hop).
   * Returns { i, box, clean, overlap }.
   */
  function place(candidates, obstacles, bounds, prev) {
    const scored = candidates.map((c, i) => {
      const b = bounds ? clampInto(c, bounds) : c;
      const ov = obstacles.reduce((n, o) => n + overlapArea(b, o), 0);
      return { i, box: b, overlap: ov, clean: ov === 0 && (!bounds || inside(b, bounds)) };
    });
    if (prev != null && scored[prev] && scored[prev].clean) return scored[prev];
    const clean = scored.find((x) => x.clean);
    if (clean) return clean;
    return scored.reduce((a, b) => (b.overlap < a.overlap ? b : a));
  }

  /**
   * Two-tier placement: `hard` obstacles must never be covered (HP stacks, other labels / numbers, the K.O.
   * call); `soft` ones should not be (weapon sprites, chains, flying arrows). Picks, in order: the previous
   * spot if still clean of both, the first spot clean of both, else (when allowSoft) the hard-clean spot with
   * the least soft overlap. Returns { i, box, clean (both), hardClean, softOverlap }.
   */
  const SOFT_GRAZE = 0.04;
  function placeTiered(candidates, hard, soft, bounds, prev, allowSoft) {
    const sc = candidates.map((c, i) => {
      const b = bounds ? clampInto(c, bounds) : c;
      const inB = !bounds || inside(b, bounds);
      const ho = hard.reduce((n, o) => n + overlapArea(b, o), 0), so = soft.reduce((n, o) => n + overlapArea(b, o), 0);
      // A weapon only grazing the box (<= SOFT_GRAZE of its area, e.g. a 2 px edge) does not count as across it.
      const softClean = so <= SOFT_GRAZE * Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
      return { i, box: b, hardClean: ho === 0 && inB, softOverlap: softClean ? 0 : so, hardOverlap: ho, clean: ho === 0 && softClean && inB };
    });
    if (prev != null && sc[prev] && sc[prev].clean) return sc[prev];
    const c = sc.find((x) => x.clean);
    if (c) return c;
    const hc = sc.filter((x) => x.hardClean);
    if (allowSoft && hc.length) return hc.reduce((a, b) => (b.softOverlap < a.softOverlap ? b : a));
    return Object.assign(sc.reduce((a, b) => (b.hardOverlap < a.hardOverlap ? b : a)), { clean: false, hardClean: false });
  }

  // ---- notification boxes ----
  /** Ability tag (pixel font): label line + optional sub line. */
  function tagSize(text, sub, small) {
    const s = small ? 4 : 5;
    const w = Math.max(pixW(text, s + 1), sub ? pixW(sub, 4) : 0);
    const h = pixH(s + 1) + (sub ? 11 * (s + 1) - pixH(s + 1) / 2 + pixH(4) / 2 : 0);
    return { w, h, s, lineDy: 11 * (s + 1) };
  }
  /** Damage number (Anton): conservative width estimate (digits ~0.5 em, plus the stroke). */
  function popupSize(text, size, crit) {
    const w = String(text).length * size * 0.5 + size * 0.3;
    const h = size * 1.05 + (crit ? size * 0.72 : 0);
    return { w, h };
  }

  // ---- board (the physics arena drawn on screen) and the platforms' safe zone ----
  /**
   * Screen rectangle of the arena. The physics world is the layout's `arena` rectangle; the renderer
   * draws it scaled by board.k (10/11: one 11-unit sprite pixel = exactly 10 screen px, so pixel art
   * stays crisp) with its bottom edge at board.bottom and centred horizontally. Presentation only:
   * the simulation never sees it. Without `board` the arena is drawn 1:1 where it is.
   */
  function boardRect(L) {
    const A = L.arena, BD = L.board;
    if (!BD) return { x: A.x, y: A.y, w: A.w, h: A.h, k: 1, border: A.border };
    const k = BD.k, w = A.w * k, h = A.h * k;
    return { x: (L.width - w) / 2, y: BD.bottom - h, w, h, k, border: A.border };
  }
  /** World (physics) -> screen mappings for the board. */
  function boardMap(L) {
    const A = L.arena, B = boardRect(L), k = B.k;
    const pt = (x, y) => ({ x: B.x + (x - A.x) * k, y: B.y + (y - A.y) * k });
    const bx = (b) => box(B.x + (b.x0 - A.x) * k, B.y + (b.y0 - A.y) * k, B.x + (b.x1 - A.x) * k, B.y + (b.y1 - A.y) * k);
    return { B, k, pt, box: bx, len: (v) => v * k };
  }
  /** The layout with `arena` replaced by the board's screen rectangle (for everything drawn in screen space). */
  function screenLayout(L) {
    const B = boardRect(L), A = L.arena;
    const out = Object.assign({}, L, { arena: { x: B.x, y: B.y, w: B.w, h: B.h, border: B.border }, board: null });
    // The pre-fight card is anchored in arena terms (below the spawn positions): map it with the board.
    if (L.preFight && L.board) {
      const PF = L.preFight;
      out.preFight = Object.assign({}, PF, { top: B.y + (PF.top - A.y) * B.k, xMin: B.x + (PF.xMin - A.x) * B.k, xMax: B.x + (PF.xMax - A.x) * B.k });
    }
    return out;
  }
  /** hpGeom mapped to screen space (same fields). */
  function mapGeom(g, M) {
    return Object.assign({}, g, { circle: M.box(g.circle), bar: M.box(g.bar), crown: g.crown ? M.box(g.crown) : null, stack: M.box(g.stack), boxes: g.boxes.map(M.box) });
  }

  // ---- top block: header (+ ability HUD rows / challenge HUD) between the safe zone and the board ----
  const CAP = 0.58; // Anton: glyph extent above / below the 'middle' baseline, as a fraction of the font size
  /** Rotated extent of a header icon (renderer: pixel scale iconK or floor(iconSize / (0.8 * max side)), centred 4 px above the line). */
  function iconExtent(o, iconSize, fontScale = 1) {
    const sp = o.sprite, span = Math.max(sp.w, sp.h) * 0.8;
    // An icon with its own pixel scale (iconK, the long flail) scales with the header font, never below 2.
    const k = o.iconK ? Math.max(2, Math.round(o.iconK * fontScale)) : Math.max(2, Math.floor(iconSize / span)), a = o.iconAngle || 0;
    const w = sp.w * k * Math.abs(Math.cos(a)) + sp.h * k * Math.abs(Math.sin(a));
    const h = sp.w * k * Math.abs(Math.sin(a)) + sp.h * k * Math.abs(Math.cos(a));
    return { k, w, h, dy: -4 };
  }
  /** Top of the ability HUD block (rows bottom-aligned above the board, as abilityHud places them). */
  function hudBlockTop(L, nRows) {
    if (!nRows) return null;
    const B = boardRect(L), H = Object.assign({}, HUDDEF, L.abilityHud && L.abilityHud.bounds);
    const rowH = nRows >= 2 ? H.rowH2 : H.rowH1, rowGap = nRows >= 2 ? H.rowGap2 : H.rowGap1;
    const s = nRows >= 2 ? H.maxScale2 : H.maxScale1;
    const h = Math.max(pixH(s), (L.abilityHud && L.abilityHud.segH) || 20);
    const yTop = B.y - H.bottomGap - rowH / 2 - (nRows - 1) * (rowH + rowGap);
    return yTop - h / 2;
  }
  /**
   * Header geometry. icons: the two header icon objects (sprite w/h, iconAngle, iconK); blockTop: the top of
   * whatever sits between the header and the board (ability rows / challenge HUD), or null. The header keeps
   * its 88 px font when it fits; otherwise it steps down (never below 56) until it fits between the safe zone
   * (L.safe.top + 4) and blockTop - 10 (or the board top - 14). Returns { y, fontSize, iconSize, top, bottom, fits }.
   */
  function topLayout(L, icons, blockTop) {
    const B = boardRect(L), H = L.header, top0 = ((L.safe && L.safe.top) || 0) + 4;
    const lim = (blockTop != null ? blockTop - 10 : B.y - 14);
    let best = null;
    for (let fs = H.fontSize; fs >= 56; fs -= 2) {
      const iconSize = Math.round(H.iconSize * fs / H.fontSize);
      const ex = (icons || []).map((o) => iconExtent(o, iconSize, fs / H.fontSize));
      const up = Math.max(CAP * fs, ...ex.map((e) => e.h / 2 - e.dy));
      const down = Math.max(CAP * fs, ...ex.map((e) => e.h / 2 + e.dy));
      const room = lim - top0;
      best = { fontSize: fs, iconSize, up, down, fits: up + down <= room, iconK: ex.map((e) => e.k), iconW: ex.map((e) => e.w) };
      if (best.fits) break;
    }
    const slack = Math.max(0, lim - top0 - best.up - best.down);
    const y = Math.round(top0 + best.up + slack / 2);
    return { y, fontSize: best.fontSize, iconSize: best.iconSize, iconK: best.iconK, iconW: best.iconW, top: y - best.up, bottom: y + best.down, fits: best.fits, limit: lim };
  }

  /**
   * Cold-open line / challenge objective in screen space: '|' splits lines; pixel scale = the largest
   * <= hook.scale at which every line fits the board width minus the margins (min 4). Centred at fraction
   * f of the board height. Returns { lines, s, lh, boxes, box }.
   */
  function hookLayout(LS, text, f) {
    const A = LS.arena, H = LS.hook || { scale: 12 }, m = (LS.coldOpen && LS.coldOpen.margin) || 44;
    const lines = String(text).split('|');
    let s = lines.length > 1 ? Math.min(H.scale, 9) : H.scale; // a two-line objective stays compact
    while (s > 4 && lines.some((ln) => pixW(ln, s) > A.w - 2 * m)) s -= 1;
    const lh = 11 * s, half = ((lines.length - 1) * lh + pixH(s)) / 2;
    // The whole block stays on the board, below its top row (episode marker / season tag / credit).
    const cy = Math.max(A.y + 56 + half, Math.min(A.y + A.h - 10 - half, A.y + A.h * f));
    const y0 = cy - ((lines.length - 1) * lh) / 2;
    const boxes = lines.map((ln, i) => pixBox(ln, s, LS.width / 2, y0 + i * lh, 'center'));
    const u = boxes.reduce((q, b) => box(Math.min(q.x0, b.x0), Math.min(q.y0, b.y0), Math.max(q.x1, b.x1), Math.max(q.y1, b.y1)));
    return { lines, s, lh, boxes, box: u };
  }
  /**
   * Screen box of the Season 2 pre-fight card (records, badges, vote prompt; engine/renderer.js s2Layout)
   * from battle.json presentation, or null when it has none. Same size rules as s2Layout. `top` moves the
   * whole card (default: the layout's anchor PF.top; engine/fx.js picks it per video, see choosePreFightSlot).
   */
  function preFightBox(LS, pres, top) {
    const PF = LS.preFight;
    if (!PF || !pres || typeof pres !== 'object') return null;
    const str = (v) => (v && typeof v === 'object' && typeof v.text === 'string' && v.text.trim() ? v.text.trim().toUpperCase() : null);
    const recs = pres.records && typeof pres.records === 'object' ? pres.records : {};
    const bdg = pres.badges && typeof pres.badges === 'object' ? pres.badges : {};
    const span = PF.xMax - PF.xMin;
    const rows = ['fighter_a', 'fighter_b'].map((k) => ({ rec: str(recs[k]), badges: Array.isArray(bdg[k]) ? bdg[k].filter((t) => typeof t === 'string' && t.trim()).length : 0 }));
    let rs = PF.scale;
    while (rs > PF.minScale && rows.some((r) => r.rec && G.textWidth(r.rec) * rs > span)) rs--;
    const y0 = Number.isFinite(top) ? top : PF.top;
    let y = y0, any = false;
    for (const r of rows) {
      if (!r.rec && !r.badges) continue;
      any = true;
      if (r.rec) y += FH * rs + PF.lineGap;
      if (r.badges) y += (FH + 4) * PF.badgeScale;
      y += PF.blockGap;
    }
    const vp = str(pres.vote_prompt);
    if (vp) {
      let s = PF.voteScale;
      while (s > 2 && G.textWidth(vp) * s > span) s--;
      if (any) y += PF.voteGap - PF.blockGap;
      y += FH * s; any = true;
    }
    return any ? box(PF.xMin, y0, PF.xMax, y) : null;
  }

  /**
   * Screen order of the pre-fight card's two fighter blocks: [{ name, displayName, color, slot }] for the
   * screen-left fighter first (swap_sides starts fighter_a on the right). Slot = which presentation record /
   * badges belong to the fighter: by the record's `weapon`, else scenario.left / right, else by side.
   */
  function preFightSides(pres, lr, combatants, swap) {
    const [left, right] = combatants;
    const R = pres && pres.records && typeof pres.records === 'object' ? pres.records : {};
    const slotOf = (c) => {
      for (const k of ['fighter_a', 'fighter_b']) if (R[k] && R[k].weapon === c.name) return k;
      if (lr && lr[0] && lr[1] && lr[0] !== lr[1]) { if (c.name === lr[0]) return 'fighter_a'; if (c.name === lr[1]) return 'fighter_b'; }
      return c === left ? 'fighter_a' : 'fighter_b';
    };
    return (swap ? [right, left] : [left, right]).map((c) => ({ name: c.name, displayName: c.displayName, color: c.color, slot: slotOf(c) }));
  }
  /**
   * The pre-fight card's drawn pieces (screen boxes; engine/renderer.js draws exactly these): per fighter its
   * record line (team colour) and up to 2 badges (screen-left fighter left-aligned, the other right-aligned),
   * then the centred vote prompt. `top` = where the card starts (default the layout anchor).
   */
  function preFightPieces(LS, pres, sides, top) {
    const PF = LS.preFight, out = [];
    if (!PF || !pres || typeof pres !== 'object') return out;
    const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().toUpperCase() : null);
    const rbox = (x0, y0, w, h) => box(Math.round(x0), Math.round(y0), Math.round(x0 + w), Math.round(y0 + h));
    const chipW = (text, s, icon) => G.textWidth(text) * s + 4 * s + (icon ? (G.ICONS[icon][0].length + 2) * s + s : 0);
    const chipH = (s) => (FH + 4) * s;
    const recs = pres.records && typeof pres.records === 'object' ? pres.records : {};
    const bdg = pres.badges && typeof pres.badges === 'object' ? pres.badges : {};
    const rows = sides.map((sd) => ({
      sd,
      rec: recs[sd.slot] && typeof recs[sd.slot] === 'object' ? str(recs[sd.slot].text) : null,
      badges: (Array.isArray(bdg[sd.slot]) ? bdg[sd.slot] : []).map(str).filter(Boolean).slice(0, 2),
    }));
    const span = PF.xMax - PF.xMin;
    let rs = PF.scale; // one shared scale for both record lines
    while (rs > PF.minScale && rows.some((r) => r.rec && G.textWidth(r.rec) * rs > span)) rs--;
    let y = Number.isFinite(top) ? top : PF.top;
    rows.forEach((r, i) => {
      if (!r.rec && !r.badges.length) return;
      const align = i === 0 ? 'left' : 'right';
      if (r.rec) {
        const w = G.textWidth(r.rec) * rs, h = FH * rs, x0 = align === 'left' ? PF.xMin : PF.xMax - w;
        out.push({ id: 'record', slot: r.sd.slot, text: r.rec, scale: rs, color: r.sd.color, box: rbox(x0, y, w, h) });
        y += h + PF.lineGap;
      }
      if (r.badges.length) {
        const s = PF.badgeScale, h = chipH(s), gap = 4 * s;
        const chips = r.badges.map((t) => {
          const icon = t === 'CHAMPION' ? 'crown' : null;
          const color = t === 'CHAMPION' ? PF.badge.champion : /WIN STREAK$/.test(t) ? r.sd.color : PF.badge.rematch;
          return { text: t, icon, color, w: chipW(t, s, icon) };
        });
        const total = chips.reduce((n, c) => n + c.w, 0) + gap * (chips.length - 1);
        let cx = align === 'left' ? PF.xMin : PF.xMax - total;
        for (const c of chips) {
          out.push({ id: 'badge', slot: r.sd.slot, text: c.text, icon: c.icon, scale: s, color: c.color, box: rbox(cx, y, c.w, h) });
          cx += c.w + gap;
        }
        y += h;
      }
      y += PF.blockGap;
    });
    const vp = pres.vote_prompt && typeof pres.vote_prompt === 'object' ? str(pres.vote_prompt.text) : null;
    if (vp) {
      let s = PF.voteScale;
      while (s > 2 && G.textWidth(vp) * s > span) s--;
      const w = G.textWidth(vp) * s, h = FH * s;
      if (out.length) y += PF.voteGap - PF.blockGap;
      out.push({ id: 'vote_prompt', text: vp, scale: s, color: '#f2f2f0', box: rbox((PF.xMin + PF.xMax) / 2 - w / 2, y, w, h) });
    }
    return out;
  }

  const HOOK_CLEAR = 0.03, HOOK_COVERED = 0.05; // fraction of a text line hidden: clear / covered
  /** Worst covered fraction over the hook's line boxes (overlapping obstacles counted once per pixel row-strip approx.: summed, capped at 1). */
  function hookCover(lineBoxes, obstacles) {
    let worst = 0;
    for (const b of lineBoxes) {
      const area = Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
      // Union of the obstacles' intersections with this line box, exact via x-sweep over clipped rectangles.
      const rs = obstacles.map((o) => box(Math.max(b.x0, o.x0), Math.max(b.y0, o.y0), Math.min(b.x1, o.x1), Math.min(b.y1, o.y1))).filter((r) => r.x1 > r.x0 && r.y1 > r.y0);
      worst = Math.max(worst, unionArea(rs) / area);
    }
    return Math.min(1, worst);
  }
  /**
   * Does a polygon ([[x, y], ...], screen) overlap an axis-aligned box? Separating-axis test: exact for convex
   * polygons, conservative (may report an overlap that isn't there) for concave ones. Touching edges don't count.
   */
  function polyRect(poly, r) {
    if (!poly || poly.length < 3) return false;
    const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
    if (Math.max(...xs) <= r.x0 || Math.min(...xs) >= r.x1 || Math.max(...ys) <= r.y0 || Math.min(...ys) >= r.y1) return false;
    const corners = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], nx = b[1] - a[1], ny = a[0] - b[0];
      if (!nx && !ny) continue;
      const pp = poly.map((q) => q[0] * nx + q[1] * ny), pr = corners.map((q) => q[0] * nx + q[1] * ny);
      if (Math.max(...pp) <= Math.min(...pr) || Math.max(...pr) <= Math.min(...pp)) return false;
    }
    return true;
  }
  /** Area of the union of axis-aligned boxes (small n: coordinate compression). */
  function unionArea(rs) {
    if (!rs.length) return 0;
    const xs = [...new Set(rs.flatMap((r) => [r.x0, r.x1]))].sort((a, b) => a - b);
    let a = 0;
    for (let i = 0; i + 1 < xs.length; i++) {
      const xa = xs[i], xb = xs[i + 1];
      const iv = rs.filter((r) => r.x0 <= xa && r.x1 >= xb).map((r) => [r.y0, r.y1]).sort((p, q) => p[0] - q[0]);
      let len = 0, cy0 = -Infinity, cy1 = -Infinity;
      for (const [y0, y1] of iv) { if (y0 > cy1) { len += cy1 - cy0 > 0 ? cy1 - cy0 : 0; cy0 = y0; cy1 = y1; } else cy1 = Math.max(cy1, y1); }
      len += cy1 - cy0 > 0 ? cy1 - cy0 : 0;
      a += len * (xb - xa);
    }
    return a;
  }

  // Preference order (0.1 = the classic spot under the board's top row); the extra steps let the pre-pass find a gap.
  const HOOK_FR = [0.1, 0.24, 0.42, 0.55, 0.68, 0.17, 0.33, 0.48, 0.62, 0.75, 0.82];

  /** Screen box of a live damage number / round-end call (fx.popups entry: text centred at x, y). */
  function popupBox(pp) {
    const sz = popupSize(pp.text, pp.size, pp.crit), by = pp.y + pp.size * 0.525;
    return box(pp.x - sz.w / 2, by - sz.h, pp.x + sz.w / 2, by);
  }

  return { box, cbox, pad, shift, overlapArea, intersects, inside, clampInto, pixW, pixH, pixBox, FH, HP, hpGeom, abilityHud, labelCandidates, place, placeTiered, tagSize, popupSize, popupBox, boardRect, boardMap, screenLayout, mapGeom, CAP, iconExtent, hudBlockTop, topLayout, HUDDEF, hookLayout, HOOK_FR, SOFT_GRAZE, preFightBox, preFightSides, preFightPieces, hookCover, unionArea, polyRect, HOOK_CLEAR, HOOK_COVERED };
});
