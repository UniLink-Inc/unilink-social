#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { UniLinkSocial } from '@unilink/social';
import { createProxyServer, SERVER_VERSION } from './server.js';

const SIGNUP_URL = 'https://unil.ink/?utm_source=mcp&utm_medium=oss&utm_campaign=unilink-social';

const apiKey = process.env.UNILINK_API_KEY;
if (!apiKey) {
  process.stderr.write(
    'unilink-social-mcp: set UNILINK_API_KEY to a UniLink API key (Dashboard > Settings > Developer API).\n' +
      `No account yet? Create one free: ${SIGNUP_URL}\n`,
  );
  process.exit(1);
}

let upstream: UniLinkSocial;
try {
  upstream = new UniLinkSocial({
    apiKey,
    ...(process.env.UNILINK_BASE_URL ? { baseUrl: process.env.UNILINK_BASE_URL } : {}),
    userAgent: `unilink-social-mcp/${SERVER_VERSION}`,
  });
} catch (error) {
  process.stderr.write(`unilink-social-mcp: ${(error as Error).message}
`);
  process.exit(1);
}

await createProxyServer(upstream).connect(new StdioServerTransport());
