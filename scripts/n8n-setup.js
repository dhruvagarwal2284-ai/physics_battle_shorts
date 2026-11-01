#!/usr/bin/env node
// Imports the production workflows into the local n8n and wires their credentials.
// It NEVER activates the daily schedule.
//
//   node scripts/n8n-setup.js            import/update credentials + workflows (n8n must be stopped)
//   node scripts/n8n-setup.js --only=production_error_alert.json,leaderboard_weekly.json
//                                         import just those workflows (the others are left untouched)
//   node scripts/n8n-setup.js --status   show what n8n has imported/published (read only)
//
// What it does (all through the official n8n CLI, against the default ~/.n8n database):
//   1. finds the existing "Telegram account" and "YouTube account" credentials by name
//      (`n8n export:credentials` without --decrypted: no secret ever leaves n8n's encryption)
//   2. creates/updates the "Physics Engine API" Header Auth credential from ENGINE_API_KEY in
//      .env (temporary 0600 file in the OS temp dir, deleted immediately after the import)
//   3. imports n8n/production_daily.json, n8n/production_error_alert.json, the weekly
//      n8n/leaderboard_weekly.json and the manual, read-only n8n/ops_youtube_check.json with the real
//      credential ids, TELEGRAM_CHAT_ID and the pending-records folder filled in
//      (n8n deactivates every imported workflow; the daily schedule stays OFF)
//   4. publishes ONLY the failure workflow: n8n runs error workflows from their published
//      version, and an Error Trigger workflow has no schedule of its own.
// No secret is printed. Run it again after regenerating the workflows.
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { config } = require('../service/config');
const gen = require('./build-n8n-workflows');

const ROOT = path.resolve(__dirname, '..');
const N8N = process.env.N8N_CMD || 'n8n';
const ENGINE_CRED = { name: 'Physics Engine API', type: 'httpHeaderAuth', placeholder: 'pbsEngineApiKey01', fallbackId: 'pbsEngineApiKey01' };
const LINKED = [
  { name: 'Telegram account', type: 'telegramApi', placeholder: 'pbsTelegramCred01' },
  { name: 'YouTube account', type: 'youTubeOAuth2Api', placeholder: 'pbsYouTubeOAuth001' },
];

const die = (m) => { console.error(`ERROR: ${m}`); process.exit(2); };
// Imported in this order (the failure workflow first: the others name it as their errorWorkflow).
// All are imported INACTIVE; only the failure workflow is published (step 4).
const WORKFLOW_FILES = ['production_error_alert.json', 'production_daily.json', 'ops_youtube_check.json', 'leaderboard_weekly.json'];
// --only=a.json,b.json imports just those files (e.g. add the weekly leaderboard + the updated
// failure workflow WITHOUT re-importing production_daily.json, which an import would deactivate).
function selectedFiles() {
  const a = process.argv.find((s) => s.startsWith('--only='));
  if (!a) return WORKFLOW_FILES;
  const want = a.slice(7).split(',').map((s) => s.trim()).filter(Boolean);
  const bad = want.filter((f) => !WORKFLOW_FILES.includes(f));
  if (bad.length || !want.length) die(`--only accepts: ${WORKFLOW_FILES.join(', ')}`);
  return WORKFLOW_FILES.filter((f) => want.includes(f));
}
const tmpFile = (tag) => path.join(os.tmpdir(), `pbs-n8n-${tag}-${crypto.randomBytes(6).toString('hex')}.json`);

function n8n(argv, { quiet = false } = {}) {
  const r = spawnSync(N8N, argv, { shell: process.platform === 'win32', encoding: 'utf8', env: Object.assign({}, process.env, { N8N_DIAGNOSTICS_ENABLED: 'false' }), timeout: 180000 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (r.status !== 0) throw new Error(`n8n ${argv[0]} failed (exit ${r.status}): ${out.trim().split('\n').slice(-6).join(' | ')}`);
  if (!quiet) for (const l of out.split('\n').map((s) => s.trim()).filter((s) => /Successfully|Publishing|unpublish|imported|Importing/i.test(s))) console.log(`   n8n: ${l}`);
  return out;
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

function listCredentials() {
  const f = tmpFile('creds');
  try {
    n8n(['export:credentials', '--all', `--output=${f}`], { quiet: true });   // encrypted export: ids/names/types only used
    const arr = JSON.parse(fs.readFileSync(f, 'utf8'));
    return arr.map((c) => ({ id: c.id, name: c.name, type: c.type }));
  } catch (e) {
    if (/No credentials found/i.test(e.message)) return [];
    throw e;
  } finally { fs.rmSync(f, { force: true }); }
}

function allowedFolders() {
  const v = process.env.N8N_RESTRICT_FILE_ACCESS_TO;
  const list = v ? v.split(';').map((s) => s.trim()).filter(Boolean) : [path.join(os.homedir(), '.n8n-files')];
  return list.map((p) => path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir())).toLowerCase());
}

async function status() {
  console.log('Published (active) workflows:');
  console.log(n8n(['list:workflow', '--active=true'], { quiet: true }).split('\n').filter((l) => /\|/.test(l)).map((l) => '  ' + l.trim()).join('\n') || '  (none)');
  console.log('All workflows:');
  console.log(n8n(['list:workflow'], { quiet: true }).split('\n').filter((l) => /\|/.test(l)).map((l) => '  ' + l.trim()).join('\n') || '  (none)');
  const creds = listCredentials();
  for (const c of [ENGINE_CRED, ...LINKED]) console.log(`Credential "${c.name}" (${c.type}): ${creds.some((x) => x.name === c.name && x.type === c.type) ? 'present' : 'MISSING'}`);
}

async function setup() {
  const cfg = config();
  if (await portInUse(5678) && !process.argv.includes('--allow-running')) die('n8n is running on port 5678. Stop it first: the CLI writes to the database and a running n8n would not pick the changes up.');
  if (!cfg.apiKey) die('ENGINE_API_KEY is not set in .env');
  // The files on disk must match the generator (tests enforce this too).
  const built = gen.buildAll();
  for (const f of ['production_daily.json', 'production_error_alert.json', 'ops_youtube_check.json', 'leaderboard_weekly.json']) {
    if (fs.readFileSync(path.join(ROOT, 'n8n', f), 'utf8') !== JSON.stringify(built[f], null, 2) + '\n') die(`n8n/${f} is stale: run node scripts/build-n8n-workflows.js first`);
  }

  console.log('1. Looking up existing credentials (names/ids only)');
  const creds = listCredentials();
  const idFor = {};
  for (const c of LINKED) {
    const found = creds.filter((x) => x.name === c.name && x.type === c.type);
    if (found.length > 1) die(`more than one "${c.name}" credential exists; rename the extra one in n8n`);
    if (found.length) { idFor[c.placeholder] = found[0].id; console.log(`   "${c.name}" found`); }
    else console.log(`   WARNING: "${c.name}" (${c.type}) not found; create it in n8n, then run this again`);
  }

  console.log('2. Creating/updating the "Physics Engine API" credential from ENGINE_API_KEY');
  const existing = creds.find((x) => x.name === ENGINE_CRED.name && x.type === ENGINE_CRED.type);
  const engineId = existing ? existing.id : ENGINE_CRED.fallbackId;
  const credFile = tmpFile('engine-cred');
  try {
    fs.writeFileSync(credFile, JSON.stringify([{ id: engineId, name: ENGINE_CRED.name, type: ENGINE_CRED.type, data: { name: 'Authorization', value: `Bearer ${cfg.apiKey}` } }]), { mode: 0o600 });
    n8n(['import:credentials', `--input=${credFile}`]);
  } finally { fs.rmSync(credFile, { force: true }); }
  idFor[ENGINE_CRED.placeholder] = engineId;

  console.log('3. Importing the production workflows, the weekly leaderboard + the read-only YouTube check (imported inactive)');
  const chat = cfg.telegramChatId;
  const chatOk = /^-?\d{5,20}$/.test(chat) || /^@\w{4,}$/.test(chat);
  if (!chatOk) console.log('   WARNING: TELEGRAM_CHAT_ID is empty or invalid; failure alerts will not be sent');
  const pending = cfg.pendingRunsDir;
  fs.mkdirSync(pending, { recursive: true });
  if (!allowedFolders().some((a) => path.resolve(pending).toLowerCase().startsWith(a))) console.log(`   WARNING: ${pending} is outside n8n's allowed file folders (N8N_RESTRICT_FILE_ACCESS_TO); the engine-down fallback record cannot be written`);
  for (const f of selectedFiles()) {
    let txt = fs.readFileSync(path.join(ROOT, 'n8n', f), 'utf8');
    for (const [ph, real] of Object.entries(idFor)) txt = txt.split(`"${ph}"`).join(JSON.stringify(real));
    txt = txt.split('__PENDING_RUNS_DIR__').join(pending.replace(/\\/g, '/'));
    if (chatOk) txt = txt.split('__TELEGRAM_CHAT_ID__').join(chat);
    const wf = JSON.parse(txt);
    wf.active = false;
    const tf = tmpFile('wf');
    try {
      fs.writeFileSync(tf, JSON.stringify(wf), { mode: 0o600 });
      n8n(['import:workflow', `--input=${tf}`]);
    } finally { fs.rmSync(tf, { force: true }); }
    console.log(`   imported ${wf.name} (${wf.id})`);
  }

  console.log('4. Publishing the failure workflow only (the daily schedule stays OFF)');
  if (selectedFiles().includes('production_error_alert.json')) n8n(['publish:workflow', `--id=${gen.ERROR_WF_ID}`]);
  else console.log('   (failure workflow not in --only: left as it is)');
  console.log(`\nDone. Imported (INACTIVE): ${selectedFiles().join(', ')}.`);
  console.log('Activate the 21:00 + 23:00 IST schedule only after the acceptance checks (docs/SERVICE.md "Activate / deactivate");');
  console.log('activate the Sunday leaderboard only after its own checks (docs/LEADERBOARD.md "Go live").');
}

(process.argv.includes('--status') ? status() : setup()).catch((e) => { console.error(`ERROR: ${e.message}`); process.exit(1); });
