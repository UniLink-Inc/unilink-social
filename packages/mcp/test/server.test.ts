import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { UniLinkSocial } from '@unilink/social';
import { createProxyServer } from '../src/server.js';
import { headerOf, json, mockFetch, toolError, toolText } from '../../sdk/test/helpers.js';

async function connect(fetch: typeof globalThis.fetch) {
  const upstream = new UniLinkSocial({ apiKey: 'ulk_test', fetch, maxRetries: 0 });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createProxyServer(upstream).connect(serverSide);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

const TOOLS = {
  tools: [
    {
      name: 'publish_to_social',
      description: 'Publish a post now',
      inputSchema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    },
  ],
};

describe('MCP proxy', () => {
  it('forwards tools/list to POST /mcp and returns the server list unchanged', async () => {
    const { fetch, calls } = mockFetch(json({ jsonrpc: '2.0', id: 1, result: TOOLS }));
    const client = await connect(fetch);

    const listed = await client.listTools();

    expect(listed.tools).toEqual(TOOLS.tools);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://unilink.us/mcp');
    expect(calls[0]?.rpc?.method).toBe('tools/list');
    expect(headerOf(calls[0]!, 'x-api-key')).toBe('ulk_test');
    expect(headerOf(calls[0]!, 'authorization')).toBeNull();
  });

  it('forwards tools/call with the name and arguments and returns the result', async () => {
    const { fetch, calls } = mockFetch(toolText('campaignId=1 status=published idempotentReplay=false'));
    const client = await connect(fetch);

    const result = await client.callTool({ name: 'publish_to_social', arguments: { profileId: 42, content: 'Hi', platforms: ['bluesky'] } });

    expect(calls[0]?.rpc?.method).toBe('tools/call');
    expect(calls[0]?.rpc?.params).toEqual({ name: 'publish_to_social', arguments: { profileId: 42, content: 'Hi', platforms: ['bluesky'] } });
    expect(result.content).toEqual([{ type: 'text', text: 'campaignId=1 status=published idempotentReplay=false' }]);
    expect(result.isError).toBeFalsy();
  });

  it('passes a tool error through untouched', async () => {
    const { fetch } = mockFetch(toolError({ errorCode: 'BUSY', message: 'Another publish is running.', retryable: true }));
    const client = await connect(fetch);

    const result = await client.callTool({ name: 'publish_to_social', arguments: {} });

    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]!.text)).toEqual({
      success: false,
      errorCode: 'BUSY',
      message: 'Another publish is running.',
      retryable: true,
    });
  });

  it('keeps a JSON-RPC refusal (unknown tool, missing scope) a JSON-RPC error with the same code', async () => {
    const { fetch } = mockFetch(
      json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: "This API key is missing the scope 'social:write' that tool needs." } }),
    );
    const client = await connect(fetch);

    const call = client.callTool({ name: 'publish_to_social', arguments: {} });

    await expect(call).rejects.toBeInstanceOf(McpError);
    await expect(call).rejects.toMatchObject({ code: -32602 });
    await expect(call).rejects.toThrow(/social:write/);
  });

  it('turns a refused key into a readable tool error', async () => {
    const { fetch } = mockFetch(json({ error: 'invalid_api_key', error_description: 'The API key is invalid or revoked.' }, 401));
    const client = await connect(fetch);

    const result = await client.callTool({ name: 'publish_to_social', arguments: {} });

    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]!.text)).toEqual({
      success: false,
      errorCode: 'UNAUTHORIZED',
      message: 'The API key is invalid or revoked.',
      retryable: false,
    });
  });
});
