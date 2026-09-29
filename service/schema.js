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
