# Physics Battle Shorts

Generates vertical (9:16) YouTube Shorts of 2D physics battles between objects.
The MVP scenario is **Sword vs Bow**.

    node main.js generate --scenario sword_vs_bow    ->  output/sword_vs_bow.mp4

It also runs as a local **content-generation service** that n8n and Groq can drive
(`npm run engine`, port 3810). Groq only *chooses* a configuration from the registered
fighters, arenas and parameter ranges. The engine alone runs the physics, decides the
winner, renders, encodes and runs QA, with no LLM involved.
See **[docs/SERVICE.md](docs/SERVICE.md)** for the API, Groq, n8n workflows and the output audit trail.

The output is 1080x1920, 60 fps, H.264 with an AAC soundtrack. Each video runs
until someone is knocked out (roughly 19–52 s, median about 38 s) plus a short
result hold. The look aims for "small indie physics game", not "mobile ad":

- a flat charcoal page and a slightly lighter board, with a faint grid and a thin border
- a compact `SWORD [icon] VS [icon] BOW` header
- pixel-art sprites
- a flat HP circle plus a thin HP bar attached to each fighter
- a small floating damage number at every damaging impact (`CRIT!` above hard hits)
- plain `Damage: N` / `Arrows: N` text under the board
- a plain end-of-round card: `SWORD WINS` with HP LEFT, HITS and DAMAGE DEALT, over the frozen final frame

## Setup

Requires Node.js 20+ and FFmpeg (`ffmpeg` and `ffprobe` on PATH).

    npm install
    npx playwright install chromium-headless-shell

If FFmpeg isn't on PATH, set `FFMPEG_BINARY` (and `FFPROBE_BINARY`).
Fonts: `assets/fonts/Anton-Regular.ttf` (SIL OFL).

## Commands

    node main.js generate --scenario sword_vs_bow [--seed N] [--size 1080x1920|720x1280] [--fps 60] [--output file.mp4] [--no-audio]
    node main.js generate --plan battle.json [--output file.mp4]   # from a JSON battle plan (validated against the registry)
    node main.js simulate --scenario sword_vs_bow [--seed N]      # headless run, prints result + stats JSON
    node main.js report   --scenario sword_vs_bow [--from 1 --count 30]   # dev-only battle-quality report
    node main.js stills   --scenario sword_vs_bow --frames 0,600,1200 [--out dir]   # PNG frames for review
    node main.js list
    npm test                  # engine + video + service/API tests

Service (details in docs/SERVICE.md):

    npm run engine            # HTTP API on 127.0.0.1:3810 (needs ENGINE_API_KEY in .env for job creation)
    npm run health            # GET /health on the running engine
    npm run validate          # validate examples/battle_plan.json (or a given file) against the registry
    npm run generate:test     # known-good plan -> running engine -> MP4 -> QA -> prints the output folder
    npm run groq:test         # Groq -> structured JSON -> validation (no engine run; needs GROQ_API_KEY)
    npm run pipeline:test     # Groq -> engine -> MP4 -> QA (needs GROQ_API_KEY + running engine)

None of the CLI commands need Groq, n8n, a network or any API key.

`generate` exits 0 only if the MP4 passes ffprobe validation:

- codec, size and fps
- duration of 20–65 s and an exact frame count
- a clean decode
- an AAC audio stream
- five sampled frames that aren't blank, including the last

User errors (unknown scenario, missing FFmpeg) print `ERROR: ...` and exit 2.

## Art spec (one spec for every object)

The sprites are defined in `engine/shapes.js` (`pixelSprite`, `PIX`):

- every sprite is authored as a pixel grid of palette letters; the sword and bow are
  rasterised from simple shape rules, and the arrow is written by hand
- one pixel size for all objects (`PIX` = 11 logical px); sprites are drawn with
  nearest-neighbour scaling, so pixels stay crisp when rotated
- the same 1-pixel dark outline is generated automatically around every sprite
- flat fills only, with at most 3 tones per material; light comes from the top-left
- colliders are built on the same grid, so what you see is what collides (a test checks this)

## Physics

All movement comes from Matter.js rigid bodies: gravity (800 px/s²),
mass/inertia from part densities, friction, restitution and air drag. Fighters
tumble, bounce, tip over and lose energy by themselves. The game layer never
positions a fighter; it only adds:

- a seeded launch at the start
- **sword hops** (a seeded ballistic impulse, then physics takes over). The distance to the bow decides the kind:
  - far: a long, loose *approach* that often overshoots, bounces off a ramp or lands badly
  - within `strikeRange`: short, fast *strikes* with tighter aim and more spin, the sword's best range
  - after a landed hit it has to recover (`recoverAfterHit`) before it can attack again
- **bow hops**: small repositioning jumps. When the sword gets within `evadeRange` it
  jumps away (its only defence), which is how fights reset to long range
- **bow aiming**: the bow leads the target by the arrow's flight time (the target's
  velocity, plus its gravity drop when airborne), solves the ballistic launch angle,
  and turns toward it with a limited torque. Each shot carries a seeded aiming error
  that grows with the target's speed, so a resting sword is easy to hit and a
  tumbling one isn't. It fires only when its aim is close enough, or it gives up waiting.
- **bow rhythm**: a small seeded cycle of calm single shots, short 2–4 arrow bursts
  and pauses. There is a draw time before each shot, and any clean hit on the bow
  spoils the arrow it was drawing
- **recoil** on every shot (momentum-based, plus a small random spin)
- **knockback** on damaging hits, scaled by impact speed

The arena has two small corner ramps and one slightly tilted ledge
(`scenario.arena.obstacles`). Physically they're plain walls, so fighters slide
and bounce off them and arrows stick into them or ricochet.

### Sword navigation (why it no longer gets stuck low)

Diagnosed across 20 seeds before any change:

- The sword spent 34% of each fight stuck low under the bow, for up to 16 s at a time, in 18 of 20 fights.
- 54% of its climbing hops struck the ledge within 0.35 s, and 44% of those hit its flat underside.
  The ledge acted as a ceiling over the lower arena.
- About 1 in 4 hops off the floor hit the floor again within 0.12 s. The full launch spin,
  applied while the blade lay flat, levered its tip into the ground.

Fixes, all physical:

- **Ledge geometry**: bevelled top corners and a shallow V-shaped keel underneath
  (`bevel`, `keel`), with lower friction. A hit from below now meets a sloped face,
  so the contact normal pushes the sword sideways round the ledge instead of stopping it.
- **Take-off**: lift the sword 3 px off the surface along the contact normal and
  apply the hop's spin ~0.07 s later, once it's airborne (`nav.spinDelay`).
- **Obstacle-aware hop aim**: if the arc (with a margin for the blade) would pass
  through the ledge, the sword picks a higher arc or a hop to beside the ledge's end.
  This only changes the aim point and flight time; it's still one impulse, then gravity.
- **Escape**: one impulse, only when the sword has been low with the bow well above
  it for 1.8 s *and* a normal hop has already failed. The impulse is moderate
  upward, out from under the ledge (far enough for the whole blade to clear it),
  plus a seeded tumble, with a 2.2 s cooldown. It can still fail and simply re-arms.
- **Weak pursuit**: a gentle pull toward the bow (up to 140 px/s²), only when
  more than 520 px away. It never overrides velocity.

Sword navigation over seeds 1–60 (before → after):

| | Before | After |
|---|---|---|
| Stuck time (stretches over 3 s) | 34% of the fight | 2% |
| Longest stuck stretch | 16 s | 4.4 s |
| Time in the upper half | 20% | 32% |
| Escapes per fight | 0 | ~3.8 |

Arrows are real bodies. They leave along their true launch velocity (which
includes the bow's own motion) and stay aligned to their velocity in flight.
What happens next depends on the impact:

- a head-on hit into a wall sticks at the arrival angle
- a fast, shallow wall hit ricochets once and keeps flying (it can still hit)
- a hit on the bow's grip or limbs embeds at the impact angle and rides along with the fighter
- a hit on a weapon, or a glancing hit, bounces off physically

Litter is capped. Loose, stuck and embedded arrows fade out after a
configurable lifetime, and anything leaving the arena is removed.

## Damage (from the collision only)

    damage = power × clamp((μ·v / refImpulse)^0.6) × angleFactor × heat × (1 − resistance)

- μ is the reduced mass of the two bodies, and v is the closing speed of the
  contact points along the collision normal (spin included)
- `angleFactor` = 0.45 + 0.55 × (normal speed ÷ total relative speed) for melee,
  and 0.5 + 0.5 × head-on-ness for arrows, so glancing blows do less
- a hit counts only if it lands on a vulnerable part with the sword's
  blade/guard or the arrow's head, above a minimum impact speed
- **hit class**, from the same numbers:
  - `glancing` is oblique or soft, shown with a smaller grey number
  - `normal`
  - `solid` is a square, hard impulse
  - `critical` is an impulse above `critFactor`, which is rare
- **heat** = 1 + `perHit` × (total hits by *either* fighter) + `perSecond` ×
  (seconds after `from`), capped at `max`. It is the same for both fighters and never
  looks at who is ahead, so there's no rubber-banding (a test checks every hit
  against this neutral formula). Late exchanges carry more weight for whoever lands
  them, so a fighter on low HP can still win with one good hit. The bottom
  `Damage:` counter shows the sword's base power × heat.

## Battle-quality report (development only)

    node main.js report --scenario sword_vs_bow --from 1 --count 30   # one row per seed + aggregate
    node main.js report --scenario sword_vs_bow --seed 31 --json

Per battle it reports:

- winner, duration, remaining HP, hits, damage by fighter, largest hit
- critical hits and hit classes, near misses, projectiles, ricochet hits
- major events and chained hits
- **lead changes**
- **decided_at**: the fraction of the fight after which the eventual winner was never behind again
- **gap_at**: the winner's HP lead at 25/50/75 %

Near misses are real closest approaches (arrow tip within 60 px of the HP circle,
or a sword strike within 70 px) that didn't hit. They get a quiet whiz sound at
the moment of the pass and nothing on screen.

Current tuning over seeds 1–60:

- 31 sword / 29 bow wins; 57 by knockout, 3 on time
- fights last 19–52 s (median 38 s)
- winner HP ≤ 25 in 22 fights; ≥ 60 in 9
- the result is still open past 60 % of the fight in 36 of 60
- 1.45 lead changes per fight on average

## Pipeline

    scenario JSON + data/objects.json          (CLI)  or  validated plan -> registry.resolve()   (service)
      -> Node pre-pass: full headless battle (result, exact length, combat-event log)
      -> Playwright headless Chromium: the same battle on an HTML5 canvas,
         6 pages render contiguous frame ranges in parallel
         (canvas pixels only -> no browser chrome, no desktop)
      -> JPEG q0.95 frames piped to FFmpeg (libx264 crf 18, yuv420p) per range -> concat
      -> soundtrack synthesised from the event log (video/audio.js) -> AAC mux
      -> ffprobe validation -> output/<scenario>.mp4   (service: output/<date>/<job_id>/video.mp4 + QA gate)

No frame files are written to disk. The CLI and the service share one pipeline
(`video/produce.js`).

## Architecture: combat logic -> events -> feedback

| Module | Role |
|--------|------|
| `engine/battle.js` | Physics and combat logic on Matter.js. It emits typed events and never draws. |
| `engine/events.js` | Event bus plus a frame-stamped log. Event types: `HIT`, `CRITICAL_HIT`, `BLOCK`, `DEFLECT`, `BOUNCE`, `HEAVY_IMPACT`, `LOW_HEALTH`, `DEFEATED`, `FIRE`, `STICK`, `CLASH`, `LUNGE`, `FIGHT`, `TIME_UP` |
| `engine/fx.js` | Restrained feedback: damage numbers, a small pixel flash, a few pixel chips, a sprite hit-flash, HP-bar easing, and a tiny shake / 50–70 ms hit-stop only on heavy hits and crits |
| `engine/renderer.js` | Flat Canvas 2D. It reads body poses and fx state and never mutates them. |
| `video/audio.js` | Simple physical SFX (bow release, arrow thwack, light/heavy metal impact, deflection clink, wall tap, final clatter) placed at `event.frame / fps`. No music or stingers. |

## Determinism

The same seed produces the same battle, bit for bit, in Node and in Chromium.
The two V8 builds return different last-bit results for `Math.sin/cos/atan2`.
Chaotic rigid-body physics amplifies those differences into different battles,
so `engine/detmath.js` installs fdlibm ports that use only IEEE-exact
arithmetic. Matter.js ids are reset for each battle, and all randomness comes
from seeded mulberry32 streams. Tests check that the browser and Node
summaries match exactly.

## Tuning

- `data/objects.json`: per fighter: hp, color, density, restitution, friction, start position, launch.
  - Sword weapon: basePower, powerGrowth, minImpactSpeed, knockback, and a `hop` block (interval, jitter, flight time, aim error, lead, standoff, spin).
  - Bow weapon: damage, fire interval (with jitter), `aim` torque limits, volley growth, `maxActive`, spread, arrowSpeed, recoil, stunOnHeavy, and a `hop` block.
  - Arrow: density, stick rules, embed depth, and the loose/stuck/embedded lifetimes.
- `scenarios/sword_vs_bow.json`: seed, timing, gravity, wall bounce, `maxLitter`, damageModel, and `fx` overrides.
- `engine/layout.js`: layout and the restricted palette.

Adding an object: write `engine/objects/<name>.js` exporting `build(Matter, x, y, stats)`,
a `sprite` made with `S.pixelSprite(...)`, `hub`, and (for ranged fighters) `muzzle`.
Add its stats to `data/objects.json`, add a `<script>` tag in `web/index.html`,
and register it in `engine/objects/index.js`.

## Not yet built (by design)

Other matchups (the registry is ready for them), LLM-written titles, analytics
feedback, and enabled YouTube upload. The upload is prepared in the phase-3 n8n
workflow but disabled, and fixed to private.
