# Aggregated views

A standalone America House viewership page. It totals recorded views across the movement’s TikTok, Instagram, YouTube, X, and Facebook accounts, in the same visual system as the public counter on [america.co/quests](https://america.co/quests): navy field, gold title, green live dot, cream figure.

The page is static HTML and vanilla ES modules, plus a small Node collector, so it can later move into the america.co site at a path like `/views`.

Creator accounts are in the data and are included in the home total. Category and platform both start on All. A platform that has not been read is left blank. It is never stored or added as zero.

## Run locally

```bash
npm install
npm start
```

Open [http://127.0.0.1:8741](http://127.0.0.1:8741). The dev server uses port 8741 so it does not collide with other apps.

```bash
npm test
TIKTOK_PUBLIC=1 npm run collect
```

`npm test` checks the counting rules. `npm run collect` refreshes `data/snapshot.json`. Copy `.env.example` to `.env` to turn collectors on; the file is gitignored.

## What the page does

The home hero is every account on every platform. Category and platform both start on All, so Creators are included and the hero totals cover every account. The gold title stays “The movement’s total viewership.” Under the red view total are followers, likes, and comments for the same accounts. A metric with no reading is left blank.

The view total is a whole number. On the first load in a browser session, the red total and the follower, like, and comment tiles count up from zero to the live value with an ease-out over about 2.25 seconds, then the view total steps up once a second as estimated views accumulate. That count-up lands on the live projected value. Moving between the home page and accounts shows the live value immediately. Reduced motion shows the live total immediately. After the opening count-up, the count never steps down. A higher snapshot eases in. Followers, likes, and comments then show the latest recorded totals for the current filter.

The hero links to [Start your own quest](https://america.co/quests). Platform chips are TikTok, Instagram, YouTube, X, and Facebook.

**See all accounts** opens [/accounts](/accounts), a separate page with a compact total. Category and platform chips are multi-select. All is exclusive: choosing All clears the others, choosing a specific chip clears All, choosing a selected chip again turns it off, and an empty selection falls back to All. The default chips are All and All. Search still matches the name and the handle.

## Seed snapshot

`data/snapshot.json` was collected at `2026-11-22T00:58:52.371Z` with `TIKTOK_PUBLIC=1` and no API keys. Every number in it was read from a public TikTok profile or TikTok’s public embed. Nothing was filled in by hand.

**TikTok returned real data for every configured TikTok account. YouTube, Instagram, and X are Not connected** until their keys are set.

In that seed, the quests-and-fan total was **11,007 views**. Five of the 24 accounts in that cohort have a view report:

| Account | Views | How it was read |
| --- | ---: | --- |
| Quest for World Peace | 6,335 | All 7 public videos |
| America House DC | 4,516 | 10 of 39 videos, partial |
| America Clipping | 124 | The 1 public video |
| Brandon Conceicao Podcast | 32 | 10 of 23 videos, partial |
| Brandon Debates | 0 | Public profile lists no videos |

Partial means TikTok’s embed did not return every video on the profile, so the play sum is real and incomplete. It is included in the total and labeled. Followers and likes on those profiles are the profile totals, not a sample. America House DC, for example, was 113 followers and 910 likes.

Creator accounts were read in the same pass and are included in the hero by default. Public examples: @ganadelrey about 1,151,076 plays, 3,000,000 likes, and 13,400 followers; @robnelsonlive 398,218 plays and 180,100 likes; @talktometaylor 58,000 likes and 1,889 followers; @evolutionarybrandon 19,516 plays. Those play totals are the public embed’s list, so several are partial.

Each TikTok platform also stores a `viewsPerSecond` pace from post age and play count. The view total uses that pace until a later snapshot shows a measured gain, and only displays whole views.

## Environment variables

Collectors run only when their variables are present. A missing key does not zero out the last good reading.

| Variable | Unlocks |
| --- | --- |
| `YOUTUBE_API_KEY` | YouTube Data API v3 `channels.list` statistics: lifetime views and subscribers. Also reads likes and comments on the latest public videos. Those recent sums are shown on the account and are **not** added to the likes or comments columns. Set `YOUTUBE_RECENT_ENGAGEMENT=0` to skip them. |
| `IG_BUSINESS_ACCOUNT_ID` and `IG_ACCESS_TOKEN` | Instagram Graph API Business Discovery. Both are required. Followers are recorded whenever the call succeeds. View, like, and comment sums are recorded only when every media item was returned with that field. |
| `X_BEARER_TOKEN` | X API v2. Followers come from user `public_metrics`. Like, reply, and impression sums are recorded only when the timeline is fully read and every post includes the field. `impression_count` often needs a higher X API access level; followers are still saved without it. |
| `TIKTOK_PUBLIC=1` | Public TikTok profile (followers, lifetime likes, video count) and the public embed (play counts). There is no free official API for third-party TikTok accounts. |
| `APIFY_TOKEN` | Optional TikTok path. Default actor is `clockworks/tiktok-scraper`. Override with `APIFY_TIKTOK_ACTOR` (`owner/name`). If the actor fails and `TIKTOK_PUBLIC=1`, the public reader still runs. An incomplete video list does not replace a better reading, and a failure does not wipe older numbers. |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob store for snapshots. Required for a Vercel cron run to keep what it collects. Without it, production keeps serving the committed `data/snapshot.json`. |
| `CRON_SECRET` | If set, `POST` or `GET /api/collect` requires `Authorization: Bearer <CRON_SECRET>` or `x-cron-secret`. Vercel Cron sends the bearer token when this variable exists. Set it before the collector URL is public. |
| `COLLECT_DELAY_MS` | Pause between platform calls. Default 200. |

YouTube handles can take an optional `id` (channel id) beside `handle`. The known channel id for `@americahousedc` is already in `accounts.json`. X handles keep the casing of the real username. `@questforquest` on X is an unrelated person and is not configured.

## Deploy on Vercel (free Hobby plan)

The site is the GitHub repo [ganamukhtar/ah-viewtracker](https://github.com/ganamukhtar/ah-viewtracker): static HTML plus two Node functions. There is no build step. The committed `data/snapshot.json` already has real TikTok numbers, so the first deploy works with no keys.

1. In Vercel, choose **Add New… → Project** and import `ganamukhtar/ah-viewtracker`.
2. Framework preset: **Other**.
3. Root directory: the repository root (leave it as `./`).
4. Build command: leave empty. Output directory: leave empty. Install command can stay `npm install` (it installs `@vercel/blob` for when a Blob token is set).
5. Environment variables, all optional on the first deploy:

   | Name | Value |
   | --- | --- |
   | `YOUTUBE_API_KEY` | YouTube Data API v3 key |
   | `IG_BUSINESS_ACCOUNT_ID` | Instagram business account id |
   | `IG_ACCESS_TOKEN` | Token that can call Business Discovery on that account |
   | `X_BEARER_TOKEN` | X API v2 app bearer token |
   | `TIKTOK_PUBLIC` | `1` to keep reading public TikTok profiles |
   | `BLOB_READ_WRITE_TOKEN` | Vercel Blob read/write token, so the daily cron can store new snapshots |
   | `CRON_SECRET` | Any long random string. Vercel sends it as `Authorization: Bearer …` on the cron request |

6. Deploy.

`vercel.json` schedules `/api/collect` once a day at 13:00 UTC (`0 13 * * *`). That is the Hobby plan limit, so the first deploy is not rejected for the cron expression. On a Pro plan, change that schedule to `*/30 * * * *` (every 30 minutes) or `17 * * * *` (hourly) and redeploy. Hobby function runs are also short, so a full collection of every platform can be cut off; each account is merged onto the last good reading, and a failed call does not write zeros. You can refresh `data/snapshot.json` locally with `TIKTOK_PUBLIC=1 npm run collect` and push that file instead.

`/api/views-feed` serves the Blob snapshot when `BLOB_READ_WRITE_TOKEN` is set and a blob exists. Otherwise it serves the committed `data/snapshot.json`. Without the Blob token, the daily cron runs and then discards what it collected.

## Moving this into america.co

Keep the vanilla page. A typical mount is `america.co/views`:

- `index.html`, `accounts.html`, `views.js`, `styles/`, `favicon.svg`, `accounts.json`, `data/snapshot.json`
- `api/views-feed.js` and `api/collect.js`, with `lib/` and `collector/` available to those functions
- the cron entry and the environment variables above

Do not point this page at `/api/movement-feed`. That feed is a different rollup (GIPHY and websites). This one is account-level and uses `/api/views-feed`.

Edit accounts in `accounts.json`. Each entry has `id`, `handle`, `name`, `category` (`quests`, `fan`, or `creators`), and `platforms`. A platform object is `{ "handle": "...", "id": "optional" }`. Omit a platform that should not be tracked. Add `"enabled": false` to keep an account listed without collecting or counting it (the optional "Clayton Cuteri language channels" entry starts that way; set it to `true` to include it). Instagram handles that are not confirmed on america.co are omitted on purpose; add them when they are confirmed.

## Add your verified totals

Public pages often show only part of an account's views (Instagram shows a few recent reels, Facebook shows none). An account owner can add the lifetime number from their own analytics, and the page will use it for that platform, labeled "Verified by owner" with its date.

1. Copy `data/verified/_template.json` to `data/verified/<id>.json`, where `<id>` is your account's `id` in `accounts.json`.
2. Fill in one entry per platform:
   - `platform`: `tiktok`, `instagram`, `youtube`, `x`, or `facebook`
   - `views`: a whole number
   - `as_of`: the date you read it, like `2026-12-03` (no future dates)
   - `source`: where it came from, like `owner-verified: YouTube Studio export`
   - `proof` (optional): an https link to a public screenshot or report
   - `note` (optional): what the number covers, for example a date range
3. Open a pull request. `npm test` checks every file in `data/verified/`.

Only public reach numbers belong here. Any other field (account IDs, tokens, revenue, income) makes the test fail, so private data cannot slip in. Files starting with `_` are templates and are ignored. Update the file whenever you have a newer number, or let your Claude send it for you (see "For creators: add your verified views" below).

How it is used: each collect copies the files, plus any totals creators sent through the API (the `verified-data` branch), into the snapshot (`verified`), and the feed applies them. A verified number replaces the public reading and any estimate for that platform only; followers, likes, and comments still come from the public read. The home page splits the total into counted, owner-verified, and estimated views, and lists stale sources (a failed read that is showing the last good numbers).

## For creators: add your verified views

Public pages show only part of your views. You can give the tracker your real lifetime totals from your own analytics in three ways. All three end up as the same file, `data/verified/<your id>.json` (your id is your account's `id` in `accounts.json`), and every change is a visible commit. Files added by pull request are on `main`; totals sent through the API are on the `verified-data` branch. Whatever you send is public (the numbers, your notes, and any proof link), so put nothing private in it.

### (a) The manual way

- Send Gana your numbers (platform, total views, the date you read them, and which app or screen they came from), or
- copy `data/verified/_template.json`, fill it in as described in "Add your verified totals" above, and open a pull request.

### (b) Turn Insights screenshots into the file with Claude

Take screenshots of your totals, attach them to a Claude chat, and paste this prompt:

```text
I'm submitting my verified view totals to the America House view tracker. Look at my attached screenshots from Instagram Insights / Meta Business Suite / YouTube Studio / TikTok Analytics and create a JSON file in exactly this format (one entry per platform you can read; skip any you can't): { "handle": "<my account handle>", "note": "Owner-verified totals", "totals": [ { "platform": "instagram | facebook | youtube | tiktok", "views": <whole number, no commas>, "as_of": "<YYYY-MM-DD>", "source": "owner-verified: <app and screen name>", "note": "<the date range the number covers>" } ] } Rules: only use numbers you can actually read in my screenshots, never estimate; views only (no followers, revenue or account IDs); if a screenshot shows a limited date range, say so in the note. Give me the JSON and nothing else.
```

Check the numbers against your screenshots, then send the JSON to Gana or open a pull request with it. Set `handle` to your id from `accounts.json`.

### (c) The automatic way: your Claude sends your totals every day

Ask Gana for your personal upload token (see (d)). It only works for your own handle. Keep it like a password:

- Store it in your computer's keychain or password manager, or in an environment variable such as `AH_VIEWTRACKER_TOKEN` that is set outside any project folder.
- Never put it in a chat, a prompt, a scheduled task's instructions, a screenshot, a URL, the JSON you send, or any file inside a git repo. That includes `.env` files and shell profiles (`.zshrc`, dotfiles) that you commit or sync. This repo is public, and so is everything uploaded to it.
- It goes in one place only when used: the `Authorization` header of the request to `https://ah-viewtracker.vercel.app/api/verified`. Never send it to any other address.
- If it may have leaked, tell Gana. She replaces it in a minute, and the old one stops working.

Then give this prompt to your Claude (Claude Code, or Cowork with a scheduled task set to run once a day):

```text
Once a day, send my owner-verified view totals to the America House view tracker.

1. Read my lifetime view totals ONLY from my own official analytics: the Instagram/Facebook Graph API insights or a Meta Business Suite export, the YouTube Analytics API or a YouTube Studio export, and TikTok's official analytics or export. Never scrape websites, never estimate, never round up, and never use third-party "stats" sites. If you can't read a platform's number from an official source, leave that platform out.
2. Build this JSON (views only; no followers, revenue, account IDs or tokens):
   {"handle": "<my id in accounts.json>",
    "totals": [{"platform": "instagram|facebook|youtube|tiktok|x", "views": <whole number>, "as_of": "<today, YYYY-MM-DD>", "source": "owner-verified: <API or export name>", "note": "<what the number covers, e.g. the date range>"}]}
3. POST it to https://ah-viewtracker.vercel.app/api/verified with the header "Authorization: Bearer $AH_VIEWTRACKER_TOKEN". Read the token from the environment variable or my keychain. Never print, log, save or show the token, never put it in a file, a URL, the JSON body or a command's output, and never send it to any address other than https://ah-viewtracker.vercel.app. If the token is missing, stop and tell me; do not ask me to paste it into this chat.
4. If the reply is 200, tell me the totals sent and the commit link. If it is 429, it is too soon since the last update; do nothing. If it is 422, a total dropped more than 20%: show me the old and new numbers and wait for me; if the drop is real, resend with a note saying why. For any other error, show me the error message and stop.
```

The same call with `curl` (the token is read from an environment variable, not typed into the command):

```bash
curl -sS -X POST https://ah-viewtracker.vercel.app/api/verified \
  -H "Authorization: Bearer $AH_VIEWTRACKER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"handle":"your_id","totals":[{"platform":"youtube","views":18900000,"as_of":"2026-12-03","source":"owner-verified: YouTube Analytics API","note":"Lifetime channel views"}]}'
```

How the API behaves:

- The body is the same format as the files and is checked by the same rules: unknown fields are rejected, no future dates, `source` is required, `views` is a whole number 0 or more, and only the listed platforms are allowed.
- Platforms you send replace those entries; platforms you leave out stay as they were. A top-level `note`, if sent, replaces the old one.
- At most one accepted update per handle every 6 hours (once a day is plenty), and at most 10 requests an hour per handle.
- If a total is more than 20% lower than the last one, it is refused (422) unless that entry has a new `note` explaining why. This catches typos like a missing zero.
- Replies: `200` saved (with the commit link), `400` validation errors, `401` missing or wrong token, `403` token belongs to a different handle, `422` drop guard, `429` too soon or too many requests, `503` not set up yet.
- Accepted totals are saved as a commit on the `verified-data` branch. The site picks them up on the next refresh (within about 30 minutes). Per platform, the entry with the later `as_of` date is used if a file on `main` also has one.
- The body can be at most 10 KB.

### (d) For Gana: create a token and add a creator

1. Make sure the creator's account is in `accounts.json` (its `id` is their handle for uploads).
2. Run `node scripts/new-creator-token.js <id>`. It prints the token once and the line to add to `VERIFIED_TOKENS_JSON`. The token is never stored anywhere; only its SHA-256 hash is.
3. In Vercel → Project → Settings → Environment Variables, edit `VERIFIED_TOKENS_JSON` (Production) and add the line, keeping the other entries, for example `{"claytoncuteri":"<hash>","brandon_conceicao":"<hash>"}`. Redeploy so the new value is used.
4. Send the token to the creator privately (not in a group chat or email thread you share with others), then clear it from your terminal. Never put a token, or `VERIFIED_TOKENS_JSON`, in this repo, an issue or a pull request.
5. To revoke a token, remove or replace that creator's entry and redeploy.
6. To correct or undo an upload, edit or revert the file on the `verified-data` branch (GitHub → branch `verified-data` → `data/verified/<id>.json`).

One-time setup (two environment variables in Vercel, Production):

| Name | Value |
| --- | --- |
| `VERIFIED_TOKENS_JSON` | `{"<id>": "<sha256 hash>", ...}` from the script above |
| `GITHUB_WRITE_TOKEN` | A fine-grained GitHub personal access token: Resource owner `ganamukhtar`, Repository access "Only select repositories" → `ah-viewtracker`, Permissions → Repository → **Contents: Read and write** (nothing else). Set an expiry and renew it before it ends. Mark it **Sensitive** in Vercel. |

Until both are set, `/api/verified` answers 503 and nothing else changes.

Uploads do not use up Vercel deploys. Each accepted upload is a commit to the `verified-data` branch, not `main`, and `vercel.json` turns deployments off for that branch (`git.deploymentEnabled`). The API creates the branch from `main` on the first upload. The refresh job reads the branch and puts the totals in `data/snapshot.json`, so the site changes with the refresh's own deploy. Why not `main`: every commit there is a deploy, the refresh already uses about 48 of the Hobby plan's 100 a day, and a build skipped with an "ignored build step" still counts toward that limit. After the first upload, check Vercel → Deployments once to confirm no deployment appeared for `verified-data`.

## Tests & CI

`npm test` runs all three levels; each also runs alone. Nothing in them calls a real outside service.

- `npm run test:unit`: one function at a time (`test/*.test.js`): counting rules, validation, tokens, limits.
- `npm run test:integration`: parts handing data to each other (`test/integration/`): the upload handler against a mock GitHub, the collector reading the upload, the feed math and the page labels; the refresh code on fixtures.
- `npm run test:e2e`: a creator's journey (`test/e2e/`): the real server and the real collector run as separate processes against a mock GitHub. Pages load, a token upload is saved, the refresh publishes it, and the site shows the new total and its "verified by owner" labels. It does not open a browser; it runs the same `lib/` functions the page runs.

`.github/workflows/ci.yml` runs these on every pull request and every push to `main`, plus a secret scan (gitleaks) and `npm audit --audit-level=high`. Actions are pinned by commit SHA and the jobs have read-only permissions. The mock GitHub and the fixtures are in `testing/`.

## Counting rules

- Missing, failed, and unconfigured readings are `null`. Sums skip `null`. They do not become zero.
- An observed zero stays zero. Brandon Debates currently has a public profile with no videos, so its view count is 0.
- A failed collect keeps the previous numbers and marks that platform stale. Stale platforms are listed under the total and tagged on the accounts page with the date of the last good reading.
- Owner-verified totals (see above) take the place of the public reading or estimate for that platform and are counted separately from estimates.
- A successful collect that leaves a field empty keeps the previous number for that field.
- TikTok embed play counts are marked partial when fewer videos come back than the profile lists.
- YouTube’s recent-video likes and comments are not lifetime totals and are not added to those columns.
- On load, the hero and the follower, like, and comment tiles count up from zero over about 2.25 seconds and land on the live value. Reduced motion skips that count-up. After it, the on-screen total never moves down. A higher snapshot eases in over about a second. A lower one is kept as the floor and the pace continues from there.

## Automatic refresh (no paid keys)

`.github/workflows/refresh.yml` runs every 30 minutes on GitHub Actions. It installs `yt-dlp`, runs `node collector/run.js`, and commits `data/snapshot.json` to `main`, which makes Vercel redeploy (about 48 deploys a day, under the Hobby limit of 100). Run it by hand from the repo's **Actions → Refresh numbers → Run workflow**.

What is read without keys:

| Platform | Source | Numbers |
| --- | --- | --- |
| TikTok | public profile + every public video via `yt-dlp` | followers, likes, comments, total plays |
| YouTube | public channel page | lifetime channel views, subscribers |
| Instagram | public profile preview | followers |
| X | public profile via api.fxtwitter.com | followers |

A failed read keeps the last good number and is never stored as zero. Optional repo secrets `YOUTUBE_API_KEY`, `X_BEARER_TOKEN`, `IG_BUSINESS_ACCOUNT_ID`, `IG_ACCESS_TOKEN` switch a platform to its official API.

From any machine with push access, `./refresh.sh` collects and publishes in one command (`./refresh.sh --no-push` collects only).

## Live Instagram counts (private connect link)

Creators can connect their Instagram so the tracker reads the real view count of every post through Instagram's official API. The link is private (not on the site): `https://ah-viewtracker.vercel.app/api/ig-connect?invite=<IG_CONNECT_CODE>`.

- Read-only (`instagram_business_basic`, `instagram_business_manage_insights`). Needs a Creator or Business Instagram account that is listed in `accounts.json`.
- Login keys are encrypted with a key derived from `IG_APP_SECRET` and stored in a **private** Vercel Blob store (env prefix `IG_STORE`), never in this repo.
- Each run reads up to 250 posts per account (`IG_OWNER_MAX_READS`); new posts every run, older posts about weekly. A big account appears after its first full pass; until then the previous reading stays.
- A complete connected count replaces both the sample estimate and any `data/verified` file for that platform.
- Keys last 60 days and refresh themselves while the job runs. If one breaks, the run log says so and the creator opens the link again.

Setup: Meta app with "Instagram API with Instagram Login", redirect URI `https://ah-viewtracker.vercel.app/api/ig-callback`. Vercel env: `IG_APP_ID`, `IG_APP_SECRET`, `IG_CONNECT_CODE`, plus the Blob store (`IG_STORE_READ_WRITE_TOKEN`). GitHub Actions secrets: `IG_APP_ID`, `IG_APP_SECRET`, `IG_STORE_READ_WRITE_TOKEN`.
