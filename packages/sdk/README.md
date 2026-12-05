# @unilink/social

TypeScript SDK for [UniLink Social Planner](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social):
publish, schedule and draft posts on Facebook, Instagram, X (Twitter), LinkedIn, Telegram, Pinterest, Threads,
Discord, YouTube, TikTok, Bluesky, WordPress and Slack.

No runtime dependencies. Node 20+ (22+ recommended; it uses the global `fetch`), ESM. The SDK requires UniLink API with structured results (December 2026 or later).

```sh
npm install @unilink/social
```

Create an API key in the UniLink Dashboard under **Settings → Developer API**: for all profiles, with the scopes
profile:read, social:read and social:write. No account yet? [Create one free](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social).

```ts
import { UniLinkSocial } from '@unilink/social';

const social = new UniLinkSocial({ apiKey: process.env.UNILINK_API_KEY! });

// Where can posts go?
const { accounts } = await social.accounts();

// Now
const post = await social.publish({
  content: 'New episode is live',
  platforms: ['x', 'linkedin', 'bluesky'],
  mediaUrls: ['https://example.org/cover.jpg'],
});
for (const p of post.platforms) console.log(p.platform, p.status, p.url ?? p.error);

// Later
await social.schedule({ content: 'Reminder: live at 6pm', platforms: ['telegram'], scheduleAt: new Date('2030-03-01T15:00:00Z') });
await social.schedule({ content: 'From the queue', platforms: ['threads'], nextFreeSlot: true });

// Drafts, lists, changes
const draft = await social.draft({ content: 'Idea', platforms: ['instagram'] });
const { campaigns } = await social.listPosts({ status: 'scheduled', take: 20 });
await social.reschedule({ campaignId: campaigns[0]!.id, nextFreeSlot: true });
await social.cancel(draft.campaignId);
```

## API

`new UniLinkSocial({ apiKey, baseUrl?, profileId?, maxRetries? = 3, maxRetryWaitMs? = 60000, timeoutMs? = 120000, uploadTimeoutMs? = 600000, onRetry?, fetch?, userAgent? })`

`maxRetryWaitMs` counts only the waits between attempts, not the time the requests take: a call that times out
twice can take `2 × timeoutMs` plus the waits. `uploadTimeoutMs` is the timeout of one upload request.

`baseUrl` must be https (http only for localhost). `onRetry({ attempt, delayMs, error })` is called before each
repeat, so an app can say why nothing happens for a while.

| Method | Tool on the server | Returns |
|---|---|---|
| `account()` | get_account_info | email, `planId`, `planName`, profiles |
| `accounts(profileId?)` | smm_list_connected_accounts | connected accounts per network |
| `publish({ content, platforms, mediaUrls?, title?, platformOptions?, idempotencyKey?, profileId? })` | publish_to_social | `PostResult` |
| `schedule({ …same, scheduleAt` or `nextFreeSlot: true })` | schedule_social_post | `PostResult` |
| `draft({ content, platforms, mediaUrls?, title?, profileId? })` | create_social_draft | `DraftResult` (a `CampaignRef`) |
| `listPosts({ status?, take?, skip?, profileId? })` | list_smm_campaigns | `CampaignList` |
| `getPost(campaignId, { profileId? })` | get_campaign_details | `CampaignDetails`, with metrics per network |
| `cancel(campaignId, { profileId? })` | cancel_scheduled_post | `CampaignRef` (back to draft) |
| `reschedule({ campaignId, scheduleAt` or `nextFreeSlot: true, profileId? })` | reschedule_social_post | `RescheduleResult` (a `CampaignRef`) |
| `analytics({ days?, platform?, take?, profileId? })` | get_social_analytics | `SocialAnalytics` (needs the account key, see below) |
| `brandBrief(profileId?)` | get_brand_brief | `BrandBrief`: `text` (needs the account key) |
| `uploadMedia({ data, filename, contentType?, profileId? })` | `POST /api/profiles/{id}/social-planner/media` | `{ url, type, bytes, contentType }`; the route ships with the next UniLink Core release |
| `listTools()`, `callTool(name, args)`, `request(method, params)` | any | raw access to the MCP endpoint |

- `profileId` defaults to the one given to the constructor, then to your first profile.
- `platforms` takes the 13 names in `PLATFORMS`; `x` is accepted for `twitter`.
- `platformOptions`: `tiktok: { privacyLevel }` (required when TikTok is a target), `youtube: { title, privacy }`,
  `instagram: { videoType, format }` (`format: 'story'` needs exactly one media), `pinterest: { title, link }`.
- Every result keeps the server's own text in `text`.
- Every other field comes from the result's MCP `structuredContent`, typed in `types.ts`. The SDK requires UniLink
  API with structured results (December 2026 or later); an older server's answer throws `UNSUPPORTED_SERVER`.
- `publish` and `schedule` send an `idempotencyKey` (generated when you do not pass one). Calling again with the same
  key returns the first result with `idempotentReplay: true` instead of posting twice. When the answer is lost
  (network failure, timeout, HTTP 502, 504 or 524), the SDK repeats the call with the same key by itself. A `BUSY`
  after that means the first call is still running: the SDK asks again every 15 seconds until `maxRetryWaitMs` is
  used up, past `maxRetries`.
- `uploadMedia`: the server takes one upload per account at a time, 10 a minute and 100 a day. Upload files one after
  another; a 429 is waited out within `maxRetryWaitMs`, else thrown as `RateLimitedError` with `retryAfterSeconds`.

## Errors

Every failure is a `UniLinkError` with `code`, `message` and `retryable`, plus `field` and `retryAfterSeconds` when the
server gives them. There is a subclass per code: `InvalidArgumentError`, `NotFoundError`, `NotConnectedError`,
`SocialPlanRequiredError` (`field`: posts, accounts or queue), `PaidPlanRequiredError`, `LimitReachedError`,
`BusyError`, `RateLimitedError`, `UnavailableError`, `InternalError`, and `AuthenticationError` (codes `UNAUTHORIZED`,
`FORBIDDEN`, `MISSING_SCOPE`). `UNSUPPORTED_SERVER` means the tool answered without a structured result: the UniLink
API is older than this SDK needs.

`BUSY`, `RATE_LIMITED` and `UNAVAILABLE` are retried up to `maxRetries` times with backoff, waiting the server's
`retryAfterSeconds` when it gives one, and never more than `maxRetryWaitMs` in total; HTTP 429 and 503 are retried
the same way. `LIMIT_REACHED` (5 posts a minute, 50 a day through the API) is not retried. An error thrown for a
publish or schedule call carries its `idempotencyKey`.

`analytics()` and `brandBrief()` cannot be called with a scoped key. They need the account API key from **Account
settings → API key**. Pressing *Generate* there replaces your previous account key.

MIT
