// Per-Short packaging (title, description, hashtags, tags).
//
// Two hard rules:
//  1. NO SPOILERS. Nothing about how THIS battle goes or ends: no winner, final HP,
//     "close", "comeback", hit or arrow counts. Only what is visible before FIGHT!
//     (matchup, loadout, starting damage per hit, arena) and the channel's series count.
//  2. NO OVERCLAIMING. The fighters are launched by simple game AI (hops, aim, evasion,
//     seeded randomness); a 2D physics engine then handles gravity, bounces and collisions.
//     So never "real physics", "physics battle" or "nothing scripted". The description
//     says plainly how it is made.
//
// Title strategy, from the genre's own data (latest 120 Shorts of the two biggest channels
// in this exact format, Earclacks and Medieval Spheres: ~100% plain "Name 🗡️ VS 🏹 Name"
// titles, median 47K and 36K views; the hype/question-title channel in the same niche:
// median 12K): use the genre-native title. It is what people search ("sword vs bow"),
// it reads instantly as this kind of video, and it makes no claim that could be wrong.
// The hook belongs in the first frame of the video, which is what a Shorts viewer sees.
// Variety comes from honest pre-fight differences: an ability loadout becomes part of the
// name ("Whirlwind Hammer"); a title already used on the channel gets the arena, then a
// series number.
'use strict';

const TITLE_MAX = 60;
const EMOJI = { sword: '⚔️', bow: '🏹', hammer: '🔨', shield: '🛡️' };
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
// Words that describe how a fight goes or ends. Never allowed in a title.
const OUTCOME_WORDS = /\b(wins?|won|winner|winning|beats?|beaten|defeats?|defeated|loses?|lost|losing|comeback|decided|close call|behind|ahead|leads?|flips?|survives?|survived|KO|knock ?out|last second|final hit|clutch|upset|destroy(s|ed)?|crush(es|ed)?|dominat\w*|one-?shot|barely|nobody expected|shocking|insane ending)\b/i;
// Claims the engine can't back: fighters are moved by game AI, not by physics alone.
const OVERCLAIMS = /\b(real|realistic|true|accurate|pure)\s+physics\b|\bphysics[- ](based\s+)?(battle|fight|duel)s?\b|\bno script\b|\bnothing (is )?scripted\b|\bunscripted\b|\bscience\b/i;

/** Everything the viewer can see before FIGHT!: the only inputs packaging may use. */
function preFightFacts({ plan, spec, startPower = {}, abilityName = (id) => id, arenaName = (id) => id, round = 1 }) {
  const [a, b] = spec.fighters;
  const kit = (slot) => ((plan.abilities && plan.abilities[slot]) || []).map(abilityName);
  return {
    a, b, A: cap(a), B: cap(b), emojiA: EMOJI[a] || '', emojiB: EMOJI[b] || '',
    powerA: startPower[a] != null ? Math.round(startPower[a]) : null, // the "DMG ~X" under each fighter at the start
    powerB: startPower[b] != null ? Math.round(startPower[b]) : null,
    kitA: kit('fighter_a'), kitB: kit('fighter_b'),
    arena: plan.arena, arenaName: arenaName(plan.arena),
    round,
  };
}

/**
 * "Sword ⚔️ VS 🏹 Bow". With exactly one ability each side's ability names the fighter
 * ("Whirlwind Hammer 🔨 VS 🏹 Arcane Volley Bow"). If that exact title is already on the
 * channel, add the arena, then the series number, so no two uploads share a title.
 */
function buildTitle(f, publishedTitles = []) {
  const side = (name, kit) => (kit.length === 1 ? `${kit[0]} ${name}` : name);
  const join = (x, y) => `${x} ${f.emojiA} VS ${f.emojiB} ${y}`.replace(/\s+/g, ' ').trim();
  let core = join(side(f.A, f.kitA), side(f.B, f.kitB));
  if (core.length > 48) core = join(f.A, f.B);
  const taken = new Set(publishedTitles);
  const candidates = [core, `${core} | ${cap(f.arenaName)}`, `${core} #${f.round}`, `${core} | ${cap(f.arenaName)} #${f.round}`];
  return candidates.find((t) => t.length <= TITLE_MAX && !taken.has(t)) || candidates[candidates.length - 1];
}

/**
 * @param o.plan, o.spec          validated plan + registry scenario
 * @param o.startPower            {fighter: nominal damage per hit at the start} (the on-screen DMG ~X)
 * @param o.round                 1 + how many times this matchup was already published
 * @param o.publishedTitles       titles already on the channel (avoid exact repeats)
 * @param o.abilityName / o.arenaName  display names from the registries
 */
function buildPackaging(o) {
  const f = preFightFacts(o);
  const title = buildTitle(f, o.publishedTitles || []);
  const hasKit = f.kitA.length || f.kitB.length;
  const loadout = (n, k) => `${n}: ${k.length ? k.join(' + ') : 'no ability'}`;
  const hashtags = [`#${f.a}vs${f.b}`, '#whowouldwin', '#simulation', '#shorts'];
  const description = [
    `Who wins, ${f.A} ${f.emojiA} or ${f.B} ${f.emojiB}? Pick your side before the countdown ends.`,
    '',
    `Arena: ${cap(f.arenaName)} · ${loadout(f.A, f.kitA)} · ${loadout(f.B, f.kitB)}`,
    ...(f.powerA && f.powerB ? [`Starting damage per hit: ${f.A} ~${f.powerA}, ${f.B} ~${f.powerB}.`] : []),
    '',
    'How it\'s made: a computer simulation, not a hand-drawn animation. Simple game AI decides when each weapon jumps, aims, shoots or uses its ability, with random variation. A 2D physics engine (Matter.js) moves everything from there: gravity, bounces and collisions. '
      + `Each hit does more damage the harder it lands${hasKit ? ', abilities add a little' : ''}, and damage grows as the fight goes on. Nobody picks the winner in advance; the same seed always replays the same fight.`,
    '',
    `Team ${f.A} or Team ${f.B}? Comment your pick, and which matchup should fight next.`,
    `Seed ${o.plan.seed}`,
    hashtags.join(' '),
  ].join('\n');
  const tags = [...new Set([`${f.a} vs ${f.b}`, `${f.b} vs ${f.a}`, 'who would win', 'weapon battle', 'battle simulation', f.a, f.b, 'shorts'])];
  // Instagram has no title field: the first caption line plays that role (~125 chars show
  // before "more"). Same rules: pre-fight facts only, honest "how it's made", 4 hashtags.
  const instagramCaption = [
    title,
    `Who wins? Pick your side before the countdown ends 👇`,
    '',
    `${loadout(f.A, f.kitA)} · ${loadout(f.B, f.kitB)}${f.powerA && f.powerB ? ` · starting damage ${f.A} ~${f.powerA}, ${f.B} ~${f.powerB}` : ''}`,
    'A computer simulation: simple game AI decides when each weapon jumps, aims, shoots or uses its ability (with random variation), and a 2D physics engine handles gravity, bounces and collisions. Nobody picks the winner in advance.',
    '',
    `Team ${f.A} or Team ${f.B}? Comment your pick.`,
    '',
    [`#${f.a}vs${f.b}`, '#whowouldwin', '#simulation', '#weaponbattle'].join(' '),
  ].join('\n');
  return { title, description, tags, hashtags, instagram_caption: instagramCaption, facts: f };
}

/**
 * Spoiler + honesty gate. `outcome.winner` is only used to make sure it doesn't leak.
 * Returns a list of problems (empty = fine).
 */
function packagingProblems(pkg, facts, outcome = {}) {
  const p = [];
  const title = pkg.title;
  const text = `${title}\n${pkg.description}\n${(pkg.tags || []).join(',')}\n${pkg.instagram_caption || ''}`;
  if (OUTCOME_WORDS.test(title)) p.push('title describes how the fight goes or ends');
  if (OVERCLAIMS.test(text)) p.push('claims more than the engine does (real physics / unscripted)');
  if (title.length > TITLE_MAX) p.push(`title over ${TITLE_MAX} chars`);
  if (pkg.instagram_caption != null && pkg.instagram_caption.length > 2200) p.push('Instagram caption over 2200 chars');
  const allowed = new Set([facts.round].filter((v) => v != null).map(String));
  for (const n of title.match(/\d+/g) || []) if (!allowed.has(n)) p.push(`title number ${n} is not the series number`);
  if (outcome.winner && new RegExp(`\\b${outcome.winner}\\s+(wins|won|beats|beat|defeats)\\b|\\bwinner\\s+is\\s+(the\\s+)?${outcome.winner}\\b`, 'i').test(text)) p.push('reveals the winner');
  return p;
}

/**
 * Published Shorts, oldest first: [{job_id, scenario_id, title, uploaded_at}] from every
 * job folder whose upload record says "uploaded". Used for the series number and to keep
 * titles unique on the channel.
 */
function publishedHistory(outputDir) {
  const fs = require('fs'), path = require('path');
  const out = [];
  let days = [];
  try { days = fs.readdirSync(outputDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)); } catch (_) { return out; }
  for (const d of days) {
    for (const j of fs.readdirSync(path.join(outputDir, d))) {
      const jd = path.join(outputDir, d, j);
      try {
        const up = JSON.parse(fs.readFileSync(path.join(jd, 'upload.json'), 'utf8'));
        if (up.status !== 'uploaded') continue;
        const bj = JSON.parse(fs.readFileSync(path.join(jd, 'battle.json'), 'utf8'));
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(path.join(jd, 'metadata.json'), 'utf8')); } catch (_) { /* older job */ }
        out.push({ job_id: j, scenario_id: (bj.plan || bj).scenario_id, title: meta.title || null, uploaded_at: up.uploaded_at || up.updated_at || '' });
      } catch (_) { /* not uploaded / incomplete */ }
    }
  }
  return out.sort((a, b) => String(a.uploaded_at).localeCompare(String(b.uploaded_at)));
}

module.exports = { preFightFacts, buildTitle, buildPackaging, packagingProblems, publishedHistory, OUTCOME_WORDS, OVERCLAIMS, EMOJI, TITLE_MAX };
