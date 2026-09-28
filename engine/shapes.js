// Shared helpers for object definitions (geometry + drawing). UMD.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).shapes = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OUTLINE = '#0c0d11';

  // Global draw mode used by the renderer to re-use sprite drawing code for
  //   * silhouettes (drop shadows, motion ghosts): mode.solid = 'rgba(...)'
  //   * hit flashes / defeat grey-out:           mode.tint  = 'rgba(...)'
  const mode = { solid: null, tint: null };

  /** Area centroid of a simple polygon given as [[x,y],...]. */
  function centroid(pts) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      const c = x0 * y1 - x1 * y0;
      a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    a *= 0.5;
    return [cx / (6 * a), cy / (6 * a)];
  }

  /**
   * Convex polygon part whose local vertices are given relative to the object's
   * geometry origin, placed with that origin at world (ox, oy).
   */
  function polyPart(Matter, ox, oy, pts, opts) {
    const [cx, cy] = centroid(pts);
    return Matter.Body.create(Object.assign({
      position: { x: ox + cx, y: oy + cy },
      vertices: pts.map(([x, y]) => ({ x: x + ox, y: y + oy })),
    }, opts));
  }

  /** Rotated rectangle part from segment (x0,y0)-(x1,y1) with thickness t (local coords). */
  function segmentPart(Matter, ox, oy, x0, y0, x1, y1, t, opts) {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    const nx = (-dy / len) * t / 2, ny = (dx / len) * t / 2;
    return polyPart(Matter, ox, oy, [
      [x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny],
    ], opts);
  }

  /**
   * Build a compound body from parts and remember where the geometry origin
   * ended up relative to the centre of mass, so sprites can be drawn in the
   * same local frame the physics uses.
   */
  function compound(Matter, ox, oy, parts, opts) {
    const body = parts.length === 1 ? parts[0] : Matter.Body.create(Object.assign({ parts }, opts));
    if (parts.length === 1 && opts) Object.assign(body, opts);
    body.plugin = body.plugin || {};
    body.plugin.origin = { x: ox - body.position.x, y: oy - body.position.y };
    return body;
  }

  function path(ctx, pts, close = true) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (close) ctx.closePath();
  }

  /** Outline then fill the current path (honours the global draw mode). */
  function fillStroke(ctx, fill, lw = 5, stroke = OUTLINE) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = lw;
    if (mode.solid) {
      ctx.strokeStyle = mode.solid; ctx.stroke();
      ctx.fillStyle = mode.solid; ctx.fill();
      return;
    }
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
    if (mode.tint) { ctx.fillStyle = mode.tint; ctx.fill(); }
  }

  /** Fill only (details / highlights). Skipped for silhouettes. */
  function detail(ctx, fill) {
    if (mode.solid) return;
    ctx.fillStyle = fill; ctx.fill();
    if (mode.tint) { ctx.fillStyle = mode.tint; ctx.fill(); }
  }

  /** Stroke only (lines / strings). */
  function line(ctx, color, lw) {
    ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = mode.solid || color; ctx.stroke();
    if (mode.tint && !mode.solid) { ctx.strokeStyle = mode.tint; ctx.stroke(); }
  }

  /** Linear gradient helper across a local axis. */
  function grad(ctx, x0, y0, x1, y1, stops) {
    if (mode.solid) return mode.solid;
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const [k, c] of stops) g.addColorStop(k, c);
    return g;
  }

  // ---------------------------------------------------------------------------
  // Pixel-art sprites. ONE art spec for every object in the game:
  //   * PIX logical px per sprite pixel (same for sword, bow, arrow)
  //   * sprites are authored as rows of palette letters ('.' = empty),
  //     interior pixels only; a 1-pixel OUTLINE is generated automatically
  //     (4-neighbour) so every object gets exactly the same outline weight
  //   * light comes from the top-left of the sprite's own frame; each material
  //     uses at most 3 flat tones (light / mid / dark), no gradients
  // Sprite pixel (col, row) sits at local ((col - ox) * PIX, (row - oy) * PIX).
  // ---------------------------------------------------------------------------
  const PIX = 11;
  const PIXEL_OUTLINE = '#0b0c0f';

  /**
   * @param {string[]} rows            palette letters, '.' = transparent
   * @param {object}   palette         letter -> css colour
   * @param {number[]} origin          [col, row] of local (0,0) inside `rows`
   * @param {object}  [opts]           { noOutline: 'xy' } letters that get no outline (e.g. a dotted string)
   * @returns {{w:number,h:number,ox:number,oy:number,px:(string|null)[][]}}
   */
  function pixelSprite(rows, palette, origin, opts = {}) {
    const skip = new Set((opts.noOutline || '').split(''));
    const H = rows.length, W = Math.max(...rows.map((r) => r.length));
    const w = W + 2, h = H + 2;
    const px = Array.from({ length: h }, () => new Array(w).fill(null));
    const solid = Array.from({ length: h }, () => new Array(w).fill(false));
    rows.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        const ch = row[c];
        if (ch === '.' || ch === ' ') continue;
        if (!(ch in palette)) throw new Error(`pixelSprite: no palette entry for '${ch}'`);
        px[r + 1][c + 1] = palette[ch];
        if (!skip.has(ch)) solid[r + 1][c + 1] = true;
      }
    });
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (px[y][x]) continue;
        const n = (yy, xx) => yy >= 0 && yy < h && xx >= 0 && xx < w && solid[yy][xx];
        if (n(y - 1, x) || n(y + 1, x) || n(y, x - 1) || n(y, x + 1)) px[y][x] = PIXEL_OUTLINE;
      }
    }
    return { w, h, ox: origin[0] + 1, oy: origin[1] + 1, px };
  }

  return { OUTLINE, mode, centroid, polyPart, segmentPart, compound, path, fillStroke, detail, line, grad, PIX, PIXEL_OUTLINE, pixelSprite };
});
