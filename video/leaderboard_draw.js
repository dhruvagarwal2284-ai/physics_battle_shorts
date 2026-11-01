// Weapon leaderboard painter (browser, UMD). Draws the weekly standings Short (1080x1920
// logical) and the Instagram carousel slides (1080x1350 logical) in the channel's battle
// style: flat charcoal page + arena-style board with a faint grid and thin border, the
// fighters' own pixel sprites as icons, the condensed header font (Anton) and the 5x7
// bitmap font from engine/glyphs.js. No glow, gradients, shadows or particle effects;
// rows appear with a short slide + fade, nothing else moves.
//
// Every frame is a pure function of (data, t), so parallel render workers agree.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../engine/shapes'), require('../engine/glyphs'));
  else (root.PBS = root.PBS || {}).leaderboard = factory(root.PBS.shapes, root.PBS.glyphs);
})(typeof self !== 'undefined' ? self : this, function (S, G) {
  'use strict';

  const FONT = '"Anton", "Arial Narrow", Impact, sans-serif';
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const easeOut = (k) => 1 - Math.pow(1 - clamp01(k), 3);
  // Extra 5x7 glyphs (same pixel language as engine/glyphs.js) used only here.
  const EXTRA = {
    '#': ['.#.#.', '#####', '.#.#.', '.#.#.', '#####', '.#.#.', '.....'],
    '%': ['##..#', '##..#', '...#.', '..#..', '.#...', '#..##', '#..##'],
    '=': ['.....', '.....', '####.', '.....', '####.', '.....', '.....'],
  };
  const ARROW_UP = ['...#...', '..###..', '.#####.', '#######'];
  const ARROW_DOWN = ['#######', '.#####.', '..###..', '...#...'];

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  function textBitmap(str) {
    const s = String(str).toUpperCase();
    const rows = Array.from({ length: G.FONT_H }, () => []);
    [...s].forEach((ch, i) => {
      const g = EXTRA[ch] || G.FONT[ch] || G.FONT['?'];
      for (let y = 0; y < G.FONT_H; y++) { for (const c of g[y]) rows[y].push(c === '#' ? '#' : '.'); if (i < s.length - 1) rows[y].push('.'); }
    });
    return G.outlined(rows.map((r) => r.join('')));
  }

  /**
   * @param canvas   target canvas (any size; drawing is in logical units scaled to its width)
   * @param data     { lb: leaderboard.json, timeline }  (see video/leaderboard_render.js)
   * @param env      { objects: PBS.objects, theme: LAYOUT.theme }
   */
  function createPainter(canvas, data, env) {
    const ctx = canvas.getContext('2d');
    const TH = env.theme, objects = env.objects || {};
    const lb = data.lb, rows = lb.standings || [];
    const pix = new Map();
    const sprites = new Map();
    const C = { line: '#2c2f36', light: '#c9ccd2', up: '#6cc28a', down: '#e8615a', newc: '#e8c14a', ghost: '#34373f' };

    // ---------- primitives ----------
    function bake(bm, color) {
      const cv = makeCanvas(bm[0].length, bm.length), c = cv.getContext('2d');
      for (let y = 0; y < bm.length; y++) for (let x = 0; x < bm[y].length; x++) {
        const v = bm[y][x];
        if (!v || v === '.') continue;
        c.fillStyle = v === 'o' ? S.PIXEL_OUTLINE : color; c.fillRect(x, y, 1, 1);
      }
      return cv;
    }
    function textImg(str, color) {
      const k = 't' + str + color;
      if (!pix.has(k)) pix.set(k, bake(textBitmap(str), color));
      return pix.get(k);
    }
    const pixW = (str, s) => textBitmap(str)[0].length * s;
    /** Pixel text; returns its width. align left|center|right; y = vertical centre. */
    function pixText(str, x, y, s, color, alpha = 1, align = 'left') {
      const img = textImg(str, color), w = img.width * s, h = img.height * s;
      const x0 = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x);
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x0, Math.round(y - h / 2), w, h);
      ctx.restore();
      return w;
    }
    /** Largest scale <= s (>= min) at which `str` fits into maxW. */
    const fitScale = (str, s, maxW, min = 3) => { let k = s; while (k > min && pixW(str, k) > maxW) k--; return k; };
    function arrow(rowsArt, x, y, s, color, alpha) {
      const k = 'a' + rowsArt.join('') + color;
      if (!pix.has(k)) pix.set(k, bake(G.outlined(rowsArt), color));
      const img = pix.get(k), w = img.width * s, h = img.height * s;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, Math.round(x - w / 2), Math.round(y - h / 2), w, h);
      ctx.restore();
      return w;
    }
    function anton(str, x, y, size, fill, o = {}) {
      ctx.font = `${size}px ${FONT}`;
      ctx.textAlign = o.align || 'left';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const sw = o.stroke != null ? o.stroke : Math.max(3, Math.round(size * 0.09));
      ctx.save();
      ctx.globalAlpha *= o.alpha == null ? 1 : o.alpha;
      if (sw > 0) { ctx.lineWidth = sw; ctx.strokeStyle = TH.ink; ctx.strokeText(str, x, y); }
      ctx.fillStyle = fill; ctx.fillText(str, x, y);
      ctx.restore();
    }
    const antonW = (str, size) => { ctx.font = `${size}px ${FONT}`; return ctx.measureText(str).width; };
    /** Anton size <= `size` at which `str` fits into maxW. */
    const fitAnton = (str, size, maxW) => { let s = size; while (s > 24 && antonW(str, s) > maxW) s -= 2; return s; };

    function spriteImg(name) {
      if (!sprites.has(name)) {
        const o = objects[name];
        if (!o || !o.sprite) { sprites.set(name, null); return null; }
        const sp = o.sprite, cv = makeCanvas(sp.w, sp.h), c = cv.getContext('2d');
        for (let y = 0; y < sp.h; y++) for (let x = 0; x < sp.w; x++) { const col = sp.px[y][x]; if (col) { c.fillStyle = col; c.fillRect(x, y, 1, 1); } }
        sprites.set(name, { img: cv, sp, angle: o.iconAngle || 0 });
      }
      return sprites.get(name);
    }
    const extentOf = (o) => {
      const a = o.iconAngle || 0, w = o.sprite.w, h = o.sprite.h;
      return Math.max(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)), Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)));
    };
    let maxExt = null;
    const maxExtent = () => {
      if (maxExt == null) {
        maxExt = 1;
        for (const o of Object.values(objects)) if (o && o.sprite && o.kind !== 'projectile') maxExt = Math.max(maxExt, extentOf(o));
      }
      return maxExt;
    };
    /** The fighter's own pixel sprite, rotated like the battle header icon, fitted into a box. */
    function icon(name, cx, cy, box, alpha = 1, color = '#f2f2f0') {
      const s = spriteImg(name);
      if (!s) { // unknown future weapon without a sprite: a plain flat square in its colour
        ctx.save(); ctx.globalAlpha *= alpha; ctx.fillStyle = color; ctx.fillRect(Math.round(cx - box * 0.3), Math.round(cy - box * 0.3), Math.round(box * 0.6), Math.round(box * 0.6)); ctx.restore();
        return;
      }
      const a = s.angle, w = s.sp.w, h = s.sp.h;
      // ONE pixel size for every weapon (as in the battles): fitted to the largest sprite.
      const k = Math.max(2, Math.floor(box / maxExtent()));
      ctx.save(); ctx.globalAlpha *= alpha; ctx.translate(Math.round(cx), Math.round(cy)); ctx.rotate(a); ctx.imageSmoothingEnabled = false;
      ctx.drawImage(s.img, -w * k / 2, -h * k / 2, w * k, h * k);
      ctx.restore();
    }
    function board(A) {
      ctx.fillStyle = TH.arena; ctx.fillRect(A.x, A.y, A.w, A.h);
      ctx.strokeStyle = TH.grid; ctx.lineWidth = 2; ctx.beginPath();
      for (let x = A.x + 54; x < A.x + A.w; x += 54) { ctx.moveTo(x, A.y); ctx.lineTo(x, A.y + A.h); }
      for (let y = A.y + 54; y < A.y + A.h; y += 54) { ctx.moveTo(A.x, y); ctx.lineTo(A.x + A.w, y); }
      ctx.stroke();
      ctx.lineWidth = 5; ctx.strokeStyle = TH.border; ctx.strokeRect(A.x, A.y, A.w, A.h);
    }
    const record = (r) => `${r.wins}-${r.losses}${r.draws ? '-' + r.draws : ''}`;
    const pctText = (v) => `${Math.round(v)}%`;

    // ---------- the standings table (video + slide 1 share it) ----------
    /**
     * @param A     board rect
     * @param rowK  function(rowIndex) -> {a: alpha 0..1, dx: px offset, pct: displayed win % fraction 0..1}
     * @param o     {hook: {text, alpha} | null}
     */
    function table(A, rowK, o = {}) {
      board(A);
      const pad = 30, headY = A.y + 46;
      const n = Math.max(1, rows.length);
      const top = A.y + 92;
      const rowH = Math.min(270, Math.floor((A.h - 100) / n));
      const sz = Math.min(1, rowH / 250);                  // shrink everything for many weapons
      const xRank = A.x + 74, xIcon = A.x + 210, xName = A.x + 318, xRight = A.x + A.w - pad;
      pixText('RANK', xRank, headY, 4, TH.dim, 1, 'center');
      pixText('WEAPON', xName, headY, 4, TH.dim, 1, 'left');
      pixText('WIN %', xRight, headY, 4, TH.dim, 1, 'right');
      ctx.fillStyle = C.line; ctx.fillRect(A.x + 12, A.y + 76, A.w - 24, 3);
      rows.forEach((r, i) => {
        const y0 = top + i * rowH, cy = y0 + rowH / 2;
        if (i < rows.length - 1) { ctx.fillStyle = C.line; ctx.fillRect(A.x + 12, y0 + rowH - 1, A.w - 24, 2); }
        const k = rowK(i);
        // placeholder rank before the reveal (the structure is visible from frame 0)
        if (k.a < 1 && !(o.hook && i === 0 && o.hook.alpha > 0)) anton(String(r.rank), xRank, cy - 10 * sz, Math.round(100 * sz), C.ghost, { align: 'center', stroke: 0, alpha: 1 - k.a });
        if (k.a <= 0) return;
        ctx.save();
        ctx.globalAlpha = k.a;
        ctx.translate(k.dx, 0);
        anton(String(r.rank), xRank, cy - 14 * sz, Math.round(104 * sz), TH.text, { align: 'center' });
        // week-over-week change under the rank: a pixel arrow, and the wins added this week under it
        const iy = cy + 50 * sz;
        if (r.change === 'up' || r.change === 'down') {
          const col = r.change === 'up' ? C.up : C.down;
          arrow(r.change === 'up' ? ARROW_UP : ARROW_DOWN, xRank, iy, Math.max(3, Math.round(5 * sz)), col, 1);
          if (r.wins_this_week) pixText(`+${r.wins_this_week}W`, xRank, iy + 38 * sz, Math.max(3, Math.round(4 * sz)), col, 1, 'center');
        } else if (r.change === 'same') {
          pixText('=', xRank, iy, Math.max(3, Math.round(5 * sz)), TH.dim, 1, 'center');
          if (r.wins_this_week) pixText(`+${r.wins_this_week}W`, xRank, iy + 38 * sz, Math.max(3, Math.round(4 * sz)), TH.dim, 1, 'center');
        } else if (r.change === 'new') {
          pixText('NEW', xRank, iy + 4 * sz, Math.max(3, Math.round(4 * sz)), C.newc, 1, 'center');
        }
        icon(r.weapon, xIcon, cy, Math.round(180 * sz), 1, r.color);
        // right column: win % (counts up on reveal) + record W-L(-D)
        const pctW = antonW('100%', Math.round(104 * sz));
        const recS = Math.max(3, Math.round(6 * sz));
        anton(pctText(r.win_pct * k.pct), xRight, cy - 22 * sz, Math.round(104 * sz), TH.text, { align: 'right' });
        pixText(record(r), xRight, cy + 54 * sz, recS, C.light, 1, 'right');
        // name + two short stat lines (scaled down if a long name/number would collide)
        const maxW = xRight - pctW - 26 - xName;                       // beside the win %
        const maxW2 = xRight - Math.max(pixW('10-10', recS), pixW(record(r), recS)) - 30 - xName; // beside the record
        anton(r.displayName, xName, cy - 52 * sz, fitAnton(r.displayName, Math.round(82 * sz), maxW), r.color);
        const l1 = `AVG DMG ${r.avg_damage}`;
        const l2 = `TOP HIT ${r.best_hit}${r.crits ? ` - ${r.crits} ${r.crits === 1 ? 'CRIT' : 'CRITS'}` : ''}`;
        pixText(l1, xName, cy + 12 * sz, fitScale(l1, Math.max(3, Math.round(5 * sz)), maxW), C.light, 1, 'left');
        pixText(l2, xName, cy + 60 * sz, fitScale(l2, Math.max(3, Math.round(4 * sz)), maxW2), TH.dim, 1, 'left');
        ctx.restore();
      });
      if (o.hook && o.hook.alpha > 0) {
        const cy = top + rowH / 2;
        pixText(o.hook.text, A.x + A.w / 2, cy, fitScale(o.hook.text, 12, A.w - 80, 6), TH.text, o.hook.alpha, 'center');
      }
    }

    // ---------- video frame (logical 1080x1920) ----------
    const T = data.timeline;
    const VA = { x: 54, y: 300, w: 972, h: 1180 };
    function drawVideoFrame(t) {
      const sc = canvas.width / 1080;
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 1920);
      anton('WEAPON LEADERBOARD', 540, 168, 92, TH.text, { align: 'center' });
      pixText(`WEEK ${lb.week} - ${lb.total_battles} ${lb.total_battles === 1 ? 'BATTLE' : 'BATTLES'}`, 540, 246, 5, TH.dim, 1, 'center');
      const hookA = t < T.hookOut ? 1 : 1 - clamp01((t - T.hookOut) / 0.3);
      table(VA, (i) => {
        const t0 = T.rows[i];
        const k = clamp01((t - t0) / 0.35);
        return { a: k, dx: Math.round(40 * (1 - easeOut(k))), pct: easeOut((t - t0) / 0.5) };
      }, { hook: { text: 'WHO IS #1?', alpha: hookA } });
      // highlights under the board
      const hs = (lb.highlights || []).slice(0, 3);
      hs.forEach((h, i) => {
        const a = clamp01((t - T.highlights[i]) / 0.3);
        if (a <= 0) return;
        const y = 1568 + i * 104;
        pixText(h.label, 54, y, 5, TH.dim, a, 'left');
        const val = `${h.name} ${h.value}${h.unit ? ' ' + h.unit : ''}`;
        anton(val, 1026, y - 2, fitAnton(val, 64, 560), h.color, { align: 'right', alpha: a });
      });
    }

    // ---------- Instagram slides (logical 1080x1350) ----------
    const slides = [{ kind: 'standings' }].concat((lb.highlights || []).map((h) => ({ kind: 'highlight', h }))).slice(0, 10);
    function drawSlide(i) {
      const sc = canvas.width / 1080;
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 1350);
      const s = slides[i];
      if (!s) throw new Error(`no slide ${i}`);
      if (s.kind === 'standings') {
        anton('WEAPON LEADERBOARD', 540, 88, 84, TH.text, { align: 'center' });
        pixText(`WEEK ${lb.week} - ${lb.total_battles} ${lb.total_battles === 1 ? 'BATTLE' : 'BATTLES'}`, 540, 160, 5, TH.dim, 1, 'center');
        table({ x: 40, y: 200, w: 1000, h: 1070 }, () => ({ a: 1, dx: 0, pct: 1 }));
        if (slides.length > 1) pixText('SWIPE FOR HIGHLIGHTS', 540, 1312, 4, TH.dim, 1, 'center');
        return;
      }
      const h = s.h;
      pixText(`WEAPON LEADERBOARD - WEEK ${lb.week}`, 540, 64, 4, TH.dim, 1, 'center');
      pixText(h.label, 540, 140, fitScale(h.label, 9, 1000, 5), TH.text, 1, 'center');
      const A = { x: 40, y: 210, w: 1000, h: 700 };
      board(A);
      icon(h.weapon, A.x + A.w / 2, A.y + A.h / 2, 560, 1, h.color);
      anton(h.name, 540, 990, 96, h.color, { align: 'center' });
      const vs = 170, us = 76;
      const vw = antonW(h.value, vs), uw = h.unit ? antonW(h.unit, us) + 22 : 0, x0 = 540 - (vw + uw) / 2;
      anton(h.value, x0, 1132, vs, TH.text, { align: 'left' });
      if (h.unit) anton(h.unit, x0 + vw + 22, 1160, us, TH.dim, { align: 'left' });
      if (h.detail) pixText(h.detail, 540, 1276, fitScale(h.detail, 6, 1000), C.light, 1, 'center');
    }

    return { drawVideoFrame, drawSlide, slideCount: slides.length, slides: slides.map((s) => (s.kind === 'standings' ? 'standings' : s.h.key)) };
  }

  return { createPainter, textBitmap };
});
