// Synthetic Season 2 battle records for local leaderboard/bracket previews and tests.
// NEVER used by the server or the weekly run: it writes a fake <source> folder (battle.json,
// result.json, upload.json per official slot of data/season2/manifest.json) whose outcomes are
// made up from a hash, so the preview can show every beat (rise, fall, streaks, bracket) before
// real Season 2 battles exist. Previews built from it are labelled "demo" by the caller.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S2 = require('./season2');

const h = (s) => crypto.createHash('sha256').update(String(s)).digest().readUInt32BE(0) / 0x100000000;
const write = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };

/** Default weapon strength for the made-up results (higher wins more often). */
const STRENGTH = { sword: 0.62, hammer: 0.55, bow: 0.47, shield: 0.36 };

function writeRun(dir, { day, id, runKey, fighters, scenarioId, winner, uploadedAt, createdAt, video = null }) {
  const job = path.join(dir, day, `battle_${id}`);
  write(path.join(job, 'battle.json'), { job_id: `battle_${id}`, source: runKey, created_at: createdAt, plan: { scenario_id: scenarioId, fighters, arena: 'open' }, render: { fps: 60 } });
  write(path.join(job, 'result.json'), { winner, decision: 'KO', duration: 20 + Math.round(h(id + 'd') * 30) });
  write(path.join(job, 'upload.json'), { status: 'uploaded', video_id: `demo${id}`.slice(0, 11), uploaded_at: uploadedAt });
  if (video && video.events) fs.copyFileSync(video.events, path.join(job, 'events.json'));
  if (video && video.mp4) fs.copyFileSync(video.mp4, path.join(job, 'video.mp4'));
  return job;
}

/**
 * Fill `dir` with the first `through` official battles (+ optional bracket results).
 * @param o.skip      battle numbers left out (shown as missed slots)
 * @param o.bracket   ['sf1','sf2','final'] matches to mark as played (needs through >= 48)
 * @param o.video     { fighters:[a,b], events, mp4 } a real battle whose events/video are copied
 *                    into the first slot with the same pair (gives the replay intro real footage)
 */
function makeDemoSource(dir, { through = 20, skip = [], bracket = [], video = null, strength = STRENGTH, seed = 'demo' } = {}) {
  const slots = S2.load().manifest.slots.filter((s) => s.battle <= through && !skip.includes(s.battle));
  let videoUsed = false;
  for (const s of slots) {
    const [a, b] = s.fighters;
    const pa = strength[a] / (strength[a] + strength[b]);
    const winner = h(`${seed}:${s.battle}`) < pa ? a : b;
    const t = Date.parse(s.utc);
    const pair = video && !videoUsed && [a, b].slice().sort().join() === video.fighters.slice().sort().join();
    if (pair) videoUsed = true;
    writeRun(dir, { day: s.ist_date, id: `${s.ist_date.replace(/-/g, '')}_${1000 + s.battle}`, runKey: s.run_key, fighters: s.fighters, scenarioId: s.scenario_id,
      winner: pair && video.winner ? video.winner : winner, createdAt: new Date(t - 30 * 60e3).toISOString(), uploadedAt: new Date(t + 6 * 60e3).toISOString(), video: pair ? video : null });
  }
  if (bracket.length) {
    const st = S2.bracketState(dir);
    const m = st.seeding.matches;
    const rules = S2.load().rules.bracket.matches;
    const win = (p, k) => (h(`${seed}:${k}`) < strength[p[0]] / (strength[p[0]] + strength[p[1]]) ? p[0] : p[1]);
    const res = {};
    for (const r of rules) {
      if (!bracket.includes(r.id)) continue;
      const pair = r.id === 'final' ? (res.sf1 && res.sf2 ? [res.sf1, res.sf2] : null) : m[r.id];
      if (!pair) continue;
      res[r.id] = win(pair, r.id);
      const t = Date.parse(r.ist);
      const day = r.ist.slice(0, 10);
      writeRun(dir, { day, id: `${day.replace(/-/g, '')}_9${rules.indexOf(r)}`, runKey: r.run_key, fighters: pair, scenarioId: `${pair[0]}_vs_${pair[1]}`, winner: res[r.id],
        createdAt: new Date(t - 30 * 60e3).toISOString(), uploadedAt: new Date(t + 6 * 60e3).toISOString() });
    }
  }
  return { dir, battles: slots.length, videoUsed };
}

module.exports = { makeDemoSource, STRENGTH };
