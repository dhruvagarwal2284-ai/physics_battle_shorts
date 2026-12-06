# Proposed Season 2 manifest: consistency checks

Start 11 Dec 2026 18:00 IST (Fri), generated 2026-12-05T13:30:53.639Z.

| check | result | detail |
|---|---|---|
| 60 official slots, battles 1-60 in order | PASS |  |
| slot ids S2-B001..S2-B060 | PASS |  |
| run keys unique and = pbs-<IST date>-<HHMM> | PASS |  |
| UTC time = IST date + slot time | PASS |  |
| two slots a day, 00:00 and 16:00, 30 consecutive days | PASS |  |
| start is a Friday 18:00 IST; first slot the next 00:00 | PASS | 11 Dec 2026 18:00 IST -> pbs-2026-12-12-0000 |
| last slot 16:00 on the final day, 2 h before the season ends | PASS | pbs-2027-01-10-1600 / end 10 Jan 2027 18:00 IST |
| every slot inside the window | PASS |  |
| 4 weeks ending on Sundays 18:00 IST, the last = season end | PASS |  |
| week 1 = 9 days, weeks 2-4 = 7 days | PASS |  |
| slot week = the week its time falls in; weeks hold 18/14/14/14 slots | PASS | 18/14/14/14 |
| opening week = the first 7 days | PASS | 18 Dec 2026 18:00 IST |
| per battle number: same content as the active plan (matchup, arena, event, abilities, side, cold open, vote, week) | PASS |  |
| matchups 10 each, every weapon 30 | PASS |  |
| every special inside the window and >= 2 h from every battle slot | PASS |  |
| special run keys unique and dated by their IST day | PASS |  |
| weekly challenges: Saturdays 12:00, one per week | PASS |  |
| community picks: Wednesdays 20:00, one per week | PASS |  |
| Flail / Spear exhibitions in week 3 (Mon, Thu 20:00) | PASS |  |
| bracket: SF1 / SF2 / final on Thu / Fri / Sat 20:00 of the finale week | PASS |  |
| bracket seeded through battle 54 = the last slot before SF1 | PASS | S2-B054 pbs-2027-01-07-1600 |
| leaderboards = the 4 week ends (Sun 18:00), the last is the finale | PASS |  |
| rules.json: every date / run key matches the manifest | PASS |  |
| rules.json: scoring, tie-breakers, roster, records unchanged | PASS |  |
| no date before the new start left anywhere (restart_note history aside) | PASS |  |
| the season is still in the future | PASS | now 2026-12-05T13:30:53.653Z |
