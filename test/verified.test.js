import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadVerifiedFiles, snapshotVerified, validateVerifiedFile, withVerifiedTotals } from '../lib/verified.js';
import { withViewEstimates } from '../lib/estimate.js';
import { aggregate } from '../lib/aggregate.js';
import { measuredRate } from '../lib/project.js';
import { activeConfig } from '../lib/build.js';
import { platformTargets } from '../lib/platforms.js';
import { platformViewTag, staleLine, totalLabel, verifiedLine, viewsBreakdownLine } from '../lib/labels.js';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const good = () => ({
  handle: 'claytoncuteri',
  totals: [
    { platform: 'instagram', views: 246000000, as_of: '2026-11-23', source: 'owner-verified: Meta exports' },
    { platform: 'facebook', views: 70100000, as_of: '2026-11-21', source: 'owner-verified: Meta exports', proof: 'https://example.com/a.png' },
  ],
});

test('a well-formed owner file passes', () => {
  const checked = validateVerifiedFile(good(), { handle: 'claytoncuteri', accountIds: new Set(['claytoncuteri']), now: NOW });
  assert.equal(checked.ok, true, checked.errors.join(' '));
});

test('owner files reject private fields, future dates, missing sources, and bad values', () => {
  const check = (mutate, handle = 'claytoncuteri') => {
    const data = good();
    mutate(data);
    return validateVerifiedFile(data, { handle, accountIds: new Set(['claytoncuteri']), now: NOW });
  };
  assert.equal(check((d) => { d.account_id = '1784'; }).ok, false);
  assert.equal(check((d) => { d.totals[0].revenue = 100; }).ok, false);
  assert.equal(check((d) => { d.totals[0].access_token = 'x'; }).ok, false);
  assert.equal(check((d) => { d.totals[0].as_of = '2026-12-10'; }).ok, false);
  assert.equal(check((d) => { d.totals[0].as_of = '2026-02-30'; }).ok, false);
  assert.equal(check((d) => { delete d.totals[0].source; }).ok, false);
  assert.equal(check((d) => { d.totals[0].source = ' '; }).ok, false);
  assert.equal(check((d) => { d.totals[0].views = -1; }).ok, false);
  assert.equal(check((d) => { d.totals[0].views = '246M'; }).ok, false);
  assert.equal(check((d) => { d.totals[0].platform = 'myspace'; }).ok, false);
  assert.equal(check((d) => { d.totals[1].platform = 'instagram'; }).ok, false);
  assert.equal(check((d) => { d.totals[1].proof = 'http://example.com'; }).ok, false);
  assert.equal(check((d) => { d.totals = []; }).ok, false);
  assert.equal(check(() => {}, 'someone_else').ok, false);
  assert.equal(validateVerifiedFile({ ...good(), handle: 'nobody' }, { accountIds: new Set(['claytoncuteri']), now: NOW }).ok, false);
});

test('every file in data/verified is valid and names an account in accounts.json', async () => {
  const config = JSON.parse(await readFile(path.join(process.cwd(), 'accounts.json'), 'utf8'));
  const accountIds = new Set(config.accounts.map((account) => account.id));
  const { files, problems } = await loadVerifiedFiles(path.join(process.cwd(), 'data', 'verified'), { accountIds });
  assert.deepEqual(problems, []);
  assert.ok(files.length >= 1);
});

test('loading skips templates and reports broken files without throwing', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'verified-'));
  await writeFile(path.join(dir, '_template.json'), '{"handle":"x"}');
  await writeFile(path.join(dir, 'claytoncuteri.json'), JSON.stringify(good()));
  await writeFile(path.join(dir, 'broken.json'), '{nope');
  const { files, problems, missing } = await loadVerifiedFiles(dir, { now: NOW });
  assert.equal(missing, false);
  assert.equal(files.length, 1);
  assert.deepEqual(problems.map((item) => item.file), ['broken.json']);
  const gone = await loadVerifiedFiles(path.join(dir, 'missing'));
  assert.equal(gone.missing, true);
});

function sampleSnapshot() {
  return {
    projection: { recorded: 1000, perSecond: 0.5, anchorAt: '2026-12-03T00:00:00.000Z' },
    verified: [good()],
    accounts: [
      {
        id: 'claytoncuteri', name: 'Clayton Cuteri', handle: 'claytoncuteri', category: 'creators',
        platforms: {
          instagram: { handle: 'claytoncuteri', status: 'stale', observedAt: '2026-11-23T20:54:31.673Z', views: 280084, likes: 39203, followers: 643273, viewsCounted: 6, posts: 1065, viewsComplete: false },
          youtube: { handle: 'ClaytonCuteriACP', status: 'partial', views: 18887443, viewsComplete: false },
          facebook: { handle: 'Clayton-A-Cuteri', status: 'stale', observedAt: '2026-12-03T15:32:53.814Z', views: null, followers: 898758 },
        },
      },
      {
        id: 'brandon_conceicao', name: 'Brandon Conceicao', handle: 'brandon_conceicao', category: 'creators',
        platforms: {
          instagram: { handle: 'brandon_conceicao', status: 'stale', observedAt: '2026-11-23T20:54:31.673Z', views: 290391, viewsCounted: 7, posts: 372, viewsComplete: false },
        },
      },
    ],
    history: [
      { checkedAt: '2026-12-03T00:00:00.000Z', accounts: { claytoncuteri: { instagram: { views: 280084 }, youtube: { views: 18887423 } }, brandon_conceicao: { instagram: { views: 290391 } } } },
      { checkedAt: '2026-12-03T01:00:00.000Z', accounts: { claytoncuteri: { instagram: { views: 280084 }, youtube: { views: 18887443 } }, brandon_conceicao: { instagram: { views: 290391 } } } },
    ],
  };
}

test('owner-verified totals replace the public reading and the estimate, and are applied once', () => {
  const raw = sampleSnapshot();
  const once = withViewEstimates(withVerifiedTotals(raw, snapshotVerified(raw)));
  const twice = withViewEstimates(withVerifiedTotals(once, snapshotVerified(once)));
  const ig = once.accounts[0].platforms.instagram;
  assert.equal(ig.views, 246000000);
  assert.equal(ig.viewsVerified, true);
  assert.equal(ig.viewsEstimated, undefined);
  assert.equal(ig.viewsPublic, 280084);
  assert.equal(ig.viewsAsOf, '2026-11-23');
  assert.equal(ig.likes, 39203);
  assert.equal(ig.followers, 643273);
  assert.equal(once.accounts[0].platforms.facebook.views, 70100000);
  assert.equal(once.accounts[0].platforms.facebook.viewsProof, 'https://example.com/a.png');
  assert.equal(once.accounts[0].platforms.youtube.views, 18887443);
  assert.equal(once.accounts[1].platforms.instagram.viewsEstimated, true);
  assert.equal(once.accounts[1].platforms.instagram.views, 15432207);
  assert.deepEqual(twice.accounts, once.accounts);
  assert.equal(twice.projection.recorded, once.projection.recorded);
  assert.equal(once.projection.recorded, 1000 + (246000000 - 280084) + 70100000 + (15432207 - 290391));
  assert.equal(once.history[0].accounts.claytoncuteri.instagram.views, 246000000);
  assert.equal(once.history[0].accounts.claytoncuteri.facebook.views, 70100000);
  const rate = measuredRate(once.history, { accounts: once.accounts });
  assert.ok(Math.abs(rate.perSecond - (20 / 3600)) < 1e-9);
  assert.equal(withVerifiedTotals(raw, []), raw);
});

test('the total is split into counted, owner-verified, and estimated views, and stale reads are named', () => {
  const raw = sampleSnapshot();
  const view = aggregate(withViewEstimates(withVerifiedTotals(raw, snapshotVerified(raw))));
  assert.equal(view.countedViews, 18887443);
  assert.equal(view.verifiedViews, 246000000 + 70100000);
  assert.equal(view.estimatedViews, 15432207);
  assert.equal(view.countedViews + view.verifiedViews + view.estimatedViews, view.views);
  assert.equal(totalLabel(view), 'Live view feed · includes estimates');
  assert.match(viewsBreakdownLine(view), /Counted from public pages 18,887,443 · Verified by owners 316,100,000 · Estimated 15,432,207/);
  assert.equal(verifiedLine(view.accounts), 'Verified by owner: Clayton Cuteri (Instagram as of 2026-11-23, Facebook as of 2026-11-21).');
  assert.equal(staleLine(view.stale), 'Stale (latest read failed, last good numbers shown): Instagram 2 accounts, oldest from 11/23 · Facebook 1 account, oldest from 12/3.');
  assert.equal(platformViewTag(view.accounts[1].rowPlatforms[0]), ' (estimated; stale, last read 11/23)');
});

test('with no estimates or owner files, the label says every view was counted', () => {
  const view = aggregate({
    accounts: [{ id: 'a', name: 'A', handle: 'a', category: 'quests', platforms: { tiktok: { handle: 'a', status: 'available', views: 10 } } }],
  });
  assert.equal(totalLabel(view), 'Live view feed');
  assert.equal(viewsBreakdownLine(view), 'All views counted from public pages.');
  assert.equal(staleLine(view.stale), '');
});

test('accounts with enabled false are listed but not collected', async () => {
  const config = JSON.parse(await readFile(path.join(process.cwd(), 'accounts.json'), 'utf8'));
  const optional = config.accounts.find((account) => account.id === 'claytoncuteri_languages');
  const off = { accounts: config.accounts.map((account) => (account === optional ? { ...account, enabled: false } : account)) };
  assert.equal(activeConfig(off).accounts.some((account) => account.id === 'claytoncuteri_languages'), false);
  assert.equal(activeConfig(off).accounts.length, config.accounts.length - 1);
  assert.equal(activeConfig({ accounts: [{ ...optional, enabled: true }] }).accounts.length, 1);
  assert.equal(platformTargets('facebook', optional.platforms.facebook)[0].url, 'https://www.facebook.com/profile.php?id=61596841164364');
  assert.equal(platformTargets('youtube', optional.platforms.youtube).length, 5);
});

// Creator uploads live on the verified-data branch; the collector reads them over HTTPS.
function rawHost(filesById, { failing = [] } = {}) {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const id = decodeURIComponent(String(url).split('/').pop().replace(/\.json$/, ''));
    if (failing.includes(id)) throw new Error('network down');
    const hit = filesById[id];
    if (hit === undefined) return { ok: false, status: 404, text: async () => 'Not Found' };
    return { ok: true, status: 200, text: async () => (typeof hit === 'string' ? hit : JSON.stringify(hit)) };
  };
  return { fetchImpl, urls };
}

test('uploads are read from the verified-data branch, validated, and bad ones skipped', async () => {
  const { loadUploadedVerified } = await import('../lib/verified.js');
  const upload = { handle: 'claytoncuteri', totals: [{ platform: 'instagram', views: 250000000, as_of: '2026-12-03', source: 'owner-verified: Graph API' }] };
  const host = rawHost({
    claytoncuteri: upload,
    broken: '{nope',
    sneaky: { handle: 'sneaky', access_token: 'x', totals: upload.totals },
    wrongname: { ...upload, handle: 'claytoncuteri' },
  }, { failing: ['offline'] });
  const ids = ['claytoncuteri', 'broken', 'sneaky', 'wrongname', 'offline', 'nothing', '../evil'];
  const out = await loadUploadedVerified(ids, { fetchImpl: host.fetchImpl, accountIds: new Set(ids), now: NOW });
  assert.deepEqual(out.files, [upload]);
  assert.deepEqual(out.unknown, ['offline']);
  assert.deepEqual(out.problems.map((p) => p.file).sort(), ['broken.json', 'sneaky.json', 'wrongname.json']);
  assert.equal(host.urls.length, 6); // the unsafe id is never requested
  assert.ok(host.urls.every((url) => url.startsWith('https://raw.githubusercontent.com/ganamukhtar/ah-viewtracker/verified-data/data/verified/')));
});

test('uploads and repo files are joined: the later as_of wins per platform, ties go to the upload', async () => {
  const { mergeVerifiedSources } = await import('../lib/verified.js');
  const repo = [good(), { handle: 'other', totals: [{ platform: 'youtube', views: 5, as_of: '2026-11-01', source: 'owner-verified: Studio' }] }];
  const uploads = [{
    handle: 'claytoncuteri',
    note: 'Sent by API.',
    totals: [
      { platform: 'instagram', views: 250000000, as_of: '2026-12-03', source: 'owner-verified: Graph API' }, // newer: wins
      { platform: 'facebook', views: 1, as_of: '2026-11-01', source: 'owner-verified: old' }, // older than the repo file: loses
      { platform: 'youtube', views: 9, as_of: '2026-12-01', source: 'owner-verified: Studio' }, // only in the upload
    ],
  }, { handle: 'newcomer', totals: [{ platform: 'tiktok', views: 7, as_of: '2026-12-02', source: 'owner-verified: TikTok' }] }];
  const merged = mergeVerifiedSources(repo, uploads);
  assert.deepEqual(merged.map((file) => file.handle), ['claytoncuteri', 'newcomer', 'other']);
  const clayton = Object.fromEntries(merged[0].totals.map((t) => [t.platform, t.views]));
  assert.deepEqual(clayton, { instagram: 250000000, facebook: 70100000, youtube: 9 });
  assert.equal(merged[0].note, 'Sent by API.');
  assert.equal(validateVerifiedFile(merged[0], { handle: 'claytoncuteri', now: NOW }).ok, true);
  const tie = mergeVerifiedSources([good()], [{ handle: 'claytoncuteri', totals: [{ ...good().totals[0], views: 3 }] }]);
  assert.equal(tie[0].totals.find((t) => t.platform === 'instagram').views, 3);
  assert.deepEqual(mergeVerifiedSources(repo, []), [...repo].sort((a, b) => a.handle.localeCompare(b.handle)));
});

test('collector: a failed upload read keeps that account\'s last stored totals; VERIFIED_UPLOADS=0 skips the read', async () => {
  const { verifiedTotals } = await import('../collector/run.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'verified-collect-'));
  await writeFile(path.join(dir, 'claytoncuteri.json'), JSON.stringify(good()));
  const config = { accounts: [{ id: 'claytoncuteri' }, { id: 'brandon' }] };
  const lastBrandon = { handle: 'brandon', totals: [{ platform: 'youtube', views: 44, as_of: '2026-12-01', source: 'owner-verified: Studio' }] };
  const previous = { verified: [lastBrandon, { handle: 'removed_account', totals: lastBrandon.totals }] };
  const upload = { handle: 'claytoncuteri', totals: [{ platform: 'instagram', views: 250000000, as_of: '2026-12-03', source: 'owner-verified: Graph API' }] };
  const logs = [];
  const host = rawHost({ claytoncuteri: upload }, { failing: ['brandon'] });
  const out = await verifiedTotals(config, previous, { env: {}, fetchImpl: host.fetchImpl, dir, log: (line) => logs.push(line) });
  assert.deepEqual(out.map((file) => file.handle), ['brandon', 'claytoncuteri']);
  assert.equal(out[0].totals[0].views, 44);
  assert.equal(out[1].totals.find((t) => t.platform === 'instagram').views, 250000000);
  assert.equal(out[1].totals.find((t) => t.platform === 'facebook').views, 70100000);
  assert.match(logs.join('\n'), /Could not read uploads for 1 account/);
  const off = rawHost({ claytoncuteri: upload });
  const local = await verifiedTotals(config, previous, { env: { VERIFIED_UPLOADS: '0' }, fetchImpl: off.fetchImpl, dir, log: () => {} });
  assert.equal(off.urls.length, 0);
  assert.deepEqual(local, [good()]);
  // No data/verified folder (serverless bundle): the stored set is kept as before.
  assert.deepEqual(await verifiedTotals(config, previous, { env: {}, fetchImpl: off.fetchImpl, dir: path.join(dir, 'missing'), log: () => {} }), previous.verified);
});
