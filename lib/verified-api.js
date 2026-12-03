/**
 * POST /api/verified: creators send their own owner-verified totals.
 *
 * - Auth: Authorization: Bearer <creator token>. Only SHA-256 hashes of tokens are
 *   stored, in VERIFIED_TOKENS_JSON = {"<handle>": "<sha256 hex>"}. A token can
 *   write only its own handle. Compare is timing-safe.
 * - Body: the same JSON as data/verified/<handle>.json, checked by validateVerifiedFile.
 *   Platforms sent replace those entries; platforms not sent are kept.
 * - Guards: at most 10 requests an hour per handle (per server instance), at most one
 *   accepted update per handle every 6 hours (read from the file's GitHub history, so it
 *   holds across instances), and a drop of more than 20% needs a new per-platform note.
 * - Storage: a commit to data/verified/<handle>.json on main through the GitHub contents
 *   API (GITHUB_WRITE_TOKEN), so every update is a visible commit. The 30-minute refresh
 *   picks it up.
 */
import crypto from 'node:crypto';
import { validateVerifiedFile } from './verified.js';

export const MAX_BODY_BYTES = 10_000;
export const UPDATE_GAP_MS = 6 * 60 * 60 * 1000;
export const MAX_DROP = 0.2;
const HOUR_MS = 60 * 60 * 1000;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function newToken() {
  return `ahv_${crypto.randomBytes(32).toString('base64url')}`;
}

/** Parse VERIFIED_TOKENS_JSON. Bad entries are dropped; a broken value means "no tokens". */
export function parseTokens(text) {
  if (!text) return new Map();
  let data;
  try { data = JSON.parse(text); } catch { return new Map(); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return new Map();
  const tokens = new Map();
  for (const [handle, hash] of Object.entries(data)) {
    if (HANDLE_RE.test(handle) && typeof hash === 'string' && HASH_RE.test(hash.toLowerCase())) tokens.set(handle, hash.toLowerCase());
  }
  return tokens;
}

function sameHash(a, b) {
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/**
 * Check a bearer token against the handle in the body.
 * Returns { ok: true } or { ok: false, status, error }.
 */
export function authenticate(authorization, handle, tokens) {
  const match = typeof authorization === 'string' ? authorization.match(/^Bearer\s+(\S{20,200})$/) : null;
  if (!match) return { ok: false, status: 401, error: 'Missing or malformed Authorization: Bearer <token> header.' };
  const presented = hashToken(match[1]);
  let ownsHandle = false;
  let ownsOther = false;
  for (const [name, hash] of tokens) {
    const hit = sameHash(presented, hash);
    if (name === handle) ownsHandle = hit;
    else if (hit) ownsOther = true;
  }
  if (ownsHandle) return { ok: true };
  if (ownsOther) return { ok: false, status: 403, error: 'This token can only send totals for its own handle.' };
  return { ok: false, status: 401, error: 'Token not recognized.' };
}

/** Sliding-window limiter kept in memory (per server instance). */
export function createRateLimiter({ limit, windowMs = HOUR_MS }) {
  const hits = new Map();
  return {
    take(key, now = Date.now()) {
      const recent = (hits.get(key) || []).filter((at) => now - at < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { ok: false, retryAfterSec: Math.ceil((recent[0] + windowMs - now) / 1000) };
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) hits.delete(hits.keys().next().value);
      return { ok: true };
    },
  };
}

/** Platforms sent replace the stored ones; others are kept. A new top-level note replaces the old one. */
export function mergeUpdate(previous, incoming) {
  if (!previous) return incoming;
  const sent = new Set(incoming.totals.map((total) => total.platform));
  const kept = (previous.totals || []).filter((total) => !sent.has(total.platform));
  const merged = { handle: incoming.handle };
  const note = incoming.note ?? previous.note;
  if (note != null) merged.note = note;
  merged.totals = [...kept, ...incoming.totals];
  return merged;
}

/** A drop of more than 20% from the stored number needs a per-platform note that is new. */
export function decreaseProblems(previous, incoming) {
  const problems = [];
  for (const total of incoming.totals) {
    const before = (previous?.totals || []).find((item) => item.platform === total.platform);
    if (!before || typeof before.views !== 'number' || before.views <= 0) continue;
    if (total.views >= before.views * (1 - MAX_DROP)) continue;
    const explained = typeof total.note === 'string' && total.note.trim() && total.note.trim() !== (before.note || '').trim();
    if (!explained) {
      problems.push(`${total.platform}: ${total.views} is more than 20% below the last total (${before.views}). If that is right, add a note to this entry saying why (for example a shorter date range).`);
    }
  }
  return problems;
}

/** Thin GitHub contents API client. `fetchImpl` is injectable for tests. */
export function githubStore({ token, repo, branch = 'main', fetchImpl = fetch }) {
  const base = `https://api.github.com/repos/${repo}`;
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'ah-viewtracker-verified-api',
  };
  const filePath = (handle) => `data/verified/${handle}.json`;
  return {
    async read(handle) {
      const res = await fetchImpl(`${base}/contents/${filePath(handle)}?ref=${encodeURIComponent(branch)}`, { headers });
      if (res.status === 404) return { data: null, sha: null };
      if (!res.ok) throw new Error(`GitHub read failed (${res.status}).`);
      const body = await res.json();
      let data = null;
      try { data = JSON.parse(Buffer.from(body.content || '', 'base64').toString('utf8')); } catch { data = null; }
      return { data, sha: body.sha || null };
    },
    async lastChange(handle) {
      const res = await fetchImpl(`${base}/commits?path=${encodeURIComponent(filePath(handle))}&sha=${encodeURIComponent(branch)}&per_page=1`, { headers });
      if (!res.ok) throw new Error(`GitHub history read failed (${res.status}).`);
      const list = await res.json();
      const date = list?.[0]?.commit?.committer?.date;
      return date ? Date.parse(date) : null;
    },
    async write(handle, data, sha) {
      const body = {
        message: `Verified totals for ${handle} (sent by the creator through /api/verified)`,
        content: Buffer.from(`${JSON.stringify(data, null, 2)}\n`).toString('base64'),
        branch,
      };
      if (sha) body.sha = sha;
      const res = await fetchImpl(`${base}/contents/${filePath(handle)}`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`GitHub write failed (${res.status}).`);
      const out = await res.json();
      return { commit: out?.commit?.html_url || null, sha: out?.commit?.sha || null };
    },
  };
}

export { HANDLE_RE };
