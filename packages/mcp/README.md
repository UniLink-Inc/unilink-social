# @unilink/social-mcp

An MCP server that lets Claude Desktop, Cursor and other MCP clients post to 13 networks through
[UniLink Social Planner](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social).

It runs over stdio and forwards `tools/list` and `tools/call` to UniLink's hosted MCP endpoint, so the tools, their
descriptions and their input schemas are always the server's own. The output schemas and `structuredContent` the server
adds with the next UniLink release pass through unchanged as well.

## Setup

Create an API key in the UniLink Dashboard under **Settings → Developer API**: for all profiles, with the scopes
profile:read, social:read and social:write. `npx` needs Node 20 or newer (22 or newer recommended). Then add the
server to your client's config:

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

`UNILINK_BASE_URL` changes the server address (default `https://unilink.us`).

## Or connect without this package

Clients that support remote MCP over HTTP can use the hosted endpoint directly:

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

## What the agent can do

Start with `smm_list_connected_accounts`, then `publish_to_social`, `schedule_social_post`, `create_social_draft`,
`list_smm_campaigns`, `get_campaign_details`, `cancel_scheduled_post` and `reschedule_social_post`, plus
`get_account_info`, `get_social_analytics` and `get_brand_brief`. These 11 Social Planner tools are all this server
exposes; the hosted endpoint's other tools are hidden and refused. A scoped key sees only the tools its scopes allow.
`get_social_analytics` and `get_brand_brief` need the account API key.

Tool errors come back as the server sends them: an `isError` result whose text is JSON,
`{"success":false,"errorCode":"…","message":"…","retryable":…}`. A refused key or a network failure comes back in the
same shape, with `errorCode` `UNAUTHORIZED`, `FORBIDDEN`, `NETWORK_ERROR` or `HTTP_ERROR`. When the answer to a
publish, schedule or draft call is lost, the error says what to do: with an `idempotencyKey` in the arguments it is
`retryable` and the same key cannot post twice; without one it is not `retryable`, because the post may have gone
out, and the agent should check `list_smm_campaigns` first.

The Free plan allows 5 posts a month; UniLink Social removes that limit ([billing](https://unilink.us/billing#social)).

MIT
