# Physics Battle Shorts

Generates vertical (9:16) YouTube Shorts of 2D physics battles between objects.
The MVP scenario is **Sword vs Bow**.

    node main.js generate --scenario sword_vs_bow    ->  output/sword_vs_bow.mp4

It also runs as a local **content-generation service** that n8n and Groq can drive
(`npm run engine`, port 3810). Groq only *chooses* a configuration from the registered
fighters, arenas and parameter ranges. The engine alone runs the physics, decides the
winner, renders, encodes and runs QA, with no LLM involved.
See **[docs/SERVICE.md](docs/SERVICE.md)** for the API, Groq, n8n workflows and the output audit trail,
and **§8 Operations** there for the twice-daily 00:00 + 16:00 IST automation (start/stop, disabling uploads,
the schedule switch, recovery, OAuth renewal).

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

    node main.js generate --scenario sword_vs_bow [--seed N] [--size 1080x1920|720x1280] [--fps 60] [--output file.mp4] [--no-audio] [--no-music]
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

Daily automation (n8n; details in docs/SERVICE.md §5 and §8):

    npm run n8n:build         # regenerate n8n/*.json (production_daily.json, production_error_alert.json, legacy phase 1-3)
    npm run n8n:setup         # import into the local n8n + wire credentials (n8n stopped); never activates the schedule
    npm run n8n:status        # imported / published workflows and required credentials
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\install-startup-tasks.ps1   # engine + n8n at logon
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\stop-services.ps1           # stop both now

Uploads stay off until `.env` has `YOUTUBE_UPLOAD_ENABLED=true` (default `false`, visibility default `private`).

Instagram Reels cross-post (after each successful YouTube upload; off by default; setup in docs/INSTAGRAM_SETUP.md):

    npm run instagram:connect # one-time: saves a non-expiring Page token + IG account id into .env (prints no secrets)
    npm run instagram:check   # read-only: token valid? which account? publishing quota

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

### Hazard and material arenas

Four more arenas (`registry/arenas/`, engine code in `engine/arena.js`, pixel art in
`engine/arena_art.js` + `engine/renderer.js`). The four stone arenas are untouched and stay
bit-identical (`tests/fixtures/old_arenas_sha1.json`).

| arena | what it does |
|---|---|
| `spike_pit` | sunken pit and one side wall lined with steel spikes; a hard landing on them hurts |
| `bounce_pads` | rubber mats on coil springs (ramps, floor, one wall) that throw fighters back up; no damage |
| `ice_rink` | near-frictionless ice floor, long ramps and a hump; fighters slide and spin out; no damage |
| `pendulum` | a heavy log swinging on two chains from the ceiling; a hard hit from it hurts |

- Hazard damage comes from the impact speed (threshold, cap, per-fighter cooldown). It counts
  for the opponent only when the fighter was knocked straight into it; otherwise it is nobody's
  (small grey `SPIKES -N` / `LOG -N`, in neither Damage counter). It is 0-17 % of all damage
  depending on arena and matchup (most in spike_pit / pendulum against the bow).
- One-sided layouts are mirrored per battle from a separate seeded stream (no start-side bias).
- A fighter standing on the swinging log steps off its end instead of hopping into it at an
  enemy below (it could otherwise ride the log for a whole fight).
- Balance is per arena and matchup (`balance_by_scenario`, multipliers 0.7-1.1). Tuned on seeds
  1-240, checked on unseen seeds 241-360: first-fighter wins 43-58 %, 92-100 % KOs.

### Weekly weapon leaderboard

An extra Sunday post (YouTube Short + Instagram carousel), off by default
(`LEADERBOARD_ENABLED=false`). See `docs/LEADERBOARD.md` for what it counts, the API, the n8n
workflow and the go-live checklist.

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
  them, so a fighter on low HP can still win with one good hit.

**Bottom stats.** These are per fighter, in the fighter's colour, on its side.

| Element | Meaning | Source |
|---|---|---|
| `Damage: N` (main) | total damage dealt so far | the sum of that fighter's real damage events (`HIT`, `CRITICAL_HIT`, direct `ABILITY_HIT`); it equals `result.json` `damage_by` |
| `+N` (popup) | exactly what one hit dealt | the event's `amount`, including physics variation and ability modifiers |
| `DMG ~X` (small, dim) | the weapon's nominal hit right now | the registered base (sword `basePower` 8.5, bow `damage` 6.8) × the current heat |
| `Arrows: N` (bow) | arrows fired so far | the engine's `arrowsFired` |

The `DMG` value has a "~" because the base is only the scale. Every real hit multiplies it by the impact factor (impulse relative to a typical hit, 0.4–1.9) and by the angle factor. Over 60 seeds, a hit's actual damage relative to `DMG` has these quartiles:

- sword: 0.78 / 0.99 / 1.24
- bow: 0.61 / 0.85 / 1.10

`DMG` grows with heat, starting at ~9 and ~7.

## Abilities (fantasy moves on top of the physics)

Abilities are registered capabilities, stored in `data/abilities.json`.
`engine/abilities.js` runs them. It contains only generic physical components and
never names a weapon or an ability. With no abilities configured the engine never
creates the system, so ability-free battles are bit-identical to before (a test
checks this, and seeds 1–30 were compared by hash).

Each ability is built from components, and every component acts on real bodies:

| Component | What it does physically |
|---|---|
| `impulse` | One velocity change applied to the owner, e.g. a dash toward the enemy's predicted position |
| `radial_impulse` | A shockwave that shoves enemy bodies and projectiles away from a point. Strength falls off with distance. It can shake stuck arrows loose. |
| `area_hazard` | A zone that exists for a set time. Inside it: an updraft (upward force), drag, and optional burn ticks. |
| `projectile_spawn` | Extra projectile bodies with their own gravity scale and a limited homing force, so they curve and can be dodged |
| `projectile_modifier` | Changes the owner's next shots, e.g. pierce (non-solid contact through the weapon, with a speed loss) or a speed multiplier |
| `status` | Temporary gravity scale (below 1 floats, above 1 drags down), restitution or friction (material change, restored afterwards), action lock, or a reflect window (an elastic mirror bounce about the contact normal; the projectile changes owner). A status put on the enemy counts as the ability connecting. |
| `damage_over_time` / `direct_damage` | Small, capped damage tied to a zone or shockwave. It doesn't raise heat and doesn't count as a hit. |

The registry holds 11 abilities across the four fighters (table in
`docs/SERVICE.md` §3). `self_buff: true` marks a pure self-buff (e.g. Second
Wind), which never reports MISS; `visual_effect.overlay: "ring"` draws a pixel
ring around a fighter while that ability's status is live.

The engine never teleports anything and never sets a position. Every effect is a
velocity change or a force.

**Triggers.** Supported triggers: `ON_COOLDOWN_READY` (with distance and
incoming-projectile conditions), `ON_HEAVY_HIT`, `ON_CRITICAL_HIT`, `ON_LOW_HEALTH`,
`ON_PROJECTILE_HIT`, `ON_PROJECTILE_MISS`, `ON_LANDING`, `ON_BOUNCE`, `ON_BLOCK`,
`ON_DEFLECT`, `ON_DEFEAT_NEAR` and `ON_RANDOM_WINDOW`. Abilities use their own
seeded RNG stream, so the same seed and configuration always give the same battle
(verified in Node and Chromium).

**Limits.**

- Each ability declares a cooldown, a duration, and `limits` (max speed, radius,
  damage, simultaneous instances).
- Every value must sit inside the ability's limits, and those limits must sit
  inside the engine `CAPS`.
- A definition that breaks this is rejected at load time.
- At most 2 abilities per fighter.

**Registry.**

| Ability | Weapon | Trigger | Cooldown | Effect |
|---|---|---|---|---|
| `flame_slash` | sword | ready and within 340 px | 8 s | Shockwave shove plus a 1.6 s fire zone (updraft and burn, max 6 dmg) |
| `lunge` | sword | ready at 520–900 px | 12 s | Dash impulse toward the bow's lead point, with gravity at 0.35× for 0.6 s |
| `arcane_volley` | bow | ready and at least 350 px away | 10 s | 3 homing bolts: low gravity, 0.4× damage, 1.6× knockback |
| `piercing_arrow` | bow | the sword blocks an arrow | 10 s | The next arrow passes through the blade or guard (−20 % speed) |
| `earthquake` | hammer | a hard landing | 8 s | A ground shockwave that also frees stuck arrows. Not selectable until a hammer fighter exists. |
| `reflect` | shield | an incoming projectile | 6 s | A 0.8 s elastic reflect window. Not selectable until a shield fighter exists. |

Balance: I tested 80 seeds per pairing.

- Mirrored kits ranged from 35/80 to 47/80 sword wins; with no abilities it was 48/80.
- Abilities account for only 3–10 % of all damage.
- These figures were re-measured after the wind-ups were added.
- Basic combat still decides fights: the ability damage share is also covered by a test.

**Visuals** stay in the existing pixel style, with nothing full-screen and no bloom:

- a short name tag above the fighter;
- a burst of pixel chips;
- a flickering pixel ember field for zones;
- square-pixel trails and two faint tinted afterimages for a dash;
- tinted sprites for magic or piercing arrows;
- a dotted pixel ring for reflect.

Each ability names a short procedural sound (`video/audio.js`).

Events emitted: `ABILITY_READY`, `ABILITY_WINDUP`, `ABILITY_TRIGGERED`, `ABILITY_HIT`,
`ABILITY_MISSED`, `ABILITY_EXPIRED`, `ABILITY_COOLDOWN`.

`result.json` gains three fields:

- `ability_loadout`: the chosen kit.
- `abilities`: per fighter, `{assigned, used, hits, misses}`, counted from the events.
- `ability_stats`: per ability.

### Making abilities readable (presentation)

The UI is built so the viewer learns the rules just by watching: anticipation, then action, then consequence. Every element reads the real engine state or events. Nothing is timed by the UI on its own.

**Opening and ending (shipped: cold open).** Every scenario has `timing.cold_open: true` and `timing.result_hold: 1.8`, copied from the genre's top channel (no countdown, fighters already moving on frame 1, video ends right after the result):

- The video starts on the frame before the launch: no countdown, no 0.6 s intro hang. A pixel `WHO WINS?` line (`layout.hook`) sits over the upper arena for the first 1.6 s, fully visible on frame 0, which is also the thumbnail / Reel cover (both fighters at 100 HP).
- The video ends `result_hold` s after the KO (was `outro` = 3.5 s): the loser drops for 0.9 s, then the result band shows for 0.9 s, so the Short loops back to the start quickly.
- Both are presentation only: the fight clock, the time limit and escalation (`outro`) are unchanged, so every battle has the same events and outcome, just earlier in the video (tests in `tests/presentation.test.js`; 180/180 identical over 30 seeds x 6 matchups). Set `cold_open: false` to get the countdown below back.

**Countdown (off while `cold_open` is true).** `scenario.timing.countdown` sets the stages. The default is `3, 2, 1, FIGHT!`, with 0.75 s per stage.

- The countdown adds a short pre-roll: 3.1 s with a loadout to show, 2.5 s without one (`lead_no_abilities`).
- The fight keeps its own clock (`state.clock`), so it is the same battle as before, just shifted.
- With `countdown: false`, a battle is bit-identical to the old engine.
- `stages` can be changed, e.g. `["READY","3","2","1","GO"]`.
- The countdown is drawn in pixel type in the empty top band of the arena, with a quiet tick sound.

**Loadout card.** During the countdown, a compact two-column card sits in the empty lower arena. Each fighter's name appears above its abilities, shown as icon plus registered `display_name`. A fighter with no abilities shows `NO ABILITIES`. The card fades out at FIGHT!.

**HUD rows.** Above the arena on each fighter's side there is one compact row per ability: `[icon] SHORT-NAME` plus an 8-segment pixel meter.

- The meter is the engine's real cooldown progress (`slot.progress`).
- While charging, the icon and name are dimmed.
- READY shows as white `READY` text. It blinks with a pulse of the icon and a quiet two-blip sound for about 0.5 s after `ABILITY_READY`.
- Abilities with charges show `×N`.
- The header moves up 86 px to make room, but only when abilities exist.

**Engine states.** Each slot has `state`, one of LOCKED, CHARGING, COOLDOWN, READY, WINDUP, ACTIVE, EXPIRED.

- CHARGING is the first charge; COOLDOWN is after a use.
- `progress` is 0 to 1, taken from the real timers.

**Telegraph.** An ability with `windup` > 0 commits when its trigger conditions hold, then fires after the wind-up (0.25–0.3 s here). During that time the engine is in `WINDUP` and a short telegraph is drawn. The fighters keep moving, so the ability can still miss. The kind comes from `ui.telegraph` in the registry:

| Telegraph | Look | Used by |
|---|---|---|
| `gather` | pixel rings converge on the origin | flame slash |
| `aim` | an outlined dotted line toward the enemy | lunge |
| `charge` | three pixels light up along the aim, and the sprite flickers in the ability colour | arcane volley |
| `shake` | ground pixels jitter | earthquake |
| `ring` | a ring closes around the fighter | reflect |

**Activation label.** The registered display name appears near the fighter, e.g. `FLAME SLASH!`, and fades after 0.9 s.

- An extra line shows the consequence from the events: `-N` for ability damage, `HIT`, or `×3` for a volley.
- A dim `MISS` appears when `ABILITY_MISSED` arrives.
- Labels are clamped inside the arena.

**Result card.** When abilities were in play, it adds one line: `ABILITIES USED`.

All of this is generic. The registry's `ui` block (`short`, `icon`, `telegraph`) plus `display_name` and `visual_effect.color` drive it. No UI code names an ability, and a test checks that. Icons are authored 7×7 pixel art with the standard outline, in `engine/glyphs.js`, along with a 5×7 bitmap font. The available icons are `flame`, `dash`, `bolt`, `burst`, `pierce`, `quake`, `ring`, `crest`, `wind`, `anchor` and `spiral`.

Adding an ability means adding a JSON entry built from existing components. If
it passes validation, the API, the Groq schema and the n8n flow pick it up with
no code changes.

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
| `engine/abilities.js` | Generic ability components (impulses, zones, spawned or modified projectiles, statuses), triggers and limits. Created only when abilities are configured. |
| `engine/events.js` | Event bus plus a frame-stamped log. Event types: `HIT`, `CRITICAL_HIT`, `BLOCK`, `DEFLECT`, `BOUNCE`, `HEAVY_IMPACT`, `LOW_HEALTH`, `DEFEATED`, `FIRE`, `STICK`, `CLASH`, `LUNGE`, `FIGHT`, `TIME_UP`, `COUNTDOWN`, and the `ABILITY_*` events |
| `engine/fx.js` | Restrained feedback: damage numbers, a small pixel flash, a few pixel chips, a sprite hit-flash, HP-bar easing, and a tiny shake / 50–70 ms hit-stop only on heavy hits and crits |
| `engine/glyphs.js` | 5×7 pixel font and the authored 7×7 ability icons (outlined like the sprites) |
| `engine/renderer.js` | Flat Canvas 2D. It reads body poses and fx state and never mutates them. |
| `video/audio.js` | Simple physical SFX (bow release, arrow thwack, light/heavy metal impact, deflection clink, wall tap, final clatter) placed at `event.frame / fps`, plus the music bed mixed under them (ducked on every impact). `music: false` gives the SFX-only track, bit-identical. |
| `video/music.js` | Procedural chiptune music bed, seeded per battle (key, 136-150 BPM, progression, bass pattern, lead motif). Starts on frame 0; layers rise on bar lines as the lowest current HP drops (lead/snare, double time at <= 50%, key lift at <= 25%), a fill every 4 bars and a breakdown every 8; stops at the KO with a short victory sting. Reacts only to the fight so far, never to the result (tested). Fills the ~25% dead air an SFX-only Short has between hits. On by default (`render.music`, CLI `--no-music`). |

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

Other matchups (the registry is ready for them), LLM-written titles and analytics
feedback. YouTube upload is implemented in the production n8n workflow (idempotent,
switch and visibility in `.env`, default off and private); see docs/SERVICE.md §8.
