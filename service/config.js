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
    engineUrl: env.ENGINE_URL || `http://127.0.0.1:${Number(env.ENGINE_PORT || 3810)}`,
    groqKey: env.GROQ_API_KEY || '',
    groqModel: env.GROQ_MODEL || '',
    youtubeUploadEnabled: /^(1|true|yes)$/i.test(env.YOUTUBE_UPLOAD_ENABLED || 'false'),
  };
}

module.exports = { loadEnv, config, ROOT };
