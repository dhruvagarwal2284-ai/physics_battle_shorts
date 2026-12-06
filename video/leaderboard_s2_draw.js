// Season 2 weekly leaderboard + knockout bracket painter (browser, UMD). Same art as the Season 1
// leaderboard (video/leaderboard_draw.js): flat charcoal page, arena-style board with a faint grid
// and thin border, the fighters' own pixel sprites, the Anton header font and the 5x7 bitmap font.
// No glow, gradients, shadows or particles; things appear with a short slide + fade.
//
// One 1080x1920 video for YouTube Shorts AND Instagram Reels, so everything respects both
// platforms' overlays (engine/layout.js LAYOUT.safe): nothing at y > 1555, nothing in the top
// 120 px, nothing at x > 930 below y 960. Row text shares ONE fitted size per element (the
// smallest that fits every row), computed once, so no row looks smaller than its neighbours.
//
// Every frame is a pure function of (data, t), so parallel render workers agree.
// With env.recordBoxes the painter also records the bounding box of everything it draws
// (painter.boxes), which tests check against the safe zones.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../engine/shapes'), require('../engine/glyphs'));
  else (root.PBS = root.PBS || {}).leaderboardS2 = factory(root.PBS.shapes, root.PBS.glyphs);
})(typeof self !== 'undefined' ? self : this, function (S, G) {
  'use strict';

  const FONT = '"Anton", "Arial Narrow", Impact, sans-serif';
  // top 220 = Instagram Reels' organic top bar (engine/layout.js LAYOUT.safe): no text above it.
  const SAFE = { top: 220, bottom: 1555, right: 930, rightFromY: 960 };
  const VA = { x: 70, y: 440, w: 850, h: 906 };             // the board: below the header, which sits under the top safe zone
  const CARD_Y = { label: 1394, value: 1452, detail: 1522 }; // story strip under the board
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const easeOut = (k) => 1 - Math.pow(1 - clamp01(k), 3);
  const EXTRA = {
    '#': ['.#.#.', '#####', '.#.#.', '.#.#.', '#####', '.#.#.', '.....'],
    '=': ['.....', '.....', '####.', '.....', '####.', '.....', '.....'],
    ',': ['.....', '.....', '.....', '.....', '.....', '.##..', '.#...'],
  };
  const ARROW_UP = ['...#...', '..###..', '.#####.', '#######'];
  const ARROW_DOWN = ['#######', '.#####.', '..###..', '...#...'];
  const CROWN = { a: '#f5cf57', b: '#b8862b', w: '#f2f2f0' };
  const C = { line: '#2c2f36', light: '#c9ccd2', up: '#6cc28a', down: '#e8615a', ghost: '#34373f', gold: CROWN.a, win: '#6cc28a', loss: '#e8615a' };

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
  const pixW = (str, s) => textBitmap(str)[0].length * s;
  /** Largest integer scale <= s (>= min) at which `str` fits into maxW. */
  const fitScale = (str, s, maxW, min = 2) => { let k = s; while (k > min && pixW(str, k) > maxW) k--; return k; };

  /** Header lines (shared by the video and tests). */
  function headerLines(lb, mode = 'leaderboard') {
    const S = lb.season || { n: 2, week: 0, weeks: 4 };
    if (mode === 'bracket') {
      const m = (lb.bracket && lb.bracket.matches) || {};
      const sf = m.sf1 && m.sf2 ? `SEMIFINALS ${m.sf1.date_text} + ${m.sf2.date_text.replace(/^[A-Z]+ /, '')} - FINAL ${m.final ? m.final.date_text : ''}`.trim() : 'KNOCKOUT';
      return { title: `SEASON ${S.n} KNOCKOUT`, sub: sf, explain: lb.bracket && lb.bracket.projected ? 'SEEDS IF THE TABLE ENDED NOW: 1 V 4, 2 V 3' : 'SEEDED FROM THE TABLE: 1 V 4, 2 V 3' };
    }
    const missing = (S.missing_slots || []).length;
    const explain = `A WIN = 3 POINTS${missing ? ` - ${missing} MISSED ${missing === 1 ? 'SLOT' : 'SLOTS'} NOT COUNTED` : ''}`;
    if (S.finale) return { title: `SEASON ${S.n} FINALE`, sub: `FINAL TABLE - ${S.counted} OF ${S.scheduled} BATTLES`, subBracket: 'KNOCKOUT BRACKET', explain };
    return { title: `SEASON ${S.n} STANDINGS`, sub: `WEEK ${S.week} OF ${S.weeks} - ${S.counted} OF ${S.scheduled} BATTLES`, explain };
  }

  /**
   * @param canvas  target canvas (drawing is in logical 1080-wide units scaled to its width)
   * @param data    { lb, timeline, mode: 'leaderboard'|'bracket' }
   * @param env     { objects, theme, watermark, recordBoxes }
   */
  function createPainterS2(canvas, data, env) {
    const ctx = canvas.getContext('2d');
    const TH = env.theme, objects = env.objects || {}, WM = env.watermark || null;
    const lb = data.lb, rows = lb.standings || [], T = data.timeline || {};
    const mode = data.mode || 'leaderboard';
    const SEA = lb.season || { n: 2, week: 0, weeks: 4 };
    const HL = headerLines(lb, mode);
    const cards = lb.cards || [];
    const BR = lb.bracket || null;
    const pix = new Map(), sprites = new Map();
    const boxes = [];
    const rec = (kind, x0, y0, x1, y1, alpha = 1) => { if (env.recordBoxes && alpha > 0.001) boxes.push({ kind, x0: Math.floor(x0), y0: Math.floor(y0), x1: Math.ceil(x1), y1: Math.ceil(y1) }); };

    // ---------- primitives (same look as video/leaderboard_draw.js) ----------
    function bake(bm, color) {
      const cv = makeCanvas(bm[0].length, bm.length), c = cv.getContext('2d');
      for (let y = 0; y < bm.length; y++) for (let x = 0; x < bm[y].length; x++) {
        const v = bm[y][x];
        if (!v || v === '.') continue;
        c.fillStyle = v === 'o' ? S.PIXEL_OUTLINE : (typeof color === 'object' ? (color[v] || color.a) : color); c.fillRect(x, y, 1, 1);
      }
      return cv;
    }
    function textImg(str, color) { const k = 't' + str + color; if (!pix.has(k)) pix.set(k, bake(textBitmap(str), color)); return pix.get(k); }
    function pixText(str, x, y, s, color, alpha = 1, align = 'left') {
      const img = textImg(str, color), w = img.width * s, h = img.height * s;
      const x0 = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x), y0 = Math.round(y - h / 2);
      if (alpha <= 0) return w;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x0, y0, w, h);
      ctx.restore();
      rec('text', x0, y0, x0 + w, y0 + h, alpha);
      return w;
    }
    function art(rowsArt, x, y, s, color, alpha = 1) {
      const k = 'a' + rowsArt.join('') + JSON.stringify(color);
      if (!pix.has(k)) pix.set(k, bake(G.outlined(rowsArt), color));
      const img = pix.get(k), w = img.width * s, h = img.height * s, x0 = Math.round(x - w / 2), y0 = Math.round(y - h / 2);
      if (alpha <= 0) return w;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x0, y0, w, h);
      ctx.restore();
      rec('art', x0, y0, x0 + w, y0 + h, alpha);
      return w;
    }
    function crown(x, y, s, alpha = 1) {
      if (!pix.has('crown')) pix.set('crown', bake(G.iconBitmap('crown'), CROWN));
      const img = pix.get('crown'), w = img.width * s, h = img.height * s, x0 = Math.round(x - w / 2), y0 = Math.round(y - h / 2);
      if (alpha <= 0) return w;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x0, y0, w, h);
      ctx.restore();
      rec('crown', x0, y0, x0 + w, y0 + h, alpha);
      return w;
    }
    function anton(str, x, y, size, fill, o = {}) {
      const alpha = o.alpha == null ? 1 : o.alpha;
      ctx.font = `${size}px ${FONT}`;
      ctx.textAlign = o.align || 'left';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const sw = o.stroke != null ? o.stroke : Math.max(3, Math.round(size * 0.09));
      if (alpha <= 0) return;
      ctx.save();
      ctx.globalAlpha *= alpha;
      if (sw > 0) { ctx.lineWidth = sw; ctx.strokeStyle = TH.ink; ctx.strokeText(str, x, y); }
      ctx.fillStyle = fill; ctx.fillText(str, x, y);
      ctx.restore();
      if (env.recordBoxes) {
        ctx.font = `${size}px ${FONT}`; ctx.textAlign = o.align || 'left'; ctx.textBaseline = 'middle';
        const m = ctx.measureText(str), h = sw / 2 + 1;
        const asc = m.actualBoundingBoxAscent != null ? m.actualBoundingBoxAscent : size * 0.6, desc = m.actualBoundingBoxDescent != null ? m.actualBoundingBoxDescent : size * 0.6;
        const l = m.actualBoundingBoxLeft != null ? m.actualBoundingBoxLeft : 0, r = m.actualBoundingBoxRight != null ? m.actualBoundingBoxRight : m.width;
        rec('anton', x - l - h, y - asc - h, x + r + h, y + desc + h, alpha);
      }
    }
    const antonW = (str, size) => { ctx.font = `${size}px ${FONT}`; return ctx.measureText(str).width; };
    const fitAnton = (str, size, maxW, min = 24) => { let s = size; while (s > min && antonW(str, s) > maxW) s -= 2; return s; };
    function rect(x, y, w, h, color, alpha = 1) {
      if (alpha <= 0) return;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.fillStyle = color; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); ctx.restore();
      rec('rect', x, y, x + w, y + h, alpha);
    }
    function frame(x, y, w, h, color, lw, alpha = 1) {
      if (alpha <= 0) return;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.strokeRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); ctx.restore();
      rec('frame', x - lw / 2, y - lw / 2, x + w + lw / 2, y + h + lw / 2, alpha);
    }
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
      if (maxExt == null) { maxExt = 1; for (const o of Object.values(objects)) if (o && o.sprite && o.kind !== 'projectile') maxExt = Math.max(maxExt, extentOf(o)); }
      return maxExt;
    };
    /** The fighter's own pixel sprite (ONE pixel size for every weapon), fitted into a box. */
    function icon(name, cx, cy, box, alpha = 1, color = '#f2f2f0') {
      if (alpha <= 0) return;
      const s = spriteImg(name);
      if (!s) { rect(cx - box * 0.3, cy - box * 0.3, box * 0.6, box * 0.6, color, alpha); return; }
      const a = s.angle, w = s.sp.w, h = s.sp.h;
      const k = Math.max(2, Math.floor(box / maxExtent()));
      ctx.save(); ctx.globalAlpha *= alpha; ctx.translate(Math.round(cx), Math.round(cy)); ctx.rotate(a); ctx.imageSmoothingEnabled = false;
      ctx.drawImage(s.img, -w * k / 2, -h * k / 2, w * k, h * k);
      ctx.restore();
      const e = extentOf(objects[name]) * k / 2;
      rec('icon', cx - e, cy - e, cx + e, cy + e, alpha);
    }
    function board(A, alpha = 1) {
      if (alpha <= 0) return;
      ctx.save(); ctx.globalAlpha *= alpha;
      ctx.fillStyle = TH.arena; ctx.fillRect(A.x, A.y, A.w, A.h);
      ctx.strokeStyle = TH.grid; ctx.lineWidth = 2; ctx.beginPath();
      for (let x = A.x + 54; x < A.x + A.w; x += 54) { ctx.moveTo(x, A.y); ctx.lineTo(x, A.y + A.h); }
      for (let y = A.y + 54; y < A.y + A.h; y += 54) { ctx.moveTo(A.x, y); ctx.lineTo(A.x + A.w, y); }
      ctx.stroke();
      ctx.lineWidth = 5; ctx.strokeStyle = TH.border; ctx.strokeRect(A.x, A.y, A.w, A.h);
      ctx.restore();
      rec('board', A.x - 3, A.y - 3, A.x + A.w + 3, A.y + A.h + 3, alpha);
    }
    function watermark(A, alpha = 1) {
      if (!WM || !WM.text) return;
      pixText(WM.text, A.x + A.w - WM.pad, A.y + A.h - WM.pad - (G.FONT_H + 2) * WM.scale / 2, WM.scale, TH.text, WM.alpha * alpha, 'right');
    }

    // ---------- header ----------
    const VCX = VA.x + VA.w / 2;
    const HY = { title: 278, sub: 362, explain: 412 };
    const titleSize = fitAnton(HL.title, 84, VA.w);
    function header(subText, subColor, alpha = 1) {
      anton(HL.title, VCX, HY.title, titleSize, TH.text, { align: 'center', alpha });
      pixText(subText, VCX, HY.sub, fitScale(subText, 6, VA.w), subColor, alpha, 'center');
      pixText(HL.explain, VCX, HY.explain, fitScale(HL.explain, 4, VA.w), TH.dim, alpha, 'center');
    }

    // ---------- standings table: ONE fitted size per element, computed once over all rows ----------
    const n = Math.max(1, rows.length);
    const TB = (() => {
      const A = VA, pad = 30;
      const rowH = Math.min(225, Math.floor((A.h - 130) / n)), sz = rowH / 250;
      const xRank = A.x + 74, xIcon = A.x + 200, xName = A.x + 300, xRight = A.x + A.w - pad;
      const ptsSize = Math.round(112 * sz);
      const ptsW = Math.max(antonW('00', ptsSize), ...rows.map((r) => antonW(String(r.points), ptsSize)));
      const nameRoom = xRight - ptsW - 36 - xName;
      const nameSize = Math.min(...rows.map((r) => fitAnton(r.displayName, Math.round(80 * sz), nameRoom)));
      const line1 = (r) => `${r.wins}-${r.losses}${r.draws ? '-' + r.draws : ''} RECORD`;
      const s1 = Math.min(...rows.map((r) => fitScale(line1(r), Math.max(3, Math.round(5 * sz)), nameRoom)));
      const streakTxt = (r) => (r.streak >= 2 ? `${r.streak} WIN STREAK` : '');
      const sq = Math.max(3, Math.round(4 * sz));                   // form squares: 5 x (7*sq) wide
      const formW = 5 * (7 * sq) + 4 * Math.round(3 * sz);
      const s2 = Math.min(...rows.map((r) => (streakTxt(r) ? fitScale(streakTxt(r), Math.max(3, Math.round(4 * sz)), nameRoom - formW - 20) : 99)), Math.max(3, Math.round(4 * sz)));
      const ptsLabelS = Math.max(3, Math.round(4 * sz));
      const moveS = Math.max(3, Math.round(4 * sz));
      return { A, rowH, sz, top: A.y + 92, xRank, xIcon, xName, xRight, ptsSize, nameSize, s1, s2, sq, line1, streakTxt, ptsLabelS, moveS, rankSize: Math.round(104 * sz) };
    })();
    const rowY = (i) => TB.top + i * TB.rowH;

    function table(alpha, rowK, o = {}) {
      const A = TB.A, sz = TB.sz;
      board(A, alpha);
      if (alpha <= 0) return;
      ctx.save(); ctx.globalAlpha *= alpha;
      const headY = A.y + 46;
      pixText('RANK', TB.xRank, headY, 4, TH.dim, 1, 'center');
      pixText('WEAPON', TB.xName, headY, 4, TH.dim, 1, 'left');
      pixText('POINTS', TB.xRight, headY, 4, TH.dim, 1, 'right');
      rect(A.x + 12, A.y + 76, A.w - 24, 3, C.line);
      rows.forEach((r, i) => {
        const y0 = rowY(i), cy = y0 + TB.rowH / 2;
        if (i < rows.length - 1) rect(A.x + 12, y0 + TB.rowH - 1, A.w - 24, 2, C.line);
        const k = rowK(i);
        if (k.a < 1 && !(o.hook && i === 0 && o.hook.alpha > 0)) anton(String(r.rank), TB.xRank, cy - 10 * sz, TB.rankSize, C.ghost, { align: 'center', stroke: 0, alpha: 1 - k.a });
        if (k.a <= 0) return;
        ctx.save(); ctx.globalAlpha *= k.a; ctx.translate(k.dx, 0);
        anton(String(r.rank), TB.xRank, cy - 14 * sz, TB.rankSize, TH.text, { align: 'center' });
        // week-over-week move under the rank: pixel arrow + places, '=' when unchanged
        const iy = cy + 56 * sz;
        if (r.change === 'up' || r.change === 'down') {
          const col = r.change === 'up' ? C.up : C.down;
          const aw = art(r.change === 'up' ? ARROW_UP : ARROW_DOWN, TB.xRank - 14 * sz, iy, TB.moveS, col);
          pixText(String(Math.abs(r.move)), TB.xRank - 14 * sz + aw / 2 + 6, iy, TB.moveS, col, 1, 'left');
        } else if (r.change === 'same') pixText('=', TB.xRank, iy, TB.moveS + 1, TH.dim, 1, 'center');
        icon(r.weapon, TB.xIcon, cy, Math.round(170 * sz), 1, r.color);
        // right: points (counts up on reveal) + PTS
        const shown = Math.round(r.points * easeOut(k.pct));
        anton(String(shown), TB.xRight, cy - 18 * sz, TB.ptsSize, TH.text, { align: 'right' });
        pixText('PTS', TB.xRight, cy + 58 * sz, TB.ptsLabelS, C.light, 1, 'right');
        // name + record + form/streak
        anton(r.displayName, TB.xName, cy - 52 * sz, TB.nameSize, r.color);
        pixText(TB.line1(r), TB.xName, cy + 10 * sz, TB.s1, C.light, 1, 'left');
        const form = String(r.form || '').slice(-5);
        const gap = Math.round(3 * sz), q = 7 * TB.sq;
        [...form].forEach((f, j) => {
          const x = TB.xName + j * (q + gap), y = cy + 56 * sz - q / 2;
          rect(x, y, q, q, S.PIXEL_OUTLINE);
          rect(x + TB.sq, y + TB.sq, q - 2 * TB.sq, q - 2 * TB.sq, f === 'W' ? C.win : f === 'L' ? C.loss : TH.dim);
        });
        const st = TB.streakTxt(r);
        if (st) pixText(st, TB.xName + 5 * (q + gap) + 16, cy + 56 * sz, TB.s2, C.gold, 1, 'left');
        ctx.restore();
        // the card under the board points at its weapon's row with a plain frame in its colour
        if (o.focus && o.focus.weapon === r.weapon && o.focus.a > 0) frame(A.x + 10, y0 + 6, A.w - 20, TB.rowH - 12, r.color, 4, o.focus.a * k.a);
        if (r.champion && o.crownDrop != null && o.crownDrop > 0) {
          const d = easeOut(o.crownDrop), ty = cy - 108 * sz;
          crown(TB.xIcon, ty - (1 - d) * 200, Math.max(4, Math.round(9 * sz)), clamp01(o.crownDrop * 3));
        }
      });
      if (o.hook && o.hook.alpha > 0) {
        const cy = TB.top + TB.rowH / 2;
        pixText(o.hook.text, A.x + A.w / 2, cy, fitScale(o.hook.text, 11, A.w - 80, 6), TH.text, o.hook.alpha, 'center');
      }
      watermark(A);
      ctx.restore();
    }

    // ---------- story cards (under the board; one shared size per line over ALL cards) ----------
    const CARD = (() => {
      const valueSize = cards.length ? Math.min(...cards.map((c) => fitAnton(c.value, 62, VA.w - 10))) : 62;
      const detailS = cards.length ? Math.min(...cards.map((c) => (c.detail ? fitScale(c.detail, 4, VA.w - 10, 3) : 4))) : 4;
      const labelS = cards.length ? Math.min(...cards.map((c) => fitScale(c.label, 4, VA.w - 10, 3))) : 4;
      return { valueSize, detailS, labelS };
    })();
    function card(c, a, dx = 0) {
      if (!c || a <= 0) return;
      pixText(c.label, VA.x + dx, CARD_Y.label, CARD.labelS, TH.dim, a, 'left');
      anton(c.value, VA.x + dx, CARD_Y.value, CARD.valueSize, c.color || TH.text, { alpha: a });
      if (c.detail) pixText(c.detail, VA.x + dx, CARD_Y.detail, CARD.detailS, C.light, a, 'left');
    }
    function cardState(t) {
      const cs = T.cards || [];
      for (let i = cs.length - 1; i >= 0; i--) {
        const w = cs[i];
        if (t < w.start) continue;
        const kin = clamp01((t - w.start) / 0.25);
        const kout = w.end == null ? 1 : 1 - clamp01((t - (w.end - 0.2)) / 0.2);
        return { i, a: Math.min(kin, kout), dx: Math.round(30 * (1 - easeOut(kin))) };
      }
      return null;
    }

    // ---------- knockout bracket (vertical) ----------
    const BX = (() => {
      const A = VA;
      const semiW = 392, semiH = 250, sy = A.y + 78;
      const sf1 = { x: A.x + 22, y: sy, w: semiW, h: semiH }, sf2 = { x: A.x + A.w - 22 - semiW, y: sy, w: semiW, h: semiH };
      const fin = { x: A.x + (A.w - 470) / 2, y: sy + semiH + 90, w: 470, h: semiH };
      const champ = { x: A.x + (A.w - 470) / 2, y: fin.y + fin.h + 70, w: 470, h: 250 };
      const all = BR && BR.matches ? ['sf1', 'sf2', 'final'].flatMap((k) => [BR.matches[k].a, BR.matches[k].b]).filter(Boolean) : [];
      const nameSize = all.length ? Math.min(...all.map((e) => fitAnton(e.displayName, 52, semiW - 150 - 22 - 64))) : 52; // room for the WIN tag
      const champSize = BR && BR.champion ? fitAnton(BR.champion.displayName, 72, champ.w - 170) : 56;
      return { A, sf1, sf2, fin, champ, nameSize, champSize };
    })();
    function entry(e, x, y, w, played, isWinner, alpha) {
      if (!e) {
        pixText('?', x + 120, y, 6, TH.dim, alpha, 'center');
        pixText('TO BE DECIDED', x + 160, y, 3, TH.dim, alpha, 'left');
        return;
      }
      const a = alpha;
      if (e.seed) pixText(`#${e.seed}`, x + 34, y, 4, TH.dim, a, 'center');
      icon(e.weapon, x + 100, y, 84, a, e.color);
      anton(e.displayName, x + 150, y, BX.nameSize, e.color, { alpha: a });
      if (played && isWinner) pixText('WIN', x + w - 22, y, 3, C.win, alpha, 'right');
    }
    function matchBox(m, R, k) {
      // k: {in, res}
      if (k.in <= 0) return;
      const dy = Math.round(24 * (1 - easeOut(k.in)));
      ctx.save(); ctx.globalAlpha *= k.in; ctx.translate(0, dy);
      rect(R.x, R.y, R.w, R.h, '#1b1d22');
      frame(R.x, R.y, R.w, R.h, m && m.played && k.res >= 1 ? C.light : TH.border, 3);
      pixText(m ? `${m.label}${m.date_text ? ' - ' + m.date_text : ''}` : '', R.x + R.w / 2, R.y + 30, 3, TH.dim, 1, 'center');
      rect(R.x + 14, R.y + 52, R.w - 28, 2, C.line);
      const played = !!(m && m.played) && k.res > 0;
      const winA = m && m.a && m.winner === m.a.weapon, winB = m && m.b && m.winner === m.b.weapon;
      const pa = played ? k.res : 0;
      // the loser fades to dim as the result lands
      entry(m && m.a, R.x, R.y + 108, R.w, played, winA || !played, 1 - 0.6 * pa * (winA ? 0 : 1));
      entry(m && m.b, R.x, R.y + 196, R.w, played, winB || !played, 1 - 0.6 * pa * (winB ? 0 : 1));
      ctx.restore();
    }
    function vline(x, y0, y1, p, alpha = 1) { if (p > 0) rect(x - 2, y0, 4, (y1 - y0) * clamp01(p), TH.border, alpha); }
    function hline(x0, x1, y, p, alpha = 1) { if (p > 0) { const w = (x1 - x0) * clamp01(p); rect(Math.min(x0, x0 + w), y - 2, Math.abs(w), 4, TH.border, alpha); } }
    function bracket(alpha, k) {
      if (!BR || alpha <= 0) return;
      const A = BX.A;
      board(A, alpha);
      ctx.save(); ctx.globalAlpha *= alpha;
      const m = BR.matches || {};
      matchBox(m.sf1, BX.sf1, { in: k.sf1In, res: k.sf1Res });
      matchBox(m.sf2, BX.sf2, { in: k.sf2In, res: k.sf2Res });
      // connectors: semis -> final
      const midY = BX.sf1.y + BX.sf1.h + 44, c1 = BX.sf1.x + BX.sf1.w / 2, c2 = BX.sf2.x + BX.sf2.w / 2, cf = BX.fin.x + BX.fin.w / 2;
      vline(c1, BX.sf1.y + BX.sf1.h, midY, k.line1 * 3);
      vline(c2, BX.sf2.y + BX.sf2.h, midY, k.line1 * 3);
      hline(c1, cf, midY, k.line1 * 3 - 1);
      hline(c2, cf, midY, k.line1 * 3 - 1);
      vline(cf, midY, BX.fin.y, k.line1 * 3 - 2);
      matchBox(m.final, BX.fin, { in: k.finIn, res: k.finRes });
      vline(cf, BX.fin.y + BX.fin.h, BX.champ.y, k.line2);
      // champion box
      if (k.champIn > 0) {
        const R = BX.champ;
        ctx.save(); ctx.globalAlpha *= k.champIn;
        rect(R.x, R.y, R.w, R.h, '#1b1d22');
        frame(R.x, R.y, R.w, R.h, BR.champion ? C.gold : TH.border, 3);
        pixText(`SEASON ${SEA.n} CHAMPION`, R.x + R.w / 2, R.y + 30, 3, BR.champion ? C.gold : TH.dim, 1, 'center');
        if (BR.champion) {
          icon(BR.champion.weapon, R.x + 110, R.y + 150, 150, 1, BR.champion.color);
          anton(BR.champion.displayName, R.x + 200, R.y + 150, BX.champSize, BR.champion.color);
          const d = easeOut(k.crown);
          if (k.crown > 0) crown(R.x + 110, R.y + 74 - (1 - d) * 60, 7, clamp01(k.crown * 3));
        } else {
          pixText('?', R.x + R.w / 2, R.y + 120, 10, TH.dim, 1, 'center');
          pixText('WINS THE CROWN', R.x + R.w / 2, R.y + 200, 4, TH.dim, 1, 'center');
        }
        ctx.restore();
      }
      watermark(A);
      ctx.restore();
    }
    const bracketK = (t, B) => ({
      sf1In: clamp01((t - B.start) / 0.3), sf2In: clamp01((t - B.start - 0.2) / 0.3),
      sf1Res: clamp01((t - B.sf1) / 0.3), sf2Res: clamp01((t - B.sf2) / 0.3),
      line1: clamp01((t - B.line1) / 0.45), finIn: clamp01((t - B.finIn) / 0.3), finRes: clamp01((t - B.finRes) / 0.3),
      line2: clamp01((t - B.line2) / 0.3), champIn: clamp01((t - B.champ) / 0.3), crown: clamp01((t - B.champ - 0.2) / 0.45),
    });
    const ALL_IN = { sf1In: 1, sf2In: 1, sf1Res: 1, sf2Res: 1, line1: 1, finIn: 1, finRes: 1, line2: 1, champIn: 1, crown: 1 };

    // ---------- frames ----------
    function begin() {
      const sc = canvas.width / 1080;
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 1920);
      boxes.length = 0;
    }
    function drawLeaderboardFrame(t) {
      begin();
      const B = T.bracket || null;
      const toBracket = B ? clamp01((t - B.swap) / 0.3) : 0;
      header(toBracket > 0.5 && HL.subBracket ? HL.subBracket : HL.sub, SEA.finale ? C.gold : TH.text);
      const hookA = t < T.hookOut ? 1 : 1 - clamp01((t - T.hookOut) / 0.3);
      const cs = cardState(t);
      const focus = cs && cards[cs.i] && cards[cs.i].weapon ? { weapon: cards[cs.i].weapon, a: cs.a } : null;
      table(1 - toBracket, (i) => {
        const t0 = T.rows[i], k = clamp01((t - t0) / 0.35);
        return { a: k, dx: Math.round(40 * (1 - easeOut(k))), pct: (t - t0) / 0.5 };
      }, { hook: { text: SEA.finale ? 'WHO TOPPED SEASON 2?' : 'WHO LEADS SEASON 2?', alpha: hookA }, focus, crownDrop: null });
      if (B) bracket(toBracket, bracketK(t, B));
      if (cs && (!B || t < B.swap)) card(cards[cs.i], cs.a, -cs.dx);
      if (B && t >= B.foot) card(championCard(), clamp01((t - B.foot) / 0.25));
    }
    function championCard() {
      if (BR && BR.champion) return { label: `SEASON ${SEA.n} CHAMPION`, value: `${BR.champion.displayName} WINS THE KNOCKOUT`, detail: `WEARS THE CROWN IN SEASON ${SEA.n + 1}`, color: BR.champion.color };
      const next = BR && BR.matches ? ['sf1', 'sf2', 'final'].map((k) => BR.matches[k]).find((m) => !m.played) : null;
      return { label: 'KNOCKOUT', value: next ? `NEXT: ${next.label}${next.date_text ? ' - ' + next.date_text : ''}` : 'CHAMPION NOT DECIDED YET', detail: 'COMMENT YOUR PICK', color: TH.text };
    }
    function drawBracketFrame(t) {
      begin();
      header(HL.sub, TH.text);
      bracket(1, bracketK(t, T.bracket));
      if (t >= T.bracket.foot) card(championCard(), clamp01((t - T.bracket.foot) / 0.25));
    }
    function drawVideoFrame(t) { return mode === 'bracket' ? drawBracketFrame(t) : drawLeaderboardFrame(t); }
    /** The finished bracket (graphic): everything revealed. */
    function drawBracketStill() {
      begin();
      header(HL.sub, TH.text);
      bracket(1, ALL_IN);
      card(championCard(), 1);
    }

    /**
     * Transparent overlay for the replay that opens the Short. A flat page-colour band covers the
     * battle header (both header positions, with and without the ability HUD) and carries two lines
     * below the platforms' top 120 px: what the clip is, and who hit whom.
     */
    function drawReplayBanner() {
      const sc = canvas.width / 1080;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      boxes.length = 0;
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 404); // the battle header + ability HUD strip (engine/layout.js board top 404)
      const R = lb.replay;
      const l1 = SEA.finale ? `SEASON ${SEA.n} - BIGGEST HIT OF THE SEASON` : `SEASON ${SEA.n} - BIGGEST HIT SO FAR`;
      pixText(l1, VCX, 262, fitScale(l1, 5, VA.w), C.gold, 1, 'center');
      if (R && R.attacker) {
        const col = (rows.find((r) => r.weapon === R.attacker) || {}).color || TH.text;
        const l2 = `${String(R.attacker).toUpperCase()} ${R.amount} DMG${R.target ? ` ON ${String(R.target).toUpperCase()}` : ''}${R.crit ? ' - CRIT' : ''}`;
        anton(l2, VCX, 330, fitAnton(l2, 64, VA.w), col, { align: 'center' });
      }
    }

    return { drawVideoFrame, drawReplayBanner, drawBracketStill, boxes, sizes: { table: TB, card: CARD, bracket: { nameSize: BX.nameSize } } };
  }

  return { createPainterS2, headerLines, textBitmap, pixW, fitScale, SAFE, VA, CARD_Y };
});
