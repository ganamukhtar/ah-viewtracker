// Preloaded into the server and collector processes by the end-to-end test:
//   node --import ./testing/redirect-github.js server.js
// It points GitHub's hosts at the mock (MOCK_GITHUB_ORIGIN) and blocks every other
// outside address, so an end-to-end run can never touch the real GitHub or a social site.
import { redirectingFetch } from './mock-github.js';

if (!process.env.MOCK_GITHUB_ORIGIN) throw new Error('MOCK_GITHUB_ORIGIN is required');
globalThis.fetch = redirectingFetch(process.env.MOCK_GITHUB_ORIGIN, globalThis.fetch);
