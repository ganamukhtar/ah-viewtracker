// POST /api/verified: a creator (or their Claude / script) sends owner-verified totals.
// See lib/verified-api.js and the README section "For creators: add your verified views".
import { loadDotEnv } from '../lib/env.js';
import { validateVerifiedFile } from '../lib/verified.js';
import {
  BASE_BRANCH, DATA_BRANCH, DEFAULT_REPO, HANDLE_RE, MAX_BODY_BYTES, UPDATE_GAP_MS, authenticate, createRateLimiter, decreaseProblems, githubStore, mergeUpdate, parseTokens,
} from '../lib/verified-api.js';

loadDotEnv();

function header(req, name) {
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

function reply(res, status, body, extra = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  for (const [name, value] of Object.entries(extra)) res.setHeader(name, value);
  res.end(JSON.stringify(body));
}

class BodyError extends Error {}

async function readBody(req) {
  let body;
  try {
    body = req.body; // Vercel parses JSON bodies; this getter throws on invalid JSON.
  } catch {
    throw new BodyError('The body must be valid JSON.');
  }
  if (body === undefined && typeof req.on === 'function') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new BodyError('The body is too large.');
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new BodyError('The body is too large.');
    try { body = JSON.parse(body); } catch { throw new BodyError('The body must be valid JSON.'); }
  }
  if (body && typeof body === 'object' && Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY_BYTES) throw new BodyError('The body is too large.');
  return body;
}

/** Build a handler. Tests inject env, fetch, clock, and limiters. */
export function createVerifiedHandler({
  env = process.env,
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  handleLimiter = createRateLimiter({ limit: 10 }),
  failLimiter = createRateLimiter({ limit: 30 }),
  log = (line) => console.error(line),
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST.' }, { allow: 'POST' });
    const tokens = parseTokens(env.VERIFIED_TOKENS_JSON);
    if (!tokens.size || !env.GITHUB_WRITE_TOKEN) return reply(res, 503, { error: 'Verified uploads are not set up on this server yet.' });

    const ip = String(header(req, 'x-forwarded-for') || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    let data;
    try {
      data = await readBody(req);
    } catch (error) {
      return reply(res, 400, { error: error instanceof BodyError ? error.message : 'The body could not be read.' });
    }
    const handle = data && typeof data === 'object' && !Array.isArray(data) ? data.handle : undefined;
    if (typeof handle !== 'string' || !HANDLE_RE.test(handle)) return reply(res, 400, { error: 'handle is required and must be your account id from accounts.json.' });

    const auth = authenticate(header(req, 'authorization'), handle, tokens);
    if (!auth.ok) {
      const slot = failLimiter.take(`ip:${ip}`, now());
      if (!slot.ok) return reply(res, 429, { error: 'Too many failed attempts. Try again later.' }, { 'retry-after': String(slot.retryAfterSec) });
      return reply(res, auth.status, { error: auth.error });
    }

    const slot = handleLimiter.take(handle, now());
    if (!slot.ok) return reply(res, 429, { error: 'Too many requests for this handle (limit 10 an hour).' }, { 'retry-after': String(slot.retryAfterSec) });

    const checked = validateVerifiedFile(data, { handle, now: now() });
    if (!checked.ok) return reply(res, 400, { error: 'The totals did not pass validation.', errors: checked.errors });

    const store = githubStore({
      token: env.GITHUB_WRITE_TOKEN,
      repo: env.VERIFIED_REPO || DEFAULT_REPO,
      branch: env.VERIFIED_BRANCH || DATA_BRANCH,
      baseBranch: BASE_BRANCH,
      fetchImpl,
    });
    try {
      const last = await store.lastChange(handle);
      if (last != null && now() - last < UPDATE_GAP_MS) {
        const wait = Math.ceil((last + UPDATE_GAP_MS - now()) / 1000);
        return reply(res, 429, { error: 'Only one update per handle every 6 hours. Once a day is plenty.' }, { 'retry-after': String(wait) });
      }
      const { data: previous, sha } = await store.read(handle);
      const drops = decreaseProblems(previous, data);
      if (drops.length) return reply(res, 422, { error: 'A total dropped by more than 20%.', errors: drops });
      const merged = mergeUpdate(previous && previous.handle === handle ? previous : null, data);
      const final = validateVerifiedFile(merged, { handle, now: now() });
      if (!final.ok) return reply(res, 400, { error: 'The merged file did not pass validation.', errors: final.errors });
      const written = await store.write(handle, merged, sha);
      return reply(res, 200, {
        ok: true,
        handle,
        platforms: data.totals.map((total) => total.platform),
        commit: written.commit,
        message: 'Saved. The site picks it up on the next refresh (within about 30 minutes).',
      });
    } catch (error) {
      // Our own short messages only (a status code); never the token, headers, or GitHub's reply.
      log(`[verified] save failed for ${handle}: ${String(error?.message || 'unknown error').slice(0, 120)}`);
      return reply(res, 502, { error: 'Could not save to the repository right now. Try again later.' });
    }
  };
}

export default createVerifiedHandler();
