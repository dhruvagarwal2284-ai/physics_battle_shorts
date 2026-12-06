// Pixel glyph kit: a 5x7 bitmap font and tiny authored ability icons, drawn in
// the same pixel language as the sprites (square pixels + 1-pixel dark outline).
// Pure data + bitmap helpers; the renderer bakes them to canvases.
//
// Icons are chosen per ability in data/abilities.json (`ui.icon`), never by
// ability name in code. Palette keys: a = ability colour, b = second colour,
// w = white; the outline is added automatically.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).glyphs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FONT = {
    A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
    B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
    C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
    D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
    E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
    F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
    G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
    H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
    I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
    J: ['..###', '...#.', '...#.', '...#.', '#..#.', '#..#.', '.##..'],
    K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
    L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
    M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
    N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
    O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
    P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
    Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
    R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
    S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
    T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
    U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
    V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
    W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
    X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
    Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
    Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
    0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
    1: ['.#.', '##.', '.#.', '.#.', '.#.', '.#.', '###'],
    2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
    3: ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
    4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
    5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
    6: ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
    7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
    8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
    9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
    '!': ['#', '#', '#', '#', '#', '.', '#'],
    '.': ['.', '.', '.', '.', '.', '.', '#'],
    ',': ['..', '..', '..', '..', '..', '.#', '#.'], // thousands separator ("1,000")
    ':': ['.', '#', '#', '.', '#', '#', '.'],
    "'": ['#', '#', '.', '.', '.', '.', '.'],
    '-': ['....', '....', '....', '####', '....', '....', '....'],
    '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
    '×': ['.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '.....'],
    '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
    '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
    '~': ['.....', '.....', '.#...', '#.#.#', '...#.', '.....', '.....'],
    ' ': ['..', '..', '..', '..', '..', '..', '..'],
    '@': ['.###.', '#...#', '#.###', '#.#.#', '#.###', '#....', '.####'],
    // Middle dot for the Season 2 episode marker ("SEASON 2 · BATTLE 014").
    '·': ['.', '.', '.', '#', '.', '.', '.'],
  };
  const FONT_H = 7;

  // 7x7 icon art (outline added automatically => 9x9).
  const ICONS = {
    flame: ['...a...', '..aa...', '.aaba..', '.abbaa.', 'aabbbaa', 'aabwbaa', '.aaaaa.'],
    dash: ['a..a...', '.a..a..', '..a..a.', '...a..a', '..a..a.', '.a..a..', 'a..a...'],
    bolt: ['....aaa', '...aaa.', '..aaa..', '.aaaaaa', '...aaa.', '..aa...', '.a.....'],
    burst: ['...a...', '...a...', '..aba..', 'aabwbaa', '..aba..', '...a...', '...a...'],
    pierce: ['....aaa', '.....aa', '....a.a', '...a...', '..a....', 'ba.....', 'bb.....'],
    quake: ['...a...', '..a.a..', 'aa...aa', '.......', 'bbbbbbb', 'b.b.b.b', '.b.b.b.'],
    ring: ['..aaa..', '.a...a.', 'a..b..a', 'a.bwb.a', 'a..b..a', '.a...a.', '..aaa..'],
    crest: ['aaaaaaa', 'abbbbba', 'abbwbba', 'abbbbba', '.abbba.', '..aba..', '...a...'],
    wind: ['...aa..', '.....a.', 'aaaaa..', '.......', 'aaaaaa.', '......a', '....aa.'],
    anchor: ['...a...', '..awa..', '...a...', '.aaaaa.', '...a...', 'a..a..a', '.aaaaa.'],
    spiral: ['..aaaa.', '.a....a', 'a..aa.a', 'a.a.w.a', 'a.a..a.', '.a.aa..', '..a....'],
    // Season champion's crown (battles + leaderboard), 7x5: a = gold, b = dark gold, w = jewel.
    crown: ['a..a..a', 'aa.a.aa', 'aaaaaaa', 'abwbwba', 'aaaaaaa'],
  };

  /** Add a 1-pixel outline ('o') around every lit pixel (8-neighbourhood). */
  function outlined(rows) {
    const h = rows.length, w = rows[0].length;
    const out = [];
    for (let y = -1; y <= h; y++) {
      const r = [];
      for (let x = -1; x <= w; x++) {
        const v = y >= 0 && y < h && x >= 0 && x < w ? rows[y][x] : '.';
        if (v !== '.') { r.push(v); continue; }
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w && rows[yy][xx] !== '.') { near = true; break; }
        }
        r.push(near ? 'o' : null);
      }
      out.push(r);
    }
    return out;
  }

  const glyph = (ch) => FONT[ch] || FONT['?'];

  /** Text -> outlined bitmap rows (values: '#', 'o' or null). 1 blank column between glyphs. */
  function textBitmap(str) {
    const s = String(str).toUpperCase();
    const rows = Array.from({ length: FONT_H }, () => []);
    [...s].forEach((ch, i) => {
      const g = glyph(ch);
      for (let y = 0; y < FONT_H; y++) { for (const c of g[y]) rows[y].push(c === '#' ? '#' : '.'); if (i < s.length - 1) rows[y].push('.'); }
    });
    if (!rows[0].length) for (const r of rows) r.push('.');
    return outlined(rows.map((r) => r.join('')));
  }
  /** Width in font pixels of `str` including its outline. */
  function textWidth(str) { return textBitmap(str)[0].length; }

  function iconBitmap(name) {
    const art = ICONS[name];
    if (!art) throw new Error(`unknown icon "${name}"`);
    return outlined(art);
  }

  return { FONT, FONT_H, ICONS, textBitmap, textWidth, iconBitmap, outlined };
});
