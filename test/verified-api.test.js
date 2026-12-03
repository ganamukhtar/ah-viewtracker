import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifiedHandler } from '../api/verified.js';
import {
  DATA_BRANCH, authenticate, createRateLimiter, decreaseProblems, githubStore, hashToken, mergeUpdate, newToken, parseTokens,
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

/**
 * A fake GitHub API with two branches. `file` is the creator's file on main (added by pull
 * request), `uploaded` is the one on verified-data, `lastCommit` the last upload's date.
 * `dataBranch: false` means the verified-data branch does not exist yet.
 */
function fakeGitHub({ file = stored, uploaded = null, lastCommit = '2026-12-02T12:00:00Z', failWrite = false, dataBranch = true, failBody = null } = {}) {
  const calls = { writes: [], auth: new Set(), urls: [], branchesMade: [] };
  const state = { dataBranch };
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
  const fetchImpl = async (url, init = {}) => {
    calls.auth.add(init.headers?.authorization);
    calls.urls.push(`${init.method || 'GET'} ${url}`);
    const u = new URL(url);
    if (u.pathname.endsWith('/commits')) {
      if (u.searchParams.get('sha') === 'verified-data' && !state.dataBranch) return json(404, { message: 'Not Found' });
      return json(200, lastCommit ? [{ commit: { committer: { date: lastCommit } } }] : []);
    }
    if (u.pathname.endsWith('/git/ref/heads/main')) return json(200, { object: { sha: 'main-tip-sha' } });
    if (u.pathname.endsWith('/git/refs') && init.method === 'POST') {
      const sent = JSON.parse(init.body);
      calls.branchesMade.push(sent);
      state.dataBranch = true;
      return json(201, sent);
    }
    if (u.pathname.includes('/contents/data/verified/')) {
      if ((init.method || 'GET') === 'GET') {
        const ref = u.searchParams.get('ref');
        const found = ref === 'verified-data' ? (state.dataBranch ? uploaded : null) : file;
        if (!found) return json(404, { message: 'Not Found' });
        return json(200, { sha: `${ref}-blob`, content: Buffer.from(JSON.stringify(found)).toString('base64') });
      }
      if (failWrite) return json(500, failBody || {});
      const sent = JSON.parse(init.body);
      if (sent.branch === 'verified-data' && !state.dataBranch) return json(404, { message: 'Branch verified-data not found' });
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
  const logs = [];
  const handler = createVerifiedHandler({
    env: { VERIFIED_TOKENS_JSON: tokensJson, GITHUB_WRITE_TOKEN: 'gh-test-token', ...env },
    fetchImpl: github.fetchImpl,
    now: () => NOW,
    handleLimiter: createRateLimiter({ limit: 10 }),
    failLimiter: createRateLimiter({ limit: 30 }),
    log: (line) => logs.push(line),
  });
  return { handler, github, logs };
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

test('handler: a first upload goes to the verified-data branch (never main), seeded from the file on main', async () => {
  const { handler, github } = setup({ lastCommit: null });
  const out = await call(handler);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.commit, 'https://github.com/x/y/commit/def456');
  assert.equal(github.calls.writes.length, 1);
  const write = github.calls.writes[0];
  assert.equal(write.path, '/repos/ganamukhtar/ah-viewtracker/contents/data/verified/claytoncuteri.json');
  assert.equal(write.branch, 'verified-data');
  assert.equal(write.sha, undefined); // the file is not on the data branch yet, so it is created there
  assert.match(write.message, /claytoncuteri/);
  assert.deepEqual(write.data.totals.map((t) => [t.platform, t.views]), [['facebook', 70100000], ['instagram', 250000000]]);
  assert.equal(write.data.note, 'Lifetime reach.');
  assert.deepEqual([...github.calls.auth], ['Bearer gh-test-token']);
  // Nothing is ever written to main: a commit there is a Vercel deploy.
  assert.equal(github.calls.urls.filter((line) => !line.startsWith('GET ')).every((line) => line.startsWith('PUT ')), true);
  assert.equal(github.calls.writes.every((w) => w.branch !== 'main'), true);
});

test('handler: a later upload replaces the file on verified-data using its sha', async () => {
  const uploaded = { ...stored, totals: [{ ...stored.totals[0], views: 249000000, as_of: '2026-12-01' }, stored.totals[1]] };
  const { handler, github } = setup({ uploaded });
  const out = await call(handler);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(github.calls.writes[0].sha, 'verified-data-blob');
  assert.equal(github.calls.writes[0].branch, 'verified-data');
  // The drop guard compares with the last upload, not the older file on main.
  const drop = body({ totals: [{ ...body().totals[0], views: 198000000 }] }); // fine vs 246M on main, more than 20% below 249M
  assert.equal((await call(setup({ uploaded }).handler, { payload: drop })).status, 422);
});

test('handler: the verified-data branch is created from main when it does not exist', async () => {
  const { handler, github } = setup({ dataBranch: false });
  const out = await call(handler);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.deepEqual(github.calls.branchesMade, [{ ref: 'refs/heads/verified-data', sha: 'main-tip-sha' }]);
  assert.equal(github.calls.writes.length, 1);
  assert.equal(github.calls.writes[0].branch, 'verified-data');
});

test('vercel.json turns deployments off for the verified-data branch', async () => {
  const { readFile } = await import('node:fs/promises');
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.git.deploymentEnabled[DATA_BRANCH], false);
  assert.notEqual(config.git.deploymentEnabled.main, false);
});

test('handler: first upload creates the file without a sha', async () => {
  const { handler, github } = setup({ file: null, lastCommit: null });
  const out = await call(handler);
  assert.equal(out.status, 200);
  assert.equal(github.calls.writes[0].sha, undefined);
  assert.equal(github.calls.writes[0].branch, 'verified-data');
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

test('handler: a GitHub failure is reported without leaking the write token, in the reply or the log', async () => {
  const failBody = { message: 'Bad credentials for gh-test-token', documentation_url: 'https://docs.github.com' };
  const { handler, logs } = setup({ failWrite: true, failBody });
  const out = await call(handler);
  assert.equal(out.status, 502);
  assert.deepEqual(Object.keys(out.json), ['error']);
  assert.doesNotMatch(JSON.stringify(out.json), /gh-test-token|Bad credentials|github\.com/);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /save failed for claytoncuteri: GitHub write failed \(500\)/);
  assert.doesNotMatch(logs.join(' '), /gh-test-token|Bearer|ahv_/);
  // A network error that carries a URL or header text is cut short and still not echoed to the caller.
  const boom = createVerifiedHandler({
    env: { VERIFIED_TOKENS_JSON: tokensJson, GITHUB_WRITE_TOKEN: 'gh-test-token' },
    fetchImpl: async () => { throw new Error('connect failed'); },
    now: () => NOW,
    log: () => {},
  });
  const failed = await call(boom);
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify(failed.json), /gh-test-token|connect failed/);
});

test('handler: unsafe handles are refused before auth and never reach GitHub', async () => {
  const { handler, github } = setup();
  const unsafe = ['../../accounts', '..', 'a/b', 'a\\b', '_template', '.env', 'claytoncuteri.json/../../x', 'a b', 'a%2Fb', 'a\nb', 'x'.repeat(101), '', 42, null, ['claytoncuteri'], { toString: 'claytoncuteri' }];
  for (const handle of unsafe) {
    const out = await call(handler, { payload: body({ handle }) });
    assert.equal(out.status, 400, JSON.stringify(handle));
  }
  assert.equal(github.calls.urls.length, 0);
  // The store refuses to build a path from an unsafe handle even if a caller skipped the check.
  const store = githubStore({ token: 't', fetchImpl: github.fetchImpl });
  await assert.rejects(() => store.read('../../accounts'));
  await assert.rejects(() => store.write('a/b', {}, null));
  await assert.rejects(() => store.lastChange('..'));
  assert.equal(github.calls.urls.length, 0);
});

test('handler: replies do not show whether a handle exists', async () => {
  const { handler } = setup();
  const wrong = 'ahv_wrong-token-000000000000';
  // No valid token: the same reply for a real handle and a made-up one.
  const real = await call(handler, { token: wrong });
  const madeUp = await call(handler, { token: wrong, payload: body({ handle: 'nobody_here' }) });
  assert.deepEqual([real.status, real.json], [madeUp.status, madeUp.json]);
  // A valid token for another handle: the same reply for a real handle and a made-up one.
  const otherReal = await call(handler, { token: TOKEN_B });
  const otherMadeUp = await call(handler, { token: TOKEN_B, payload: body({ handle: 'nobody_here' }) });
  assert.deepEqual([otherReal.status, otherReal.json], [otherMadeUp.status, otherMadeUp.json]);
  // Handle names differing only in case are different handles.
  assert.equal((await call(handler, { payload: body({ handle: 'ClaytonCuteri' }) })).status, 403);
});

test('handler: the body limit counts bytes', async () => {
  const { handler, github } = setup();
  const wide = body({ note: 'é'.repeat(250), totals: Array.from({ length: 7 }, () => ({ ...body().totals[0], note: '日'.repeat(299), source: '日'.repeat(199) })) });
  assert.ok(JSON.stringify(wide).length < 10000 && Buffer.byteLength(JSON.stringify(wide)) > 10000);
  assert.equal((await call(handler, { payload: wide })).status, 400);
  assert.equal((await call(handler, { payload: JSON.stringify(wide) })).status, 400);
  assert.equal(github.calls.urls.length, 0);
});

test('merge keeps platforms not sent and replaces the note only when sent', () => {
  const merged = mergeUpdate(stored, { handle: 'claytoncuteri', note: 'New.', totals: [stored.totals[1]] });
  assert.deepEqual(merged.totals.map((t) => t.platform), ['instagram', 'facebook']);
  assert.equal(merged.note, 'New.');
});
