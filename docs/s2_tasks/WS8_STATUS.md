# WS8 status (challenge mode + community pick)

Updated: 2026-11-30 15:00 IST (FINAL for this run) (resume #1; predecessor explored only, no edits)
Backup (first touch): backups\pbs_dev_s2_ws8_20261130_141750\ (engine/battle.js, engine/renderer.js, main.js, package.json, web/index.html)
Scratch: C:\Users\agarw\AppData\Local\hermes\cache\scratch\pbs_s2\ws8\

## Plan
- Challenge = a normal engine battle whose right side is NOT a fighter: a training dummy (real Matter
  compound body, self-righting ballast, no AI, no weapon) or breakable crates (real bodies). The weapon's own
  AI attacks it unchanged; damage goes through the same contact path (combatantContact -> dealDamage ->
  DMG.computeDamage). Opt-in via resolved `scenario.challenge`; absent = bit-identical (identity scripts).
- engine/challenge.js (UMD): definition validation, dummy/crate objects + defs, runtime hooks (targets, end
  conditions, summary). battle.js hooks: factory arg, create after fighters, afterDamage zero-hook, step limit,
  summary. renderer.js: challenge HUD hook (header, pixel progress counter, 60 s clock, result band).
- registry/challenges/*.json: damage_1000_60s, break_10_structures, survive_hazards, champion_vs_s1_best.
- service/challenge.js: resolve definition -> scenario, run headless, write output/challenges/<id>/<date>/
  (plan.json, result.json, video.mp4), best-recorded + QA record.
- scripts/challenge-cli.js (+ main.js `challenge` command): progress %, ERROR + exit 2.
- scripts/community-pick-cli.js: validatePlan -> data/community_pick/<date>.json; README + example.
- tests/challenge*.test.js.

## Done
- 14:50 engine/challenge.js (dummy + crate pixel objects, targetDef, validateDef, runtime: targets, crate retarget,
  progressive spike rows via the engine hazard handler, end rules, view, summary). battle.js hooks (all behind
  scenario.challenge): factory arg, objects merge, HZ for survive, CH create after state, afterDamage onZero,
  hazardContact `c.noHazard`, distance() uses left.enemy (=== right in battles), CH.substep, CH.frame, summary.
- Identity after hooks: s1 ext identical 144/144; s2 identical 288/288 (scratch ws8/bi1.log, bi2.log).
- service/challenge.js (buildPlan/resolvePlan via validatePlan + registry.resolve, simulate, bestRecorded, qaRecord,
  runChallenge, sweep). registry/challenges/*.json (4).
- 15:00 tuning (scratch ws8/tune.sh, probe.js). Final params + 40-seed sweeps (tune seeds 1-40 / holdout 1001-1040):
  damage_1000_60s  bow, ice_rink, s1, dummy 1000 HP: 37.5% / 37.5% (progress p50 904 / 942)
  break_10_structures hammer, open, s1, 10 crates x 30 HP: 45.0% / 45.0%
  survive_hazards  shield, open, s1, 3 spike stages (6/16/26 s): 60.0% / 47.5%
  champion_vs_s1_best hammer (S1 champion), open, s2, vs its own S1 best KO 21.18 s: 47.5% / 37.5%
  Rejected: sword/hammer/shield/spear vs 1000 DMG (0%, p50 300-630); bow s2 open 100%; bow s2 twin_ledges 35% but
  bimodal (19/40 < 100 dmg); S1 overall fastest KO 12.1 s for the champion = 0% (dummy KO p50 17-40 s), so W4 uses
  the champion's OWN S1 best (records per weapon from live published events, read-only: scratch ws8/s1ko.txt).
- 14:55 presentation: engine/challenge_render.js (header goal, fitted hook, top-row HUD: pixel counter + 20-seg bar +
  clock / count-up vs BEST, spike rows, crate chips + crack stages, result band CHALLENGE + COMPLETE/FAILED).
  renderer.js hooks (all `CHR` = st.challenge only): factory arg, CHR create, header parts, hook, board+targets,
  weapon-only fighter/HP loops, result, stats->HUD. web/index.html: challenge.js + challenge_render.js tags.
  Stills reviewed (1080x1920, crops): fixed CHALLENGE/FAILED overlap, dummy chest glyph -> rope bands + seam.
- service/challenge_community.js (validatePick via validatePlan + exhibition rule + planned dates, writePick atomic,
  no overwrite without --force), scripts/challenge-cli.js (list/run/sweep/pick), main.js `challenge` and
  `community-pick` commands, data/community_pick/README.md + example.json.
- tests/challenge.test.js 15/15.
- 14:50-15:00 FINAL
  - HUD moved ABOVE the arena (header raised 40 px, header caps top y~122 >= 120; counter y~228-263, bar 266-276,
    arena 290): the bow flying near the ceiling covered the in-arena HUD. survive HUD shows HP 100 from frame 0.
  - Line endings: Python text-mode edits had turned battle.js/renderer.js/main.js/index.html into CRLF (tempo.test.js
    slices function bodies at '\n    }\n' and failed). All WS8-touched files restored to LF; diff vs backup = hooks only.
  - Renders (720x1280, scratch ws8/render/<id>/{plan.json,result.json,video.mp4}), all QA 10/10 incl. browser==Node:
    damage_1000_60s seed 7 FAILED 838/1000 (61.8 s video); break_10_structures seed 11 COMPLETE 57.3 s;
    survive_hazards seed 5 FAILED at 54.5 s; champion_vs_s1_best seed 3 FAILED KO 23.0 s vs 21.2 s (24.8 s video).
    Frames reviewed (vision, full-res crops): 0 s cover, warnings, mid, result band for each.
  - Identity: s1 ext identical 144/144; s2 identical 288/288. npm test 330/330 (315 + 15 new).

## Open items (not WS8-owned)
- core: service/server.js resolveSpecial returns "challenge is not a battle run key" for ch-w* specials; wire those run
  keys to service/challenge.js runChallenge (plan seed per run, output/challenges/<id>/<date>/) when publishing is set up.
- champion_vs_s1_best defaults to hammer (S1 champion); pass --weapon if the crown changes (records exist for
  sword/hammer/shield/bow; flail/spear have no S1 record).
- No dedicated crate-break sound (video/audio.js not WS8's); breaks use the normal hit sounds + 6 pixel chips.
