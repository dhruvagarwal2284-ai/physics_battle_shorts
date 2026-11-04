// Canvas 2D renderer. Flat, restrained, "small indie game" presentation:
//   header  SWORD [sprite] VS [sprite] BOW
//   board   flat charcoal arena, faint grid, thin border (or a dark pixel backdrop
//           when the arena sets `backdrop`, see engine/backdrops.js)
//   fighters pixel sprites + a flat HP circle (number) and a thin HP bar
//   bottom  Damage / Hits / Arrows as plain text
// Pure drawing: reads body poses and fx/game state, never mutates them, so every
// frame is a pure function of the battle state (parallel workers stay seamless).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./shapes'), require('./glyphs'), require('./arena_art'), require('./backdrops'));
  else {
    const PBS = (root.PBS = root.PBS || {});
    PBS.renderer = factory(PBS.shapes, PBS.glyphs, PBS.arenaArt, PBS.backdrops);
  }
})(typeof self !== 'undefined' ? self : this, function (S, G, ART, BD) {
  'use strict';

  const FONT = '"Anton", "Arial Narrow", Impact, sans-serif';
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const mixHex = (hex, other, k) => {
    const a = parseInt(hex.slice(1), 16), b = parseInt(other.slice(1), 16);
    const ch = (s) => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
    return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
  };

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
    // Presentation-only extras set per job by the service (never read by the simulation):
    // the defending season champion's crown.
    const presentation = scenario.presentation || {};
    const crownOn = presentation.crown && L.crown ? presentation.crown : null;
    // ...and the season this battle counts for ("S1" under the stats).
    const seasonN = Number.isInteger(presentation.season) && presentation.season > 0 && L.seasonTag ? presentation.season : null;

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
      // Board: flat fill + faint grid, or a pixel backdrop (presentation only; the simulation
      // never reads it). A per-job `presentation.backdrop` (the season-opening week, set by
      // service/season.js) overrides the arena's own one.
      const backdrop = (presentation.backdrop && BD.IDS.includes(presentation.backdrop))
        ? presentation.backdrop : (scenario.arena && scenario.arena.backdrop);
      if (backdrop) BD.paint(c, backdrop, A, P);
      else {
        c.fillStyle = TH.arena; c.fillRect(A.x, A.y, A.w, A.h);
        c.strokeStyle = TH.grid; c.lineWidth = 2;
        c.beginPath();
        for (let x = A.x + 54; x < A.x + A.w; x += 54) { c.moveTo(x, A.y); c.lineTo(x, A.y + A.h); }
        for (let y = A.y + 54; y < A.y + A.h; y += 54) { c.moveTo(A.x, y); c.lineTo(A.x + A.w, y); }
        c.stroke();
      }
      // Arena features (ramps / ledge): flat, same line colour as the border.
      c.save();
      c.beginPath(); c.rect(A.x, A.y, A.w, A.h); c.clip();
      for (const ob of st.obstacles || []) {
        // Material obstacles (new arenas only): ice, steel spikes; a pad's stone base is static,
        // its rubber mat is drawn per frame (it dips a little on a bounce, presentation only).
        if (ob.material === 'pad') { paintPadBase(c, ob); continue; }
        if (ob.material === 'ice') { paintIce(c, ob); continue; }
        if (ob.material === 'spikes') { paintSpikes(c, ob); continue; }
        c.beginPath();
        ob.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        c.closePath();
        c.fillStyle = TH.obstacle; c.fill();
        c.lineWidth = 4; c.strokeStyle = TH.border; c.stroke();
      }
      // Ceiling brackets the pendulum chains hang from.
      for (const pd of (st.hazards && st.hazards.pendulums) || []) drawBaked(c, ART.bracket, pd.pivot.x, pd.pivot.y + 1, 0);
      c.restore();
      // Header: SWORD [icon] VS [icon] BOW  (a little higher when the ability HUD needs the room)
      const H = L.header, fs = H.fontSize, icon = H.iconSize;
      const HY = H.y - (st.abil && L.abilityHud ? L.abilityHud.headerShift : 0);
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
          c.translate(x + p.w / 2, HY - 4);
          c.rotate(p.icon.iconAngle || 0);
          c.imageSmoothingEnabled = false;
          c.drawImage(img, -sp.w * k / 2, -sp.h * k / 2, sp.w * k, sp.h * k);
          c.restore();
        } else {
          const size = p.small ? fs * 0.72 : fs;
          c.font = `${size}px ${FONT}`;
          c.textAlign = 'left'; c.textBaseline = 'middle'; c.lineJoin = 'round';
          c.lineWidth = Math.round(size * 0.09); c.strokeStyle = TH.ink; c.strokeText(p.t, x, HY);
          c.fillStyle = p.col; c.fillText(p.t, x, HY);
        }
        x += p.w + p.gap;
      }
      void saved;
    })();

    // ---------- dynamic pieces ----------
    // Ability-tinted sprite variants (magic bolts, piercing arrows): same pixels,
    // outline kept, fill mixed toward the ability colour. Baked once per colour.
    const tinted = new Map();
    function tintVariant(obj, color) {
      const key = obj.name + color;
      if (!tinted.has(key)) {
        const sp = obj.sprite, cv = makeCanvas(sp.w, sp.h), c = cv.getContext('2d');
        const t = parseInt(color.slice(1), 16);
        for (let y = 0; y < sp.h; y++) for (let x = 0; x < sp.w; x++) {
          const col = sp.px[y][x];
          if (!col) continue;
          if (col === S.PIXEL_OUTLINE) { c.fillStyle = col; } else {
            const a = parseInt(col.slice(1), 16), k = 0.7;
            const ch = (s) => Math.round(((a >> s) & 255) * (1 - k) + ((t >> s) & 255) * k);
            c.fillStyle = `rgb(${ch(16)},${ch(8)},${ch(0)})`;
          }
          c.fillRect(x, y, 1, 1);
        }
        tinted.set(key, cv);
      }
      return tinted.get(key);
    }
    function drawProjectiles(filter) {
      for (const p of st.projectiles) {
        if (p.state === 'gone' || !filter(p)) continue;
        const b = p.body, o = originWorld(b), alpha = Math.max(0, Math.min(1, p.alpha));
        if (p.mods && p.mods.tint) {
          const sp = p.obj.sprite, img = tintVariant(p.obj, p.mods.tint);
          ctx.save(); ctx.globalAlpha *= alpha; ctx.translate(o.x, o.y); ctx.rotate(b.angle); ctx.imageSmoothingEnabled = false;
          ctx.drawImage(img, (-sp.ox - 0.5) * P, (-sp.oy - 0.5) * P, sp.w * P, sp.h * P);
          ctx.restore();
        } else drawSprite(p.obj, 'normal', o.x, o.y, b.angle, alpha);
      }
    }

    // ---------- arena materials and hazards (new arenas only; old arenas never reach these) ----------
    function artHash(a, b) { let h = (a * 374761393 + b * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
    // (function declarations + a lazy cache: these run inside paintStatic, before later consts exist)
    function artCache() { return artCache.m || (artCache.m = { baked: new Map(), rows: new Map() }); }
    /** Draw a pixel sprite (shapes.pixelSprite) at its origin, rotated, crisp. */
    function drawBaked(c, sp, x, y, angle, alpha = 1) {
      const bakedArt = artCache().baked;
      if (!bakedArt.has(sp)) bakedArt.set(sp, bakeSprite(sp, TH.arena).normal);
      c.save();
      c.globalAlpha *= alpha;
      c.translate(x, y); c.rotate(angle);
      c.imageSmoothingEnabled = false;
      c.drawImage(bakedArt.get(sp), (-sp.ox - 0.5) * P, (-sp.oy - 0.5) * P, sp.w * P, sp.h * P);
      c.restore();
    }
    function polyPath(c, pts, dx = 0, dy = 0) { c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x + dx, y + dy) : c.moveTo(x + dx, y + dy))); c.closePath(); }
    /**
     * Edges of an obstacle that face into the arena (midpoint inside the inner rect, so not
     * the part buried in a wall), longest first, each with its outward unit normal.
     */
    function exposedEdges(ob) {
      if (ob._edges) return ob._edges;
      const I = st.inner, inside = (x, y) => x > I.x0 + 2 && x < I.x1 - 2 && y > I.y0 + 2 && y < I.y1 - 2;
      const cx = ob.pts.reduce((s, p) => s + p[0], 0) / ob.pts.length, cy = ob.pts.reduce((s, p) => s + p[1], 0) / ob.pts.length;
      const out = [];
      ob.pts.forEach((p, i) => {
        const q = ob.pts[(i + 1) % ob.pts.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len < 1 || !inside((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)) return;
        let nx = -(q[1] - p[1]) / len, ny = (q[0] - p[0]) / len;
        if ((p[0] - cx) * nx + (p[1] - cy) * ny < 0) { nx = -nx; ny = -ny; }
        out.push({ a: p, b: q, len, nx, ny });
      });
      out.sort((e1, e2) => e2.len - e1.len);
      ob._edges = out;
      return out;
    }
    /**
     * Run `fn(R, len)` in a frame aligned with one edge: u along the edge (0..len), v = depth
     * into the obstacle (0 = surface). R(u, v, w, h, colour) fills a crisp block there.
     * The caller clips to the obstacle first, so blocks never spill outside it.
     */
    function inEdgeFrame(c, e, fn) {
      const ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]);
      c.save();
      c.translate(e.a[0], e.a[1]); c.rotate(ang);
      // local +y in world = (-sin, cos); v must point into the obstacle (against the outward normal)
      const sv = (-Math.sin(ang) * e.nx + Math.cos(ang) * e.ny) > 0 ? -1 : 1;
      fn((u, v, w, h, col) => { c.fillStyle = col; c.fillRect(u, sv > 0 ? v : -v - h, w, h); }, e.len);
      c.restore();
    }
    /**
     * Ice: a dark, slightly blue-grey block (kept dim like the stone obstacles, and well away
     * from the hammer's blue) whose exposed faces carry a pale frozen rim; a few small
     * diagonal pixel glints. Flat tones only, no gradient.
     */
    function paintIce(c, ob) {
      const I = ART.ICE;
      c.save();
      polyPath(c, ob.pts); c.clip();
      c.fillStyle = I.base; c.fillRect(A.x, A.y, A.w, A.h);
      // Frozen surface: a lighter band under every exposed face, a bright 1-px-ish rim on top.
      for (const e of exposedEdges(ob)) {
        inEdgeFrame(c, e, (R, len) => {
          R(-P, 0, len + 2 * P, 1.6 * P, I.body);
          R(-P, 0, len + 2 * P, 0.5 * P, I.rim);
        });
      }
      // Sparse glints: short diagonal streaks of 3 half-pixels, on a coarse grid (deterministic).
      const xs = ob.pts.map((p) => p[0]), ys = ob.pts.map((p) => p[1]);
      const g = 4 * P, h = P / 2;
      for (let y = Math.floor(Math.min(...ys) / g) * g; y < Math.max(...ys); y += g) {
        for (let x = Math.floor(Math.min(...xs) / g) * g; x < Math.max(...xs); x += g) {
          if (artHash(Math.round(x / g), Math.round(y / g)) > 0.22) continue;
          const gx = x + P * 1.5, gy = y + P * 1.5;
          c.fillStyle = I.glint;
          c.fillRect(gx, gy + 2 * h, h, h); c.fillRect(gx + h, gy + h, h, h); c.fillRect(gx + 2 * h, gy, h, h);
        }
      }
      c.restore();
      polyPath(c, ob.pts); c.lineWidth = 4; c.strokeStyle = I.edge; c.stroke();
    }
    /** Spikes: a row of steel pixel teeth (tips into the arena) along the strip's wall. */
    function stripFrame(ob) {
      const d = ob.def, I = st.inner, W = I.x1 - I.x0, H = I.y1 - I.y0;
      const horiz = d.wall === 'bottom' || d.wall === 'top';
      const len = (d.to - d.from) * (horiz ? W : H), mid = (d.from + d.to) / 2;
      const pos = d.wall === 'bottom' ? { x: I.x0 + W * mid, y: I.y1 } : d.wall === 'top' ? { x: I.x0 + W * mid, y: I.y0 }
        : d.wall === 'left' ? { x: I.x0, y: I.y0 + H * mid } : { x: I.x1, y: I.y0 + H * mid };
      const angle = d.wall === 'bottom' ? 0 : d.wall === 'top' ? Math.PI : d.wall === 'left' ? Math.PI / 2 : -Math.PI / 2;
      return { len, pos, angle };
    }
    function paintSpikes(c, ob) {
      const f = stripFrame(ob);
      const n = Math.max(1, Math.floor(f.len / (5 * P)));
      const spikeRows = artCache().rows;
      if (!spikeRows.has(n)) spikeRows.set(n, ART.spikeRow(n));
      // A dark steel base under the whole collider length, then the teeth.
      c.save(); c.translate(f.pos.x, f.pos.y); c.rotate(f.angle);
      c.fillStyle = S.PIXEL_OUTLINE; c.fillRect(-f.len / 2, -P - 2, f.len, P + 4);
      c.fillStyle = ART.STEEL.d; c.fillRect(-f.len / 2 + 2, -P, f.len - 4, P);
      c.restore();
      drawBaked(c, spikeRows.get(n), f.pos.x, f.pos.y, f.angle);
    }
    /**
     * Pads: the obstacle itself is plain stone (same as every other ramp / ledge); its
     * working face (longest exposed edge) carries a rubber mat on a row of steel coil
     * springs. On a bounce the mat dips a few px into the springs for ~0.14 s (stepped,
     * like sprite frames; presentation only). Muted violet: no fighter uses it.
     */
    function paintPadBase(c, ob) {
      polyPath(c, ob.pts);
      c.fillStyle = TH.obstacle; c.fill();
      c.lineWidth = 4; c.strokeStyle = TH.border; c.stroke();
    }
    function drawPads() {
      for (const ob of st.obstacles || []) {
        if (ob.material !== 'pad') continue;
        const e = exposedEdges(ob)[0];
        if (!e) continue;
        const age = fx.padFx ? fx.padFx[ob.surface.id] : undefined;
        const k = age != null && age < 0.14 ? 1 - age / 0.14 : 0;
        const dip = Math.round(k * 2) * 3; // 0 / 3 / 6 px, stepped
        const M = ART.PAD, thick = ob.def.depth != null && ob.def.depth < 3.2 * P;
        ctx.save();
        polyPath(ctx, ob.pts); ctx.clip();
        inEdgeFrame(ctx, e, (R, len) => {
          const mat = 1.3 * P, coilTop = dip + mat, coilH = 1.6 * P - dip;
          // springs between the mat and the stone (only where the obstacle is deep enough)
          if (!thick) {
            R(-P, coilTop, len + 2 * P, coilH + 0.4 * P, TH.obstacle);
            for (let u = 0.9 * P, i = 0; u < len - P; u += 2.2 * P, i++) {
              const zig = Math.max(2, Math.round(coilH / (P / 2)));
              for (let j = 0; j < zig; j++) R(u + (j % 2 ? P * 0.5 : 0), coilTop + j * (coilH / zig), P * 0.5, coilH / zig, j % 2 ? M.coilDark : M.coil);
            }
            R(-P, coilTop + coilH, len + 2 * P, 0.4 * P, S.PIXEL_OUTLINE); // spring base line
          }
          // rubber mat: outline line, mid body, lit top face, a few glints (top-left light)
          R(-P, dip - 2, len + 2 * P, mat + 4, S.PIXEL_OUTLINE);
          R(-P, dip + 1, len + 2 * P, mat - 2, M.mid);
          R(-P, dip + 1, len + 2 * P, 0.45 * P, M.top);
          for (let u = P; u < len - P; u += 4 * P) R(u, dip + 1 + 0.1 * P, 0.8 * P, 0.25 * P, M.glint);
          R(-P, dip + mat - 0.35 * P, len + 2 * P, 0.35 * P, M.dark);
        });
        ctx.restore();
      }
    }
    /** Pendulum: pixel chain links from the ceiling bracket to both log ends, then the log sprite. */
    function drawPendulums() {
      for (const pd of (st.hazards && st.hazards.pendulums) || []) {
        const b = pd.body, ca = Math.cos(b.angle), sa = Math.sin(b.angle);
        for (const ch of pd.chains) {
          const ex = b.position.x + ch.local.x * ca - ch.local.y * sa, ey = b.position.y + ch.local.x * sa + ch.local.y * ca;
          const sx = pd.pivot.x, sy = pd.pivot.y + P;
          const d = Math.hypot(ex - sx, ey - sy), n = Math.max(2, Math.floor(d / (P * 1.25)));
          for (let i = 0; i <= n; i++) {
            const x = Math.round(sx + (ex - sx) * i / n), y = Math.round(sy + (ey - sy) * i / n), s = i % 2 ? P * 0.8 : P;
            ctx.fillStyle = S.PIXEL_OUTLINE; ctx.fillRect(x - s / 2 - 2, y - s / 2 - 2, s + 4, s + 4);
            ctx.fillStyle = i % 2 ? ART.IRON.d : ART.IRON.l; ctx.fillRect(x - s / 2, y - s / 2, s, s);
          }
        }
        drawBaked(ctx, ART.log, b.position.x, b.position.y, b.angle);
      }
    }

    // Small deterministic hash for flicker (pure function of frame + cell => every render worker agrees).
    const hash = (a, b, c) => { let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

    /** Ability zones (e.g. fire): a sparse field of flickering pixel squares, fading out. */
    function drawZones() {
      const A2 = st.abil;
      if (!A2) return;
      for (const z of A2.zones) {
        if (z.done) continue;
        const V = z.inst.slot.def.visual_effect || {};
        const left = z.until - st.simTime, total = z.inst.slot.def.duration || 1;
        const fade = clamp01(left / 0.35) * clamp01((st.simTime - z.inst.t0) / 0.08 + 0.3);
        const cols = [V.color || '#ff8a3d', V.color2 || '#ffd166'];
        const step = P * 1.5, n = Math.ceil(z.r / step);
        for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
          const dx = i * step, dy = j * step, d = Math.hypot(dx, dy);
          if (d > z.r) continue;
          const f = Math.floor(st.frame / 3);
          const r0 = hash(i, j, f);
          if (r0 > 0.34 * (1 - 0.6 * d / z.r) + 0.06) continue; // denser at the centre
          const rise = ((st.frame * 2 + (i * 7 + j * 13)) % 24) * 1.6;    // embers drift up (updraft)
          ctx.globalAlpha = fade * (0.5 + 0.5 * (1 - d / z.r)) * (0.6 + 0.4 * (left / total));
          ctx.fillStyle = cols[hash(j, i, f) < 0.5 ? 0 : 1];
          ctx.fillRect(Math.round(z.x + dx - P / 2), Math.round(z.y + dy - P / 2 - rise), P, P);
        }
        ctx.globalAlpha = 1;
      }
    }

    /** Short pixel trails behind dashing fighters / magic bolts, plus tinted afterimages of a dashing fighter. */
    function drawTrails() {
      for (const t of fx.trails || []) {
        if (t.ghosts) {
          t.ghosts.forEach((g, i) => {
            const sp = g.c.obj.sprite, img = tintVariant(g.c.obj, t.color), b = g.c.body;
            // g.x/g.y is the body's centre of mass; draw the sprite at the matching origin.
            const o = originWorld(b), ox = o.x - b.position.x, oy = o.y - b.position.y;
            const da = g.a - b.angle, cs = Math.cos(da), sn = Math.sin(da);
            ctx.save(); ctx.globalAlpha = 0.16 + 0.12 * i; ctx.translate(g.x + ox * cs - oy * sn, g.y + ox * sn + oy * cs); ctx.rotate(g.a); ctx.imageSmoothingEnabled = false;
            ctx.drawImage(img, (-sp.ox - 0.5) * P, (-sp.oy - 0.5) * P, sp.w * P, sp.h * P);
            ctx.restore();
          });
        }
        const n = t.pts.length;
        for (let i = 0; i < n - 1; i++) {
          const a = t.pts[i], b = t.pts[i + 1];
          const k = (i + 1) / n, steps = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / P));
          ctx.fillStyle = t.color;
          for (let s = 0; s < steps; s++) {
            const u = s / steps, x = a.x + (b.x - a.x) * u, y = a.y + (b.y - a.y) * u;
            ctx.globalAlpha = 0.8 * k;
            const sz = Math.max(3, Math.round(P * (0.5 + 0.7 * k)));
            ctx.fillRect(Math.round(x - sz / 2), Math.round(y - sz / 2), sz, sz);
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    /** Status overlays: a pixel ring while reflecting, or while any status of an ability
     *  that asks for one (`visual_effect.overlay: "ring"`) is live (one ring per activation). */
    function drawStatuses() {
      const A2 = st.abil;
      if (!A2) return;
      const drawn = new Set();
      for (const s of A2.statuses) {
        const V = s.inst.slot.def.visual_effect || {};
        if (s.done || !(s.kind === 'reflect' || V.overlay === 'ring')) continue;
        const key = s.inst.uid + ':' + s.target.name;
        if (drawn.has(key)) continue;
        drawn.add(key);
        const h = battle.hubWorld(s.target), r = s.target.obj.hub.r + 26;
        const m = Math.round((2 * Math.PI * r) / (P * 2));
        ctx.fillStyle = V.color || '#7fe0ff';
        ctx.globalAlpha = 0.85 * clamp01((s.until - st.simTime) / 0.2);
        for (let i = 0; i < m; i++) {
          if ((i + Math.floor(st.frame / 2)) % 3 === 0) continue;
          const a = (i / m) * Math.PI * 2;
          ctx.fillRect(Math.round(h.x + Math.cos(a) * r - P / 2), Math.round(h.y + Math.sin(a) * r - P / 2), P, P);
        }
        ctx.globalAlpha = 1;
      }
    }

    function drawTags() {
      for (const tg of fx.tags || []) {
        const k = tg.age / tg.life;
        const a = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
        const s = tg.small ? 4 : 5;
        const pop = tg.age < 0.08 ? 1 : 0; // one pixel step bigger for the first few frames
        // Keep the label inside the arena: clamp sideways; if there is no room above
        // the fighter, show it below instead.
        const w = pixTextW(tg.text, s + pop);
        const x = Math.max(A.x + w / 2 + 10, Math.min(A.x + A.w - w / 2 - 10, tg.x));
        let y = tg.y;
        const c = st.combatants.find((cc) => cc.name === tg.who);
        if (c && y < A.y + 40) { const h = battle.hubWorld(c); y = h.y + c.obj.hub.r + 90 + (tg.y - (h.y - c.obj.hub.r - 120)) * -1; }
        pixText(tg.text, x, y, s + pop, tg.color, a, 'center');
        if (tg.sub) pixText(tg.sub, x, y + (s + pop) * 11, 4, tg.missed ? TH.dim : tg.sub.startsWith('-') ? TH.hurt : TH.text, a, 'center');
      }
    }

    // ---------- pixel UI (bitmap font + authored icons, same pixel language as the sprites) ----------
    const pixCache = new Map();
    /** Bake a glyph bitmap (values '#'/letters, 'o' outline) to a 1px-per-pixel canvas. */
    function bakeBitmap(bm, colors) {
      const cv = makeCanvas(bm[0].length, bm.length), c = cv.getContext('2d');
      for (let y = 0; y < bm.length; y++) for (let x = 0; x < bm[y].length; x++) {
        const v = bm[y][x];
        if (!v || v === '.') continue;
        c.fillStyle = v === 'o' ? S.PIXEL_OUTLINE : (colors[v] || colors['#']);
        c.fillRect(x, y, 1, 1);
      }
      return cv;
    }
    function textImg(str, color) {
      const key = 't' + str + color;
      if (!pixCache.has(key)) pixCache.set(key, bakeBitmap(G.textBitmap(str), { '#': color }));
      return pixCache.get(key);
    }
    function iconImg(name, V, dimmed) {
      const key = 'i' + name + (V.color || '') + (V.color2 || '') + (dimmed ? 'd' : '');
      if (!pixCache.has(key)) {
        const a = V.color || '#f2f2f0', b = V.color2 || '#f2f2f0';
        const cols = dimmed ? { a: mixHex(a, TH.arena, 0.4), b: mixHex(b, TH.arena, 0.4), w: mixHex('#f2f2f0', TH.arena, 0.4) } : { a, b, w: '#f2f2f0' };
        pixCache.set(key, bakeBitmap(G.iconBitmap(name), cols));
      }
      return pixCache.get(key);
    }
    /** Pixel text at `s` screen px per font pixel. align: left | center | right. Returns width. */
    function pixText(str, x, y, s, color, alpha = 1, align = 'left') {
      const img = textImg(str, color), w = img.width * s, h = img.height * s;
      const x0 = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x);
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x0, Math.round(y - h / 2), w, h);
      ctx.restore();
      return w;
    }
    const pixTextW = (str, s) => G.textWidth(str) * s;

    // ---------- ability HUD ----------
    const AB = st.abil;
    const HUD = L.abilityHud;
    const slotsOf = (c) => (AB ? AB.slots.filter((s) => s.owner === c) : []);
    const uiOf = (d) => Object.assign({ short: d.display_name.toUpperCase().slice(0, 10), icon: 'burst', telegraph: 'none' }, d.ui || {});
    const readyColor = '#f2f2f0';

    /**
     * One compact row per ability, above the arena on the owner's side:
     *   [icon] NAME  ▮▮▮▮▮▯▯▯   (cooldown meter, fills with the real cooldown)
     *   [icon] NAME  READY       (blinks briefly when it becomes ready)
     * State comes from the engine slot (s.state / s.progress); the pulse ages come
     * from ABILITY_READY / ABILITY_TRIGGERED events (fx.slotFx).
     */
    function drawAbilityRow(s, side, y, alpha) {
      const d = s.def, U = uiOf(d), V = d.visual_effect || {}, P4 = HUD.scale;
      const ev = (fx.slotFx || {})[`${s.owner.name}:${s.id}`] || { ready: 9, fired: 9, miss: 9 };
      const state = s.state;
      const locked = state === 'LOCKED';
      const charging = state === 'CHARGING' || state === 'COOLDOWN';
      const col = V.color || '#f2f2f0';
      const icon = iconImg(U.icon, V, locked || charging);
      const iw = icon.width * P4, ih = icon.height * P4;
      const name = U.short + (s.charges != null ? ` ×${s.charges}` : '');
      const nameCol = locked ? TH.dim : charging ? mixHex(col, TH.dim, 0.35) : col;
      const nameW = pixTextW(name, P4);
      const mW = HUD.segs * (HUD.segW + HUD.segGap) - HUD.segGap;
      const gap = 12, total = iw + gap + nameW + gap + mW;
      const x0 = side === 'left' ? A.x : A.x + A.w - total;
      // Ready pulse: the row's icon steps up one pixel size for ~0.45 s after ABILITY_READY.
      const pulse = ev.ready < 0.45 && Math.floor(ev.ready / 0.075) % 2 === 0;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.imageSmoothingEnabled = false;
      const ps = pulse ? P4 + 1 : P4, pw = icon.width * ps, ph = icon.height * ps;
      ctx.drawImage(icon, Math.round(x0 + iw / 2 - pw / 2), Math.round(y - ph / 2), pw, ph);
      ctx.restore();
      pixText(name, x0 + iw + gap, y, P4, nameCol, alpha);
      // Meter / READY / active.
      const mx = x0 + iw + gap + nameW + gap, my = Math.round(y - HUD.segH / 2);
      ctx.save(); ctx.globalAlpha *= alpha;
      if (state === 'READY' || state === 'WINDUP') {
        // READY blinks a few times right after the ABILITY_READY event (full meter in the off phase).
        const blink = ev.ready < 0.6 ? Math.floor(ev.ready / 0.1) % 2 === 0 : true;
        if (blink) pixText('READY', mx, y, P4, state === 'WINDUP' ? '#ffffff' : readyColor, alpha);
        else drawMeter(mx, my, 1, col, true);
      } else if (state === 'ACTIVE' || state === 'EXPIRED') {
        // Just fired: meter empty, restarting from the real cooldown; the icon/name stay lit briefly.
        drawMeter(mx, my, s.progress, col, true);
      } else {
        drawMeter(mx, my, locked ? 0 : s.progress, col, false);
      }
      ctx.restore();
      return total;
    }
    function drawMeter(x, y, prog, col, justFired) {
      const n = HUD.segs, full = Math.floor(prog * n + 1e-9), part = prog * n - full;
      for (let i = 0; i < n; i++) {
        const sx = Math.round(x + i * (HUD.segW + HUD.segGap));
        ctx.fillStyle = S.PIXEL_OUTLINE; ctx.fillRect(sx - 2, y - 2, HUD.segW + 4, HUD.segH + 4);
        ctx.fillStyle = '#3a3d45'; ctx.fillRect(sx, y, HUD.segW, HUD.segH);
        if (i < full) { ctx.fillStyle = justFired ? mixHex(col, '#ffffff', 0.3) : col; ctx.fillRect(sx, y, HUD.segW, HUD.segH); }
        else if (i === full && part > 0) { ctx.fillStyle = col; const h = Math.round(HUD.segH * part); ctx.fillRect(sx, y + HUD.segH - h, HUD.segW, h); }
      }
    }
    /** Persistent rows above the arena, one side per fighter; they appear at FIGHT! (after the loadout card). */
    function drawAbilityHud() {
      if (!AB) return;
      const cdS = st.countdown && st.countdown.stages;
      const showF = cdS && cdS.length ? cdS[cdS.length - 1].frame : 0;
      for (const [side, c] of [['left', left], ['right', right]]) {
        const list = slotsOf(c);
        list.forEach((s, i) => {
          const y = A.y - HUD.bottomGap - HUD.rowH / 2 - (list.length - 1 - i) * (HUD.rowH + HUD.rowGap);
          const a = clamp01((st.frame - showF - 4 * i) / 8);
          if (a > 0) drawAbilityRow(s, side, y, a);
        });
      }
    }

    /** Short telegraph while an ability winds up (engine WINDUP state), chosen by the registry's ui.telegraph. */
    function drawTelegraphs() {
      if (!AB) return;
      for (const s of AB.slots) {
        if (s.state !== 'WINDUP') continue;
        const U = uiOf(s.def), V = s.def.visual_effect || {}, k = s.activeFrac, col = V.color || '#f2f2f0', col2 = V.color2 || col;
        const c = s.owner, o = AB.originOf(s), h = battle.hubWorld(c);
        const px = (x, y, cc, sz = P) => { ctx.fillStyle = cc; ctx.fillRect(Math.round(x - sz / 2), Math.round(y - sz / 2), sz, sz); };
        ctx.save();
        if (U.telegraph === 'gather') {
          // Two rings of pixels converge on the origin (e.g. flame gathering on the blade),
          // plus a flicker at the centre that grows as the wind-up completes.
          for (let ring = 0; ring < 2; ring++) {
            for (let i = 0; i < 10; i++) {
              const a = (i / 10) * Math.PI * 2 + ring * 0.31 + k * 1.2, r = (150 - ring * 50) * (1 - k) + 16;
              ctx.globalAlpha = 0.55 + 0.45 * k; px(o.x + Math.cos(a) * r, o.y + Math.sin(a) * r, (i + ring) % 2 ? col : col2);
            }
          }
          const core = Math.round(P * (0.6 + 0.8 * k));
          ctx.globalAlpha = 0.6 + 0.4 * k; px(o.x, o.y, (st.frame >> 1) % 2 ? col2 : '#ffffff', core);
        } else if (U.telegraph === 'aim') {
          // A dotted line of outlined pixels toward the enemy (where the dash will go), growing out.
          const e = battle.hubWorld(c.enemy), dx = e.x - h.x, dy = e.y - h.y, d = Math.hypot(dx, dy) || 1;
          const n = 7, shown = Math.min(n, 1 + Math.floor(k * n));
          for (let i = 1; i <= shown; i++) {
            const x = h.x + (dx / d) * (c.obj.hub.r + 20 + i * 38), y = h.y + (dy / d) * (c.obj.hub.r + 20 + i * 38);
            ctx.globalAlpha = 1 - (i - 1) * 0.08;
            px(x, y, S.PIXEL_OUTLINE, Math.round(P * 1.3) + 6); px(x, y, i === shown ? '#ffffff' : col, Math.round(P * 1.3));
          }
        } else if (U.telegraph === 'charge') {
          // Three outlined pixels light up one by one in front of the fighter along the aim
          // (e.g. the bow's shot line), and its sprite flickers in the ability colour.
          const e = battle.hubWorld(c.enemy), dx = e.x - o.x, dy = e.y - o.y, d = Math.hypot(dx, dy) || 1;
          const lit = Math.min(3, 1 + Math.floor(k * 3));
          for (let i = 0; i < lit; i++) {
            const r = c.obj.hub.r + 40 + i * P * 2.6, x = o.x + (dx / d) * r, y = o.y + (dy / d) * r;
            ctx.globalAlpha = 1; px(x, y, S.PIXEL_OUTLINE, Math.round(P * 1.4) + 6); px(x, y, i === lit - 1 ? '#ffffff' : col, Math.round(P * 1.4));
          }
          // (the fighter's colour flicker is drawn with the sprite, under its HP circle: drawFighter)
        } else if (U.telegraph === 'shake') {
          for (let i = -3; i <= 3; i++) { ctx.globalAlpha = 0.8; px(o.x + i * P * 1.4, o.y + ((st.frame + i) % 2 ? -3 : 3), col2); }
        } else if (U.telegraph === 'ring') {
          const r = c.obj.hub.r + 26, m = 16;
          for (let i = 0; i < m; i++) { if (i / m > k) break; const a = (i / m) * Math.PI * 2; ctx.globalAlpha = 0.8; px(h.x + Math.cos(a) * r, h.y + Math.sin(a) * r, col); }
        }
        ctx.restore();
      }
    }

    /** 3 / 2 / 1 / FIGHT! : centred in the upper arena, pixel font, a one-step "pop" in, quick fade out. */
    function drawCountdown() {
      const cd = fx.countdown;
      if (!cd) return;
      const C = L.countdown, final = cd.final;
      const fade = final ? clamp01(1 - (cd.age - cd.life) / 0.35) : clamp01((cd.life - cd.age) / 0.12);
      const s = (final ? C.finalScale : C.scale) + (cd.age < 0.06 ? 2 : 0);
      pixText(cd.label, L.width / 2, A.y + A.h * C.y, s, final ? TH.hurt : TH.text, fade, 'center');
    }

    /** Cold open only: "WHO WINS?" over the upper arena while the fight starts, then fades. */
    function drawHook() {
      const H = L.hook;
      if (!H || !st.countdown || !st.countdown.cold || st.time >= H.until) return;
      const a = clamp01((H.until - st.time) / H.fade);
      pixText(H.text, L.width / 2, A.y + A.h * H.y, H.scale, TH.text, a, 'center');
    }

    /**
     * Pre-fight loadout: each fighter's name and its abilities (icon + registered
     * display name), two columns, in the empty lower arena. Shown from the start of
     * the countdown lead-in until FIGHT!, then the compact HUD rows take over.
     */
    function drawLoadout() {
      if (!AB || !st.countdown || !st.countdown.stages.length) return;
      const O = L.loadout, cdS = st.countdown.stages, fightF = cdS[cdS.length - 1].frame;
      const t = st.frame;
      const inA = clamp01((t - 12) / 8), out = clamp01((fightF + 10 - t) / 12);
      const a = Math.min(inA, out);
      if (a <= 0) return;
      const cols = [left, right].map((c) => ({ c, list: slotsOf(c) }));
      const colW = (A.w - O.colGap) / 2;
      const y0 = A.y + A.h * O.y - ((Math.max(...cols.map((x) => x.list.length)) + 1) * O.rowH) / 2;
      cols.forEach(({ c, list }, ci) => {
        const cx = A.x + (ci === 0 ? colW / 2 : colW + O.colGap + colW / 2);
        pixText(c.displayName, cx, y0, O.titleScale, c.color, a, 'center');
        if (!list.length) { pixText('NO ABILITIES', cx, y0 + O.rowH * 1.1, O.scale, TH.dim, a, 'center'); return; }
        list.forEach((s, i) => {
          const U = uiOf(s.def), V = s.def.visual_effect || {};
          const nm = s.def.display_name.toUpperCase(), icon = iconImg(U.icon, V, false);
          const iw = icon.width * O.scale, w = iw + 12 + pixTextW(nm, O.scale);
          const x = cx - w / 2, y = y0 + O.rowH * (i + 1.15);
          // Rows slide in one step (one sprite pixel) as they appear, staggered.
          const ra = Math.min(a, clamp01((t - 16 - 8 * i) / 8));
          ctx.save(); ctx.globalAlpha *= ra; ctx.imageSmoothingEnabled = false;
          ctx.drawImage(icon, Math.round(x), Math.round(y - icon.height * O.scale / 2), iw, icon.height * O.scale);
          ctx.restore();
          pixText(nm, x + iw + 12, y, O.scale, V.color || TH.text, ra);
        });
      });
      pixText('VS', L.width / 2, y0, O.titleScale, TH.text, a, 'center');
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
      // Wind-up flicker: the fighter's sprite pulses in the ability colour while a
      // 'charge' telegraph is winding up (engine WINDUP state).
      if (AB && c.alive && (st.frame >> 2) % 2 === 0) {
        const s = AB.slots.find((x) => x.owner === c && x.state === 'WINDUP' && uiOf(x.def).telegraph === 'charge');
        if (s) {
          const sp = c.obj.sprite;
          ctx.save();
          ctx.globalAlpha = 0.7; ctx.translate(o.x, o.y); ctx.rotate(b.angle); ctx.imageSmoothingEnabled = false;
          ctx.drawImage(tintVariant(c.obj, (s.def.visual_effect || {}).color || '#f2f2f0'), (-sp.ox - 0.5) * P, (-sp.oy - 0.5) * P, sp.w * P, sp.h * P);
          ctx.restore();
        }
      }
    }

    /** Channel credit: dim pixel handle in the arena's top-right corner, under everything that moves. */
    function drawWatermark() {
      const W = L.watermark;
      if (!W || !W.text) return;
      pixText(W.text, A.x + A.w - W.pad, A.y + W.pad + (G.FONT_H + 2) * W.scale / 2, W.scale, TH.text, W.alpha, 'right');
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
      // Defending season champion: a pixel crown above the bar (presentation only).
      if (crownOn === c.name) {
        const CR = L.crown, img = iconImg('crown', { color: CR.color, color2: CR.color2 });
        const w = img.width * CR.scale, hh = img.height * CR.scale;
        ctx.save(); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, Math.round(h.x - w / 2), by - 3 - CR.gap - hh, w, hh);
        ctx.restore();
      }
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
        // Keep the whole label inside the arena (a long "SPIKES -4" next to a side wall
        // would otherwise be cut off by the border). Presentation only.
        const hw = (textWidth(pp.text, pp.size) * s) / 2 + 10;
        const px = Math.min(A.x + A.w - hw, Math.max(A.x + hw, pp.x));
        ctx.translate(px, pp.y); ctx.scale(s, s);
        if (pp.crit) text('CRIT!', 0, -pp.size * 0.72, Math.round(pp.size * 0.5), TH.hurt);
        text(pp.text, 0, 0, pp.size, pp.color || (pp.big ? TH.hurt : pp.glance ? TH.dim : TH.text), { stroke: Math.round(pp.size * 0.14) });
        ctx.restore();
      }
    }

    /**
     * Bottom stats, per side in the fighter's colour:
     *   Damage: N   total damage this fighter has dealt so far (fx.dmg, summed from the
     *               real damage events); every event pops a "+N" (exact amount) from it
     *   DMG ~X      small, dim reference: the weapon's nominal hit right now =
     *               registered base damage x current fight heat (the engine's
     *               c.currentPower). "~" because every real hit is scaled by the
     *               physics (impact speed, mass, angle), so hits vary around it.
     *   extra stat  from data/objects.json if the fighter has one (bow: "Arrows: N",
     *               arrows fired so far)
     */
    function drawStats() {
      const y = L.stats.y, fs = L.stats.fontSize, fs2 = L.stats.subFontSize || Math.round(fs * 0.8);
      for (const [c, side] of [[left, 'left'], [right, 'right']]) {
        const total = (fx.dmg && fx.dmg[c.name]) || 0;
        const label = 'Damage: ', num = String(total);
        const edge = side === 'left' ? A.x : A.x + A.w;
        // Tiny bump of the counter itself when it changes (6 %, ~0.1 s).
        const bump = fx.dmgBump && fx.dmgBump[c.name] < 0.1 ? 1.06 : 1;
        ctx.save();
        ctx.translate(edge, y); ctx.scale(bump, bump);
        text(label + num, 0, 0, fs, c.color, { align: side });
        ctx.restore();
        const numX = side === 'left' ? edge + textWidth(label, fs) + textWidth(num, fs) / 2 : edge - textWidth(num, fs) / 2;
        // Popups that are alive at the same time sit side by side (newest furthest toward
        // the middle), spaced by their real pixel widths, so rapid hits never overlap.
        let cursor = 0;
        for (const pp of (fx.dmgPops || [])) {
          if (pp.who !== c.name) continue;
          const k = pp.age / pp.life;
          const a = k < 0.55 ? 1 : 1 - (k - 0.55) / 0.45;
          const rise = 18 * Math.min(1, pp.age / 0.35);
          const dir = side === 'left' ? 1 : -1;
          const s = pp.age < 0.07 ? 6 : 5, str = `+${pp.amount}`, w = pixTextW(str, 5);
          const px = numX + dir * (cursor + (cursor ? w / 2 : 0)), py = y - fs * 0.5 - 24 - rise;
          cursor += (cursor ? w : w / 2) + 14;
          pixText(str, px, py, s, c.color, a, 'center');
        }
        let ly = y + L.stats.nominalGap;
        pixText(`DMG ~${Math.round(c.currentPower)}`, edge, ly, L.stats.nominalScale, mixHex(c.color, TH.dim, 0.45), 1, side);
        ly += L.stats.subGap;
        if (c.def.stat) text(`${c.def.stat.label}: ${Math.round(c[c.def.stat.key])}`, edge, ly, fs2, c.color, { align: side });
      }
    }

    /** Season tag: dim pixel "SEASON <n>" in the arena's top-left corner (mirrors the watermark). */
    function drawSeasonTag() {
      if (!seasonN) return;
      const T = L.seasonTag;
      pixText(T.format.replace('{n}', String(seasonN)), A.x + T.pad, A.y + T.pad + (G.FONT_H + 2) * T.scale / 2, T.scale, TH.text, T.alpha, 'left');
    }

    function drawResult() {
      const b = fx.banner;
      if (!b) return;
      const age = st.time - b.t0 - 0.9; // after the K.O. / TIME! call
      if (age <= 0) return;
      const a = clamp01(age / 0.25);
      const w = st.winner;
      const cy = A.y + A.h * 0.36;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = 'rgba(14,15,18,0.88)';
      ctx.fillRect(A.x, cy - 150, A.w, AB ? 380 : 330);
      text(w ? `${w.displayName} WINS` : 'DRAW', L.width / 2, cy - 60, 124, w ? w.color : TH.text);
      if (w) {
        // A time-out says so: both fighters are still standing, so the card explains the win.
        const rows = st.decision === 'time'
          ? [['TIME UP', 'WON ON HP'], ['HP LEFT', Math.max(0, Math.ceil(w.hp))], ['DAMAGE DEALT', w.damageDealt]]
          : [['HP LEFT', Math.max(0, Math.ceil(w.hp))], ['HITS', w.hitsLanded], ['DAMAGE DEALT', w.damageDealt]];
        // One extra line when abilities were in play: how many times the winner used them (from the engine counters).
        if (AB) { const used = slotsOf(w).reduce((n, s) => n + s.stats.triggered, 0); rows.push(['ABILITIES USED', used]); }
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
      drawWatermark();
      drawSeasonTag();
      if (st.hazards) drawPads();
      drawProjectiles((p) => p.state === 'stuck' || p.state === 'loose');
      drawProjectiles((p) => p.state === 'embedded');
      if (st.hazards) drawPendulums();
      drawZones();
      drawTrails();
      const order = st.loser ? [st.loser, st.winner] : [left, right];
      for (const c of order) drawFighter(c);
      drawProjectiles((p) => p.state === 'flying');
      drawStatuses();
      for (const c of order) drawHp(c);
      drawTelegraphs();
      drawEffects();
      drawTags();
      drawPopups();
      ctx.restore();
      ctx.lineWidth = A.border; ctx.strokeStyle = TH.border;
      ctx.strokeRect(A.x, A.y, A.w, A.h);
      drawAbilityHud();
      drawLoadout();
      drawCountdown();
      drawHook();
      drawResult();
      drawStats();
    }

    return { render };
  }

  return { createRenderer };
});
