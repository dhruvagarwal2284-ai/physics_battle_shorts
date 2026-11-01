// Matchup rotation for automated runs: when a run does not name a scenario, pick the
// registered scenario with the FEWEST battles published this season (so every round of the
// season leaderboard completes evenly, even after a skipped upload, a deleted video or a QA
// render), then the one that has gone longest without a completed battle (never-used first).
// Remaining ties are broken by sha256("<run_key>|<scenario_id>"), so the choice is
// deterministic: retrying the same run key with the same history picks the same matchup
// (and therefore the same seed basis), and failed jobs don't advance it.
// Without season data (before season 1, or no counts given) it is the original rule.
'use strict';

const crypto = require('crypto');

/**
 * @param {object}   o
 * @param {string}   o.runKey
 * @param {string[]} o.scenarioIds  registered scenario ids
 * @param {object[]} o.history      job history events, oldest first ({event, scenario_id})
 * @param {object}   [o.published]  {scenario_id: battles published this season}; ids missing
 *                                  from it (not on this season's roster) are only picked when
 *                                  no roster matchup is registered
 * @returns {string} scenario id
 */
function pickScenario({ runKey, scenarioIds, history, published = null }) {
  if (!scenarioIds.length) throw new Error('no scenarios registered');
  let ids = scenarioIds;
  if (published) {
    const onRoster = scenarioIds.filter((id) => published[id] != null);
    if (onRoster.length) ids = onRoster;
  }
  const last = {};
  (history || []).forEach((h, i) => { if (h.event === 'completed' && h.scenario_id) last[h.scenario_id] = i; });
  const tie = (id) => crypto.createHash('sha256').update(`${runKey}|${id}`).digest('hex');
  const pub = (id) => (published && published[id] != null ? published[id] : 0);
  return ids.slice().sort((a, b) => {
    if (pub(a) !== pub(b)) return pub(a) - pub(b);
    const la = last[a] != null ? last[a] : -1, lb = last[b] != null ? last[b] : -1;
    return la !== lb ? la - lb : (tie(a) < tie(b) ? -1 : 1);
  })[0];
}

module.exports = { pickScenario };
