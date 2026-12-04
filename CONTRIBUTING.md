# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Setup

Node 18 or newer.

```sh
npm install
npm run typecheck
npm test
npm run build
```

`npm run check` runs all three.

## Layout

- `packages/sdk`: `@unilink/social`, the client the other packages build on. No runtime dependencies.
- `packages/mcp`: `@unilink/social-mcp`, a stdio MCP server that forwards to the hosted endpoint.
- `packages/cli`: `@unilink/social-cli`, the `unilink` command.
- `packages/n8n`: `n8n-nodes-unilink`, compiled to CommonJS because that is how n8n loads nodes.

## Rules

- The server is the source of truth for tools, arguments, limits and error codes. When the SDK and the server
  disagree, the server wins: open an issue with the request and the answer.
- Tests never touch the network: mock `fetch` (see `packages/sdk/test/helpers.ts`).
- Never put an API key in a test, an example or an issue. A key goes in the `X-API-Key` header only, never in a URL.
- Keep the SDK free of runtime dependencies.
