# UniLink Social

Post to 13 social networks from code, the terminal, an AI agent or n8n. These are the open-source (MIT) clients for
[UniLink Social Planner](https://unil.ink/?utm_source=github&utm_medium=oss&utm_campaign=unilink-social): write a
post once, and UniLink publishes it now, at a set time or in the next free slot of your queue, on every network you
connected.

| Package | What it is |
|---|---|
| [`@unilink/social`](packages/sdk) | TypeScript SDK. No runtime dependencies, Node 18+ |
| [`@unilink/social-mcp`](packages/mcp) | MCP server for Claude Desktop, Cursor and other MCP clients |
| [`@unilink/social-cli`](packages/cli) | `unilink` command-line tool |
| [`n8n-nodes-unilink`](packages/n8n) | n8n community node |

Supported networks: Facebook, Instagram, X (Twitter), LinkedIn, Telegram, Pinterest, Threads, Discord, YouTube,
TikTok, Bluesky, WordPress, Slack.

## Get an API key

1. Create a free account at [unil.ink](https://unil.ink/?utm_source=github&utm_medium=oss&utm_campaign=unilink-social).
2. In the UniLink Dashboard, open **Social Planner** and connect the accounts you want to post to.
3. Open **Settings → Developer API** and create a key **for all profiles** with the scopes **profile:read**,
   **social:read** and **social:write**. The MCP endpoint refuses keys bound to a single profile.
   Without profile:read the clients cannot find your profile on their own, so you have to pass the profile id yourself.
4. Use the key with any package below. Keep it secret: anyone holding it can post as you.

## 30-second quickstart

**SDK**

```sh
npm install @unilink/social
```

```ts
import { UniLinkSocial } from '@unilink/social';

const social = new UniLinkSocial({ apiKey: process.env.UNILINK_API_KEY! });
const post = await social.publish({ content: 'Hello from the SDK', platforms: ['x', 'linkedin'] });
console.log(post.status, post.platforms); // "published", one result per network
```

**CLI**

```sh
npm install -g @unilink/social-cli
unilink login
unilink post "Launch day!" --to x,linkedin,bluesky --next-slot
```

**MCP (Claude Desktop, Cursor, …)**

```json
{
  "mcpServers": {
    "unilink-social": {
      "command": "npx",
      "args": ["-y", "@unilink/social-mcp"],
      "env": { "UNILINK_API_KEY": "ulk_..." }
    }
  }
}
```

Clients that support remote MCP servers over HTTP can skip the package and connect straight to the hosted endpoint:

```json
{
  "mcpServers": {
    "unilink": {
      "type": "http",
      "url": "https://unilink.us/mcp",
      "headers": { "X-API-Key": "ulk_..." }
    }
  }
}
```

**n8n** (self-hosted): in n8n open **Settings → Community Nodes → Install**, enter `n8n-nodes-unilink`, then add a **UniLink API**
credential with your key.

## Limits

These are the numbers in UniLink as of December 2026. The current ones are on the
[billing page](https://unilink.us/billing#social).

| | Free | Social Starter | Social Growth | Social Max |
|---|---|---|---|---|
| Posts a month | 5 | no monthly limit | no monthly limit | no monthly limit |
| Connected social accounts | 3 | 20 | 50 | 100 |
| Scheduled posts in the queue | 5 | 300 | 1,000 | 10,000 |

- A post counts once however many networks it goes to. The month is the UTC calendar month.
- When a limit is reached, the API answers `SOCIAL_PLAN_REQUIRED` (the SDK throws `SocialPlanRequiredError`; its
  `field` says which limit: `posts`, `accounts` or `queue`). UniLink plans that include social posting have no
  Social limits.
- Every plan also has limits on posting through the API: 5 posts a minute and 50 a day (UTC; posts made in the
  Dashboard count too), and about 60 tool calls a minute. The SDK waits and retries on `BUSY` and rate-limit answers a few
  times, then gives up with a typed error.

## Things to know

- **Media goes in as links.** `mediaUrls` takes public `https` links (up to 10). Uploading a local file
  (`uploadMedia` in the SDK, `--media ./file.jpg` in the CLI) **requires UniLink API ≥ next release**. Until that
  release, the upload answers `NOT_FOUND`.
- **Analytics needs the account key.** `get_social_analytics` (`social.analytics()`, `unilink analytics`) and
  `get_brand_brief` cannot be called with a scoped key. They work with the account API key from **Account settings →
  API key**. Pressing *Generate* there replaces your previous account key, so anything that still uses the old key
  stops working.
- **A publish can take minutes**, because UniLink downloads your media before it answers. The SDK waits up to
  4 minutes by default (`timeoutMs`).
- **Retries are safe.** Every publish and schedule call carries an idempotency key (the SDK makes one if you do not
  pass it), so a repeated call returns the first result instead of posting twice.
- **Each network has its own text and media limits** (X: 280 characters). A post that breaks one fails on that
  network only: the result lists a status per network, and the post's status is `partial`.

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [MIT](LICENSE).
