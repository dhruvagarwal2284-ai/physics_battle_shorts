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
    // Header: 88 px names + icons; its height on screen is computed per video by engine/overlay.js
    // topLayout (between the platforms' top safe zone and the board / ability HUD). `y` is only the
    // legacy (pre-board) position some leaderboard layouts still refer to.
    header: { y: 212, fontSize: 88, iconSize: 92 },
    // The physics world (layout units). Never moved: on screen it is drawn as `board` below.
    arena: { x: 54, y: 290, w: 972, h: 1250, border: 5 },
    // Board: the arena drawn at 10/11 scale (one 11-unit sprite pixel = exactly 10 screen px, so the pixel
    // art stays crisp), bottom edge at y 1540 as before, centred: screen rect x 98..982, y 404..1540. This
    // frees the strip above it for the header and ability HUD BELOW the platforms' top safe zone. Presentation
    // only (engine/overlay.js boardRect); physics, seeds and results are unchanged.
    board: { k: 10 / 11, bottom: 1540 },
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
    // ---- Season 2 presentation (battle.json `presentation.*`; each piece is drawn ONLY when its
    // field is present, so Season 1 jobs render exactly as before). All pixel type, flat colours.
    // cold_open.text replaces hook.text at the hook's position; one shared rule shrinks any line
    // to the largest integer scale (<= hook.scale) that fits the arena width minus `margin`.
    coldOpen: { margin: 44 },
    // Episode marker ("SEASON 2 · BATTLE 014"): replaces the season tag in the same corner.
    episode: { scale: 4, minScale: 3, alpha: 0.75 },
    // Persistent kind tag (EXHIBITION / COMMUNITY PICK / SEMIFINAL 1 / FINAL): a small pixel chip on
    // the same top row, after the episode marker / season tag, clear of the credit on the right.
    tag: { scale: 3, gap: 24, creditGap: 20, colors: { exhibition: '#d6d8de', community_pick: '#d6d8de', bracket: '#f5cf57' } },
    // NEW chip beside a new fighter's header name.
    newTag: { scale: 3, gap: 14, dy: 16, color: '#f2f2f0' },
    // Pre-fight card in the empty lower arena (below every spawn position, above the bottom overlay
    // zone, left of the right-hand button column): record tags in team colours with up to 2 badges
    // each, then the vote prompt. Drawn under everything that moves; fades out after the cold open.
    preFight: { top: 1196, xMin: 150, xMax: 930, scale: 4, minScale: 3, badgeScale: 3, lineGap: 10, blockGap: 18, voteScale: 5, voteGap: 26, until: 2.2, fade: 0.4,
      badge: { champion: '#f5cf57', rematch: '#c8cbd2' } },
    // Loop-friendly ending (presentation.loop): the result band comes in earlier, stays readable,
    // then the frame dissolves into the frame-0 composition (cover) so a replay continues seamlessly.
    // extraHold is added to the result hold by engine/battle.js only for loop jobs.
    // (bandDelay 0.35 + extraHold 0.5: the result card is fully readable ~1.35 s before the dissolve.)
    loop: { bandDelay: 0.35, fade: 0.35, extraHold: 0.5 },
    // Platform overlay zones (YouTube Shorts / Reels UI). top 220 = Instagram Reels' organic top bar
    // (the strictest of the platforms we post to; YouTube Shorts' organic bar is smaller): no text above it.
    safe: { top: 220, bottom: 1555, right: 930, rightFromY: 960 },
  };

  return { LAYOUT };
});
