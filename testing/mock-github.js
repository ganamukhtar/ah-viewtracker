// A small stand-in for GitHub used by the integration and end-to-end tests.
// It speaks just enough of the contents, commits and refs API for POST /api/verified,
// and serves "raw" files the way raw.githubusercontent.com does for the collector.
// Nothing here is used in production. This folder is not named test/ so that
// `node --test` does not try to run these helpers as tests.
import { createServer } from 'node:http';

export function startMockGitHub({ token, repo = 'ganamukhtar/ah-viewtracker', branches = { main: {} }, now = () => Date.now() } = {}) {
  // state.branches[branch][path] = { text, sha, committedAt }
  const state = { branches: {}, requests: [], writes: [], unauthorized: 0 };
  let counter = 0;
  for (const [branch, files] of Object.entries(branches)) {
    state.branches[branch] = {};
    for (const [filePath, data] of Object.entries(files)) {
      state.branches[branch][filePath] = { text: `${JSON.stringify(data, null, 2)}\n`, sha: `seed-${counter += 1}`, committedAt: null };
    }
  }
  const send = (res, status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://mock');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    state.requests.push({ method: req.method, path: url.pathname, query: url.search, authorization: req.headers.authorization || null });

    // raw.githubusercontent.com/<owner>/<repo>/<branch>/<path> (public, no token)
    if (url.pathname.startsWith(`/raw/${repo}/`)) {
      const [branch, ...rest] = url.pathname.slice(`/raw/${repo}/`.length).split('/');
      const file = state.branches[decodeURIComponent(branch)]?.[rest.map(decodeURIComponent).join('/')];
      if (!file) { res.writeHead(404); res.end('404: Not Found'); return; }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(file.text);
      return;
    }

    const api = `/repos/${repo}`;
    if (!url.pathname.startsWith(api)) return send(res, 404, { message: 'Not Found' });
    if (req.headers.authorization !== `Bearer ${token}`) {
      state.unauthorized += 1;
      return send(res, 401, { message: 'Bad credentials' });
    }
    const rest = url.pathname.slice(api.length);

    if (rest.startsWith('/contents/')) {
      const filePath = decodeURIComponent(rest.slice('/contents/'.length));
      if (req.method === 'GET') {
        const file = state.branches[url.searchParams.get('ref') || 'main']?.[filePath];
        if (!file) return send(res, 404, { message: 'Not Found' });
        return send(res, 200, { sha: file.sha, content: Buffer.from(file.text).toString('base64'), encoding: 'base64' });
      }
      if (req.method === 'PUT') {
        const body = JSON.parse(text);
        const branch = state.branches[body.branch];
        if (!branch) return send(res, 404, { message: `Branch ${body.branch} not found` });
        const existing = branch[filePath];
        if (existing && body.sha !== existing.sha) return send(res, 409, { message: 'sha does not match' });
        if (!existing && body.sha) return send(res, 422, { message: 'sha given for a new file' });
        const sha = `blob-${counter += 1}`;
        const commit = `commit-${counter}`;
        branch[filePath] = { text: Buffer.from(body.content, 'base64').toString('utf8'), sha, committedAt: new Date(now()).toISOString() };
        state.writes.push({ branch: body.branch, path: filePath, message: body.message, data: JSON.parse(branch[filePath].text) });
        return send(res, existing ? 200 : 201, { content: { sha }, commit: { sha: commit, html_url: `https://github.com/${repo}/commit/${commit}` } });
      }
    }
    if (rest === '/commits' && req.method === 'GET') {
      const branch = state.branches[url.searchParams.get('sha') || 'main'];
      if (!branch) return send(res, 404, { message: 'Not Found' });
      const file = branch[url.searchParams.get('path')];
      return send(res, 200, file?.committedAt ? [{ commit: { committer: { date: file.committedAt } } }] : []);
    }
    if (rest.startsWith('/git/ref/heads/') && req.method === 'GET') {
      const name = decodeURIComponent(rest.slice('/git/ref/heads/'.length));
      if (!state.branches[name]) return send(res, 404, { message: 'Not Found' });
      return send(res, 200, { ref: `refs/heads/${name}`, object: { sha: `${name}-tip` } });
    }
    if (rest === '/git/refs' && req.method === 'POST') {
      const body = JSON.parse(text);
      const name = String(body.ref).replace('refs/heads/', '');
      if (state.branches[name]) return send(res, 422, { message: 'Reference already exists' });
      // A new branch starts as a copy of main, but with no upload history of its own.
      state.branches[name] = {};
      state.branchCreatedFrom = body.sha;
      return send(res, 201, { ref: body.ref });
    }
    return send(res, 404, { message: 'Not Found' });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({ origin, state, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

/** A fetch that sends GitHub's two hosts to the mock and refuses every other outside address. */
export function redirectingFetch(origin, realFetch = globalThis.fetch) {
  return (input, init) => {
    const url = String(input?.url || input);
    if (url.startsWith('https://api.github.com/')) return realFetch(origin + url.slice('https://api.github.com'.length), init);
    if (url.startsWith('https://raw.githubusercontent.com/')) return realFetch(`${origin}/raw${url.slice('https://raw.githubusercontent.com'.length)}`, init);
    if (/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return realFetch(input, init);
    return Promise.reject(new Error(`Tests may not call ${new URL(url).host}`));
  };
}
