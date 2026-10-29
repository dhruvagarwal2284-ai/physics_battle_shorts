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
  };
}

module.exports = { loadEnv, config, ROOT };
