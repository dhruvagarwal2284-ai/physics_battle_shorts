# Arenas: research notes (views, psychology, symmetry)

Date: 2026-11-01. Everything below was measured or cited, not guessed. Where the evidence is weak, it says so.

## 1. What the genre data says

Source: `yt-dlp --flat-playlist` view counts. Earclacks has 600 Shorts (median 135K) and Medieval Spheres has 426 (median 110K).

- Both top channels use ONE plain arena: a flat bright square with no obstacles and no backdrop (frames checked: Earclacks QFGKU_0eZsU, Medieval Spheres xRkeb09lLLE). Their views come from the matchup, not the scenery.
- Formats that change the arena's situation beat plain duels from the same period. Each video is compared with the median of its ±15 neighbouring plain videos, because the channel's views fell about 9x over time:

  | format (Earclacks) | n | same-era ratio |
  |---|---|---|
  | 100-ball swarm ("100 X VS ...") | 11 | x3.3 |
  | "When will X clip out?" (the arena boundary is the subject) | 2 | x2.3 |
  | 1v8 | 5 | x2.2 |
  | gravity balls | 10 | x2.0 |
  | Block Breaking Race (two IDENTICAL side-by-side lanes) | 5 | x1.5 (best two x4.6 = 4.1M, x3.2) |
  | 1K damage in 60 s | 6 | x1.35 |

- Habituation: the median of Earclacks' plain duels went from 394K (oldest 150) to 43K (newest 100). The same picture every day loses novelty. Arena rotation is a cheap novelty lever, but only if each arena can be read instantly.
- Our channel: 7 uploads, 240–1782 views (center_block x4, open x2, steep_ramps x1). That is far too few to rank arenas, because the noise is much bigger than any arena effect. To measure it, log "viewed vs swiped away" per arena from YouTube Studio and compare after about 10+ uploads per arena.

## 2. Psychology → arena rules

1. **Processing fluency decides the swipe.** People like what is easy to process: symmetry, figure–ground contrast, simple form (Reber, Schwarz & Winkielman 2004). Contrast only affected liking at SHORT exposures of 0.3–1 s (Reber & Schwarz 2001), which is the length of the Shorts feed decision. So frame 0 must be readable at once: two bright fighters on a quiet ground, a symmetric frame, and at most one new element. Any backdrop must stay darker than the obstacles and never use a team hue.
2. **Suspense beats surprise.** Hitchcock's bomb under the table: show the danger and the wait becomes tense. A hazard visible from frame 0 (spikes, the log) turns every approach into "will he get knocked in?". The flip side is Chekhov's gun: a hazard on screen must actually fire in most fights (measured: spikes 5–11 hits/fight, log 1–10).
3. **Near misses hold attention.** Near misses raise the urge to keep going even though they feel worse than clear misses (Clark et al. 2009, Neuron), with a peak around 30% near-miss frequency. Ricochet geometry (ledges, ramps, pads) creates them. Measured near misses per fight depend more on the matchup (bow fights 6–10, melee vs melee 1.5–4) than on the arena.
4. **One new idea per arena.** Liking peaks at moderate novelty and complexity (Berlyne's inverted U). Keep the familiar frame (header, HUD, board) and add ONE novel element per arena: theme + one mechanic. Never stack spikes + ice + pads.
5. **Underdog effect plus "power = up".** Observers back the disadvantaged side and credit it with more effort (Vandello et al. 2007), and higher position reads as more power (Schubert 2005). A fighter that starts or ends up low reads as the underdog, and an upset feels great. This only works if the low side can really win (measured below: it can).
6. **Perceived fairness ≠ balance.** "Prioritize fairness over balance". Players (viewers) judge from what they see (Level Design Book, map balance). A viewer judges fairness from the first frame, not from our 160-seed statistics.
7. **Sense of place.** Each map needs its own look so it is recognisable (Gamasutra multiplayer map guidelines #10). Distinct backdrops give distinct thumbnails in the profile grid, and repeated exposure to a recognisable look builds familiarity (mere exposure).

## 3. Symmetric vs asymmetric: measured side bias

Probe: `arena_probe.js` (scratch). Per arena × 6 matchups, 160 seeds, no abilities. It compares fighter_a's win share with the layout normal vs mirrored. Mirroring was forced on in memory for arenas that don't mirror. `open` is the control, since mirroring it changes nothing.

| arena | mean side diff | max \|z\| | hits | near | lead chg | close ≤25 HP | decided late | 1st hit (s) | max gap (s) |
|---|---|---|---|---|---|---|---|---|---|
| open (control) | 4% | 0.7 | 15.4 | 5.2 | 1.43 | 40% | 53% | 2.0 | 5.4 |
| center_block | 6% | 1.4 | 14.6 | 5.1 | 1.45 | 36% | 54% | 2.1 | 8.1 |
| steep_ramps | 9% | 2.1 | 14.4 | 5.5 | 1.32 | 35% | 54% | **3.5** | 8.3 |
| twin_ledges | 7% | 1.7 | 13.8 | 4.9 | 1.26 | **25%** | **46%** | 1.9 | **8.9** |
| bounce_pads | 5% | 1.4 | 15.1 | 5.0 | 1.43 | 38% | 53% | 2.3 | 6.9 |
| ice_rink | 6% | 1.5 | 15.4 | 5.2 | 1.32 | 35% | 51% | 2.6 | 7.0 |
| spike_pit | 7% | 1.6 | 14.2 | 5.1 | 1.42 | 39% | 56% | 1.9 | 5.7 |
| pendulum | 5% | 1.6 | 14.2 | 4.4 | 1.22 | 34% | 46% | **1.1** | 5.0 |

- **No arena has a measurable side advantage.** All values sit at the noise floor: |z| ≤ 2.1 across 48 tests, where about 2 values above 2 are expected by chance. Fighters roam the whole board, so start-side geometry barely matters. Asymmetry is mechanically safe here. The only risk is perception.
- steep_ramps lands its first hit at 3.5 s, which is AFTER the 2–3 s swipe window. Pendulum is fastest (1.1 s).
- twin_ledges has the fewest close finishes and the longest hitless gaps, so it is the least suspenseful arena.

### Which arenas should be which

- **Keep symmetric ("neutral courts"): open, center_block, steep_ramps.** These carry the genre's core plain duel. center_block's 0.12 ledge tilt is fine; it reads as rough stone, not as favouritism.
- **Symmetric geometry with a moving asymmetry that resolves: pendulum, ice_rink.** The log's swing side changes every second, so nobody "owns" it.
- **Asymmetric with a trade-off, mirrored per battle: spike_pit, bounce_pads.** These are correct as they are. One side has the spiked wall or the bumper and the other side has the perch, so each side gets something.
- **twin_ledges: asymmetric with NO mirror.** The high ledge is always on the left, so the right-hand fighter (the bow in every *_vs_bow matchup) always gets the low side. Statistically harmless, but the same picture repeats every time, and to a viewer that reads as "the map favours the left". Fix: `mirror: "seeded"` plus a re-tune. It has no uploads yet, so no published battle changes.

### Rules for an asymmetric arena that won't look unfair

1. Make the environment asymmetric, never the start: both fighters start at the same height and the same distance from every hazard.
2. Every advantage needs a visible cost on the same side (high perch = exposed and near the ceiling; spike wall on one side, bumper on the other).
3. Mirror one-sided features per battle from the seeded stream (already the rule), so across a series each side gets each feature.
4. Only ONE asymmetric element per arena, with the rest of the frame symmetric. A symmetric frame keeps the image fluent; the single break gives the eye a focal point.
5. Nothing asymmetric should decide the first 2 s (first hit, first hazard contact). First impressions anchor the fairness judgement.
6. Balance visual weight: a big feature on one side gets a counterweight on the other (backdrop or a small feature).
7. Prefer DYNAMIC asymmetry that flips over static asymmetry: a swinging log, a seesaw that tips toward whoever is on it, a lift. It looks lively and is fair by construction.

## 4. Backdrops (made, not downloaded)

`assets/backgrounds/`: castle_hall, dungeon, ice_cave, timber_hall (972x1250 = the arena interior), generated by `gen_bg.py`.

- Made rather than downloaded. Packs would mismatch our 11-px sprite grid and palette, carry licence and Content ID risk, and other channels use the same packs.
- Same 11-px pixel grid as the sprites, flat 2–4 tones, no gradient, glow or vignette (house style).
- Every tone sits between the page bg #16171b and the obstacle fill #2c2f36, so fighters, HP circles and stone stay on top. There is no hue near the team colours.
- Exact left-right mirror symmetry, so no backdrop needs to follow the seeded mirror.
- Mapping: center_block → castle hall, spike_pit → dungeon, ice_rink → ice cave, pendulum → timber hall (the log hangs from its roof beam, which explains it).
- Keep open and steep_ramps plain. That keeps a neutral court in the rotation and gives an A/B control for "do backdrops change swipe-away?".

Mockups (real engine frames, with the flat arena fill colour-keyed and swapped for the backdrop): `docs/arena_mockups/*_before_after.png`.

NOT wired into the renderer yet. Wiring it means drawing the PNG in `paintStatic` instead of the fill + grid when the arena has a `backdrop` id. That is presentation-only, so outcomes stay bit-identical, but it touches the live render path, so it belongs in the dev copy.

## 5. Arena ideas ranked by the evidence

1. **Ring-out / pit platform:** a floating platform where falling off is the big risk. This is the "clip out" interest (x2.3) plus a hazard visible from frame 0 (suspense). Symmetric.
2. **Closing walls:** the side walls creep inward over the fight. The visible clock is Hitchcock's clock, it gives guaranteed escalation, and it kills stalemates. Symmetric. The walls are kinematic bodies moved by physics, not keyframed sprites.
3. **Seesaw:** a centre pivot platform. Dynamic asymmetry that is fair by construction.
4. **Split-lane race:** two identical lanes (the Block Breaking Race analogue). This is a new FORMAT, not an arena; it was Earclacks' biggest arena-type hit. It is a bigger build.
