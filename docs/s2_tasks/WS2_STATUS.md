# WS2 status — new weapons (Flail purple, Spear teal), exhibition only

Updated: 2026-11-30 ~03:50 IST (3rd agent). State: DONE except the open items at the bottom.

## Files (dev copy)
- engine/objects/flail.js, engine/objects/spear.js (new), engine/objects/index.js, web/index.html (script tags)
- data/objects.json (flail + spear entries), data/abilities.json (allowed_weapons: flail/spear added to
  thunderclap, second_wind; spear to lunge; flail to whirlwind)
- scenarios/{flail,spear}_vs_{sword,bow,hammer,shield}.json + registry/scenarios/ same (exhibition_only: true,
  registry adds advisory `recommended_arenas`)
- small hunks: engine/battle.js (weapon-type branches: multi-body attach/release/drawExtras hooks, spear act/substep,
  flail ball mass + near-miss from the ball, spear axial/pierce), engine/renderer.js (drawExtras + header icon),
  video/audio.js (thrust / chain-whirl SFX for LUNGE kind 'thrust' / LUNGE with `swing`)
- tests/new_weapons.test.js (9 tests)
- outside the ownership list (needed, backed up in backups/pbs_dev_s2_ws2_20261130_030342/): service/packaging.js
  (EMOJI + 11-language names for flail/spear, so exhibition titles pass the packaging gate), tests/service.test.js
  (official list = registry minus exhibition_only; objects list incl. flail/spear), tests/packaging.test.js (the
  'untranslated weapon' example now uses a fictional 'trident').
- Full suite: 296/296 pass (scratch/pbs_s2/ws2/t2.log). Bit identity re-checked after all edits: 144/144.
- Do NOT re-run scratch gen_scen.js (it would drop spawn + power tuning). Tools: scratch/pbs_s2/ws2/*.js
  (wprobe, grid.sh, compat.sh, fit.js, ctable.js, setpow.js, setjson.js, spawnchk.js, tops.js, recarenas.js).

## Fixes this round
- spear_vs_sword s2 stalemates (cap hits, 0 damage): spawn overlap + a 3-px waist behind the spearhead that fit the
  sword guard exactly -> notch-free head (flared socket, sprite + collider) + per-scenario s2 spawn/start angle.
- flail chain rubbery (links up to 2.8x rest length) -> stiffness 1, linkDensityScale 6 (worst 1.2x).
- spear wedged in scenery (upright in corners, threaded between a ledge end and a wall, pressing its point into
  ledges): aim torque rests when blocked (aim.blockedAfter/rest), unstick hop cycle (thrust.unstick*), a failed
  backstep yields to the normal hop.
- cover frames: new weapons no longer hidden behind the WHO WINS? hook (s2 spawn y per scenario).
- wprobe power override was a no-op (scenario.overrides win over defs) -> fixed; earlier power sweeps were invalid.

## Final numbers (ruleset s2, open arena; holdout seeds 121-240, n=120 per side)
basePower: flail sword 9.35 / bow 7.3 / hammer 7.5 / shield 6.15; spear sword 7.2 / bow 5.0 / hammer 6.15 / shield 7.1
holdout fighter_a win % L/R: flail_vs_sword 53/59, flail_vs_bow 53/49, flail_vs_hammer 42/52, flail_vs_shield 56/58,
spear_vs_sword 45/58, spear_vs_bow 55/49, spear_vs_hammer 53/44, spear_vs_shield 59/48. All KO, 0 softlocks.
8-arena compat (40 seeds/cell, both sides): 2560/2560 KO, 0 crashes, 0 hubs/chain outside. Flail: all 32 cells 40-63%.
Spear flagged: pendulum (8-28% vs melee), twin_ledges vs shield (25%, softlocks up to 56 s) / vs hammer 33%,
ice_rink vs shield 33%, bow 68-70% on steep_ramps/bounce_pads/ice_rink -> excluded from recommended_arenas.
Bit identity (live baseline, all 8 arenas): 144/144 and ext 384/384.

## Open
- Spear in pendulum / twin_ledges (vs shield): still weak / occasional wedges; only advisory exclusion so far.
- FYI WS1: sword_vs_hammer s2 spawns overlap fighter-vs-fighter in ~11/40 seeds (blade/head inside each other).
