#!/usr/bin/env node
// Instagram setup helper (run it yourself, in your own terminal).
//
//   node scripts/instagram-cli.js connect   one-time: turns a short-lived token from the Graph API
//                                           Explorer into a non-expiring Page token and writes
//                                           INSTAGRAM_USER_ID + INSTAGRAM_ACCESS_TOKEN into .env
//   node scripts/instagram-cli.js check     read-only: is the token valid, which account, quota
//
// Secrets (app secret, tokens) are read from a prompt or the environment, written only to .env,
// and never printed. INSTAGRAM_UPLOAD_ENABLED is never changed here: you switch it on yourself.
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { config } = require('../service/config');
const { checkAccount } = require('../service/instagram');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = process.env.PBS_ENV_FILE || path.join(ROOT, '.env');

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((ok) => rl.question(q, (a) => { rl.close(); ok(a.trim()); }));
}

/** Replace or append KEY=value lines in .env, leaving every other line untouched. */
function writeEnv(values) {
  const lines = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex((l) => new RegExp(`^\\s*${k}\\s*=`).test(l));
    if (i >= 0) lines[i] = `${k}=${v}`; else lines.push(`${k}=${v}`);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  fs.writeFileSync(ENV_FILE, lines.join('\n') + '\n');
}

async function graph(cfg, pathAndQuery, scrub) {
  const url = `${cfg.instagramGraphBase}/${cfg.instagramGraphVersion}/${pathAndQuery}`;
  let res, body;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    body = await res.json().catch(() => ({}));
  } catch (e) { throw new Error(scrub(`network error: ${e.message}`)); }
  if (!res.ok || body.error) throw new Error(scrub(`${pathAndQuery.split('?')[0]}: ${body.error ? body.error.message : 'HTTP ' + res.status}`));
  return body;
}

async function connect() {
  const cfg = config();
  const appId = process.env.META_APP_ID || await ask('Meta app ID: ');
  const secret = process.env.META_APP_SECRET || await ask('Meta app secret (not shown again, not saved): ');
  const short = process.env.META_USER_TOKEN || await ask('User access token from the Graph API Explorer: ');
  if (!/^\d{5,30}$/.test(appId) || !secret || !short) throw new Error('app ID (digits), app secret and user token are all required');
  const secrets = [secret, short];
  const scrub = (s) => secrets.reduce((t, x) => (x ? t.split(x).join('[REDACTED]') : t), String(s));
  const q = (o) => new URLSearchParams(o).toString();

  const ll = await graph(cfg, `oauth/access_token?${q({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: short })}`, scrub);
  secrets.push(ll.access_token);
  const pages = await graph(cfg, `me/accounts?${q({ fields: 'name,id,access_token,instagram_business_account{id,username}', limit: '100', access_token: ll.access_token })}`, scrub);
  const linked = (pages.data || []).filter((p) => p.instagram_business_account && p.access_token);
  for (const p of pages.data || []) secrets.push(p.access_token);
  if (!linked.length) {
    const names = (pages.data || []).map((p) => p.name).join(', ') || 'none';
    throw new Error(`no Facebook Page with a linked Instagram professional account was found (Pages this token can see: ${names}). Link the account to the Page, and grant pages_show_list + instagram_basic in the Explorer.`);
  }
  let page = linked[0];
  if (linked.length > 1) {
    linked.forEach((p, i) => console.log(`  ${i + 1}. ${p.name} -> @${p.instagram_business_account.username}`));
    const n = Number(await ask(`Which one (1-${linked.length})? `));
    if (!(n >= 1 && n <= linked.length)) throw new Error('no choice made');
    page = linked[n - 1];
  }
  // How long does this Page token live, and does it have the publishing permission?
  let info = {};
  try { info = (await graph(cfg, `debug_token?${q({ input_token: page.access_token, access_token: `${appId}|${secret}` })}`, scrub)).data || {}; } catch (e) { info = { error: e.message }; }
  const scopes = info.scopes || [];
  const missing = ['instagram_basic', 'instagram_content_publish'].filter((s) => !scopes.includes(s));

  writeEnv({ INSTAGRAM_USER_ID: page.instagram_business_account.id, INSTAGRAM_ACCESS_TOKEN: page.access_token });
  console.log(`Saved to ${ENV_FILE} (token not shown):`);
  console.log(`  Page:       ${page.name}`);
  console.log(`  Instagram:  @${page.instagram_business_account.username} (id ${page.instagram_business_account.id})`);
  console.log(`  Expires:    ${info.expires_at === 0 ? 'never (Page token)' : info.expires_at ? new Date(info.expires_at * 1000).toISOString() : 'unknown' + (info.error ? ' - ' + info.error : '')}`);
  if (missing.length) console.log(`  WARNING: missing permission(s) ${missing.join(', ')} - regenerate the Explorer token with them, then run connect again.`);
  console.log('INSTAGRAM_UPLOAD_ENABLED was not changed. Run "node scripts/instagram-cli.js check" next.');
}

async function check() {
  const cfg = config();
  const r = await checkAccount(cfg);
  if (!r.ok) { console.error(`Instagram check FAILED: ${r.error}`); process.exitCode = 1; return; }
  console.log(`Instagram OK: @${r.username} (id ${r.id}), ${r.media_count} posts`);
  if (r.publishing_limit) console.log(`Publishing quota (24 h): ${r.publishing_limit.used}/${r.publishing_limit.total}`);
  console.log(`INSTAGRAM_UPLOAD_ENABLED is ${cfg.instagramUploadEnabled ? 'ON: every slot posts a Reel after its YouTube upload' : 'OFF: nothing is posted'}`);
}

const cmd = process.argv[2];
const run = cmd === 'connect' ? connect : cmd === 'check' ? check : null;
if (!run) { console.log('usage: node scripts/instagram-cli.js connect|check'); process.exit(2); }
run().catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
