// Instagram CAROUSEL for the weekly leaderboard: GitHub Pages hosting (contents API), the
// public-URL wait, child containers -> carousel -> publish, idempotency/uncertain rules and
// token scrubbing. Everything runs against in-process mocks: no network.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const uploads = require('../service/uploads');
const { publishCarousel, gitBlobSha, waitPublic } = require('../service/leaderboard_instagram');

const IG_TOKEN = 'EAAtest_IG_SECRET_token_987';
const GH_TOKEN = 'github_pat_TEST_SECRET_0123456789';
const IG_USER = '17841400000000001';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-lbig-'));
const cfg = (o = {}) => Object.assign({
  leaderboardEnabled: true,
  instagramUploadEnabled: true, instagramUserId: IG_USER, instagramAccessToken: IG_TOKEN, instagramGraphVersion: 'v24.0',
  instagramGraphBase: 'https://graph.test', instagramUploadBase: 'https://rupload.test',
  pagesGithubRepo: 'code0r-ops/code0r-ops.github.io', pagesGithubToken: GH_TOKEN, pagesGithubBranch: '', pagesBaseUrl: 'https://code0r-ops.github.io', githubApiBase: 'https://api.github.test',
}, o);
const JPEG = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, n)]);

function snapshot({ youtube = true, slides = 3 } = {}) {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'slides'));
  const list = [];
  for (let i = 1; i <= slides; i++) { fs.writeFileSync(path.join(d, 'slides', `${i}.jpg`), JPEG(i)); list.push({ n: i, file: `slides/${i}.jpg`, kind: i === 1 ? 'standings' : 'h' }); }
  fs.writeFileSync(path.join(d, 'leaderboard.json'), JSON.stringify({ id: 'lb_20261101', date: '2026-11-01', slides: list }));
  fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify({ title: 'Weapon Leaderboard 🏆 Week 1', instagram: { caption: 'Weapon Leaderboard 🏆 Week 1\n#leaderboard' } }));
  if (youtube) {
    uploads.updateUpload(d, 'lb_20261101', { status: 'uploading', visibility: 'private' });
    uploads.updateUpload(d, 'lb_20261101', { status: 'uploaded', video_id: 'LbVid_12345', visibility: 'private' });
  }
  return d;
}

/** One mock for GitHub API, GitHub Pages and the Graph API. `script[step]` overrides a step. */
function mockFetch(script = {}) {
  const calls = [];
  const repo = new Map();          // path -> sha (what is in the Pages repo)
  let pagesHits = 0, children = 0;
  const reply = (status, body, type = 'application/json') => ({ ok: status < 400, status, headers: { get: (h) => (/content-type/i.test(h) ? type : null) }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    let step;
    if (url.startsWith('https://api.github.test')) step = init.method === 'PUT' ? 'gh_put' : 'gh_get';
    else if (url.startsWith('https://code0r-ops.github.io')) step = 'pages';
    else if (/\/media_publish$/.test(url)) step = 'publish';
    else if (/\/media$/.test(url)) step = JSON.parse(init.body).media_type === 'CAROUSEL' ? 'carousel' : 'child';
    else if (/fields=status_code/.test(url)) step = 'status';
    else if (/fields=permalink/.test(url)) step = 'permalink';
    else step = 'other';
    const s = script[step];
    if (typeof s === 'function') { const r = await s({ url, init, reply, repo }); if (r) return r; }
    else if (s) return reply(s[0], s[1]);
    const p = url.replace(/^.*\/contents\//, '').replace(/\?.*$/, '');
    switch (step) {
      case 'gh_get': return repo.has(p) ? reply(200, { sha: repo.get(p) }) : reply(404, { message: 'Not Found' });
      case 'gh_put': { const b = JSON.parse(init.body); repo.set(p, gitBlobSha(Buffer.from(b.content, 'base64'))); return reply(201, { content: { sha: repo.get(p) } }); }
      case 'pages': return (++pagesHits <= 1) ? reply(404, 'not yet', 'text/html') : reply(200, 'JPEG', 'image/jpeg');
      case 'child': return reply(200, { id: '179990000000001' + String(++children).padStart(2, '0') });
      case 'carousel': return reply(200, { id: '17999000000000999' });
      case 'status': return reply(200, { status_code: 'FINISHED' });
      case 'publish': return reply(200, { id: '17900000000000555' });
      case 'permalink': return reply(200, { permalink: 'https://www.instagram.com/p/LbCar0usel/' });
      default: return reply(404, {});
    }
  };
  return { fetchImpl, calls, repo };
}
const go = (d, m, o = {}) => publishCarousel(Object.assign({ dir: d, id: 'lb_20261101', cfg: cfg(o.cfg), fetchImpl: m.fetchImpl, sleep: async () => {}, pollMs: 0, pagesPollMs: 0 }, o, { cfg: cfg(o.cfg) }));
const noSecrets = (d, extra = '') => {
  const all = fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(d, f), 'utf8')).join('\n') + extra;
  assert.doesNotMatch(all, new RegExp(`${IG_TOKEN}|${GH_TOKEN}`));
};

test('carousel: slides hosted on GitHub Pages, public URLs awaited, children -> carousel -> publish -> recorded', async () => {
  const d = snapshot();
  const m = mockFetch();
  const out = await go(d, m);
  assert.equal(out.status, 'uploaded', JSON.stringify(out));
  assert.equal(out.media_id, '17900000000000555');
  assert.equal(out.permalink, 'https://www.instagram.com/p/LbCar0usel/');
  const rec = uploads.readInstagram(d, 'lb_20261101');
  assert.deepEqual([rec.status, rec.media_id, rec.container_id, rec.attempts], ['uploaded', '17900000000000555', '17999000000000999', 1]);
  // GitHub: one PUT per slide into leaderboard/<date>/<n>.jpg with the token in the header only
  const puts = m.calls.filter((c) => c.method === 'PUT');
  assert.deepEqual(puts.map((c) => c.url.replace(/^.*\/contents\//, '')), ['leaderboard/2026-11-01/1.jpg', 'leaderboard/2026-11-01/2.jpg', 'leaderboard/2026-11-01/3.jpg']);
  assert.ok(puts.every((c) => c.headers.Authorization === `Bearer ${GH_TOKEN}` && /api\.github\.test\/repos\/code0r-ops\/code0r-ops\.github\.io\/contents\//.test(c.url)));
  // Instagram fetched the PUBLIC Pages URLs only after they answered 200 image/*
  const firstChild = m.calls.findIndex((c) => /\/media$/.test(c.url));
  const lastPages = m.calls.map((c, i) => (/github\.io/.test(c.url) ? i : -1)).filter((i) => i >= 0).pop();
  assert.ok(lastPages < firstChild, 'no container before the slides are public');
  const childBodies = m.calls.filter((c) => /\/media$/.test(c.url)).map((c) => JSON.parse(c.body));
  assert.equal(childBodies.length, 4);
  for (const b of childBodies.slice(0, 3)) { assert.equal(b.is_carousel_item, true); assert.match(b.image_url, /^https:\/\/code0r-ops\.github\.io\/leaderboard\/2026-11-01\/\d\.jpg\?v=[0-9a-f]{12}$/); }
  assert.equal(childBodies[3].media_type, 'CAROUSEL');
  assert.equal(childBodies[3].children, '17999000000000101,17999000000000102,17999000000000103');
  assert.ok(fs.existsSync(path.join(d, 'pages.json')), 'hosting record (URLs + child ids) kept for reconciliation');
  assert.match(childBodies[3].caption, /Weapon Leaderboard/);
  // tokens: never in a URL, a record, or the result
  assert.ok(m.calls.every((c) => !c.url.includes(IG_TOKEN) && !c.url.includes(GH_TOKEN)));
  noSecrets(d, JSON.stringify(out));
  // idempotent: a second call never posts again
  const again = await go(d, mockFetch());
  assert.equal(again.status, 'already_uploaded');
});

test('hosting is idempotent: a slide already in the repo with the same bytes is not committed again', async () => {
  const d = snapshot({ slides: 2 });
  const m = mockFetch();
  m.repo.set('leaderboard/2026-11-01/1.jpg', gitBlobSha(JPEG(1)));
  m.repo.set('leaderboard/2026-11-01/2.jpg', 'someoldsha');
  const out = await go(d, m);
  assert.equal(out.status, 'uploaded');
  const puts = m.calls.filter((c) => c.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(JSON.parse(puts[0].body).sha, 'someoldsha', 'an update names the old blob sha');
});

test('switches and preconditions: nothing is hosted or posted when off, unconfigured or before YouTube', async () => {
  const cases = [
    [{ cfg: { leaderboardEnabled: false } }, /LEADERBOARD_ENABLED/],
    [{ cfg: { instagramUploadEnabled: false } }, /INSTAGRAM_UPLOAD_ENABLED/],
    [{ cfg: { pagesGithubToken: '' } }, /PAGES_GITHUB_TOKEN/],
    [{ cfg: { instagramAccessToken: '' } }, /INSTAGRAM_ACCESS_TOKEN/],
  ];
  for (const [o, re] of cases) {
    const m = mockFetch();
    const out = await go(snapshot(), m, o);
    assert.equal(out.status, 'not_attempted'); assert.match(out.reason, re);
    assert.equal(m.calls.length, 0);
  }
  const m = mockFetch();
  const out = await go(snapshot({ youtube: false }), m);
  assert.equal(out.status, 'not_attempted'); assert.match(out.reason, /YouTube upload is none/);
  assert.equal(m.calls.length, 0);
});

test('failures before media_publish are definite (recorded failed, retry allowed); tokens scrubbed', async () => {
  // GitHub refuses the commit (error text echoes the token)
  let d = snapshot();
  let out = await go(d, mockFetch({ gh_put: ({ reply }) => reply(401, { message: `Bad credentials for ${GH_TOKEN}` }) }));
  assert.equal(out.status, 'failed'); assert.match(out.error, /HTTP 401 Bad credentials/);
  assert.equal(uploads.readInstagram(d, 'lb_20261101').status, 'failed');
  noSecrets(d, JSON.stringify(out));
  // Pages never becomes public within the bound
  d = snapshot();
  let t = 0;
  out = await go(d, mockFetch({ pages: ({ reply }) => reply(404, 'nope', 'text/html') }), { pagesMaxWaitMs: 1000, now: () => (t += 400) });
  assert.equal(out.status, 'failed'); assert.match(out.error, /not public after 1 s/);
  // a child container refused (token echoed by Graph)
  d = snapshot();
  out = await go(d, mockFetch({ child: ({ reply }) => reply(400, { error: { message: `Invalid image ${IG_TOKEN}`, code: 9004 } }) }));
  assert.equal(out.status, 'failed'); assert.match(out.error, /Invalid image \[REDACTED\]/);
  noSecrets(d, JSON.stringify(out));
  // carousel processing error
  d = snapshot();
  out = await go(d, mockFetch({ status: ({ reply }) => reply(200, { status_code: 'ERROR', status: 'bad' }) }));
  assert.equal(out.status, 'failed');
  // a clear 4xx at publish is definite too, and a retry can then succeed
  d = snapshot();
  out = await go(d, mockFetch({ publish: ({ reply }) => reply(400, { error: { message: 'Media not ready', code: 9007 } }) }));
  assert.equal(out.status, 'failed');
  out = await go(d, mockFetch());
  assert.equal(out.status, 'uploaded');
  assert.equal(uploads.readInstagram(d, 'lb_20261101').attempts, 2);
});

test('media_publish timeout / 5xx / missing id is UNCERTAIN: stays uploading and blocks every retry', async () => {
  for (const pub of [({ reply }) => reply(502, { error: { message: 'Bad gateway' } }), async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); }, ({ reply }) => reply(200, {})]) {
    const d = snapshot();
    const out = await go(d, mockFetch({ publish: pub }));
    assert.equal(out.status, 'uncertain', JSON.stringify(out));
    assert.equal(out.container_id, '17999000000000999');
    const rec = uploads.readInstagram(d, 'lb_20261101');
    assert.equal(rec.status, 'uploading'); assert.equal(rec.container_id, '17999000000000999');
    const m2 = mockFetch();
    const again = await go(d, m2);
    assert.equal(again.status, 'uncertain'); assert.equal(m2.calls.length, 0, 'no automatic retry after an uncertain publish');
  }
});

test('a single slide is posted as a plain image (no carousel container)', async () => {
  const d = snapshot({ slides: 1 });
  const m = mockFetch({ child: ({ init, reply }) => reply(200, { id: JSON.parse(init.body).is_carousel_item ? '1' : '17999000000000777' }) });
  const out = await go(d, m);
  assert.equal(out.status, 'uploaded');
  const bodies = m.calls.filter((c) => /\/media$/.test(c.url)).map((c) => JSON.parse(c.body));
  assert.equal(bodies.length, 1); assert.equal(bodies[0].is_carousel_item, undefined); assert.match(bodies[0].caption, /Leaderboard/);
});

test('waitPublic: accepts only 200 + image/*', async () => {
  const resp = (status, type) => ({ status, headers: { get: () => type } });
  let n = 0;
  const ok = await waitPublic(['https://x/1.jpg'], { fetchImpl: async () => (++n < 3 ? resp(200, 'text/html') : resp(200, 'image/jpeg')), pollMs: 0, sleep: async () => {} });
  assert.equal(ok.ok, true); assert.equal(n, 3);
});
