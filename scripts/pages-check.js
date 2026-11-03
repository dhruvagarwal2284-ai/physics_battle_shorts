#!/usr/bin/env node
// Checks the GitHub Pages hosting that the weekly Instagram carousel needs (docs/CAROUSEL_GUIDE.md).
//
//   npm run pages:check                 token + repo + a real write test + public URL
//   npm run pages:check -- --no-write   token + repo only (writes nothing)
//
// The write test commits ONE small text file, leaderboard/pages-check/check.txt, to
// PAGES_GITHUB_REPO (the same folder the slides go to) and waits until GitHub Pages serves it.
// It never posts anything to Instagram or YouTube. The token is never printed.
// Exit 0 = every check passed, 2 = something to fix (the message says what).
'use strict';

const { config } = require('../service/config');
const { githubClient, gitBlobSha } = require('../service/leaderboard_instagram');

async function pagesCheck({ cfg, fetchImpl = globalThis.fetch, write = true, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxWaitMs = 4 * 60 * 1000, pollMs = 10000, now = () => new Date() } = {}) {
  const lines = [];
  const ok = (m) => lines.push(`PASS  ${m}`);
  const fail = (m) => { lines.push(`FAIL  ${m}`); return { ok: false, lines }; };
  if (!cfg.pagesGithubToken) return fail('PAGES_GITHUB_TOKEN is empty in .env (step 2-3 of docs/CAROUSEL_GUIDE.md)');
  if (!cfg.pagesGithubRepo || !cfg.pagesBaseUrl) return fail('PAGES_GITHUB_REPO / PAGES_BASE_URL missing');
  ok(`settings: repo ${cfg.pagesGithubRepo}, public base ${cfg.pagesBaseUrl}${cfg.pagesGithubBranch ? `, branch ${cfg.pagesGithubBranch}` : ''}`);
  const gh = githubClient(cfg, { fetchImpl });
  const repo = await gh.call('GET', `${cfg.githubApiBase}/repos/${cfg.pagesGithubRepo}`);
  if (repo.status === 401) return fail('GitHub refused the token (401): it is wrong, expired or revoked; make a new one');
  if (repo.status === 404) return fail(`the token cannot see ${cfg.pagesGithubRepo} (404): under "Repository access" pick "Only select repositories" and add this repo`);
  if (!repo.ok) return fail(repo.err || `GitHub answered ${repo.status}`);
  ok(`token accepted; repo visible (default branch ${repo.data.default_branch})`);
  if (!write) { lines.push('SKIP  write test (--no-write)'); return { ok: true, lines }; }

  // No leading underscore in the folder name: Jekyll (the default Pages build) skips `_dirs`.
  const path = 'leaderboard/pages-check/check.txt';
  const body = Buffer.from(`carousel hosting check ${now().toISOString()}\n`);
  const api = `${cfg.githubApiBase}/repos/${cfg.pagesGithubRepo}/contents/${path}`;
  const ref = cfg.pagesGithubBranch ? `?ref=${encodeURIComponent(cfg.pagesGithubBranch)}` : '';
  const cur = await gh.call('GET', api + ref);
  const put = { message: 'carousel hosting check', content: body.toString('base64') };
  if (cur.status === 200 && cur.data && cur.data.sha) put.sha = cur.data.sha;
  if (cfg.pagesGithubBranch) put.branch = cfg.pagesGithubBranch;
  const w = await gh.call('PUT', api, put);
  if (w.status === 403) return fail('the token can read but not write (403): give it "Contents: Read and write" under Repository permissions');
  if (!w.ok) return fail(w.err || `write failed (${w.status})`);
  ok(`write: committed ${path}`);

  const url = `${cfg.pagesBaseUrl}/${path}?v=${gitBlobSha(body).slice(0, 12)}`;
  const t0 = Date.now();
  let last = '';
  for (;;) {
    try {
      const r = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
      const text = await r.text();
      if (r.status === 200 && text === body.toString()) { ok(`public: GitHub Pages serves it after ${Math.round((Date.now() - t0) / 1000)} s (${url.replace(/\?.*$/, '')})`); return { ok: true, lines }; }
      last = `HTTP ${r.status}`;
    } catch (e) { last = e.message; }
    if (Date.now() - t0 >= maxWaitMs) return fail(`committed, but ${cfg.pagesBaseUrl} did not serve it within ${Math.round(maxWaitMs / 1000)} s (${last}): check Settings > Pages of the repo (source = the branch, site published)`);
    await sleep(pollMs);
  }
}

if (require.main === module) {
  const cfg = config();
  pagesCheck({ cfg, write: !process.argv.includes('--no-write') }).then((r) => {
    for (const l of r.lines) console.log(l);
    console.log(r.ok ? '\nOK: the Sunday carousel can be hosted.' : '\nNot ready yet: fix the FAIL line above, then run npm run pages:check again.');
    process.exitCode = r.ok ? 0 : 2;
  }).catch((e) => {
    const t = cfg.pagesGithubToken;
    console.log(`ERROR: ${t ? String(e.message).split(t).join('[REDACTED]') : e.message}`);
    process.exitCode = 2;
  });
}

module.exports = { pagesCheck };
