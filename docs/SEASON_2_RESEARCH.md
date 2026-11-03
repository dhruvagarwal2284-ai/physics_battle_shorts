# Season 2 research: new weapons, new abilities, less repetition

Written 2026-11-02, the day after Season 1 started. Data came from `yt-dlp --flat-playlist` view counts
pulled on that day: Earclacks (654 Shorts) and Medieval Spheres (427). "Same-era ratio" means a
video's views divided by the median of its ±15 neighbouring uploads, because both channels' views
change a lot over time (see ARENAS_RESEARCH.md).

## 1. What the data says

| finding | numbers |
|---|---|
| A NEW weapon is the cheapest novelty | Matchups with a weapon never seen before: median **x1.19** (n=149). Its 2nd–3rd appearance: x1.07. Later appearances: **x0.89** (n=321). |
| Debut it against the flagship (Sword) | Earclacks' recent debuts vs Sword: Trident x2.27, Orb x2.05, Scimitar x1.74, Club x1.69, Rapier x1.65, Scroll/Potion x1.41. |
| Visible growth is the strongest single lever | "Growing ball" x9.3 (n=6), "Fibonacci ball" x4.0 (5), "Grower" x1.57 (24). "Super" (bigger, 500 HP) variants x1.3–1.5. |
| Big bodies and monsters beat small ones | Medieval Spheres: Ogre x1.88, Demon x1.61, Giant x1.32, Yeti x1.25; Wizard x0.71, Fairy x0.70. |
| Plain projectile/area weapons underperform | Flask x0.66, Shuriken x0.73, Boomerang x0.78, Torch x0.80, Crossbow x0.81, Staff x0.81. Sword x1.41. |
| Formats beat plain 1v1 | Free-for-all x3.0, 1v8 x2.0–3.1, "When will X clip out?" x1.5–3.1, "Can X deal 1K damage in 60 s?" x1.2–2.95, crusher x1.4. |
| Our channel | 9 public Shorts, 242–1,800 views, roughly flat. That is too few to rank anything, so the numbers above are the guide. |

Why our content feels repetitive: all 16 rendered battles are 1v1 between the same 4 weapons. They are
20–43 s long and use the same HUD, the same cold-open line and the same result card. Only 4 of the 8
arenas have a backdrop. In the feed, battle #12 looks like battle #3. The genre data points at three
fixes: new faces (weapon debuts), visible escalation, and format changes.

## 2. New weapons: candidates and fit with our engine

The engine supports `melee` and `ranged` fighters. A fighter is a sprite plus a collider
(`engine/objects/<w>.js`) plus stats (`data/objects.json`). Every weapon added grows the balance work.
With 4 weapons there are 6 matchups. With 6 weapons there are 15 matchups, i.e. 9 new matchups × 8
arenas = 72 balance cells (about one session per weapon, using the existing grid scripts).

Colour is a real constraint. The team hues in use are sword red (~3°), bow amber (~45°), hammer blue
(~210°) and shield green (~140°). That leaves two clean slots:
- **purple (~275°)**. The bounce-pad mat is muted violet, so it would have to move to another tone.
- **lime (~90°) or teal (~175°)**. Both sit about 35–45° from their neighbours: usable, but check by eye.

So 2 new weapons per season is the practical limit unless we recolour the existing ones.

| weapon | type | signature physics (no snowball) | engine work | ability ideas |
|---|---|---|---|---|
| **Flail** (recommended) | melee | A spiked ball on a REAL chain (Matter constraints, already used by the pendulum). The head whips, wraps and swings unpredictably. Damage comes from head speed, and that speed is genuine physics. | Medium-high: first multi-body fighter (handle + chain links + head). Needs a check that battle.js copes with a fighter made of several bodies. | Whirlwind (reuse), **Chain Snap**: the chain briefly goes stiff for a long lash (new `constraint_stiffen` status). |
| **Spear** | melee | Long reach and a thin tip as the only strike part. Strong at mid range, weak up close, which gives a new distance game. | Low (a sword-like compound). | **Skewer** (dash along the shaft, reuses `impulse`), **Pole Vault** (upward kick on landing, reuses ON_LANDING + `impulse`). |
| **Axe** | melee | Hammer-like heavy head with one cutting edge: edge-on hits crit and back-side hits are blunt (uses the angle factor that already exists). | Low (hammer clone + edge rule). | **Throwing Axe** (a spinning axe projectile, reuses `projectile_spawn`), Cleave (thunderclap-style). |
| **Bomber** (bomb thrower) | ranged | Lobbed bombs bounce and then explode after a fuse, pushing BOTH fighters (great on spikes/pendulum). Chaos that comes from physics. | Medium: per-projectile fuse, then the existing `radial_impulse`. | **Sticky Bomb** (sticks like an arrow), **Cluster** (3 small bombs). |
| **Crossbow** | ranged | One heavy, slow-reload bolt with high knockback. Bow vs crossbow is our first ranged-vs-ranged matchup. | Low (bow AI with new stats). | **Bolt Pin** (anchor_shot-like), **Piercing** (reuse). Genre data is weak (x0.81). |
| **Scythe** | melee | Wide curved blade that hooks: hits pull the enemy IN rather than knocking it away. | Medium: a new `pull` impulse direction. | **Reap** (pull + short bleed via `damage_over_time`). Genre data x0.81; take it for the visual, not the numbers. |
| Dagger | melee | Tiny, light, fast hops, gets knocked far. | Low. | **Bleed** stacks (`damage_over_time`, capped). Genre x0.83. |

**Recommendation for Season 2 (starts 2026-11-29, roster is frozen per season):** **Flail (purple)**
plus **Bomber or Spear (lime/teal)**. Flail is the most "physics" weapon the genre has and nothing on
our channel looks like it. Bomber adds area chaos that makes the hazard arenas pay off. Spear is the
cheap, safe second pick. Debut each one against the Sword in the Season 2 opening week, which now
shows the season-opening backdrop automatically.

## 3. New abilities

Generic components already in `engine/abilities.js`: `impulse`, `radial_impulse`, `area_hazard`,
`projectile_spawn`, `projectile_modifier`, `status` (gravity_scale / restitution / friction / reflect / action_lock),
`damage_over_time`, `direct_damage`.

**Abilities that need registry data only (no engine code):**
- **Splinter Shot** (bow/crossbow): 3 arrows in a fan with no homing. A cheaper, readable cousin of Arcane Volley.
- **Bleed** (sword/axe/dagger): ON_HEAVY_HIT → a capped `damage_over_time` (pixel drips).
- **Feather Step** (melee vs the bow): ON_COOLDOWN_READY with reflect's "projectile about to arrive" condition → a short hop plus low gravity, i.e. a dodge.
- **Shield Wall** (shield): `reflect` with a longer window but a 14 s cooldown (a defensive alternative to reflect spam).
- **Ground Slam** (hammer/axe): a downward dash + earthquake combo. It needs the ability to chain one ability into another, which is a small hook.

**New generic components worth building:** each one unlocks several abilities.
1. **`size_change` status (Giant Form):** scale the fighter's body ×1.3 for 4 s, mass included, then shrink back. This is the genre's strongest lever (growth) without a snowball: it is time-limited and on a cooldown. Visible, physical, readable.
2. **`tether`:** a spring constraint between the two fighters for ~1 s (Grapple / Chain Pull). Very physical and very readable.
3. **`spawn_obstacle`:** a short-lived stone block (Stone Wall) that blocks arrows, falls and tumbles, then crumbles.
4. **`pull`:** a radial impulse toward the owner (Reap, Gravity Well).

All of them follow the existing rules: registry entry, cooldown, caps, ability damage under ~10%,
ability-free battles bit-identical, pixel telegraph + label.

## 4. Making it less repetitive (ranked by lift ÷ effort)

1. **Season-opening backdrop (DONE today).** In the first 7 days of every season, all battles show a tournament ground: raised gate, banners, pennants and a crowd. It is presentation only. Season 1's opening runs until 2026-11-08 18:00 IST. After that, arenas show their own backdrops again.
2. **Visible escalation tied to the NEUTRAL heat.** The genre's #1 lever is growth. We can't let weapons grow on their own hits (that snowballs the early leader, which we ruled out). We can make every weapon visibly change as the shared heat rises: the blade gains a pixel step, the bow looses 2 arrows past heat X, the flail chain gets longer. It is equal for both sides and tuned per matchup. **Needs your OK:** it changes the simulation and requires a full rebalance.
3. **Weapon debuts vs Sword.** See section 2. Add a small pixel `NEW!` tag on the debut fighter. It is a pre-fight fact, so the no-spoiler rule allows it.
4. **A weekly special format (an extra slot, so the daily battles stay as they are):**
   - **1v3 / 1v8** ("Can a HAMMER beat 3 BOWS?"): x2–3 in the data. Needs multi-fighter support in battle.js (big work).
   - **"Can X deal 1,000 damage in 60 s?"** against breakable blocks or a training dummy: x1.2–2.95, the cheapest new format (no opponent AI needed).
   - **Free-for-all of all weapons**: x3.0. It also produces a fun leaderboard moment.
   - **Super battle** (both fighters giant, 300 HP): x1.3–1.5. Symmetric, so it's fair.
5. **Mid-fight arena events (neutral, timed):** at about 25 s, for example, spikes rise, the floor tilts or the walls close in (sudden death). This is the "clip out"/"crusher" interest, and it breaks up long same-feel middles.
6. **Rivalry facts as tags:** `REMATCH`, a `3 WIN STREAK` badge, and the champion crown (already built). All of them are honest pre-fight info, and they give returning viewers a reason to care.
7. **Rotate the cold-open line** from facts: `WHO WINS?`, `REMATCH!`, `NEW WEAPON!`, `SEASON 1 OPENER`.
8. **A backdrop for every arena.** open, steep_ramps, twin_ledges and bounce_pads are still plain. Keep one or two plain arenas as the A/B control.

## 5. Suggested order

1. Now: the season-opening backdrop (done) plus the cold-open line rotation and REMATCH/streak tags (small, presentation only).
2. November: build the 2 Season-2 weapons in a dev copy, balance 9 new matchups × 8 arenas, and merge before 2026-11-29.
3. Season 2: weapon debuts vs Sword in the opening week, plus one weekly special format (start with "1K damage in 60 s").
4. Later: the neutral-heat escalation visuals, then 1v3 / free-for-all (multi-fighter engine work).
