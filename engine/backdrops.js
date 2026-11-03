// Arena backdrops: dark pixel-art walls painted behind the board (presentation only).
//
// Opt-in per arena via `arena.backdrop` in the registry (one of IDS). The simulation never
// reads it, so battles are identical with or without a backdrop; arenas without one keep
// the flat board + faint grid.
//
// Art rules (docs/ARENAS_RESEARCH.md): the sprites' cell size (S.PIX = 11 px), 2-4 flat
// tones, no gradients/glow; every tone sits between the page bg (#16171b) and the obstacle
// fill (#2c2f36) so fighters, HP circles and stone stay on top; no hue near a team colour;
// exact left-right mirror symmetry (so a seeded arena mirror never needs to flip it).
// Each backdrop is generated from its own fixed seed: same pixels every battle.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).backdrops = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function rng(seed) {
    let s = seed >>> 0;
    const next = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      next,
      int: (a, b) => a + Math.floor(next() * (b - a + 1)),
      pick: (arr) => arr[Math.floor(next() * arr.length)],
    };
  }

  /** Cell grid (column-major helpers), gw x gh cells of one colour each. */
  function grid(gw, gh, base) {
    const c = Array.from({ length: gh }, () => new Array(gw).fill(base));
    const put = (x, y, col) => { if (x >= 0 && x < gw && y >= 0 && y < gh) c[y][x] = col; };
    const rect = (x0, y0, w, h, col) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(x, y, col); };
    const mput = (x, y, col) => { put(x, y, col); put(gw - 1 - x, y, col); };
    const symmetrize = () => { for (let y = 0; y < gh; y++) for (let x = 0; x < gw >> 1; x++) c[y][gw - 1 - x] = c[y][x]; };
    return { c, gw, gh, put, rect, mput, symmetrize };
  }

  // ---------------------------------------------------------------- castle hall
  function castleHall(g) {
    const R = rng(11);
    const MORTAR = '#1b1c21', BASE = '#222429', ALT = '#202227', HI = '#26282e';
    g.rect(0, 0, g.gw, g.gh, BASE);
    const bw = 8, bh = 4;
    for (let row = 0; row <= Math.floor(g.gh / bh); row++) {
      const y0 = row * bh, off = row % 2 ? bw / 2 : 0;
      for (let x = 0; x < g.gw; x++) g.put(x, y0, MORTAR);
      for (let bx = -off; bx < g.gw; bx += bw) {
        g.rect(bx, y0 + 1, 1, bh - 1, MORTAR);
        g.rect(bx + 1, y0 + 1, bw - 1, bh - 1, R.next() < 0.35 ? ALT : BASE);
        for (let x = bx + 1; x < bx + bw; x++) g.put(x, y0 + 1, HI); // top-left light
      }
    }
    g.symmetrize();
    // Two tall arched windows in the upper third (mirrored).
    const NIGHT = '#131419', NIGHT2 = '#16181e', FRAME = '#2a2c32', SILL = '#1a1b20';
    const cx = 21, w = 11, top = 12, bottom = 44, x0 = cx - (w >> 1), r = w >> 1;
    const inArch = (x, y, rad) => { const dy = y - (top + r), dx = x - cx; return !(dy < 0 && dx * dx + dy * dy > rad * rad); };
    for (let y = top - 1; y <= bottom + 1; y++) for (let x = x0 - 1; x <= x0 + w; x++) if (inArch(x, y, r + 1)) g.mput(x, y, FRAME);
    for (let y = top; y <= bottom; y++) for (let x = x0; x < x0 + w; x++) if (inArch(x, y, r)) g.mput(x, y, (x + y) % 7 ? NIGHT : NIGHT2);
    for (let y = top + 2; y <= bottom; y++) g.mput(cx, y, FRAME);          // mullion
    for (let x = x0; x < x0 + w; x++) g.mput(x, top + r + 8, FRAME);       // transom
    for (let x = x0 - 2; x < x0 + w + 2; x++) { g.mput(x, bottom + 2, FRAME); g.mput(x, bottom + 3, SILL); }
  }

  // ---------------------------------------------------------------- dungeon
  function dungeon(g) {
    const R = rng(23);
    const MORTAR = '#19191a', BASE = '#232220', ALT = '#21201e', HI = '#29272a', CRACK = '#1a1919';
    g.rect(0, 0, g.gw, g.gh, MORTAR);
    for (let y = 0; y < g.gh;) {
      const h = R.pick([4, 5, 5, 6]);
      for (let x = -R.int(0, 6); x < (g.gw >> 1) + 6;) {
        const w = R.int(6, 11);
        g.rect(x + 1, y + 1, w - 1, h - 1, R.next() < 0.4 ? ALT : BASE);
        for (let xx = x + 1; xx < x + w; xx++) g.put(xx, y + 1, HI);
        g.put(x + 1, y + 2, HI);
        if (R.next() < 0.18) { // a short stepped crack
          const cx = x + R.int(2, w - 2), n = R.int(2, 3);
          for (let k = 0; k < n; k++) g.put(cx + k, y + 2 + k, CRACK);
        }
        x += w;
      }
      y += h;
    }
    g.symmetrize();
    // Barred grate high in the centre.
    const VOID = '#111113', BAR = '#2b2a2b', BARD = '#202021';
    const gw = 15, gh = 9, gx0 = (g.gw >> 1) - 7, gy0 = 8;
    g.rect(gx0 - 1, gy0 - 1, gw + 2, gh + 2, BARD);
    g.rect(gx0, gy0, gw, gh, VOID);
    for (let x = gx0 + 1; x < gx0 + gw; x += 3) g.rect(x, gy0, 1, gh, BAR);
    g.rect(gx0, gy0 + (gh >> 1), gw, 1, BAR);
    // Hanging chains with shackles (mirrored).
    const LINK = '#2a2928', LINKD = '#1d1c1c';
    for (const [cx, len] of [[13, 22], [24, 14]]) {
      for (let k = 0; k < len; k++) {
        if (k % 2 === 0) g.mput(cx, 1 + k, LINK);
        else { g.mput(cx - 1, 1 + k, LINKD); g.mput(cx + 1, 1 + k, LINKD); }
      }
      const yb = 1 + len;
      for (let x = cx - 2; x <= cx + 2; x++) g.mput(x, yb, LINK);
      g.mput(cx - 2, yb + 1, LINK); g.mput(cx + 2, yb + 1, LINK);
    }
  }

  // ---------------------------------------------------------------- ice cave
  function iceCave(g) {
    const R = rng(5);
    const BANDS = ['#1c2326', '#1f272a', '#212a2e', '#1e2629'];
    const phase = Array.from({ length: 8 }, () => R.next() * 6.28);
    for (let x = 0; x <= g.gw >> 1; x++) for (let y = 0; y < g.gh; y++) {
      let b = 0;
      for (let i = 1; i < 8; i++) {
        const edge = i * 14 + Math.round(2.2 * Math.sin(x * 0.19 + phase[i]) + 1.2 * Math.sin(x * 0.07 + phase[i] * 2));
        if (y >= edge) b = i;
      }
      g.put(x, y, BANDS[b % BANDS.length]);
    }
    g.symmetrize();
    // Frozen ceiling lip + icicles of three sizes (mirrored), light left edge.
    const ICE = '#273236', ICEL = '#2d3a3f', ICED = '#202a2d';
    g.rect(0, 0, g.gw, 2, ICE);
    for (let x = 1; x < (g.gw >> 1) - 1;) {
      const w = R.pick([3, 5, 5, 7]);
      const L = w === 3 ? R.int(4, 8) : w === 5 ? R.int(7, 16) : R.int(14, 24);
      for (let yy = 0; yy < L; yy++) {
        const half = Math.max(0, Math.round((w >> 1) * (1 - yy / L)));
        for (let xx = x + (w >> 1) - half; xx <= x + (w >> 1) + half; xx++) g.mput(xx, yy, ICE);
        g.mput(x + (w >> 1) - half, yy, ICEL);
        g.mput(x + (w >> 1) + half, yy, ICED);
      }
      x += w + R.int(2, 6);
    }
  }

  // ---------------------------------------------------------------- timber hall
  function timberHall(g) {
    const R = rng(41);
    const GAP = '#171513', P1 = '#221e1b', P2 = '#201c19', KNOT = '#1b1816';
    const pw = 5;
    for (let px = 0; px < (g.gw >> 1) + pw; px += pw) {
      g.rect(px, 0, pw, g.gh, (px / pw) % 2 ? P1 : P2);
      g.rect(px, 0, 1, g.gh, GAP);
      g.rect(px + 1, R.int(30, g.gh - 20), pw - 1, 1, GAP); // one board joint per plank
      if (R.next() < 0.35) g.rect(px + 2, R.int(10, g.gh - 10), 2, 1, KNOT);
    }
    g.symmetrize();
    // Roof beam (the pendulum hangs from it), wall posts and diagonal braces.
    const BEAM = '#2a2420', BEAMH = '#2f2924', BEAMD = '#1a1715';
    g.rect(0, 0, g.gw, 5, BEAM);
    g.rect(0, 0, g.gw, 1, BEAMH);
    g.rect(0, 5, g.gw, 1, BEAMD);
    for (let k = 0; k < 26; k++) {
      for (let t = 0; t < 3; t++) g.mput(1 + k, 31 - k + t, BEAM);
      g.mput(1 + k, 31 - k, BEAMH);
      g.mput(1 + k, 34 - k, BEAMD);
    }
    g.rect(0, 5, 3, g.gh - 5, BEAM); g.rect(g.gw - 3, 5, 3, g.gh - 5, BEAM);
    g.rect(2, 5, 1, g.gh - 5, BEAMD); g.rect(g.gw - 3, 5, 1, g.gh - 5, BEAMD);
  }

  // ---------------------------------------------------------------- season opening
  // Opening week of a season (service/season.js sets presentation.backdrop, overriding the
  // arena's own backdrop): a tournament ground on opening day. The great gate is RAISED
  // (portcullis pulled up, teeth showing), two tall tournament banners hang beside it,
  // a string of pennants runs under the ceiling, and tiered stands with a packed crowd
  // fill the lower wall. Same rules as the others: grey tones only, mirrored.
  function seasonOpening(g) {
    const R = rng(97);
    const MORTAR = '#1a1b20', BASE = '#212328', ALT = '#1f2126', HI = '#25272d';
    const cx = g.gw >> 1;
    // Big ashlar blocks (taller than the castle bricks: an outdoor stone wall).
    g.rect(0, 0, g.gw, g.gh, BASE);
    const bw = 12, bh = 6;
    for (let row = 0; row <= Math.floor(g.gh / bh); row++) {
      const y0 = row * bh, off = row % 2 ? bw / 2 : 0;
      for (let x = 0; x < g.gw; x++) g.put(x, y0, MORTAR);
      for (let bx = -off; bx < g.gw; bx += bw) {
        g.rect(bx, y0 + 1, 1, bh - 1, MORTAR);
        g.rect(bx + 1, y0 + 1, bw - 1, bh - 1, R.next() < 0.3 ? ALT : BASE);
        for (let x = bx + 1; x < bx + bw; x++) g.put(x, y0 + 1, HI);
      }
    }
    g.symmetrize();

    // Tiered stands with the crowd (lower ~45% of the wall), dimmer than the gate area so
    // the fighters, who spend most time low, stay on top.
    const SEAT = '#1c1d22', LEDGE = '#26282e', LEDGED = '#18191d';
    const HEAD = ['#2a2b30', '#26272c', '#2c2d32'], BODY = ['#222328', '#202126'];
    const standTop = 64, tierH = 7;
    for (let y0 = standTop; y0 < g.gh; y0 += tierH) {
      g.rect(0, y0, g.gw, tierH, SEAT);
      g.rect(0, y0, g.gw, 1, LEDGE);
      g.rect(0, y0 + 1, g.gw, 1, LEDGED);
      // One row of spectators per tier: 2x2 heads over 3x2 shoulders, uneven spacing.
      for (let x = 1 + R.int(0, 2); x <= cx;) {
        if (R.next() < 0.88) {
          const hy = y0 + 2 + R.int(0, 1);
          g.rect(x - 1, hy + 2, 4, tierH - 2 - (hy - y0), R.pick(BODY));
          g.rect(x, hy, 2, 2, R.pick(HEAD));
        }
        x += R.int(4, 5);
      }
    }
    g.symmetrize();

    // The great gate, raised: dark passage, a light floor strip, voussoir frame, keystone.
    const VOID = '#121317', FLOOR = '#1b1c21', FRAME = '#2b2d33', FRAMED = '#1d1e23', KEY = '#32343a';
    const gw2 = 13, top = 18, bottom = 58; // half-width, arch top, sill
    const inArch = (x, y, r) => { const dx = x - cx, dy = y - (top + r); return Math.abs(dx) <= r && (dy >= 0 || dx * dx + dy * dy <= r * r); };
    for (let y = top - 2; y <= bottom; y++) for (let x = cx - gw2 - 2; x <= cx + gw2 + 2; x++) {
      if (inArch(x, y, gw2 + 2)) g.put(x, y, ((Math.abs(x - cx) + y) % 4 === 0) ? FRAMED : FRAME);
    }
    for (let y = top; y <= bottom; y++) for (let x = cx - gw2; x <= cx + gw2; x++) if (inArch(x, y, gw2)) g.put(x, y, VOID);
    g.rect(cx - gw2, bottom - 2, gw2 * 2 + 1, 3, FLOOR);
    g.rect(cx - 1, top - 3, 3, 4, KEY);
    // Portcullis pulled up into the arch: bars + one cross rail, teeth hanging below.
    const BAR = '#2a2c31', BARD = '#1e1f24';
    const portBottom = top + 14;
    for (let x = cx - gw2 + 1; x <= cx + gw2 - 1; x += 3) {
      for (let y = top; y <= portBottom; y++) if (inArch(x, y, gw2)) g.put(x, y, BAR);
      g.put(x, portBottom + 1, BAR); g.put(x, portBottom + 2, BARD); // tooth
    }
    for (let x = cx - gw2; x <= cx + gw2; x++) { if (inArch(x, top + 6, gw2)) g.put(x, top + 6, BAR); g.put(x, portBottom, BAR); }
    // Wide threshold step in front of the gate.
    g.rect(cx - gw2 - 4, bottom + 1, (gw2 + 4) * 2 + 1, 1, LEDGE);
    g.rect(cx - gw2 - 4, bottom + 2, (gw2 + 4) * 2 + 1, 1, LEDGED);

    // Pennant string under the ceiling: two sagging lines meeting over the gate, small
    // alternating triangle flags. Kept below the corner labels (season tag / watermark).
    const ROPE = '#26282e', FLAG = ['#2d2f35', '#25272c'];
    const ropeY = (x) => 5 + Math.round(5 * Math.sin(Math.PI * x / cx));
    for (let x = 0; x <= cx; x++) g.mput(x, ropeY(x), ROPE);
    let f = 0;
    for (let x = 2; x + 4 <= cx - 1; x += 7, f++) { // 5-wide triangles hanging point-down
      const col = FLAG[f % 2];
      for (let k = 0; k < 5; k++) {
        const y = ropeY(x + 2) + 1 + k, half = Math.floor((4 - k) / 2);
        for (let xx = x + 2 - half; xx <= x + 2 + half; xx++) g.mput(xx, y, col);
      }
    }

    // Two tournament banners on poles beside the gate (mirrored), swallowtail ends, with a
    // stacked-chevron device. Slightly lighter than the wall: the brightest tones here.
    const POLE = '#2d2f35', CLOTH = '#2a2c32', CLOTHD = '#24262c', TRIM = '#1b1c21', MARK = '#35373d';
    const bx0 = 9, bwid = 11, btop = 17, blen = 40;
    const wall = g.c.map((row) => row.slice()); // the wall before the banners (for the cut-out)
    for (let x = bx0 - 2; x <= bx0 + bwid + 1; x++) g.mput(x, btop - 1, POLE); // cross pole
    g.mput(bx0 - 2, btop - 2, POLE); g.mput(bx0 + bwid + 1, btop - 2, POLE);
    for (let y = btop; y < btop + blen; y++) {
      for (let x = bx0; x < bx0 + bwid; x++) {
        const edge = x === bx0 || x === bx0 + bwid - 1;
        g.mput(x, y, edge ? TRIM : (x < bx0 + (bwid >> 1) ? CLOTH : CLOTHD));
      }
    }
    // Swallowtail: cut a V into the bottom 5 rows (wall shows through), trimmed edges.
    const mid = bx0 + (bwid >> 1);
    for (let k = 0; k < 5; k++) {
      const y = btop + blen - 5 + k;
      for (let x = mid - k; x <= mid + k; x++) g.mput(x, y, wall[y][x]);
      g.mput(mid - k - 1, y, TRIM); g.mput(mid + k + 1, y, TRIM);
    }
    // Device: three stacked chevrons, plus a band near the top.
    for (let x = bx0 + 1; x < bx0 + bwid - 1; x++) { g.mput(x, btop + 3, MARK); }
    for (let c = 0; c < 3; c++) {
      const y0 = btop + 10 + c * 6;
      for (let k = 0; k <= 4; k++) { g.mput(mid - k, y0 + 4 - k, MARK); g.mput(mid + k, y0 + 4 - k, MARK); }
    }
  }

  const PAINTERS = { castle_hall: castleHall, dungeon, ice_cave: iceCave, timber_hall: timberHall, season_opening: seasonOpening };
  const IDS = Object.keys(PAINTERS);
  const cache = new Map();

  /** Cell colours for a backdrop covering a w x h rect at cell size `cell` (odd cell counts keep the axis centred). */
  function cells(id, w, h, cell) {
    const key = `${id}:${w}:${h}:${cell}`;
    if (!cache.has(key)) {
      let gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
      if (gw % 2 === 0) gw++;
      const g = grid(gw, gh, '#000000');
      PAINTERS[id](g);
      cache.set(key, g);
    }
    return cache.get(key);
  }

  /**
   * Paint backdrop `id` into rect A {x, y, w, h} on a 2D context (clipped to A, grid centred
   * on A so the mirror axis is the arena's centre line). Horizontal runs are merged.
   */
  function paint(c, id, A, cell) {
    if (!PAINTERS[id]) throw new Error(`unknown backdrop: ${id}`);
    const g = cells(id, A.w, A.h, cell);
    const ox = A.x + Math.floor((A.w - g.gw * cell) / 2), oy = A.y + Math.floor((A.h - g.gh * cell) / 2);
    c.save();
    c.beginPath(); c.rect(A.x, A.y, A.w, A.h); c.clip();
    for (let y = 0; y < g.gh; y++) {
      const row = g.c[y];
      for (let x = 0; x < g.gw;) {
        let e = x + 1;
        while (e < g.gw && row[e] === row[x]) e++;
        c.fillStyle = row[x];
        c.fillRect(ox + x * cell, oy + y * cell, (e - x) * cell, cell);
        x = e;
      }
    }
    c.restore();
  }

  return { IDS, paint, cells };
});
