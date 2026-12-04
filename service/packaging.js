// Per-Short packaging (title, description, hashtags, tags).
//
// Two hard rules:
//  1. NO SPOILERS. Nothing about how THIS battle goes or ends: no winner, final HP,
//     "close", "comeback", hit or arrow counts. Only what is visible before FIGHT!
//     (matchup, loadout, starting damage per hit, arena) and the channel's series count.
//  2. NO OVERCLAIMING. The fighters are launched by simple game AI (hops, aim, evasion,
//     seeded randomness); a 2D physics engine then handles gravity, bounces and collisions.
//     So never "real physics", "physics battle" or "nothing scripted". (#physics as a genre
//     hashtag is fine: the genre's top channels use it and the engine does run on one.)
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
const EMOJI = { sword: '⚔️', bow: '🏹', hammer: '🔨', shield: '🛡️', flail: '⛓️', spear: '🔱' }; // flail/spear: Season 2 exhibition fighters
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
  // Description = what the genre's top channels use (Earclacks, Medieval Spheres: title line +
  // hashtags, nothing else). Shorts are watched in the feed, not chosen from the description;
  // the only job here is search terms + one comment prompt (comments weigh more than likes).
  // Search line (SEO, docs/SEO.md): the exact searched phrase "<a> vs <b>" in plain words
  // (the title has emoji between the names), the genre words viewers use, and why to follow.
  // Hashtags: the genre set of the biggest channel (#satisfying #animation #fantasy #physics,
  // all five also used by Earclacks / genre search results) plus the matchup; the first three
  // show above the title. 5 = Instagram's cap (the caption is the same text).
  const hashtags = [`#${f.a}vs${f.b}`, '#satisfying', '#animation', '#fantasy', '#physics'];
  const description = [
    title,
    votePrompt(f),
    '',
    searchLine(f),
    '',
    hashtags.join(' '),
  ].join('\n');
  const tags = buildTags(f);
  // Instagram: same text (it has no title field; the first line plays that role).
  const instagramCaption = description;
  return { title, description, tags, hashtags, instagram_caption: instagramCaption, localizations: buildLocalizations(f, hashtags), default_language: 'en', facts: f };
}

/**
 * Comment prompt as a one-tap emoji vote (0 comments on the first 11 Reels with the open
 * "Comment your pick" prompt): typing one emoji is far less effort than writing a sentence.
 */
function votePrompt(f) {
  return `${f.A} ${f.emojiA} or ${f.B} ${f.emojiB}? Vote with an emoji before the fight ends 👇`.replace(/\s+/g, ' ');
}

/** One plain sentence with the searched phrase; pre-fight facts only. */
function searchLine(f) {
  return `${f.A} vs ${f.B}: a fantasy weapon battle animation. A new matchup every day in the weapon tournament, subscribe and pick your side.`;
}

/**
 * Tags barely rank anything any more, but they help a new channel get classified: the
 * matchup both ways (+ the phrases YouTube autocomplete shows people typing), the genre
 * words of the top channels (satisfying, simulation, rpg, fantasy) and the loadout names.
 * Max 500 characters (YouTube's limit), so the list is cut from the end.
 */
function buildTags(f) {
  const kit = [...f.kitA.map((k) => `${k} ${f.a}`), ...f.kitB.map((k) => `${k} ${f.b}`)].map((t) => t.toLowerCase());
  const all = [...new Set([
    `${f.a} vs ${f.b}`, `${f.b} vs ${f.a}`, `${f.a} vs ${f.b} animation`, `${f.a} vs ${f.b} who would win`,
    'who would win', 'weapon battle', 'weapon vs weapon', 'weapon tournament', 'weapon ball battle', 'fantasy battle',
    'medieval weapons', 'satisfying', 'simulation', 'animation', 'pixel art', 'rpg', 'fantasy',
    f.a, f.b, ...kit, 'shorts',
  ])];
  const out = [];
  for (const t of all) if ([...out, t].join(',').length <= 500) out.push(t);
  return out;
}

// Localized titles/descriptions (YouTube `localizations`): viewers whose YouTube language is one
// of these see the matchup in their language. Plain weapon names only (no ability names, which
// would need careful per-language wording); the comment prompt is translated, hashtags stay
// English so every upload feeds the same hashtag pages. A weapon without a translation here
// means no localization for that video in that language.
const L10N = {
  es: { sword: 'Espada', bow: 'Arco', hammer: 'Martillo', shield: 'Escudo', flail: 'Mangual', spear: 'Lanza', prompt: '¿Quién gana? Comenta tu elección antes de que termine la pelea 👇' },
  pt: { sword: 'Espada', bow: 'Arco', hammer: 'Martelo', shield: 'Escudo', flail: 'Mangual', spear: 'Lança', prompt: 'Quem vence? Comente seu palpite antes da luta acabar 👇' },
  fr: { sword: 'Épée', bow: 'Arc', hammer: 'Marteau', shield: 'Bouclier', flail: 'Fléau', spear: 'Lance', prompt: 'Qui gagne ? Donne ton pronostic en commentaire avant la fin du combat 👇' },
  de: { sword: 'Schwert', bow: 'Bogen', hammer: 'Hammer', shield: 'Schild', flail: 'Flegel', spear: 'Speer', prompt: 'Wer gewinnt? Schreib deinen Tipp in die Kommentare, bevor der Kampf endet 👇' },
  it: { sword: 'Spada', bow: 'Arco', hammer: 'Martello', shield: 'Scudo', flail: 'Mazzafrusto', spear: 'Lancia', prompt: 'Chi vince? Scrivi il tuo pronostico prima che finisca lo scontro 👇' },
  ru: { sword: 'Меч', bow: 'Лук', hammer: 'Молот', shield: 'Щит', flail: 'Кистень', spear: 'Копьё', prompt: 'Кто победит? Напиши свой выбор в комментариях до конца боя 👇' },
  id: { sword: 'Pedang', bow: 'Busur', hammer: 'Palu', shield: 'Perisai', flail: 'Gada Rantai', spear: 'Tombak', prompt: 'Siapa yang menang? Tulis pilihanmu di komentar sebelum pertarungan selesai 👇' },
  tr: { sword: 'Kılıç', bow: 'Yay', hammer: 'Çekiç', shield: 'Kalkan', flail: 'Zincirli Topuz', spear: 'Mızrak', prompt: 'Kim kazanır? Dövüş bitmeden tahminini yorumlara yaz 👇' },
  hi: { sword: 'तलवार', bow: 'धनुष', hammer: 'हथौड़ा', shield: 'ढाल', flail: 'फ्लेल', spear: 'भाला', prompt: 'कौन जीतेगा? लड़ाई खत्म होने से पहले कमेंट में अपना जवाब लिखें 👇' },
  ja: { sword: '剣', bow: '弓', hammer: 'ハンマー', shield: '盾', flail: 'フレイル', spear: '槍', prompt: 'どっちが勝つ？決着の前にコメントで予想してね 👇' },
  ko: { sword: '검', bow: '활', hammer: '망치', shield: '방패', flail: '플레일', spear: '창', prompt: '누가 이길까? 싸움이 끝나기 전에 댓글로 예상해 줘 👇' },
};

function buildLocalizations(f, hashtags) {
  const out = {};
  for (const [lang, d] of Object.entries(L10N)) {
    if (!d[f.a] || !d[f.b]) continue;
    const title = `${d[f.a]} ${f.emojiA} VS ${f.emojiB} ${d[f.b]}`.replace(/\s+/g, ' ').trim();
    out[lang] = { title, description: [title, d.prompt, '', hashtags.join(' ')].join('\n') };
  }
  return out;
}

/**
 * Spoiler + honesty gate. `outcome.winner` is only used to make sure it doesn't leak.
 * Returns a list of problems (empty = fine).
 */
function packagingProblems(pkg, facts, outcome = {}) {
  const p = [];
  const title = pkg.title;
  const loc = Object.values(pkg.localizations || {});
  const text = `${title}\n${pkg.description}\n${(pkg.tags || []).join(',')}\n${pkg.instagram_caption || ''}\n${loc.map((l) => `${l.title}\n${l.description}`).join('\n')}`;
  if (OUTCOME_WORDS.test(title)) p.push('title describes how the fight goes or ends');
  if ((pkg.tags || []).join(',').length > 500) p.push('tags over 500 characters');
  if (pkg.description && pkg.description.length > 5000) p.push('description over 5000 characters');
  for (const [lang, l] of Object.entries(pkg.localizations || {})) {
    if (!l.title || l.title.length > TITLE_MAX) p.push(`${lang} title missing or over ${TITLE_MAX} chars`);
    if (/\d/.test(l.title || '')) p.push(`${lang} title has a number`);
  }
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
        out.push({ job_id: j, scenario_id: (bj.plan || bj).scenario_id, arena: (bj.plan || bj).arena || null, title: meta.title || null, uploaded_at: up.uploaded_at || up.updated_at || '' });
      } catch (_) { /* not uploaded / incomplete */ }
    }
  }
  return out.sort((a, b) => String(a.uploaded_at).localeCompare(String(b.uploaded_at)));
}

module.exports = { preFightFacts, buildTitle, buildPackaging, buildTags, buildLocalizations, packagingProblems, publishedHistory, OUTCOME_WORDS, OVERCLAIMS, EMOJI, TITLE_MAX, L10N };
