#!/usr/bin/env node
// Make an upload token for one creator: node scripts/new-creator-token.js <handle>
// Prints the token ONCE (send it privately to the creator) and the SHA-256 hash to add
// to the VERIFIED_TOKENS_JSON environment variable in Vercel. The token itself is never stored.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HANDLE_RE, hashToken, newToken } from '../lib/verified-api.js';

const handle = process.argv[2];
if (!handle || !HANDLE_RE.test(handle)) {
  console.error('Usage: node scripts/new-creator-token.js <handle>   (the account id from accounts.json)');
  process.exit(1);
}
const config = JSON.parse(await readFile(path.join(process.cwd(), 'accounts.json'), 'utf8'));
if (!config.accounts.some((account) => account.id === handle)) {
  console.error(`"${handle}" is not an account id in accounts.json. Add the account first.`);
  process.exit(1);
}
const token = newToken();
console.log(`Creator token for ${handle} (send privately, shown only once):\n\n  ${token}\n`);
console.log(`Add this entry to VERIFIED_TOKENS_JSON in Vercel (keep the other entries):\n\n  "${handle}": "${hashToken(token)}"\n`);
console.log('To revoke or replace it later, remove or change that entry and redeploy.');
