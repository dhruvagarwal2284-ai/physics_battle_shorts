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
    stats: { y: 1648, fontSize: 58, subFontSize: 50, nominalGap: 50, nominalScale: 4, subGap: 50 },
    // Ability HUD (only drawn when abilities are configured): rows sit just above the
    // arena, under each fighter's header name; the header moves up to make room.
    abilityHud: { headerShift: 86, scale: 5, rowH: 42, rowGap: 6, bottomGap: 12, segs: 8, segW: 12, segH: 20, segGap: 4 },
    // Pre-fight loadout card (inside the arena, below the fighters' start positions).
    loadout: { y: 0.81, scale: 4, titleScale: 6, rowH: 48, colGap: 40 },
    countdown: { y: 0.1, scale: 15, finalScale: 12 },
    // Cold-open hook (no countdown): one line of pixel type over the upper arena for the
    // first seconds, fully visible on frame 0 (that frame is also the thumbnail / Reel cover).
    hook: { text: 'WHO WINS?', y: 0.1, scale: 12, until: 1.6, fade: 0.35 },
    // Channel credit, burned into every frame (battles + leaderboard): small dim pixel type. It is the
    // Instagram handle (@azattlelab; also the YouTube channel name "AZattle Lab"), where most views come from.
    // inside the arena's top-right corner, under the fighters, so a crop to the action keeps it.
    watermark: { text: '@AZATTLELAB', scale: 3, alpha: 0.5, pad: 16 },
    // The defending season champion wears a pixel crown above its HP bar (presentation only;
    // set per job from the published season finale, see service/season.js).
    crown: { scale: 7, color: '#f5cf57', color2: '#b8862b', gap: 6 },
    // Season tag ("SEASON 1") on every battle that counts for a season (battle.json
    // presentation.season; presentation only). Inside the arena's top-left corner, mirroring the
    // watermark: the strip under the stats and the right edge are covered by the YouTube Shorts /
    // Reels overlays (title, Subscribe/Follow, caption, like/comment/share column), the arena
    // corner is not. Under everything that moves, slightly brighter than the credit.
    seasonTag: { format: 'SEASON {n}', scale: 4, alpha: 0.75, pad: 16 },
  };

  return { LAYOUT };
});
