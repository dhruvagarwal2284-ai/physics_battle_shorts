// Weekly leaderboard snapshots: one folder per India date under <OUTPUT_DIR>/leaderboards/,
// with its state in status.json (so it survives an engine restart). One snapshot renders at a
// time, in a child process (service/leaderboard_worker.js), never on the HTTP thread.
//
// Idempotent per date / run key (run key 'pbs-lb-YYYY-MM-DD'):
//   - a snapshot that is queued, rendering or complete is reused, never rendered twice
//   - a snapshot whose YouTube upload is uploaded/uploading is NEVER rendered again
//   - a failed snapshot is retried by the next generate call, at most MAX_ATTEMPTS times
// States: queued -> running -> aggregating -> rendering -> slides -> validating -> complete | failed
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const L = require('./leaderboard');
const uploads = require('./uploads');

const TERMINAL = new Set(['complete', 'failed']);
const MAX_ATTEMPTS = 3;
const ID_RE = /^lb_\d{8}$/;

function createLeaderboardStore({ cfg, log = () => {}, runner = null, timeoutMs = 20 * 60 * 1000 }) {
  const root = cfg.leaderboardDir;
  const snaps = new Map();
  const queue = [];
  let running = null;

  const statusFile = (dir) => path.join(dir, 'status.json');
  const save = (s) => {
    s.updated_at = new Date().toISOString();
    const f = statusFile(s.dir), tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.assign({}, s, { dir: undefined }), null, 2) + '\n');
    require('./uploads').renameRetry(tmp, f); // Windows AV/indexer locks: retried briefly
  };
  // load existing snapshots; anything that was in flight cannot be resumed
  try {
    for (const d of fs.readdirSync(root).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))) {
      const dir = path.join(root, d);
      let s = null;
      try { s = JSON.parse(fs.readFileSync(statusFile(dir), 'utf8')); } catch (_) { s = null; }
      if (!s || !ID_RE.test(s.id || '')) continue;
      s.dir = dir;
      if (!TERMINAL.has(s.status)) { Object.assign(s, { status: 'failed', error: 'engine restarted while the snapshot was in progress', stage: 'engine' }); save(s); }
      snaps.set(s.id, s);
    }
  } catch (_) { /* no leaderboards yet */ }

  function view(s) {
    if (!s) return null;
    const files = {};
    for (const f of ['leaderboard.json', 'metadata.json', 'video.mp4', 'thumbnail.png', 'qa.json']) { const p = path.join(s.dir, f); files[f] = fs.existsSync(p) && fs.statSync(p).size > 0; }
    let lb = null, metadata = null, qa = null;
    try { lb = JSON.parse(fs.readFileSync(path.join(s.dir, 'leaderboard.json'), 'utf8')); } catch (_) { lb = null; }
    try { qa = JSON.parse(fs.readFileSync(path.join(s.dir, 'qa.json'), 'utf8')); } catch (_) { qa = null; }
    if (s.status === 'complete') { try { metadata = JSON.parse(fs.readFileSync(path.join(s.dir, 'metadata.json'), 'utf8')); } catch (_) { metadata = null; } }
    const slides = lb && Array.isArray(lb.slides) ? lb.slides.map((x) => Object.assign({}, x, { exists: fs.existsSync(path.join(s.dir, x.file)) })) : [];
    return {
      id: s.id, date: s.date, run_key: s.run_key || null, status: s.status, progress: s.progress, attempts: s.attempts,
      created_at: s.created_at, updated_at: s.updated_at, finished_at: s.finished_at || null,
      error: s.error || null, stage: s.stage || null, render: s.render,
      dir: s.dir, video_abs_path: s.status === 'complete' ? path.join(s.dir, 'video.mp4') : null,
      files, slides, qa, metadata,
      week: lb ? lb.week : null, season: lb && lb.season ? lb.season.n : null, finale: !!(lb && lb.season && lb.season.finale), total_battles: lb ? lb.total_battles : null,
      standings: lb ? lb.standings.map((r) => ({ rank: r.rank, weapon: r.weapon, battles: r.battles, wins: r.wins, losses: r.losses, draws: r.draws, win_pct: r.win_pct, change: r.change, points: r.points })) : null,
      upload: uploads.readUpload(s.dir, s.id), instagram: uploads.readInstagram(s.dir, s.id),
    };
  }

  function finish(s, ok, extra) {
    Object.assign(s, { status: ok ? 'complete' : 'failed', progress: ok ? 100 : s.progress, finished_at: new Date().toISOString() }, extra);
    save(s);
    log(`${s.id} leaderboard ${ok ? 'complete' : 'FAILED: ' + s.error}`);
    running = null;
    setImmediate(pump);
  }

  function onMessage(s, m) {
    if (m.type === 'status') { s.status = m.status; save(s); }
    else if (m.type === 'progress') s.progress = m.progress;
    else if (m.type === 'log') log(`${s.id} ${m.message}`);
  }

  function pump() {
    if (running || !queue.length) return;
    const s = snaps.get(queue.shift());
    if (!s || s.status !== 'queued') return pump();
    running = s;
    Object.assign(s, { status: 'running', started_at: new Date().toISOString(), error: null, stage: null });
    save(s);
    log(`${s.id} leaderboard running (attempt ${s.attempts})`);
    if (runner) {
      // In-process runner (tests): async (dir, emit) => {ok, qa, error?, stage?}
      Promise.resolve().then(() => runner(s.dir, (m) => onMessage(s, m))).then(
        (o) => finish(s, !!(o && o.ok), o && o.ok ? { qa: { passed: true, failed: [] } } : { error: (o && o.error) || 'failed', stage: (o && o.stage) || 'engine', qa: o && o.qa ? { passed: false, failed: o.qa.failed } : null }),
        (e) => finish(s, false, { error: String(e && e.message || e).slice(0, 500), stage: 'engine' }));
      return;
    }
    const child = spawn(process.execPath, [path.join(__dirname, 'leaderboard_worker.js'), s.dir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = '', stderr = '', outcome = null;
    const timer = setTimeout(() => { outcome = outcome || { type: 'error', error: `leaderboard timed out after ${timeoutMs / 60000} min`, stage: 'engine' }; child.kill(); }, timeoutMs);
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (_) { continue; }
        if (m.type === 'done' || m.type === 'error') outcome = m; else onMessage(s, m);
      }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stderr.trim()) { try { fs.appendFileSync(path.join(s.dir, 'logs', 'worker.stderr.log'), stderr); } catch (_) { /* ignore */ } }
      if (outcome && outcome.type === 'done' && code === 0) finish(s, true, { qa: outcome.qa });
      else {
        const o = outcome || { error: `worker exited with code ${code}${stderr ? ': ' + stderr.trim().split('\n').slice(-1)[0] : ''}`, stage: 'engine' };
        finish(s, false, { error: o.error, stage: o.stage, qa: o.qa || null });
      }
    });
    child.on('error', (e) => { clearTimeout(timer); finish(s, false, { error: `could not start worker: ${e.message}`, stage: 'engine' }); });
  }

  /**
   * @returns {{status: number, body: object}}  202 queued, 200 reused, 409 refused
   */
  function generate({ runKey = null, date = null, render = {}, workers } = {}) {
    if (cfg.leaderboardEnabled !== true) return { status: 409, body: { error: 'LEADERBOARD_ENABLED is false; no leaderboard is generated', disabled: true } };
    const d = date || L.dateForRunKey(runKey);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) return { status: 422, body: { error: 'date must be YYYY-MM-DD' } };
    const id = L.snapshotId(d);
    const dir = path.join(root, d);
    let s = snaps.get(id);
    if (s) {
      const up = uploads.readUpload(s.dir, s.id);
      if (['uploaded', 'uploading', 'unreadable'].includes(up.status)) return { status: 200, body: Object.assign({ reused: true, note: `YouTube upload is ${up.status}; the snapshot is never rendered again` }, view(s)) };
      if (s.status !== 'failed') return { status: 200, body: Object.assign({ reused: true }, view(s)) };
      if ((s.attempts || 0) >= MAX_ATTEMPTS) return { status: 409, body: Object.assign({}, view(s), { last_error: s.error || null, error: `leaderboard ${id} failed ${s.attempts} times; not generating it again automatically` }) };
    }
    const now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
    const rnd = Object.assign({ width: 1080, height: 1920, fps: 60 }, render);
    fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({
      id, date: d, run_key: runKey, created_at: now, until: now,
      source_dir: cfg.leaderboardSourceDir, lb_root: root, exclude: [...cfg.leaderboardExclude], render: rnd, workers,
      season_start: cfg.leaderboardSeasonStart || undefined,
    }, null, 2) + '\n');
    s = Object.assign(s || { id, date: d, created_at: now, attempts: 0 }, { dir, run_key: runKey, status: 'queued', progress: 0, render: rnd, error: null, stage: null, qa: null, finished_at: null });
    s.attempts = (s.attempts || 0) + 1;
    snaps.set(id, s);
    save(s);
    queue.push(id);
    log(`${id} leaderboard queued (run key ${runKey || '-'}, attempt ${s.attempts}, ${rnd.width}x${rnd.height})`);
    setImmediate(pump);
    return { status: 202, body: Object.assign({ reused: false }, view(s)) };
  }

  return {
    generate, pump,
    get: (id) => snaps.get(id) || null,
    view: (id) => view(snaps.get(id)),
    list: () => [...snaps.values()].sort((a, b) => a.date.localeCompare(b.date)).map(view),
    stats: () => ({ running: running ? running.id : null, queued: queue.length, total: snaps.size }),
  };
}

module.exports = { createLeaderboardStore, MAX_ATTEMPTS, ID_RE };
