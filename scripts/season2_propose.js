#!/usr/bin/env node
// PROPOSAL ONLY: a Season 2 restart from another start date. Never touches the active files
// (data/season2/manifest.json, data/season2/rules.json, docs/SEASON_2_SCHEDULE.md,
// service/content_plan.js ACTIVE_START, service/season.js EXPLICIT_SEASONS).
//
//   node scripts/season2_propose.js --start 2026-12-11 [--out <dir>] [--generated-at <iso>]
//
// --start is a Friday (the season opens at 18:00 IST that day). Writes into <dir> (default
// data/season2/proposed/<start>/):
//   manifest.json          the 60-slot manifest, every date recalculated from the start
//   rules.json             data/season2/rules.json with every date / run key / dated note recalculated
//   season_js_entry.json   the service/season.js EXPLICIT_SEASONS entry for the new window
//   SEASON_2_SCHEDULE.md   the schedule table (same generator as the active one)
//   CHECKS.md              the consistency checks below, all of which must pass
//   ACTIVATION.md          what activation would change (not done here)
// Exit 2 when any check fails.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CP = require('../service/content_plan');
const { scheduleDoc, dump } = require('./season2_manifest');

const ROOT = path.join(__dirname, '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const startDate = arg('--start');
if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate))) { console.log('usage: node scripts/season2_propose.js --start YYYY-MM-DD (a Friday)'); process.exit(1); }
const season = CP.seasonFrom(`${startDate}T18:00:00+05:30`);
const OUT = path.resolve(arg('--out') || path.join(ROOT, 'data', 'season2', 'proposed', startDate));
const ACTIVE = [path.join(ROOT, 'data', 'season2'), path.join(ROOT, 'docs')].map((p) => path.resolve(p));
if (ACTIVE.includes(OUT)) { console.log(`refusing to write into an active folder: ${OUT}`); process.exit(1); }
const generatedAt = arg('--generated-at') || new Date().toISOString();

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ist = (iso) => { const ms = Date.parse(iso); const d = new Date(ms + 330 * 60e3); return { ms, y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), dow: d.getUTCDay(), hm: d.toISOString().slice(11, 16), date: d.toISOString().slice(0, 10) }; };
const human = (iso, withYear = true) => { const p = ist(iso); return `${p.d} ${MON[p.m]}${withYear ? ` ${p.y}` : ''} ${p.hm} IST`; };
const dayName = (iso) => DOW[ist(iso).dow];

// ---- manifest ----
const active = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'season2', 'manifest.json'), 'utf8'));
const m = CP.buildManifest({ season, generatedAt });
m.proposal = {
  status: 'PROPOSED - NOT ACTIVE', start_date: startDate, season_window: season, generated_at: generatedAt,
  based_on: `content_plan.buildManifest (weights v${m.weights_version}); the active manifest is untouched`,
  note: 'Battle numbers, slot ids, matchups, arenas, events, ability counts, sides, cold opens and vote prompts are the same per battle number as the active plan; only dates, run keys and weeks move.',
};

// ---- rules.json (dates only; scoring / tie-breakers / roster unchanged) ----
const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'season2', 'rules.json'), 'utf8'));
const sp = Object.fromEntries(m.specials.map((s) => [s.id, s]));
const first = m.slots[0], last = m.slots[m.slots.length - 1], seedSlot = m.slots[season.bracket_seed_through - 1];
const R = JSON.parse(JSON.stringify(rules));
R.rules_version = rules.rules_version + 1;
R.frozen_at = null;
R.frozen_note = `PROPOSED, not frozen. Freeze before Battle 01 (${human(first.utc)}); never edit after Battle 01; any change needs a new season. On activation tests/season2.test.js pins the sha256 of this file.`;
R.restart_note = `${rules.restart_note} Proposed restart (${generatedAt.slice(0, 10)}): the 4 Dec 2026 window never posted an official battle (posting stayed paused for the quality gate), so the same rules move to ${human(season.start_ist)} - ${human(season.end_ist)}; only dates and run keys change.`;
R.start_ist = season.start_ist;
R.end_ist = season.end_ist;
R.opening_week_end_ist = season.opening_week_end_ist;
R.weeks = season.week_ends_ist.map((e, i) => Object.assign({ week: i + 1, end_ist: e, leaderboard_run_key: `pbs-lb-${e.slice(0, 10)}` }, i === 0 ? { note: rules.weeks[0].note } : {}, i === 3 ? { finale: true } : {}));
R.slots = Object.assign({}, rules.slots, { first_ist: `${first.ist_date}T${first.ist_time}:00+05:30`, last_ist: `${last.ist_date}T${last.ist_time}:00+05:30` });
R.bracket = Object.assign({}, rules.bracket, {
  seeding: `Official standings including battles 1-${season.bracket_seed_through} (the last slot before ${human(sp['ko-sf1'].ist, false).replace(' IST', '')}); seeds 1v4 and 2v3. Frozen when the semifinal 1 job is created.`,
  matches: rules.bracket.matches.map((x) => Object.assign({}, x, { run_key: sp[`ko-${x.id}`].run_key, ist: sp[`ko-${x.id}`].ist })),
});
const seasonJs = { n: 2, start: new Date(Date.parse(season.start_ist)).toISOString(), end: new Date(Date.parse(season.end_ist)).toISOString(), weekEnds: season.week_ends_ist.map((e) => e.slice(0, 10)) };

// ---- consistency checks ----
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const S = m.slots;
check('60 official slots, battles 1-60 in order', S.length === 60 && S.every((s, i) => s.battle === i + 1));
check('slot ids S2-B001..S2-B060', S.every((s, i) => s.slot_id === `S2-B${String(i + 1).padStart(3, '0')}`));
check('run keys unique and = pbs-<IST date>-<HHMM>', new Set(S.map((s) => s.run_key)).size === S.length && S.every((s) => s.run_key === `pbs-${s.ist_date}-${s.ist_time.replace(':', '')}`));
check('UTC time = IST date + slot time', S.every((s) => Date.parse(s.utc) === Date.parse(`${s.ist_date}T${s.ist_time}:00+05:30`)));
check('two slots a day, 00:00 and 16:00, 30 consecutive days', S.every((s, i) => s.ist_time === (i % 2 ? '16:00' : '00:00') && (i < 2 || Date.parse(s.utc) - Date.parse(S[i - 2].utc) === 864e5)));
check('start is a Friday 18:00 IST; first slot the next 00:00', dayName(season.start_ist) === 'Fri' && Date.parse(first.utc) - Date.parse(season.start_ist) === 6 * 3600e3, `${human(season.start_ist)} -> ${first.run_key}`);
check('last slot 16:00 on the final day, 2 h before the season ends', Date.parse(season.end_ist) - Date.parse(last.utc) === 2 * 3600e3, `${last.run_key} / end ${human(season.end_ist)}`);
check('every slot inside the window', S.every((s) => Date.parse(s.utc) > Date.parse(season.start_ist) && Date.parse(s.utc) < Date.parse(season.end_ist)));
check('4 weeks ending on Sundays 18:00 IST, the last = season end', season.week_ends_ist.length === 4 && season.week_ends_ist.every((e) => dayName(e) === 'Sun' && ist(e).hm === '18:00') && season.week_ends_ist[3] === season.end_ist);
check('week 1 = 9 days, weeks 2-4 = 7 days', [9, 7, 7, 7].every((d, i) => Date.parse(season.week_ends_ist[i]) - Date.parse(i ? season.week_ends_ist[i - 1] : season.start_ist) === d * 864e5));
const perWeek = [1, 2, 3, 4].map((w) => S.filter((s) => s.week === w).length);
check('slot week = the week its time falls in; weeks hold 18/14/14/14 slots', S.every((s) => s.week === CP.weekOf(Date.parse(s.utc), season)) && perWeek.join('/') === '18/14/14/14', perWeek.join('/'));
check('opening week = the first 7 days', Date.parse(season.opening_week_end_ist) - Date.parse(season.start_ist) === 7 * 864e5, human(season.opening_week_end_ist));
const content = (s) => { const c = Object.assign({}, s); for (const k of ['run_key', 'ist_date', 'ist_time', 'utc']) delete c[k]; return c; };
check('per battle number: same content as the active plan (matchup, arena, event, abilities, side, cold open, vote, week)', S.every((s, i) => JSON.stringify(content(s)) === JSON.stringify(content(active.slots[i]))));
check('matchups 10 each, every weapon 30', Object.values(m.matchup_counts).every((v) => v === 10));
const slotMs = S.map((s) => Date.parse(s.utc));
check('every special inside the window and >= 2 h from every battle slot', m.specials.every((x) => { const t = Date.parse(x.ist); return t > Date.parse(season.start_ist) && t <= Date.parse(season.end_ist) && slotMs.every((u) => Math.abs(u - t) >= 2 * 3600e3); }));
check('special run keys unique and dated by their IST day', new Set(m.specials.map((x) => x.run_key)).size === m.specials.length && m.specials.every((x) => x.run_key.endsWith(ist(x.ist).date)));
const kinds = (k) => m.specials.filter((x) => x.kind === k);
check('weekly challenges: Saturdays 12:00, one per week', kinds('challenge').every((x, i) => dayName(x.ist) === 'Sat' && ist(x.ist).hm === '12:00' && CP.weekOf(Date.parse(x.ist), season) === i + 1));
check('community picks: Wednesdays 20:00, one per week', kinds('community_pick').every((x, i) => dayName(x.ist) === 'Wed' && ist(x.ist).hm === '20:00' && CP.weekOf(Date.parse(x.ist), season) === i + 1 && x.input === `data/community_pick/${ist(x.ist).date}.json`));
check('Flail / Spear exhibitions in week 3 (Mon, Thu 20:00)', kinds('exhibition').map((x) => `${dayName(x.ist)} w${CP.weekOf(Date.parse(x.ist), season)}`).join(',') === 'Mon w3,Thu w3');
const ko = kinds('bracket');
check('bracket: SF1 / SF2 / final on Thu / Fri / Sat 20:00 of the finale week', ko.map((x) => `${x.match} ${dayName(x.ist)} ${ist(x.ist).hm} w${CP.weekOf(Date.parse(x.ist), season)}`).join(',') === 'sf1 Thu 20:00 w4,sf2 Fri 20:00 w4,final Sat 20:00 w4');
check(`bracket seeded through battle ${season.bracket_seed_through} = the last slot before SF1`, Date.parse(seedSlot.utc) < Date.parse(ko[0].ist) && Date.parse(S[season.bracket_seed_through].utc) > Date.parse(ko[0].ist), `${seedSlot.slot_id} ${seedSlot.run_key}`);
check('leaderboards = the 4 week ends (Sun 18:00), the last is the finale', kinds('leaderboard').map((x) => x.ist).join() === season.week_ends_ist.join() && kinds('leaderboard')[3].id === 'lb-w4-finale');
check('rules.json: every date / run key matches the manifest', R.start_ist === season.start_ist && R.end_ist === season.end_ist && R.weeks.every((w, i) => w.end_ist === season.week_ends_ist[i] && w.leaderboard_run_key === kinds('leaderboard')[i].run_key) && R.slots.first_ist.startsWith(first.ist_date) && R.slots.last_ist.startsWith(last.ist_date) && R.bracket.matches.every((x, i) => x.run_key === ko[i].run_key && x.ist === ko[i].ist));
check('rules.json: scoring, tie-breakers, roster, records unchanged', ['scoring', 'tiebreakers', 'roster', 'records', 'gameplay', 'official_battle'].every((k) => JSON.stringify(R[k]) === JSON.stringify(rules[k])));
const left = JSON.stringify([Object.assign({}, R, { restart_note: null }), m.slots, m.specials, seasonJs]).match(/\d{4}-\d{2}-\d{2}/g).filter((d) => d < season.start_ist.slice(0, 10));
check('no date before the new start left anywhere (restart_note history aside)', left.length === 0, left.slice(0, 5).join(','));
check('the season is still in the future', Date.parse(season.start_ist) > Date.now(), `now ${new Date().toISOString()}`);

// ---- write ----
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'manifest.json'), dump(m));
fs.writeFileSync(path.join(OUT, 'rules.json'), JSON.stringify(R, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'season_js_entry.json'), JSON.stringify(seasonJs, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'SEASON_2_SCHEDULE.md'), scheduleDoc(m, season, `# PROPOSED Season 2 schedule from ${human(season.start_ist)} (NOT ACTIVE; generated by scripts/season2_propose.js)`));
const C = ['# Proposed Season 2 manifest: consistency checks', '', `Start ${human(season.start_ist)} (${dayName(season.start_ist)}), generated ${generatedAt}.`, '', '| check | result | detail |', '|---|---|---|']
  .concat(checks.map((c) => `| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail} |`));
fs.writeFileSync(path.join(OUT, 'CHECKS.md'), C.join('\n') + '\n');
const key = (s) => `${s.slot_id} ${s.run_key}`;
const A = [
  `# Proposed Season 2 restart from ${human(season.start_ist)}: NOT ACTIVE`, '',
  'Nothing here is live or scheduled. Activation is a separate, approved step (dev first, then the usual backed-up live install).', '',
  '## Calendar', '',
  `| | active (not posted) | proposed |`, '|---|---|---|',
  `| season start | ${human(CP.SEASON.start_ist)} | ${human(season.start_ist)} |`,
  `| Battle 01 | ${key(active.slots[0])} | ${key(first)} |`,
  `| Battle 60 | ${key(active.slots[59])} | ${key(last)} |`,
  `| opening week ends | ${human(CP.SEASON.opening_week_end_ist)} | ${human(season.opening_week_end_ist)} |`,
  ...[0, 1, 2, 3].map((i) => `| week ${i + 1} ends / leaderboard${i === 3 ? ' (finale)' : ''} | ${human(CP.SEASON.week_ends_ist[i])} | ${human(season.week_ends_ist[i])} |`),
  ...ko.map((x, i) => `| bracket ${x.match} | ${human(active.specials.find((y) => y.id === x.id).ist)} | ${human(x.ist)} |`),
  `| bracket seeding through | battle ${season.bracket_seed_through} (${active.slots[season.bracket_seed_through - 1].run_key}) | battle ${season.bracket_seed_through} (${seedSlot.run_key}) |`,
  `| season end | ${human(CP.SEASON.end_ist)} | ${human(season.end_ist)} |`, '',
  '## What activation would change (not done)', '',
  `1. service/content_plan.js: \`ACTIVE_START = '${season.start_ist}'\` (every slot, week, special and the bracket follow from it).`,
  '2. `node scripts/season2_manifest.js` rewrites data/season2/manifest.json + docs/SEASON_2_SCHEDULE.md (identical to the files here except `proposal`).',
  '3. data/season2/rules.json <- rules.json here (set `frozen_at` when frozen); update RULES_SHA in tests/season2.test.js.',
  `4. service/season.js EXPLICIT_SEASONS['2026-11-01'][0] <- season_js_entry.json (${seasonJs.start} to ${seasonJs.end}).`,
  '5. Tests that pin the 4 Dec calendar (tests/season2*.test.js and the content plan tests) move to the new dates.',
  '6. n8n: no workflow change (the specials workflow asks the engine which special is due); re-import only with the normal install.', '',
  '## Checks', '', `${checks.filter((c) => c.ok).length}/${checks.length} PASS (CHECKS.md).`, '',
  `sha256 manifest.json ${crypto.createHash('sha256').update(dump(m)).digest('hex')}`,
];
fs.writeFileSync(path.join(OUT, 'ACTIVATION.md'), A.join('\n') + '\n');
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
console.log(`wrote proposal for ${human(season.start_ist)} into ${OUT}`);
process.exit(checks.every((c) => c.ok) ? 0 : 2);
