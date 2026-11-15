// Instagram Reels cross-post: state machine (service/uploads.js), publisher (service/instagram.js)
// against an in-process mock of the Graph API, and the packaging caption. No network.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const uploads = require('../service/uploads');
const { publishReel, checkAccount } = require('../service/instagram');

const TOKEN = 'EAAtest_SECRET_token_value_123';
const IG_USER = '17841400000000001';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pbs-ig-'));
const cfg = (o = {}) => Object.assign({
  instagramUploadEnabled: true, instagramUserId: IG_USER, instagramAccessToken: TOKEN, instagramGraphVersion: 'v24.0',
  instagramGraphBase: 'https://graph.test', instagramUploadBase: 'https://rupload.test',
}, o);

/** A job dir whose YouTube upload is recorded (unless youtube=false). */
function job({ youtube = true } = {}) {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'video.mp4'), Buffer.alloc(2048, 7));
  fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify({ title: 'Sword ⚔️ VS 🏹 Bow', instagram: { caption: 'Sword ⚔️ VS 🏹 Bow\nWho wins?', thumb_offset_ms: 1200, share_to_feed: true } }));
  if (youtube) {
    uploads.updateUpload(d, 'j', { status: 'uploading', visibility: 'private' });
    uploads.updateUpload(d, 'j', { status: 'uploaded', video_id: 'AbC_dEf-123', visibility: 'private' });
  }
  return d;
}

/** Mock Graph API. `script` overrides responses per step; calls are recorded. */
function mockFetch(script = {}) {
  const calls = [];
  let polls = 0;
  const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const step = /\/media_publish$/.test(url) ? 'publish' : /\/media$/.test(url) ? 'container' : /rupload\.test/.test(url) ? 'upload'
      : /fields=status_code/.test(url) ? 'status' : /fields=permalink/.test(url) ? 'permalink' : /content_publishing_limit/.test(url) ? 'limit' : 'account';
    const s = script[step];
    if (typeof s === 'function') return s({ url, init, reply, n: step === 'status' ? ++polls : 0 });
    if (s) return reply(s[0], s[1]);
    switch (step) {
      case 'container': return reply(200, { id: '17999000000000001' });
      case 'upload': return reply(200, { success: true });
      case 'status': return reply(200, { status_code: ++polls < 2 ? 'IN_PROGRESS' : 'FINISHED' });
      case 'publish': return reply(200, { id: '17900000000000002' });
      case 'permalink': return reply(200, { permalink: 'https://www.instagram.com/reel/AbCdEf/' });
      case 'limit': return reply(200, { data: [{ quota_usage: 1, config: { quota_total: 100 } }] });
      default: return reply(200, { id: IG_USER, username: 'battle.sims', media_count: 3 });
    }
  };
  return { fetchImpl, calls };
}
const go = (d, m, { cfg: c, ...o } = {}) => publishReel(Object.assign({ jobDir: d, jobId: 'j', cfg: cfg(c), fetchImpl: m.fetchImpl, pollMs: 0, sleep: async () => {} }, o));

test('instagram state: same rules as YouTube (final once posted, uncertain blocks, max 3 attempts)', () => {
  const d = tmp();
  assert.equal(uploads.readInstagram(d, 'j').status, 'none');
  assert.equal(uploads.updateInstagram(d, 'j', { container_id: '17999000000000001' }).status, 409, 'no container without a running attempt');
  assert.equal(uploads.updateInstagram(d, 'j', { status: 'uploading' }).status, 200);
  assert.equal(uploads.updateInstagram(d, 'j', { container_id: 'abc' }).status, 422);
  assert.equal(uploads.updateInstagram(d, 'j', { container_id: '17999000000000001' }).body.container_id, '17999000000000001');
  const again = uploads.updateInstagram(d, 'j', { status: 'uploading' });
  assert.equal(again.status, 409); assert.equal(again.body.interrupted, true);
  assert.equal(uploads.updateInstagram(d, 'j', { status: 'skipped' }).status, 409);
  assert.equal(uploads.updateInstagram(d, 'j', { status: 'uploaded' }).status, 422, 'media id required');
  assert.equal(uploads.updateInstagram(d, 'j', { status: 'uploaded', media_id: '17900000000000002', permalink: 'https://evil.example/x' }).status, 422);
  const ok = uploads.updateInstagram(d, 'j', { status: 'uploaded', media_id: '17900000000000002', permalink: 'https://www.instagram.com/reel/AbCdEf/' });
  assert.equal(ok.status, 200);
  assert.equal(uploads.updateInstagram(d, 'j', { status: 'uploaded', media_id: '17900000000000002' }).status, 200, 'same id is idempotent');
  for (const b of [{ status: 'uploading' }, { status: 'failed', error: 'x' }, { status: 'uploaded', media_id: '17900000000000009' }]) assert.equal(uploads.updateInstagram(d, 'j', b).status, 409);
  const d2 = tmp();
  for (let i = 0; i < 3; i++) { uploads.updateInstagram(d2, 'j', { status: 'uploading' }); uploads.updateInstagram(d2, 'j', { status: 'failed', error: 'e' }); }
  assert.match(uploads.updateInstagram(d2, 'j', { status: 'uploading' }).body.error, /attempts exhausted/);
  // the YouTube record is untouched by any of this
  assert.equal(uploads.readUpload(d, 'j').status, 'none');
});

test('publishReel: happy path = container, upload, poll, publish, permalink; recorded once', async () => {
  const d = job(); const m = mockFetch();
  const r = await go(d, m, { runKey: 'pbs-2026-10-30-2100' });
  assert.deepEqual(r, { status: 'uploaded', media_id: '17900000000000002', permalink: 'https://www.instagram.com/reel/AbCdEf/' });
  const steps = m.calls.map((c) => `${c.method} ${c.url}`);
  assert.equal(steps[0], `POST https://graph.test/v24.0/${IG_USER}/media`);
  assert.equal(steps[1], 'POST https://rupload.test/ig-api-upload/v24.0/17999000000000001');
  assert.ok(steps.some((s) => s === `POST https://graph.test/v24.0/${IG_USER}/media_publish`));
  const cont = JSON.parse(m.calls[0].body);
  assert.deepEqual(cont, { media_type: 'REELS', upload_type: 'resumable', caption: 'Sword ⚔️ VS 🏹 Bow\nWho wins?', share_to_feed: true, thumb_offset: 1200 });
  assert.equal(m.calls[1].headers.offset, '0'); assert.equal(m.calls[1].headers.file_size, '2048');
  assert.equal(m.calls[1].headers.Authorization, `OAuth ${TOKEN}`); assert.equal(m.calls[1].body.length, 2048);
  assert.equal(JSON.parse(m.calls.find((c) => /media_publish/.test(c.url)).body).creation_id, '17999000000000001');
  for (const c of m.calls) assert.ok(!c.url.includes(TOKEN), 'token never in a URL');
  const rec = uploads.readInstagram(d, 'j');
  assert.equal(rec.status, 'uploaded'); assert.equal(rec.attempts, 1); assert.equal(rec.container_id, '17999000000000001'); assert.equal(rec.run_key, 'pbs-2026-10-30-2100');
  assert.ok(!fs.readFileSync(path.join(d, 'instagram.json'), 'utf8').includes(TOKEN));
  // a second call never posts again
  const m2 = mockFetch();
  assert.equal((await go(d, m2)).status, 'already_uploaded'); assert.equal(m2.calls.length, 0);
});

test('publishReel: metadata.instagram.video_file posts an Instagram-only re-render from the job dir', async () => {
  const d = job(); const m = mockFetch();
  fs.writeFileSync(path.join(d, 'instagram.mp4'), Buffer.alloc(4096, 9));
  const meta = JSON.parse(fs.readFileSync(path.join(d, 'metadata.json'), 'utf8'));
  meta.instagram.video_file = 'instagram.mp4';
  fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify(meta));
  assert.equal((await go(d, m)).status, 'uploaded');
  const up = m.calls[1];
  assert.equal(up.headers.file_size, '4096'); assert.equal(up.body.length, 4096); assert.equal(up.body[0], 9);
  // only a plain .mp4 name inside the job dir is accepted; anything else is never posted
  for (const bad of ['../video.mp4', 'C:/x.mp4', 'clip.mov', 'missing.mp4']) {
    const d2 = job(); const m2 = mockFetch();
    const meta2 = JSON.parse(fs.readFileSync(path.join(d2, 'metadata.json'), 'utf8'));
    meta2.instagram.video_file = bad;
    fs.writeFileSync(path.join(d2, 'metadata.json'), JSON.stringify(meta2));
    const r = await go(d2, m2);
    assert.equal(r.status, 'not_attempted', bad); assert.equal(m2.calls.length, 0);
    assert.equal(uploads.readInstagram(d2, 'j').status, 'none');
  }
});

test('publishReel: never posts unless enabled, configured, and YouTube is recorded as uploaded', async () => {
  for (const [d, o, why] of [
    [job(), { cfg: { instagramUploadEnabled: false } }, /INSTAGRAM_UPLOAD_ENABLED is false/],
    [job(), { cfg: { instagramAccessToken: '' } }, /not configured/],
    [job(), { cfg: { instagramUserId: '' } }, /not configured/],
    [job({ youtube: false }), {}, /YouTube upload is none/],
  ]) {
    const m = mockFetch();
    const r = await go(d, m, o);
    assert.equal(r.status, 'not_attempted'); assert.match(r.reason, why); assert.equal(m.calls.length, 0);
    assert.equal(uploads.readInstagram(d, 'j').status, 'none');
  }
});

test('publishReel: errors before publish are definite failures; token scrubbed; retries are counted', async () => {
  const cases = {
    container: [400, { error: { message: `Invalid OAuth access token ${TOKEN}`, code: 190 } }],
    upload: [500, { debug_info: { message: 'upload broke' } }],
    status: ({ reply }) => reply(200, { status_code: 'ERROR', status: 'Error: unsupported video' }),
  };
  for (const [step, resp] of Object.entries(cases)) {
    const d = job();
    // a failed upload whose container never finishes processing (real rupload: stuck IN_PROGRESS, 0 bytes)
    const m = mockFetch(step === 'upload' ? { upload: resp, status: ({ reply }) => reply(200, { status_code: 'IN_PROGRESS' }) } : { [step]: resp });
    const r = await go(d, m);
    assert.equal(r.status, 'failed', step);
    assert.ok(!r.error.includes(TOKEN), `${step}: token scrubbed`);
    assert.ok(!m.calls.some((c) => /media_publish/.test(c.url)), `${step}: never published`);
    const rec = uploads.readInstagram(d, 'j');
    assert.equal(rec.status, 'failed'); assert.ok(!JSON.stringify(rec).includes(TOKEN));
  }
  // still processing after maxPolls: failed, not published
  const d = job(); const m = mockFetch({ status: ({ reply }) => reply(200, { status_code: 'IN_PROGRESS' }) });
  const r = await go(d, m, { maxPolls: 3 });
  assert.equal(r.status, 'failed'); assert.match(r.error, /still IN_PROGRESS after 3 checks/);
  assert.equal(m.calls.filter((c) => /status_code/.test(c.url)).length, 3);
  // a later run retries (attempt 2) and succeeds
  assert.equal((await go(d, mockFetch())).status, 'uploaded');
  assert.equal(uploads.readInstagram(d, 'j').attempts, 2);
  // a network error before publish (container) is also definite
  const d3 = job();
  const r3 = await go(d3, mockFetch({ container: () => { throw new Error('getaddrinfo ENOTFOUND graph.test'); } }));
  assert.equal(r3.status, 'failed'); assert.match(r3.error, /ENOTFOUND/);
});

test('publishReel: a failed upload to rupload is retried on a FRESH container (bounded), never published twice', async () => {
  // Real-world: rupload answered ProcessingFailedError / FILE_NOT_FOUND intermittently for the
  // same 10 MB file that uploaded fine on the next try. A failed container is dead, so each
  // retry creates a new one; nothing is published before media_publish, so this is safe.
  let ups = 0; let conts = 0;
  const flaky = mockFetch({
    container: ({ reply }) => reply(200, { id: `1799900000000000${++conts}` }),
    upload: ({ reply }) => (++ups < 3 ? reply(400, { debug_info: { retriable: false, type: 'ProcessingFailedError', message: 'Request processing failed' } }) : reply(200, { success: true })),
    // the containers whose upload failed stay IN_PROGRESS forever (nothing arrived)
    status: ({ url, reply }) => reply(200, { status_code: /17999000000000003/.test(url) ? 'FINISHED' : 'IN_PROGRESS' }),
  });
  const d = job();
  const r = await go(d, flaky);
  assert.equal(r.status, 'uploaded');
  assert.equal(conts, 3); assert.equal(ups, 3);
  assert.equal(flaky.calls.filter((c) => /media_publish/.test(c.url)).length, 1);
  assert.equal(JSON.parse(flaky.calls.find((c) => /media_publish/.test(c.url)).body).creation_id, '17999000000000003', 'publishes the container that uploaded');
  const rec = uploads.readInstagram(d, 'j');
  assert.equal(rec.attempts, 1, 'one attempt, several upload tries'); assert.equal(rec.container_id, '17999000000000003');
  // the upload request carries no Content-Type (as in Meta's sample request)
  assert.ok(!Object.keys(flaky.calls[1].headers).some((h) => /content-type/i.test(h)));
  // all tries fail -> failed, uploadTries containers, never published
  const d2 = job(); const always = mockFetch({ upload: [400, { debug_info: { type: 'ProcessingFailedError' } }], status: ({ reply }) => reply(200, { status_code: 'IN_PROGRESS' }) });
  const r2 = await go(d2, always, { uploadTries: 2 });
  assert.equal(r2.status, 'failed'); assert.match(r2.error, /2 tries/);
  assert.equal(always.calls.filter((c) => /\/media$/.test(c.url)).length, 2);
  assert.ok(!always.calls.some((c) => /media_publish/.test(c.url)));
});

test('publishReel: rupload says ProcessingFailedError but the container FINISHED anyway -> that container is published, once', async () => {
  // Real-world (2026-11-14): 5/5 tries answered ProcessingFailedError at 1.4 MB/s uplink, yet the
  // last container reported FINISHED ("Media has been uploaded and it is ready to be published").
  // A failed try's container is checked before a fresh one is made, and once more at the end.
  const PFE = [400, { debug_info: { retriable: false, type: 'ProcessingFailedError', message: 'Request processing failed' } }];
  let conts = 0;
  const m = mockFetch({
    container: ({ reply }) => reply(200, { id: `1799900000000000${++conts}` }),
    upload: PFE,
    status: ({ url, reply }) => reply(200, { status_code: /17999000000000001/.test(url) ? 'FINISHED' : 'IN_PROGRESS' }),
  });
  const d = job();
  const r = await go(d, m);
  assert.equal(r.status, 'uploaded');
  assert.equal(conts, 1, 'no fresh container once the failed one turned out fine');
  const pubs = m.calls.filter((c) => /media_publish/.test(c.url));
  assert.equal(pubs.length, 1); assert.equal(JSON.parse(pubs[0].body).creation_id, '17999000000000001');
  assert.equal(uploads.readInstagram(d, 'j').container_id, '17999000000000001');
  // every try failed; the second container finishes only on a late check -> it is the one published
  const seen = {}; let c2 = 0;
  const late = mockFetch({
    container: ({ reply }) => reply(200, { id: `1799900000000000${++c2}` }),
    upload: PFE,
    status: ({ url, reply }) => { const id = url.match(/(1799900000000000\d)/)[1]; seen[id] = (seen[id] || 0) + 1; return reply(200, { status_code: id === '17999000000000002' && seen[id] >= 2 ? 'FINISHED' : 'IN_PROGRESS' }); },
  });
  const d2 = job();
  const r2 = await go(d2, late, { uploadTries: 2 });
  assert.equal(r2.status, 'uploaded'); assert.equal(c2, 2);
  const pubs2 = late.calls.filter((c) => /media_publish/.test(c.url));
  assert.equal(pubs2.length, 1); assert.equal(JSON.parse(pubs2[0].body).creation_id, '17999000000000002');
  assert.equal(uploads.readInstagram(d2, 'j').attempts, 1);
});

test('publishReel: a publish that may have gone through is UNCERTAIN and blocks every retry', async () => {
  for (const pub of [() => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }, [502, { error: { message: 'Bad gateway' } }], [200, {}]]) {
    const d = job();
    const r = await go(d, mockFetch({ publish: pub }));
    assert.equal(r.status, 'uncertain'); assert.equal(r.container_id, '17999000000000001'); assert.match(r.error, /may or may not be live/);
    assert.equal(uploads.readInstagram(d, 'j').status, 'uploading', 'stays uncertain on disk');
    const m = mockFetch();
    const again = await go(d, m);
    assert.equal(again.status, 'uncertain'); assert.equal(m.calls.length, 0, 'no retry while uncertain');
  }
  // a clear 4xx refusal at publish is definite
  const d = job();
  const r = await go(d, mockFetch({ publish: [400, { error: { message: 'Media ID is not available', code: 9007 } }] }));
  assert.equal(r.status, 'failed');
  // reconcile an uncertain attempt: found -> uploaded; not found -> failed, then retry allowed
  const d2 = job(); await go(d2, mockFetch({ publish: [503, {}] }));
  assert.equal(uploads.updateInstagram(d2, 'j', { status: 'uploaded', media_id: '17900000000000003', reconciled: true }).body.reconciled, true);
  const d3 = job(); await go(d3, mockFetch({ publish: [503, {}] }));
  uploads.updateInstagram(d3, 'j', { status: 'failed', error: 'not on account', reconciled: true });
  assert.equal((await go(d3, mockFetch())).status, 'uploaded');
});

test('publishReel: a missing permalink still records the post', async () => {
  const d = job();
  const r = await go(d, mockFetch({ permalink: [500, {}] }));
  assert.equal(r.status, 'uploaded'); assert.equal(r.permalink, null);
  assert.equal(uploads.readInstagram(d, 'j').media_id, '17900000000000002');
});

test('checkAccount: read-only, reports username and quota, scrubs the token', async () => {
  const m = mockFetch();
  const ok = await checkAccount(cfg(), { fetchImpl: m.fetchImpl });
  assert.deepEqual(ok, { ok: true, id: IG_USER, username: 'battle.sims', media_count: 3, publishing_limit: { used: 1, total: 100 } });
  assert.ok(m.calls.every((c) => c.method === 'GET'));
  const bad = await checkAccount(cfg(), { fetchImpl: mockFetch({ account: [400, { error: { message: `bad token ${TOKEN}`, code: 190 } }] }).fetchImpl });
  assert.equal(bad.ok, false); assert.ok(!bad.error.includes(TOKEN)); assert.match(bad.error, /\[REDACTED\]/);
  assert.equal((await checkAccount(cfg({ instagramAccessToken: '' }))).ok, false);
});

test('instagram publish: a network blip or 5xx while creating the container or checking status is retried; a 4xx refusal is not', async () => {
  // container: blip, then 503, then fine -> posted on try 3
  let n = 0;
  const waits = [];
  let m = mockFetch({ container: ({ reply }) => { n++; if (n === 1) throw new TypeError('fetch failed'); if (n === 2) return reply(503, { error: { message: 'busy' } }); return reply(200, { id: '17999000000000009' }); } });
  let r = await go(job(), m, { sleep: async (ms) => { waits.push(ms); } });
  assert.equal(r.status, 'uploaded');
  assert.deepEqual(waits.slice(0, 2), [20000, 40000], 'longer pauses: rejections come in clusters');
  // status check lost to the network: keeps polling
  m = mockFetch({ status: ({ reply, n: k }) => { if (k === 1) throw new TypeError('fetch failed'); return reply(200, { status_code: 'FINISHED' }); } });
  r = await go(job(), m);
  assert.equal(r.status, 'uploaded');
  // a permission refusal on the container is final (one call, no retries)
  m = mockFetch({ container: [400, { error: { message: 'Application does not have permission', code: 10 } }] });
  const d = job();
  r = await go(d, m);
  assert.equal(r.status, 'failed');
  assert.equal(m.calls.filter((c) => /\/media$/.test(c.url)).length, 1);
  // network down for all 5 tries: failed (definite: nothing was published), not uncertain
  m = mockFetch({ container: () => { throw new TypeError('fetch failed'); } });
  r = await go(job(), m);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /fetch failed \(after 5 tries\)/);
});
