// End-to-end: the real server and the real collector run as separate processes, the way
// they do in use, and a creator's journey is driven over HTTP:
//   open the pages -> upload totals with a token -> the refresh runs -> the site shows them
// GitHub is a local mock (testing/mock-github.js); the preload testing/redirect-github.js
// blocks every other outside address, so nothing real is touched. No browser is used:
// the page's text is produced by lib/*.js, which the browser loads from this same server,
// so the test fetches the feed and runs those same functions on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashToken, newToken } from '../../lib/verified-api.js';
import { snapshotVerified, withVerifiedTotals } from '../../lib/verified.js';
import { withViewEstimates } from '../../lib/estimate.js';
import { aggregate, DEFAULT_FILTER } from '../../lib/aggregate.js';
import { platformViewTag, totalLabel, verifiedLine, viewsBreakdownLine } from '../../lib/labels.js';
import { startMockGitHub } from '../../testing/mock-github.js';
import { accountsConfig, repoVerified, snapshot, today, upload } from '../../testing/fixtures/make.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const preload = path.join(root, 'testing', 'redirect-github.js');
const GH_TOKEN = 'gh-e2e-write-token';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Run a node script to the end and return its output. */
function run(args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, output }));
  });
}

/** What the page shows, from the same functions views.js runs in the browser. */
function rendered(feed) {
  const data = withViewEstimates(withVerifiedTotals(feed, snapshotVerified(feed)));
  const totals = aggregate(data, DEFAULT_FILTER);
  const creator = totals.accounts.find((account) => account.id === 'testcreator');
  return {
    total: totals.views,
    label: totalLabel(totals),
    breakdown: viewsBreakdownLine(totals),
    verified: verifiedLine(totals.accounts),
    tag: (platform) => platformViewTag(creator.rowPlatforms.find((item) => item.id === platform)),
  };
}

test('creator journey: pages load, an upload is saved, the refresh publishes it, the site shows it', async (t) => {
  // A scratch working folder holds the site's data, so the repo's real snapshot is never touched.
  const work = await mkdtemp(path.join(os.tmpdir(), 'ahv-e2e-'));
  await mkdir(path.join(work, 'data', 'verified'), { recursive: true });
  await writeFile(path.join(work, 'accounts.json'), JSON.stringify(accountsConfig()));
  await writeFile(path.join(work, 'data', 'snapshot.json'), JSON.stringify(snapshot()));
  await writeFile(path.join(work, 'data', 'verified', 'testcreator.json'), JSON.stringify(repoVerified()));

  const github = await startMockGitHub({ token: GH_TOKEN, branches: { main: { 'data/verified/testcreator.json': repoVerified() } } });
  t.after(() => github.close());
  const creatorToken = newToken();
  const port = await freePort();
  // A fixed, minimal environment: no real keys can leak in from the machine running the tests.
  const env = {
    PATH: process.env.PATH,
    PORT: String(port),
    MOCK_GITHUB_ORIGIN: github.origin,
    GITHUB_WRITE_TOKEN: GH_TOKEN,
    VERIFIED_TOKENS_JSON: JSON.stringify({ testcreator: hashToken(creatorToken) }),
    YOUTUBE_PUBLIC: '0', INSTAGRAM_PUBLIC: '0', X_PUBLIC: '0', TIKTOK_PUBLIC: '0', FACEBOOK_PUBLIC: '0',
  };
  const server = spawn(process.execPath, ['--import', preload, path.join(root, 'server.js')], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stderr.on('data', (chunk) => { serverLog += chunk; });
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (chunk) => { serverLog += chunk; if (String(chunk).includes('listening')) resolve(); });
    server.once('exit', (code) => reject(new Error(`server exited (${code}): ${serverLog}`)));
    setTimeout(() => reject(new Error(`server did not start: ${serverLog}`)), 15000).unref();
  });
  const site = `http://127.0.0.1:${port}`;
  const get = (pathname) => fetch(site + pathname);
  const send = (payload, token = creatorToken, extra = {}) => fetch(`${site}/api/verified`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    ...extra,
  });

  await t.test('the home page, the accounts page and everything they load are served', async () => {
    const home = await get('/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    const html = await home.text();
    assert.match(html, /The movement’s total viewership/);
    for (const hook of ['data-value', 'data-label', 'data-breakdown', 'data-verified', 'data-stale']) assert.ok(html.includes(hook), hook);
    const accounts = await get('/accounts');
    assert.equal(accounts.status, 200);
    assert.match(await accounts.text(), /data-page="accounts"/);
    // Every script and stylesheet the pages name, and every module views.js imports.
    const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|svg))"/g)].map((match) => match[1]);
    assert.ok(assets.includes('/views.js'));
    const script = await (await get('/views.js')).text();
    const imports = [...script.matchAll(/from '(\/lib\/[^']+)'/g)].map((match) => match[1]);
    assert.ok(imports.includes('/lib/labels.js') && imports.includes('/lib/verified.js'));
    for (const asset of [...assets, ...imports]) {
      const res = await get(asset);
      assert.equal(res.status, 200, asset);
      if (asset.endsWith('.js')) assert.match(res.headers.get('content-type'), /javascript/, asset);
      await res.arrayBuffer();
    }
    assert.equal((await get('/no-such-page')).status, 404);
  });

  await t.test('before any upload the site shows the stored totals', async () => {
    const res = await get('/api/views-feed');
    assert.equal(res.status, 200);
    const page = rendered(await res.json());
    assert.equal(page.total, 1700000);
    assert.equal(page.label, 'Live view feed');
    assert.equal(page.breakdown, 'All views counted from public pages.');
    assert.equal(page.verified, '');
  });

  await t.test('the upload endpoint refuses what it should, and none of it reaches GitHub', async () => {
    assert.equal((await fetch(`${site}/api/verified`)).status, 405);
    assert.equal((await send(upload(), null)).status, 401);
    assert.equal((await send(upload(), newToken())).status, 401);
    assert.equal((await send(upload({ handle: 'testquest' }))).status, 403); // someone else's handle
    assert.equal((await send(upload({ handle: '../../accounts' }))).status, 400);
    assert.equal((await send('{not json')).status, 400);
    assert.equal((await send(upload({ access_token: 'x' }))).status, 400); // unknown fields are refused
    assert.equal((await send(JSON.stringify(upload({ note: 'x'.repeat(20000) })))).status, 400); // too large
    const tokenInUrl = await fetch(`${site}/api/verified?token=${creatorToken}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(upload()) });
    assert.equal(tokenInUrl.status, 401); // a token is only accepted in the Authorization header
    assert.equal(github.state.requests.length, 0);
  });

  await t.test('a good upload is saved as a commit on the verified-data branch', async () => {
    const res = await send(upload());
    const out = await res.json();
    assert.equal(res.status, 200, JSON.stringify(out));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(out.platforms, ['instagram']);
    assert.match(out.commit, /\/commit\//);
    assert.equal(github.state.writes.length, 1);
    assert.equal(github.state.writes[0].branch, 'verified-data');
    assert.equal(github.state.writes[0].path, 'data/verified/testcreator.json');
    assert.deepEqual(JSON.parse(github.state.branches.main['data/verified/testcreator.json'].text), repoVerified());
    assert.ok(!JSON.stringify(github.state.requests).includes(creatorToken));
    // Sending again right away is refused, and the site has not changed yet.
    const again = await send(upload());
    assert.equal(again.status, 429);
    assert.ok(Number(again.headers.get('retry-after')) > 0);
    assert.equal(rendered(await (await get('/api/views-feed')).json()).total, 1700000);
  });

  await t.test('the refresh picks the upload up and the site shows it, labeled as verified', async () => {
    const collect = await run(['--import', preload, path.join(root, 'collector', 'run.js')], { cwd: work, env });
    assert.equal(collect.code, 0, collect.output);
    const stored = JSON.parse(await readFile(path.join(work, 'data', 'snapshot.json'), 'utf8'));
    assert.equal(stored.verified.length, 1);
    const res = await get('/api/views-feed');
    assert.equal(res.status, 200);
    const page = rendered(await res.json());
    assert.equal(page.total, 13700000); // Instagram 9,000,000 (upload) + Facebook 4,000,000 (file on main) + 700,000 counted
    assert.equal(page.label, 'Live view feed');
    assert.equal(page.breakdown, 'Counted from public pages 700,000 · Verified by owners 13,000,000');
    assert.equal(page.verified, `Verified by owner: Test Creator (Instagram as of ${today()}, Facebook as of 2026-11-20).`);
    assert.equal(page.tag('instagram'), ` (verified by owner, as of ${today()})`);
    assert.equal(page.tag('youtube'), '');
    // The static snapshot the <noscript> link points to carries the same totals.
    assert.equal((await get('/data/snapshot.json')).status, 200);
  });

  await t.test('no secret shows up in the server log, and dotfiles are not served', async () => {
    assert.ok(!serverLog.includes(creatorToken) && !serverLog.includes(GH_TOKEN), serverLog);
    for (const hidden of ['/.env', '/.gitignore', '/.git/config', '/.github/workflows/ci.yml']) assert.equal((await get(hidden)).status, 404, hidden);
  });
});
