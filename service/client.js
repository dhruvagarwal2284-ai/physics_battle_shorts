// Minimal HTTP client for the engine API (used by the npm test scripts).
'use strict';

const { config } = require('./config');

function client(o = {}) {
  const cfg = config();
  const base = (o.url || cfg.engineUrl).replace(/\/+$/, '');
  const key = o.apiKey !== undefined ? o.apiKey : cfg.apiKey;
  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(base + path, {
        method,
        headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}, key ? { Authorization: `Bearer ${key}` } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      const err = new Error(`engine unavailable at ${base} (${e.cause ? e.cause.code || e.cause.message : e.message}). Start it with: npm run engine`);
      err.code = 'ENGINE_UNAVAILABLE';
      throw err;
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
    return { status: res.status, body: json };
  }
  async function waitForJob(jobId, { intervalMs = 3000, timeoutMs = 30 * 60 * 1000, onUpdate } = {}) {
    const t0 = Date.now();
    let last = '';
    for (;;) {
      const r = await call('GET', `/jobs/${jobId}`);
      if (r.status !== 200) throw new Error(`GET /jobs/${jobId} -> ${r.status} ${JSON.stringify(r.body)}`);
      const key = `${r.body.status}:${r.body.progress}`;
      if (key !== last && onUpdate) onUpdate(r.body);
      last = key;
      if (r.body.status === 'complete' || r.body.status === 'failed') return r.body;
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${jobId}`);
      await new Promise((ok) => setTimeout(ok, intervalMs));
    }
  }
  return { base, call, waitForJob };
}

module.exports = { client };
