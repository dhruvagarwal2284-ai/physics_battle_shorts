// Loads configuration from environment variables, with an optional .env file
// in the project root (never committed). Real environment variables win over .env.
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

let loaded = false;
function loadEnv() {
  if (loaded) return;
  loaded = true;
  const file = process.env.PBS_ENV_FILE || path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined || process.env[m[1]] === '') process.env[m[1]] = v;
  }
}

function config() {
  loadEnv();
  const env = process.env;
  const out = env.OUTPUT_DIR && env.OUTPUT_DIR.trim() ? path.resolve(ROOT, env.OUTPUT_DIR.trim()) : path.join(ROOT, 'output');
  return {
    root: ROOT,
    port: Number(env.ENGINE_PORT || 3810),
    host: env.ENGINE_HOST || '127.0.0.1',
    apiKey: env.ENGINE_API_KEY || '',
    outputDir: out,
    engineUrl: env.ENGINE_API_URL || env.ENGINE_URL || `http://127.0.0.1:${Number(env.ENGINE_PORT || 3810)}`,
    groqKey: env.GROQ_API_KEY || '',
    groqModel: env.GROQ_MODEL || '',
    youtubeUploadEnabled: /^(1|true|yes)$/i.test(env.YOUTUBE_UPLOAD_ENABLED || 'false'),
    // Visibility for automated uploads: private | unlisted | public (anything else -> private).
    youtubeVisibility: ['private', 'unlisted', 'public'].includes(String(env.YOUTUBE_VISIBILITY || '').trim().toLowerCase()) ? String(env.YOUTUBE_VISIBILITY).trim().toLowerCase() : 'private',
    // Telegram target for the production workflow's success message (the bot token lives in n8n).
    telegramChatId: String(env.TELEGRAM_CHAT_ID || '').trim(),
    // Instagram Reels cross-post (after a successful YouTube upload). The engine posts the Reel
    // itself (it has the video file); the long-lived access token lives only in .env and is
    // never logged or returned. Base URLs are overridable only so tests can use a local mock.
    instagramUploadEnabled: /^(1|true|yes)$/i.test(env.INSTAGRAM_UPLOAD_ENABLED || 'false'),
    instagramUserId: /^\d{5,30}$/.test(String(env.INSTAGRAM_USER_ID || '').trim()) ? String(env.INSTAGRAM_USER_ID).trim() : '',
    instagramAccessToken: String(env.INSTAGRAM_ACCESS_TOKEN || '').trim(),
    instagramGraphVersion: /^v\d{2,3}\.\d$/.test(String(env.INSTAGRAM_GRAPH_VERSION || '').trim()) ? String(env.INSTAGRAM_GRAPH_VERSION).trim() : 'v24.0',
    instagramGraphBase: String(env.INSTAGRAM_GRAPH_BASE || 'https://graph.facebook.com').trim().replace(/\/+$/, ''),
    instagramUploadBase: String(env.INSTAGRAM_UPLOAD_BASE || 'https://rupload.facebook.com').trim().replace(/\/+$/, ''),
    // Where the n8n error workflow drops failure records when the engine is unreachable.
    // Must be inside n8n's allowed file folder (N8N_RESTRICT_FILE_ACCESS_TO, default ~/.n8n-files).
    pendingRunsDir: env.PBS_PENDING_RUNS_DIR && env.PBS_PENDING_RUNS_DIR.trim()
      ? path.resolve(ROOT, env.PBS_PENDING_RUNS_DIR.trim())
      : path.join(require('os').homedir(), '.n8n-files', 'physics_battle_shorts', 'pending_runs'),
    // Weekly weapon leaderboard (service/leaderboard*.js). OFF unless LEADERBOARD_ENABLED=true.
    // Snapshots go to <OUTPUT_DIR>/leaderboards/<date>/; the published battles it counts are read
    // (read-only) from LEADERBOARD_SOURCE_DIR (default: OUTPUT_DIR, i.e. this engine's own jobs).
    leaderboardEnabled: /^(1|true|yes)$/i.test(env.LEADERBOARD_ENABLED || 'false'),
    leaderboardDir: path.join(out, 'leaderboards'),
    leaderboardSourceDir: env.LEADERBOARD_SOURCE_DIR && env.LEADERBOARD_SOURCE_DIR.trim() ? path.resolve(ROOT, env.LEADERBOARD_SOURCE_DIR.trim()) : out,
    leaderboardExclude: require('./leaderboard').loadExclude({ extra: env.LEADERBOARD_EXCLUDE_VIDEO_IDS || '' }),
    // Season 1 start (a Sunday; seasons are 4 weeks, boundaries Sunday 18:00 IST). See service/season.js.
    leaderboardSeasonStart: /^\d{4}-\d{2}-\d{2}$/.test(String(env.LEADERBOARD_SEASON_START || '').trim()) ? String(env.LEADERBOARD_SEASON_START).trim() : require('./season').DEFAULT_START,
    // Public image hosting for the Instagram carousel (Instagram needs a public image_url):
    // the slides are committed to a GitHub Pages repo via the REST contents API. The token is
    // a secret (only in .env; never logged, recorded or returned).
    pagesGithubRepo: /^[\w.-]+\/[\w.-]+$/.test(String(env.PAGES_GITHUB_REPO || '').trim()) ? String(env.PAGES_GITHUB_REPO).trim() : 'code0r-ops/code0r-ops.github.io',
    pagesGithubToken: String(env.PAGES_GITHUB_TOKEN || '').trim(),
    pagesGithubBranch: /^[\w./-]{1,100}$/.test(String(env.PAGES_GITHUB_BRANCH || '').trim()) ? String(env.PAGES_GITHUB_BRANCH).trim() : '',
    pagesBaseUrl: String(env.PAGES_BASE_URL || 'https://code0r-ops.github.io').trim().replace(/\/+$/, ''),
    githubApiBase: String(env.GITHUB_API_BASE || 'https://api.github.com').trim().replace(/\/+$/, ''),
  };
}

module.exports = { loadEnv, config, ROOT };
