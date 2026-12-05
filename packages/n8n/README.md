# n8n-nodes-unilink

An [n8n](https://n8n.io) community node for
[UniLink Social Planner](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social): publish,
schedule and draft posts on Facebook, Instagram, X (Twitter), LinkedIn, Telegram, Pinterest, Threads, Discord,
YouTube, TikTok, Bluesky, WordPress and Slack from a workflow.

## Install

In self-hosted n8n: **Settings → Community Nodes → Install**, then enter `n8n-nodes-unilink`. n8n itself needs
Node 20 or newer; 22 or newer is recommended.

## Credentials

Add a **UniLink API** credential. Create the key in the UniLink Dashboard under **Settings → Developer API**: for all
profiles, with the scopes profile:read, social:read and social:write. n8n tests the key when you save it.

## Operations

| Operation | What it does |
|---|---|
| Publish | Posts now to the chosen accounts |
| Schedule | Posts at a set time, or in the next free slot of the profile's queue |
| Draft | Saves a draft without posting |
| List | Lists posts, optionally by status |
| Cancel | Cancels a scheduled post; it becomes a draft |

The Profile and Platforms lists load from your account; Platforms shows only the networks connected to the chosen
profile. Each post gets an idempotency key built from the n8n instance, workflow, execution, run (each Loop Over
Items batch is a new run) and item, so the node's own **Retry On Fail** repeats a post without posting it twice.
For posts with media, turn on **Retry On Fail** with **Wait Between Tries** of at least 30 seconds (30000 ms): a
publish that downloads large media can outlast the connection while the post is still going out, and a repeat
too soon only gets `BUSY`.
Retrying a whole execution from the executions list starts a new execution with new keys, so check the post list
first.

Schedule At is read in the workflow's time zone (Workflow settings), unless the value carries an offset. The node is
also usable as a tool by the AI Agent node; for a community node n8n requires the environment variable
`N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true` for that.

Output: the tool's structured result as it is, plus the server's text in `text`. Publish and Schedule give
`campaignId`, `status`, `scheduledAt` and one entry per network in `platforms` (`status`, `postId`, `url`, `error`);
List gives `total`, `hasMore`, `nextSkip` and `campaigns`. The node requires UniLink API with structured results (December 2026 or later); an older server
fails with `[UNSUPPORTED_SERVER]`.

Media goes in as public https links, one per line (commas are part of many image CDN links). The Free plan allows 5 posts a month; UniLink
Social removes that limit ([billing](https://unilink.us/billing#social)).

MIT
