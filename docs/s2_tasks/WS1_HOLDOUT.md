# WS1 s2 holdout (seeds 121-240, both swap_sides, 30 Nov 02:19 IST; source scratch ws1/hold4.jsonl)

## Summary
- battles 11520 (48 cells), KO 100%, cap hits 0
- video duration median 23.37 s, p90 31.28 s, max 57.72 s
- first visible action median 0.38 p90 0.52; first hit median 0.45 p90 0.8; first CLEAR hit median 0.47 p90 1.07
- fighter_a overall 51%; left-start winner 50%
- passive (no-damage stretches > 3 s) 36.2% of fight time; battles with a no-damage stretch > 8 s: 809; positional stall (hub within 80 px > 5 s): 86; no-damage > 15 s: 16
- QA (sim-level) failures 0

## Per matchup (median/p90)
- hammer_vs_bow: dur 27.83/35.29 fc 0.48/1.33 fa% 52
- hammer_vs_shield: dur 19.78/23.62 fc 0.35/0.42 fa% 50
- shield_vs_bow: dur 21.87/27.15 fc 0.45/0.48 fa% 51
- sword_vs_bow: dur 26.02/33.05 fc 0.48/0.5 fa% 51
- sword_vs_hammer: dur 24.7/31.93 fc 0.65/4.67 fa% 52
- sword_vs_shield: dur 23.1/27.58 fc 0.32/0.42 fa% 51

## Exceptions
- hammer_vs_bow/bounce_pads: first clear hit median 0.48 / p90 1.87
- hammer_vs_shield/bounce_pads: per side L 52% / R 38% (n=120 each)
- sword_vs_bow/pendulum: per side L 55% / R 61% (n=120 each)
- sword_vs_bow/spike_pit: per side L 38% / R 58% (n=120 each)
- sword_vs_hammer/bounce_pads: first clear hit median 0.67 / p90 4.4
- sword_vs_hammer/center_block: first clear hit median 0.65 / p90 4.86
- sword_vs_hammer/ice_rink: first clear hit median 0.65 / p90 5.25
- sword_vs_hammer/open: first clear hit median 0.65 / p90 4.47
- sword_vs_hammer/pendulum: first clear hit median 0.65 / p90 5.72
- sword_vs_hammer/spike_pit: first clear hit median 0.65 / p90 4.49
- sword_vs_hammer/steep_ramps: first clear hit median 0.67 / p90 3.93
- sword_vs_hammer/twin_ledges: first clear hit median 0.65 / p90 4.49
- sword_vs_shield/ice_rink: per side L 62% / R 48% (n=120 each)
- sword_vs_shield/pendulum: per side L 63% / R 49% (n=120 each)

## Cells
| cell | fa% all (n) | fa% L-start (n) | fa% R-start (n) | dur50 | dur90 | fc50 | fc90 | KO | haz% | haz KO | passive% | stuck>5s | no-dmg>8s | QA fail |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| hammer_vs_bow/bounce_pads | 49 (240) | 51 (120) | 48 (120) | 28.73 | 36.19 | 0.48 | 1.87 | 100% | 0.0 | 0 | 58 | 0 | 38 | 0 |
| hammer_vs_bow/center_block | 55 (240) | 58 (120) | 51 (120) | 27.97 | 35.01 | 0.48 | 1.23 | 100% | 0.0 | 0 | 60 | 0 | 47 | 0 |
| hammer_vs_bow/ice_rink | 58 (240) | 57 (120) | 58 (120) | 27.98 | 34.66 | 0.48 | 1.3 | 100% | 0.0 | 0 | 54 | 0 | 33 | 0 |
| hammer_vs_bow/open | 53 (240) | 49 (120) | 56 (120) | 24.19 | 30.92 | 0.48 | 1.25 | 100% | 0.0 | 0 | 47 | 0 | 18 | 0 |
| hammer_vs_bow/pendulum | 53 (240) | 54 (120) | 52 (120) | 26.48 | 35.37 | 0.48 | 1.15 | 100% | 13.4 | 17 | 35 | 0 | 7 | 0 |
| hammer_vs_bow/spike_pit | 47 (240) | 50 (120) | 43 (120) | 28.75 | 36.36 | 0.48 | 1.22 | 100% | 10.6 | 13 | 39 | 0 | 14 | 0 |
| hammer_vs_bow/steep_ramps | 50 (240) | 45 (120) | 54 (120) | 28.62 | 35.17 | 0.48 | 1.35 | 100% | 0.0 | 0 | 58 | 0 | 40 | 0 |
| hammer_vs_bow/twin_ledges | 53 (240) | 50 (120) | 56 (120) | 29.02 | 36.45 | 0.48 | 1.22 | 100% | 0.0 | 0 | 61 | 0 | 68 | 0 |
| hammer_vs_shield/bounce_pads | 45 (240) | 52 (120) | 38 (120) | 18.91 | 22.48 | 0.35 | 0.42 | 100% | 0.0 | 0 | 11 | 0 | 0 | 0 |
| hammer_vs_shield/center_block | 50 (240) | 48 (120) | 52 (120) | 19.94 | 23.17 | 0.35 | 0.42 | 100% | 0.0 | 0 | 14 | 2 | 1 | 0 |
| hammer_vs_shield/ice_rink | 54 (240) | 53 (120) | 55 (120) | 19 | 23.01 | 0.35 | 0.42 | 100% | 0.0 | 0 | 12 | 5 | 1 | 0 |
| hammer_vs_shield/open | 54 (240) | 57 (120) | 52 (120) | 19.36 | 22.58 | 0.35 | 0.42 | 100% | 0.0 | 0 | 10 | 1 | 0 | 0 |
| hammer_vs_shield/pendulum | 53 (240) | 54 (120) | 51 (120) | 20.25 | 23.6 | 0.35 | 0.42 | 100% | 2.3 | 0 | 9 | 1 | 0 | 0 |
| hammer_vs_shield/spike_pit | 47 (240) | 50 (120) | 44 (120) | 19.84 | 23.65 | 0.35 | 0.42 | 100% | 4.1 | 7 | 7 | 3 | 0 | 0 |
| hammer_vs_shield/steep_ramps | 50 (240) | 45 (120) | 55 (120) | 19.16 | 22.49 | 0.35 | 0.42 | 100% | 0.0 | 0 | 11 | 1 | 0 | 0 |
| hammer_vs_shield/twin_ledges | 47 (240) | 43 (120) | 51 (120) | 22.21 | 26.65 | 0.35 | 0.42 | 100% | 0.0 | 0 | 27 | 19 | 12 | 0 |
| shield_vs_bow/bounce_pads | 58 (240) | 58 (120) | 58 (120) | 22.06 | 26.59 | 0.47 | 0.48 | 100% | 0.0 | 0 | 28 | 0 | 4 | 0 |
| shield_vs_bow/center_block | 46 (240) | 43 (120) | 48 (120) | 22.32 | 27.62 | 0.45 | 0.48 | 100% | 0.0 | 0 | 32 | 0 | 0 | 0 |
| shield_vs_bow/ice_rink | 46 (240) | 48 (120) | 45 (120) | 20.95 | 25.29 | 0.45 | 0.48 | 100% | 0.0 | 0 | 22 | 0 | 0 | 0 |
| shield_vs_bow/open | 50 (240) | 45 (120) | 54 (120) | 18.93 | 22.68 | 0.45 | 0.48 | 100% | 0.0 | 0 | 12 | 0 | 0 | 0 |
| shield_vs_bow/pendulum | 48 (240) | 53 (120) | 42 (120) | 22.27 | 27.7 | 0.45 | 0.48 | 100% | 10.8 | 14 | 5 | 0 | 0 | 0 |
| shield_vs_bow/spike_pit | 56 (240) | 55 (120) | 57 (120) | 22.29 | 26.96 | 0.45 | 0.48 | 100% | 9.7 | 11 | 11 | 0 | 0 | 0 |
| shield_vs_bow/steep_ramps | 51 (240) | 53 (120) | 49 (120) | 23.25 | 27.4 | 0.47 | 0.48 | 100% | 0.0 | 0 | 29 | 0 | 0 | 0 |
| shield_vs_bow/twin_ledges | 54 (240) | 54 (120) | 54 (120) | 22.52 | 29.31 | 0.45 | 0.48 | 100% | 0.0 | 0 | 35 | 0 | 13 | 0 |
| sword_vs_bow/bounce_pads | 58 (240) | 60 (120) | 56 (120) | 25.77 | 33.92 | 0.48 | 0.5 | 100% | 0.0 | 0 | 49 | 0 | 27 | 0 |
| sword_vs_bow/center_block | 50 (240) | 44 (120) | 55 (120) | 26.65 | 31.85 | 0.48 | 0.5 | 100% | 0.0 | 0 | 54 | 0 | 17 | 0 |
| sword_vs_bow/ice_rink | 44 (240) | 48 (120) | 40 (120) | 25.94 | 32.15 | 0.48 | 0.5 | 100% | 0.0 | 0 | 50 | 0 | 20 | 0 |
| sword_vs_bow/open | 53 (240) | 56 (120) | 49 (120) | 23.17 | 30.43 | 0.48 | 0.5 | 100% | 0.0 | 0 | 41 | 0 | 5 | 0 |
| sword_vs_bow/pendulum | 58 (240) | 55 (120) | 61 (120) | 24.78 | 33.62 | 0.48 | 0.5 | 100% | 10.8 | 10 | 32 | 0 | 11 | 0 |
| sword_vs_bow/spike_pit | 48 (240) | 38 (120) | 58 (120) | 26.92 | 34.37 | 0.48 | 0.5 | 100% | 8.9 | 16 | 35 | 0 | 7 | 0 |
| sword_vs_bow/steep_ramps | 50 (240) | 52 (120) | 48 (120) | 27.08 | 33.74 | 0.48 | 0.5 | 100% | 0.0 | 0 | 54 | 0 | 32 | 0 |
| sword_vs_bow/twin_ledges | 49 (240) | 47 (120) | 51 (120) | 26.98 | 34.02 | 0.48 | 0.5 | 100% | 0.0 | 0 | 57 | 0 | 40 | 0 |
| sword_vs_hammer/bounce_pads | 53 (240) | 50 (120) | 57 (120) | 23.71 | 31.51 | 0.67 | 4.4 | 100% | 0.0 | 0 | 60 | 0 | 35 | 0 |
| sword_vs_hammer/center_block | 54 (240) | 53 (120) | 54 (120) | 25.01 | 32.63 | 0.65 | 4.86 | 100% | 0.0 | 0 | 62 | 1 | 51 | 0 |
| sword_vs_hammer/ice_rink | 47 (240) | 50 (120) | 44 (120) | 24.41 | 30.79 | 0.65 | 5.25 | 100% | 0.0 | 0 | 60 | 1 | 43 | 0 |
| sword_vs_hammer/open | 53 (240) | 50 (120) | 56 (120) | 25.21 | 32.16 | 0.65 | 4.47 | 100% | 0.0 | 0 | 60 | 0 | 48 | 0 |
| sword_vs_hammer/pendulum | 53 (240) | 53 (120) | 53 (120) | 23.68 | 30.78 | 0.65 | 5.72 | 100% | 3.2 | 3 | 51 | 1 | 15 | 0 |
| sword_vs_hammer/spike_pit | 54 (240) | 55 (120) | 53 (120) | 23.78 | 30.34 | 0.65 | 4.49 | 100% | 7.3 | 13 | 35 | 1 | 11 | 0 |
| sword_vs_hammer/steep_ramps | 52 (240) | 53 (120) | 51 (120) | 24.93 | 31.94 | 0.67 | 3.93 | 100% | 0.0 | 0 | 60 | 0 | 49 | 0 |
| sword_vs_hammer/twin_ledges | 51 (240) | 52 (120) | 51 (120) | 26.13 | 34.63 | 0.65 | 4.49 | 100% | 0.0 | 0 | 64 | 1 | 74 | 0 |
| sword_vs_shield/bounce_pads | 48 (240) | 50 (120) | 47 (120) | 23.18 | 26.77 | 0.32 | 0.42 | 100% | 0.0 | 0 | 11 | 2 | 0 | 0 |
| sword_vs_shield/center_block | 50 (240) | 48 (120) | 52 (120) | 22.92 | 27.17 | 0.32 | 0.42 | 100% | 0.0 | 0 | 21 | 2 | 3 | 0 |
| sword_vs_shield/ice_rink | 55 (240) | 62 (120) | 48 (120) | 22.65 | 26.44 | 0.32 | 0.42 | 100% | 0.0 | 0 | 17 | 4 | 3 | 0 |
| sword_vs_shield/open | 50 (240) | 52 (120) | 49 (120) | 22.92 | 26.27 | 0.32 | 0.42 | 100% | 0.0 | 0 | 11 | 3 | 0 | 0 |
| sword_vs_shield/pendulum | 56 (240) | 63 (120) | 49 (120) | 22.9 | 26.66 | 0.32 | 0.42 | 100% | 2.2 | 2 | 11 | 4 | 0 | 0 |
| sword_vs_shield/spike_pit | 51 (240) | 52 (120) | 51 (120) | 22.65 | 27.52 | 0.32 | 0.42 | 100% | 3.7 | 4 | 10 | 6 | 1 | 0 |
| sword_vs_shield/steep_ramps | 45 (240) | 42 (120) | 48 (120) | 22.89 | 27.27 | 0.32 | 0.42 | 100% | 0.0 | 0 | 12 | 2 | 1 | 0 |
| sword_vs_shield/twin_ledges | 50 (240) | 48 (120) | 51 (120) | 25.69 | 31.03 | 0.32 | 0.42 | 100% | 0.0 | 0 | 32 | 26 | 20 | 0 |
