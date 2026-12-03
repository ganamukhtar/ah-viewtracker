/**
 * Owner-verified totals.
 *
 * An account owner can add data/verified/<handle>.json with lifetime view totals
 * they read from their own analytics (Meta Business Suite, YouTube Studio, TikTok
 * Studio). When a file is present, its number replaces the public reading or the
 * estimate for that platform and is labeled "Verified by owner" with its date.
 *
 * Only public reach numbers are allowed. Unknown fields are rejected, so a file
 * cannot carry account IDs, tokens, revenue, or anything else by accident.
 * See data/verified/_template.json and the README section "Add your verified totals".
 */
import { PLATFORM_ORDER } from './platforms.js';

const FILE_KEYS = new Set(['handle', 'totals', 'note']);
const TOTAL_KEYS = new Set(['platform', 'views', 'as_of', 'source', 'proof', 'note']);
const DAY_MS = 24 * 60 * 60 * 1000;

function validDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return null;
  return ms;
}

function shortText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

/**
 * Check one owner file. Returns { ok, errors, value }.
 * `handle` is the file name without .json; it must match the file's own handle.
 * `accountIds`, when given, is the set of ids in accounts.json.
 */
export function validateVerifiedFile(data, { handle, accountIds, now = Date.now() } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: ['The file must be a JSON object.'], value: null };
  }
  for (const key of Object.keys(data)) {
    if (!FILE_KEYS.has(key)) errors.push(`Unknown field "${key}". Only handle, totals, and note are allowed.`);
  }
  if (!shortText(data.handle, 100)) errors.push('handle is required.');
  else {
    if (handle != null && data.handle !== handle) errors.push(`handle "${data.handle}" must match the file name "${handle}.json".`);
    if (accountIds && !accountIds.has(data.handle)) errors.push(`handle "${data.handle}" is not an account id in accounts.json.`);
  }
  if (data.note != null && !shortText(data.note, 300)) errors.push('note must be text under 300 characters.');
  if (!Array.isArray(data.totals) || !data.totals.length) errors.push('totals must be a non-empty list.');
  const seen = new Set();
  for (const [index, total] of (Array.isArray(data.totals) ? data.totals : []).entries()) {
    const where = `totals[${index}]`;
    if (!total || typeof total !== 'object' || Array.isArray(total)) {
      errors.push(`${where} must be an object.`);
      continue;
    }
    for (const key of Object.keys(total)) {
      if (!TOTAL_KEYS.has(key)) errors.push(`${where}: unknown field "${key}". Only platform, views, as_of, source, proof, and note are allowed.`);
    }
    if (!PLATFORM_ORDER.includes(total.platform)) errors.push(`${where}: platform must be one of ${PLATFORM_ORDER.join(', ')}.`);
    else if (seen.has(total.platform)) errors.push(`${where}: ${total.platform} is listed twice.`);
    else seen.add(total.platform);
    if (!Number.isSafeInteger(total.views) || total.views < 0) errors.push(`${where}: views must be a whole number, 0 or more.`);
    const asOf = validDate(total.as_of);
    if (asOf == null) errors.push(`${where}: as_of must be a date like 2026-12-03.`);
    else if (asOf > now + DAY_MS) errors.push(`${where}: as_of ${total.as_of} is in the future.`);
    if (!shortText(total.source, 200)) errors.push(`${where}: source is required (for example "owner-verified: YouTube Studio export").`);
    if (total.proof != null && !(typeof total.proof === 'string' && /^https:\/\/\S+$/.test(total.proof) && total.proof.length <= 500)) {
      errors.push(`${where}: proof must be an https link.`);
    }
    if (total.note != null && !shortText(total.note, 300)) errors.push(`${where}: note must be text under 300 characters.`);
  }
  return errors.length ? { ok: false, errors, value: null } : { ok: true, errors: [], value: data };
}

/** Owner files stored in the snapshot by the collector, or none. */
export function snapshotVerified(snapshot) {
  return Array.isArray(snapshot?.verified) ? snapshot.verified : [];
}

/** Read every data/verified/*.json (files starting with "_" are templates). Invalid files are skipped and reported. */
export async function loadVerifiedFiles(dir, options = {}) {
  const { readdir, readFile } = await import('node:fs/promises');
  const path = await import('node:path');
  let names = [];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return { files: [], problems: [], missing: true };
    throw error;
  }
  const files = [];
  const problems = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || name.startsWith('_')) continue;
    const handle = name.slice(0, -'.json'.length);
    let data;
    try {
      data = JSON.parse(await readFile(path.join(dir, name), 'utf8'));
    } catch (error) {
      problems.push({ file: name, errors: [`Not valid JSON: ${error.message}`] });
      continue;
    }
    const checked = validateVerifiedFile(data, { ...options, handle });
    if (checked.ok) files.push(checked.value);
    else problems.push({ file: name, errors: checked.errors });
  }
  return { files, problems, missing: false };
}

/**
 * Totals creators sent through POST /api/verified. They are commits on the `verified-data`
 * branch (not main, so an upload does not cost a Vercel deploy), read here from the public
 * raw file host. Nothing secret is sent. Returns:
 *   files   valid uploads
 *   unknown ids whose read failed (network or server error), so the caller can keep the last good entry
 *   problems uploads that did not pass validation (skipped)
 */
export async function loadUploadedVerified(ids, {
  repo = 'ganamukhtar/ah-viewtracker', branch = 'verified-data', fetchImpl = fetch, accountIds, now = Date.now(), timeoutMs = 8000, concurrency = 6,
} = {}) {
  const files = [];
  const unknown = [];
  const problems = [];
  const queue = [...new Set(ids)].filter((id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id));
  async function one(id) {
    const url = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/data/verified/${encodeURIComponent(id)}.json`;
    let res;
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'ah-viewtracker-collector' } });
    } catch {
      unknown.push(id);
      return;
    }
    if (res.status === 404) return; // no upload for this account (or the branch does not exist yet)
    if (!res.ok) { unknown.push(id); return; }
    let data;
    try { data = JSON.parse(await res.text()); } catch { problems.push({ file: `${id}.json`, errors: ['Not valid JSON.'] }); return; }
    const checked = validateVerifiedFile(data, { handle: id, accountIds, now });
    if (checked.ok) files.push(checked.value);
    else problems.push({ file: `${id}.json`, errors: checked.errors });
  }
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, async () => {
    while (queue.length) await one(queue.shift());
  });
  await Promise.all(workers);
  files.sort((a, b) => a.handle.localeCompare(b.handle));
  return { files, unknown, problems };
}

/**
 * Join the files on main (added by pull request) with creator uploads. Per account and
 * platform the entry with the later as_of wins; on the same date the upload wins.
 */
export function mergeVerifiedSources(repoFiles = [], uploadedFiles = []) {
  const byHandle = new Map(repoFiles.map((file) => [file.handle, file]));
  for (const upload of uploadedFiles) {
    const local = byHandle.get(upload.handle);
    if (!local) { byHandle.set(upload.handle, upload); continue; }
    const totals = new Map(local.totals.map((total) => [total.platform, total]));
    for (const total of upload.totals) {
      const other = totals.get(total.platform);
      if (!other || String(total.as_of) >= String(other.as_of)) totals.set(total.platform, total);
    }
    const merged = { handle: upload.handle };
    const note = upload.note ?? local.note;
    if (note != null) merged.note = note;
    merged.totals = [...totals.values()];
    byHandle.set(upload.handle, merged);
  }
  return [...byHandle.values()].sort((a, b) => a.handle.localeCompare(b.handle));
}

function verifiedNote(total) {
  return `Verified by owner as of ${total.as_of}. Source: ${total.source}.${total.note ? ` ${total.note}` : ''}`;
}

/**
 * Put owner-verified view totals into a snapshot. Verified numbers replace the
 * public reading (and any estimate) for that platform only; followers, likes, and
 * comments stay as read. History points get the same number so the live pace is
 * not distorted. Safe to call twice.
 */
export function withVerifiedTotals(snapshot, files) {
  if (!snapshot || !Array.isArray(snapshot.accounts) || !Array.isArray(files) || !files.length) return snapshot;
  const byHandle = new Map(files.map((file) => [file.handle, file]));
  const applied = new Map();
  let delta = 0;
  const accounts = snapshot.accounts.map((account) => {
    const file = byHandle.get(account.id);
    if (!file) return account;
    const platforms = { ...account.platforms };
    for (const total of file.totals) {
      const current = platforms[total.platform] || { handle: null, url: null, status: 'unavailable', views: null };
      // A live, owner-connected count is newer and exact, so it wins over a typed-in total.
      if (current.viewsMethod === 'owner_connected_insights' && current.viewsComplete === true) continue;
      delta += total.views - (typeof current.views === 'number' ? current.views : 0);
      let publicViews = current.views ?? null;
      if (current.viewsVerified === true) publicViews = current.viewsPublic ?? null;
      else if (current.viewsEstimated === true) publicViews = current.viewsSample ?? null;
      const next = { ...current };
      delete next.viewsSample;
      delete next.viewsSampleCount;
      delete next.viewsEstimated;
      platforms[total.platform] = {
        ...next,
        views: total.views,
        viewsPublic: publicViews,
        viewsVerified: true,
        viewsAsOf: total.as_of,
        viewsSource: total.source,
        viewsProof: total.proof || null,
        viewsMethod: 'owner_verified',
        viewsNote: verifiedNote(total),
      };
      applied.set(`${account.id}:${total.platform}`, total.views);
    }
    return { ...account, platforms };
  });
  if (!applied.size) return snapshot;
  const history = Array.isArray(snapshot.history)
    ? snapshot.history.map((point) => {
      if (!point?.accounts) return point;
      const rows = { ...point.accounts };
      for (const [key, views] of applied) {
        const cut = key.lastIndexOf(':');
        const id = key.slice(0, cut);
        const platform = key.slice(cut + 1);
        const row = rows[id] || {};
        rows[id] = { ...row, [platform]: { ...row[platform], views } };
      }
      return { ...point, accounts: rows };
    })
    : snapshot.history;
  const projection = snapshot.projection && typeof snapshot.projection.recorded === 'number'
    ? { ...snapshot.projection, recorded: snapshot.projection.recorded + delta }
    : snapshot.projection;
  return { ...snapshot, accounts, history, projection };
}
