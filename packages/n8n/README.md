# n8n-nodes-unilink

An [n8n](https://n8n.io) community node for
[UniLink Social Planner](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social): publish,
schedule and draft posts on Facebook, Instagram, X (Twitter), LinkedIn, Telegram, Pinterest, Threads, Discord,
YouTube, TikTok, Bluesky, WordPress and Slack from a workflow.

## Install

In self-hosted n8n: **Settings → Community Nodes → Install**, then enter `n8n-nodes-unilink`.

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
profile. Each item gets an idempotency key built from the execution id and the item index, so a retried execution
does not post twice.

Output: the server's text in `text`, plus `campaignId`, `status`, `scheduledAt`, and one entry per network in
`platforms` (`status`, `postId`, `url`, `error`). List adds `pagination`.

Media goes in as public https links, separated by commas or new lines. The Free plan allows 5 posts a month; UniLink
Social removes that limit ([billing](https://unilink.us/billing#social)).

MIT
