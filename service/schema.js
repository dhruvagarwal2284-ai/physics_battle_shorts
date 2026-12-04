// JSON Schema of a battle plan, generated from the registry (single source of
// truth). Used for:
//   * GET /schema/:scenario_id (documentation / n8n)
//   * Groq structured output (response_format json_schema, strict mode)
// Strict-mode rules (Groq): every property required, additionalProperties false.
// Optional human text is therefore modelled as string-or-null.
'use strict';

const registry = require('./registry');

/**
 * @param {object} spec        registry scenario
 * @param {object} [o]
 * @param {boolean} [o.forLlm] seed omitted (the application supplies it; no LLM tokens spent on it)
 * @param {number} [o.abilityCount] exact abilities per fighter (Season 2 content plan); default 0..max
 */
function planJsonSchema(spec, o = {}) {
  const params = {};
  for (const [k, p] of Object.entries(spec.parameters)) {
    params[k] = { type: p.type === 'integer' ? 'integer' : 'number', minimum: p.min, maximum: p.max, description: `${p.description} Range ${p.min}–${p.max}${p.unit ? ' ' + p.unit : ''}, default ${p.default}.` };
  }
  const props = {
    scenario_id: { type: 'string', enum: [spec.scenario_id] },
    arena: { type: 'string', enum: spec.arenas, description: registry.listArenas().filter((a) => spec.arenas.includes(a.arena_id)).map((a) => `${a.arena_id}: ${a.description}`).join(' | ') },
    duration: { type: 'number', minimum: spec.duration.min, maximum: spec.duration.max, description: spec.duration.description },
    parameters: { type: 'object', properties: params, required: Object.keys(params), additionalProperties: false },
    title: { type: ['string', 'null'], description: 'Optional short neutral video title suggestion (max 90 chars). Must not claim or hint at the winner. null to use the default.' },
  };
  // Abilities: per fighter slot, an array whose items are an enum of the registered,
  // weapon-compatible ids (so structured output cannot produce an unknown ability).
  const opts = registry.abilityOptions(spec), max = registry.maxAbilities(spec);
  const abProps = {};
  for (const slot of ['fighter_a', 'fighter_b']) {
    const weapon = spec.fighters[slot === 'fighter_a' ? 0 : 1];
    const exact = Number.isInteger(o.abilityCount) ? Math.min(o.abilityCount, max, opts[slot].length) : null;
    abProps[slot] = opts[slot].length
      ? (exact != null
        ? { type: 'array', items: { type: 'string', enum: opts[slot] }, minItems: exact, maxItems: exact, description: `Exactly ${exact} abilit${exact === 1 ? 'y' : 'ies'} for ${weapon} (no duplicates).` }
        : { type: 'array', items: { type: 'string', enum: opts[slot] }, maxItems: max, description: `Abilities for ${weapon} (0-${max}, no duplicates).` })
      : { type: 'array', items: { type: 'string', enum: ['none'] }, maxItems: 0, description: `${weapon} has no registered abilities: empty array.` };
  }
  props.abilities = { type: 'object', properties: abProps, required: ['fighter_a', 'fighter_b'], additionalProperties: false,
    description: `fighter_a = ${spec.fighters[0]}, fighter_b = ${spec.fighters[1]}. Registered abilities only.` };
  if (!o.forLlm) {
    props.seed = { type: 'integer', minimum: spec.seed.min, maximum: spec.seed.max, description: spec.seed.description };
    props.fighters = { type: 'array', items: { type: 'string', enum: spec.fighters }, minItems: spec.fighters.length, maxItems: spec.fighters.length };
    props.description = { type: ['string', 'null'] };
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `${spec.scenario_id} battle plan`,
    type: 'object',
    properties: props,
    required: o.forLlm ? Object.keys(props) : ['scenario_id'],
    additionalProperties: false,
  };
}

module.exports = { planJsonSchema };
