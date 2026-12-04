# Season 1 report: what worked, what didn't, what to change

Data pulled 28 Nov 2026, ~22:00 IST, the day before Season 1 ends (Sun 29 Nov 18:00 IST).
Covers every published battle and leaderboard since the channel started (first Short 24 Oct).

Sources (all measured, nothing estimated):
- Instagram Graph API insights for all 59 posts (56 Reels + 3 leaderboard carousels): views, reach,
  likes, comments, shares, saves, average watch time, account totals for the last 28 days.
- YouTube public stats for 58 Shorts (yt-dlp: views, likes, comments).
- Our own job records: matchup, arena, abilities, video length, slot time vs actual post time.

"Mature" below means posted more than 48 h ago (48 battles), so the numbers have mostly settled.
"Era ratio" = a video's views divided by the median of its ±5 neighbouring posts. It removes the
effect of the account growing or cooling over time. 1.00 = normal, 2.00 = twice its neighbours.

Not available: YouTube retention / "viewed vs swiped away" / traffic sources (our YouTube login
has no Analytics permission), and Instagram audience country/age (Instagram only shows it at 100+
followers). See "Next steps" for how to get them.

---

## 1. Headline numbers

| | Instagram | YouTube | Combined |
|---|---|---|---|
| Posts | 59 (56 Reels + 3 carousels) | 58 Shorts | 117 |
| Total views | **307,885** | **66,283** | 374,168 |
| Share of all views | 82% | 18% | |
| Median views per battle | 3,109 | 1,281 | |
| Typical range (10th–90th pct) | 1,457 – 12,494 | 413 – 1,525 | |
| Best video | 29,625 | 1,871 | |
| Videos over 10k views | 8 | 0 | |
| Likes | 901 (2.9 per 1k views) | 497 (7.5 per 1k) | 1,398 |
| Comments | **3** | **24** | 27 |
| Shares / saves | 12 / 25 | n/a | |
| Followers / subscribers | **22** | **21** | 43 |
| Watch time | 1,007 hours | n/a | |

Two things matter most:
1. **Instagram is the channel.** It brought 82% of views, and every breakout happened there.
2. **Almost nobody follows, comments or shares.** 308k Instagram views became 22 followers
   (1 follower per ~14,000 views), 3 comments and 12 shares. People watch, then scroll on.
   That's Season 2's biggest problem, more than views are.

---

## 2. Instagram

### How views are distributed
- It's a lottery with a decent floor. Median 3.1k views, but 8 Reels went past 10k, and the
  top 5 Reels hold 40% of all Instagram views (top 10: 56%).
- The 5 biggest: Whirlwind Sword vs Iron Charge Shield (29.6k), Whirlwind Sword vs Anchor Shot Bow
  (29.2k), Lunge Sword vs Arcane Volley Bow (26.0k), Thunderclap Hammer vs Anchor Shot Bow (20.5k),
  Whirlwind Sword vs Iron Charge Shield on spikes (17.2k in its first day, still climbing).
- Breakouts keep happening late in the season (26k on 23 Nov, 17k and 12k on 27 Nov), so the
  account isn't fading.

### What the breakouts have in common
- **One ability per fighter.** 7 of the 8 Reels over 10k had exactly one ability per side
  (and therefore a title that names them, e.g. "Whirlwind Sword ⚔️ VS 🛡️ Iron Charge Shield").
  - 1 ability each: 31 Reels, median 3,268 views, **7 breakouts (23%)**
  - 2 abilities each: 22 Reels, median 2,275 views, **1 breakout (5%)**
  - The likely reason is readability: with 4 ability rows on screen it's harder to follow, and the
    title is generic. We can't tell which of the two causes it, but both point the same way.
- **Arena.** Era ratio by arena (Instagram):

  | arena | IG era | YT era | note |
  |---|---|---|---|
  | open (plain) | **1.93** | 1.04 | best on both platforms |
  | bounce_pads | 1.42 | 1.01 | |
  | spike_pit | 1.28 | 1.03 | |
  | pendulum | 1.01 | 0.98 | |
  | twin_ledges | 0.92 | 0.91 | |
  | ice_rink | 0.80 | 0.98 | |
  | center_block | 0.79 | 0.98 | |
  | steep_ramps | **0.76** | **0.63** | worst on both; also has the slowest first hit (3.5 s) |

  The plain arena winning matches the genre research (top channels use one plain arena).
  6 videos per arena, so treat this as a strong hint, not proof.
- **Matchup** (Instagram era ratio): Shield vs Bow 1.82, Hammer vs Shield 1.25, Sword vs Shield
  0.98, Hammer vs Bow 0.87, Sword vs Bow 0.85, **Sword vs Hammer 0.45** (two melee fighters, the
  weakest by far). Any matchup with the Bow or the Shield does better than melee vs melee.
- **Length.** Views don't depend on length (correlation 0.00), but completion does: under 25 s,
  viewers watch 49% on average; over 40 s, only 37%. Videos over 40 s also had the lowest era
  ratios on both platforms (0.80 IG, 0.88 YT).

### Watch behaviour
- Average watch time 13.2 s of a 30 s median video (42%). **Most viewers leave before the KO**,
  so they never see the payoff or the result card.
- Views/reach = 1.15, so some people loop it, not many.
- Likes are 2.9 per 1,000 views, which is very low for Reels. The video holds attention for a
  while, but doesn't create a reaction.

### Leaderboard carousels: not working on Instagram
- The 3 carousels got 58, 40 and 18 views (reach 13, 15 and 7). That's roughly only our followers.
  Instagram doesn't push carousels to non-followers the way it pushes Reels.

### Posting spacing and time
- Posts made less than 2 h after the previous one did worse (era 0.47–0.80) than posts spaced
  2 h or more apart (1.13–1.15). This confirms the ≥2 h queue rule.
- Post hour barely matters. 00:00–05:00 IST was a little better (1.11, which is evening in the US
  and Europe); every other band was 0.87–0.99.
- Catch-up posts did as well as on-time ones (1.15 vs 1.10). Missing a slot costs the post itself,
  not reach.

---

## 3. YouTube

### YouTube has a ceiling
- **37 of 55 battle Shorts landed between 1,000 and 1,500 views.** Median 1,281, best 1,871.
  The top 5 Shorts hold only 13% of views; Instagram's top 5 hold 40%.
- This is the classic Shorts pattern: YouTube shows every Short to a first test group (~1.2k
  viewers) and none of them graduated to a wider push. The usual reason is the swipe-away rate in
  the first 1–2 seconds. We can't see that number yet (see Next steps).
- Week 3 (14–18 Nov) dipped (era 0.77; several Shorts at 300–450 views). That came right after the
  most irregular stretch (a 7-post burst on 15 Nov after quiet days). It's a weak signal, but it
  fits YouTube disliking bursts.
- steep_ramps was clearly worst (era 0.63). Nothing else separates on YouTube: matchup,
  abilities, time and length all land within 0.9–1.1.

### Where YouTube is better
- It produces conversation: 24 comments vs 3 on Instagram (36x the rate per view) and 7.5 likes per
  1k views (2.6x Instagram). The YouTube audience is smaller but more engaged.
- Leaderboard Shorts did fine on YouTube (1,022 / 298 / 1,096): the same as a normal battle.

### Things holding the channel back
- **The channel isn't phone-verified.** That caused the custom-thumbnail error on every upload and
  the ~10 uploads/day cap that blocked 5 catch-ups on 27 Nov.

---

## 4. Combined view

- The platforms pick different winners: the correlation between a video's Instagram and YouTube
  views is only 0.22. The 29.6k Instagram breakout got 1.5k on YouTube. Instagram's algorithm finds
  the winners; YouTube treats everything the same.
- What helped on both: plain/open arenas, avoiding steep_ramps, avoiding 40 s+ fights.
- What didn't help anywhere: the season-opening backdrop (median 2,480 IG views vs 3,218 without
  it; weak evidence, because those posts were all in the first week) and more abilities.

### Reliability (the biggest thing we control)

| | count |
|---|---|
| Season 1 slots posted | 49 |
| on time (within 1 h) | **22 (45%)** |
| 1–24 h late | 15 |
| more than a day late | 12 |
| days with zero posts | 6 (20, 21, 22, 24, 25, 26 Nov) |
| most posts in one day | 10 (27 Nov catch-up burst) |

Under half the slots went out on time. Every gap traces back to the PC: sleep, shutdown, campus
Wi-Fi drops, the captive portal. The algorithm on both platforms rewards a steady daily rhythm,
and catch-up bursts are exactly what the spacing data says performs worse. **Moving to the server
is worth more than any content change below.**

---

## 5. What to change for Season 2 and beyond

Ordered by expected impact ÷ effort. Items marked [needs OK] change the simulation or a rule you set.

### Do now (cheap, backed by this season's data)
1. **Move the pipeline to the server** (docs/SERVER_GUIDE.md is already drafted). It fixes the 45%
   on-time rate, the dead days and the bursts.
2. **Phone-verify the YouTube channel** (youtube.com/verify). It lifts the daily upload cap and
   enables custom thumbnails. 2 minutes, only you can do it.
3. **Planner: one ability per fighter by default.** 7 of 8 breakouts. It's a planner-rule change; the
   engine stays as is. Allow 2 per side only occasionally, as variety.
4. **Planner: weight arenas by performance.** Favour open, bounce_pads and spike_pit; use
   steep_ramps rarely (worst on both platforms, slow first hit) and center_block / ice_rink less.
   Keep the "no repeat of the last 2 arenas" rule.
5. **Leaderboard on Instagram as a Reel, not a carousel.** Post the same video as the YouTube Short.
   Carousels reached 7–15 people.
6. **Keep the ≥2 h spacing rule** and the 00:00 slot; no need to move slot times.

### Next (moderate work)
7. **Shorter fights, target 20–32 s** [needs OK]. Fights still end only on a KO, but faster
   escalation (heat) gets there sooner. Today most viewers leave at ~13 s and never see the KO, and
   40 s+ fights underperform. This needs a rebalance per matchup.
8. **Front-load the action.** Get the first clear hit within ~1 s on every arena (steep_ramps:
   3.5 s). Make sure something visibly happens in the first second, because YouTube's test group
   swipes there.
9. **Give people a reason to follow** (the 22-follower problem). Honest, pre-fight facts only:
   - season record tags on the fighters ("SHIELD 6-2 THIS SEASON"), REMATCH / win-streak tags, and
     the crown (already built);
   - a "Day N" / "Season 2 · Battle N" series marker, so each video feels like an episode;
   - an in-video vote line under WHO WINS? (the caption prompt got 3 comments in 56 Reels; captions
     aren't read).
   - Profile: a clear bio ("A new weapon battle every day · Season 2 live") and pin the best 3 Reels.
10. **Reply to YouTube comments.** That's where the engaged viewers are (24 comments). A reply each
    day is free and helps the algorithm.
11. **Season-opening backdrop: consider turning it off** [needs OK]. It switches on automatically
    tomorrow for 7 days. It showed no lift last time (weak evidence). Alternative: keep it on only
    for the open arena.

### Bigger bets (new content: the genre's strongest levers)
12. **New weapons.** Debuts are the cheapest novelty in the genre (x1.19 on average, x1.4–2.3 when
    debuting against the Sword; docs/SEASON_2_RESEARCH.md). **Season 2 starts tomorrow with the same
    4 weapons, because Flail/Spear/Bomber weren't built.** Options: build Flail + Spear now and debut
    them mid-season as exhibition battles (outside the table), then add them to the Season 3 roster;
    or delay Season 2 by a week or two [needs OK]. Avoid a second melee-vs-melee-heavy roster:
    Sword vs Hammer was the weakest matchup.
13. **A weekly special format** as an extra post: "Can X deal 1,000 damage in 60 s?" (cheapest,
    x1.2–2.95 in the genre data), later a free-for-all or 1v3.
14. **Mid-fight arena events** (e.g. spikes rise at 25 s) to break up long middles.

### Measurement (so Season 2 decisions use better data)
15. **YouTube Analytics access**: reconnect the YouTube login with the `yt-analytics.readonly`
    permission (or send screenshots of YouTube Studio → a Short → Analytics → "Viewed vs swiped
    away"). That's the number that explains the 1.3k ceiling.
16. **Re-run this report every Sunday** (same scripts, ~2 min) and compare Season 2 against these
    baselines:

| baseline to beat | Season 1 |
|---|---|
| IG median views per Reel | 3,109 |
| IG Reels over 10k | 8 of 56 (14%) |
| IG average watch | 42% (13.2 s) |
| IG followers per 10k views | 0.7 |
| YT median views per Short | 1,281 |
| YT Shorts over 2k | 0 |
| On-time slots | 45% |

---

## 6. Caveats
- 6–10 videos per group; differences under ~1.3x are noise. The ability-count, open-arena and
  spacing findings are the most consistent; the backdrop and week-3 findings are the weakest.
- Instagram numbers for the 27–28 Nov posts are still growing. They're in the totals but
  excluded from the group comparisons.
- 2 Shorts that were deleted from YouTube (and their Reels) aren't in the per-video tables.
