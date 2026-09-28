// Screen layout in logical pixels (1080x1920). Physics runs in the same units,
// so the arena rectangle *is* the physics world. Other output sizes scale this.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).layout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Restricted palette: two charcoals, one line colour, white text, one accent per fighter.
  const LAYOUT = {
    width: 1080,
    height: 1920,
    theme: {
      bg: '#16171b',
      arena: '#212328',
      grid: 'rgba(255,255,255,0.025)',
      border: '#474b55',
      obstacle: '#2c2f36',
      ink: '#0b0c0f',
      text: '#f2f2f0',
      dim: '#9a9ea8',
      hurt: '#ff9b8f',
    },
    header: { y: 212, fontSize: 88, iconSize: 92 },
    arena: { x: 54, y: 290, w: 972, h: 1250, border: 5 },
    stats: { y: 1612, fontSize: 58 },
  };

  return { LAYOUT };
});
