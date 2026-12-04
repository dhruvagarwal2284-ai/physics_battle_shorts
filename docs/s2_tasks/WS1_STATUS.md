# WS1 status (gameplay: s2 tempo, first hit, swap_sides, balance)

Updated: 2026-11-29 ~14:25 IST (resumed agent; predecessor transcript deleg_0dc79592/task-0.log)
Scratch: C:\Users\agarw\AppData\Local\hermes\cache\scratch\pbs_s2\ws1\  Backup: backups\pbs_dev_s2_ws1_20261129_130401\

## Done
- validatePlan: `ruleset` ('s1'|'s2', default omitted) + `swap_sides` (bool, default omitted), field-named errors.
- registry.resolve: S2_DEFAULTS tempo + heat, per-matchup `s2` block in scenarios/<sid>.json (stripped before
  the engine), per-arena `s2` block, `balance_by_scenario_s2` (s2 never falls back to s1 balance).
- battle.js (TEMPO-gated, s1 bit-identical 384/384 vs live baseline `base.json ext`, 8 arenas):
  - tempoK(name): elapsed-time phases [5,12] s (ramp 2 s) x neutral lull (no damage by anyone for 2.5 s)
    x opening window; never reads HP/lead. minGap 0.4 s floor between melee hops (no hop-spam).
  - spawn: hub placement (x, y, jitter), optional facing (face/tilt/tiltJ), optional seeded height stagger dy;
    opening: firstHop range, firstDraw, fireAfter, launchScale, airWindow + airHops (1 extra mid-air hop).
  - swap_sides: mirrors the finished start pose + launch; summary.swap_sides; state.swapSides for the HUD.
  - summary (s2 only): ruleset, first_action_s, first_hit_s, first_clear_hit_s, first_damage_s.
- renderer.js: screen-order HUD (header, ability rows, loadout, bottom stats) follows swap_sides (scrL/scrR).
- Per-matchup openings tuned by random search + perturbation (fh.js, search.js) and written to scenarios/*.json `s2`.
- tests/tempo.test.js (9 tests, pass).

## 3rd resume (30 Nov 01:40 IST, after deleg_4b57d056 died 21:20)
- 20:58 battle.js spawn-clearance patch (s2 only; spawncheck.js: 0 px poke all cells). balance_by_scenario_s2 written
  in registry/arenas/*.json (fitB). tests/tempo.test.js 11 tests + video.test.js s2 Node-vs-Chromium cases: 19/19 pass.
- Bit identity: MUST run with ARENAS=<all 8> env (default is 4 arenas -> false "192/384"):
  dev 384/384, live 384/384 vs base.json ext. S1 frames (s1_frames.js vs s1f_live.json) identical 28/28.
- renderer scrL/scrR HUD mapping intact after WS2's 21:08 renderer patch.
- Holdout: holdrun.js "all" now includes WS2 flail/spear exhibition scenarios (14 sids) -> pass the 6 official sids.

- 02:15-02:19 holdout DONE: scratch hold4.jsonl / hold4.md (h4a+h4b; 6 official sids x 8 arenas, seeds 121-240,
  both sides, 11520 battles). Every cell fighter_a 44-58% (n=240). KO 100%, cap 0, QA fail 0. Video dur median
  23.37 p90 31.28 (cell p90 max 36.45). First CLEAR hit median 0.47 p90 1.07; exceptions sword_vs_hammer p90 3.9-5.7
  (all 8 arenas), hammer_vs_bow/bounce_pads p90 1.87. Per-side (n=120) outside 40-60: hammer_vs_shield/bounce_pads
  R 38, sword_vs_bow/spike_pit L 38, sword_vs_bow/pendulum R 61, sword_vs_shield/ice_rink L 62, /pendulum L 63.
  Passive 36.2%, stalls>5s 86/11520 (twin_ledges 45 of them). Remaining: full suite + final report.

## In progress (superseded by the line above)
- Balance grid (s2, both sides, seeds 1-120): g1..g4 jsonl in scratch, fit.js -> balance_by_scenario_s2.
- Holdout 121-240 both sides; final 6x8 table.

## Known exceptions / open
- sword_vs_hammer first CLEAR hit p90 > 1.5 s (median ~0.62 s OK): weapon-on-weapon clashes; every opening that
  met p90 needed mid-air hop-spam every ~0.2-0.4 s, rejected as code-driven motion.
- Physics side asymmetry in a few cells (e.g. hammer_vs_bow/open: right-start fighter_a ~+15 pts) with exact
  mirrored starts: emergent from Matter's order-dependent solver, not a rule; reported per side.

## 30 Nov 02:30 IST - WS1 complete (final report delivered)
- Full suite: 296 tests, 291 pass, 5 fail - all 5 caused by WS2's flail/spear scenarios now in listScenarios
  (service.test registry list + API, packaging title regex/localized for flail_vs_bow, arenas pendulum log-clear for
  flail_vs_hammer s5). tempo + video (Node vs Chromium incl. 3 s2 cases): 19/19 pass. Table: docs/s2_tasks/WS1_HOLDOUT.md.
- Open: sword_vs_hammer first-clear-hit p90 (~4.5 s), hammer_vs_bow/bounce_pads p90 1.87, passive 36%, per-side
  outliers (n=120), twin_ledges stalls.
