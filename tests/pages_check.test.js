'use strict';
// scripts/pages-check.js: the carousel hosting check (mock GitHub + mock Pages; no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const { pagesCheck } = require('../scripts/pages-check');

const TOKEN = 'github_pat_TESTSECRET123';
const cfg = (o = {}) => Object.assign({ pagesGithubToken: TOKEN, pagesGithubRepo: 'code0r-ops/code0r-ops.github.io', pagesBaseUrl: 'https://code0r-ops.github.io', pagesGithubBranch: '', githubApiBase: 'https://api.github.test' }, o);

function mock({ repo = 200, put = 201, servedAfter = 1, existing = false } = {}) {
  const calls = [];
  let committed = null, gets = 0;
  const res = (status, data, text) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => 'text/plain' }, text: async () => (text != null ? text : JSON.stringify(data)) });
  const fetchImpl = async (url, o = {}) => {
    const m = o.method || 'GET';
    calls.push({ m, url, auth: o.headers && o.headers.Authorization, body: o.body ? JSON.parse(o.body) : null });
    if (url.startsWith('https://api.github.test/repos/code0r-ops/code0r-ops.github.io/contents/')) {
      if (m === 'GET') return existing ? res(200, { sha: 'oldsha' }) : res(404, { message: 'Not Found' });
      committed = Buffer.from(JSON.parse(o.body).content, 'base64').toString();
      return res(put, put < 300 ? { content: {} } : { message: 'Resource not accessible by personal access token' });
    }
    if (url === 'https://api.github.test/repos/code0r-ops/code0r-ops.github.io') return res(repo, repo === 200 ? { default_branch: 'main' } : { message: 'x' });
    if (url.startsWith('https://code0r-ops.github.io/leaderboard/pages-check/check.txt?v=')) { gets++; return gets >= servedAfter && committed ? res(200, null, committed) : res(404, null, 'nope'); }
    throw new Error('unexpected ' + url);
  };
  return { fetchImpl, calls };
}
const fast = { sleep: async () => {}, maxWaitMs: 50, pollMs: 1 };

test('pages check: token + repo + write + public URL all pass', async () => {
  const m = mock({ servedAfter: 3 });
  const r = await pagesCheck(Object.assign({ cfg: cfg(), fetchImpl: m.fetchImpl, maxWaitMs: 60000 }, { sleep: async () => {}, pollMs: 1 }));
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(r.lines.filter((l) => l.startsWith('PASS')).length, 4);
  const put = m.calls.find((c) => c.m === 'PUT');
  assert.match(put.url, /contents\/leaderboard\/pages-check\/check\.txt$/, 'writes only the check file, in the slides folder (no _dir: Jekyll skips those)');
  assert.equal(put.body.sha, undefined);
  assert.ok(!r.lines.join('\n').includes(TOKEN), 'token never printed');
});

test('pages check: --no-write touches nothing; existing check file is updated with its sha', async () => {
  let m = mock();
  const r = await pagesCheck(Object.assign({ cfg: cfg(), fetchImpl: m.fetchImpl, write: false }, fast));
  assert.equal(r.ok, true);
  assert.equal(m.calls.filter((c) => c.m === 'PUT').length, 0);
  m = mock({ existing: true });
  await pagesCheck(Object.assign({ cfg: cfg(), fetchImpl: m.fetchImpl, maxWaitMs: 60000 }, { sleep: async () => {}, pollMs: 1 }));
  assert.equal(m.calls.find((c) => c.m === 'PUT').body.sha, 'oldsha');
});

test('pages check: every failure names the fix', async () => {
  const run = async (c, o) => (await pagesCheck(Object.assign({ cfg: cfg(c), fetchImpl: mock(o).fetchImpl }, fast)));
  let r = await run({ pagesGithubToken: '' }, {});
  assert.equal(r.ok, false); assert.match(r.lines.join('\n'), /PAGES_GITHUB_TOKEN is empty/);
  r = await run({}, { repo: 401 }); assert.match(r.lines.join('\n'), /refused the token/);
  r = await run({}, { repo: 404 }); assert.match(r.lines.join('\n'), /Only select repositories/);
  r = await run({}, { put: 403 }); assert.match(r.lines.join('\n'), /Contents: Read and write/);
  r = await run({}, { servedAfter: 1e9 }); assert.match(r.lines.join('\n'), /did not serve it .*Settings > Pages/);
  for (const x of [r]) assert.ok(!x.lines.join('\n').includes(TOKEN));
});
