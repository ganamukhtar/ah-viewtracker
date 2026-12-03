import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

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

test('local server: dotfiles and node_modules are never served', async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { PATH: process.env.PATH, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => { if (String(chunk).includes('listening')) resolve(); });
    child.once('exit', (code) => reject(new Error(`server exited (${code})`)));
    setTimeout(() => reject(new Error('server did not start')), 10000).unref();
  });
  const status = async (pathname) => (await fetch(`http://127.0.0.1:${port}${pathname}`)).status;
  // .gitignore, .env.example and .github are in the repo; a real .env sits next to them on a dev machine.
  for (const hidden of ['/.gitignore', '/.env.example', '/.env', '/.github/workflows/refresh.yml', '/.git/config', '/node_modules/undici/package.json', '/lib/../.gitignore', '/%2egitignore']) {
    assert.equal(await status(hidden), 404, hidden);
  }
  assert.equal(await status('/'), 200);
  assert.equal(await status('/lib/labels.js'), 200);
});
