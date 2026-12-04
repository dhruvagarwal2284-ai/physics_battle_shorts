// QA gate: runs after the video exists. A job is only "complete" (and only then
// eligible for upload) if every check here passes. Checks are grouped:
//   file      exists, playable (full decode), codec, size, fps, frame count, duration, non-blank
//   battle    the fight actually ran, both registered fighters were present,
//             enough meaningful interaction happened
//   engine    the browser render used the same simulation as the Node pre-pass
//   audio     loudness-normalised renders only (render.loudness; Season 2): integrated
//             loudness on target, true peak under the ceiling, no clipped samples, all
//             measured on the encoded MP4. Season 1 jobs (no render.loudness) skip it.
'use strict';

const DMG = new Set(['HIT', 'CRITICAL_HIT']);

/**
 * @param {object} o
 * @param {object} o.plan         validated plan
 * @param {object} o.spec         registry scenario spec
 * @param {object} o.summary      battle.summary()
 * @param {object[]} o.events     battle event log
 * @param {object} o.validation   ffmpeg validate() output {problems, info, frameStats}
 * @param {object} o.render       {width,height,fps,audio}
 * @param {number} o.totalFrames
 * @param {string|null} o.divergence
 * @param {number} o.fightStart   seconds
 * @param {object} [o.loudness]   ffmpeg.normalizeLoudness() report (when render.loudness)
 */
function runQa(o) {
  const q = Object.assign({ min_damaging_hits: 3, min_interactions: 5, min_video_duration: 15, max_video_duration: 65 }, o.spec.qa || {});
  const checks = [];
  const add = (group, name, pass, detail) => checks.push({ group, name, pass: !!pass, detail });
  const v = o.validation || { problems: ['no validation result'], info: null };
  const info = v.info || {};

  // ---- file ----
  add('file', 'file exists and is playable', v.info && !v.problems.some((p) => /does not exist|decode errors|could not decode|no video stream/.test(p)),
    v.problems.filter((p) => /exist|decode/.test(p)).join('; ') || 'full decode clean');
  add('file', 'dimensions', info.width === o.render.width && info.height === o.render.height, `${info.width}x${info.height} (expected ${o.render.width}x${o.render.height})`);
  add('file', 'fps', Math.abs((info.fps || 0) - o.render.fps) < 0.01, `${info.fps} (expected ${o.render.fps})`);
  add('file', 'frame count', info.frames === o.totalFrames, `${info.frames} (expected ${o.totalFrames})`);
  const expDur = o.totalFrames / o.render.fps;
  add('file', 'duration', info.duration != null && Math.abs(info.duration - expDur) < 0.25 && info.duration >= q.min_video_duration && info.duration <= q.max_video_duration,
    `${info.duration != null ? info.duration.toFixed(2) : '?'} s (expected ${expDur.toFixed(2)} s, allowed ${q.min_video_duration}-${q.max_video_duration})`);
  add('file', 'non-empty frames', !v.problems.some((p) => /blank/.test(p)) && (v.frameStats || []).length > 0, (v.problems.filter((p) => /blank/.test(p)).join('; ')) || `${(v.frameStats || []).length} sampled frames have content`);
  if (o.render.audio) add('file', 'audio track', info.audio && info.audio.codec === 'aac', info.audio ? `${info.audio.codec}` : 'missing');
  const other = v.problems.filter((p) => !/exist|decode|blank|size |fps |duration |frames|audio/.test(p));
  if (other.length) add('file', 'other file checks', false, other.join('; '));

  // ---- battle ----
  const sm = o.summary;
  const fightSeconds = (sm.koTime != null ? sm.koTime : sm.duration) - o.fightStart;
  add('battle', 'battle occurred', sm.frames > 0 && fightSeconds >= 5 && (sm.decision === 'ko' || sm.decision === 'time'), `${fightSeconds.toFixed(1)} s of fighting, decision ${sm.decision}`);
  const names = sm.combatants.map((c) => c.name);
  add('battle', 'both combatants present', names.length === 2 && o.plan.fighters.every((f) => names.includes(f)), names.join(' vs '));
  const hits = o.events.filter((e) => DMG.has(e.type)).length;
  const interactions = o.events.filter((e) => DMG.has(e.type) || e.type === 'DEFLECT' || e.type === 'BLOCK' || e.type === 'CLASH').length;
  add('battle', 'meaningful interaction', hits >= q.min_damaging_hits && interactions >= q.min_interactions, `${hits} damaging hits, ${interactions} interactions (min ${q.min_damaging_hits} / ${q.min_interactions})`);
  const each = sm.combatants.every((c) => c.hitsLanded > 0 || c.damageDealt > 0);
  add('battle', 'both fighters engaged', each || sm.decision === 'ko', sm.combatants.map((c) => `${c.name} ${c.hitsLanded} hits`).join(', '));

  // ---- audio (loudness) ----
  let loud = null;
  if (o.render.loudness === true && o.render.audio !== false) {
    const L = o.loudness;
    const lt = Object.assign({ integrated: -14, tolerance: 1, max_true_peak: -0.5 }, q.loudness || {});
    const out = L && L.output ? L.output : null;
    loud = out ? {
      integrated_lufs: out.I, true_peak_dbtp: out.TP, lra_lu: out.LRA, sample_peak_dbfs: out.sample_peak_db, clipped_samples: out.clipped_samples,
      input_lufs: L.input.I, input_true_peak_dbtp: L.input.TP, gain_db: L.gain_db, normalization_type: L.normalization_type,
      limiter: L.limiter, attempts: L.attempts, target: lt,
    } : null;
    add('audio', 'loudness normalised', !!out, out ? `${L.input.I} -> ${out.I} LUFS (${L.normalization_type}${L.limiter ? `, limiter ${L.limiter.ceiling_db} dB` : ''})` : 'no loudness report');
    if (out) {
      add('audio', 'integrated loudness', out.I != null && Math.abs(out.I - lt.integrated) <= lt.tolerance, `${out.I} LUFS (target ${lt.integrated} +-${lt.tolerance})`);
      add('audio', 'true peak', out.TP != null && out.TP <= lt.max_true_peak, `${out.TP} dBTP (max ${lt.max_true_peak})`);
      add('audio', 'no clipping', out.clipped_samples === 0, `${out.clipped_samples} clipped samples, sample peak ${out.sample_peak_db} dBFS`);
    }
  }

  // ---- arena event (WS6; only plans with arena_event) ----
  if (o.plan.arena_event) {
    const ae = sm.arena_event, fps = o.render.fps || 60;
    const ph = o.events.filter((e) => e.type === 'ARENA_EVENT');
    const eh = o.events.filter((e) => e.type === 'HAZARD_HIT' && e.event === o.plan.arena_event);
    add('event', 'arena event ran', ae && ae.id === o.plan.arena_event && ae.warnings >= 1, ae ? `${ae.id}: ${ae.warnings} warnings, ${ae.cycles} rises, first warning ${ae.first_warn_s} s into the fight` : 'no arena_event summary');
    const bad = ph.filter((e) => e.phase === 'rise').filter((r) => {
      const w = ph.find((e) => e.phase === 'warn' && e.cycle === r.cycle);
      return !w || r.frame - w.frame < Math.floor(0.8 * fps);
    });
    add('event', 'warning before every rise', ae && !bad.length, bad.length ? `${bad.length} rise(s) without a >= 0.8 s warning` : `${ph.filter((e) => e.phase === 'rise').length} rise(s), each after a ${ae ? ae.warn_s : '?'} s warning`);
    const firstRise = ph.find((e) => e.phase === 'rise');
    const early = eh.filter((e) => !firstRise || e.frame < firstRise.frame);
    const tot = sm.combatants.reduce((s, c) => s + (c.maxHp - c.hp), 0), dmg = eh.reduce((s, e) => s + e.amount, 0);
    const maxHit = eh.reduce((m, e) => Math.max(m, e.amount), 0);
    add('event', 'event damage capped and timed', ae && !early.length && maxHit <= ae.cap && dmg <= 0.2 * Math.max(1, tot),
      `${eh.length} hits, ${dmg} dmg (${(100 * dmg / Math.max(1, tot)).toFixed(1)}% of all, max 20%), max hit ${maxHit} (cap ${ae ? ae.cap : '?'}), ${early.length} before the first rise`);
  }

  // ---- engine ----
  add('engine', 'render matches simulation', !o.divergence, o.divergence ? o.divergence.split('\n')[0] : 'browser and Node simulations identical');

  const failed = checks.filter((c) => !c.pass);
  const res = { passed: failed.length === 0, checks, failed: failed.map((c) => `${c.name}: ${c.detail}`) };
  if (loud) res.loudness = loud;
  return res;
}

module.exports = { runQa };
