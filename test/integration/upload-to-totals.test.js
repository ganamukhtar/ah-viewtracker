// Integration: the parts handing data to each other, with GitHub replaced by a local mock.
//   POST /api/verified handler -> GitHub (mock) -> collector reads the upload -> feed math -> page labels
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createVerifiedHandler } from '../../api/verified.js';
import { collectAuthorized } from '../../api/collect.js';
import { verifiedTotals } from '../../collector/run.js';
import { hashToken, newToken } from '../../lib/verified-api.js';
import { withVerifiedTotals } from '../../lib/verified.js';
import { withViewEstimates } from '../../lib/estimate.js';
import { aggregate, DEFAULT_FILTER } from '../../lib/aggregate.js';
import { platformViewTag, staleLine, totalLabel, verifiedLine, viewsBreakdownLine } from '../../lib/labels.js';
import { activeConfig, collectAll } from '../../lib/build.js';
import { startMockGitHub, redirectingFetch } from '../../testing/mock-github.js';
import { accountsConfig, repoVerified, snapshot, today, upload } from '../../testing/fixtures/make.js';

const GH_TOKEN = 'gh-fixture-write-token';
const FILE = 'data/verified/testcreator.json';
const OFF = { YOUTUBE_PUBLIC: '0', INSTAGRAM_PUBLIC: '0', X_PUBLIC: '0', TIKTOK_PUBLIC: '0', FACEBOOK_PUBLIC: '0' };

function post(handler, token, payload) {
  const req = { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.9' }, body: payload };
  return new Promise((resolve) => {
    const headers = {};
    handler(req, {
      statusCode: 200,
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      end(text) { resolve({ status: this.statusCode, headers, json: JSON.parse(text) }); },
    });
  });
}

async function world({ githubToken = GH_TOKEN } = {}) {
  const github = await startMockGitHub({ token: GH_TOKEN, branches: { main: { [FILE]: repoVerified() } } });
  const fetchImpl = redirectingFetch(github.origin);
  const creatorToken = newToken();
  const logs = [];
  const handler = createVerifiedHandler({
    env: { VERIFIED_TOKENS_JSON: JSON.stringify({ testcreator: hashToken(creatorToken) }), GITHUB_WRITE_TOKEN: githubToken },
    fetchImpl,
    log: (line) => logs.push(line),
  });
  return { github, fetchImpl, creatorToken, handler, logs };
}

test('upload -> GitHub -> collector -> feed math -> labels', async (t) => {
  const { github, fetchImpl, creatorToken, handler } = await world();
  t.after(() => github.close());

  // 1. The creator uploads. The data branch does not exist yet, so the API creates it.
  const saved = await post(handler, creatorToken, upload());
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.match(saved.json.commit, /^https:\/\/github\.com\/ganamukhtar\/ah-viewtracker\/commit\//);
  assert.equal(github.state.writes.length, 1);
  assert.equal(github.state.writes[0].branch, 'verified-data');
  assert.equal(github.state.writes[0].path, FILE);
  assert.equal(github.state.branchCreatedFrom, 'main-tip');
  // main is read, never written; the file there is unchanged.
  assert.deepEqual(JSON.parse(github.state.branches.main[FILE].text), repoVerified());
  // The upload was merged with the platform that was only on main.
  assert.deepEqual(github.state.writes[0].data.totals.map((total) => total.platform).sort(), ['facebook', 'instagram']);
  // Every GitHub API call carried the write token; the creator's token never left the server.
  const sent = github.state.requests.map((request) => request.authorization);
  assert.ok(sent.every((value) => value === `Bearer ${GH_TOKEN}`));
  assert.ok(!JSON.stringify(github.state.requests).includes(creatorToken));

  // 2. A second upload straight away is refused by the 6-hour rule, read from the branch's history.
  const again = await post(handler, creatorToken, upload());
  assert.equal(again.status, 429);
  assert.ok(Number(again.headers['retry-after']) > 5 * 3600);
  assert.equal(github.state.writes.length, 1);

  // 3. The collector reads the upload from the branch and joins it with the file on main.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ahv-int-'));
  await mkdir(path.join(dir, 'verified'));
  await writeFile(path.join(dir, 'verified', 'testcreator.json'), JSON.stringify(repoVerified()));
  const config = activeConfig(accountsConfig());
  const verified = await verifiedTotals(config, snapshot(), { env: {}, fetchImpl, dir: path.join(dir, 'verified'), log: () => {} });
  assert.equal(verified.length, 1);
  assert.deepEqual(Object.fromEntries(verified[0].totals.map((total) => [total.platform, total.views])), { facebook: 4000000, instagram: 9000000 });

  // 4. The feed applies the totals, and the page's own functions label them.
  const feed = withViewEstimates(withVerifiedTotals({ ...snapshot(), verified }, verified));
  const totals = aggregate(feed, DEFAULT_FILTER);
  assert.equal(totals.views, 9000000 + 4000000 + 500000 + 200000);
  assert.equal(totals.verifiedViews, 13000000);
  assert.equal(totals.countedViews, 700000);
  assert.equal(totals.estimatedViews, null);
  assert.equal(feed.projection.recorded, 13700000);
  assert.equal(totalLabel(totals), 'Live view feed');
  assert.equal(viewsBreakdownLine(totals), 'Counted from public pages 700,000 · Verified by owners 13,000,000');
  assert.equal(verifiedLine(totals.accounts), `Verified by owner: Test Creator (Instagram as of ${today()}, Facebook as of 2026-11-20).`);
  assert.equal(staleLine(totals.stale), '');
  const creator = totals.accounts.find((account) => account.id === 'testcreator');
  const instagram = creator.rowPlatforms.find((platform) => platform.id === 'instagram');
  assert.equal(platformViewTag(instagram), ` (verified by owner, as of ${today()})`);
  assert.equal(instagram.viewsPublic, 1000000); // the public reading is kept next to the verified one
  assert.equal(instagram.followers, 20000); // followers still come from the public read
  assert.equal(platformViewTag(creator.rowPlatforms.find((platform) => platform.id === 'youtube')), '');
});

test('a bad GitHub write token fails closed: 502, nothing saved, no secret in the reply or the log', async (t) => {
  const { github, creatorToken, handler, logs } = await world({ githubToken: 'gh-expired-token' });
  t.after(() => github.close());
  const out = await post(handler, creatorToken, upload());
  assert.equal(out.status, 502);
  assert.equal(github.state.writes.length, 0);
  assert.ok(github.state.unauthorized > 0);
  const said = JSON.stringify(out.json) + logs.join(' ');
  assert.doesNotMatch(said, /gh-expired-token|Bad credentials|127\.0\.0\.1/);
  assert.ok(!said.includes(creatorToken));
});

test('another creator\'s token, a wrong token, and a typo total change nothing on GitHub', async (t) => {
  const { github, creatorToken, handler } = await world();
  t.after(() => github.close());
  assert.equal((await post(handler, newToken(), upload())).status, 401);
  assert.equal((await post(handler, creatorToken, upload({ handle: 'testquest' }))).status, 403);
  assert.equal((await post(handler, creatorToken, upload({ handle: '../../accounts' }))).status, 400);
  // Facebook is 4,000,000 on main: one zero short is refused without a note explaining it.
  const typo = upload({ totals: [{ platform: 'facebook', views: 400000, as_of: today(), source: 'owner-verified: Meta export' }] });
  assert.equal((await post(handler, creatorToken, typo)).status, 422);
  assert.equal(github.state.writes.length, 0);
  assert.deepEqual(Object.keys(github.state.branches), ['main']);
});

test('refresh: collectors that are off keep the stored numbers; a failed read goes stale and never becomes zero', async (t) => {
  const config = activeConfig(accountsConfig());
  assert.deepEqual(config.accounts.map((account) => account.id), ['testcreator', 'testquest']); // "enabled": false is left out

  const kept = await collectAll({ env: OFF, config, previous: snapshot(), delayMs: 0 });
  assert.equal(kept.projection.recorded, 1700000);
  assert.deepEqual(kept.coverage, { accounts: 2, defaultCohort: 2, withViews: 2, partial: false, complete: true });
  assert.deepEqual(kept.warnings, []);
  assert.equal(kept.history.length, 1);

  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); throw new Error('offline'); };
  t.after(() => { globalThis.fetch = realFetch; });
  const failed = await collectAll({ env: { ...OFF, FACEBOOK_PUBLIC: '1' }, config, previous: snapshot(), delayMs: 0 });
  assert.deepEqual(asked, ['https://www.facebook.com/testcreator']);
  const facebook = failed.accounts[0].platforms.facebook;
  assert.equal(facebook.status, 'stale');
  assert.equal(facebook.followers, 7000); // the last good number
  assert.equal(facebook.views, null); // unknown stays unknown, not 0
  assert.equal(facebook.observedAt, '2026-12-03T10:00:00.000Z');
  assert.match(failed.warnings[0], /testcreator facebook: Facebook request failed/);
  assert.equal(failed.projection.recorded, 1700000);
  const totals = aggregate(failed, DEFAULT_FILTER);
  assert.equal(staleLine(totals.stale), 'Stale (latest read failed, last good numbers shown): Facebook 1 account, oldest from 12/3.');
});

test('the collect endpoint needs its secret when one is set', () => {
  const request = (headers) => ({ headers });
  assert.equal(collectAuthorized(request({}), {}), true); // no secret configured: open, as on a local machine
  const env = { CRON_SECRET: 'cron-fixture-secret' };
  assert.equal(collectAuthorized(request({}), env), false);
  assert.equal(collectAuthorized(request({ authorization: 'Bearer wrong' }), env), false);
  assert.equal(collectAuthorized(request({ authorization: 'Bearer cron-fixture-secret' }), env), true);
  assert.equal(collectAuthorized(request({ 'x-cron-secret': 'cron-fixture-secret' }), env), true);
});
