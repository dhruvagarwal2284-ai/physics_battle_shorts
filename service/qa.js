// QA gate: runs after the video exists. A job is only "complete" (and only then
// eligible for upload) if every check here passes. Checks are grouped:
//   file      exists, playable (full decode), codec, size, fps, frame count, duration, non-blank
//   battle    the fight actually ran, both registered fighters were present,
//             enough meaningful interaction happened
//   engine    the browser render used the same simulation as the Node pre-pass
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

  // ---- engine ----
  add('engine', 'render matches simulation', !o.divergence, o.divergence ? o.divergence.split('\n')[0] : 'browser and Node simulations identical');

  const failed = checks.filter((c) => !c.pass);
  return { passed: failed.length === 0, checks, failed: failed.map((c) => `${c.name}: ${c.detail}`) };
}

module.exports = { runQa };
