import { loadDotEnv } from '../lib/env.js';
import { collectAll, loadConfig } from '../lib/build.js';
import path from 'node:path';
import { readSnapshot, writeSnapshot } from '../lib/store.js';
import { loadUploadedVerified, loadVerifiedFiles, mergeVerifiedSources } from '../lib/verified.js';

loadDotEnv();

const isDirect = process.argv[1] && process.argv[1].endsWith('run.js');

/**
 * Owner-verified totals are copied into the snapshot, so the feed and the static snapshot
 * both carry them. Two sources are joined (the later as_of wins per platform):
 *   - data/verified/*.json in this checkout (added by pull request). If the folder is not
 *     available (for example inside a serverless bundle), the last stored set is kept.
 *   - creator uploads from POST /api/verified, read from the verified-data branch. If a
 *     read fails, that account's last stored entry is kept. VERIFIED_UPLOADS=0 skips this.
 */
export async function verifiedTotals(config, previous, { env = process.env, fetchImpl = fetch, dir = path.join(process.cwd(), 'data', 'verified'), log = console.log } = {}) {
  const accountIds = new Set(config.accounts.map((account) => account.id));
  const stored = Array.isArray(previous?.verified) ? previous.verified : [];
  const { files, problems, missing } = await loadVerifiedFiles(dir, { accountIds });
  for (const problem of problems) log(`Skipped data/verified/${problem.file}: ${problem.errors.join(' ')}`);
  if (missing) return stored;
  if (env.VERIFIED_UPLOADS === '0') return files;
  const uploads = await loadUploadedVerified([...accountIds], {
    repo: env.VERIFIED_REPO || undefined,
    branch: env.VERIFIED_BRANCH || undefined,
    accountIds,
    fetchImpl,
  });
  for (const problem of uploads.problems) log(`Skipped uploaded ${problem.file}: ${problem.errors.join(' ')}`);
  if (uploads.unknown.length) log(`Could not read uploads for ${uploads.unknown.length} account(s); keeping their last stored totals.`);
  const kept = stored.filter((file) => uploads.unknown.includes(file?.handle) && accountIds.has(file.handle));
  return mergeVerifiedSources(mergeVerifiedSources(files, kept), uploads.files);
}

export async function collectAndStore({ env = process.env } = {}) {
  const config = await loadConfig();
  const { snapshot: previous } = await readSnapshot();
  const snapshot = await collectAll({
    env,
    config,
    previous,
    delayMs: Number(env.COLLECT_DELAY_MS || 200),
    onAccount: async (account, accounts) => {
      const parts = Object.entries(account.platforms).map(([id, platform]) => {
        const bits = [platform.status];
        if (typeof platform.views === 'number') bits.push(`views=${platform.views}${platform.viewsComplete ? '' : ' partial'}`);
        if (typeof platform.likes === 'number') bits.push(`likes=${platform.likes}`);
        if (typeof platform.followers === 'number') bits.push(`followers=${platform.followers}`);
        if (platform.error) bits.push(platform.error);
        return `${id}:${bits.join(' ')}`;
      });
      console.log(`[${accounts.length}/${config.accounts.length}] ${account.handle}${parts.length ? `  ${parts.join(' | ')}` : ''}`);
    },
  });
  snapshot.verified = await verifiedTotals(config, previous);
  const stored = await writeSnapshot(snapshot);
  return { snapshot, stored };
}

if (isDirect) {
  collectAndStore().then(({ snapshot, stored }) => {
    const views = snapshot.projection.recorded;
    console.log(`Checked ${snapshot.checkedAt}`);
    console.log(`Default-cohort views: ${views == null ? 'none' : views}${snapshot.coverage.partial ? ' (includes partial)' : ''}`);
    console.log(`Accounts with views: ${snapshot.coverage.withViews} of ${snapshot.coverage.defaultCohort}`);
    console.log(`Persisted file=${stored.file} blob=${stored.blob}`);
    if (!stored.persisted) console.log('Nothing was persisted. On Vercel, set BLOB_READ_WRITE_TOKEN so cron can store snapshots.');
    if (snapshot.warnings.length) {
      console.log(`Warnings (${snapshot.warnings.length}):`);
      for (const warning of snapshot.warnings) console.log(`  ${warning}`);
    }
  }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
