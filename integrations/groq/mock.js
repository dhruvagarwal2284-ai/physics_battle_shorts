// Local stand-in for the Groq chat-completions endpoint, for offline tests of the
// integration (request shape, strict fallback, retries, validation feedback).
// It speaks the same HTTP protocol; it is NOT used in production.
//
// Modes (per instance): 'good' (valid plan), 'invalid-then-good' (first answer out
// of range), 'strict-400' (rejects strict:true), 'garbage', 'rate-limit-then-good'.
'use strict';

const http = require('http');

function startMockGroq({ mode = 'good', port = 0 } = {}) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body || '{}');
      requests.push({ url: req.url, auth: req.headers.authorization ? 'Bearer ***' : null, body: j });
      n++;
      const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url !== '/openai/v1/chat/completions') return reply(404, { error: { message: 'not found' } });
      if (!req.headers.authorization) return reply(401, { error: { message: 'Invalid API Key', code: 'invalid_api_key' } });
      const rf = j.response_format && j.response_format.json_schema;
      if (mode === 'strict-400' && rf && rf.strict) return reply(400, { error: { message: 'response_format: json_schema strict mode not supported for this schema', code: 'invalid_request_error' } });
      if (mode === 'rate-limit-then-good' && n === 1) return reply(429, { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } });
      const props = rf.schema.properties.parameters.properties;
      const mid = Object.fromEntries(Object.entries(props).map(([k, p]) => [k, p.type === 'integer' ? Math.round((p.minimum + p.maximum) / 2) : +((p.minimum + p.maximum) / 2).toFixed(3)]));
      let content = { scenario_id: 'sword_vs_bow', arena: 'center_block', duration: 48, parameters: mid, title: null };
      if (mode === 'invalid-then-good' && n === 1) content = Object.assign({}, content, { arena: 'volcano', parameters: Object.assign({}, mid, { sword_power: 99 }) });
      if (mode === 'invalid-always') content = Object.assign({}, content, { arena: 'volcano', parameters: Object.assign({}, mid, { sword_power: 99, mass: -1 }) });
      if (mode === 'garbage' ) content = '{not json';
      reply(200, {
        id: `mock-${n}`, object: 'chat.completion', model: j.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }],
        usage: { prompt_tokens: 900, completion_tokens: 80, total_tokens: 980 },
      });
    });
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, requests, url: `http://127.0.0.1:${server.address().port}/openai/v1` })));
}

module.exports = { startMockGroq };
