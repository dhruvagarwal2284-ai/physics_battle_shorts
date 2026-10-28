// Matchup rotation for automated runs: when a run does not name a scenario, pick the
// registered scenario that has gone longest without a completed battle (never-used
// first). Ties are broken by sha256("<run_key>|<scenario_id>"), so the choice is
// deterministic: retrying the same run key with the same history picks the same
// matchup (and therefore the same seed basis), and failed jobs don't advance it.
'use strict';

const crypto = require('crypto');

/**
 * @param {object}   o
 * @param {string}   o.runKey
 * @param {string[]} o.scenarioIds  registered scenario ids
 * @param {object[]} o.history      job history events, oldest first ({event, scenario_id})
 * @returns {string} scenario id
 */
function pickScenario({ runKey, scenarioIds, history }) {
  if (!scenarioIds.length) throw new Error('no scenarios registered');
  const last = {};
  (history || []).forEach((h, i) => { if (h.event === 'completed' && h.scenario_id) last[h.scenario_id] = i; });
  const tie = (id) => crypto.createHash('sha256').update(`${runKey}|${id}`).digest('hex');
  return scenarioIds.slice().sort((a, b) => {
    const la = last[a] != null ? last[a] : -1, lb = last[b] != null ? last[b] : -1;
    return la !== lb ? la - lb : (tie(a) < tie(b) ? -1 : 1);
  })[0];
}

module.exports = { pickScenario };
