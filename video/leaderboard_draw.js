// Weapon leaderboard painter (browser, UMD). Draws the weekly season standings Short (1080x1920
// logical), the banner laid over the replay that opens it, and the Instagram carousel slides
// (1080x1350 logical) in the channel's battle style: flat charcoal page + arena-style board with
// a faint grid and thin border, the fighters' own pixel sprites as icons, the condensed header
// font (Anton) and the 5x7 bitmap font from engine/glyphs.js. No glow, gradients, shadows or
// particle effects; rows appear with a short slide + fade, the finale crown drops once.
//
// Written for viewers who have never seen the channel: one plain line says what the table is
// ("EVERY WEAPON FOUGHT EVERY WEAPON 3 TIMES"), records are W-L, and the finale says who won
// the season and that the next one starts from zero.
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
  const CROWN = { a: '#f5cf57', b: '#b8862b', w: '#f2f2f0' };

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

  /** Plain-language season lines (shared by the video, the slides and tests). */
  function seasonLines(lb) {
    const S = lb.season || { n: 0, week: lb.week || 0, weeks: 4, rounds: 0 };
    const head = S.finale ? `SEASON ${S.n} - FINALE` : `SEASON ${S.n} - WEEK ${S.week} OF ${S.weeks}`;
    const times = S.rounds === 1 ? 'ONCE' : `${S.rounds} TIMES`;
    const explain = `EVERY WEAPON FOUGHT EVERY WEAPON ${times}`;
    const nr = S.next_round || { fought: 0, of: 0 };
    const next = !S.finale && nr.fought > 0 ? `NEXT ROUND: ${nr.fought} OF ${nr.of} BATTLES DONE` : '';
    return { head, explain, next };
  }

  /**
   * @param canvas   target canvas (any size; drawing is in logical units scaled to its width)
   * @param data     { lb: leaderboard.json, timeline }  (see video/leaderboard_render.js)
   * @param env      { objects: PBS.objects, theme: LAYOUT.theme, watermark: LAYOUT.watermark }
   */
  function createPainter(canvas, data, env) {
    const ctx = canvas.getContext('2d');
    const TH = env.theme, objects = env.objects || {}, WM = env.watermark || null;
    const lb = data.lb, rows = lb.standings || [];
    const SEA = lb.season || { n: 0, week: lb.week || 0, weeks: 4, rounds: 0 };
    const lines = seasonLines(lb);
    const champ = rows.find((r) => r.champion) || null;
    const pix = new Map();
    const sprites = new Map();
    const C = { line: '#2c2f36', light: '#c9ccd2', up: '#6cc28a', down: '#e8615a', newc: '#e8c14a', ghost: '#34373f', gold: CROWN.a };

    // ---------- primitives ----------
    function bake(bm, color) {
      const cv = makeCanvas(bm[0].length, bm.length), c = cv.getContext('2d');
      for (let y = 0; y < bm.length; y++) for (let x = 0; x < bm[y].length; x++) {
        const v = bm[y][x];
        if (!v || v === '.') continue;
        c.fillStyle = v === 'o' ? S.PIXEL_OUTLINE : (typeof color === 'object' ? (color[v] || color.a) : color); c.fillRect(x, y, 1, 1);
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
    /** The champion's pixel crown (engine/glyphs.js ICONS.crown), centred on (x, y). Returns width. */
    function crown(x, y, s, alpha = 1) {
      if (!pix.has('crown')) pix.set('crown', bake(G.iconBitmap('crown'), CROWN));
      const img = pix.get('crown'), w = img.width * s, h = img.height * s;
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
    /** Channel credit (same handle and look as in the battles), bottom-right inside a board. */
    function watermark(A) {
      if (!WM || !WM.text) return;
      pixText(WM.text, A.x + A.w - WM.pad, A.y + A.h - WM.pad - (G.FONT_H + 2) * WM.scale / 2, WM.scale, TH.text, WM.alpha, 'right');
    }
    const record = (r) => `${r.wins}-${r.losses}${r.draws ? '-' + r.draws : ''}`;

    // ---------- the standings table (video + slide 1 share it) ----------
    /**
     * @param A     board rect
     * @param rowK  function(rowIndex) -> {a: alpha 0..1, dx: px offset, pct: displayed win % fraction 0..1}
     * @param o     {hook: {text, alpha} | null, crownDrop: 0..1 (finale: the crown falls onto #1)}
     */
    function table(A, rowK, o = {}) {
      board(A);
      const pad = 30, headY = A.y + 46;
      const n = Math.max(1, rows.length);
      const top = A.y + 92;
      const rowH = Math.min(270, Math.floor((A.h - 130) / n));
      const sz = Math.min(1, rowH / 250);                  // shrink everything for many weapons
      const xRank = A.x + 74, xIcon = A.x + 210, xName = A.x + 318, xRight = A.x + A.w - pad;
      pixText('RANK', xRank, headY, 4, TH.dim, 1, 'center');
      pixText('WEAPON', xName, headY, 4, TH.dim, 1, 'left');
      pixText('WINS-LOSSES', xRight, headY, 4, TH.dim, 1, 'right');
      ctx.fillStyle = C.line; ctx.fillRect(A.x + 12, A.y + 76, A.w - 24, 3);
      // The two stat lines use ONE size for every row (the size that fits the longest one), so a
      // row with crits doesn't get smaller type than a row without.
      const statLines = (r) => [`AVG DMG ${r.avg_damage}`, `TOP ${r.best_hit}${r.crits ? ` - ${r.crits} ${r.crits === 1 ? 'CRIT' : 'CRITS'}` : ''}`];
      const pctS0 = Math.max(3, Math.round(5 * sz));
      const recW0 = Math.max(...rows.map((r) => Math.max(antonW('10-10', Math.round(104 * sz)), antonW(record(r), Math.round(104 * sz)))));
      // line 1 sits between the record and the win % line, so it must clear both of them
      const room1 = Math.min(xRight - recW0 - 26 - xName, xRight - pixW('100% WINS', pctS0) - 40 - xName);
      const statS1 = Math.min(...rows.map((r) => fitScale(statLines(r)[0], Math.max(3, Math.round(5 * sz)), room1)));
      const statS2 = Math.min(...rows.map((r) => fitScale(statLines(r)[1], Math.max(3, Math.round(4 * sz)), xRight - pixW('100% WINS', pctS0) - 30 - xName)));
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
        }
        icon(r.weapon, xIcon, cy, Math.round(180 * sz), 1, r.color);
        // right column: the record W-L(-D) big, win % small under it (counts up on reveal)
        const recSize = Math.round(104 * sz);
        const recW = Math.max(antonW('10-10', recSize), antonW(record(r), recSize));
        anton(record(r), xRight, cy - 22 * sz, recSize, TH.text, { align: 'right' });
        const pct = `${Math.round(r.win_pct * k.pct)}% WINS`;
        const pctS = Math.max(3, Math.round(5 * sz));
        pixText(pct, xRight, cy + 54 * sz, pctS, C.light, 1, 'right');
        // name (+ crown and title count from the Hall of Champions) + two short stat lines
        const maxW = xRight - recW - 26 - xName;
        const nameSize = fitAnton(r.displayName, Math.round(82 * sz), maxW - (r.titles ? 120 * sz : 0));
        anton(r.displayName, xName, cy - 52 * sz, nameSize, r.color);
        if (r.titles) {
          const cx0 = xName + antonW(r.displayName, nameSize) + 40 * sz;
          const cw = crown(cx0, cy - 56 * sz, Math.max(3, Math.round(6 * sz)));
          if (r.titles > 1) pixText(`×${r.titles}`, cx0 + cw / 2 + 8, cy - 52 * sz, Math.max(3, Math.round(5 * sz)), C.gold, 1, 'left');
        }
        const [l1, l2] = statLines(r);
        pixText(l1, xName, cy + 12 * sz, statS1, C.light, 1, 'left');
        pixText(l2, xName, cy + 60 * sz, statS2, TH.dim, 1, 'left');
        ctx.restore();
        // finale: the season crown falls onto the #1 weapon's icon
        if (i === 0 && r.champion && o.crownDrop != null && o.crownDrop > 0) {
          const d = easeOut(o.crownDrop), ty = cy - 112 * sz;
          crown(xIcon, ty - (1 - d) * 260, Math.max(4, Math.round(10 * sz)), clamp01(o.crownDrop * 3));
        }
      });
      if (o.hook && o.hook.alpha > 0) {
        const cy = top + rowH / 2;
        pixText(o.hook.text, A.x + A.w / 2, cy, fitScale(o.hook.text, 12, A.w - 80, 6), TH.text, o.hook.alpha, 'center');
      }
      watermark(A);
    }

    // ---------- video frame (logical 1080x1920) ----------
    const T = data.timeline;
    // Platform safe area (YouTube Shorts / Reels overlays): nothing below y ~1560 (title, channel,
    // Subscribe) and nothing in the right ~150 px from mid-height down (like/comment/share).
    // So the board ends at x 920 and everything ends above y 1560; the header is centred on the board.
    const VA = { x: 70, y: 316, w: 850, h: 1030 };
    const VCX = VA.x + VA.w / 2;
    function header(yTitle, ySub, yExplain, alpha = 1) {
      anton('WEAPON LEADERBOARD', VCX, yTitle, fitAnton('WEAPON LEADERBOARD', 92, VA.w), TH.text, { align: 'center', alpha });
      pixText(lines.head, VCX, ySub, fitScale(lines.head, 6, VA.w), SEA.finale ? C.gold : TH.text, alpha, 'center');
      pixText(lines.explain, VCX, yExplain, fitScale(lines.explain, 4, VA.w), TH.dim, alpha, 'center');
    }
    function drawVideoFrame(t) {
      const sc = canvas.width / 1080;
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 1920);
      header(150, 228, 276);
      const hookA = t < T.hookOut ? 1 : 1 - clamp01((t - T.hookOut) / 0.3);
      table(VA, (i) => {
        const t0 = T.rows[i];
        const k = clamp01((t - t0) / 0.35);
        return { a: k, dx: Math.round(40 * (1 - easeOut(k))), pct: easeOut((t - t0) / 0.5) };
      }, { hook: { text: SEA.finale ? 'WHO WON THE SEASON?' : 'WHO IS #1?', alpha: hookA }, crownDrop: T.crown != null ? clamp01((t - T.crown) / 0.45) : null });
      if (lines.next) pixText(lines.next, VCX, VA.y + VA.h + 34, fitScale(lines.next, 4, VA.w), TH.dim, clamp01((t - T.rows[0]) / 0.3), 'center');
      if (SEA.finale && champ) {
        // the champion lines replace the highlights in the finale
        const a1 = clamp01((t - T.highlights[0]) / 0.3), a2 = clamp01((t - T.highlights[1]) / 0.3);
        if (a1 > 0) {
          const txt = `${champ.displayName} WINS SEASON ${SEA.n}`;
          anton(txt, VCX, 1442, fitAnton(txt, 84, VA.w), champ.color, { align: 'center', alpha: a1 });
        }
        const nxt = `SEASON ${SEA.n + 1} STARTS NOW - EVERY WEAPON BACK TO 0`;
        if (a2 > 0) pixText(nxt, VCX, 1522, fitScale(nxt, 5, VA.w), TH.text, a2, 'center');
        return;
      }
      const hs = (lb.highlights || []).slice(0, 3);
      hs.forEach((h, i) => {
        const a = clamp01((t - T.highlights[i]) / 0.3);
        if (a <= 0) return;
        const y = 1446 + i * 52;
        pixText(h.label, VA.x, y, 4, TH.dim, a, 'left');
        const val = `${h.name} ${h.value}${h.unit ? ' ' + h.unit : ''}`;
        anton(val, VA.x + VA.w, y - 2, fitAnton(val, 50, 480), h.color, { align: 'right', alpha: a });
      });
    }

    /**
     * Transparent overlay for the replay that opens the Short (real battle footage): one pixel
     * line in the empty strip above the battle header, saying what the clip is.
     */
    function drawReplayBanner() {
      const sc = canvas.width / 1080;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      // A flat strip at the very top: above the battle header even when the ability HUD has
      // pushed that header up (it starts at y ~82), so nothing of the battle is covered.
      // Say WHO hit whom: the battle's own damage popup sits at the contact point, which can be
      // on the attacker (a ram), so the clip alone doesn't make it clear.
      const R = lb.replay;
      const who = R && R.attacker ? ` - ${String(R.attacker).toUpperCase()} ${R.amount} DMG${R.target ? ` ON ${String(R.target).toUpperCase()}` : ''}` : '';
      const txt = (SEA.finale ? `BIGGEST HIT OF SEASON ${SEA.n}` : 'BIGGEST HIT SO FAR') + who;
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 72);
      pixText(txt, 540, 38, fitScale(txt, 5, 1000), CROWN.a, 1, 'center');
    }

    // ---------- Instagram slides (logical 1080x1350) ----------
    const highlightSlides = (lb.highlights || []).map((h) => ({ kind: 'highlight', h }));
    const slides = [{ kind: 'standings' }]
      .concat(SEA.finale && champ ? [{ kind: 'champion' }] : [])
      .concat(rows.length >= 2 ? [{ kind: 'h2h' }] : [])
      .concat(highlightSlides).slice(0, 10);

    function h2hSlide() {
      anton('HEAD TO HEAD', 540, 88, 84, TH.text, { align: 'center' });
      pixText(lines.head, 540, 160, 5, TH.dim, 1, 'center');
      const A = { x: 40, y: 200, w: 1000, h: 1070 };
      board(A);
      const names = (lb.h2h && lb.h2h.weapons) || rows.map((r) => r.weapon);
      const cells = (lb.h2h && lb.h2h.cells) || {};
      const by = Object.fromEntries(rows.map((r) => [r.weapon, r]));
      const n = names.length, lab = 190, cw = Math.floor((A.w - lab - 30) / n), ch = Math.min(220, Math.floor((A.h - lab - 120) / n));
      const x0 = A.x + lab, y0 = A.y + lab;
      pixText('ROW VS COLUMN: WINS-LOSSES', A.x + A.w / 2, A.y + 38, 4, TH.dim, 1, 'center');
      names.forEach((w, j) => icon(w, x0 + j * cw + cw / 2, A.y + 124, Math.min(120, cw - 20), 1, (by[w] || {}).color));
      names.forEach((w, i) => {
        const cy = y0 + i * ch + ch / 2;
        icon(w, A.x + lab / 2 + 10, cy, Math.min(130, ch - 30), 1, (by[w] || {}).color);
        if (i) { ctx.fillStyle = C.line; ctx.fillRect(A.x + 12, y0 + i * ch - 1, A.w - 24, 2); }
        names.forEach((v, j) => {
          const cx = x0 + j * cw + cw / 2;
          if (i === j) { ctx.fillStyle = C.ghost; ctx.fillRect(Math.round(cx - 24), Math.round(cy - 4), 48, 8); return; }
          const c = (cells[w] || {})[v] || { w: 0, l: 0, d: 0 };
          const txt = `${c.w}-${c.l}${c.d ? '-' + c.d : ''}`;
          const col = c.w > c.l ? ((by[w] || {}).color || TH.text) : c.w < c.l ? TH.dim : C.light;
          anton(txt, cx, cy, fitAnton(txt, 76, cw - 24), col, { align: 'center' });
        });
      });
      const foot = 'EVERY PAIR FOUGHT THE SAME NUMBER OF TIMES';
      pixText(foot, A.x + A.w / 2, A.y + A.h - 70, fitScale(foot, 4, A.w - 60), C.light, 1, 'center');
      watermark(A);
    }
    function championSlide() {
      pixText(`SEASON ${SEA.n} CHAMPION`, 540, 100, 9, C.gold, 1, 'center');
      const A = { x: 40, y: 180, w: 1000, h: 760 };
      board(A);
      crown(A.x + A.w / 2, A.y + 150, 16);
      icon(champ.weapon, A.x + A.w / 2, A.y + 450, 480, 1, champ.color);
      watermark(A);
      anton(champ.displayName, 540, 1030, 110, champ.color, { align: 'center' });
      anton(record(champ), 540, 1160, 120, TH.text, { align: 'center' });
      const nxt = `SEASON ${SEA.n + 1} STARTS NOW - EVERY WEAPON BACK TO 0`;
      pixText(nxt, 540, 1286, fitScale(nxt, 5, 1000), C.light, 1, 'center');
    }
    function drawSlide(i) {
      const sc = canvas.width / 1080;
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      ctx.fillStyle = TH.bg; ctx.fillRect(0, 0, 1080, 1350);
      const s = slides[i];
      if (!s) throw new Error(`no slide ${i}`);
      if (s.kind === 'standings') {
        anton('WEAPON LEADERBOARD', 540, 72, 80, TH.text, { align: 'center' });
        pixText(lines.head, 540, 140, 5, SEA.finale ? C.gold : TH.text, 1, 'center');
        pixText(lines.explain, 540, 178, fitScale(lines.explain, 4, 1000), TH.dim, 1, 'center');
        table({ x: 40, y: 210, w: 1000, h: 1070 }, () => ({ a: 1, dx: 0, pct: 1 }), { crownDrop: SEA.finale && champ ? 1 : null });
        if (slides.length > 1) pixText('SWIPE FOR HEAD-TO-HEAD', 540, 1316, 4, TH.dim, 1, 'center');
        return;
      }
      if (s.kind === 'h2h') return h2hSlide();
      if (s.kind === 'champion') return championSlide();
      const h = s.h;
      const top = `WEAPON LEADERBOARD - ${lines.head}`;
      pixText(top, 540, 64, fitScale(top, 4, 1000), TH.dim, 1, 'center');
      pixText(h.label, 540, 140, fitScale(h.label, 9, 1000, 5), TH.text, 1, 'center');
      const A = { x: 40, y: 210, w: 1000, h: 700 };
      board(A);
      icon(h.weapon, A.x + A.w / 2, A.y + A.h / 2, 560, 1, h.color);
      watermark(A);
      anton(h.name, 540, 990, 96, h.color, { align: 'center' });
      const vs = 170, us = 76;
      const vw = antonW(h.value, vs), uw = h.unit ? antonW(h.unit, us) + 22 : 0, x0 = 540 - (vw + uw) / 2;
      anton(h.value, x0, 1132, vs, TH.text, { align: 'left' });
      if (h.unit) anton(h.unit, x0 + vw + 22, 1160, us, TH.dim, { align: 'left' });
      if (h.detail) pixText(h.detail, 540, 1276, fitScale(h.detail, 6, 1000), C.light, 1, 'center');
    }

    return { drawVideoFrame, drawReplayBanner, drawSlide, slideCount: slides.length, slides: slides.map((s) => (s.kind === 'highlight' ? s.h.key : s.kind)) };
  }

  return { createPainter, textBitmap, seasonLines };
});
