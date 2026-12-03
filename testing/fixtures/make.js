// Small, made-up data shared by the integration and end-to-end tests.
// Account ids here are not real creators, so the Instagram sample estimate
// (which names two real accounts) never applies and every number is exact.
const AT = '2026-12-03T10:00:00.000Z';

/** Today's date (UTC), so an uploaded total is never "in the future" whenever the tests run. */
export const today = () => new Date().toISOString().slice(0, 10);

function platform(handle, url, numbers) {
  return {
    handle, url, status: 'available', views: null, likes: null, comments: null, followers: null,
    viewsComplete: true, viewsCounted: null, viewsListed: null, viewsMethod: 'public', viewsNote: null,
    recentLikes: null, recentComments: null, recentNote: null, viewsPerSecond: null,
    observedAt: AT, checkedAt: AT, source: 'fixture', error: null,
    links: [{ handle, url }],
    ...numbers,
  };
}

export const accountsConfig = () => ({
  accounts: [
    {
      id: 'testcreator', handle: 'testcreator', name: 'Test Creator', category: 'creators',
      platforms: { instagram: { handle: 'testcreator' }, youtube: { handle: 'testcreator' }, facebook: { handle: 'testcreator' } },
    },
    { id: 'testquest', handle: 'testquest', name: 'Test Quest', category: 'quests', platforms: { tiktok: { handle: 'testquest' } } },
    { id: 'hidden', handle: 'hidden', name: 'Hidden', category: 'fan', enabled: false, platforms: { tiktok: { handle: 'hidden' } } },
  ],
});

export const snapshot = () => ({
  schemaVersion: 1,
  checkedAt: AT,
  snapshotUpdatedAt: AT,
  feedMode: 'published',
  meaning: 'Fixture.',
  collectors: {},
  warnings: [],
  coverage: { accounts: 2, defaultCohort: 2, withViews: 2, partial: false, complete: true },
  projection: { version: 1, cohort: 'all accounts, all platforms', recorded: 1700000, perSecond: null, anchorAt: AT, basis: null, basisStart: null, basisEnd: null },
  accounts: [
    {
      id: 'testcreator', handle: 'testcreator', name: 'Test Creator', category: 'creators', notes: null,
      platforms: {
        instagram: platform('testcreator', 'https://www.instagram.com/testcreator/', { views: 1000000, likes: 5000, followers: 20000 }),
        youtube: platform('testcreator', 'https://www.youtube.com/@testcreator', { views: 500000, followers: 3000 }),
        facebook: platform('testcreator', 'https://www.facebook.com/testcreator', { followers: 7000 }),
      },
    },
    {
      id: 'testquest', handle: 'testquest', name: 'Test Quest', category: 'quests', notes: null,
      platforms: { tiktok: platform('testquest', 'https://www.tiktok.com/@testquest', { views: 200000, likes: 900, comments: 40, followers: 150 }) },
    },
  ],
  history: [],
  verified: [],
});

/** A file added by pull request on main. */
export const repoVerified = () => ({
  handle: 'testcreator',
  note: 'Fixture totals.',
  totals: [{ platform: 'facebook', views: 4000000, as_of: '2026-11-20', source: 'owner-verified: Meta Business Suite export' }],
});

/** What a creator sends to POST /api/verified. */
export const upload = (overrides = {}) => ({
  handle: 'testcreator',
  totals: [{ platform: 'instagram', views: 9000000, as_of: today(), source: 'owner-verified: Instagram Graph API insights', note: 'Lifetime reel views.' }],
  ...overrides,
});
