// Groq API client (official OpenAI-compatible REST endpoint). No SDK dependency.
//   POST {GROQ_BASE_URL|https://api.groq.com/openai/v1}/chat/completions
// The key comes ONLY from the environment (GROQ_API_KEY); it is never logged.
'use strict';

const DEFAULT_MODEL = 'openai/gpt-oss-20b'; // inexpensive; supports strict json_schema
// Models documented by Groq as supporting strict (constrained-decoding) structured outputs.
const STRICT_MODELS = [/^openai\/gpt-oss-(20b|120b)$/];

class GroqError extends Error {
  constructor(message, { status, code, retryable } = {}) {
    super(message);
    this.name = 'GroqError';
    this.status = status; this.code = code; this.retryable = !!retryable;
  }
}

function groqConfig(o = {}) {
  const key = o.apiKey !== undefined ? o.apiKey : process.env.GROQ_API_KEY || '';
  const model = o.model || process.env.GROQ_MODEL || DEFAULT_MODEL;
  const baseUrl = (o.baseUrl || process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  return { key, model, baseUrl, timeoutMs: o.timeoutMs || 60000 };
}

const supportsStrict = (model) => STRICT_MODELS.some((re) => re.test(model));

/** The exact chat-completions request body (shared by the Node client and the n8n workflow). */
function buildChatBody({ model, messages, schema, schemaName, strict, temperature = 0.9, maxTokens = 2048 }) {
  const useStrict = strict !== undefined ? strict : supportsStrict(model);
  const body = {
    model,
    messages,
    temperature,
    max_completion_tokens: maxTokens,
    response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: useStrict, schema } },
  };
  if (/^openai\/gpt-oss/.test(model)) body.reasoning_effort = 'low'; // cheap + fast; this is a small selection task
  return body;
}

/**
 * One chat completion with a JSON-schema response format.
 * @returns {Promise<{content: string, model: string, usage: object, strict: boolean}>}
 */
async function chatJson({ messages, schema, schemaName, strict, temperature = 0.9, maxTokens = 2048 }, o = {}) {
  const cfg = groqConfig(o);
  if (!cfg.key) throw new GroqError('GROQ_API_KEY is not set (add it to .env or the environment)', { code: 'NO_KEY' });
  const body = buildChatBody({ model: cfg.model, messages, schema, schemaName, strict, temperature, maxTokens });
  const useStrict = body.response_format.json_schema.strict;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  let res, text;
  try {
    res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    text = await res.text();
  } catch (e) {
    throw new GroqError(`Groq request failed: ${e.name === 'AbortError' ? `timeout after ${cfg.timeoutMs} ms` : (e.cause && e.cause.code) || e.message}`, { code: 'NETWORK', retryable: true });
  } finally {
    clearTimeout(timer);
  }
  let json; try { json = JSON.parse(text); } catch (_) { json = null; }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || text.slice(0, 300);
    throw new GroqError(`Groq API ${res.status}: ${msg}`, {
      status: res.status, code: json && json.error && json.error.code,
      retryable: res.status === 429 || res.status >= 500,
    });
  }
  const choice = json && json.choices && json.choices[0];
  const content = choice && choice.message && choice.message.content;
  if (!content) throw new GroqError(`Groq returned no content (finish_reason ${choice && choice.finish_reason})`, { code: 'EMPTY', retryable: true });
  return { content, model: json.model || cfg.model, usage: json.usage || {}, strict: useStrict };
}

module.exports = { chatJson, buildChatBody, groqConfig, supportsStrict, GroqError, DEFAULT_MODEL };
