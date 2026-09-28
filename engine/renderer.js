// Canvas 2D renderer. Flat, restrained, "small indie game" presentation:
//   header  SWORD [sprite] VS [sprite] BOW
//   board   flat charcoal arena, faint grid, thin border
//   fighters pixel sprites + a flat HP circle (number) and a thin HP bar
//   bottom  Damage / Hits / Arrows as plain text
// Pure drawing: reads body poses and fx/game state, never mutates them, so every
// frame is a pure function of the battle state (parallel workers stay seamless).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./shapes'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.renderer = factory(PBS.shapes);
  }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const FONT = '"Anton", "Arial Narrow", Impact, sans-serif';
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }

  /** Bake a sprite at 1 canvas px per sprite pixel, in three variants. */
  function bakeSprite(sp, mixWith) {
    const variant = (fn) => {
      const cv = makeCanvas(sp.w, sp.h), c = cv.getContext('2d');
      for (let y = 0; y < sp.h; y++) for (let x = 0; x < sp.w; x++) {
        const col = sp.px[y][x];
        if (!col) continue;
        c.fillStyle = fn(col); c.fillRect(x, y, 1, 1);
      }
      return cv;
    };
    const mix = (hex, other, k) => {
      const a = parseInt(hex.slice(1), 16), b = parseInt(other.slice(1), 16);
      const ch = (s) => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
      return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
    };
    return {
      normal: variant((c) => c),
      white: variant((c) => (c === S.PIXEL_OUTLINE ? c : '#ffffff')),
      dim: variant((c) => mix(c, mixWith, 0.55)),
    };
  }

  function createRenderer(canvas, battle, opts) {
    const { layout, objects, scenario } = opts;
    const ctx = canvas.getContext('2d');
    const L = layout, TH = L.theme, A = L.arena, P = S.PIX;
    const scale = canvas.width / L.width;
    const st = battle.state;
    const fx = st.fx;
    const [left, right] = st.combatants;
    const projObj = scenario.projectile ? objects[scenario.projectile] : null;

    const baked = new Map();
    const spriteOf = (obj) => {
      if (!baked.has(obj.name)) baked.set(obj.name, bakeSprite(obj.sprite, TH.arena));
      return baked.get(obj.name);
    };

    // ---------- helpers ----------
    function text(str, x, y, size, fill, o = {}) {
      ctx.font = `${size}px ${FONT}`;
      ctx.textAlign = o.align || 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const sw = o.stroke != null ? o.stroke : Math.max(3, Math.round(size * 0.09));
      if (sw > 0) { ctx.lineWidth = sw; ctx.strokeStyle = TH.ink; ctx.strokeText(str, x, y); }
      ctx.fillStyle = fill;
      ctx.fillText(str, x, y);
    }
    const textWidth = (str, size) => { ctx.font = `${size}px ${FONT}`; return ctx.measureText(str).width; };

    /** Draw a baked sprite in the body's local frame (origin = geometry origin). */
    function drawSprite(obj, variant, x, y, angle, alpha = 1, pxScale = P) {
      const sp = obj.sprite, img = spriteOf(obj)[variant];
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, (-sp.ox - 0.5) * pxScale, (-sp.oy - 0.5) * pxScale, sp.w * pxScale, sp.h * pxScale);
      ctx.restore();
    }
    function originWorld(body) {
      const o = body.plugin.origin, a = body.angle;
      return { x: body.position.x + o.x * Math.cos(a) - o.y * Math.sin(a), y: body.position.y + o.x * Math.sin(a) + o.y * Math.cos(a) };
    }

    // ---------- static layer: page, header, board (cached) ----------
    const staticLayer = makeCanvas(canvas.width, canvas.height);
    (function paintStatic() {
      const c = staticLayer.getContext('2d');
      const saved = ctx;
      c.setTransform(scale, 0, 0, scale, 0, 0);
      c.fillStyle = TH.bg; c.fillRect(0, 0, L.width, L.height);
      // Board.
      c.fillStyle = TH.arena; c.fillRect(A.x, A.y, A.w, A.h);
      c.strokeStyle = TH.grid; c.lineWidth = 2;
      c.beginPath();
      for (let x = A.x + 54; x < A.x + A.w; x += 54) { c.moveTo(x, A.y); c.lineTo(x, A.y + A.h); }
      for (let y = A.y + 54; y < A.y + A.h; y += 54) { c.moveTo(A.x, y); c.lineTo(A.x + A.w, y); }
      c.stroke();
      // Arena features (ramps / ledge): flat, same line colour as the border.
      c.save();
      c.beginPath(); c.rect(A.x, A.y, A.w, A.h); c.clip();
      for (const ob of st.obstacles || []) {
        c.beginPath();
        ob.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        c.closePath();
        c.fillStyle = TH.obstacle; c.fill();
        c.lineWidth = 4; c.strokeStyle = TH.border; c.stroke();
      }
      c.restore();
      // Header: SWORD [icon] VS [icon] BOW
      const H = L.header, fs = H.fontSize, icon = H.iconSize;
      const parts = [
        { t: left.displayName, col: left.color, gap: 18 },
        { icon: left.obj, gap: 34 },
        { t: 'VS', col: TH.text, gap: 34, small: true },
        { icon: right.obj, gap: 18 },
        { t: right.displayName, col: right.color, gap: 0 },
      ];
      const tw = (s, size) => { c.font = `${size}px ${FONT}`; return c.measureText(s).width; };
      for (const p of parts) p.w = p.icon ? icon : tw(p.t, p.small ? fs * 0.72 : fs);
      const total = parts.reduce((s, p) => s + p.w + p.gap, 0);
      let x = L.width / 2 - total / 2;
      for (const p of parts) {
        if (p.icon) {
          const sp = p.icon.sprite;
          const span = Math.max(sp.w, sp.h) * 0.8;
          const k = Math.max(2, Math.floor(icon / span));
          const img = spriteOf(p.icon).normal;
          c.save();
          c.translate(x + p.w / 2, H.y - 4);
          c.rotate(p.icon.iconAngle || 0);
          c.imageSmoothingEnabled = false;
          c.drawImage(img, -sp.w * k / 2, -sp.h * k / 2, sp.w * k, sp.h * k);
          c.restore();
        } else {
          const size = p.small ? fs * 0.72 : fs;
          c.font = `${size}px ${FONT}`;
          c.textAlign = 'left'; c.textBaseline = 'middle'; c.lineJoin = 'round';
          c.lineWidth = Math.round(size * 0.09); c.strokeStyle = TH.ink; c.strokeText(p.t, x, H.y);
          c.fillStyle = p.col; c.fillText(p.t, x, H.y);
        }
        x += p.w + p.gap;
      }
      void saved;
    })();

    // ---------- dynamic pieces ----------
    function drawProjectiles(filter) {
      for (const p of st.projectiles) {
        if (p.state === 'gone' || !filter(p)) continue;
        const b = p.body, o = originWorld(b);
        drawSprite(p.obj, 'normal', o.x, o.y, b.angle, Math.max(0, Math.min(1, p.alpha)));
      }
    }

    function drawFighter(c) {
      const b = c.body, o = originWorld(b), hud = fx.hud[c.name];
      const variant = !c.alive ? 'dim' : hud.flash > 0.45 ? 'white' : 'normal';
      // Arrow resting on the string while the bow is drawn.
      if (c.def.weapon.type === 'ranged' && projObj && c.alive && c.drawPull > 0.4 && st.phase === 'fight') {
        const lx = c.obj.muzzle.x - projObj.geometry.tip + 4;
        drawSprite(projObj, 'normal', o.x + Math.cos(b.angle) * lx, o.y + Math.sin(b.angle) * lx, b.angle);
      }
      drawSprite(c.obj, variant, o.x, o.y, b.angle);
    }

    function drawHp(c) {
      const h = battle.hubWorld(c), hud = fx.hud[c.name];
      const r = c.obj.hub.r;
      const col = c.alive ? c.color : '#6b6f78';
      ctx.beginPath(); ctx.arc(h.x, h.y, r, 0, Math.PI * 2);
      ctx.fillStyle = hud.flash > 0.45 ? '#ffffff' : col; ctx.fill();
      ctx.lineWidth = 5; ctx.strokeStyle = TH.ink; ctx.stroke();
      const hp = Math.max(0, Math.ceil(c.hp));
      ctx.font = `${hp >= 100 ? 44 : 54}px ${FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = TH.ink; ctx.fillText(String(hp), h.x, h.y + 3);
      // Thin bar above the circle.
      const bw = 84, bh = 10, bx = Math.round(h.x - bw / 2), by = Math.round(h.y - r - 22);
      ctx.fillStyle = TH.ink; ctx.fillRect(bx - 3, by - 3, bw + 6, bh + 6);
      ctx.fillStyle = '#3a3d45'; ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = col; ctx.fillRect(bx, by, Math.round(bw * clamp01(hud.bar / c.maxHp)), bh);
    }

    function drawEffects() {
      for (const f of fx.flashes) {
        const k = f.age / f.life, s = P * (1 - 0.3 * k);
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(f.x - s, f.y - s, s * 2, s * 2);
        for (let i = 1; i <= f.size; i++) {
          const d = s + i * P * 0.9;
          ctx.fillRect(f.x - s / 2 + d, f.y - s / 2, s, s); ctx.fillRect(f.x - s / 2 - d, f.y - s / 2, s, s);
          ctx.fillRect(f.x - s / 2, f.y - s / 2 + d, s, s); ctx.fillRect(f.x - s / 2, f.y - s / 2 - d, s, s);
        }
      }
      for (const pt of fx.particles) {
        const k = pt.age / pt.life;
        ctx.globalAlpha = k < 0.7 ? 1 : (1 - k) / 0.3;
        ctx.fillStyle = pt.color;
        ctx.fillRect(Math.round(pt.x - P / 2), Math.round(pt.y - P / 2), P, P);
      }
      ctx.globalAlpha = 1;
    }

    function drawPopups() {
      for (const pp of fx.popups) {
        const k = pp.age / pp.life;
        ctx.save();
        ctx.globalAlpha = k < 0.55 ? 1 : 1 - (k - 0.55) / 0.45;
        const s = pp.age < 0.06 ? 1.15 : 1;
        ctx.translate(pp.x, pp.y); ctx.scale(s, s);
        if (pp.crit) text('CRIT!', 0, -pp.size * 0.72, Math.round(pp.size * 0.5), TH.hurt);
        text(pp.text, 0, 0, pp.size, pp.big ? TH.hurt : pp.glance ? TH.dim : TH.text, { stroke: Math.round(pp.size * 0.14) });
        ctx.restore();
      }
    }

    function drawStats() {
      const y = L.stats.y, fs = L.stats.fontSize;
      text(`${left.def.stat.label}: ${Math.round(left[left.def.stat.key])}`, A.x, y, fs, left.color, { align: 'left' });
      text(`${right.def.stat.label}: ${Math.round(right[right.def.stat.key])}`, A.x + A.w, y, fs, right.color, { align: 'right' });
    }

    function drawResult() {
      const b = fx.banner;
      if (!b) return;
      const age = st.time - b.t0 - (b.kind === 'ko' ? 0.9 : 0.4);
      if (age <= 0) return;
      const a = clamp01(age / 0.25);
      const w = st.winner;
      const cy = A.y + A.h * 0.36;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = 'rgba(14,15,18,0.88)';
      ctx.fillRect(A.x, cy - 150, A.w, 330);
      text(w ? `${w.displayName} WINS` : 'DRAW', L.width / 2, cy - 60, 124, w ? w.color : TH.text);
      if (w) {
        const rows = [['HP LEFT', Math.max(0, Math.ceil(w.hp))], ['HITS', w.hitsLanded], ['DAMAGE DEALT', w.damageDealt]];
        rows.forEach(([k, v], i) => {
          const ry = cy + 48 + i * 50;
          text(k, L.width / 2 - 20, ry, 42, TH.dim, { align: 'right', stroke: 0 });
          text(String(v), L.width / 2 + 20, ry, 42, TH.text, { align: 'left', stroke: 0 });
        });
      }
      ctx.restore();
    }

    // ---------- frame ----------
    function render() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(staticLayer, 0, 0);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      // Board contents (tiny shake on heavy hits only).
      const sh = fx.shake * fx.shake * 6;
      ctx.save();
      ctx.beginPath(); ctx.rect(A.x, A.y, A.w, A.h); ctx.clip();
      if (sh > 0.05) ctx.translate(Math.round(Math.sin(st.frame * 2.3) * sh), Math.round(Math.cos(st.frame * 3.1) * sh));
      drawProjectiles((p) => p.state === 'stuck' || p.state === 'loose');
      drawProjectiles((p) => p.state === 'embedded');
      const order = st.loser ? [st.loser, st.winner] : [left, right];
      for (const c of order) drawFighter(c);
      drawProjectiles((p) => p.state === 'flying');
      for (const c of order) drawHp(c);
      drawEffects();
      drawPopups();
      ctx.restore();
      ctx.lineWidth = A.border; ctx.strokeStyle = TH.border;
      ctx.strokeRect(A.x, A.y, A.w, A.h);
      drawResult();
      drawStats();
    }

    return { render };
  }

  return { createRenderer };
});
