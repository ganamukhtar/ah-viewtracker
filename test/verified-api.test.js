import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifiedHandler } from '../api/verified.js';
import {
  authenticate, createRateLimiter, decreaseProblems, hashToken, mergeUpdate, newToken, parseTokens,
} from '../lib/verified-api.js';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const HOUR = 3600000;
const TOKEN_A = 'ahv_token-for-claytoncuteri-0123456789';
const TOKEN_B = 'ahv_token-for-brandon_conceicao-0123456789';
const tokensJson = JSON.stringify({ claytoncuteri: hashToken(TOKEN_A), brandon_conceicao: hashToken(TOKEN_B) });

const body = (overrides = {}) => ({
  handle: 'claytoncuteri',
  totals: [{ platform: 'instagram', views: 250000000, as_of: '2026-12-03', source: 'owner-verified: Instagram Graph API insights' }],
  ...overrides,
});

const stored = {
  handle: 'claytoncuteri',
  note: 'Lifetime reach.',
  totals: [
    { platform: 'instagram', views: 246000000, as_of: '2026-11-23', source: 'owner-verified: Meta exports', note: 'Sum of reels.' },
    { platform: 'facebook', views: 70100000, as_of: '2026-11-21', source: 'owner-verified: Meta exports' },
  ],
};

/** A fake GitHub contents API. */
function fakeGitHub({ file = stored, lastCommit = '2026-12-02T12:00:00Z', failWrite = false } = {}) {
  const calls = { writes: [], auth: new Set() };
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  const fetchImpl = async (url, init = {}) => {
    calls.auth.add(init.headers?.authorization);
    const u = new URL(url);
    if (u.pathname.endsWith('/commits')) {
      return json(200, lastCommit ? [{ commit: { committer: { date: lastCommit } } }] : []);
    }
    if (u.pathname.includes('/contents/data/verified/')) {
      if ((init.method || 'GET') === 'GET') {
        if (!file) return json(404, { message: 'Not Found' });
        return json(200, { sha: 'abc123', content: Buffer.from(JSON.stringify(file)).toString('base64') });
      }
      if (failWrite) return json(500, {});
      const sent = JSON.parse(init.body);
      calls.writes.push({ path: u.pathname, ...sent, data: JSON.parse(Buffer.from(sent.content, 'base64').toString('utf8')) });
      return json(200, { commit: { sha: 'def456', html_url: 'https://github.com/x/y/commit/def456' } });
    }
    return json(404, {});
  };
  return { fetchImpl, calls };
}

function call(handler, { token = TOKEN_A, payload = body(), method = 'POST', ip = '1.2.3.4' } = {}) {
  const req = {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': ip },
    body: typeof payload === 'string' ? payload : JSON.parse(JSON.stringify(payload)),
  };
  return new Promise((resolve) => {
    const headers = {};
    const res = {
      statusCode: 200,
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      end(text) { resolve({ status: this.statusCode, headers, json: JSON.parse(text) }); },
    };
    handler(req, res);
  });
}

function setup(options = {}, env = {}) {
  const github = fakeGitHub(options);
  const handler = createVerifiedHandler({
    env: { VERIFIED_TOKENS_JSON: tokensJson, GITHUB_WRITE_TOKEN: 'gh-test-token', ...env },
    fetchImpl: github.fetchImpl,
    now: () => NOW,
    handleLimiter: createRateLimiter({ limit: 10 }),
    failLimiter: createRateLimiter({ limit: 30 }),
  });
  return { handler, github };
}

test('tokens: random, hashed, and parsed safely', () => {
  const a = newToken();
  assert.match(a, /^ahv_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, newToken());
  assert.match(hashToken(a), /^[0-9a-f]{64}$/);
  assert.equal(parseTokens('not json').size, 0);
  assert.equal(parseTokens('[]').size, 0);
  assert.equal(parseTokens(JSON.stringify({ '../evil': hashToken(a), ok: 'short', fine: hashToken(a) })).size, 1);
});

test('auth: missing, wrong, and other-handle tokens are refused', () => {
  const tokens = parseTokens(tokensJson);
  assert.equal(authenticate(undefined, 'claytoncuteri', tokens).status, 401);
  assert.equal(authenticate(`Basic ${TOKEN_A}`, 'claytoncuteri', tokens).status, 401);
  assert.equal(authenticate('Bearer ahv_wrong-token-000000000000', 'claytoncuteri', tokens).status, 401);
  assert.equal(authenticate(`Bearer ${TOKEN_B}`, 'claytoncuteri', tokens).status, 403);
  assert.equal(authenticate(`Bearer ${TOKEN_A}`, 'someone_else', tokens).status, 403);
  assert.equal(authenticate(`Bearer ${TOKEN_A}`, 'claytoncuteri', tokens).ok, true);
});

test('handler: missing, wrong, and other-handle tokens never reach GitHub', async () => {
  const { handler, github } = setup();
  assert.equal((await call(handler, { token: null })).status, 401);
  assert.equal((await call(handler, { token: 'ahv_wrong-token-000000000000' })).status, 401);
  assert.equal((await call(handler, { token: TOKEN_B })).status, 403);
  assert.equal(github.calls.writes.length, 0);
  assert.equal(github.calls.auth.size, 0);
});

test('handler: not configured, wrong method, bad JSON', async () => {
  assert.equal((await call(setup({}, { GITHUB_WRITE_TOKEN: '' }).handler)).status, 503);
  assert.equal((await call(setup({}, { VERIFIED_TOKENS_JSON: '' }).handler)).status, 503);
  const { handler } = setup();
  assert.equal((await call(handler, { method: 'GET' })).status, 405);
  assert.equal((await call(handler, { payload: '{nope' })).status, 400);
  assert.equal((await call(handler, { payload: 'x'.repeat(20000) })).status, 400);
  assert.equal((await call(handler, { payload: { totals: [] } })).status, 400);
});

test('handler: the same validator as the files (unknown fields, future dates, source, views, platforms)', async () => {
  const { handler, github } = setup();
  const bad = [
    body({ account_id: '1784' }),
    body({ totals: [{ ...body().totals[0], revenue: 5 }] }),
    body({ totals: [{ ...body().totals[0], as_of: '2026-12-10' }] }),
    body({ totals: [{ ...body().totals[0], source: undefined }] }),
    body({ totals: [{ ...body().totals[0], views: -1 }] }),
    body({ totals: [{ ...body().totals[0], views: 1.5 }] }),
    body({ totals: [{ ...body().totals[0], views: '250M' }] }),
    body({ totals: [{ ...body().totals[0], platform: 'myspace' }] }),
  ];
  for (const payload of bad) {
    const out = await call(handler, { payload });
    assert.equal(out.status, 400, JSON.stringify(payload));
    assert.ok(out.json.errors.length);
  }
  assert.equal(github.calls.writes.length, 0);
});

test('handler: a good update is committed to data/verified/<handle>.json, merged with kept platforms', async () => {
  const { handler, github } = setup();
  const out = await call(handler);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.commit, 'https://github.com/x/y/commit/def456');
  assert.equal(github.calls.writes.length, 1);
  const write = github.calls.writes[0];
  assert.equal(write.path, '/repos/ganamukhtar/ah-viewtracker/contents/data/verified/claytoncuteri.json');
  assert.equal(write.branch, 'main');
  assert.equal(write.sha, 'abc123');
  assert.match(write.message, /claytoncuteri/);
  assert.deepEqual(write.data.totals.map((t) => [t.platform, t.views]), [['facebook', 70100000], ['instagram', 250000000]]);
  assert.equal(write.data.note, 'Lifetime reach.');
  assert.deepEqual([...github.calls.auth], ['Bearer gh-test-token']);
});

test('handler: first upload creates the file without a sha', async () => {
  const { handler, github } = setup({ file: null, lastCommit: null });
  const out = await call(handler);
  assert.equal(out.status, 200);
  assert.equal(github.calls.writes[0].sha, undefined);
  assert.deepEqual(github.calls.writes[0].data, body());
});

test('handler: one update per handle every 6 hours', async () => {
  const { handler, github } = setup({ lastCommit: new Date(NOW - 2 * HOUR).toISOString() });
  const out = await call(handler);
  assert.equal(out.status, 429);
  assert.equal(Number(out.headers['retry-after']), 4 * 3600);
  assert.equal(github.calls.writes.length, 0);
  assert.equal((await call(setup({ lastCommit: new Date(NOW - 7 * HOUR).toISOString() }).handler)).status, 200);
});

test('handler: at most 10 requests an hour per handle, and failed auth is limited per IP', async () => {
  const { handler } = setup({ lastCommit: new Date(NOW - HOUR).toISOString() });
  for (let i = 0; i < 10; i += 1) assert.equal((await call(handler)).status, 429); // 6-hour rule
  const limited = await call(handler);
  assert.equal(limited.status, 429);
  assert.match(limited.json.error, /10 an hour/);
  // Another creator is not affected.
  assert.equal((await call(handler, { token: TOKEN_B, payload: body({ handle: 'brandon_conceicao' }) })).json.error.includes('10 an hour'), false);
  for (let i = 0; i < 30; i += 1) assert.equal((await call(handler, { token: 'ahv_wrong-token-000000000000', ip: '9.9.9.9' })).status, 401);
  assert.equal((await call(handler, { token: 'ahv_wrong-token-000000000000', ip: '9.9.9.9' })).status, 429);
});

test('rate limiter: sliding window frees up after an hour', () => {
  const limiter = createRateLimiter({ limit: 2 });
  assert.equal(limiter.take('a', 0).ok, true);
  assert.equal(limiter.take('a', 1).ok, true);
  assert.equal(limiter.take('a', 2).ok, false);
  assert.equal(limiter.take('b', 2).ok, true);
  assert.equal(limiter.take('a', HOUR + 1).ok, true);
});

test('decrease guard: a drop of more than 20% needs a new note', async () => {
  const drop = (views, note) => body({ totals: [{ ...body().totals[0], views, ...(note ? { note } : {}) }] });
  assert.equal(decreaseProblems(stored, drop(196800000)).length, 0); // exactly 20% lower is fine
  assert.equal(decreaseProblems(stored, drop(24600000)).length, 1); // typo: one zero short
  assert.equal(decreaseProblems(stored, drop(24600000, 'Sum of reels.')).length, 1); // same old note is not an explanation
  assert.equal(decreaseProblems(stored, drop(24600000, 'Graph API only returns the last 2 years.')).length, 0);
  assert.equal(decreaseProblems(null, drop(1)).length, 0);
  const { handler, github } = setup();
  const out = await call(handler, { payload: drop(24600000) });
  assert.equal(out.status, 422);
  assert.equal(github.calls.writes.length, 0);
  assert.equal((await call(handler, { payload: drop(24600000, 'Graph API only returns the last 2 years.') })).status, 200);
});

test('handler: a GitHub failure is reported without leaking details', async () => {
  const out = await call(setup({ failWrite: true }).handler);
  assert.equal(out.status, 502);
  assert.doesNotMatch(JSON.stringify(out.json), /gh-test-token/);
});

test('merge keeps platforms not sent and replaces the note only when sent', () => {
  const merged = mergeUpdate(stored, { handle: 'claytoncuteri', note: 'New.', totals: [stored.totals[1]] });
  assert.deepEqual(merged.totals.map((t) => t.platform), ['instagram', 'facebook']);
  assert.equal(merged.note, 'New.');
});
